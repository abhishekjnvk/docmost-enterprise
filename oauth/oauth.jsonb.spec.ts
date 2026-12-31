import { createHash } from 'node:crypto';
import { OAuthService } from './oauth.service';

type Row = Record<string, any>;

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
    return {
      where: (column: string, _op: string, value: unknown) => {
        this.conditions.push([strip(column), value]);
        return {
          where: (col: string, op: string, val: unknown) => {
            this.conditions.push([strip(col), val]);
            return this.run(vals);
          },
          execute: this.run(vals),
        };
      },
    };
  }

  private run(vals: Row) {
    return async () => {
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

function build() {
  const db = new FakeDb();
  const jwtService = {
    sign: jest.fn((claims: any, options: any) => `jwt:${claims.jti}`),
    decode: jest.fn(),
  };
  const service = new OAuthService(
    db as any,
    jwtService as any,
    { getUrl: () => 'http://localhost:3000' } as any,
    { hasFeature: () => false } as any,
    { log: jest.fn(), logWithContext: jest.fn() } as any,
  );
  const workspace: any = { id: 'w1', hostname: 'localhost' };
  return { db, service, jwtService, workspace };
}

const REDIRECT = 'http://127.0.0.1:4321/callback';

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
      {
        response_type: 'code',
        client_id: reg.client_id,
        redirect_uri: REDIRECT,
      },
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
      {
        response_type: 'code',
        client_id: reg.client_id,
        redirect_uri: 'http://127.0.0.1:59123/callback',
      },
      workspace,
    );
    expect(info.redirectUri).toBe('http://127.0.0.1:59123/callback');

    // localhost is the same loopback interface
    await expect(
      service.getAuthorizeInfo(
        {
          response_type: 'code',
          client_id: reg.client_id,
          redirect_uri: 'http://localhost:4321/callback',
        },
        workspace,
      ),
    ).resolves.toBeTruthy();

    // a different path is a different redirect
    await expect(
      service.getAuthorizeInfo(
        {
          response_type: 'code',
          client_id: reg.client_id,
          redirect_uri: 'http://127.0.0.1:4321/other',
        },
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
        {
          response_type: 'code',
          client_id: reg.client_id,
          redirect_uri: 'https://evil.example.com/callback',
        },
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
      { response_type: 'code', client_id: reg.client_id, redirect_uri: REDIRECT },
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
        response_type: 'code',
        client_id: reg.client_id,
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: 'S256',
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

    // rotation keeps the granted scopes
    const rotated = await service.exchangeToken(
      {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
      },
      undefined,
      workspace,
    );
    expect(rotated.scope).toBe('read write');
  });
});
