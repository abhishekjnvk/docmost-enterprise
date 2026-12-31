import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { CommentRepo } from '@docmost/db/repos/comment/comment.repo';
import { TemplateRepo } from '@docmost/db/repos/template/template.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { JwtType } from '../../core/auth/dto/jwt-payload';
import { CommentService } from '../../core/comment/comment.service';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import { PageService } from '../../core/page/services/page.service';
import { SearchService } from '../../core/search/search.service';
import { SpaceService } from '../../core/space/services/space.service';
import SpaceAbilityFactory from '../../core/casl/abilities/space-ability.factory';
import WorkspaceAbilityFactory from '../../core/casl/abilities/workspace-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../core/casl/interfaces/space-ability.type';
import {
  WorkspaceCaslAction,
  WorkspaceCaslSubject,
} from '../../core/casl/interfaces/workspace-ability.type';
import { getProsemirrorContent } from '../../common/helpers/prosemirror/utils';
import { jsonToMarkdown } from '../../collaboration/collaboration.util';
import * as path from 'path';
import * as bytes from 'bytes';
import { v7 as uuid7 } from 'uuid';
import { AttachmentRepo } from '@docmost/db/repos/attachment/attachment.repo';
import { LabelRepo, LabelType } from '@docmost/db/repos/label/label.repo';
import { getMimeType, sanitizeFileName } from '../../common/helpers';
import { AttachmentService } from '../../core/attachment/services/attachment.service';
import { AttachmentType } from '../../core/attachment/attachment.constants';
import { getAttachmentFolderPath } from '../../core/attachment/attachment.utils';
import { LabelService } from '../../core/label/label.service';
import { normalizeLabelName } from '../../core/label/utils';
import { isPublicSharingAllowed } from '../../core/share/share.util';
import { DomainService } from '../../integrations/environment/domain.service';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { StorageService } from '../../integrations/storage/storage.service';
import { BaseService } from '../base/services/base.service';
import { BasePropertyService } from '../base/services/base-property.service';
import { BaseRowService } from '../base/services/base-row.service';
import { BaseViewService } from '../base/services/base-view.service';
import {
  applyPageEdits,
  PageEdit,
  searchMarkdown,
  splitMarkdownSections,
} from './mcp-markdown.util';
import type { PageEditSource } from '../../collaboration/page-edit-source';
import {
  CATALOG_TOOL_NAMES,
  MCP_TOOLS,
  McpToolDefinition,
  McpToolName,
  WORKSPACE_TOOL_CATALOG,
  WRITE_TOOLS,
  resolveEnabledMcpToolNames,
} from './mcp-tool-catalog';
import {
  McpClient,
  McpClientRegistry,
  mcpClientKey,
  mcpEditSource,
  resolveMcpClient,
} from './mcp-client-identity';

const PROTOCOL_VERSION = '2025-03-26';

const PAGE_CONTENT_SCHEMA = {
  format: 'markdown',
  elements: [
    { element: 'heading', attributes: { level: '1-6', text: 'string' } },
    { element: 'paragraph', attributes: { text: 'inline markdown' } },
    { element: 'bulletList', attributes: { items: 'string[]' } },
    { element: 'orderedList', attributes: { items: 'string[]' } },
    { element: 'taskList', attributes: { items: '"- [ ]" / "- [x]" lines' } },
    { element: 'table', attributes: { header: 'string[]', rows: 'string[][]' } },
    { element: 'codeBlock', attributes: { language: 'string', body: 'string' } },
    { element: 'blockquote', attributes: { text: 'markdown' } },
    { element: 'callout', attributes: { type: 'info | tip | warning | danger' } },
    { element: 'details', attributes: { summary: 'string', body: 'markdown' } },
    { element: 'math', attributes: { latex: 'string' } },
    { element: 'image', attributes: { src: 'url', alt: 'string' } },
    {
      element: 'attachment',
      attributes: { attachmentId: 'from upload_attachment or list_page_attachments' },
    },
    { element: 'horizontalRule', attributes: {} },
  ],
  pageFields: [
    { field: 'title', type: 'string' },
    { field: 'icon', type: 'emoji' },
    { field: 'content', type: 'markdown' },
    { field: 'parentPageId', type: 'uuid' },
    { field: 'spaceId', type: 'uuid' },
  ],
  editOperations: [
    'replace_text',
    'replace_section',
    'insert_after',
    'append',
  ],
} as const;

