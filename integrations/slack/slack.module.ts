import { Module, OnModuleInit } from '@nestjs/common';
import { IntegrationModule } from '../../../core/integration/integration.module';
import { IntegrationRegistry } from '../../../core/integration/registry/integration-registry';
import { SlackProvider } from './slack.provider';
import { SlackService } from './slack.service';

@Module({
  imports: [IntegrationModule],
  providers: [SlackProvider, SlackService],
  exports: [SlackProvider],
})
export class SlackModule implements OnModuleInit {
  constructor(
    private readonly registry: IntegrationRegistry,
    private readonly slackProvider: SlackProvider,
  ) {}

  onModuleInit() {
    this.registry.register(this.slackProvider);
  }
}
