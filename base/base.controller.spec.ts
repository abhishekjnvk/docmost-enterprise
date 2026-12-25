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
