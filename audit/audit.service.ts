import {
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import {
  ActorType,
  AuditLogPayload,
  AuditResource,
  EXCLUDED_AUDIT_EVENTS,
} from '../../common/events/audit-events';
import { Feature } from '../../common/features';
import {
  AUDIT_CONTEXT_KEY,
  AuditContext,
} from '../../common/middlewares/audit-context.middleware';
import {
  AuditLogContext,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { QueueJob, QueueName } from '../../integrations/queue/constants';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import { QueryAuditLogsDto } from './dto/audit.dto';

const DEFAULT_AUDIT_RETENTION_DAYS = 365;

export type QueuedAuditEntry = {
  workspaceId: string;
  actorId: string | null;
  actorType: ActorType;
  event: string;
  resourceType: string;
  resourceId: string | null;
  spaceId: string | null;
  changes: Record<string, any> | null;
  metadata: Record<string, any> | null;
  ipAddress: string | null;
  userAgent: string | null;
};

@Injectable()
export class AuditService implements IAuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly cls: ClsService,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly licenseCheckService: LicenseCheckService,
    @InjectQueue(QueueName.AUDIT_QUEUE) private readonly auditQueue: Queue,
  ) {}

  private isEnabled(workspace?: Workspace | null): boolean {
    if (process.env.LOCAL_AUDIT_LOGS_ENABLED === 'true') {
      return true;
    }
    if (!workspace) return false;
    return this.licenseCheckService.hasFeature(
      workspace.licenseKey,
      Feature.AUDIT_LOGS,
      workspace.plan,
    );
  }

  private ensureCanManageAudit(user: User, workspace: Workspace): void {
    if (!this.isEnabled(workspace)) {
      throw new ForbiddenException('This feature requires a valid license');
    }
    const ability = this.workspaceAbility.createForUser(user, workspace);
    if (ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Audit)) {
      throw new ForbiddenException('Only workspace owners can access audit logs');
    }
  }

  private toEntry(
    payload: AuditLogPayload,
    context: AuditLogContext,
  ): QueuedAuditEntry | null {
    if (!context.workspaceId || EXCLUDED_AUDIT_EVENTS.has(payload.event)) {
      return null;
    }
    return {
      workspaceId: context.workspaceId,
      actorId: context.actorId ?? null,
      actorType: context.actorType ?? 'user',
      event: payload.event,
      resourceType: payload.resourceType,
      resourceId: payload.resourceId ?? null,
      spaceId: payload.spaceId ?? null,
      changes: payload.changes ? JSON.parse(JSON.stringify(payload.changes)) : null,
      metadata: payload.metadata
        ? JSON.parse(JSON.stringify(payload.metadata))
        : null,
      ipAddress: context.ipAddress ?? null,
      userAgent: context.userAgent ?? null,
    };
  }

  private readClsContext(): AuditContext | undefined {
    try {
      return this.cls.isActive()
        ? this.cls.get<AuditContext>(AUDIT_CONTEXT_KEY)
        : undefined;
    } catch {
      return undefined;
    }
  }

  async log(payload: AuditLogPayload): Promise<void> {
    const ctx = this.readClsContext();
    if (!ctx?.workspaceId) return;

    await this.logWithContext(payload, {
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId ?? undefined,
      actorType: ctx.actorType,
      ipAddress: ctx.ipAddress ?? undefined,
      userAgent: ctx.userAgent ?? undefined,
    });
  }

  async logWithContext(
    payload: AuditLogPayload,
    context: AuditLogContext,
  ): Promise<void> {
    const entry = this.toEntry(payload, context);
    if (!entry) return;

    try {
      await this.auditQueue.add(QueueJob.AUDIT_LOG, { entries: [entry] });
    } catch (err) {
      this.logger.warn(`Failed to queue audit event ${entry.event}`, err);
    }
  }

  async logBatchWithContext(
    payloads: AuditLogPayload[],
    context: AuditLogContext,
  ): Promise<void> {
    const entries = payloads
      .map((p) => this.toEntry(p, context))
      .filter((e): e is QueuedAuditEntry => Boolean(e));
    if (entries.length === 0) return;

    try {
      await this.auditQueue.add(QueueJob.AUDIT_LOG, { entries });
    } catch (err) {
      this.logger.warn('Failed to queue batch audit events', err);
    }
  }

  setActorId(actorId: string): void {
    const ctx = this.readClsContext();
    if (ctx) {
      ctx.actorId = actorId;
    }
  }

  setActorType(actorType: ActorType): void {
    const ctx = this.readClsContext();
    if (ctx) {
      ctx.actorType = actorType;
    }
  }

  async updateRetention(
    workspaceId: string,
    retentionDays: number,
  ): Promise<void> {
    await this.workspaceRepo.updateWorkspace(
      { auditRetentionDays: retentionDays },
      workspaceId,
    );
  }

  async persistLogs(entries: QueuedAuditEntry[]): Promise<void> {
    if (entries.length === 0) return;

    const workspaceIds = Array.from(new Set(entries.map((e) => e.workspaceId)));
    const workspaces = await this.db
      .selectFrom('workspaces')
      .selectAll()
      .where('id', 'in', workspaceIds)
      .execute();
    const enabledWorkspaces = new Set(
      workspaces
        .filter((ws) => this.isEnabled(ws as Workspace))
        .map((ws) => ws.id),
    );

    const eligible = entries.filter((e) => enabledWorkspaces.has(e.workspaceId));
    if (eligible.length === 0) return;

    await this.db
      .insertInto('audit')
      .values(
        eligible.map((entry) => ({
          workspaceId: entry.workspaceId,
          actorId: entry.actorId,
          actorType: entry.actorType,
          event: entry.event,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId,
          spaceId: entry.spaceId,
          changes: entry.changes,
          metadata: entry.metadata,
          ipAddress: entry.ipAddress,
          userAgent: entry.userAgent,
        })),
      )
      .execute();
  }

  async queryLogs(
    dto: QueryAuditLogsDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManageAudit(user, workspace);

    let query = this.db
      .selectFrom('audit')
      .leftJoin('users as actor', 'actor.id', 'audit.actorId')
      .select([
        'audit.id',
        'audit.workspaceId',
        'audit.actorId',
        'audit.actorType',
        'audit.event',
        'audit.resourceType',
        'audit.resourceId',
        'audit.spaceId',
        'audit.changes',
        'audit.metadata',
        'audit.ipAddress',
        'audit.createdAt',
        'actor.id as actorUserId',
        'actor.name as actorName',
        'actor.email as actorEmail',
        'actor.avatarUrl as actorAvatarUrl',
      ])
      .where('audit.workspaceId', '=', workspace.id)
      .$if(Boolean(dto.event), (qb) => qb.where('audit.event', '=', dto.event!))
      .$if(Boolean(dto.resourceType), (qb) =>
        qb.where('audit.resourceType', '=', dto.resourceType!),
      )
      .$if(Boolean(dto.actorId), (qb) =>
        qb.where('audit.actorId', '=', dto.actorId!),
      )
      .$if(Boolean(dto.spaceId), (qb) =>
        qb.where('audit.spaceId', '=', dto.spaceId!),
      )
      .$if(Boolean(dto.startDate), (qb) =>
        qb.where('audit.createdAt', '>=', new Date(dto.startDate!)),
      )
      .$if(Boolean(dto.endDate), (qb) =>
        qb.where('audit.createdAt', '<=', new Date(dto.endDate!)),
      );

    const paginated = await executeWithCursorPagination(
      this.db.selectFrom(query.as('sub')).selectAll('sub'),
      {
        perPage: dto.limit ?? 25,
        cursor: dto.cursor,
        beforeCursor: dto.beforeCursor,
        fields: [{ expression: 'sub.id', direction: 'desc', key: 'id' }],
        parseCursor: (c) => ({ id: c.id }),
      },
    );

    const pageIds = new Set<string>();
    const spaceIds = new Set<string>();
    const userIds = new Set<string>();
    const groupIds = new Set<string>();

    for (const row of paginated.items) {
      if (!row.resourceId) continue;
      if (row.resourceType === AuditResource.PAGE) pageIds.add(row.resourceId);
      else if (row.resourceType === AuditResource.SPACE)
        spaceIds.add(row.resourceId);
      else if (row.resourceType === AuditResource.USER)
        userIds.add(row.resourceId);
      else if (row.resourceType === AuditResource.GROUP)
        groupIds.add(row.resourceId);
    }

    const [pages, spaces, users, groups] = await Promise.all([
      pageIds.size > 0
        ? this.db
            .selectFrom('pages')
            .select(['id', 'title', 'slugId'])
            .where('id', 'in', [...pageIds])
            .execute()
        : Promise.resolve([]),
      spaceIds.size > 0
        ? this.db
            .selectFrom('spaces')
            .select(['id', 'name', 'slug'])
            .where('id', 'in', [...spaceIds])
            .execute()
        : Promise.resolve([]),
      userIds.size > 0
        ? this.db
            .selectFrom('users')
            .select(['id', 'name', 'email'])
            .where('id', 'in', [...userIds])
            .execute()
        : Promise.resolve([]),
      groupIds.size > 0
        ? this.db
            .selectFrom('groups')
            .select(['id', 'name'])
            .where('id', 'in', [...groupIds])
            .execute()
        : Promise.resolve([]),
    ]);

    const pageMap = new Map(pages.map((p) => [p.id, p]));
    const spaceMap = new Map(spaces.map((s) => [s.id, s]));
    const userMap = new Map(users.map((u) => [u.id, u]));
    const groupMap = new Map(groups.map((g) => [g.id, g]));

    const items = paginated.items.map((row) => {
      let resource: { id: string; name: string | null; slug?: string; slugId?: string } | undefined;
      if (row.resourceId) {
        if (row.resourceType === AuditResource.PAGE) {
          const p = pageMap.get(row.resourceId);
          if (p) resource = { id: p.id, name: p.title, slugId: p.slugId };
        } else if (row.resourceType === AuditResource.SPACE) {
          const s = spaceMap.get(row.resourceId);
          if (s) resource = { id: s.id, name: s.name, slug: s.slug };
        } else if (row.resourceType === AuditResource.USER) {
          const u = userMap.get(row.resourceId);
          if (u) resource = { id: u.id, name: u.name || u.email };
        } else if (row.resourceType === AuditResource.GROUP) {
          const g = groupMap.get(row.resourceId);
          if (g) resource = { id: g.id, name: g.name };
        }
      }

      return {
        id: row.id,
        workspaceId: row.workspaceId,
        actorId: row.actorId ?? undefined,
        actorType: row.actorType,
        event: row.event,
        resourceType: row.resourceType,
        resourceId: row.resourceId ?? undefined,
        spaceId: row.spaceId ?? undefined,
        changes: row.changes ?? undefined,
        metadata: row.metadata ?? undefined,
        ipAddress: row.ipAddress ?? undefined,
        createdAt: row.createdAt,
        ...(row.actorUserId
          ? {
              actor: {
                id: row.actorUserId,
                name: row.actorName,
                email: row.actorEmail,
                avatarUrl: row.actorAvatarUrl ?? undefined,
              },
            }
          : {}),
        ...(resource ? { resource } : {}),
      };
    });

    return { items, meta: paginated.meta };
  }

  getRetention(user: User, workspace: Workspace) {
    this.ensureCanManageAudit(user, workspace);
    return {
      retentionDays: workspace.auditRetentionDays ?? DEFAULT_AUDIT_RETENTION_DAYS,
    };
  }

  async updateRetentionSetting(
    auditRetentionDays: number,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManageAudit(user, workspace);
    await this.updateRetention(workspace.id, auditRetentionDays);
    return { retentionDays: auditRetentionDays };
  }

  async cleanupExpiredLogs(): Promise<number> {
    const workspaces = await this.db
      .selectFrom('workspaces')
      .select(['id', 'auditRetentionDays'])
      .where('deletedAt', 'is', null)
      .execute();

    let deletedTotal = 0;
    for (const ws of workspaces) {
      const days = ws.auditRetentionDays ?? DEFAULT_AUDIT_RETENTION_DAYS;
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const result = await this.db
        .deleteFrom('audit')
        .where('workspaceId', '=', ws.id)
        .where('createdAt', '<', cutoff)
        .executeTakeFirst();
      deletedTotal += Number(result?.numDeletedRows ?? 0);
    }
    return deletedTotal;
  }
}
