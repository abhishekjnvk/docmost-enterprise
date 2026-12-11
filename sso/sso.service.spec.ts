import { SsoService } from './sso.service';

describe('SsoService', () => {
  const prevFlag = process.env.LOCAL_SSO_ENABLED;

  beforeEach(() => {
    process.env.LOCAL_SSO_ENABLED = 'true';
  });

  afterEach(() => {
    process.env.LOCAL_SSO_ENABLED = prevFlag;
  });

  it('masks sensitive provider secrets on responses and enforces email domain + allowSignup rules', async () => {
    const dbMock: any = {
      selectFrom: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        selectAll: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        executeTakeFirst: jest.fn(async () => undefined),
      })),
      insertInto: jest.fn(() => ({
        values: jest.fn((vals: any) => ({
          returningAll: jest.fn().mockReturnThis(),
          executeTakeFirstOrThrow: jest.fn(async () => ({
            id: 'prov-1',
            ...vals,
            createdAt: new Date(),
            updatedAt: new Date(),
          })),
        })),
      })),
    };

    const userRepo: any = {
      findByEmail: jest.fn(async () => undefined),
      findById: jest.fn(async () => undefined),
    };

    const service = new SsoService(
      dbMock,
      userRepo,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { createForUser: jest.fn(() => ({ cannot: () => false })) } as any,
      { sign: jest.fn(), verifyAsync: jest.fn() } as any,
      { encrypt: (v: string) => `enc:${v}`, decrypt: (v: string) => v } as any,
      { getUrl: () => 'http://localhost:3001' } as any,
      { getAppSecret: () => 'secret', isHttps: () => false } as any,
      { hasFeature: () => false } as any,
      { issueSsoMfaChallengeOrSession: jest.fn() } as any,
      { log: jest.fn() } as any,
    );

    const created = await service.createProvider(
      {
        type: 'oidc',
        name: 'Okta',
        oidcIssuer: 'https://acme.okta.com',
        oidcClientId: 'cid',
        oidcClientSecret: 'super-secret',
      },
      { id: 'u1' } as any,
      { id: 'w1' } as any,
    );
    expect(created.oidcClientSecret).toBe('••••••••');
    expect(created.providerId).toBe('prov-1');

    const badDomain = await service.completeSsoLogin({
      workspace: { id: 'w1', emailDomains: ['acme.com'] } as any,
      provider: { id: 'prov-1', type: 'oidc', allowSignup: true } as any,
      providerUserId: 'ext-1',
      email: 'alice@other.com',
      name: 'Alice',
      externalGroups: [],
      res: {} as any,
    });
    expect(badDomain).toEqual({ errorCode: 'email_domain_not_allowed' });

    const signupBlocked = await service.completeSsoLogin({
      workspace: { id: 'w1', emailDomains: ['acme.com'] } as any,
      provider: { id: 'prov-1', type: 'oidc', allowSignup: false } as any,
      providerUserId: 'ext-1',
      email: 'alice@acme.com',
      name: 'Alice',
      externalGroups: [],
      res: {} as any,
    });
    expect(signupBlocked).toEqual({ errorCode: 'signup_disabled' });
  });
});
