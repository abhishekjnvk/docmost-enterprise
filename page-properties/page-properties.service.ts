import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { Page, User } from '@docmost/db/types/entity.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import type { PageAccessResult } from '../../core/page/page-access/page-access.utils';
import type { PageProperty as ReaderPageProperty } from '../../core/page/page-property-reader';
import { PagePropertyReader } from '../../core/page/page-property-reader';
import type { SystemPagePropertyType } from '../../core/page/page-property.constants';
import { resolveVerificationStatus } from '../../core/page/verification/page-verification-status.utils';
import { generateBasePropertyId } from '../../common/helpers/nanoid.utils';
import { WsService } from '../../ws/ws.service';
import { asJsonObject, toJsonb } from '../base/base.types';
import {
  CreatePagePropertyDto,
  DeletePagePropertyDto,
  hasOwn,
  PagePropertiesQueryDto,
  ReorderPagePropertyDto,
  UpdatePagePropertyDto,
  UpdatePagePropertyValuesDto,
} from './page-properties.dto';
import {
  isCustomPagePropertyType,
  isSystemPagePropertyType,
  PAGE_PROPERTY_LIMITS,
  PropertyChange,
  PropertySnapshot,
  SerializedPageProperty,
  SYSTEM_PROPERTY_NAMES,
  toUserRef,
  UserRef,
} from './page-properties.types';

type PagePropertyRow = {
  id: string;
  pageId: string;
  workspaceId: string;
  name: string;
  type: string;
  typeOptions: unknown;
  position: string;
  value: unknown;
  schemaVersion: number;
  createdAt: Date;
  updatedAt: Date;
};

type ChoiceOption = {
  id: string;
  name: string;
  color: string;
  category?: string;
};

const VALUE_LIMITS: Record<string, number> = {
  text: PAGE_PROPERTY_LIMITS.text,
  longText: PAGE_PROPERTY_LIMITS.longText,
  url: PAGE_PROPERTY_LIMITS.url,
  email: PAGE_PROPERTY_LIMITS.email,
};

const TEXT_LIKE = new Set(['text', 'longText', 'url', 'email']);
const CHOICE_LIKE = new Set(['status', 'select', 'multiSelect']);

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) {
    return a === b;
  }
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (typeof a === 'object') {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
    const rightKeys = Object.keys(right).filter(
      (key) => right[key] !== undefined,
    );
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        deepEqual(left[key], right[key]),
    );
  }
  return false;
}

/**
 * Compares the property snapshots stored on a verification with the page as it
 * is now. Order matters: the review table shows the 1-based slots a property
 * moved between.
 */
export function diffPropertySnapshots(
  before: PropertySnapshot[] | null | undefined,
  after: PropertySnapshot[] | null | undefined,
): PropertyChange[] {
  // rows written before the columns existed hold no snapshot at all
  const baseline = before ?? [];
  const current = after ?? [];
  const beforeSlots = new Map(
    baseline.map((property, index) => [property.id, { property, index }]),
  );
  const afterSlots = new Map(
    current.map((property, index) => [property.id, { property, index }]),
  );

  const changes: PropertyChange[] = [];

  current.forEach((property, index) => {
    const prior = beforeSlots.get(property.id);
    if (!prior) {
      changes.push({ before: null, after: property, settingsChanged: false });
      return;
    }

    const settingsChanged =
      prior.property.name !== property.name ||
      prior.property.type !== property.type ||
      !deepEqual(prior.property.typeOptions, property.typeOptions);
    const valueChanged = !deepEqual(
      prior.property.value ?? null,
      property.value ?? null,
    );
    const moved =
      prior.index === index
        ? undefined
        : { from: prior.index + 1, to: index + 1 };

    if (settingsChanged || valueChanged || moved) {
      changes.push({
        before: prior.property,
        after: property,
        settingsChanged,
        ...(moved ? { moved } : {}),
      });
    }
  });

  for (const [id, prior] of beforeSlots) {
    if (!afterSlots.has(id)) {
      changes.push({
        before: prior.property,
        after: null,
        settingsChanged: false,
      });
    }
  }

  return changes;
}

