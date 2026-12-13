import { Module } from '@nestjs/common';
import { CustomCssService } from './custom-css.service';

@Module({
  providers: [CustomCssService],
  exports: [CustomCssService],
})
export class CustomCssModule {}
