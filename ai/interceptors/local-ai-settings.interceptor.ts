import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, from, switchMap } from 'rxjs';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import WorkspaceAbilityFactory from '../../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../../core/casl/interfaces/workspace-ability.type';

@Injectable()
export class LocalAiSettingsInterceptor implements NestInterceptor {
  constructor(
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (
      context.getClass()?.name !== 'WorkspaceController' ||
      context.getHandler()?.name !== 'updateWorkspace'
    ) {
      return next.handle();
    }

    const aiEnabled = process.env.LOCAL_AI_ENABLED === 'true';
    const mcpEnabled = process.env.LOCAL_MCP_ENABLED === 'true';
    if (!aiEnabled && !mcpEnabled) {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest();
    const body = req?.body;
    const authUser = req?.user?.user;
    const authWorkspace = req?.user?.workspace;
    if (!body || typeof body !== 'object' || !authUser || !authWorkspace) {
      return next.handle();
    }

    const updates: Array<{ key: string; value: boolean; bodyField: string }> =
      [];

    if (aiEnabled) {
      if (body.aiChatReadOnly !== undefined) {
        if (typeof body.aiChatReadOnly !== 'boolean') {
          throw new BadRequestException('aiChatReadOnly must be a boolean');
        }
        updates.push({
          key: 'chatReadOnly',
          value: body.aiChatReadOnly,
          bodyField: 'aiChatReadOnly',
        });
      }
      if (body.aiChatWorkspaceKnowledgeOnly !== undefined) {
        if (typeof body.aiChatWorkspaceKnowledgeOnly !== 'boolean') {
          throw new BadRequestException(
            'aiChatWorkspaceKnowledgeOnly must be a boolean',
          );
        }
        updates.push({
          key: 'chatWorkspaceKnowledgeOnly',
          value: body.aiChatWorkspaceKnowledgeOnly,
          bodyField: 'aiChatWorkspaceKnowledgeOnly',
        });
      }
    }

    if (mcpEnabled) {
      if (body.mcpEnabled !== undefined) {
        if (typeof body.mcpEnabled !== 'boolean') {
          throw new BadRequestException('mcpEnabled must be a boolean');
        }
        updates.push({
          key: 'mcp',
          value: body.mcpEnabled,
          bodyField: 'mcpEnabled',
        });
      }
      if (body.enforceMcpOauth !== undefined) {
        if (typeof body.enforceMcpOauth !== 'boolean') {
          throw new BadRequestException('enforceMcpOauth must be a boolean');
        }
        updates.push({
          key: 'enforceMcpOauth',
          value: body.enforceMcpOauth,
          bodyField: 'enforceMcpOauth',
        });
      }
    }

    if (updates.length === 0) {
      return next.handle();
    }

    const ability = this.workspaceAbility.createForUser(
      authUser,
      authWorkspace,
    );
    if (
      ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Settings)
    ) {
      throw new ForbiddenException();
    }

    return from(
      (async () => {
        for (const item of updates) {
          await this.workspaceRepo.updateAiSettings(
            authWorkspace.id,
            item.key,
            item.value,
          );
          delete body[item.bodyField];
        }
      })(),
    ).pipe(switchMap(() => next.handle()));
  }
}
