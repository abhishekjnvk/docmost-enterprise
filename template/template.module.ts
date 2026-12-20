import { Module } from '@nestjs/common';
import { PageModule } from '../../core/page/page.module';
import { TemplateController } from './template.controller';
import { TemplateService } from './template.service';
import { TemplateAccessService } from './services/template-access.service';

@Module({
  imports: [PageModule],
  controllers: [TemplateController],
  providers: [TemplateService, TemplateAccessService],
  exports: [TemplateService, TemplateAccessService],
})
export class TemplateModule {}
