import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { GroupRepo } from '@docmost/db/repos/group/group.repo';
import { GroupUserRepo } from '@docmost/db/repos/group/group-user.repo';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { AuthProvider, User, Workspace } from '@docmost/db/types/entity.types';
import { SAML } from '@node-saml/passport-saml';
import { FastifyReply, FastifyRequest } from 'fastify';
import { Client as LdapClient } from 'ldapts';
import { randomBytes } from 'node:crypto';
import { v7 as uuid7 } from 'uuid';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import { Feature } from '../../common/features';
import { isUserDisabled } from '../../common/helpers';
import {
  getWorkspaceDefaultLocale,
  getWorkspaceDefaultPageEditMode,
} from '../../core/workspace/workspace.util';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import { WorkspaceService } from '../../core/workspace/services/workspace.service';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import {
  EncryptionPurpose,
  EncryptionService,
} from '../../integrations/encryption/encryption.service';
import { DomainService } from '../../integrations/environment/domain.service';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { MfaService } from '../mfa/services/mfa.service';
import { asJsonObject } from '../base/base.types';
import {
  CreateSsoProviderDto,
  LdapLoginDto,
  UpdateSsoProviderDto,
} from './dto/sso.dto';

const SSO_STATE_COOKIE = 'ssoState';

type SsoStatePayload = {
  state: string;
  providerId: string;
  workspaceId: string;
  type: string;
  redirect: string;
  codeVerifier?: string;
  nonce?: string;
};

function sanitizeRedirect(raw?: string): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) {
    return '/';
  }
  return raw;
}

@Injectable()
export class SsoService {
  private readonly logger = new Logger(SsoService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly userRepo: UserRepo,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly workspaceService: WorkspaceService,
    private readonly groupRepo: GroupRepo,
    private readonly groupUserRepo: GroupUserRepo,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly jwtService: JwtService,
    private readonly encryptionService: EncryptionService,
    private readonly domainService: DomainService,
    private readonly environmentService: EnvironmentService,
    private readonly licenseCheckService: LicenseCheckService,
    private readonly mfaService: MfaService,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  private isSsoEnabled(_workspace?: Workspace | null, _type?: string): boolean {
    return true;
  }

  private ensureCanManage(user: User, workspace: Workspace, type?: string) {
    if (!this.isSsoEnabled(workspace, type)) {
      throw new ForbiddenException('This feature requires a valid license');
    }
    const ability = this.workspaceAbility.createForUser(user, workspace);
    if (
      ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Settings)
    ) {
      throw new ForbiddenException();
    }
  }

  private encryptSecret(val?: string | null): string | null | undefined {
    if (val === undefined) return undefined;
    if (val === null || val === '') return null;
    return this.encryptionService.encrypt(
      val,
      EncryptionPurpose.INTEGRATION_TOKENS,
    );
  }

  private decryptSecret(stored?: string | null): string | undefined {
    if (!stored) return undefined;
    try {
      return this.encryptionService.decrypt(
        stored,
        EncryptionPurpose.INTEGRATION_TOKENS,
      );
    } catch {
      return stored;
    }
  }

  private toResponse(provider: AuthProvider) {
    return {
      ...provider,
      providerId: provider.id,
      oidcClientSecret: provider.oidcClientSecret ? '••••••••' : '',
      ldapBindPassword: provider.ldapBindPassword ? '••••••••' : '',
    };
  }

  async getProviderInfo(
    providerId: string | undefined,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManage(user, workspace);
    const query = this.db
      .selectFrom('authProviders')
      .selectAll()
      .where('workspaceId', '=', workspace.id)
      .where('deletedAt', 'is', null)
      .$if(Boolean(providerId), (qb) => qb.where('id', '=', providerId!));

    const provider = await query.executeTakeFirst();
    if (!provider) {
      throw new NotFoundException('SSO provider not found');
    }
    return this.toResponse(provider);
  }

