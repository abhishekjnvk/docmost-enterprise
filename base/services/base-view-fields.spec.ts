import {
  CARD_FIELD_LIMIT,
  defaultCardFieldIds,
  isCardViewType,
  viewWithDefaultFields,
} from './base-view-fields';

const properties = [
  { id: 'title', type: 'text', isPrimary: true },
  { id: 'status', type: 'status', isPrimary: false },
  { id: 'person', type: 'person', isPrimary: false },
  { id: 'priority', type: 'select', isPrimary: false },
  { id: 'progress', type: 'number', isPrimary: false },
  { id: 'category', type: 'select', isPrimary: false },
  { id: 'notes', type: 'longText', isPrimary: false },
  { id: 'docs', type: 'file', isPrimary: false },
  { id: 'dates', type: 'date', isPrimary: false },
  { id: 'owner', type: 'person', isPrimary: false },
  { id: 'team', type: 'select', isPrimary: false },
];

describe('defaultCardFieldIds', () => {
  it('lists every property but the title, in base order', () => {
    expect(defaultCardFieldIds(properties.slice(0, 6))).toEqual([
      'status',
      'person',
      'priority',
      'progress',
      'category',
    ]);
  });

  it('leaves prose, attachments and excluded ids out', () => {
    const ids = defaultCardFieldIds(properties, ['dates']);

    expect(ids).not.toContain('notes');
    expect(ids).not.toContain('docs');
    expect(ids).not.toContain('dates');
    expect(ids).not.toContain('title');
  });

  it('stops at the field limit', () => {
    expect(defaultCardFieldIds(properties)).toHaveLength(CARD_FIELD_LIMIT);
  });

  it('returns nothing for a base with only a title', () => {
    expect(defaultCardFieldIds([{ id: 'title', type: 'text', isPrimary: true }])).toEqual([]);
  });
});

describe('viewWithDefaultFields', () => {
  const timeline = (config: Record<string, unknown>) => ({
    type: 'timeline',
    config,
  });

  it('gives a timeline view its fields and skips the dates it plots', () => {
    const view = timeline({ timeline: { datePropertyId: 'dates' } });

    expect(viewWithDefaultFields(view, properties).config).toEqual({
      timeline: { datePropertyId: 'dates' },
      visiblePropertyIds: ['status', 'person', 'priority', 'progress', 'category', 'owner'],
    });
  });

  const barView = (config: Record<string, unknown>) => ({
    type: 'timeline',
    config,
  });

  it('leaves a table column off the bar beside it', () => {
    const view = barView({
      timeline: { datePropertyId: 'dates', tablePropertyIds: ['status', 'person'] },
    });

    expect(viewWithDefaultFields(view, properties).config.visiblePropertyIds).toEqual([
      'priority',
      'progress',
      'category',
      'owner',
      'team',
    ]);
  });

  it('drops a picked field that the table already lists', () => {
    const view = barView({
      timeline: { datePropertyId: 'dates', tablePropertyIds: ['status'] },
      visiblePropertyIds: ['status', 'priority'],
    });

    expect(viewWithDefaultFields(view, properties).config).toEqual({
      timeline: { datePropertyId: 'dates', tablePropertyIds: ['status'] },
      visiblePropertyIds: ['priority'],
    });
  });

  it('keeps a table column on the bar while the table is hidden', () => {
    const view = barView({
      timeline: {
        datePropertyId: 'dates',
        showTable: false,
        tablePropertyIds: ['status'],
      },
      visiblePropertyIds: ['status', 'priority'],
    });

    expect(viewWithDefaultFields(view, properties)).toBe(view);
  });

  it('leaves a board to its own field list, so cards start as bare titles', () => {
    const view = {
      type: 'kanban',
      config: {
        groupByPropertyId: 'status',
        visiblePropertyIds: ['priority'],
      } as Record<string, unknown>,
    };

    // the table's columns reach the board's cards only through
    // `config.kanban.propertyIds`, which the client picks
    expect(viewWithDefaultFields(view, properties)).toBe(view);
    expect(isCardViewType('kanban')).toBe(false);
  });

  it('keeps an explicit field list, including an empty one', () => {
    const picked = timeline({ visiblePropertyIds: ['status'] });
    expect(viewWithDefaultFields(picked, properties)).toBe(picked);

    const cleared = timeline({ visiblePropertyIds: [] });
    expect(viewWithDefaultFields(cleared, properties)).toBe(cleared);
  });

  it('leaves views without cards alone', () => {
    const table = { type: 'table', config: {} };

    expect(viewWithDefaultFields(table, properties)).toBe(table);
    expect(isCardViewType('table')).toBe(false);
    expect(isCardViewType('form')).toBe(false);
  });

  it('adds nothing when the base has no other properties', () => {
    const view = timeline({});

    expect(viewWithDefaultFields(view, [properties[0]])).toBe(view);
  });
});
