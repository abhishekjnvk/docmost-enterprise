import { BadRequestException } from '@nestjs/common';
import {
  BasePasteService,
  MAX_PASTE_CELLS,
  inferPropertyType,
} from './base-paste.service';

jest.mock('@docmost/db/utils', () => ({
  executeTx: (_db: unknown, run: (trx: unknown) => unknown) => run(trxRef.current),
}));

const trxRef: { current: any } = { current: null };

const page = { id: 'page-1', workspaceId: 'ws-1' };

/**
 * `toJsonb` stores a Kysely RawBuilder, so a captured patch has to be decoded
 * back into the object it was built from.
 */
function decode(value: any): any {
  if (!value || typeof value !== 'object') return value;
  if (typeof value.toOperationNode !== 'function') return value;

  // The payload can sit inside a nested raw node (`jsonb_set_many(cells, ...)`).
  const stack: any[] = [value.toOperationNode()];
  while (stack.length > 0) {
    const node: any = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (node.kind === 'ValueNode' && typeof node.value === 'string') {
      try {
        const parsed = JSON.parse(node.value);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        // not a JSON payload
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) stack.push(...child);
      else if (child && typeof child === 'object') stack.push(child);
    }
  }
  return value;
}

/**
 * A scripted Kysely stand-in: selects answer from the seeded arrays, and writes
 * are captured so a test can assert what a paste would have stored.
 */
function makeDb(state: { properties?: any[]; rows?: any[]; nextRow?: any }) {
  let properties: any[] = [...(state.properties ?? [])];
  let rows: any[] = [...(state.rows ?? [])];
  const inserts: Array<{ table: string; values: any }> = [];
  const updates: Array<{ table: string; values: any }> = [];

  const builder = (table: string) => {
    const ctx = {
      mode: null as null | 'insert' | 'update',
      filters: [] as Array<{ col?: string; value?: any; raw?: boolean }>,
      cols: 'all' as any,
    };

    const updatedRow = () => {
      const idFilter = ctx.filters.find((filter) => filter.col === 'id');
      const current = rows.find((row) => row.id === idFilter?.value) ?? rows[0];
      const patch = decode(updates[updates.length - 1]?.values?.cells);
      const next = {
        ...current,
        ...(patch ? { cells: { ...(current?.cells ?? {}), ...patch } } : {}),
        updatedAt: new Date('2026-01-02'),
      };
      rows = rows.map((row) => (row.id === next.id ? next : row));
      return next;
    };

    const api: any = {
      select: (cols: any) => {
        ctx.cols = cols;
        return api;
      },
      selectAll: () => {
        ctx.cols = 'all';
        return api;
      },
      where: (col: any, _op?: any, value?: any) => {
        ctx.filters.push(typeof col === 'string' ? { col, value } : { raw: true });
        return api;
      },
      orderBy: () => api,
      limit: () => api,
      set: (values: any) => {
        ctx.mode = 'update';
        updates.push({ table, values });
        return api;
      },
      values: (values: any) => {
        ctx.mode = 'insert';
        inserts.push({ table, values });
        return api;
      },
      returningAll: () => api,
      execute: async () => (table === 'baseProperties' ? properties : rows),
      executeTakeFirst: async () => {
        if (table === 'baseProperties') return properties[0];
        if (table === 'baseRows') {
          // A position comparison asks for the row after some position.
          if (ctx.filters.some((filter) => filter.raw)) return state.nextRow;
          const idFilter = ctx.filters.find((filter) => filter.col === 'id');
          return rows.find((row) => row.id === idFilter?.value);
        }
        return undefined;
      },
      executeTakeFirstOrThrow: async () => {
        if (ctx.mode === 'update') {
          if (table === 'baseProperties') {
            const idFilter = ctx.filters.find((filter) => filter.col === 'id');
            const patch = updates[updates.length - 1]?.values ?? {};
            properties = properties.map((property) =>
              property.id === idFilter?.value
                ? {
                    ...property,
                    ...patch,
                    typeOptions: decode(patch.typeOptions ?? property.typeOptions),
                  }
                : property,
            );
            return properties.find((property) => property.id === idFilter?.value);
          }
          return updatedRow();
        }

        const values = inserts[inserts.length - 1]?.values ?? {};
        const created = {
          id: `${table}-${inserts.length}`,
          ...values,
          cells: decode(values.cells) ?? {},
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
          pendingType: null,
          pendingTypeOptions: null,
          deletedAt: null,
        };
        if (table === 'baseProperties') properties = [...properties, created];
        else rows = [...rows, created];
        return created;
      },
    };
    return api;
  };

  const db: any = {
    selectFrom: (table: string) => builder(table),
    insertInto: (table: string) => builder(table),
    updateTable: (table: string) => builder(table),
  };

  return { db, inserts, updates };
}

