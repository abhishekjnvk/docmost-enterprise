import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { BaseProperties, BaseRows } from '@docmost/db/types/db';
import { User } from '@docmost/db/types/entity.types';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { Selectable, sql } from 'kysely';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import {
  asJsonObject,
  FilterNode,
  RowReferences,
  SerializedBaseRow,
  toJsonb,
  UserRef,
  ViewerDateContext,
} from '../base.types';
import {
  CreateRowDto,
  DeleteRowDto,
  DeleteRowsDto,
  ExpandRowsDto,
  ListCalendarRowsDto,
  ListRowsDto,
  ReorderRowDto,
  RowInfoDto,
  UpdateRowDto,
} from '../dto/base.dto';
import { BaseService } from './base.service';
import { BaseFilterService } from './base-filter.service';
import { BaseWsService } from '../realtime/base-ws.service';

export function serializeRow(row: Selectable<BaseRows>): SerializedBaseRow {
  return {
    id: row.id,
    pageId: row.pageId,
    cells: asJsonObject(row.cells),
    position: row.position,
    creatorId: row.creatorId ?? null,
    lastUpdatedById: row.lastUpdatedById ?? null,
    workspaceId: row.workspaceId,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

@Injectable()
export class BaseRowService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly baseService: BaseService,
    private readonly filterService: BaseFilterService,
    private readonly baseRealtime: BaseWsService,
  ) {}

  private async buildReferences(
    rows: Selectable<BaseRows>[],
    properties: Selectable<BaseProperties>[],
    user: User,
  ): Promise<RowReferences> {
    const userIds = new Set<string>();
    const pageIds = new Set<string>();

    const personProps = properties.filter((p) => p.type === 'person');
    const pageProps = properties.filter((p) => p.type === 'page');
    const includeAuditUsers = properties.some(
      (p) => p.type === 'createdBy' || p.type === 'lastEditedBy',
    );

    for (const row of rows) {
      if (includeAuditUsers) {
        if (row.creatorId) userIds.add(row.creatorId);
        if (row.lastUpdatedById) userIds.add(row.lastUpdatedById);
      }
      const cells = asJsonObject(row.cells);
      for (const prop of personProps) {
        const val = cells[prop.id];
        if (Array.isArray(val)) {
          for (const id of val) if (typeof id === 'string') userIds.add(id);
        } else if (typeof val === 'string') {
          userIds.add(val);
        }
      }
      for (const prop of pageProps) {
        const val = cells[prop.id];
        if (Array.isArray(val)) {
          for (const id of val) if (typeof id === 'string') pageIds.add(id);
        } else if (typeof val === 'string') {
          pageIds.add(val);
        }
      }
    }

    const usersMap: Record<string, UserRef> = {};
    if (userIds.size > 0) {
      const users = await this.db
        .selectFrom('users')
        .select(['id', 'name', 'avatarUrl'])
        .where('id', 'in', Array.from(userIds))
        .execute();
      for (const u of users) {
        usersMap[u.id] = {
          id: u.id,
          name: u.name ?? null,
          avatarUrl: u.avatarUrl ?? null,
        };
      }
    }

    const pagesMap: RowReferences['pages'] = {};
    if (pageIds.size > 0) {
      const expanded = await this.baseService.expandPages(
        Array.from(pageIds),
        user,
      );
      for (const p of expanded.items) {
        pagesMap[p.id] = p;
      }
    }

    return { users: usersMap, pages: pagesMap };
  }

  async list(dto: ListRowsDto, user: User) {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user);

    const properties = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .execute();

    const propMap = new Map(properties.map((p) => [p.id, p]));
    const viewer: ViewerDateContext = {
      timeZone: dto.timeZone,
      weekStart: dto.weekStart,
      today: dto.today,
    };

    const whereExpr = this.filterService.buildWhereExpression(
      dto.filter as FilterNode | undefined,
      propMap,
      viewer,
    );

    const limit = dto.limit ?? 100;

    if (dto.sorts && dto.sorts.length > 0) {
      const offset = dto.cursor ? Number(Buffer.from(dto.cursor, 'base64url').toString('utf8')) || 0 : 0;
      let query = this.db
        .selectFrom('baseRows')
        .selectAll()
        .where('pageId', '=', dto.pageId)
        .where('deletedAt', 'is', null);

      if (whereExpr) {
        query = query.where(whereExpr);
      }

      for (const sort of dto.sorts) {
        const prop = propMap.get(sort.propertyId);
        if (!prop) continue;
        const dir = sort.direction === 'desc' ? 'desc' : 'asc';
        if (prop.type === 'createdAt') {
          query = query.orderBy('createdAt', dir);
        } else if (prop.type === 'lastEditedAt') {
          query = query.orderBy('updatedAt', dir);
        } else if (prop.type === 'number') {
          query = query.orderBy(
            sql`base_cell_numeric(base_rows.cells, ${prop.id})`,
            dir,
          );
        } else if (prop.type === 'date') {
          query = query.orderBy(
            sql`base_cell_timestamptz(jsonb_build_object('d', CASE WHEN jsonb_typeof(base_rows.cells -> ${prop.id}) = 'object' THEN (base_rows.cells -> ${prop.id} ->> 'start') ELSE base_cell_text(base_rows.cells, ${prop.id}) END), 'd')`,
            dir,
          );
        } else if (prop.type === 'checkbox') {
          query = query.orderBy(
            sql`coalesce(base_cell_bool(base_rows.cells, ${prop.id}), false)`,
            dir,
          );
        } else {
          query = query.orderBy(
            sql`base_cell_text(base_rows.cells, ${prop.id})`,
            dir,
          );
        }
      }

      query = query
        .orderBy('position', (ob) => ob.collate('C').asc())
        .orderBy('id', 'asc');

      const fetched = await query.limit(limit + 1).offset(offset).execute();
      const hasNextPage = fetched.length > limit;
      const items = hasNextPage ? fetched.slice(0, limit) : fetched;
      const nextCursor = hasNextPage
        ? Buffer.from(String(offset + limit), 'utf8').toString('base64url')
        : null;

      const references = await this.buildReferences(items, properties, user);
      return {
        items: items.map(serializeRow),
        references,
        meta: {
          limit,
          hasNextPage,
          hasPrevPage: offset > 0,
          nextCursor,
          timeZone: dto.timeZone,
        },
      };
    }

    let query = this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null);

    if (whereExpr) {
      query = query.where(whereExpr);
    }

    const result = await executeWithCursorPagination(query, {
      perPage: limit,
      cursor: dto.cursor,
      fields: [
        { expression: sql<string>`position COLLATE "C"`, direction: 'asc', key: 'position' },
        { expression: 'id', direction: 'asc' },
      ] as const,
      parseCursor: (c: any) => ({ position: c.position, id: c.id }),
    });

    const references = await this.buildReferences(result.items, properties, user);
    return {
      items: result.items.map(serializeRow),
      references,
      meta: {
        ...result.meta,
        timeZone: dto.timeZone,
      },
    };
  }

  async listCalendar(dto: ListCalendarRowsDto, user: User) {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user);

    const properties = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .execute();

    const propMap = new Map(properties.map((p) => [p.id, p]));
    const viewer: ViewerDateContext = {
      timeZone: dto.timeZone,
      weekStart: dto.weekStart,
      today: dto.today,
    };

    const whereExpr = this.filterService.buildWhereExpression(
      dto.filter as FilterNode | undefined,
      propMap,
      viewer,
    );

    const limit = dto.limit ?? 1000;
    const dateProp = propMap.get(dto.propertyId);

    let query = this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null);

    if (whereExpr) query = query.where(whereExpr);

    if (dateProp) {
      if (dateProp.type === 'createdAt') {
        query = query
          .where('createdAt', '>=', new Date(dto.from))
          .where('createdAt', '<=', new Date(dto.to));
      } else if (dateProp.type === 'lastEditedAt') {
        query = query
          .where('updatedAt', '>=', new Date(dto.from))
          .where('updatedAt', '<=', new Date(dto.to));
      } else {
        const startExpr = sql`CASE WHEN jsonb_typeof(base_rows.cells -> ${dateProp.id}) = 'object' THEN (base_rows.cells -> ${dateProp.id} ->> 'start') ELSE base_cell_text(base_rows.cells, ${dateProp.id}) END`;
        const tsExpr = sql`base_cell_timestamptz(jsonb_build_object('d', ${startExpr}), 'd')`;
        query = query.where(
          sql<boolean>`(${tsExpr} IS NOT NULL AND ${tsExpr} >= ${dto.from}::timestamptz AND ${tsExpr} <= ${dto.to}::timestamptz)`,
        );
      }
    }

    const rows = await query
      .orderBy('position', (ob) => ob.collate('C').asc())
      .orderBy('id', 'asc')
      .limit(limit + 1)
      .execute();

    const truncated = rows.length > limit;
    const items = truncated ? rows.slice(0, limit) : rows;
    const references = await this.buildReferences(items, properties, user);

    return {
      items: items.map(serializeRow),
      references,
      meta: {
        total: items.length,
        truncated,
        timeZone: dto.timeZone ?? 'UTC',
      },
    };
  }

  async info(dto: RowInfoDto, user: User) {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user);

    const row = await this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('id', '=', dto.rowId)
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!row) {
      throw new NotFoundException('Row not found');
    }

    return serializeRow(row);
  }

  async create(dto: CreateRowDto, user: User) {
    const { page } = await this.baseService.getAuthorizedBasePage(
      dto.pageId,
      user,
      true,
    );

    const properties = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .execute();

    let position = dto.position;
    if (!position) {
      if (dto.afterRowId) {
        const anchor = await this.db
          .selectFrom('baseRows')
          .select('position')
          .where('id', '=', dto.afterRowId)
          .where('pageId', '=', dto.pageId)
          .where('deletedAt', 'is', null)
          .executeTakeFirst();

        if (anchor) {
          const nextRow = await this.db
            .selectFrom('baseRows')
            .select('position')
            .where('pageId', '=', dto.pageId)
            .where('deletedAt', 'is', null)
            .where(sql<boolean>`position COLLATE "C" > ${anchor.position}::text COLLATE "C"`)
            .orderBy('position', (ob) => ob.collate('C').asc())
            .limit(1)
            .executeTakeFirst();

          position = generateJitteredKeyBetween(
            anchor.position,
            nextRow?.position ?? null,
          );
        }
      }

      if (!position) {
        const lastRow = await this.db
          .selectFrom('baseRows')
          .select('position')
          .where('pageId', '=', dto.pageId)
          .where('deletedAt', 'is', null)
          .orderBy('position', (ob) => ob.collate('C').desc())
          .limit(1)
          .executeTakeFirst();

        position = generateJitteredKeyBetween(lastRow?.position ?? null, null);
      }
    }

    const cells: Record<string, unknown> = {};
    for (const prop of properties) {
      const defVal = (prop.typeOptions as any)?.defaultValue;
      if (defVal !== undefined && defVal !== null) {
        cells[prop.id] = defVal;
      }
    }
    for (const [k, v] of Object.entries(dto.cells ?? {})) {
      if (v === null || v === undefined) {
        delete cells[k];
      } else {
        cells[k] = v;
      }
    }

    const inserted = await this.db
      .insertInto('baseRows')
      .values({
        pageId: dto.pageId,
        cells: toJsonb(cells),
        position,
        creatorId: user.id,
        lastUpdatedById: user.id,
        workspaceId: page.workspaceId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    const serialized = serializeRow(inserted);
    const references = await this.buildReferences([inserted], properties, user);

    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:row:created',
      pageId: dto.pageId,
      row: serialized,
      references,
      requestId: dto.requestId ?? null,
    });

    return serialized;
  }

  async update(dto: UpdateRowDto, user: User) {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const current = await this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('id', '=', dto.rowId)
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!current) {
      throw new NotFoundException('Row not found');
    }

    const now = new Date();
    const patchExpr = toJsonb(dto.cells ?? {});

    const updated = await this.db
      .updateTable('baseRows')
      .set({
        cells: sql`jsonb_set_many(cells, ${patchExpr})`,
        ...(dto.position !== undefined ? { position: dto.position } : {}),
        lastUpdatedById: user.id,
        updatedAt: now,
      })
      .where('id', '=', dto.rowId)
      .where('pageId', '=', dto.pageId)
      .returningAll()
      .executeTakeFirstOrThrow();

    const serialized = serializeRow(updated);
    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:row:updated',
      pageId: dto.pageId,
      rowId: dto.rowId,
      updatedCells: dto.cells ?? {},
      updatedAt: serialized.updatedAt,
      lastUpdatedById: user.id,
      requestId: dto.requestId ?? null,
    });

    if (dto.position !== undefined && dto.position !== current.position) {
      this.baseRealtime.emitToBase(dto.pageId, {
        operation: 'base:row:reordered',
        pageId: dto.pageId,
        rowId: dto.rowId,
        position: dto.position,
        requestId: dto.requestId ?? null,
      });
    }

    return serialized;
  }

  async reorder(dto: ReorderRowDto, user: User): Promise<void> {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const updated = await this.db
      .updateTable('baseRows')
      .set({
        position: dto.position,
        lastUpdatedById: user.id,
        updatedAt: new Date(),
      })
      .where('id', '=', dto.rowId)
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .returning('id')
      .executeTakeFirst();

    if (!updated) {
      throw new NotFoundException('Row not found');
    }

    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:row:reordered',
      pageId: dto.pageId,
      rowId: dto.rowId,
      position: dto.position,
      requestId: dto.requestId ?? null,
    });
  }

  async delete(dto: DeleteRowDto, user: User): Promise<void> {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const deleted = await this.db
      .updateTable('baseRows')
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where('id', '=', dto.rowId)
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .returning('id')
      .executeTakeFirst();

    if (!deleted) {
      throw new NotFoundException('Row not found');
    }

    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:row:deleted',
      pageId: dto.pageId,
      rowId: dto.rowId,
      requestId: dto.requestId ?? null,
    });
  }

  async deleteMany(dto: DeleteRowsDto, user: User): Promise<void> {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);
    if (!dto.rowIds.length) return;

    await this.db
      .updateTable('baseRows')
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where('pageId', '=', dto.pageId)
      .where('id', 'in', dto.rowIds)
      .where('deletedAt', 'is', null)
      .execute();

    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:rows:deleted',
      pageId: dto.pageId,
      rowIds: dto.rowIds,
      requestId: dto.requestId ?? null,
    });
  }

  async expandRows(dto: ExpandRowsDto, user: User) {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user);
    return { items: {} };
  }
}
