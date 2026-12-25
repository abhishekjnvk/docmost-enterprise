/**
 * Builds a `to_tsquery` expression from a user's search string.
 *
 * Search input reaches Postgres through `to_tsquery('english', ...)`, which
 * raises an error on malformed syntax, so every operator character has to be
 * stripped before the string is passed on. Supported syntax:
 *
 *   - terms are joined with `&` (all terms must match)
 *   - `-term` or `!term` negates a term
 *   - `"two words"` keeps a phrase adjacent (`<->`)
 *   - a trailing `*` turns the last term into a prefix match
 */
const OPERATORS = /[&|!()<>:*\\'"`]/g;
const WHITESPACE = /\s+/;

interface Token {
  text: string;
  quoted: boolean;
}

function sanitize(word: string): string {
  return word.replace(OPERATORS, '');
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let current = '';
  let quoted = false;
  let wasQuoted = false;

  const flush = () => {
    if (current) tokens.push({ text: current, quoted: wasQuoted });
    current = '';
    wasQuoted = false;
  };

  for (const char of input) {
    if (char === '"') {
      quoted = !quoted;
      wasQuoted = true;
      continue;
    }
    if (!quoted && WHITESPACE.test(char)) {
      flush();
      continue;
    }
    current += char;
  }
  flush();
  return tokens;
}

export function toTsQuery(input: string | null | undefined): string {
  const raw = (input ?? '').trim();
  if (!raw) return '';

  const prefixLast = raw.endsWith('*');
  const body = prefixLast ? raw.slice(0, -1) : raw;

  const terms: string[] = [];
  let lastNegated = false;

  for (const token of tokenize(body)) {
    const negated = token.text.startsWith('-') || token.text.startsWith('!');
    const words = (negated ? token.text.slice(1) : token.text)
      .split(WHITESPACE)
      .map(sanitize)
      .filter(Boolean);
    if (words.length === 0) continue;
    // An adjacent-phrase operator cannot carry a negation or a prefix suffix.
    const phrase = words.length > 1 && token.quoted;
    const term = words.join(phrase ? " <-> " : " & ");
    terms.push(negated ? (phrase ? `!(${term})` : `!${term}`) : term);
    lastNegated = negated;
  }

  if (terms.length === 0) return '';
  if (prefixLast && !lastNegated) {
    const last = terms.length - 1;
    terms[last] = `${terms[last]}:*`;
  }
  return terms.join(' & ');
}
