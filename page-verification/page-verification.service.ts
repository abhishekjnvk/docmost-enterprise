import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { InjectKysely } from 'nestjs-kysely';
import { jsonObjectFrom } from 'kysely/helpers/postgres';
import { sql } from 'kysely';
import type { JsonArray } from '@docmost/db/types/db';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { Page, User, Workspace } from '@docmost/db/types/entity.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PageHistoryRepo } from '@docmost/db/repos/page/page-history.repo';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import SpaceAbilityFactory from '../../core/casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../core/casl/interfaces/space-ability.type';
import {
  resolveVerificationStatus,
  VerificationStatus,
} from '../../core/page/verification/page-verification-status.utils';
import {
  QueueJob,
  QueueName,
} from '../../integrations/queue/constants/queue.constants';
import { WsService } from '../../ws/ws.service';
import {
  PagePropertiesService,
  diffPropertySnapshots,
} from '../page-properties/page-properties.service';
import type { PropertySnapshot } from '../page-properties/page-properties.types';
import {
  CreateVerificationDto,
  ExpirationModeDto,
  PeriodUnitDto,
  RejectApprovalDto,
  UpdateVerificationDto,
  VerificationListDto,
  VerificationPageIdDto,
  VerifyPageDto,
} from './dto/page-verification.dto';

export interface UserRefResult {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export interface VerifierResult extends UserRefResult {
  email: string;
}

/** A page read with `includeRevision`, so it carries its row token. */
type PageWithRevision = Page & { revision?: string };

function addPeriod(baseDate: Date, amount: number, unit: PeriodUnitDto): Date {
  const next = new Date(baseDate.getTime());
  switch (unit) {
    case 'day':
      next.setUTCDate(next.getUTCDate() + amount);
      return next;
    case 'week':
      next.setUTCDate(next.getUTCDate() + amount * 7);
      return next;
    case 'month':
      next.setUTCMonth(next.getUTCMonth() + amount);
      return next;
    case 'year':
      next.setUTCFullYear(next.getUTCFullYear() + amount);
      return next;
  }
}

function computeExpiresAt(
  mode: ExpirationModeDto,
  periodAmount?: number | null,
  periodUnit?: PeriodUnitDto | null,
  fixedExpiresAt?: string | null,
  baseDate: Date = new Date(),
  requireFutureFixed = true,
): Date | null {
  if (mode === 'indefinite') {
    return null;
  }

  if (mode === 'fixed') {
    if (!fixedExpiresAt) {
      throw new BadRequestException(
        'fixedExpiresAt is required when mode is fixed',
      );
    }
    const parsed = new Date(fixedExpiresAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException('Invalid fixedExpiresAt date');
    }
    if (requireFutureFixed && parsed.getTime() <= Date.now()) {
      throw new BadRequestException('Fixed expiration date must be in the future');
    }
    return parsed;
  }

  const amount = periodAmount ?? 1;
  const unit = periodUnit ?? 'month';
  if (!Number.isInteger(amount) || amount < 1) {
    throw new BadRequestException('periodAmount must be a positive integer');
  }
  return addPeriod(baseDate, amount, unit);
}

function normalizeJsonContent(raw: unknown): Record<string, unknown> {
  if (!raw) {
    return { type: 'doc', content: [] };
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { type: 'doc', content: [] };
    }
  }
  if (typeof raw === 'object') {
    return raw as Record<string, unknown>;
  }
  return { type: 'doc', content: [] };
}

/** A jsonb array column, built by hand so the type stays `JsonArray`. */
/**
 * The jsonb column always holds an array, but a legacy row can hold its JSON
 * text; parse it instead of handing a string to the diff.
 */
function asPropertySnapshots(value: unknown): PropertySnapshot[] {
  if (Array.isArray(value)) return value as PropertySnapshot[];
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed as PropertySnapshot[];
    } catch {
      // not JSON, fall through
    }
  }
  return [];
}

function propertySnapshotJson(snapshot: PropertySnapshot[]) {
  return sql<JsonArray>`${JSON.stringify(snapshot ?? [])}::text::jsonb`;
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) {
    return a === b;
  }
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object') {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
    const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
      if (!deepEqualJson(objA[key], objB[key])) return false;
    }
    return true;
  }
  return false;
}

