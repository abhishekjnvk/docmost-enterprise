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
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  AddPagePermissionDto,
  GetPagePermissionsDto,
  PageIdPermissionDto,
  RemovePagePermissionDto,
  UpdatePagePermissionRoleDto,
} from './dto/page-permission.dto';
import { PagePermissionService } from './page-permission.service';

@UseGuards(JwtAuthGuard)
@RequireSessionAuth()
@Controller('pages')
export class PagePermissionController {
  constructor(private readonly pagePermissionService: PagePermissionService) {}

  @HttpCode(HttpStatus.OK)
  @Post('restrict')
  async restrictPage(
    @Body() dto: PageIdPermissionDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pagePermissionService.restrictPage(dto.pageId, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('add-permission')
  async addPermission(
    @Body() dto: AddPagePermissionDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pagePermissionService.addPermission(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('remove-permission')
  async removePermission(
    @Body() dto: RemovePagePermissionDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pagePermissionService.removePermission(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('update-permission')
  async updatePermissionRole(
    @Body() dto: UpdatePagePermissionRoleDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pagePermissionService.updatePermissionRole(
      dto,
      user,
      workspace,
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('remove-restriction')
  async removeRestriction(
    @Body() dto: PageIdPermissionDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pagePermissionService.removeRestriction(
      dto.pageId,
      user,
      workspace,
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('permissions')
  async getPermissions(
    @Body() dto: GetPagePermissionsDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pagePermissionService.getPermissions(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('permission-info')
  async getRestrictionInfo(
    @Body() dto: PageIdPermissionDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pagePermissionService.getRestrictionInfo(
      dto.pageId,
      user,
      workspace,
    );
  }
}
