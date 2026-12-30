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
import { AnalyticsService } from './analytics.service';
import {
  AnalyticsMembersDto,
  AnalyticsPeriodDto,
  PageAnalyticsDto,
  PageAnalyticsSummaryDto,
  PageViewersDto,
  SearchTrackingDto,
  SpaceAnalyticsDto,
  SpaceMembersDto,
} from './dto/analytics.dto';

/**
 * Read endpoints behind the analytics dashboards plus the one write the client
 * makes while searching. Page views themselves are counted by the collaboration
 * extension in `analytics-collab.module.ts`.
 */
@UseGuards(JwtAuthGuard)
@RequireSessionAuth()
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @HttpCode(HttpStatus.OK)
  @Post('page')
  async page(
    @Body() dto: PageAnalyticsDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getPageAnalytics(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('page/summary')
  async pageSummary(
    @Body() dto: PageAnalyticsSummaryDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getPageAnalyticsSummary(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('page/viewers')
  async pageViewers(
    @Body() dto: PageViewersDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getPageViewers(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('space')
  async space(
    @Body() dto: SpaceAnalyticsDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getSpaceOverview(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('space/pages')
  async spacePages(
    @Body() dto: SpaceAnalyticsDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getSpacePages(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('space/members')
  async spaceMembers(
    @Body() dto: SpaceMembersDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getSpaceMembers(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('workspace')
  async workspaceOverview(
    @Body() dto: AnalyticsPeriodDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getWorkspaceOverview(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('workspace/pages')
  async workspacePages(
    @Body() dto: AnalyticsPeriodDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getWorkspacePages(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('workspace/spaces')
  async workspaceSpaces(
    @Body() dto: AnalyticsPeriodDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getWorkspaceSpaces(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('workspace/members')
  async workspaceMembers(
    @Body() dto: AnalyticsMembersDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getWorkspaceMembers(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('workspace/searches')
  async workspaceSearches(
    @Body() dto: AnalyticsPeriodDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.analyticsService.getWorkspaceSearches(dto, user, workspace);
  }

  @HttpCode(HttpStatus.NO_CONTENT)
  @Post('track/search')
  async trackSearch(
    @Body() dto: SearchTrackingDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ): Promise<void> {
    await this.analyticsService.trackSearch(dto, user, workspace);
  }
}
