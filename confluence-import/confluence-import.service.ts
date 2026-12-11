import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { TiptapTransformer } from '@hocuspocus/transformer';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { FileTask } from '@docmost/db/types/entity.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import * as cheerio from 'cheerio';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { generateJitteredKeyBetween } from 'fractional-indexing-jittered';
import { v7 } from 'uuid';
import * as Y from 'yjs';
import {
  htmlToJson,
  jsonToText,
  tiptapExtensions,
} from '../../collaboration/collaboration.util';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import { Feature } from '../../common/features';
import { generateSlugId } from '../../common/helpers';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { ImportAttachmentService } from '../../integrations/import/services/import-attachment.service';
import { FileImportSource } from '../../integrations/import/utils/file.utils';
import { formatImportHtml } from '../../integrations/import/utils/import-formatter';
import {
  buildAttachmentCandidates,
  collectMarkdownAndHtmlFiles,
} from '../../integrations/import/utils/import.utils';

type ParsedConfluencePage = {
  id: string;
  externalId?: string;
  slugId: string;
  title: string;
  html: string;
  relPath: string;
  parentExternalId?: string | null;
  parentRelPath?: string | null;
  pageAttachments: Array<{ href: string; fileName: string; mimeType: string }>;
};

@Injectable()
export class ConfluenceImportService {
  private readonly logger = new Logger(ConfluenceImportService.name);

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly importAttachmentService: ImportAttachmentService,
    private readonly licenseCheckService: LicenseCheckService,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  private async ensureEnabled(workspaceId: string): Promise<void> {
    if (process.env.LOCAL_CONFLUENCE_IMPORT_ENABLED === 'true') {
      return;
    }
    const workspace = await this.workspaceRepo.findById(workspaceId, {
      withLicenseKey: true,
    });
    if (
      !workspace ||
      !this.licenseCheckService.hasFeature(
        workspace.licenseKey,
        Feature.CONFLUENCE_IMPORT,
        workspace.plan,
      )
    ) {
      throw new ForbiddenException('This feature requires a valid license');
    }
  }

