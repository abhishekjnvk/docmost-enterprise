import { BadRequestException } from '@nestjs/common';
import { BaseViewService } from './base-view.service';

describe('BaseViewService', () => {
  it('auto-assigns groupByPropertyId when creating a Kanban view without config', async () => {
    const baseService = {
      getAuthorizedBasePage: jest.fn().mockResolvedValue({
        page: { id: 'p1', workspaceId: 'w1' },
      }),
    } as any;
    const baseRealtime = { emitToBase: jest.fn() } as any;

    const insertedView = {
      id: 'v1',
      pageId: 'p1',
      name: 'Kanban',
      type: 'kanban',
      position: 'a1',
      config: { groupByPropertyId: 'prpstatus01' },
      workspaceId: 'w1',
      creatorId: 'u1',
      createdAt: new Date('2026-12-11T00:00:00.000Z'),
      updatedAt: new Date('2026-12-11T00:00:00.000Z'),
    };

    const insertReturning = {
      executeTakeFirstOrThrow: jest.fn().mockResolvedValue(insertedView),
    };
    const insertValues = { returningAll: jest.fn(() => insertReturning) };
    const insertInto = jest.fn(() => ({ values: jest.fn(() => insertValues) }));

    // Card views fall back to these properties when their config lists none.
    const fieldProperties = [
      { id: 'prptitle', type: 'text', isPrimary: true },
      { id: 'prpstatus01', type: 'status', isPrimary: false },
      { id: 'prpperson01', type: 'person', isPrimary: false },
    ];

    const selectCalls: string[] = [];
    const db = {
      selectFrom: jest.fn((table: string) => {
        selectCalls.push(table);
        if (table === 'baseProperties') {
          return {
            select: () => ({
              where: () => ({
                where: () => ({
                  orderBy: () => ({
                    execute: jest.fn().mockResolvedValue(fieldProperties),
                  }),
                  where: () => ({
                    orderBy: () => ({
                      limit: () => ({
                        executeTakeFirst: jest
                          .fn()
                          .mockResolvedValue({ id: 'prpstatus01' }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'baseViews') {
          return {
            select: () => ({
              where: () => ({
                orderBy: () => ({
                  limit: () => ({
                    executeTakeFirst: jest.fn().mockResolvedValue({ position: 'a0' }),
                  }),
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            where: () => ({
              where: () => ({
                where: () => ({
                  orderBy: () => ({
                    limit: () => ({
                      executeTakeFirst: jest
                        .fn()
                        .mockResolvedValue({ id: 'prpstatus01' }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }),
      insertInto,
    } as any;

    const service = new BaseViewService(db, baseService, baseRealtime);
    const result = await service.create(
      { pageId: 'p1', name: 'Kanban', type: 'kanban' },
      { id: 'u1' } as any,
    );

    expect(selectCalls).toEqual([
      'baseViews',
      'baseProperties',
      'baseProperties',
    ]);
    expect(result.type).toBe('kanban');
    // The stored config keeps only what the caller set; the fields are resolved
    // on the way out so later property additions show up too.
    // The grouped property is left off: the column heading already names it.
    expect(result.config).toEqual({
      groupByPropertyId: 'prpstatus01',
      visiblePropertyIds: ['prpperson01'],
    });
    expect(baseRealtime.emitToBase).toHaveBeenCalledWith('p1', {
      operation: 'base:view:created',
      pageId: 'p1',
      view: result,
    });
  });

  it('patches and removes null keys from Kanban view config on update', async () => {
    const baseService = {
      getAuthorizedBasePage: jest.fn().mockResolvedValue({
        page: { id: 'p1', workspaceId: 'w1' },
      }),
    } as any;
    const baseRealtime = { emitToBase: jest.fn() } as any;

    const currentView = {
      id: 'v1',
      pageId: 'p1',
      name: 'Kanban',
      type: 'kanban',
      position: 'a0',
      config: {
        groupByPropertyId: 'prp1',
        hiddenChoiceIds: ['opt1'],
        choiceOrder: ['opt1', 'opt2'],
      },
      workspaceId: 'w1',
      creatorId: 'u1',
      createdAt: new Date('2026-12-11T00:00:00.000Z'),
      updatedAt: new Date('2026-12-11T00:00:00.000Z'),
    };

    let capturedSet: any = null;
    const extractJson = (rawBuilder: any) =>
      JSON.parse(rawBuilder.toOperationNode().parameters[0].value);

    const fieldProperties = [
      { id: 'prptitle', type: 'text', isPrimary: true },
      { id: 'prpperson', type: 'person', isPrimary: false },
    ];

    const db = {
      selectFrom: jest.fn((table: string) => {
        if (table === 'baseProperties') {
          return {
            select: () => ({
              where: () => ({
                where: () => ({
                  orderBy: () => ({
                    execute: jest.fn().mockResolvedValue(fieldProperties),
                  }),
                }),
              }),
            }),
          };
        }
        return {
          selectAll: () => ({
            where: () => ({
              where: () => ({
                executeTakeFirst: jest.fn().mockResolvedValue(currentView),
              }),
            }),
          }),
        };
      }),
      updateTable: jest.fn(() => ({
        set: (updates: any) => {
          capturedSet = updates;
          return {
            where: () => ({
              where: () => ({
                returningAll: () => ({
                  executeTakeFirstOrThrow: jest.fn().mockResolvedValue({
                    ...currentView,
                    config: extractJson(updates.config),
                  }),
                }),
              }),
            }),
          };
        },
      })),
    } as any;

    const service = new BaseViewService(db, baseService, baseRealtime);
    const updated = await service.update(
      {
        pageId: 'p1',
        viewId: 'v1',
        config: { groupByPropertyId: null, hiddenChoiceIds: ['opt2'] },
      },
      { id: 'u1' } as any,
    );

    expect(extractJson(capturedSet.config)).toEqual({
      hiddenChoiceIds: ['opt2'],
      choiceOrder: ['opt1', 'opt2'],
    });
    expect(updated.config).toEqual({
      hiddenChoiceIds: ['opt2'],
      choiceOrder: ['opt1', 'opt2'],
      visiblePropertyIds: ['prpperson'],
    });
    expect(baseRealtime.emitToBase).toHaveBeenCalledWith('p1', {
      operation: 'base:view:updated',
      pageId: 'p1',
      view: updated,
    });
  });

  it('prevents deleting the last remaining view', async () => {
    const baseService = {
      getAuthorizedBasePage: jest.fn().mockResolvedValue({
        page: { id: 'p1', workspaceId: 'w1' },
      }),
    } as any;
    const db = {
      selectFrom: jest.fn(() => ({
        select: () => ({
          where: () => ({
            execute: jest.fn().mockResolvedValue([{ id: 'v1' }]),
          }),
        }),
      })),
    } as any;

    const service = new BaseViewService(db, baseService, { emitToBase: jest.fn() } as any);
    await expect(
      service.delete({ pageId: 'p1', viewId: 'v1' }, { id: 'u1' } as any),
    ).rejects.toThrow(BadRequestException);
  });
});
