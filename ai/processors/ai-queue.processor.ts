import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { InjectKysely } from 'nestjs-kysely';
import { embedMany } from 'ai';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { isPageEmbeddingsTableExists } from '@docmost/db/helpers/helpers';
import {
  QueueJob,
  QueueName,
} from '../../../integrations/queue/constants/queue.constants';
import { jsonToText } from '../../../collaboration/collaboration.util';
import { toJsonb } from '../../base/base.types';
import { AiProviderService } from '../services/ai-provider.service';

const CHUNK_SIZE = 1200;
const CHUNK_OVERLAP = 150;

function splitIntoChunks(
  text: string,
): Array<{ text: string; start: number; length: number }> {
  const clean = text.trim();
  if (!clean) return [];
  const chunks: Array<{ text: string; start: number; length: number }> = [];
  let start = 0;
  while (start < clean.length) {
    const end = Math.min(clean.length, start + CHUNK_SIZE);
    const slice = clean.slice(start, end);
    chunks.push({ text: slice, start, length: slice.length });
    if (end >= clean.length) break;
    start = end - CHUNK_OVERLAP;
  }
  return chunks;
}

@Processor(QueueName.AI_QUEUE)
export class AiQueueProcessor extends WorkerHost {
  private readonly logger = new Logger(AiQueueProcessor.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly aiProvider: AiProviderService,
  ) {
    super();
  }

  async process(job: Job<any>): Promise<void> {
    switch (job.name) {
      case QueueJob.WORKSPACE_CREATE_EMBEDDINGS:
      case QueueJob.WORKSPACE_RESET_EMBEDDINGS:
        await this.indexWorkspace(job.data?.workspaceId);
        break;
      case QueueJob.WORKSPACE_DELETE_EMBEDDINGS:
        if (job.data?.workspaceId) {
          await this.deleteWorkspaceEmbeddings(job.data.workspaceId);
        }
        break;
      case QueueJob.PAGE_CREATED:
      case QueueJob.PAGE_CONTENT_UPDATED:
        for (const pageId of (job.data?.pageIds ?? []) as string[]) {
          await this.indexPage(pageId);
        }
        break;
      case QueueJob.GENERATE_PAGE_EMBEDDINGS:
        if (job.data?.pageId) {
          await this.indexPage(job.data.pageId);
        }
        break;
      case QueueJob.DELETE_PAGE_EMBEDDINGS:
        if (job.data?.pageId) {
          await this.deletePageEmbeddings(job.data.pageId);
        }
        break;
      default:
        break;
    }
  }

  private async indexWorkspace(workspaceId?: string) {
    if (!workspaceId) return;
    const model = this.aiProvider.getEmbeddingModel();
    if (!model) return;
    if (!(await isPageEmbeddingsTableExists(this.db))) return;

    const pages = await this.db
      .selectFrom('pages')
      .select(['id'])
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .execute();

    for (const page of pages) {
      await this.indexPage(page.id);
    }
  }

  private async indexPage(pageId: string) {
    const model = this.aiProvider.getEmbeddingModel();
    if (!model) return;
    if (!(await isPageEmbeddingsTableExists(this.db))) return;

    const page = await this.pageRepo.findById(pageId, { includeContent: true });
    if (!page || page.deletedAt) {
      await this.deletePageEmbeddings(pageId);
      return;
    }

    const rawText = [
      page.title || '',
      page.textContent ||
        (page.content ? jsonToText(page.content as any) : ''),
    ]
      .filter(Boolean)
      .join('\n\n');

    const chunks = splitIntoChunks(rawText);
    await this.deletePageEmbeddings(pageId);
    if (chunks.length === 0) return;

    const { embeddings } = await embedMany({
      model,
      values: chunks.map((c) => c.text),
      ...this.aiProvider.getEmbeddingRequestOptions(),
    } as Parameters<typeof embedMany>[0]);

    const modelName = this.aiProvider.getEmbeddingModelName() || 'default';
    for (let i = 0; i < chunks.length; i++) {
      const vec = embeddings[i];
      if (!vec?.length) continue;
      await (this.db as any)
        .insertInto('pageEmbeddings')
        .values({
          pageId: page.id,
          spaceId: page.spaceId,
          workspaceId: page.workspaceId,
          modelName,
          modelDimensions: vec.length,
          embedding: vec,
          chunkIndex: i,
          chunkStart: chunks[i].start,
          chunkLength: chunks[i].length,
          metadata: toJsonb({ text: chunks[i].text }),
        })
        .execute();
    }
  }

  private async deletePageEmbeddings(pageId: string) {
    if (!(await isPageEmbeddingsTableExists(this.db))) return;
    await (this.db as any)
      .deleteFrom('pageEmbeddings')
      .where('pageId', '=', pageId)
      .execute();
  }

  private async deleteWorkspaceEmbeddings(workspaceId: string) {
    if (!(await isPageEmbeddingsTableExists(this.db))) return;
    await (this.db as any)
      .deleteFrom('pageEmbeddings')
      .where('workspaceId', '=', workspaceId)
      .execute();
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job, error: Error) {
    this.logger.warn(
      `AI queue job ${job.name} (${job.id}) failed: ${error.message}`,
    );
  }
}
