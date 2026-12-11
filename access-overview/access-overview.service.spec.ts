import { AccessOverviewService } from './access-overview.service';

describe('AccessOverviewService', () => {
  const prevFlag = process.env.LOCAL_ACCESS_OVERVIEW_ENABLED;

  beforeEach(() => {
    process.env.LOCAL_ACCESS_OVERVIEW_ENABLED = 'true';
  });

  afterEach(() => {
    process.env.LOCAL_ACCESS_OVERVIEW_ENABLED = prevFlag;
  });

  it('returns user/group summaries and maps highest role per space', async () => {
    const spaceMemberRepo: any = {
      countUserSpaces: jest.fn(async () => '3'),
      countGroupSpaces: jest.fn(async () => 2),
      getUserSpaceAccessPaginated: jest.fn(async () => ({
        items: [
          {
            id: 'sp1',
            name: 'Eng',
            slug: 'eng',
            logo: null,
            archivedAt: null,
            isPersonal: false,
            roles: ['reader', 'admin', 'writer'],
            isDirect: true,
            groups: [{ id: 'g1', name: 'Core' }],
          },
        ],
        meta: { limit: 20, hasNextPage: false, hasPrevPage: false },
      })),
      getGroupSpacesPaginated: jest.fn(async () => ({
        items: [],
        meta: { limit: 20, hasNextPage: false, hasPrevPage: false },
      })),
    };
    const groupRepo: any = {
      countUserGroups: jest.fn(async () => '2'),
      findById: jest.fn(async () => ({ id: 'g1', memberCount: '5' })),
      getUserGroupsPaginated: jest.fn(async () => ({ items: [], meta: {} })),
    };

    const service = new AccessOverviewService(
      spaceMemberRepo,
      groupRepo,
      { findById: jest.fn(async () => ({ id: 'u2', deletedAt: null })) } as any,
      { createForUser: jest.fn(() => ({ cannot: () => false })) } as any,
      { hasFeature: jest.fn(() => false) } as any,
    );

    const summary = await service.getUserAccessSummary(
      'u2',
      { id: 'admin' } as any,
      { id: 'w1' } as any,
    );
    expect(summary).toEqual({ spaceCount: 3, groupCount: 2 });

    const spaces = await service.getUserAccessSpaces(
      { userId: 'u2', limit: 20 } as any,
      { id: 'admin' } as any,
      { id: 'w1' } as any,
    );
    expect(spaces.items[0].role).toBe('admin');

    const groupSummary = await service.getGroupAccessSummary(
      'g1',
      { id: 'admin' } as any,
      { id: 'w1' } as any,
    );
    expect(groupSummary).toEqual({ spaceCount: 2, memberCount: 5 });
  });
});
