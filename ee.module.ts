import { Module } from '@nestjs/common';
import { NoopAuditModule } from '../integrations/audit/audit.module';
import { AiModule } from './ai/ai.module';
import { AiChatModule } from './ai-chat/ai-chat.module';
import { AnnouncementModule } from './announcement/announcement.module';
import { ApiKeyModule } from './api-key/api-key.module';
import { BaseModule } from './base/base.module';
import { McpModule } from './mcp/mcp.module';
import { PageVerificationModule } from './page-verification/page-verification.module';
import { PersonalSpaceModule } from './personal-space/personal-space.module';
import { TemplateModule } from './template/template.module';

@Module({
  imports: [
    NoopAuditModule,
    BaseModule,
    ApiKeyModule,
    PageVerificationModule,
    AiModule,
    AiChatModule,
    McpModule,
    AnnouncementModule,
    PersonalSpaceModule,
    TemplateModule,
  ],
  exports: [
    BaseModule,
    ApiKeyModule,
    PageVerificationModule,
    AiModule,
    AiChatModule,
    McpModule,
    AnnouncementModule,
    PersonalSpaceModule,
    TemplateModule,
  ],
})
export class EeModule {}
