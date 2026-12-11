import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PersonalSpaceController } from './personal-space.controller';
import { PersonalSpaceService } from './personal-space.service';

describe('PersonalSpaceController & PersonalSpaceService', () => {
  it('blocks personal space creation when allowPersonal setting is false', async () => {
    const svc = new PersonalSpaceService({} as any, {} as any, {} as any);
    await expect(
      svc.create(
        { name: 'My space' },
        { id: 'u1', name: 'Alice' } as any,
        { id: 'w1', settings: { spaces: { allowPersonal: false } } } as any,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  describe('PersonalSpaceController', () => {
    let app: NestFastifyApplication;
    const service = {
      getInfo: jest.fn(async () => null),
      create: jest.fn(async (dto) => ({
        id: 'sp1',
        name: dto.name ?? "Alice's space",
        slug: 'psabc123',
        isPersonal: true,
      })),
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [PersonalSpaceController],
        providers: [{ provide: PersonalSpaceService, useValue: service }],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: any) => {
            const req = ctx.switchToHttp().getRequest();
            req.user = { user: { id: 'u1', name: 'Alice' }, workspace: { id: 'w1' } };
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

    it('handles /personal-space/info and /personal-space/create', async () => {
      expect((await app.inject({ method: 'POST', url: '/personal-space/info', payload: {} })).statusCode).toBe(200);
      const res = await app.inject({
        method: 'POST',
        url: '/personal-space/create',
        payload: { name: 'Personal Docs' },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.payload)).toEqual(
        expect.objectContaining({ name: 'Personal Docs', isPersonal: true }),
      );
    });
  });
});
