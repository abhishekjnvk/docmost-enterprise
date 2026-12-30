import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';

describe('AnalyticsController', () => {
  let controller: AnalyticsController;
  const service = {
    getPageAnalytics: jest.fn(),
    getPageAnalyticsSummary: jest.fn(),
    getPageViewers: jest.fn(),
    getSpaceOverview: jest.fn(),
    getSpacePages: jest.fn(),
    getSpaceMembers: jest.fn(),
    getWorkspaceOverview: jest.fn(),
    getWorkspacePages: jest.fn(),
    getWorkspaceSpaces: jest.fn(),
    getWorkspaceMembers: jest.fn(),
    getWorkspaceSearches: jest.fn(),
    trackSearch: jest.fn(),
  };

  const user = { id: 'user-1', workspaceId: 'workspace-1' } as any;
  const workspace = { id: 'workspace-1' } as any;
  const period = { days: 28 as const, timezone: 'Europe/Berlin' };

  beforeEach(async () => {
    jest.clearAllMocks();

    const moduleRef = await Test.createTestingModule({
      controllers: [AnalyticsController],
      providers: [{ provide: AnalyticsService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(AnalyticsController);
  });

  it('reads the page report for a page', async () => {
    service.getPageAnalytics.mockResolvedValue({ totals: { views: 3 } });

    const result = await controller.page({ ...period, pageId: 'page-1' }, user, workspace);

    expect(service.getPageAnalytics).toHaveBeenCalledWith(
      { ...period, pageId: 'page-1' },
      user,
      workspace,
    );
    expect(result).toEqual({ totals: { views: 3 } });
  });

  it('reads the viewer count badge', async () => {
    service.getPageAnalyticsSummary.mockResolvedValue({ viewers: 7 });

    await expect(
      controller.pageSummary({ pageId: 'page-1' }, user, workspace),
    ).resolves.toEqual({ viewers: 7 });
  });

  it('pages through the viewers of a page', async () => {
    service.getPageViewers.mockResolvedValue({ items: [], nextCursor: null });

    await controller.pageViewers({ ...period, pageId: 'page-1', cursor: 'v1:10' }, user, workspace);

    expect(service.getPageViewers).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: 'v1:10' }),
      user,
      workspace,
    );
  });

  it('reads the space dashboard', async () => {
    service.getSpaceOverview.mockResolvedValue({ period });
    service.getSpacePages.mockResolvedValue({ period, items: [] });
    service.getSpaceMembers.mockResolvedValue({ period, items: [] });

    await controller.space({ ...period, spaceId: 'space-1' }, user, workspace);
    await controller.spacePages({ ...period, spaceId: 'space-1' }, user, workspace);
    await controller.spaceMembers({ ...period, spaceId: 'space-1' }, user, workspace);

    expect(service.getSpaceOverview).toHaveBeenCalledWith(
      { ...period, spaceId: 'space-1' },
      user,
      workspace,
    );
    expect(service.getSpacePages).toHaveBeenCalledWith(
      { ...period, spaceId: 'space-1' },
      user,
      workspace,
    );
    expect(service.getSpaceMembers).toHaveBeenCalledWith(
      { ...period, spaceId: 'space-1' },
      user,
      workspace,
    );
  });

  it('reads every workspace report', async () => {
    await controller.workspaceOverview(period, user, workspace);
    await controller.workspacePages(period, user, workspace);
    await controller.workspaceSpaces(period, user, workspace);
    await controller.workspaceMembers(period, user, workspace);
    await controller.workspaceSearches(period, user, workspace);

    for (const method of [
      service.getWorkspaceOverview,
      service.getWorkspacePages,
      service.getWorkspaceSpaces,
      service.getWorkspaceMembers,
      service.getWorkspaceSearches,
    ]) {
      expect(method).toHaveBeenCalledWith(period, user, workspace);
    }
  });

  it('records a tracked search', async () => {
    const dto = { query: 'roadmap', resultCount: 3, spaceId: 'space-1' };

    await controller.trackSearch(dto, user, workspace);

    expect(service.trackSearch).toHaveBeenCalledWith(dto, user, workspace);
  });
});
