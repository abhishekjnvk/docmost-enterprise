import { Injectable, Logger } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { ShareRepo } from '@docmost/db/repos/share/share.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import { SearchDTO } from '../../../core/search/dto/search.dto';
import { SearchResponseDto } from '../../../core/search/dto/search-response.dto';
import {
  resolveVerificationStatus,
  VerificationStatus,
} from '../../../core/page/verification/page-verification-status.utils';

/** Statuses the search "Verified only" filter matches. */
const VERIFIED_SEARCH_STATUSES = new Set<VerificationStatus>([
  VerificationStatus.VERIFIED,
  VerificationStatus.EXPIRING,
  VerificationStatus.APPROVED,
]);

function isVerifiedSearchStatus(status?: VerificationStatus): boolean {
  return status ? VERIFIED_SEARCH_STATUSES.has(status) : false;
}
import {
  TypesensePageDocument,
  TypesenseService,
} from '../typesense.service';

@Injectable()
export class PageSearchService {
  private readonly logger = new Logger(PageSearchService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly typesenseService: TypesenseService,
    private readonly pageRepo: PageRepo,
    private readonly shareRepo: ShareRepo,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
  ) {}

  /** Backfill for one workspace: indexes every live page in batches. */
  async indexWorkspacePages(workspaceId: string): Promise<void> {
    if (!this.typesenseService.isEnabled()) return;

    const batchSize = 250;
    let cursor: string | null = null;
    for (;;) {
      let query = this.db
        .selectFrom('pages')
        .select('id')
        .where('workspaceId', '=', workspaceId)
        .where('deletedAt', 'is', null)
        .orderBy('id', 'asc')
        .limit(batchSize);

      if (cursor) {
        query = query.where('id', '>', cursor);
      }

      const batch = await query.execute();
      if (batch.length === 0) break;

      await this.indexPages(batch.map((page) => page.id));

      cursor = batch[batch.length - 1].id;
      if (batch.length < batchSize) break;
    }
  }

  async indexPages(pageIds: string[]): Promise<void> {
    const uniqueIds = Array.from(new Set(pageIds.filter(Boolean)));
    if (uniqueIds.length === 0) return;
    if (!this.typesenseService.isEnabled()) return;

    const pages = await this.db
      .selectFrom('pages')
      .select([
        'id',
        'slugId',
        'title',
        'textContent',
        'icon',
        'parentPageId',
        'workspaceId',
        'spaceId',
        'creatorId',
        'createdAt',
        'updatedAt',
        'deletedAt',
      ])
      .where('id', 'in', uniqueIds)
      .execute();

    const activePages = pages.filter((p) => !p.deletedAt);
    const activeSet = new Set(activePages.map((p) => p.id));
    const toRemove = uniqueIds.filter((id) => !activeSet.has(id));

    if (toRemove.length > 0) {
      await this.typesenseService.deleteDocumentsByIds(toRemove);
    }

    if (activePages.length === 0) return;

    const activeIds = activePages.map((p) => p.id);

    const [labelRows, verificationRows] = await Promise.all([
      this.db
        .selectFrom('pageLabels')
        .select(['pageId', 'labelId'])
        .where('pageId', 'in', activeIds)
        .execute(),
      this.db
        .selectFrom('pageVerifications')
        .select(['pageId', 'type', 'status', 'expiresAt', 'invalidatedAt'])
        .where('pageId', 'in', activeIds)
        .execute(),
    ]);

    const labelsByPageId = new Map<string, string[]>();
    for (const row of labelRows) {
      const existing = labelsByPageId.get(row.pageId) ?? [];
      existing.push(row.labelId);
      labelsByPageId.set(row.pageId, existing);
    }

    const verifiedByPageId = new Map<string, boolean>();
    for (const row of verificationRows) {
      const status = resolveVerificationStatus(row);
      verifiedByPageId.set(row.pageId, isVerifiedSearchStatus(status));
    }

    const docs: TypesensePageDocument[] = activePages.map((page) => ({
      id: page.id,
      slugId: page.slugId,
      title: page.title ?? '',
      ...(page.textContent ? { textContent: page.textContent } : {}),
      ...(page.icon ? { icon: page.icon } : {}),
      ...(page.parentPageId ? { parentPageId: page.parentPageId } : {}),
      workspaceId: page.workspaceId,
      spaceId: page.spaceId,
      ...(page.creatorId ? { creatorId: page.creatorId } : {}),
      labelIds: labelsByPageId.get(page.id) ?? [],
      isVerified: verifiedByPageId.get(page.id) ?? false,
      createdAt: new Date(page.createdAt).getTime(),
      updatedAt: new Date(page.updatedAt).getTime(),
    }));

    await this.typesenseService.upsertDocuments(docs);
  }

