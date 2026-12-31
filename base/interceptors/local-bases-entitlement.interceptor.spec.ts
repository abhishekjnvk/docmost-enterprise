import { ExecutionContext } from '@nestjs/common';
import { of, lastValueFrom } from 'rxjs';
import { LocalBasesEntitlementInterceptor } from './local-bases-entitlement.interceptor';

function mockContext(className: string, handlerName: string): ExecutionContext {
  return {
    getClass: () => ({ name: className }),
    getHandler: () => ({ name: handlerName }),
  } as unknown as ExecutionContext;
}

const EXPECTED_FEATURES = [
  'bases',
  'bases:timeline',
  'api:keys',
  'page:verification',
  'page:properties',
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
  'integrations',
  'integrations:advanced',
  'access:overview',
  'analytics',
  'analytics:workspace',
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
];

describe('LocalBasesEntitlementInterceptor', () => {
  it('adds all local EE features without duplicates for non-cloud entitlements', async () => {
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
      features: EXPECTED_FEATURES,
    });
  });

  it('adds local EE features when wrapped by TransformHttpResponseInterceptor', async () => {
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
      data: { cloud: false, tier: 'free', features: EXPECTED_FEATURES },
      success: true,
      status: 200,
    });
  });

  it('does not modify cloud entitlements or unrelated handlers', async () => {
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
