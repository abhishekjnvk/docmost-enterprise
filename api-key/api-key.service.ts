import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { jsonObjectFrom } from 'kysely/helpers/postgres';
import { isUserDisabled } from '../../common/helpers';
import { JwtApiKeyPayload } from '../../core/auth/dto/jwt-payload';
import { TokenService } from '../../core/auth/services/token.service';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import { toJsonb } from '../base/base.types';
import {
  ApiKeyScope,
  CreateApiKeyDto,
  ListApiKeysDto,
  RevokeApiKeyDto,
  UpdateApiKeyDto,
} from './dto/api-key.dto';

const MAX_EXPIRY_MS = 3 * 366 * 24 * 60 * 60 * 1000;
const LAST_USED_THROTTLE_MS = 60 * 1000;

function parseScopes(raw: unknown): ApiKeyScope[] {
  let val = raw;
  if (typeof val === 'string') {
    try {
      val = JSON.parse(val);
    } catch {
      return ['read', 'write'];
    }
  }
  if (Array.isArray(val)) {
    const filtered = val.filter(
      (s): s is ApiKeyScope => s === 'read' || s === 'write',
    );
    if (filtered.length > 0) return filtered;
  }
  return ['read', 'write'];
}

@Injectable()
export class ApiKeyService {
  private readonly logger = new Logger(ApiKeyService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly tokenService: TokenService,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly userRepo: UserRepo,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
  ) {}

  async validateApiKey(payload: JwtApiKeyPayload) {
    const apiKey = await this.db
      .selectFrom('apiKeys')
      .select([
        'id',
        'creatorId',
        'workspaceId',
        'scopes',
        'expiresAt',
        'lastUsedAt',
        'deletedAt',
      ])
      .where('id', '=', payload.apiKeyId)
      .where('workspaceId', '=', payload.workspaceId)
      .where('creatorId', '=', payload.sub)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!apiKey) {
      throw new UnauthorizedException('API key not found or revoked');
    }

    if (apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() <= Date.now()) {
      throw new UnauthorizedException('API key expired');
    }

    const [workspace, user] = await Promise.all([
      this.workspaceRepo.findById(payload.workspaceId),
      this.userRepo.findById(payload.sub, payload.workspaceId, {
        includeTimezone: true,
      }),
    ]);

    if (!workspace || !user || isUserDisabled(user)) {
      throw new UnauthorizedException();
    }

    const now = new Date();
    if (
      !apiKey.lastUsedAt ||
      now.getTime() - new Date(apiKey.lastUsedAt).getTime() > LAST_USED_THROTTLE_MS
    ) {
      void this.db
        .updateTable('apiKeys')
        .set({ lastUsedAt: now })
        .where('id', '=', apiKey.id)
        .execute()
        .catch((err) =>
          this.logger.debug(`Failed updating apiKey lastUsedAt: ${err?.message}`),
        );
    }

