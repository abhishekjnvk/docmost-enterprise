import { QueueJob } from '../../integrations/queue/constants';
import { AttachmentEeService } from './attachment-ee.service';

describe('AttachmentEeService', () => {
  it('extracts text from plain text and HTML buffers and indexes attachment tsv', async () => {
    const updateChain = {
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn(async () => []),
    };
    const dbMock: any = {
      updateTable: jest.fn(() => updateChain),
    };
    const searchQueue: any = { add: jest.fn(async () => undefined) };

    const service = new AttachmentEeService(
      dbMock,
      {
        findById: jest.fn(async () => ({
          id: 'att-1',
          fileName: 'notes.txt',
          filePath: 'w1/attachments/att-1/notes.txt',
          fileExt: '.txt',
          mimeType: 'text/plain',
          pageId: 'pg1',
          workspaceId: 'w1',
          deletedAt: null,
          aiChatId: null,
          templateId: null,
        })),
      } as any,
      { findById: jest.fn(async () => ({ id: 'w1' })) } as any,
      {} as any,
      {} as any,
      {} as any,
      {
        read: jest.fn(async () => Buffer.from('Quarterly roadmap\n  goals')),
      } as any,
      { getSearchDriver: jest.fn(() => 'typesense') } as any,
      { hasFeature: jest.fn(() => false) } as any,
      {} as any,
      searchQueue,
      { isEnabled: () => false } as any,
    );

    await service.indexAttachment('att-1');

    expect(dbMock.updateTable).toHaveBeenCalledWith('attachments');
    expect(updateChain.set).toHaveBeenCalledWith(
      expect.objectContaining({
        textContent: 'Quarterly roadmap goals',
      }),
    );
    expect(searchQueue.add).toHaveBeenCalledWith(
      QueueJob.SEARCH_INDEX_ATTACHMENT,
      { attachmentId: 'att-1' },
    );

    const strippedHtml = await service.extractTextFromBuffer(
      Buffer.from('<h1>Title</h1><p>Content inside html</p>'),
      '.html',
      'text/html',
    );
    expect(strippedHtml).toBe('Title Content inside html');
  });
});
