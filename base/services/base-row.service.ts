import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { BaseProperties, BaseRows } from '@docmost/db/types/db';
import { User } from '@docmost/db/types/entity.types';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { Selectable, sql } from 'kysely';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import {
  canMoveWaitingTasks,
  dateKindOfProperty,
  planDependencyShift,
  readTimelineRangeFromValues,
  writeTimelineRangeToCells,
  type DependencyLink,
  type DependencyTaskRange,
  type TimelineRange,
  type TimelineRangeSource,
} from '@docmost/base-formula';
import {
  asJsonObject,
  BASE_LIMITS,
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
  RescheduleRowDto,
  UndoRescheduleDto,
  RowInfoDto,
  UpdateRowDto,
} from '../dto/base.dto';
import { BaseService } from './base.service';
import { BaseCellService } from './base-cell.service';
import { BaseFilterService } from './base-filter.service';
import { BaseFormulaService } from './base-formula.service';
import { BaseRelationService } from './base-relation.service';
import { BaseRelationQueryService } from './base-relation-query.service';
import { BaseWsService } from '../realtime/base-ws.service';

// JSON.stringify keeps key order, and Postgres jsonb reorders object keys, so
// cell comparisons must canonicalize before comparing.
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  return `{${entries
    .map(([key, v]) => `${JSON.stringify(key)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

/**
 * A drag that would move waiting tasks further than this is treated as a bad
 * drag and refused, per the documented timeline behaviour.
 */
const MAX_DEPENDENCY_SHIFT_DAYS = 3650;

/** Rows a single relation-preview batch resolves; matches the client's chunk. */
const EXPAND_ROW_LIMIT = BASE_LIMITS.relationIdsPerCall;

function exceedsDependencyShiftLimit(
  shifts: Map<string, TimelineRange>,
  ranges: ReadonlyMap<string, DependencyTaskRange | null>,
): boolean {
  for (const [rowId, shifted] of shifts) {
    const original = ranges.get(rowId);
    if (!original) continue;
    if (
      Math.abs(shifted.startDay - original.startDay) > MAX_DEPENDENCY_SHIFT_DAYS
    ) {
      return true;
    }
  }
  return false;
}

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
    private readonly cellService: BaseCellService,
    private readonly formulaService: BaseFormulaService,
    private readonly relationService: BaseRelationService,
    private readonly relationQuery: BaseRelationQueryService,
  ) {}

  /**
   * Adds the relation previews a cell renders, so a row list paints relation
   * cells and timeline dependencies without extra round trips.
   */
  private async withPreviews(
    rows: Selectable<BaseRows>[],
    properties: Selectable<BaseProperties>[],
    user: User,
  ): Promise<SerializedBaseRow[]> {
    const previews = await this.relationQuery.previews({ rows, properties, user });
    return rows.map((row) => {
      const serialized = serializeRow(row);
      const relations = previews[row.id];
      return relations ? { ...serialized, relations } : serialized;
    });
  }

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
        items: await this.withPreviews(items, properties, user),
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
      items: await this.withPreviews(result.items, properties, user),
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
      items: await this.withPreviews(items, properties, user),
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

    const properties = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .execute();

    const [serialized] = await this.withPreviews([row], properties, user);
    return serialized;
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
    const incomingCells = this.cellService.sanitize(properties, dto.cells);
    for (const [k, v] of Object.entries(incomingCells)) {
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

    const recomputed = await this.formulaService.recompute(dto.pageId, {
      rowIds: [inserted.id],
      silent: true,
    });
    const formulaCells = recomputed.updated[0]?.cells;

    const [row] = await this.withPreviews([inserted], properties, user);
    const serialized = {
      ...row,
      ...(formulaCells ? { cells: formulaCells } : {}),
    };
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

    const properties = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .execute();

    const cells = this.cellService.sanitize(properties, dto.cells);
    const currentCells = asJsonObject(current.cells);
    const afterCells: Record<string, unknown> = { ...currentCells };
    for (const [k, v] of Object.entries(cells)) {
      if (v === null || v === undefined) delete afterCells[k];
      else afterCells[k] = v;
    }

    const now = new Date();
    const patchExpr = toJsonb(cells);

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

    await this.relationService.applyCellChanges({
      pageId: dto.pageId,
      rowId: dto.rowId,
      properties,
      before: currentCells,
      after: afterCells,
      workspaceId: current.workspaceId,
    });

    const recomputed = await this.formulaService.recompute(dto.pageId, {
      rowIds: [dto.rowId],
      silent: true,
    });
    const formulaCells = recomputed.updated[0]?.cells;

    const [row] = await this.withPreviews([updated], properties, user);
    const serialized = {
      ...row,
      ...(formulaCells ? { cells: formulaCells } : {}),
    };
    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:row:updated',
      pageId: dto.pageId,
      rowId: dto.rowId,
      updatedCells: cells,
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

    await this.relationService.detachRows(dto.pageId, [dto.rowId]);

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

    await this.relationService.detachRows(dto.pageId, dto.rowIds);

    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:rows:deleted',
      pageId: dto.pageId,
      rowIds: dto.rowIds,
      requestId: dto.requestId ?? null,
    });
  }

  /**
   * Relation previews for a batch of rows. The socket layer asks for them after
   * a link change elsewhere so cells repaint without refetching whole lists.
   */
  async expandRows(dto: ExpandRowsDto, user: User) {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user);

    const rowIds = [...new Set(dto.rowIds)].slice(0, EXPAND_ROW_LIMIT);
    if (rowIds.length === 0) return { items: {} };

    const [properties, rows] = await Promise.all([
      this.db
        .selectFrom('baseProperties')
        .selectAll()
        .where('pageId', '=', dto.pageId)
        .where('deletedAt', 'is', null)
        .execute(),
      this.db
        .selectFrom('baseRows')
        .select(['id', 'cells'])
        .where('pageId', '=', dto.pageId)
        .where('deletedAt', 'is', null)
        .where('id', 'in', rowIds)
        .execute(),
    ]);

    const previews = await this.relationQuery.previews({
      rows,
      properties,
      user,
    });

    const items: Record<string, { relations: Record<string, unknown> }> = {};
    for (const row of rows) {
      const relations = previews[row.id];
      if (relations) items[row.id] = { relations };
    }
    return { items };
  }

  async reschedule(dto: RescheduleRowDto, user: User) {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const view = await this.db
      .selectFrom('baseViews')
      .selectAll()
      .where('id', '=', dto.viewId)
      .where('pageId', '=', dto.pageId)
      .executeTakeFirst();

    if (!view) {
      throw new NotFoundException('View not found');
    }

    const properties = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .execute();
    const propMap = new Map(properties.map((p) => [p.id, p]));

    dto.cells = this.cellService.sanitize(properties, dto.cells);

    const movedRow = await this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('id', '=', dto.rowId)
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!movedRow) {
      throw new NotFoundException('Row not found');
    }

    const timelineConfig = asJsonObject(view.config).timeline as
      | {
          datePropertyId?: string;
          endPropertyId?: string;
          dependencyPropertyId?: string;
          dependencyShift?: 'overlap' | 'keepGap' | 'none';
        }
      | undefined;

    const currentCells = asJsonObject(movedRow.cells);
    const patchedMovedCells: Record<string, unknown> = { ...currentCells };
    const movedBefore: Record<string, unknown> = {};
    const movedAfter: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(dto.cells ?? {})) {
      movedBefore[k] = currentCells[k] ?? null;
      if (v === null || v === undefined) {
        delete patchedMovedCells[k];
        movedAfter[k] = null;
      } else {
        patchedMovedCells[k] = v;
        movedAfter[k] = v;
      }
    }

    const now = new Date();

    // Pre-flight the dependency shift: a drag that would push waiting tasks an
    // implausible distance is refused outright, so nothing changes.
    const preflightShiftMode =
      timelineConfig?.dependencyShift === 'keepGap'
        ? 'keepGap'
        : timelineConfig?.dependencyShift === 'none'
          ? 'none'
          : 'overlap';
    const preflightStart = timelineConfig?.datePropertyId
      ? propMap.get(timelineConfig.datePropertyId)
      : undefined;
    const preflightEnd = timelineConfig?.endPropertyId
      ? propMap.get(timelineConfig.endPropertyId)
      : undefined;
    const preflightDep = timelineConfig?.dependencyPropertyId
      ? propMap.get(timelineConfig.dependencyPropertyId)
      : undefined;
    const preflightRelationId = preflightDep
      ? asJsonObject(preflightDep.typeOptions).relationId
      : undefined;

    if (
      preflightShiftMode !== 'none' &&
      preflightStart &&
      preflightDep &&
      typeof preflightRelationId === 'string'
    ) {
      const source: TimelineRangeSource = {
        start: {
          id: preflightStart.id,
          type: preflightStart.type,
          typeOptions: preflightStart.typeOptions,
        },
        ...(preflightEnd
          ? {
              end: {
                id: preflightEnd.id,
                type: preflightEnd.type,
                typeOptions: preflightEnd.typeOptions,
              },
            }
          : {}),
      };
      const beforeRange = readTimelineRangeFromValues(
        currentCells[preflightStart.id],
        preflightEnd ? currentCells[preflightEnd.id] : undefined,
        source,
        dto.timeZone,
      );
      const afterRange = readTimelineRangeFromValues(
        patchedMovedCells[preflightStart.id],
        preflightEnd ? patchedMovedCells[preflightEnd.id] : undefined,
        source,
        dto.timeZone,
      );

      if (
        afterRange &&
        canMoveWaitingTasks(preflightShiftMode, beforeRange, afterRange)
      ) {
        const rawLinks = await this.db
          .selectFrom('baseRowLinks')
          .select(['sourceRowId', 'targetRowId'])
          .where('relationId', '=', preflightRelationId)
          .execute();

        if (rawLinks.length > 0) {
          const allRows = await this.db
            .selectFrom('baseRows')
            .selectAll()
            .where('pageId', '=', dto.pageId)
            .where('deletedAt', 'is', null)
            .execute();
          const ranges = new Map<string, DependencyTaskRange | null>();
          const wholeDayShift =
            dateKindOfProperty(
              preflightStart.type,
              preflightStart.typeOptions,
            ) === 'date';
          for (const r of allRows) {
            const c = asJsonObject(r.cells);
            const range =
              r.id === dto.rowId
                ? afterRange
                : readTimelineRangeFromValues(
                    c[preflightStart.id],
                    preflightEnd ? c[preflightEnd.id] : undefined,
                    source,
                    dto.timeZone,
                  );
            ranges.set(r.id, range ? { ...range, wholeDayShift } : null);
          }

          const plan = planDependencyShift({
            movedId: dto.rowId,
            before: beforeRange,
            after: afterRange,
            ranges,
            links: rawLinks.map((l) => ({
              blockerId: l.targetRowId,
              waitingId: l.sourceRowId,
            })),
            mode: preflightShiftMode,
          });

          // Documented: a very large move is refused and nothing changes. The
          // bound lives here so it does not depend on the planner package.
          if (exceedsDependencyShiftLimit(plan.shifts, ranges)) {
            return {
              rows: [],
              moved: 0,
              loop: false,
              refused: true,
              updatedAt: now.toISOString(),
            };
          }
        }
      }
    }

    const updatedMoved = await this.db
      .updateTable('baseRows')
      .set({
        cells: sql`jsonb_set_many(cells, ${toJsonb(dto.cells ?? {})})`,
        lastUpdatedById: user.id,
        updatedAt: now,
      })
      .where('id', '=', dto.rowId)
      .where('pageId', '=', dto.pageId)
      .returningAll()
      .executeTakeFirstOrThrow();

    const serializedMoved = serializeRow(updatedMoved);
    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:row:updated',
      pageId: dto.pageId,
      rowId: dto.rowId,
      updatedCells: dto.cells ?? {},
      updatedAt: serializedMoved.updatedAt,
      lastUpdatedById: user.id,
      requestId: dto.requestId ?? null,
    });

    const resultRows: Array<{
      rowId: string;
      cells: Record<string, unknown>;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    }> = [
      {
        rowId: dto.rowId,
        cells: serializedMoved.cells,
        before: movedBefore,
        after: movedAfter,
      },
    ];

    let loop = false;
    const shiftMode =
      timelineConfig?.dependencyShift === 'keepGap'
        ? 'keepGap'
        : timelineConfig?.dependencyShift === 'none'
          ? 'none'
          : 'overlap';
    const startProp = timelineConfig?.datePropertyId
      ? propMap.get(timelineConfig.datePropertyId)
      : undefined;
    const endProp = timelineConfig?.endPropertyId
      ? propMap.get(timelineConfig.endPropertyId)
      : undefined;
    const depProp = timelineConfig?.dependencyPropertyId
      ? propMap.get(timelineConfig.dependencyPropertyId)
      : undefined;

    if (shiftMode !== 'none' && startProp && depProp) {
      const source: TimelineRangeSource = {
        start: {
          id: startProp.id,
          type: startProp.type,
          typeOptions: startProp.typeOptions,
        },
        ...(endProp
          ? {
              end: {
                id: endProp.id,
                type: endProp.type,
                typeOptions: endProp.typeOptions,
              },
            }
          : {}),
      };

      const beforeRange = readTimelineRangeFromValues(
        currentCells[startProp.id],
        endProp ? currentCells[endProp.id] : undefined,
        source,
        dto.timeZone,
      );
      const afterRange = readTimelineRangeFromValues(
        patchedMovedCells[startProp.id],
        endProp ? patchedMovedCells[endProp.id] : undefined,
        source,
        dto.timeZone,
      );

      const relationId = asJsonObject(depProp.typeOptions).relationId;
      if (
        afterRange &&
        typeof relationId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          relationId,
        ) &&
        canMoveWaitingTasks(shiftMode, beforeRange, afterRange)
      ) {
        const rawLinks = await this.db
          .selectFrom('baseRowLinks')
          .select(['sourceRowId', 'targetRowId'])
          .where('relationId', '=', relationId)
          .execute();

        const links: DependencyLink[] = rawLinks.map((l) => ({
          blockerId: l.targetRowId,
          waitingId: l.sourceRowId,
        }));

        if (links.length > 0) {
          const allRows = await this.db
            .selectFrom('baseRows')
            .selectAll()
            .where('pageId', '=', dto.pageId)
            .where('deletedAt', 'is', null)
            .execute();
          const rowMap = new Map(allRows.map((r) => [r.id, r]));

          const ranges = new Map<string, DependencyTaskRange | null>();
          for (const r of allRows) {
            const c = asJsonObject(r.cells);
            const range =
              r.id === dto.rowId
                ? afterRange
                : readTimelineRangeFromValues(
                    c[startProp.id],
                    endProp ? c[endProp.id] : undefined,
                    source,
                    dto.timeZone,
                  );
            if (!range) {
              ranges.set(r.id, null);
              continue;
            }
            const wholeDayShift =
              dateKindOfProperty(startProp.type, startProp.typeOptions) === 'date';
            ranges.set(r.id, { ...range, wholeDayShift });
          }

          const plan = planDependencyShift({
            movedId: dto.rowId,
            before: beforeRange,
            after: afterRange,
            ranges,
            links,
            mode: shiftMode,
          });
          loop = plan.loop;

          if (!plan.loop && plan.shifts.size > 0) {
            for (const [targetId, shiftedRange] of plan.shifts.entries()) {
              const targetRow = rowMap.get(targetId);
              if (!targetRow) continue;
              const targetCells = asJsonObject(targetRow.cells);
              const patch = writeTimelineRangeToCells(
                shiftedRange,
                targetCells,
                source,
                dto.timeZone,
              );
              if (!patch || Object.keys(patch).length === 0) continue;

              const targetBefore: Record<string, unknown> = {};
              const targetAfter: Record<string, unknown> = {};
              for (const [k, v] of Object.entries(patch)) {
                targetBefore[k] = targetCells[k] ?? null;
                targetAfter[k] = v ?? null;
              }

              const updatedTarget = await this.db
                .updateTable('baseRows')
                .set({
                  cells: sql`jsonb_set_many(cells, ${toJsonb(patch)})`,
                  lastUpdatedById: user.id,
                  updatedAt: now,
                })
                .where('id', '=', targetId)
                .where('pageId', '=', dto.pageId)
                .returningAll()
                .executeTakeFirstOrThrow();

              const serializedTarget = serializeRow(updatedTarget);
              this.baseRealtime.emitToBase(dto.pageId, {
                operation: 'base:row:updated',
                pageId: dto.pageId,
                rowId: targetId,
                updatedCells: patch,
                updatedAt: serializedTarget.updatedAt,
                lastUpdatedById: user.id,
                requestId: dto.requestId ?? null,
              });

              resultRows.push({
                rowId: targetId,
                cells: serializedTarget.cells,
                before: targetBefore,
                after: targetAfter,
              });
            }
          }
        }
      }
    }

    const touchedRowIds = resultRows.map((row) => row.rowId);
    const recomputed = await this.formulaService.recompute(dto.pageId, {
      rowIds: touchedRowIds,
      timeZone: dto.timeZone,
      silent: true,
    });
    if (recomputed.updated.length > 0) {
      const byId = new Map(recomputed.updated.map((u) => [u.rowId, u.cells]));
      for (const row of resultRows) {
        const cells = byId.get(row.rowId);
        if (cells) row.cells = cells;
      }
    }

    return {
      rows: resultRows,
      moved: resultRows.length - 1,
      loop,
      updatedAt: now.toISOString(),
    };
  }

  async undoReschedule(dto: UndoRescheduleDto, user: User) {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const now = new Date();
    const restoredRows: Array<{ rowId: string; cells: Record<string, unknown> }> = [];
    let restored = 0;
    let skipped = 0;

    for (const item of dto.rows ?? []) {
      const current = await this.db
        .selectFrom('baseRows')
        .selectAll()
        .where('id', '=', item.rowId)
        .where('pageId', '=', dto.pageId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();

      if (!current) {
        skipped++;
        continue;
      }

      const currentCells = asJsonObject(current.cells);
      const unchanged = Object.entries(item.after ?? {}).every(
        ([k, expected]) =>
          canonicalJson(currentCells[k] ?? null) ===
          canonicalJson(expected ?? null),
      );

      if (!unchanged) {
        skipped++;
        continue;
      }

      const patch = item.before ?? {};
      const updated = await this.db
        .updateTable('baseRows')
        .set({
          cells: sql`jsonb_set_many(cells, ${toJsonb(patch)})`,
          lastUpdatedById: user.id,
          updatedAt: now,
        })
        .where('id', '=', item.rowId)
        .where('pageId', '=', dto.pageId)
        .returningAll()
        .executeTakeFirstOrThrow();

      const serialized = serializeRow(updated);
      this.baseRealtime.emitToBase(dto.pageId, {
        operation: 'base:row:updated',
        pageId: dto.pageId,
        rowId: item.rowId,
        updatedCells: patch,
        updatedAt: serialized.updatedAt,
        lastUpdatedById: user.id,
        requestId: dto.requestId ?? null,
      });

      restored++;
      restoredRows.push({ rowId: item.rowId, cells: serialized.cells });
    }

    return {
      rows: restoredRows,
      restored,
      skipped,
      updatedAt: now.toISOString(),
    };
  }
}
