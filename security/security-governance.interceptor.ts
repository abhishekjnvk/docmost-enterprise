import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  NestInterceptor,
  NotFoundException,
} from '@nestjs/common';
import { Observable, from, switchMap } from 'rxjs';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import SpaceAbilityFactory from '../../core/casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../core/casl/interfaces/space-ability.type';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';

@Injectable()
export class SecurityGovernanceInterceptor implements NestInterceptor {
  constructor(
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly spaceAbility: SpaceAbilityFactory,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const className = context.getClass()?.name;
    const handlerName = context.getHandler()?.name;

    if (className === 'SpaceController' && handlerName === 'updateSpace') {
      return this.interceptSpaceUpdate(context, next);
    }

    if (
      className === 'WorkspaceController' &&
      handlerName === 'updateWorkspace'
    ) {
      return this.interceptWorkspaceUpdate(context, next);
    }

    return next.handle();
  }

  private interceptWorkspaceUpdate(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const body = req?.body;
    const authUser = req?.user?.user;
    const authWorkspace = req?.user?.workspace;
    if (!body || typeof body !== 'object' || !authUser || !authWorkspace) {
      return next.handle();
    }

    const scimEnabled = process.env.LOCAL_SCIM_ENABLED === 'true';
    const exportControlsEnabled =
      process.env.LOCAL_EXPORT_CONTROLS_ENABLED === 'true';
    const securitySettingsEnabled =
      process.env.LOCAL_SECURITY_SETTINGS_ENABLED === 'true';
    const retentionEnabled = process.env.LOCAL_RETENTION_ENABLED === 'true';

    const handleScim = scimEnabled && body.isScimEnabled !== undefined;
    const handleExport =
      exportControlsEnabled && body.disableExport !== undefined;
    const handleApiRestrict =
      securitySettingsEnabled && body.restrictApiToAdmins !== undefined;
    const handleRetention =
      retentionEnabled && body.trashRetentionDays !== undefined;

    if (!handleScim && !handleExport && !handleApiRestrict && !handleRetention) {
      return next.handle();
    }

    if (handleScim && typeof body.isScimEnabled !== 'boolean') {
      throw new BadRequestException('isScimEnabled must be a boolean');
    }
    if (handleExport && typeof body.disableExport !== 'boolean') {
      throw new BadRequestException('disableExport must be a boolean');
    }
    if (handleApiRestrict && typeof body.restrictApiToAdmins !== 'boolean') {
      throw new BadRequestException('restrictApiToAdmins must be a boolean');
    }
    if (
      handleRetention &&
      (typeof body.trashRetentionDays !== 'number' ||
        !Number.isInteger(body.trashRetentionDays) ||
        body.trashRetentionDays < 1 ||
        body.trashRetentionDays > 3650)
    ) {
      throw new BadRequestException(
        'trashRetentionDays must be an integer between 1 and 3650',
      );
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
        const wsBefore = await this.workspaceRepo.findById(authWorkspace.id);
        const settingsBefore = (wsBefore?.settings ?? {}) as Record<
          string,
          any
        >;
        const before: Record<string, any> = {};
        const after: Record<string, any> = {};

        if (handleScim) {
          const val = body.isScimEnabled as boolean;
          if (wsBefore?.isScimEnabled !== val) {
            before.isScimEnabled = wsBefore?.isScimEnabled ?? false;
            after.isScimEnabled = val;
          }
          await this.workspaceRepo.updateWorkspace(
            { isScimEnabled: val },
            authWorkspace.id,
          );
          delete body.isScimEnabled;
        }

        if (handleExport) {
          const val = body.disableExport as boolean;
          const prev = settingsBefore?.export?.disabled ?? false;
          if (prev !== val) {
            before.disableExport = prev;
            after.disableExport = val;
          }
          await this.workspaceRepo.updateExportSettings(
            authWorkspace.id,
            'disabled',
            val,
          );
          delete body.disableExport;
        }

        if (handleApiRestrict) {
          const val = body.restrictApiToAdmins as boolean;
          const prev = settingsBefore?.api?.restrictToAdmins ?? false;
          if (prev !== val) {
            before.restrictApiToAdmins = prev;
            after.restrictApiToAdmins = val;
          }
          await this.workspaceRepo.updateApiSettings(
            authWorkspace.id,
            'restrictToAdmins',
            val,
          );
          delete body.restrictApiToAdmins;
        }

        if (handleRetention) {
          const val = body.trashRetentionDays as number;
          if (wsBefore?.trashRetentionDays !== val) {
            before.trashRetentionDays = wsBefore?.trashRetentionDays ?? null;
            after.trashRetentionDays = val;
          }
          await this.workspaceRepo.updateWorkspace(
            { trashRetentionDays: val },
            authWorkspace.id,
          );
          delete body.trashRetentionDays;
        }

        if (Object.keys(after).length > 0) {
          await this.auditService.log({
            event: AuditEvent.WORKSPACE_UPDATED,
            resourceType: AuditResource.WORKSPACE,
            resourceId: authWorkspace.id,
            changes: { before, after },
          });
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
      !body.spaceId ||
      !authUser ||
      !authWorkspace
    ) {
      return next.handle();
    }

    const handleExport =
      process.env.LOCAL_EXPORT_CONTROLS_ENABLED === 'true' &&
      body.disableExport !== undefined;
    const handleViewerComments =
      process.env.LOCAL_VIEWER_COMMENTS_ENABLED === 'true' &&
      body.allowViewerComments !== undefined;

    if (!handleExport && !handleViewerComments) {
      return next.handle();
    }

    if (handleExport && typeof body.disableExport !== 'boolean') {
      throw new BadRequestException('disableExport must be a boolean');
    }
    if (
      handleViewerComments &&
      typeof body.allowViewerComments !== 'boolean'
    ) {
      throw new BadRequestException('allowViewerComments must be a boolean');
    }

    return from(
      (async () => {
        const ability = await this.spaceAbility.createForUser(
          authUser,
          body.spaceId,
        );
        if (ability.cannot(SpaceCaslAction.Manage, SpaceCaslSubject.Settings)) {
          throw new ForbiddenException();
        }

        const space = await this.spaceRepo.findById(
          body.spaceId,
          authWorkspace.id,
        );
        if (!space || space.deletedAt) {
          throw new NotFoundException('Space not found');
        }

        const settingsBefore = (space.settings ?? {}) as Record<string, any>;
        const before: Record<string, any> = {};
        const after: Record<string, any> = {};

        if (handleExport) {
          const val = body.disableExport as boolean;
          const prev = settingsBefore?.export?.disabled ?? false;
          if (prev !== val) {
            before.disableExport = prev;
            after.disableExport = val;
          }
          await this.spaceRepo.updateExportSettings(
            space.id,
            authWorkspace.id,
            'disabled',
            val,
          );
          delete body.disableExport;
        }

        if (handleViewerComments) {
          const val = body.allowViewerComments as boolean;
          const prev = settingsBefore?.comments?.allowViewerComments ?? false;
          if (prev !== val) {
            before.allowViewerComments = prev;
            after.allowViewerComments = val;
          }
          await this.spaceRepo.updateCommentSettings(
            space.id,
            authWorkspace.id,
            'allowViewerComments',
            val,
          );
          delete body.allowViewerComments;
        }

        if (Object.keys(after).length > 0) {
          await this.auditService.log({
            event: AuditEvent.SPACE_UPDATED,
            resourceType: AuditResource.SPACE,
            resourceId: space.id,
            spaceId: space.id,
            changes: { before, after },
          });
        }
      })(),
    ).pipe(switchMap(() => next.handle()));
  }
}
