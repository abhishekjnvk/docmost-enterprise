import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PublicSpaceAppearanceInterceptor } from './public-space-appearance.interceptor';

@Module({
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: PublicSpaceAppearanceInterceptor,
    },
  ],
})
export class PublicSpaceEeModule {}