  async listProviders(
    pagination: PaginationOptions,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManage(user, workspace);
    const baseQuery = this.db
      .selectFrom('authProviders')
      .selectAll()
      .where('workspaceId', '=', workspace.id)
      .where('deletedAt', 'is', null);

    const paginated = await executeWithCursorPagination(
      this.db.selectFrom(baseQuery.as('sub')).selectAll('sub'),
      {
        perPage: pagination?.limit ?? 50,
        cursor: pagination?.cursor,
        beforeCursor: pagination?.beforeCursor,
        fields: [{ expression: 'sub.createdAt', direction: 'desc', key: 'createdAt' }],
        parseCursor: (c) => ({ createdAt: new Date(c.createdAt) }),
      },
    );

    return {
      ...paginated,
      items: paginated.items.map((p) => this.toResponse(p)),
    };
  }

  async createProvider(
    dto: CreateSsoProviderDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManage(user, workspace, dto.type);

    const created = await this.db
      .insertInto('authProviders')
      .values({
        name: dto.name,
        type: dto.type,
        samlUrl: dto.samlUrl ?? null,
        samlCertificate: dto.samlCertificate ?? null,
        oidcIssuer: dto.oidcIssuer ?? null,
        oidcClientId: dto.oidcClientId ?? null,
        oidcClientSecret: this.encryptSecret(dto.oidcClientSecret) ?? null,
        ldapUrl: dto.ldapUrl ?? null,
        ldapBindDn: dto.ldapBindDn ?? null,
        ldapBindPassword: this.encryptSecret(dto.ldapBindPassword) ?? null,
        ldapBaseDn: dto.ldapBaseDn ?? null,
        ldapUserSearchFilter: dto.ldapUserSearchFilter ?? null,
        ldapUserAttributes: dto.ldapUserAttributes ?? {},
        ldapTlsEnabled: dto.ldapTlsEnabled ?? false,
        ldapTlsCaCert: dto.ldapTlsCaCert ?? null,
        allowSignup: dto.allowSignup ?? false,
        isEnabled: dto.isEnabled ?? false,
        groupSync: dto.groupSync ?? false,
        creatorId: user.id,
        workspaceId: workspace.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.auditService.log({
      event: AuditEvent.SSO_PROVIDER_CREATED,
      resourceType: AuditResource.SSO_PROVIDER,
      resourceId: created.id,
      metadata: { name: created.name, type: created.type },
    });

    return this.toResponse(created);
  }

  async updateProvider(
    dto: UpdateSsoProviderDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManage(user, workspace);

    const existing = await this.db
      .selectFrom('authProviders')
      .selectAll()
      .where('id', '=', dto.providerId)
      .where('workspaceId', '=', workspace.id)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!existing) {
      throw new NotFoundException('SSO provider not found');
    }

    const updateValues: Record<string, any> = { updatedAt: new Date() };
    const copyFields = [
      'name',
      'samlUrl',
      'samlCertificate',
      'oidcIssuer',
      'oidcClientId',
      'ldapUrl',
      'ldapBindDn',
      'ldapBaseDn',
      'ldapUserSearchFilter',
      'ldapUserAttributes',
      'ldapTlsEnabled',
      'ldapTlsCaCert',
      'allowSignup',
      'isEnabled',
      'groupSync',
    ] as const;

    for (const field of copyFields) {
      if (dto[field] !== undefined) {
        updateValues[field] = dto[field];
      }
    }

    if (
      dto.oidcClientSecret !== undefined &&
      dto.oidcClientSecret !== '••••••••'
    ) {
      updateValues.oidcClientSecret = this.encryptSecret(dto.oidcClientSecret);
    }
    if (
      dto.ldapBindPassword !== undefined &&
      dto.ldapBindPassword !== '••••••••'
    ) {
      updateValues.ldapBindPassword = this.encryptSecret(dto.ldapBindPassword);
    }

    const updated = await this.db
      .updateTable('authProviders')
      .set(updateValues)
      .where('id', '=', existing.id)
      .where('workspaceId', '=', workspace.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.auditService.log({
      event: AuditEvent.SSO_PROVIDER_UPDATED,
      resourceType: AuditResource.SSO_PROVIDER,
      resourceId: updated.id,
      metadata: { name: updated.name, type: updated.type, isEnabled: updated.isEnabled },
    });

    return this.toResponse(updated);
  }

  async deleteProvider(providerId: string, user: User, workspace: Workspace) {
    this.ensureCanManage(user, workspace);

    const existing = await this.db
      .selectFrom('authProviders')
      .selectAll()
      .where('id', '=', providerId)
      .where('workspaceId', '=', workspace.id)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!existing) {
      throw new NotFoundException('SSO provider not found');
    }

    await executeTx(this.db, async (trx) => {
      await trx
        .updateTable('authProviders')
        .set({ deletedAt: new Date(), isEnabled: false, updatedAt: new Date() })
        .where('id', '=', existing.id)
        .execute();

      const remainingEnabled = await trx
        .selectFrom('authProviders')
        .select('id')
        .where('workspaceId', '=', workspace.id)
        .where('isEnabled', '=', true)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();

      if (!remainingEnabled && workspace.enforceSso) {
        await this.workspaceRepo.updateWorkspace(
          { enforceSso: false },
          workspace.id,
          trx,
        );
      }
    });

    await this.auditService.log({
      event: AuditEvent.SSO_PROVIDER_DELETED,
      resourceType: AuditResource.SSO_PROVIDER,
      resourceId: existing.id,
      metadata: { name: existing.name, type: existing.type },
    });
  }

  private errorRedirect(
    res: FastifyReply,
    workspace: Workspace,
    code: string,
  ) {
    const baseUrl = this.domainService.getUrl(workspace.hostname);
    return res.redirect(
      `${baseUrl}/sso/error?code=${encodeURIComponent(code)}`,
      302,
    );
  }

  private signStateCookie(
    res: FastifyReply,
    payload: SsoStatePayload,
  ): void {
    const token = this.jwtService.sign(payload, { expiresIn: '10m' });
    res.setCookie(SSO_STATE_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      expires: new Date(Date.now() + 10 * 60 * 1000),
      secure: this.environmentService.isHttps(),
    });
  }

