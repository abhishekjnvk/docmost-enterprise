import { Module } from '@nestjs/common';
import { TokenModule } from '../../core/auth/token.module';
import { EeJwtModule } from '../ee-jwt.module';
import { OAuthDiscoveryController } from './oauth-discovery.controller';
import { OAuthController } from './oauth.controller';
import { OAuthService } from './oauth.service';
import { OAuthStrategyService } from './services/oauth-strategy.service';

@Module({
  imports: [TokenModule, EeJwtModule],
  controllers: [OAuthController, OAuthDiscoveryController],
  providers: [OAuthService, OAuthStrategyService],
  exports: [OAuthService, OAuthStrategyService],
})
export class OAuthModule {}
