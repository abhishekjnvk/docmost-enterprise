import { Module, OnModuleInit } from '@nestjs/common';
import { IntegrationModule } from '../../../core/integration/integration.module';
import { IntegrationRegistry } from '../../../core/integration/registry/integration-registry';
import { GoogleDriveProvider } from './google-drive.provider';
import { GoogleDriveService } from './google-drive.service';

@Module({
  imports: [IntegrationModule],
  providers: [GoogleDriveProvider, GoogleDriveService],
  exports: [GoogleDriveProvider, GoogleDriveService],
})
export class GoogleDriveModule implements OnModuleInit {
  constructor(
    private readonly registry: IntegrationRegistry,
    private readonly googleDriveProvider: GoogleDriveProvider,
  ) {}

  onModuleInit() {
    this.registry.register(this.googleDriveProvider);
  }
}