function makeService(
  options: { properties?: any[]; rows?: any[]; nextRow?: any } = {},
) {
  const { db, inserts, updates } = makeDb(options);
  const baseService: any = {
    getAuthorizedBasePage: jest.fn().mockResolvedValue({ page }),
  };
  const cellService: any = {
    sanitize: (properties: any[], incoming: Record<string, unknown>) => {
      const out: Record<string, unknown> = {};
      for (const [id, value] of Object.entries(incoming)) {
        const property = properties.find((entry) => entry.id === id);
        if (!property) continue;
        if (property.type === 'number' && typeof value === 'string') {
          const parsed = Number(value);
          out[id] = Number.isFinite(parsed) ? parsed : null;
          continue;
        }
        out[id] = value;
      }
      return out;
    },
  };
  const formulaService: any = {
    recompute: jest.fn().mockResolvedValue({ rowIds: [], updated: [] }),
  };
  const relationService: any = {
    applyCellChanges: jest.fn().mockResolvedValue(undefined),
  };
  const baseRealtime: any = { emitToBase: jest.fn() };

  const service = new BasePasteService(
    db,
    baseService,
    cellService,
    formulaService,
    relationService,
    baseRealtime,
  );

  trxRef.current = db;
  return { service, inserts, updates, baseRealtime, formulaService };
}

const user: any = { id: 'user-1', name: 'Admin' };

const selectProperty = {
  id: 'prp-status',
  pageId: 'page-1',
  name: 'Status',
  type: 'select',
  position: 'a1',
  isPrimary: false,
  typeOptions: {
    choices: [
      { id: 'ch-todo', name: 'Todo', color: 'gray' },
      { id: 'ch-done', name: 'Done', color: 'green' },
    ],
  },
};

const numberProperty = {
  id: 'prp-points',
  pageId: 'page-1',
  name: 'Points',
  type: 'number',
  position: 'a2',
  isPrimary: false,
  typeOptions: {},
};

const titleProperty = {
  id: 'prp-title',
  pageId: 'page-1',
  name: 'Name',
  type: 'text',
  position: 'a0',
  isPrimary: true,
  typeOptions: {},
};

function row(id: string, position: string, cells: Record<string, unknown> = {}) {
  return {
    id,
    pageId: 'page-1',
    position,
    cells,
    workspaceId: 'ws-1',
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  };
}

describe('inferPropertyType', () => {
  it('reads numbers, checkboxes and dates out of a column', () => {
    expect(inferPropertyType(['1', '2', '3.5'])).toBe('number');
    expect(inferPropertyType(['true', 'no', 'yes'])).toBe('checkbox');
    expect(inferPropertyType(['2026-01-01', '2026-02-03'])).toBe('date');
    expect(inferPropertyType(['a@b.co', 'c@d.co'])).toBe('email');
    expect(inferPropertyType(['https://a.co', 'https://b.co'])).toBe('url');
  });

  it('treats a short repeating set of labels as a select', () => {
    expect(inferPropertyType(['Todo', 'Done', 'Todo', 'Done'])).toBe('select');
  });

  it('falls back to text for free-form prose', () => {
    const prose = Array.from({ length: 14 }, (_, index) => `Sentence number ${index}`);
    expect(inferPropertyType(prose)).toBe('text');
  });

  it('uses text when the column is empty', () => {
    expect(inferPropertyType(['', '  '])).toBe('text');
  });
});

