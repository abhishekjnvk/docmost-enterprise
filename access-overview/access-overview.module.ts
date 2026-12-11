import { Module } from '@nestjs/common';
import { AccessOverviewController } from './access-overview.controller';
import { AccessOverviewService } from './access-overview.service';

@Module({
  controllers: [AccessOverviewController],
  providers: [AccessOverviewService],
  exports: [AccessOverviewService],
})
export class AccessOverviewModule {}
