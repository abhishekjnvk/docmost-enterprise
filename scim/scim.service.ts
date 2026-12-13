import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { GroupRepo } from '@docmost/db/repos/group/group.repo';
import { GroupUserRepo } from '@docmost/db/repos/group/group-user.repo';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { Group, User, Workspace } from '@docmost/db/types/entity.types';
import { createHash, randomBytes } from 'node:crypto';
import * as SCIMMY from 'scimmy';
import { v7 as uuid7 } from 'uuid';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import { Feature } from '../../common/features';
import {
  getWorkspaceDefaultLocale,
  getWorkspaceDefaultPageEditMode,
} from '../../core/workspace/workspace.util';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import { WorkspaceService } from '../../core/workspace/services/workspace.service';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { DomainService } from '../../integrations/environment/domain.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';

export const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const SCIM_LIST_SCHEMA =
  'urn:ietf:params:scim:api:messages:2.0:ListResponse';

function sha256(val: string): string {
  return createHash('sha256').update(val).digest('hex');
}

function parseScimFilter(filter?: string): { field: string; value: string } | null {
  if (!filter) return null;
  const match = filter.match(/^\s*([a-zA-Z0-9_.]+)\s+eq\s+"([^"]*)"\s*$/);
  if (!match) return null;
  return { field: match[1], value: match[2] };
}

