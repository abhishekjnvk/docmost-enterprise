import { Module } from '@nestjs/common';
import { TypesenseService } from './typesense.service';
import { PageSearchService } from './services/page-search.service';
import { AttachmentSearchService } from './services/attachment-search.service';
import { SearchBackfillService } from './services/search-backfill.service';
import { SearchQueueProcessor } from './processors/search-queue.processor';

@Module({
  providers: [
    TypesenseService,
    PageSearchService,
    AttachmentSearchService,
    SearchBackfillService,
    SearchQueueProcessor,
  ],
  exports: [TypesenseService, PageSearchService, AttachmentSearchService],
})
export class TypesenseModule {}
