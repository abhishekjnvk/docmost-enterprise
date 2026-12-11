import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import type { StringValue } from 'ms';
import { EnvironmentService } from '../integrations/environment/environment.service';

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: (environmentService: EnvironmentService) => ({
        secret: environmentService.getAppSecret(),
        signOptions: {
          expiresIn: environmentService.getJwtTokenExpiresIn() as StringValue,
          issuer: 'Docmost',
        },
      }),
      inject: [EnvironmentService],
    }),
  ],
  exports: [JwtModule],
})
export class EeJwtModule {}
