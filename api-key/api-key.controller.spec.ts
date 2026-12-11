import {
  ForbiddenException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { JwtType } from '../../core/auth/dto/jwt-payload';
import { ApiKeyController } from './api-key.controller';
import { ApiKeyService } from './api-key.service';

describe('ApiKeyController & ApiKeyService', () => {
  describe('ApiKeyController (ValidationPipe & routes)', () => {
    let app: NestFastifyApplication;
    const apiKeyService = {
      list: jest.fn(async (dto) => ({
        items: [],
        meta: {
          hasNextPage: false,
          hasPrevPage: false,
          limit: dto.limit ?? 20,
        },
      })),
      create: jest.fn(async (dto) => ({
        id: '01950000-0000-7000-8000-000000000010',
        name: dto.name,
        token: 'jwt-token',
        scopes: dto.scopes ?? ['read', 'write'],
      })),
      update: jest.fn(async (dto) => ({
        id: dto.apiKeyId,
        name: dto.name,
      })),
      revoke: jest.fn(async () => undefined),
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [ApiKeyController],
        providers: [{ provide: ApiKeyService, useValue: apiKeyService }],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: any) => {
            const req = ctx.switchToHttp().getRequest();
            req.user = {
              user: { id: 'u1', workspaceId: 'w1' },
              workspace: { id: 'w1' },
              authType: JwtType.ACCESS,
            };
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

    it('POST /api-keys lists keys', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api-keys',
        payload: { adminView: true, limit: 10 },
      });
      expect(res.statusCode).toBe(200);
      expect(apiKeyService.list).toHaveBeenCalledWith(
        expect.objectContaining({ adminView: true, limit: 10 }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('POST /api-keys/create validates scopes and returns token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api-keys/create',
        payload: { name: 'CI token', scopes: ['read'] },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.payload)).toEqual(
        expect.objectContaining({ name: 'CI token', token: 'jwt-token' }),
      );
    });

    it('POST /api-keys/create rejects invalid scopes', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api-keys/create',
        payload: { name: 'Bad token', scopes: ['admin'] },
      });
      expect(res.statusCode).toBe(400);
    });

    it('POST /api-keys/update and /api-keys/revoke enforce UUID apiKeyId', async () => {
      const bad = await app.inject({
        method: 'POST',
        url: '/api-keys/revoke',
        payload: { apiKeyId: 'not-a-uuid' },
      });
      expect(bad.statusCode).toBe(400);

      const goodId = '01950000-0000-7000-8000-000000000010';
      const okUpdate = await app.inject({
        method: 'POST',
        url: '/api-keys/update',
        payload: { apiKeyId: goodId, name: 'Renamed' },
      });
      expect(okUpdate.statusCode).toBe(200);

      const okRevoke = await app.inject({
        method: 'POST',
        url: '/api-keys/revoke',
        payload: { apiKeyId: goodId },
      });
      expect(okRevoke.statusCode).toBe(200);
    });
  });

  describe('ApiKeyService logic', () => {
    function buildService(overrides?: {
      apiKeyRow?: any;
      workspace?: any;
      user?: any;
      canManageApi?: boolean;
    }) {
      const executeTakeFirst = jest.fn(async () => overrides?.apiKeyRow);
      const executeTakeFirstOrThrow = jest.fn(async () => ({
        id: 'key-1',
        name: 'CI',
        creatorId: 'user-1',
        workspaceId: 'ws-1',
        expiresAt: new Date(Date.now() + 86400_000),
        createdAt: new Date(),
      }));
      const execute = jest.fn(async () => []);

      const chain: any = {
        select: () => chain,
        selectAll: () => chain,
        where: () => chain,
        set: () => chain,
        values: () => chain,
        returningAll: () => chain,
        executeTakeFirst,
        executeTakeFirstOrThrow,
        execute,
      };

      const db: any = {
        selectFrom: () => chain,
        insertInto: () => chain,
        updateTable: () => chain,
      };
      const tokenService: any = {
        generateApiToken: jest.fn(async () => 'signed-api-jwt'),
      };
      const workspaceRepo: any = {
        findById: jest.fn(async () => overrides?.workspace ?? { id: 'ws-1' }),
      };
      const userRepo: any = {
        findById: jest.fn(
          async () =>
            overrides?.user ?? {
              id: 'user-1',
              name: 'Alice',
              email: 'alice@example.com',
              avatarUrl: null,
              deletedAt: null,
              deactivatedAt: null,
            },
        ),
      };
      const workspaceAbility: any = {
        createForUser: jest.fn(() => ({
          cannot: () => !(overrides?.canManageApi ?? true),
        })),
      };

      const service = new ApiKeyService(
        db,
        tokenService,
        workspaceRepo,
        userRepo,
        workspaceAbility,
      );

      return { service, tokenService };
    }

    it('validates active API keys and parses scopes', async () => {
      const { service } = buildService({
        apiKeyRow: {
          id: 'key-1',
          creatorId: 'user-1',
          workspaceId: 'ws-1',
          scopes: ['read'],
          expiresAt: new Date(Date.now() + 60_000),
          lastUsedAt: new Date(),
          deletedAt: null,
        },
      });

      const res = await service.validateApiKey({
        sub: 'user-1',
        workspaceId: 'ws-1',
        apiKeyId: 'key-1',
        type: JwtType.API_KEY,
      });

      expect(res.apiKey).toEqual({ id: 'key-1', scopes: ['read'] });
      expect(res.workspace).toEqual({ id: 'ws-1' });
    });

    it('rejects expired or missing API keys', async () => {
      const { service: missingSvc } = buildService({ apiKeyRow: undefined });
      await expect(
        missingSvc.validateApiKey({
          sub: 'user-1',
          workspaceId: 'ws-1',
          apiKeyId: 'key-1',
          type: JwtType.API_KEY,
        }),
      ).rejects.toThrow(UnauthorizedException);

      const { service: expiredSvc } = buildService({
        apiKeyRow: {
          id: 'key-1',
          creatorId: 'user-1',
          workspaceId: 'ws-1',
          scopes: ['read'],
          expiresAt: new Date(Date.now() - 10_000),
          lastUsedAt: null,
          deletedAt: null,
        },
      });
      await expect(
        expiredSvc.validateApiKey({
          sub: 'user-1',
          workspaceId: 'ws-1',
          apiKeyId: 'key-1',
          type: JwtType.API_KEY,
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('blocks non-admin creation when restrictToAdmins is true', async () => {
      const { service } = buildService({ canManageApi: false });
      await expect(
        service.create(
          { name: 'Member Key' },
          { id: 'u2', name: 'Bob', email: 'b@example.com', avatarUrl: null } as any,
          { id: 'ws-1', settings: { api: { restrictToAdmins: true } } } as any,
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
