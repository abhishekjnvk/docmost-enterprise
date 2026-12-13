import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import {
  InsertablePagePermission,
  Page,
  User,
  Workspace,
} from '@docmost/db/types/entity.types';
import {
  PageAccessLevel,
  PagePermissionRole,
} from '../../common/helpers/types/permission';
import { CacheKey } from '../../common/helpers/cache-keys';
import { Feature } from '../../common/features';
import SpaceAbilityFactory from '../../core/casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../core/casl/interfaces/space-ability.type';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import {
  AddPagePermissionDto,
  GetPagePermissionsDto,
  RemovePagePermissionDto,
  UpdatePagePermissionRoleDto,
} from './dto/page-permission.dto';

export type PageRestrictionInfoResponse = {
  restrictionId?: string;
  hasDirectRestriction: boolean;
  hasInheritedRestriction: boolean;
  inheritedFrom?: {
    id: string;
    slugId: string;
    title: string;
  };
  userAccess: {
    canView: boolean;
    canEdit: boolean;
    canManage: boolean;
  };
};

@Injectable()
export class PagePermissionService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly spaceAbility: SpaceAbilityFactory,
    private readonly licenseCheckService: LicenseCheckService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  private ensureEnabled(_workspace: Workspace): void {
    return;
  }

  private async findPageInWorkspace(
    pageId: string,
    workspaceId: string,
  ): Promise<Page> {
    const page = await this.pageRepo.findById(pageId, { includeContent: false });
    if (!page || page.workspaceId !== workspaceId || page.deletedAt) {
      throw new NotFoundException('Page not found');
    }
    return page;
  }

  private async getUserAccessFlags(page: Page, user: User) {
    const ability = await this.spaceAbility.createForUser(user, page.spaceId);
    if (ability.cannot(SpaceCaslAction.Read, SpaceCaslSubject.Page)) {
      throw new ForbiddenException();
    }

    const level = await this.pagePermissionRepo.getUserPageAccessLevel(
      user.id,
      page.id,
    );

    if (level.hasAnyRestriction && !level.canAccess) {
      throw new ForbiddenException();
    }

    const canEdit =
      ability.can(SpaceCaslAction.Edit, SpaceCaslSubject.Page) &&
      (!level.hasAnyRestriction || level.canEdit);

    // Space admins (full access) can manage permissions on any page they can
    // view. Space writers can only when the page is open or they hold a page
    // writer role. Space readers never can.
    const isSpaceAdmin = ability.can(
      SpaceCaslAction.Manage,
      SpaceCaslSubject.Settings,
    );

    return {
      ...level,
      canEdit,
      canManage: isSpaceAdmin || canEdit,
    };
  }

  private async validateCanManage(page: Page, user: User): Promise<void> {
    const flags = await this.getUserAccessFlags(page, user);
    if (!flags.canManage) {
      throw new ForbiddenException(
        'You do not have permission to manage access for this page',
      );
    }
  }

  private async invalidateCacheForSubtree(
    pageId: string,
    userIds: string[],
    groupIds: string[],
  ): Promise<void> {
    const targetUsers = new Set(userIds);
    if (groupIds.length > 0) {
      const groupMembers = await this.db
        .selectFrom('groupUsers')
        .select('userId')
        .where('groupId', 'in', groupIds)
        .execute();
      for (const m of groupMembers) {
        targetUsers.add(m.userId);
      }
    }
    if (targetUsers.size === 0) return;

    const subtree = await this.db
      .withRecursive('tree', (qb) =>
        qb
          .selectFrom('pages')
          .select('id')
          .where('id', '=', pageId)
          .unionAll((eb) =>
            eb
              .selectFrom('pages')
              .innerJoin('tree', 'tree.id', 'pages.parentPageId')
              .select('pages.id'),
          ),
      )
      .selectFrom('tree')
      .select('id')
      .execute();

    const deletes: Promise<unknown>[] = [];
    for (const row of subtree) {
      for (const uid of targetUsers) {
        deletes.push(
          this.cacheManager.del(CacheKey.PAGE_CAN_EDIT(uid, row.id)),
        );
      }
    }
    await Promise.all(deletes);
  }

  async restrictPage(pageId: string, user: User, workspace: Workspace) {
    this.ensureEnabled(workspace);
    const page = await this.findPageInWorkspace(pageId, workspace.id);
    await this.validateCanManage(page, user);

    const existing = await this.pagePermissionRepo.findPageAccessByPageId(page.id);
    if (existing) {
      return { restrictionId: existing.id };
    }

    const pageAccess = await executeTx(this.db, async (trx) => {
      const created = await this.pagePermissionRepo.insertPageAccess(
        {
          pageId: page.id,
          workspaceId: page.workspaceId,
          spaceId: page.spaceId,
          accessLevel: PageAccessLevel.RESTRICTED,
          creatorId: user.id,
        },
        trx,
      );

      await this.pagePermissionRepo.insertPagePermissions(
        [
          {
            pageAccessId: created.id,
            userId: user.id,
            role: PagePermissionRole.WRITER,
            addedById: user.id,
          },
        ],
        trx,
      );

      return created;
    });

    const spaceMembers = await this.db
      .selectFrom('spaceMembers')
      .select('userId')
      .where('spaceId', '=', page.spaceId)
      .where('userId', 'is not', null)
      .execute();
    const spaceGroupIds = await this.db
      .selectFrom('spaceMembers')
      .select('groupId')
      .where('spaceId', '=', page.spaceId)
      .where('groupId', 'is not', null)
      .execute();

    await this.invalidateCacheForSubtree(
      page.id,
      spaceMembers.map((m) => m.userId!).filter(Boolean),
      spaceGroupIds.map((m) => m.groupId!).filter(Boolean),
    );

    return { restrictionId: pageAccess.id };
  }

  async addPermission(
    dto: AddPagePermissionDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureEnabled(workspace);
    const userIds = Array.from(new Set(dto.userIds ?? []));
    const groupIds = Array.from(new Set(dto.groupIds ?? []));

    if (userIds.length === 0 && groupIds.length === 0) {
      throw new BadRequestException(
        'At least one userId or groupId must be provided',
      );
    }

    const page = await this.findPageInWorkspace(dto.pageId, workspace.id);
    await this.validateCanManage(page, user);

    const pageAccess = await this.pagePermissionRepo.findPageAccessByPageId(
      page.id,
    );
    if (!pageAccess) {
      throw new BadRequestException('Page is not restricted');
    }

    if (userIds.length > 0) {
      const validUsers = await this.db
        .selectFrom('users')
        .select('id')
        .where('id', 'in', userIds)
        .where('workspaceId', '=', workspace.id)
        .where('deletedAt', 'is', null)
        .execute();
      if (validUsers.length !== userIds.length) {
        throw new BadRequestException('One or more users were not found');
      }
    }

    if (groupIds.length > 0) {
      const validGroups = await this.db
        .selectFrom('groups')
        .select('id')
        .where('id', 'in', groupIds)
        .where('workspaceId', '=', workspace.id)
        .execute();
      if (validGroups.length !== groupIds.length) {
        throw new BadRequestException('One or more groups were not found');
      }
    }

    const existingRows = await this.db
      .selectFrom('pagePermissions')
      .select(['id', 'userId', 'groupId', 'role'])
      .where('pageAccessId', '=', pageAccess.id)
      .execute();

    const existingUserMap = new Map(
      existingRows
        .filter((r) => r.userId)
        .map((r) => [r.userId!, r]),
    );
    const existingGroupMap = new Map(
      existingRows
        .filter((r) => r.groupId)
        .map((r) => [r.groupId!, r]),
    );

    const toInsert: InsertablePagePermission[] = [];
    const toUpdateUserIds: string[] = [];
    const toUpdateGroupIds: string[] = [];

    for (const userId of userIds) {
      const existing = existingUserMap.get(userId);
      if (existing) {
        if (existing.role !== dto.role) {
          toUpdateUserIds.push(userId);
        }
      } else {
        toInsert.push({
          pageAccessId: pageAccess.id,
          userId,
          role: dto.role,
          addedById: user.id,
        });
      }
    }

    for (const groupId of groupIds) {
      const existing = existingGroupMap.get(groupId);
      if (existing) {
        if (existing.role !== dto.role) {
          toUpdateGroupIds.push(groupId);
        }
      } else {
        toInsert.push({
          pageAccessId: pageAccess.id,
          groupId,
          role: dto.role,
          addedById: user.id,
        });
      }
    }

    if (
      dto.role !== PagePermissionRole.WRITER &&
      (toUpdateUserIds.length > 0 || toUpdateGroupIds.length > 0)
    ) {
      const demotedWritersCount = existingRows.filter(
        (r) =>
          r.role === PagePermissionRole.WRITER &&
          ((r.userId && toUpdateUserIds.includes(r.userId)) ||
            (r.groupId && toUpdateGroupIds.includes(r.groupId))),
      ).length;
      const totalWriters = existingRows.filter(
        (r) => r.role === PagePermissionRole.WRITER,
      ).length;
      if (totalWriters - demotedWritersCount < 1) {
        throw new BadRequestException(
          'At least one writer is required on a restricted page',
        );
      }
    }

    await executeTx(this.db, async (trx) => {
      await this.pagePermissionRepo.insertPagePermissions(toInsert, trx);
      for (const userId of toUpdateUserIds) {
        await this.pagePermissionRepo.updatePagePermissionRole(
          pageAccess.id,
          dto.role,
          { userId },
          trx,
        );
      }
      for (const groupId of toUpdateGroupIds) {
        await this.pagePermissionRepo.updatePagePermissionRole(
          pageAccess.id,
          dto.role,
          { groupId },
          trx,
        );
      }
    });

    await this.invalidateCacheForSubtree(page.id, userIds, groupIds);
    return { success: true };
  }

  async removePermission(
    dto: RemovePagePermissionDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureEnabled(workspace);
    const userIds = Array.from(new Set(dto.userIds ?? []));
    const groupIds = Array.from(new Set(dto.groupIds ?? []));

    if (userIds.length === 0 && groupIds.length === 0) {
      throw new BadRequestException(
        'At least one userId or groupId must be provided',
      );
    }

    const page = await this.findPageInWorkspace(dto.pageId, workspace.id);
    await this.validateCanManage(page, user);

    const pageAccess = await this.pagePermissionRepo.findPageAccessByPageId(
      page.id,
    );
    if (!pageAccess) {
      throw new BadRequestException('Page is not restricted');
    }

    const totalWriters = await this.pagePermissionRepo.countWritersByPageAccessId(
      pageAccess.id,
    );
    const existingRows = await this.db
      .selectFrom('pagePermissions')
      .select(['userId', 'groupId', 'role'])
      .where('pageAccessId', '=', pageAccess.id)
      .where('role', '=', PagePermissionRole.WRITER)
      .execute();

    const removingWritersCount = existingRows.filter(
      (r) =>
        (r.userId && userIds.includes(r.userId)) ||
        (r.groupId && groupIds.includes(r.groupId)),
    ).length;

    if (totalWriters - removingWritersCount < 1) {
      throw new BadRequestException(
        'At least one writer is required on a restricted page',
      );
    }

    await executeTx(this.db, async (trx) => {
      if (userIds.length > 0) {
        await this.pagePermissionRepo.deletePagePermissionsByUserIds(
          pageAccess.id,
          userIds,
          trx,
        );
      }
      if (groupIds.length > 0) {
        await this.pagePermissionRepo.deletePagePermissionsByGroupIds(
          pageAccess.id,
          groupIds,
          trx,
        );
      }
    });

    await this.invalidateCacheForSubtree(page.id, userIds, groupIds);
    return { success: true };
  }

  async updatePermissionRole(
    dto: UpdatePagePermissionRoleDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureEnabled(workspace);
    if ((!dto.userId && !dto.groupId) || (dto.userId && dto.groupId)) {
      throw new BadRequestException(
        'Provide either userId or groupId, not both',
      );
    }

    const page = await this.findPageInWorkspace(dto.pageId, workspace.id);
    await this.validateCanManage(page, user);

    const pageAccess = await this.pagePermissionRepo.findPageAccessByPageId(
      page.id,
    );
    if (!pageAccess) {
      throw new BadRequestException('Page is not restricted');
    }

    const existing = dto.userId
      ? await this.pagePermissionRepo.findPagePermissionByUserId(
          pageAccess.id,
          dto.userId,
        )
      : await this.pagePermissionRepo.findPagePermissionByGroupId(
          pageAccess.id,
          dto.groupId!,
        );

    if (!existing) {
      throw new NotFoundException('Page permission entry not found');
    }

    if (
      existing.role === PagePermissionRole.WRITER &&
      dto.role !== PagePermissionRole.WRITER
    ) {
      const totalWriters =
        await this.pagePermissionRepo.countWritersByPageAccessId(pageAccess.id);
      if (totalWriters <= 1) {
        throw new BadRequestException(
          'At least one writer is required on a restricted page',
        );
      }
    }

    await this.pagePermissionRepo.updatePagePermissionRole(
      pageAccess.id,
      dto.role,
      { userId: dto.userId, groupId: dto.groupId },
    );

    await this.invalidateCacheForSubtree(
      page.id,
      dto.userId ? [dto.userId] : [],
      dto.groupId ? [dto.groupId] : [],
    );

    return { success: true };
  }

  async removeRestriction(pageId: string, user: User, workspace: Workspace) {
    this.ensureEnabled(workspace);
    const page = await this.findPageInWorkspace(pageId, workspace.id);
    await this.validateCanManage(page, user);

    const pageAccess = await this.pagePermissionRepo.findPageAccessByPageId(
      page.id,
    );
    if (!pageAccess) {
      return { success: true };
    }

    const existingRows = await this.db
      .selectFrom('pagePermissions')
      .select(['userId', 'groupId'])
      .where('pageAccessId', '=', pageAccess.id)
      .execute();

    await this.pagePermissionRepo.deletePageAccess(page.id);

    await this.invalidateCacheForSubtree(
      page.id,
      existingRows.map((r) => r.userId!).filter(Boolean),
      existingRows.map((r) => r.groupId!).filter(Boolean),
    );

    return { success: true };
  }

  async getPermissions(
    dto: GetPagePermissionsDto,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureEnabled(workspace);
    const page = await this.findPageInWorkspace(dto.pageId, workspace.id);
    // Who has access is only visible to the people who can change it.
    await this.validateCanManage(page, user);

    const pageAccess = await this.pagePermissionRepo.findPageAccessByPageId(
      page.id,
    );
    if (!pageAccess) {
      return {
        items: [],
        meta: {
          limit: dto.limit ?? 20,
          hasNextPage: false,
          hasPrevPage: false,
        },
      };
    }

    return this.pagePermissionRepo.getPagePermissionsPaginated(
      pageAccess.id,
      dto,
      { adminView: true },
    );
  }

  async getRestrictionInfo(
    pageId: string,
    user: User,
    workspace: Workspace,
  ): Promise<PageRestrictionInfoResponse> {
    this.ensureEnabled(workspace);
    const page = await this.findPageInWorkspace(pageId, workspace.id);
    const flags = await this.getUserAccessFlags(page, user);

    const directAccess = flags.hasDirectRestriction
      ? await this.pagePermissionRepo.findPageAccessByPageId(page.id)
      : undefined;

    let inheritedFrom: PageRestrictionInfoResponse['inheritedFrom'];
    if (flags.hasInheritedRestriction && page.parentPageId) {
      const restrictedAncestor =
        await this.pagePermissionRepo.findRestrictedAncestor(page.parentPageId);
      if (restrictedAncestor) {
        const ancestorPage = await this.pageRepo.findById(
          restrictedAncestor.pageId,
          { includeContent: false },
        );
        if (ancestorPage) {
          inheritedFrom = {
            id: ancestorPage.id,
            slugId: ancestorPage.slugId,
            title: ancestorPage.title,
          };
        }
      }
    }

    return {
      ...(directAccess ? { restrictionId: directAccess.id } : {}),
      hasDirectRestriction: flags.hasDirectRestriction,
      hasInheritedRestriction: flags.hasInheritedRestriction,
      ...(inheritedFrom ? { inheritedFrom } : {}),
      userAccess: {
        canView: true,
        canEdit: flags.canEdit,
        canManage: flags.canManage,
      },
    };
  }
}