@Injectable()
export class ScimService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly userRepo: UserRepo,
    private readonly groupRepo: GroupRepo,
    private readonly groupUserRepo: GroupUserRepo,
    private readonly workspaceService: WorkspaceService,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly licenseCheckService: LicenseCheckService,
    private readonly domainService: DomainService,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  private isEnabled(_workspace?: Workspace | null): boolean {
    return true;
  }

  private ensureCanManageTokens(user: User, workspace: Workspace): void {
    if (!this.isEnabled(workspace)) {
      throw new ForbiddenException('This feature requires a valid license');
    }
    const ability = this.workspaceAbility.createForUser(user, workspace);
    if (
      ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Settings)
    ) {
      throw new ForbiddenException();
    }
  }

  async listTokens(
    pagination: PaginationOptions,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManageTokens(user, workspace);

    let baseQuery = this.db
      .selectFrom('scimTokens')
      .leftJoin('users', 'users.id', 'scimTokens.creatorId')
      .select([
        'scimTokens.id',
        'scimTokens.name',
        'scimTokens.tokenLastFour',
        'scimTokens.isEnabled',
        'scimTokens.lastUsedAt',
        'scimTokens.creatorId',
        'scimTokens.workspaceId',
        'scimTokens.createdAt',
        'scimTokens.updatedAt',
        'users.name as creatorName',
        'users.email as creatorEmail',
      ])
      .where('scimTokens.workspaceId', '=', workspace.id)
      .where('scimTokens.deletedAt', 'is', null);

    if (pagination?.query) {
      baseQuery = baseQuery.where(
        'scimTokens.name',
        'ilike',
        `%${pagination.query}%`,
      );
    }

    const result = await executeWithCursorPagination(
      this.db.selectFrom(baseQuery.as('sub')).selectAll('sub'),
      {
        perPage: pagination?.limit ?? 20,
        cursor: pagination?.cursor,
        beforeCursor: pagination?.beforeCursor,
        fields: [
          { expression: 'sub.createdAt', direction: 'desc', key: 'createdAt' },
          { expression: 'sub.id', direction: 'desc', key: 'id' },
        ],
        parseCursor: (c) => ({
          createdAt: new Date(c.createdAt),
          id: c.id,
        }),
      },
    );

    return {
      ...result,
      items: result.items.map((item) => ({
        id: item.id,
        name: item.name,
        tokenLastFour: item.tokenLastFour,
        isEnabled: item.isEnabled,
        lastUsedAt: item.lastUsedAt,
        creatorId: item.creatorId,
        workspaceId: item.workspaceId,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        ...(item.creatorId
          ? {
              creator: {
                id: item.creatorId,
                name: item.creatorName,
                email: item.creatorEmail,
              },
            }
          : {}),
      })),
    };
  }

  async createToken(name: string, user: User, workspace: Workspace) {
    this.ensureCanManageTokens(user, workspace);

    const plaintext = `scim_${randomBytes(24).toString('base64url')}`;
    const tokenHash = sha256(plaintext);
    const tokenLastFour = plaintext.slice(-4);

    const created = await this.db
      .insertInto('scimTokens')
      .values({
        name,
        tokenHash,
        tokenLastFour,
        isEnabled: true,
        creatorId: user.id,
        workspaceId: workspace.id,
      })
      .returning([
        'id',
        'name',
        'tokenLastFour',
        'isEnabled',
        'lastUsedAt',
        'creatorId',
        'workspaceId',
        'createdAt',
        'updatedAt',
      ])
      .executeTakeFirstOrThrow();

    await this.auditService.log({
      event: AuditEvent.SCIM_TOKEN_CREATED,
      resourceType: AuditResource.SCIM_TOKEN,
      resourceId: created.id,
      metadata: { name: created.name },
    });

    return {
      ...created,
      token: plaintext,
      creator: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
    };
  }

  async updateToken(
    tokenId: string,
    name: string,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureCanManageTokens(user, workspace);

    const updated = await this.db
      .updateTable('scimTokens')
      .set({ name, updatedAt: new Date() })
      .where('id', '=', tokenId)
      .where('workspaceId', '=', workspace.id)
      .where('deletedAt', 'is', null)
      .returning(['id', 'name'])
      .executeTakeFirst();

    if (!updated) {
      throw new NotFoundException('SCIM token not found');
    }

    await this.auditService.log({
      event: AuditEvent.SCIM_TOKEN_UPDATED,
      resourceType: AuditResource.SCIM_TOKEN,
      resourceId: updated.id,
      metadata: { name: updated.name },
    });
  }

  async revokeToken(tokenId: string, user: User, workspace: Workspace) {
    this.ensureCanManageTokens(user, workspace);

    const deleted = await this.db
      .updateTable('scimTokens')
      .set({
        isEnabled: false,
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where('id', '=', tokenId)
      .where('workspaceId', '=', workspace.id)
      .where('deletedAt', 'is', null)
      .returning(['id', 'name'])
      .executeTakeFirst();

    if (!deleted) {
      throw new NotFoundException('SCIM token not found');
    }

    await this.auditService.log({
      event: AuditEvent.SCIM_TOKEN_DELETED,
      resourceType: AuditResource.SCIM_TOKEN,
      resourceId: deleted.id,
      metadata: { name: deleted.name },
    });
  }

  async authenticateScimBearer(
    authHeader: string | undefined,
    workspace: Workspace,
  ): Promise<void> {
    if (!this.isEnabled(workspace) || !workspace.isScimEnabled) {
      throw new ForbiddenException('SCIM provisioning is disabled');
    }

    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    if (!token) {
      throw new UnauthorizedException('Missing SCIM bearer token');
    }

    const record = await this.db
      .selectFrom('scimTokens')
      .select(['id'])
      .where('workspaceId', '=', workspace.id)
      .where('tokenHash', '=', sha256(token))
      .where('isEnabled', '=', true)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!record) {
      throw new UnauthorizedException('Invalid SCIM bearer token');
    }

    await this.db
      .updateTable('scimTokens')
      .set({ lastUsedAt: new Date() })
      .where('id', '=', record.id)
      .execute();
  }

  private toScimUser(user: User, workspace: Workspace) {
    const baseUrl = this.domainService.getUrl(workspace.hostname);
    const parts = (user.name || '').trim().split(/\s+/);
    const givenName = parts[0] || '';
    const familyName = parts.slice(1).join(' ');

    return {
      schemas: [SCIM_USER_SCHEMA],
      id: user.id,
      ...(user.scimExternalId ? { externalId: user.scimExternalId } : {}),
      userName: user.email,
      name: {
        formatted: user.name,
        givenName,
        familyName,
      },
      displayName: user.name,
      emails: [{ value: user.email, primary: true }],
      active: !user.deactivatedAt && !user.deletedAt,
      meta: {
        resourceType: 'User',
        created: user.createdAt,
        lastModified: user.updatedAt,
        location: `${baseUrl}/api/scim/v2/Users/${user.id}`,
      },
    };
  }

  private toScimGroup(
    group: Group,
    members: Array<{ value: string; display: string }>,
    workspace: Workspace,
  ) {
    const baseUrl = this.domainService.getUrl(workspace.hostname);
    return {
      schemas: [SCIM_GROUP_SCHEMA],
      id: group.id,
      ...(group.scimExternalId ? { externalId: group.scimExternalId } : {}),
      displayName: group.name,
      members,
      meta: {
        resourceType: 'Group',
        created: group.createdAt,
        lastModified: group.updatedAt,
        location: `${baseUrl}/api/scim/v2/Groups/${group.id}`,
      },
    };
  }

  getServiceProviderConfig() {
    return SCIMMY.Config.get();
  }

  getResourceTypes() {
    return {
      schemas: [SCIM_LIST_SCHEMA],
      totalResults: 2,
      startIndex: 1,
      itemsPerPage: 2,
      Resources: [
        SCIMMY.Resources.User.describe(),
        SCIMMY.Resources.Group.describe(),
      ],
    };
  }

  getSchemas() {
    return {
      schemas: [SCIM_LIST_SCHEMA],
      totalResults: 2,
      startIndex: 1,
      itemsPerPage: 2,
      Resources: [
        SCIMMY.Schemas.User.definition.describe(),
        SCIMMY.Schemas.Group.definition.describe(),
      ],
    };
  }

  async listUsers(
    workspace: Workspace,
    opts: { filter?: string; startIndex?: number; count?: number },
  ) {
    const parsed = parseScimFilter(opts.filter);
    const startIndex = Math.max(1, Number(opts.startIndex || 1));
    const count = Math.min(100, Math.max(1, Number(opts.count || 50)));

    let query = this.db
      .selectFrom('users')
      .selectAll()
      .where('workspaceId', '=', workspace.id)
      .where('deletedAt', 'is', null);

    if (parsed) {
      if (parsed.field === 'userName' || parsed.field === 'emails.value') {
        query = query.where('email', '=', parsed.value.toLowerCase());
      } else if (parsed.field === 'externalId') {
        query = query.where('scimExternalId', '=', parsed.value);
      }
    }

    const allRows = await query.orderBy('createdAt', 'asc').execute();
    const paged = allRows.slice(startIndex - 1, startIndex - 1 + count);

    return {
      schemas: [SCIM_LIST_SCHEMA],
      totalResults: allRows.length,
      startIndex,
      itemsPerPage: paged.length,
      Resources: paged.map((u) => this.toScimUser(u as User, workspace)),
    };
  }

  async getUser(id: string, workspace: Workspace) {
    const user = await this.userRepo.findById(id, workspace.id, {
      includeScimExternalId: true,
    });
    if (!user || user.deletedAt) {
      throw new NotFoundException('User not found');
    }
    return this.toScimUser(user, workspace);
  }

  /** Workspace email domains also gate users added through SCIM. */
  private assertAllowedEmailDomain(email: string, workspace: Workspace): void {
    const domains = (workspace.emailDomains ?? []).map((domain) =>
      domain.toLowerCase(),
    );
    if (domains.length === 0) return;

    const domain = email.split('@')[1]?.toLowerCase() ?? '';
    if (!domains.includes(domain)) {
      throw new BadRequestException(
        `The email domain "${domain}" is not approved for this workspace.`,
      );
    }
  }

  private extractScimUserFields(body: Record<string, any>) {
    const emailRaw =
      body.emails?.find?.((e: any) => e.primary)?.value ||
      body.emails?.[0]?.value ||
      body.userName ||
      '';
    const email = String(emailRaw).trim().toLowerCase();
    const name = String(
      body.displayName ||
        body.name?.formatted ||
        [body.name?.givenName, body.name?.familyName]
          .filter(Boolean)
          .join(' ') ||
        email.split('@')[0] ||
        '',
    ).trim();
    const scimExternalId = body.externalId ? String(body.externalId) : null;
    const active = typeof body.active === 'boolean' ? body.active : true;
    return { email, name, scimExternalId, active };
  }

  async createUser(body: Record<string, any>, workspace: Workspace) {
    const { email, name, scimExternalId, active } =
      this.extractScimUserFields(body);
    if (!email) {
      throw new BadRequestException('userName or email is required');
    }

    this.assertAllowedEmailDomain(email, workspace);

    const existing = await this.userRepo.findByEmail(email, workspace.id, {
      includeScimExternalId: true,
    });

    if (existing && !existing.deletedAt) {
      if (scimExternalId && existing.scimExternalId === scimExternalId) {
        return this.toScimUser(existing, workspace);
      }
      throw new ConflictException('User already exists');
    }

    const created = await executeTx(this.db, async (trx) => {
      const user = await this.userRepo.insertUser(
        {
          id: uuid7(),
          name: name || email.split('@')[0],
          email,
          role: 'member',
          workspaceId: workspace.id,
          scimExternalId,
          hasGeneratedPassword: true,
          emailVerifiedAt: new Date(),
          deactivatedAt: active ? null : new Date(),
        },
        trx,
        {
          pageEditMode: getWorkspaceDefaultPageEditMode(workspace),
          locale: getWorkspaceDefaultLocale(workspace),
        },
      );

      await this.workspaceService.addUserToWorkspace(
        user.id,
        workspace.id,
        undefined,
        trx,
      );
      await this.groupUserRepo.addUserToDefaultGroup(user.id, workspace.id, trx);
      return user;
    });

    return this.toScimUser(created, workspace);
  }

  async updateUser(
    id: string,
    body: Record<string, any>,
    workspace: Workspace,
    isPatch = false,
  ) {
    const existing = await this.userRepo.findById(id, workspace.id, {
      includeScimExternalId: true,
    });
    if (!existing || existing.deletedAt) {
      throw new NotFoundException('User not found');
    }

    const updates: Record<string, any> = {};

    if (isPatch && Array.isArray(body.Operations)) {
      for (const op of body.Operations) {
        const operation = String(op.op || '').toLowerCase();
        if (operation !== 'replace' && operation !== 'add') continue;
        const path = String(op.path || '');
        const val = op.value;
        if (!path && val && typeof val === 'object') {
          if (typeof val.active === 'boolean') {
            updates.deactivatedAt = val.active ? null : new Date();
          }
          if (val.displayName) updates.name = String(val.displayName);
          if (val.userName) updates.email = String(val.userName).toLowerCase();
          if (val.externalId) updates.scimExternalId = String(val.externalId);
        } else if (path === 'active') {
          updates.deactivatedAt = Boolean(val) ? null : new Date();
        } else if (path === 'displayName') {
          updates.name = String(val);
        } else if (path === 'userName') {
          updates.email = String(val).toLowerCase();
        } else if (path === 'externalId') {
          updates.scimExternalId = val ? String(val) : null;
        }
      }
    } else {
      const { email, name, scimExternalId, active } =
        this.extractScimUserFields(body);
      if (email) updates.email = email;
      if (name) updates.name = name;
      if (scimExternalId !== null) updates.scimExternalId = scimExternalId;
      updates.deactivatedAt = active ? null : new Date();
    }

    if (updates.email && updates.email !== existing.email) {
      this.assertAllowedEmailDomain(updates.email, workspace);
    }

    await this.userRepo.updateUser(updates, existing.id, workspace.id);
    const updated = await this.userRepo.findById(existing.id, workspace.id, {
      includeScimExternalId: true,
    });
    return this.toScimUser(updated!, workspace);
  }

  async deleteUser(id: string, workspace: Workspace): Promise<void> {
    const existing = await this.userRepo.findById(id, workspace.id);
    if (!existing || existing.deletedAt) {
      throw new NotFoundException('User not found');
    }

    await this.userRepo.updateUser(
      { deactivatedAt: new Date(), deletedAt: new Date() },
      existing.id,
      workspace.id,
    );
  }

  private async getGroupMembersForScim(groupId: string) {
    const rows = await this.db
      .selectFrom('groupUsers')
      .innerJoin('users', 'users.id', 'groupUsers.userId')
      .select(['users.id as value', 'users.name as display'])
      .where('groupUsers.groupId', '=', groupId)
      .where('users.deletedAt', 'is', null)
      .execute();
    return rows;
  }

  async listGroups(
    workspace: Workspace,
    opts: { filter?: string; startIndex?: number; count?: number },
  ) {
    const parsed = parseScimFilter(opts.filter);
    const startIndex = Math.max(1, Number(opts.startIndex || 1));
    const count = Math.min(100, Math.max(1, Number(opts.count || 50)));

    let query = this.db
      .selectFrom('groups')
      .selectAll()
      .where('workspaceId', '=', workspace.id);

    if (parsed) {
      if (parsed.field === 'displayName') {
        query = query.where('name', '=', parsed.value);
      } else if (parsed.field === 'externalId') {
        query = query.where('scimExternalId', '=', parsed.value);
      }
    }

    const allGroups = await query.orderBy('createdAt', 'asc').execute();
    const paged = allGroups.slice(startIndex - 1, startIndex - 1 + count);

    const resources = await Promise.all(
      paged.map(async (g) => {
        const members = await this.getGroupMembersForScim(g.id);
        return this.toScimGroup(g, members, workspace);
      }),
    );

    return {
      schemas: [SCIM_LIST_SCHEMA],
      totalResults: allGroups.length,
      startIndex,
      itemsPerPage: resources.length,
      Resources: resources,
    };
  }

  async getGroup(id: string, workspace: Workspace) {
    const group = await this.groupRepo.findById(id, workspace.id, {
      includeScimExternalId: true,
    });
    if (!group) {
      throw new NotFoundException('Group not found');
    }
    const members = await this.getGroupMembersForScim(group.id);
    return this.toScimGroup(group, members, workspace);
  }

  async createGroup(body: Record<string, any>, workspace: Workspace) {
    const displayName = String(body.displayName ?? '').trim();
    if (!displayName) {
      throw new BadRequestException('displayName is required');
    }

    const existing = await this.groupRepo.findByName(displayName, workspace.id, {
      includeScimExternalId: true,
    });
    if (existing) {
      throw new ConflictException('Group already exists');
    }

    const memberIds: string[] = Array.isArray(body.members)
      ? body.members.map((m: any) => String(m.value)).filter(Boolean)
      : [];

    const created = await executeTx(this.db, async (trx) => {
      const group = await this.groupRepo.insertGroup(
        {
          name: displayName,
          workspaceId: workspace.id,
          isDefault: false,
          isExternal: true,
          scimExternalId: body.externalId ? String(body.externalId) : null,
        },
        trx,
      );

      if (memberIds.length > 0) {
        await trx
          .insertInto('groupUsers')
          .values(memberIds.map((userId) => ({ groupId: group.id, userId })))
          .execute();
      }
      return group;
    });

    const members = await this.getGroupMembersForScim(created.id);
    return this.toScimGroup(created, members, workspace);
  }

  async updateGroup(
    id: string,
    body: Record<string, any>,
    workspace: Workspace,
    isPatch = false,
  ) {
    const group = await this.groupRepo.findById(id, workspace.id, {
      includeScimExternalId: true,
    });
    if (!group) {
      throw new NotFoundException('Group not found');
    }

    if (isPatch && Array.isArray(body.Operations)) {
      for (const op of body.Operations) {
        const operation = String(op.op || '').toLowerCase();
        const path = String(op.path || '');
        const val = op.value;

        if (path === 'displayName' && (operation === 'replace' || operation === 'add')) {
          await this.groupRepo.update(
            { name: String(val) },
            group.id,
            workspace.id,
          );
        } else if (path === 'members' || !path) {
          const memberList: Array<{ value: string }> =
            path === 'members' && Array.isArray(val)
              ? val
              : !path && Array.isArray(val?.members)
                ? val.members
                : [];
          const memberIds = memberList.map((m) => String(m.value)).filter(Boolean);

          if (operation === 'replace' && path === 'members') {
            await this.db
              .deleteFrom('groupUsers')
              .where('groupId', '=', group.id)
              .execute();
            if (memberIds.length > 0) {
              await this.db
                .insertInto('groupUsers')
                .values(
                  memberIds.map((userId) => ({ groupId: group.id, userId })),
                )
                .execute();
            }
          } else if (operation === 'add' && memberIds.length > 0) {
            const existingRows = await this.db
              .selectFrom('groupUsers')
              .select('userId')
              .where('groupId', '=', group.id)
              .where('userId', 'in', memberIds)
              .execute();
            const existingSet = new Set(existingRows.map((r) => r.userId));
            const toInsert = memberIds
              .filter((uid) => !existingSet.has(uid))
              .map((userId) => ({ groupId: group.id, userId }));
            if (toInsert.length > 0) {
              await this.db
                .insertInto('groupUsers')
                .values(toInsert)
                .execute();
            }
          } else if (operation === 'remove') {
            const targetMatch = path.match(/members\[value eq "([^"]+)"\]/);
            const removeIds = targetMatch ? [targetMatch[1]] : memberIds;
            if (removeIds.length > 0) {
              await this.db
                .deleteFrom('groupUsers')
                .where('groupId', '=', group.id)
                .where('userId', 'in', removeIds)
                .execute();
            }
          }
        }
      }
    } else {
      await executeTx(this.db, async (trx) => {
        if (body.displayName) {
          await this.groupRepo.update(
            {
              name: String(body.displayName),
              ...(body.externalId !== undefined
                ? { scimExternalId: body.externalId ? String(body.externalId) : null }
                : {}),
            },
            group.id,
            workspace.id,
            trx,
          );
        }
        if (Array.isArray(body.members)) {
          await trx
            .deleteFrom('groupUsers')
            .where('groupId', '=', group.id)
            .execute();
          const ids = body.members.map((m: any) => String(m.value)).filter(Boolean);
          if (ids.length > 0) {
            await trx
              .insertInto('groupUsers')
              .values(ids.map((userId) => ({ groupId: group.id, userId })))
              .execute();
          }
        }
      });
    }

    return this.getGroup(group.id, workspace);
  }

  async deleteGroup(id: string, workspace: Workspace): Promise<void> {
    const group = await this.groupRepo.findById(id, workspace.id);
    if (!group) {
      throw new NotFoundException('Group not found');
    }
    if (group.isDefault) {
      throw new BadRequestException('Cannot delete the default group');
    }
    await this.groupRepo.delete(group.id, workspace.id, {});
  }
}
