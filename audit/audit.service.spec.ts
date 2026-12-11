import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { of, lastValueFrom } from 'rxjs';
import { AuditEvent } from '../../common/events/audit-events';
import { QueueJob } from '../../integrations/queue/constants';
import { SecurityGovernanceInterceptor } from '../security/security-governance.interceptor';
import { AuditService } from './audit.service';

describe('AuditService & SecurityGovernanceInterceptor', () => {
  const prevAudit = process.env.LOCAL_AUDIT_LOGS_ENABLED;
  const prevScim = process.env.LOCAL_SCIM_ENABLED;
  const prevExport = process.env.LOCAL_EXPORT_CONTROLS_ENABLED;
  const prevRetention = process.env.LOCAL_RETENTION_ENABLED;
  const prevSecurity = process.env.LOCAL_SECURITY_SETTINGS_ENABLED;
  const prevComments = process.env.LOCAL_VIEWER_COMMENTS_ENABLED;

  beforeEach(() => {
    process.env.LOCAL_AUDIT_LOGS_ENABLED = 'true';
    process.env.LOCAL_SCIM_ENABLED = 'true';
    process.env.LOCAL_EXPORT_CONTROLS_ENABLED = 'true';
    process.env.LOCAL_RETENTION_ENABLED = 'true';
    process.env.LOCAL_SECURITY_SETTINGS_ENABLED = 'true';
    process.env.LOCAL_VIEWER_COMMENTS_ENABLED = 'true';
  });

  afterEach(() => {
    process.env.LOCAL_AUDIT_LOGS_ENABLED = prevAudit;
    process.env.LOCAL_SCIM_ENABLED = prevScim;
    process.env.LOCAL_EXPORT_CONTROLS_ENABLED = prevExport;
    process.env.LOCAL_RETENTION_ENABLED = prevRetention;
    process.env.LOCAL_SECURITY_SETTINGS_ENABLED = prevSecurity;
    process.env.LOCAL_VIEWER_COMMENTS_ENABLED = prevComments;
  });

  it('queues audit logs with CLS context and filters excluded events', async () => {
    const auditQueue: any = { add: jest.fn(async () => undefined) };
    const cls: any = {
      isActive: () => true,
      get: () => ({
        workspaceId: 'w1',
        actorId: 'u1',
        actorType: 'user',
        ipAddress: '127.0.0.1',
        userAgent: 'jest',
      }),
    };

    const service = new AuditService(
      {} as any,
      cls,
      { updateWorkspace: jest.fn() } as any,
      { createForUser: jest.fn(() => ({ cannot: () => true })) } as any,
      { hasFeature: jest.fn(() => false) } as any,
      auditQueue,
    );

    await service.log({
      event: AuditEvent.PAGE_CREATED,
      resourceType: 'page',
      resourceId: 'p1',
    });
    expect(auditQueue.add).not.toHaveBeenCalled();

    await service.log({
      event: AuditEvent.API_KEY_CREATED,
      resourceType: 'api_key',
      resourceId: 'k1',
      metadata: { name: 'CI Key' },
    });
    expect(auditQueue.add).toHaveBeenCalledWith(QueueJob.AUDIT_LOG, {
      entries: [
        expect.objectContaining({
          workspaceId: 'w1',
          actorId: 'u1',
          event: AuditEvent.API_KEY_CREATED,
          resourceId: 'k1',
        }),
      ],
    });
  });

  it('enforces owner role on retention endpoints', async () => {
    const service = new AuditService(
      {} as any,
      {} as any,
      { updateWorkspace: jest.fn() } as any,
      { createForUser: jest.fn(() => ({ cannot: () => true })) } as any,
      { hasFeature: jest.fn(() => false) } as any,
      {} as any,
    );

    expect(() =>
      service.getRetention({ id: 'u1' } as any, { id: 'w1' } as any),
    ).toThrow(ForbiddenException);
  });

  it('persists workspace & space security governance fields and strips them before core service', async () => {
    const workspaceRepo: any = {
      findById: jest.fn(async () => ({
        id: 'w1',
        trashRetentionDays: 30,
        isScimEnabled: false,
        settings: {},
      })),
      updateWorkspace: jest.fn(async () => undefined),
      updateExportSettings: jest.fn(async () => undefined),
      updateApiSettings: jest.fn(async () => undefined),
    };
    const spaceRepo: any = {
      findById: jest.fn(async () => ({
        id: 'sp1',
        workspaceId: 'w1',
        deletedAt: null,
        settings: {},
      })),
      updateExportSettings: jest.fn(async () => undefined),
      updateCommentSettings: jest.fn(async () => undefined),
    };
    const auditService: any = { log: jest.fn(async () => undefined) };

    const interceptor = new SecurityGovernanceInterceptor(
      workspaceRepo,
      spaceRepo,
      { createForUser: jest.fn(() => ({ cannot: () => false })) } as any,
      { createForUser: jest.fn(async () => ({ cannot: () => false })) } as any,
      auditService,
    );

    const wsReq: any = {
      body: {
        disableExport: true,
        trashRetentionDays: 90,
        isScimEnabled: true,
        restrictApiToAdmins: true,
      },
      user: { user: { id: 'u1' }, workspace: { id: 'w1' } },
    };
    const wsCtx = {
      getClass: () => ({ name: 'WorkspaceController' }),
      getHandler: () => ({ name: 'updateWorkspace' }),
      switchToHttp: () => ({ getRequest: () => wsReq }),
    } as unknown as ExecutionContext;

    await lastValueFrom(
      interceptor.intercept(wsCtx, { handle: () => of({ ok: true }) }),
    );
    expect(workspaceRepo.updateExportSettings).toHaveBeenCalledWith(
      'w1',
      'disabled',
      true,
    );
    expect(workspaceRepo.updateApiSettings).toHaveBeenCalledWith(
      'w1',
      'restrictToAdmins',
      true,
    );
    expect(workspaceRepo.updateWorkspace).toHaveBeenCalledWith(
      { trashRetentionDays: 90 },
      'w1',
    );
    expect(workspaceRepo.updateWorkspace).toHaveBeenCalledWith(
      { isScimEnabled: true },
      'w1',
    );
    expect(wsReq.body).toEqual({});

    const spaceReq: any = {
      body: {
        spaceId: 'sp1',
        disableExport: true,
        allowViewerComments: true,
      },
      user: { user: { id: 'u1' }, workspace: { id: 'w1' } },
    };
    const spaceCtx = {
      getClass: () => ({ name: 'SpaceController' }),
      getHandler: () => ({ name: 'updateSpace' }),
      switchToHttp: () => ({ getRequest: () => spaceReq }),
    } as unknown as ExecutionContext;

    await lastValueFrom(
      interceptor.intercept(spaceCtx, { handle: () => of({ ok: true }) }),
    );
    expect(spaceRepo.updateExportSettings).toHaveBeenCalledWith(
      'sp1',
      'w1',
      'disabled',
      true,
    );
    expect(spaceRepo.updateCommentSettings).toHaveBeenCalledWith(
      'sp1',
      'w1',
      'allowViewerComments',
      true,
    );
    expect(spaceReq.body).toEqual({ spaceId: 'sp1' });
  });
});
