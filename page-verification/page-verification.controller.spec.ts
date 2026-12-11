import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { VerificationStatus } from '../../core/page/verification/page-verification-status.utils';
import { PageVerificationController } from './page-verification.controller';
import { PageVerificationService } from './page-verification.service';

describe('PageVerificationController & PageVerificationService', () => {
  describe('PageVerificationController (ValidationPipe & routes)', () => {
    let app: NestFastifyApplication;
    const service = {
      getVerificationInfo: jest.fn(async () => ({ status: 'none' })),
      getVerificationChanges: jest.fn(async () => ({
        type: 'expiring',
        verified: null,
        rejected: null,
        current: { title: 'Doc', content: { type: 'doc' } },
      })),
      createVerification: jest.fn(async (dto) => ({
        status: dto.type === 'qms' ? 'draft' : 'verified',
      })),
      updateVerification: jest.fn(async () => ({ status: 'verified' })),
      deleteVerification: jest.fn(async () => undefined),
      verifyPage: jest.fn(async () => ({ status: 'verified' })),
      submitForApproval: jest.fn(async () => ({ status: 'in_approval' })),
      rejectApproval: jest.fn(async () => ({ status: 'draft' })),
      markObsolete: jest.fn(async () => ({ status: 'obsolete' })),
      listVerifications: jest.fn(async () => ({ items: [], meta: {} })),
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [PageVerificationController],
        providers: [{ provide: PageVerificationService, useValue: service }],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: any) => {
            const req = ctx.switchToHttp().getRequest();
            req.user = {
              user: { id: 'u1', workspaceId: 'w1' },
              workspace: { id: 'w1' },
            };
            return true;
          },
        })
        .compile();

      app = moduleRef.createNestApplication<NestFastifyApplication>(
        new FastifyAdapter(),
      );
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          stopAtFirstError: true,
          transform: true,
        }),
      );
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
    });

    afterAll(async () => {
      await app.close();
    });

    it('handles all page verification endpoints with DTO validation', async () => {
      const verifierId = '01950000-0000-7000-8000-000000000001';

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/pages/verification-info',
            payload: { pageId: 'slug123' },
          })
        ).statusCode,
      ).toBe(200);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/pages/create-verification',
            payload: {
              pageId: 'slug123',
              type: 'expiring',
              mode: 'period',
              periodAmount: 1,
              periodUnit: 'month',
              verifierIds: [verifierId],
            },
          })
        ).statusCode,
      ).toBe(200);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/pages/create-verification',
            payload: { pageId: 'slug123', verifierIds: [] },
          })
        ).statusCode,
      ).toBe(400);

      for (const [url, payload] of [
        ['/pages/verification-changes', { pageId: 'slug123' }],
        [
          '/pages/update-verification',
          { pageId: 'slug123', mode: 'indefinite' },
        ],
        ['/pages/verify', { pageId: 'slug123' }],
        ['/pages/submit-for-approval', { pageId: 'slug123' }],
        [
          '/pages/reject-approval',
          { pageId: 'slug123', comment: 'Needs update' },
        ],
        ['/pages/mark-obsolete', { pageId: 'slug123' }],
        ['/pages/delete-verification', { pageId: 'slug123' }],
        ['/pages/verifications', { limit: 25, type: 'qms' }],
      ] as Array<[string, Record<string, unknown>]>) {
        const res = await app.inject({ method: 'POST', url, payload });
        expect(res.statusCode).toBe(200);
      }
    });
  });

  describe('PageVerificationService workflows & change detection', () => {
    function makeMockService(options: {
      verificationRow?: any;
      verifiers?: Array<{
        id: string;
        name: string;
        email: string;
        avatarUrl: string | null;
      }>;
      canEdit?: boolean;
      isSpaceAdmin?: boolean;
      page?: any;
      verifiedHistory?: any;
      rejectedHistory?: any;
    }) {
      const updates: any[] = [];
      const inserts: any[] = [];
      let currentVerification = options.verificationRow;

      const makeChain = (tableName: string, mode: 'select' | 'insert' | 'update' | 'delete') => {
        const state: any = { tableName, mode };
        const chain: any = {
          select: () => chain,
          selectAll: () => chain,
          innerJoin: () => chain,
          where: () => chain,
          orderBy: () => chain,
          values: (v: any) => {
            if (tableName === 'pageVerifications' && mode === 'insert') {
              inserts.push(v);
              currentVerification = {
                id: 'ver-1',
                ...v,
                requestedAt: null,
                requestedById: null,
                rejectedAt: null,
                rejectedById: null,
                rejectionComment: null,
                invalidatedAt: null,
                invalidatedById: null,
                rejectedHistoryId: null,
              };
            }
            return chain;
          },
          set: (v: any) => {
            if (tableName === 'pageVerifications' && mode === 'update') {
              updates.push(v);
              if (currentVerification) {
                currentVerification = { ...currentVerification, ...v };
              }
            }
            return chain;
          },
          returning: () => chain,
          executeTakeFirst: async () => {
            if (tableName === 'pageVerifications' && mode === 'select') {
              return currentVerification;
            }
            return { numDeletedRows: 1n };
          },
          executeTakeFirstOrThrow: async () => ({ id: 'ver-1' }),
          execute: async () => {
            if (tableName === 'users') {
              return (options.verifiers ?? [{ id: 'u1', name: 'Alice', email: 'a@example.com', avatarUrl: null }]);
            }
            if (tableName === 'pageVerifiers') {
              return options.verifiers ?? [];
            }
            return [];
          },
        };
        return chain;
      };

      const trx: any = {
        selectFrom: (t: string) => makeChain(t, 'select'),
        insertInto: (t: string) => makeChain(t, 'insert'),
        updateTable: (t: string) => makeChain(t, 'update'),
        deleteFrom: (t: string) => makeChain(t, 'delete'),
      };

      const db: any = {
        ...trx,
        transaction: () => ({
          execute: async (fn: (t: any) => Promise<any>) => fn(trx),
        }),
      };

      const defaultPage = options.page ?? {
        id: 'page-1',
        slugId: 'slug1',
        title: 'Runbook',
        content: { type: 'doc', content: [{ type: 'paragraph' }] },
        spaceId: 'space-1',
        workspaceId: 'ws-1',
        deletedAt: null,
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        lastUpdatedById: 'u1',
        contributorIds: ['u1'],
      };

      const pageRepo: any = {
        findById: jest.fn(async () => defaultPage),
      };
      const pageHistoryRepo: any = {
        saveHistory: jest.fn(async () => ({ id: 'hist-new' })),
        findById: jest.fn(async (id: string) => {
          if (id === 'hist-ver') return options.verifiedHistory ?? null;
          if (id === 'hist-rej') return options.rejectedHistory ?? null;
          return null;
        }),
      };
      const pagePermissionRepo: any = {
        canUserAccessPageExpression: jest.fn(),
      };
      const spaceMemberRepo: any = {
        getUserSpaceIdsQuery: jest.fn(),
      };
      const pageAccessService: any = {
        validateCanViewWithPermissions: jest.fn(async () => ({
          canEdit: options.canEdit ?? true,
          hasRestriction: false,
        })),
      };
      const spaceAbility: any = {
        createForUser: jest.fn(async () => ({
          can: () => options.isSpaceAdmin ?? false,
        })),
      };

      const svc = new PageVerificationService(
        db,
        pageRepo,
        pageHistoryRepo,
        pagePermissionRepo,
        spaceMemberRepo,
        pageAccessService,
        spaceAbility,
      );

      return { svc, updates, inserts, pageHistoryRepo };
    }

    const alice = {
      id: 'u1',
      name: 'Alice',
      email: 'a@example.com',
      avatarUrl: null,
      workspaceId: 'ws-1',
    } as any;

    const bob = {
      id: 'u2',
      name: 'Bob',
      email: 'b@example.com',
      avatarUrl: null,
      workspaceId: 'ws-1',
    } as any;

    it('creates QMS verification in draft state and runs approval -> approve -> obsolete lifecycle', async () => {
      const { svc, updates } = makeMockService({
        verifiers: [alice],
        canEdit: true,
      });

      const created = await svc.createVerification(
        { pageId: 'page-1', type: 'qms', verifierIds: ['u1'] },
        alice,
      );
      expect(created.status).toBe(VerificationStatus.DRAFT);

      const submitted = await svc.submitForApproval({ pageId: 'page-1' }, alice);
      expect(submitted.status).toBe(VerificationStatus.IN_APPROVAL);

      const approved = await svc.verifyPage({ pageId: 'page-1' }, alice);
      expect(approved.status).toBe(VerificationStatus.APPROVED);
      expect(updates.some((u) => u.verifiedHistoryId === 'hist-new')).toBe(true);

      const obsolete = await svc.markObsolete({ pageId: 'page-1' }, alice);
      expect(obsolete.status).toBe(VerificationStatus.OBSOLETE);
    });

    it('prevents non-verifiers from approving or rejecting', async () => {
      const { svc } = makeMockService({
        verifiers: [alice],
        verificationRow: {
          id: 'ver-1',
          pageId: 'page-1',
          type: 'qms',
          status: 'in_approval',
          mode: null,
          periodAmount: null,
          periodUnit: null,
          verifiedAt: null,
          verifiedById: null,
          expiresAt: null,
          requestedAt: new Date(),
          requestedById: 'u2',
          rejectedAt: null,
          rejectedById: null,
          rejectionComment: null,
          invalidatedAt: null,
          invalidatedById: null,
          verifiedHistoryId: null,
          rejectedHistoryId: null,
        },
      });

      await expect(svc.verifyPage({ pageId: 'page-1' }, bob)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(
        svc.rejectApproval({ pageId: 'page-1', comment: 'No' }, bob),
      ).rejects.toThrow(ForbiddenException);
    });

    it('detects changes accurately regardless of JSONB object key ordering', async () => {
      const { svc } = makeMockService({
        verifiers: [alice],
        verificationRow: {
          id: 'ver-1',
          pageId: 'page-1',
          type: 'expiring',
          status: null,
          mode: 'indefinite',
          periodAmount: null,
          periodUnit: null,
          verifiedAt: new Date('2026-11-01T00:00:00Z'),
          verifiedById: 'u1',
          expiresAt: null,
          invalidatedAt: new Date('2026-12-01T00:00:00Z'),
          invalidatedById: 'u1',
          verifiedHistoryId: 'hist-ver',
          rejectedHistoryId: null,
        },
        page: {
          id: 'page-1',
          title: 'Doc',
          content: { type: 'doc', attrs: { b: 2, a: 1 }, content: [] },
          spaceId: 'space-1',
          workspaceId: 'ws-1',
          deletedAt: null,
          updatedAt: new Date('2026-12-01T00:00:00Z'),
          lastUpdatedById: 'u1',
        },
        verifiedHistory: {
          id: 'hist-ver',
          title: 'Doc',
          content: { attrs: { a: 1, b: 2 }, content: [], type: 'doc' },
        },
      });

      const res = await svc.getVerificationChanges({ pageId: 'page-1' }, alice);
      expect(res.verified?.hasChanges).toBe(false);
    });
  });
});
