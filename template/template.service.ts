import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { templateVariableNameKey } from '@docmost/editor-ext';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { SpaceMemberRepo } from '@docmost/db/repos/space/space-member.repo';
import { TemplateRepo } from '@docmost/db/repos/template/template.repo';
import { Template, User, Workspace } from '@docmost/db/types/entity.types';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import { PageService } from '../../core/page/services/page.service';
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
import { toJsonb } from '../base/base.types';
import {
  ApplyTemplateDto,
  CreateTemplateDto,
  ListTemplatesDto,
  UpdateTemplateDto,
  UseTemplateDto,
} from './dto/template.dto';

const DEFAULT_TEMPLATE_DOC = {
  type: 'doc',
  content: [{ type: 'paragraph' }],
};

function resolveTemplateContentNode(
  node: any,
  valuesByKey: Map<string, string>,
): any {
  if (!node || typeof node !== 'object') return node;

  if (node.type === 'templateVariable') {
    const rawName = String(node.attrs?.name ?? '');
    const val = valuesByKey.get(templateVariableNameKey(rawName)) ?? '';
    if (!val) {
      return null;
    }
    return {
      type: 'text',
      text: val,
      ...(Array.isArray(node.marks) && node.marks.length
        ? { marks: node.marks }
        : {}),
    };
  }

  if (Array.isArray(node.content)) {
    const nextContent = node.content
      .map((child: any) => resolveTemplateContentNode(child, valuesByKey))
      .filter((child: any) => child !== null);
    return {
      ...node,
      content: nextContent,
    };
  }

  return node;
}

function resolveTemplateContent(
  rawContent: unknown,
  variableValues?: Record<string, string>,
): Record<string, any> {
  let content = rawContent;
  if (typeof content === 'string') {
    try {
      content = JSON.parse(content);
    } catch {
      content = DEFAULT_TEMPLATE_DOC;
    }
  }
  const base =
    content && typeof content === 'object'
      ? (content as Record<string, any>)
      : DEFAULT_TEMPLATE_DOC;

  if (!variableValues || Object.keys(variableValues).length === 0) {
    return base;
  }

  const valuesByKey = new Map<string, string>();
  for (const [key, val] of Object.entries(variableValues)) {
    valuesByKey.set(templateVariableNameKey(key), String(val ?? ''));
  }

  return resolveTemplateContentNode(base, valuesByKey) ?? DEFAULT_TEMPLATE_DOC;
}

@Injectable()
export class TemplateService {
  constructor(
    private readonly templateRepo: TemplateRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly spaceMemberRepo: SpaceMemberRepo,
    private readonly pageRepo: PageRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly pageService: PageService,
    private readonly spaceAbility: SpaceAbilityFactory,
    private readonly workspaceAbility: WorkspaceAbilityFactory,
  ) {}

  async list(dto: ListTemplatesDto, user: User, workspace: Workspace) {
    const accessibleSpaceIds = await this.spaceMemberRepo.getUserSpaceIds(
      user.id,
    );

    const spaceFilter =
      dto.spaceId !== undefined
        ? dto.spaceId
        : undefined;

    const result = await this.templateRepo.findTemplates(
      workspace.id,
      accessibleSpaceIds,
      {
        limit: dto.limit ?? 50,
        cursor: dto.cursor,
        beforeCursor: dto.beforeCursor,
        query: dto.query,
      } as any,
      spaceFilter !== undefined ? { spaceId: spaceFilter } : undefined,
    );

    const isWorkspaceAdmin = this.isWorkspaceAdmin(user, workspace);
    const allowMembers = this.isMemberTemplatesAllowed(workspace);
    const spaceAdminCache = new Map<string, boolean>();

    const items = await Promise.all(
      result.items.map(async (template) => ({
        ...template,
        permissions: {
          canEdit: await this.canEditTemplate(
            template,
            user,
            isWorkspaceAdmin,
            allowMembers,
            spaceAdminCache,
          ),
        },
      })),
    );

    return {
      ...result,
      items,
    };
  }

