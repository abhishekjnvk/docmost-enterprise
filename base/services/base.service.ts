import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { BaseProperties, BaseRows, BaseViews } from '@docmost/db/types/db';
import { Page, User, Workspace } from '@docmost/db/types/entity.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { Selectable, sql } from 'kysely';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import { stringify as csvStringify } from 'csv-stringify/sync';
import { SelectQueryBuilder } from 'kysely';
import { PageService } from '../../../core/page/services/page.service';
import { PageAccessService } from '../../../core/page/page-access/page-access.service';
import SpaceAbilityFactory from '../../../core/casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../../core/casl/interfaces/space-ability.type';
import {
  generateBaseChoiceId,
  generateBasePropertyId,
} from '../../../common/helpers/nanoid.utils';
import {
  type CardFieldCandidate,
  viewWithDefaultFields,
} from './base-view-fields';
import {
  asJsonObject,
  BASE_LIMITS,
  BasePropertyType,
  BaseTemplate,
  BaseViewType,
  FilterNode,
  ResolvedPage,
  SerializedBase,
  SerializedBaseProperty,
  SerializedBaseView,
  toJsonb,
  ViewSortConfig,
  ViewerDateContext,
} from '../base.types';
import {
  ConvertBaseDto,
  CreateBaseDto,
  ExportCsvDto,
  ListBasesDto,
  UpdateBaseDto,
} from '../dto/base.dto';
import { BaseFilterService } from './base-filter.service';

/** Person values are resolved through this pseudo property key in CSV exports. */
const PERSON_TITLE_KEY = '__person__';

/** Safety cap on CSV exports; bases are documented for small datasets. */
const CSV_ROW_LIMIT = 10000;

export function serializeProperty(
  prop: Selectable<BaseProperties>,
): SerializedBaseProperty {
  return {
    id: prop.id,
    pageId: prop.pageId,
    name: prop.name,
    type: prop.type as BasePropertyType,
    position: prop.position,
    typeOptions: asJsonObject(prop.typeOptions),
    pendingType: prop.pendingType ?? null,
    pendingTypeOptions: prop.pendingTypeOptions
      ? asJsonObject(prop.pendingTypeOptions)
      : null,
    isPrimary: prop.isPrimary,
    workspaceId: prop.workspaceId,
    createdAt: new Date(prop.createdAt).toISOString(),
    updatedAt: new Date(prop.updatedAt).toISOString(),
  };
}

export function serializeView(
  view: Selectable<BaseViews>,
  properties?: readonly CardFieldCandidate[],
): SerializedBaseView {
  const serialized: SerializedBaseView = {
    id: view.id,
    pageId: view.pageId,
    name: view.name,
    type: view.type as BaseViewType,
    config: asJsonObject(view.config),
    position: view.position,
    workspaceId: view.workspaceId,
    creatorId: view.creatorId ?? null,
    createdAt: new Date(view.createdAt).toISOString(),
    updatedAt: new Date(view.updatedAt).toISOString(),
  };
  // Cards and bars show the base's own properties until the view picks fields.
  return properties ? viewWithDefaultFields(serialized, properties) : serialized;
}

