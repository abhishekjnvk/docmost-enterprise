import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';

const ICON_TYPES = {
  workspace: 'workspace-icon',
  space: 'space-icon',
} as const;

/** `/api` prefix plus the attachment route the client renders icons from. */
const ATTACHMENT_ICON_PATH = '/api/attachments/img';

/**
 * Resolves the icon a workspace wants in the browser tab.
 *
 * `EE_FAVICON_SPACE` names a space slug to take the icon from. Without it the
 * uploaded workspace icon wins, and failing that the oldest space that has one,
 * so a single upload shows up as the tab icon without further setup.
 */
@Injectable()
export class FaviconService {
  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  async resolveIconUrl(workspaceId: string, workspaceLogo?: string | null) {
    const requestedSlug = (process.env.EE_FAVICON_SPACE ?? '').trim();

    if (requestedSlug) {
      const space = await this.findSpace(workspaceId, requestedSlug);
      if (space?.logo) return this.iconUrl(ICON_TYPES.space, space.logo);
    }

    if (workspaceLogo) return this.iconUrl(ICON_TYPES.workspace, workspaceLogo);

    const space = await this.findFirstSpaceWithIcon(workspaceId);
    if (space?.logo) return this.iconUrl(ICON_TYPES.space, space.logo);

    return null;
  }

  private iconUrl(type: string, logo: string) {
    return `${ATTACHMENT_ICON_PATH}/${type}/${encodeURIComponent(logo)}`;
  }

  private findSpace(workspaceId: string, slug: string) {
    return this.db
      .selectFrom('spaces')
      .select(['logo'])
      .where('workspaceId', '=', workspaceId)
      .where('slug', '=', slug)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
  }

  private findFirstSpaceWithIcon(workspaceId: string) {
    return this.db
      .selectFrom('spaces')
      .select(['logo'])
      .where('workspaceId', '=', workspaceId)
      .where('logo', 'is not', null)
      .where('deletedAt', 'is', null)
      .where('archivedAt', 'is', null)
      .where('isPersonal', '=', false)
      .orderBy('createdAt', 'asc')
      .executeTakeFirst();
  }
}
