import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { User, Workspace } from '@docmost/db/types/entity.types';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import {
  AuditEvent,
  AuditEventType,
  AuditResource,
} from '../../common/events/audit-events';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { toJsonb } from '../base/base.types';
import {
  AnnouncementIdDto,
  CreateAnnouncementDto,
  ListAnnouncementsDto,
  UpdateAnnouncementDto,
} from './dto/announcement.dto';

const MAX_TEXT_LENGTH = 500;

function extractPlainText(content: Record<string, any>): string {
  if (!content || content.type !== 'doc' || !Array.isArray(content.content)) {
    return '';
  }
  return content.content
    .flatMap((block: any) =>
      Array.isArray(block?.content) ? block.content : [],
    )
    .map((node: any) => (typeof node?.text === 'string' ? node.text : ''))
    .join('');
}

function resolveAnnouncementStatus(
  row: { startsAt: Date | string; endsAt: Date | string | null; archivedAt: Date | string | null },
  now: Date = new Date(),
): 'scheduled' | 'active' | 'archived' {
  if (row.archivedAt) return 'archived';
  if (row.endsAt && new Date(row.endsAt).getTime() <= now.getTime()) {
    return 'archived';
  }
  if (new Date(row.startsAt).getTime() > now.getTime()) {
    return 'scheduled';
  }
  return 'active';
}

function serializeBanner(row: any) {
  return {
    id: row.id,
    type: row.type,
    color: row.color,
    content: row.content,
    isDismissible: Boolean(row.isDismissible),
    startsAt: new Date(row.startsAt).toISOString(),
    endsAt: row.endsAt ? new Date(row.endsAt).toISOString() : null,
  };
}

