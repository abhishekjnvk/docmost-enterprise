import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { v7 as uuid7 } from 'uuid';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import { EventName } from '../../common/events/event.contants';
import { Feature } from '../../common/features';
import { JwtOAuthPayload, JwtType } from '../../core/auth/dto/jwt-payload';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { DomainService } from '../../integrations/environment/domain.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { toJsonb } from '../base/base.types';
import {
  ApproveAuthorizationDto,
  AuthorizeInfoDto,
  RegisterClientDto,
  TokenRequestDto,
} from './dto/oauth.dto';

const SUPPORTED_SCOPES = ['read', 'write'] as const;
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_TTL_SECONDS = 3600;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function sha256Hex(val: string): string {
  return createHash('sha256').update(val).digest('hex');
}

function sha256Base64Url(val: string): string {
  return createHash('sha256').update(val).digest('base64url');
}

function isValidRedirectUri(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && isLoopbackHost(u.hostname)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * jsonb arrays come back as arrays, but rows written before the jsonb encoding
 * fix can hold a JSON string. Accept both so old rows keep working.
 */
function toStringArray(value: unknown, fallback: string[] = []): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // not JSON, fall through
    }
  }
  return fallback;
}

/**
 * RFC 8252 section 7.3: a loopback redirect matches on host and path only, so a
 * native client may authorize from any port (and either loopback spelling).
 */
function redirectUriMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  try {
    const a = new URL(registered);
    const b = new URL(requested);
    if (a.protocol !== b.protocol) return false;
    if (!isLoopbackHost(a.hostname) || !isLoopbackHost(b.hostname)) return false;
    const path = (u: URL) => u.pathname.replace(/\/+$/, '');
    return path(a) === path(b) && a.search === b.search;
  } catch {
    return false;
  }
}