  private async verifyStateCookie(
    req: FastifyRequest,
  ): Promise<SsoStatePayload | null> {
    const raw = (req as any).cookies?.[SSO_STATE_COOKIE];
    if (!raw) return null;
    try {
      return await this.jwtService.verifyAsync<SsoStatePayload>(raw, {
        secret: this.environmentService.getAppSecret(),
      });
    } catch {
      return null;
    }
  }

  private createSamlInstance(provider: AuthProvider, workspace: Workspace) {
    const baseUrl = this.domainService.getUrl(workspace.hostname);
    return new SAML({
      entryPoint: provider.samlUrl!,
      idpCert: provider.samlCertificate!,
      issuer: `${baseUrl}/api/sso/saml/${provider.id}/login`,
      callbackUrl: `${baseUrl}/api/sso/saml/${provider.id}/callback`,
      wantAuthnResponseSigned: false,
      wantAssertionsSigned: Boolean(provider.samlCertificate),
    });
  }

  async initiateLogin(opts: {
    type: string;
    providerId?: string;
    workspace: Workspace;
    redirect?: string;
    res: FastifyReply;
  }) {
    const { type, providerId, workspace, res } = opts;
    if (!this.isSsoEnabled(workspace, type)) {
      return this.errorRedirect(res, workspace, 'feature_unavailable');
    }

    const provider = await this.db
      .selectFrom('authProviders')
      .selectAll()
      .where('workspaceId', '=', workspace.id)
      .where('type', '=', type)
      .$if(Boolean(providerId), (qb) => qb.where('id', '=', providerId!))
      .where('isEnabled', '=', true)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!provider) {
      return this.errorRedirect(res, workspace, 'provider_disabled');
    }

    const baseUrl = this.domainService.getUrl(workspace.hostname);
    const state = randomBytes(16).toString('hex');
    const redirect = sanitizeRedirect(opts.redirect);

