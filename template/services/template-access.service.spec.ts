import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { TemplateAccessService } from './template-access.service';

describe('TemplateAccessService', () => {
  const workspace = { id: 'workspace-id' } as any;
  const user = { id: 'user-id' } as any;
  const template = { id: 'template-id', spaceId: 'space-id' } as any;

  function createService(templateService: any) {
    return new TemplateAccessService(templateService);
  }

  it('delegates to the template service', async () => {
    const templateService = {
      findEditableTemplate: jest.fn().mockResolvedValue(template),
    };

    const result = await createService(templateService).findEditableTemplate(
      'template-id',
      user,
      workspace,
    );

    expect(result).toBe(template);
    expect(templateService.findEditableTemplate).toHaveBeenCalledWith(
      'template-id',
      user,
      workspace,
    );
  });

  it('surfaces not-found and forbidden results unchanged', async () => {
    await expect(
      createService({
        findEditableTemplate: jest
          .fn()
          .mockRejectedValue(new NotFoundException('Template not found')),
      }).findEditableTemplate('template-id', user, workspace),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      createService({
        findEditableTemplate: jest
          .fn()
          .mockRejectedValue(new ForbiddenException()),
      }).findEditableTemplate('template-id', user, workspace),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
