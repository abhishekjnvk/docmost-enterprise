import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { BaseProperties } from '@docmost/db/types/db';
import { User } from '@docmost/db/types/entity.types';
import { Selectable, sql } from 'kysely';
import {
  BASE_LIMITS,
  RelationPreview,
  RelationPreviewRow,
  RowRelations,
  asJsonObject,
} from '../base.types';
import {
  ListRelationRowsDto,
  RelationTargetsDto,
  ResolveRelationRowsDto,
  SuggestRelationRowsDto,
} from '../dto/base.dto';
import { BaseService } from './base.service';

type AnyProperty = Selectable<BaseProperties>;
type AnyRow = { id: string; cells: unknown };

/** Titles listed in a relation cell before the overflow count takes over. */
const PREVIEW_ROWS = BASE_LIMITS.relationPreviewRows;
/** Rows a relation picker asks for per page. */
const DEFAULT_LIMIT = 50;
/** Bases the relation target picker offers at once. */
const TARGET_LIMIT = 20;

export type RelationTarget = {
  id: string;
  title: string;
  icon: string | null;
  slugId: string;
  spaceId: string;
  spaceName: string;
  spaceSlug: string;
};

type RelatedBaseState =
  | { readable: true; titles: Map<string, string>; canEdit: boolean }
  | { readable: false; deleted: boolean };

type PageMeta = {
  hasNextPage: boolean;
  hasPrevPage: boolean;
  nextCursor: string | null;
  prevCursor: string | null;
  limit: number;
};

/** A relation property resolved against the base it belongs to. */
export type RelationPropertyContext = {
  property: AnyProperty;
  targetBaseId: string;
  allowMultiple: boolean;
  inversePropertyId: string | null;
};

function idsOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((id): id is string => typeof id === 'string');
  }
  // single-value relation cells written before lists were stored
  return typeof value === 'string' ? [value] : [];
}

