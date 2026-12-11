import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { embed, streamText } from 'ai';
import { FastifyReply } from 'fastify';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { isPageEmbeddingsTableExists } from '@docmost/db/helpers/helpers';
import { SearchService } from '../../../core/search/search.service';
import { jsonToText } from '../../../collaboration/collaboration.util';
import { AiAnswersDto } from '../dto/ai.dto';
import { AiProviderService } from './ai-provider.service';

export interface AiSearchSource {
  pageId: string;
  title: string;
  slugId: string;
  spaceSlug: string;
  similarity: number;
  distance: number;
  chunkIndex: number;
  excerpt: string;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function buildExcerpt(text: string, query: string, maxLen = 320): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const idx = clean.toLowerCase().indexOf(query.trim().toLowerCase());
  if (idx === -1) return `${clean.slice(0, maxLen)}...`;
  const start = Math.max(0, idx - 80);
  const end = Math.min(clean.length, start + maxLen);
  return `${start > 0 ? '...' : ''}${clean.slice(start, end)}${end < clean.length ? '...' : ''}`;
}

@Injectable()
export class AiSearchService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly searchService: SearchService,
    private readonly aiProvider: AiProviderService,
  ) {}

  async findRelevantSources(
    dto: AiAnswersDto,
    user: User,
    workspace: Workspace,
  ): Promise<AiSearchSource[]> {
    const embeddingSources = await this.searchByEmbeddings(
      dto,
      user,
      workspace,
    );
    if (embeddingSources.length > 0) {
      return embeddingSources;
    }

    const searchResult = await this.searchService.searchPage(
      {
        query: dto.query,
        spaceId: dto.spaceId,
        creatorId: dto.creatorId,
        labelIds: dto.labelIds,
        titleOnly: dto.titleOnly,
        includeArchived: dto.includeArchived,
        verifiedOnly: dto.verifiedOnly,
        limit: 8,
      } as any,
      { userId: user.id, workspaceId: workspace.id },
    );

    let items: Array<{ id: string; space?: { slug?: string } }> =
      searchResult.items ?? [];
    if (items.length === 0) {
      items = await this.fallbackTitleContentSearch(dto, user, workspace);
    }

    const sources: AiSearchSource[] = [];
    for (let i = 0; i < items.slice(0, 6).length; i++) {
      const item = items[i];
      const page = await this.pageRepo.findById(item.id, {
        includeContent: true,
        includeSpace: true,
      });
      if (!page || page.deletedAt) continue;

      const text =
        page.textContent ||
        (page.content ? jsonToText(page.content as any) : '');
      const excerpt = buildExcerpt(text || page.title || '', dto.query);
      const similarity = Math.max(0.1, 1 - i * 0.1);
      sources.push({
        pageId: page.id,
        title: page.title || 'Untitled',
        slugId: page.slugId,
        spaceSlug: (page as any).space?.slug ?? (item as any).space?.slug ?? '',
        similarity,
        distance: 1 - similarity,
        chunkIndex: 0,
        excerpt,
      });
    }

    return sources;
  }

  async streamAnswer(
    dto: AiAnswersDto,
    user: User,
    workspace: Workspace,
    reply: FastifyReply,
  ): Promise<void> {
    if ((workspace.settings as any)?.ai?.search !== true) {
      throw new ForbiddenException(
        'AI search is disabled in workspace AI settings',
      );
    }

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const writeSse = (payload: unknown) => {
      reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const sources = await this.findRelevantSources(dto, user, workspace);
      writeSse({ sources });

      if (sources.length === 0) {
        writeSse({
          content:
            'No matching pages were found in your accessible workspace spaces.',
        });
        reply.raw.write('data: [DONE]\n\n');
        return;
      }

      const contextText = sources
        .map(
          (src, idx) =>
            `[${idx + 1}] Title: ${src.title}\nExcerpt: ${src.excerpt}`,
        )
        .join('\n\n');

      const abortController = new AbortController();
      reply.raw.on('close', () => abortController.abort());

      const model = this.aiProvider.getCompletionModel();
      const result = streamText({
        model,
        system:
          'You answer workspace questions concisely using only the provided Docmost page excerpts. Cite titles when helpful and clearly state if the context does not contain the answer.',
        prompt: `Question: ${dto.query}\n\nWorkspace excerpts:\n${contextText}`,
        abortSignal: abortController.signal,
      });

      for await (const chunk of result.textStream) {
        if (chunk) {
          writeSse({ content: chunk });
        }
      }
      reply.raw.write('data: [DONE]\n\n');
    } catch (err) {
      if ((err as any)?.name !== 'AbortError') {
        const message =
          err instanceof Error ? err.message : 'AI search failed';
        writeSse({ error: message });
      }
    } finally {
      reply.raw.end();
    }
  }

  private async searchByEmbeddings(
    dto: AiAnswersDto,
    user: User,
    workspace: Workspace,
  ): Promise<AiSearchSource[]> {
    const embeddingModel = this.aiProvider.getEmbeddingModel();
    if (!embeddingModel) return [];

    const hasTable = await isPageEmbeddingsTableExists(this.db);
    if (!hasTable) return [];

    const { embedding } = await embed({
      model: embeddingModel,
      value: dto.query,
    });

    const rows = await (this.db as any)
      .selectFrom('pageEmbeddings')
      .innerJoin('pages', 'pages.id', 'pageEmbeddings.pageId')
      .innerJoin('spaces', 'spaces.id', 'pageEmbeddings.spaceId')
      .select([
        'pageEmbeddings.pageId',
        'pageEmbeddings.chunkIndex',
        'pageEmbeddings.embedding',
        'pageEmbeddings.metadata',
        'pages.title',
        'pages.slugId',
        'pages.textContent',
        'spaces.slug as spaceSlug',
      ])
      .where('pageEmbeddings.workspaceId', '=', workspace.id)
      .where('pageEmbeddings.deletedAt', 'is', null)
      .where('pages.deletedAt', 'is', null)
      .$if(Boolean(dto.spaceId), (qb: any) =>
        qb.where('pages.spaceId', '=', dto.spaceId),
      )
      .$if(!dto.includeArchived, (qb: any) =>
        qb.where(
          'pages.spaceId',
          'in',
          this.spaceMemberRepo.getUserSpaceIdsQuery(user.id, {
            excludeArchived: true,
          }),
        ),
      )
      .$if(Boolean(dto.includeArchived), (qb: any) =>
        qb.where(
          'pages.spaceId',
          'in',
          this.spaceMemberRepo.getUserSpaceIdsQuery(user.id),
        ),
      )
      .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id))
      .limit(200)
      .execute();

    if (!rows.length) return [];

    return rows
      .map((row: any) => {
        const vec = Array.isArray(row.embedding)
          ? row.embedding.map(Number)
          : [];
        const similarity = cosineSimilarity(embedding, vec);
        const chunkText =
          typeof row.metadata?.text === 'string'
            ? row.metadata.text
            : row.textContent || row.title || '';
        return {
          pageId: row.pageId,
          title: row.title || 'Untitled',
          slugId: row.slugId,
          spaceSlug: row.spaceSlug,
          similarity,
          distance: 1 - similarity,
          chunkIndex: row.chunkIndex ?? 0,
          excerpt: buildExcerpt(chunkText, dto.query),
        };
      })
      .sort((a: AiSearchSource, b: AiSearchSource) => b.similarity - a.similarity)
      .slice(0, 6);
  }

  private async fallbackTitleContentSearch(
    dto: AiAnswersDto,
    user: User,
    workspace: Workspace,
  ) {
    const pattern = `%${dto.query.trim().replace(/[\\%_]/g, '\\$&')}%`;
    return this.db
      .selectFrom('pages')
      .select(['id', 'slugId', 'title'])
      .where('workspaceId', '=', workspace.id)
      .where('deletedAt', 'is', null)
      .$if(Boolean(dto.spaceId), (qb) => qb.where('spaceId', '=', dto.spaceId!))
      .where(
        'spaceId',
        'in',
        this.spaceMemberRepo.getUserSpaceIdsQuery(user.id, {
          excludeArchived: !dto.includeArchived,
        }),
      )
      .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id))
      .where((eb) =>
        eb.or([
          eb('title', 'ilike', pattern),
          eb('textContent', 'ilike', pattern),
        ]),
      )
      .orderBy('updatedAt', 'desc')
      .limit(6)
      .execute();
  }
}
