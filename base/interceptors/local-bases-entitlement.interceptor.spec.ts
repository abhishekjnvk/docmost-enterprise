import { ExecutionContext } from '@nestjs/common';
import { of, lastValueFrom } from 'rxjs';
import { LocalBasesEntitlementInterceptor } from './local-bases-entitlement.interceptor';

const ALL_LOCAL_FLAGS = [
  'LOCAL_BASES_ENABLED',
  'LOCAL_BASE_TIMELINE_ENABLED',
  'LOCAL_API_KEYS_ENABLED',
  'LOCAL_PAGE_VERIFICATION_ENABLED',
  'LOCAL_AI_ENABLED',
  'LOCAL_MCP_ENABLED',
  'LOCAL_ANNOUNCEMENTS_ENABLED',
  'LOCAL_PERSONAL_SPACES_ENABLED',
  'LOCAL_TEMPLATES_ENABLED',
  'LOCAL_SHARING_CONTROLS_ENABLED',
  'LOCAL_PAGE_PERMISSIONS_ENABLED',
  'LOCAL_ATTACHMENT_INDEXING_ENABLED',
  'LOCAL_PDF_IMPORT_ENABLED',
  'LOCAL_DOCX_IMPORT_ENABLED',
  'LOCAL_SSO_ENABLED',
  'LOCAL_MFA_ENABLED',
  'LOCAL_SCIM_ENABLED',
  'LOCAL_OAUTH_ENABLED',
  'LOCAL_ACCESS_OVERVIEW_ENABLED',
  'LOCAL_AUDIT_LOGS_ENABLED',
  'LOCAL_SIEM_ENABLED',
  'LOCAL_SECURITY_SETTINGS_ENABLED',
  'LOCAL_RETENTION_ENABLED',
  'LOCAL_EXPORT_CONTROLS_ENABLED',
  'LOCAL_VIEWER_COMMENTS_ENABLED',
  'LOCAL_CONFLUENCE_IMPORT_ENABLED',
  'LOCAL_PDF_EXPORT_ENABLED',
  'LOCAL_DOCX_EXPORT_ENABLED',
  'LOCAL_PUBLIC_SPACE_APPEARANCE_ENABLED',
] as const;

function mockContext(className: string, handlerName: string): ExecutionContext {
  return {
    getClass: () => ({ name: className }),
    getHandler: () => ({ name: handlerName }),
  } as unknown as ExecutionContext;
}

describe('LocalBasesEntitlementInterceptor', () => {
  const savedFlags = Object.fromEntries(
    ALL_LOCAL_FLAGS.map((k) => [k, process.env[k]]),
  );

  beforeEach(() => {
    for (const k of ALL_LOCAL_FLAGS) {
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of ALL_LOCAL_FLAGS) {
      if (savedFlags[k] === undefined) delete process.env[k];
      else process.env[k] = savedFlags[k];
    }
  });

  it('adds bases feature for non-cloud entitlements when LOCAL_BASES_ENABLED=true', async () => {
    process.env.LOCAL_BASES_ENABLED = 'true';
    const interceptor = new LocalBasesEntitlementInterceptor();
    const res = await lastValueFrom(
      interceptor.intercept(
        mockContext('WorkspaceController', 'getEntitlements'),
        { handle: () => of({ cloud: false, tier: 'free', features: [] }) },
      ),
    );
    expect(res).toEqual({ cloud: false, tier: 'free', features: ['bases'] });
  });

  it('adds all enabled local features without duplicates when flags are true', async () => {
    for (const k of ALL_LOCAL_FLAGS) {
      process.env[k] = 'true';
    }
    const interceptor = new LocalBasesEntitlementInterceptor();
    const res = await lastValueFrom(
      interceptor.intercept(
        mockContext('WorkspaceController', 'getEntitlements'),
        {
          handle: () =>
            of({ cloud: false, tier: 'free', features: ['bases'] }),
        },
      ),
    );
    expect(res).toEqual({
      cloud: false,
      tier: 'free',
      features: [
        'bases',
        'bases:timeline',
        'api:keys',
        'page:verification',
        'ai',
        'ai:controls',
        'mcp',
        'mcp:controls',
        'announcements',
        'spaces:personal',
        'templates',
        'sharing:controls',
        'page:permissions',
        'attachment:indexing',
        'import:pdf',
        'import:docx',
        'sso:custom',
        'sso:google',
        'mfa',
        'scim',
        'oauth',
        'access:overview',
        'audit:logs',
        'siem',
        'security:settings',
        'retention',
        'export:controls',
        'comment:viewer',
        'import:confluence',
        'export:pdf',
        'export:docx',
        'public-space:appearance',
      ],
    });
  });

  it('adds bases feature when wrapped by TransformHttpResponseInterceptor', async () => {
    process.env.LOCAL_BASES_ENABLED = 'true';
    const interceptor = new LocalBasesEntitlementInterceptor();
    const res = await lastValueFrom(
      interceptor.intercept(
        mockContext('WorkspaceController', 'getEntitlements'),
        {
          handle: () =>
            of({
              data: { cloud: false, tier: 'free', features: [] },
              success: true,
              status: 200,
            }),
        },
      ),
    );
    expect(res).toEqual({
      data: { cloud: false, tier: 'free', features: ['bases'] },
      success: true,
      status: 200,
    });
  });

  it('leaves entitlements unchanged when local flags are not true', async () => {
    const interceptor = new LocalBasesEntitlementInterceptor();
    const payload = { cloud: false, tier: 'free', features: [] };
    const res = await lastValueFrom(
      interceptor.intercept(
        mockContext('WorkspaceController', 'getEntitlements'),
        { handle: () => of(payload) },
      ),
    );
    expect(res).toEqual(payload);
  });

  it('does not modify cloud entitlements or unrelated handlers', async () => {
    process.env.LOCAL_BASES_ENABLED = 'true';
    const interceptor = new LocalBasesEntitlementInterceptor();
    const cloudPayload = { cloud: true, tier: 'standard', features: [] };
    const res1 = await lastValueFrom(
      interceptor.intercept(
        mockContext('WorkspaceController', 'getEntitlements'),
        { handle: () => of(cloudPayload) },
      ),
    );
    const res2 = await lastValueFrom(
      interceptor.intercept(
        mockContext('PageController', 'getPage'),
        { handle: () => of({ ok: true }) },
      ),
    );
    expect(res1).toEqual(cloudPayload);
    expect(res2).toEqual({ ok: true });
  });
});
