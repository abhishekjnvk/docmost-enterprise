import { Module } from '@nestjs/common';
import { TypesenseService } from './typesense.service';
import { PageSearchService } from './services/page-search.service';
import { SearchQueueProcessor } from './processors/search-queue.processor';

@Module({
  providers: [TypesenseService, PageSearchService, SearchQueueProcessor],
  exports: [TypesenseService, PageSearchService],
})
export class TypesenseModule {}
