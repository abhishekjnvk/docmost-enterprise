import { Module } from '@nestjs/common';
import { TokenModule } from '../../core/auth/token.module';
import { EncryptionModule } from '../../integrations/encryption/encryption.module';
import { EeJwtModule } from '../ee-jwt.module';
import { MfaController } from './mfa.controller';
import { MfaService } from './services/mfa.service';

@Module({
  imports: [TokenModule, EncryptionModule, EeJwtModule],
  controllers: [MfaController],
  providers: [MfaService],
  exports: [MfaService],
})
export class MfaModule {}