@Injectable()
export class BaseService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly pageService: PageService,
    private readonly pageAccessService: PageAccessService,
    private readonly spaceAbility: SpaceAbilityFactory,
    private readonly filterService: BaseFilterService,
  ) {}

  async getAuthorizedBasePage(
    pageId: string,
    user: User,
    requireEdit = false,
  ): Promise<{ page: Page; canEdit: boolean; hasRestriction: boolean }> {
    const page = await this.pageRepo.findById(pageId);
    if (!page || page.deletedAt || !page.isBase) {
      throw new NotFoundException('Base not found');
    }

    if (requireEdit) {
      const { hasRestriction } = await this.pageAccessService.validateCanEdit(
        page,
        user,
      );
      return { page, canEdit: true, hasRestriction };
    }

    const { canEdit, hasRestriction } =
      await this.pageAccessService.validateCanViewWithPermissions(page, user);
    return { page, canEdit, hasRestriction };
  }

  async create(
    dto: CreateBaseDto,
    user: User,
    workspace: Workspace,
  ): Promise<SerializedBase> {
    let targetSpaceId = dto.spaceId;
    let targetParentPageId = dto.pageId;

    if (dto.parentPageId) {
      const parentPage = await this.pageRepo.findById(dto.parentPageId);
      if (!parentPage || parentPage.deletedAt) {
        throw new NotFoundException('Parent page not found');
      }
      await this.pageAccessService.validateCanEdit(parentPage, user);
      targetSpaceId = parentPage.spaceId;
      targetParentPageId = parentPage.id;
    } else {
      if (!targetSpaceId) {
        throw new BadRequestException('spaceId or parentPageId is required');
      }

      if (targetParentPageId) {
        const parentPage = await this.pageRepo.findById(targetParentPageId);
        if (
          !parentPage ||
          parentPage.deletedAt ||
          parentPage.spaceId !== targetSpaceId
        ) {
          throw new NotFoundException('Parent page not found');
        }
        await this.pageAccessService.validateCanEdit(parentPage, user);
      } else {
        const ability = await this.spaceAbility.createForUser(
          user,
          targetSpaceId,
        );
        if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
          throw new ForbiddenException();
        }
      }
    }

    const createdPage = await executeTx(this.db, async (trx) => {
      const page = await this.pageService.create(
        user.id,
        workspace.id,
        {
          title: dto.name?.trim() || 'Untitled base',
          icon: dto.icon,
          spaceId: targetSpaceId!,
          parentPageId: targetParentPageId,
        } as any,
        { trx, isBase: true },
      );

      await this.initializeTemplate(
        page.id,
        workspace.id,
        user.id,
        dto.template,
        trx,
      );

      return page;
    });

    return this.getInfo(createdPage.id, user);
  }

  async convert(
    dto: ConvertBaseDto,
    user: User,
  ): Promise<SerializedBase> {
    const page = await this.pageRepo.findById(dto.pageId);
    if (!page || page.deletedAt) {
      throw new NotFoundException('Page not found');
    }

    await this.pageAccessService.validateCanEdit(page, user);

    if (!page.isBase) {
      await executeTx(this.db, async (trx) => {
        await trx
          .updateTable('pages')
          .set({
            isBase: true,
            title: page.title || 'Untitled base',
            lastUpdatedById: user.id,
            updatedAt: new Date(),
          })
          .where('id', '=', page.id)
          .execute();

        const existingProps = await trx
          .selectFrom('baseProperties')
          .select('id')
          .where('pageId', '=', page.id)
          .where('deletedAt', 'is', null)
          .limit(1)
          .executeTakeFirst();

        if (!existingProps) {
          await this.initializeTemplate(
            page.id,
            page.workspaceId,
            user.id,
            dto.template,
            trx,
          );
        }
      });
    }

    return this.getInfo(page.id, user);
  }

  private async initializeTemplate(
    pageId: string,
    workspaceId: string,
    userId: string,
    template: BaseTemplate | undefined,
    trx: KyselyTransaction,
  ): Promise<void> {
    const pos1 = generateJitteredKeyBetween(null, null);
    const pos2 = generateJitteredKeyBetween(pos1, null);
    const pos3 = generateJitteredKeyBetween(pos2, null);

    const titlePropId = generateBasePropertyId();
    const propertiesToInsert: Array<{
      id: string;
      pageId: string;
      name: string;
      type: string;
      position: string;
      typeOptions: Record<string, unknown>;
      isPrimary: boolean;
      workspaceId: string;
    }> = [
      {
        id: titlePropId,
        pageId,
        name: 'Title',
        type: 'text',
        position: pos1,
        typeOptions: {},
        isPrimary: true,
        workspaceId,
      },
    ];

    let viewName = 'Table';
    let viewType: BaseViewType = 'table';
    let viewConfig: Record<string, unknown> = {};
    let starterCells: Record<string, unknown> = {};

    if (template === 'kanban') {
      const statusPropId = generateBasePropertyId();
      const todoId = generateBaseChoiceId();
      const inProgressId = generateBaseChoiceId();
      const doneId = generateBaseChoiceId();

      propertiesToInsert.push({
        id: statusPropId,
        pageId,
        name: 'Status',
        type: 'status',
        position: pos2,
        typeOptions: {
          choices: [
            { id: todoId, name: 'Not started', color: 'gray', category: 'todo' },
            {
              id: inProgressId,
              name: 'In progress',
              color: 'blue',
              category: 'inProgress',
            },
            { id: doneId, name: 'Done', color: 'green', category: 'complete' },
          ],
          choiceOrder: [todoId, inProgressId, doneId],
        },
        isPrimary: false,
        workspaceId,
      });

      viewName = 'Kanban';
      viewType = 'kanban';
      viewConfig = { groupByPropertyId: statusPropId };
      starterCells = { [statusPropId]: todoId };
    } else if (template === 'calendar') {
      const datePropId = generateBasePropertyId();
      propertiesToInsert.push({
        id: datePropId,
        pageId,
        name: 'Date',
        type: 'date',
        position: pos2,
        typeOptions: {},
        isPrimary: false,
        workspaceId,
      });
      viewName = 'Calendar';
      viewType = 'calendar';
      viewConfig = { calendar: { datePropertyId: datePropId } };
    } else if (template === 'timeline') {
      const startPropId = generateBasePropertyId();
      const endPropId = generateBasePropertyId();
      propertiesToInsert.push(
        {
          id: startPropId,
          pageId,
          name: 'Start date',
          type: 'date',
          position: pos2,
          typeOptions: {},
          isPrimary: false,
          workspaceId,
        },
        {
          id: endPropId,
          pageId,
          name: 'End date',
          type: 'date',
          position: pos3,
          typeOptions: {},
          isPrimary: false,
          workspaceId,
        },
      );
      viewName = 'Timeline';
      viewType = 'timeline';
      viewConfig = {
        timeline: { datePropertyId: startPropId, endPropertyId: endPropId },
      };
    } else if (template === 'form') {
      const notesPropId = generateBasePropertyId();
      propertiesToInsert.push({
        id: notesPropId,
        pageId,
        name: 'Notes',
        type: 'text',
        position: pos2,
        typeOptions: {},
        isPrimary: false,
        workspaceId,
      });
      viewName = 'Form';
      viewType = 'form';
      viewConfig = {
        form: {
          fields: [{ propertyId: titlePropId }, { propertyId: notesPropId }],
        },
      };
    } else {
      propertiesToInsert.push(
        {
          id: generateBasePropertyId(),
          pageId,
          name: 'Text 1',
          type: 'text',
          position: pos2,
          typeOptions: {},
          isPrimary: false,
          workspaceId,
        },
        {
          id: generateBasePropertyId(),
          pageId,
          name: 'Text 2',
          type: 'text',
          position: pos3,
          typeOptions: {},
          isPrimary: false,
          workspaceId,
        },
      );
    }

    await trx
      .insertInto('baseProperties')
      .values(
        propertiesToInsert.map((prop) => ({
          id: prop.id,
          pageId: prop.pageId,
          name: prop.name,
          type: prop.type,
          position: prop.position,
          typeOptions: toJsonb(prop.typeOptions),
          isPrimary: prop.isPrimary,
          workspaceId: prop.workspaceId,
        })),
      )
      .execute();

    await trx
      .insertInto('baseViews')
      .values({
        pageId,
        name: viewName,
        type: viewType,
        position: generateJitteredKeyBetween(null, null),
        config: toJsonb(viewConfig),
        workspaceId,
        creatorId: userId,
      })
      .execute();

    await trx
      .insertInto('baseRows')
      .values({
        pageId,
        cells: toJsonb(starterCells),
        position: generateJitteredKeyBetween(null, null),
        creatorId: userId,
        lastUpdatedById: userId,
        workspaceId,
      })
      .execute();
  }

  async getInfo(pageId: string, user: User): Promise<SerializedBase> {
    const { page, canEdit, hasRestriction } = await this.getAuthorizedBasePage(
      pageId,
      user,
    );

    const [properties, views] = await Promise.all([
      this.db
        .selectFrom('baseProperties')
        .selectAll()
        .where('pageId', '=', pageId)
        .where('deletedAt', 'is', null)
        .orderBy('position', (ob) => ob.collate('C').asc())
        .orderBy('id', 'asc')
        .execute(),
      this.db
        .selectFrom('baseViews')
        .selectAll()
        .where('pageId', '=', pageId)
        .orderBy('position', (ob) => ob.collate('C').asc())
        .orderBy('id', 'asc')
        .execute(),
    ]);

    return {
      id: page.id,
      slugId: page.slugId,
      name: page.title ?? 'Untitled base',
      icon: page.icon ?? undefined,
      spaceId: page.spaceId,
      workspaceId: page.workspaceId,
      creatorId: page.creatorId,
      properties: properties.map(serializeProperty),
      views: views.map((view) => serializeView(view, properties)),
      createdAt: new Date(page.createdAt).toISOString(),
      updatedAt: new Date(page.updatedAt).toISOString(),
      permissions: { canEdit, hasRestriction },
      baseSchemaVersion: page.baseSchemaVersion ?? 0,
    };
  }

  async update(dto: UpdateBaseDto, user: User): Promise<SerializedBase> {
    await this.getAuthorizedBasePage(dto.pageId, user, true);

    const updates: Record<string, unknown> = {
      lastUpdatedById: user.id,
      updatedAt: new Date(),
    };
    if (dto.name !== undefined) updates.title = dto.name;
    if (dto.icon !== undefined) updates.icon = dto.icon;

    await this.db
      .updateTable('pages')
      .set(updates as any)
      .where('id', '=', dto.pageId)
      .execute();

    return this.getInfo(dto.pageId, user);
  }

  async delete(pageId: string, user: User, workspace: Workspace): Promise<void> {
    const { page } = await this.getAuthorizedBasePage(pageId, user, true);
    await this.pageService.removePage(
      { id: page.id, spaceId: page.spaceId },
      user.id,
      workspace.id,
    );
  }

  async listBases(dto: ListBasesDto, user: User) {
    const ability = await this.spaceAbility.createForUser(user, dto.spaceId);
    if (ability.cannot(SpaceCaslAction.Read, SpaceCaslSubject.Page)) {
      throw new ForbiddenException();
    }

    const query = this.db
      .selectFrom('pages')
      .select([
        'id',
        'slugId',
        'title',
        'icon',
        'spaceId',
        'workspaceId',
        'creatorId',
        'baseSchemaVersion',
        'createdAt',
        'updatedAt',
        'position',
      ])
      .where('spaceId', '=', dto.spaceId)
      .where('isBase', '=', true)
      .where('deletedAt', 'is', null)
      .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id));

    const result = await executeWithCursorPagination(query, {
      perPage: dto.limit ?? 50,
      cursor: dto.cursor,
      fields: [
        { expression: sql<string>`position COLLATE "C"`, direction: 'asc', key: 'position' },
        { expression: 'id', direction: 'asc' },
      ] as const,
      parseCursor: (c: any) => ({ position: c.position, id: c.id }),
    });

    return {
      ...result,
      items: result.items.map((p) => ({
        id: p.id,
        slugId: p.slugId,
        name: p.title ?? 'Untitled base',
        icon: p.icon ?? undefined,
        spaceId: p.spaceId,
        workspaceId: p.workspaceId,
        creatorId: p.creatorId,
        properties: [],
        views: [],
        createdAt: new Date(p.createdAt).toISOString(),
        updatedAt: new Date(p.updatedAt).toISOString(),
        baseSchemaVersion: p.baseSchemaVersion ?? 0,
      })),
    };
  }

  async expandPages(pageIds: string[], user: User): Promise<{ items: ResolvedPage[] }> {
    if (!pageIds.length) return { items: [] };

    const userSpaces = await this.spaceMemberRepo.getUserSpaceIds(user.id);
    if (!userSpaces.length) return { items: [] };

    const pages = await this.db
      .selectFrom('pages')
      .innerJoin('spaces', 'spaces.id', 'pages.spaceId')
      .select([
        'pages.id as id',
        'pages.slugId as slugId',
        'pages.title as title',
        'pages.icon as icon',
        'pages.spaceId as spaceId',
        'spaces.name as spaceName',
        'spaces.slug as spaceSlug',
      ])
      .where('pages.id', 'in', pageIds)
      .where('pages.deletedAt', 'is', null)
      .where('pages.spaceId', 'in', userSpaces)
      .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id))
      .execute();

    return {
      items: pages.map((p) => ({
        id: p.id,
        slugId: p.slugId,
        title: p.title,
        icon: p.icon,
        spaceId: p.spaceId,
        space: {
          id: p.spaceId,
          slug: p.spaceSlug,
          name: p.spaceName,
        },
      })),
    };
  }

  async exportCsv(
    dto: ExportCsvDto,
    user: User,
  ): Promise<{ csv: string; fileName: string }> {
    const { page } = await this.getAuthorizedBasePage(dto.pageId, user);
    await this.pageAccessService.validateCanExport(page.spaceId, page.workspaceId);

    const allProperties = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .orderBy('position', (ob) => ob.collate('C').asc())
      .orderBy('id', 'asc')
      .execute();

    const propMap = new Map(allProperties.map((p) => [p.id, p]));

    // The export contains the view's visible columns, in their display order.
    const visibleIds = (dto.propertyIds ?? []).filter((id) => propMap.has(id));
    const properties =
      visibleIds.length > 0
        ? visibleIds.map((id) => propMap.get(id) as (typeof allProperties)[number])
        : allProperties;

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

    let rowsQuery = this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null);

    if (whereExpr) {
      rowsQuery = rowsQuery.where(whereExpr);
    }

    rowsQuery = this.applySorts(rowsQuery, dto.sorts, propMap);

    const rows = await rowsQuery
      .orderBy('position', (ob) => ob.collate('C').asc())
      .orderBy('id', 'asc')
      .limit(CSV_ROW_LIMIT)
      .execute();

    const relationTitles = await this.resolveRelationTitles(
      properties,
      rows,
      user,
    );

    const headers = properties.map((p) => p.name);
    const records = rows.map((row) => {
      const cells = asJsonObject(row.cells);
      return properties.map((prop) => {
        if (prop.type === 'createdAt') return new Date(row.createdAt).toISOString();
        if (prop.type === 'lastEditedAt') return new Date(row.updatedAt).toISOString();
        if (prop.type === 'createdBy') return row.creatorId ?? '';
        if (prop.type === 'lastEditedBy') return row.lastUpdatedById ?? '';

        const val = cells[prop.id];
        if (val === null || val === undefined) return '';
        if (prop.type === 'select' || prop.type === 'status') {
          const choices = (asJsonObject(prop.typeOptions).choices ?? []) as Array<{
            id: string;
            name: string;
          }>;
          return choices.find((c) => c.id === val)?.name ?? String(val);
        }
        if (prop.type === 'multiSelect' && Array.isArray(val)) {
          const choices = (asJsonObject(prop.typeOptions).choices ?? []) as Array<{
            id: string;
            name: string;
          }>;
          return val
            .map((id) => choices.find((c) => c.id === id)?.name ?? String(id))
            .join('; ');
        }
        if (prop.type === 'relation' && Array.isArray(val)) {
          // Linked rows are exported by title, semicolon separated, and long
          // lists end with "+N more" for the rows that were left out.
          const titleFor = relationTitles.get(prop.id);
          const titles = val
            .map((id) => titleFor?.get(String(id)) ?? String(id))
            .filter((title) => title !== '');
          if (titles.length === 0) return '';
          const shown = titles.slice(0, BASE_LIMITS.csvRelationTitles);
          const hidden = titles.length - shown.length;
          return hidden > 0 ? `${shown.join('; ')}; +${hidden} more` : shown.join('; ');
        }
        if (prop.type === 'person' && Array.isArray(val)) {
          return val
            .map((id) => relationTitles.get(PERSON_TITLE_KEY)?.get(String(id)) ?? String(id))
            .join('; ');
        }
        if (typeof val === 'object') return JSON.stringify(val);
        return String(val);
      });
    });

    const csv = csvStringify([headers, ...records]);
    const safeTitle = (page.title || 'base').replace(/[^a-zA-Z0-9_-]/g, '_');
    return { csv, fileName: `${safeTitle}.csv` };
  }

  /**
   * Resolves the titles that CSV cells display for relation and person columns:
   * a row's title is its primary property value, a person is shown by name.
   */
  private async resolveRelationTitles(
    properties: Selectable<BaseProperties>[],
    rows: Selectable<BaseRows>[],
    user: User,
  ): Promise<Map<string, Map<string, string>>> {
    const result = new Map<string, Map<string, string>>();

    const relationProps = properties.filter((p) => p.type === 'relation');
    const personProps = properties.filter((p) => p.type === 'person');

    if (relationProps.length > 0) {
      for (const prop of relationProps) {
        const targetBaseId = asJsonObject(prop.typeOptions).targetBaseId;
        if (typeof targetBaseId !== 'string') continue;

        const ids = new Set<string>();
        for (const row of rows) {
          const val = asJsonObject(row.cells)[prop.id];
          if (!Array.isArray(val)) continue;
          for (const id of val) if (typeof id === 'string') ids.add(id);
        }
        if (ids.size === 0) continue;

        try {
          await this.getAuthorizedBasePage(targetBaseId, user);
        } catch {
          continue;
        }

        const titleById = await this.rowTitles(targetBaseId, [...ids]);
        result.set(prop.id, titleById);
      }
    }

    if (personProps.length > 0) {
      const ids = new Set<string>();
      for (const row of rows) {
        for (const prop of personProps) {
          const val = asJsonObject(row.cells)[prop.id];
          if (!Array.isArray(val)) continue;
          for (const id of val) if (typeof id === 'string') ids.add(id);
        }
      }
      if (ids.size > 0) {
        const users = await this.db
          .selectFrom('users')
          .select(['id', 'name', 'email'])
          .where('id', 'in', [...ids])
          .execute();
        const byId = new Map<string, string>();
        for (const u of users) {
          byId.set(u.id, u.name ?? u.email ?? u.id);
        }
        result.set(PERSON_TITLE_KEY, byId);
      }
    }

    return result;
  }

  /**
   * Titles of `rowIds` in a base: a row's title is its primary property value.
   * Rows that no longer exist are left out.
   */
  async rowTitles(
    pageId: string,
    rowIds: string[],
  ): Promise<Map<string, string>> {
    const titles = new Map<string, string>();
    if (rowIds.length === 0) return titles;

    const primary = await this.db
      .selectFrom('baseProperties')
      .select(['id'])
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .where('isPrimary', '=', true)
      .executeTakeFirst();

    const rows = await this.db
      .selectFrom('baseRows')
      .select(['id', 'cells'])
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .where('id', 'in', rowIds)
      .execute();

    for (const row of rows) {
      const cells = asJsonObject(row.cells);
      const primaryValue = primary ? cells[primary.id] : undefined;
      const fallback = Object.values(cells).find((v) => typeof v === 'string');
      const title =
        typeof primaryValue === 'string'
          ? primaryValue
          : typeof fallback === 'string'
            ? fallback
            : '';
      titles.set(row.id, title);
    }
    return titles;
  }

  /**
   * Applies view sort rules to a rows query, mirroring the row list.
   */
  private applySorts<T extends SelectQueryBuilder<any, any, any>>(
    query: T,
    sorts: ViewSortConfig[] | undefined,
    propMap: Map<string, Selectable<BaseProperties>>,
  ): T {
    if (!sorts || sorts.length === 0) return query;
    let ordered: any = query;
    for (const sort of sorts.slice(0, BASE_LIMITS.sortRules)) {
      const prop = propMap.get(sort.propertyId);
      if (!prop) continue;
      const dir = sort.direction === 'desc' ? 'desc' : 'asc';
      if (prop.type === 'relation' || prop.type === 'page') continue;
      if (prop.type === 'createdAt') {
        ordered = ordered.orderBy('createdAt', dir);
      } else if (prop.type === 'lastEditedAt') {
        ordered = ordered.orderBy('updatedAt', dir);
      } else if (prop.type === 'number') {
        ordered = ordered.orderBy(
          sql`base_cell_numeric(base_rows.cells, ${prop.id})`,
          dir,
        );
      } else {
        ordered = ordered.orderBy(
          sql`base_cell_text(base_rows.cells, ${prop.id})`,
          dir,
        );
      }
    }
    return ordered as T;
  }

}
