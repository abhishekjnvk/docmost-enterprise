import { Module, OnModuleInit } from '@nestjs/common';
import { IntegrationModule } from '../../../core/integration/integration.module';
import { IntegrationRegistry } from '../../../core/integration/registry/integration-registry';
import { DropboxProvider } from './dropbox.provider';
import { DropboxService } from './dropbox.service';
import { DropboxStorageController } from './dropbox-storage.controller';

@Module({
  imports: [IntegrationModule],
  controllers: [DropboxStorageController],
  providers: [DropboxProvider, DropboxService],
  exports: [DropboxProvider],
})
export class DropboxModule implements OnModuleInit {
  constructor(
    private readonly registry: IntegrationRegistry,
    private readonly dropboxProvider: DropboxProvider,
  ) {}

  onModuleInit() {
    this.registry.register(this.dropboxProvider);
  }
}
