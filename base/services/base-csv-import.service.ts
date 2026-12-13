import {
  BadRequestException,
  Injectable,
  Logger,
  PayloadTooLargeException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { MultipartFile } from '@fastify/multipart';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { BaseProperties } from '@docmost/db/types/db';
import { Selectable, sql } from 'kysely';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import * as bytes from 'bytes';
import { StringDecoder } from 'node:string_decoder';
import { v7 as uuid7 } from 'uuid';
import { generateBasePropertyId } from '../../../common/helpers/nanoid.utils';
import { bufferMultipartFile } from '../../../common/helpers/multipart.utils';
import { EnvironmentService } from '../../../integrations/environment/environment.service';
import { StorageService } from '../../../integrations/storage/storage.service';
import { QueueJob, QueueName } from '../../../integrations/queue/constants';
import {
  FileTaskStatus,
  FileTaskType,
  getFileTaskFolderPath,
} from '../../../integrations/import/utils/file.utils';
import {
  BASE_LIMITS,
  Choice,
  asJsonObject,
  toJsonb,
} from '../base.types';
import { BaseService } from './base.service';
import { BaseCellService } from './base-cell.service';
import { BaseFormulaService } from './base-formula.service';
import { BaseWsService } from '../realtime/base-ws.service';

export const BASE_CSV_IMPORT_SOURCE = 'base-csv';

/** Same order the client previews new choice colors in. */
const CHOICE_COLORS = [
  'gray',
  'red',
  'pink',
  'grape',
  'violet',
  'indigo',
  'blue',
  'cyan',
  'teal',
  'green',
  'lime',
  'yellow',
  'orange',
];

const STATUS_COMPLETE_WORDS = new Set([
  'done',
  'complete',
  'completed',
  'closed',
  'resolved',
  'finished',
  'shipped',
  'archived',
  'canceled',
  'cancelled',
  "won't do",
  'wont do',
]);

const STATUS_IN_PROGRESS_WORDS = new Set([
  'in progress',
  'doing',
  'started',
  'active',
  'in review',
  'review',
  'blocked',
  'ongoing',
  'wip',
]);

const STATUS_CATEGORY_COLORS = {
  todo: 'gray',
  inProgress: 'blue',
  complete: 'green',
};

const CHOICE_TYPES = new Set(['select', 'status', 'multiSelect']);
const NEW_PROPERTY_TYPES = new Set([
  'text',
  'longText',
  'number',
  'select',
  'status',
  'multiSelect',
  'date',
  'person',
  'checkbox',
  'url',
  'email',
]);

const MAX_IMPORT_ROWS = 100_000;
const MAX_IMPORT_COLUMNS = 200;
const MAX_IMPORT_CHOICES = 500;
const MAX_PROPERTY_NAME_LENGTH = 255;
const MAX_FILE_NAME_LENGTH = 255;
const ROW_BATCH_SIZE = 500;
const PROGRESS_STEP_ROWS = 500;

type SpecColumn =
  | { propertyId: string }
  | {
      name: string;
      type: string;
      typeOptions?: Record<string, unknown>;
    };

type Spec = {
  fileName: string;
  rowCount: number;
  columns: SpecColumn[];
  skippedValues: number;
};

type ResolvedColumn = {
  index: number;
  propertyId: string;
  type: string;
  choices: Map<string, string>;
};

function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

function statusCategory(name: string): 'todo' | 'inProgress' | 'complete' {
  const key = name.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  if (STATUS_COMPLETE_WORDS.has(key)) return 'complete';
  if (STATUS_IN_PROGRESS_WORDS.has(key)) return 'inProgress';
  return 'todo';
}

/**
 * Server half of the base CSV import. The browser converts the file into one
 * JSON array per line (values in column order) and posts it together with the
 * column mapping; this service stores the payload, then applies it in the
 * background so a large import does not hold the request open.
 */
@Injectable()
export class BaseCsvImportService {
  private readonly logger = new Logger(BaseCsvImportService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly baseService: BaseService,
    private readonly cellService: BaseCellService,
    private readonly formulaService: BaseFormulaService,
    private readonly storageService: StorageService,
    private readonly baseRealtime: BaseWsService,
    private readonly environmentService: EnvironmentService,
    @InjectQueue(QueueName.BASE_QUEUE)
    private readonly baseQueue: Queue,
  ) {}

  async enqueue(
    req: unknown,
    user: User,
    workspace: Workspace,
  ): Promise<{ id: string }> {
    const maxFileSize = bytes(this.environmentService.getFileImportSizeLimit());

    let file: MultipartFile | null = null;
    try {
      file = await (req as any).file({
        limits: { fileSize: maxFileSize, files: 1, fields: 3 },
      });
    } catch (err: any) {
      if (err?.statusCode === 413) {
        throw new PayloadTooLargeException(
          `File too large. Exceeds the ${this.environmentService.getFileImportSizeLimit()} limit`,
        );
      }
      throw new BadRequestException('Failed to read the uploaded file');
    }

    if (!file) {
      throw new BadRequestException('Failed to read the uploaded file');
    }

    const fields = (file.fields ?? {}) as Record<string, { value?: unknown }>;
    const pageId = String(fields.pageId?.value ?? '');
    if (!pageId) {
      throw new BadRequestException('pageId is required');
    }

    const spec = this.parseSpec(String(fields.spec?.value ?? ''));
    const { page } = await this.baseService.getAuthorizedBasePage(
      pageId,
      user,
      true,
    );

    const properties = await this.db
      .selectFrom('baseProperties')
      .select(['id', 'name', 'type'])
      .where('pageId', '=', page.id)
      .where('deletedAt', 'is', null)
      .execute();
    const propertyIds = new Set(properties.map((p) => p.id));

    const names = new Map(
      properties.map((property) => [nameKey(property.name), property.name]),
    );
    for (const column of spec.columns) {
      if ('propertyId' in column) {
        if (!propertyIds.has(column.propertyId)) {
          throw new BadRequestException('Unknown property in the import');
        }
        continue;
      }

      const key = nameKey(column.name);
      if (names.has(key)) {
        throw new BadRequestException(
          `A property named "${column.name}" already exists`,
        );
      }
      names.set(key, column.name);
    }

    const newColumns = spec.columns.filter((c) => !('propertyId' in c)).length;
    if (properties.length + newColumns > BASE_LIMITS.properties) {
      throw new BadRequestException(
        `A base can have at most ${BASE_LIMITS.properties} properties`,
      );
    }

    let payload: Buffer;
    try {
      payload = await bufferMultipartFile(file);
    } catch (err: any) {
      if (err?.statusCode === 413) {
        throw new PayloadTooLargeException(
          `File too large. Exceeds the ${this.environmentService.getFileImportSizeLimit()} limit`,
        );
      }
      throw new BadRequestException('Failed to read the uploaded file');
    }

    const fileTaskId = uuid7();
    const fileName = `${spec.fileName.slice(0, MAX_FILE_NAME_LENGTH)}.jsonl`;
    const filePath = `${getFileTaskFolderPath(
      FileTaskType.Import,
      workspace.id,
    )}/${fileTaskId}/${fileName}`;

    await this.storageService.upload(filePath, payload);

    await this.db
      .insertInto('fileTasks')
      .values({
        id: fileTaskId,
        type: FileTaskType.Import,
        source: BASE_CSV_IMPORT_SOURCE,
        status: FileTaskStatus.Processing,
        fileName,
        filePath,
        fileSize: payload.length,
        fileExt: 'jsonl',
        creatorId: user.id,
        spaceId: page.spaceId,
        pageId: page.id,
        workspaceId: workspace.id,
        metadata: toJsonb({ spec }),
      })
      .execute();

    await this.baseQueue.add(
      QueueJob.BASE_CSV_IMPORT,
      { fileTaskId },
      { attempts: 1 },
    );

    return { id: fileTaskId };
  }

  async runImport(fileTaskId: string): Promise<void> {
    const task = await this.db
      .selectFrom('fileTasks')
      .selectAll()
      .where('id', '=', fileTaskId)
      .executeTakeFirst();

    if (!task || !task.pageId) return;

    const spec = asJsonObject(task.metadata).spec as Spec | undefined;
    if (!spec || !Array.isArray(spec.columns)) {
      await this.fail(fileTaskId, task.pageId, 'The import payload is missing');
      return;
    }

    const totalRows = spec.rowCount;
    let importedRows = 0;
    let skippedValues = 0;

    try {
      const page = await this.db
        .selectFrom('pages')
        .select(['id', 'spaceId', 'workspaceId'])
        .where('id', '=', task.pageId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();

      if (!page) {
        await this.fail(fileTaskId, task.pageId, 'The base no longer exists');
        return;
      }

      // Access may have been withdrawn while the upload was being prepared.
      const creator = task.creatorId
        ? await this.db
            .selectFrom('users')
            .selectAll()
            .where('id', '=', task.creatorId)
            .executeTakeFirst()
        : null;
      if (!creator || creator.deletedAt) {
        await this.fail(fileTaskId, page.id, 'The importer no longer has access');
        return;
      }

      try {
        await this.baseService.getAuthorizedBasePage(page.id, creator, true);
      } catch {
        await this.fail(fileTaskId, page.id, 'The importer no longer has access');
        return;
      }

      const properties = await this.db
        .selectFrom('baseProperties')
        .selectAll()
        .where('pageId', '=', page.id)
        .where('deletedAt', 'is', null)
        .execute();
      const propertiesById = new Map(properties.map((p) => [p.id, p]));

      // Collect the values each choice column holds before creating anything,
      // so new properties and new choices get their ids up front.
      const collected: string[][] = spec.columns.map(() => []);
      for await (const values of this.readRows(task.filePath)) {
        spec.columns.forEach((column, index) => {
          const type =
            'propertyId' in column
              ? propertiesById.get(column.propertyId)?.type
              : column.type;
          if (!type || !CHOICE_TYPES.has(type)) return;
          const raw = values[index];
          if (typeof raw === 'string' && raw.trim() !== '') {
            collected[index].push(raw);
          } else if (Array.isArray(raw)) {
            for (const item of raw) {
              if (typeof item === 'string' && item.trim() !== '') {
                collected[index].push(item);
              }
            }
          }
        });
      }

      const resolved: ResolvedColumn[] = [];
      for (let index = 0; index < spec.columns.length; index++) {
        const column = spec.columns[index];
        if ('propertyId' in column) {
          const prop = propertiesById.get(column.propertyId);
          if (!prop) continue;
          const { choices, changed } = this.appendChoices(
            prop.type,
            this.readChoices(prop),
            collected[index],
          );
          if (changed) {
            await this.db
              .updateTable('baseProperties')
              .set({
                typeOptions: toJsonb({
                  ...asJsonObject(prop.typeOptions),
                  choices,
                  choiceOrder: choices.map((choice) => choice.id),
                }),
                updatedAt: new Date(),
              })
              .where('id', '=', prop.id)
              .execute();
          }
          resolved.push({
            index,
            propertyId: prop.id,
            type: prop.type,
            choices: this.choiceIds(choices),
          });
          continue;
        }

        const name = column.name?.trim();
        if (!name) continue;

        const typeOptions = { ...(column.typeOptions ?? {}) } as Record<
          string,
          unknown
        >;
        if (CHOICE_TYPES.has(column.type)) {
          const { choices } = this.appendChoices(
            column.type,
            [],
            collected[index],
          );
          typeOptions.choices = choices;
          typeOptions.choiceOrder = choices.map((choice) => choice.id);
        }

        const createdRow = await this.createProperty({
          pageId: page.id,
          workspaceId: page.workspaceId,
          name: name.slice(0, MAX_PROPERTY_NAME_LENGTH),
          type: column.type,
          typeOptions,
        });
        if (!createdRow) continue;

        resolved.push({
          index,
          propertyId: createdRow.id,
          type: createdRow.type,
          choices: this.choiceIds(this.readChoices(createdRow)),
        });
      }

      const people = await this.loadPeople(page.workspaceId);
      const allProperties = await this.db
        .selectFrom('baseProperties')
        .selectAll()
        .where('pageId', '=', page.id)
        .where('deletedAt', 'is', null)
        .execute();

      const lastRow = await this.db
        .selectFrom('baseRows')
        .select('position')
        .where('pageId', '=', page.id)
        .orderBy('position', (ob) => ob.collate('C').desc())
        .limit(1)
        .executeTakeFirst();
      let position = lastRow?.position ?? null;

      let pending: Array<{
        pageId: string;
        cells: unknown;
        position: string;
        creatorId: string;
        lastUpdatedById: string;
        workspaceId: string;
      }> = [];
      let processed = 0;

      const flush = async () => {
        if (pending.length === 0) return;
        await this.db.insertInto('baseRows').values(pending).execute();
        pending = [];
      };

      for await (const values of this.readRows(task.filePath)) {
        processed++;

        const rawCells: Record<string, unknown> = {};
        for (const column of resolved) {
          const value = values[column.index];
          const cell = this.toCell(column, value, people);
          if (cell === undefined) continue;
          if (cell === null) {
            skippedValues++;
            continue;
          }
          rawCells[column.propertyId] = cell;
        }

        const cells = this.sanitizeRow(allProperties, rawCells, () => {
          skippedValues++;
        });
        if (Object.keys(cells).length === 0) continue;

        position = generateJitteredKeyBetween(position, null);
        pending.push({
          pageId: page.id,
          cells: toJsonb(cells),
          position,
          creatorId: task.creatorId ?? (await this.fallbackUserId(page.workspaceId)),
          lastUpdatedById:
            task.creatorId ?? (await this.fallbackUserId(page.workspaceId)),
          workspaceId: page.workspaceId,
        });
        importedRows++;

        if (pending.length >= ROW_BATCH_SIZE) {
          await flush();
        }

        if (processed % PROGRESS_STEP_ROWS === 0) {
          this.baseRealtime.emitToBase(page.id, {
            operation: 'base:import:progress',
            pageId: page.id,
            fileTaskId,
            processedRows: processed,
            totalRows,
          });
        }
      }

      await flush();
      await this.formulaService.recompute(page.id);

      await this.complete(fileTaskId, page.id, {
        totalRows,
        importedRows,
        skippedValues: skippedValues + (spec.skippedValues ?? 0),
      });
    } catch (err) {
      this.logger.error(`Base CSV import ${fileTaskId} failed: ${err}`);
      await this.fail(fileTaskId, task.pageId, 'The import could not be completed');
    }
  }

  private parseSpec(raw: string): Spec {
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new BadRequestException('Invalid import spec');
    }

    if (!parsed || !Array.isArray(parsed.columns) || parsed.columns.length === 0) {
      throw new BadRequestException('Invalid import spec');
    }
    if (parsed.columns.length > MAX_IMPORT_COLUMNS) {
      throw new BadRequestException(
        `You can import up to ${MAX_IMPORT_COLUMNS} columns at a time`,
      );
    }
    if (!Number.isInteger(parsed.rowCount) || parsed.rowCount < 0) {
      throw new BadRequestException('Invalid import spec');
    }
    if (parsed.rowCount > MAX_IMPORT_ROWS) {
      throw new BadRequestException(
        `You can import up to ${MAX_IMPORT_ROWS.toLocaleString('en-US')} rows at a time`,
      );
    }

    for (const column of parsed.columns) {
      if (column?.propertyId) {
        if (typeof column.propertyId !== 'string') {
          throw new BadRequestException('Invalid import spec');
        }
        continue;
      }
      if (typeof column?.name !== 'string' || !column.name.trim()) {
        throw new BadRequestException('Invalid import spec');
      }
      if (!NEW_PROPERTY_TYPES.has(column.type)) {
        throw new BadRequestException(`Unsupported column type ${column.type}`);
      }
    }

    return {
      fileName: typeof parsed.fileName === 'string' ? parsed.fileName : 'import',
      rowCount: parsed.rowCount,
      skippedValues: Number.isInteger(parsed.skippedValues)
        ? parsed.skippedValues
        : 0,
      columns: parsed.columns,
    };
  }

  /**
   * Streams the stored payload one JSON array per line, so a large import is
   * never held in memory whole.
   */
  private async *readRows(filePath: string): AsyncGenerator<unknown[]> {
    const stream = await this.storageService.readStream(filePath);
    const decoder = new StringDecoder('utf8');
    let carry = '';

    for await (const chunk of stream as AsyncIterable<Buffer>) {
      carry += decoder.write(chunk);
      let newline = carry.indexOf('\n');
      while (newline !== -1) {
        const line = carry.slice(0, newline);
        carry = carry.slice(newline + 1);
        const values = this.parseLine(line);
        if (values) yield values;
        newline = carry.indexOf('\n');
      }
    }

    carry += decoder.end();
    const values = this.parseLine(carry);
    if (values) yield values;
  }

  private parseLine(line: string): unknown[] | null {
    try {
      const values = JSON.parse(line);
      return Array.isArray(values) ? values : null;
    } catch {
      return null;
    }
  }

  private readChoices(prop: { typeOptions: unknown }): Choice[] {
    const choices = asJsonObject(prop.typeOptions).choices;
    if (!Array.isArray(choices)) return [];
    return choices.filter(
      (choice): choice is Choice =>
        Boolean(choice) && typeof (choice as Choice).id === 'string',
    );
  }

  /** Adds the names that are not on the property yet, in first-seen order. */
  private appendChoices(
    type: string,
    existing: Choice[],
    names: string[],
  ): { choices: Choice[]; changed: boolean } {
    const choices = [...existing];
    const seen = new Set(choices.map((choice) => nameKey(choice.name)));
    let changed = false;

    for (const name of names) {
      const key = nameKey(name);
      if (!key || seen.has(key)) continue;
      if (choices.length >= MAX_IMPORT_CHOICES) break;
      seen.add(key);
      choices.push(this.makeChoice(type, name.trim(), choices.length));
      changed = true;
    }

    return { choices, changed };
  }

  private makeChoice(type: string, name: string, index: number): Choice {
    if (type === 'status') {
      const category = statusCategory(name);
      return {
        id: generateBasePropertyId(),
        name,
        color: STATUS_CATEGORY_COLORS[category],
        category,
      };
    }
    return {
      id: generateBasePropertyId(),
      name,
      color: CHOICE_COLORS[index % CHOICE_COLORS.length],
    };
  }

  private choiceIds(choices: Choice[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const choice of choices) {
      const key = nameKey(choice.name);
      if (!map.has(key)) map.set(key, choice.id);
    }
    return map;
  }

  private async loadPeople(
    workspaceId: string,
  ): Promise<{ byEmail: Map<string, string>; byName: Map<string, string> }> {
    const users = await this.db
      .selectFrom('users')
      .select(['id', 'email', 'name'])
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .execute();

    const byEmail = new Map<string, string>();
    const byName = new Map<string, string>();
    for (const user of users) {
      if (user.email) byEmail.set(nameKey(user.email), user.id);
      if (user.name) byName.set(nameKey(user.name), user.id);
    }
    return { byEmail, byName };
  }

  /** Returns undefined to drop the value, null when it was imported as empty. */
  private toCell(
    column: ResolvedColumn,
    value: unknown,
    people: { byEmail: Map<string, string>; byName: Map<string, string> },
  ): unknown {
    if (value === null || value === undefined || value === '') return undefined;

    switch (column.type) {
      case 'select':
      case 'status': {
        if (typeof value !== 'string') return null;
        return column.choices.get(nameKey(value)) ?? null;
      }
      case 'multiSelect': {
        if (!Array.isArray(value)) return null;
        const ids = value
          .filter((item): item is string => typeof item === 'string')
          .map((item) => column.choices.get(nameKey(item)))
          .filter((id): id is string => Boolean(id));
        return ids.length > 0 ? ids : null;
      }
      case 'person': {
        const tokens = Array.isArray(value)
          ? value
          : typeof value === 'string'
            ? [value]
            : [];
        const ids = tokens
          .filter((item): item is string => typeof item === 'string')
          .map(
            (token) =>
              people.byEmail.get(nameKey(token)) ??
              people.byName.get(nameKey(token)),
          )
          .filter((id): id is string => Boolean(id));
        return ids.length > 0 ? ids : null;
      }
      default:
        return value;
    }
  }

  private sanitizeRow(
    properties: Selectable<BaseProperties>[],
    rawCells: Record<string, unknown>,
    onSkip: () => void,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [propertyId, value] of Object.entries(rawCells)) {
      try {
        const sanitized = this.cellService.sanitize(properties, {
          [propertyId]: value,
        });
        for (const [key, cell] of Object.entries(sanitized)) {
          if (cell === null || cell === undefined) continue;
          out[key] = cell;
        }
      } catch {
        // a value the cell rules refuse is left empty and counted
        onSkip();
      }
    }
    return out;
  }

  private async createProperty(input: {
    pageId: string;
    workspaceId: string;
    name: string;
    type: string;
    typeOptions: Record<string, unknown>;
  }) {
    const siblings = await this.db
      .selectFrom('baseProperties')
      .select(['id', 'position'])
      .where('pageId', '=', input.pageId)
      .where('deletedAt', 'is', null)
      .execute();

    const last = siblings.reduce<{ position: string } | null>(
      (max, prop) =>
        !max || prop.position > max.position ? { position: prop.position } : max,
      null,
    );
    const position = generateJitteredKeyBetween(last?.position ?? null, null);

    // Bumping the schema version tells open bases to refetch the new column.
    await this.db
      .updateTable('pages')
      .set({
        baseSchemaVersion: sql`base_schema_version + 1`,
        updatedAt: new Date(),
      })
      .where('id', '=', input.pageId)
      .execute();

    return this.db
      .insertInto('baseProperties')
      .values({
        id: generateBasePropertyId(),
        pageId: input.pageId,
        name: input.name,
        type: input.type,
        position,
        typeOptions: toJsonb(input.typeOptions),
        isPrimary: false,
        workspaceId: input.workspaceId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  private async fallbackUserId(workspaceId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('users')
      .select('id')
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .orderBy('createdAt', 'asc')
      .limit(1)
      .executeTakeFirst();
    return row?.id ?? null;
  }

  private async complete(
    fileTaskId: string,
    pageId: string,
    result: { totalRows: number; importedRows: number; skippedValues: number },
  ): Promise<void> {
    await this.db
      .updateTable('fileTasks')
      .set({
        status: FileTaskStatus.Success,
        metadata: toJsonb({ ...result }),
        updatedAt: new Date(),
      })
      .where('id', '=', fileTaskId)
      .execute();

    this.baseRealtime.emitToBase(pageId, {
      operation: 'base:import:completed',
      pageId,
      fileTaskId,
      totalRows: result.totalRows,
      status: 'success',
      importedRows: result.importedRows,
      skippedValues: result.skippedValues,
      error: null,
    });
  }

  private async fail(
    fileTaskId: string,
    pageId: string,
    message: string,
  ): Promise<void> {
    await this.db
      .updateTable('fileTasks')
      .set({
        status: FileTaskStatus.Failed,
        errorMessage: message,
        updatedAt: new Date(),
      })
      .where('id', '=', fileTaskId)
      .execute();

    this.baseRealtime.emitToBase(pageId, {
      operation: 'base:import:completed',
      pageId,
      fileTaskId,
      totalRows: 0,
      status: 'failed',
      importedRows: 0,
      skippedValues: 0,
      error: message,
    });
  }
}