    try {
      if (type === 'saml') {
        const saml = this.createSamlInstance(provider, workspace);
        this.signStateCookie(res, {
          state,
          providerId: provider.id,
          workspaceId: workspace.id,
          type,
          redirect,
        });
        const url = await saml.getAuthorizeUrlAsync(state, undefined, {});
        return res.redirect(url, 302);
      }

      if (type === 'oidc') {
        const oidc = await import('openid-client');
        const secret = this.decryptSecret(provider.oidcClientSecret);
        const config = await oidc.discovery(
          new URL(provider.oidcIssuer!),
          provider.oidcClientId!,
          secret,
        );
        const codeVerifier = oidc.randomPKCECodeVerifier();
        const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
        const nonce = oidc.randomNonce();

        this.signStateCookie(res, {
          state,
          providerId: provider.id,
          workspaceId: workspace.id,
          type,
          redirect,
          codeVerifier,
          nonce,
        });

        const url = oidc.buildAuthorizationUrl(config, {
          redirect_uri: `${baseUrl}/api/sso/oidc/${provider.id}/callback`,
          scope: 'openid email profile',
          state,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          nonce,
        });
        return res.redirect(url.toString(), 302);
      }

      if (type === 'google') {
        const clientId =
          provider.oidcClientId || process.env.GOOGLE_CLIENT_ID || '';
        if (!clientId) {
          return this.errorRedirect(res, workspace, 'provider_disabled');
        }
        this.signStateCookie(res, {
          state,
          providerId: provider.id,
          workspaceId: workspace.id,
          type,
          redirect,
        });
        const params = new URLSearchParams({
          client_id: clientId,
          redirect_uri: `${baseUrl}/api/sso/google/callback`,
          response_type: 'code',
          scope: 'openid email profile',
          state,
          access_type: 'offline',
          prompt: 'select_account',
        });
        return res.redirect(
          `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
          302,
        );
      }
    } catch (err) {
      this.logger.error(`Failed to initiate ${type} SSO login`, err);
      return this.errorRedirect(res, workspace, 'sso_failed');
    }

    return this.errorRedirect(res, workspace, 'provider_disabled');
  }

  async handleCallback(opts: {
    type: string;
    providerId?: string;
    req: FastifyRequest;
    res: FastifyReply;
    workspace: Workspace;
  }) {
    const { type, providerId, req, res, workspace } = opts;
    const savedState = await this.verifyStateCookie(req);
    res.clearCookie(SSO_STATE_COOKIE, { path: '/' });

    if (!savedState || savedState.workspaceId !== workspace.id) {
      return this.errorRedirect(res, workspace, 'session_expired');
    }

    const query = (req.query as Record<string, string>) ?? {};
    const body = (req.body as Record<string, any>) ?? {};
    const returnedState = query.state || body.RelayState;
    if (type !== 'saml' && returnedState !== savedState.state) {
      return this.errorRedirect(res, workspace, 'session_expired');
    }

    const effectiveProviderId = providerId || savedState.providerId;
    const provider = await this.db
      .selectFrom('authProviders')
      .selectAll()
      .where('id', '=', effectiveProviderId)
      .where('workspaceId', '=', workspace.id)
      .where('isEnabled', '=', true)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!provider) {
      return this.errorRedirect(res, workspace, 'provider_disabled');
    }

    const baseUrl = this.domainService.getUrl(workspace.hostname);
    let email = '';
    let name = '';
    let providerUserId = '';
    let externalGroups: string[] = [];

    try {
      if (type === 'saml') {
        const saml = this.createSamlInstance(provider, workspace);
        const { profile } = await saml.validatePostResponseAsync({
          SAMLResponse: body.SAMLResponse,
        });
        providerUserId = String(profile?.nameID || profile?.email || '');
        email = String(
          profile?.email ||
            profile?.mail ||
            (profile as any)?.[
              'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'
            ] ||
            profile?.nameID ||
            '',
        ).trim();
        name = String(
          profile?.firstName ||
            (profile as any)?.displayName ||
            (profile as any)?.cn ||
            email.split('@')[0] ||
            '',
        ).trim();
        const rawGroups = (profile as any)?.groups;
        if (Array.isArray(rawGroups)) {
          externalGroups = rawGroups.map(String);
        }
      } else if (type === 'oidc') {
        const oidc = await import('openid-client');
        const secret = this.decryptSecret(provider.oidcClientSecret);
        const config = await oidc.discovery(
          new URL(provider.oidcIssuer!),
          provider.oidcClientId!,
          secret,
        );
        const currentUrl = new URL(`${baseUrl}${req.url}`);
        const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
          pkceCodeVerifier: savedState.codeVerifier,
          expectedState: savedState.state,
          expectedNonce: savedState.nonce,
        });
        const claims = tokens.claims();
        providerUserId = String(claims?.sub ?? '');
        email = String(claims?.email ?? '').trim();
        name = String(claims?.name ?? email.split('@')[0] ?? '').trim();
        if (Array.isArray(claims?.groups)) {
          externalGroups = (claims.groups as any[]).map(String);
        }
      } else if (type === 'google') {
        const code = query.code;
        const clientId =
          provider.oidcClientId || process.env.GOOGLE_CLIENT_ID || '';
        const clientSecret =
          this.decryptSecret(provider.oidcClientSecret) ||
          process.env.GOOGLE_CLIENT_SECRET ||
          '';
        if (!code || !clientId || !clientSecret) {
          return this.errorRedirect(res, workspace, 'sso_failed');
        }
        const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: `${baseUrl}/api/sso/google/callback`,
            grant_type: 'authorization_code',
          }).toString(),
        });
        if (!tokenResp.ok) {
          return this.errorRedirect(res, workspace, 'sso_failed');
        }
        const tokenData: any = await tokenResp.json();
        const profileResp = await fetch(
          'https://www.googleapis.com/oauth2/v3/userinfo',
          {
            headers: { Authorization: `Bearer ${tokenData.access_token}` },
          },
        );
        if (!profileResp.ok) {
          return this.errorRedirect(res, workspace, 'sso_failed');
        }
        const profile: any = await profileResp.json();
        providerUserId = String(profile.sub ?? '');
        email = String(profile.email ?? '').trim();
        name = String(profile.name ?? email.split('@')[0] ?? '').trim();
      }
    } catch (err) {
      this.logger.error(`SSO callback error for ${type}`, err);
      return this.errorRedirect(res, workspace, 'sso_failed');
    }

    const result = await this.completeSsoLogin({
      workspace,
      provider,
      providerUserId,
      email,
      name,
      externalGroups,
      res,
    });

    if ('errorCode' in result) {
      return this.errorRedirect(res, workspace, result.errorCode);
    }

    if (result.requiresMfa) {
      const mfaPath = result.requiresMfaSetup ? '/login/mfa/setup' : '/login/mfa';
      return res.redirect(`${baseUrl}${mfaPath}`, 302);
    }

    return res.redirect(`${baseUrl}${savedState.redirect || '/'}`, 302);
  }

  async ldapLogin(
    providerId: string,
    dto: LdapLoginDto,
    workspace: Workspace,
    res: FastifyReply,
  ) {
    if (!this.isSsoEnabled(workspace, 'ldap')) {
      throw new ForbiddenException('This feature requires a valid license');
    }

    const provider = await this.db
      .selectFrom('authProviders')
      .selectAll()
      .where('id', '=', providerId)
      .where('workspaceId', '=', workspace.id)
      .where('type', '=', 'ldap')
      .where('isEnabled', '=', true)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!provider || !provider.ldapUrl || !provider.ldapBaseDn) {
      throw new UnauthorizedException('LDAP provider is not available');
    }

    const tlsOptions = provider.ldapTlsEnabled
      ? {
          ...(provider.ldapTlsCaCert ? { ca: [provider.ldapTlsCaCert] } : {}),
          rejectUnauthorized: Boolean(provider.ldapTlsCaCert),
        }
      : undefined;

    const client = new LdapClient({
      url: provider.ldapUrl,
      ...(tlsOptions ? { tlsOptions } : {}),
    });

    try {
      const bindPassword = this.decryptSecret(provider.ldapBindPassword);
      if (provider.ldapBindDn && bindPassword) {
        await client.bind(provider.ldapBindDn, bindPassword);
      }

      const escapedUser = dto.username.replace(/[\\*()]/g, '');
      const filterTemplate =
        provider.ldapUserSearchFilter || '(mail={{username}})';
      const filter = filterTemplate
        .replace(/\{\{username\}\}/g, escapedUser)
        .replace(/%s/g, escapedUser);

      const { searchEntries } = await client.search(provider.ldapBaseDn, {
        filter,
        scope: 'sub',
      });

      const entry = searchEntries?.[0];
      if (!entry?.dn) {
        throw new UnauthorizedException('Invalid LDAP credentials');
      }

      await client.bind(entry.dn, dto.password);

      const attrs = asJsonObject(
        provider.ldapUserAttributes,
      ) as Record<string, string>;
      const emailAttr = attrs.email || 'mail';
      const nameAttr = attrs.name || 'cn';
      const email = String(entry[emailAttr] || dto.username || '').trim();
      const name = String(entry[nameAttr] || email.split('@')[0] || '').trim();
      const providerUserId = String(entry.uid || entry.entryUUID || entry.dn);
      const memberOf = Array.isArray(entry.memberOf)
        ? entry.memberOf.map(String)
        : entry.memberOf
          ? [String(entry.memberOf)]
          : [];

      const outcome = await this.completeSsoLogin({
        workspace,
        provider,
        providerUserId,
        email,
        name,
        externalGroups: memberOf,
        res,
      });

      if ('errorCode' in outcome) {
        throw new UnauthorizedException(outcome.errorCode);
      }

      if (outcome.requiresMfa) {
        return {
          userHasMfa: outcome.userHasMfa,
          requiresMfaSetup: outcome.requiresMfaSetup,
          isMfaEnforced: outcome.isMfaEnforced,
        };
      }

      return { success: true };
    } catch (err) {
      if (err instanceof UnauthorizedException || err instanceof ForbiddenException) {
        throw err;
      }
      this.logger.warn(`LDAP authentication failed for provider ${providerId}`, err);
      throw new UnauthorizedException('Invalid LDAP credentials');
    } finally {
      await client.unbind().catch(() => undefined);
    }
  }

  async completeSsoLogin(opts: {
    workspace: Workspace;
    provider: AuthProvider;
    providerUserId: string;
    email: string;
    name: string;
    externalGroups: string[];
    res: FastifyReply;
  }): Promise<
    | { errorCode: string }
    | {
        requiresMfa: boolean;
        userHasMfa: boolean;
        requiresMfaSetup: boolean;
        isMfaEnforced: boolean;
      }
  > {
    const email = opts.email.toLowerCase().trim();
    if (!email) {
      return { errorCode: 'email_missing' };
    }

    const emailDomains = opts.workspace.emailDomains ?? [];
    if (emailDomains.length > 0) {
      const domain = email.split('@')[1];
      if (!emailDomains.map((d) => d.toLowerCase()).includes(domain)) {
        return { errorCode: 'email_domain_not_allowed' };
      }
    }

    const providerUserId = opts.providerUserId || email;

    const linkedAccount = await this.db
      .selectFrom('authAccounts')
      .selectAll()
      .where('authProviderId', '=', opts.provider.id)
      .where('providerUserId', '=', providerUserId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    let user: User | undefined;

    if (linkedAccount) {
      user = await this.userRepo.findById(
        linkedAccount.userId,
        opts.workspace.id,
      );
      if (user && email && user.email.toLowerCase() !== email) {
        const byEmail = await this.userRepo.findByEmail(
          email,
          opts.workspace.id,
        );
        if (byEmail && byEmail.id !== user.id) {
          return { errorCode: 'identity_mismatch' };
        }
      }
    } else {
      user = await this.userRepo.findByEmail(email, opts.workspace.id);
      if (user) {
        const existingForUser = await this.db
          .selectFrom('authAccounts')
          .select('id')
          .where('userId', '=', user.id)
          .where('authProviderId', '=', opts.provider.id)
          .where('deletedAt', 'is', null)
          .executeTakeFirst();
        if (!existingForUser) {
          await this.db
            .insertInto('authAccounts')
            .values({
              userId: user.id,
              providerUserId,
              authProviderId: opts.provider.id,
              workspaceId: opts.workspace.id,
            })
            .execute();
        }
      }
    }

    if (!user) {
      if (!opts.provider.allowSignup) {
        return { errorCode: 'signup_disabled' };
      }

      user = await executeTx(this.db, async (trx) => {
        const createdUser = await this.userRepo.insertUser(
          {
            id: uuid7(),
            name: opts.name || email.split('@')[0],
            email,
            role: 'member',
            workspaceId: opts.workspace.id,
            hasGeneratedPassword: true,
            emailVerifiedAt: new Date(),
          },
          trx,
          {
            pageEditMode: getWorkspaceDefaultPageEditMode(opts.workspace),
            locale: getWorkspaceDefaultLocale(opts.workspace),
          },
        );

        await this.workspaceService.addUserToWorkspace(
          createdUser.id,
          opts.workspace.id,
          undefined,
          trx,
        );
        await this.groupUserRepo.addUserToDefaultGroup(
          createdUser.id,
          opts.workspace.id,
          trx,
        );

        await trx
          .insertInto('authAccounts')
          .values({
            userId: createdUser.id,
            providerUserId,
            authProviderId: opts.provider.id,
            workspaceId: opts.workspace.id,
          })
          .execute();

        return createdUser;
      });
    }

    if (isUserDisabled(user)) {
      return { errorCode: 'account_deactivated' };
    }

    if (opts.provider.groupSync && opts.externalGroups.length > 0) {
      await this.syncGroups(user.id, opts.workspace.id, opts.externalGroups);
    }

    return this.mfaService.issueSsoMfaChallengeOrSession(
      user,
      opts.workspace,
      opts.res,
      `sso:${opts.provider.type}`,
    );
  }

  /**
   * Group sync mirrors the identity provider: groups it no longer lists are
   * removed from the member, so a stale mapping does not keep access alive.
   */
  private async syncGroups(
    userId: string,
    workspaceId: string,
    externalGroupNames: string[],
  ): Promise<void> {
    const syncedGroupIds = new Set<string>();

    for (const rawName of externalGroupNames) {
      const name = rawName.replace(/^CN=([^,]+).*$/i, '$1').trim();
      if (!name) continue;
      let group = await this.groupRepo.findByName(name, workspaceId);
      if (!group) {
        group = await this.groupRepo.insertGroup({
          name,
          workspaceId,
          isDefault: false,
          isExternal: true,
        });
      }
      syncedGroupIds.add(group.id);

      const existingMember = await this.db
        .selectFrom('groupUsers')
        .select('id')
        .where('groupId', '=', group.id)
        .where('userId', '=', userId)
        .executeTakeFirst();
      if (!existingMember) {
        await this.groupUserRepo.insertGroupUser({
          groupId: group.id,
          userId,
        });
      }
    }

    // Only groups that come from the provider are cleared; groups created in
    // Docmost are left alone.
    let staleQuery = this.db
      .selectFrom('groupUsers')
      .innerJoin('groups', 'groups.id', 'groupUsers.groupId')
      .select(['groupUsers.id', 'groupUsers.groupId'])
      .where('groupUsers.userId', '=', userId)
      .where('groups.workspaceId', '=', workspaceId)
      .where('groups.isExternal', '=', true);

    if (syncedGroupIds.size > 0) {
      staleQuery = staleQuery.where(
        'groupUsers.groupId',
        'not in',
        Array.from(syncedGroupIds),
      );
    }

    const staleMemberships = await staleQuery.execute();
    if (staleMemberships.length > 0) {
      await this.db
        .deleteFrom('groupUsers')
        .where(
          'id',
          'in',
          staleMemberships.map((row) => row.id),
        )
        .execute();
    }
  }
}
