import { ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PagePropertiesController } from './page-properties.controller';
import { PagePropertiesService } from './page-properties.service';

describe('PagePropertiesController', () => {
  let app: NestFastifyApplication;

  const property = {
    id: 'prp000000001',
    pageId: 'page-1',
    workspaceId: 'ws-1',
    name: 'Owner',
    type: 'text',
    position: 'a0',
    typeOptions: {},
    schemaVersion: 1,
    value: null,
    scope: 'page',
    isPrimary: false,
  };

  const service = {
    list: jest.fn(async () => ({
      properties: [property],
      permissions: { canEdit: true, hasRestriction: false, isSpaceAdmin: true },
    })),
    create: jest.fn(async () => property),
    update: jest.fn(async () => property),
    remove: jest.fn(async () => undefined),
    reorder: jest.fn(async () => ({
      id: property.id,
      position: 'a1',
      schemaVersion: 2,
    })),
    updateValues: jest.fn(async () => [property]),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PagePropertiesController],
      providers: [{ provide: PagePropertiesService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: any) => {
          const req = ctx.switchToHttp().getRequest();
          req.user = {
            user: { id: 'u1', workspaceId: 'ws-1' },
            workspace: { id: 'ws-1' },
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

  it('serves every path the panel calls', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ['/pages/properties', { pageId: 'page-1' }],
      ['/pages/properties', { pageId: 'page-1', propertyIds: [property.id] }],
      [
        '/pages/properties/create',
        { pageId: 'page-1', name: 'Owner', type: 'text' },
      ],
      [
        '/pages/properties/create',
        { pageId: 'page-1', type: 'verificationStatus' },
      ],
      [
        '/pages/properties/update',
        {
          pageId: 'page-1',
          propertyId: property.id,
          expectedSchemaVersion: 1,
          expectedValue: null,
        },
      ],
      [
        '/pages/properties/delete',
        {
          pageId: 'page-1',
          propertyId: property.id,
          expectedSchemaVersion: 1,
          expectedValue: null,
        },
      ],
      [
        '/pages/properties/reorder',
        {
          pageId: 'page-1',
          propertyId: property.id,
          position: 'a1',
          expectedSchemaVersion: 1,
        },
      ],
      [
        '/pages/properties/values/update',
        {
          pageId: 'page-1',
          expectedSchemaVersions: { [property.id]: 1 },
          values: { [property.id]: 'Alice' },
          expectedValues: { [property.id]: null },
        },
      ],
      [
        '/pages/properties/values/update',
        {
          pageId: 'page-1',
          expectedSchemaVersions: { [property.id]: 1 },
          selectionChanges: { [property.id]: { 'opt-a': true } },
        },
      ],
    ];

    for (const [url, payload] of calls) {
      const res = await app.inject({ method: 'POST', url, payload });
      expect({ url, status: res.statusCode }).toEqual({ url, status: 200 });
    }
  });

  it('narrows the reader permissions to the flag the panel reads', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/pages/properties',
      payload: { pageId: 'page-1' },
    });

    // the response envelope is added globally, outside this module's tests
    expect(res.json()).toEqual({
      properties: [property],
      permissions: { canEdit: true },
    });
  });

  it('rejects bodies the writes need', async () => {
    const missingPageId = await app.inject({
      method: 'POST',
      url: '/pages/properties/create',
      payload: { name: 'Owner', type: 'text' },
    });
    expect(missingPageId.statusCode).toBe(400);

    const missingVersion = await app.inject({
      method: 'POST',
      url: '/pages/properties/update',
      payload: { pageId: 'page-1', propertyId: property.id },
    });
    expect(missingVersion.statusCode).toBe(400);

    const badVersion = await app.inject({
      method: 'POST',
      url: '/pages/properties/reorder',
      payload: {
        pageId: 'page-1',
        propertyId: property.id,
        position: 'a1',
        expectedSchemaVersion: 'one',
      },
    });
    expect(badVersion.statusCode).toBe(400);

    const emptyValuesCall = await app.inject({
      method: 'POST',
      url: '/pages/properties/values/update',
      payload: { pageId: 'page-1' },
    });
    expect(emptyValuesCall.statusCode).toBe(400);
  });
});
