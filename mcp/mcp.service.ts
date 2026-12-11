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

const PROTOCOL_VERSION = '2025-03-26';

const WRITE_TOOLS = new Set([
  'create_page',
  'update_page',
  'duplicate_page',
  'copy_page_to_space',
  'move_page',
  'move_page_to_space',
  'create_space',
  'update_space',
  'create_comment',
  'update_comment',
]);

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'search_pages',
    description: 'Search pages in the Docmost workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        spaceId: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_page',
    description: 'Get a page by ID or slugId with Markdown content.',
    inputSchema: {
      type: 'object',
      properties: { pageId: { type: 'string' } },
      required: ['pageId'],
    },
  },
  {
    name: 'create_page',
    description: 'Create a new page in a space.',
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string' },
        parentPageId: { type: 'string' },
      },
      required: ['spaceId', 'title'],
    },
  },
  {
    name: 'update_page',
    description: 'Update an existing page title and/or Markdown content.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string' },
        operation: { type: 'string', enum: ['replace', 'append', 'prepend'] },
      },
      required: ['pageId'],
    },
  },
  {
    name: 'list_pages',
    description: 'List root or all pages in a space.',
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['spaceId'],
    },
  },
  {
    name: 'list_child_pages',
    description: 'List direct child pages of a parent page.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
      },
      required: ['pageId'],
    },
  },
  {
    name: 'duplicate_page',
    description: 'Duplicate a page within its current space.',
    inputSchema: {
      type: 'object',
      properties: { pageId: { type: 'string' } },
      required: ['pageId'],
    },
  },
  {
    name: 'copy_page_to_space',
    description: 'Copy a page to another space.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
        spaceId: { type: 'string' },
      },
      required: ['pageId', 'spaceId'],
    },
  },
  {
    name: 'move_page',
    description: 'Move/reorder a page within the same space.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
        parentPageId: { type: 'string' },
        position: { type: 'string' },
      },
      required: ['pageId', 'position'],
    },
  },
  {
    name: 'move_page_to_space',
    description: 'Move a page to another space.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
        spaceId: { type: 'string' },
      },
      required: ['pageId', 'spaceId'],
    },
  },
  {
    name: 'get_space',
    description: 'Get space details by ID or slug.',
    inputSchema: {
      type: 'object',
      properties: { spaceId: { type: 'string' } },
      required: ['spaceId'],
    },
  },
  {
    name: 'list_spaces',
    description: 'List spaces accessible to the current user.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_space',
    description: 'Create a new workspace space.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        slug: { type: 'string' },
        description: { type: 'string' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_space',
    description: 'Update space name, slug, or description.',
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string' },
        name: { type: 'string' },
        slug: { type: 'string' },
        description: { type: 'string' },
      },
      required: ['spaceId'],
    },
  },
  {
    name: 'get_comments',
    description: 'Get comments for a page.',
    inputSchema: {
      type: 'object',
      properties: { pageId: { type: 'string' } },
      required: ['pageId'],
    },
  },
  {
    name: 'create_comment',
    description: 'Add a comment to a page.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
        content: { type: 'string' },
        parentCommentId: { type: 'string' },
      },
      required: ['pageId', 'content'],
    },
  },
  {
    name: 'update_comment',
    description: 'Update an existing comment.',
    inputSchema: {
      type: 'object',
      properties: {
        commentId: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['commentId', 'content'],
    },
  },
  {
    name: 'list_templates',
    description: 'List accessible templates in the workspace.',
    inputSchema: {
      type: 'object',
      properties: { spaceId: { type: 'string' } },
    },
  },
  {
    name: 'get_template',
    description: 'Get template details and content by ID.',
    inputSchema: {
      type: 'object',
      properties: { templateId: { type: 'string' } },
      required: ['templateId'],
    },
  },
  {
    name: 'search_attachments',
    description: 'Search accessible attachments by filename.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        spaceId: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'list_workspace_members',
    description: 'List active workspace members.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number' } },
    },
  },
  {
    name: 'get_current_user',
    description: 'Get the authenticated user profile and workspace info.',
    inputSchema: { type: 'object', properties: {} },
  },
];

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
  ) {}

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
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: 'docmost-mcp', version: '1.0.0' },
            },
          };
        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };
        case 'tools/list':
          return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
        case 'tools/call': {
          const toolName = rpc.params?.name;
          const args = rpc.params?.arguments ?? {};
          const output = await this.executeTool(
            toolName,
            args,
            authContext,
            user,
            workspace,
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
        return this.pageService.create(user.id, workspace.id, {
          spaceId: args.spaceId,
          title: args.title,
          parentPageId: args.parentPageId,
          ...(args.content
            ? { content: args.content, format: 'markdown' }
            : {}),
        } as any);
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
        return this.pageService.duplicatePage(page, undefined, user);
      }

      case 'copy_page_to_space': {
        const page = await this.findAccessiblePage(args.pageId, user, workspace, false);
        const ability = await this.spaceAbility.createForUser(user, args.spaceId);
        if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
          throw new ForbiddenException();
        }
        return this.pageService.duplicatePage(page, args.spaceId, user);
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

      default:
        throw new BadRequestException(`Unknown MCP tool: ${toolName}`);
    }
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
  ) {
    const page = await this.pageRepo.findById(pageId);
    if (!page || page.deletedAt || page.workspaceId !== workspace.id) {
      throw new NotFoundException('Page not found');
    }
    await this.pageAccessService.validateCanEdit(page, user);
    return page;
  }
}
