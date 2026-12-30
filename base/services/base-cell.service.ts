import { BadRequestException, Injectable } from '@nestjs/common';
import { BaseProperties } from '@docmost/db/types/db';
import { Selectable } from 'kysely';
import {
  BASE_LIMITS,
  CELL_ARRAY_LIMITS,
  READ_ONLY_PROPERTY_TYPES,
  asJsonObject,
} from '../base.types';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

type AnyProperty = Selectable<BaseProperties>;

/**
 * Validates and normalizes cell values coming from clients.
 *
 * Documented rules enforced here: per-type length caps, URL and email format,
 * choice ids that belong to the property, and the fact that Docmost-maintained
 * properties (system dates/users and formulas) are read-only.
 */
@Injectable()
export class BaseCellService {
  /**
   * Returns the cells that may be written for `properties`, dropping keys the
   * client may not set and normalizing array caps.
   */
  sanitize(
    properties: AnyProperty[],
    incoming: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    const propMap = new Map(properties.map((p) => [p.id, p]));
    const out: Record<string, unknown> = {};

    for (const [propertyId, rawValue] of Object.entries(incoming ?? {})) {
      const prop = propMap.get(propertyId);
      if (!prop) continue;
      // Clients cannot write values Docmost computes itself.
      if (READ_ONLY_PROPERTY_TYPES.has(prop.type)) continue;

      if (rawValue === null || rawValue === undefined) {
        out[propertyId] = null;
        continue;
      }

      out[propertyId] = this.normalizeValue(prop, rawValue);
    }

    return out;
  }

  private normalizeValue(prop: AnyProperty, rawValue: unknown): unknown {
    switch (prop.type) {
      case 'text':
      case 'longText': {
        if (typeof rawValue !== 'string') {
          throw new BadRequestException(`${prop.name} expects text`);
        }
        const cap =
          prop.type === 'longText'
            ? BASE_LIMITS.longTextChars
            : BASE_LIMITS.textChars;
        if (rawValue.length > cap) {
          throw new BadRequestException(
            `${prop.name} is longer than ${cap.toLocaleString('en-US')} characters`,
          );
        }
        return rawValue;
      }
      case 'url': {
        if (typeof rawValue !== 'string') {
          throw new BadRequestException(`${prop.name} expects a URL`);
        }
        if (!isValidHttpUrl(rawValue)) {
          throw new BadRequestException(`${prop.name} is not a valid URL`);
        }
        return rawValue;
      }
      case 'email': {
        if (typeof rawValue !== 'string' || !EMAIL_PATTERN.test(rawValue.trim())) {
          throw new BadRequestException(`${prop.name} is not a valid email`);
        }
        return rawValue.trim();
      }
      case 'number': {
        if (typeof rawValue === 'number') {
          if (!Number.isFinite(rawValue)) {
            throw new BadRequestException(`${prop.name} expects a number`);
          }
          return rawValue;
        }
        if (typeof rawValue === 'string' && rawValue.trim() !== '') {
          const parsed = Number(rawValue);
          if (Number.isFinite(parsed)) return parsed;
        }
        throw new BadRequestException(`${prop.name} expects a number`);
      }
      case 'checkbox': {
        if (typeof rawValue === 'boolean') return rawValue;
        throw new BadRequestException(`${prop.name} expects true or false`);
      }
      case 'date': {
        return normalizeDateCell(prop, rawValue);
      }
      case 'select':
      case 'status': {
        const choices = readChoices(prop);
        return typeof rawValue === 'string' && choices.has(rawValue)
          ? rawValue
          : null;
      }
      case 'multiSelect': {
        if (!Array.isArray(rawValue)) {
          throw new BadRequestException(`${prop.name} expects a list of choices`);
        }
        const choices = readChoices(prop);
        const ids = unique(
          rawValue
            .filter((id): id is string => typeof id === 'string')
            .filter((id) => choices.has(id)),
        );
        return ids.slice(0, CELL_ARRAY_LIMITS.multiSelect ?? ids.length);
      }
      case 'person':
      case 'page': {
        const list = asIdList(rawValue);
        if (!list) {
          throw new BadRequestException(`${prop.name} expects a list`);
        }
        const ids = unique(
          list.filter(
            (id): id is string => typeof id === 'string' && UUID_PATTERN.test(id),
          ),
        );
        const cap = CELL_ARRAY_LIMITS[prop.type];
        return cap ? ids.slice(0, cap) : ids;
      }
      case 'file': {
        if (!Array.isArray(rawValue)) {
          throw new BadRequestException(`${prop.name} expects a list of files`);
        }
        return rawValue.slice(0, CELL_ARRAY_LIMITS.file ?? rawValue.length);
      }
      case 'relation': {
        if (!Array.isArray(rawValue)) {
          throw new BadRequestException(`${prop.name} expects a list of rows`);
        }
        const ids = unique(
          rawValue.filter(
            (id): id is string => typeof id === 'string' && UUID_PATTERN.test(id),
          ),
        );
        const allowMultiple =
          asJsonObject(prop.typeOptions).allowMultiple !== false;
        return allowMultiple ? ids : ids.slice(0, 1);
      }
      default:
        return rawValue;
    }
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Single-value person and page cells arrive as a bare id, multi-value ones as a
 * list of ids. Both are stored as a list so reads have one shape to handle.
 */
function asIdList(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return [value];
  return null;
}

function isValidHttpUrl(value: string): boolean {
  if (typeof URL.canParse === 'function' && !URL.canParse(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function readChoices(prop: AnyProperty): Set<string> {
  const choices = asJsonObject(prop.typeOptions).choices;
  if (!Array.isArray(choices)) return new Set();
  const ids = choices
    .map((choice) => (choice as { id?: unknown })?.id)
    .filter((id): id is string => typeof id === 'string');
  return new Set(ids);
}

function normalizeDateCell(prop: AnyProperty, rawValue: unknown): unknown {
  if (typeof rawValue === 'string') {
    if (!YMD_PATTERN.test(rawValue) && !INSTANT_PATTERN.test(rawValue)) {
      throw new BadRequestException(`${prop.name} is not a valid date`);
    }
    return rawValue;
  }
  if (typeof rawValue !== 'object') {
    throw new BadRequestException(`${prop.name} expects a date`);
  }

  const value = rawValue as Record<string, unknown>;
  const start = value.start;
  const end = value.end;
  if (typeof start !== 'string' || !isDateString(start)) {
    throw new BadRequestException(`${prop.name} is not a valid date`);
  }
  if (end !== undefined && end !== null && (typeof end !== 'string' || !isDateString(end))) {
    throw new BadRequestException(`${prop.name} has an invalid end date`);
  }
  return value;
}

function isDateString(value: string): boolean {
  return YMD_PATTERN.test(value) || INSTANT_PATTERN.test(value);
}
