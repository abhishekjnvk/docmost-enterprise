import { toTsQuery } from './tsquery';

describe('toTsQuery', () => {
  it('returns an empty expression for blank input', () => {
    expect(toTsQuery('')).toBe('');
    expect(toTsQuery('   ')).toBe('');
    expect(toTsQuery(null)).toBe('');
    expect(toTsQuery(undefined)).toBe('');
  });

  it('joins terms with AND', () => {
    expect(toTsQuery('annual report')).toBe('annual & report');
  });

  it('turns a trailing star into a prefix match on the last term', () => {
    expect(toTsQuery('annual*')).toBe('annual:*');
    expect(toTsQuery('annual rep*')).toBe('annual & rep:*');
  });

  it('keeps a quoted phrase adjacent', () => {
    expect(toTsQuery('"annual report"')).toBe('annual <-> report');
    expect(toTsQuery('"annual report"*')).toBe('annual <-> report:*');
  });

  it('negates - and ! terms', () => {
    expect(toTsQuery('annual -draft')).toBe('annual & !draft');
    expect(toTsQuery('annual !draft')).toBe('annual & !draft');
    expect(toTsQuery('-"annual report"')).toBe('!(annual <-> report)');
  });

  it('drops a prefix marker that would follow a negated term', () => {
    expect(toTsQuery('annual -draft*')).toBe('annual & !draft');
  });

  it('strips operator characters so Postgres cannot reject the expression', () => {
    expect(toTsQuery('a&b|c(d)')).toBe('abcd');
    expect(toTsQuery("it's")).toBe('its');
    expect(toTsQuery('***')).toBe('');
    expect(toTsQuery('a & | b')).toBe('a & b');
  });
});
