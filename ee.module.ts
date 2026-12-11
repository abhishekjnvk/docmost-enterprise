import { Module } from '@nestjs/common';
import { NoopAuditModule } from '../integrations/audit/audit.module';
import { AiModule } from './ai/ai.module';
import { AiChatModule } from './ai-chat/ai-chat.module';
import { AnnouncementModule } from './announcement/announcement.module';
import { ApiKeyModule } from './api-key/api-key.module';
import { AttachmentsEeModule } from './attachments-ee/attachments-ee.module';
import { BaseModule } from './base/base.module';
import { DocumentImportModule } from './document-import/document-import.module';
import { McpModule } from './mcp/mcp.module';
import { PagePermissionModule } from './page-permission/page-permission.module';
import { PageVerificationModule } from './page-verification/page-verification.module';
import { PersonalSpaceModule } from './personal-space/personal-space.module';
import { TemplateModule } from './template/template.module';
import { TypesenseModule } from './typesense/typesense.module';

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
    PagePermissionModule,
    DocumentImportModule,
    AttachmentsEeModule,
    TypesenseModule,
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
    PagePermissionModule,
    DocumentImportModule,
    AttachmentsEeModule,
    TypesenseModule,
  ],
})
export class EeModule {}
