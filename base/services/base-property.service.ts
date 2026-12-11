import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { sql } from 'kysely';
import { User } from '@docmost/db/types/entity.types';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import { generateBasePropertyId } from '../../../common/helpers/nanoid.utils';
import { SerializedBaseProperty, toJsonb } from '../base.types';
import {
  CreatePropertyDto,
  DeletePropertyDto,
  ReorderPropertyDto,
  UpdatePropertyDto,
} from '../dto/base.dto';
import { BaseService, serializeProperty } from './base.service';
import { BaseWsService } from '../realtime/base-ws.service';

@Injectable()
export class BasePropertyService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly baseService: BaseService,
    private readonly baseRealtime: BaseWsService,
  ) {}

  async create(
    dto: CreatePropertyDto,
    user: User,
  ): Promise<SerializedBaseProperty> {
    const { page } = await this.baseService.getAuthorizedBasePage(
      dto.pageId,
      user,
      true,
    );

    const name = dto.name.trim();
    if (!name) {
      throw new BadRequestException('Property name cannot be empty');
    }

    const existing = await this.db
      .selectFrom('baseProperties')
      .select('id')
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .where(sql<boolean>`lower(trim(name)) = lower(trim(${name}))`)
      .executeTakeFirst();

    if (existing) {
      throw new ConflictException(`Property "${name}" already exists`);
    }

    const lastProp = await this.db
      .selectFrom('baseProperties')
      .select('position')
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .orderBy('position', (ob) => ob.collate('C').desc())
      .limit(1)
      .executeTakeFirst();

    const propertyId = generateBasePropertyId();
    const position = generateJitteredKeyBetween(
      lastProp?.position ?? null,
      null,
    );

    const inserted = await executeTx(this.db, async (trx) => {
      const prop = await trx
        .insertInto('baseProperties')
        .values({
          id: propertyId,
          pageId: dto.pageId,
          name,
          type: dto.type,
          position,
          typeOptions: toJsonb(dto.typeOptions ?? {}),
          isPrimary: false,
          workspaceId: page.workspaceId,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      await trx
        .updateTable('pages')
        .set({
          baseSchemaVersion: sql`base_schema_version + 1`,
          updatedAt: new Date(),
        })
        .where('id', '=', dto.pageId)
        .execute();

      return prop;
    });

    const serialized = serializeProperty(inserted);
    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:property:created',
      pageId: dto.pageId,
      property: serialized,
      requestId: dto.requestId ?? null,
    });

    return serialized;
  }

  async update(
    dto: UpdatePropertyDto,
    user: User,
  ): Promise<{ property: SerializedBaseProperty; jobId: null }> {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const current = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('id', '=', dto.propertyId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!current) {
      throw new NotFoundException('Property not found');
    }

    const updates: Record<string, unknown> = {
      schemaVersion: current.schemaVersion + 1,
      updatedAt: new Date(),
    };

    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      if (!trimmed) {
        throw new BadRequestException('Property name cannot be empty');
      }
      const duplicate = await this.db
        .selectFrom('baseProperties')
        .select('id')
        .where('pageId', '=', dto.pageId)
        .where('id', '<>', dto.propertyId)
        .where('deletedAt', 'is', null)
        .where(sql<boolean>`lower(trim(name)) = lower(trim(${trimmed}))`)
        .executeTakeFirst();
      if (duplicate) {
        throw new ConflictException(`Property "${trimmed}" already exists`);
      }
      updates.name = trimmed;
    }

    if (dto.type !== undefined) {
      if (current.isPrimary && dto.type !== 'text') {
        throw new BadRequestException('Primary property must remain text');
      }
      updates.type = dto.type;
    }

    if (dto.typeOptions !== undefined) {
      updates.typeOptions = toJsonb(dto.typeOptions);
    }

    const updated = await executeTx(this.db, async (trx) => {
      const prop = await trx
        .updateTable('baseProperties')
        .set(updates as any)
        .where('pageId', '=', dto.pageId)
        .where('id', '=', dto.propertyId)
        .returningAll()
        .executeTakeFirstOrThrow();

      await trx
        .updateTable('pages')
        .set({
          baseSchemaVersion: sql`base_schema_version + 1`,
          updatedAt: new Date(),
        })
        .where('id', '=', dto.pageId)
        .execute();

      return prop;
    });

    const serialized = serializeProperty(updated);
    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:property:updated',
      pageId: dto.pageId,
      property: serialized,
      requestId: dto.requestId ?? null,
    });

    return { property: serialized, jobId: null };
  }

  async delete(dto: DeletePropertyDto, user: User): Promise<void> {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const prop = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('id', '=', dto.propertyId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!prop) {
      throw new NotFoundException('Property not found');
    }
    if (prop.isPrimary) {
      throw new BadRequestException('Cannot delete primary property');
    }

    await executeTx(this.db, async (trx) => {
      await trx
        .updateTable('baseProperties')
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where('pageId', '=', dto.pageId)
        .where('id', '=', dto.propertyId)
        .execute();

      await trx
        .updateTable('pages')
        .set({
          baseSchemaVersion: sql`base_schema_version + 1`,
          updatedAt: new Date(),
        })
        .where('id', '=', dto.pageId)
        .execute();
    });

    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:property:deleted',
      pageId: dto.pageId,
      propertyId: dto.propertyId,
      requestId: dto.requestId ?? null,
    });
  }

  async reorder(dto: ReorderPropertyDto, user: User): Promise<void> {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const updated = await this.db
      .updateTable('baseProperties')
      .set({ position: dto.position, updatedAt: new Date() })
      .where('pageId', '=', dto.pageId)
      .where('id', '=', dto.propertyId)
      .where('deletedAt', 'is', null)
      .returningAll()
      .executeTakeFirst();

    if (!updated) {
      throw new NotFoundException('Property not found');
    }

    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:property:reordered',
      pageId: dto.pageId,
      property: serializeProperty(updated),
      requestId: dto.requestId ?? null,
    });
  }
}
