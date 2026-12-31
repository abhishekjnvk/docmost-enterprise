import type { User } from '@docmost/db/types/entity.types';
import {
  SYSTEM_PAGE_PROPERTY_TYPES,
  type SystemPagePropertyType,
} from '../../core/page/page-property.constants';

export type UserRef = {
  id: string;
  name: string | null;
  avatarUrl: string | null;
};

/** Page-only types. Base columns (formula, relation, …) stay out of pages. */
export const CUSTOM_PAGE_PROPERTY_TYPES = [
  'text',
  'longText',
  'number',
  'status',
  'select',
  'multiSelect',
  'date',
  'person',
  'checkbox',
  'url',
  'email',
] as const;

export type CustomPagePropertyType =
  (typeof CUSTOM_PAGE_PROPERTY_TYPES)[number];
export type PagePropertyType = CustomPagePropertyType | SystemPagePropertyType;

/**
 * The names are not translated: the client compares against these canonical
 * names when it reports a duplicate, and renders the localized label itself.
 */
export const SYSTEM_PROPERTY_NAMES: Record<SystemPagePropertyType, string> = {
  verificationStatus: 'Verification status',
  pageLabels: 'Page labels',
  pageCreator: 'Page creator',
};

/** Caps mirror the client's inputs so a write cannot store what it cannot show. */
export const PAGE_PROPERTY_LIMITS = {
  name: 255,
  choices: 500,
  text: 1000,
  longText: 25000,
  url: 2048,
  email: 320,
  unit: 64,
  position: 255,
} as const;

export function isSystemPagePropertyType(
  type: string,
): type is SystemPagePropertyType {
  return (SYSTEM_PAGE_PROPERTY_TYPES as readonly string[]).includes(type);
}

export function isCustomPagePropertyType(
  type: string,
): type is CustomPagePropertyType {
  return (CUSTOM_PAGE_PROPERTY_TYPES as readonly string[]).includes(type);
}

export type SerializedPageProperty = {
  id: string;
  pageId: string;
  name: string;
  type: string;
  position: string;
  typeOptions: Record<string, unknown>;
  schemaVersion: number;
  value: unknown;
  scope: 'page';
  isPrimary: boolean;
  workspaceId: string;
  createdAt: Date;
  updatedAt: Date;
  /** Names and avatars for the ids in `value`, person columns only. */
  people?: UserRef[];
};

/** The slice of a property a verification snapshot keeps. */
export type PropertySnapshot = Pick<
  SerializedPageProperty,
  'id' | 'name' | 'type' | 'typeOptions' | 'value' | 'position' | 'people'
>;

export type PropertyChange = {
  before: PropertySnapshot | null;
  after: PropertySnapshot | null;
  settingsChanged: boolean;
  /** 1-based positions, as the review table prints them. */
  moved?: { from: number; to: number };
};

export type PropertyValueMap = Record<string, unknown>;

export function toUserRef(
  user: Pick<User, 'id' | 'name' | 'avatarUrl'>,
): UserRef {
  return {
    id: user.id,
    name: user.name ?? null,
    avatarUrl: user.avatarUrl ?? null,
  };
}
