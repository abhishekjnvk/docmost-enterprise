import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, from, switchMap } from 'rxjs';
import { ShareRepo } from '@docmost/db/repos/share/share.repo';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import SpaceAbilityFactory from '../../../core/casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../../core/casl/interfaces/space-ability.type';
import WorkspaceAbilityFactory from '../../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../../core/casl/interfaces/workspace-ability.type';

@Injectable()
export class LocalAiSettingsInterceptor implements NestInterceptor {
  constructor(
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly shareRepo: ShareRepo,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly spaceAbility: SpaceAbilityFactory,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const className = context.getClass()?.name;
    const handlerName = context.getHandler()?.name;

    if (
      className === 'SpaceController' &&
      handlerName === 'updateSpace' &&
      process.env.LOCAL_SHARING_CONTROLS_ENABLED === 'true'
    ) {
      return this.interceptSpaceUpdate(context, next);
    }

    if (className !== 'WorkspaceController' || handlerName !== 'updateWorkspace') {
      return next.handle();
    }

    const aiEnabled = process.env.LOCAL_AI_ENABLED === 'true';
    const mcpEnabled = process.env.LOCAL_MCP_ENABLED === 'true';
    const personalSpacesEnabled =
      process.env.LOCAL_PERSONAL_SPACES_ENABLED === 'true';
    const templatesEnabled = process.env.LOCAL_TEMPLATES_ENABLED === 'true';
    const sharingControlsEnabled =
      process.env.LOCAL_SHARING_CONTROLS_ENABLED === 'true';

    if (
      !aiEnabled &&
      !mcpEnabled &&
      !personalSpacesEnabled &&
      !templatesEnabled &&
      !sharingControlsEnabled
    ) {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest();
    const body = req?.body;
    const authUser = req?.user?.user;
    const authWorkspace = req?.user?.workspace;
    if (!body || typeof body !== 'object' || !authUser || !authWorkspace) {
      return next.handle();
    }

    const aiUpdates: Array<{ key: string; value: boolean; bodyField: string }> =
      [];

    if (aiEnabled) {
      if (body.aiChatReadOnly !== undefined) {
        if (typeof body.aiChatReadOnly !== 'boolean') {
          throw new BadRequestException('aiChatReadOnly must be a boolean');
        }
        aiUpdates.push({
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
        aiUpdates.push({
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
        aiUpdates.push({
          key: 'mcp',
          value: body.mcpEnabled,
          bodyField: 'mcpEnabled',
        });
      }
      if (body.enforceMcpOauth !== undefined) {
        if (typeof body.enforceMcpOauth !== 'boolean') {
          throw new BadRequestException('enforceMcpOauth must be a boolean');
        }
        aiUpdates.push({
          key: 'enforceMcpOauth',
          value: body.enforceMcpOauth,
          bodyField: 'enforceMcpOauth',
        });
      }
    }

    const extraTasks: Array<() => Promise<void>> = [];

    if (personalSpacesEnabled && body.allowPersonalSpaces !== undefined) {
      if (typeof body.allowPersonalSpaces !== 'boolean') {
        throw new BadRequestException('allowPersonalSpaces must be a boolean');
      }
      const val = body.allowPersonalSpaces;
      extraTasks.push(async () => {
        await this.workspaceRepo.updateSpaceSettings(
          authWorkspace.id,
          'allowPersonal',
          val,
        );
        delete body.allowPersonalSpaces;
      });
    }

    if (templatesEnabled && body.allowMemberTemplates !== undefined) {
      if (typeof body.allowMemberTemplates !== 'boolean') {
        throw new BadRequestException('allowMemberTemplates must be a boolean');
      }
      const val = body.allowMemberTemplates;
      extraTasks.push(async () => {
        await this.workspaceRepo.updateTemplateSettings(
          authWorkspace.id,
          'allowMemberTemplates',
          val,
        );
        delete body.allowMemberTemplates;
      });
    }

    if (sharingControlsEnabled && body.disablePublicSharing !== undefined) {
      if (typeof body.disablePublicSharing !== 'boolean') {
        throw new BadRequestException('disablePublicSharing must be a boolean');
      }
      const val = body.disablePublicSharing;
      extraTasks.push(async () => {
        await this.workspaceRepo.updateSharingSettings(
          authWorkspace.id,
          'disabled',
          val,
        );
        if (val) {
          await this.shareRepo.deleteByWorkspaceId(authWorkspace.id);
        }
        delete body.disablePublicSharing;
      });
    }

    if (aiUpdates.length === 0 && extraTasks.length === 0) {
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
        for (const item of aiUpdates) {
          await this.workspaceRepo.updateAiSettings(
            authWorkspace.id,
            item.key,
            item.value,
          );
          delete body[item.bodyField];
        }
        for (const task of extraTasks) {
          await task();
        }
      })(),
    ).pipe(switchMap(() => next.handle()));
  }

  private interceptSpaceUpdate(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const body = req?.body;
    const authUser = req?.user?.user;
    const authWorkspace = req?.user?.workspace;
    if (
      !body ||
      typeof body !== 'object' ||
      body.disablePublicSharing === undefined ||
      !body.spaceId ||
      !authUser ||
      !authWorkspace
    ) {
      return next.handle();
    }

    if (typeof body.disablePublicSharing !== 'boolean') {
      throw new BadRequestException('disablePublicSharing must be a boolean');
    }

    const val = body.disablePublicSharing;
    const spaceId = String(body.spaceId);

    return from(
      (async () => {
        const ability = await this.spaceAbility.createForUser(
          authUser,
          spaceId,
        );
        if (
          ability.cannot(SpaceCaslAction.Manage, SpaceCaslSubject.Settings)
        ) {
          throw new ForbiddenException();
        }
        await this.spaceRepo.updateSharingSettings(
          spaceId,
          authWorkspace.id,
          'disabled',
          val,
        );
        if (val) {
          await this.shareRepo.deleteBySpaceId(spaceId);
        }
        delete body.disablePublicSharing;
      })(),
    ).pipe(switchMap(() => next.handle()));
  }
}
