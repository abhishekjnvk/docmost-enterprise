import { Module } from '@nestjs/common';
import { TokenModule } from '../../core/auth/token.module';
import { PageModule } from '../../core/page/page.module';
import { EeJwtModule } from '../ee-jwt.module';
import { PdfExportController } from './pdf-export.controller';
import { PdfExportService } from './pdf-export.service';

@Module({
  imports: [PageModule, TokenModule, EeJwtModule],
  controllers: [PdfExportController],
  providers: [PdfExportService],
  exports: [PdfExportService],
})
export class PdfExportModule {}
