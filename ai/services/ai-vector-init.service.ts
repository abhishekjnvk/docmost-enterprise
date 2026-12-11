import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { isPageEmbeddingsTableExists } from '@docmost/db/helpers/helpers';

@Injectable()
export class AiVectorInitService implements OnModuleInit {
  private readonly logger = new Logger(AiVectorInitService.name);

  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  async onModuleInit() {
    if (process.env.LOCAL_AI_ENABLED !== 'true') {
      return;
    }

    try {
      await this.ensurePageEmbeddingsTable();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed ensuring page_embeddings table: ${msg}`);
    }
  }

  async ensurePageEmbeddingsTable(): Promise<void> {
    const exists = await isPageEmbeddingsTableExists(this.db);
    if (exists) {
      return;
    }

    const extCheck = await sql<{ available: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_available_extensions WHERE name = 'vector'
      ) AS available
    `.execute(this.db);

    const hasPgVector = Boolean(extCheck.rows[0]?.available);
    if (hasPgVector) {
      await sql`CREATE EXTENSION IF NOT EXISTS vector`.execute(this.db);
    }

    await sql`
      CREATE TABLE IF NOT EXISTS page_embeddings (
        id uuid PRIMARY KEY DEFAULT gen_uuid_v7(),
        page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        model_name varchar NOT NULL,
        model_dimensions integer NOT NULL,
        workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        attachment_id uuid REFERENCES attachments(id) ON DELETE CASCADE,
        embedding ${sql.raw(hasPgVector ? 'vector' : 'double precision[]')} NOT NULL,
        chunk_index integer NOT NULL DEFAULT 0,
        chunk_start integer NOT NULL DEFAULT 0,
        chunk_length integer NOT NULL DEFAULT 0,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz
      )
    `.execute(this.db);

    await sql`
      CREATE INDEX IF NOT EXISTS idx_page_embeddings_workspace_page
      ON page_embeddings (workspace_id, page_id)
    `.execute(this.db);

    this.logger.log(
      `Created page_embeddings table (${hasPgVector ? 'pgvector' : 'double precision[] fallback'})`,
    );
  }
}