describe('BasePasteService.paste', () => {
  it('writes pasted values into the columns the header names', async () => {
    const { service, inserts } = makeService({
      properties: [selectProperty, numberProperty],
    });

    const result = await service.paste(
      {
        pageId: 'page-1',
        hasHeader: true,
        matrix: [
          ['Status', 'Points'],
          ['Done', '7'],
          ['Todo', '3'],
        ],
      },
      user,
    );

    expect(result.rows).toHaveLength(2);
    const rowInserts = inserts.filter((entry) => entry.table === 'baseRows');
    expect(rowInserts.map((entry) => decode(entry.values.cells))).toEqual([
      { 'prp-status': 'ch-done', 'prp-points': 7 },
      { 'prp-status': 'ch-todo', 'prp-points': 3 },
    ]);
    // Each row is placed after the one before it.
    expect(rowInserts[0].values.position < rowInserts[1].values.position).toBe(true);
  });

  it('creates the column a pasted header names when it is missing', async () => {
    const { service, inserts, updates } = makeService({
      properties: [numberProperty],
    });

    await service.paste(
      {
        pageId: 'page-1',
        hasHeader: true,
        matrix: [
          ['Points', 'Stage'],
          ['1', 'Alpha'],
          ['2', 'Beta'],
        ],
      },
      user,
    );

    const propertyInsert = inserts.find((entry) => entry.table === 'baseProperties');
    expect(propertyInsert?.values).toMatchObject({
      name: 'Stage',
      type: 'select',
      pageId: 'page-1',
    });
    const choices = decode(propertyInsert?.values.typeOptions).choices;
    expect(choices.map((choice: any) => choice.name)).toEqual(['Alpha', 'Beta']);
    expect(choices[0].color).toBeTruthy();
    // A new column bumps the schema version so open bases refetch it.
    expect(updates.some((entry) => entry.table === 'pages')).toBe(true);
  });

  it('adds the choices a column names but the property does not have', async () => {
    const { service, updates } = makeService({ properties: [selectProperty] });

    await service.paste(
      {
        pageId: 'page-1',
        hasHeader: true,
        matrix: [['Status'], ['Done'], ['Blocked']],
      },
      user,
    );

    const choiceUpdate = updates.find(
      (entry) => entry.table === 'baseProperties' && entry.values.typeOptions,
    );
    expect(
      decode(choiceUpdate?.values.typeOptions).choices.map((choice: any) => choice.name),
    ).toEqual(['Todo', 'Done', 'Blocked']);
  });

  it('writes the title the header names', async () => {
    const { service, inserts } = makeService({
      properties: [titleProperty, numberProperty],
    });

    await service.paste(
      {
        pageId: 'page-1',
        hasHeader: true,
        matrix: [['Name', 'Points'], ['Anything', '1']],
      },
      user,
    );

    const cells = decode(inserts.find((entry) => entry.table === 'baseRows')?.values.cells);
    expect(cells).toEqual({ 'prp-title': 'Anything', 'prp-points': 1 });
  });

  it('fills the anchor row before adding the rest', async () => {
    const anchor = {
      id: 'row-anchor',
      pageId: 'page-1',
      position: 'a1',
      cells: {},
      workspaceId: 'ws-1',
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    };
    const { service, inserts, updates } = makeService({
      properties: [numberProperty],
      rows: [anchor],
    });

    await service.paste(
      {
        pageId: 'page-1',
        anchorRowId: 'row-anchor',
        anchorPropertyId: 'prp-points',
        matrix: [['1'], ['2']],
      },
      user,
    );

    const rowUpdate = updates.find((entry) => entry.table === 'baseRows');
    expect(decode(rowUpdate?.values.cells)).toEqual({ 'prp-points': 1 });
    // Only the row that did not fit in the anchor is inserted.
    expect(inserts.filter((entry) => entry.table === 'baseRows')).toHaveLength(1);
  });

  it('refuses an empty paste', async () => {
    const { service } = makeService();

    await expect(
      service.paste({ pageId: 'page-1', matrix: [] }, user),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.paste({ pageId: 'page-1', hasHeader: true, matrix: [['Points']] }, user),
    ).rejects.toThrow('Nothing to paste');
  });

  it('refuses a paste larger than the cell cap', async () => {
    const { service } = makeService();
    const line = Array.from({ length: 200 }, () => 'x');
    const matrix = [
      line,
      ...Array.from({ length: Math.ceil(MAX_PASTE_CELLS / 200) + 1 }, () => line),
    ];

    await expect(service.paste({ pageId: 'page-1', matrix }, user)).rejects.toThrow(
      /at most 20000 cells/,
    );
  });

  it('refuses a paste no column can take', async () => {
    const { service } = makeService({ properties: [selectProperty] });

    await expect(
      service.paste(
        { pageId: 'page-1', matrix: [['Unrelated'], ['x']], createProperties: false },
        user,
      ),
    ).rejects.toThrow('No column could be matched');
  });

  it('keeps the rows it adds between the anchor and the next row', async () => {
    const { service, inserts } = makeService({
      properties: [numberProperty],
      rows: [row('row-a', 'a1')],
      nextRow: row('row-b', 'a5'),
    });

    await service.paste(
      {
        pageId: 'page-1',
        anchorRowId: 'row-a',
        anchorPropertyId: 'prp-points',
        matrix: [['1'], ['2'], ['3']],
      },
      user,
    );

    const positions = inserts
      .filter((entry) => entry.table === 'baseRows')
      .map((entry) => entry.values.position);

    expect(positions).toHaveLength(2);
    // Each new row lands after the one before it and before the row that
    // followed the anchor, so a block keeps the order it was pasted in.
    expect(positions[0] > 'a1').toBe(true);
    expect(positions[1] > positions[0]).toBe(true);
    expect(positions.every((position: string) => position < 'a5')).toBe(true);
  });

  it('fills a selected block without adding rows', async () => {
    const { service, inserts, updates } = makeService({
      properties: [numberProperty],
      rows: [row('row-a', 'a1'), row('row-b', 'a2'), row('row-c', 'a3')],
    });

    await service.paste(
      {
        pageId: 'page-1',
        matrix: [['1'], ['2'], ['3']],
        targetRowIds: ['row-a', 'row-b', 'row-c'],
        targetPropertyIds: ['prp-points'],
      },
      user,
    );

    expect(inserts.filter((entry) => entry.table === 'baseRows')).toHaveLength(0);
    expect(updates.filter((entry) => entry.table === 'baseRows')).toHaveLength(3);
  });

  it('fills a whole selection from a single pasted cell', async () => {
    const { service, updates } = makeService({
      properties: [selectProperty],
      rows: [row('row-a', 'a1'), row('row-b', 'a2')],
    });

    await service.paste(
      {
        pageId: 'page-1',
        matrix: [['Done']],
        targetRowIds: ['row-a', 'row-b'],
        targetPropertyIds: ['prp-status'],
      },
      user,
    );

    const patches = updates
      .filter((entry) => entry.table === 'baseRows')
      .map((entry) => decode(entry.values.cells));
    expect(patches).toEqual([{ 'prp-status': 'ch-done' }, { 'prp-status': 'ch-done' }]);
  });

  it('adds the choice a plain paste names', async () => {
    const { service, updates } = makeService({
      properties: [selectProperty],
      rows: [row('row-a', 'a1')],
    });

    await service.paste(
      {
        pageId: 'page-1',
        anchorRowId: 'row-a',
        anchorPropertyId: 'prp-status',
        matrix: [['Blocked']],
      },
      user,
    );

    const choiceUpdate = updates.find(
      (entry) => entry.table === 'baseProperties' && entry.values.typeOptions,
    );
    const names = decode(choiceUpdate?.values.typeOptions).choices.map(
      (choice: any) => choice.name,
    );
    expect(names).toContain('Blocked');

    const patch = updates.find((entry) => entry.table === 'baseRows');
    expect(Object.keys(decode(patch?.values.cells))).toEqual(['prp-status']);
  });

  it('clears a cell a hole lands on', async () => {
    const { service, updates } = makeService({
      properties: [numberProperty, selectProperty],
      rows: [row('row-a', 'a1', { 'prp-points': 5, 'prp-status': 'ch-todo' })],
    });

    await service.paste(
      {
        pageId: 'page-1',
        matrix: [['']],
        anchorRowId: 'row-a',
        anchorPropertyId: 'prp-points',
      },
      user,
    );

    const patch = updates.find((entry) => entry.table === 'baseRows');
    expect(decode(patch?.values.cells)).toEqual({ 'prp-points': null });
  });

  it('tells other viewers a row changed instead of arriving', async () => {
    const { service, baseRealtime } = makeService({
      properties: [numberProperty],
      rows: [row('row-a', 'a1')],
    });

    await service.paste(
      {
        pageId: 'page-1',
        matrix: [['7']],
        anchorRowId: 'row-a',
        anchorPropertyId: 'prp-points',
      },
      user,
    );

    const operations = baseRealtime.emitToBase.mock.calls.map(
      ([, payload]) => payload.operation,
    );
    expect(operations).toEqual(['base:row:updated']);
  });

  it('tells other viewers a row arrived, one event per row', async () => {
    const { service, baseRealtime } = makeService({ properties: [numberProperty] });

    await service.paste(
      { pageId: 'page-1', hasHeader: true, matrix: [['Points'], ['1'], ['2']] },
      user,
    );

    const created = baseRealtime.emitToBase.mock.calls.filter(
      ([, payload]) => payload.operation === 'base:row:created',
    );
    expect(created).toHaveLength(2);
  });
});

describe('BasePasteService.duplicate', () => {
  it('copies the cells into a row placed after the original', async () => {
    const original = {
      id: 'row-1',
      pageId: 'page-1',
      position: 'a1',
      cells: { 'prp-points': 5 },
      workspaceId: 'ws-1',
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    };
    const { service, inserts } = makeService({
      properties: [numberProperty],
      rows: [original],
    });

    const result = await service.duplicate({ pageId: 'page-1', rowIds: ['row-1'] }, user);

    expect(result.rows).toHaveLength(1);
    const copy = inserts.find((entry) => entry.table === 'baseRows')?.values;
    expect(decode(copy.cells)).toEqual({ 'prp-points': 5 });
    expect(copy.position > original.position).toBe(true);
  });
});
