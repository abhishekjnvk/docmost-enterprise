import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { GroupRepo } from '@docmost/db/repos/group/group.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { Feature } from '../../common/features';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import {
  GroupAccessPaginatedDto,
  UserAccessPaginatedDto,
} from './dto/access-overview.dto';

const ROLE_PRIORITY: Record<string, number> = {
  admin: 3,
  writer: 2,
  reader: 1,
};

function highestRole(roles: string[]): string {
  return (
    [...roles].sort(
      (a, b) => (ROLE_PRIORITY[b] ?? 0) - (ROLE_PRIORITY[a] ?? 0),
    )[0] ?? 'reader'
  );
}

@Injectable()
export class AccessOverviewService {
  constructor(
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly groupRepo: GroupRepo,
    private readonly userRepo: UserRepo,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly licenseCheckService: LicenseCheckService,
  ) {}

  private ensureAuthorized(user: User, workspace: Workspace): void {
    const enabled =
      process.env.LOCAL_ACCESS_OVERVIEW_ENABLED === 'true' ||
      this.licenseCheckService.hasFeature(
        workspace.licenseKey,
        Feature.ACCESS_OVERVIEW,
        workspace.plan,
      );
    if (!enabled) {
      throw new ForbiddenException('This feature requires a valid license');
    }

    const ability = this.workspaceAbility.createForUser(user, workspace);
    if (
      ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Settings)
    ) {
      throw new ForbiddenException();
    }
  }

  private async ensureUserInWorkspace(userId: string, workspaceId: string) {
    const target = await this.userRepo.findById(userId, workspaceId);
    if (!target || target.deletedAt) {
      throw new NotFoundException('User not found');
    }
  }

  private async ensureGroupInWorkspace(groupId: string, workspaceId: string) {
    const group = await this.groupRepo.findById(groupId, workspaceId, {
      includeMemberCount: true,
    });
    if (!group) {
      throw new NotFoundException('Group not found');
    }
    return group;
  }

  async getUserAccessSummary(
    targetUserId: string,
    actor: User,
    workspace: Workspace,
  ) {
    this.ensureAuthorized(actor, workspace);
    await this.ensureUserInWorkspace(targetUserId, workspace.id);

    const [spaceCount, groupCount] = await Promise.all([
      this.spaceMemberRepo.countUserSpaces(targetUserId, workspace.id),
      this.groupRepo.countUserGroups(targetUserId, workspace.id),
    ]);

    return {
      spaceCount: Number(spaceCount ?? 0),
      groupCount: Number(groupCount ?? 0),
    };
  }

  async getUserAccessSpaces(
    dto: UserAccessPaginatedDto,
    actor: User,
    workspace: Workspace,
  ) {
    this.ensureAuthorized(actor, workspace);
    await this.ensureUserInWorkspace(dto.userId, workspace.id);

    const result = await this.spaceMemberRepo.getUserSpaceAccessPaginated(
      dto.userId,
      workspace.id,
      dto,
    );

    return {
      ...result,
      items: result.items.map((item) => ({
        id: item.id,
        name: item.name,
        slug: item.slug,
        logo: item.logo,
        archivedAt: item.archivedAt,
        isPersonal: item.isPersonal,
        role: highestRole(item.roles),
        isDirect: item.isDirect,
        groups: item.groups,
      })),
    };
  }

  async getUserAccessGroups(
    dto: UserAccessPaginatedDto,
    actor: User,
    workspace: Workspace,
  ) {
    this.ensureAuthorized(actor, workspace);
    await this.ensureUserInWorkspace(dto.userId, workspace.id);

    return this.groupRepo.getUserGroupsPaginated(dto.userId, workspace.id, dto);
  }

  async getGroupAccessSummary(
    groupId: string,
    actor: User,
    workspace: Workspace,
  ) {
    this.ensureAuthorized(actor, workspace);
    const group = await this.ensureGroupInWorkspace(groupId, workspace.id);
    const spaceCount = await this.spaceMemberRepo.countGroupSpaces(
      groupId,
      workspace.id,
    );

    return {
      spaceCount: Number(spaceCount ?? 0),
      memberCount: Number((group as any).memberCount ?? 0),
    };
  }

  async getGroupAccessSpaces(
    dto: GroupAccessPaginatedDto,
    actor: User,
    workspace: Workspace,
  ) {
    this.ensureAuthorized(actor, workspace);
    await this.ensureGroupInWorkspace(dto.groupId, workspace.id);

    return this.spaceMemberRepo.getGroupSpacesPaginated(
      dto.groupId,
      workspace.id,
      dto,
    );
  }
}
