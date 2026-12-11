import { ForbiddenException } from '@nestjs/common';
import * as mammoth from 'mammoth';
import { DocxImportService } from './docx-import.service';
import { PdfImportService } from './pdf-import.service';

function buildMinimalPdf(text: string): Buffer {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT\n/F1 14 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

describe('DocxImportService & PdfImportService', () => {
  const prevDocx = process.env.LOCAL_DOCX_IMPORT_ENABLED;
  const prevPdf = process.env.LOCAL_PDF_IMPORT_ENABLED;

  beforeEach(() => {
    process.env.LOCAL_DOCX_IMPORT_ENABLED = 'true';
    process.env.LOCAL_PDF_IMPORT_ENABLED = 'true';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (prevDocx === undefined) delete process.env.LOCAL_DOCX_IMPORT_ENABLED;
    else process.env.LOCAL_DOCX_IMPORT_ENABLED = prevDocx;

    if (prevPdf === undefined) delete process.env.LOCAL_PDF_IMPORT_ENABLED;
    else process.env.LOCAL_PDF_IMPORT_ENABLED = prevPdf;
  });

  it('converts DOCX and uploads embedded images via StorageService and AttachmentRepo', async () => {
    const storageService: any = { upload: jest.fn(async () => undefined) };
    const attachmentRepo: any = {
      insertAttachment: jest.fn(async (data) => data),
    };
    const workspaceRepo: any = { findById: jest.fn(async () => ({ id: 'w1' })) };
    const licenseCheckService: any = { hasFeature: jest.fn(() => false) };

    const convertSpy = jest
      .spyOn(mammoth, 'convertToHtml')
      .mockImplementation(async (_input, options: any) => {
        const fakeImg = {
          contentType: 'image/png',
          read: async () => Buffer.from([137, 80, 78, 71]),
        };
        // Call the actual converter function registered by mammoth.images.imgElement
        const el = await (options.convertImage as any)(fakeImg);
        const src = el?.[0]?.tag?.attributes?.src ?? '';
        return {
          value: `<h1>Imported Doc</h1><p>Body text</p><img src="${src}" />`,
          messages: [],
        };
      });

    const service = new DocxImportService(
      storageService,
      attachmentRepo,
      workspaceRepo,
      licenseCheckService,
    );

    const html = await service.convertDocxToHtml(
      Buffer.from('fake-docx'),
      'w1',
      'sp1',
      'pg1',
      'u1',
    );

    expect(convertSpy).toHaveBeenCalled();
    expect(storageService.upload).toHaveBeenCalledTimes(1);
    expect(attachmentRepo.insertAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        pageId: 'pg1',
        spaceId: 'sp1',
        workspaceId: 'w1',
        mimeType: 'image/png',
        fileExt: '.png',
      }),
    );
    expect(html).toContain('<h1>Imported Doc</h1>');
    expect(html).toContain('/api/files/');
  });

  it('extracts real PDF text with @docmost/pdf-inspector and renders HTML', async () => {
    const storageService: any = { upload: jest.fn(async () => undefined) };
    const attachmentRepo: any = { insertAttachment: jest.fn(async (d) => d) };
    const service = new PdfImportService(
      storageService,
      attachmentRepo,
      { findById: jest.fn(async () => ({ id: 'w1' })) } as any,
      { hasFeature: jest.fn(() => false) } as any,
    );

    const pdfBuffer = buildMinimalPdf('Hello Docmost Enterprise PDF Import');
    const html = await service.convertPdfToHtml(
      pdfBuffer,
      'w1',
      'sp1',
      'pg1',
      'u1',
    );

    expect(html).toContain('Hello Docmost Enterprise PDF Import');
  });

  it('rejects DOCX/PDF import when flag is disabled and license is free', async () => {
    delete process.env.LOCAL_DOCX_IMPORT_ENABLED;
    delete process.env.LOCAL_PDF_IMPORT_ENABLED;

    const deps = [
      { upload: jest.fn() } as any,
      { insertAttachment: jest.fn() } as any,
      { findById: jest.fn(async () => ({ id: 'w1' })) } as any,
      { hasFeature: jest.fn(() => false) } as any,
    ] as const;

    const docxSvc = new DocxImportService(...deps);
    const pdfSvc = new PdfImportService(...deps);

    await expect(
      docxSvc.convertDocxToHtml(Buffer.from('x'), 'w1', 'sp1', 'pg1', 'u1'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      pdfSvc.convertPdfToHtml(Buffer.from('x'), 'w1', 'sp1', 'pg1', 'u1'),
    ).rejects.toThrow(ForbiddenException);
  });
});
