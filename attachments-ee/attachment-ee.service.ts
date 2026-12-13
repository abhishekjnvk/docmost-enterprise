import {
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { AttachmentRepo } from '@docmost/db/repos/attachment/attachment.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { sql } from 'kysely';
import * as mammoth from 'mammoth';
import { extractText, processPdf } from '@docmost/pdf-inspector';
import { StorageService } from '../../integrations/storage/storage.service';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { QueueJob, QueueName } from '../../integrations/queue/constants';
import { Feature } from '../../common/features';
import SpaceAbilityFactory from '../../core/casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../core/casl/interfaces/space-ability.type';
import { SearchDTO } from '../../core/search/dto/search.dto';
import { AttachmentSearchService } from '../typesense/services/attachment-search.service';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const tsquery = require('pg-tsquery')();

const PLAIN_TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.xml',
  '.html',
  '.htm',
  '.log',
  '.yaml',
  '.yml',
]);

const MAX_INDEXED_TEXT_LENGTH = 1_000_000;

@Injectable()
export class AttachmentEeService {
  private readonly logger = new Logger(AttachmentEeService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly attachmentRepo: AttachmentRepo,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
    private readonly pageRepo: PageRepo,
    private readonly storageService: StorageService,
    private readonly environmentService: EnvironmentService,
    private readonly licenseCheckService: LicenseCheckService,
    private readonly spaceAbility: SpaceAbilityFactory,
    @InjectQueue(QueueName.SEARCH_QUEUE) private readonly searchQueue: Queue,
    private readonly attachmentSearchService: AttachmentSearchService,
  ) {}

  private isFeatureEnabledForWorkspace(_workspace?: Workspace | null): boolean {
    return true;
  }

  ensureSearchEnabled(workspace: Workspace): void {
    if (!this.isFeatureEnabledForWorkspace(workspace)) {
      throw new ForbiddenException('This feature requires a valid license');
    }
  }

  async extractTextFromBuffer(
    buffer: Buffer,
    fileExt: string,
    mimeType?: string | null,
  ): Promise<string> {
    const ext = (fileExt || '').toLowerCase();

    let raw = '';
    if (ext === '.pdf' || mimeType === 'application/pdf') {
      raw = extractText(buffer) ?? '';
      if (!raw.trim()) {
        raw = processPdf(buffer).markdown ?? '';
      }
    } else if (
      ext === '.docx' ||
      mimeType ===
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      const result = await mammoth.extractRawText({ buffer });
      raw = result.value ?? '';
    } else if (
      PLAIN_TEXT_EXTENSIONS.has(ext) ||
      mimeType?.startsWith('text/')
    ) {
      raw = buffer.toString('utf8');
      if (ext === '.html' || ext === '.htm') {
        raw = raw.replace(/<[^>]+>/g, ' ');
      }
    }

    return raw
      .replace(/\0/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_INDEXED_TEXT_LENGTH);
  }

  async indexAttachment(attachmentId: string): Promise<void> {
    const attachment = await this.attachmentRepo.findById(attachmentId);
    if (
      !attachment ||
      attachment.deletedAt ||
      attachment.aiChatId ||
      attachment.templateId ||
      !attachment.pageId
    ) {
      return;
    }

    const workspace = await this.workspaceRepo.findById(attachment.workspaceId);
    if (!this.isFeatureEnabledForWorkspace(workspace)) {
      return;
    }

    const ext = (attachment.fileExt || '').toLowerCase();
    const isSupported =
      ext === '.pdf' ||
      ext === '.docx' ||
      PLAIN_TEXT_EXTENSIONS.has(ext) ||
      attachment.mimeType?.startsWith('text/');

    if (!isSupported) {
      return;
    }

    let buffer: Buffer;
    try {
      buffer = await this.storageService.read(attachment.filePath);
    } catch (err) {
      this.logger.warn(
        `Could not read attachment ${attachment.id} (${attachment.filePath}) for indexing`,
        err,
      );
      return;
    }

    const textContent = await this.extractTextFromBuffer(
      buffer,
      attachment.fileExt,
      attachment.mimeType,
    );

    const indexedAt = new Date();
    await this.db
      .updateTable('attachments')
      .set({
        textContent,
        indexedAt,
        updatedAt: indexedAt,
        tsv: sql`setweight(to_tsvector('english', f_unaccent(coalesce(file_name, ''))), 'A') || setweight(to_tsvector('english', f_unaccent(substring(coalesce(${textContent}, ''), 1, 1000000))), 'B')`,
      })
      .where('id', '=', attachment.id)
      .execute();

    if (this.environmentService.getSearchDriver() === 'typesense') {
      await this.searchQueue.add(QueueJob.SEARCH_INDEX_ATTACHMENT, {
        attachmentId: attachment.id,
      });
    }
  }

  async indexAttachments(workspaceId: string): Promise<void> {
    const workspace = await this.workspaceRepo.findById(workspaceId);
    if (!this.isFeatureEnabledForWorkspace(workspace)) {
      return;
    }

    const attachments = await this.db
      .selectFrom('attachments')
      .select('id')
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .where('aiChatId', 'is', null)
      .where('templateId', 'is', null)
      .where('pageId', 'is not', null)
      .where('fileExt', 'in', ['.pdf', '.docx', ...PLAIN_TEXT_EXTENSIONS])
      .where('indexedAt', 'is', null)
      .execute();

    for (const attachment of attachments) {
      try {
        await this.indexAttachment(attachment.id);
      } catch (err) {
        this.logger.warn(
          `Failed indexing attachment ${attachment.id} in workspace ${workspaceId}`,
          err,
        );
      }
    }
  }

