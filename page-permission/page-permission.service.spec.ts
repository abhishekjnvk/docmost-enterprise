import {
  BadRequestException,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PagePermissionRole } from '../../common/helpers/types/permission';
import { PagePermissionController } from './page-permission.controller';
import { PagePermissionService } from './page-permission.service';

describe('PagePermissionController & PagePermissionService', () => {
  const prevFlag = process.env.LOCAL_PAGE_PERMISSIONS_ENABLED;

  beforeEach(() => {
    process.env.LOCAL_PAGE_PERMISSIONS_ENABLED = 'true';
  });

  afterEach(() => {
    if (prevFlag === undefined) {
      delete process.env.LOCAL_PAGE_PERMISSIONS_ENABLED;
    } else {
      process.env.LOCAL_PAGE_PERMISSIONS_ENABLED = prevFlag;
    }
  });

  it('prevents removing or demoting the last writer on a restricted page', async () => {
    const dbMock: any = {
      selectFrom: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn(async () => [
          { id: 'pp-1', userId: 'u1', groupId: null, role: 'writer' },
        ]),
      })),
    };

    const pageRepo: any = {
      findById: jest.fn(async () => ({
        id: 'p1',
        spaceId: 'sp1',
        workspaceId: 'w1',
        deletedAt: null,
      })),
    };

    const pagePermissionRepo: any = {
      getUserPageAccessLevel: jest.fn(async () => ({
        hasDirectRestriction: true,
        hasInheritedRestriction: false,
        hasAnyRestriction: true,
        canAccess: true,
        canEdit: true,
      })),
      findPageAccessByPageId: jest.fn(async () => ({
        id: 'pa-1',
        pageId: 'p1',
      })),
      countWritersByPageAccessId: jest.fn(async () => 1),
      findPagePermissionByUserId: jest.fn(async () => ({
        id: 'pp-1',
        userId: 'u1',
        role: 'writer',
      })),
    };

    const service = new PagePermissionService(
      dbMock,
      pageRepo,
      pagePermissionRepo,
      {} as any,
      {
        createForUser: jest.fn(async () => ({
          cannot: () => false,
          can: () => true,
        })),
      } as any,
      { hasFeature: jest.fn(() => false) } as any,
      { del: jest.fn(async () => undefined) } as any,
    );

    const user = { id: 'u1' } as any;
    const workspace = { id: 'w1' } as any;

    await expect(
      service.removePermission({ pageId: 'p1', userIds: ['u1'] }, user, workspace),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.updatePermissionRole(
        { pageId: 'p1', userId: 'u1', role: PagePermissionRole.READER },
        user,
        workspace,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('resolves inheritedFrom from nearest restricted ancestor without self-match', async () => {
    const pageRepo: any = {
      findById: jest.fn(async (id: string) => {
        if (id === 'child') {
          return {
            id: 'child',
            slugId: 'child-slug',
            title: 'Child',
            parentPageId: 'parent',
            spaceId: 'sp1',
            workspaceId: 'w1',
            deletedAt: null,
          };
        }
        return {
          id: 'parent',
          slugId: 'parent-slug',
          title: 'Secret Parent',
          parentPageId: null,
          spaceId: 'sp1',
          workspaceId: 'w1',
          deletedAt: null,
        };
      }),
    };

    const pagePermissionRepo: any = {
      getUserPageAccessLevel: jest.fn(async () => ({
        hasDirectRestriction: true,
        hasInheritedRestriction: true,
        hasAnyRestriction: true,
        canAccess: true,
        canEdit: false,
      })),
      findPageAccessByPageId: jest.fn(async () => ({ id: 'pa-child' })),
      findRestrictedAncestor: jest.fn(async () => ({
        pageAccessId: 'pa-parent',
        pageId: 'parent',
        accessLevel: 'restricted',
        depth: 0,
      })),
    };

    const service = new PagePermissionService(
      {} as any,
      pageRepo,
      pagePermissionRepo,
      {} as any,
      {
        createForUser: jest.fn(async () => ({
          cannot: () => false,
          can: () => false,
        })),
      } as any,
      { hasFeature: jest.fn(() => false) } as any,
      { del: jest.fn(async () => undefined) } as any,
    );

    const info = await service.getRestrictionInfo(
      'child',
      { id: 'u-reader' } as any,
      { id: 'w1' } as any,
    );

    expect(pagePermissionRepo.findRestrictedAncestor).toHaveBeenCalledWith(
      'parent',
    );
    expect(info).toEqual({
      restrictionId: 'pa-child',
      hasDirectRestriction: true,
      hasInheritedRestriction: true,
      inheritedFrom: {
        id: 'parent',
        slugId: 'parent-slug',
        title: 'Secret Parent',
      },
      userAccess: {
        canView: true,
        canEdit: false,
        canManage: false,
      },
    });
  });

  it('rejects callers when feature flag is off and license lacks page:permissions', async () => {
    delete process.env.LOCAL_PAGE_PERMISSIONS_ENABLED;
    const service = new PagePermissionService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { hasFeature: jest.fn(() => false) } as any,
      {} as any,
    );

    await expect(
      service.restrictPage('p1', { id: 'u1' } as any, { id: 'w1' } as any),
    ).rejects.toThrow(ForbiddenException);
  });

  describe('PagePermissionController HTTP validation', () => {
    let app: NestFastifyApplication;
    const serviceMock = {
      restrictPage: jest.fn(async () => ({ restrictionId: 'pa-1' })),
      addPermission: jest.fn(async () => ({ success: true })),
      removePermission: jest.fn(async () => ({ success: true })),
      updatePermissionRole: jest.fn(async () => ({ success: true })),
      removeRestriction: jest.fn(async () => ({ success: true })),
      getPermissions: jest.fn(async () => ({ items: [], meta: {} })),
      getRestrictionInfo: jest.fn(async () => ({
        hasDirectRestriction: true,
        hasInheritedRestriction: false,
        userAccess: { canView: true, canEdit: true, canManage: true },
      })),
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [PagePermissionController],
        providers: [{ provide: PagePermissionService, useValue: serviceMock }],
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
        new ValidationPipe({ whitelist: true, transform: true }),
      );
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
    });

    afterAll(async () => {
      await app.close();
    });

    it('routes all 7 page permission endpoints with validated DTOs', async () => {
      const pageId = '01950000-0000-7000-8000-000000000001';
      const userId = '01950000-0000-7000-8000-000000000002';

      const restrictRes = await app.inject({
        method: 'POST',
        url: '/pages/restrict',
        payload: { pageId },
      });
      expect(restrictRes.statusCode).toBe(200);
      expect(serviceMock.restrictPage).toHaveBeenCalledWith(
        pageId,
        { id: 'u1' },
        { id: 'w1' },
      );

      const addRes = await app.inject({
        method: 'POST',
        url: '/pages/add-permission',
        payload: { pageId, role: 'reader', userIds: [userId] },
      });
      expect(addRes.statusCode).toBe(200);
      expect(serviceMock.addPermission).toHaveBeenCalled();

      const infoRes = await app.inject({
        method: 'POST',
        url: '/pages/permission-info',
        payload: { pageId },
      });
      expect(infoRes.statusCode).toBe(200);
      expect(infoRes.json()).toMatchObject({
        hasDirectRestriction: true,
        userAccess: { canManage: true },
      });

      const updateRes = await app.inject({
        method: 'POST',
        url: '/pages/update-permission',
        payload: { pageId, userId, role: 'writer' },
      });
      expect(updateRes.statusCode).toBe(200);
      expect(serviceMock.updatePermissionRole).toHaveBeenCalled();

      const listRes = await app.inject({
        method: 'POST',
        url: '/pages/permissions',
        payload: { pageId, limit: 20 },
      });
      expect(listRes.statusCode).toBe(200);
      expect(serviceMock.getPermissions).toHaveBeenCalled();

      const removePermRes = await app.inject({
        method: 'POST',
        url: '/pages/remove-permission',
        payload: { pageId, userIds: [userId] },
      });
      expect(removePermRes.statusCode).toBe(200);
      expect(serviceMock.removePermission).toHaveBeenCalled();

      const unrestrictRes = await app.inject({
        method: 'POST',
        url: '/pages/remove-restriction',
        payload: { pageId },
      });
      expect(unrestrictRes.statusCode).toBe(200);
      expect(serviceMock.removeRestriction).toHaveBeenCalledWith(
        pageId,
        { id: 'u1' },
        { id: 'w1' },
      );
    });
  });
});
