import { UnauthorizedException } from '@nestjs/common';
import { SCIM_USER_SCHEMA, ScimService } from './scim.service';

describe('ScimService', () => {
  const prevFlag = process.env.LOCAL_SCIM_ENABLED;

  beforeEach(() => {
    process.env.LOCAL_SCIM_ENABLED = 'true';
  });

  afterEach(() => {
    process.env.LOCAL_SCIM_ENABLED = prevFlag;
  });

  it('creates SCIM tokens (showing plaintext once) and authenticates SCIM bearer requests', async () => {
    let savedHash = '';
    const dbMock: any = {
      insertInto: jest.fn(() => ({
        values: jest.fn((vals: any) => {
          savedHash = vals.tokenHash;
          return {
            returning: jest.fn().mockReturnThis(),
            executeTakeFirstOrThrow: jest.fn(async () => ({
              id: 'tok-1',
              name: vals.name,
              tokenLastFour: vals.tokenLastFour,
              isEnabled: true,
              lastUsedAt: null,
              creatorId: 'u1',
              workspaceId: 'w1',
              createdAt: new Date(),
              updatedAt: new Date(),
            })),
          };
        }),
      })),
      selectFrom: jest.fn(() => {
        let matched = false;
        const chain: any = {
          select: jest.fn(() => chain),
          where: jest.fn((col: string, _op: string, val: any) => {
            if (col === 'tokenHash') {
              matched = val === savedHash;
            }
            return chain;
          }),
          executeTakeFirst: jest.fn(async () =>
            matched ? { id: 'tok-1' } : undefined,
          ),
        };
        return chain;
      }),
      updateTable: jest.fn(() => ({
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn(async () => []),
      })),
    };

    const service = new ScimService(
      dbMock,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { createForUser: jest.fn(() => ({ cannot: () => false })) } as any,
      { hasFeature: jest.fn(() => false) } as any,
      { getUrl: () => 'http://localhost:3001' } as any,
      { log: jest.fn() } as any,
    );

    const created = await service.createToken(
      'Okta SCIM',
      { id: 'u1', name: 'Admin', email: 'a@b.com' } as any,
      { id: 'w1' } as any,
    );
    expect(created.token).toMatch(/^scim_/);
    expect(created.tokenLastFour).toBe(created.token.slice(-4));

    await expect(
      service.authenticateScimBearer(`Bearer ${created.token}`, {
        id: 'w1',
        isScimEnabled: true,
      } as any),
    ).resolves.toBeUndefined();

    await expect(
      service.authenticateScimBearer('Bearer wrong-token', {
        id: 'w1',
        isScimEnabled: true,
      } as any),
    ).rejects.toThrow(UnauthorizedException);

    const spConfig = service.getServiceProviderConfig();
    expect(spConfig).toBeDefined();
    expect(service.getResourceTypes().Resources).toHaveLength(2);
    expect(SCIM_USER_SCHEMA).toContain('scim:schemas:core:2.0:User');
  });
});