@Injectable()
export class OAuthService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly jwtService: JwtService,
    private readonly domainService: DomainService,
    private readonly licenseCheckService: LicenseCheckService,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  private ensureEnabled(_workspace?: Workspace | null): void {
    return;
  }

  getAuthorizationServerMetadata(workspace: Workspace) {
    const issuer = this.domainService.getUrl(workspace?.hostname);
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/consent`,
      token_endpoint: `${issuer}/api/oauth/token`,
      registration_endpoint: `${issuer}/api/oauth/register`,
      revocation_endpoint: `${issuer}/api/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: [
        'none',
        'client_secret_post',
        'client_secret_basic',
      ],
      scopes_supported: [...SUPPORTED_SCOPES],
    };
  }

  getProtectedResourceMetadata(workspace: Workspace, isMcp = false) {
    const base = this.domainService.getUrl(workspace?.hostname);
    return {
      resource: isMcp ? `${base}/mcp` : base,
      authorization_servers: [base],
      scopes_supported: [...SUPPORTED_SCOPES],
      bearer_methods_supported: ['header'],
    };
  }

  async registerClient(dto: RegisterClientDto, workspace: Workspace) {
    this.ensureEnabled(workspace);

    if (
      !Array.isArray(dto.redirect_uris) ||
      dto.redirect_uris.length === 0 ||
      !dto.redirect_uris.every(isValidRedirectUri)
    ) {
      throw new BadRequestException('Invalid redirect_uris');
    }

    const authMethod =
      dto.token_endpoint_auth_method === 'client_secret_post' ||
      dto.token_endpoint_auth_method === 'client_secret_basic'
        ? dto.token_endpoint_auth_method
        : 'none';

    const grantTypes =
      Array.isArray(dto.grant_types) && dto.grant_types.length > 0
        ? dto.grant_types
        : ['authorization_code', 'refresh_token'];

    const requestedScopes = (dto.scope ?? 'read write')
      .split(/\s+/)
      .filter((s) => (SUPPORTED_SCOPES as readonly string[]).includes(s));
    const scopes =
      requestedScopes.length > 0 ? requestedScopes : ['read', 'write'];

    const clientSecret =
      authMethod === 'none'
        ? undefined
        : `dmo_${randomBytes(24).toString('base64url')}`;

    const client = await this.db
      .insertInto('oauthClients')
      .values({
        name: dto.client_name?.trim() || 'OAuth Application',
        redirectUris: toJsonb(dto.redirect_uris),
        clientUri: dto.client_uri ?? null,
        logoUri: dto.logo_uri ?? null,
        grantTypes: toJsonb(grantTypes),
        scopes: toJsonb(scopes),
        tokenEndpointAuthMethod: authMethod,
        secretHash: clientSecret ? sha256Hex(clientSecret) : null,
        isDynamic: true,
        workspaceId: workspace.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.auditService.logWithContext(
      {
        event: AuditEvent.OAUTH_CLIENT_REGISTERED,
        resourceType: AuditResource.OAUTH_CLIENT,
        resourceId: client.id,
        metadata: { name: client.name },
      },
      { workspaceId: workspace.id },
    );

    return {
      client_id: client.id,
      client_name: client.name,
      redirect_uris: dto.redirect_uris,
      grant_types: grantTypes,
      scope: scopes.join(' '),
      token_endpoint_auth_method: authMethod,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    };
  }

  private normalizeScopes(raw?: string, clientScopes?: string[]): string[] {
    const allowed = new Set(
      (clientScopes ?? [...SUPPORTED_SCOPES]).filter((s) =>
        (SUPPORTED_SCOPES as readonly string[]).includes(s),
      ),
    );
    const requested = (raw ?? '')
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (requested.length === 0) {
      return [...allowed];
    }
    const invalid = requested.filter((s) => !allowed.has(s));
    if (invalid.length > 0) {
      throw new BadRequestException(`Unsupported scopes: ${invalid.join(', ')}`);
    }
    return Array.from(new Set(requested));
  }

  private async loadValidatedClient(
    clientId: string,
    redirectUri: string,
    workspaceId: string,
  ) {
    const client = await this.db
      .selectFrom('oauthClients')
      .selectAll()
      .where('id', '=', clientId)
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!client) {
      throw new NotFoundException('OAuth client not found');
    }

    const uris = toStringArray(client.redirectUris);
    if (!uris.some((uri) => redirectUriMatches(uri, redirectUri))) {
      throw new BadRequestException('redirect_uri mismatch');
    }

    return client;
  }

  private readClientScopes(client: {
    scopes?: unknown;
  }): string[] | undefined {
    const scopes = toStringArray(client.scopes ?? []);
    return scopes.length > 0 ? scopes : undefined;
  }

  async getAuthorizeInfo(dto: AuthorizeInfoDto, workspace: Workspace) {
    this.ensureEnabled(workspace);
    if (dto.response_type !== 'code') {
      throw new BadRequestException('Only response_type=code is supported');
    }

    const client = await this.loadValidatedClient(
      dto.client_id,
      dto.redirect_uri,
      workspace.id,
    );
    const scopes = this.normalizeScopes(
      dto.scope,
      this.readClientScopes(client),
    );

    return {
      clientName: client.name,
      redirectUri: dto.redirect_uri,
      scopes,
      clientCreatedAt: client.createdAt,
      verified: !client.isDynamic,
    };
  }

  async approveAuthorization(
    dto: ApproveAuthorizationDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureEnabled(workspace);
    const client = await this.loadValidatedClient(
      dto.client_id,
      dto.redirect_uri,
      workspace.id,
    );

    const redirect = new URL(dto.redirect_uri);
    if (!dto.approved) {
      redirect.searchParams.set('error', 'access_denied');
      if (dto.state) redirect.searchParams.set('state', dto.state);
      return { redirectUrl: redirect.toString() };
    }

    const allowedScopes = this.normalizeScopes(
      dto.scope,
      this.readClientScopes(client),
    );
    const finalScopes =
      dto.approvedScopes && dto.approvedScopes.length > 0
        ? dto.approvedScopes.filter((s) => allowedScopes.includes(s))
        : allowedScopes;

    if (finalScopes.length === 0) {
      throw new BadRequestException('At least one scope must be approved');
    }

    const rawCode = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_MS);

    await executeTx(this.db, async (trx) => {
      await trx
        .insertInto('oauthAuthorizationCodes')
        .values({
          codeHash: sha256Hex(rawCode),
          clientId: client.id,
          userId: user.id,
          workspaceId: workspace.id,
          scopes: toJsonb(finalScopes),
          redirectUri: dto.redirect_uri,
          codeChallenge: dto.code_challenge ?? null,
          codeChallengeMethod: dto.code_challenge_method ?? null,
          expiresAt,
        })
        .execute();

      const existingGrant = await trx
        .selectFrom('oauthGrants')
        .select('id')
        .where('userId', '=', user.id)
        .where('clientId', '=', client.id)
        .executeTakeFirst();

      if (existingGrant) {
        await trx
          .updateTable('oauthGrants')
          .set({
            scopes: toJsonb(finalScopes),
            revokedAt: null,
            updatedAt: new Date(),
          })
          .where('id', '=', existingGrant.id)
          .execute();
      } else {
        await trx
          .insertInto('oauthGrants')
          .values({
            userId: user.id,
            clientId: client.id,
            workspaceId: workspace.id,
            scopes: toJsonb(finalScopes),
          })
          .execute();
      }
    });

    await this.auditService.log({
      event: AuditEvent.OAUTH_GRANT_CREATED,
      resourceType: AuditResource.OAUTH_GRANT,
      metadata: { clientId: client.id, clientName: client.name, scopes: finalScopes },
    });

    redirect.searchParams.set('code', rawCode);
    if (dto.state) redirect.searchParams.set('state', dto.state);
    return { redirectUrl: redirect.toString() };
  }

  private extractClientCredentials(
    dto: TokenRequestDto,
    authHeader?: string,
  ): { clientId?: string; clientSecret?: string } {
    if (authHeader?.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString(
          'utf8',
        );
        const sep = decoded.indexOf(':');
        if (sep !== -1) {
          return {
            clientId: decodeURIComponent(decoded.slice(0, sep)),
            clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
          };
        }
      } catch {
        // Ignore malformed Basic header
      }
    }
    return {
      clientId: dto.client_id,
      clientSecret: dto.client_secret,
    };
  }

  /**
   * RFC 8707 resource indicator. MCP clients ask for the MCP endpoint as the
   * resource; anything else is rejected instead of silently ignored.
   */
  private resolveAudience(
    resource: string | undefined,
    workspace: Workspace,
  ): string {
    const base = this.domainService
      .getUrl(workspace.hostname)
      .replace(/\/$/, '');
    if (!resource) {
      return base;
    }

    const normalized = resource.replace(/\/$/, '');
    if (normalized !== base && normalized !== `${base}/mcp`) {
      throw new BadRequestException('Invalid resource');
    }
    return normalized;
  }

  private async issueTokenPair(opts: {
    userId: string;
    grantId: string;
    workspace: Workspace;
    scopes: string[];
    audience: string;
  }) {
    const jti = uuid7();
    const rawRefresh = randomBytes(32).toString('base64url');
    const now = new Date();
    const accessExpiresAt = new Date(
      now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000,
    );
    const refreshExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);

    const payload: JwtOAuthPayload = {
      sub: opts.userId,
      workspaceId: opts.workspace.id,
      grantId: opts.grantId,
      scope: opts.scopes.join(' '),
      aud: opts.audience,
      iss: this.domainService.getUrl(opts.workspace.hostname),
      jti,
      type: JwtType.OAUTH_ACCESS,
    };

    // the EE JwtModule sets a default `issuer`, and jsonwebtoken rejects a
    // payload that carries both `iss` and `options.issuer`. Pass the workspace
    // URL as the issuer (it matches the discovery document) and sign without
    // the duplicate claim.
    const { iss: issuer, ...claims } = payload;
    const accessToken = this.jwtService.sign(claims, {
      expiresIn: `${ACCESS_TOKEN_TTL_SECONDS}s`,
      issuer,
    });

    await this.db
      .insertInto('oauthTokens')
      .values({
        grantId: opts.grantId,
        workspaceId: opts.workspace.id,
        accessTokenJti: jti,
        refreshTokenHash: sha256Hex(rawRefresh),
        scopes: toJsonb(opts.scopes),
        accessExpiresAt,
        refreshExpiresAt,
      })
      .execute();

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: rawRefresh,
      scope: opts.scopes.join(' '),
    };
  }

  async exchangeToken(
    dto: TokenRequestDto,
    authHeader: string | undefined,
    workspace: Workspace,
  ) {
    this.ensureEnabled(workspace);
    const creds = this.extractClientCredentials(dto, authHeader);
    const audience = this.resolveAudience(dto.resource, workspace);

    if (dto.grant_type === 'authorization_code') {
      if (!dto.code || !dto.redirect_uri) {
        throw new BadRequestException('code and redirect_uri are required');
      }

      const codeRow = await this.db
        .selectFrom('oauthAuthorizationCodes')
        .selectAll()
        .where('codeHash', '=', sha256Hex(dto.code))
        .where('workspaceId', '=', workspace.id)
        .executeTakeFirst();

      if (
        !codeRow ||
        codeRow.consumedAt ||
        new Date(codeRow.expiresAt) <= new Date()
      ) {
        throw new BadRequestException('Invalid or expired authorization code');
      }

      if (
        codeRow.redirectUri !== dto.redirect_uri ||
        (creds.clientId && creds.clientId !== codeRow.clientId)
      ) {
        throw new BadRequestException('Client or redirect_uri mismatch');
      }

      const client = await this.db
        .selectFrom('oauthClients')
        .selectAll()
        .where('id', '=', codeRow.clientId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();

      if (!client) {
        throw new UnauthorizedException('OAuth client not found');
      }

      if (client.secretHash) {
        const expected = Buffer.from(client.secretHash, 'hex');
        const actual = Buffer.from(sha256Hex(creds.clientSecret ?? ''), 'hex');
        if (
          expected.length !== actual.length ||
          !timingSafeEqual(expected, actual)
        ) {
          throw new UnauthorizedException('Invalid client credentials');
        }
      }

      if (codeRow.codeChallenge) {
        if (!dto.code_verifier) {
          throw new BadRequestException('code_verifier is required');
        }
        const computed =
          codeRow.codeChallengeMethod === 'S256'
            ? sha256Base64Url(dto.code_verifier)
            : dto.code_verifier;
        if (computed !== codeRow.codeChallenge) {
          throw new BadRequestException('Invalid PKCE code_verifier');
        }
      }

      const grant = await this.db
        .selectFrom('oauthGrants')
        .selectAll()
        .where('userId', '=', codeRow.userId)
        .where('clientId', '=', codeRow.clientId)
        .where('revokedAt', 'is', null)
        .executeTakeFirst();

      if (!grant) {
        throw new UnauthorizedException('OAuth grant not found or revoked');
      }

      await this.db
        .updateTable('oauthAuthorizationCodes')
        .set({ consumedAt: new Date() })
        .where('id', '=', codeRow.id)
        .execute();

      // older rows may hold the scopes as a JSON string; fall back to the grant
      const scopes = toStringArray(
        codeRow.scopes,
        toStringArray(grant.scopes, ['read']),
      );

      return this.issueTokenPair({
        userId: codeRow.userId,
        grantId: grant.id,
        workspace,
        scopes,
        audience,
      });
    }

    if (dto.grant_type === 'refresh_token') {
      if (!dto.refresh_token) {
        throw new BadRequestException('refresh_token is required');
      }

      const tokenRow = await this.db
        .selectFrom('oauthTokens')
        .innerJoin('oauthGrants', 'oauthGrants.id', 'oauthTokens.grantId')
        .select([
          'oauthTokens.id as tokenId',
          'oauthTokens.grantId',
          'oauthTokens.scopes',
          'oauthTokens.refreshExpiresAt',
          'oauthTokens.revokedAt as tokenRevokedAt',
          'oauthTokens.rotatedAt',
          'oauthGrants.userId',
          'oauthGrants.scopes as grantScopes',
          'oauthGrants.revokedAt as grantRevokedAt',
        ])
        .where('oauthTokens.refreshTokenHash', '=', sha256Hex(dto.refresh_token))
        .where('oauthTokens.workspaceId', '=', workspace.id)
        .executeTakeFirst();

      if (!tokenRow) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      if (tokenRow.rotatedAt || tokenRow.tokenRevokedAt || tokenRow.grantRevokedAt) {
        await this.revokeGrantById(tokenRow.grantId, workspace.id);
        throw new UnauthorizedException('Refresh token already used or revoked');
      }

      if (new Date(tokenRow.refreshExpiresAt) <= new Date()) {
        throw new UnauthorizedException('Refresh token expired');
      }

      await this.db
        .updateTable('oauthTokens')
        .set({ rotatedAt: new Date(), revokedAt: new Date() })
        .where('id', '=', tokenRow.tokenId)
        .execute();

      const scopes = toStringArray(
        tokenRow.scopes,
        toStringArray(tokenRow.grantScopes, ['read']),
      );

      return this.issueTokenPair({
        userId: tokenRow.userId,
        grantId: tokenRow.grantId,
        workspace,
        scopes,
        audience,
      });
    }

    throw new BadRequestException('Unsupported grant_type');
  }

  async revokeToken(token: string, workspace: Workspace): Promise<void> {
    this.ensureEnabled(workspace);
    const now = new Date();
    const refreshHash = sha256Hex(token);

    const byRefresh = await this.db
      .updateTable('oauthTokens')
      .set({ revokedAt: now })
      .where('refreshTokenHash', '=', refreshHash)
      .where('workspaceId', '=', workspace.id)
      .returning('grantId')
      .executeTakeFirst();

    if (byRefresh) {
      await this.revokeGrantById(byRefresh.grantId, workspace.id);
      return;
    }

    try {
      const decoded = this.jwtService.decode(token) as Partial<JwtOAuthPayload> | null;
      if (decoded?.jti) {
        await this.db
          .updateTable('oauthTokens')
          .set({ revokedAt: now })
          .where('accessTokenJti', '=', decoded.jti)
          .where('workspaceId', '=', workspace.id)
          .execute();
      }
    } catch {
      // RFC 7009 returns 200 OK even for unrecognized tokens
    }
  }

  async listGrants(user: User, workspace: Workspace) {
    this.ensureEnabled(workspace);

    const rows = await this.db
      .selectFrom('oauthGrants')
      .innerJoin('oauthClients', 'oauthClients.id', 'oauthGrants.clientId')
      .select([
        'oauthGrants.id',
        'oauthClients.name as clientName',
        'oauthClients.redirectUris',
        'oauthGrants.scopes',
        'oauthGrants.createdAt',
        'oauthGrants.lastUsedAt',
      ])
      .where('oauthGrants.userId', '=', user.id)
      .where('oauthGrants.workspaceId', '=', workspace.id)
      .where('oauthGrants.revokedAt', 'is', null)
      .orderBy('oauthGrants.createdAt', 'desc')
      .execute();

    return rows.map((row) => ({
      id: row.id,
      clientName: row.clientName,
      redirectUris: toStringArray(row.redirectUris),
      scopes: toStringArray(row.scopes),
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
    }));
  }

  private async revokeGrantById(grantId: string, workspaceId: string) {
    const now = new Date();
    await executeTx(this.db, async (trx) => {
      await trx
        .updateTable('oauthGrants')
        .set({ revokedAt: now, updatedAt: now })
        .where('id', '=', grantId)
        .where('workspaceId', '=', workspaceId)
        .execute();

      await trx
        .updateTable('oauthTokens')
        .set({ revokedAt: now })
        .where('grantId', '=', grantId)
        .where('workspaceId', '=', workspaceId)
        .where('revokedAt', 'is', null)
        .execute();
    });
  }

  async revokeGrant(grantId: string, user: User, workspace: Workspace) {
    this.ensureEnabled(workspace);

    const grant = await this.db
      .selectFrom('oauthGrants')
      .select(['id', 'clientId'])
      .where('id', '=', grantId)
      .where('userId', '=', user.id)
      .where('workspaceId', '=', workspace.id)
      .where('revokedAt', 'is', null)
      .executeTakeFirst();

    if (!grant) {
      throw new NotFoundException('OAuth grant not found');
    }

    await this.revokeGrantById(grant.id, workspace.id);

    await this.auditService.log({
      event: AuditEvent.OAUTH_GRANT_REVOKED,
      resourceType: AuditResource.OAUTH_GRANT,
      resourceId: grant.id,
      metadata: { clientId: grant.clientId },
    });
  }

  @OnEvent(EventName.USER_PASSWORD_RESET)
  async handlePasswordReset(payload: { userId: string; workspaceId: string }) {
    if (!payload?.userId || !payload?.workspaceId) return;

    const grants = await this.db
      .selectFrom('oauthGrants')
      .select('id')
      .where('userId', '=', payload.userId)
      .where('workspaceId', '=', payload.workspaceId)
      .where('revokedAt', 'is', null)
      .execute();

    for (const grant of grants) {
      await this.revokeGrantById(grant.id, payload.workspaceId);
    }
  }
}