function serializeAnnouncement(row: any, now: Date = new Date()) {
  return {
    ...serializeBanner(row),
    title: row.title,
    audience: row.audience,
    archivedAt: row.archivedAt ? new Date(row.archivedAt).toISOString() : null,
    status: resolveAnnouncementStatus(row, now),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

@Injectable()
export class AnnouncementService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  async list(dto: ListAnnouncementsDto, user: User, workspace: Workspace) {
    this.assertAdmin(user, workspace);

    const now = new Date();
    const statusFilter = dto.status ?? 'active';
    const trimmedQuery = dto.query?.trim();

    let query = this.db
      .selectFrom('announcements')
      .selectAll()
      .where('workspaceId', '=', workspace.id);

    if (statusFilter === 'active') {
      query = query
        .where('archivedAt', 'is', null)
        .where((eb) =>
          eb.or([eb('endsAt', 'is', null), eb('endsAt', '>', now)]),
        );
    } else if (statusFilter === 'archived') {
      query = query.where((eb) =>
        eb.or([
          eb('archivedAt', 'is not', null),
          eb.and([eb('endsAt', 'is not', null), eb('endsAt', '<=', now)]),
        ]),
      );
    }

    if (trimmedQuery) {
      const pattern = `%${trimmedQuery.replace(/[\\%_]/g, '\\$&')}%`;
      query = query.where((eb) =>
        eb.or([
          eb('title', 'ilike', pattern),
          eb('textContent', 'ilike', pattern),
        ]),
      );
    }

    const result = await executeWithCursorPagination(query, {
      perPage: dto.limit ?? 20,
      cursor: dto.cursor,
      beforeCursor: dto.beforeCursor,
      fields: [{ expression: 'startsAt', direction: 'desc' }, { expression: 'id', direction: 'desc' }],
      parseCursor: (c) => ({
        startsAt: new Date(c.startsAt),
        id: c.id,
      }),
    });

    return {
      ...result,
      items: result.items.map((row) => serializeAnnouncement(row, now)),
    };
  }

  async getVisible(workspace: Workspace, publicOnly = false) {
    const now = new Date();
    const items = await this.db
      .selectFrom('announcements')
      .select([
        'id',
        'type',
        'color',
        'content',
        'isDismissible',
        'startsAt',
        'endsAt',
      ])
      .where('workspaceId', '=', workspace.id)
      .where('archivedAt', 'is', null)
      .where('startsAt', '<=', now)
      .where((eb) => eb.or([eb('endsAt', 'is', null), eb('endsAt', '>', now)]))
      .$if(publicOnly, (qb) => qb.where('audience', '=', 'everyone'))
      .orderBy('startsAt', 'desc')
      .orderBy('id', 'desc')
      .limit(5)
      .execute();

    return {
      now: now.toISOString(),
      items: items.map(serializeBanner),
    };
  }

  async getPublicVisible(workspaceId?: string) {
    const ws = workspaceId
      ? await this.db
          .selectFrom('workspaces')
          .selectAll()
          .where('id', '=', workspaceId)
          .executeTakeFirst()
      : await this.db.selectFrom('workspaces').selectAll().executeTakeFirst();

    if (!ws) {
      return { now: new Date().toISOString(), items: [] };
    }
    return this.getVisible(ws as Workspace, true);
  }

  async create(dto: CreateAnnouncementDto, user: User, workspace: Workspace) {
    this.assertAdmin(user, workspace);

    const now = new Date();
    const textContent = extractPlainText(dto.content);
    if (!textContent.trim()) {
      throw new BadRequestException('Announcement message is required');
    }
    if (textContent.length > MAX_TEXT_LENGTH) {
      throw new BadRequestException('Announcement message is too long');
    }

    const startsAt = dto.startsAt ? new Date(dto.startsAt) : now;
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    this.validateWindow(startsAt, endsAt, null, now);

    const overlaps = await this.findOverlapping(
      workspace.id,
      startsAt,
      endsAt,
    );

    if (overlaps.length > 0 && !dto.replace) {
      const replaces = overlaps
        .filter((o) => new Date(o.startsAt).getTime() <= startsAt.getTime())
        .map((o) => ({
          id: o.id,
          title: o.title,
          at: startsAt.toISOString(),
        }));
      const replacedBy = overlaps
        .filter((o) => new Date(o.startsAt).getTime() > startsAt.getTime())
        .map((o) => ({
          id: o.id,
          title: o.title,
          at: new Date(o.startsAt).toISOString(),
        }));

      throw new ConflictException({
        message: 'Only one announcement can show at a time.',
        replaces,
        replacedBy,
      });
    }

    if (overlaps.length > 0 && dto.replace) {
      const immediateOverlapIds = overlaps
        .filter((o) => new Date(o.startsAt).getTime() <= startsAt.getTime())
        .map((o) => o.id);
      if (immediateOverlapIds.length > 0 && startsAt.getTime() <= now.getTime()) {
        await this.db
          .updateTable('announcements')
          .set({ archivedAt: now, updatedAt: now })
          .where('id', 'in', immediateOverlapIds)
          .execute();
      }
    }

    const created = await this.db
      .insertInto('announcements')
      .values({
        workspaceId: workspace.id,
        title: dto.title.trim(),
        type: dto.type,
        color: dto.color,
        content: toJsonb(dto.content),
        textContent,
        isDismissible: dto.isDismissible,
        audience: dto.audience,
        startsAt,
        endsAt,
        creatorId: user.id,
        lastUpdatedById: user.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.logAudit(AuditEvent.ANNOUNCEMENT_CREATED, user, workspace, created);
    return serializeAnnouncement(created, now);
  }

  async update(dto: UpdateAnnouncementDto, user: User, workspace: Workspace) {
    this.assertAdmin(user, workspace);

    const existing = await this.findByIdOrThrow(
      dto.announcementId,
      workspace.id,
    );

    const now = new Date();
    const textContent = extractPlainText(dto.content);
    if (!textContent.trim()) {
      throw new BadRequestException('Announcement message is required');
    }
    if (textContent.length > MAX_TEXT_LENGTH) {
      throw new BadRequestException('Announcement message is too long');
    }

    const startsAt = dto.startsAt ? new Date(dto.startsAt) : new Date(existing.startsAt);
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    this.validateWindow(
      startsAt,
      endsAt,
      existing.endsAt ? new Date(existing.endsAt) : null,
      now,
    );

    if (!existing.archivedAt) {
      const overlaps = await this.findOverlapping(
        workspace.id,
        startsAt,
        endsAt,
        existing.id,
      );
      if (overlaps.length > 0 && !dto.replace) {
        const replaces = overlaps
          .filter((o) => new Date(o.startsAt).getTime() <= startsAt.getTime())
          .map((o) => ({
            id: o.id,
            title: o.title,
            at: startsAt.toISOString(),
          }));
        const replacedBy = overlaps
          .filter((o) => new Date(o.startsAt).getTime() > startsAt.getTime())
          .map((o) => ({
            id: o.id,
            title: o.title,
            at: new Date(o.startsAt).toISOString(),
          }));

        throw new ConflictException({
          message: 'Only one announcement can show at a time.',
          replaces,
          replacedBy,
        });
      }

      if (overlaps.length > 0 && dto.replace) {
        const immediateOverlapIds = overlaps
          .filter((o) => new Date(o.startsAt).getTime() <= startsAt.getTime())
          .map((o) => o.id);
        if (immediateOverlapIds.length > 0 && startsAt.getTime() <= now.getTime()) {
          await this.db
            .updateTable('announcements')
            .set({ archivedAt: now, updatedAt: now })
            .where('id', 'in', immediateOverlapIds)
            .execute();
        }
      }
    }

    const updated = await this.db
      .updateTable('announcements')
      .set({
        title: dto.title.trim(),
        type: dto.type,
        color: dto.color,
        content: toJsonb(dto.content),
        textContent,
        isDismissible: dto.isDismissible,
        audience: dto.audience,
        startsAt,
        endsAt,
        lastUpdatedById: user.id,
        updatedAt: now,
      })
      .where('id', '=', existing.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.logAudit(AuditEvent.ANNOUNCEMENT_UPDATED, user, workspace, updated);
    return serializeAnnouncement(updated, now);
  }

  async archive(dto: AnnouncementIdDto, user: User, workspace: Workspace) {
    this.assertAdmin(user, workspace);
    const existing = await this.findByIdOrThrow(
      dto.announcementId,
      workspace.id,
    );

    const now = new Date();
    const updated = await this.db
      .updateTable('announcements')
      .set({
        archivedAt: now,
        lastUpdatedById: user.id,
        updatedAt: now,
      })
      .where('id', '=', existing.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.logAudit(AuditEvent.ANNOUNCEMENT_ARCHIVED, user, workspace, updated);
    return serializeAnnouncement(updated, now);
  }

  async unarchive(dto: AnnouncementIdDto, user: User, workspace: Workspace) {
    this.assertAdmin(user, workspace);
    const existing = await this.findByIdOrThrow(
      dto.announcementId,
      workspace.id,
    );

    const now = new Date();
    const startsAt = new Date(existing.startsAt);
    const endsAt = existing.endsAt ? new Date(existing.endsAt) : null;

    if (endsAt && endsAt.getTime() <= now.getTime()) {
      throw new BadRequestException(
        'Cannot unarchive an announcement whose end time has passed',
      );
    }

    const overlaps = await this.findOverlapping(
      workspace.id,
      startsAt,
      endsAt,
      existing.id,
    );
    if (overlaps.length > 0) {
      throw new ConflictException({
        message: 'Only one announcement can show at a time.',
        conflict: {
          from: startsAt.toISOString(),
          to: endsAt ? endsAt.toISOString() : null,
          announcements: overlaps.map((o) => ({ id: o.id, title: o.title })),
        },
      });
    }

    const updated = await this.db
      .updateTable('announcements')
      .set({
        archivedAt: null,
        lastUpdatedById: user.id,
        updatedAt: now,
      })
      .where('id', '=', existing.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.logAudit(
      AuditEvent.ANNOUNCEMENT_UNARCHIVED,
      user,
      workspace,
      updated,
    );
    return serializeAnnouncement(updated, now);
  }

  async delete(dto: AnnouncementIdDto, user: User, workspace: Workspace) {
    this.assertAdmin(user, workspace);
    const existing = await this.findByIdOrThrow(
      dto.announcementId,
      workspace.id,
    );

    // Only an archived announcement can be removed for good.
    if (!existing.archivedAt) {
      throw new BadRequestException(
        'Archive the announcement before deleting it',
      );
    }

    await this.db
      .deleteFrom('announcements')
      .where('id', '=', existing.id)
      .execute();

    await this.logAudit(
      AuditEvent.ANNOUNCEMENT_DELETED,
      user,
      workspace,
      existing,
    );
  }

  private async logAudit(
    event: AuditEventType,
    user: User,
    workspace: Workspace,
    announcement: { id: string; title: string },
  ): Promise<void> {
    try {
      await this.auditService.logWithContext(
        {
          event,
          resourceType: AuditResource.ANNOUNCEMENT,
          resourceId: announcement.id,
          metadata: { title: announcement.title },
        },
        { workspaceId: workspace.id, actorId: user.id, actorType: 'user' },
      );
    } catch {
      // An audit failure never blocks the change itself.
    }
  }

  private assertAdmin(user: User, workspace: Workspace) {
    const ability = this.workspaceAbility.createForUser(user, workspace);
    if (
      ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Settings)
    ) {
      throw new ForbiddenException();
    }
  }

  private async findByIdOrThrow(announcementId: string, workspaceId: string) {
    const row = await this.db
      .selectFrom('announcements')
      .selectAll()
      .where('id', '=', announcementId)
      .where('workspaceId', '=', workspaceId)
      .executeTakeFirst();
    if (!row) {
      throw new NotFoundException('Announcement not found');
    }
    return row;
  }

  private validateWindow(
    startsAt: Date,
    endsAt: Date | null,
    storedEndsAt: Date | null,
    now: Date,
  ) {
    if (Number.isNaN(startsAt.getTime())) {
      throw new BadRequestException('Invalid startsAt date');
    }
    if (endsAt) {
      if (Number.isNaN(endsAt.getTime())) {
        throw new BadRequestException('Invalid endsAt date');
      }
      const endChanged =
        !storedEndsAt || endsAt.getTime() !== storedEndsAt.getTime();
      if (endChanged && endsAt.getTime() <= now.getTime()) {
        throw new BadRequestException('End time must be in the future');
      }
      if (endsAt.getTime() <= startsAt.getTime()) {
        throw new BadRequestException('End time must be after the start time');
      }
    }
  }

  private async findOverlapping(
    workspaceId: string,
    startsAt: Date,
    endsAt: Date | null,
    excludeId?: string,
  ) {
    return this.db
      .selectFrom('announcements')
      .select(['id', 'title', 'startsAt', 'endsAt'])
      .where('workspaceId', '=', workspaceId)
      .where('archivedAt', 'is', null)
      .$if(Boolean(excludeId), (qb) => qb.where('id', '!=', excludeId!))
      .$if(endsAt !== null, (qb) => qb.where('startsAt', '<', endsAt!))
      .where((eb) =>
        eb.or([eb('endsAt', 'is', null), eb('endsAt', '>', startsAt)]),
      )
      .execute();
  }
}
