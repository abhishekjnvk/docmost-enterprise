import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { BaseProperties } from '@docmost/db/types/db';
import { User } from '@docmost/db/types/entity.types';
import { Selectable, sql } from 'kysely';
import { RelationPreview, asJsonObject, toJsonb } from '../base.types';
import { UpdateRelationLinksDto } from '../dto/base.dto';
import {
  BaseRelationQueryService,
  previewOf,
} from './base-relation-query.service';
import { BaseService } from './base.service';
import { BaseWsService } from '../realtime/base-ws.service';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AnyProperty = Selectable<BaseProperties>;

/** True when both lists hold the same ids in the same order. */
function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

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
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly relations: BaseRelationQueryService,
    private readonly baseService: BaseService,
    private readonly baseRealtime: BaseWsService,
  ) {}

  /**
   * Adds and removes links of one relation cell, keeping `base_row_links` and
   * the inverse side in step, and returns the preview the cell now shows.
   */
  async updateLinks(
    dto: UpdateRelationLinksDto,
    user: User,
  ): Promise<{ preview: RelationPreview }> {
    const { property, targetBaseId, allowMultiple, inversePropertyId } =
      await this.relations.context(dto.pageId, dto.propertyId, user, true);

    const current = await this.relations.linkedIds(
      dto.pageId,
      dto.rowId,
      property.id,
    );

    const removing = new Set(dto.remove ?? []);
    const kept = current.filter((id) => !removing.has(id));
    const adding = [...new Set(dto.add ?? [])].filter(
      (id) => !kept.includes(id),
    );

    if (adding.length > 0) {
      // a link may only point at a row that exists in the related base
      const titles = await this.baseService.rowTitles(targetBaseId, adding);
      const missing = adding.filter((id) => !titles.has(id));
      if (missing.length > 0) {
        throw new NotFoundException('Linked row not found');
      }
    }

    let next = [...kept, ...adding];
    // a single-value relation keeps the row that was picked last
    if (!allowMultiple) next = next.slice(-1);
    if (sameIds(current, next)) {
      return {
        preview: await this.previewForCell(
          dto.pageId,
          dto.rowId,
          property.id,
          targetBaseId,
          user,
        ),
      };
    }

    const row = await this.db
      .selectFrom('baseRows')
      .select(['id', 'cells', 'workspaceId'])
      .where('id', '=', dto.rowId)
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    if (!row) throw new NotFoundException('Row not found');

    await this.applyCellChanges({
      pageId: dto.pageId,
      rowId: dto.rowId,
      properties: [property],
      before: { [property.id]: current },
      after: { [property.id]: next },
      workspaceId: row.workspaceId,
    });

    const now = new Date();
    await this.db
      .updateTable('baseRows')
      .set({
        cells: sql`jsonb_set_many(cells, ${toJsonb({
          [property.id]: next.length > 0 ? next : null,
        })})`,
        lastUpdatedById: user.id,
        updatedAt: now,
      })
      .where('id', '=', dto.rowId)
      .execute();

    const touched = [...current, ...next];
    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:relations:updated',
      pageId: dto.pageId,
      // the edited row and the rows whose inverse side changed
      rowIds: [...new Set([dto.rowId, ...touched])],
      propertyIds: [
        property.id,
        ...(inversePropertyId ? [inversePropertyId] : []),
      ],
      actorId: user.id,
      requestId: dto.requestId ?? null,
      updatedAt: now.toISOString(),
      lastUpdatedById: user.id,
    });

    return {
      preview: await this.previewForCell(
        dto.pageId,
        dto.rowId,
        property.id,
        targetBaseId,
        user,
      ),
    };
  }

  /** The preview the edited cell shows once its links are stored. */
  private async previewForCell(
    pageId: string,
    rowId: string,
    propertyId: string,
    targetBaseId: string,
    user: User,
  ): Promise<RelationPreview> {
    const ids = await this.relations.linkedIds(pageId, rowId, propertyId);
    try {
      await this.baseService.getAuthorizedBasePage(targetBaseId, user);
    } catch {
      return { count: 0, rows: [], restricted: true };
    }
    return previewOf(ids, await this.baseService.rowTitles(targetBaseId, ids));
  }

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

      // Cells of the source side hold the rows it waits on; cells of the
      // inverse side hold the rows waiting on it. `base_row_links` always
      // stores (source = the waiting row, target = the row it waits on), which
      // is what the timeline dependency planner reads.
      const pointsAtWaiters = typeOptions.direction === 'target';

      if (relationId) {
        if (added.length > 0) {
          await this.db
            .insertInto('baseRowLinks')
            .values(
              added.map((otherRowId) => ({
                relationId,
                sourceRowId: pointsAtWaiters ? otherRowId : rowId,
                targetRowId: pointsAtWaiters ? rowId : otherRowId,
                workspaceId,
              })),
            )
            .onConflict((oc) => oc.doNothing())
            .execute();
        }
        if (removed.length > 0) {
          let deleteLinks = this.db
            .deleteFrom('baseRowLinks')
            .where('relationId', '=', relationId);
          deleteLinks = pointsAtWaiters
            ? deleteLinks
                .where('sourceRowId', 'in', removed)
                .where('targetRowId', '=', rowId)
            : deleteLinks
                .where('sourceRowId', '=', rowId)
                .where('targetRowId', 'in', removed);
          await deleteLinks.execute();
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
