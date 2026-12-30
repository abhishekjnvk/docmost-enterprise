import { BaseRelationService } from './base-relation.service';

const sourceRowId = '0b4c1f3e-2f7a-4a5f-9f2b-8a0c3d5e6f70';
const otherRowId = '1c5d2a4f-3a8b-4b6c-8a3c-9b1d4e6f7a81';
const relationId = '2d6e3b5a-4b9c-4c7d-9b4d-ac2e5f7a8b92';

type InsertCall = { table: string; rows: Record<string, unknown>[] };
type DeleteCall = { table: string; wheres: [string, string, unknown][] };

function serviceWith(recorder: { inserts: InsertCall[]; deletes: DeleteCall[] }) {
  const chain = (table: string, kind: 'insert' | 'delete' | 'select' | 'update') => {
    const wheres: [string, string, unknown][] = [];
    const builder: any = {
      values: (rows: Record<string, unknown>[]) => {
        recorder.inserts.push({ table, rows: Array.isArray(rows) ? rows : [rows] });
        return builder;
      },
      onConflict: () => builder,
      where: (column: string, op: string, value: unknown) => {
        wheres.push([column, op, value]);
        return builder;
      },
      execute: async () => {
        if (kind === 'delete') recorder.deletes.push({ table, wheres });
        return [];
      },
      executeTakeFirst: async () => undefined,
    };
    return builder;
  };

  const db = {
    insertInto: (table: string) => chain(table, 'insert'),
    deleteFrom: (table: string) => chain(table, 'delete'),
    selectFrom: (table: string) => chain(table, 'select'),
    updateTable: (table: string) => chain(table, 'update'),
  };

  const relations = {
    linkedIds: async () => [],
    previews: async () => ({}),
    context: async () => {
      throw new Error('not used');
    },
  };

  return new BaseRelationService(
    db as any,
    relations as any,
    {} as any,
    { emitToBase: () => {} } as any,
  );
}

const relationProperty = (direction: 'source' | 'target') => ({
  id: 'prprelation1',
  name: 'Relations',
  type: 'relation',
  typeOptions: { relationId, direction, targetBaseId: otherRowId },
});

async function apply(
  direction: 'source' | 'target',
  before: string[],
  after: string[],
) {
  const recorder = { inserts: [] as InsertCall[], deletes: [] as DeleteCall[] };
  const service = serviceWith(recorder);

  await service.applyCellChanges({
    pageId: 'page1',
    rowId: sourceRowId,
    properties: [relationProperty(direction)] as any,
    before: { prprelation1: before },
    after: { prprelation1: after },
    workspaceId: 'workspace1',
  });

  return recorder;
}

describe('BaseRelationService.applyCellChanges', () => {
  it('records links from the row that waits when the cell lists its blockers', async () => {
    const { inserts } = await apply('source', [], [otherRowId]);

    expect(inserts).toEqual([
      {
        table: 'baseRowLinks',
        rows: [
          {
            relationId,
            sourceRowId,
            targetRowId: otherRowId,
            workspaceId: 'workspace1',
          },
        ],
      },
    ]);
  });

  it('records links from the waiting rows when the cell lists the rows it blocks', async () => {
    const { inserts } = await apply('target', [], [otherRowId]);

    // the picker on an inverse column picks rows waiting on this one, so the
    // row being edited is the link target
    expect(inserts).toEqual([
      {
        table: 'baseRowLinks',
        rows: [
          {
            relationId,
            sourceRowId: otherRowId,
            targetRowId: sourceRowId,
            workspaceId: 'workspace1',
          },
        ],
      },
    ]);
  });

  it('removes the link on the side the cell holds', async () => {
    const blockerSide = await apply('source', [otherRowId], []);
    expect(blockerSide.deletes).toEqual([
      {
        table: 'baseRowLinks',
        wheres: [
          ['relationId', '=', relationId],
          ['sourceRowId', '=', sourceRowId],
          ['targetRowId', 'in', [otherRowId]],
        ],
      },
    ]);

    const waiterSide = await apply('target', [otherRowId], []);
    expect(waiterSide.deletes).toEqual([
      {
        table: 'baseRowLinks',
        wheres: [
          ['relationId', '=', relationId],
          ['sourceRowId', 'in', [otherRowId]],
          ['targetRowId', '=', sourceRowId],
        ],
      },
    ]);
  });

  it('leaves untouched properties alone', async () => {
    const recorder = { inserts: [] as InsertCall[], deletes: [] as DeleteCall[] };
    const service = serviceWith(recorder);

    await service.applyCellChanges({
      pageId: 'page1',
      rowId: sourceRowId,
      properties: [relationProperty('source')] as any,
      before: { prprelation1: [otherRowId] },
      after: { text1: 'changed' },
      workspaceId: 'workspace1',
    });

    expect(recorder.inserts).toEqual([]);
    expect(recorder.deletes).toEqual([]);
  });
});