  /**
   * Called dynamically by core FileImportTaskService when source === 'confluence'.
   */
  async processConfluenceImport(opts: {
    extractDir: string;
    fileTask: FileTask;
  }): Promise<void> {
    const { extractDir, fileTask } = opts;
    await this.ensureEnabled(fileTask.workspaceId);

    const attachmentCandidates = await buildAttachmentCandidates(extractDir);
    const space = await this.db
      .selectFrom('spaces')
      .select(['id', 'slug'])
      .where('id', '=', fileTask.spaceId)
      .executeTakeFirst();

    let pages = await this.parseHtmlExport(extractDir);
    if (pages.length === 0) {
      pages = await this.parseEntitiesXmlExport(extractDir);
    }

    if (pages.length === 0) {
      this.logger.warn(
        `No Confluence pages found in archive for fileTask ${fileTask.id}`,
      );
      return;
    }

    const byRelPath = new Map<string, ParsedConfluencePage>();
    const byExternalId = new Map<string, ParsedConfluencePage>();
    const filePathToPageMetaMap = new Map<
      string,
      { id: string; title: string; slugId: string }
    >();

    for (const p of pages) {
      byRelPath.set(p.relPath, p);
      if (p.externalId) {
        byExternalId.set(p.externalId, p);
      }
      filePathToPageMetaMap.set(p.relPath, {
        id: p.id,
        title: p.title,
        slugId: p.slugId,
      });
    }

    // Topological order: parents before children
    const ordered: ParsedConfluencePage[] = [];
    const visited = new Set<string>();
    const visit = (node: ParsedConfluencePage) => {
      if (visited.has(node.id)) return;
      visited.add(node.id);
      const parent =
        (node.parentExternalId && byExternalId.get(node.parentExternalId)) ||
        (node.parentRelPath && byRelPath.get(node.parentRelPath)) ||
        undefined;
      if (parent && parent.id !== node.id) {
        visit(parent);
      }
      ordered.push(node);
    };
    for (const p of pages) visit(p);

    const siblingLastPos = new Map<string, string | null>();
    const attachmentKeys = Array.from(attachmentCandidates.keys());

    for (const pageNode of ordered) {
      const parent =
        (pageNode.parentExternalId &&
          byExternalId.get(pageNode.parentExternalId)) ||
        (pageNode.parentRelPath && byRelPath.get(pageNode.parentRelPath)) ||
        undefined;
      const parentPageId = parent ? parent.id : null;

      let html = pageNode.html;
      if (html) {
        html = await this.importAttachmentService.processAttachments({
          html,
          pageRelativePath: pageNode.relPath,
          extractDir,
          pageId: pageNode.id,
          fileTask,
          attachmentCandidates,
          pageAttachments: pageNode.pageAttachments,
          isConfluenceImport: true,
        });

        const formatted = await formatImportHtml({
          html,
          currentFilePath: pageNode.relPath,
          filePathToPageMetaMap,
          creatorId: fileTask.creatorId,
          sourcePageId: pageNode.id,
          workspaceId: fileTask.workspaceId,
          pageDir: path.posix.dirname(pageNode.relPath),
          attachmentCandidates: attachmentKeys,
          spaceSlug: space?.slug,
          spaceId: fileTask.spaceId,
        });
        html = formatted.html;
      }

      const content = htmlToJson(html || '<p></p>');
      const ydoc = Buffer.from(
        Y.encodeStateAsUpdate(
          TiptapTransformer.toYdoc(content, 'default', tiptapExtensions),
        ),
      );

      const parentKey = parentPageId ?? 'root';
      const prevPos = siblingLastPos.get(parentKey) ?? null;
      const position = generateJitteredKeyBetween(prevPos, null);
      siblingLastPos.set(parentKey, position);

      await this.pageRepo.insertPage({
        id: pageNode.id,
        slugId: pageNode.slugId,
        title: pageNode.title || 'Untitled',
        content,
        textContent: jsonToText(content),
        ydoc,
        position,
        parentPageId,
        spaceId: fileTask.spaceId,
        creatorId: fileTask.creatorId,
        lastUpdatedById: fileTask.creatorId,
        workspaceId: fileTask.workspaceId,
      });
    }

    await this.auditService.logWithContext(
      {
        event: AuditEvent.PAGE_IMPORTED,
        resourceType: AuditResource.SPACE,
        resourceId: fileTask.spaceId,
        spaceId: fileTask.spaceId,
        metadata: {
          source: FileImportSource.Confluence,
          importedCount: ordered.length,
        },
      },
      {
        workspaceId: fileTask.workspaceId,
        actorId: fileTask.creatorId,
        actorType: 'user',
      },
    );
  }

