import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { BaseProperties } from '@docmost/db/types/db';
import { Selectable, sql } from 'kysely';
import { asJsonObject, toJsonb } from '../base.types';
import { BaseWsService } from '../realtime/base-ws.service';
import { DROP, convertCellValue } from './base-conversion';
import { serializeProperty } from './base.service';

const BATCH_SIZE = 500;

type AnyProperty = Selectable<BaseProperties>;

/**
 * Rewrites stored cells when a property's type changes.
 *
 * The property keeps its old type — and `pendingType` carries the new one —
 * until every row has been converted, so the column keeps rendering with the
 * right cell editor while the work runs.
 */
@Injectable()
export class BaseConversionService {
  private readonly logger = new Logger(BaseConversionService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly baseRealtime: BaseWsService,
  ) {}

  /**
   * Converts every row of `property` to its pending type and commits the type
   * once the cells are rewritten.
   */
  async runPendingConversion(
    pageId: string,
    propertyId: string,
  ): Promise<void> {
    const property = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', pageId)
      .where('id', '=', propertyId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!property) throw new NotFoundException('Property not found');
    if (!property.pendingType) return;

    await this.convertCells(
      pageId,
      property,
      property.pendingType,
      (property.pendingTypeOptions as Record<string, unknown> | null) ?? null,
    );

    const committed = await this.db
      .updateTable('baseProperties')
      .set({
        type: property.pendingType,
        typeOptions: property.pendingTypeOptions
          ? toJsonb(property.pendingTypeOptions as Record<string, unknown>)
          : property.typeOptions,
        pendingType: null,
        pendingTypeOptions: null,
        updatedAt: new Date(),
      })
      .where('id', '=', propertyId)
      .returningAll()
      .executeTakeFirst();

    if (committed) {
      this.baseRealtime.emitToBase(pageId, {
        operation: 'base:property:updated',
        pageId,
        property: serializeProperty(committed),
        requestId: null,
      });
    }
  }

  /**
   * Rewrites the cells of `property` for `targetType`.
   */
  async convertCells(
    pageId: string,
    property: AnyProperty,
    targetType: string,
    targetTypeOptions: Record<string, unknown> | null,
  ): Promise<number> {
    let converted = 0;
    let cursorId: string | null = null;

    for (;;) {
      let query = this.db
        .selectFrom('baseRows')
        .select(['id', 'cells'])
        .where('pageId', '=', pageId)
        .where('deletedAt', 'is', null)
        .orderBy('id', 'asc')
        .limit(BATCH_SIZE);
      if (cursorId) query = query.where('id', '>', cursorId);

      const rows = await query.execute();
      if (rows.length === 0) break;
      cursorId = rows[rows.length - 1].id;

      for (const row of rows) {
        const cells = asJsonObject(row.cells);
        if (!(property.id in cells)) continue;
        const next = convertCellValue(
          cells[property.id],
          property.type,
          property.typeOptions,
          targetType,
          targetTypeOptions,
        );
        const value = next === DROP ? null : next;
        if (value === (cells[property.id] ?? null)) continue;

        await this.db
          .updateTable('baseRows')
          .set({
            cells: sql`jsonb_set_many(cells, ${toJsonb({
              [property.id]: value,
            })})`,
          })
          .where('id', '=', row.id)
          .execute();
        converted++;
      }

      if (rows.length < BATCH_SIZE) break;
    }

    this.logger.debug(
      `Converted ${converted} cells of ${property.name} to ${targetType}`,
    );
    return converted;
  }
}
