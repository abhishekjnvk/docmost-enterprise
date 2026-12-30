import { Module } from '@nestjs/common';
import { AnalyticsCollabModule } from './analytics-collab.module';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsRetentionService } from './analytics-retention.service';
import { AnalyticsService } from './analytics.service';

@Module({
  // The API process also runs the collaboration gateway, so it needs the
  // view-counting extension registered here as well.
  imports: [AnalyticsCollabModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService, AnalyticsRetentionService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
