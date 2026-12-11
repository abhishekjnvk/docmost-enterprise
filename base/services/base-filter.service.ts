import { Injectable } from '@nestjs/common';
import { BaseProperties } from '@docmost/db/types/db';
import { Expression, Selectable, sql, SqlBool } from 'kysely';
import {
  FilterCondition,
  FilterGroup,
  FilterNode,
  ViewerDateContext,
} from '../base.types';

const ARRAY_TYPES = new Set(['multiSelect', 'person', 'file', 'page', 'relation']);

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function resolveRelativeDateBounds(
  value: unknown,
  viewer?: ViewerDateContext,
): { start: Date; end: Date } | null {
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return null;
    const start = new Date(parsed);
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return { start, end };
  }

  if (!value || typeof value !== 'object') return null;
  const operand = value as Record<string, unknown>;

  if (operand.mode === 'exact' && typeof operand.date === 'string') {
    const start = new Date(`${operand.date.slice(0, 10)}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime())) return null;
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return { start, end };
  }

  if (operand.mode === 'range') {
    const preset = operand.preset;
    const baseDay = viewer?.today ? new Date(`${viewer.today}T00:00:00.000Z`) : new Date();
    baseDay.setUTCHours(0, 0, 0, 0);
    const weekStart = viewer?.weekStart ?? 0;

    if (preset === 'thisWeek' || preset === 'lastWeek' || preset === 'nextWeek') {
      const diff = (baseDay.getUTCDay() - weekStart + 7) % 7;
      const start = new Date(baseDay);
      start.setUTCDate(start.getUTCDate() - diff);
      if (preset === 'lastWeek') start.setUTCDate(start.getUTCDate() - 7);
      if (preset === 'nextWeek') start.setUTCDate(start.getUTCDate() + 7);
      const end = new Date(start);
      end.setUTCDate(end.getUTCDate() + 7);
      return { start, end };
    }
    if (preset === 'thisMonth' || preset === 'lastMonth' || preset === 'nextMonth') {
      const offset = preset === 'lastMonth' ? -1 : preset === 'nextMonth' ? 1 : 0;
      const start = new Date(Date.UTC(baseDay.getUTCFullYear(), baseDay.getUTCMonth() + offset, 1));
      const end = new Date(Date.UTC(baseDay.getUTCFullYear(), baseDay.getUTCMonth() + offset + 1, 1));
      return { start, end };
    }
    if (preset === 'past7Days') {
      const start = new Date(baseDay);
      start.setUTCDate(start.getUTCDate() - 7);
      const end = new Date(baseDay);
      end.setUTCDate(end.getUTCDate() + 1);
      return { start, end };
    }
    if (preset === 'past30Days') {
      const start = new Date(baseDay);
      start.setUTCDate(start.getUTCDate() - 30);
      const end = new Date(baseDay);
      end.setUTCDate(end.getUTCDate() + 1);
      return { start, end };
    }
  }

  if (operand.mode === 'relative') {
    const baseDay = viewer?.today ? new Date(`${viewer.today}T00:00:00.000Z`) : new Date();
    baseDay.setUTCHours(0, 0, 0, 0);
    const offset =
      operand.preset === 'yesterday'
        ? -1
        : operand.preset === 'tomorrow'
          ? 1
          : 0;
    const start = new Date(baseDay);
    start.setUTCDate(start.getUTCDate() + offset);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return { start, end };
  }

  return null;
}

@Injectable()
export class BaseFilterService {
  buildWhereExpression(
    filter: FilterNode | undefined,
    propertyMap: Map<string, Selectable<BaseProperties>>,
    viewer?: ViewerDateContext,
  ): Expression<SqlBool> | null {
    if (!filter) return null;
    return this.compileNode(filter, propertyMap, viewer);
  }

  private compileNode(
    node: FilterNode,
    propertyMap: Map<string, Selectable<BaseProperties>>,
    viewer?: ViewerDateContext,
  ): Expression<SqlBool> | null {
    if ('children' in node) {
      return this.compileGroup(node, propertyMap, viewer);
    }
    return this.compileCondition(node, propertyMap, viewer);
  }

  private compileGroup(
    group: FilterGroup,
    propertyMap: Map<string, Selectable<BaseProperties>>,
    viewer?: ViewerDateContext,
  ): Expression<SqlBool> | null {
    const compiled = group.children
      .map((child) => this.compileNode(child, propertyMap, viewer))
      .filter((expr): expr is Expression<SqlBool> => expr !== null);

    if (compiled.length === 0) return null;
    if (compiled.length === 1) return compiled[0];

    const joiner = group.op === 'or' ? sql` OR ` : sql` AND `;
    return sql<SqlBool>`(${sql.join(compiled, joiner)})`;
  }

  private compileCondition(
    cond: FilterCondition,
    propertyMap: Map<string, Selectable<BaseProperties>>,
    viewer?: ViewerDateContext,
  ): Expression<SqlBool> | null {
    const prop = propertyMap.get(cond.propertyId);
    if (!prop) return null;

    if (prop.type === 'createdAt' || prop.type === 'lastEditedAt') {
      const col = prop.type === 'createdAt' ? sql.ref('base_rows.created_at') : sql.ref('base_rows.updated_at');
      return this.compileDateCondition(col, cond.op, cond.value, viewer);
    }

    if (prop.type === 'createdBy' || prop.type === 'lastEditedBy') {
      const col = prop.type === 'createdBy' ? sql.ref('base_rows.creator_id') : sql.ref('base_rows.last_updated_by_id');
      if (cond.op === 'isEmpty') return sql<SqlBool>`${col} IS NULL`;
      if (cond.op === 'isNotEmpty') return sql<SqlBool>`${col} IS NOT NULL`;
      if (cond.op === 'eq' && typeof cond.value === 'string') {
        return sql<SqlBool>`${col}::text = ${cond.value}`;
      }
      if (cond.op === 'neq' && typeof cond.value === 'string') {
        return sql<SqlBool>`(${col} IS NULL OR ${col}::text <> ${cond.value})`;
      }
      if (cond.op === 'any' && Array.isArray(cond.value) && cond.value.length > 0) {
        const vals = cond.value.map((v) => String(v));
        return sql<SqlBool>`${col}::text = ANY(${vals})`;
      }
      return null;
    }

    const propId = prop.id;
    const rawJson = sql`base_rows.cells -> ${propId}`;
    const textExpr = sql`base_cell_text(base_rows.cells, ${propId})`;

    if (ARRAY_TYPES.has(prop.type)) {
      const arrayExpr = sql`base_cell_array(base_rows.cells, ${propId})`;
      if (cond.op === 'isEmpty') {
        return sql<SqlBool>`(${arrayExpr} IS NULL OR ${arrayExpr} = 'null'::jsonb OR (jsonb_typeof(${arrayExpr}) = 'array' AND jsonb_array_length(${arrayExpr}) = 0))`;
      }
      if (cond.op === 'isNotEmpty') {
        return sql<SqlBool>`(${arrayExpr} IS NOT NULL AND ${arrayExpr} <> 'null'::jsonb AND jsonb_typeof(${arrayExpr}) = 'array' AND jsonb_array_length(${arrayExpr}) > 0)`;
      }
      const targetValues = Array.isArray(cond.value)
        ? cond.value.map((v) => String(v))
        : cond.value !== undefined && cond.value !== null
          ? [String(cond.value)]
          : [];
      if (targetValues.length === 0) return null;

      if (cond.op === 'any' || cond.op === 'eq') {
        const jsonArr = JSON.stringify(targetValues);
        return sql<SqlBool>`(jsonb_typeof(${arrayExpr}) = 'array' AND ${arrayExpr} ?| ARRAY(SELECT jsonb_array_elements_text(${jsonArr}::text::jsonb)))`;
      }
      if (cond.op === 'all') {
        const jsonArr = JSON.stringify(targetValues);
        return sql<SqlBool>`(jsonb_typeof(${arrayExpr}) = 'array' AND ${arrayExpr} ?& ARRAY(SELECT jsonb_array_elements_text(${jsonArr}::text::jsonb)))`;
      }
      if (cond.op === 'none' || cond.op === 'neq') {
        const jsonArr = JSON.stringify(targetValues);
        return sql<SqlBool>`(${arrayExpr} IS NULL OR ${arrayExpr} = 'null'::jsonb OR NOT (${arrayExpr} ?| ARRAY(SELECT jsonb_array_elements_text(${jsonArr}::text::jsonb))))`;
      }
      return null;
    }

    if (prop.type === 'checkbox') {
      const boolExpr = sql`coalesce(base_cell_bool(base_rows.cells, ${propId}), false)`;
      if (cond.op === 'eq') {
        return sql<SqlBool>`${boolExpr} = ${Boolean(cond.value)}`;
      }
      if (cond.op === 'neq') {
        return sql<SqlBool>`${boolExpr} <> ${Boolean(cond.value)}`;
      }
      if (cond.op === 'isEmpty') {
        return sql<SqlBool>`${boolExpr} = false`;
      }
      if (cond.op === 'isNotEmpty') {
        return sql<SqlBool>`${boolExpr} = true`;
      }
      return null;
    }

    if (prop.type === 'number') {
      const numExpr = sql`base_cell_numeric(base_rows.cells, ${propId})`;
      if (cond.op === 'isEmpty') return sql<SqlBool>`${numExpr} IS NULL`;
      if (cond.op === 'isNotEmpty') return sql<SqlBool>`${numExpr} IS NOT NULL`;
      const num = Number(cond.value);
      if (Number.isNaN(num)) return null;
      if (cond.op === 'eq') return sql<SqlBool>`${numExpr} = ${num}`;
      if (cond.op === 'neq') return sql<SqlBool>`(${numExpr} IS NULL OR ${numExpr} <> ${num})`;
      if (cond.op === 'gt') return sql<SqlBool>`${numExpr} > ${num}`;
      if (cond.op === 'gte') return sql<SqlBool>`${numExpr} >= ${num}`;
      if (cond.op === 'lt') return sql<SqlBool>`${numExpr} < ${num}`;
      if (cond.op === 'lte') return sql<SqlBool>`${numExpr} <= ${num}`;
      return null;
    }

    if (prop.type === 'date') {
      const dateJsonStart = sql`CASE WHEN jsonb_typeof(${rawJson}) = 'object' THEN (${rawJson} ->> 'start') ELSE ${textExpr} END`;
      const tsExpr = sql`(CASE WHEN ${dateJsonStart} IS NOT NULL AND ${dateJsonStart} <> '' THEN base_cell_timestamptz(jsonb_build_object('d', ${dateJsonStart}), 'd') END)`;
      return this.compileDateCondition(tsExpr, cond.op, cond.value, viewer);
    }

    // Text, select, status, url, email, longText, etc.
    if (cond.op === 'isEmpty') {
      return sql<SqlBool>`(${rawJson} IS NULL OR ${rawJson} = 'null'::jsonb OR btrim(coalesce(${textExpr}, '')) = '')`;
    }
    if (cond.op === 'isNotEmpty') {
      return sql<SqlBool>`(${rawJson} IS NOT NULL AND ${rawJson} <> 'null'::jsonb AND btrim(coalesce(${textExpr}, '')) <> '')`;
    }
    if (cond.op === 'any' && Array.isArray(cond.value)) {
      if (cond.value.length === 0) return sql<SqlBool>`false`;
      const vals = cond.value.map((v) => String(v));
      return sql<SqlBool>`${textExpr} = ANY(${vals})`;
    }
    if (cond.op === 'none' && Array.isArray(cond.value)) {
      if (cond.value.length === 0) return sql<SqlBool>`true`;
      const vals = cond.value.map((v) => String(v));
      return sql<SqlBool>`(${textExpr} IS NULL OR NOT (${textExpr} = ANY(${vals})))`;
    }

    const strVal = cond.value === undefined || cond.value === null ? '' : String(cond.value);
    if (cond.op === 'eq') {
      return sql<SqlBool>`${textExpr} = ${strVal}`;
    }
    if (cond.op === 'neq') {
      return sql<SqlBool>`(${textExpr} IS NULL OR ${textExpr} <> ${strVal})`;
    }
    if (cond.op === 'contains') {
      return sql<SqlBool>`coalesce(${textExpr}, '') ILIKE ${`%${escapeLike(strVal)}%`} ESCAPE '\\'`;
    }
    if (cond.op === 'ncontains') {
      return sql<SqlBool>`coalesce(${textExpr}, '') NOT ILIKE ${`%${escapeLike(strVal)}%`} ESCAPE '\\'`;
    }
    if (cond.op === 'startsWith') {
      return sql<SqlBool>`coalesce(${textExpr}, '') ILIKE ${`${escapeLike(strVal)}%`} ESCAPE '\\'`;
    }
    if (cond.op === 'endsWith') {
      return sql<SqlBool>`coalesce(${textExpr}, '') ILIKE ${`%${escapeLike(strVal)}`} ESCAPE '\\'`;
    }

    return null;
  }

  private compileDateCondition(
    tsExpr: ReturnType<typeof sql>,
    op: string,
    value: unknown,
    viewer?: ViewerDateContext,
  ): Expression<SqlBool> | null {
    if (op === 'isEmpty') return sql<SqlBool>`${tsExpr} IS NULL`;
    if (op === 'isNotEmpty') return sql<SqlBool>`${tsExpr} IS NOT NULL`;

    const bounds = resolveRelativeDateBounds(value, viewer);
    if (!bounds) return null;

    const startIso = bounds.start.toISOString();
    const endIso = bounds.end.toISOString();

    if (op === 'eq' || op === 'isWithin') {
      return sql<SqlBool>`(${tsExpr} >= ${startIso}::timestamptz AND ${tsExpr} < ${endIso}::timestamptz)`;
    }
    if (op === 'neq') {
      return sql<SqlBool>`(${tsExpr} IS NULL OR ${tsExpr} < ${startIso}::timestamptz OR ${tsExpr} >= ${endIso}::timestamptz)`;
    }
    if (op === 'before' || op === 'lt') {
      return sql<SqlBool>`${tsExpr} < ${startIso}::timestamptz`;
    }
    if (op === 'onOrBefore' || op === 'lte') {
      return sql<SqlBool>`${tsExpr} < ${endIso}::timestamptz`;
    }
    if (op === 'after' || op === 'gt') {
      return sql<SqlBool>`${tsExpr} >= ${endIso}::timestamptz`;
    }
    if (op === 'onOrAfter' || op === 'gte') {
      return sql<SqlBool>`${tsExpr} >= ${startIso}::timestamptz`;
    }
    return null;
  }
}
