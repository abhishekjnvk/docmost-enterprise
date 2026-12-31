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
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import { MCP_TOOLS } from '../../core/workspace/mcp-tools.constants';
import { McpController } from './mcp.controller';
import { DomainService } from '../../integrations/environment/domain.service';
import { McpService } from './mcp.service';

function buildService(): McpService {
  // every dependency is irrelevant for these assertions
  const deps: any[] = Array.from({ length: 25 }, () => ({}));
  return new (McpService as any)(...deps);
}

describe('McpController & McpService', () => {
  it('enforces mcpEnabled and enforceMcpOauth settings', async () => {
    const svc = buildService();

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

  describe('tool availability', () => {
    const svc = buildService();

    it('advertises every catalog tool by default', () => {
      const tools = svc.listTools({
        settings: { ai: { mcp: true } },
      } as any);
      expect(tools.map((tool) => tool.name)).toEqual(
        MCP_TOOLS.map((tool) => tool.name),
      );
      expect(svc.enabledToolNames({ settings: { ai: {} } } as any)).toEqual(
        MCP_TOOLS.map((tool) => tool.name),
      );
    });

    it('advertises only the tools the workspace enabled', () => {
      const tools = svc.listTools({
        settings: { ai: { mcp: true, mcpTools: ['get_page', 'create_page'] } },
      } as any);

      expect(tools.map((tool) => tool.name)).toEqual([
        'get_page',
        'create_page',
      ]);
    });

    it('advertises nothing when every tool is disabled', () => {
      expect(
        svc.listTools({ settings: { ai: { mcp: true, mcpTools: [] } } } as any),
      ).toEqual([]);
    });

    it('returns the whole catalog for the settings page', () => {
      const catalog = svc.listToolCatalog();

      expect(catalog).toHaveLength(MCP_TOOLS.length);
      expect(catalog[0]).toEqual(
        expect.objectContaining({
          name: expect.any(String),
          group: expect.any(String),
          description: expect.any(String),
          defaultEnabled: expect.any(Boolean),
        }),
      );
    });

    it('gives every catalog tool a usable input schema', () => {
      for (const tool of svc.listTools({ settings: { ai: {} } } as any)) {
        expect(tool.inputSchema).toEqual(
          expect.objectContaining({ type: 'object' }),
        );
        expect(tool.description.length).toBeGreaterThan(0);
      }
    });

    it('never reports a catalog tool as unknown to executeTool', async () => {
      for (const tool of MCP_TOOLS) {
        const error = await svc
          .executeTool(
            tool.name,
            {},
            { authType: JwtType.ACCESS },
            { id: 'u1' } as any,
            { id: 'w1', hostname: 'localhost' } as any,
          )
          .then(() => null)
          .catch((err) => err);

        expect(String(error?.message ?? '')).not.toContain('Unknown MCP tool');
      }
    });
  });

  describe('McpController JSON-RPC over HTTP', () => {
    let app: NestFastifyApplication;
    let svc: McpService;
    let workspaceSettings: Record<string, unknown>;

    beforeAll(async () => {
      svc = buildService();

      const moduleRef = await Test.createTestingModule({
        controllers: [McpController],
        providers: [
          { provide: McpService, useValue: svc },
          {
            provide: DomainService,
            useValue: { getUrl: () => 'http://localhost:3000' },
          },
          {
            provide: WorkspaceAbilityFactory,
            useValue: {
              createForUser: () => ({
                cannot: () => workspaceSettings.__forbidden === true,
              }),
            },
          },
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: any) => {
            const req = ctx.switchToHttp().getRequest();
            req.user = {
              user: {
                id: 'u1',
                name: 'Alice',
                email: 'a@example.com',
                role: 'owner',
              },
              workspace: {
                id: 'w1',
                name: 'Acme',
                hostname: 'localhost',
                settings: { ai: workspaceSettings },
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

    beforeEach(() => {
      workspaceSettings = { mcp: true, enforceMcpOauth: false };
    });

    afterAll(async () => {
      await app.close();
    });

    const call = (payload: any) =>
      app.inject({ method: 'POST', url: '/mcp', payload });

    it('returns unwrapped JSON-RPC 2.0 responses for initialize, tools/list, and tools/call', async () => {
      const initRes = await call({ jsonrpc: '2.0', id: 1, method: 'initialize' });
      expect(initRes.statusCode).toBe(200);
      expect(JSON.parse(initRes.payload)).toEqual({
        jsonrpc: '2.0',
        id: 1,
        result: expect.objectContaining({
          protocolVersion: '2025-03-26',
          serverInfo: { name: 'docmost-mcp', version: '1.0.0' },
        }),
      });

      const listRes = await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      expect(listRes.statusCode).toBe(200);
      const listJson = JSON.parse(listRes.payload);
      expect(listJson.result.tools).toHaveLength(MCP_TOOLS.length);

      const meRes = await call({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_current_user', arguments: {} },
      });
      expect(meRes.statusCode).toBe(200);
      expect(JSON.parse(meRes.payload).result.content[0].text).toContain(
        '"email": "a@example.com"',
      );
    });

    it('hides tools the workspace disabled', async () => {
      workspaceSettings = { mcp: true, mcpTools: ['get_current_user'] };

      const listRes = await call({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
      const listJson = JSON.parse(listRes.payload);

      expect(listJson.result.tools.map((tool: any) => tool.name)).toEqual([
        'get_current_user',
      ]);
    });

    it('rejects calls to disabled tools', async () => {
      workspaceSettings = { mcp: true, mcpTools: ['get_page'] };

      const res = await call({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'get_current_user', arguments: {} },
      });
      const body = JSON.parse(res.payload);

      expect(body.result).toBeUndefined();
      expect(body.error.code).toBe(-32003);
      expect(body.error.message).toContain('disabled in this workspace');
    });

    it('serves the tool catalog to admins from POST /mcp/tools', async () => {
      const res = await app.inject({ method: 'POST', url: '/mcp/tools' });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.payload);
      expect(body.success).toBe(true);
      expect(body.data).toHaveLength(MCP_TOOLS.length);
      expect(body.data[0]).toEqual(
        expect.objectContaining({
          name: MCP_TOOLS[0].name,
          group: MCP_TOOLS[0].group,
          defaultEnabled: true,
        }),
      );
    });

    it('refuses the tool catalog for members who cannot manage settings', async () => {
      workspaceSettings.__forbidden = true;

      const res = await app.inject({ method: 'POST', url: '/mcp/tools' });
      expect(res.statusCode).toBe(403);
    });
  });

  describe('MCP edit attribution over HTTP', () => {
    let app: NestFastifyApplication;
    let pageService: { update: jest.Mock };

    beforeAll(async () => {
      const page = {
        id: 'p1',
        slugId: 'p1-slug',
        title: 'Page',
        spaceId: 'sp1',
        workspaceId: 'w1',
        deletedAt: null,
        content: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Body text.' }],
            },
          ],
        },
      };

      const deps: any[] = Array.from({ length: 25 }, () => ({}));
      deps[1] = { findById: jest.fn(async () => page) }; // pageRepo
      deps[7] = {
        validateCanView: jest.fn(async () => undefined),
        validateCanEdit: jest.fn(async () => undefined),
      }; // pageAccessService
      pageService = { update: jest.fn(async () => page) };
      deps[8] = pageService;

      const moduleRef = await Test.createTestingModule({
        controllers: [McpController],
        providers: [
          { provide: McpService, useValue: new (McpService as any)(...deps) },
          {
            provide: DomainService,
            useValue: { getUrl: () => 'http://localhost:3000' },
          },
          {
            provide: WorkspaceAbilityFactory,
            useValue: { createForUser: () => ({ cannot: () => false }) },
          },
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: any) => {
            const req = ctx.switchToHttp().getRequest();
            req.user = {
              user: { id: 'u1', name: 'Alice', email: 'a@example.com' },
              workspace: {
                id: 'w1',
                name: 'Acme',
                hostname: 'localhost',
                settings: { ai: { mcp: true } },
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
      app.useGlobalInterceptors(
        new TransformHttpResponseInterceptor(app.get(Reflector)),
      );
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
    });

    afterAll(async () => {
      await app.close();
    });

    const post = (payload: any, userAgent: string) =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        payload,
        headers: { 'user-agent': userAgent },
      });

    it('records the MCP client on the page version', async () => {
      await post(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { clientInfo: { name: 'Claude Desktop', version: '0.7.1' } },
        },
        'Claude/0.7.1',
      );

      const res = await post(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'update_page',
            arguments: { pageId: 'p1', content: 'Rewritten by the assistant.' },
          },
        },
        'Claude/0.7.1',
      );

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.payload).result.content[0].text).toContain('p1');
      expect(pageService.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'p1' }),
        expect.objectContaining({ content: 'Rewritten by the assistant.' }),
        expect.objectContaining({ id: 'u1' }),
        { source: 'mcp', client: 'claude' },
      );
    });

    it('falls back to the user agent when initialize was never seen', async () => {
      const freshDeps: any[] = Array.from({ length: 25 }, () => ({}));
      freshDeps[1] = {
        findById: jest.fn(async () => ({
          id: 'p1',
          spaceId: 'sp1',
          workspaceId: 'w1',
          deletedAt: null,
          content: { type: 'doc', content: [] },
        })),
      };
      freshDeps[7] = {
        validateCanView: jest.fn(async () => undefined),
        validateCanEdit: jest.fn(async () => undefined),
      };
      freshDeps[8] = { update: jest.fn(async () => ({ id: 'p1' })) };

      const freshSvc = new (McpService as any)(...freshDeps);
      await freshSvc.handleRpc(
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'edit_page', arguments: { pageId: 'p1', edits: [{ type: 'append', markdown: 'tail' }] } },
        },
        { authType: JwtType.OAUTH_ACCESS, oauth: { grantId: 'g1', scopes: ['read', 'write'] } },
        { id: 'u1' },
        { id: 'w1', settings: { ai: { mcp: true } } },
        'Cursor/0.42.3 (darwin arm64)',
      );

      expect(freshDeps[8].update.mock.calls[0][3]).toEqual({
        source: 'mcp',
        client: 'cursor',
      });
    });
  });
});
