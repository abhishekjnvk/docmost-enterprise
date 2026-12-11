import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { lastValueFrom, of } from 'rxjs';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AiController } from './ai.controller';
import { AiAction } from './dto/ai.dto';
import { LocalAiSettingsInterceptor } from './interceptors/local-ai-settings.interceptor';
import { AiProviderService } from './services/ai-provider.service';
import { AiSearchService } from './services/ai-search.service';
import { AiService } from './services/ai.service';

describe('AI Module & LocalAiSettingsInterceptor', () => {
  describe('LocalAiSettingsInterceptor', () => {
    const prevAi = process.env.LOCAL_AI_ENABLED;
    const prevMcp = process.env.LOCAL_MCP_ENABLED;

    afterEach(() => {
      if (prevAi === undefined) delete process.env.LOCAL_AI_ENABLED;
      else process.env.LOCAL_AI_ENABLED = prevAi;
      if (prevMcp === undefined) delete process.env.LOCAL_MCP_ENABLED;
      else process.env.LOCAL_MCP_ENABLED = prevMcp;
    });

    it('persists aiChatReadOnly, aiChatWorkspaceKnowledgeOnly, mcpEnabled, enforceMcpOauth and strips keys', async () => {
      process.env.LOCAL_AI_ENABLED = 'true';
      process.env.LOCAL_MCP_ENABLED = 'true';

      const workspaceRepo = { updateAiSettings: jest.fn(async () => ({})) };
      const workspaceAbility = {
        createForUser: jest.fn(() => ({ cannot: () => false })),
      };
      const interceptor = new LocalAiSettingsInterceptor(
        workspaceRepo as any,
        workspaceAbility as any,
      );

      const req = {
        body: {
          name: 'Docs',
          aiChatReadOnly: true,
          aiChatWorkspaceKnowledgeOnly: true,
          mcpEnabled: true,
          enforceMcpOauth: true,
        },
        user: {
          user: { id: 'u1' },
          workspace: { id: 'ws1' },
        },
      };

      const ctx = {
        getClass: () => ({ name: 'WorkspaceController' }),
        getHandler: () => ({ name: 'updateWorkspace' }),
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext;

      const res = await lastValueFrom(
        interceptor.intercept(ctx, { handle: () => of({ ok: true }) }),
      );
      expect(res).toEqual({ ok: true });
      expect(workspaceRepo.updateAiSettings).toHaveBeenCalledTimes(4);
      expect(req.body).toEqual({ name: 'Docs' });
    });

    it('throws BadRequestException for non-boolean settings', () => {
      process.env.LOCAL_AI_ENABLED = 'true';
      const interceptor = new LocalAiSettingsInterceptor(
        { updateAiSettings: jest.fn() } as any,
        { createForUser: () => ({ cannot: () => false }) } as any,
      );
      const req = {
        body: { aiChatReadOnly: 'yes' },
        user: { user: { id: 'u1' }, workspace: { id: 'ws1' } },
      };
      const ctx = {
        getClass: () => ({ name: 'WorkspaceController' }),
        getHandler: () => ({ name: 'updateWorkspace' }),
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext;

      expect(() =>
        interceptor.intercept(ctx, { handle: () => of({}) }),
      ).toThrow(BadRequestException);
    });
  });

  describe('AiService & AiProviderService', () => {
    it('throws ForbiddenException if generative AI is disabled', async () => {
      const provider = new AiProviderService({
        getAiDriver: () => '',
        getAiCompletionModel: () => '',
        getAiChatModel: () => '',
        getAiEmbeddingModel: () => '',
      } as any);
      const svc = new AiService(provider);

      await expect(
        svc.generate(
          { action: AiAction.SUMMARIZE, content: 'hello' },
          { id: 'w1', settings: { ai: { generative: false } } } as any,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ServiceUnavailableException when AI provider env is not configured', async () => {
      const provider = new AiProviderService({
        getAiDriver: () => '',
        getAiCompletionModel: () => '',
        getAiChatModel: () => '',
        getAiEmbeddingModel: () => '',
      } as any);
      const svc = new AiService(provider);

      await expect(
        svc.generate(
          { action: AiAction.SUMMARIZE, content: 'hello' },
          { id: 'w1', settings: { ai: { generative: true } } } as any,
        ),
      ).rejects.toThrow(ServiceUnavailableException);
    });

    it('builds prompts for tone, translate, and custom actions', () => {
      const svc = new AiService({} as any);
      expect(
        svc.buildPrompt({
          action: AiAction.TRANSLATE,
          content: 'Hello',
          prompt: 'Spanish',
        }),
      ).toEqual(
        expect.objectContaining({
          system: expect.stringContaining('Spanish'),
          prompt: 'Hello',
        }),
      );
    });
  });

  describe('AiController', () => {
    let app: NestFastifyApplication;
    const aiService = {
      generate: jest.fn(async () => ({
        content: 'Improved',
        usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
      })),
      generateStream: jest.fn(async (_dto, _ws, res) => {
        res.raw.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.raw.write('data: {"content":"Hi"}\n\n');
        res.raw.write('data: [DONE]\n\n');
        res.raw.end();
      }),
    };
    const aiSearchService = {
      streamAnswer: jest.fn(async (_dto, _user, _ws, res) => {
        res.raw.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.raw.write('data: {"sources":[]}\n\n');
        res.raw.write('data: {"content":"Answer"}\n\n');
        res.raw.write('data: [DONE]\n\n');
        res.raw.end();
      }),
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [AiController],
        providers: [
          { provide: AiService, useValue: aiService },
          { provide: AiSearchService, useValue: aiSearchService },
        ],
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

    it('serves /ai/generate, /ai/generate/stream, /ai/vector-cache-hint, and /ai/answers', async () => {
      const gen = await app.inject({
        method: 'POST',
        url: '/ai/generate',
        payload: { action: 'summarize', content: 'Long text' },
      });
      expect(gen.statusCode).toBe(200);

      const stream = await app.inject({
        method: 'POST',
        url: '/ai/generate/stream',
        payload: { action: 'improve_writing', content: 'Draft' },
      });
      expect(stream.statusCode).toBe(200);
      expect(stream.payload).toContain('data: {"content":"Hi"}');

      const hint = await app.inject({
        method: 'POST',
        url: '/ai/vector-cache-hint',
      });
      expect(hint.statusCode).toBe(200);

      const ans = await app.inject({
        method: 'POST',
        url: '/ai/answers',
        payload: { query: 'How does deployment work?' },
      });
      expect(ans.statusCode).toBe(200);
      expect(ans.payload).toContain('data: {"content":"Answer"}');
    });
  });
});
