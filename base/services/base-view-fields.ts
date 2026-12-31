import type { BasePropertyType, BaseViewType } from '../base.types';
import { asJsonObject } from '../base.types';

/**
 * A timeline paints each row as a bar, and a bar shows the fields the view
 * lists in `visiblePropertyIds`. A view created without that list shows no
 * fields at all, so a fresh Timeline reads as bare titles until someone opens
 * the field picker.
 *
 * The client treats a missing list as "no fields", so the default is applied
 * here, when a view is read: every property the base lists, minus the dates the
 * timeline plots.
 *
 * A Kanban board is not among them: it keeps its own field list in
 * `config.kanban.propertyIds` and starts empty, so a fresh board shows card
 * titles only and the table's columns stay out of that choice.
 */
export const CARD_VIEW_TYPES: readonly BaseViewType[] = ['timeline', 'calendar'];

/** Prose and attachments do not read as a compact chip on a card or bar. */
const EXCLUDED_FIELD_TYPES: readonly string[] = ['longText', 'file'];

/** Enough to describe a row without turning the bar into a wall of pills. */
export const CARD_FIELD_LIMIT = 6;

export type CardFieldCandidate = {
  id: string;
  type: BasePropertyType | string;
  isPrimary?: boolean | null;
};

/** Views whose config names the date properties they plot. */
const DATE_SOURCE_VIEW_TYPES: readonly string[] = ['timeline', 'calendar'];

/** Views that carry a table panel of their own beside the cards. */
const TABLE_PANEL_VIEW_TYPES: readonly string[] = ['timeline'];

export function isCardViewType(type: string): boolean {
  return CARD_VIEW_TYPES.includes(type as BaseViewType);
}

/**
 * The fields a card view shows before anyone picks them: every property that is
 * not the title, in the order the base lists them.
 */
export function defaultCardFieldIds(
  properties: readonly CardFieldCandidate[],
  excludeIds: readonly string[] = [],
): string[] {
  return properties
    .filter(
      (property) =>
        !property.isPrimary &&
        !excludeIds.includes(property.id) &&
        !EXCLUDED_FIELD_TYPES.includes(property.type),
    )
    .slice(0, CARD_FIELD_LIMIT)
    .map((property) => property.id);
}

/** The date properties a timeline or calendar view already plots on its axis. */
function dateSourceIds(type: string, config: Record<string, unknown>): string[] {
  if (!DATE_SOURCE_VIEW_TYPES.includes(type)) return [];
  const nested = config[type];
  if (!nested || typeof nested !== 'object') return [];
  const { datePropertyId, endPropertyId } = nested as {
    datePropertyId?: string;
    endPropertyId?: string;
  };
  return [datePropertyId, endPropertyId].filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
}

/**
 * The properties a timeline already lists as columns in its table panel. The
 * bar sits right beside that table, so repeating those fields on the bar reads
 * as a duplicate - the same status twice on one row.
 *
 * A hidden table is not a duplicate: with the panel closed the bar is the only
 * place the field shows, so it stays.
 */
function tableColumnIds(type: string, config: Record<string, unknown>): string[] {
  if (!TABLE_PANEL_VIEW_TYPES.includes(type)) return [];
  const nested = config[type];
  if (!nested || typeof nested !== 'object') return [];
  const { tablePropertyIds, showTable } = nested as {
    tablePropertyIds?: unknown;
    showTable?: unknown;
  };
  if (showTable === false) return [];
  if (!Array.isArray(tablePropertyIds)) return [];
  return tablePropertyIds.filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
}

/**
 * The fields a view shows, one per property. Fills in `visiblePropertyIds` for
 * a bar view that never picked fields, and drops the ones the view already
 * shows elsewhere - a timeline's table columns. A board is left alone: its
 * cards read `config.kanban.propertyIds`, which starts empty.
 */
export function viewWithDefaultFields<T extends { type: string; config: any }>(
  view: T,
  properties: readonly CardFieldCandidate[],
): T {
  if (!isCardViewType(view.type)) return view;

  const config = asJsonObject(view.config);
  const shownInTable = tableColumnIds(view.type, config);

  if (Array.isArray(config.visiblePropertyIds)) {
    const picked = config.visiblePropertyIds as string[];
    const kept = picked.filter((id) => !shownInTable.includes(id));
    if (kept.length === picked.length) return view;
    return { ...view, config: { ...config, visiblePropertyIds: kept } };
  }

  const fieldIds = defaultCardFieldIds(properties, [
    ...dateSourceIds(view.type, config),
    ...shownInTable,
  ]);
  if (fieldIds.length === 0) return view;

  return { ...view, config: { ...config, visiblePropertyIds: fieldIds } };
}
