import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PageModule } from '../../core/page/page.module';
import { BaseController } from './base.controller';
import { BaseService } from './services/base.service';
import { BasePropertyService } from './services/base-property.service';
import { BaseViewService } from './services/base-view.service';
import { BaseRowService } from './services/base-row.service';
import { BaseFilterService } from './services/base-filter.service';
import { BaseWsService } from './realtime/base-ws.service';
import { LocalBasesEntitlementInterceptor } from './interceptors/local-bases-entitlement.interceptor';

@Module({
  imports: [PageModule],
  controllers: [BaseController],
  providers: [
    BaseService,
    BasePropertyService,
    BaseViewService,
    BaseRowService,
    BaseFilterService,
    BaseWsService,
    {
      provide: APP_INTERCEPTOR,
      useClass: LocalBasesEntitlementInterceptor,
    },
  ],
  exports: [BaseService, BaseWsService],
})
export class BaseModule {}
