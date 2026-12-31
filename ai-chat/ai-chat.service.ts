import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { FastifyReply } from 'fastify';
import { v7 as uuid7 } from 'uuid';
import * as bytes from 'bytes';
import { stepCountIs, streamText, tool, type ModelMessage } from 'ai';
import { z } from 'zod';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { executeWithCursorPagination } from '@docmost/db/pagination/cursor-pagination';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { AttachmentRepo } from '@docmost/db/repos/attachment/attachment.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import { PageService } from '../../core/page/services/page.service';
import { SearchService } from '../../core/search/search.service';
import SpaceAbilityFactory from '../../core/casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../core/casl/interfaces/space-ability.type';
import { prepareFile } from '../../core/attachment/attachment.utils';
import { AttachmentType } from '../../core/attachment/attachment.constants';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { StorageService } from '../../integrations/storage/storage.service';
import { getProsemirrorContent } from '../../common/helpers/prosemirror/utils';
import { jsonToMarkdown, jsonToText } from '../../collaboration/collaboration.util';
import { toJsonb } from '../base/base.types';
import * as mammoth from 'mammoth';
import { extractText, processPdf } from '@docmost/pdf-inspector';
import { AiProviderService } from '../ai/services/ai-provider.service';
import {
  AiChatIdDto,
  ListAiChatsDto,
  SearchAiChatsDto,
  SendAiChatMessageDto,
  UpdateAiChatDto,
} from './dto/ai-chat.dto';

const ALLOWED_CHAT_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.txt',
  '.csv',
  '.md',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
]);

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json']);
const MAX_ATTACHMENT_TEXT_LENGTH = 50000;

function serializeChat(chat: any) {
  return {
    id: chat.id,
    workspaceId: chat.workspaceId,
    creatorId: chat.creatorId,
    title: chat.title,
    createdAt: new Date(chat.createdAt).toISOString(),
    updatedAt: new Date(chat.updatedAt).toISOString(),
  };
}

function serializeMessage(msg: any) {
  return {
    id: msg.id,
    chatId: msg.chatId,
    role: msg.role,
    content: msg.content,
    toolCalls: msg.toolCalls ?? null,
    metadata: msg.metadata ?? null,
    createdAt: new Date(msg.createdAt).toISOString(),
  };
}

