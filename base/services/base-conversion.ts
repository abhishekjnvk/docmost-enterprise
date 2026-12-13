import { asJsonObject } from '../base.types';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Returned when a value cannot survive the conversion and must be dropped. */
export const DROP = Symbol('drop');

type TypeOptions = Record<string, unknown>;

function choiceName(typeOptions: TypeOptions, id: unknown): string | null {
  if (typeof id !== 'string') return null;
  const choices = Array.isArray(typeOptions.choices) ? typeOptions.choices : [];
  const match = choices.find((c) => (c as { id?: unknown })?.id === id);
  const name = (match as { name?: unknown } | undefined)?.name;
  return typeof name === 'string' ? name : id;
}

function choiceIdByName(typeOptions: TypeOptions, name: string): string | null {
  const choices = Array.isArray(typeOptions.choices) ? typeOptions.choices : [];
  const match = choices.find(
    (c) => (c as { name?: unknown })?.name === name,
  ) as { id?: unknown } | undefined;
  return typeof match?.id === 'string' ? match.id : null;
}

function toPlainText(
  value: unknown,
  fromType: string,
  fromOptions: TypeOptions,
): string | null {
  switch (fromType) {
    case 'text':
    case 'longText':
    case 'url':
    case 'email':
      return typeof value === 'string' ? value : null;
    case 'number':
      return typeof value === 'number' ? String(value) : null;
    case 'checkbox':
      return typeof value === 'boolean' ? String(value) : null;
    case 'select':
    case 'status':
      return choiceName(fromOptions, value);
    case 'multiSelect': {
      if (!Array.isArray(value)) return null;
      const names = value
        .map((id) => choiceName(fromOptions, id))
        .filter((name): name is string => typeof name === 'string');
      return names.length > 0 ? names.join(', ') : null;
    }
    case 'date': {
      if (typeof value === 'string') return value;
      const start = (value as { start?: unknown } | null)?.start;
      return typeof start === 'string' ? start : null;
    }
    case 'person':
    case 'page':
    case 'file':
    case 'relation': {
      if (!Array.isArray(value) || value.length === 0) return null;
      return value.map((id) => String(id)).join(', ');
    }
    default:
      return null;
  }
}

/**
 * Maps a cell value from one property type to another.
 *
 * Conversions the documentation calls lossy (a Date or a list turning into
 * text, text that is not a number becoming a number) either transform the
 * readable form or drop the value, which is what the UI warns about.
 */
export function convertCellValue(
  value: unknown,
  fromType: string,
  fromTypeOptions: unknown,
  toType: string,
  toTypeOptions: unknown,
): unknown | typeof DROP {
  if (value === null || value === undefined) return DROP;
  if (fromType === toType) return value;

  const from = asJsonObject(fromTypeOptions);
  const to = asJsonObject(toTypeOptions);

  if (toType === 'text' || toType === 'longText') {
    const text = toPlainText(value, fromType, from);
    return text === null ? DROP : text;
  }

  if (toType === 'number') {
    if (typeof value === 'number') return value;
    const text = toPlainText(value, fromType, from);
    if (text === null) return DROP;
    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : DROP;
  }

  if (toType === 'checkbox') {
    if (typeof value === 'boolean') return value;
    const text = toPlainText(value, fromType, from);
    if (text === null) return DROP;
    const normalized = text.trim().toLowerCase();
    if (['true', 'yes', '1', 'done', 'checked'].includes(normalized)) return true;
    if (['false', 'no', '0', '', 'unchecked'].includes(normalized)) return false;
    return DROP;
  }

  if (toType === 'date') {
    if (typeof value === 'string' && YMD_PATTERN.test(value)) return value;
    if (fromType === 'date') return value ?? DROP;
    const text = toPlainText(value, fromType, from);
    if (text === null) return DROP;
    const day = text.slice(0, 10);
    return YMD_PATTERN.test(day) ? day : DROP;
  }

  if (toType === 'url') {
    const text = toPlainText(value, fromType, from);
    return text && /^https?:\/\//i.test(text) ? text : DROP;
  }

  if (toType === 'email') {
    const text = toPlainText(value, fromType, from);
    return text && EMAIL_PATTERN.test(text) ? text : DROP;
  }

  if (toType === 'select' || toType === 'status') {
    if (fromType === 'select' || fromType === 'status') {
      return choiceName(to, value) === null ? DROP : value;
    }
    if (fromType === 'multiSelect') {
      if (!Array.isArray(value)) return DROP;
      const names = value
        .map((id) => choiceName(from, id))
        .filter((name): name is string => typeof name === 'string');
      const match = names
        .map((name) => choiceIdByName(to, name))
        .find((id) => typeof id === 'string');
      return match ?? DROP;
    }
    const text = toPlainText(value, fromType, from);
    if (text === null) return DROP;
    return choiceIdByName(to, text) ?? DROP;
  }

  if (toType === 'multiSelect') {
    if (fromType === 'select' || fromType === 'status') {
      const name = choiceName(from, value);
      const id = name ? choiceIdByName(to, name) : null;
      return id ? [id] : DROP;
    }
    if (fromType === 'multiSelect') return value;
    return DROP;
  }

  // Person, page, file, relation: array-valued types only convert between
  // other array-valued types; anything else is dropped.
  if (['person', 'page', 'file', 'relation'].includes(toType)) {
    return Array.isArray(value) ? value : DROP;
  }

  return DROP;
}
