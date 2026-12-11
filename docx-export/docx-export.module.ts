import { Module } from '@nestjs/common';
import { PageModule } from '../../core/page/page.module';
import { DocxExportController } from './docx-export.controller';
import { DocxExportService } from './docx-export.service';

@Module({
  imports: [PageModule],
  controllers: [DocxExportController],
  providers: [DocxExportService],
  exports: [DocxExportService],
})
export class DocxExportModule {}