@Injectable()
export class AiChatService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageRepo: PageRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly attachmentRepo: AttachmentRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly pageService: PageService,
    private readonly searchService: SearchService,
    private readonly spaceAbility: SpaceAbilityFactory,
    private readonly environmentService: EnvironmentService,
    private readonly storageService: StorageService,
    private readonly aiProvider: AiProviderService,
  ) {}

  async createChat(user: User, workspace: Workspace) {
    this.assertAiChatEnabled(workspace);

    const chat = await this.db
      .insertInto('aiChats')
      .values({
        workspaceId: workspace.id,
        creatorId: user.id,
        title: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    return serializeChat(chat);
  }

  async listChats(dto: ListAiChatsDto, user: User, workspace: Workspace) {
    const query = this.db
      .selectFrom('aiChats')
      .selectAll()
      .where('workspaceId', '=', workspace.id)
      .where('creatorId', '=', user.id)
      .where('deletedAt', 'is', null);

    const result = await executeWithCursorPagination(query, {
      perPage: dto.limit ?? 30,
      cursor: dto.cursor,
      beforeCursor: dto.beforeCursor,
      fields: [
        { expression: 'updatedAt', direction: 'desc' },
        { expression: 'id', direction: 'desc' },
      ],
      parseCursor: (c) => ({
        updatedAt: new Date(c.updatedAt),
        id: c.id,
      }),
    });

    return {
      ...result,
      items: result.items.map(serializeChat),
    };
  }

  async getChatInfo(dto: AiChatIdDto, user: User, workspace: Workspace) {
    const chat = await this.findOwnedChatOrThrow(
      dto.chatId,
      user.id,
      workspace.id,
    );

    const messages = await this.db
      .selectFrom('aiChatMessages')
      .selectAll()
      .where('chatId', '=', chat.id)
      .where('deletedAt', 'is', null)
      .orderBy('createdAt', 'asc')
      .execute();

    return {
      chat: serializeChat(chat),
      messages: messages.map(serializeMessage),
    };
  }

  async updateChatTitle(dto: UpdateAiChatDto, user: User, workspace: Workspace) {
    const chat = await this.findOwnedChatOrThrow(
      dto.chatId,
      user.id,
      workspace.id,
    );

    await this.db
      .updateTable('aiChats')
      .set({
        title: dto.title.trim(),
        updatedAt: new Date(),
      })
      .where('id', '=', chat.id)
      .execute();
  }

  async deleteChat(dto: AiChatIdDto, user: User, workspace: Workspace) {
    const chat = await this.findOwnedChatOrThrow(
      dto.chatId,
      user.id,
      workspace.id,
    );

    await this.db
      .updateTable('aiChats')
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where('id', '=', chat.id)
      .execute();
  }

  async searchChats(dto: SearchAiChatsDto, user: User, workspace: Workspace) {
    const pattern = `%${dto.query.trim().replace(/[\\%_]/g, '\\$&')}%`;

    const chats = await this.db
      .selectFrom('aiChats')
      .selectAll()
      .where('workspaceId', '=', workspace.id)
      .where('creatorId', '=', user.id)
      .where('deletedAt', 'is', null)
      .where((eb) =>
        eb.or([
          eb('title', 'ilike', pattern),
          eb.exists(
            eb
              .selectFrom('aiChatMessages')
              .select('aiChatMessages.id')
              .whereRef('aiChatMessages.chatId', '=', 'aiChats.id')
              .where('aiChatMessages.deletedAt', 'is', null)
              .where('aiChatMessages.content', 'ilike', pattern),
          ),
        ]),
      )
      .orderBy('updatedAt', 'desc')
      .limit(25)
      .execute();

    return chats.map(serializeChat);
  }

  async uploadChatFile(req: any, user: User, workspace: Workspace) {
    this.assertAiChatEnabled(workspace);

    const maxFileSize = bytes(this.environmentService.getFileUploadSizeLimit());
    let file: any = null;
    try {
      file = await req.file({
        limits: { fileSize: maxFileSize, fields: 4, files: 1 },
      });
    } catch (err: any) {
      if (err?.statusCode === 413) {
        throw new PayloadTooLargeException(
          `File too large. Exceeds the ${this.environmentService.getFileUploadSizeLimit()} limit`,
        );
      }
    }

    if (!file) {
      throw new BadRequestException('Failed to upload file');
    }

    const chatId = file.fields?.chatId?.value || undefined;
    if (chatId) {
      await this.findOwnedChatOrThrow(chatId, user.id, workspace.id);
    }

    const prepared = await prepareFile(Promise.resolve(file));
    if (!ALLOWED_CHAT_EXTENSIONS.has(prepared.fileExtension)) {
      throw new BadRequestException(
        `Unsupported file type: ${prepared.fileExtension || 'unknown'}`,
      );
    }

    const attachmentId = uuid7();
    const filePath = `${workspace.id}/ai-chat/${attachmentId}/${prepared.fileName}`;
    await this.storageService.upload(filePath, prepared.buffer!);

    const textContent = await this.extractAttachmentText(
      prepared.buffer!,
      prepared.fileExtension,
    );

    const inserted = await this.attachmentRepo.insertAttachment({
      id: attachmentId,
      type: AttachmentType.File,
      fileName: prepared.fileName,
      filePath,
      fileSize: prepared.fileSize,
      fileExt: prepared.fileExtension,
      mimeType: prepared.mimeType,
      creatorId: user.id,
      workspaceId: workspace.id,
      aiChatId: chatId ?? null,
      textContent,
    });

    return {
      id: inserted.id,
      fileName: inserted.fileName,
      fileExt: inserted.fileExt,
      fileSize: Number(inserted.fileSize ?? prepared.fileSize),
      mimeType: inserted.mimeType ?? prepared.mimeType,
    };
  }

  /**
   * Files the model can read are attached to the prompt as text, so PDF and
   * Word attachments are converted instead of being sent as opaque binaries.
   */
  private async extractAttachmentText(
    buffer: Buffer,
    fileExt: string,
  ): Promise<string | null> {
    const ext = (fileExt || '').toLowerCase();
    let raw = '';

    try {
      if (TEXT_EXTENSIONS.has(ext)) {
        raw = buffer.toString('utf8');
      } else if (ext === '.pdf') {
        raw = extractText(buffer) ?? '';
        if (!raw.trim()) {
          raw = processPdf(buffer).markdown ?? '';
        }
      } else if (ext === '.docx') {
        const result = await mammoth.extractRawText({ buffer });
        raw = result.value ?? '';
      }
    } catch {
      return null;
    }

    const clean = raw.replace(/\0/g, '').trim();
    return clean ? clean.slice(0, MAX_ATTACHMENT_TEXT_LENGTH) : null;
  }

  async sendMessage(
    dto: SendAiChatMessageDto,
    user: User,
    workspace: Workspace,
    reply: FastifyReply,
  ): Promise<void> {
    this.assertAiChatEnabled(workspace);

    const content = dto.content?.trim() ?? '';
    const attachmentIds = dto.attachmentIds ?? [];
    if (!content && attachmentIds.length === 0) {
      throw new BadRequestException('Message content or attachment is required');
    }

    let chat = dto.chatId
      ? await this.findOwnedChatOrThrow(dto.chatId, user.id, workspace.id)
      : null;
    let isNewChat = false;

    if (!chat) {
      const autoTitle = (content || 'New chat').slice(0, 80);
      chat = await this.db
        .insertInto('aiChats')
        .values({
          workspaceId: workspace.id,
          creatorId: user.id,
          title: autoTitle,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      isNewChat = true;
    }

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const writeEvent = (event: Record<string, unknown>) => {
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      if (isNewChat) {
        writeEvent({ type: 'chat_created', chatId: chat.id });
      }

      const [mentionedContext, attachments] = await Promise.all([
        this.loadPageContexts(
          [
            ...(dto.mentionedPageIds ?? []),
            ...(dto.contextPageId ? [dto.contextPageId] : []),
          ],
          user,
          workspace,
        ),
        this.loadAndAttachFiles(attachmentIds, chat.id, user.id, workspace.id),
      ]);

      const priorRows = await this.db
        .selectFrom('aiChatMessages')
        .select(['role', 'content'])
        .where('chatId', '=', chat.id)
        .where('deletedAt', 'is', null)
        .orderBy('createdAt', 'desc')
        .limit(20)
        .execute();

      const metadata: Record<string, unknown> = {};
      if (dto.mentionedPageIds?.length) {
        metadata.mentionedPageIds = dto.mentionedPageIds;
      }
      if (attachments.length) {
        metadata.attachments = attachments.map((a) => ({
          id: a.id,
          fileName: a.fileName,
          fileExt: a.fileExt,
        }));
      }

      await this.db
        .insertInto('aiChatMessages')
        .values({
          chatId: chat.id,
          workspaceId: workspace.id,
          userId: user.id,
          role: 'user',
          content: content || null,
          metadata: Object.keys(metadata).length ? toJsonb(metadata) : null,
        })
        .execute();

      const aiSettings = (workspace.settings as any)?.ai ?? {};
      const readOnly = aiSettings.chatReadOnly === true;
      const workspaceOnly = aiSettings.chatWorkspaceKnowledgeOnly === true;

      const historyMessages: ModelMessage[] = priorRows
        .reverse()
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .filter((m) => Boolean(m.content))
        .map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content!,
        }));

      const contextSections: string[] = [];
      for (const pageCtx of mentionedContext) {
        contextSections.push(
          `### Referenced Page: ${pageCtx.title} (id: ${pageCtx.id})\n${pageCtx.markdown}`,
        );
      }
      for (const att of attachments) {
        if (att.textContent) {
          contextSections.push(
            `### Attached File: ${att.fileName}\n${att.textContent}`,
          );
        }
      }

      const systemParts = [
        'You are Docmost AI, a helpful assistant for this workspace.',
        workspaceOnly
          ? 'STRICT RULE: Answer ONLY using information from workspace pages and uploaded attachments obtained from context or workspace tools. Do not use outside/general knowledge. If the workspace does not contain the answer, say so clearly.'
          : 'Use workspace tools whenever the user asks about workspace pages or spaces.',
        readOnly
          ? 'Read-only mode is active: you can read and search workspace content, but cannot create or edit pages.'
          : 'You may search, read, create, and update pages when explicitly asked by the user.',
      ];

      if (contextSections.length > 0) {
        systemParts.push(
          `Relevant context attached to this message:\n\n${contextSections.join('\n\n')}`,
        );
      }

      const userTurnContent =
        content ||
        `Please analyze the attached file(s): ${attachments.map((a) => a.fileName).join(', ')}`;

      const model = this.aiProvider.getChatModel();
      const abortController = new AbortController();
      reply.raw.on('close', () => abortController.abort());

      const tools = this.buildChatTools(user, workspace, readOnly);
      const result = streamText({
        model,
        system: systemParts.join('\n\n'),
        messages: [
          ...historyMessages,
          { role: 'user', content: userTurnContent },
        ],
        tools,
        stopWhen: stepCountIs(5),
        abortSignal: abortController.signal,
      });

      let fullReply = '';
      const toolCalls: Array<{
        id: string;
        name: string;
        args: Record<string, unknown>;
        result?: unknown;
      }> = [];

      for await (const part of result.fullStream) {
        if (part.type === 'text-delta') {
          fullReply += part.text;
          writeEvent({ type: 'content', text: part.text });
        } else if (part.type === 'tool-call') {
          const tc = {
            id: part.toolCallId,
            name: part.toolName,
            args: ((part as any).input ?? {}) as Record<string, unknown>,
          };
          toolCalls.push(tc);
          writeEvent({ type: 'tool_call', ...tc });
        } else if (part.type === 'tool-result') {
          const target = toolCalls.find((tc) => tc.id === part.toolCallId);
          if (target) {
            target.result = (part as any).output;
          }
          writeEvent({
            type: 'tool_result',
            id: part.toolCallId,
            result: (part as any).output,
          });
        }
      }

      const usageRaw = await result.totalUsage;
      const usage = usageRaw
        ? {
            promptTokens: usageRaw.inputTokens ?? 0,
            completionTokens: usageRaw.outputTokens ?? 0,
            totalTokens:
              (usageRaw.inputTokens ?? 0) + (usageRaw.outputTokens ?? 0),
          }
        : undefined;

      const savedAssistant = await this.db
        .insertInto('aiChatMessages')
        .values({
          chatId: chat.id,
          workspaceId: workspace.id,
          role: 'assistant',
          content: fullReply || null,
          toolCalls: toolCalls.length ? toJsonb(toolCalls) : null,
          metadata: usage ? toJsonb({ tokenUsage: usage }) : null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      await this.db
        .updateTable('aiChats')
        .set({ updatedAt: new Date() })
        .where('id', '=', chat.id)
        .execute();

      writeEvent({
        type: 'done',
        messageId: savedAssistant.id,
        ...(usage ? { usage } : {}),
      });
      reply.raw.write('data: [DONE]\n\n');
    } catch (err) {
      if ((err as any)?.name !== 'AbortError') {
        const message =
          err instanceof Error ? err.message : 'Failed to generate AI response';
        writeEvent({ type: 'error', message });
      }
    } finally {
      reply.raw.end();
    }
  }

  private assertAiChatEnabled(workspace: Workspace) {
    if ((workspace.settings as any)?.ai?.chat !== true) {
      throw new ForbiddenException(
        'AI Chat is disabled in workspace AI settings',
      );
    }
  }

  private async findOwnedChatOrThrow(
    chatId: string,
    userId: string,
    workspaceId: string,
  ) {
    const chat = await this.db
      .selectFrom('aiChats')
      .selectAll()
      .where('id', '=', chatId)
      .where('workspaceId', '=', workspaceId)
      .where('creatorId', '=', userId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();

    if (!chat) {
      throw new NotFoundException('Chat not found');
    }
    return chat;
  }

  private async loadPageContexts(
    pageIds: string[],
    user: User,
    workspace: Workspace,
  ): Promise<Array<{ id: string; title: string; markdown: string }>> {
    const unique = Array.from(new Set(pageIds));
    const contexts: Array<{ id: string; title: string; markdown: string }> =
      [];

    for (const pageId of unique) {
      const page = await this.pageRepo.findById(pageId, {
        includeContent: true,
      });
      if (!page || page.deletedAt || page.workspaceId !== workspace.id) {
        continue;
      }
      try {
        await this.pageAccessService.validateCanView(page, user);
      } catch {
        continue;
      }
      const markdown = page.content
        ? jsonToMarkdown(getProsemirrorContent(page.content))
        : page.textContent || '';
      contexts.push({
        id: page.id,
        title: page.title || 'Untitled',
        markdown: markdown.slice(0, 12000),
      });
    }

    return contexts;
  }

  private async loadAndAttachFiles(
    attachmentIds: string[],
    chatId: string,
    userId: string,
    workspaceId: string,
  ) {
    if (attachmentIds.length === 0) return [];
    const rows = await this.db
      .selectFrom('attachments')
      .select(['id', 'fileName', 'fileExt', 'textContent', 'aiChatId'])
      .where('id', 'in', attachmentIds)
      .where('workspaceId', '=', workspaceId)
      .where('creatorId', '=', userId)
      .where('deletedAt', 'is', null)
      .execute();

    const unlinkedIds = rows
      .filter((r) => r.aiChatId === null)
      .map((r) => r.id);
    if (unlinkedIds.length > 0) {
      await this.db
        .updateTable('attachments')
        .set({ aiChatId: chatId })
        .where('id', 'in', unlinkedIds)
        .execute();
    }

    return rows;
  }

  private buildChatTools(user: User, workspace: Workspace, readOnly: boolean) {
    const readTools = {
      search_pages: tool({
        description: 'Search pages across accessible workspace spaces.',
        inputSchema: z.object({
          query: z.string().min(1),
          spaceId: z.string().uuid().optional(),
        }),
        execute: async ({ query, spaceId }) => {
          const result = await this.searchService.searchPage(
            { query, spaceId, limit: 10 } as any,
            { userId: user.id, workspaceId: workspace.id },
          );
          return result.items.map((item) => ({
            id: item.id,
            slugId: (item as any).slugId,
            title: item.title,
          }));
        },
      }),
      list_spaces: tool({
        description: 'List spaces accessible to the current user.',
        inputSchema: z.object({}),
        execute: async () => {
          return this.db
            .selectFrom('spaces')
            .select(['id', 'name', 'slug', 'description'])
            .where('workspaceId', '=', workspace.id)
            .where(
              'id',
              'in',
              this.spaceMemberRepo.getUserSpaceIdsQuery(user.id, {
                excludeArchived: true,
              }),
            )
            .orderBy('name', 'asc')
            .limit(50)
            .execute();
        },
      }),
      list_pages: tool({
        description: 'List pages inside a space.',
        inputSchema: z.object({
          spaceId: z.string().uuid(),
        }),
        execute: async ({ spaceId }) => {
          const ability = await this.spaceAbility.createForUser(user, spaceId);
          if (ability.cannot(SpaceCaslAction.Read, SpaceCaslSubject.Page)) {
            throw new ForbiddenException();
          }
          return this.db
            .selectFrom('pages')
            .select(['id', 'slugId', 'title', 'parentPageId', 'updatedAt'])
            .where('workspaceId', '=', workspace.id)
            .where('spaceId', '=', spaceId)
            .where('deletedAt', 'is', null)
            .orderBy('updatedAt', 'desc')
            .limit(50)
            .execute();
        },
      }),
      get_page: tool({
        description: 'Get full page title and Markdown content by ID or slugId.',
        inputSchema: z.object({
          pageId: z.string().min(1),
        }),
        execute: async ({ pageId }) => {
          const page = await this.pageRepo.findById(pageId, {
            includeContent: true,
          });
          if (!page || page.deletedAt || page.workspaceId !== workspace.id) {
            throw new NotFoundException('Page not found');
          }
          await this.pageAccessService.validateCanView(page, user);
          return {
            id: page.id,
            slugId: page.slugId,
            title: page.title,
            spaceId: page.spaceId,
            content: page.content
              ? jsonToMarkdown(getProsemirrorContent(page.content))
              : page.textContent || '',
          };
        },
      }),
    };

    if (readOnly) {
      return readTools;
    }

    return {
      ...readTools,
      create_page: tool({
        description: 'Create a new page in a workspace space.',
        inputSchema: z.object({
          spaceId: z.string().uuid(),
          title: z.string().min(1).max(255),
          content: z.string().optional(),
          parentPageId: z.string().uuid().optional(),
        }),
        execute: async ({ spaceId, title, content, parentPageId }) => {
          const ability = await this.spaceAbility.createForUser(user, spaceId);
          if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
            throw new ForbiddenException();
          }
          const created = await this.pageService.create(
            user.id,
            workspace.id,
            {
              spaceId,
              title,
              parentPageId,
              ...(content
                ? { content, format: 'markdown' }
                : {}),
            } as any,
            // page history shows these versions as written by Docmost AI
            { editSource: { source: 'docmost_ai' } },
          );
          return {
            id: created.id,
            slugId: created.slugId,
            title: created.title,
            spaceId: created.spaceId,
          };
        },
      }),
      update_page: tool({
        description:
          'Update an existing page title and/or Markdown content.',
        inputSchema: z.object({
          pageId: z.string().min(1),
          title: z.string().optional(),
          content: z.string().optional(),
          operation: z.enum(['replace', 'append', 'prepend']).optional(),
        }),
        execute: async ({ pageId, title, content, operation }) => {
          const page = await this.pageRepo.findById(pageId);
          if (!page || page.deletedAt || page.workspaceId !== workspace.id) {
            throw new NotFoundException('Page not found');
          }
          await this.pageAccessService.validateCanEdit(page, user);
          const updated = await this.pageService.update(
            page,
            {
              pageId: page.id,
              title,
              ...(content
                ? {
                    content,
                    format: 'markdown',
                    operation: operation ?? 'replace',
                  }
                : {}),
            } as any,
            user,
            { source: 'docmost_ai' },
          );
          return {
            id: updated.id,
            slugId: updated.slugId,
            title: updated.title,
          };
        },
      }),
    };
  }
}
