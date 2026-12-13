import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { InjectKysely } from 'nestjs-kysely';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeTx } from '@docmost/db/utils';
import { sql } from 'kysely';
import { User } from '@docmost/db/types/entity.types';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import { generateBasePropertyId } from '../../../common/helpers/nanoid.utils';
import { QueueJob, QueueName } from '../../../integrations/queue/constants';
import {
  BASE_LIMITS,
  SerializedBaseProperty,
  asJsonObject,
  toJsonb,
} from '../base.types';
import {
  CreatePropertyDto,
  DeletePropertyDto,
  ReorderPropertyDto,
  UpdatePropertyDto,
} from '../dto/base.dto';
import { BaseService, serializeProperty } from './base.service';
import { BaseWsService } from '../realtime/base-ws.service';
import { BaseConversionService } from './base-conversion.service';
import { BaseFormulaService } from './base-formula.service';

type AnyProperty = Awaited<ReturnType<BasePropertyService['findProperty']>>;

const STATUS_DEFAULT_CHOICES = [
  { name: 'Not started', color: 'gray', category: 'todo' },
  { name: 'In progress', color: 'blue', category: 'inProgress' },
  { name: 'Done', color: 'green', category: 'complete' },
];

@Injectable()
export class BasePropertyService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly baseService: BaseService,
    private readonly baseRealtime: BaseWsService,
    private readonly formulaService: BaseFormulaService,
    private readonly conversionService: BaseConversionService,
    @InjectQueue(QueueName.BASE_QUEUE) private readonly baseQueue: Queue,
  ) {}

  async findProperty(pageId: string, propertyId: string) {
    return this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', pageId)
      .where('id', '=', propertyId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
  }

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

    const siblings = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .execute();

    if (siblings.length >= BASE_LIMITS.properties) {
      throw new BadRequestException(
        `A base can have at most ${BASE_LIMITS.properties} properties`,
      );
    }

    const lastProp = siblings.reduce<{ position: string } | null>(
      (max, prop) =>
        !max || prop.position > max.position ? { position: prop.position } : max,
      null,
    );
    const position = generateJitteredKeyBetween(
      lastProp?.position ?? null,
      null,
    );
    const propertyId = generateBasePropertyId();
    let typeOptions = this.prepareTypeOptions(dto, siblings);

    if (dto.type === 'formula') {
      typeOptions = this.compileFormulaOptions(typeOptions, siblings);
    }

    const inverse = await this.prepareInverseRelation({
      parentPageId: dto.pageId,
      propertyId,
      name,
      targetTypeOptions: typeOptions,
      siblings,
      userId: user.id,
      workspaceId: page.workspaceId,
    });

    const inserted = await executeTx(this.db, async (trx) => {
      const prop = await trx
        .insertInto('baseProperties')
        .values({
          id: propertyId,
          pageId: dto.pageId,
          name,
          type: dto.type,
          position,
          typeOptions: toJsonb(
            inverse ? inverse.sourceTypeOptions : typeOptions,
          ),
          isPrimary: false,
          workspaceId: page.workspaceId,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      if (inverse) {
        await trx
          .insertInto('baseProperties')
          .values({
            id: inverse.inversePropertyId,
            pageId: inverse.inversePageId,
            name: inverse.inverseName,
            type: 'relation',
            position: inverse.inversePosition,
            typeOptions: toJsonb(inverse.inverseTypeOptions),
            isPrimary: false,
            workspaceId: page.workspaceId,
          })
          .execute();
      }

      await trx
        .updateTable('pages')
        .set({
          baseSchemaVersion: sql`base_schema_version + 1`,
          updatedAt: new Date(),
        })
        .where('id', '=', dto.pageId)
        .execute();

      if (inverse) {
        await trx
          .updateTable('pages')
          .set({
            baseSchemaVersion: sql`base_schema_version + 1`,
            updatedAt: new Date(),
          })
          .where('id', '=', inverse.inversePageId)
          .execute();
      }

      return prop;
    });

    const serialized = serializeProperty(inserted);
    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:property:created',
      pageId: dto.pageId,
      property: serialized,
      requestId: dto.requestId ?? null,
    });

    if (inverse) {
      const inverseProperty = await this.findProperty(
        inverse.inversePageId,
        inverse.inversePropertyId,
      );
      if (inverseProperty) {
        this.baseRealtime.emitToBase(inverse.inversePageId, {
          operation: 'base:property:created',
          pageId: inverse.inversePageId,
          property: serializeProperty(inverseProperty),
          requestId: dto.requestId ?? null,
        });
      }
    }

    if (dto.type === 'formula') {
      await this.recomputeAfterPropertyChange(dto.pageId);
    }

    return serialized;
  }

  async update(
    dto: UpdatePropertyDto,
    user: User,
  ): Promise<{ property: SerializedBaseProperty; jobId: string | null }> {
    const { page } = await this.baseService.getAuthorizedBasePage(
      dto.pageId,
      user,
      true,
    );

    const current = await this.findProperty(dto.pageId, dto.propertyId);
    if (!current) {
      throw new NotFoundException('Property not found');
    }

    const siblings = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', dto.pageId)
      .where('deletedAt', 'is', null)
      .execute();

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

    const typeChanged = dto.type !== undefined && dto.type !== current.type;
    if (typeChanged) {
      if (current.isPrimary && dto.type !== 'text') {
        throw new BadRequestException('Primary property must remain text');
      }
      if (current.type === 'relation' || dto.type === 'relation') {
        throw new BadRequestException(
          'Relation properties cannot be converted to another type',
        );
      }
      if (current.type === 'formula' || dto.type === 'formula') {
        throw new BadRequestException(
          'Formula properties cannot be converted to another type',
        );
      }
    }

    let typeOptions =
      dto.typeOptions !== undefined
        ? asJsonObject(dto.typeOptions)
        : asJsonObject(current.typeOptions);

    if (current.type === 'relation' && dto.typeOptions !== undefined) {
      typeOptions = await this.mergeRelationOptions(
        dto,
        current,
        typeOptions,
        siblings,
        user,
        page.workspaceId,
      );
    }

    if (dto.typeOptions !== undefined && !typeChanged) {
      updates.typeOptions = toJsonb(typeOptions);
    }

    if (
      (current.type === 'formula' || dto.type === 'formula') &&
      typeof typeOptions.source === 'string'
    ) {
      const compiled = this.compileFormulaOptions(typeOptions, siblings, {
        skipWhenMissing: !typeChanged && dto.typeOptions === undefined,
      });
      typeOptions = compiled;
      updates.typeOptions = toJsonb(compiled);
    }

    let jobId: string | null = null;
    let backgroundConversion = false;

    if (typeChanged) {
      const nextTypeOptions = this.prepareConversionOptions(
        dto.type as string,
        typeOptions,
        current,
      );
      const rowCount = await this.formulaService.countRows(dto.pageId);

      if (this.formulaService.shouldRunInBackground(rowCount)) {
        // Keep the old type until the worker has rewritten the cells so the
        // column keeps rendering with the current cell editor.
        backgroundConversion = true;
        updates.pendingType = dto.type;
        updates.pendingTypeOptions = toJsonb(nextTypeOptions);
        jobId = `base-type-conversion-${dto.propertyId}`;
      } else {
        await this.conversionService.convertCells(
          dto.pageId,
          current,
          dto.type as string,
          nextTypeOptions,
        );
        updates.type = dto.type;
        updates.typeOptions = toJsonb(nextTypeOptions);
        updates.pendingType = null;
        updates.pendingTypeOptions = null;
      }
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

    if (backgroundConversion) {
      await this.baseQueue.add(
        QueueJob.BASE_TYPE_CONVERSION,
        {
          pageId: dto.pageId,
          propertyId: dto.propertyId,
          workspaceId: page.workspaceId,
          actorId: user.id,
        },
        { jobId },
      );
    } else if (typeChanged || dto.typeOptions !== undefined) {
      await this.recomputeAfterPropertyChange(dto.pageId);
    }

    return { property: serialized, jobId };
  }

  async delete(dto: DeletePropertyDto, user: User): Promise<void> {
    await this.baseService.getAuthorizedBasePage(dto.pageId, user, true);

    const prop = await this.findProperty(dto.pageId, dto.propertyId);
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

    if (prop.type === 'relation') {
      await this.detachRelationProperty(prop);
    }

    this.baseRealtime.emitToBase(dto.pageId, {
      operation: 'base:property:deleted',
      pageId: dto.pageId,
      propertyId: dto.propertyId,
      requestId: dto.requestId ?? null,
    });

    await this.recomputeAfterPropertyChange(dto.pageId);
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

  /**
   * Normalizes options on create: status properties come with the documented
   * default options even when the API caller does not send any.
   */
  private prepareTypeOptions(
    dto: CreatePropertyDto,
    siblings: AnyProperty[],
  ): Record<string, unknown> {
    const typeOptions = asJsonObject(dto.typeOptions);

    if (dto.type === 'status' && !Array.isArray(typeOptions.choices)) {
      const choices = STATUS_DEFAULT_CHOICES.map((choice) => ({
        id: generateBasePropertyId(),
        ...choice,
      }));
      return {
        ...typeOptions,
        choices,
        choiceOrder: choices.map((choice) => choice.id),
        defaultValue: choices[0].id,
      };
    }

    if (
      (dto.type === 'select' || dto.type === 'multiSelect') &&
      !Array.isArray(typeOptions.choices)
    ) {
      return { ...typeOptions, choices: [], choiceOrder: [] };
    }

    if (dto.type === 'relation') {
      // Every relation carries a stable id so row links (and the timeline
      // dependency planner) can be recorded for it, even one-way.
      return {
        ...typeOptions,
        relationId:
          typeof typeOptions.relationId === 'string'
            ? typeOptions.relationId
            : randomUUID(),
        direction: typeOptions.direction ?? 'source',
        inversePropertyId: typeOptions.inversePropertyId ?? null,
      };
    }

    void siblings;
    return typeOptions;
  }

  /**
   * Compiles a formula server-side so `ast`, `resultType`, `dependencies` and
   * `volatile` always match the source the user wrote.
   */
  private compileFormulaOptions(
    typeOptions: Record<string, unknown>,
    siblings: AnyProperty[],
    options: { skipWhenMissing?: boolean } = {},
  ): Record<string, unknown> {
    const source = typeOptions.source;
    if (typeof source !== 'string' || source.trim() === '') {
      if (options.skipWhenMissing) return typeOptions;
      throw new BadRequestException('Formula source is required');
    }
    const compiled = this.formulaService.compile(source, siblings);
    return { ...typeOptions, ...compiled };
  }

  /**
   * Builds the inverse side of a two-way relation, if the caller asked for one.
   */
  private async prepareInverseRelation(params: {
    parentPageId: string;
    propertyId: string;
    name: string;
    targetTypeOptions: Record<string, unknown>;
    siblings: AnyProperty[];
    userId: string;
    workspaceId: string;
  }): Promise<{
    inversePropertyId: string;
    inversePageId: string;
    inverseName: string;
    inversePosition: string;
    inverseTypeOptions: Record<string, unknown>;
    sourceTypeOptions: Record<string, unknown>;
  } | null> {
    const {
      parentPageId,
      propertyId,
      name,
      targetTypeOptions,
      userId,
      workspaceId,
    } = params;

    if (targetTypeOptions.twoWay !== true) return null;

    const targetBaseId = targetTypeOptions.targetBaseId;
    if (typeof targetBaseId !== 'string') {
      throw new BadRequestException('Related base is required');
    }

    const relationId = randomUUID();
    const inversePropertyId = generateBasePropertyId();

    const targetSiblings = await this.db
      .selectFrom('baseProperties')
      .selectAll()
      .where('pageId', '=', targetBaseId)
      .where('deletedAt', 'is', null)
      .execute();

    const lastTarget = targetSiblings.reduce<{ position: string } | null>(
      (max, prop) =>
        !max || prop.position > max.position ? { position: prop.position } : max,
      null,
    );

    const requestedInverseName =
      typeof targetTypeOptions.inverseName === 'string'
        ? targetTypeOptions.inverseName.trim()
        : '';
    const inverseName = requestedInverseName || name;

    void userId;
    void workspaceId;
    void params.siblings;

    return {
      inversePropertyId,
      inversePageId: targetBaseId,
      inverseName,
      inversePosition: generateJitteredKeyBetween(
        lastTarget?.position ?? null,
        null,
      ),
      inverseTypeOptions: {
        relationId,
        targetBaseId: parentPageId,
        direction: 'target',
        inversePropertyId: propertyId,
        allowMultiple: targetTypeOptions.allowMultiple !== false,
      },
      sourceTypeOptions: {
        ...targetTypeOptions,
        relationId,
        direction: 'source',
        inversePropertyId,
      },
    };
  }

  /**
   * Applies two-way relation changes made from the property menu.
   */
  private async mergeRelationOptions(
    dto: UpdatePropertyDto,
    current: NonNullable<AnyProperty>,
    requested: Record<string, unknown>,
    siblings: AnyProperty[],
    user: User,
    workspaceId: string,
  ): Promise<Record<string, unknown>> {
    const stored = asJsonObject(current.typeOptions);
    if (
      typeof requested.targetBaseId === 'string' &&
      requested.targetBaseId !== stored.targetBaseId
    ) {
      throw new BadRequestException(
        'The related base cannot be changed after the property is created',
      );
    }

    const next: Record<string, unknown> = { ...stored };
    if (requested.allowMultiple !== undefined) {
      next.allowMultiple = requested.allowMultiple !== false;
    }

    const wantsTwoWay = requested.twoWay === true;
    const hadTwoWay = typeof stored.inversePropertyId === 'string';

    if (wantsTwoWay && !hadTwoWay) {
      const targetBaseId = stored.targetBaseId;
      if (typeof targetBaseId !== 'string') {
        throw new BadRequestException('Related base is required');
      }
      await this.baseService.getAuthorizedBasePage(targetBaseId, user, true);

      const inversePropertyId = generateBasePropertyId();
      const relationId =
        typeof stored.relationId === 'string' ? stored.relationId : randomUUID();
      const targetSiblings = await this.db
        .selectFrom('baseProperties')
        .selectAll()
        .where('pageId', '=', targetBaseId)
        .where('deletedAt', 'is', null)
        .execute();
      const lastTarget = targetSiblings.reduce<{ position: string } | null>(
        (max, prop) =>
          !max || prop.position > max.position ? { position: prop.position } : max,
        null,
      );
      const inverseName =
        typeof requested.inverseName === 'string' &&
        requested.inverseName.trim() !== ''
          ? requested.inverseName.trim()
          : current.name;

      await this.db
        .insertInto('baseProperties')
        .values({
          id: inversePropertyId,
          pageId: targetBaseId,
          name: inverseName,
          type: 'relation',
          position: generateJitteredKeyBetween(
            lastTarget?.position ?? null,
            null,
          ),
          typeOptions: toJsonb({
            relationId,
            targetBaseId: dto.pageId,
            direction: 'target',
            inversePropertyId: current.id,
            allowMultiple: next.allowMultiple !== false,
          }),
          isPrimary: false,
          workspaceId,
        })
        .execute();

      next.relationId = relationId;
      next.inversePropertyId = inversePropertyId;
      next.direction = 'source';

      const inverse = await this.findProperty(targetBaseId, inversePropertyId);
      if (inverse) {
        this.baseRealtime.emitToBase(targetBaseId, {
          operation: 'base:property:created',
          pageId: targetBaseId,
          property: serializeProperty(inverse),
          requestId: dto.requestId ?? null,
        });
      }
    }

    if (!wantsTwoWay && hadTwoWay) {
      const inversePropertyId = String(stored.inversePropertyId);
      const targetBaseId = String(stored.targetBaseId);
      await this.db
        .updateTable('baseProperties')
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where('pageId', '=', targetBaseId)
        .where('id', '=', inversePropertyId)
        .execute();
      this.baseRealtime.emitToBase(targetBaseId, {
        operation: 'base:property:deleted',
        pageId: targetBaseId,
        propertyId: inversePropertyId,
        requestId: dto.requestId ?? null,
      });
      next.inversePropertyId = null;
    }

    void siblings;
    return next;
  }

  /**
   * Option set applied when converting a property to another type.
   */
  private prepareConversionOptions(
    targetType: string,
    requested: Record<string, unknown>,
    current: NonNullable<AnyProperty>,
  ): Record<string, unknown> {
    if (targetType === 'status' && !Array.isArray(requested.choices)) {
      return this.prepareTypeOptions(
        { type: 'status', typeOptions: requested } as CreatePropertyDto,
        [],
      );
    }
    if (
      (targetType === 'select' || targetType === 'multiSelect') &&
      !Array.isArray(requested.choices)
    ) {
      const previousChoices = asJsonObject(current.typeOptions).choices;
      const choices = Array.isArray(previousChoices) ? previousChoices : [];
      return {
        ...requested,
        choices,
        choiceOrder:
          asJsonObject(current.typeOptions).choiceOrder ??
          choices.map((choice) => (choice as { id?: string })?.id),
      };
    }
    return requested;
  }

  /**
   * Cleans up after a relation property is deleted: a two-way relation that
   * loses both sides drops its links, a one-sided delete keeps them.
   */
  private async detachRelationProperty(
    prop: NonNullable<AnyProperty>,
  ): Promise<void> {
    const typeOptions = asJsonObject(prop.typeOptions);
    const inversePropertyId = typeOptions.inversePropertyId;

    if (typeof inversePropertyId === 'string') {
      const inverse = await this.db
        .selectFrom('baseProperties')
        .selectAll()
        .where('id', '=', inversePropertyId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();

      if (inverse) {
        const inverseOptions = asJsonObject(inverse.typeOptions);
        await this.db
          .updateTable('baseProperties')
          .set({
            typeOptions: toJsonb({ ...inverseOptions, inversePropertyId: null }),
            updatedAt: new Date(),
          })
          .where('id', '=', inverse.id)
          .execute();
        return;
      }
    }

    if (typeof typeOptions.relationId === 'string') {
      await this.db
        .deleteFrom('baseRowLinks')
        .where('relationId', '=', typeOptions.relationId)
        .execute();
    }
  }

  /**
   * Formula values depend on every other property, so a schema change
   * recomputes them.
   */
  private async recomputeAfterPropertyChange(pageId: string): Promise<void> {
    const rowCount = await this.formulaService.countRows(pageId);
    if (this.formulaService.shouldRunInBackground(rowCount)) {
      await this.baseQueue.add(
        QueueJob.BASE_FORMULA_RECOMPUTE,
        { pageId, workspaceId: await this.workspaceIdOf(pageId) },
        { jobId: `base-formula-recompute-${pageId}-${Date.now()}` },
      );
      return;
    }
    await this.formulaService.recompute(pageId);
  }

  private async workspaceIdOf(pageId: string): Promise<string> {
    const page = await this.db
      .selectFrom('pages')
      .select('workspaceId')
      .where('id', '=', pageId)
      .executeTakeFirst();
    return page?.workspaceId ?? '';
  }
}
