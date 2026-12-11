import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { OAuthScope } from '../../common/decorators/oauth-scope.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { SearchDTO } from '../../core/search/dto/search.dto';
import { AttachmentEeService } from './attachment-ee.service';

@UseGuards(JwtAuthGuard)
@Controller('search-attachments')
export class AttachmentSearchController {
  constructor(private readonly attachmentEeService: AttachmentEeService) {}

  @HttpCode(HttpStatus.OK)
  @Post()
  @OAuthScope('read')
  async searchAttachments(
    @Body() searchDto: SearchDTO,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.attachmentEeService.searchAttachments(
      searchDto,
      user,
      workspace,
    );
  }
}
