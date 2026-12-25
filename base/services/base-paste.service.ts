import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { BaseProperties } from '@docmost/db/types/db';
import { User } from '@docmost/db/types/entity.types';
import { executeTx } from '@docmost/db/utils';
import { Selectable, sql } from 'kysely';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import { generateBasePropertyId } from '../../../common/helpers/nanoid.utils';
import {
  BASE_LIMITS,
  READ_ONLY_PROPERTY_TYPES,
  SerializedBaseProperty,
  SerializedBaseRow,
  asJsonObject,
  toJsonb,
} from '../base.types';
import { BulkUpdateRowsDto, DuplicateRowsDto, PasteDto } from '../dto/base.dto';
import { BaseService, serializeProperty } from './base.service';
import { BaseCellService } from './base-cell.service';
import { BaseFormulaService } from './base-formula.service';
import { BaseRelationService } from './base-relation.service';
import { serializeRow } from './base-row.service';
import { BaseWsService } from '../realtime/base-ws.service';

type AnyProperty = Selectable<BaseProperties>;

/** A pasted block larger than this is refused before any work is done. */
export const MAX_PASTE_CELLS = 20000;

/** A paste may add at most this many properties, one per pasted column. */
const MAX_PASTE_COLUMNS = 50;

const CHOICE_TYPES = new Set(['select', 'status', 'multiSelect']);

/**
 * Colours cycled onto choices a paste creates, matching the client palette so a
 * column pasted from a spreadsheet does not arrive grey.
 */
const NEW_CHOICE_COLORS = [
  'blue',
  'green',
  'orange',
  'violet',
  'cyan',
  'pink',
  'teal',
  'yellow',
  'indigo',
  'lime',
  'red',
  'grape',
  'gray',
];

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const CHECKBOX_TRUE = new Set(['true', 'yes', 'y', '1', 'x', '✓', 'checked']);
const CHECKBOX_FALSE = new Set(['false', 'no', 'n', '0', '', 'unchecked']);

function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

