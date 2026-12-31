import { Injectable } from '@nestjs/common';
import {
  IntegrationDefinition,
  IntegrationProvider,
  LinkDescription,
  OAuthConfig,
  ProviderAccount,
  ResolveAccountOpts,
  UnfurlOpts,
  UnfurlPattern,
  UnfurlResult,
} from '../../../core/integration/registry/integration-provider.interface';
import { Feature } from '../../../common/features';
import { DropboxService } from './dropbox.service';
import { DROPBOX_HOSTS, dropboxPatterns } from './dropbox-patterns';

@Injectable()
export class DropboxProvider extends IntegrationProvider {
  definition: IntegrationDefinition = {
    type: 'dropbox',
    name: 'Dropbox',
    description:
      'Link previews and file embeds you can browse, search and insert from Dropbox',
    icon: 'dropbox',
    capabilities: ['oauth', 'unfurl', 'actions'],
    // The client gates its file browser behind the same feature key.
    requiresFeature: Feature.INTEGRATIONS_ADVANCED,
    oauth: {
      authUrl: 'https://www.dropbox.com/oauth2/authorize',
      tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
      scopes: [
        'files.metadata.read',
        'files.content.read',
        'sharing.read',
        'account_info.read',
      ],
      // Dropbox wants HTTP Basic on the token endpoint.
      clientAuth: 'basic',
      // Without it Dropbox issues only a short-lived access token.
      authParams: { token_access_type: 'offline' },
    },
    unfurlPatterns: dropboxPatterns,
  };

  constructor(private readonly dropboxService: DropboxService) {
    super();
  }

  getOAuthConfig(): OAuthConfig {
    return this.definition.oauth as OAuthConfig;
  }

  getUnfurlPatterns(): UnfurlPattern[] {
    return dropboxPatterns;
  }

  getUnfurlHosts(): string[] {
    return DROPBOX_HOSTS;
  }

  async resolveAccount(opts: ResolveAccountOpts): Promise<ProviderAccount> {
    return this.dropboxService.getAccount(opts.accessToken);
  }

  async unfurl(opts: UnfurlOpts): Promise<UnfurlResult> {
    return this.dropboxService.unfurl(opts.accessToken, opts.url);
  }

  describeLink(
    patternType: string,
    match: RegExpMatchArray,
    url: string,
  ): LinkDescription | null {
    if (patternType !== 'dropbox-item') return null;
    const host = safeHost(url);
    return { title: 'Dropbox link', ...(host ? { description: host } : {}) };
  }
}

function safeHost(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