@Injectable()
export class PageVerificationService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly pageHistoryRepo: PageHistoryRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly spaceAbility: SpaceAbilityFactory,
    @Optional() private readonly wsService?: WsService,
    @Optional()
    @InjectQueue(QueueName.NOTIFICATION_QUEUE)
    private readonly notificationQueue?: Queue,
    @Optional() private readonly pageProperties?: PagePropertiesService,
  ) {}

  async getVerificationInfo(dto: VerificationPageIdDto, user: User) {
    const { page, canEdit } = await this.resolveAccessiblePage(dto.pageId, user);
    return this.buildVerificationInfo(page, user, canEdit);
  }

  /**
   * The token the reviewer confirms against: "this is the version I read".
   * Read again when the review is opened, and echoed by verify, reject and
   * setup so those decisions are refused if the page moved underneath them.
   */
  async getReviewRevision(dto: VerificationPageIdDto, user: User) {
    const { page } = await this.resolveAccessiblePage(
      dto.pageId,
      user,
      false,
      true,
    );
    return { reviewRevision: await this.currentReviewRevision(page) };
  }

  async getVerificationChanges(dto: VerificationPageIdDto, user: User) {
    const { page } = await this.resolveAccessiblePage(
      dto.pageId,
      user,
      true,
      true,
    );

    const verification = await this.db
      .selectFrom('pageVerifications')
      .selectAll()
      .where('pageId', '=', page.id)
      .executeTakeFirst();

    if (!verification) {
      throw new NotFoundException('Page verification not found');
    }

    const userIds = [
      page.lastUpdatedById,
      verification.verifiedById,
      verification.rejectedById,
    ].filter((id): id is string => Boolean(id));

    const userMap = await this.loadUserRefsMap(userIds);
    const currentContent = normalizeJsonContent(page.content);
    const currentTitle = page.title ?? null;

    const currentProperties = await this.snapshotProperties(page.id);

    const [verifiedHistory, rejectedHistory] = await Promise.all([
      verification.verifiedHistoryId
        ? this.pageHistoryRepo.findById(verification.verifiedHistoryId, {
            includeContent: true,
          })
        : Promise.resolve(null),
      verification.rejectedHistoryId
        ? this.pageHistoryRepo.findById(verification.rejectedHistoryId, {
            includeContent: true,
          })
        : Promise.resolve(null),
    ]);

    const verified = verifiedHistory
      ? (() => {
          const baselineContent = normalizeJsonContent(verifiedHistory.content);
          const baselineTitle = verifiedHistory.title ?? null;
          const documentChanged =
            baselineTitle !== currentTitle ||
            !deepEqualJson(baselineContent, currentContent);
          const propertyChanges = diffPropertySnapshots(
            asPropertySnapshots(verification.verifiedProperties),
            currentProperties,
          );
          return {
            historyId: verifiedHistory.id,
            title: baselineTitle,
            content: baselineContent,
            hasChanges: documentChanged || propertyChanges.length > 0,
            documentChanged,
            propertyChanges,
            verifiedAt: verification.verifiedAt
              ? new Date(verification.verifiedAt).toISOString()
              : null,
            verifiedBy: verification.verifiedById
              ? (userMap.get(verification.verifiedById) ?? null)
              : null,
          };
        })()
      : null;

    const rejected = rejectedHistory
      ? (() => {
          const baselineContent = normalizeJsonContent(rejectedHistory.content);
          const baselineTitle = rejectedHistory.title ?? null;
          const documentChanged =
            baselineTitle !== currentTitle ||
            !deepEqualJson(baselineContent, currentContent);
          const propertyChanges = diffPropertySnapshots(
            asPropertySnapshots(verification.rejectedProperties),
            currentProperties,
          );
          return {
            historyId: rejectedHistory.id,
            title: baselineTitle,
            content: baselineContent,
            hasChanges: documentChanged || propertyChanges.length > 0,
            documentChanged,
            propertyChanges,
            rejectedAt: verification.rejectedAt
              ? new Date(verification.rejectedAt).toISOString()
              : null,
            rejectedBy: verification.rejectedById
              ? (userMap.get(verification.rejectedById) ?? null)
              : null,
          };
        })()
      : null;

    return {
      reviewRevision: await this.currentReviewRevision(page),
      type: verification.type as 'expiring' | 'qms',
      verified,
      rejected,
      current: {
        title: currentTitle,
        content: currentContent,
        updatedAt: new Date(page.updatedAt).toISOString(),
        lastUpdatedBy: page.lastUpdatedById
          ? (userMap.get(page.lastUpdatedById) ?? null)
          : null,
      },
    };
  }

  async createVerification(dto: CreateVerificationDto, user: User) {
    const { page, canEdit } = await this.resolveAccessiblePage(
      dto.pageId,
      user,
      true,
      true,
    );
    const isSpaceAdmin = await this.isSpaceAdmin(user, page.spaceId);
    if (!canEdit && !isSpaceAdmin) {
      throw new ForbiddenException();
    }

    const verifierIds = Array.from(new Set(dto.verifierIds));
    await this.assertValidWorkspaceUsers(verifierIds, page.workspaceId);
    // the baseline snapshot is taken below, so it must still be the one reviewed
    await this.assertReviewRevision(page, dto.reviewRevision);

    const type = dto.type ?? 'expiring';
    const mode: ExpirationModeDto | null =
      type === 'expiring' ? (dto.mode ?? 'period') : null;
    const now = new Date();
    const expiresAt =
      type === 'expiring' && mode
        ? computeExpiresAt(
            mode,
            dto.periodAmount,
            dto.periodUnit,
            dto.fixedExpiresAt,
            now,
          )
        : null;

    await this.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('pageVerifications')
        .select('id')
        .where('pageId', '=', page.id)
        .executeTakeFirst();

      if (existing) {
        throw new BadRequestException(
          'Verification is already enabled for this page',
        );
      }

      let verifiedHistoryId: string | null = null;
      if (type === 'expiring') {
        const baseline = await this.pageHistoryRepo.saveHistory(page, {
          contributorIds: page.contributorIds ?? [],
          trx,
        });
        verifiedHistoryId = baseline.id;
      }

      const propertySnapshot = await this.snapshotProperties(page.id);

      const verification = await trx
        .insertInto('pageVerifications')
        .values({
          pageId: page.id,
          workspaceId: page.workspaceId,
          spaceId: page.spaceId,
          type,
          status: type === 'qms' ? 'draft' : null,
          mode,
          periodAmount:
            type === 'expiring' && mode === 'period'
              ? (dto.periodAmount ?? 1)
              : null,
          periodUnit:
            type === 'expiring' && mode === 'period'
              ? (dto.periodUnit ?? 'month')
              : null,
          verifiedAt: type === 'expiring' ? now : null,
          verifiedById: type === 'expiring' ? user.id : null,
          expiresAt,
          verifiedHistoryId,
          verifiedProperties: propertySnapshotJson(propertySnapshot),
          creatorId: user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      await this.replaceVerifiers(verification.id, verifierIds, user.id, trx);
    });

    await this.emitVerificationUpdated(page.spaceId, page.id);
    return this.buildVerificationInfo(page, user, canEdit);
  }

  async updateVerification(dto: UpdateVerificationDto, user: User) {
    const { page, canEdit } = await this.resolveAccessiblePage(dto.pageId, user);
    const isSpaceAdmin = await this.isSpaceAdmin(user, page.spaceId);

    const existing = await this.db
      .selectFrom('pageVerifications')
      .selectAll()
      .where('pageId', '=', page.id)
      .executeTakeFirst();

    if (!existing) {
      throw new NotFoundException('Page verification not found');
    }

    if (!canEdit && !isSpaceAdmin) {
      throw new ForbiddenException();
    }

    if (dto.verifierIds) {
      await this.assertValidWorkspaceUsers(
        Array.from(new Set(dto.verifierIds)),
        page.workspaceId,
      );
    }

    await this.db.transaction().execute(async (trx) => {
      if (existing.type === 'expiring' && dto.mode !== undefined) {
        const nextMode = dto.mode;
        const nextPeriodAmount =
          nextMode === 'period'
            ? (dto.periodAmount ?? existing.periodAmount ?? 1)
            : null;
        const nextPeriodUnit =
          nextMode === 'period'
            ? (dto.periodUnit ??
              (existing.periodUnit as PeriodUnitDto | null) ??
              'month')
            : null;
        const baseDate = existing.verifiedAt
          ? new Date(existing.verifiedAt)
          : new Date();
        const expiresAt = computeExpiresAt(
          nextMode,
          nextPeriodAmount,
          nextPeriodUnit,
          dto.fixedExpiresAt,
          baseDate,
          true,
        );

        await trx
          .updateTable('pageVerifications')
          .set({
            mode: nextMode,
            periodAmount: nextPeriodAmount,
            periodUnit: nextPeriodUnit,
            expiresAt,
            updatedAt: new Date(),
          })
          .where('id', '=', existing.id)
          .execute();
      } else if (dto.verifierIds) {
        await trx
          .updateTable('pageVerifications')
          .set({ updatedAt: new Date() })
          .where('id', '=', existing.id)
          .execute();
      }

      if (dto.verifierIds) {
        await this.replaceVerifiers(
          existing.id,
          Array.from(new Set(dto.verifierIds)),
          user.id,
          trx,
        );
      }
    });

    await this.emitVerificationUpdated(page.spaceId, page.id);
    return this.buildVerificationInfo(page, user, canEdit);
  }

  async deleteVerification(dto: VerificationPageIdDto, user: User) {
    const { page, canEdit } = await this.resolveAccessiblePage(dto.pageId, user);
    const isSpaceAdmin = await this.isSpaceAdmin(user, page.spaceId);
    if (!canEdit && !isSpaceAdmin) {
      throw new ForbiddenException();
    }

    const result = await this.db
      .deleteFrom('pageVerifications')
      .where('pageId', '=', page.id)
      .executeTakeFirst();

    if (Number(result.numDeletedRows) === 0) {
      throw new NotFoundException('Page verification not found');
    }

    await this.emitVerificationUpdated(page.spaceId, page.id);
  }

  async verifyPage(dto: VerifyPageDto, user: User) {
    const { page, canEdit } = await this.resolveAccessiblePage(
      dto.pageId,
      user,
      true,
      true,
    );

    const existing = await this.db
      .selectFrom('pageVerifications')
      .selectAll()
      .where('pageId', '=', page.id)
      .executeTakeFirst();

    if (!existing) {
      throw new NotFoundException('Page verification not found');
    }

    // Assigned verifiers may verify with view access alone; space admins need
    // edit access on the page.
    const verifiers = await this.loadVerifiers(existing.id);
    const isVerifier = verifiers.some((v) => v.id === user.id);
    const isSpaceAdmin = await this.isSpaceAdmin(user, page.spaceId);
    if (!isVerifier && !(isSpaceAdmin && canEdit)) {
      throw new ForbiddenException('Only assigned verifiers can verify this page');
    }
    // the snapshot written below is the one being confirmed as correct
    await this.assertReviewRevision(page, dto.reviewRevision);

    const now = new Date();
    // what the verifier is signing off on, properties included
    const propertySnapshot = await this.snapshotProperties(page.id);

    if (existing.type === 'qms') {
      if (existing.status !== VerificationStatus.IN_APPROVAL) {
        throw new BadRequestException(
          'Page must be in approval before it can be approved',
        );
      }

      await this.db.transaction().execute(async (trx) => {
        const snapshot = await this.pageHistoryRepo.saveHistory(page, {
          contributorIds: page.contributorIds ?? [],
          trx,
        });

        await trx
          .updateTable('pageVerifications')
          .set({
            status: VerificationStatus.APPROVED,
            verifiedAt: now,
            verifiedById: user.id,
            invalidatedAt: null,
            invalidatedById: null,
            rejectedAt: null,
            rejectedById: null,
            rejectionComment: null,
            rejectedHistoryId: null,
            verifiedHistoryId: snapshot.id,
            verifiedProperties: propertySnapshotJson(propertySnapshot),
            updatedAt: now,
          })
          .where('id', '=', existing.id)
          .execute();
      });
    } else {
      const mode = (existing.mode as ExpirationModeDto | null) ?? 'period';
      if (
        mode === 'fixed' &&
        (!existing.expiresAt || new Date(existing.expiresAt).getTime() <= now.getTime())
      ) {
        throw new BadRequestException(
          'The fixed expiration date has passed. Update expiration before verifying.',
        );
      }

      const nextExpiresAt =
        mode === 'fixed'
          ? (existing.expiresAt ? new Date(existing.expiresAt) : null)
          : computeExpiresAt(
              mode,
              existing.periodAmount,
              existing.periodUnit as PeriodUnitDto | null,
              null,
              now,
              false,
            );

      await this.db.transaction().execute(async (trx) => {
        const snapshot = await this.pageHistoryRepo.saveHistory(page, {
          contributorIds: page.contributorIds ?? [],
          trx,
        });

        await trx
          .updateTable('pageVerifications')
          .set({
            verifiedAt: now,
            verifiedById: user.id,
            expiresAt: nextExpiresAt,
            invalidatedAt: null,
            invalidatedById: null,
            verifiedHistoryId: snapshot.id,
            verifiedProperties: propertySnapshotJson(propertySnapshot),
            updatedAt: now,
          })
          .where('id', '=', existing.id)
          .execute();
      });
    }

    await this.emitVerificationUpdated(page.spaceId, page.id);
    await this.enqueueNotification(QueueJob.PAGE_VERIFIED_NOTIFICATION, {
      pageId: page.id,
      spaceId: page.spaceId,
      workspaceId: page.workspaceId,
      actorId: user.id,
      verifierIds: verifiers.map((v) => v.id),
    });

    return this.buildVerificationInfo(page, user, canEdit);
  }

  async submitForApproval(dto: VerificationPageIdDto, user: User) {
    const { page, canEdit } = await this.resolveAccessiblePage(dto.pageId, user);

    const existing = await this.db
      .selectFrom('pageVerifications')
      .selectAll()
      .where('pageId', '=', page.id)
      .executeTakeFirst();

    if (!existing) {
      throw new NotFoundException('Page verification not found');
    }
    if (existing.type !== 'qms') {
      throw new BadRequestException(
        'Submit for approval is only available for approval workflows',
      );
    }

    const verifiers = await this.loadVerifiers(existing.id);
    const isVerifier = verifiers.some((v) => v.id === user.id);
    if (!canEdit && !isVerifier) {
      throw new ForbiddenException();
    }

    if (
      existing.status !== VerificationStatus.DRAFT &&
      existing.status !== VerificationStatus.APPROVED
    ) {
      throw new BadRequestException(
        'Page cannot be submitted for approval from its current status',
      );
    }

    const now = new Date();
    await this.db
      .updateTable('pageVerifications')
      .set({
        status: VerificationStatus.IN_APPROVAL,
        requestedAt: now,
        requestedById: user.id,
        rejectedAt: null,
        rejectedById: null,
        rejectionComment: null,
        rejectedHistoryId: null,
        updatedAt: now,
      })
      .where('id', '=', existing.id)
      .execute();

    await this.emitVerificationUpdated(page.spaceId, page.id);
    await this.enqueueNotification(QueueJob.PAGE_APPROVAL_REQUESTED_NOTIFICATION, {
      pageId: page.id,
      spaceId: page.spaceId,
      workspaceId: page.workspaceId,
      actorId: user.id,
      verifierIds: verifiers.map((v) => v.id),
    });

    return this.buildVerificationInfo(page, user, canEdit);
  }

  async rejectApproval(dto: RejectApprovalDto, user: User) {
    const { page, canEdit } = await this.resolveAccessiblePage(
      dto.pageId,
      user,
      true,
      true,
    );

    const existing = await this.db
      .selectFrom('pageVerifications')
      .selectAll()
      .where('pageId', '=', page.id)
      .executeTakeFirst();

    if (!existing) {
      throw new NotFoundException('Page verification not found');
    }
    if (existing.type !== 'qms') {
      throw new BadRequestException(
        'Reject approval is only available for approval workflows',
      );
    }
    if (existing.status !== VerificationStatus.IN_APPROVAL) {
      throw new BadRequestException('Page is not currently in approval');
    }

    const verifiers = await this.loadVerifiers(existing.id);
    const isVerifier = verifiers.some((v) => v.id === user.id);
    const isSpaceAdmin = await this.isSpaceAdmin(user, page.spaceId);
    if (!isVerifier && !(isSpaceAdmin && canEdit)) {
      throw new ForbiddenException('Only assigned verifiers can reject approval');
    }
    await this.assertReviewRevision(page, dto.reviewRevision);

    const now = new Date();
    const propertySnapshot = await this.snapshotProperties(page.id);
    await this.db.transaction().execute(async (trx) => {
      const rejectedSnapshot = await this.pageHistoryRepo.saveHistory(page, {
        contributorIds: page.contributorIds ?? [],
        trx,
      });

      await trx
        .updateTable('pageVerifications')
        .set({
          status: VerificationStatus.DRAFT,
          rejectedAt: now,
          rejectedById: user.id,
          rejectionComment: dto.comment?.trim() || null,
          rejectedHistoryId: rejectedSnapshot.id,
          rejectedProperties: propertySnapshotJson(propertySnapshot),
          updatedAt: now,
        })
        .where('id', '=', existing.id)
        .execute();
    });

    await this.emitVerificationUpdated(page.spaceId, page.id);
    if (existing.requestedById) {
      await this.enqueueNotification(
        QueueJob.PAGE_APPROVAL_REJECTED_NOTIFICATION,
        {
          pageId: page.id,
          spaceId: page.spaceId,
          workspaceId: page.workspaceId,
          actorId: user.id,
          requestedById: existing.requestedById,
          comment: dto.comment?.trim() || undefined,
        },
      );
    }

    return this.buildVerificationInfo(page, user, canEdit);
  }

  async markObsolete(dto: VerificationPageIdDto, user: User) {
    const { page, canEdit } = await this.resolveAccessiblePage(dto.pageId, user);
    const isSpaceAdmin = await this.isSpaceAdmin(user, page.spaceId);

    const existing = await this.db
      .selectFrom('pageVerifications')
      .selectAll()
      .where('pageId', '=', page.id)
      .executeTakeFirst();

    if (!existing) {
      throw new NotFoundException('Page verification not found');
    }
    if (existing.type !== 'qms') {
      throw new BadRequestException(
        'Mark obsolete is only available for approval workflows',
      );
    }
    if (existing.status !== VerificationStatus.APPROVED) {
      throw new BadRequestException('Only approved pages can be marked obsolete');
    }

    const verifiers = await this.loadVerifiers(existing.id);
    const isVerifier = verifiers.some((v) => v.id === user.id);
    if (!isVerifier && !isSpaceAdmin && !canEdit) {
      throw new ForbiddenException();
    }

    await this.db
      .updateTable('pageVerifications')
      .set({
        status: VerificationStatus.OBSOLETE,
        updatedAt: new Date(),
      })
      .where('id', '=', existing.id)
      .execute();

    await this.emitVerificationUpdated(page.spaceId, page.id);
    return this.buildVerificationInfo(page, user, canEdit);
  }

  async listVerifications(
    dto: VerificationListDto,
    user: User,
    workspace: Workspace,
  ) {
    const trimmedQuery = dto.query?.trim();

    let query = this.db
      .selectFrom('pageVerifications')
      .innerJoin('pages', 'pages.id', 'pageVerifications.pageId')
      .innerJoin('spaces', 'spaces.id', 'pageVerifications.spaceId')
      .select([
        'pageVerifications.id',
        'pageVerifications.pageId',
        'pageVerifications.spaceId',
        'pageVerifications.type',
        'pageVerifications.status',
        'pageVerifications.mode',
        'pageVerifications.periodAmount',
        'pageVerifications.periodUnit',
        'pageVerifications.verifiedAt',
        'pageVerifications.verifiedById',
        'pageVerifications.expiresAt',
        'pageVerifications.invalidatedAt',
        'pageVerifications.createdAt',
        'pages.title as pageTitle',
        'pages.slugId as pageSlugId',
        'pages.icon as pageIcon',
        'spaces.name as spaceName',
        'spaces.slug as spaceSlug',
      ])
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('users')
            .select(['users.id', 'users.name', 'users.avatarUrl'])
            .whereRef('users.id', '=', 'pageVerifications.verifiedById'),
        ).as('verifiedBy'),
      )
      .where('pageVerifications.workspaceId', '=', workspace.id)
      .where('pages.deletedAt', 'is', null)
      .where(
        'pageVerifications.spaceId',
        'in',
        this.spaceMemberRepo.getUserSpaceIdsQuery(user.id, {
          excludeArchived: true,
        }),
      )
      .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id));

    if (dto.spaceIds?.length) {
      query = query.where('pageVerifications.spaceId', 'in', dto.spaceIds);
    }

    if (dto.type) {
      query = query.where('pageVerifications.type', '=', dto.type);
    }

    if (dto.verifierId) {
      const verifierId = dto.verifierId;
      query = query.where((eb) =>
        eb.exists(
          eb
            .selectFrom('pageVerifiers')
            .select('pageVerifiers.id')
            .whereRef(
              'pageVerifiers.pageVerificationId',
              '=',
              'pageVerifications.id',
            )
            .where('pageVerifiers.userId', '=', verifierId),
        ),
      );
    }

    if (trimmedQuery) {
      query = query.where('pages.title', 'ilike', `%${trimmedQuery}%`);
    }

    const result = await executeWithCursorPagination(query, {
      perPage: dto.limit ?? 50,
      cursor: dto.cursor,
      beforeCursor: dto.beforeCursor,
      fields: [
        { expression: 'pageVerifications.id', direction: 'desc', key: 'id' },
      ],
      parseCursor: (c) => ({ id: c.id }),
    });

    const verificationIds = result.items.map((item) => item.id);
    const verifiersByVerification =
      await this.loadVerifiersForMany(verificationIds);

    return {
      ...result,
      items: result.items.map((item) => ({
        id: item.id,
        pageId: item.pageId,
        spaceId: item.spaceId,
        type: item.type,
        status: resolveVerificationStatus({
          type: item.type,
          status: item.status,
          expiresAt: item.expiresAt ? new Date(item.expiresAt) : null,
          invalidatedAt: item.invalidatedAt
            ? new Date(item.invalidatedAt)
            : null,
        }),
        mode: item.mode,
        periodAmount: item.periodAmount,
        periodUnit: item.periodUnit,
        verifiedAt: item.verifiedAt
          ? new Date(item.verifiedAt).toISOString()
          : null,
        verifiedBy: item.verifiedBy ?? null,
        expiresAt: item.expiresAt
          ? new Date(item.expiresAt).toISOString()
          : null,
        createdAt: new Date(item.createdAt).toISOString(),
        pageTitle: item.pageTitle,
        pageSlugId: item.pageSlugId,
        pageIcon: item.pageIcon,
        spaceName: item.spaceName,
        spaceSlug: item.spaceSlug,
        verifiers: verifiersByVerification.get(item.id) ?? [],
      })),
    };
  }

  /** Empty when the properties module is not bundled. */
  private async snapshotProperties(pageId: string): Promise<PropertySnapshot[]> {
    if (!this.pageProperties) return [];
    return this.pageProperties.snapshot(pageId);
  }

  private async resolveAccessiblePage(
    pageId: string,
    user: User,
    includeContent = false,
    includeRevision = false,
  ): Promise<{ page: PageWithRevision; canEdit: boolean }> {
    const page = await this.pageRepo.findById(pageId, {
      includeContent,
      includeRevision,
    });
    if (!page || page.workspaceId !== user.workspaceId || page.deletedAt) {
      throw new NotFoundException('Page not found');
    }

    const { canEdit } =
      await this.pageAccessService.validateCanViewWithPermissions(page, user);

    return { page, canEdit };
  }

  /**
   * The page row token, as selected by `includeRevision` (see PageRepo), plus a
   * digest of the property columns: property writes leave the page row alone,
   * yet they change what the reviewer was looking at all the same.
   */
  private async currentReviewRevision(
    page: PageWithRevision,
  ): Promise<string | null> {
    if (!page.revision) return null;
    const properties = this.pageProperties
      ? await this.pageProperties.stateRevision(page.id)
      : '0:0:0';
    return `${page.revision}:${properties}`;
  }

  private async assertReviewRevision(
    page: PageWithRevision,
    reviewRevision?: string,
  ): Promise<void> {
    // callers without a token (API keys, older clients) are not compared
    if (!reviewRevision || !page.revision) return;
    const current = await this.currentReviewRevision(page);
    if (reviewRevision !== current) {
      throw new ConflictException(
        'The page changed since it was reviewed. Review the latest version and try again.',
      );
    }
  }

  private async isSpaceAdmin(user: User, spaceId: string): Promise<boolean> {
    const ability = await this.spaceAbility.createForUser(user, spaceId);
    return ability.can(SpaceCaslAction.Manage, SpaceCaslSubject.Settings);
  }

  private async assertValidWorkspaceUsers(
    userIds: string[],
    workspaceId: string,
  ): Promise<void> {
    if (userIds.length === 0) {
      throw new BadRequestException('At least one verifier is required');
    }

    const users = await this.db
      .selectFrom('users')
      .select('id')
      .where('id', 'in', userIds)
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .execute();

    if (users.length !== userIds.length) {
      throw new BadRequestException(
        'One or more verifiers do not belong to this workspace',
      );
    }
  }

  private async replaceVerifiers(
    pageVerificationId: string,
    verifierIds: string[],
    addedById: string,
    trx: KyselyTransaction,
  ): Promise<void> {
    await trx
      .deleteFrom('pageVerifiers')
      .where('pageVerificationId', '=', pageVerificationId)
      .execute();

    await trx
      .insertInto('pageVerifiers')
      .values(
        verifierIds.map((userId, index) => ({
          pageVerificationId,
          userId,
          isPrimary: index === 0,
          addedById,
        })),
      )
      .execute();
  }

  private async loadVerifiers(
    pageVerificationId: string,
  ): Promise<VerifierResult[]> {
    const rows = await this.db
      .selectFrom('pageVerifiers')
      .innerJoin('users', 'users.id', 'pageVerifiers.userId')
      .select([
        'users.id',
        'users.name',
        'users.email',
        'users.avatarUrl',
      ])
      .where('pageVerifiers.pageVerificationId', '=', pageVerificationId)
      .orderBy('pageVerifiers.isPrimary', 'desc')
      .orderBy('pageVerifiers.createdAt', 'asc')
      .execute();

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      avatarUrl: row.avatarUrl,
    }));
  }

  private async loadVerifiersForMany(
    verificationIds: string[],
  ): Promise<Map<string, UserRefResult[]>> {
    const map = new Map<string, UserRefResult[]>();
    if (verificationIds.length === 0) return map;

    const rows = await this.db
      .selectFrom('pageVerifiers')
      .innerJoin('users', 'users.id', 'pageVerifiers.userId')
      .select([
        'pageVerifiers.pageVerificationId',
        'users.id',
        'users.name',
        'users.avatarUrl',
      ])
      .where('pageVerifiers.pageVerificationId', 'in', verificationIds)
      .orderBy('pageVerifiers.isPrimary', 'desc')
      .orderBy('pageVerifiers.createdAt', 'asc')
      .execute();

    for (const row of rows) {
      const list = map.get(row.pageVerificationId) ?? [];
      list.push({
        id: row.id,
        name: row.name,
        avatarUrl: row.avatarUrl,
      });
      map.set(row.pageVerificationId, list);
    }

    return map;
  }

  private async loadUserRefsMap(
    userIds: string[],
  ): Promise<Map<string, UserRefResult>> {
    const unique = Array.from(new Set(userIds));
    const map = new Map<string, UserRefResult>();
    if (unique.length === 0) return map;

    const rows = await this.db
      .selectFrom('users')
      .select(['id', 'name', 'avatarUrl'])
      .where('id', 'in', unique)
      .execute();

    for (const row of rows) {
      map.set(row.id, {
        id: row.id,
        name: row.name,
        avatarUrl: row.avatarUrl,
      });
    }

    return map;
  }

  private async buildVerificationInfo(
    page: Page,
    user: User,
    canEdit: boolean,
  ) {
    const [verification, isSpaceAdmin] = await Promise.all([
      this.db
        .selectFrom('pageVerifications')
        .selectAll()
        .where('pageId', '=', page.id)
        .executeTakeFirst(),
      this.isSpaceAdmin(user, page.spaceId),
    ]);

    const canManage = canEdit || isSpaceAdmin;

    if (!verification) {
      return {
        status: VerificationStatus.NONE,
        permissions: {
          canVerify: false,
          canManage,
          canSubmitForApproval: false,
          canMarkObsolete: false,
        },
      };
    }

    const [verifiers, userMap] = await Promise.all([
      this.loadVerifiers(verification.id),
      this.loadUserRefsMap(
        [
          verification.verifiedById,
          verification.requestedById,
          verification.rejectedById,
          verification.invalidatedById,
        ].filter((id): id is string => Boolean(id)),
      ),
    ]);

    const status = resolveVerificationStatus({
      type: verification.type,
      status: verification.status,
      expiresAt: verification.expiresAt
        ? new Date(verification.expiresAt)
        : null,
      invalidatedAt: verification.invalidatedAt
        ? new Date(verification.invalidatedAt)
        : null,
    });

    const isVerifier = verifiers.some((v) => v.id === user.id);

    return {
      id: verification.id,
      pageId: verification.pageId,
      type: verification.type,
      mode: verification.mode,
      periodAmount: verification.periodAmount,
      periodUnit: verification.periodUnit,
      status,
      verifiedAt: verification.verifiedAt
        ? new Date(verification.verifiedAt).toISOString()
        : null,
      verifiedBy: verification.verifiedById
        ? (userMap.get(verification.verifiedById) ?? null)
        : null,
      expiresAt: verification.expiresAt
        ? new Date(verification.expiresAt).toISOString()
        : null,
      requestedAt: verification.requestedAt
        ? new Date(verification.requestedAt).toISOString()
        : null,
      requestedBy: verification.requestedById
        ? (userMap.get(verification.requestedById) ?? null)
        : null,
      rejectedAt: verification.rejectedAt
        ? new Date(verification.rejectedAt).toISOString()
        : null,
      rejectedBy: verification.rejectedById
        ? (userMap.get(verification.rejectedById) ?? null)
        : null,
      rejectionComment: verification.rejectionComment,
      invalidatedAt: verification.invalidatedAt
        ? new Date(verification.invalidatedAt).toISOString()
        : null,
      invalidatedBy: verification.invalidatedById
        ? (userMap.get(verification.invalidatedById) ?? null)
        : null,
      verifiedHistoryId: verification.verifiedHistoryId,
      rejectedHistoryId: verification.rejectedHistoryId,
      verifiers,
      permissions: {
        canVerify: isVerifier || (isSpaceAdmin && canEdit),
        canManage,
        canSubmitForApproval:
          verification.type === 'qms' &&
          (status === VerificationStatus.DRAFT ||
            status === VerificationStatus.APPROVED) &&
          (canEdit || isVerifier),
        canMarkObsolete:
          verification.type === 'qms' &&
          status === VerificationStatus.APPROVED &&
          (isVerifier || canManage),
      },
    };
  }

  private async emitVerificationUpdated(spaceId: string, pageId: string) {
    if (!this.wsService) return;
    try {
      await this.wsService.emitToSpace(spaceId, {
        operation: 'verificationUpdated',
        pageId,
      });
    } catch {
      // ignore ws notification failure
    }
  }

  private async enqueueNotification(
    jobName: string,
    payload: Record<string, unknown>,
  ) {
    if (!this.notificationQueue) return;
    try {
      await this.notificationQueue.add(jobName, payload, {
        removeOnComplete: true,
      });
    } catch {
      // ignore notification queue failure
    }
  }
}
