import { Injectable } from '@nestjs/common';
import {
  ConnectedEvent,
  IdentityLinkEvent,
  IntegrationDefinition,
  IntegrationProvider,
  IntegrationTenantInUseError,
  LinkDescription,
  OAuthConfig,
  ProviderAccount,
  ResolvedIdentity,
  ResolveAccountOpts,
  UnfurlOpts,
  UnfurlPattern,
  UnfurlResult,
} from '../../../core/integration/registry/integration-provider.interface';
import { IntegrationRepo } from '../../../core/integration/repos/integration.repo';
import { Feature } from '../../../common/features';
import { SlackService } from './slack.service';
import { slackPatterns, slackTeamHost, slackTs } from './slack-patterns';

// Enough to card a message and read its channel; no write scopes.
const BOT_SCOPES = [
  'channels:read',
  'channels:history',
  'groups:read',
  'groups:history',
  'im:read',
  'mpim:read',
  'users:read',
  'team:read',
];

const IDENTITY_SCOPES = ['openid', 'email', 'profile'];

@Injectable()
export class SlackProvider extends IntegrationProvider {
  definition: IntegrationDefinition = {
    type: 'slack',
    name: 'Slack',
    description: 'Link previews for Slack messages and channels',
    icon: 'slack',
    capabilities: ['oauth', 'unfurl'],
    requiresFeature: Feature.INTEGRATIONS,
    oauth: {
      authUrl: 'https://slack.com/oauth/v2/authorize',
      tokenUrl: 'https://slack.com/api/oauth.v2.access',
      scopes: BOT_SCOPES,
      // One shared bot connection per workspace, plus a per-member identity link.
      connectionScope: 'workspace',
      identity: {
        authUrl: 'https://slack.com/openid/connect/authorize',
        tokenUrl: 'https://slack.com/api/openid.connect.token',
        scopes: IDENTITY_SCOPES,
      },
    },
    unfurlPatterns: slackPatterns,
  };

  constructor(
    private readonly slackService: SlackService,
    private readonly integrationRepo: IntegrationRepo,
  ) {
    super();
  }

  // Pins the identity flow to the workspace's own Slack team.
  getOAuthConfig(settings: Record<string, any>): OAuthConfig {
    const base = this.definition.oauth as OAuthConfig;
    const identity = base.identity as OAuthConfig['identity'];
    const teamId = settings?.teamId;
    if (!identity || !teamId) return base;
    return {
      ...base,
      identity: { ...identity, authParams: { team: String(teamId) } },
    };
  }

  getUnfurlPatterns(): UnfurlPattern[] {
    return slackPatterns;
  }

  async resolveAccount(opts: ResolveAccountOpts): Promise<ProviderAccount> {
    return this.slackService.getAccount(opts.accessToken);
  }

  resolveIdentity(opts: IdentityLinkEvent): Promise<ResolvedIdentity> {
    return Promise.resolve(this.slackService.resolveIdentity(opts.tokenResponse));
  }

  // The bot token belongs to one Slack team; that team maps to one workspace.
  async onConnected(opts: ConnectedEvent): Promise<void> {
    const team = opts.metadata?.team;
    const teamId = team?.id;
    if (!teamId) {
      throw new Error('Slack did not report a team for this installation');
    }

    const claimed = await this.integrationRepo.findByTypeAndSettingsField(
      'slack',
      'teamId',
      String(teamId),
      opts.trx,
    );
    if (claimed && claimed.id !== opts.integrationId) {
      throw new IntegrationTenantInUseError(
        'This Slack workspace is already connected to another workspace',
      );
    }

    await this.integrationRepo.update(
      opts.integrationId,
      {
        settings: {
          teamId: String(teamId),
          teamName: team?.name ? String(team.name) : null,
          botUserId: opts.metadata?.bot_user_id
            ? String(opts.metadata.bot_user_id)
            : null,
        },
      },
      opts.trx,
    );
  }

  async unfurl(opts: UnfurlOpts): Promise<UnfurlResult> {
    const settings = opts.settings ?? {};
    if (opts.patternType === 'slack-channel') {
      return this.slackService.unfurlChannel({
        accessToken: opts.accessToken,
        integrationId: opts.integrationId,
        userId: opts.userId,
        channel: opts.match[1],
        url: opts.url,
        settings,
      });
    }
    if (opts.patternType === 'slack-message') {
      return this.slackService.unfurlMessage({
        accessToken: opts.accessToken,
        integrationId: opts.integrationId,
        userId: opts.userId,
        channel: opts.match[1],
        ts: slackTs(opts.match[2]),
        url: opts.url,
        settings,
      });
    }
    throw new Error(`Unknown Slack pattern type: ${opts.patternType}`);
  }

  describeLink(
    patternType: string,
    match: RegExpMatchArray,
    url: string,
  ): LinkDescription | null {
    const host = slackTeamHost(url);
    if (patternType === 'slack-message') {
      return { title: 'Slack message', ...(host ? { description: host } : {}) };
    }
    if (patternType === 'slack-channel') {
      return { title: 'Slack channel', ...(host ? { description: host } : {}) };
    }
    return null;
  }
}
