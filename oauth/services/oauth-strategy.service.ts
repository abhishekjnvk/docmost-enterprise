import { Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { Workspace } from '@docmost/db/types/entity.types';
import { Feature } from '../../../common/features';
import { isUserDisabled } from '../../../common/helpers';
import { JwtOAuthPayload, JwtType } from '../../../core/auth/dto/jwt-payload';
import { DomainService } from '../../../integrations/environment/domain.service';
import { LicenseCheckService } from '../../../integrations/environment/license-check.service';
import { asStringArray } from '../../base/base.types';

@Injectable()
export class OAuthStrategyService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly userRepo: UserRepo,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly licenseCheckService: LicenseCheckService,
    private readonly domainService: DomainService,
  ) {}

  private isEnabled(_workspace?: Workspace | null): boolean {
    return true;
  }

  /**
   * Called dynamically by core JwtStrategy when payload.type === JwtType.OAUTH_ACCESS.
   */
  async validateOAuthToken(
    payload: JwtOAuthPayload,
    opts: { workspaceId?: string; host?: string },
  ) {
    if (
      payload?.type !== JwtType.OAUTH_ACCESS ||
      !payload.sub ||
      !payload.workspaceId ||
      !payload.grantId ||
      !payload.jti
    ) {
      throw new UnauthorizedException('Invalid OAuth access token');
    }

    if (opts.workspaceId && opts.workspaceId !== payload.workspaceId) {
      throw new UnauthorizedException('Workspace mismatch');
    }

    const workspace = await this.workspaceRepo.findById(payload.workspaceId, {
      withLicenseKey: true,
    });
    if (!workspace || workspace.deletedAt || !this.isEnabled(workspace)) {
      throw new UnauthorizedException('OAuth access is not available');
    }

    const now = new Date();
    const tokenRow = await this.db
      .selectFrom('oauthTokens')
      .innerJoin('oauthGrants', 'oauthGrants.id', 'oauthTokens.grantId')
      .select([
        'oauthTokens.id as tokenId',
        'oauthTokens.scopes as tokenScopes',
        'oauthTokens.accessExpiresAt',
        'oauthTokens.revokedAt as tokenRevokedAt',
        'oauthGrants.id as grantId',
        'oauthGrants.userId as grantUserId',
        'oauthGrants.clientId as grantClientId',
        'oauthGrants.scopes as grantScopes',
        'oauthGrants.revokedAt as grantRevokedAt',
      ])
      .where('oauthTokens.workspaceId', '=', workspace.id)
      .where('oauthTokens.accessTokenJti', '=', payload.jti)
      .where('oauthTokens.grantId', '=', payload.grantId)
      .executeTakeFirst();

    if (
      !tokenRow ||
      tokenRow.tokenRevokedAt ||
      tokenRow.grantRevokedAt ||
      tokenRow.grantUserId !== payload.sub ||
      new Date(tokenRow.accessExpiresAt) <= now
    ) {
      throw new UnauthorizedException('OAuth token revoked or expired');
    }

    // the token must be bound to this workspace: both the issuer and the aud
    // resource are derived from the workspace URL, so a token minted elsewhere
    // (or for another resource) cannot be replayed here.
    const workspaceUrl = this.domainService
      .getWorkspaceUrl(workspace)
      .replace(/\/$/, '');
    // tokens minted before custom domains were honored carry the hostname URL,
    // and both are the same workspace, so accept either while they age out
    const legacyUrl = this.domainService
      .getUrl(workspace.hostname)
      .replace(/\/$/, '');
    const acceptedIssuers = new Set([workspaceUrl, legacyUrl]);
    const acceptedAudiences = new Set([
      workspaceUrl,
      `${workspaceUrl}/mcp`,
      legacyUrl,
      `${legacyUrl}/mcp`,
    ]);

    if (
      payload.iss &&
      !acceptedIssuers.has(String(payload.iss).replace(/\/$/, ''))
    ) {
      throw new UnauthorizedException('Invalid OAuth token issuer');
    }
    if (
      payload.aud &&
      !acceptedAudiences.has(String(payload.aud).replace(/\/$/, ''))
    ) {
      throw new UnauthorizedException('Invalid OAuth token audience');
    }

    const user = await this.userRepo.findById(payload.sub, workspace.id);
    if (!user || isUserDisabled(user)) {
      throw new UnauthorizedException('User not active');
    }

    await this.db
      .updateTable('oauthGrants')
      .set({ lastUsedAt: now })
      .where('id', '=', tokenRow.grantId)
      .execute();

    const scopes =
      asStringArray(tokenRow.tokenScopes).length > 0
        ? asStringArray(tokenRow.tokenScopes)
        : asStringArray(tokenRow.grantScopes).length > 0
          ? asStringArray(tokenRow.grantScopes)
          : (payload.scope ?? '').split(/\s+/).filter(Boolean);

    return {
      user,
      workspace,
      oauth: {
        grantId: tokenRow.grantId,
        clientId: tokenRow.grantClientId,
        scopes,
      },
    };
  }
}