  async searchAttachments(
    searchParams: SearchDTO,
    user: User,
    workspace: Workspace,
  ) {
    this.ensureSearchEnabled(workspace);

    if (searchParams.spaceId) {
      const ability = await this.spaceAbility.createForUser(
        user,
        searchParams.spaceId,
      );
      if (ability.cannot(SpaceCaslAction.Read, SpaceCaslSubject.Page)) {
        throw new ForbiddenException();
      }
    }

    const query = searchParams.query?.trim() ?? '';
    const browseByCreator =
      query.length < 1 && Boolean(searchParams.creatorId);

    if (query.length < 1 && !browseByCreator) {
      return { items: [] };
    }

    // With a search backend configured the matches come from its index; page
    // access is still enforced while the rows are hydrated.
    if (
      this.environmentService.getSearchDriver() === 'typesense' &&
      this.attachmentSearchService.isEnabled()
    ) {
      return this.attachmentSearchService.searchAttachments(
        searchParams,
        user,
        workspace,
      );
    }

    const parsedTsQuery = query ? tsquery(query + '*') : '';
    const escapedLike = query.replace(/[\\%_]/g, '\\$&');
    const titleOnly = searchParams.titleOnly === true;

    const rankColumn =
      browseByCreator || !parsedTsQuery
        ? sql<number>`0`.as('rank')
        : titleOnly
          ? sql<number>`word_similarity(lower(${query}), lower(attachments.file_name))`.as(
              'rank',
            )
          : sql<number>`coalesce(ts_rank(attachments.tsv, to_tsquery('english', f_unaccent(${parsedTsQuery}))), 0) + CASE WHEN lower(f_unaccent(attachments.file_name)) LIKE lower(f_unaccent(${`%${escapedLike}%`})) THEN 0.5 ELSE 0 END`.as(
              'rank',
            );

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
        rankColumn,
        'spaces.id as spaceId',
        'spaces.name as spaceName',
        'spaces.slug as spaceSlug',
        'spaces.logo as spaceLogo',
        'spaces.archivedAt as spaceArchivedAt',
        'pages.title as pageTitle',
        'pages.slugId as pageSlugId',
      ])
      .where('attachments.workspaceId', '=', workspace.id)
      .where('attachments.deletedAt', 'is', null)
      .where('attachments.aiChatId', 'is', null)
      .where('attachments.templateId', 'is', null)
      .where('pages.deletedAt', 'is', null)
      .$if(Boolean(searchParams.creatorId), (qb) =>
        qb.where('attachments.creatorId', '=', searchParams.creatorId!),
      )
      .$if(Boolean(searchParams.spaceId), (qb) =>
        qb.where('pages.spaceId', '=', searchParams.spaceId),
      )
      .$if(!searchParams.spaceId, (qb) =>
        qb.where(
          'pages.spaceId',
          'in',
          this.spaceMemberRepo.getUserSpaceIdsQuery(user.id, {
            excludeArchived: !searchParams.includeArchived,
          }),
        ),
      )
      .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id));

    if (!browseByCreator && query) {
      if (titleOnly || !parsedTsQuery) {
        dbQuery = dbQuery.where((eb) =>
          eb(
            sql`lower(f_unaccent(attachments.file_name))`,
            'like',
            sql`lower(f_unaccent(${`%${escapedLike}%`}))`,
          ),
        );
      } else {
        dbQuery = dbQuery.where((eb) =>
          eb.or([
            eb(
              'attachments.tsv',
              '@@',
              sql<string>`to_tsquery('english', f_unaccent(${parsedTsQuery}))`,
            ),
            eb(
              sql`lower(f_unaccent(attachments.file_name))`,
              'like',
              sql`lower(f_unaccent(${`%${escapedLike}%`}))`,
            ),
          ]),
        );
      }
    }

    const rows = await dbQuery
      .$if(browseByCreator, (qb) =>
        qb.orderBy('attachments.updatedAt', 'desc'),
      )
      .$if(!browseByCreator, (qb) => qb.orderBy('rank', 'desc'))
      .limit(searchParams.limit || 25)
      .offset(searchParams.offset || 0)
      .execute();

    const highlightMap = new Map<string, string>();
    if (!browseByCreator && !titleOnly && parsedTsQuery && rows.length > 0) {
      const highlights = await this.db
        .selectFrom('attachments')
        .select([
          'id',
          sql<string>`ts_headline('english', substring(coalesce(text_content, file_name), 1, 100000), to_tsquery('english', f_unaccent(${parsedTsQuery})), 'MinWords=9, MaxWords=10, MaxFragments=3')`.as(
            'highlight',
          ),
        ])
        .where(
          'id',
          'in',
          rows.map((r) => r.id),
        )
        .execute();

      for (const h of highlights) {
        highlightMap.set(
          h.id,
          (h.highlight ?? '').replace(/\r\n|\r|\n/g, ' ').replace(/\s+/g, ' '),
        );
      }
    }

    const items = rows.map((row) => ({
      id: row.id,
      fileName: row.fileName,
      pageId: row.pageId!,
      creatorId: row.creatorId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      rank: row.rank,
      highlight: highlightMap.get(row.id) ?? '',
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
}