  async getById(templateId: string, user: User, workspace: Workspace) {
    const template = await this.templateRepo.findById(
      templateId,
      workspace.id,
      { includeContent: true },
    );

    if (!template) {
      throw new NotFoundException('Template not found');
    }

    if (template.spaceId) {
      const ability = await this.spaceAbility.createForUser(
        user,
        template.spaceId,
      );
      if (ability.cannot(SpaceCaslAction.Read, SpaceCaslSubject.Page)) {
        throw new ForbiddenException();
      }
    }

    const canEdit = await this.canEditTemplate(
      template,
      user,
      this.isWorkspaceAdmin(user, workspace),
      this.isMemberTemplatesAllowed(workspace),
      new Map(),
    );

    return {
      ...template,
      permissions: { canEdit },
    };
  }

  async create(dto: CreateTemplateDto, user: User, workspace: Workspace) {
    const isWorkspaceAdmin = this.isWorkspaceAdmin(user, workspace);
    const allowMembers = this.isMemberTemplatesAllowed(workspace);

    if (!dto.spaceId) {
      if (!isWorkspaceAdmin) {
        throw new ForbiddenException(
          'Only workspace admins can create global templates',
        );
      }
    } else {
      const space = await this.spaceRepo.findById(dto.spaceId, workspace.id);
      if (!space || space.workspaceId !== workspace.id) {
        throw new NotFoundException('Space not found');
      }
      const ability = await this.spaceAbility.createForUser(user, space.id);
      const isSpaceAdmin = ability.can(
        SpaceCaslAction.Manage,
        SpaceCaslSubject.Settings,
      );
      if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
        throw new ForbiddenException();
      }
      if (!isWorkspaceAdmin && !isSpaceAdmin && !allowMembers) {
        throw new ForbiddenException(
          'Members are not allowed to create templates',
        );
      }
    }

    const content = dto.content ?? DEFAULT_TEMPLATE_DOC;
    const inserted = await this.templateRepo.insertTemplate({
      title: dto.title.trim(),
      description: dto.description ?? null,
      icon: dto.icon ?? null,
      content: toJsonb(content) as any,
      spaceId: dto.spaceId ?? null,
      workspaceId: workspace.id,
      creatorId: user.id,
      lastUpdatedById: user.id,
    });

