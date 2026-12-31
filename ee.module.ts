import { Module } from '@nestjs/common';
import { AccessOverviewModule } from './access-overview/access-overview.module';
import { AiModule } from './ai/ai.module';
import { AiChatModule } from './ai-chat/ai-chat.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AnnouncementModule } from './announcement/announcement.module';
import { ApiKeyModule } from './api-key/api-key.module';
import { AttachmentsEeModule } from './attachments-ee/attachments-ee.module';
import { AuditModule } from './audit/audit.module';
import { BaseModule } from './base/base.module';
import { ConfluenceImportModule } from './confluence-import/confluence-import.module';
import { CustomCssModule } from './custom-css/custom-css.module';
import { FaviconModule } from './favicon/favicon.module';
import { DocumentImportModule } from './document-import/document-import.module';
import { DocxExportModule } from './docx-export/docx-export.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { LicenceModule } from './licence/licence.module';
import { McpModule } from './mcp/mcp.module';
import { MfaModule } from './mfa/mfa.module';
import { OAuthModule } from './oauth/oauth.module';
import { PagePermissionModule } from './page-permission/page-permission.module';
import { PagePropertiesModule } from './page-properties/page-properties.module';
import { PageVerificationModule } from './page-verification/page-verification.module';
import { PdfExportModule } from './pdf-export/pdf-export.module';
import { PersonalSpaceModule } from './personal-space/personal-space.module';
import { PublicSpaceEeModule } from './public-space-ee/public-space-ee.module';
import { ScimModule } from './scim/scim.module';
import { SecurityModule } from './security/security.module';
import { SiemModule } from './siem/siem.module';
import { SsoModule } from './sso/sso.module';
import { TemplateModule } from './template/template.module';
import { TypesenseModule } from './typesense/typesense.module';

@Module({
  imports: [
    AuditModule,
    AnalyticsModule,
    SiemModule,
    SecurityModule,
    BaseModule,
    ApiKeyModule,
    PageVerificationModule,
    PagePropertiesModule,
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
    MfaModule,
    LicenceModule,
    IntegrationsModule,
    AccessOverviewModule,
    SsoModule,
    ScimModule,
    OAuthModule,
    ConfluenceImportModule,
    DocxExportModule,
    PdfExportModule,
    PublicSpaceEeModule,
    CustomCssModule,
    FaviconModule,
  ],
  exports: [
    AuditModule,
    AnalyticsModule,
    SiemModule,
    SecurityModule,
    BaseModule,
    ApiKeyModule,
    PageVerificationModule,
    PagePropertiesModule,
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
    MfaModule,
    LicenceModule,
    IntegrationsModule,
    AccessOverviewModule,
    SsoModule,
    ScimModule,
    OAuthModule,
    ConfluenceImportModule,
    DocxExportModule,
    PdfExportModule,
    PublicSpaceEeModule,
    CustomCssModule,
    FaviconModule,
  ],
})
export class EeModule {}
