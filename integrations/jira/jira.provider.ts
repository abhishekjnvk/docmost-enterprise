import { Injectable } from '@nestjs/common';
import {
  ConnectedEvent,
  IntegrationDefinition,
  IntegrationProvider,
  IntegrationTenantInUseError,
  LinkDescription,
  OAuthConfig,
  ProviderAccount,
  ResolveAccountOpts,
  UnfurlOpts,
  UnfurlPattern,
  UnfurlResult,
} from '../../../core/integration/registry/integration-provider.interface';
import { IntegrationRepo } from '../../../core/integration/repos/integration.repo';
import { Feature } from '../../../common/features';
import { JiraService } from './jira.service';
import {
  HOST_AGNOSTIC_PATTERNS,
  buildJiraPatterns,
  parseSiteUrl,
} from './jira-patterns';

const JIRA_SCOPES = ['read:jira-work', 'read:jira-user', 'offline_access'];

@Injectable()
export class JiraProvider extends IntegrationProvider {
  definition: IntegrationDefinition = {
    type: 'jira',
    name: 'Jira',
    description:
      'Link previews for issues in Jira Cloud and Data Center, with status and assignee',
    icon: 'jira',
    capabilities: ['oauth', 'unfurl'],
    requiresFeature: Feature.INTEGRATIONS,
    oauth: {
      authUrl: 'https://auth.atlassian.com/authorize',
      tokenUrl: 'https://auth.atlassian.com/oauth/token',
      scopes: JIRA_SCOPES,
      // Jira and Confluence share one authorization server and one app.
      credentialsKey: 'atlassian',
      // audience picks the Jira API rather than Confluence under one token.
      authParams: { audience: 'api.atlassian.com', prompt: 'consent' },
    },
    // Static patterns let a pasted link offer "Connect to Jira"; the site-aware
    // set from getUnfurlPatterns then claims context-path installs once linked.
    unfurlPatterns: HOST_AGNOSTIC_PATTERNS,
  };

  constructor(
    private readonly jiraService: JiraService,
    private readonly integrationRepo: IntegrationRepo,
  ) {
    super();
  }

  // getOAuthConfig is inherited from definition.oauth: nothing site-specific yet.
  getOAuthConfig(): OAuthConfig {
    return this.definition.oauth as OAuthConfig;
  }

  getUnfurlPatterns(settings: Record<string, any>): UnfurlPattern[] {
    return buildJiraPatterns(settings?.siteUrl);
  }

  // A Data Center install under a context path only claims links on its own host.
  getUnfurlHosts(settings: Record<string, any>): string[] {
    const base = parseSiteUrl(settings?.siteUrl);
    return base ? [base.hostname] : [];
  }

  async resolveAccount(opts: ResolveAccountOpts): Promise<ProviderAccount> {
    return this.jiraService.getAccount(opts.accessToken);
  }

  // Atlassian returns every site the authorization covers; bind this workspace to one.
  async onConnected(opts: ConnectedEvent): Promise<void> {
    const resources = await this.jiraService.getAccessibleResources(
      opts.accessToken,
    );
    const resource =
      resources.find((item) => item.scopes?.includes('read:jira-work')) ??
      resources[0];
    if (!resource?.id) {
      throw new Error('This authorization does not cover any Jira site');
    }

    const claimed = await this.integrationRepo.findByTypeAndSettingsField(
      'jira',
      'cloudId',
      resource.id,
      opts.trx,
    );
    if (claimed && claimed.id !== opts.integrationId) {
      throw new IntegrationTenantInUseError(
        'This Jira site is already connected to another workspace',
      );
    }

    await this.integrationRepo.update(
      opts.integrationId,
      {
        settings: {
          cloudId: resource.id,
          siteUrl: resource.url,
          siteName: resource.name,
        },
      },
      opts.trx,
    );
  }

  async unfurl(opts: UnfurlOpts): Promise<UnfurlResult> {
    const cloudId = opts.settings?.cloudId;
    if (!cloudId) {
      throw new Error('The Jira site is not linked for this integration');
    }
    return this.jiraService.unfurlIssue(
      opts.accessToken,
      String(cloudId),
      opts.match[1],
      opts.url,
    );
  }

  describeLink(
    patternType: string,
    match: RegExpMatchArray,
    url: string,
  ): LinkDescription | null {
    if (patternType !== 'jira-issue') return null;
    const host = safeHost(url);
    return { title: match[1], ...(host ? { description: host } : {}) };
  }
}

function safeHost(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
