import { PostgresDialect, Kysely } from 'kysely';
import { BaseFilterService } from './base-filter.service';
import { DB } from '@docmost/db/types/db';

const dummyDb = new Kysely<DB>({
  dialect: {
    createAdapter: () => new PostgresDialect({ pool: {} as any }).createAdapter(),
    createDriver: () => ({} as any),
    createIntrospector: (db) => new PostgresDialect({ pool: {} as any }).createIntrospector(db),
    createQueryCompiler: () => new PostgresDialect({ pool: {} as any }).createQueryCompiler(),
  },
});

describe('BaseFilterService', () => {
  const service = new BaseFilterService();

  const propertyMap = new Map<string, any>([
    ['prpstatus1', { id: 'prpstatus1', type: 'status' }],
    ['prptitle1', { id: 'prptitle1', type: 'text' }],
    ['prpnum1', { id: 'prpnum1', type: 'number' }],
    ['prptags1', { id: 'prptags1', type: 'multiSelect' }],
    ['prpdone1', { id: 'prpdone1', type: 'checkbox' }],
    ['prpdate1', { id: 'prpdate1', type: 'date' }],
  ]);

  function compileSql(filter: any) {
    const expr = service.buildWhereExpression(filter, propertyMap, {
      today: '2026-12-11',
      weekStart: 0,
      timeZone: 'UTC',
    });
    if (!expr) return null;
    return dummyDb.selectFrom('baseRows').select('id').where(expr).compile();
  }

  it('compiles Kanban column eq filter for a status choice', () => {
    const compiled = compileSql({
      op: 'and',
      children: [{ propertyId: 'prpstatus1', op: 'eq', value: 'opt123' }],
    });
    expect(compiled).not.toBeNull();
    expect(compiled!.sql).toContain('base_cell_text(base_rows.cells, $1) = $2');
    expect(compiled!.parameters).toEqual(['prpstatus1', 'opt123']);
  });

  it('compiles Kanban __no_value column isEmpty filter', () => {
    const compiled = compileSql({
      op: 'and',
      children: [{ propertyId: 'prpstatus1', op: 'isEmpty' }],
    });
    expect(compiled).not.toBeNull();
    expect(compiled!.sql).toContain("base_rows.cells -> $1 IS NULL");
    expect(compiled!.sql).toContain("btrim(coalesce(base_cell_text(base_rows.cells, $3), '')) = ''");
  });

  it('combines viewFilter and Kanban column filter with AND', () => {
    const compiled = compileSql({
      op: 'and',
      children: [
        {
          op: 'and',
          children: [{ propertyId: 'prptitle1', op: 'contains', value: 'Bug' }],
        },
        { propertyId: 'prpstatus1', op: 'eq', value: 'opt123' },
      ],
    });
    expect(compiled).not.toBeNull();
    expect(compiled!.sql).toContain('ILIKE');
    expect(compiled!.sql).toContain(' AND ');
    expect(compiled!.parameters).toContain('%Bug%');
    expect(compiled!.parameters).toContain('opt123');
  });

  it('compiles numeric, checkbox, array, and relative date conditions', () => {
    const compiled = compileSql({
      op: 'or',
      children: [
        { propertyId: 'prpnum1', op: 'gte', value: 5 },
        { propertyId: 'prpdone1', op: 'eq', value: true },
        { propertyId: 'prptags1', op: 'any', value: ['optA', 'optB'] },
        {
          propertyId: 'prpdate1',
          op: 'eq',
          value: { mode: 'relative', preset: 'today' },
        },
      ],
    });
    expect(compiled).not.toBeNull();
    expect(compiled!.sql).toContain('base_cell_numeric');
    expect(compiled!.sql).toContain('base_cell_bool');
    expect(compiled!.sql).toContain('base_cell_array');
    expect(compiled!.sql).toContain('base_cell_timestamptz');
  });

  it('returns null for empty or unknown-property filters', () => {
    expect(compileSql(undefined)).toBeNull();
    expect(compileSql({ op: 'and', children: [] })).toBeNull();
    expect(
      compileSql({
        op: 'and',
        children: [{ propertyId: 'unknown', op: 'eq', value: 'x' }],
      }),
    ).toBeNull();
  });
});
