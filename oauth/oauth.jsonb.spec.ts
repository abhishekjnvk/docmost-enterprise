import { createHash } from 'node:crypto';
import { OAuthService } from './oauth.service';
import { OAuthStrategyService } from './services/oauth-strategy.service';
import { JwtType } from '../../core/auth/dto/jwt-payload';

type Row = Record<string, any>;

/** a valid S256 code_challenge (43 chars, base64url alphabet) */
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

/**
 * Materializes a `toJsonb()` value the way postgres stores and returns it: an
 * array, never a JSON string. Anything else means the write encoded it twice.
 */
function jsonb(value: unknown): unknown {
  if (Array.isArray(value)) return value;
  const node: any = (value as any)?.toOperationNode?.();
  const param = node?.parameters?.[0];
  if (param && typeof param.value === 'string') {
    return JSON.parse(param.value);
  }
  return value;
}

const strip = (column: string) => column.split('.').pop() as string;

class InsertQuery {
  constructor(
    private readonly db: FakeDb,
    private readonly table: string,
  ) {}

  values(vals: Row) {
    const row: Row = {};
    for (const [key, value] of Object.entries(vals)) {
      row[key] = jsonb(value);
    }
    const stored = { id: `${this.table}-${this.db.nextId++}`, ...row };
    this.db.rows(this.table).push(stored);

    return {
      returningAll: () => ({
        executeTakeFirstOrThrow: async () => stored,
      }),
      execute: async () => [stored],
    };
  }
}

class UpdateQuery {
  private conditions: [string, unknown][] = [];

  constructor(
    private readonly db: FakeDb,
    private readonly table: string,
  ) {}

  set(vals: Row) {
    const apply = async () => {
      const matching = this.db
        .rows(this.table)
        .filter((row) =>
          this.conditions.every(
            ([column, value]) => (row[column] ?? null) === (value ?? null),
          ),
        );
      for (const row of matching) {
        for (const [key, value] of Object.entries(vals)) {
          row[key] = jsonb(value);
        }
      }
      return matching;
    };

    const chain: any = {
      where: (column: string, _op: string, value: unknown) => {
        this.conditions.push([strip(column), value]);
        return chain;
      },
      execute: async () => apply(),
      // mirrors `update ... where consumed_at is null returning id`
      returning: () => ({
        executeTakeFirst: async () => {
          const matching = await apply();
          return matching[0];
        },
      }),
    };
    return chain;
  }
}

class SelectQuery {
  private conditions: [string, unknown][] = [];
  private joinedGrants = false;

  constructor(
    private readonly db: FakeDb,
    private readonly table: string,
  ) {}

  select() {
    return this;
  }

  selectAll() {
    return this;
  }

  innerJoin(table: string) {
    if (table === 'oauthGrants') this.joinedGrants = true;
    return this;
  }

  where(column: string, _op: string, value: unknown) {
    this.conditions.push([strip(column), value]);
    return this;
  }

  private resolve(): Row[] {
    const base = this.db
      .rows(this.table)
      .filter((row) =>
        this.conditions.every(
          ([column, value]) => (row[column] ?? null) === (value ?? null),
        ),
      );
    if (!this.joinedGrants) return base;

    return base.flatMap((row) => {
      const grant = this.db
        .rows('oauthGrants')
        .find((item) => item.id === row.grantId);
      if (!grant) return [];
      return [
        {
          ...row,
          userId: grant.userId,
          grantUserId: grant.userId,
          tokenScopes: row.scopes,
          grantClientId: grant.clientId,
          grantScopes: grant.scopes,
          grantRevokedAt: grant.revokedAt ?? null,
        },
      ];
    });
  }

  async executeTakeFirst() {
    return this.resolve()[0];
  }

  async execute() {
    return this.resolve();
  }
}

class FakeDb {
  nextId = 1;
  private readonly data: Record<string, Row[]> = {};

  rows(table: string): Row[] {
    this.data[table] ??= [];
    return this.data[table];
  }

  selectFrom(table: string) {
    return new SelectQuery(this, table);
  }

  insertInto(table: string) {
    return new InsertQuery(this, table);
  }

  updateTable(table: string) {
    return new UpdateQuery(this, table);
  }

  transaction() {
    return { execute: async (fn: any) => fn(this) };
  }
}

