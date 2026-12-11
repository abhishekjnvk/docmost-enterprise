import { ExecutionContext } from '@nestjs/common';
import { of, lastValueFrom } from 'rxjs';
import { LocalBasesEntitlementInterceptor } from './local-bases-entitlement.interceptor';

function mockContext(className: string, handlerName: string): ExecutionContext {
  return {
    getClass: () => ({ name: className }),
    getHandler: () => ({ name: handlerName }),
  } as unknown as ExecutionContext;
}

describe('LocalBasesEntitlementInterceptor', () => {
  const prevBases = process.env.LOCAL_BASES_ENABLED;
  const prevApiKeys = process.env.LOCAL_API_KEYS_ENABLED;
  const prevPageVerification = process.env.LOCAL_PAGE_VERIFICATION_ENABLED;
  const prevAi = process.env.LOCAL_AI_ENABLED;
  const prevMcp = process.env.LOCAL_MCP_ENABLED;
  const prevAnnouncements = process.env.LOCAL_ANNOUNCEMENTS_ENABLED;
  const prevPersonal = process.env.LOCAL_PERSONAL_SPACES_ENABLED;
  const prevTemplates = process.env.LOCAL_TEMPLATES_ENABLED;
  const prevSharing = process.env.LOCAL_SHARING_CONTROLS_ENABLED;
  const prevPagePermissions = process.env.LOCAL_PAGE_PERMISSIONS_ENABLED;
  const prevAttachmentIndexing = process.env.LOCAL_ATTACHMENT_INDEXING_ENABLED;
  const prevPdfImport = process.env.LOCAL_PDF_IMPORT_ENABLED;
  const prevDocxImport = process.env.LOCAL_DOCX_IMPORT_ENABLED;

  afterEach(() => {
    if (prevBases === undefined) delete process.env.LOCAL_BASES_ENABLED;
    else process.env.LOCAL_BASES_ENABLED = prevBases;

    if (prevApiKeys === undefined) delete process.env.LOCAL_API_KEYS_ENABLED;
    else process.env.LOCAL_API_KEYS_ENABLED = prevApiKeys;

    if (prevPageVerification === undefined)
      delete process.env.LOCAL_PAGE_VERIFICATION_ENABLED;
    else process.env.LOCAL_PAGE_VERIFICATION_ENABLED = prevPageVerification;

    if (prevAi === undefined) delete process.env.LOCAL_AI_ENABLED;
    else process.env.LOCAL_AI_ENABLED = prevAi;

    if (prevMcp === undefined) delete process.env.LOCAL_MCP_ENABLED;
    else process.env.LOCAL_MCP_ENABLED = prevMcp;

    if (prevAnnouncements === undefined)
      delete process.env.LOCAL_ANNOUNCEMENTS_ENABLED;
    else process.env.LOCAL_ANNOUNCEMENTS_ENABLED = prevAnnouncements;

    if (prevPersonal === undefined)
      delete process.env.LOCAL_PERSONAL_SPACES_ENABLED;
    else process.env.LOCAL_PERSONAL_SPACES_ENABLED = prevPersonal;

    if (prevTemplates === undefined) delete process.env.LOCAL_TEMPLATES_ENABLED;
    else process.env.LOCAL_TEMPLATES_ENABLED = prevTemplates;

    if (prevSharing === undefined)
      delete process.env.LOCAL_SHARING_CONTROLS_ENABLED;
    else process.env.LOCAL_SHARING_CONTROLS_ENABLED = prevSharing;

    if (prevPagePermissions === undefined)
      delete process.env.LOCAL_PAGE_PERMISSIONS_ENABLED;
    else process.env.LOCAL_PAGE_PERMISSIONS_ENABLED = prevPagePermissions;

    if (prevAttachmentIndexing === undefined)
      delete process.env.LOCAL_ATTACHMENT_INDEXING_ENABLED;
    else process.env.LOCAL_ATTACHMENT_INDEXING_ENABLED = prevAttachmentIndexing;

    if (prevPdfImport === undefined)
      delete process.env.LOCAL_PDF_IMPORT_ENABLED;
    else process.env.LOCAL_PDF_IMPORT_ENABLED = prevPdfImport;

    if (prevDocxImport === undefined)
      delete process.env.LOCAL_DOCX_IMPORT_ENABLED;
    else process.env.LOCAL_DOCX_IMPORT_ENABLED = prevDocxImport;
  });

  it('adds bases feature for non-cloud entitlements when LOCAL_BASES_ENABLED=true', async () => {
    process.env.LOCAL_BASES_ENABLED = 'true';
    delete process.env.LOCAL_API_KEYS_ENABLED;
    delete process.env.LOCAL_PAGE_VERIFICATION_ENABLED;
    delete process.env.LOCAL_AI_ENABLED;
    delete process.env.LOCAL_MCP_ENABLED;
    delete process.env.LOCAL_ANNOUNCEMENTS_ENABLED;
    delete process.env.LOCAL_PERSONAL_SPACES_ENABLED;
    delete process.env.LOCAL_TEMPLATES_ENABLED;
    delete process.env.LOCAL_SHARING_CONTROLS_ENABLED;
    delete process.env.LOCAL_PAGE_PERMISSIONS_ENABLED;
    delete process.env.LOCAL_ATTACHMENT_INDEXING_ENABLED;
    delete process.env.LOCAL_PDF_IMPORT_ENABLED;
    delete process.env.LOCAL_DOCX_IMPORT_ENABLED;
    const interceptor = new LocalBasesEntitlementInterceptor();
    const res = await lastValueFrom(
      interceptor.intercept(
        mockContext('WorkspaceController', 'getEntitlements'),
        { handle: () => of({ cloud: false, tier: 'free', features: [] }) },
      ),
    );
    expect(res).toEqual({ cloud: false, tier: 'free', features: ['bases'] });
  });

  it('adds enabled local features without duplicates when flags are true', async () => {
    process.env.LOCAL_BASES_ENABLED = 'true';
    process.env.LOCAL_API_KEYS_ENABLED = 'true';
    process.env.LOCAL_PAGE_VERIFICATION_ENABLED = 'true';
    process.env.LOCAL_AI_ENABLED = 'true';
    process.env.LOCAL_MCP_ENABLED = 'true';
    process.env.LOCAL_ANNOUNCEMENTS_ENABLED = 'true';
    process.env.LOCAL_PERSONAL_SPACES_ENABLED = 'true';
    process.env.LOCAL_TEMPLATES_ENABLED = 'true';
    process.env.LOCAL_SHARING_CONTROLS_ENABLED = 'true';
    process.env.LOCAL_PAGE_PERMISSIONS_ENABLED = 'true';
    process.env.LOCAL_ATTACHMENT_INDEXING_ENABLED = 'true';
    process.env.LOCAL_PDF_IMPORT_ENABLED = 'true';
    process.env.LOCAL_DOCX_IMPORT_ENABLED = 'true';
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

  it('leaves entitlements unchanged when LOCAL_BASES_ENABLED is not true', async () => {
    delete process.env.LOCAL_BASES_ENABLED;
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
