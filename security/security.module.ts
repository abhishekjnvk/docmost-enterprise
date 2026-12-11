import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { SecurityGovernanceInterceptor } from './security-governance.interceptor';

@Module({
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: SecurityGovernanceInterceptor,
    },
  ],
})
export class SecurityModule {}
