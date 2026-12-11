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
import { AccessOverviewService } from './access-overview.service';
import {
  GroupAccessPaginatedDto,
  GroupAccessSummaryDto,
  UserAccessPaginatedDto,
  UserAccessSummaryDto,
} from './dto/access-overview.dto';

@UseGuards(JwtAuthGuard)
@RequireSessionAuth()
@Controller()
export class AccessOverviewController {
  constructor(private readonly accessOverviewService: AccessOverviewService) {}

  @HttpCode(HttpStatus.OK)
  @Post('users/access/summary')
  async userSummary(
    @Body() dto: UserAccessSummaryDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.accessOverviewService.getUserAccessSummary(
      dto.userId,
      user,
      workspace,
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('users/access/spaces')
  async userSpaces(
    @Body() dto: UserAccessPaginatedDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.accessOverviewService.getUserAccessSpaces(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('users/access/groups')
  async userGroups(
    @Body() dto: UserAccessPaginatedDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.accessOverviewService.getUserAccessGroups(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('groups/access/summary')
  async groupSummary(
    @Body() dto: GroupAccessSummaryDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.accessOverviewService.getGroupAccessSummary(
      dto.groupId,
      user,
      workspace,
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('groups/access/spaces')
  async groupSpaces(
    @Body() dto: GroupAccessPaginatedDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.accessOverviewService.getGroupAccessSpaces(dto, user, workspace);
  }
}
