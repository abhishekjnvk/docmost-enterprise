import { Module } from '@nestjs/common';
import { DropboxModule } from './dropbox/dropbox.module';
import { GoogleDriveModule } from './google-drive/google-drive.module';
import { JiraModule } from './jira/jira.module';
import { SlackModule } from './slack/slack.module';

/**
 * Enterprise integrations live here rather than in core/integration/providers.
 * Each feature module registers its provider into the core IntegrationRegistry
 * from onModuleInit, which is the same path github, figma and linear use.
 */
@Module({
  imports: [JiraModule, GoogleDriveModule, SlackModule, DropboxModule],
  exports: [JiraModule, GoogleDriveModule, SlackModule, DropboxModule],
})
export class IntegrationsModule {}
