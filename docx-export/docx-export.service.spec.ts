import { ExecutionContext } from '@nestjs/common';
import { of, lastValueFrom } from 'rxjs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

jest.mock('@sindresorhus/slugify', () => ({ default: (text: string) => text }));
jest.mock('../../integrations/import/services/import-attachment.service', () => ({
  ImportAttachmentService: class {},
}));

import { ConfluenceImportService } from '../confluence-import/confluence-import.service';
import { PdfExportService } from '../pdf-export/pdf-export.service';
import { PublicSpaceAppearanceInterceptor } from '../public-space-ee/public-space-appearance.interceptor';
import { DocxExportService } from './docx-export.service';

describe('DocxExport, PdfExport, ConfluenceImport & PublicSpaceAppearance', () => {
  const prevDocx = process.env.LOCAL_DOCX_EXPORT_ENABLED;
  const prevPdf = process.env.LOCAL_PDF_EXPORT_ENABLED;
  const prevConfluence = process.env.LOCAL_CONFLUENCE_IMPORT_ENABLED;
  const prevPub = process.env.LOCAL_PUBLIC_SPACE_APPEARANCE_ENABLED;

  beforeEach(() => {
    process.env.LOCAL_DOCX_EXPORT_ENABLED = 'true';
    process.env.LOCAL_PDF_EXPORT_ENABLED = 'true';
    process.env.LOCAL_CONFLUENCE_IMPORT_ENABLED = 'true';
    process.env.LOCAL_PUBLIC_SPACE_APPEARANCE_ENABLED = 'true';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env.LOCAL_DOCX_EXPORT_ENABLED = prevDocx;
    process.env.LOCAL_PDF_EXPORT_ENABLED = prevPdf;
    process.env.LOCAL_CONFLUENCE_IMPORT_ENABLED = prevConfluence;
    process.env.LOCAL_PUBLIC_SPACE_APPEARANCE_ENABLED = prevPub;
  });

  it('exports page TipTap JSON as a valid DOCX ZIP binary', async () => {
    const docxSvc = new DocxExportService(
      {
        findById: jest.fn(async () => ({
          id: 'pg1',
          title: 'Release Checklist',
          spaceId: 'sp1',
          workspaceId: 'w1',
          deletedAt: null,
          content: {
            type: 'doc',
            content: [
              {
                type: 'heading',
                attrs: { level: 2 },
                content: [{ type: 'text', text: 'Overview' }],
              },
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: 'Important ', marks: [{ type: 'bold' }] },
                  { type: 'text', text: 'details.' },
                ],
              },
              {
                type: 'bulletList',
                content: [
                  {
                    type: 'listItem',
                    content: [
                      {
                        type: 'paragraph',
                        content: [{ type: 'text', text: 'Verify build' }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        })),
      } as any,
      {} as any,
      {
        validateCanView: jest.fn(async () => undefined),
        validateCanExport: jest.fn(async () => undefined),
      } as any,
      {} as any,
      { hasFeature: () => false } as any,
      { log: jest.fn() } as any,
    );

    const out = await docxSvc.exportPageToDocx(
      'pg1',
      { id: 'u1' } as any,
      { id: 'w1' } as any,
    );

    expect(out.fileName).toBe('Release_Checklist.docx');
    // DOCX files are PKZIP archives starting with 'PK'
    expect(out.buffer.subarray(0, 2).toString('ascii')).toBe('PK');
    expect(out.buffer.length).toBeGreaterThan(500);
  });

  it('generates and stores PDF via Gotenberg HTTP endpoint', async () => {
    const storageService: any = { upload: jest.fn(async () => undefined) };
    const dbMock: any = {
      selectFrom: jest.fn(() => ({
        selectAll: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        executeTakeFirst: jest.fn(async () => ({
          id: 'ft-1',
          pageId: 'pg1',
          workspaceId: 'w1',
          filePath: 'w1/exports/ft-1/doc.pdf',
          fileName: 'doc.pdf',
        })),
      })),
      updateTable: jest.fn(() => ({
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn(async () => []),
      })),
    };

    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({
        ok: true,
        arrayBuffer: async () => Buffer.from('%PDF-1.4 fake').buffer,
      } as any);

    const pdfSvc = new PdfExportService(
      dbMock,
      {} as any,
      { findById: jest.fn(async () => ({ id: 'w1', hostname: 'localhost' })) } as any,
      {} as any,
      storageService,
      { generatePdfRenderToken: jest.fn(async () => 'render-jwt') } as any,
      {} as any,
      { getUrl: () => 'http://localhost:3001' } as any,
      { getGotenbergUrl: () => 'http://localhost:3000' } as any,
      { hasFeature: () => false } as any,
      {} as any,
      { log: jest.fn() } as any,
    );

    await pdfSvc.generateAndStorePdf('ft-1');

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3000/forms/chromium/convert/url',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(storageService.upload).toHaveBeenCalledWith(
      'w1/exports/ft-1/doc.pdf',
      expect.any(Buffer),
    );
  });

  it('imports Confluence entities.xml preserving parent-child hierarchy', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'conf-test-'));
    try {
      await fs.writeFile(
        path.join(tmpDir, 'entities.xml'),
        `<hibernate-generic>
          <object class="Page"><id>10</id><property name="title">Parent Spec</property><property name="contentStatus">current</property></object>
          <object class="Page"><id>11</id><property name="title">Child Spec</property><property name="contentStatus">current</property><property name="parent"><id>10</id></property></object>
          <object class="BodyContent"><id>20</id><property name="content"><id>10</id></property><property name="body"><![CDATA[<p>Parent body</p>]]></property></object>
          <object class="BodyContent"><id>21</id><property name="content"><id>11</id></property><property name="body"><![CDATA[<p>Child body</p>]]></property></object>
        </hibernate-generic>`,
      );

      const insertedPages: any[] = [];
      const dbMock: any = {
        selectFrom: jest.fn(() => ({
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          executeTakeFirst: jest.fn(async () => ({ id: 'sp1', slug: 'eng' })),
        })),
      };

      const svc = new ConfluenceImportService(
        dbMock,
        {
          insertPage: jest.fn(async (p) => {
            insertedPages.push(p);
            return p;
          }),
        } as any,
        { findById: jest.fn(async () => ({ id: 'w1' })) } as any,
        { processAttachments: jest.fn(async ({ html }) => html) } as any,
        { hasFeature: () => false } as any,
        { logWithContext: jest.fn() } as any,
      );

      await svc.processConfluenceImport({
        extractDir: tmpDir,
        fileTask: {
          id: 'ft1',
          spaceId: 'sp1',
          workspaceId: 'w1',
          creatorId: 'u1',
        } as any,
      });

      expect(insertedPages).toHaveLength(2);
      const parent = insertedPages.find((p) => p.title === 'Parent Spec');
      const child = insertedPages.find((p) => p.title === 'Child Spec');
      expect(parent.parentPageId).toBeNull();
      expect(child.parentPageId).toBe(parent.id);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists and restores public space appearance without editing core PublicSpaceService', async () => {
    const publicSpaceRepo: any = {
      findBySpaceId: jest.fn(async () => ({
        id: 'pub-1',
        settings: { byline: { author: false }, appearance: { primaryColorLight: '#2563EB' } },
      })),
    };
    const interceptor = new PublicSpaceAppearanceInterceptor(
      {} as any,
      publicSpaceRepo,
      { findBySlug: jest.fn(async () => ({ id: 'sp1' })) } as any,
      {} as any,
    );

    const ctx = {
      getClass: () => ({ name: 'PublicSpaceController' }),
      getHandler: () => ({ name: 'getInfo' }),
      switchToHttp: () => ({
        getRequest: () => ({
          body: { spaceSlug: 'eng' },
          raw: { workspace: { id: 'w1' } },
        }),
      }),
    } as unknown as ExecutionContext;

    const res = await lastValueFrom(
      interceptor.intercept(ctx, {
        handle: () =>
          of({
            data: { space: { id: 'sp1' }, features: [] },
            success: true,
            status: 200,
          }),
      }),
    );

    expect(res.data.features).toContain('public-space:appearance');
    expect(res.data.appearance).toEqual({ primaryColorLight: '#2563EB' });
  });
});