  async removePages(pageIds: string[]): Promise<void> {
    if (!this.typesenseService.isEnabled()) return;
    await this.typesenseService.deleteDocumentsByIds(
      Array.from(new Set(pageIds.filter(Boolean))),
    );
  }

  async removeBySpace(spaceId: string): Promise<void> {
    if (!this.typesenseService.isEnabled() || !spaceId) return;
    await this.typesenseService.deleteByFilter(`spaceId:=${spaceId}`);
  }

  async removeByWorkspace(workspaceId: string): Promise<void> {
    if (!this.typesenseService.isEnabled() || !workspaceId) return;
    await this.typesenseService.deleteByFilter(`workspaceId:=${workspaceId}`);
  }

  async flushAll(): Promise<void> {
    if (!this.typesenseService.isEnabled()) return;
    await this.typesenseService.flushCollection();
  }

  async searchPage(
    searchParams: SearchDTO,
    opts: {
      userId?: string;
      workspaceId: string;
      publicPageIds?: string[];
    },
  ): Promise<{ items: SearchResponseDto[] }> {
    const query = searchParams.query?.trim() ?? '';
    const labelIds = [...new Set(searchParams.labelIds ?? [])];
    const browseByFilters =
      query.length < 1 &&
      (labelIds.length > 0 ||
        Boolean(searchParams.creatorId) ||
        searchParams.verifiedOnly === true);

    if (query.length < 1 && !browseByFilters) {
      return { items: [] };
    }

    const filters: string[] = [`workspaceId:=${opts.workspaceId}`];

    if (searchParams.spaceId && opts.userId) {
      filters.push(`spaceId:=${searchParams.spaceId}`);
    } else if (opts.userId && !searchParams.spaceId) {
      const userSpaceIds = await this.spaceMemberRepo.getUserSpaceIds(
        opts.userId,
        {
          excludeArchived: !searchParams.includeArchived,
        },
      );
      if (!userSpaceIds || userSpaceIds.length === 0) {
        return { items: [] };
      }
      filters.push(`spaceId:=[${userSpaceIds.join(',')}]`);
    } else if (opts.publicPageIds && !opts.userId) {
      if (opts.publicPageIds.length === 0) {
        return { items: [] };
      }
      filters.push(`id:=[${opts.publicPageIds.join(',')}]`);
    } else if (searchParams.shareId && !searchParams.spaceId && !opts.userId) {
      const share = await this.shareRepo.findById(searchParams.shareId);
      if (!share || share.workspaceId !== opts.workspaceId) {
        return { items: [] };
      }
      const isRestricted = await this.pagePermissionRepo.hasRestrictedAncestor(
        share.pageId,
      );
      if (isRestricted) {
        return { items: [] };
      }

      const pageIdsToSearch: string[] = [];
      if (share.includeSubPages) {
        const pageList =
          await this.pageRepo.getPageAndDescendantsExcludingRestricted(
            share.pageId,
            { includeContent: false },
          );
        pageIdsToSearch.push(...pageList.map((p) => p.id));
      } else {
        pageIdsToSearch.push(share.pageId);
      }

      if (pageIdsToSearch.length === 0) {
        return { items: [] };
      }
      filters.push(`id:=[${pageIdsToSearch.join(',')}]`);
    } else {
      return { items: [] };
    }

    if (searchParams.creatorId) {
      filters.push(`creatorId:=${searchParams.creatorId}`);
    }
    if (labelIds.length > 0) {
      filters.push(`labelIds:=[${labelIds.join(',')}]`);
    }
    if (searchParams.verifiedOnly === true) {
      filters.push('isVerified:=true');
    }

    const limit = searchParams.limit || 25;
    const offset = searchParams.offset || 0;
    const titleOnly = searchParams.titleOnly === true;

    const searchPayload: Record<string, any> = {
      q: browseByFilters ? '*' : query,
      query_by: titleOnly ? 'title' : 'title,textContent',
      ...(!titleOnly && !browseByFilters ? { query_by_weights: '3,1' } : {}),
      filter_by: filters.join(' && '),
      sort_by: browseByFilters ? 'updatedAt:desc' : '_text_match:desc,updatedAt:desc',
      highlight_full_fields: titleOnly ? 'title' : 'title,textContent',
      highlight_start_tag: '<b>',
      highlight_end_tag: '</b>',
      snippet_threshold: 30,
      limit: opts.userId ? Math.min(limit * 2, 100) : limit,
      offset,
    };

    const result = await this.typesenseService.searchPages(searchPayload);
    let hits: any[] = result?.hits ?? [];

    if (opts.userId && hits.length > 0) {
      const hitPageIds = hits.map((h) => h.document.id);
      const accessibleIds =
        await this.pagePermissionRepo.filterAccessiblePageIds({
          pageIds: hitPageIds,
          userId: opts.userId,
          spaceId: searchParams.spaceId,
        });
      const accessibleSet = new Set(accessibleIds);
      hits = hits.filter((h) => accessibleSet.has(h.document.id));
    }

    hits = hits.slice(0, limit);
    if (hits.length === 0) {
      return { items: [] };
    }

    const resultPageIds = hits.map((h) => h.document.id);
    const spaceIds = Array.from(
      new Set(hits.map((h) => h.document.spaceId).filter(Boolean)),
    );

    const [spaces, verifications] = await Promise.all([
      !searchParams.shareId && !opts.publicPageIds && spaceIds.length > 0
        ? this.db
            .selectFrom('spaces')
            .select(['id', 'name', 'slug', 'logo', 'archivedAt'])
            .where('id', 'in', spaceIds)
            .execute()
        : Promise.resolve([]),
      this.db
        .selectFrom('pageVerifications')
        .select(['pageId', 'type', 'status', 'expiresAt', 'invalidatedAt'])
        .where('pageId', 'in', resultPageIds)
        .execute(),
    ]);

    const spaceById = new Map(spaces.map((s) => [s.id, s]));
    const verificationByPageId = new Map<string, VerificationStatus>(
      verifications.map((v) => [v.pageId, resolveVerificationStatus(v)]),
    );

    const items: SearchResponseDto[] = [];
    for (const hit of hits) {
      const doc = hit.document as TypesensePageDocument;
      const verificationStatus = verificationByPageId.get(doc.id);

      // Guard against stale Typesense verification flag after expiry
      if (
        searchParams.verifiedOnly === true &&
        !isVerifiedSearchStatus(verificationStatus)
      ) {
        continue;
      }

      const contentHighlight =
        hit.highlights?.find((h: any) => h.field === 'textContent')
          ?.snippet ??
        hit.highlights?.find((h: any) => h.field === 'title')?.snippet ??
        '';

      const highlight = String(contentHighlight)
        .replace(/<mark>/g, '<b>')
        .replace(/<\/mark>/g, '</b>')
        .replace(/\r\n|\r|\n/g, ' ')
        .replace(/\s+/g, ' ');

      const matchedText = [
        ...new Set(
          Array.from(
            highlight.matchAll(/<b>([^<]*)<\/b>/gi),
            (m) => m[1],
          ),
        ),
      ];

      const dto: any = {
        id: doc.id,
        slugId: doc.slugId,
        title: doc.title,
        icon: doc.icon ?? null,
        parentPageId: doc.parentPageId ?? null,
        creatorId: doc.creatorId ?? null,
        rank: hit.text_match ?? 0,
        highlight,
        matchedText,
        wholeWord: true,
        createdAt: new Date(doc.createdAt),
        updatedAt: new Date(doc.updatedAt),
        ...(verificationStatus ? { verificationStatus } : {}),
      };

      if (!searchParams.shareId && !opts.publicPageIds) {
        dto.space = spaceById.get(doc.spaceId) ?? null;
      }

      items.push(dto);
    }

    return { items };
  }
}
