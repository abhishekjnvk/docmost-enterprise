import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { User } from '@docmost/db/types/entity.types';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import { asJsonObject, SerializedBaseView, toJsonb } from '../base.types';
import { CreateViewDto, DeleteViewDto, UpdateViewDto } from '../dto/base.dto';
import { BaseService, serializeView } from './base.service';
import type { CardFieldCandidate } from './base-view-fields';
import { BaseWsService } from '../realtime/base-ws.service';

function applyConfigPatch(
  existing: Record<string, unknown> | undefined,
  patch: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(existing ?? {}) };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null) {
      delete merged[key];
    } else if (value === undefined) {
      continue;
    } else if (
      (key === 'calendar' || key === 'timeline' || key === 'kanban') &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      const prevNested =
        typeof merged[key] === 'object' && merged[key] !== null
          ? (merged[key] as Record<string, unknown>)
          : {};
      const nextNested: Record<string, unknown> = { ...prevNested };
      for (const [nk, nv] of Object.entries(value as Record<string, unknown>)) {
        if (nv === null) delete nextNested[nk];
        else if (nv !== undefined) nextNested[nk] = nv;
      }
      merged[key] = nextNested;
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

@Injectable()
export class BaseViewService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly baseService: BaseService,
    private readonly baseRealtime: BaseWsService,
  ) {}

  async list(pageId: string, user: User): Promise<SerializedBaseView[]> {
    await this.baseService.getAuthorizedBasePage(pageId, user);

    const views = await this.db
      .selectFrom('baseViews')
      .selectAll()
      .where('pageId', '=', pageId)
      .orderBy('position', (ob) => ob.collate('C').asc())
      .orderBy('id', 'asc')
      .execute();

    const properties = await this.selectFieldCandidates(pageId);
    return views.map((view) => serializeView(view, properties));
  }

  /**
   * The properties a card view falls back to for its fields, in base order.
   * Card views that picked fields keep them; see `viewWithDefaultFields`.
   */
  private selectFieldCandidates(pageId: string): Promise<CardFieldCandidate[]> {
    return this.db
      .selectFrom('baseProperties')
      .select(['id', 'type', 'isPrimary'])
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .orderBy('position', (ob) => ob.collate('C').asc())
      .execute();
  }

  async create(dto: CreateViewDto, user: User): Promise<SerializedBaseView> {
    const { page } = await this.baseService.getAuthorizedBasePage(
      dto.pageId,
      user,
      true,
    );

    const lastView = await this.db
      .selectFrom('baseViews')
      .select('position')
      .where('pageId', '=', dto.pageId)
      .orderBy('position', (ob) => ob.collate('C').desc())
      .limit(1)
      .executeTakeFirst();

    const position = generateJitteredKeyBetween(
      lastView?.position ?? null,
      null,
    );

    const viewType = dto.type ?? 'table';
    let config: Record<string, unknown> = { ...(dto.config ?? {}) };

    if (viewType === 'kanban' && !config.groupByPropertyId) {
      const groupable = await this.db
        .selectFrom('baseProperties')
        .select('id')
        .where('pageId', '=', dto.pageId)
        .where('deletedAt', 'is', null)
        .where('type', 'in', ['status', 'select'])
        .orderBy('position', (ob) => ob.collate('C').asc())
        .limit(1)
        .executeTakeFirst();
      if (groupable) {
        config = { ...config, groupByPropertyId: groupable.id };
      }
    }

    const inserted = await this.db
      .insertInto('baseViews')
      .values({
        pageId: dto.pageId,
        name: dto.name.trim() || 'View',
        type: viewType,
        position,
        config: toJsonb(config),
        workspaceId: page.workspaceId,
        creatorId: user.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    const properties = await this.selectFieldCandidates(dto.pageId);
    const serialized = serializeView(inserted, properties);
    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:view:created',
      pageId: dto.pageId,
      view: serialized,
    });

    return serialized;
  }

  async update(dto: UpdateViewDto, user: User): Promise<SerializedBaseView> {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const current = await this.db
      .selectFrom('baseViews')
      .selectAll()
      .where('id', '=', dto.viewId)
      .where('pageId', '=', dto.pageId)
      .executeTakeFirst();

    if (!current) {
      throw new NotFoundException('View not found');
    }

    const updates: Record<string, unknown> = {
      updatedAt: new Date(),
    };
    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      if (!trimmed) throw new BadRequestException('View name cannot be empty');
      updates.name = trimmed;
    }
    if (dto.type !== undefined) updates.type = dto.type;
    if (dto.position !== undefined) updates.position = dto.position;
    if (dto.config !== undefined) {
      const nextConfig = applyConfigPatch(
        asJsonObject(current.config),
        dto.config,
      );
      updates.config = toJsonb(nextConfig);
    }

    const updated = await this.db
      .updateTable('baseViews')
      .set(updates as any)
      .where('id', '=', dto.viewId)
      .where('pageId', '=', dto.pageId)
      .returningAll()
      .executeTakeFirstOrThrow();

    const properties = await this.selectFieldCandidates(dto.pageId);
    const serialized = serializeView(updated, properties);
    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:view:updated',
      pageId: dto.pageId,
      view: serialized,
    });

    return serialized;
  }

  async delete(dto: DeleteViewDto, user: User): Promise<void> {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const views = await this.db
      .selectFrom('baseViews')
      .select('id')
      .where('pageId', '=', dto.pageId)
      .execute();

    if (views.length <= 1) {
      throw new BadRequestException('Cannot delete the last view');
    }

    const deleted = await this.db
      .deleteFrom('baseViews')
      .where('id', '=', dto.viewId)
      .where('pageId', '=', dto.pageId)
      .returning('id')
      .executeTakeFirst();

    if (!deleted) {
      throw new NotFoundException('View not found');
    }

    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:view:deleted',
      pageId: dto.pageId,
      viewId: dto.viewId,
    });
  }
}
