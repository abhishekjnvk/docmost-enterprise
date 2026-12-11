import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { TemplateController } from './template.controller';
import { TemplateService } from './template.service';

describe('TemplateController & TemplateService', () => {
  it('blocks member template creation when allowMemberTemplates is false, and allows when true', async () => {
    const templateRepo: any = {
      insertTemplate: jest.fn(async () => ({ id: 't1' })),
      findById: jest.fn(async () => ({
        id: 't1',
        title: 'Sprint Note',
        spaceId: 'sp1',
        workspaceId: 'w1',
        creatorId: 'u-member',
      })),
    };
    const svc = new TemplateService(
      templateRepo,
      { findById: jest.fn(async () => ({ id: 'sp1', workspaceId: 'w1' })) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {
        createForUser: jest.fn(async () => ({
          can: (action: string, subject: string) =>
            action !== 'manage' && subject !== 'settings',
          cannot: () => false,
        })),
      } as any,
      { createForUser: jest.fn(() => ({ can: () => false })) } as any,
    );

    const member = { id: 'u-member' } as any;
    const spaceId = '01950000-0000-7000-8000-000000000011';

    await expect(
      svc.create(
        { title: 'Sprint Note', spaceId },
        member,
        { id: 'w1', settings: { templates: { allowMemberTemplates: false } } } as any,
      ),
    ).rejects.toThrow(ForbiddenException);

    const created = await svc.create(
      { title: 'Sprint Note', spaceId },
      member,
      { id: 'w1', settings: { templates: { allowMemberTemplates: true } } } as any,
    );
    expect(created.permissions.canEdit).toBe(true);
  });

  describe('TemplateController routes', () => {
    let app: NestFastifyApplication;
    const service = {
      list: jest.fn(async () => ({ items: [], meta: {} })),
      getById: jest.fn(async (id) => ({ id, title: 'T1' })),
      create: jest.fn(async (dto) => ({ id: '01950000-0000-7000-8000-000000000001', ...dto })),
      update: jest.fn(async (dto) => ({ id: dto.templateId, ...dto })),
      delete: jest.fn(async () => undefined),
      applyTemplate: jest.fn(async (dto) => ({ id: dto.templateId })),
      useTemplate: jest.fn(async () => ({ id: 'p1', slugId: 'p1slug', title: 'T1' })),
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [TemplateController],
        providers: [{ provide: TemplateService, useValue: service }],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: any) => {
            const req = ctx.switchToHttp().getRequest();
            req.user = { user: { id: 'u1' }, workspace: { id: 'w1' } };
            return true;
          },
        })
        .compile();

      app = moduleRef.createNestApplication<NestFastifyApplication>(
        new FastifyAdapter(),
      );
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

    it('handles all /templates* endpoints', async () => {
      const templateId = '01950000-0000-7000-8000-000000000001';
      const spaceId = '01950000-0000-7000-8000-000000000002';

      expect((await app.inject({ method: 'POST', url: '/templates', payload: {} })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/templates/info', payload: { templateId } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/templates/create', payload: { title: 'Retro', spaceId } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/templates/update', payload: { templateId, title: 'Retro v2' } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/templates/apply', payload: { templateId, pageId: 'slug1', variableValues: { team: 'Core' } } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/templates/use', payload: { templateId, spaceId, variableValues: { team: 'Core' } } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/templates/delete', payload: { templateId } })).statusCode).toBe(200);
    });
  });
});
