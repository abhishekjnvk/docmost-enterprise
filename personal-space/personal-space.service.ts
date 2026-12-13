import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { SpaceService } from '../../core/space/services/space.service';
import { generateSlugId } from '../../common/helpers';
import { CreatePersonalSpaceDto } from './dto/personal-space.dto';

@Injectable()
export class PersonalSpaceService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly spaceRepo: SpaceRepo,
    private readonly spaceService: SpaceService,
  ) {}

  async getInfo(user: User, workspace: Workspace) {
    const space = await this.db
      .selectFrom('spaces')
      .selectAll()
      .where('workspaceId', '=', workspace.id)
      .where('creatorId', '=', user.id)
      .where('isPersonal', '=', true)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!space) {
      return null;
    }

    return {
      ...space,
      membership: {
        userId: user.id,
        role: 'admin',
      },
    };
  }

  async create(
    dto: CreatePersonalSpaceDto,
    user: User,
    workspace: Workspace,
  ) {
    if ((workspace.settings as any)?.spaces?.allowPersonal !== true) {
      throw new ForbiddenException(
        'Personal spaces are disabled in workspace settings',
      );
    }

    const existing = await this.getInfo(user, workspace);
    if (existing) {
      throw new BadRequestException('Personal space already exists');
    }

    // A trashed personal space holds the user's slot until it is purged.
    const trashed = await this.db
      .selectFrom('spaces')
      .select('id')
      .where('workspaceId', '=', workspace.id)
      .where('creatorId', '=', user.id)
      .where('isPersonal', '=', true)
      .where('deletedAt', 'is not', null)
      .executeTakeFirst();

    if (trashed) {
      throw new BadRequestException(
        'Your personal space is in the trash. Restore it before creating a new one.',
      );
    }

    const firstName = (user.name ?? '').trim().split(/\s+/)[0] || 'My';
    const name = dto.name?.trim() || `${firstName}'s space`;
    const slug = await this.generateUniqueSlug(workspace.id);

    const space = await this.spaceService.createSpace(
      user,
      workspace.id,
      { name, slug } as any,
      undefined,
      { isPersonal: true },
    );

    return {
      ...space,
      membership: {
        userId: user.id,
        role: 'admin',
      },
    };
  }

  private async generateUniqueSlug(workspaceId: string): Promise<string> {
    for (let i = 0; i < 8; i++) {
      const candidate = `ps${generateSlugId().slice(0, 6).toLowerCase()}`;
      const exists = await this.spaceRepo.slugExists(candidate, workspaceId);
      if (!exists) {
        return candidate;
      }
    }
    return `ps${Date.now().toString(36).slice(-6)}`;
  }
}
