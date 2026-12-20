import { Injectable } from '@nestjs/common';
import { Template, User, Workspace } from '@docmost/db/types/entity.types';
import { TemplateService } from '../template.service';

/**
 * Entry point used by upstream core to resolve templates it must edit.
 *
 * `AttachmentController` resolves this class dynamically through
 * `require('./../../ee/template/services/template-access.service')`. When the
 * module is missing, template uploads fail with `Template not found`; keep this
 * thin wrapper so the resolution keeps working.
 */
@Injectable()
export class TemplateAccessService {
  constructor(private readonly templateService: TemplateService) {}

  findEditableTemplate(
    templateId: string,
    user: User,
    workspace: Workspace,
  ): Promise<Template> {
    return this.templateService.findEditableTemplate(
      templateId,
      user,
      workspace,
    );
  }
}
