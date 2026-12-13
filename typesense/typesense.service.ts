import { Injectable, Logger } from '@nestjs/common';
import { Client } from 'typesense';
import { EnvironmentService } from '../../integrations/environment/environment.service';

export const PAGES_COLLECTION = 'pages';
export const ATTACHMENTS_COLLECTION = 'attachments';

export type TypesensePageDocument = {
  id: string;
  slugId: string;
  title: string;
  textContent?: string;
  icon?: string;
  parentPageId?: string;
  workspaceId: string;
  spaceId: string;
  creatorId?: string;
  labelIds?: string[];
  isVerified?: boolean;
  createdAt: number;
  updatedAt: number;
};

export type TypesenseAttachmentDocument = {
  id: string;
  fileName: string;
  textContent?: string;
  fileExt?: string;
  mimeType?: string;
  creatorId?: string;
  pageId?: string;
  spaceId?: string;
  workspaceId: string;
  createdAt: number;
  updatedAt: number;
};

@Injectable()
export class TypesenseService {
  private readonly logger = new Logger(TypesenseService.name);
  private client: Client | null = null;
  private collectionReady = false;
  private attachmentsCollectionReady = false;

  constructor(private readonly environmentService: EnvironmentService) {}

  isEnabled(): boolean {
    return (
      this.environmentService.getSearchDriver() === 'typesense' &&
      Boolean(this.environmentService.getTypesenseUrl()) &&
      Boolean(this.environmentService.getTypesenseApiKey())
    );
  }

  setClientForTesting(client: Client | null): void {
    this.client = client;
    this.collectionReady = false;
    this.attachmentsCollectionReady = false;
  }

  getClient(): Client | null {
    if (!this.client) {
      if (!this.isEnabled()) {
        return null;
      }
      const rawUrl = this.environmentService.getTypesenseUrl();
      const apiKey = this.environmentService.getTypesenseApiKey();
      const parsed = new URL(rawUrl);
      const protocol = parsed.protocol.replace(':', '') as 'http' | 'https';
      const port = parsed.port
        ? Number(parsed.port)
        : protocol === 'https'
          ? 443
          : 80;
      const path =
        parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';

      this.client = new Client({
        nodes: [
          {
            host: parsed.hostname,
            port,
            protocol,
            ...(path ? { path } : {}),
          },
        ],
        apiKey,
        connectionTimeoutSeconds: 5,
      });
    }
    return this.client;
  }

  getPagesSchema() {
    const locale = this.environmentService.getTypesenseLocale() || 'en';
    return {
      name: PAGES_COLLECTION,
      fields: [
        { name: 'id', type: 'string' },
        { name: 'slugId', type: 'string', index: false },
        { name: 'title', type: 'string', locale },
        { name: 'textContent', type: 'string', optional: true, locale },
        { name: 'icon', type: 'string', optional: true, index: false },
        { name: 'parentPageId', type: 'string', optional: true, index: false },
        { name: 'workspaceId', type: 'string', facet: true },
        { name: 'spaceId', type: 'string', facet: true },
        { name: 'creatorId', type: 'string', optional: true, facet: true },
        { name: 'labelIds', type: 'string[]', optional: true, facet: true },
        { name: 'isVerified', type: 'bool', optional: true, facet: true },
        { name: 'createdAt', type: 'int64' },
        { name: 'updatedAt', type: 'int64' },
      ],
      default_sorting_field: 'updatedAt',
    } as const;
  }

  async ensurePagesCollection(): Promise<Client | null> {
    const client = this.getClient();
    if (!client) return null;

    if (this.collectionReady) {
      return client;
    }

    try {
      await client.collections(PAGES_COLLECTION).retrieve();
      this.collectionReady = true;
    } catch (err: any) {
      if (err?.httpStatus === 404 || err?.status === 404) {
        await client.collections().create(this.getPagesSchema() as any);
        this.collectionReady = true;
      } else {
        throw err;
      }
    }

    return client;
  }

