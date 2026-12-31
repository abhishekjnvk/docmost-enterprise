import { AiChatService } from './ai-chat.service';

const workspace = {
  id: 'w1',
  settings: { ai: { chat: true } },
} as any;
const user = { id: 'u1', name: 'Alice' } as any;

const page = {
  id: 'p1',
  slugId: 'p1-slug',
  title: 'Page',
  spaceId: 'sp1',
  workspaceId: 'w1',
  deletedAt: null,
  content: null,
  textContent: '',
};

function buildService() {
  const pageService = {
    create: jest.fn(async () => ({ ...page, id: 'p2' })),
    update: jest.fn(async () => page),
  };

  const svc = new (AiChatService as any)(
    {},
    { findById: jest.fn(async () => page) },
    {},
    {},
    {},
    {
      validateCanView: jest.fn(async () => undefined),
      validateCanEdit: jest.fn(async () => undefined),
    },
    pageService,
    {},
    { createForUser: jest.fn(async () => ({ cannot: () => false })) },
    {},
    {},
    {},
  );

  return { svc: svc as AiChatService, pageService };
}

describe('AI chat page edit attribution', () => {
  it('marks edited pages as written by Docmost AI', async () => {
    const { svc, pageService } = buildService();
    const tools = (svc as any).buildChatTools(user, workspace, false);

    await tools.update_page.execute({ pageId: 'p1', content: 'new body' });

    expect(pageService.update).toHaveBeenCalledTimes(1);
    const [editedPage, dto, editor, editSource] =
      pageService.update.mock.calls[0] as any[];
    expect(editedPage.id).toBe('p1');
    expect(dto.content).toBe('new body');
    expect(editor).toBe(user);
    expect(editSource).toEqual({ source: 'docmost_ai' });
  });

  it('marks pages created by the assistant as written by Docmost AI', async () => {
    const { svc, pageService } = buildService();
    const tools = (svc as any).buildChatTools(user, workspace, false);

    await tools.create_page.execute({ spaceId: 'sp1', title: 'New page' });

    expect(pageService.create).toHaveBeenCalledWith(
      'u1',
      'w1',
      expect.objectContaining({ spaceId: 'sp1', title: 'New page' }),
      { editSource: { source: 'docmost_ai' } },
    );
  });

  it('offers no write tools when the chat is read only', () => {
    const { svc } = buildService();
    const tools = (svc as any).buildChatTools(user, workspace, true);

    expect(tools.update_page).toBeUndefined();
    expect(tools.create_page).toBeUndefined();
  });
});
