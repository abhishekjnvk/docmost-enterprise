import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import { PageModule } from '../../core/page/page.module';
import { QueueName } from '../../integrations/queue/constants';
import { BaseController } from './base.controller';
import { BaseService } from './services/base.service';
import { BasePropertyService } from './services/base-property.service';
import { BaseViewService } from './services/base-view.service';
import { BaseRowService } from './services/base-row.service';
import { BaseCellService } from './services/base-cell.service';
import { BaseFilterService } from './services/base-filter.service';
import { BaseFormulaService } from './services/base-formula.service';
import { BaseRelationService } from './services/base-relation.service';
import { BaseRelationQueryService } from './services/base-relation-query.service';
import { BaseConversionService } from './services/base-conversion.service';
import { BaseCsvImportService } from './services/base-csv-import.service';
import { BasePasteService } from './services/base-paste.service';
import { BaseFormulaRefreshService } from './services/base-formula-refresh.service';
import { BaseQueueProcessor } from './processors/base-queue.processor';
import { BaseWsService } from './realtime/base-ws.service';
import { LocalBasesEntitlementInterceptor } from './interceptors/local-bases-entitlement.interceptor';

@Module({
  imports: [
    PageModule,
    BullModule.registerQueue({ name: QueueName.BASE_QUEUE }),
  ],
  controllers: [BaseController],
  providers: [
    BaseService,
    BasePropertyService,
    BaseViewService,
    BaseRowService,
    BaseCellService,
    BaseFilterService,
    BaseFormulaService,
    BaseRelationService,
    BaseRelationQueryService,
    BaseConversionService,
    BaseCsvImportService,
    BasePasteService,
    BaseFormulaRefreshService,
    BaseQueueProcessor,
    BaseWsService,
    {
      provide: APP_INTERCEPTOR,
      useClass: LocalBasesEntitlementInterceptor,
    },
  ],
  exports: [
    BaseService,
    BaseWsService,
    BaseRowService,
    BasePropertyService,
    BaseViewService,
  ],
})
export class BaseModule {}
