import { BadRequestException } from '@nestjs/common';
import {
  diffPropertySnapshots,
  PagePropertiesService,
} from './page-properties.service';
import type { PropertySnapshot } from './page-properties.types';

function snapshot(overrides: Partial<PropertySnapshot> = {}): PropertySnapshot {
  return {
    id: 'p1',
    name: 'Owner',
    type: 'text',
    typeOptions: {},
    value: null,
    position: 'a0',
    ...overrides,
  };
}

/** The helpers under test do not touch the database. */
function makeService() {
  return new PagePropertiesService({} as any, {} as any, {} as any);
}

describe('diffPropertySnapshots', () => {
  it('reports nothing when the page is unchanged', () => {
    expect(diffPropertySnapshots([snapshot()], [snapshot()])).toEqual([]);
  });

  it('reports a value edit without flagging the settings', () => {
    const changes = diffPropertySnapshots(
      [snapshot({ value: 'Alice' })],
      [snapshot({ value: 'Bob' })],
    );

    expect(changes).toEqual([
      {
        before: snapshot({ value: 'Alice' }),
        after: snapshot({ value: 'Bob' }),
        settingsChanged: false,
      },
    ]);
  });

  it('flags renames, type changes and option changes as settings changes', () => {
    const renamed = diffPropertySnapshots(
      [snapshot()],
      [snapshot({ name: 'Reviewer' })],
    );
    expect(renamed[0].settingsChanged).toBe(true);

    const retyped = diffPropertySnapshots(
      [snapshot()],
      [snapshot({ type: 'number' })],
    );
    expect(retyped[0].settingsChanged).toBe(true);

    const reoptioned = diffPropertySnapshots(
      [snapshot({ type: 'select', typeOptions: { choices: [] } })],
      [snapshot({ type: 'select', typeOptions: { choices: [{ id: 'a' }] } })],
    );
    expect(reoptioned[0].settingsChanged).toBe(true);
  });

  it('reports added and removed properties', () => {
    const added = diffPropertySnapshots([], [snapshot({ id: 'new' })]);
    expect(added).toEqual([
      { before: null, after: snapshot({ id: 'new' }), settingsChanged: false },
    ]);

    const removed = diffPropertySnapshots([snapshot({ id: 'old' })], []);
    expect(removed).toEqual([
      { before: snapshot({ id: 'old' }), after: null, settingsChanged: false },
    ]);
  });

  it('reports the 1-based slots a property moved between', () => {
    const before = [
      snapshot({ id: 'a', position: 'a0' }),
      snapshot({ id: 'b', position: 'a1' }),
      snapshot({ id: 'c', position: 'a2' }),
    ];
    const after = [
      snapshot({ id: 'c', position: 'a0' }),
      snapshot({ id: 'a', position: 'a1' }),
      snapshot({ id: 'b', position: 'a2' }),
    ];

    const moved = diffPropertySnapshots(before, after).filter(
      (change) => change.moved,
    );

    expect(moved.map((change) => [change.after?.id, change.moved])).toEqual([
      ['c', { from: 3, to: 1 }],
      ['a', { from: 1, to: 2 }],
      ['b', { from: 2, to: 3 }],
    ]);
    expect(moved.every((change) => change.settingsChanged === false)).toBe(
      true,
    );
  });

  it('treats a missing snapshot as empty', () => {
    expect(diffPropertySnapshots(undefined, undefined)).toEqual([]);
  });
});

describe('value handling', () => {
  const service = makeService() as any;

  it('rejects values a column cannot hold', async () => {
    await expect(
      service.coerceValue('number', {}, 'not a number', 'ws'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.coerceValue('checkbox', {}, 'yes', 'ws'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.coerceValue('text', {}, { nested: true }, 'ws'),
    ).rejects.toThrow(BadRequestException);
  });

  it('caps text at the length the client enforces', async () => {
    await expect(
      service.coerceValue(
        'url',
        {},
        `https://example.com/${'a'.repeat(2048)}`,
        'ws',
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(service.coerceValue('text', {}, 'short', 'ws')).resolves.toBe(
      'short',
    );
  });

  it('keeps date cells to start and end', async () => {
    await expect(
      service.coerceValue('date', {}, { start: '2026-12-04', extra: 1 }, 'ws'),
    ).resolves.toEqual({ start: '2026-12-04' });
    await expect(
      service.coerceValue('date', {}, { end: '2026-12-04' }, 'ws'),
    ).rejects.toThrow(BadRequestException);
  });

  it('only accepts choices the property knows', async () => {
    const options = { choices: [{ id: 'opt-a' }, { id: 'opt-b' }] };
    await expect(
      service.coerceValue('select', options, 'opt-a', 'ws'),
    ).resolves.toBe('opt-a');
    await expect(
      service.coerceValue('select', options, 'opt-missing', 'ws'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.coerceValue('multiSelect', options, ['opt-a', 'opt-a'], 'ws'),
    ).resolves.toEqual(['opt-a']);
  });

  it('applies selection deltas and empties to null', () => {
    const row = { type: 'multiSelect', value: ['opt-a'] };
    expect(service.applySelection(row, { 'opt-b': true })).toEqual([
      'opt-a',
      'opt-b',
    ]);
    expect(service.applySelection(row, { 'opt-a': false })).toBeNull();
  });

  it('converts values between compatible types', () => {
    expect(service.convertValue('select', 'multiSelect', {}, 'opt-a')).toEqual([
      'opt-a',
    ]);
    expect(
      service.convertValue('multiSelect', 'select', {}, ['opt-a', 'opt-b']),
    ).toBe('opt-a');
    expect(service.convertValue('text', 'longText', {}, 'kept')).toBe('kept');
    // shapes that cannot carry over are dropped, not guessed at
    expect(service.convertValue('number', 'text', {}, 42)).toBeNull();
    expect(
      service.convertValue('person', 'person', { allowMultiple: true }, 'u1'),
    ).toEqual(['u1']);
  });
});

describe('type options', () => {
  const service = makeService() as any;

  it('completes choices and their order', () => {
    const options = service.normalizeTypeOptions('select', {
      choices: [
        { id: 'opt-a', name: ' First ', color: 'red' },
        { id: 'opt-b', name: 'Second' },
        { name: 'no id' },
      ],
      choiceOrder: ['opt-b', 'opt-unknown'],
    });

    expect(options.choices).toEqual([
      { id: 'opt-a', name: 'First', color: 'red' },
      { id: 'opt-b', name: 'Second', color: 'gray' },
    ]);
    expect(options.choiceOrder).toEqual(['opt-b', 'opt-a']);
  });

  it('drops a default value that no longer names a choice', () => {
    const options = service.normalizeTypeOptions('status', {
      choices: [{ id: 'opt-a', name: 'Todo' }],
      defaultValue: 'opt-gone',
    });

    expect(options.defaultValue).toBeUndefined();
  });

  it('removes an option the client cleared with null', () => {
    const patched = service.patchTypeOptions(
      { unit: 'kg', precision: 2, keep: true },
      { unit: null, precision: 1 },
    );

    expect(patched).toEqual({ precision: 1, keep: true });
  });

  it('leaves non choice options as sent', () => {
    expect(
      service.normalizeTypeOptions('number', { separators: 'local' }),
    ).toEqual({
      separators: 'local',
    });
  });
});
