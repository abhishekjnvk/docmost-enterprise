import { Module } from '@nestjs/common';
import { ImportModule } from '../../integrations/import/import.module';
import { ConfluenceImportService } from './confluence-import.service';

@Module({
  imports: [ImportModule],
  providers: [ConfluenceImportService],
  exports: [ConfluenceImportService],
})
export class ConfluenceImportModule {}
