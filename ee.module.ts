import { Module } from '@nestjs/common';
import { NoopAuditModule } from '../integrations/audit/audit.module';
import { AiModule } from './ai/ai.module';
import { AiChatModule } from './ai-chat/ai-chat.module';
import { ApiKeyModule } from './api-key/api-key.module';
import { BaseModule } from './base/base.module';
import { McpModule } from './mcp/mcp.module';
import { PageVerificationModule } from './page-verification/page-verification.module';

@Module({
  imports: [
    NoopAuditModule,
    BaseModule,
    ApiKeyModule,
    PageVerificationModule,
    AiModule,
    AiChatModule,
    McpModule,
  ],
  exports: [
    BaseModule,
    ApiKeyModule,
    PageVerificationModule,
    AiModule,
    AiChatModule,
    McpModule,
  ],
})
export class EeModule {}