function build(options: { workspaceUrl?: string } = {}) {
  const db = new FakeDb();
  const workspaceUrl = options.workspaceUrl ?? 'http://localhost:3000';
  const jwtService = {
    sign: jest.fn((claims: any, _options: any) => `jwt:${claims.jti}`),
    decode: jest.fn(),
  };
  const domainService = {
    getUrl: () => 'http://localhost:3000',
    getWorkspaceUrl: () => workspaceUrl,
  };
  const service = new OAuthService(
    db as any,
    jwtService as any,
    domainService as any,
    { hasFeature: () => false } as any,
    { log: jest.fn(), logWithContext: jest.fn() } as any,
  );
  const workspace: any = { id: 'w1', hostname: 'localhost' };
  return { db, service, jwtService, domainService, workspace };
}

const REDIRECT = 'http://127.0.0.1:4321/callback';

function authorizeParams(clientId: string, redirectUri = REDIRECT) {
  return {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
  };
}

describe('OAuthService jsonb round trip', () => {
  it('stores redirect_uris/scopes as jsonb arrays and accepts the registered redirect_uri', async () => {
    const { db, service, workspace } = build();

    const reg = await service.registerClient(
      {
        client_name: 'MCP Client',
        redirect_uris: [REDIRECT],
        scope: 'read',
      },
      workspace,
    );

    // a double encoded write would leave a JSON string in the column
    const stored = db.rows('oauthClients')[0];
    expect(Array.isArray(stored.redirectUris)).toBe(true);
    expect(stored.redirectUris).toEqual([REDIRECT]);
    expect(stored.scopes).toEqual(['read']);

    // the consent page's first call must not fail with redirect_uri mismatch
    const info = await service.getAuthorizeInfo(
      authorizeParams(reg.client_id),
      workspace,
    );

    expect(info.redirectUri).toBe(REDIRECT);
    // the registered client only asked for read, so write is not offered
    expect(info.scopes).toEqual(['read']);
  });

  it('matches a loopback redirect on any port (RFC 8252 7.3) but keeps paths and hosts strict', async () => {
    const { service, workspace } = build();
    const reg = await service.registerClient(
      { redirect_uris: [REDIRECT] },
      workspace,
    );

    const info = await service.getAuthorizeInfo(
      authorizeParams(reg.client_id, 'http://127.0.0.1:59123/callback'),
      workspace,
    );
    expect(info.redirectUri).toBe('http://127.0.0.1:59123/callback');

    // localhost is the same loopback interface
    await expect(
      service.getAuthorizeInfo(
        authorizeParams(reg.client_id, 'http://localhost:4321/callback'),
        workspace,
      ),
    ).resolves.toBeTruthy();

    // a different path is a different redirect
    await expect(
      service.getAuthorizeInfo(
        authorizeParams(reg.client_id, 'http://127.0.0.1:4321/other'),
        workspace,
      ),
    ).rejects.toThrow('redirect_uri mismatch');
  });

  it('rejects a non loopback redirect_uri that only differs by host', async () => {
    const { service, workspace } = build();
    const reg = await service.registerClient(
      { redirect_uris: ['https://app.example.com/callback'] },
      workspace,
    );

    await expect(
      service.getAuthorizeInfo(
        authorizeParams(reg.client_id, 'https://evil.example.com/callback'),
        workspace,
      ),
    ).rejects.toThrow('redirect_uri mismatch');
  });

  it('still reads rows written with the old double encoded jsonb', async () => {
    const { db, service, workspace } = build();
    const reg = await service.registerClient(
      { redirect_uris: [REDIRECT], scope: 'read write' },
      workspace,
    );

    // simulate legacy rows: a JSON string stored inside jsonb
    const stored = db.rows('oauthClients')[0];
    stored.redirectUris = JSON.stringify([REDIRECT]);
    stored.scopes = JSON.stringify(['read', 'write']);

    const info = await service.getAuthorizeInfo(
      authorizeParams(reg.client_id),
      workspace,
    );

    expect(info.scopes).toEqual(['read', 'write']);
  });

  it('issues the approved scopes and keeps iss out of the signed payload', async () => {
    const { service, jwtService, workspace } = build();
    const reg = await service.registerClient(
      {
        client_name: 'MCP Client',
        redirect_uris: [REDIRECT],
        scope: 'read write',
      },
      workspace,
    );

    const verifier = 'verifier-secret-random-string-12345';
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    const approved = await service.approveAuthorization(
      {
        ...authorizeParams(reg.client_id),
        code_challenge: challenge,
        approved: true,
        approvedScopes: ['read', 'write'],
      },
      { id: 'u1' } as any,
      workspace,
    );

    const code = new URL(approved.redirectUrl).searchParams.get('code')!;
    const tokens = await service.exchangeToken(
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
      },
      undefined,
      workspace,
    );

    // previously this was always 'read' because the code row scopes were unreadable
    expect(tokens.scope).toBe('read write');

    // the EE JwtModule already sets a default issuer, so signing must not carry
    // iss in the payload (jsonwebtoken throws "payload already has an iss")
    const [claims, options] = jwtService.sign.mock.calls[0];
    expect(claims.iss).toBeUndefined();
    expect(options.issuer).toBe('http://localhost:3000');
  });
});