    return this.getById(inserted.id, user, workspace);
  }

  async update(dto: UpdateTemplateDto, user: User, workspace: Workspace) {
    const existing = await this.templateRepo.findById(
      dto.templateId,
      workspace.id,
      { includeContent: true },
    );
    if (!existing) {
      throw new NotFoundException('Template not found');
    }

    const isWorkspaceAdmin = this.isWorkspaceAdmin(user, workspace);
    const allowMembers = this.isMemberTemplatesAllowed(workspace);
    const canEdit = await this.canEditTemplate(
      existing,
      user,
      isWorkspaceAdmin,
      allowMembers,
      new Map(),
    );

    if (!canEdit) {
      throw new ForbiddenException();
    }

    if (dto.spaceId === null && !isWorkspaceAdmin) {
      throw new ForbiddenException(
        'Only workspace admins can move a template to global scope',
      );
    }

    if (dto.spaceId && dto.spaceId !== existing.spaceId) {
      const space = await this.spaceRepo.findById(dto.spaceId, workspace.id);
      if (!space || space.workspaceId !== workspace.id) {
        throw new NotFoundException('Space not found');
      }
      const ability = await this.spaceAbility.createForUser(user, space.id);
      if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
        throw new ForbiddenException();
      }
    }

    await this.templateRepo.updateTemplate(
      {
        ...(dto.title !== undefined && { title: dto.title.trim() }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.icon !== undefined && { icon: dto.icon }),
        ...(dto.content !== undefined && {
          content: toJsonb(dto.content) as any,
        }),
        ...(dto.spaceId !== undefined && { spaceId: dto.spaceId }),
        lastUpdatedById: user.id,
      },
      existing.id,
      workspace.id,
    );

    return this.getById(existing.id, user, workspace);
  }

  async delete(templateId: string, user: User, workspace: Workspace) {
    const existing = await this.templateRepo.findById(
      templateId,
      workspace.id,
    );
    if (!existing) {
      throw new NotFoundException('Template not found');
    }

    const canEdit = await this.canEditTemplate(
      existing,
      user,
      this.isWorkspaceAdmin(user, workspace),
      this.isMemberTemplatesAllowed(workspace),
      new Map(),
    );

    if (!canEdit) {
      throw new ForbiddenException();
    }

    await this.templateRepo.deleteTemplate(existing.id, workspace.id);
  }

  async applyTemplate(dto: ApplyTemplateDto, user: User, workspace: Workspace) {
    const template = await this.getById(dto.templateId, user, workspace);
    const page = await this.pageRepo.findById(dto.pageId);
    if (!page || page.deletedAt || page.workspaceId !== workspace.id) {
      throw new NotFoundException('Page not found');
    }

    await this.pageAccessService.validateCanEdit(page, user);

    const resolvedContent = resolveTemplateContent(
      template.content,
      dto.variableValues,
    );

    await this.pageService.update(
      page,
      {
        pageId: page.id,
        ...(!page.title?.trim() && template.title
          ? { title: template.title }
          : {}),
        ...(!page.icon && template.icon ? { icon: template.icon } : {}),
        content: resolvedContent,
        format: 'json',
        operation: 'replace',
      } as any,
      user,
    );

    return template;
  }

  async useTemplate(dto: UseTemplateDto, user: User, workspace: Workspace) {
    const template = await this.getById(dto.templateId, user, workspace);

    const space = await this.spaceRepo.findById(dto.spaceId, workspace.id);
    if (!space || space.workspaceId !== workspace.id) {
      throw new NotFoundException('Space not found');
    }

    const ability = await this.spaceAbility.createForUser(user, space.id);
    if (ability.cannot(SpaceCaslAction.Create, SpaceCaslSubject.Page)) {
      throw new ForbiddenException();
    }

    const resolvedContent = resolveTemplateContent(
      template.content,
      dto.variableValues,
    );

    return this.pageService.create(user.id, workspace.id, {
      spaceId: space.id,
      parentPageId: dto.parentPageId,
      title: template.title || 'Untitled',
      icon: template.icon ?? undefined,
      content: resolvedContent,
      format: 'json',
    } as any);
  }

  /**
   * Resolves a template the given user is allowed to edit, without loading its
   * content. Used by core attachment uploads when they target a template
   * instead of a page (`AttachmentController.findEditableTemplate`).
   */
  async findEditableTemplate(
    templateId: string,
    user: User,
    workspace: Workspace,
  ): Promise<Template> {
    const template = await this.templateRepo.findById(
      templateId,
      workspace.id,
    );

    if (
      !template ||
      template.deletedAt ||
      template.workspaceId !== workspace.id
    ) {
      throw new NotFoundException('Template not found');
    }

    if (template.spaceId) {
      const ability = await this.spaceAbility.createForUser(
        user,
        template.spaceId,
      );
      if (ability.cannot(SpaceCaslAction.Read, SpaceCaslSubject.Page)) {
        throw new NotFoundException('Template not found');
      }
    }

    const canEdit = await this.canEditTemplate(
      template,
      user,
      this.isWorkspaceAdmin(user, workspace),
      this.isMemberTemplatesAllowed(workspace),
      new Map(),
    );

    if (!canEdit) {
      throw new ForbiddenException();
    }

    return template;
  }

  private isWorkspaceAdmin(user: User, workspace: Workspace): boolean {
    const ability = this.workspaceAbility.createForUser(user, workspace);
    return ability.can(WorkspaceCaslAction.Manage, WorkspaceCaslSubject.Settings);
  }

  private isMemberTemplatesAllowed(workspace: Workspace): boolean {
    return (
      (workspace.settings as any)?.templates?.allowMemberTemplates === true
    );
  }

  private async canEditTemplate(
    template: Template,
    user: User,
    isWorkspaceAdmin: boolean,
    allowMembers: boolean,
    spaceAdminCache: Map<string, boolean>,
  ): Promise<boolean> {
    if (isWorkspaceAdmin) {
      return true;
    }
    if (!template.spaceId) {
      return false;
    }

    let isSpaceAdmin = spaceAdminCache.get(template.spaceId);
    if (isSpaceAdmin === undefined) {
      const ability = await this.spaceAbility.createForUser(
        user,
        template.spaceId,
      );
      isSpaceAdmin = ability.can(
        SpaceCaslAction.Manage,
        SpaceCaslSubject.Settings,
      );
      spaceAdminCache.set(template.spaceId, isSpaceAdmin);
    }

    if (isSpaceAdmin) {
      return true;
    }

    return allowMembers && template.creatorId === user.id;
  }
}
