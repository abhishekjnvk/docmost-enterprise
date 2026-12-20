import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { TemplateService } from './template.service';

describe('TemplateService.findEditableTemplate', () => {
  const workspace = { id: 'workspace-id', settings: {} } as any;
  const user = { id: 'user-id' } as any;
  const template = {
    id: 'template-id',
    workspaceId: 'workspace-id',
    spaceId: 'space-id',
    creatorId: 'creator-id',
    deletedAt: null,
  } as any;

  function createService(overrides: {
    template?: any;
    isWorkspaceAdmin?: boolean;
    canReadPage?: boolean;
    canManageSettings?: boolean;
  }) {
    const templateRepo = {
      findById: jest.fn().mockResolvedValue(overrides.template),
    };
    const ability = {
      can: jest
        .fn()
        .mockImplementation((action: string) =>
          action === 'manage'
            ? (overrides.canManageSettings ?? false)
            : (overrides.canReadPage ?? true),
        ),
      cannot: jest
        .fn()
        .mockImplementation((action: string) =>
          action === 'manage'
            ? !(overrides.canManageSettings ?? false)
            : !(overrides.canReadPage ?? true),
        ),
    };
    const spaceAbility = {
      createForUser: jest.fn().mockResolvedValue(ability),
    };
    const workspaceAbility = {
      createForUser: () => ({
        can: () => overrides.isWorkspaceAdmin ?? false,
      }),
    };

    const service = new TemplateService(
      templateRepo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      spaceAbility as any,
      workspaceAbility as any,
    );

    return { service, templateRepo };
  }

  it('returns the template for a workspace admin', async () => {
    const { service } = createService({
      template,
      isWorkspaceAdmin: true,
    });

    await expect(
      service.findEditableTemplate('template-id', user, workspace),
    ).resolves.toBe(template);
  });

  it('returns the template for a space admin', async () => {
    const { service } = createService({
      template,
      canManageSettings: true,
    });

    await expect(
      service.findEditableTemplate('template-id', user, workspace),
    ).resolves.toBe(template);
  });

  it('returns the template for its creator when member templates are allowed', async () => {
    const ownTemplate = { ...template, creatorId: user.id };
    const { service } = createService({ template: ownTemplate });
    const memberWorkspace = {
      ...workspace,
      settings: { templates: { allowMemberTemplates: true } },
    } as any;

    await expect(
      service.findEditableTemplate('template-id', user, memberWorkspace),
    ).resolves.toBe(ownTemplate);
  });

  it('forbids editing when the user is not an admin or the allowed creator', async () => {
    const { service } = createService({ template });

    await expect(
      service.findEditableTemplate('template-id', user, workspace),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('throws not-found for a missing template', async () => {
    const { service } = createService({ template: undefined });

    await expect(
      service.findEditableTemplate('template-id', user, workspace),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws not-found when the user cannot read the template space', async () => {
    const { service } = createService({
      template,
      canReadPage: false,
      isWorkspaceAdmin: true,
    });

    await expect(
      service.findEditableTemplate('template-id', user, workspace),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
