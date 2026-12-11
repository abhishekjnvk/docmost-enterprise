import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { AttachmentRepo } from '@docmost/db/repos/attachment/attachment.repo';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import { Feature } from '../../common/features';
import { sanitizeFileName } from '../../common/helpers';
import { getProsemirrorContent } from '../../common/helpers/prosemirror/utils';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { StorageService } from '../../integrations/storage/storage.service';

const HEADING_MAP: Record<
  number,
  (typeof HeadingLevel)[keyof typeof HeadingLevel]
> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
  4: HeadingLevel.HEADING_4,
  5: HeadingLevel.HEADING_5,
  6: HeadingLevel.HEADING_6,
};

const ATTACHMENT_UUID_RE =
  /\/(?:api\/)?files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

@Injectable()
export class DocxExportService {
  constructor(
    private readonly pageRepo: PageRepo,
    private readonly attachmentRepo: AttachmentRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly storageService: StorageService,
    private readonly licenseCheckService: LicenseCheckService,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  private ensureEnabled(workspace: Workspace): void {
    if (process.env.LOCAL_DOCX_EXPORT_ENABLED === 'true') {
      return;
    }
    if (
      !this.licenseCheckService.hasFeature(
        workspace.licenseKey,
        Feature.DOCX_EXPORT,
        workspace.plan,
      )
    ) {
      throw new ForbiddenException('This feature requires a valid license');
    }
  }

  async exportPageToDocx(
    pageId: string,
    user: User,
    workspace: Workspace,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    this.ensureEnabled(workspace);

    const page = await this.pageRepo.findById(pageId, { includeContent: true });
    if (!page || page.workspaceId !== workspace.id || page.deletedAt) {
      throw new NotFoundException('Page not found');
    }

    await this.pageAccessService.validateCanView(page, user);
    await this.pageAccessService.validateCanExport(page.spaceId, workspace.id);

    const docJson = getProsemirrorContent(page.content);
    const title = page.title?.trim() || 'Untitled';
    const children: Array<Paragraph | Table> = [
      new Paragraph({
        text: title,
        heading: HeadingLevel.HEADING_1,
        spacing: { after: 200 },
      }),
    ];

    const blocks = Array.isArray(docJson?.content) ? docJson.content : [];
    for (const node of blocks) {
      const converted = await this.convertBlockNode(node, workspace.id, 0);
      children.push(...converted);
    }

    const doc = new Document({
      sections: [{ children }],
    });

    const buffer = await Packer.toBuffer(doc);
    const safeName = sanitizeFileName(title) || 'document';

    await this.auditService.log({
      event: AuditEvent.PAGE_EXPORTED,
      resourceType: AuditResource.PAGE,
      resourceId: page.id,
      spaceId: page.spaceId,
      metadata: { format: 'docx', title: page.title },
    });

    return {
      buffer,
      fileName: `${safeName}.docx`,
    };
  }

  private async convertBlockNode(
    node: any,
    workspaceId: string,
    listDepth: number,
  ): Promise<Array<Paragraph | Table>> {
    if (!node || typeof node !== 'object') return [];

    switch (node.type) {
      case 'heading': {
        const level = Number(node.attrs?.level ?? 1);
        return [
          new Paragraph({
            heading: HEADING_MAP[level] ?? HeadingLevel.HEADING_2,
            children: this.convertInlineNodes(node.content ?? []),
            spacing: { before: 160, after: 80 },
          }),
        ];
      }

      case 'paragraph':
        return [
          new Paragraph({
            children: this.convertInlineNodes(node.content ?? []),
            spacing: { after: 100 },
          }),
        ];

      case 'blockquote':
      case 'callout': {
        const out: Array<Paragraph | Table> = [];
        for (const child of node.content ?? []) {
          if (child.type === 'paragraph') {
            out.push(
              new Paragraph({
                indent: { left: 360 },
                border: {
                  left: {
                    color: 'CBD5E1',
                    size: 18,
                    style: BorderStyle.SINGLE,
                  },
                },
                children: this.convertInlineNodes(child.content ?? []),
                spacing: { after: 80 },
              }),
            );
          } else {
            out.push(...(await this.convertBlockNode(child, workspaceId, listDepth)));
          }
        }
        return out;
      }

      case 'codeBlock': {
        const text = (node.content ?? [])
          .map((c: any) => c.text ?? '')
          .join('');
        const lines = text.split('\n');
        return lines.map(
          (line) =>
            new Paragraph({
              shading: {
                type: ShadingType.CLEAR,
                fill: 'F1F5F9',
              },
              children: [
                new TextRun({
                  text: line || ' ',
                  font: 'Courier New',
                  size: 20,
                }),
              ],
            }),
        );
      }

      case 'bulletList': {
        const out: Array<Paragraph | Table> = [];
        for (const item of node.content ?? []) {
          out.push(
            ...(await this.convertListItem(item, workspaceId, listDepth, {
              bullet: true,
            })),
          );
        }
        return out;
      }

      case 'orderedList': {
        const out: Array<Paragraph | Table> = [];
        let index = Number(node.attrs?.start ?? 1);
        for (const item of node.content ?? []) {
          out.push(
            ...(await this.convertListItem(item, workspaceId, listDepth, {
              bullet: false,
              orderIndex: index,
            })),
          );
          index += 1;
        }
        return out;
      }

      case 'taskList': {
        const out: Array<Paragraph | Table> = [];
        for (const item of node.content ?? []) {
          const checked = Boolean(item.attrs?.checked);
          out.push(
            ...(await this.convertListItem(item, workspaceId, listDepth, {
              prefix: checked ? '[x] ' : '[ ] ',
            })),
          );
        }
        return out;
      }

      case 'table':
        return [await this.convertTable(node, workspaceId)];

      case 'horizontalRule':
        return [
          new Paragraph({
            border: {
              bottom: {
                color: 'E2E8F0',
                size: 6,
                style: BorderStyle.SINGLE,
              },
            },
            spacing: { before: 120, after: 120 },
          }),
        ];

      case 'image':
        return [await this.convertImageNode(node, workspaceId)];

      default: {
        if (Array.isArray(node.content)) {
          const out: Array<Paragraph | Table> = [];
          for (const child of node.content) {
            out.push(...(await this.convertBlockNode(child, workspaceId, listDepth)));
          }
          return out;
        }
        return [];
      }
    }
  }

  private async convertListItem(
    item: any,
    workspaceId: string,
    depth: number,
    opts: { bullet?: boolean; orderIndex?: number; prefix?: string },
  ): Promise<Array<Paragraph | Table>> {
    const out: Array<Paragraph | Table> = [];
    let isFirstParagraph = true;

    for (const child of item.content ?? []) {
      if (child.type === 'paragraph') {
        const prefixText = opts.prefix
          ? opts.prefix
          : !opts.bullet && opts.orderIndex !== undefined
            ? `${opts.orderIndex}. `
            : '';

        const inline = this.convertInlineNodes(child.content ?? []);
        if (isFirstParagraph && prefixText) {
          inline.unshift(new TextRun({ text: prefixText }));
        }

        out.push(
          new Paragraph({
            ...(opts.bullet && isFirstParagraph
              ? { bullet: { level: Math.min(depth, 8) } }
              : { indent: { left: 360 * (depth + 1) } }),
            children: inline,
            spacing: { after: 60 },
          }),
        );
        isFirstParagraph = false;
      } else {
        out.push(...(await this.convertBlockNode(child, workspaceId, depth + 1)));
      }
    }

    return out;
  }

  private async convertTable(tableNode: any, workspaceId: string): Promise<Table> {
    const rows: TableRow[] = [];
    for (const rowNode of tableNode.content ?? []) {
      const cells: TableCell[] = [];
      for (const cellNode of rowNode.content ?? []) {
        const isHeader = cellNode.type === 'tableHeader';
        const cellChildren: Paragraph[] = [];
        for (const inner of cellNode.content ?? []) {
          const converted = await this.convertBlockNode(inner, workspaceId, 0);
          for (const c of converted) {
            if (c instanceof Paragraph) {
              cellChildren.push(c);
            }
          }
        }
        cells.push(
          new TableCell({
            children: cellChildren.length ? cellChildren : [new Paragraph('')],
            ...(isHeader
              ? { shading: { type: ShadingType.CLEAR, fill: 'F8FAFC' } }
              : {}),
          }),
        );
      }
      if (cells.length > 0) {
        rows.push(new TableRow({ children: cells }));
      }
    }

    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows,
    });
  }

  private async convertImageNode(node: any, workspaceId: string): Promise<Paragraph> {
    const src = String(node.attrs?.src ?? '');
    const match = src.match(ATTACHMENT_UUID_RE);
    if (match) {
      try {
        const attachment = await this.attachmentRepo.findById(match[1]);
        if (
          attachment &&
          attachment.workspaceId === workspaceId &&
          !attachment.deletedAt
        ) {
          const buf = await this.storageService.read(attachment.filePath);
          const ext = attachment.fileExt.toLowerCase();
          const imgType =
            ext === '.jpg' || ext === '.jpeg'
              ? 'jpg'
              : ext === '.gif'
                ? 'gif'
                : ext === '.bmp'
                  ? 'bmp'
                  : 'png';
          return new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new ImageRun({
                type: imgType,
                data: buf,
                transformation: {
                  width: Number(node.attrs?.width) || 480,
                  height: Number(node.attrs?.height) || 320,
                },
              }),
            ],
          });
        }
      } catch {
        // Fallback to alt text
      }
    }
    const label = node.attrs?.alt || node.attrs?.title || src || 'Image';
    return new Paragraph({
      children: [new TextRun({ text: `[${label}]`, italics: true })],
    });
  }

  private convertInlineNodes(nodes: any[]): Array<TextRun | ExternalHyperlink> {
    const runs: Array<TextRun | ExternalHyperlink> = [];

    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;

      if (node.type === 'text') {
        const marks: any[] = Array.isArray(node.marks) ? node.marks : [];
        const bold = marks.some((m) => m.type === 'bold');
        const italics = marks.some((m) => m.type === 'italic');
        const strike = marks.some((m) => m.type === 'strike');
        const underline = marks.some((m) => m.type === 'underline')
          ? {}
          : undefined;
        const isCode = marks.some((m) => m.type === 'code');
        const linkMark = marks.find((m) => m.type === 'link');

        const textRun = new TextRun({
          text: String(node.text ?? ''),
          bold,
          italics,
          strike,
          ...(underline ? { underline } : {}),
          ...(isCode ? { font: 'Courier New' } : {}),
        });

        if (linkMark?.attrs?.href) {
          runs.push(
            new ExternalHyperlink({
              link: String(linkMark.attrs.href),
              children: [textRun],
            }),
          );
        } else {
          runs.push(textRun);
        }
      } else if (node.type === 'hardBreak') {
        runs.push(new TextRun({ break: 1 }));
      } else if (node.type === 'mention') {
        runs.push(
          new TextRun({
            text: `@${node.attrs?.label || node.attrs?.id || 'user'}`,
            bold: true,
          }),
        );
      } else if (Array.isArray(node.content)) {
        runs.push(...this.convertInlineNodes(node.content));
      }
    }

    return runs;
  }
}
