import { Module } from '@nestjs/common';
import { PageModule } from '../../core/page/page.module';
import { PagePermissionController } from './page-permission.controller';
import { PagePermissionService } from './page-permission.service';

@Module({
  imports: [PageModule],
  controllers: [PagePermissionController],
  providers: [PagePermissionService],
  exports: [PagePermissionService],
})
export class PagePermissionModule {}