@Injectable()
export class PagePropertiesService implements PagePropertyReader {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly pageAccessService: PageAccessService,
    @Optional() private readonly wsService?: WsService,
  ) {}

  /**
   * Reads the panel. This is also the `PagePropertyReader` seam core uses for
   * the page info endpoint, so `permissions` carries the whole access result
   * and the HTTP layer narrows it to `{ canEdit }`.
   */
  async list(
    dto: PagePropertiesQueryDto | { pageId: string },
    user: User,
  ): Promise<{
    properties: ReaderPageProperty[];
    permissions: PageAccessResult;
  }> {
    const { page, access } = await this.resolvePage(dto.pageId, user);
    const propertyIds =
      'propertyIds' in dto && dto.propertyIds?.length ? dto.propertyIds : null;

    let query = this.db
      .selectFrom('pageProperties')
      .selectAll()
      .where('pageId', '=', page.id);

    if (propertyIds) {
      query = query.where('id', 'in', propertyIds);
    }

    const rows = await query
      .orderBy('position', 'asc')
      .orderBy('id', 'asc')
      .execute();

    return {
      // the reader's person type insists on a name; a missing user is reported
      // as null on purpose, which the client renders as "Deleted user"
      properties: (await this.serializeRows(
        page,
        rows as unknown as PagePropertyRow[],
      )) as unknown as ReaderPageProperty[],
      permissions: access,
    };
  }

  async create(dto: CreatePagePropertyDto, user: User) {
    const { page, access } = await this.resolvePage(dto.pageId, user);
    this.assertCanEdit(access);

    const system = isSystemPagePropertyType(dto.type);
    if (!system && !isCustomPagePropertyType(dto.type)) {
      throw new BadRequestException(`Unsupported property type: ${dto.type}`);
    }

    const name = system
      ? SYSTEM_PROPERTY_NAMES[dto.type as SystemPagePropertyType]
      : dto.name?.trim();
    if (!name) {
      throw new BadRequestException('Property name cannot be empty');
    }

    const siblings = await this.db
      .selectFrom('pageProperties')
      .selectAll()
      .where('pageId', '=', page.id)
      .execute();

    // a page holds at most one system column of each kind
    if (system && siblings.some((row) => row.type === dto.type)) {
      throw new ConflictException(`This page already has a ${name} property`);
    }
    if (
      siblings.some(
        (row) => row.name.trim().toLowerCase() === name.toLowerCase(),
      )
    ) {
      throw new ConflictException(`Property "${name}" already exists`);
    }

    const last = siblings.reduce<{ position: string } | null>(
      (max, row) =>
        !max || row.position > max.position ? { position: row.position } : max,
      null,
    );
    const position = generateJitteredKeyBetween(last?.position ?? null, null);
    const typeOptions = system
      ? {}
      : this.normalizeTypeOptions(dto.type, dto.typeOptions);

    const row = await this.db
      .insertInto('pageProperties')
      .values({
        id: generateBasePropertyId(),
        pageId: page.id,
        workspaceId: page.workspaceId,
        name,
        type: dto.type,
        typeOptions: toJsonb(typeOptions),
        position,
        value: null,
        schemaVersion: 1,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.notifyChanged(page, [row.id]);
    const [property] = await this.serializeRows(page, [
      row as unknown as PagePropertyRow,
    ]);
    return property;
  }

  async update(dto: UpdatePagePropertyDto, user: User) {
    const { page, access } = await this.resolvePage(dto.pageId, user);
    this.assertCanEdit(access);

    const row = await this.findRow(page.id, dto.propertyId);
    if (isSystemPagePropertyType(row.type)) {
      throw new BadRequestException(`${row.name} is a system property`);
    }
    this.assertVersion(row, dto.expectedSchemaVersion);
    if (
      hasOwn(dto, 'expectedValue') &&
      !deepEqual(row.value ?? null, dto.expectedValue ?? null)
    ) {
      throw this.conflict();
    }

    const nextType = dto.type && dto.type !== row.type ? dto.type : row.type;
    if (nextType !== row.type && !isCustomPagePropertyType(nextType)) {
      throw new BadRequestException(`Unsupported property type: ${nextType}`);
    }

    let name = row.name;
    if (dto.name !== undefined) {
      name = dto.name.trim();
      if (!name) {
        throw new BadRequestException('Property name cannot be empty');
      }
      await this.assertNameAvailable(page.id, name, row);
    }

    const typeOptions = this.normalizeTypeOptions(
      nextType,
      this.patchTypeOptions(row.typeOptions, dto.typeOptions),
    );
    // a person column toggling "allow multiple" changes the stored shape too
    const multipleToggled =
      nextType === 'person' &&
      !!asJsonObject(row.typeOptions).allowMultiple !==
        !!typeOptions.allowMultiple;
    const value =
      nextType === row.type && !multipleToggled
        ? row.value
        : this.convertValue(row.type, nextType, typeOptions, row.value);

    const updated = await this.db
      .updateTable('pageProperties')
      .set({
        name,
        type: nextType,
        typeOptions: toJsonb(typeOptions),
        value: value === null ? null : toJsonb(value),
        schemaVersion: sql<number>`schema_version + 1`,
        updatedAt: new Date(),
      })
      .where('pageId', '=', page.id)
      .where('id', '=', row.id)
      .where('schemaVersion', '=', row.schemaVersion)
      .returningAll()
      .executeTakeFirst();

    if (!updated) throw this.conflict();

    await this.notifyChanged(page, [updated.id]);
    const [property] = await this.serializeRows(page, [
      updated as unknown as PagePropertyRow,
    ]);
    return property;
  }

  async remove(dto: DeletePagePropertyDto, user: User): Promise<void> {
    const { page, access } = await this.resolvePage(dto.pageId, user);
    this.assertCanEdit(access);

    const row = await this.findRow(page.id, dto.propertyId);
    this.assertVersion(row, dto.expectedSchemaVersion);
    // system columns are computed, so the client always reports a null value
    if (
      !isSystemPagePropertyType(row.type) &&
      hasOwn(dto, 'expectedValue') &&
      !deepEqual(row.value ?? null, dto.expectedValue ?? null)
    ) {
      throw this.conflict();
    }

    const result = await this.db
      .deleteFrom('pageProperties')
      .where('pageId', '=', page.id)
      .where('id', '=', row.id)
      .where('schemaVersion', '=', row.schemaVersion)
      .executeTakeFirst();

    if (Number(result.numDeletedRows) === 0) throw this.conflict();

    await this.notifyChanged(page, [row.id]);
  }

  async reorder(dto: ReorderPagePropertyDto, user: User) {
    const { page, access } = await this.resolvePage(dto.pageId, user);
    this.assertCanEdit(access);

    const row = await this.findRow(page.id, dto.propertyId);
    this.assertVersion(row, dto.expectedSchemaVersion);

    // positions are opaque fractional keys; a tie with a neighbour is legal
    const updated = await this.db
      .updateTable('pageProperties')
      .set({
        position: dto.position,
        schemaVersion: sql<number>`schema_version + 1`,
        updatedAt: new Date(),
      })
      .where('pageId', '=', page.id)
      .where('id', '=', row.id)
      .where('schemaVersion', '=', row.schemaVersion)
      .returning(['id', 'position', 'schemaVersion'])
      .executeTakeFirst();

    if (!updated) throw this.conflict();

    await this.notifyChanged(page, [row.id]);
    return updated;
  }

  async updateValues(dto: UpdatePagePropertyValuesDto, user: User) {
    const { page, access } = await this.resolvePage(dto.pageId, user);
    this.assertCanEdit(access);

    const ids = Object.keys(dto.expectedSchemaVersions ?? {});
    if (ids.length === 0) return [];

    const rows = await this.db
      .selectFrom('pageProperties')
      .selectAll()
      .where('pageId', '=', page.id)
      .where('id', 'in', ids)
      .execute();

    const rowsById = new Map(
      rows.map((row) => [row.id, row as unknown as PagePropertyRow]),
    );
    const pending: Array<{ row: PagePropertyRow; value: unknown }> = [];

    for (const id of ids) {
      const row = rowsById.get(id);
      if (!row) throw new NotFoundException('Property not found');
      if (isSystemPagePropertyType(row.type)) {
        throw new BadRequestException(`${row.name} is a system property`);
      }
      this.assertVersion(row, dto.expectedSchemaVersions[id]);
      if (
        dto.expectedValues &&
        hasOwn(dto.expectedValues, id) &&
        !deepEqual(row.value ?? null, dto.expectedValues[id] ?? null)
      ) {
        throw this.conflict();
      }

      let next: unknown;
      if (dto.values && hasOwn(dto.values, id)) {
        next = dto.values[id];
      } else if (dto.selectionChanges && hasOwn(dto.selectionChanges, id)) {
        next = this.applySelection(row, dto.selectionChanges[id]);
      } else {
        // the caller only acknowledged the version
        continue;
      }

      pending.push({
        row,
        value: await this.coerceValue(
          row.type,
          row.typeOptions,
          next,
          page.workspaceId,
        ),
      });
    }

    const updatedRows: PagePropertyRow[] = [];
    for (const { row, value } of pending) {
      const updated = await this.db
        .updateTable('pageProperties')
        .set({
          value: value === null ? null : toJsonb(value),
          schemaVersion: sql<number>`schema_version + 1`,
          updatedAt: new Date(),
        })
        .where('pageId', '=', page.id)
        .where('id', '=', row.id)
        .where('schemaVersion', '=', row.schemaVersion)
        .returningAll()
        .executeTakeFirst();

      if (!updated) throw this.conflict();
      updatedRows.push(updated as unknown as PagePropertyRow);
    }

    if (updatedRows.length === 0) return [];

    await this.notifyChanged(
      page,
      updatedRows.map((row) => row.id),
    );
    return this.serializeRows(page, updatedRows);
  }

  /**
   * A digest of the property state. Property writes do not touch the page row,
   * so a review token has to fold this in to notice a changed column.
   */
  async stateRevision(pageId: string): Promise<string> {
    const result = await sql<{ digest: string }>`
      select count(*)::text
        || ':' || coalesce(sum(schema_version), 0)::text
        || ':' || coalesce(extract(epoch from max(updated_at))::text, '0')
        as digest
      from page_properties
      where page_id = ${pageId}
    `.execute(this.db);

    return result.rows[0]?.digest ?? '0:0:0';
  }

  /**
   * What a verification keeps as its baseline: the custom columns only, since
   * the review table labels each row from the client's type descriptors.
   */
  async snapshot(pageId: string): Promise<PropertySnapshot[]> {
    const rows = await this.db
      .selectFrom('pageProperties')
      .selectAll()
      .where('pageId', '=', pageId)
      .orderBy('position', 'asc')
      .orderBy('id', 'asc')
      .execute();

    const custom = (rows as unknown as PagePropertyRow[]).filter(
      (row) => !isSystemPagePropertyType(row.type),
    );
    const people = await this.loadPeople(custom);

    return custom.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      typeOptions: asJsonObject(row.typeOptions),
      value: row.value ?? null,
      position: row.position,
      ...(row.type === 'person'
        ? { people: this.peopleFor(row.value, people) }
        : {}),
    }));
  }

  private async resolvePage(
    pageId: string,
    user: User,
  ): Promise<{ page: Page; access: PageAccessResult }> {
    const page = await this.pageRepo.findById(pageId);
    if (!page || page.workspaceId !== user.workspaceId || page.deletedAt) {
      throw new NotFoundException('Page not found');
    }

    const access = await this.pageAccessService.validateCanViewWithPermissions(
      page,
      user,
    );
    return { page, access };
  }

  private assertCanEdit(access: PageAccessResult): void {
    if (!access.canEdit) {
      throw new ForbiddenException('You cannot edit this page');
    }
  }

  private async findRow(
    pageId: string,
    propertyId: string,
  ): Promise<PagePropertyRow> {
    const row = await this.db
      .selectFrom('pageProperties')
      .selectAll()
      .where('pageId', '=', pageId)
      .where('id', '=', propertyId)
      .executeTakeFirst();

    if (!row) throw new NotFoundException('Property not found');
    return row as unknown as PagePropertyRow;
  }

  private assertVersion(row: PagePropertyRow, expected: number): void {
    if (row.schemaVersion !== expected) throw this.conflict();
  }

  private conflict(): ConflictException {
    return new ConflictException(
      'This property changed elsewhere. Reload the page and try again.',
    );
  }

  private async assertNameAvailable(
    pageId: string,
    name: string,
    exclude?: PagePropertyRow,
  ): Promise<void> {
    const rows = await this.db
      .selectFrom('pageProperties')
      .select(['id', 'name'])
      .where('pageId', '=', pageId)
      .where(sql<boolean>`lower(trim(name)) = lower(trim(${name}))`)
      .execute();

    if (rows.some((row) => row.id !== exclude?.id)) {
      throw new ConflictException(`Property "${name}" already exists`);
    }
  }

  private async serializeRows(
    page: Page,
    rows: PagePropertyRow[],
  ): Promise<SerializedPageProperty[]> {
    const systemTypes = new Set(
      rows
        .filter((row) => isSystemPagePropertyType(row.type))
        .map((r) => r.type),
    );

    const [verificationStatus, labels, creator, people] = await Promise.all([
      systemTypes.has('verificationStatus')
        ? this.loadVerificationStatus(page.id)
        : Promise.resolve(null),
      systemTypes.has('pageLabels')
        ? this.loadPageLabels(page.id)
        : Promise.resolve(null),
      systemTypes.has('pageCreator')
        ? this.loadUserRef(page.creatorId)
        : Promise.resolve(null),
      this.loadPeople(rows),
    ]);

    return rows.map((row) => {
      const system = isSystemPagePropertyType(row.type);
      const value = system
        ? this.systemValue(row.type, { verificationStatus, labels, creator })
        : (row.value ?? null);

      return {
        id: row.id,
        pageId: row.pageId,
        workspaceId: row.workspaceId,
        name: row.name,
        type: row.type,
        position: row.position,
        // the client spreads this object, so it is never null
        typeOptions: asJsonObject(row.typeOptions),
        schemaVersion: row.schemaVersion,
        value,
        scope: 'page' as const,
        isPrimary: false,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        ...(row.type === 'person'
          ? { people: this.peopleFor(value, people) }
          : {}),
      } as SerializedPageProperty;
    });
  }

  private systemValue(
    type: string,
    context: {
      verificationStatus: string | null;
      labels: Array<{ id: string; name: string }> | null;
      creator: UserRef | null;
    },
  ): unknown {
    switch (type) {
      case 'verificationStatus':
        return context.verificationStatus;
      case 'pageLabels':
        return context.labels ?? [];
      case 'pageCreator':
        return context.creator;
      default:
        return null;
    }
  }

  private async loadVerificationStatus(pageId: string): Promise<string> {
    const verification = await this.db
      .selectFrom('pageVerifications')
      .select(['type', 'status', 'expiresAt', 'invalidatedAt'])
      .where('pageId', '=', pageId)
      .executeTakeFirst();

    if (!verification) return 'none';

    return resolveVerificationStatus({
      type: verification.type,
      status: verification.status,
      expiresAt: verification.expiresAt
        ? new Date(verification.expiresAt)
        : null,
      invalidatedAt: verification.invalidatedAt
        ? new Date(verification.invalidatedAt)
        : null,
    });
  }

  private async loadPageLabels(
    pageId: string,
  ): Promise<Array<{ id: string; name: string }>> {
    return this.db
      .selectFrom('labels')
      .innerJoin('pageLabels', 'pageLabels.labelId', 'labels.id')
      .select(['labels.id', 'labels.name'])
      .where('pageLabels.pageId', '=', pageId)
      .orderBy('pageLabels.createdAt', 'asc')
      .execute();
  }

  private async loadUserRef(userId?: string | null): Promise<UserRef | null> {
    if (!userId) return null;
    const user = await this.db
      .selectFrom('users')
      .select(['id', 'name', 'avatarUrl'])
      .where('id', '=', userId)
      .executeTakeFirst();

    return user ? toUserRef(user) : null;
  }

  /** One query for every person id the rows refer to. */
  private async loadPeople(
    rows: PagePropertyRow[],
  ): Promise<Map<string, UserRef>> {
    const ids = new Set<string>();
    for (const row of rows) {
      if (row.type !== 'person') continue;
      for (const id of this.personIds(row.value)) ids.add(id);
    }

    if (ids.size === 0) return new Map();

    const users = await this.db
      .selectFrom('users')
      .select(['id', 'name', 'avatarUrl'])
      .where('id', 'in', [...ids])
      .execute();

    return new Map(users.map((user) => [user.id, toUserRef(user)]));
  }

  private personIds(value: unknown): string[] {
    if (Array.isArray(value)) {
      return value.filter((id): id is string => typeof id === 'string');
    }
    return typeof value === 'string' ? [value] : [];
  }

  /**
   * The reader's shape types `name` as a string, but a person who no longer
   * exists has no name to show and the client renders that as "Deleted user".
   */
  private peopleFor(value: unknown, people: Map<string, UserRef>): UserRef[] {
    return this.personIds(value).map(
      (id) =>
        people.get(id) ?? {
          id,
          name: null as unknown as string,
          avatarUrl: null,
        },
    );
  }

  private normalizeTypeOptions(
    type: string,
    raw: unknown,
  ): Record<string, unknown> {
    const options = asJsonObject(raw);
    if (!CHOICE_LIKE.has(type)) return options;

    const rawChoices = Array.isArray(options.choices) ? options.choices : [];
    const choices: ChoiceOption[] = rawChoices.flatMap((choice) => {
      const candidate = asJsonObject(choice);
      const id = typeof candidate.id === 'string' ? candidate.id : '';
      const name =
        typeof candidate.name === 'string' ? candidate.name.trim() : '';
      if (!id || !name) return [];
      return [
        {
          id,
          name,
          color: typeof candidate.color === 'string' ? candidate.color : 'gray',
          ...(typeof candidate.category === 'string'
            ? { category: candidate.category }
            : {}),
        },
      ];
    });

    if (choices.length > PAGE_PROPERTY_LIMITS.choices) {
      throw new BadRequestException(
        `A property can have at most ${PAGE_PROPERTY_LIMITS.choices} choices`,
      );
    }

    const ordered = Array.isArray(options.choiceOrder)
      ? (options.choiceOrder as unknown[]).filter(
          (id): id is string =>
            typeof id === 'string' &&
            choices.some((choice) => choice.id === id),
        )
      : [];
    const choiceOrder = [
      ...new Set([...ordered, ...choices.map((choice) => choice.id)]),
    ];

    const next: Record<string, unknown> = { ...options, choices, choiceOrder };
    if (hasOwn(next, 'defaultValue')) {
      const fallback = next.defaultValue;
      if (typeof fallback === 'string') {
        if (!choices.some((choice) => choice.id === fallback)) {
          delete next.defaultValue;
        }
      } else if (Array.isArray(fallback)) {
        const kept = fallback.filter(
          (id): id is string =>
            typeof id === 'string' &&
            choices.some((choice) => choice.id === id),
        );
        next.defaultValue = kept.length ? kept : null;
      } else if (fallback !== null) {
        delete next.defaultValue;
      }
    }

    return next;
  }

  /** The settings dialog sends null for an option it wants removed. */
  private patchTypeOptions(
    base: unknown,
    patch?: Record<string, unknown>,
  ): Record<string, unknown> {
    const next = asJsonObject(base);
    if (!patch) return next;
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete next[key];
      else next[key] = value;
    }
    return next;
  }

  private convertValue(
    fromType: string,
    toType: string,
    toOptions: Record<string, unknown>,
    value: unknown,
  ): unknown {
    if (value === null || value === undefined) return null;

    const single = (input: unknown) =>
      Array.isArray(input) ? (input[0] ?? null) : input;
    const multiple = (input: unknown) =>
      input === null || input === undefined
        ? null
        : Array.isArray(input)
          ? input
          : [input];

    if (fromType === 'person' && toType === 'person') {
      const ids = multiple(value);
      const allowMultiple = !!toOptions.allowMultiple;
      if (!Array.isArray(ids) || ids.length === 0) return null;
      return allowMultiple ? ids : ids[0];
    }

    if (fromType === toType) return value;

    if (TEXT_LIKE.has(fromType) && TEXT_LIKE.has(toType)) {
      return typeof value === 'string' ? value : null;
    }

    if (fromType === 'status' || fromType === 'select') {
      if (toType === 'multiSelect') {
        const ids = multiple(value);
        return Array.isArray(ids) && ids.length ? ids : null;
      }
      if (toType === 'status' || toType === 'select') return single(value);
      if (TEXT_LIKE.has(toType)) {
        return typeof value === 'string' ? value : null;
      }
      return null;
    }

    if (fromType === 'multiSelect') {
      if (toType === 'status' || toType === 'select') return single(value);
      if (TEXT_LIKE.has(toType)) {
        const ids = multiple(value);
        return Array.isArray(ids) && ids.length ? String(ids[0]) : null;
      }
      return null;
    }

    // number, date and checkbox values do not carry over to another shape
    return null;
  }

  private applySelection(
    row: PagePropertyRow,
    changes: Record<string, boolean>,
  ): unknown {
    const selected = new Set(this.personIds(row.value));
    for (const [id, picked] of Object.entries(changes)) {
      if (picked) selected.add(id);
      else selected.delete(id);
    }
    return selected.size ? [...selected] : null;
  }

  private async coerceValue(
    type: string,
    rawOptions: unknown,
    value: unknown,
    workspaceId: string,
  ): Promise<unknown> {
    if (value === null || value === undefined) return null;
    const options = asJsonObject(rawOptions);

    if (TEXT_LIKE.has(type)) {
      if (typeof value !== 'string') {
        throw new BadRequestException(`${type} values must be text`);
      }
      const limit = VALUE_LIMITS[type];
      if (limit && value.length > limit) {
        throw new BadRequestException(
          `${type} values can be at most ${limit} characters`,
        );
      }
      return value;
    }

    switch (type) {
      case 'number': {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new BadRequestException('number values must be a number');
        }
        return value;
      }
      case 'checkbox': {
        if (typeof value !== 'boolean') {
          throw new BadRequestException(
            'checkbox values must be true or false',
          );
        }
        return value;
      }
      case 'date': {
        // legacy date-only strings are still accepted and rendered
        if (typeof value === 'string') {
          if (!value) return null;
          return value;
        }
        if (typeof value !== 'object' || Array.isArray(value)) {
          throw new BadRequestException('date values must be an object');
        }
        const cell = value as Record<string, unknown>;
        if (typeof cell.start !== 'string' || !cell.start) {
          throw new BadRequestException('date values need a start');
        }
        return typeof cell.end === 'string' && cell.end
          ? { start: cell.start, end: cell.end }
          : { start: cell.start };
      }
      case 'status':
      case 'select': {
        if (typeof value !== 'string') {
          throw new BadRequestException(`${type} values must be a choice id`);
        }
        this.assertChoice(options, value);
        return value;
      }
      case 'multiSelect': {
        if (!Array.isArray(value)) {
          throw new BadRequestException('multiSelect values must be a list');
        }
        const ids = [...new Set(this.personIds(value))];
        for (const id of ids) this.assertChoice(options, id);
        return ids.length ? ids : null;
      }
      case 'person': {
        const ids = [...new Set(this.personIds(value))];
        const allowMultiple = !!options.allowMultiple;
        if (!allowMultiple && ids.length > 1) {
          throw new BadRequestException('This property holds a single person');
        }
        await this.assertWorkspaceUsers(ids, workspaceId);
        if (ids.length === 0) return null;
        return allowMultiple ? ids : ids[0];
      }
      default:
        throw new BadRequestException(`Unsupported property type: ${type}`);
    }
  }

  private assertChoice(options: Record<string, unknown>, id: string): void {
    const choices = Array.isArray(options.choices) ? options.choices : [];
    if (choices.length === 0) return;
    const known = choices.some((choice) => asJsonObject(choice).id === id);
    if (!known) {
      throw new BadRequestException('That choice no longer exists');
    }
  }

  private async assertWorkspaceUsers(
    ids: string[],
    workspaceId: string,
  ): Promise<void> {
    if (ids.length === 0) return;
    const users = await this.db
      .selectFrom('users')
      .select('id')
      .where('id', 'in', ids)
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .execute();

    if (users.length !== ids.length) {
      throw new BadRequestException('That person is not in this workspace');
    }
  }

  private async notifyChanged(page: Page, propertyIds?: string[]) {
    if (!this.wsService) return;
    try {
      await this.wsService.emitPageEvent(page.spaceId, page.id, {
        operation: 'pagePropertiesChanged',
        pageId: page.id,
        ...(propertyIds?.length ? { propertyIds } : {}),
      });
    } catch {
      // a failed notification must not fail the write
    }
  }
}
