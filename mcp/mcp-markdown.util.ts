import { BadRequestException } from '@nestjs/common';

export interface MarkdownSection {
  heading: string;
  level: number;
  /** 1-based line number of the heading. */
  line: number;
  markdown: string;
}

export interface MarkdownMatch {
  /** 1-based line number of the match. */
  line: number;
  heading: string | null;
  text: string;
}

export type PageEdit =
  | { type: 'replace_text'; find: string; replace: string; all?: boolean }
  | { type: 'replace_section'; heading: string; markdown: string }
  | { type: 'insert_after'; anchor: string; markdown: string }
  | { type: 'append'; markdown: string };

const HEADING_PATTERN = /^(#{1,6})\s+(\S.*?)\s*$/;

/**
 * Split a Markdown document into its heading sections. Content before the first
 * heading is not part of any section and is skipped.
 */
export function splitMarkdownSections(markdown: string): MarkdownSection[] {
  const lines = String(markdown ?? '').split('\n');
  const sections: MarkdownSection[] = [];
  let current: {
    heading: string;
    level: number;
    line: number;
    lines: string[];
  } | null = null;

  const flush = () => {
    if (!current) return;
    sections.push({
      heading: current.heading,
      level: current.level,
      line: current.line,
      markdown: current.lines.join('\n').trim(),
    });
  };

  lines.forEach((text, index) => {
    const match = HEADING_PATTERN.exec(text);
    if (!match) {
      if (current) current.lines.push(text);
      return;
    }
    flush();
    current = {
      heading: match[2].trim(),
      level: match[1].length,
      line: index + 1,
      lines: [text],
    };
  });
  flush();

  return sections;
}

function headingBeforeLine(lines: string[], index: number): string | null {
  for (let i = index; i >= 0; i--) {
    const match = HEADING_PATTERN.exec(lines[i]);
    if (match) return match[2].trim();
  }
  return null;
}

/** Find text inside a page, reporting the nearest heading for context. */
export function searchMarkdown(
  markdown: string,
  query: string,
  limit = 20,
): MarkdownMatch[] {
  const needle = String(query ?? '')
    .trim()
    .toLowerCase();
  if (!needle) {
    throw new BadRequestException('query is required');
  }

  const lines = String(markdown ?? '').split('\n');
  const matches: MarkdownMatch[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (matches.length >= limit) break;
    const text = lines[index].trim();
    if (!text || !text.toLowerCase().includes(needle)) continue;
    matches.push({
      line: index + 1,
      heading: headingBeforeLine(lines, index),
      text,
    });
  }

  return matches;
}

/**
 * Locate a section by heading: an exact (case-insensitive) match wins, else the
 * first heading that starts with the requested title, so `Overview` also finds
 * `Overview of the API`.
 */
function findSectionRange(
  lines: string[],
  heading: string,
): { start: number; end: number; heading: string } | null {
  const wanted = String(heading ?? '')
    .trim()
    .toLowerCase();
  if (!wanted) return null;

  let fallback: { start: number; heading: string } | null = null;
  for (let index = 0; index < lines.length; index++) {
    const match = HEADING_PATTERN.exec(lines[index]);
    if (!match) continue;

    const title = match[2].trim();
    const lower = title.toLowerCase();
    if (lower === wanted) {
      fallback = { start: index, heading: title };
      break;
    }
    if (!fallback && lower.startsWith(wanted)) {
      fallback = { start: index, heading: title };
    }
  }
  if (!fallback) return null;

  let end = lines.length;
  for (let index = fallback.start + 1; index < lines.length; index++) {
    if (HEADING_PATTERN.test(lines[index])) {
      end = index;
      break;
    }
  }

  return { start: fallback.start, end, heading: fallback.heading };
}

function applyEdit(markdown: string, edit: PageEdit): string {
  switch (edit?.type) {
    case 'replace_text': {
      const find = String(edit.find ?? '');
      if (!find) {
        throw new BadRequestException('replace_text requires find');
      }
      if (!markdown.includes(find)) {
        throw new BadRequestException(`Text not found: ${find}`);
      }
      const replace = String(edit.replace ?? '');
      return edit.all
        ? markdown.split(find).join(replace)
        : markdown.replace(find, replace);
    }

    case 'replace_section': {
      const lines = markdown.split('\n');
      const range = findSectionRange(lines, String(edit.heading ?? ''));
      if (!range) {
        throw new BadRequestException(`Section not found: ${edit.heading}`);
      }

      const headingLine = lines[range.start];
      const body = String(edit.markdown ?? '').trim();
      const replacement = body ? [headingLine, '', body] : [headingLine];
      return [
        ...lines.slice(0, range.start),
        ...replacement,
        ...lines.slice(range.end),
      ].join('\n');
    }

    case 'insert_after': {
      const anchor = String(edit.anchor ?? '');
      if (!anchor) {
        throw new BadRequestException('insert_after requires anchor');
      }
      const lines = markdown.split('\n');
      const index = lines.findIndex((line) => line.includes(anchor));
      if (index === -1) {
        throw new BadRequestException(`Anchor not found: ${anchor}`);
      }
      const body = String(edit.markdown ?? '');
      return [
        ...lines.slice(0, index + 1),
        '',
        body,
        ...lines.slice(index + 1),
      ].join('\n');
    }

    case 'append': {
      const body = String(edit.markdown ?? '');
      if (!body.trim()) {
        throw new BadRequestException('append requires markdown');
      }
      const base = markdown.replace(/\s+$/, '');
      return base ? `${base}\n\n${body}\n` : `${body}\n`;
    }

    default:
      throw new BadRequestException(
        `Unsupported edit type: ${(edit as { type?: string })?.type}`,
      );
  }
}

/**
 * Apply a list of block/text edits to a page's Markdown, in order. Edits are
 * validated as they are applied, so a bad edit fails the whole call before the
 * page is written.
 */
export function applyPageEdits(
  markdown: string,
  edits: PageEdit[],
): { markdown: string; applied: number } {
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new BadRequestException('edits is required');
  }

  let current = String(markdown ?? '');
  for (const edit of edits) {
    current = applyEdit(current, edit);
  }

  return { markdown: current, applied: edits.length };
}
