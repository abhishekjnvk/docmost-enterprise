import { BaseRelationQueryService, previewOf } from './base-relation-query.service';

const personRow = (id: string, cells: Record<string, unknown>) => ({ id, cells });

const relationProp = (id: string, targetBaseId: string) => ({
  id,
  type: 'relation',
  typeOptions: { targetBaseId, allowMultiple: true },
});

/**
 * Only `previews` is exercised here: it depends on the BaseService for titles
 * and access, so a fake base service keeps the test off the database.
 */
function serviceWith(args: {
  titles?: Record<string, Map<string, string>>;
  readable?: string[];
  trashed?: string[];
  viewOnly?: string[];
}) {
  const titles = args.titles ?? {};
  const readable = new Set(args.readable ?? Object.keys(titles));
  const trashed = new Set(args.trashed ?? []);
  const viewOnly = new Set(args.viewOnly ?? []);

  const baseService = {
    getAuthorizedBasePage: async (baseId: string, _user?: unknown, requireEdit?: boolean) => {
      if (!readable.has(baseId) || (requireEdit && viewOnly.has(baseId))) {
        throw new Error('forbidden');
      }
      return { page: { id: baseId } };
    },
    rowTitles: async (baseId: string, ids: string[]) => {
      const all = titles[baseId] ?? new Map<string, string>();
      return new Map(ids.filter((id) => all.has(id)).map((id) => [id, all.get(id)!]));
    },
  };

  // previews only reads the related base's page row for its state.
  const pageRow = (baseId: string) => {
    if (trashed.has(baseId)) return { id: baseId, isBase: true, deletedAt: new Date() };
    if (readable.has(baseId) || viewOnly.has(baseId)) {
      return { id: baseId, isBase: true, deletedAt: null };
    }
    return null;
  };
  const db = {
    selectFrom: () => {
      let baseId = '';
      const builder: any = {
        select: () => builder,
        where: (_column: string, _op: string, value: string) => {
          baseId = value;
          return builder;
        },
        executeTakeFirst: async () => pageRow(baseId),
        execute: async () => [],
      };
      return builder;
    },
  };

  return new BaseRelationQueryService(db as any, baseService as any);
}

describe('BaseRelationQueryService.previews', () => {
  it('caps the titles and counts the resolved links', async () => {
    const service = serviceWith({
      titles: {
        targetbase: new Map([
          ['a', 'Accessibility audit'],
          ['b', 'Billing switch'],
          ['c', 'Customer calls'],
          ['d', 'Docs migration'],
        ]),
      },
    });

    const result = await service.previews({
      rows: [personRow('row1', { rel1: ['a', 'b', 'c', 'd'] })],
      properties: [relationProp('rel1', 'targetbase')] as any,
      user: {} as any,
    });

    expect(result).toEqual({
      row1: {
        rel1: {
          count: 4,
          rows: [
            { id: 'a', title: 'Accessibility audit' },
            { id: 'b', title: 'Billing switch' },
            { id: 'c', title: 'Customer calls' },
          ],
          permissions: { canEdit: true },
        },
      },
    });
  });

  it('reads a single-value relation cell and drops ids that no longer exist', async () => {
    const service = serviceWith({
      titles: { targetbase: new Map([['a', 'Accessibility audit']]) },
    });

    const result = await service.previews({
      rows: [
        personRow('row1', { rel1: 'a' }),
        personRow('row2', { rel1: ['a', 'gone'] }),
      ],
      properties: [relationProp('rel1', 'targetbase')] as any,
      user: {} as any,
    });

    expect(result.row1.rel1).toEqual({
      count: 1,
      rows: [{ id: 'a', title: 'Accessibility audit' }],
      permissions: { canEdit: true },
    });
    expect(result.row2.rel1).toEqual({
      count: 1,
      rows: [{ id: 'a', title: 'Accessibility audit' }],
      permissions: { canEdit: true },
    });
  });

  it('marks a related base the viewer may only read as not editable', async () => {
    const service = serviceWith({
      titles: { targetbase: new Map([['a', 'Roadmap']]) },
      viewOnly: ['targetbase'],
    });

    const result = await service.previews({
      rows: [personRow('row1', { rel1: ['a'] })],
      properties: [relationProp('rel1', 'targetbase')] as any,
      user: {} as any,
    });

    expect(result.row1.rel1).toEqual({
      count: 1,
      rows: [{ id: 'a', title: 'Roadmap' }],
      permissions: { canEdit: false },
    });
  });

  it('flags a related base the viewer cannot open without leaking titles', async () => {
    const service = serviceWith({
      titles: { targetbase: new Map([['a', 'Secret roadmap']]) },
      readable: [],
      trashed: ['targetbase'],
    });

    const result = await service.previews({
      rows: [personRow('row1', { rel1: ['a'] })],
      properties: [relationProp('rel1', 'targetbase')] as any,
      user: {} as any,
    });

    expect(result.row1.rel1).toEqual({
      count: 0,
      rows: [],
      restricted: true,
      deleted: true,
    });
  });

  it('keeps an empty cell editable by always sending a preview', async () => {
    const service = serviceWith({
      titles: { targetbase: new Map([['a', 'Accessibility audit']]) },
    });

    const result = await service.previews({
      rows: [
        personRow('row1', { rel1: [], title: 'no links' }),
        personRow('row2', { rel1: ['a'] }),
      ],
      properties: [relationProp('rel1', 'targetbase')] as any,
      user: {} as any,
    });

    // the grid keeps a relation cell read-only until its preview arrives
    expect(result.row1.rel1).toEqual({
      count: 0,
      rows: [],
      permissions: { canEdit: true },
    });
    expect(result.row2.rel1.count).toBe(1);
  });

  it('does nothing when the base has no relation properties', async () => {
    const service = serviceWith({});
    const result = await service.previews({
      rows: [personRow('row1', { title: 'x' })],
      properties: [{ id: 'title', type: 'text', typeOptions: {} }] as any,
      user: {} as any,
    });
    expect(result).toEqual({});
  });
});

describe('previewOf', () => {
  it('lists at most three titles in cell order', () => {
    const titles = new Map([
      ['a', 'A'],
      ['b', 'B'],
      ['c', 'C'],
      ['d', 'D'],
    ]);

    expect(previewOf(['d', 'b', 'a', 'c'], titles)).toEqual({
      count: 4,
      rows: [
        { id: 'd', title: 'D' },
        { id: 'b', title: 'B' },
        { id: 'a', title: 'A' },
      ],
    });
  });

  it('is empty for a cell with no links', () => {
    expect(previewOf([], new Map())).toEqual({ count: 0, rows: [] });
  });
});
