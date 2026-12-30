import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { ValidationPipe } from '@nestjs/common';
import { BaseController } from './base.controller';
import { BaseService } from './services/base.service';
import { BasePropertyService } from './services/base-property.service';
import { BaseViewService } from './services/base-view.service';
import { BaseRowService } from './services/base-row.service';
import { BaseCsvImportService } from './services/base-csv-import.service';
import { BasePasteService } from './services/base-paste.service';
import { BaseRelationService } from './services/base-relation.service';
import { BaseRelationQueryService } from './services/base-relation-query.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';

describe('BaseController (ValidationPipe & Kanban routes)', () => {
  let app: NestFastifyApplication;
  const baseService = {
    create: jest.fn(async (dto) => ({ id: '01950000-0000-7000-8000-000000000001', ...dto })),
    getInfo: jest.fn(async () => ({ id: '01950000-0000-7000-8000-000000000001', views: [], properties: [] })),
  };
  const propertyService = {
    create: jest.fn(async (dto) => ({ id: 'prp123456789', ...dto })),
    update: jest.fn(async (dto) => ({ property: dto, jobId: null })),
  };
  const viewService = {
    update: jest.fn(async (dto) => dto),
    create: jest.fn(async (dto) => dto),
  };
  const rowService = {
    list: jest.fn(async (dto) => ({ items: [], receivedFilter: dto.filter, meta: { nextCursor: null } })),
    listCalendar: jest.fn(async (dto) => ({ items: [], meta: { total: 0, truncated: false, timeZone: dto.timeZone ?? 'UTC' } })),
    create: jest.fn(async (dto) => ({ id: '01950000-0000-7000-8000-000000000010', ...dto })),
    update: jest.fn(async (dto) => ({ id: dto.rowId, ...dto })),
    reschedule: jest.fn(async (dto) => ({ rows: [{ rowId: dto.rowId, cells: dto.cells, before: {}, after: dto.cells }], moved: 0, loop: false, updatedAt: new Date().toISOString() })),
    undoReschedule: jest.fn(async (dto) => ({ rows: dto.rows.map((r: any) => ({ rowId: r.rowId, cells: r.before })), restored: dto.rows.length, skipped: 0, updatedAt: new Date().toISOString() })),
  };

  const relationService = {
    updateLinks: jest.fn(async (dto) => ({
      preview: { count: dto.add?.length ?? 0, rows: [] },
    })),
  };
  const relationQuery = {
    list: jest.fn(async () => ({ items: [], meta: { nextCursor: null } })),
    suggest: jest.fn(async () => ({ items: [], meta: { nextCursor: null } })),
    resolve: jest.fn(async () => ({ items: [] })),
    targets: jest.fn(async () => ({ items: [] })),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [BaseController],
      providers: [
        { provide: BaseService, useValue: baseService },
        { provide: BasePropertyService, useValue: propertyService },
        { provide: BaseViewService, useValue: viewService },
        { provide: BaseRowService, useValue: rowService },
        {
          provide: BaseCsvImportService,
          useValue: { enqueue: jest.fn(async () => ({ id: 'task-1' })) },
        },
        { provide: BaseRelationService, useValue: relationService },
        { provide: BaseRelationQueryService, useValue: relationQuery },
        {
          provide: BasePasteService,
          useValue: {
            paste: jest.fn(async () => ({ rows: [], properties: [] })),
            bulkUpdate: jest.fn(async () => ({ rows: [] })),
            duplicate: jest.fn(async () => ({ rows: [] })),
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: any) => {
          const req = ctx.switchToHttp().getRequest();
          req.user = {
            user: { id: 'u1', workspaceId: 'w1' },
            workspace: { id: 'w1' },
          };
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        stopAtFirstError: true,
        transform: true,
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('preserves template:"kanban" on /bases/create', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/bases/create',
      payload: {
        parentPageId: '01950000-0000-7000-8000-000000000099',
        template: 'kanban',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(baseService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        parentPageId: '01950000-0000-7000-8000-000000000099',
        template: 'kanban',
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('preserves filter and viewer context on /bases/rows', async () => {
    const filter = {
      op: 'and',
      children: [{ propertyId: 'prpstatus01', op: 'eq', value: 'opt123' }],
    };
    const res = await app.inject({
      method: 'POST',
      url: '/bases/rows',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        limit: 100,
        filter,
        timeZone: 'UTC',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().receivedFilter).toEqual(filter);
  });

  it('preserves cells, position, and requestId on /bases/rows/update (card drag-and-drop)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/bases/rows/update',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        rowId: '01950000-0000-7000-8000-000000000010',
        cells: { prpstatus01: 'opt456' },
        position: 'a1',
        requestId: 'req-1',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(rowService.update).toHaveBeenCalledWith(
      expect.objectContaining({
        cells: { prpstatus01: 'opt456' },
        position: 'a1',
        requestId: 'req-1',
      }),
      expect.anything(),
    );
  });

  it('accepts nanoid property ids on the relation routes', async () => {
    const linked = await app.inject({
      method: 'POST',
      url: '/bases/relations',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        rowId: '01950000-0000-7000-8000-000000000010',
        propertyId: 'prprelation1',
        limit: 20,
      },
    });
    expect(linked.statusCode).toBe(200);
    expect(relationQuery.list).toHaveBeenCalledWith(
      expect.objectContaining({ propertyId: 'prprelation1', limit: 20 }),
      expect.anything(),
    );

    const suggested = await app.inject({
      method: 'POST',
      url: '/bases/relations/suggest',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        propertyId: 'prprelation1',
        query: 'audit',
      },
    });
    expect(suggested.statusCode).toBe(200);
    expect(relationQuery.suggest).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'audit' }),
      expect.anything(),
    );
  });

  it('forwards link edits and row resolutions', async () => {
    const updated = await app.inject({
      method: 'POST',
      url: '/bases/relations/update',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        rowId: '01950000-0000-7000-8000-000000000010',
        propertyId: 'prprelation1',
        add: ['01950000-0000-7000-8000-000000000011'],
        remove: [],
        requestId: 'req-2',
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(relationService.updateLinks).toHaveBeenCalledWith(
      expect.objectContaining({
        add: ['01950000-0000-7000-8000-000000000011'],
        requestId: 'req-2',
      }),
      expect.anything(),
    );

    const resolved = await app.inject({
      method: 'POST',
      url: '/bases/relations/resolve',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        propertyId: 'prprelation1',
        rowIds: ['01950000-0000-7000-8000-000000000011'],
      },
    });
    expect(resolved.statusCode).toBe(200);
    expect(relationQuery.resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        rowIds: ['01950000-0000-7000-8000-000000000011'],
      }),
      expect.anything(),
    );
  });

  it('rejects a relation call whose row ids are not uuids', async () => {
    relationQuery.resolve.mockClear();
    const res = await app.inject({
      method: 'POST',
      url: '/bases/relations/resolve',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        propertyId: 'prprelation1',
        rowIds: ['not-a-uuid'],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(relationQuery.resolve).not.toHaveBeenCalled();
  });

  it('serves relation targets for the property picker', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/bases/relations/targets',
      payload: { query: 'road' },
    });
    expect(res.statusCode).toBe(200);
    expect(relationQuery.targets).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'road' }),
      expect.anything(),
    );
  });

  it('preserves config patch on /bases/views/update', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/bases/views/update',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        viewId: '01950000-0000-7000-8000-000000000020',
        config: { hiddenChoiceIds: ['opt1'], choiceOrder: ['opt2', 'opt1'] },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(viewService.update).toHaveBeenCalledWith(
      expect.objectContaining({
        config: { hiddenChoiceIds: ['opt1'], choiceOrder: ['opt2', 'opt1'] },
      }),
      expect.anything(),
    );
  });

  it('validates and forwards /bases/rows/calendar', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/bases/rows/calendar',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        propertyId: 'prpdate00001',
        from: '2026-11-30T00:00:00Z',
        to: '2027-01-04T23:59:59Z',
        timeZone: 'UTC',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(rowService.listCalendar).toHaveBeenCalledWith(
      expect.objectContaining({
        propertyId: 'prpdate00001',
        from: '2026-11-30T00:00:00Z',
        to: '2027-01-04T23:59:59Z',
        timeZone: 'UTC',
      }),
      expect.anything(),
    );
  });

  it('validates and forwards /bases/rows/reschedule and /bases/rows/reschedule/undo', async () => {
    const rescheduleRes = await app.inject({
      method: 'POST',
      url: '/bases/rows/reschedule',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        viewId: '01950000-0000-7000-8000-000000000020',
        rowId: '01950000-0000-7000-8000-000000000010',
        cells: { prpdate00001: { start: '2026-12-05' } },
        timeZone: 'UTC',
      },
    });
    expect(rescheduleRes.statusCode).toBe(200);
    expect(rowService.reschedule).toHaveBeenCalledWith(
      expect.objectContaining({
        viewId: '01950000-0000-7000-8000-000000000020',
        rowId: '01950000-0000-7000-8000-000000000010',
        timeZone: 'UTC',
      }),
      expect.anything(),
    );

    const undoRes = await app.inject({
      method: 'POST',
      url: '/bases/rows/reschedule/undo',
      payload: {
        pageId: '01950000-0000-7000-8000-000000000001',
        viewId: '01950000-0000-7000-8000-000000000020',
        rows: [
          {
            rowId: '01950000-0000-7000-8000-000000000010',
            before: { prpdate00001: { start: '2026-12-01' } },
            after: { prpdate00001: { start: '2026-12-05' } },
          },
        ],
      },
    });
    expect(undoRes.statusCode).toBe(200);
    expect(rowService.undoReschedule).toHaveBeenCalledWith(
      expect.objectContaining({
        viewId: '01950000-0000-7000-8000-000000000020',
      }),
      expect.anything(),
    );
  });
});
