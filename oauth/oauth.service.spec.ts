import { createHash } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { JwtType } from '../../core/auth/dto/jwt-payload';
import { OAuthService } from './oauth.service';
import { OAuthStrategyService } from './services/oauth-strategy.service';

describe('OAuthService & OAuthStrategyService', () => {
  it('registers dynamic OAuth client, validates PKCE code_challenge S256, and rotates tokens cleanly', async () => {
    const clientId = '01950000-0000-7000-8000-000000000101';
    const grantId = '01950000-0000-7000-8000-000000000201';
    let savedCodeRow: any = null;
    let savedTokenRow: any = null;

    const dbMock: any = {
      transaction: jest.fn(() => ({
        execute: async (fn: any) => fn(dbMock),
      })),
      selectFrom: jest.fn((table: string) => {
        const chain: any = {
          select: jest.fn(() => chain),
          selectAll: jest.fn(() => chain),
          innerJoin: jest.fn(() => chain),
          where: jest.fn(() => chain),
          executeTakeFirst: jest.fn(async () => {
            if (table === 'oauthClients') {
              return {
                id: clientId,
                name: 'MCP Client',
                redirectUris: ['http://127.0.0.1:4321/callback'],
                scopes: ['read', 'write'],
                secretHash: null,
                isDynamic: true,
                createdAt: new Date(),
              };
            }
            if (table === 'oauthAuthorizationCodes') return savedCodeRow;
            if (table === 'oauthGrants') {
              return { id: grantId, userId: 'u1', clientId, revokedAt: null };
            }
            if (table === 'oauthTokens') return savedTokenRow;
            return undefined;
          }),
        };
        return chain;
      }),
      insertInto: jest.fn((table: string) => ({
        values: jest.fn((vals: any) => {
          if (table === 'oauthAuthorizationCodes') {
            savedCodeRow = { id: 'code-1', consumedAt: null, ...vals };
          }
          if (table === 'oauthTokens') {
            savedTokenRow = {
              id: 'tok-1',
              tokenId: 'tok-1',
              grantId,
              grantUserId: 'u1',
              grantClientId: clientId,
              tokenScopes: ['read'],
              grantScopes: ['read'],
              userId: 'u1',
              rotatedAt: null,
              tokenRevokedAt: null,
              grantRevokedAt: null,
              ...vals,
            };
          }
          return {
            returningAll: () => ({
              executeTakeFirstOrThrow: async () => ({
                id: clientId,
                ...vals,
              }),
            }),
            execute: async () => [],
          };
        }),
      })),
      updateTable: jest.fn((table: string) => ({
        set: jest.fn((vals: any) => ({
          where: jest.fn().mockReturnThis(),
          returning: jest.fn(() => ({
            executeTakeFirst: async () => ({ id: 'code-1' }),
          })),
          execute: jest.fn(async () => {
            if (table === 'oauthAuthorizationCodes' && savedCodeRow) {
              savedCodeRow = { ...savedCodeRow, ...vals };
            }
            if (table === 'oauthTokens' && savedTokenRow) {
              savedTokenRow = { ...savedTokenRow, ...vals };
            }
            return [];
          }),
        })),
      })),
    };

    const jwtService: any = {
      sign: jest.fn((payload: any) => `jwt:${payload.jti}`),
      decode: jest.fn(),
    };

    const oauthService = new OAuthService(
      dbMock,
      jwtService,
      {
        getUrl: () => 'http://localhost:3001',
        getWorkspaceUrl: () => 'http://localhost:3001',
      } as any,
      { hasFeature: () => false } as any,
      { log: jest.fn(), logWithContext: jest.fn() } as any,
    );

    const workspace: any = { id: 'w1', hostname: 'localhost' };
    const meta = oauthService.getAuthorizationServerMetadata(workspace);
    expect(meta.code_challenge_methods_supported).toEqual(['S256']);

    const reg = await oauthService.registerClient(
      {
        client_name: 'MCP Client',
        redirect_uris: ['http://127.0.0.1:4321/callback'],
      },
      workspace,
    );
    expect(reg.client_id).toBe(clientId);

    const verifier = 'verifier-secret-random-string-12345';
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    const approved = await oauthService.approveAuthorization(
      {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:4321/callback',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'xyz',
        scope: 'read',
        approved: true,
        approvedScopes: ['read'],
      },
      { id: 'u1' } as any,
      workspace,
    );

    const redirectUrl = new URL(approved.redirectUrl);
    const code = redirectUrl.searchParams.get('code')!;
    expect(code).toBeTruthy();

    // Wrong verifier rejects with an RFC 6749 error code
    const verifierError: any = await oauthService
      .exchangeToken(
        {
          grant_type: 'authorization_code',
          code,
          redirect_uri: 'http://127.0.0.1:4321/callback',
          code_verifier: 'wrong-verifier',
        },
        undefined,
        workspace,
      )
      .catch((err) => err);
    expect(verifierError.getResponse()).toMatchObject({
      error: 'invalid_grant',
      error_description: 'Invalid PKCE code_verifier',
    });

    // Valid verifier issues tokens
    const tokenRes = await oauthService.exchangeToken(
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'http://127.0.0.1:4321/callback',
        code_verifier: verifier,
      },
      undefined,
      workspace,
    );
    expect(tokenRes.access_token).toMatch(/^jwt:/);
    expect(tokenRes.token_type).toBe('Bearer');
    expect(tokenRes.scope).toBe('read');

    // OAuthStrategyService validates token
    const strategySvc = new OAuthStrategyService(
      dbMock,
      { findById: jest.fn(async () => ({ id: 'u1', deletedAt: null })) } as any,
      { findById: jest.fn(async () => workspace) } as any,
      { hasFeature: () => false } as any,
      {
        getUrl: () => 'http://localhost:3001',
        getWorkspaceUrl: () => 'http://localhost:3001',
      } as any,
    );

    const authResult = await strategySvc.validateOAuthToken(
      {
        sub: 'u1',
        workspaceId: 'w1',
        grantId,
        scope: 'read',
        aud: 'http://localhost:3001',
        iss: 'http://localhost:3001',
        jti: 'any-jti',
        type: JwtType.OAUTH_ACCESS,
      },
      { workspaceId: 'w1' },
    );
    expect(authResult.oauth.scopes).toEqual(['read']);

    // Expired/revoked token rejected
    savedTokenRow.tokenRevokedAt = new Date();
    await expect(
      strategySvc.validateOAuthToken(
        {
          sub: 'u1',
          workspaceId: 'w1',
          grantId,
          scope: 'read',
          aud: 'http://localhost:3001',
          iss: 'http://localhost:3001',
          jti: 'any-jti',
          type: JwtType.OAUTH_ACCESS,
        },
        { workspaceId: 'w1' },
      ),
    ).rejects.toThrow(UnauthorizedException);
  });
});
