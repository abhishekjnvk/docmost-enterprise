import { Module } from '@nestjs/common';
import { EncryptionModule } from '../../integrations/encryption/encryption.module';
import { OutboundModule } from '../../integrations/outbound/outbound.module';
import { SiemController } from './siem.controller';
import { SiemQueueProcessor } from './siem.processor';
import { SiemService } from './siem.service';

@Module({
  imports: [EncryptionModule, OutboundModule],
  controllers: [SiemController],
  providers: [SiemService, SiemQueueProcessor],
  exports: [SiemService],
})
export class SiemModule {}
