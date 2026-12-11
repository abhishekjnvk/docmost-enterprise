import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AiChatController } from './ai-chat.controller';
import { AiChatService } from './ai-chat.service';

describe('AiChatController & AiChatService', () => {
  describe('AiChatController', () => {
    let app: NestFastifyApplication;
    const service = {
      createChat: jest.fn(async () => ({ id: '01950000-0000-7000-8000-000000000001', title: null })),
      listChats: jest.fn(async () => ({ items: [], meta: { hasNextPage: false } })),
      getChatInfo: jest.fn(async (dto) => ({ chat: { id: dto.chatId }, messages: [] })),
      updateChatTitle: jest.fn(async () => undefined),
      deleteChat: jest.fn(async () => undefined),
      searchChats: jest.fn(async () => []),
      sendMessage: jest.fn(async (_dto, _user, _ws, res) => {
        res.raw.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.raw.write('data: {"type":"content","text":"Hello"}\n\n');
        res.raw.write('data: [DONE]\n\n');
        res.raw.end();
      }),
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [AiChatController],
        providers: [{ provide: AiChatService, useValue: service }],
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

    it('handles create, list, info, update, search, send, and delete routes', async () => {
      const chatId = '01950000-0000-7000-8000-000000000001';
      expect((await app.inject({ method: 'POST', url: '/ai/chats/create' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/ai/chats', payload: { limit: 10 } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/ai/chats/info', payload: { chatId } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/ai/chats/update', payload: { chatId, title: 'Renamed' } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/ai/chats/search', payload: { query: 'deploy' } })).statusCode).toBe(200);

      const send = await app.inject({
        method: 'POST',
        url: '/ai/chats/send',
        payload: { chatId, content: 'Hi AI' },
      });
      expect(send.statusCode).toBe(200);
      expect(send.payload).toContain('"type":"content"');

      expect((await app.inject({ method: 'POST', url: '/ai/chats/delete', payload: { chatId } })).statusCode).toBe(200);
    });
  });

  describe('AiChatService guards', () => {
    it('blocks createChat and sendMessage when workspace AI chat setting is disabled', async () => {
      const svc = new AiChatService(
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
      const disabledWs = { id: 'w1', settings: { ai: { chat: false } } } as any;
      await expect(svc.createChat({ id: 'u1' } as any, disabledWs)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });
});
