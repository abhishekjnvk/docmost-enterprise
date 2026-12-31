import {
  applyPageEdits,
  searchMarkdown,
  splitMarkdownSections,
} from './mcp-markdown.util';

const page = [
  'Intro paragraph before any heading.',
  '',
  '# Overview',
  'The overview text.',
  'Second line of the overview.',
  '',
  '## Details',
  'A detail line.',
  '',
  '# Appendix',
  'Closing words.',
].join('\n');

describe('splitMarkdownSections', () => {
  it('splits on headings and keeps levels and line numbers', () => {
    const sections = splitMarkdownSections(page);

    expect(sections.map((section) => section.heading)).toEqual([
      'Overview',
      'Details',
      'Appendix',
    ]);
    expect(sections.map((section) => section.level)).toEqual([1, 2, 1]);
    expect(sections[0].line).toBe(3);
    expect(sections[0].markdown).toContain('The overview text.');
    // a section stops at the next heading
    expect(sections[0].markdown).not.toContain('## Details');
  });

  it('returns nothing for a page without headings', () => {
    expect(splitMarkdownSections('just text')).toEqual([]);
  });
});

describe('searchMarkdown', () => {
  it('reports the nearest heading for each match', () => {
    const matches = searchMarkdown(page, 'line');

    expect(matches.length).toBe(2);
    expect(matches[0]).toMatchObject({ line: 5, heading: 'Overview' });
    expect(matches[1]).toMatchObject({ line: 8, heading: 'Details' });
  });

  it('is case-insensitive and honours the limit', () => {
    expect(searchMarkdown(page, 'OVERVIEW').length).toBe(3);
    expect(searchMarkdown(page, 'e', 2).length).toBe(2);
  });

  it('requires a query', () => {
    expect(() => searchMarkdown(page, '   ')).toThrow('query is required');
  });
});

describe('applyPageEdits', () => {
  it('replaces the first or every text occurrence', () => {
    expect(
      applyPageEdits('a cat and a cat', [
        { type: 'replace_text', find: 'cat', replace: 'dog' },
      ]).markdown,
    ).toBe('a dog and a cat');

    expect(
      applyPageEdits('a cat and a cat', [
        { type: 'replace_text', find: 'cat', replace: 'dog', all: true },
      ]).markdown,
    ).toBe('a dog and a dog');
  });

  it('fails when the text is absent', () => {
    expect(() =>
      applyPageEdits('a cat', [
        { type: 'replace_text', find: 'dog', replace: 'x' },
      ]),
    ).toThrow('Text not found: dog');
  });

  it('replaces a section body and keeps the heading', () => {
    const result = applyPageEdits(page, [
      { type: 'replace_section', heading: 'Overview', markdown: 'New body.' },
    ]);

    expect(result.markdown).toContain('# Overview\n\nNew body.');
    expect(result.markdown).not.toContain('The overview text.');
    expect(result.markdown).toContain('## Details');
    expect(result.markdown).toContain('# Appendix');
  });

  it('matches a section by heading prefix', () => {
    const result = applyPageEdits(page, [
      { type: 'replace_section', heading: 'Over', markdown: 'Prefixed.' },
    ]);
    expect(result.markdown).toContain('Prefixed.');
  });

  it('fails on a missing section', () => {
    expect(() =>
      applyPageEdits(page, [
        { type: 'replace_section', heading: 'Nope', markdown: 'x' },
      ]),
    ).toThrow('Section not found: Nope');
  });

  it('inserts content after an anchor line', () => {
    const result = applyPageEdits('one\ntwo\nthree', [
      { type: 'insert_after', anchor: 'two', markdown: 'inserted' },
    ]);
    expect(result.markdown).toBe('one\ntwo\n\ninserted\nthree');
  });

  it('appends content at the end', () => {
    expect(
      applyPageEdits('# Title\n\nbody', [{ type: 'append', markdown: 'tail' }])
        .markdown,
    ).toBe('# Title\n\nbody\n\ntail\n');
  });

  it('applies edits in order and counts them', () => {
    const result = applyPageEdits('start', [
      { type: 'append', markdown: 'middle' },
      { type: 'replace_text', find: 'middle', replace: 'end' },
    ]);

    expect(result.applied).toBe(2);
    expect(result.markdown.trim()).toBe('start\n\nend');
  });

  it('rejects empty, malformed and unknown edits', () => {
    expect(() => applyPageEdits('x', [])).toThrow('edits is required');
    expect(() =>
      applyPageEdits('x', [{ type: 'nope' } as any]),
    ).toThrow('Unsupported edit type: nope');
    expect(() =>
      applyPageEdits('x', [{ type: 'insert_after', anchor: '', markdown: 'y' }]),
    ).toThrow('insert_after requires anchor');
    expect(() =>
      applyPageEdits('x', [{ type: 'insert_after', anchor: 'zzz', markdown: 'y' }]),
    ).toThrow('Anchor not found: zzz');
  });
});