  getAttachmentsSchema() {
    const locale = this.environmentService.getTypesenseLocale() || 'en';
    return {
      name: ATTACHMENTS_COLLECTION,
      fields: [
        { name: 'id', type: 'string' },
        { name: 'fileName', type: 'string', locale },
        { name: 'textContent', type: 'string', optional: true, locale },
        { name: 'fileExt', type: 'string', optional: true, index: false },
        { name: 'mimeType', type: 'string', optional: true, index: false },
        { name: 'creatorId', type: 'string', optional: true, facet: true },
        { name: 'pageId', type: 'string', optional: true, facet: true },
        { name: 'spaceId', type: 'string', optional: true, facet: true },
        { name: 'workspaceId', type: 'string', facet: true },
        { name: 'createdAt', type: 'int64' },
        { name: 'updatedAt', type: 'int64' },
      ],
      default_sorting_field: 'updatedAt',
    } as const;
  }

  async ensureAttachmentsCollection(): Promise<Client | null> {
    const client = this.getClient();
    if (!client) return null;

    if (this.attachmentsCollectionReady) {
      return client;
    }

    try {
      await client.collections(ATTACHMENTS_COLLECTION).retrieve();
      this.attachmentsCollectionReady = true;
    } catch (err: any) {
      if (err?.httpStatus === 404 || err?.status === 404) {
        await client
          .collections()
          .create(this.getAttachmentsSchema() as any);
        this.attachmentsCollectionReady = true;
      } else {
        throw err;
      }
    }

    return client;
  }

  async upsertAttachments(
    docs: TypesenseAttachmentDocument[],
  ): Promise<void> {
    if (docs.length === 0) return;
    const client = await this.ensureAttachmentsCollection();
    if (!client) return;

    await client
      .collections(ATTACHMENTS_COLLECTION)
      .documents()
      .import(docs, { action: 'upsert' });
  }

  async deleteAttachmentsByIds(attachmentIds: string[]): Promise<void> {
    if (attachmentIds.length === 0) return;
    const client = await this.ensureAttachmentsCollection();
    if (!client) return;

    await Promise.all(
      attachmentIds.map(async (id) => {
        try {
          await client.collections(ATTACHMENTS_COLLECTION).documents(id).delete();
        } catch (err: any) {
          if (err?.httpStatus !== 404 && err?.status !== 404) {
            this.logger.warn(`Failed to remove Typesense attachment ${id}`, err);
          }
        }
      }),
    );
  }

  async upsertDocuments(docs: TypesensePageDocument[]): Promise<void> {
    if (docs.length === 0) return;
    const client = await this.ensurePagesCollection();
    if (!client) return;

    await client
      .collections(PAGES_COLLECTION)
      .documents()
      .import(docs, { action: 'upsert' });
  }

  async deleteDocumentsByIds(pageIds: string[]): Promise<void> {
    if (pageIds.length === 0) return;
    const client = await this.ensurePagesCollection();
    if (!client) return;

    await Promise.all(
      pageIds.map(async (id) => {
        try {
          await client.collections(PAGES_COLLECTION).documents(id).delete();
        } catch (err: any) {
          if (err?.httpStatus !== 404 && err?.status !== 404) {
            this.logger.warn(`Failed to remove Typesense doc ${id}`, err);
          }
        }
      }),
    );
  }

  async deleteByFilter(filterBy: string): Promise<void> {
    const client = await this.ensurePagesCollection();
    if (!client) return;

    await client
      .collections(PAGES_COLLECTION)
      .documents()
      .delete({ filter_by: filterBy });
  }

  async flushCollection(): Promise<void> {
    const client = this.getClient();
    if (!client) return;

    for (const name of [PAGES_COLLECTION, ATTACHMENTS_COLLECTION]) {
      try {
        await client.collections(name).delete();
      } catch (err: any) {
        if (err?.httpStatus !== 404 && err?.status !== 404) {
          throw err;
        }
      }
    }
    this.collectionReady = false;
    this.attachmentsCollectionReady = false;
    await this.ensurePagesCollection();
    await this.ensureAttachmentsCollection();
  }

  async searchAttachments(params: Record<string, any>): Promise<any> {
    const client = await this.ensureAttachmentsCollection();
    if (!client) {
      return { hits: [] };
    }

    return client
      .collections(ATTACHMENTS_COLLECTION)
      .documents()
      .search(params as any);
  }

  async searchPages(params: Record<string, any>): Promise<any> {
    const client = await this.ensurePagesCollection();
    if (!client) {
      return { hits: [] };
    }

    return client
      .collections(PAGES_COLLECTION)
      .documents()
      .search(params as any);
  }
}
