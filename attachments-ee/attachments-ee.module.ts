import { Module } from '@nestjs/common';
import { TypesenseModule } from '../typesense/typesense.module';
import { AttachmentEeService } from './attachment-ee.service';
import { AttachmentSearchController } from './attachment-search.controller';

@Module({
  imports: [TypesenseModule],
  controllers: [AttachmentSearchController],
  providers: [AttachmentEeService],
  exports: [AttachmentEeService],
})
export class AttachmentsEeModule {}