/** The property type a pasted column of text most likely means. */
export function inferPropertyType(values: readonly string[]): string {
  const sample = values.filter((value) => value.trim() !== '');
  if (sample.length === 0) return 'text';

  if (sample.every((value) => Number.isFinite(Number(value)))) return 'number';
  if (sample.every((value) => CHECKBOX_TRUE.has(nameKey(value)) || CHECKBOX_FALSE.has(nameKey(value)))) {
    return 'checkbox';
  }
  if (sample.every((value) => YMD_PATTERN.test(value) || ISO_INSTANT_PATTERN.test(value))) {
    return 'date';
  }
  if (sample.every((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()))) {
    return 'email';
  }
  if (sample.every((value) => /^https?:\/\//i.test(value.trim()))) return 'url';

  // A short, repeating set of labels is a select: pasting a status column should
  // give columns with options, not free text.
  const distinct = new Set(sample.map((value) => nameKey(value)));
  if (distinct.size <= 12 && sample.length >= 2) return 'select';

  return 'text';
}

/** One pasted column, resolved to a property and the choices it may create. */
type ResolvedColumn = {
  index: number;
  propertyId: string;
  type: string;
  /** Choice name -> id, for the select and status columns. */
  choices: Map<string, string>;
};

/**
 * Bulk writes for the grid: pasting a block from a spreadsheet or another
 * document, patching many cells at once, and duplicating rows.
 *
 * A paste is one transaction: the columns it needs, the choices it names and
 * every row it creates land together or not at all, so a half-pasted grid never
 * shows up for the next viewer. Cell values still go through
 * {@link BaseCellService}, so a pasted block obeys the same per-type rules as
 * anything typed by hand.
 */
@Injectable()
export class BasePasteService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly baseService: BaseService,
    private readonly cellService: BaseCellService,
    private readonly formulaService: BaseFormulaService,
    private readonly relationService: BaseRelationService,
    private readonly baseRealtime: BaseWsService,
  ) {}

  /**
   * Writes a pasted grid into a base.
   *
   * With `hasHeader` the first row names the columns: a name that matches a live
   * property reuses it, and any other name becomes a new column when
   * `createProperties` allows it. Without one - the default, since a paste
   * normally lands in cells rather than naming them - the columns are mapped
   * from `anchorPropertyId` onwards, in property order.
   *
   * The block starts at `anchorRowId` when given - its first data row fills that
   * row - and otherwise appends at the end.
   */
  async paste(dto: PasteDto, user: User) {
    const { page } = await this.baseService.getAuthorizedBasePage(
      dto.pageId,
      user,
      true,
    );

    const matrix = this.readMatrix(dto.matrix);
    // A paste fills cells where it lands; it only reads a header row when the
    // caller says the block has one (an import, for instance).
    const hasHeader = dto.hasHeader ?? false;
    const createProperties = dto.createProperties ?? true;

    const properties = await this.allProperties(dto.pageId);
    const header = hasHeader ? (matrix[0] ?? []) : [];
    const body = hasHeader ? matrix.slice(1) : matrix;

    if (body.length === 0) {
      throw new BadRequestException('Nothing to paste');
    }

    const columns = dto.targetPropertyIds?.length
      ? this.resolveTargetColumns(dto.targetPropertyIds, body, properties)
      : createProperties && hasHeader
        ? await this.resolveColumnsWithNewOnes({
            pageId: dto.pageId,
            workspaceId: page.workspaceId,
            header,
            body,
            properties,
            userId: user.id,
          })
        : this.resolveColumns(header, body, properties, dto.anchorPropertyId);

    if (columns.length === 0) {
      throw new BadRequestException('No column could be matched');
    }

    // One cell dropped onto a whole selection fills it, the way a spreadsheet
    // fills a highlighted block.
    const block = this.tileBlock(body, columns.length, dto.targetRowIds?.length);

    // A label the column does not have yet becomes an option rather than being
    // dropped, so pasting a status column from elsewhere lands.
    const writable = await this.ensureColumnChoices(columns, block, properties);

    const slots = this.rowSlots(dto, block.length);
    if (slots.length === 0) return { rows: [], properties: [] };

    const written = await executeTx(this.db, async (trx) => {
      const created: SerializedBaseRow[] = [];
      const updatedRows: SerializedBaseRow[] = [];

      // New rows go right after the row they follow and never past the row that
      // came next, so a pasted block keeps its place instead of scattering.
      const point = await this.insertionPoint(
        trx,
        dto.pageId,
        slots,
        dto.anchorRowId,
      );
      let lower = point.lower;
      const upper = point.upper;

      for (let index = 0; index < slots.length; index += 1) {
        const slot = slots[index];
        const cells = this.cellsFor(columns, block[index] ?? [], writable, {
          clearEmpty: slot !== null,
        });

        if (!slot) {
          // A line that matches no column leaves nothing to add: an empty row
          // would only be noise.
          if (Object.keys(cells).length === 0) continue;

          const position = generateJitteredKeyBetween(lower, upper);
          lower = position;

          const inserted = await trx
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

          created.push(serializeRow(inserted));
          continue;
        }

        const patched = await this.patchRow({
          trx,
          pageId: dto.pageId,
          rowId: slot,
          cells,
          properties: writable,
          userId: user.id,
        });
        if (patched) updatedRows.push(patched);
      }

      return { created, updated: updatedRows };
    });

    const { created, updated } = written;
    const rows = [...created, ...updated];
    if (rows.length === 0) return { rows: [], properties: [] };

    const recomputed = await this.formulaService.recompute(dto.pageId, {
      rowIds: rows.map((row) => row.id),
      silent: true,
    });
    for (const patch of recomputed.updated) {
      const target = rows.find((row) => row.id === patch.rowId);
      if (target) target.cells = patch.cells;
    }

    for (const row of created) {
      this.baseRealtime.emitToBase(dto.pageId, {
        operation: 'base:row:created',
        pageId: dto.pageId,
        row,
        references: { users: {} },
        requestId: dto.requestId ?? null,
      });
    }

    for (const row of updated) {
      this.baseRealtime.emitToBase(dto.pageId, {
        operation: 'base:row:updated',
        pageId: dto.pageId,
        rowId: row.id,
        updatedCells: row.cells,
        updatedAt: row.updatedAt,
        lastUpdatedById: user.id,
        requestId: dto.requestId ?? null,
      });
    }

    const createdProperties = await this.allProperties(dto.pageId);
    const fresh = createdProperties.filter(
      (property) => !properties.some((known) => known.id === property.id),
    );

    return { rows, properties: fresh.map(serializeProperty) };
  }

  /** Patches many rows in one call, for a selection edited at once. */
  async bulkUpdate(dto: BulkUpdateRowsDto, user: User) {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);
    if (dto.rows.length === 0) return { rows: [] };

    const properties = await this.allProperties(dto.pageId);
    const ids = dto.rows.map((entry) => entry.rowId);
    const existing = await this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('id', 'in', ids)
      .where('deletedAt', 'is', null)
      .execute();

    const byId = new Map(existing.map((row) => [row.id, row]));
    const updated: SerializedBaseRow[] = [];

    for (const entry of dto.rows) {
      const current = byId.get(entry.rowId);
      if (!current) continue;

      const cells = this.cellService.sanitize(properties, entry.cells);
      const before = asJsonObject(current.cells);
      const after: Record<string, unknown> = { ...before };
      for (const [key, value] of Object.entries(cells)) {
        if (value === null || value === undefined) delete after[key];
        else after[key] = value;
      }

      const row = await this.db
        .updateTable('baseRows')
        .set({
          cells: sql`jsonb_set_many(cells, ${toJsonb(cells)})`,
          lastUpdatedById: user.id,
          updatedAt: new Date(),
        })
        .where('id', '=', entry.rowId)
        .where('pageId', '=', dto.pageId)
        .returningAll()
        .executeTakeFirstOrThrow();

      await this.relationService.applyCellChanges({
        pageId: dto.pageId,
        rowId: entry.rowId,
        properties,
        before,
        after,
        workspaceId: current.workspaceId,
      });

      updated.push(serializeRow(row));
    }

    if (updated.length > 0) {
      await this.formulaService.recompute(dto.pageId, {
        rowIds: updated.map((row) => row.id),
        silent: true,
      });

      for (const row of updated) {
        this.baseRealtime.emitToBase(dto.pageId, {
          operation: 'base:row:updated',
          pageId: dto.pageId,
          rowId: row.id,
          updatedCells: row.cells,
          updatedAt: row.updatedAt,
          lastUpdatedById: user.id,
          requestId: dto.requestId ?? null,
        });
      }
    }

    return { rows: updated };
  }

  /** Copies rows, cells and all, placing each copy right below its original. */
  async duplicate(dto: DuplicateRowsDto, user: User) {
    const { page } = await this.baseService.getAuthorizedBasePage(
      dto.pageId,
      user,
      true,
    );
    if (dto.rowIds.length === 0) return { rows: [] };

    const originals = await this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('id', 'in', dto.rowIds)
      .where('deletedAt', 'is', null)
      .orderBy('position', (ob) => ob.collate('C').asc())
      .execute();

    const copies: SerializedBaseRow[] = [];

    for (const original of originals) {
      const next = await this.db
        .selectFrom('baseRows')
        .select('position')
        .where('pageId', '=', dto.pageId)
        .where('deletedAt', 'is', null)
        .where(
          sql<boolean>`position COLLATE "C" > ${original.position}::text COLLATE "C"`,
        )
        .orderBy('position', (ob) => ob.collate('C').asc())
        .limit(1)
        .executeTakeFirst();

      const inserted = await this.db
        .insertInto('baseRows')
        .values({
          pageId: dto.pageId,
          cells: toJsonb(asJsonObject(original.cells)),
          position: generateJitteredKeyBetween(
            original.position,
            next?.position ?? null,
          ),
          creatorId: user.id,
          lastUpdatedById: user.id,
          workspaceId: page.workspaceId,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      copies.push(serializeRow(inserted));
    }

    if (copies.length > 0) {
      await this.formulaService.recompute(dto.pageId, {
        rowIds: copies.map((row) => row.id),
        silent: true,
      });

      for (const row of copies) {
        this.baseRealtime.emitToBase(dto.pageId, {
          operation: 'base:row:created',
          pageId: dto.pageId,
          row,
          references: { users: {} },
          requestId: dto.requestId ?? null,
        });
      }
    }

    return { rows: copies };
  }

  private readMatrix(matrix: string[][]): string[][] {
    if (!Array.isArray(matrix) || matrix.length === 0) {
      throw new BadRequestException('Paste needs at least one cell');
    }

    let cells = 0;
    for (const line of matrix) {
      if (!Array.isArray(line)) {
        throw new BadRequestException('Paste rows must be lists of cells');
      }
      cells += line.length;
    }
    if (cells > MAX_PASTE_CELLS) {
      throw new BadRequestException(
        `A paste can hold at most ${MAX_PASTE_CELLS} cells`,
      );
    }

    return matrix.map((line) => line.map((cell) => (cell == null ? '' : String(cell))));
  }

  /**
   * The columns a paste that lands on a selection writes: the selected
   * properties in order, and the columns after them when the block is wider than
   * the selection, so nothing pasted is silently dropped.
   */
  private resolveTargetColumns(
    targetPropertyIds: readonly string[],
    body: readonly string[][],
    properties: readonly AnyProperty[],
  ): ResolvedColumn[] {
    const byId = new Map(properties.map((property) => [property.id, property]));
    const width = Math.max(
      targetPropertyIds.length,
      body.reduce((max, line) => Math.max(max, line.length), 0),
    );

    const columns: ResolvedColumn[] = [];
    const used = new Set<string>();

    targetPropertyIds.forEach((id, index) => {
      const property = byId.get(id);
      if (!property || used.has(id)) return;
      used.add(id);
      columns.push({
        index,
        propertyId: property.id,
        type: property.type,
        choices: this.choiceIds(property),
      });
    });

    if (columns.length === 0) return columns;

    // A block wider than the selection spills into the columns that follow it.
    const lastId = targetPropertyIds[targetPropertyIds.length - 1];
    let cursor = properties.findIndex((property) => property.id === lastId);
    let columnIndex = targetPropertyIds.length;

    while (columnIndex < width && cursor >= 0) {
      cursor += 1;
      const property = properties[cursor];
      if (!property) break;
      if (used.has(property.id)) continue;
      used.add(property.id);
      columns.push({
        index: columnIndex,
        propertyId: property.id,
        type: property.type,
        choices: this.choiceIds(property),
      });
      columnIndex += 1;
    }

    return columns;
  }

  /**
   * Adds the choices the pasted columns name but their property does not have,
   * so a label pasted into a select or status column lands as an option instead
   * of being dropped.
   */
  private async ensureColumnChoices(
    columns: ResolvedColumn[],
    body: readonly string[][],
    properties: readonly AnyProperty[],
  ): Promise<AnyProperty[]> {
    const byId = new Map(properties.map((property) => [property.id, property]));
    const extended = new Map<string, AnyProperty>();

    for (const column of columns) {
      if (!CHOICE_TYPES.has(column.type)) continue;
      const property = byId.get(column.propertyId);
      if (!property) continue;

      const values = body.flatMap((line) => {
        const raw = line[column.index] ?? '';
        return column.type === 'multiSelect' ? raw.split(',') : [raw];
      });

      const options = await this.ensureChoices(property, values);
      column.choices = options.ids;
      if (options.changed) {
        // A cell write is validated against the options the property carried,
        // so the new ones travel with a copy of it.
        extended.set(property.id, {
          ...property,
          typeOptions: options.typeOptions,
        } as AnyProperty);
      }
    }

    if (extended.size === 0) return [...properties];
    return properties.map((property) => extended.get(property.id) ?? property);
  }

  /**
   * A single pasted cell dropped onto a selection fills all of it, the way a
   * spreadsheet fills a highlighted block. A larger block keeps its own shape.
   */
  private tileBlock(
    body: readonly string[][],
    columns: number,
    selectedRows?: number,
  ): string[][] {
    const lines = body.map((line) => [...line]);
    const single = lines.length === 1 && lines[0].length === 1 ? lines[0][0] : null;
    if (single === null) return lines;

    const rows = Math.max(lines.length, selectedRows ?? 0);
    if (rows <= 1 && columns <= 1) return lines;

    return Array.from({ length: rows }, () =>
      Array.from({ length: Math.max(columns, 1) }, () => single),
    );
  }

  /**
   * The row each pasted line lands in: the selected rows in order, then the row
   * the paste started on, then new rows. `null` means "add a row here".
   */
  private rowSlots(dto: PasteDto, lines: number): (string | null)[] {
    const targets = dto.targetRowIds ?? [];
    const slots: (string | null)[] = [];

    for (let index = 0; index < lines; index += 1) {
      const target = targets[index];
      if (target) {
        slots.push(target);
        continue;
      }

      // Without a selection the block fills the row it was pasted on first.
      const isAnchor = index === 0 && targets.length === 0 && dto.anchorRowId;
      slots.push(isAnchor ? dto.anchorRowId! : null);
    }

    return slots;
  }

  private async allProperties(pageId: string): Promise<AnyProperty[]> {
    return this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .orderBy('position', (ob) => ob.collate('C').asc())
      .execute();
  }

  /** Matches pasted headers to live properties, in property order. */
  private resolveColumns(
    header: readonly string[],
    body: readonly string[][],
    properties: readonly AnyProperty[],
    anchorPropertyId?: string,
  ): ResolvedColumn[] {
    const columns: ResolvedColumn[] = [];
    const byName = new Map<string, AnyProperty>();
    for (const property of properties) {
      byName.set(nameKey(property.name), property);
    }

    const anchorIndex = anchorPropertyId
      ? properties.findIndex((property) => property.id === anchorPropertyId)
      : -1;
    const width = Math.max(
      header.length,
      body.reduce((max, line) => Math.max(max, line.length), 0),
    );

    for (let index = 0; index < width; index += 1) {
      const title = header[index];
      let property: AnyProperty | undefined;

      if (title && title.trim() !== '') {
        property = byName.get(nameKey(title));
      } else if (anchorIndex >= 0) {
        // No header row: the columns follow the anchor in property order.
        property = properties[anchorIndex + index];
      }

      if (!property) continue;

      columns.push({
        index,
        propertyId: property.id,
        type: property.type,
        choices: this.choiceIds(property),
      });
    }

    return columns;
  }

  /**
   * Resolves the columns of a header paste, creating the ones the base does not
   * have. The type comes from the values, so a column of numbers lands as a
   * number column and a column of repeated labels as a select.
   */
  private async resolveColumnsWithNewOnes(input: {
    pageId: string;
    workspaceId: string;
    header: readonly string[];
    body: readonly string[][];
    properties: readonly AnyProperty[];
    userId: string;
  }): Promise<ResolvedColumn[]> {
    const { pageId, workspaceId, header, body, properties } = input;
    const resolved: ResolvedColumn[] = [];
    const byName = new Map<string, AnyProperty>();
    for (const property of properties) {
      byName.set(nameKey(property.name), property);
    }

    const width = Math.max(
      header.length,
      body.reduce((max, line) => Math.max(max, line.length), 0),
    );
    const toCreate = [...header].filter(
      (title) => title.trim() !== '' && !byName.has(nameKey(title)),
    );
    if (toCreate.length > MAX_PASTE_COLUMNS) {
      throw new BadRequestException(
        `A paste can add at most ${MAX_PASTE_COLUMNS} columns`,
      );
    }
    if (properties.length + toCreate.length > BASE_LIMITS.properties) {
      throw new BadRequestException(
        `A base can have at most ${BASE_LIMITS.properties} properties`,
      );
    }

    for (let index = 0; index < width; index += 1) {
      const title = (header[index] ?? '').trim();
      if (title === '') continue;

      const values = body.map((line) => line[index] ?? '');
      let property = byName.get(nameKey(title));

      if (!property) {
        property = await this.createPastedProperty({
          pageId,
          workspaceId,
          name: title,
          type: inferPropertyType(values),
          values,
        });
        byName.set(nameKey(title), property);
      }

      resolved.push({
        index,
        propertyId: property.id,
        type: property.type,
        choices: this.choiceIds(property),
      });
    }

    return resolved;
  }

  private async createPastedProperty(input: {
    pageId: string;
    workspaceId: string;
    name: string;
    type: string;
    values: readonly string[];
  }): Promise<AnyProperty> {
    const siblings = await this.db
      .selectFrom('baseProperties')
      .select(['id', 'position'])
      .where('pageId', '=', input.pageId)
      .where('deletedAt', 'is', null)
      .execute();

    const last = siblings.reduce<{ position: string } | null>(
      (max, property) =>
        !max || property.position > max.position
          ? { position: property.position }
          : max,
      null,
    );

    const typeOptions: Record<string, unknown> = {};
    if (CHOICE_TYPES.has(input.type)) {
      const choices = this.buildChoices(input.type, input.values, []);
      typeOptions.choices = choices;
      typeOptions.choiceOrder = choices.map((choice) => choice.id);
    }

    // Bumping the schema version tells open bases to pick the column up.
    await this.db
      .updateTable('pages')
      .set({
        baseSchemaVersion: sql`base_schema_version + 1`,
        updatedAt: new Date(),
      })
      .where('id', '=', input.pageId)
      .execute();

    const created = await this.db
      .insertInto('baseProperties')
      .values({
        id: generateBasePropertyId(),
        pageId: input.pageId,
        name: input.name.slice(0, 200),
        type: input.type,
        position: generateJitteredKeyBetween(last?.position ?? null, null),
        typeOptions: toJsonb(typeOptions),
        isPrimary: false,
        workspaceId: input.workspaceId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    return created;
  }

  /**
   * Adds the choices a pasted column names but the property does not have, and
   * returns the whole name -> id map.
   */
  private async ensureChoices(
    property: AnyProperty,
    values: readonly string[],
  ): Promise<{
    ids: Map<string, string>;
    typeOptions: Record<string, unknown>;
    changed: boolean;
  }> {
    const known = this.choiceIds(property);
    if (!CHOICE_TYPES.has(property.type)) {
      return {
        ids: known,
        typeOptions: asJsonObject(property.typeOptions),
        changed: false,
      };
    }

    const missing = values
      .map((value) => value.trim())
      .filter((value) => value !== '' && !known.has(nameKey(value)));
    if (missing.length === 0) {
      return {
        ids: known,
        typeOptions: asJsonObject(property.typeOptions),
        changed: false,
      };
    }

    const unique = [...new Set(missing.map((value) => value.trim()))].slice(
      0,
      BASE_LIMITS.multiSelectChoices,
    );

    const existing = this.readChoices(property);
    const choices = this.buildChoices(property.type, unique, existing);
    const order = choices.map((choice) => choice.id);
    const typeOptions = {
      ...asJsonObject(property.typeOptions),
      choices,
      choiceOrder: order,
    };

    await this.db
      .updateTable('baseProperties')
      .set({ typeOptions: toJsonb(typeOptions), updatedAt: new Date() })
      .where('id', '=', property.id)
      .execute();

    const merged = new Map(known);
    for (const choice of choices) {
      const name = typeof choice.name === 'string' ? choice.name : '';
      const id = typeof choice.id === 'string' ? choice.id : '';
      if (name && id) merged.set(nameKey(name), id);
    }

    return { ids: merged, typeOptions, changed: true };
  }

  private buildChoices(
    type: string,
    values: readonly string[],
    existing: readonly Record<string, unknown>[],
  ): Record<string, unknown>[] {
    const choices = [...existing];
    const seen = new Set(choices.map((choice) => nameKey(String(choice.name))));

    for (const value of values) {
      const name = value.trim();
      if (name === '') continue;
      const key = nameKey(name);
      if (seen.has(key)) continue;
      seen.add(key);

      const color = NEW_CHOICE_COLORS[choices.length % NEW_CHOICE_COLORS.length];
      choices.push({
        id: `${type === 'status' ? 'st' : 'ch'}_${generateBasePropertyId()}`,
        name,
        color,
        ...(type === 'status' ? { category: 'todo' } : {}),
      });
    }

    return choices;
  }

  private readChoices(property: AnyProperty): Record<string, unknown>[] {
    const choices = asJsonObject(property.typeOptions).choices;
    return Array.isArray(choices)
      ? (choices as Record<string, unknown>[])
      : [];
  }

  private choiceIds(property: AnyProperty): Map<string, string> {
    const ids = new Map<string, string>();
    for (const choice of this.readChoices(property)) {
      const name = typeof choice.name === 'string' ? choice.name : '';
      const id = typeof choice.id === 'string' ? choice.id : '';
      if (name && id) ids.set(nameKey(name), id);
    }
    return ids;
  }

  /** Turns one pasted line into the cells its columns accept. */
  private cellsFor(
    columns: readonly ResolvedColumn[],
    line: readonly string[],
    properties: readonly AnyProperty[],
    options: { clearEmpty?: boolean } = {},
  ): Record<string, unknown> {
    const byId = new Map(properties.map((property) => [property.id, property]));
    const cells: Record<string, unknown> = {};

    for (const column of columns) {
      const property = byId.get(column.propertyId);
      if (!property) continue;
      if (READ_ONLY_PROPERTY_TYPES.has(property.type)) continue;

      const raw = line[column.index];
      if (isEmptyValue(raw)) {
        // A hole pasted over a filled cell clears it, as a spreadsheet does; on
        // a new row there is nothing to clear.
        if (options.clearEmpty) cells[column.propertyId] = null;
        continue;
      }

      const text = String(raw);
      let value: unknown;

      switch (column.type) {
        case 'select':
        case 'status':
          value = column.choices.get(nameKey(text)) ?? null;
          break;
        case 'multiSelect': {
          const ids = text
            .split(',')
            .map((item) => column.choices.get(nameKey(item)))
            .filter((id): id is string => Boolean(id));
          value = ids.length > 0 ? ids : null;
          break;
        }
        case 'checkbox':
          value = CHECKBOX_TRUE.has(nameKey(text));
          break;
        case 'date':
          value = { start: text.trim() };
          break;
        case 'number':
          value = text.trim();
          break;
        case 'person':
        case 'page':
        case 'relation':
        case 'file':
          // These name other records; a pasted label cannot become one safely.
          value = null;
          break;
        default:
          value = text;
      }

      if (value === null) continue;

      try {
        const sanitized = this.cellService.sanitize(properties as AnyProperty[], {
          [column.propertyId]: value,
        });
        for (const [key, cell] of Object.entries(sanitized)) {
          if (cell === null || cell === undefined) continue;
          cells[key] = cell;
        }
      } catch {
        // A cell the rules refuse is left empty rather than failing the paste.
      }
    }

    return cells;
  }

  /**
   * Where the new rows of a paste go: after the last row the block fills, and
   * never past the row that followed it. Successive rows then stack between the
   * two, so a block keeps the order it was pasted in.
   */
  private async insertionPoint(
    trx: any,
    pageId: string,
    slots: readonly (string | null)[],
    anchorRowId?: string,
  ): Promise<{ lower: string | null; upper: string | null }> {
    const filled = slots.filter((slot): slot is string => Boolean(slot));
    const lastFilledId = filled[filled.length - 1] ?? anchorRowId ?? null;

    if (lastFilledId) {
      const row = await trx
        .selectFrom('baseRows')
        .select('position')
        .where('id', '=', lastFilledId)
        .where('pageId', '=', pageId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();

      if (row) {
        const next = await trx
          .selectFrom('baseRows')
          .select('position')
          .where('pageId', '=', pageId)
          .where('deletedAt', 'is', null)
          .where(
            sql<boolean>`position COLLATE "C" > ${row.position}::text COLLATE "C"`,
          )
          .orderBy('position', (ob: any) => ob.collate('C').asc())
          .limit(1)
          .executeTakeFirst();

        return { lower: row.position, upper: next?.position ?? null };
      }
    }

    const last = await trx
      .selectFrom('baseRows')
      .select('position')
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .orderBy('position', (ob: any) => ob.collate('C').desc())
      .limit(1)
      .executeTakeFirst();

    return { lower: last?.position ?? null, upper: null };
  }

  /** Writes cells into the row a paste starts on. */
  private async patchRow(input: {
    trx: any;
    pageId: string;
    rowId: string;
    cells: Record<string, unknown>;
    properties: AnyProperty[];
    userId: string;
  }): Promise<SerializedBaseRow | null> {
    const { trx, pageId, rowId, cells, properties, userId } = input;
    if (Object.keys(cells).length === 0) return null;

    const current = await trx
      .selectFrom('baseRows')
      .selectAll()
      .where('id', '=', rowId)
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    if (!current) return null;

    const updated = await trx
      .updateTable('baseRows')
      .set({
        cells: sql`jsonb_set_many(cells, ${toJsonb(cells)})`,
        lastUpdatedById: userId,
        updatedAt: new Date(),
      })
      .where('id', '=', rowId)
      .where('pageId', '=', pageId)
      .returningAll()
      .executeTakeFirstOrThrow();

    const before = asJsonObject(current.cells);
    const after: Record<string, unknown> = { ...before };
    for (const [key, value] of Object.entries(cells)) {
      if (value === null || value === undefined) delete after[key];
      else after[key] = value;
    }

    await this.relationService.applyCellChanges({
      pageId,
      rowId,
      properties,
      before,
      after,
      workspaceId: current.workspaceId,
    });

    return serializeRow(updated);
  }
}
