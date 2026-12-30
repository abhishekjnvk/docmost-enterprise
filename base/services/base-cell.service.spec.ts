import { BadRequestException } from '@nestjs/common';
import { BaseCellService } from './base-cell.service';

describe('BaseCellService', () => {
  const service = new BaseCellService();

  const personId = '0b4c1f3e-2f7a-4a5f-9f2b-8a0c3d5e6f70';
  const otherPersonId = '1c5d2a4f-3a8b-4b6c-8a3c-9b1d4e6f7a81';
  const pageId = '2d6e3b5a-4b9c-4c7d-9b4d-ac2e5f7a8b92';

  const person = (name = 'Person', allowMultiple?: boolean) => ({
    id: 'prpperson1',
    name,
    type: 'person',
    typeOptions: { allowMultiple },
  });
  const page = { id: 'prppage1', name: 'Page', type: 'page', typeOptions: {} };

  it('accepts a bare id for a single-value person cell', () => {
    // The grid, the row detail and public forms all send a bare id when the
    // property is not multi-value.
    const cells = service.sanitize([person()] as any, {
      prpperson1: personId,
    });

    expect(cells).toEqual({ prpperson1: [personId] });
  });

  it('accepts a bare id for a page cell', () => {
    const cells = service.sanitize([page] as any, { prppage1: pageId });

    expect(cells).toEqual({ prppage1: [pageId] });
  });

  it('keeps a multi-value person list unique and capped', () => {
    const ids = Array.from(
      { length: 120 },
      (_, index) => `0b4c1f3e-2f7a-4a5f-9f2b-8${String(index).padStart(11, '0')}`,
    );

    const cells = service.sanitize([person('Person', true)] as any, {
      prpperson1: [...ids, ids[0]],
    });

    const stored = (cells as Record<string, string[]>).prpperson1;
    expect(stored).toHaveLength(100);
    expect(new Set(stored).size).toBe(stored.length);
  });

  it('drops values that are not ids', () => {
    const cells = service.sanitize([person('Person', true)] as any, {
      prpperson1: [personId, 'not-a-uuid', 42, null, otherPersonId],
    });

    expect(cells).toEqual({ prpperson1: [personId, otherPersonId] });
  });

  it('still rejects a bare id for a multi-value list property', () => {
    const multiSelect = {
      id: 'prpmulti1',
      name: 'Tags',
      type: 'multiSelect',
      typeOptions: { choices: [{ id: personId }] },
    };

    expect(() =>
      service.sanitize([multiSelect] as any, { prpmulti1: personId }),
    ).toThrow(BadRequestException);
  });

  it('rejects values that are neither an id nor a list', () => {
    expect(() =>
      service.sanitize([person()] as any, { prpperson1: 42 }),
    ).toThrow('Person expects a list');
  });

  it('clears a cell when the value is null', () => {
    const cells = service.sanitize([person()] as any, { prpperson1: null });

    expect(cells).toEqual({ prpperson1: null });
  });
});
