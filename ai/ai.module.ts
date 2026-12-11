import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { SearchModule } from '../../core/search/search.module';
import { AiController } from './ai.controller';
import { LocalAiSettingsInterceptor } from './interceptors/local-ai-settings.interceptor';
import { AiQueueProcessor } from './processors/ai-queue.processor';
import { AiProviderService } from './services/ai-provider.service';
import { AiSearchService } from './services/ai-search.service';
import { AiService } from './services/ai.service';
import { AiVectorInitService } from './services/ai-vector-init.service';

@Module({
  imports: [SearchModule],
  controllers: [AiController],
  providers: [
    AiProviderService,
    AiService,
    AiSearchService,
    AiVectorInitService,
    AiQueueProcessor,
    {
      provide: APP_INTERCEPTOR,
      useClass: LocalAiSettingsInterceptor,
    },
  ],
  exports: [AiProviderService, AiService, AiSearchService],
})
export class AiModule {}