function stringOption(options: unknown, key: string): string | null {
  const value = asJsonObject(options)[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function encodeOffset(offset: number): string {
  return Buffer.from(String(offset), 'utf8').toString('base64url');
}

function decodeOffset(cursor?: string): number {
  if (!cursor) return 0;
  const offset = Number(Buffer.from(cursor, 'base64url').toString('utf8'));
  return Number.isInteger(offset) && offset > 0 ? offset : 0;
}

/**
 * Reads relation links for the UI: the previews a cell renders, the rows a
 * picker offers, and the bases a relation can point at.
 *
 * Cell values hold the linked row ids, so the previews and the picker lists are
 * built from cells and only the titles are resolved from the other base.
 */
@Injectable()
export class BaseRelationQueryService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly baseService: BaseService,
  ) {}

  /**
   * Resolves the relation property and the base it belongs to, and checks the
   * caller may read (or edit) that base.
   */
  async context(
    pageId: string,
    propertyId: string,
    user: User,
    requireEdit = false,
  ): Promise<RelationPropertyContext> {
    await this.baseService.getAuthorizedBasePage(pageId, user, requireEdit);

    const property = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('id', '=', propertyId)
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!property || property.type !== 'relation') {
      throw new NotFoundException('Relation property not found');
    }

    const targetBaseId = stringOption(property.typeOptions, 'targetBaseId');
    if (!targetBaseId) {
      throw new NotFoundException('Related base not found');
    }

    return {
      property,
      targetBaseId,
      allowMultiple: asJsonObject(property.typeOptions).allowMultiple !== false,
      inversePropertyId: stringOption(property.typeOptions, 'inversePropertyId'),
    };
  }

  /**
   * Previews for every relation property of `rows`, keyed by row id.
   *
   * A preview is always present, even for a cell with no links: the grid keeps
   * a relation cell read-only until its preview arrives, so an empty cell would
   * otherwise never open. Rows the viewer cannot open are flagged instead of
   * resolved so no title leaks.
   */
  async previews(args: {
    rows: AnyRow[];
    properties: AnyProperty[];
    user: User;
  }): Promise<Record<string, RowRelations>> {
    const relationProps = args.properties.filter((p) => p.type === 'relation');
    if (relationProps.length === 0 || args.rows.length === 0) return {};

    // one access check and title lookup per related base, shared by every cell
    const idsByBase = new Map<string, string[]>();
    for (const prop of relationProps) {
      const targetBaseId = stringOption(prop.typeOptions, 'targetBaseId');
      if (!targetBaseId) continue;
      const ids = idsByBase.get(targetBaseId) ?? [];
      for (const row of args.rows) {
        ids.push(...idsOf(asJsonObject(row.cells)[prop.id]));
      }
      idsByBase.set(targetBaseId, ids);
    }

    const stateByBase = new Map<string, RelatedBaseState>();
    for (const [baseId, ids] of idsByBase) {
      stateByBase.set(
        baseId,
        await this.relatedBaseState(baseId, [...new Set(ids)], args.user),
      );
    }

    const out: Record<string, RowRelations> = {};
    for (const row of args.rows) {
      const cells = asJsonObject(row.cells);
      const previews: RowRelations = {};

      for (const prop of relationProps) {
        const targetBaseId = stringOption(prop.typeOptions, 'targetBaseId');
        const ids = idsOf(cells[prop.id]);
        if (!targetBaseId) {
          previews[prop.id] = { count: ids.length, rows: [] };
          continue;
        }

        const state = stateByBase.get(targetBaseId);
        if (!state || !state.readable) {
          // the related base is missing, trashed, or the viewer cannot open it
          previews[prop.id] = {
            count: 0,
            rows: [],
            restricted: true,
            ...(!state || (state.readable === false && state.deleted)
              ? { deleted: true as const }
              : {}),
          };
          continue;
        }

        const resolved = ids.filter((id) => state.titles.has(id));
        previews[prop.id] = {
          count: resolved.length,
          rows: resolved.slice(0, PREVIEW_ROWS).map((id) => ({
            id,
            title: state.titles.get(id) ?? '',
          })),
          permissions: { canEdit: state.canEdit },
        };
      }

      out[row.id] = previews;
    }

    return out;
  }

  /** Linked rows of one cell, searched and paginated. */
  async list(dto: ListRelationRowsDto, user: User): Promise<{
    items: RelationPreviewRow[];
    meta: PageMeta;
  }> {
    const { property, targetBaseId } = await this.context(
      dto.pageId,
      dto.propertyId,
      user,
    );
    await this.assertRelatedBaseReadable(targetBaseId, user);

    const linkedIds = await this.linkedIds(dto.pageId, dto.rowId, property.id);
    if (linkedIds.length === 0) {
      return { items: [], meta: emptyPage(dto.limit ?? DEFAULT_LIMIT) };
    }

    return this.targetRows({
      targetBaseId,
      includeIds: linkedIds,
      query: dto.query,
      cursor: dto.cursor,
      limit: dto.limit ?? DEFAULT_LIMIT,
      orderByLinked: linkedIds,
    });
  }

  /** Rows of the related base that the cell may link to. */
  async suggest(dto: SuggestRelationRowsDto, user: User): Promise<{
    items: RelationPreviewRow[];
    meta: PageMeta;
  }> {
    const { property, targetBaseId } = await this.context(
      dto.pageId,
      dto.propertyId,
      user,
    );
    await this.assertRelatedBaseReadable(targetBaseId, user);

    const exclude = dto.rowId
      ? await this.linkedIds(dto.pageId, dto.rowId, property.id)
      : [];

    return this.targetRows({
      targetBaseId,
      excludeIds: exclude,
      query: dto.query,
      cursor: dto.cursor,
      limit: dto.limit ?? DEFAULT_LIMIT,
    });
  }

  /** Titles for a handful of linked ids, used by relation filter chips. */
  async resolve(
    dto: ResolveRelationRowsDto,
    user: User,
  ): Promise<{ items: RelationPreviewRow[] }> {
    const { targetBaseId } = await this.context(
      dto.pageId,
      dto.propertyId,
      user,
    );
    await this.assertRelatedBaseReadable(targetBaseId, user);

    if (dto.rowIds.length === 0) return { items: [] };

    const titles = await this.baseService.rowTitles(targetBaseId, dto.rowIds);
    return {
      items: dto.rowIds
        .filter((id) => titles.has(id))
        .map((id) => ({ id, title: titles.get(id) ?? '' })),
    };
  }

  /** Bases the viewer can point a new relation at. */
  async targets(dto: RelationTargetsDto, user: User): Promise<{
    items: RelationTarget[];
  }> {
    const query = dto.query?.trim();
    let candidates = this.db
      .selectFrom('pages')
      .select(['id'])
      .where('workspaceId', '=', user.workspaceId)
      .where('isBase', '=', true)
      .where('deletedAt', 'is', null);

    if (query) {
      candidates = candidates.where(
        sql<boolean>`coalesce(pages.title, '') ILIKE ${`%${escapeLike(query)}%`}`,
      );
    }

    const found = await candidates
      .orderBy(sql`coalesce(pages.title, '') COLLATE "C" asc`)
      .orderBy('pages.id', 'asc')
      .limit(TARGET_LIMIT * 4)
      .execute();

    // expandPages applies the viewer's space and page permissions
    const readable = await this.baseService.expandPages(
      found.map((page) => page.id),
      user,
    );

    const byId = new Map(readable.items.map((page) => [page.id, page]));
    const items: RelationTarget[] = [];
    for (const candidate of found) {
      const page = byId.get(candidate.id);
      if (!page) continue;
      items.push({
        id: page.id,
        title: page.title ?? '',
        icon: page.icon ?? null,
        slugId: page.slugId,
        spaceId: page.spaceId,
        spaceName: page.space?.name ?? '',
        spaceSlug: page.space?.slug ?? '',
      });
      if (items.length >= TARGET_LIMIT) break;
    }

    return { items };
  }

  /** Ids currently linked in one cell, in stored order. */
  async linkedIds(
    pageId: string,
    rowId: string,
    propertyId: string,
  ): Promise<string[]> {
    const row = await this.db
      .selectFrom('baseRows')
      .select(['id', 'cells'])
      .where('id', '=', rowId)
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!row) throw new NotFoundException('Row not found');
    return idsOf(asJsonObject(row.cells)[propertyId]);
  }

  /**
   * Whether the viewer can open a related base, the titles of `ids` in it, and
   * whether they may edit it (which gates linking from a cell).
   */
  private async relatedBaseState(
    targetBaseId: string,
    ids: string[],
    user: User,
  ): Promise<RelatedBaseState> {
    const page = await this.db
      .selectFrom('pages')
      .select(['id', 'isBase', 'deletedAt'])
      .where('id', '=', targetBaseId)
      .executeTakeFirst();

    if (!page || !page.isBase || page.deletedAt !== null) {
      return { readable: false, deleted: true };
    }

    let canEdit = false;
    try {
      await this.baseService.getAuthorizedBasePage(targetBaseId, user, true);
      canEdit = true;
    } catch {
      try {
        await this.baseService.getAuthorizedBasePage(targetBaseId, user);
      } catch {
        return { readable: false, deleted: false };
      }
    }

    const titles = ids.length
      ? await this.baseService.rowTitles(targetBaseId, ids)
      : new Map<string, string>();

    return { readable: true, titles, canEdit };
  }

  private async assertRelatedBaseReadable(
    targetBaseId: string,
    user: User,
  ): Promise<void> {
    try {
      await this.baseService.getAuthorizedBasePage(targetBaseId, user);
    } catch {
      throw new ForbiddenException('No access to the related base');
    }
  }

  private async targetRows(args: {
    targetBaseId: string;
    includeIds?: string[];
    excludeIds?: string[];
    query?: string;
    cursor?: string;
    limit: number;
    /** keeps the stored order of includeIds, so a picker matches its cell */
    orderByLinked?: string[];
  }): Promise<{ items: RelationPreviewRow[]; meta: PageMeta }> {
    const limit = args.limit;
    const primaryId = await this.primaryPropertyId(args.targetBaseId);
    const titleExpr = primaryId
      ? sql<string>`base_cell_text(base_rows.cells, ${primaryId})`
      : sql<string>`''`;

    const offset = decodeOffset(args.cursor);
    let query = this.db
      .selectFrom('baseRows')
      .select(['id', sql<string>`coalesce(${titleExpr}, '')`.as('title')])
      .where('pageId', '=', args.targetBaseId)
      .where('deletedAt', 'is', null);

    if (args.includeIds) {
      if (args.includeIds.length === 0) {
        return { items: [], meta: emptyPage(limit) };
      }
      query = query.where('id', 'in', args.includeIds);
    }
    if (args.excludeIds?.length) {
      query = query.where('id', 'not in', args.excludeIds);
    }
    const search = args.query?.trim();
    if (search && primaryId) {
      query = query.where(
        sql<boolean>`coalesce(${titleExpr}, '') ILIKE ${`%${escapeLike(search)}%`}`,
      );
    }

    const fetched = await query
      .orderBy(sql`coalesce(${titleExpr}, '') COLLATE "C" asc`)
      .orderBy('id', 'asc')
      .limit(limit + 1)
      .offset(offset)
      .execute();

    const hasNextPage = fetched.length > limit;
    const page = hasNextPage ? fetched.slice(0, limit) : fetched;
    const items = page.map((row) => ({ id: row.id, title: row.title ?? '' }));

    // the linked section reads in the order its cell stores ids
    if (args.orderByLinked) {
      const rank = new Map(args.orderByLinked.map((id, index) => [id, index]));
      items.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
    }

    return {
      items,
      meta: {
        limit,
        hasNextPage,
        hasPrevPage: offset > 0,
        nextCursor: hasNextPage ? encodeOffset(offset + limit) : null,
        prevCursor: offset > 0 ? encodeOffset(Math.max(offset - limit, 0)) : null,
      },
    };
  }

  private async primaryPropertyId(baseId: string): Promise<string | null> {
    const primary = await this.db
      .selectFrom('baseProperties')
      .select(['id'])
      .where('pageId', '=', baseId)
      .where('deletedAt', 'is', null)
      .where('isPrimary', '=', true)
      .executeTakeFirst();
    return primary?.id ?? null;
  }
}

function emptyPage(limit: number): PageMeta {
  return {
    limit,
    hasNextPage: false,
    hasPrevPage: false,
    nextCursor: null,
    prevCursor: null,
  };
}

/** Builds the preview a cell shows after its links changed. */
export function previewOf(
  ids: string[],
  titles: Map<string, string>,
): RelationPreview {
  const resolved = ids.filter((id) => titles.has(id));
  return {
    count: resolved.length,
    rows: resolved.slice(0, PREVIEW_ROWS).map((id) => ({
      id,
      title: titles.get(id) ?? '',
    })),
  };
}
