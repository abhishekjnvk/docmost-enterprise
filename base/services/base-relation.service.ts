import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { BaseProperties } from '@docmost/db/types/db';
import { Selectable, sql } from 'kysely';
import { asJsonObject, toJsonb } from '../base.types';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AnyProperty = Selectable<BaseProperties>;

function idsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === 'string');
}

/**
 * Keeps relation links consistent across the two sides of a relation.
 *
 * Every linked row is recorded in `base_row_links` (the timeline dependency
 * planner reads it), and when the relation shows on the other base the inverse
 * property's cells are updated so both sides display the same links.
 */
@Injectable()
export class BaseRelationService {
  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  /**
   * Applies the difference between `before` and `after` cell values for every
   * relation property, then mirrors the change onto the inverse properties.
   */
  async applyCellChanges(params: {
    pageId: string;
    rowId: string;
    properties: AnyProperty[];
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    workspaceId: string;
  }): Promise<void> {
    const { pageId, rowId, properties, before, after, workspaceId } = params;

    for (const prop of properties) {
      if (prop.type !== 'relation') continue;
      if (!(prop.id in after)) continue;

      const previousIds = new Set(idsOf(before[prop.id]));
      const nextIds = new Set(idsOf(after[prop.id]));
      const added = [...nextIds].filter((id) => !previousIds.has(id));
      const removed = [...previousIds].filter((id) => !nextIds.has(id));
      if (added.length === 0 && removed.length === 0) continue;

      const typeOptions = asJsonObject(prop.typeOptions);
      const relationId =
        typeof typeOptions.relationId === 'string' &&
        UUID_PATTERN.test(typeOptions.relationId)
          ? typeOptions.relationId
          : null;

      if (relationId) {
        if (added.length > 0) {
          await this.db
            .insertInto('baseRowLinks')
            .values(
              added.map((targetRowId) => ({
                relationId,
                sourceRowId: rowId,
                targetRowId,
                workspaceId,
              })),
            )
            .onConflict((oc) => oc.doNothing())
            .execute();
        }
        if (removed.length > 0) {
          await this.db
            .deleteFrom('baseRowLinks')
            .where('relationId', '=', relationId)
            .where('sourceRowId', '=', rowId)
            .where('targetRowId', 'in', removed)
            .execute();
        }
      }

      const inversePropertyId = typeOptions.inversePropertyId;
      if (typeof inversePropertyId !== 'string') continue;

      const inverse = await this.db
        .selectFrom('baseProperties')
        .selectAll()
        .where('id', '=', inversePropertyId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();
      if (!inverse || inverse.type !== 'relation') continue;

      for (const targetRowId of added) {
        await this.addToInverseCell(inverse, targetRowId, rowId);
      }
      for (const targetRowId of removed) {
        await this.removeFromInverseCell(inverse, targetRowId, rowId);
      }
    }

    void pageId;
  }

  /**
   * Drops links that point at rows that no longer exist and removes the ids
   * from the inverse cells, so a deleted row never lingers as a broken link.
   */
  async detachRows(pageId: string, rowIds: string[]): Promise<void> {
    if (rowIds.length === 0) return;

    await this.db
      .deleteFrom('baseRowLinks')
      .where('sourceRowId', 'in', rowIds)
      .execute();
    await this.db
      .deleteFrom('baseRowLinks')
      .where('targetRowId', 'in', rowIds)
      .execute();

    const properties = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .execute();

    const relationProps = properties.filter((p) => p.type === 'relation');
    if (relationProps.length === 0) return;

    const rows = await this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('pageId', '=', pageId)
      .where('deletedAt', 'is', null)
      .execute();

    const removed = new Set(rowIds);
    for (const row of rows) {
      const cells = asJsonObject(row.cells);
      const patch: Record<string, unknown> = {};
      for (const prop of relationProps) {
        const ids = idsOf(cells[prop.id]);
        if (ids.length === 0) continue;
        const kept = ids.filter((id) => !removed.has(id));
        if (kept.length !== ids.length) patch[prop.id] = kept;
      }
      if (Object.keys(patch).length === 0) continue;
      await this.db
        .updateTable('baseRows')
        .set({ cells: sql`jsonb_set_many(cells, ${toJsonb(patch)})` })
        .where('id', '=', row.id)
        .execute();
    }
  }

  private async addToInverseCell(
    inverse: AnyProperty,
    targetRowId: string,
    sourceRowId: string,
  ): Promise<void> {
    const row = await this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('id', '=', targetRowId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    if (!row) return;

    const ids = idsOf(asJsonObject(row.cells)[inverse.id]);
    if (ids.includes(sourceRowId)) return;

    await this.db
      .updateTable('baseRows')
      .set({
        cells: sql`jsonb_set_many(cells, ${toJsonb({
          [inverse.id]: [...ids, sourceRowId],
        })})`,
      })
      .where('id', '=', targetRowId)
      .execute();
  }

  private async removeFromInverseCell(
    inverse: AnyProperty,
    targetRowId: string,
    sourceRowId: string,
  ): Promise<void> {
    const row = await this.db
      .selectFrom('baseRows')
      .selectAll()
      .where('id', '=', targetRowId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    if (!row) return;

    const ids = idsOf(asJsonObject(row.cells)[inverse.id]);
    if (!ids.includes(sourceRowId)) return;

    await this.db
      .updateTable('baseRows')
      .set({
        cells: sql`jsonb_set_many(cells, ${toJsonb({
          [inverse.id]: ids.filter((id) => id !== sourceRowId),
        })})`,
      })
      .where('id', '=', targetRowId)
      .execute();  }
}