  private async parseHtmlExport(
    extractDir: string,
  ): Promise<ParsedConfluencePage[]> {
    const allFiles = await collectMarkdownAndHtmlFiles(extractDir);
    const htmlFiles = allFiles.filter(
      (f) =>
        (f.toLowerCase().endsWith('.html') || f.toLowerCase().endsWith('.htm')) &&
        path.basename(f).toLowerCase() !== 'index.html',
    );

    if (htmlFiles.length === 0) {
      return [];
    }

    // Parse index.html hierarchy if present
    const parentByHref = new Map<string, string | null>();
    const indexCandidates = allFiles.filter(
      (f) => path.basename(f).toLowerCase() === 'index.html',
    );
    for (const indexFile of indexCandidates) {
      const indexDir = path.posix.dirname(
        path.relative(extractDir, indexFile).split(path.sep).join('/'),
      );
      const rawIndex = await fs.readFile(indexFile, 'utf8');
      const $idx = cheerio.load(rawIndex);

      const walkList = ($ul: cheerio.Cheerio<any>, parentHref: string | null) => {
        $ul.children('li').each((_i, li) => {
          const $li = $idx(li);
          const href = $li.children('a').first().attr('href')?.trim();
          const resolvedHref = href
            ? path.posix.normalize(
                indexDir === '.' ? href : `${indexDir}/${href}`,
              )
            : null;
          if (resolvedHref) {
            parentByHref.set(resolvedHref, parentHref);
          }
          $li.children('ul').each((_j, childUl) => {
            walkList($idx(childUl), resolvedHref ?? parentHref);
          });
        });
      };

      $idx('ul').each((_i, ul) => {
        if ($idx(ul).parents('ul').length === 0) {
          walkList($idx(ul), null);
        }
      });
    }

    const pages: ParsedConfluencePage[] = [];
    for (const absPath of htmlFiles) {
      const relPath = path
        .relative(extractDir, absPath)
        .split(path.sep)
        .join('/');
      const raw = await fs.readFile(absPath, 'utf8');
      const $ = cheerio.load(raw);

      const titleFromHeading =
        $('#title-text').first().text().trim() ||
        $('h1').first().text().trim() ||
        $('title').first().text().trim() ||
        path.basename(relPath, path.extname(relPath));

      const mainContent = $('#main-content').first();
      const bodyHtml = mainContent.length
        ? mainContent.html() || ''
        : $('body').html() || raw;

      const pageAttachments: Array<{
        href: string;
        fileName: string;
        mimeType: string;
      }> = [];
      $('.attachment-row a, ul.attachments a').each((_i, el) => {
        const href = $(el).attr('href');
        const fileName = $(el).text().trim();
        if (href) {
          pageAttachments.push({
            href,
            fileName: fileName || path.basename(href),
            mimeType: 'application/octet-stream',
          });
        }
      });

      const idMatch = relPath.match(/_(\d+)\.html?$/i);
      pages.push({
        id: v7(),
        externalId: idMatch?.[1],
        slugId: generateSlugId(),
        title: titleFromHeading,
        html: bodyHtml,
        relPath,
        parentRelPath: parentByHref.get(relPath) ?? null,
        pageAttachments,
      });
    }

    return pages;
  }

  private async parseEntitiesXmlExport(
    extractDir: string,
  ): Promise<ParsedConfluencePage[]> {
    const entitiesPath = path.join(extractDir, 'entities.xml');
    let xmlRaw = '';
    try {
      xmlRaw = await fs.readFile(entitiesPath, 'utf8');
    } catch {
      return [];
    }

    const $ = cheerio.load(xmlRaw, { xmlMode: true });
    const bodyByContentId = new Map<string, string>();

    $('object[class="BodyContent"]').each((_i, el) => {
      const $el = $(el);
      const contentId = $el.find('property[name="content"] > id').text().trim();
      const body = $el.find('property[name="body"]').text();
      if (contentId && body) {
        bodyByContentId.set(contentId, body);
      }
    });

    const pages: ParsedConfluencePage[] = [];
    $('object[class="Page"]').each((_i, el) => {
      const $el = $(el);
      const externalId = $el.children('id').first().text().trim();
      const status = $el
        .find('property[name="contentStatus"]')
        .first()
        .text()
        .trim();
      const originalVersion = $el
        .find('property[name="originalVersion"]')
        .first()
        .text()
        .trim();

      if (!externalId || originalVersion || status === 'deleted') {
        return;
      }

      const title =
        $el.find('property[name="title"]').first().text().trim() || 'Untitled';
      const parentExternalId =
        $el.find('property[name="parent"] > id').first().text().trim() || null;

      let html = bodyByContentId.get(externalId) ?? '';
      if (!html) {
        const bodyId = $el
          .find('collection[name="bodyContents"] element[class="BodyContent"] id')
          .first()
          .text()
          .trim();
        if (bodyId) html = bodyByContentId.get(bodyId) ?? '';
      }

      pages.push({
        id: v7(),
        externalId,
        slugId: generateSlugId(),
        title,
        html,
        relPath: `${externalId}.html`,
        parentExternalId,
        pageAttachments: [],
      });
    });

    return pages;
  }
}
