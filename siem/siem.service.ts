import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { SiemDestination, User, Workspace } from '@docmost/db/types/entity.types';
import { sql } from 'kysely';
import { v7 as uuid7 } from 'uuid';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import { Feature } from '../../common/features';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import {
  EncryptionPurpose,
  EncryptionService,
} from '../../integrations/encryption/encryption.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { OutboundAgentFactory } from '../../integrations/outbound/outbound-agent.factory';
import { QueueJob, QueueName } from '../../integrations/queue/constants';
import {
  CreateSiemDestinationDto,
  SiemDestinationType,
  TestSiemDestinationDto,
  UpdateSiemDestinationDto,
} from './dto/siem.dto';
import { deliverSiemPayload } from './siem-delivery.helper';

export const SIEM_MAX_DESTINATIONS_PER_WORKSPACE = 2;
const MAX_CONSECUTIVE_FAILURES = 10;
const BATCH_SIZE = 50;

function stableJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
    .join(',')}}`;
}

@Injectable()
export class SiemService {
  private readonly logger = new Logger(SiemService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly licenseCheckService: LicenseCheckService,
    private readonly encryptionService: EncryptionService,
    private readonly outboundAgentFactory: OutboundAgentFactory,
    @InjectQueue(QueueName.SIEM_QUEUE) private readonly siemQueue: Queue,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  private isEnabled(_workspace?: Workspace | null): boolean {
    return true;
  }

  private ensureCanManage(user: User, workspace: Workspace): void {
    if (!this.isEnabled(workspace)) {
      throw new ForbiddenException('This feature requires a valid license');
    }
    const ability = this.workspaceAbility.createForUser(user, workspace);
    if (ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Audit)) {
      throw new ForbiddenException('Only workspace owners can manage SIEM');
    }
  }

  private encryptSecrets(secrets?: Record<string, string>): string {
    return this.encryptionService.encrypt(
      JSON.stringify(secrets ?? {}),
      EncryptionPurpose.SIEM_CREDENTIALS,
    );
  }

  private decryptSecrets(encrypted: string): Record<string, string> {
    if (!encrypted) return {};
    try {
      const parsed = JSON.parse(
        this.encryptionService.decrypt(
          encrypted,
          EncryptionPurpose.SIEM_CREDENTIALS,
        ),
      );
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private toResponse(row: SiemDestination) {
    const secrets = this.decryptSecrets(row.secrets);
    const hasSecrets = Object.fromEntries(
      Object.entries(secrets).map(([k, v]) => [k, Boolean(v)]),
    );

    return {
      id: row.id,
      name: row.name,
      type: row.type as SiemDestinationType,
      enabled: row.enabled,
      status: row.status,
      config: row.config,
      hasSecrets,
      cursorCreatedAt: row.cursorCreatedAt,
      lastDeliveredAt: row.lastDeliveredAt,
      lastError: row.lastError,
      lastErrorAt: row.lastErrorAt,
      consecutiveFailures: row.consecutiveFailures,
      nextAttemptAt: row.nextAttemptAt,
      failingSince: row.failingSince,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async listDestinations(user: User, workspace: Workspace) {
    this.ensureCanManage(user, workspace);
    const rows = await this.db
      .selectFrom('siemDestinations')
      .selectAll()
      .where('workspaceId', '=', workspace.id)
      .orderBy('createdAt', 'asc')
      .execute();

    return rows.map((row) => this.toResponse(row));
  }

  async createDestination(
    dto: CreateSiemDestinationDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManage(user, workspace);

    const existingCountRow = await this.db
      .selectFrom('siemDestinations')
      .select((eb) => eb.fn.count('id').as('count'))
      .where('workspaceId', '=', workspace.id)
      .executeTakeFirst();

    if (
      Number(existingCountRow?.count ?? 0) >= SIEM_MAX_DESTINATIONS_PER_WORKSPACE
    ) {
      throw new BadRequestException(
        `Maximum of ${SIEM_MAX_DESTINATIONS_PER_WORKSPACE} SIEM destinations allowed per workspace`,
      );
    }

    const now = new Date();
    const created = await this.db
      .insertInto('siemDestinations')
      .values({
        name: dto.name,
        type: dto.type,
        enabled: dto.enabled ?? true,
        config: dto.config,
        secrets: this.encryptSecrets(dto.secrets),
        cursorCreatedAt: now,
        cursorId: uuid7(),
        creatorId: user.id,
        workspaceId: workspace.id,
        nextAttemptAt: dto.enabled === false ? null : now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.auditService.log({
      event: AuditEvent.SIEM_DESTINATION_CREATED,
      resourceType: AuditResource.SIEM_DESTINATION,
      resourceId: created.id,
      metadata: { name: created.name, type: created.type },
    });

    return this.toResponse(created);
  }

  async updateDestination(
    dto: UpdateSiemDestinationDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManage(user, workspace);

    const existing = await this.db
      .selectFrom('siemDestinations')
      .selectAll()
      .where('id', '=', dto.destinationId)
      .where('workspaceId', '=', workspace.id)
      .executeTakeFirst();

    if (!existing) {
      throw new NotFoundException('SIEM destination not found');
    }

    const prevSecrets = this.decryptSecrets(existing.secrets);
    const nextSecrets = dto.secrets
      ? { ...prevSecrets, ...dto.secrets }
      : prevSecrets;

    // A changed connection is only trusted once it has delivered an event, the
    // same rule the settings form applies before it lets you save. Values are
    // compared canonically because stored jsonb reorders keys.
    const connectionChanged =
      (dto.config !== undefined &&
        stableJson(dto.config) !== stableJson(existing.config)) ||
      (dto.secrets !== undefined && Object.keys(dto.secrets).length > 0);

    if (connectionChanged && !existing.lastDeliveredAt) {
      throw new BadRequestException(
        'Deliver a successful test event before changing this destination',
      );
    }

    const updated = await this.db
      .updateTable('siemDestinations')
      .set({
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.config !== undefined ? { config: dto.config } : {}),
        ...(dto.secrets !== undefined
          ? { secrets: this.encryptSecrets(nextSecrets) }
          : {}),
        ...(dto.enabled !== undefined
          ? {
              enabled: dto.enabled,
              nextAttemptAt: dto.enabled ? new Date() : null,
            }
          : {}),
        version: existing.version + 1,
        updatedAt: new Date(),
      })
      .where('id', '=', existing.id)
      .where('workspaceId', '=', workspace.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.auditService.log({
      event: AuditEvent.SIEM_DESTINATION_UPDATED,
      resourceType: AuditResource.SIEM_DESTINATION,
      resourceId: updated.id,
      metadata: { name: updated.name, type: updated.type, enabled: updated.enabled },
    });

    return this.toResponse(updated);
  }

  async deleteDestination(
    destinationId: string,
    user: User,
    workspace: Workspace,
  ): Promise<void> {
    this.ensureCanManage(user, workspace);

    const deleted = await this.db
      .deleteFrom('siemDestinations')
      .where('id', '=', destinationId)
      .where('workspaceId', '=', workspace.id)
      .returning(['id', 'name', 'type'])
      .executeTakeFirst();

    if (!deleted) {
      throw new NotFoundException('SIEM destination not found');
    }

    await this.auditService.log({
      event: AuditEvent.SIEM_DESTINATION_DELETED,
      resourceType: AuditResource.SIEM_DESTINATION,
      resourceId: deleted.id,
      metadata: { name: deleted.name, type: deleted.type },
    });
  }

  async testDestination(
    dto: TestSiemDestinationDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManage(user, workspace);

    let secrets = dto.secrets ?? {};
    if (dto.destinationId) {
      const existing = await this.db
        .selectFrom('siemDestinations')
        .select(['secrets'])
        .where('id', '=', dto.destinationId)
        .where('workspaceId', '=', workspace.id)
        .executeTakeFirst();
      if (existing) {
        secrets = { ...this.decryptSecrets(existing.secrets), ...secrets };
      }
    }

    return deliverSiemPayload({
      outboundAgentFactory: this.outboundAgentFactory,
      type: dto.type,
      config: dto.config,
      secrets,
      events: [
        {
          id: uuid7(),
          workspaceId: workspace.id,
          actorId: user.id,
          actorType: 'user',
          event: AuditEvent.SIEM_DESTINATION_TEST,
          resourceType: AuditResource.SIEM_DESTINATION,
          createdAt: new Date().toISOString(),
          metadata: { test: true },
        },
      ],
    });
  }

  async retryDestination(
    destinationId: string,
    user: User,
    workspace: Workspace,
  ): Promise<void> {
    this.ensureCanManage(user, workspace);

    const existing = await this.db
      .updateTable('siemDestinations')
      .set({
        enabled: true,
        nextAttemptAt: new Date(),
        updatedAt: new Date(),
      })
      .where('id', '=', destinationId)
      .where('workspaceId', '=', workspace.id)
      .returning(['id', 'version'])
      .executeTakeFirst();

    if (!existing) {
      throw new NotFoundException('SIEM destination not found');
    }

    await this.siemQueue.add(QueueJob.SIEM_DELIVER, {
      destinationId: existing.id,
      expectedVersion: existing.version,
    });
  }

  async sweepDueDestinations(): Promise<void> {
    const now = new Date();
    const due = await this.db
      .selectFrom('siemDestinations')
      .select(['id', 'version'])
      .where('enabled', '=', true)
      .where((eb) =>
        eb.or([
          eb('nextAttemptAt', 'is', null),
          eb('nextAttemptAt', '<=', now),
        ]),
      )
      .execute();

    for (const dest of due) {
      await this.siemQueue.add(
        QueueJob.SIEM_DELIVER,
        { destinationId: dest.id, expectedVersion: dest.version },
        {
          jobId: `siem-${dest.id}-v${dest.version}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    }
  }

  async deliverForDestination(
    destinationId: string,
    expectedVersion?: number,
  ): Promise<void> {
    const dest = await this.db
      .selectFrom('siemDestinations')
      .selectAll()
      .where('id', '=', destinationId)
      .executeTakeFirst();

    if (
      !dest ||
      !dest.enabled ||
      (expectedVersion !== undefined && dest.version !== expectedVersion)
    ) {
      return;
    }

    const batch = await this.db
      .selectFrom('audit')
      .selectAll()
      .where('workspaceId', '=', dest.workspaceId)
      .where(
        sql<boolean>`(created_at, id) > (${dest.cursorCreatedAt}::timestamptz, ${dest.cursorId}::uuid)`,
      )
      .orderBy('createdAt', 'asc')
      .orderBy('id', 'asc')
      .limit(BATCH_SIZE)
      .execute();

    if (batch.length === 0) {
      await this.db
        .updateTable('siemDestinations')
        .set({ nextAttemptAt: new Date(Date.now() + 30_000) })
        .where('id', '=', dest.id)
        .where('version', '=', dest.version)
        .execute();
      return;
    }

    const secrets = this.decryptSecrets(dest.secrets);
    const result = await deliverSiemPayload({
      outboundAgentFactory: this.outboundAgentFactory,
      type: dest.type as SiemDestinationType,
      config: (dest.config as Record<string, any>) ?? {},
      secrets,
      events: batch.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        actorId: row.actorId,
        actorType: row.actorType,
        event: row.event,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        spaceId: row.spaceId,
        changes: row.changes,
        metadata: row.metadata,
        ipAddress: row.ipAddress,
        userAgent: row.userAgent,
        createdAt: new Date(row.createdAt).toISOString(),
      })),
    });

    const now = new Date();
    if (result.delivered) {
      const last = batch[batch.length - 1];
      await this.db
        .updateTable('siemDestinations')
        .set({
          cursorCreatedAt: last.createdAt,
          cursorId: last.id,
          status: 'healthy',
          consecutiveFailures: 0,
          lastDeliveredAt: now,
          lastError: null,
          lastErrorAt: null,
          failingSince: null,
          nextAttemptAt:
            batch.length === BATCH_SIZE
              ? now
              : new Date(now.getTime() + 15_000),
          updatedAt: now,
        })
        .where('id', '=', dest.id)
        .where('version', '=', dest.version)
        .execute();
    } else {
      const failures = dest.consecutiveFailures + 1;
      const shouldDisable = failures >= MAX_CONSECUTIVE_FAILURES;
      const backoffMs = Math.min(60 * 60_000, 30_000 * 2 ** Math.min(failures - 1, 7));

      await this.db
        .updateTable('siemDestinations')
        .set({
          status: 'failing',
          enabled: shouldDisable ? false : dest.enabled,
          consecutiveFailures: failures,
          lastError: result.error ?? 'Delivery failed',
          lastErrorAt: now,
          failingSince: dest.failingSince ?? now,
          nextAttemptAt: shouldDisable ? null : new Date(now.getTime() + backoffMs),
          updatedAt: now,
        })
        .where('id', '=', dest.id)
        .where('version', '=', dest.version)
        .execute();
    }
  }
}
