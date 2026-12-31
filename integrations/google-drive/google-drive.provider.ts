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
import { GoogleDriveService } from './google-drive.service';
import {
  GOOGLE_DRIVE_HOSTS,
  googleDrivePatterns,
  googleFileLabel,
} from './google-drive-patterns';

const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
];

@Injectable()
export class GoogleDriveProvider extends IntegrationProvider {
  definition: IntegrationDefinition = {
    // The type matches the client's `google_docs` patterns, icon and link label.
    type: 'google_docs',
    name: 'Google Drive',
    description:
      'Link previews for Docs, Sheets, Slides, Forms and Drive files you can open',
    icon: 'google_docs',
    capabilities: ['oauth', 'unfurl'],
    requiresFeature: Feature.INTEGRATIONS,
    oauth: {
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      scopes: GOOGLE_SCOPES,
      // Google SSO uses a different app; sharing the key needs one Google app.
      credentialsKey: 'google',
      // Without both, Google returns no refresh token after the first consent.
      authParams: { access_type: 'offline', prompt: 'consent' },
    },
    unfurlPatterns: googleDrivePatterns,
  };

  constructor(private readonly googleDriveService: GoogleDriveService) {
    super();
  }

  getOAuthConfig(): OAuthConfig {
    return this.definition.oauth as OAuthConfig;
  }

  getUnfurlPatterns(): UnfurlPattern[] {
    return googleDrivePatterns;
  }

  getUnfurlHosts(): string[] {
    return GOOGLE_DRIVE_HOSTS;
  }

  async resolveAccount(opts: ResolveAccountOpts): Promise<ProviderAccount> {
    return this.googleDriveService.getAccount(opts.accessToken);
  }

  async unfurl(opts: UnfurlOpts): Promise<UnfurlResult> {
    return this.googleDriveService.unfurlFile(
      opts.accessToken,
      opts.match[1],
      opts.url,
    );
  }

  // Shown while the member has no connection yet, so it must not call Google.
  describeLink(patternType: string): LinkDescription | null {
    const label = googleFileLabel(
      patternType === 'google-doc'
        ? 'application/vnd.google-apps.document'
        : patternType === 'google-sheet'
          ? 'application/vnd.google-apps.spreadsheet'
          : patternType === 'google-slides'
            ? 'application/vnd.google-apps.presentation'
            : patternType === 'google-form'
              ? 'application/vnd.google-apps.form'
              : undefined,
    );
    return { title: label };
  }
}
