import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { SearchDTO } from '../../../core/search/dto/search.dto';
import {
  TypesenseAttachmentDocument,
  TypesenseService,
} from '../typesense.service';

const ATTACHMENT_BATCH_SIZE = 250;

/**
 * Indexes attachment text in the attachments collection. Attachment text is
 * produced by the attachment indexer; this only mirrors what it stored.
 */
@Injectable()
export class AttachmentSearchService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly typesenseService: TypesenseService,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
  ) {}

  isEnabled(): boolean {
    return this.typesenseService.isEnabled();
  }

  /**
   * Attachment search on the search backend. Typesense decides what matches and
   * in which order; Postgres hydrates the row and enforces page access, so the
   * response only ever contains attachments the caller may see.
   */
  async searchAttachments(
    searchParams: SearchDTO,
    user: User,
    workspace: Workspace,
  ) {
    const query = searchParams.query?.trim() ?? '';
    const browseByCreator = query.length < 1 && Boolean(searchParams.creatorId);
    if (query.length < 1 && !browseByCreator) {
      return { items: [] };
    }

    const titleOnly = searchParams.titleOnly === true;
    const limit = searchParams.limit || 25;
    const offset = searchParams.offset || 0;

    const filters = [`workspaceId:=${workspace.id}`];
    if (searchParams.spaceId) filters.push(`spaceId:=${searchParams.spaceId}`);
    if (searchParams.creatorId) {
      filters.push(`creatorId:=${searchParams.creatorId}`);
    }

    // Access is checked after the search, so ask for more hits than needed.
    const result = await this.typesenseService.searchAttachments({
      q: browseByCreator ? '*' : query,
      query_by: titleOnly ? 'fileName' : 'fileName,textContent',
      filter_by: filters.join(' && '),
      sort_by: browseByCreator
        ? 'updatedAt:desc'
        : '_text_match:desc,updatedAt:desc',
      highlight_full_fields: titleOnly ? 'fileName' : 'fileName,textContent',
      highlight_start_tag: '<b>',
      highlight_end_tag: '</b>',
      snippet_threshold: 30,
      limit: Math.min((offset + limit) * 2, 250),
      offset: 0,
    });

    const hits: any[] = result?.hits ?? [];
    if (hits.length === 0) return { items: [] };

    const hitIds: string[] = hits.map((hit) => hit.document.id);
    const order = new Map(hitIds.map((id, index) => [id, index]));
    const highlightById = new Map<string, string>();
    for (const hit of hits) {
      const snippet =
        hit.highlights?.find((h: any) => h.field === 'textContent')?.snippet ??
        hit.highlights?.find((h: any) => h.field === 'fileName')?.snippet ??
        '';
      highlightById.set(
        hit.document.id,
        String(snippet).replace(/<mark>/g, '<b>').replace(/<\/mark>/g, '</b>'),
      );
    }

    let dbQuery = this.db
      .selectFrom('attachments')
      .innerJoin('pages', 'pages.id', 'attachments.pageId')
      .innerJoin('spaces', 'spaces.id', 'pages.spaceId')
      .select([
        'attachments.id',
        'attachments.fileName',
        'attachments.pageId',
        'attachments.creatorId',
        'attachments.createdAt',
        'attachments.updatedAt',
        'spaces.id as spaceId',
        'spaces.name as spaceName',
        'spaces.slug as spaceSlug',
        'spaces.logo as spaceLogo',
        'spaces.archivedAt as spaceArchivedAt',
        'pages.title as pageTitle',
        'pages.slugId as pageSlugId',
      ])
      .where('attachments.id', 'in', hitIds)
      .where('attachments.workspaceId', '=', workspace.id)
      .where('attachments.deletedAt', 'is', null)
      .where('attachments.aiChatId', 'is', null)
      .where('attachments.templateId', 'is', null)
      .where('pages.deletedAt', 'is', null)
      .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id));

    if (!searchParams.spaceId) {
      dbQuery = dbQuery.where(
        'pages.spaceId',
        'in',
        this.spaceMemberRepo.getUserSpaceIdsQuery(user.id, {
          excludeArchived: !searchParams.includeArchived,
        }),
      );
    }

    const rows = await dbQuery.execute();
    const items = rows
      .sort(
        (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
      )
      .slice(offset, offset + limit)
      .map((row) => ({
        id: row.id,
        fileName: row.fileName,
        pageId: row.pageId!,
        creatorId: row.creatorId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        rank: 0,
        highlight: highlightById.get(row.id) ?? '',
        space: {
          id: row.spaceId,
          name: row.spaceName,
          slug: row.spaceSlug,
          logo: row.spaceLogo,
          archivedAt: row.spaceArchivedAt,
        },
        page: {
          id: row.pageId!,
          title: row.pageTitle,
          slugId: row.pageSlugId,
        },
      }));

    return { items };
  }

  async indexAttachments(attachmentIds: string[]): Promise<void> {
    const uniqueIds = Array.from(new Set(attachmentIds.filter(Boolean)));
    if (uniqueIds.length === 0) return;
    if (!this.typesenseService.isEnabled()) return;

    const attachments = await this.db
      .selectFrom('attachments')
      .select([
        'id',
        'fileName',
        'textContent',
        'fileExt',
        'mimeType',
        'pageId',
        'spaceId',
        'workspaceId',
        'createdAt',
        'updatedAt',
        'deletedAt',
      ])
      .where('id', 'in', uniqueIds)
      .execute();

    const active = attachments.filter((a) => !a.deletedAt);
    const activeIds = new Set(active.map((a) => a.id));
    const toRemove = uniqueIds.filter((id) => !activeIds.has(id));

    if (toRemove.length > 0) {
      await this.typesenseService.deleteAttachmentsByIds(toRemove);
    }
    if (active.length === 0) return;

    await this.typesenseService.upsertAttachments(
      active.map((attachment) => this.toDocument(attachment)),
    );
  }

  async removeAttachments(attachmentIds: string[]): Promise<void> {
    if (!this.typesenseService.isEnabled()) return;
    await this.typesenseService.deleteAttachmentsByIds(
      Array.from(new Set(attachmentIds.filter(Boolean))),
    );
  }

  /** Backfill for one workspace, in id order so reruns stay cheap. */
  async indexWorkspaceAttachments(workspaceId: string): Promise<void> {
    if (!this.typesenseService.isEnabled()) return;

    let cursor: string | null = null;
    for (;;) {
      let query = this.db
        .selectFrom('attachments')
        .select([
          'id',
          'fileName',
          'textContent',
          'fileExt',
          'mimeType',
          'pageId',
          'spaceId',
          'workspaceId',
          'createdAt',
          'updatedAt',
        ])
        .where('workspaceId', '=', workspaceId)
        .where('deletedAt', 'is', null)
        .orderBy('id', 'asc')
        .limit(ATTACHMENT_BATCH_SIZE);

      if (cursor) {
        query = query.where('id', '>', cursor);
      }

      const batch = await query.execute();
      if (batch.length === 0) break;

      await this.typesenseService.upsertAttachments(
        batch.map((attachment) => this.toDocument(attachment)),
      );

      cursor = batch[batch.length - 1].id;
      if (batch.length < ATTACHMENT_BATCH_SIZE) break;
    }
  }

  private toDocument(attachment: {
    id: string;
    fileName: string;
    textContent: string | null;
    fileExt: string | null;
    mimeType: string | null;
    creatorId?: string | null;
    pageId: string | null;
    spaceId: string | null;
    workspaceId: string;
    createdAt: unknown;
    updatedAt: unknown;
  }): TypesenseAttachmentDocument {
    return {
      id: attachment.id,
      fileName: attachment.fileName ?? '',
      ...(attachment.textContent
        ? { textContent: attachment.textContent }
        : {}),
      ...(attachment.fileExt ? { fileExt: attachment.fileExt } : {}),
      ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
      ...(attachment.creatorId ? { creatorId: attachment.creatorId } : {}),
      ...(attachment.pageId ? { pageId: attachment.pageId } : {}),
      ...(attachment.spaceId ? { spaceId: attachment.spaceId } : {}),
      workspaceId: attachment.workspaceId,
      createdAt: new Date(attachment.createdAt as string).getTime(),
      updatedAt: new Date(attachment.updatedAt as string).getTime(),
    };
  }
}
