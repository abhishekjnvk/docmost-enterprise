import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { TransformHttpResponseInterceptor } from '../../common/interceptors/http-response.interceptor';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { JwtType } from '../../core/auth/dto/jwt-payload';
import { McpController } from './mcp.controller';
import { DomainService } from '../../integrations/environment/domain.service';
import { McpService } from './mcp.service';

describe('McpController & McpService', () => {
  it('enforces mcpEnabled and enforceMcpOauth settings', async () => {
    const svc = new McpService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    expect(() =>
      svc.assertMcpAccess({ settings: { ai: { mcp: false } } } as any, {
        authType: JwtType.OAUTH_ACCESS,
      }),
    ).toThrow(ForbiddenException);

    expect(() =>
      svc.assertMcpAccess(
        { settings: { ai: { mcp: true, enforceMcpOauth: true } } } as any,
        { authType: JwtType.API_KEY, apiKey: { scopes: ['read', 'write'] } },
      ),
    ).toThrow(ForbiddenException);

    await expect(
      svc.executeTool(
        'create_page',
        { spaceId: 's1', title: 'New' },
        { authType: JwtType.API_KEY, apiKey: { scopes: ['read'] } },
        { id: 'u1' } as any,
        { id: 'w1', settings: { ai: { mcp: true } } } as any,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  describe('McpController JSON-RPC over HTTP', () => {
    let app: NestFastifyApplication;
    let svc: McpService;

    beforeAll(async () => {
      svc = new McpService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const moduleRef = await Test.createTestingModule({
        controllers: [McpController],
        providers: [
          { provide: McpService, useValue: svc },
          {
            provide: DomainService,
            useValue: { getUrl: () => 'http://localhost:3000' },
          },
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: any) => {
            const req = ctx.switchToHttp().getRequest();
            req.user = {
              user: { id: 'u1', name: 'Alice', email: 'a@example.com', role: 'owner' },
              workspace: {
                id: 'w1',
                name: 'Acme',
                hostname: 'localhost',
                settings: { ai: { mcp: true, enforceMcpOauth: false } },
              },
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
      app.useGlobalInterceptors(
        new TransformHttpResponseInterceptor(app.get(Reflector)),
      );
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
    });

    afterAll(async () => {
      await app.close();
    });

    it('returns unwrapped JSON-RPC 2.0 responses for initialize, tools/list, and tools/call', async () => {
      const initRes = await app.inject({
        method: 'POST',
        url: '/mcp',
        payload: { jsonrpc: '2.0', id: 1, method: 'initialize' },
      });
      expect(initRes.statusCode).toBe(200);
      expect(JSON.parse(initRes.payload)).toEqual({
        jsonrpc: '2.0',
        id: 1,
        result: expect.objectContaining({
          protocolVersion: '2025-03-26',
          serverInfo: { name: 'docmost-mcp', version: '1.0.0' },
        }),
      });

      const listRes = await app.inject({
        method: 'POST',
        url: '/mcp',
        payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      });
      expect(listRes.statusCode).toBe(200);
      const listJson = JSON.parse(listRes.payload);
      expect(listJson.result.tools.length).toBe(22);

      const meRes = await app.inject({
        method: 'POST',
        url: '/mcp',
        payload: {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'get_current_user', arguments: {} },
        },
      });
      expect(meRes.statusCode).toBe(200);
      expect(JSON.parse(meRes.payload).result.content[0].text).toContain(
        '"email": "a@example.com"',
      );
    });
  });
});