@Injectable()
export class McpService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly commentRepo: CommentRepo,
    private readonly templateRepo: TemplateRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly pageService: PageService,
    private readonly searchService: SearchService,
    private readonly spaceService: SpaceService,
    private readonly commentService: CommentService,
    private readonly spaceAbility: SpaceAbilityFactory,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
    private readonly labelService: LabelService,
    private readonly labelRepo: LabelRepo,
    private readonly attachmentService: AttachmentService,
    private readonly attachmentRepo: AttachmentRepo,
    private readonly storageService: StorageService,
    private readonly domainService: DomainService,
    private readonly environmentService: EnvironmentService,
    private readonly baseService: BaseService,
    private readonly baseRowService: BaseRowService,
    private readonly basePropertyService: BasePropertyService,
    private readonly baseViewService: BaseViewService,
  ) {}

  private readonly mcpClients = new McpClientRegistry();

  /** Catalog tools this workspace allows, in catalog order. */
  enabledToolNames(workspace: Workspace): McpToolName[] {
    return resolveEnabledMcpToolNames((workspace.settings as any)?.ai ?? null);
  }

  /** Tools advertised to MCP clients: the catalog minus disabled tools. */
  listTools(workspace: Workspace): McpToolDefinition[] {
    const enabled = new Set<string>(this.enabledToolNames(workspace));
    return MCP_TOOLS.filter((tool) => enabled.has(tool.name));
  }

  /** Full catalog with each tool's group, used by the workspace settings page. */
  listToolCatalog() {
    return WORKSPACE_TOOL_CATALOG;
  }

  private assertToolEnabled(workspace: Workspace, toolName: string) {
    // unknown names are reported by executeTool itself
    if (!CATALOG_TOOL_NAMES.has(toolName)) return;

    if (!this.enabledToolNames(workspace).includes(toolName as McpToolName)) {
      throw new ForbiddenException(
        `MCP tool is disabled in this workspace: ${toolName}`,
      );
    }
  }

  assertMcpAccess(workspace: Workspace, authContext: any) {
    const aiSettings = (workspace.settings as any)?.ai ?? {};
    if (aiSettings.mcp !== true) {
      throw new ForbiddenException('MCP server is disabled in workspace settings');
    }
    if (
      aiSettings.enforceMcpOauth === true &&
      authContext?.authType === JwtType.API_KEY
    ) {
      throw new ForbiddenException(
        'OAuth authentication is required for MCP access',
      );
    }
  }

  async handleNotification(_body: any) {
    return;
  }

  async handleRpc(
    rpc: any,
    authContext: any,
    user: User,
    workspace: Workspace,
    userAgent?: string,
  ) {
    const id = rpc?.id ?? null;
    if (!rpc || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid JSON-RPC request' },
      };
    }

    try {
      switch (rpc.method) {
        case 'initialize': {
          // Remember who connected so later tool calls can be attributed in
          // page history even though each request is independent.
          this.rememberClient({
            authContext,
            user,
            workspace,
            hints: [
              rpc.params?.clientInfo?.name,
              rpc.params?.clientInfo?.title,
              userAgent,
            ],
          });
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: 'docmost-mcp', version: '1.0.0' },
            },
          };
        }
        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };
        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id,
            result: { tools: this.listTools(workspace) },
          };
        case 'tools/call': {
          const toolName = rpc.params?.name;
          const args = rpc.params?.arguments ?? {};
          this.assertToolEnabled(workspace, toolName);
          const output = await this.executeTool(
            toolName,
            args,
            authContext,
            user,
            workspace,
            this.editSourceFor(authContext, user, workspace, userAgent),
          );
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
            },
          };
        }
        default:
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32601,
              message: `Method not found: ${rpc.method}`,
            },
          };
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Tool execution error';
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: err instanceof ForbiddenException ? -32003 : -32603,
          message,
        },
      };
    }
  }

  private assertScopeForTool(toolName: string, authContext: any) {
    if (!WRITE_TOOLS.has(toolName)) return;

    if (authContext?.authType === JwtType.API_KEY) {
      const scopes: string[] = authContext.apiKey?.scopes ?? [];
      if (!scopes.includes('write')) {
        throw new ForbiddenException('Write scope required for this MCP tool');
      }
    }
    if (authContext?.oauth) {
      const scopes: string[] = authContext.oauth?.scopes ?? [];
      if (!scopes.includes('write')) {
        throw new ForbiddenException('OAuth write scope required for this MCP tool');
      }
    }
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    authContext: any,
    user: User,
    workspace: Workspace,
    editSource?: PageEditSource,
  ): Promise<unknown> {
    if (!toolName || typeof toolName !== 'string') {
      throw new BadRequestException('Tool name is required');
    }

    this.assertScopeForTool(toolName, authContext);

    switch (toolName) {
      case 'get_current_user':
        return {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
          },
          workspace: {
            id: workspace.id,
            name: workspace.name,
            hostname: workspace.hostname,
          },
        };

      case 'list_workspace_members': {
        const ability = this.workspaceAbility.createForUser(user, workspace);
        if (ability.cannot(WorkspaceCaslAction.Read, WorkspaceCaslSubject.Member)) {
          throw new ForbiddenException();
        }
        return this.db
          .selectFrom('users')
          .select(['id', 'name', 'email', 'role', 'avatarUrl'])
          .where('workspaceId', '=', workspace.id)
          .where('deletedAt', 'is', null)
          .where('deactivatedAt', 'is', null)
          .limit(Math.min(Number(args.limit ?? 50), 100))
          .execute();
      }

      case 'list_spaces':
        return this.db
          .selectFrom('spaces')
          .select(['id', 'name', 'slug', 'description', 'isPersonal'])
          .where('workspaceId', '=', workspace.id)
          .where(
            'id',
            'in',
            this.spaceMemberRepo.getUserSpaceIdsQuery(user.id, {
              excludeArchived: true,
            }),
          )
          .orderBy('name', 'asc')
          .execute();

      case 'get_space': {
        const space = await this.findAccessibleSpace(args.spaceId, user, workspace);
        return space;
      }

      case 'create_space': {
        const ability = this.workspaceAbility.createForUser(user, workspace);
        if (ability.cannot(WorkspaceCaslAction.Create, WorkspaceCaslSubject.Space)) {
          throw new ForbiddenException();
        }
        return this.spaceService.createSpace(user, workspace.id, {
          name: args.name,
          slug: args.slug,
          description: args.description,
        } as any);
      }

      case 'update_space': {
        const space = await this.findAccessibleSpace(args.spaceId, user, workspace);
        const ability = await this.spaceAbility.createForUser(user, space.id);
        if (ability.cannot(SpaceCaslAction.Manage, SpaceCaslSubject.Settings)) {
          throw new ForbiddenException();
        }
        return this.spaceService.updateSpace(
          {
            spaceId: space.id,
            name: args.name,
            slug: args.slug,
            description: args.description,
          } as any,
          workspace.id,
        );
      }

      case 'search_pages': {
        const res = await this.searchService.searchPage(
          { query: args.query, spaceId: args.spaceId, limit: 20 } as any,
          { userId: user.id, workspaceId: workspace.id },
        );
        return res.items;
      }

      case 'get_page': {
        const page = await this.findAccessiblePage(args.pageId, user, workspace, true);
        return {
          id: page.id,
          slugId: page.slugId,
          title: page.title,
          spaceId: page.spaceId,
          parentPageId: page.parentPageId,
          content: page.content
            ? jsonToMarkdown(getProsemirrorContent(page.content))
            : page.textContent || '',
          updatedAt: page.updatedAt,
        };
      }

      case 'create_page': {
        const ability = await this.spaceAbility.createForUser(user, args.spaceId);
        if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
          throw new ForbiddenException();
        }
        return this.pageService.create(
          user.id,
          workspace.id,
          {
            spaceId: args.spaceId,
            title: args.title,
            parentPageId: args.parentPageId,
            ...(args.content
              ? { content: args.content, format: 'markdown' }
              : {}),
          } as any,
          { editSource },
        );
      }

      case 'update_page': {
        const page = await this.findEditablePage(args.pageId, user, workspace);
        return this.pageService.update(
          page,
          {
            pageId: page.id,
            title: args.title,
            ...(args.content
              ? {
                  content: args.content,
                  format: 'markdown',
                  operation: args.operation ?? 'replace',
                }
              : {}),
          } as any,
          user,
          editSource,
        );
      }

      case 'list_pages': {
        await this.findAccessibleSpace(args.spaceId, user, workspace);
        return this.db
          .selectFrom('pages')
          .select(['id', 'slugId', 'title', 'parentPageId', 'position', 'updatedAt'])
          .where('workspaceId', '=', workspace.id)
          .where('spaceId', '=', args.spaceId)
          .where('deletedAt', 'is', null)
          .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id))
          .orderBy('position', 'asc')
          .limit(Math.min(Number(args.limit ?? 50), 100))
          .execute();
      }

      case 'list_child_pages': {
        const parent = await this.findAccessiblePage(args.pageId, user, workspace, false);
        return this.db
          .selectFrom('pages')
          .select(['id', 'slugId', 'title', 'parentPageId', 'position', 'updatedAt'])
          .where('workspaceId', '=', workspace.id)
          .where('parentPageId', '=', parent.id)
          .where('deletedAt', 'is', null)
          .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id))
          .orderBy('position', 'asc')
          .execute();
      }

      case 'duplicate_page': {
        const page = await this.findAccessiblePage(args.pageId, user, workspace, false);
        const ability = await this.spaceAbility.createForUser(user, page.spaceId);
        if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
          throw new ForbiddenException();
        }
        return this.pageService.duplicatePage(page, undefined, user, editSource);
      }

      case 'copy_page_to_space': {
        const page = await this.findAccessiblePage(args.pageId, user, workspace, false);
        const ability = await this.spaceAbility.createForUser(user, args.spaceId);
        if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
          throw new ForbiddenException();
        }
        return this.pageService.duplicatePage(
          page,
          args.spaceId,
          user,
          editSource,
        );
      }

      case 'move_page': {
        const page = await this.findEditablePage(args.pageId, user, workspace);
        return this.pageService.movePage(
          {
            pageId: page.id,
            position: args.position,
            parentPageId: args.parentPageId,
          },
          page,
        );
      }

      case 'move_page_to_space': {
        const page = await this.findEditablePage(args.pageId, user, workspace);
        const targetAbility = await this.spaceAbility.createForUser(
          user,
          args.spaceId,
        );
        if (targetAbility.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
          throw new ForbiddenException();
        }
        await this.pageService.movePageToSpace(page, args.spaceId, user.id);
        return { ok: true, pageId: page.id, spaceId: args.spaceId };
      }

      case 'get_comments': {
        const page = await this.findAccessiblePage(args.pageId, user, workspace, false);
    return this.commentRepo.findPageComments(page.id, {
      limit: 50,
    } as any);
      }

      case 'create_comment': {
        const page = await this.findAccessiblePage(args.pageId, user, workspace, false);
        await this.pageAccessService.validateCanComment(page, user, workspace.id);
        const docJson = {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: String(args.content ?? '') }],
            },
          ],
        };
        return this.commentService.create(
          { page, workspaceId: workspace.id, user },
          {
            pageId: page.id,
            content: JSON.stringify(docJson),
            parentCommentId: args.parentCommentId,
          } as any,
        );
      }

      case 'update_comment': {
        const comment = await this.commentService.findById(args.commentId);
        if (comment.workspaceId !== workspace.id) {
          throw new NotFoundException('Comment not found');
        }
        const docJson = {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: String(args.content ?? '') }],
            },
          ],
        };
        return this.commentService.update(
          comment,
          {
            commentId: comment.id,
            content: JSON.stringify(docJson),
          } as any,
          user,
        );
      }

      case 'list_templates': {
        const spaceIds = await this.spaceMemberRepo.getUserSpaceIds(user.id);
        return this.templateRepo.findTemplates(
          workspace.id,
          spaceIds,
          { limit: 50 } as any,
          { spaceId: args.spaceId },
        );
      }

      case 'get_template': {
        const template = await this.templateRepo.findById(
          args.templateId,
          workspace.id,
          { includeContent: true },
        );
        if (!template) {
          throw new NotFoundException('Template not found');
        }
        if (template.spaceId) {
          await this.findAccessibleSpace(template.spaceId, user, workspace);
        }
        return template;
      }

      case 'search_attachments': {
        const pattern = `%${String(args.query ?? '').trim().replace(/[\\%_]/g, '\\$&')}%`;
        return this.db
          .selectFrom('attachments')
          .select([
            'id',
            'fileName',
            'fileExt',
            'fileSize',
            'mimeType',
            'pageId',
            'spaceId',
            'createdAt',
          ])
          .where('workspaceId', '=', workspace.id)
          .where('deletedAt', 'is', null)
          .where(
            'spaceId',
            'in',
            this.spaceMemberRepo.getUserSpaceIdsQuery(user.id, {
              excludeArchived: true,
            }),
          )
          .$if(Boolean(args.spaceId), (qb) =>
            qb.where('spaceId', '=', args.spaceId),
          )
          .where('fileName', 'ilike', pattern)
          .orderBy('createdAt', 'desc')
          .limit(25)
          .execute();
      }

      // --- Page reading aids ---

      case 'search_in_page': {
        const page = await this.findAccessiblePage(
          args.pageId,
          user,
          workspace,
          true,
        );
        const markdown = this.pageMarkdown(page);
        const limit = Math.min(Number(args.limit ?? 20) || 20, 50);
        const matches = searchMarkdown(markdown, args.query, limit);
        return {
          pageId: page.id,
          title: page.title,
          query: String(args.query ?? ''),
          matches,
          total: matches.length,
        };
      }

      case 'read_page_sections': {
        const page = await this.findAccessiblePage(
          args.pageId,
          user,
          workspace,
          true,
        );
        const markdown = this.pageMarkdown(page);
        const sections = splitMarkdownSections(markdown);
        const wanted = Array.isArray(args.sections)
          ? args.sections.map((value: unknown) => String(value)).filter(Boolean)
          : [];

        if (!wanted.length) {
          return {
            pageId: page.id,
            title: page.title,
            outline: sections.map(({ heading, level, line }) => ({
              heading,
              level,
              line,
            })),
          };
        }

        const matched = sections.filter((section) =>
          wanted.some((want: string) =>
            section.heading.toLowerCase().includes(want.toLowerCase()),
          ),
        );
        if (!matched.length) {
          throw new NotFoundException(
            `No section matched: ${wanted.join(', ')}`,
          );
        }

        return { pageId: page.id, title: page.title, sections: matched };
      }

      case 'get_page_schema': {
        const schema: Record<string, unknown> = { ...PAGE_CONTENT_SCHEMA };
        if (args.pageId) {
          const page = await this.findAccessiblePage(
            args.pageId,
            user,
            workspace,
            true,
          );
          schema.page = {
            id: page.id,
            title: page.title,
            outline: splitMarkdownSections(this.pageMarkdown(page)).map(
              ({ heading, level, line }) => ({ heading, level, line }),
            ),
          };
        }
        return schema;
      }

      case 'edit_page': {
        const page = await this.findEditablePage(
          args.pageId,
          user,
          workspace,
          true,
        );
        const { markdown, applied } = applyPageEdits(
          this.pageMarkdown(page),
          (Array.isArray(args.edits) ? args.edits : []) as PageEdit[],
        );
        await this.pageService.update(
          page,
          {
            pageId: page.id,
            content: markdown,
            format: 'markdown',
            operation: 'replace',
          } as any,
          user,
          editSource,
        );
        return {
          pageId: page.id,
          applied,
          outline: splitMarkdownSections(markdown).map(
            ({ heading, level, line }) => ({ heading, level, line }),
          ),
        };
      }

      // --- Attachments ---

      case 'list_page_attachments': {
        const page = await this.findAccessiblePage(
          args.pageId,
          user,
          workspace,
          false,
        );
        const result = await this.attachmentRepo.findPageAttachments(page.id, {
          limit: Math.min(Number(args.limit ?? 50) || 50, 100),
        } as any);
        return {
          ...result,
          items: result.items.map((attachment) => ({
            ...attachment,
            url: this.fileUrl(workspace, attachment),
          })),
        };
      }

      case 'get_attachment': {
        const attachment = await this.findVisibleAttachment(
          args.attachmentId,
          user,
          workspace,
        );
        const shareable = isPublicSharingAllowed(workspace.settings, null);
        return {
          id: attachment.id,
          fileName: attachment.fileName,
          fileExt: attachment.fileExt,
          fileSize: attachment.fileSize,
          mimeType: attachment.mimeType,
          pageId: attachment.pageId,
          spaceId: attachment.spaceId,
          createdAt: attachment.createdAt,
          url: this.fileUrl(workspace, attachment),
          ...(shareable
            ? {
                publicUrl: `${this.domainService.getUrl(workspace.hostname)}/api/files/public/${attachment.id}/${encodeURIComponent(attachment.fileName)}`,
              }
            : {}),
        };
      }

      case 'upload_attachment': {
        const page = await this.findEditablePage(args.pageId, user, workspace);
        const fileName = sanitizeFileName(String(args.fileName ?? '').trim());
        if (!fileName) {
          throw new BadRequestException('fileName is required');
        }

        const buffer = Buffer.from(String(args.contentBase64 ?? ''), 'base64');
        if (!buffer.length) {
          throw new BadRequestException('contentBase64 is required');
        }

        const limit = bytes(this.environmentService.getFileUploadSizeLimit()) as
          | number
          | null;
        if (limit && buffer.length > limit) {
          throw new BadRequestException(
            `File too large. Exceeds the ${this.environmentService.getFileUploadSizeLimit()} limit`,
          );
        }

        const attachmentId = uuid7();
        const filePath = `${getAttachmentFolderPath(AttachmentType.File, workspace.id)}/${attachmentId}/${fileName}`;
        await this.storageService.upload(filePath, buffer);

        let attachment: any;
        try {
          attachment = await this.attachmentService.saveAttachment({
            attachmentId,
            preparedFile: {
              fileName,
              fileSize: buffer.length,
              fileExtension: path.extname(fileName).toLowerCase(),
              mimeType: args.mimeType
                ? String(args.mimeType)
                : getMimeType(fileName),
            },
            filePath,
            type: AttachmentType.File,
            userId: user.id,
            workspaceId: workspace.id,
            pageId: page.id,
            spaceId: page.spaceId,
          });
        } catch (err) {
          // never leave an orphaned object behind when the row cannot be saved
          await this.storageService.delete(filePath).catch(() => undefined);
          throw err;
        }

        return {
          ...attachment,
          url: this.fileUrl(workspace, attachment),
        };
      }

      // --- Labels ---

      case 'list_labels': {
        const pagination: any = {
          limit: Math.min(Number(args.limit ?? 100) || 100, 200),
        };
        if (args.query) pagination.query = String(args.query);
        if (args.cursor) pagination.cursor = String(args.cursor);

        return this.labelService.getLabels(
          workspace.id,
          user.id,
          LabelType.PAGE,
          pagination,
        );
      }

      case 'add_page_labels': {
        const page = await this.findEditablePage(args.pageId, user, workspace);
        const names = this.labelNames(args.names);
        if (!names.length) {
          throw new BadRequestException('names is required');
        }
        return this.labelService.addLabelsToPage(page, names);
      }

      case 'remove_page_labels': {
        const page = await this.findEditablePage(args.pageId, user, workspace);
        const names = this.labelNames(args.names);
        if (!names.length) {
          throw new BadRequestException('names is required');
        }

        const labels = await this.labelRepo.findByNamesAndWorkspace(
          names,
          workspace.id,
          LabelType.PAGE,
        );
        for (const label of labels) {
          await this.labelService.removeLabelFromPage(page, label.id);
        }

        const removed = new Set(labels.map((label) => label.name));
        return {
          pageId: page.id,
          removed: [...removed],
          missing: names.filter((name) => !removed.has(name)),
        };
      }

      // --- Bases ---

      case 'list_bases': {
        const spaceId = args.spaceId ? String(args.spaceId) : undefined;
        if (spaceId) {
          await this.findAccessibleSpace(spaceId, user, workspace);
        }

        const pattern = args.query
          ? `%${this.escapeLike(String(args.query))}%`
          : undefined;

        return this.db
          .selectFrom('pages')
          .select([
            'id',
            'slugId',
            'title',
            'icon',
            'spaceId',
            'createdAt',
            'updatedAt',
          ])
          .where('workspaceId', '=', workspace.id)
          .where('isBase', '=', true)
          .where('deletedAt', 'is', null)
          .where(this.pagePermissionRepo.canUserAccessPageExpression(user.id))
          .$if(Boolean(spaceId), (qb) =>
            qb.where('spaceId', '=', spaceId as string),
          )
          .$if(!spaceId, (qb) =>
            qb.where(
              'spaceId',
              'in',
              this.spaceMemberRepo.getUserSpaceIdsQuery(user.id, {
                excludeArchived: true,
              }),
            ),
          )
          .$if(Boolean(pattern), (qb) =>
            qb.where('title', 'ilike', pattern as string),
          )
          .orderBy('updatedAt', 'desc')
          .limit(Math.min(Number(args.limit ?? 50) || 50, 100))
          .execute();
      }

      case 'get_base':
        return this.baseService.getInfo(String(args.pageId), user);

      case 'list_base_rows': {
        const dto: any = { pageId: String(args.pageId) };
        if (args.cursor) dto.cursor = String(args.cursor);
        if (args.limit) dto.limit = Math.min(Number(args.limit), 500);
        if (args.filter && typeof args.filter === 'object') {
          dto.filter = args.filter;
        }
        if (Array.isArray(args.sorts)) dto.sorts = args.sorts;

        return this.baseRowService.list(dto, user);
      }

      case 'get_base_row':
        return this.baseRowService.info(
          { pageId: String(args.pageId), rowId: String(args.rowId) },
          user,
        );

      case 'create_base': {
        const dto: any = {};
        for (const key of [
          'name',
          'description',
          'icon',
          'spaceId',
          'pageId',
          'parentPageId',
          'template',
        ]) {
          if (args[key] !== undefined) dto[key] = args[key];
        }
        return this.baseService.create(dto, user, workspace);
      }

      case 'create_base_property': {
        const dto: any = {
          pageId: String(args.pageId),
          name: String(args.name ?? ''),
          type: args.type,
        };
        if (args.typeOptions !== undefined) dto.typeOptions = args.typeOptions;
        return this.basePropertyService.create(dto, user);
      }

      case 'update_base_property': {
        const dto: any = {
          pageId: String(args.pageId),
          propertyId: String(args.propertyId),
        };
        for (const key of ['name', 'type', 'typeOptions']) {
          if (args[key] !== undefined) dto[key] = args[key];
        }
        return this.basePropertyService.update(dto, user);
      }

      case 'create_base_rows': {
        const rows = Array.isArray(args.rows) ? args.rows : [];
        if (!rows.length) {
          throw new BadRequestException('rows is required');
        }
        if (rows.length > 25) {
          throw new BadRequestException('Add at most 25 rows per call');
        }

        const created = [];
        for (const row of rows) {
          created.push(
            await this.baseRowService.create(
              {
                pageId: String(args.pageId),
                cells: (row && typeof row === 'object' ? row : {}) as any,
              },
              user,
            ),
          );
        }
        return { pageId: args.pageId, created };
      }

      case 'update_base_rows': {
        const rows = Array.isArray(args.rows) ? args.rows : [];
        if (!rows.length) {
          throw new BadRequestException('rows is required');
        }
        if (rows.length > 25) {
          throw new BadRequestException('Update at most 25 rows per call');
        }

        const updated = [];
        for (const row of rows) {
          const { rowId, cells } = (row ?? {}) as any;
          if (!rowId) {
            throw new BadRequestException('Every row needs a rowId');
          }
          updated.push(
            await this.baseRowService.update(
              {
                pageId: String(args.pageId),
                rowId: String(rowId),
                cells: (cells && typeof cells === 'object' ? cells : {}) as any,
              },
              user,
            ),
          );
        }
        return { pageId: args.pageId, updated };
      }

      case 'create_base_view': {
        const dto: any = {
          pageId: String(args.pageId),
          name: String(args.name ?? ''),
        };
        if (args.type !== undefined) dto.type = args.type;
        if (args.config !== undefined) dto.config = args.config;
        return this.baseViewService.create(dto, user);
      }

      case 'update_base_view': {
        const dto: any = {
          pageId: String(args.pageId),
          viewId: String(args.viewId),
        };
        for (const key of ['name', 'type', 'config', 'position']) {
          if (args[key] !== undefined) dto[key] = args[key];
        }
        return this.baseViewService.update(dto, user);
      }

      default:
        throw new BadRequestException(`Unknown MCP tool: ${toolName}`);
    }
  }

  private rememberClient({
    authContext,
    user,
    workspace,
    hints,
  }: {
    authContext: any;
    user: User;
    workspace: Workspace;
    hints: Array<string | undefined | null>;
  }): McpClient | undefined {
    const client = resolveMcpClient(...hints);
    const key = mcpClientKey(authContext, workspace?.id, user?.id);
    if (key && client) this.mcpClients.remember(key, client);
    return client;
  }

  /**
   * Attribution recorded on page versions written through this endpoint. The
   * client is taken from the initialize handshake, falling back to the request
   * user agent so a cold instance still labels the edit correctly.
   */
  private editSourceFor(
    authContext: any,
    user: User,
    workspace: Workspace,
    userAgent?: string,
  ): PageEditSource {
    const key = mcpClientKey(authContext, workspace?.id, user?.id);
    const remembered = key ? this.mcpClients.recall(key) : undefined;
    if (remembered) return mcpEditSource(remembered);

    const detected = resolveMcpClient(
      userAgent,
      authContext?.oauth?.clientName,
      authContext?.apiKey?.name,
    );
    if (key && detected) this.mcpClients.remember(key, detected);
    return mcpEditSource(detected);
  }

  private pageMarkdown(page: any): string {
    if (page?.content) {
      return jsonToMarkdown(getProsemirrorContent(page.content));
    }
    return page?.textContent ?? '';
  }

  private fileUrl(
    workspace: Workspace,
    attachment: { id: string; fileName: string },
  ): string {
    return `${this.domainService.getUrl(workspace.hostname)}/api/files/${attachment.id}/${encodeURIComponent(attachment.fileName)}`;
  }

  private labelNames(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return [
      ...new Set(
        value
          .map((name) => normalizeLabelName(String(name ?? '')))
          .filter(Boolean),
      ),
    ];
  }

  private escapeLike(value: string): string {
    return value.replace(/[\\%_]/g, '\\$&');
  }

  private async findVisibleAttachment(
    attachmentId: string,
    user: User,
    workspace: Workspace,
  ) {
    const attachment = await this.attachmentRepo.findById(
      String(attachmentId),
    );
    if (
      !attachment ||
      attachment.deletedAt ||
      attachment.workspaceId !== workspace.id ||
      attachment.type !== AttachmentType.File ||
      (!attachment.pageId && !attachment.templateId)
    ) {
      throw new NotFoundException('File not found');
    }

    if (attachment.templateId) {
      const template = await this.templateRepo.findById(
        attachment.templateId,
        workspace.id,
      );
      if (!template) {
        throw new NotFoundException('File not found');
      }
      if (template.spaceId) {
        await this.findAccessibleSpace(template.spaceId, user, workspace);
      }
      return attachment;
    }

    const page = await this.pageRepo.findById(attachment.pageId);
    if (!page || page.deletedAt || page.workspaceId !== workspace.id) {
      throw new NotFoundException('File not found');
    }
    await this.pageAccessService.validateCanView(page, user);
    return attachment;
  }

  private async findAccessibleSpace(
    spaceIdOrSlug: string,
    user: User,
    workspace: Workspace,
  ) {
    const space = await this.spaceRepo.findById(spaceIdOrSlug, workspace.id);
    if (!space || space.workspaceId !== workspace.id) {
      throw new NotFoundException('Space not found');
    }
    const ability = await this.spaceAbility.createForUser(user, space.id);
    if (ability.cannot(SpaceCaslAction.Read, SpaceCaslSubject.Page)) {
      throw new ForbiddenException();
    }
    return space;
  }

  private async findAccessiblePage(
    pageId: string,
    user: User,
    workspace: Workspace,
    includeContent: boolean,
  ) {
    const page = await this.pageRepo.findById(pageId, { includeContent });
    if (!page || page.deletedAt || page.workspaceId !== workspace.id) {
      throw new NotFoundException('Page not found');
    }
    await this.pageAccessService.validateCanView(page, user);
    return page;
  }

  private async findEditablePage(
    pageId: string,
    user: User,
    workspace: Workspace,
    includeContent = false,
  ) {
    const page = await this.pageRepo.findById(pageId, { includeContent });
    if (!page || page.deletedAt || page.workspaceId !== workspace.id) {
      throw new NotFoundException('Page not found');
    }
    await this.pageAccessService.validateCanEdit(page, user);
    return page;
  }
}
