import { Module } from '@nestjs/common';
import { TokenModule } from '../../core/auth/token.module';
import { WorkspaceModule } from '../../core/workspace/workspace.module';
import { EncryptionModule } from '../../integrations/encryption/encryption.module';
import { EeJwtModule } from '../ee-jwt.module';
import { MfaModule } from '../mfa/mfa.module';
import { SsoController } from './sso.controller';
import { SsoService } from './sso.service';

@Module({
  imports: [TokenModule, WorkspaceModule, EncryptionModule, MfaModule, EeJwtModule],
  controllers: [SsoController],
  providers: [SsoService],
  exports: [SsoService],
})
export class SsoModule {}
