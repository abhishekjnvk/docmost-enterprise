import { Module, OnModuleInit } from '@nestjs/common';
import { IntegrationModule } from '../../../core/integration/integration.module';
import { IntegrationRegistry } from '../../../core/integration/registry/integration-registry';
import { JiraProvider } from './jira.provider';
import { JiraService } from './jira.service';

@Module({
  imports: [IntegrationModule],
  providers: [JiraProvider, JiraService],
  exports: [JiraProvider],
})
export class JiraModule implements OnModuleInit {
  constructor(
    private readonly registry: IntegrationRegistry,
    private readonly jiraProvider: JiraProvider,
  ) {}

  // Same registration path the core providers use, so one registry serves both.
  onModuleInit() {
    this.registry.register(this.jiraProvider);
  }
}
