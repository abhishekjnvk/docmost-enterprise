import { Module } from '@nestjs/common';
import { FaviconController } from './favicon.controller';
import { FaviconService } from './favicon.service';

@Module({
  controllers: [FaviconController],
  providers: [FaviconService],
  exports: [FaviconService],
})
export class FaviconModule {}