describe('OAuthService hardening', () => {
  it('requires PKCE with S256 and rejects plain or missing challenges', async () => {
    const { service, workspace } = build();
    const reg = await service.registerClient(
      { redirect_uris: [REDIRECT] },
      workspace,
    );

    const missing: any = await service
      .getAuthorizeInfo(
        { ...authorizeParams(reg.client_id), code_challenge: undefined } as any,
        workspace,
      )
      .catch((err) => err);
    expect(missing.getResponse()).toMatchObject({
      error: 'invalid_request',
      error_description: 'code_challenge is required (PKCE)',
    });

    const plain: any = await service
      .getAuthorizeInfo(
        {
          ...authorizeParams(reg.client_id),
          code_challenge: 'plain-verifier-value',
          code_challenge_method: 'plain',
        } as any,
        workspace,
      )
      .catch((err) => err);
    expect(plain.getResponse()).toMatchObject({
      error: 'invalid_request',
      error_description: 'code_challenge_method must be S256',
    });
  });

  it('lets the user deny consent without PKCE and mints no grant', async () => {
    const { db, service, workspace } = build();
    const reg = await service.registerClient(
      { redirect_uris: [REDIRECT] },
      workspace,
    );

    const denied = await service.approveAuthorization(
      {
        response_type: 'code',
        client_id: reg.client_id,
        redirect_uri: REDIRECT,
        state: 'st',
        approved: false,
      } as any,
      { id: 'u1' } as any,
      workspace,
    );

    const redirect = new URL(denied.redirectUrl);
    expect(redirect.searchParams.get('error')).toBe('access_denied');
    expect(redirect.searchParams.get('state')).toBe('st');
    expect(db.rows('oauthAuthorizationCodes')).toHaveLength(0);
    expect(db.rows('oauthGrants')).toHaveLength(0);
  });

  it('rejects a missing or wrong code_verifier at the token endpoint', async () => {
    const { service, workspace } = build();
    const reg = await service.registerClient(
      { redirect_uris: [REDIRECT] },
      workspace,
    );
    const verifier = 'a-valid-pkce-verifier-that-is-long-enough-1234';
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    const approved = await service.approveAuthorization(
      {
        ...authorizeParams(reg.client_id),
        code_challenge: challenge,
        approved: true,
        approvedScopes: ['read'],
      },
      { id: 'u1' } as any,
      workspace,
    );
    const code = new URL(approved.redirectUrl).searchParams.get('code')!;

    const noVerifier: any = await service
      .exchangeToken(
        { grant_type: 'authorization_code', code, redirect_uri: REDIRECT },
        undefined,
        workspace,
      )
      .catch((err) => err);
    expect(noVerifier.getResponse()).toMatchObject({
      error: 'invalid_request',
      error_description: 'code_verifier is required',
    });

    const wrong: any = await service
      .exchangeToken(
        {
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT,
          code_verifier: 'not-the-verifier',
        },
        undefined,
        workspace,
      )
      .catch((err) => err);
    expect(wrong.getResponse()).toMatchObject({ error: 'invalid_grant' });
  });

  it('consumes an authorization code atomically and revokes the grant on replay', async () => {
    const { service, workspace, db } = build();
    const reg = await service.registerClient(
      { redirect_uris: [REDIRECT] },
      workspace,
    );
    const verifier = 'another-valid-pkce-verifier-string-567890';
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    const approved = await service.approveAuthorization(
      {
        ...authorizeParams(reg.client_id),
        code_challenge: challenge,
        approved: true,
        approvedScopes: ['read'],
      },
      { id: 'u1' } as any,
      workspace,
    );
    const code = new URL(approved.redirectUrl).searchParams.get('code')!;

    await service.exchangeToken(
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
      },
      undefined,
      workspace,
    );

    // a parallel redemption of the same code must fail, not mint a second pair
    const replay: any = await service
      .exchangeToken(
        {
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT,
          code_verifier: verifier,
        },
        undefined,
        workspace,
      )
      .catch((err) => err);
    expect(replay.getResponse()).toMatchObject({
      error: 'invalid_grant',
      error_description: 'Authorization code already used',
    });

    // and the grant it belonged to is revoked
    expect(db.rows('oauthGrants')[0].revokedAt).toBeTruthy();
  });

  it('requires client authentication to refresh a confidential client token', async () => {
    const { service, workspace } = build();
    const reg = await service.registerClient(
      {
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'client_secret_post',
      },
      workspace,
    ) as any;
    const verifier = 'refresh-flow-pkce-verifier-string-12345678';
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    const approved = await service.approveAuthorization(
      {
        ...authorizeParams(reg.client_id),
        code_challenge: challenge,
        approved: true,
        approvedScopes: ['read'],
      },
      { id: 'u1' } as any,
      workspace,
    );
    const code = new URL(approved.redirectUrl).searchParams.get('code')!;
    const tokens = await service.exchangeToken(
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        client_secret: reg.client_secret,
        code_verifier: verifier,
      },
      undefined,
      workspace,
    );

    const noCreds: any = await service
      .exchangeToken(
        { grant_type: 'refresh_token', refresh_token: tokens.refresh_token },
        undefined,
        workspace,
      )
      .catch((err) => err);
    expect(noCreds.getResponse()).toMatchObject({ error: 'invalid_client' });

    const refreshed = await service.exchangeToken(
      {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: reg.client_id,
        client_secret: reg.client_secret,
      },
      undefined,
      workspace,
    );
    expect(refreshed.scope).toBe('read');
  });

  it('accepts RFC 8252 private-use redirect schemes but no dangerous ones', async () => {
    const { service, workspace } = build();

    await expect(
      service.registerClient(
        { redirect_uris: ['cursor://anysphere.cursor-retrieval/callback'] },
        workspace,
      ),
    ).resolves.toMatchObject({
      redirect_uris: ['cursor://anysphere.cursor-retrieval/callback'],
    });

    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///etc/passwd',
      'http://evil.example.com/cb',
    ]) {
      await expect(
        service.registerClient({ redirect_uris: [bad] }, workspace),
      ).rejects.toThrow('Invalid redirect_uris');
    }
  });

  it('uses the workspace custom domain as issuer and audience', async () => {
    const customUrl = 'https://docs.example.com';
    const { service, workspace } = build({ workspaceUrl: customUrl });

    const meta = service.getAuthorizationServerMetadata(workspace);
    expect(meta.issuer).toBe(customUrl);
    expect(meta.authorization_endpoint).toBe(`${customUrl}/oauth/consent`);

    const resource = service.getProtectedResourceMetadata(workspace, true);
    expect(resource.resource).toBe(`${customUrl}/mcp`);
    expect(resource.authorization_servers).toEqual([customUrl]);
  });

  it('rejects a token minted for another issuer or resource', async () => {
    const { db, domainService, workspace } = build();
    const strategy = new OAuthStrategyService(
      db as any,
      { findById: jest.fn(async () => ({ id: 'u1', deletedAt: null })) } as any,
      { findById: jest.fn(async () => workspace) } as any,
      { hasFeature: () => false } as any,
      domainService as any,
    );

    db.rows('oauthGrants').push({
      id: 'g1',
      userId: 'u1',
      clientId: 'c1',
      workspaceId: 'w1',
      scopes: ['read'],
      revokedAt: null,
    });
    db.rows('oauthTokens').push({
      id: 't1',
      grantId: 'g1',
      workspaceId: 'w1',
      accessTokenJti: 'j1',
      scopes: JSON.stringify(['read', 'write']), // legacy string row
      accessExpiresAt: new Date(Date.now() + 60_000),
    });

    const payload = (extra: Record<string, unknown>) =>
      ({
        sub: 'u1',
        workspaceId: 'w1',
        grantId: 'g1',
        scope: 'read',
        aud: 'http://localhost:3000/mcp',
        iss: 'http://localhost:3000',
        jti: 'j1',
        type: JwtType.OAUTH_ACCESS,
        ...extra,
      }) as any;

    const ok = await strategy.validateOAuthToken(payload({}), {
      workspaceId: 'w1',
    });
    // legacy string scopes are still read (and the token outranks the claim)
    expect(ok.oauth.scopes).toEqual(['read', 'write']);

    await expect(
      strategy.validateOAuthToken(payload({ iss: 'https://evil.example.com' }), {
        workspaceId: 'w1',
      }),
    ).rejects.toThrow('Invalid OAuth token issuer');

    await expect(
      strategy.validateOAuthToken(
        payload({ aud: 'https://evil.example.com/mcp' }),
        { workspaceId: 'w1' },
      ),
    ).rejects.toThrow('Invalid OAuth token audience');
  });
});
