import { ConflictException, ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AnnouncementController } from './announcement.controller';
import { AnnouncementService } from './announcement.service';

describe('AnnouncementController & AnnouncementService', () => {
  describe('AnnouncementController routes & validation', () => {
    let app: NestFastifyApplication;
    const service = {
      list: jest.fn(async () => ({ items: [], meta: { hasNextPage: false } })),
      getVisible: jest.fn(async () => ({ now: '2026-12-11T00:00:00Z', items: [] })),
      getPublicVisible: jest.fn(async () => ({ now: '2026-12-11T00:00:00Z', items: [] })),
      create: jest.fn(async (dto) => ({ id: '01950000-0000-7000-8000-000000000001', ...dto })),
      update: jest.fn(async (dto) => ({ id: dto.announcementId, ...dto })),
      archive: jest.fn(async (dto) => ({ id: dto.announcementId, status: 'archived' })),
      unarchive: jest.fn(async (dto) => ({ id: dto.announcementId, status: 'active' })),
      delete: jest.fn(async () => undefined),
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [AnnouncementController],
        providers: [{ provide: AnnouncementService, useValue: service }],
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

    it('serves list, visible, public, create, update, archive, unarchive, and delete routes', async () => {
      const id = '01950000-0000-7000-8000-000000000001';
      const content = {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Maintenance' }] }],
      };

      expect((await app.inject({ method: 'POST', url: '/announcements', payload: { status: 'active' } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/announcements/visible' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/announcements/public' })).statusCode).toBe(200);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/announcements/create',
            payload: {
              title: 'Notice',
              type: 'info',
              color: 'blue',
              content,
              isDismissible: true,
              audience: 'everyone',
            },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/announcements/update',
            payload: {
              announcementId: id,
              title: 'Updated Notice',
              type: 'warning',
              color: 'yellow',
              content,
              isDismissible: false,
              audience: 'members',
            },
          })
        ).statusCode,
      ).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/announcements/archive', payload: { announcementId: id } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/announcements/unarchive', payload: { announcementId: id } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/announcements/delete', payload: { announcementId: id } })).statusCode).toBe(200);
    });
  });

  describe('AnnouncementService conflict handling', () => {
    it('throws ConflictException with replaces/replacedBy when overlapping announcement exists without replace=true', async () => {
      const chain: any = {
        select: () => chain,
        where: () => chain,
        $if: () => chain,
        execute: async () => [
          {
            id: 'a1',
            title: 'Existing',
            startsAt: new Date(Date.now() - 60_000),
            endsAt: null,
          },
        ],
      };
      const svc = new AnnouncementService(
        { selectFrom: () => chain } as any,
        { createForUser: () => ({ cannot: () => false }) } as any,
        { logWithContext: async () => undefined } as any,
      );

      await expect(
        svc.create(
          {
            title: 'New',
            type: 'info',
            color: 'blue',
            content: {
              type: 'doc',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
            },
            isDismissible: true,
            audience: 'members',
          },
          { id: 'u1' } as any,
          { id: 'w1' } as any,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });
});
