import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AnnouncementService } from './announcement.service';
import {
  AnnouncementIdDto,
  CreateAnnouncementDto,
  ListAnnouncementsDto,
  UpdateAnnouncementDto,
} from './dto/announcement.dto';

@UseGuards(JwtAuthGuard)
@Controller('announcements')
export class AnnouncementController {
  constructor(private readonly announcementService: AnnouncementService) {}

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post()
  async list(
    @Body() dto: ListAnnouncementsDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.announcementService.list(dto, user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('visible')
  async visible(@AuthWorkspace() workspace: Workspace) {
    return this.announcementService.getVisible(workspace, false);
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('public')
  async publicVisible(@Req() req: any) {
    return this.announcementService.getPublicVisible(req?.raw?.workspaceId);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('create')
  async create(
    @Body() dto: CreateAnnouncementDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.announcementService.create(dto, user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('update')
  async update(
    @Body() dto: UpdateAnnouncementDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.announcementService.update(dto, user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('archive')
  async archive(
    @Body() dto: AnnouncementIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.announcementService.archive(dto, user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('unarchive')
  async unarchive(
    @Body() dto: AnnouncementIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.announcementService.unarchive(dto, user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('delete')
  async delete(
    @Body() dto: AnnouncementIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.announcementService.delete(dto, user, workspace);
  }
}
