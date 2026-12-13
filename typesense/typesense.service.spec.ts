import { QueueJob } from '../../integrations/queue/constants';
import { SearchQueueProcessor } from './processors/search-queue.processor';
import { PageSearchService } from './services/page-search.service';
import { TypesenseService } from './typesense.service';

describe('TypesenseModule & PageSearchService', () => {
  it('creates Typesense collection on 404 and searches with page permission filtering', async () => {
    const retrieve = jest.fn(async () => {
      const err: any = new Error('Not found');
      err.httpStatus = 404;
      throw err;
    });
    const create = jest.fn(async () => ({ name: 'pages' }));
    const search = jest.fn(async () => ({
      hits: [
        {
          text_match: 99,
          document: {
            id: 'p1',
            slugId: 'slug1',
            title: 'Architecture Spec',
            spaceId: 'sp1',
            workspaceId: 'w1',
            createdAt: 1700000000000,
            updatedAt: 1700000001000,
          },
          highlights: [
            {
              field: 'textContent',
              snippet: 'Core <mark>Architecture</mark> design doc',
            },
          ],
        },
        {
          text_match: 88,
          document: {
            id: 'p-secret',
            slugId: 'slug2',
            title: 'Restricted Spec',
            spaceId: 'sp1',
            workspaceId: 'w1',
            createdAt: 1700000000000,
            updatedAt: 1700000002000,
          },
          highlights: [],
        },
      ],
    }));

    const fakeClient: any = {
      collections: jest.fn((name?: string) => {
        if (!name) return { create };
        return {
          retrieve,
          documents: () => ({ search }),
        };
      }),
    };

    const tsService = new TypesenseService({
      getSearchDriver: () => 'typesense',
      getTypesenseUrl: () => 'http://localhost:8108',
      getTypesenseApiKey: () => 'secret-key',
      getTypesenseLocale: () => 'en',
    } as any);
    tsService.setClientForTesting(fakeClient);

    const dbMock: any = {
      selectFrom: jest.fn((table: string) => ({
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn(async () => {
          if (table === 'spaces') {
            return [{ id: 'sp1', name: 'Engineering', slug: 'eng', icon: null, archivedAt: null }];
          }
          if (table === 'pageVerifications') {
            return [
              {
                pageId: 'p1',
                type: 'permanent',
                status: 'verified',
                expiresAt: null,
                invalidatedAt: null,
              },
            ];
          }
          return [];
        }),
      })),
    };

    const pageSearchService = new PageSearchService(
      dbMock,
      tsService,
      {} as any,
      {} as any,
      { getUserSpaceIds: jest.fn(async () => ['sp1']) } as any,
      { filterAccessiblePageIds: jest.fn(async () => ['p1']) } as any,
    );

    const result = await pageSearchService.searchPage(
      { query: 'Architecture' } as any,
      { userId: 'u1', workspaceId: 'w1' },
    );

    expect(create).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        q: 'Architecture',
        filter_by: expect.stringContaining('workspaceId:=w1'),
      }),
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: 'p1',
      highlight: 'Core <b>Architecture</b> design doc',
      matchedText: ['Architecture'],
      verificationStatus: 'verified',
      space: expect.objectContaining({ slug: 'eng' }),
    });
  });

  it('dispatches SearchQueueProcessor jobs to PageSearchService', async () => {
    const pageSearchMock: any = {
      indexPages: jest.fn(async () => undefined),
      removePages: jest.fn(async () => undefined),
      removeBySpace: jest.fn(async () => undefined),
      removeByWorkspace: jest.fn(async () => undefined),
      flushAll: jest.fn(async () => undefined),
    };
    const attachmentSearchMock: any = {
      indexAttachments: jest.fn(async () => undefined),
      indexWorkspaceAttachments: jest.fn(async () => undefined),
      removeAttachments: jest.fn(async () => undefined),
    };
    const processor = new SearchQueueProcessor(
      pageSearchMock,
      attachmentSearchMock,
    );

    await processor.process({
      name: QueueJob.PAGE_UPDATED,
      data: { pageIds: ['p1', 'p2'] },
    } as any);
    await processor.process({
      name: QueueJob.PAGE_SOFT_DELETED,
      data: { pageIds: ['p2'] },
    } as any);
    await processor.process({
      name: QueueJob.SPACE_DELETED,
      data: { spaceId: 'sp1' },
    } as any);
    await processor.process({
      name: QueueJob.WORKSPACE_DELETED,
      data: { workspaceId: 'w1' },
    } as any);
    await processor.process({
      name: QueueJob.TYPESENSE_FLUSH,
      data: {},
    } as any);

    expect(pageSearchMock.indexPages).toHaveBeenCalledWith(['p1', 'p2']);
    expect(pageSearchMock.removePages).toHaveBeenCalledWith(['p2']);
    expect(pageSearchMock.removeBySpace).toHaveBeenCalledWith('sp1');
    expect(pageSearchMock.removeByWorkspace).toHaveBeenCalledWith('w1');
    expect(pageSearchMock.flushAll).toHaveBeenCalledTimes(1);

    await processor.process({
      name: QueueJob.SEARCH_INDEX_ATTACHMENT,
      data: { attachmentId: 'a1' },
    } as any);
    expect(attachmentSearchMock.indexAttachments).toHaveBeenCalledWith(['a1']);

    await processor.process({
      name: QueueJob.SEARCH_REMOVE_ASSET,
      data: { attachmentId: 'a1' },
    } as any);
    expect(attachmentSearchMock.removeAttachments).toHaveBeenCalledWith(['a1']);
  });
});
