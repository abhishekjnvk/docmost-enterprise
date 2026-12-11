import { Module } from '@nestjs/common';
import { NoopAuditModule } from '../integrations/audit/audit.module';
import { ApiKeyModule } from './api-key/api-key.module';
import { BaseModule } from './base/base.module';
import { PageVerificationModule } from './page-verification/page-verification.module';

@Module({
  imports: [
    NoopAuditModule,
    BaseModule,
    ApiKeyModule,
    PageVerificationModule,
  ],
  exports: [BaseModule, ApiKeyModule, PageVerificationModule],
})
export class EeModule {}
