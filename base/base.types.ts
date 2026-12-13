import { Json } from '@docmost/db/types/db';
import { sql } from 'kysely';

export function toJsonb(value: unknown) {
  return sql<Json>`${JSON.stringify(value ?? {})}::text::jsonb`;
}

export function asJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export type BaseViewType = 'table' | 'kanban' | 'calendar' | 'timeline' | 'form';
export type BaseTemplate = 'kanban' | 'calendar' | 'timeline' | 'form';

export type BasePropertyType =
  | 'text'
  | 'number'
  | 'select'
  | 'status'
  | 'multiSelect'
  | 'date'
  | 'person'
  | 'file'
  | 'page'
  | 'relation'
  | 'checkbox'
  | 'url'
  | 'email'
  | 'createdAt'
  | 'createdBy'
  | 'lastEditedAt'
  | 'lastEditedBy'
  | 'formula'
  | 'longText';

export type Choice = {
  id: string;
  name: string;
  color: string;
  category?: 'todo' | 'inProgress' | 'complete';
};

export type SelectTypeOptions = {
  choices: Choice[];
  choiceOrder: string[];
  disableColors?: boolean;
  defaultValue?: string | string[] | null;
};

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'ncontains'
  | 'startsWith'
  | 'endsWith'
  | 'isEmpty'
  | 'isNotEmpty'
  | 'before'
  | 'after'
  | 'onOrBefore'
  | 'onOrAfter'
  | 'any'
  | 'none'
  | 'all'
  | 'isWithin';

export type FilterCondition = {
  propertyId: string;
  op: FilterOperator;
  value?: unknown;
};

export type FilterGroup = {
  op: 'and' | 'or';
  children: Array<FilterCondition | FilterGroup>;
};

export type FilterNode = FilterCondition | FilterGroup;

export type ViewSortConfig = {
  propertyId: string;
  direction: 'asc' | 'desc';
};

export type ViewerDateContext = {
  timeZone?: string;
  weekStart?: number;
  today?: string;
};

export type UserRef = {
  id: string;
  name: string | null;
  avatarUrl: string | null;
};

export type ResolvedPage = {
  id: string;
  slugId: string;
  title: string | null;
  icon: string | null;
  spaceId: string;
  space: { id: string; slug: string; name: string } | null;
};

export type RowReferences = {
  users: Record<string, UserRef>;
  pages: Record<string, ResolvedPage>;
};

export type SerializedBaseProperty = {
  id: string;
  pageId: string;
  name: string;
  type: BasePropertyType;
  position: string;
  typeOptions: Record<string, unknown>;
  pendingType: string | null;
  pendingTypeOptions: Record<string, unknown> | null;
  isPrimary: boolean;
  workspaceId: string;
  createdAt: string;
  updatedAt: string;
};

export type SerializedBaseView = {
  id: string;
  pageId: string;
  name: string;
  type: BaseViewType;
  config: Record<string, unknown>;
  position: string;
  workspaceId: string;
  creatorId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SerializedBaseRow = {
  id: string;
  pageId: string;
  cells: Record<string, unknown>;
  position: string;
  creatorId: string | null;
  lastUpdatedById: string | null;
  workspaceId: string;
  createdAt: string;
  updatedAt: string;
};

export type SerializedBase = {
  id: string;
  slugId: string;
  name: string;
  icon?: string | null;
  spaceId: string;
  workspaceId: string;
  creatorId: string | null;
  properties: SerializedBaseProperty[];
  views: SerializedBaseView[];
  createdAt: string;
  updatedAt: string;
  permissions: {
    canEdit: boolean;
    hasRestriction: boolean;
  };
  baseSchemaVersion: number;
};

export const BASE_VIEW_TYPES: readonly BaseViewType[] = [
  'table',
  'kanban',
  'calendar',
  'timeline',
  'form',
];

export const BASE_TEMPLATES: readonly BaseTemplate[] = [
  'kanban',
  'calendar',
  'timeline',
  'form',
];

export const BASE_PROPERTY_TYPES: readonly BasePropertyType[] = [
  'text',
  'number',
  'select',
  'status',
  'multiSelect',
  'date',
  'person',
  'file',
  'page',
  'relation',
  'checkbox',
  'url',
  'email',
  'createdAt',
  'createdBy',
  'lastEditedAt',
  'lastEditedBy',
  'formula',
  'longText',
];

export const SYSTEM_PROPERTY_TYPES = new Set<string>([
  'createdAt',
  'createdBy',
  'lastEditedAt',
  'lastEditedBy',
]);

/*
 * Documented caps. The client enforces the same numbers while editing; the
 * server enforces them so the REST API cannot store values the UI would refuse.
 */
export const BASE_LIMITS = {
  /** Short text cell value, in characters. */
  textChars: 1000,
  /** Long text cell value, in characters. */
  longTextChars: 25000,
  /** Choices selected in one multi-select cell. */
  multiSelectChoices: 100,
  /** People in one person cell. */
  personIds: 100,
  /** Attachments in one file cell. */
  fileIds: 50,
  /** Rows picked in one relation filter condition. */
  relationFilterIds: 100,
  /** Sort rules saved on one view. */
  sortRules: 5,
  /** Properties in one base. */
  properties: 250,
  /** Rows shown at once in a calendar month or week window. */
  calendarWindow: 1000,
  /** Rows above which a property type change is converted in the background. */
  backgroundConversionRows: 500,
  /** Titles listed in one CSV relation cell before it is truncated. */
  csvRelationTitles: 10,
} as const;

/**
 * Per-type cell caps applied to stored arrays (`multiSelect`, `person`, `file`,
 * `page`, `relation`). Values beyond the cap are dropped.
 */
export const CELL_ARRAY_LIMITS: Partial<Record<BasePropertyType, number>> = {
  multiSelect: BASE_LIMITS.multiSelectChoices,
  person: BASE_LIMITS.personIds,
  file: BASE_LIMITS.fileIds,
};

export const MAX_RELATION_FILTER_IDS = BASE_LIMITS.relationFilterIds;

/** Property types whose cells Docmost maintains itself and clients cannot write. */
export const READ_ONLY_PROPERTY_TYPES = new Set<string>([
  'createdAt',
  'createdBy',
  'lastEditedAt',
  'lastEditedBy',
  'formula',
]);
