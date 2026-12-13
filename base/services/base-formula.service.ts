import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { BaseProperties, BaseRows } from '@docmost/db/types/db';
import { Selectable, sql } from 'kysely';
import {
  compileFormula,
  createEvalContext,
  evaluateCell,
  formulaCellsEqual,
  type FormulaTypeOptions,
  type PropertyLookup,
} from '@docmost/base-formula';
import { BASE_LIMITS, asJsonObject, toJsonb } from '../base.types';
import { BaseWsService } from '../realtime/base-ws.service';

type AnyProperty = Selectable<BaseProperties>;
type AnyRow = Selectable<BaseRows>;

export type FormulaRecomputeResult = {
  rowIds: string[];
  updated: Array<{ rowId: string; cells: Record<string, unknown> }>;
};

const BATCH_SIZE = 500;

/**
 * Computes formula cells.
 *
 * Values are materialised into `base_rows.cells` so they can be filtered and
 * sorted in SQL like any other property, and recomputed whenever a dependency
 * changes. Small bases are recomputed inline; larger ones are queued.
 */
@Injectable()
export class BaseFormulaService {
  private readonly logger = new Logger(BaseFormulaService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly baseRealtime: BaseWsService,
  ) {}

  isFormula(prop: AnyProperty): boolean {
    return prop.type === 'formula';
  }

  formulaProperties(properties: AnyProperty[]): AnyProperty[] {
    return properties.filter((p) => this.isFormula(p));
  }

  /**
   * Compiles a formula source against the base's properties, rejecting the
   * documented invalid cases. The result replaces whatever typeOptions the
   * client sent, so `ast`, `resultType`, `dependencies` and `volatile` can
   * never drift from the source.
   */
  compile(source: string, properties: AnyProperty[]): FormulaTypeOptions {
    if (typeof source !== 'string' || source.trim() === '') {
      throw new BadRequestException('Formula source is required');
    }

    const propMap = new Map(properties.map((p) => [p.id, p]));
    let compiled: FormulaTypeOptions;
    try {
      compiled = compileFormula(
        source,
        properties.map((p) => ({
          id: p.id,
          name: p.name,
          type: p.type,
          typeOptions: p.typeOptions,
        })),
      );
    } catch (err) {
      throw new BadRequestException(
        `Invalid formula: ${(err as Error).message}`,
      );
    }

    const relationDependency = (compiled.dependencies ?? []).find(
      (id) => propMap.get(id)?.type === 'relation',
    );
    if (relationDependency) {
      throw new BadRequestException(
        'Relation properties cannot be used in formulas',
      );
    }

    return compiled;
  }

  /**
   * Recomputes formula cells for the given rows (or the whole base when
   * `rowIds` is omitted) and persists the values that changed.
   */
  async recompute(
    pageId: string,
    options: { rowIds?: string[]; timeZone?: string; silent?: boolean } = {},
  ): Promise<FormulaRecomputeResult> {
    const properties = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .execute();

    const formulaProps = this.formulaProperties(properties).filter(
      (prop) => typeof asJsonObject(prop.typeOptions).ast === 'object',
    );

    if (formulaProps.length === 0) {
      return { rowIds: options.rowIds ?? [], updated: [] };
    }

    const lookup = new Map<string, PropertyLookup>(
      properties.map((p) => [
        p.id,
        { id: p.id, type: p.type, typeOptions: p.typeOptions },
      ]),
    );
    const zone = options.timeZone || 'UTC';
    const silent = options.silent === true;
    const now = new Date();
    const updated: FormulaRecomputeResult['updated'] = [];
    const touchedRowIds: string[] = [];

    for await (const rows of this.fetchRows(pageId, options.rowIds)) {
      for (const row of rows) {
        const cells = asJsonObject(row.cells);
        const ctx = createEvalContext({
          properties: lookup,
          zone,
          now,
          createdAt: row.createdAt ? new Date(row.createdAt) : null,
          updatedAt: row.updatedAt ? new Date(row.updatedAt) : null,
        });

        const patch: Record<string, unknown> = {};
        for (const prop of formulaProps) {
          const formulaOptions =
            prop.typeOptions as unknown as FormulaTypeOptions;
          const value = evaluateCell(
            {
              ast: formulaOptions.ast,
              resultType: formulaOptions.resultType,
            },
            cells,
            ctx,
          );
          const previous = cells[prop.id] ?? null;
          if (!formulaCellsEqual(previous, value)) {
            patch[prop.id] = value ?? null;
            cells[prop.id] = value ?? null;
          }
        }

        touchedRowIds.push(row.id);
        if (Object.keys(patch).length === 0) continue;

        const saved = await this.db
          .updateTable('baseRows')
          .set({ cells: sql`jsonb_set_many(cells, ${toJsonb(patch)})` })
          .where('id', '=', row.id)
          .where('pageId', '=', pageId)
          .returningAll()
          .executeTakeFirst();
        if (!saved) continue;

        updated.push({ rowId: row.id, cells: asJsonObject(saved.cells) });
        if (!silent) {
          this.baseRealtime.emitToBase(pageId, {
            operation: 'base:row:updated',
            pageId,
            rowId: row.id,
            updatedCells: patch,
            updatedAt: new Date(saved.updatedAt).toISOString(),
            lastUpdatedById: saved.lastUpdatedById ?? null,
            requestId: null,
          });
        }
      }
    }

    return { rowIds: touchedRowIds, updated };
  }

  async countRows(pageId: string): Promise<number> {
    const result = await this.db
      .selectFrom('baseRows')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    return Number(result?.count ?? 0);
  }

  shouldRunInBackground(rowCount: number): boolean {
    return rowCount > BASE_LIMITS.backgroundConversionRows;
  }

  /**
   * Streams rows for a base in batches, optionally restricted to `rowIds`.
   */
  private async *fetchRows(
    pageId: string,
    rowIds?: string[],
  ): AsyncGenerator<AnyRow[]> {
    if (rowIds && rowIds.length > 0) {
      for (let i = 0; i < rowIds.length; i += BATCH_SIZE) {
        const batch = rowIds.slice(i, i + BATCH_SIZE);
        const rows = await this.db
          .selectFrom('baseRows')
          .selectAll()
          .where('pageId', '=', pageId)
          .where('deletedAt', 'is', null)
          .where('id', 'in', batch)
          .execute();
        if (rows.length > 0) yield rows;
      }
      return;
    }

    let cursorId: string | null = null;
    for (;;) {
      let query = this.db
        .selectFrom('baseRows')
        .selectAll()
        .where('pageId', '=', pageId)
        .where('deletedAt', 'is', null)
        .orderBy('id', 'asc')
        .limit(BATCH_SIZE);
      if (cursorId) {
        query = query.where('id', '>', cursorId);
      }
      const rows = await query.execute();
      if (rows.length === 0) return;
      cursorId = rows[rows.length - 1].id;
      yield rows;
      if (rows.length < BATCH_SIZE) return;
    }
  }
}
