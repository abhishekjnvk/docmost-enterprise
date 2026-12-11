import { Module } from '@nestjs/common';
import { AttachmentEeService } from './attachment-ee.service';
import { AttachmentSearchController } from './attachment-search.controller';

@Module({
  controllers: [AttachmentSearchController],
  providers: [AttachmentEeService],
  exports: [AttachmentEeService],
})
export class AttachmentsEeModule {}