    return {
      user,
      workspace,
      apiKey: {
        id: apiKey.id,
        scopes: parseScopes(apiKey.scopes),
      },
    };
  }

  async list(dto: ListApiKeysDto, user: User, workspace: Workspace) {
    if (dto.adminView) {
      const ability = this.workspaceAbility.createForUser(user, workspace);
      if (ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.API)) {
        throw new ForbiddenException();
      }
    }

    const query = this.db
      .selectFrom('apiKeys')
      .select([
        'apiKeys.id',
        'apiKeys.name',
        'apiKeys.scopes',
        'apiKeys.creatorId',
        'apiKeys.workspaceId',
        'apiKeys.expiresAt',
        'apiKeys.lastUsedAt',
        'apiKeys.createdAt',
        'apiKeys.updatedAt',
      ])
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('users')
            .select(['users.id', 'users.name', 'users.email', 'users.avatarUrl'])
            .whereRef('users.id', '=', 'apiKeys.creatorId'),
        ).as('creator'),
      )
      .where('apiKeys.workspaceId', '=', workspace.id)
      .where('apiKeys.deletedAt', 'is', null)
      .$if(!dto.adminView, (qb) => qb.where('apiKeys.creatorId', '=', user.id));

    const result = await executeWithCursorPagination(query, {
      perPage: dto.limit ?? 20,
      cursor: dto.cursor,
      beforeCursor: dto.beforeCursor,
      fields: [
        { expression: 'apiKeys.createdAt', direction: 'desc', key: 'createdAt' },
        { expression: 'apiKeys.id', direction: 'desc', key: 'id' },
      ],
      parseCursor: (c) => ({
        createdAt: new Date(c.createdAt),
        id: c.id,
      }),
    });

    return {
      ...result,
      items: result.items.map((item) => ({
        ...item,
        scopes: parseScopes(item.scopes),
        expiresAt: item.expiresAt ? new Date(item.expiresAt).toISOString() : null,
        lastUsedAt: item.lastUsedAt ? new Date(item.lastUsedAt).toISOString() : null,
        createdAt: new Date(item.createdAt).toISOString(),
        creator: item.creator ?? { id: item.creatorId },
      })),
    };
  }

  async create(dto: CreateApiKeyDto, user: User, workspace: Workspace) {
    const restrictToAdmins =
      (workspace.settings as any)?.api?.restrictToAdmins === true;
    if (restrictToAdmins) {
      const ability = this.workspaceAbility.createForUser(user, workspace);
      if (ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.API)) {
        throw new ForbiddenException(
          'API key creation is restricted to admins',
        );
      }
    }

    const now = Date.now();
    const expiresAt = dto.expiresAt
      ? new Date(dto.expiresAt)
      : new Date(now + 30 * 24 * 60 * 60 * 1000);

    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now) {
      throw new BadRequestException('Expiration date must be in the future');
    }
    if (expiresAt.getTime() - now > MAX_EXPIRY_MS) {
      throw new BadRequestException('Expiration date cannot exceed 3 years');
    }

    const requestedScopes = dto.scopes?.length
      ? Array.from(new Set(dto.scopes))
      : (['read', 'write'] as ApiKeyScope[]);
    const scopes: ApiKeyScope[] = requestedScopes.includes('write')
      ? ['read', 'write']
      : ['read'];

    const inserted = await this.db
      .insertInto('apiKeys')
      .values({
        name: dto.name.trim(),
        creatorId: user.id,
        workspaceId: workspace.id,
        expiresAt,
        scopes: toJsonb(scopes),
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    const expiresInSeconds = Math.max(
      60,
      Math.floor((expiresAt.getTime() - now) / 1000),
    );
    const token = await this.tokenService.generateApiToken({
      apiKeyId: inserted.id,
      user,
      workspaceId: workspace.id,
      expiresIn: expiresInSeconds,
    });

    return {
      id: inserted.id,
      name: inserted.name ?? dto.name.trim(),
      token,
      scopes,
      creatorId: inserted.creatorId,
      workspaceId: inserted.workspaceId,
      expiresAt: inserted.expiresAt
        ? new Date(inserted.expiresAt).toISOString()
        : null,
      lastUsedAt: null,
      createdAt: new Date(inserted.createdAt).toISOString(),
      creator: {
        id: user.id,
        name: user.name,
        email: user.email,
        avatarUrl: user.avatarUrl,
      },
    };
  }

  async update(dto: UpdateApiKeyDto, user: User, workspace: Workspace) {
    const existing = await this.findOwnedOrAdminKey(
      dto.apiKeyId,
      user,
      workspace,
    );

    const updated = await this.db
      .updateTable('apiKeys')
      .set({
        name: dto.name.trim(),
        updatedAt: new Date(),
      })
      .where('id', '=', existing.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    return {
      id: updated.id,
      name: updated.name ?? dto.name.trim(),
      scopes: parseScopes(updated.scopes),
      creatorId: updated.creatorId,
      workspaceId: updated.workspaceId,
      expiresAt: updated.expiresAt
        ? new Date(updated.expiresAt).toISOString()
        : null,
      lastUsedAt: updated.lastUsedAt
        ? new Date(updated.lastUsedAt).toISOString()
        : null,
      createdAt: new Date(updated.createdAt).toISOString(),
      creator: { id: updated.creatorId },
    };
  }

  async revoke(dto: RevokeApiKeyDto, user: User, workspace: Workspace) {
    const existing = await this.findOwnedOrAdminKey(
      dto.apiKeyId,
      user,
      workspace,
    );

    await this.db
      .updateTable('apiKeys')
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where('id', '=', existing.id)
      .execute();
  }

  private async findOwnedOrAdminKey(
    apiKeyId: string,
    user: User,
    workspace: Workspace,
  ) {
    const apiKey = await this.db
      .selectFrom('apiKeys')
      .selectAll()
      .where('id', '=', apiKeyId)
      .where('workspaceId', '=', workspace.id)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!apiKey) {
      throw new NotFoundException('API key not found');
    }

    if (apiKey.creatorId !== user.id) {
      const ability = this.workspaceAbility.createForUser(user, workspace);
      if (ability.cannot(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.API)) {
        throw new ForbiddenException();
      }
    }

    return apiKey;
  }
}
