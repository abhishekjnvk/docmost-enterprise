import { BadRequestException, NotFoundException } from '@nestjs/common';
import { JwtType } from '../../core/auth/dto/jwt-payload';
import { McpService } from './mcp.service';

const workspace = {
  id: 'w1',
  name: 'Acme',
  hostname: 'localhost',
  settings: { ai: { mcp: true } },
} as any;
const user = { id: 'u1', name: 'Alice', email: 'a@example.com' } as any;
const authContext = { authType: JwtType.ACCESS };

const tiptapDoc = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 1 },
      content: [{ type: 'text', text: 'Overview' }],
    },
    { type: 'paragraph', content: [{ type: 'text', text: 'Body text.' }] },
  ],
};

const page = {
  id: 'p1',
  slugId: 'p1-slug',
  title: 'Page',
  spaceId: 's1',
  workspaceId: 'w1',
  deletedAt: null,
  content: tiptapDoc,
};

function buildService() {
  const stubs = {
    db: {},
    pageRepo: {
      findById: jest.fn(async () => page),
    },
    pagePermissionRepo: {},
    spaceRepo: {},
    spaceMemberRepo: {},
    commentRepo: {},
    templateRepo: {},
    pageAccessService: {
      validateCanView: jest.fn(async () => undefined),
      validateCanEdit: jest.fn(async () => undefined),
    },
    pageService: {
      update: jest.fn(async () => ({ id: page.id })),
      create: jest.fn(async () => ({ id: 'p2', slugId: 'p2', title: 'New' })),
      duplicatePage: jest.fn(async () => ({ id: 'p3', slugId: 'p3' })),
    },
    searchService: {},
    spaceService: {},
    commentService: {},
    spaceAbility: {
      createForUser: jest.fn(async () => ({ cannot: () => false })),
    },
    workspaceAbility: {},
    labelService: {
      getLabels: jest.fn(async () => ({ items: [], meta: {} })),
      addLabelsToPage: jest.fn(async () => [{ name: 'release' }]),
      removeLabelFromPage: jest.fn(async () => undefined),
    },
    labelRepo: {
      findByNamesAndWorkspace: jest.fn(async () => [
        { id: 'l1', name: 'release' },
      ]),
    },
    attachmentService: {
      saveAttachment: jest.fn(async (opts: any) => ({
        id: opts.attachmentId,
        fileName: opts.preparedFile.fileName,
        fileSize: opts.preparedFile.fileSize,
        pageId: opts.pageId,
      })),
    },
    attachmentRepo: {
      findPageAttachments: jest.fn(async () => ({
        items: [{ id: 'a1', fileName: 'spec.pdf' }],
        meta: {},
      })),
      findById: jest.fn(async () => ({
        id: 'a1',
        fileName: 'spec.pdf',
        fileExt: '.pdf',
        fileSize: 10,
        mimeType: 'application/pdf',
        type: 'file',
        pageId: 'p1',
        templateId: null,
        workspaceId: 'w1',
        deletedAt: null,
      })),
    },
    storageService: {
      upload: jest.fn(async () => undefined),
      delete: jest.fn(async () => undefined),
    },
    domainService: {
      getUrl: () => 'http://localhost:3000',
    },
    environmentService: {
      getFileUploadSizeLimit: () => '5mb',
    },
    baseService: {
      getInfo: jest.fn(async () => ({ page: { id: 'p1' }, properties: [] })),
      create: jest.fn(async () => ({ page: { id: 'p2' } })),
    },
    baseRowService: {
      list: jest.fn(async () => ({ items: [], meta: {} })),
      info: jest.fn(async () => ({ id: 'r1' })),
      create: jest.fn(async (dto: any) => ({ id: `row-${dto.cells.title}` })),
      update: jest.fn(async (dto: any) => ({ id: dto.rowId })),
    },
    basePropertyService: {
      create: jest.fn(async () => ({ id: 'prop1' })),
      update: jest.fn(async () => ({ id: 'prop1' })),
    },
    baseViewService: {
      create: jest.fn(async () => ({ id: 'view1' })),
      update: jest.fn(async () => ({ id: 'view1' })),
    },
  };

  const svc = new (McpService as any)(
    stubs.db,
    stubs.pageRepo,
    stubs.pagePermissionRepo,
    stubs.spaceRepo,
    stubs.spaceMemberRepo,
    stubs.commentRepo,
    stubs.templateRepo,
    stubs.pageAccessService,
    stubs.pageService,
    stubs.searchService,
    stubs.spaceService,
    stubs.commentService,
    stubs.spaceAbility,
    stubs.workspaceAbility,
    stubs.labelService,
    stubs.labelRepo,
    stubs.attachmentService,
    stubs.attachmentRepo,
    stubs.storageService,
    stubs.domainService,
    stubs.environmentService,
    stubs.baseService,
    stubs.baseRowService,
    stubs.basePropertyService,
    stubs.baseViewService,
  );

  return { svc: svc as McpService, stubs };
}

const run = (
  svc: McpService,
  tool: string,
  args: Record<string, unknown> = {},
) => svc.executeTool(tool, args, authContext, user, workspace);

describe('MCP base tools', () => {
  it('reads a base', async () => {
    const { svc, stubs } = buildService();
    await run(svc, 'get_base', { pageId: 'p1' });
    expect(stubs.baseService.getInfo).toHaveBeenCalledWith('p1', user);
  });

  it('lists rows with paging and filters', async () => {
    const { svc, stubs } = buildService();
    const filter = { type: 'and', children: [] };

    await run(svc, 'list_base_rows', { pageId: 'p1', limit: 999, filter });

    expect(stubs.baseRowService.list).toHaveBeenCalledWith(
      { pageId: 'p1', limit: 500, filter },
      user,
    );
  });

  it('reads one row', async () => {
    const { svc, stubs } = buildService();
    await run(svc, 'get_base_row', { pageId: 'p1', rowId: 'r1' });
    expect(stubs.baseRowService.info).toHaveBeenCalledWith(
      { pageId: 'p1', rowId: 'r1' },
      user,
    );
  });

  it('creates a base', async () => {
    const { svc, stubs } = buildService();
    await run(svc, 'create_base', {
      spaceId: 's1',
      name: 'Roadmap',
      template: 'kanban',
    });
    expect(stubs.baseService.create).toHaveBeenCalledWith(
      { spaceId: 's1', name: 'Roadmap', template: 'kanban' },
      user,
      workspace,
    );
  });

  it('adds and updates properties', async () => {
    const { svc, stubs } = buildService();

    await run(svc, 'create_base_property', {
      pageId: 'p1',
      name: 'Status',
      type: 'status',
      typeOptions: { choices: [] },
    });
    expect(stubs.basePropertyService.create).toHaveBeenCalledWith(
      {
        pageId: 'p1',
        name: 'Status',
        type: 'status',
        typeOptions: { choices: [] },
      },
      user,
    );

    await run(svc, 'update_base_property', {
      pageId: 'p1',
      propertyId: 'prop1',
      name: 'Stage',
    });
    expect(stubs.basePropertyService.update).toHaveBeenCalledWith(
      { pageId: 'p1', propertyId: 'prop1', name: 'Stage' },
      user,
    );
  });

  it('creates several rows in one call', async () => {
    const { svc, stubs } = buildService();
    const result = (await run(svc, 'create_base_rows', {
      pageId: 'p1',
      rows: [{ title: 'First' }, { title: 'Second' }],
    })) as any;

    expect(stubs.baseRowService.create).toHaveBeenCalledTimes(2);
    expect(result.created).toHaveLength(2);
  });

  it('rejects empty, oversized and row-less updates', async () => {
    const { svc } = buildService();

    await expect(run(svc, 'create_base_rows', { pageId: 'p1' })).rejects.toThrow(
      'rows is required',
    );
    await expect(
      run(svc, 'create_base_rows', {
        pageId: 'p1',
        rows: Array.from({ length: 26 }, () => ({})),
      }),
    ).rejects.toThrow('at most 25 rows');
    await expect(
      run(svc, 'update_base_rows', { pageId: 'p1', rows: [{ cells: {} }] }),
    ).rejects.toThrow('Every row needs a rowId');
  });

  it('updates rows with their cells', async () => {
    const { svc, stubs } = buildService();
    await run(svc, 'update_base_rows', {
      pageId: 'p1',
      rows: [{ rowId: 'r1', cells: { title: 'Renamed' } }],
    });

    expect(stubs.baseRowService.update).toHaveBeenCalledWith(
      { pageId: 'p1', rowId: 'r1', cells: { title: 'Renamed' } },
      user,
    );
  });

  it('creates and updates views', async () => {
    const { svc, stubs } = buildService();

    await run(svc, 'create_base_view', {
      pageId: 'p1',
      name: 'Board',
      type: 'kanban',
    });
    expect(stubs.baseViewService.create).toHaveBeenCalledWith(
      { pageId: 'p1', name: 'Board', type: 'kanban' },
      user,
    );

    await run(svc, 'update_base_view', {
      pageId: 'p1',
      viewId: 'view1',
      name: 'Backlog',
    });
    expect(stubs.baseViewService.update).toHaveBeenCalledWith(
      { pageId: 'p1', viewId: 'view1', name: 'Backlog' },
      user,
    );
  });
});

describe('MCP attachment tools', () => {
  it('lists page attachments with download links', async () => {
    const { svc, stubs } = buildService();
    const result = (await run(svc, 'list_page_attachments', {
      pageId: 'p1',
    })) as any;

    expect(stubs.attachmentRepo.findPageAttachments).toHaveBeenCalledWith(
      'p1',
      { limit: 50 },
    );
    expect(result.items[0].url).toBe(
      'http://localhost:3000/api/files/a1/spec.pdf',
    );
  });

  it('reads one attachment', async () => {
    const { svc } = buildService();
    const result = (await run(svc, 'get_attachment', {
      attachmentId: 'a1',
    })) as any;

    expect(result.fileName).toBe('spec.pdf');
    expect(result.url).toBe('http://localhost:3000/api/files/a1/spec.pdf');
    expect(result.publicUrl).toBe(
      'http://localhost:3000/api/files/public/a1/spec.pdf',
    );
    expect(result.filePath).toBeUndefined();
  });

  it('hides attachments from other workspaces', async () => {
    const { svc, stubs } = buildService();
    stubs.attachmentRepo.findById.mockResolvedValueOnce({
      id: 'a1',
      workspaceId: 'other',
      type: 'file',
      pageId: 'p1',
      deletedAt: null,
    } as any);

    await expect(
      run(svc, 'get_attachment', { attachmentId: 'a1' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('uploads base64 content onto a page', async () => {
    const { svc, stubs } = buildService();
    const content = Buffer.from('hello world').toString('base64');

    const result = (await run(svc, 'upload_attachment', {
      pageId: 'p1',
      fileName: 'notes.txt',
      contentBase64: content,
    })) as any;

    expect(stubs.pageAccessService.validateCanEdit).toHaveBeenCalled();
    expect(stubs.storageService.upload).toHaveBeenCalledWith(
      expect.stringContaining('w1/files/'),
      Buffer.from('hello world'),
    );
    expect(stubs.attachmentService.saveAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        pageId: 'p1',
        spaceId: 's1',
        workspaceId: 'w1',
        type: 'file',
        preparedFile: expect.objectContaining({
          fileName: 'notes.txt',
          fileSize: 11,
          fileExtension: '.txt',
        }),
      }),
    );
    expect(result.url).toContain('/api/files/');
  });

  it('removes the stored object when the attachment row cannot be saved', async () => {
    const { svc, stubs } = buildService();
    stubs.attachmentService.saveAttachment.mockRejectedValueOnce(
      new Error('insert failed'),
    );

    await expect(
      run(svc, 'upload_attachment', {
        pageId: 'p1',
        fileName: 'notes.txt',
        contentBase64: Buffer.from('hello').toString('base64'),
      }),
    ).rejects.toThrow('insert failed');

    expect(stubs.storageService.delete).toHaveBeenCalledWith(
      expect.stringContaining('w1/files/'),
    );
  });

  it('rejects uploads without content', async () => {
    const { svc } = buildService();
    await expect(
      run(svc, 'upload_attachment', {
        pageId: 'p1',
        fileName: 'notes.txt',
        contentBase64: '',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('MCP label tools', () => {
  it('lists workspace labels for the current user', async () => {
    const { svc, stubs } = buildService();
    await run(svc, 'list_labels', { query: 'rel', limit: 5 });

    expect(stubs.labelService.getLabels).toHaveBeenCalledWith(
      'w1',
      'u1',
      'page',
      { limit: 5, query: 'rel' },
    );
  });

  it('adds normalized labels to a page', async () => {
    const { svc, stubs } = buildService();
    await run(svc, 'add_page_labels', {
      pageId: 'p1',
      names: [' Release ', 'release', 'Q1 Plan'],
    });

    expect(stubs.labelService.addLabelsToPage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p1' }),
      ['release', 'q1-plan'],
    );
  });

  it('removes labels and reports the ones that do not exist', async () => {
    const { svc, stubs } = buildService();
    const result = (await run(svc, 'remove_page_labels', {
      pageId: 'p1',
      names: ['release', 'missing'],
    })) as any;

    expect(stubs.labelRepo.findByNamesAndWorkspace).toHaveBeenCalledWith(
      ['release', 'missing'],
      'w1',
      'page',
    );
    expect(stubs.labelService.removeLabelFromPage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p1' }),
      'l1',
    );
    expect(result.removed).toEqual(['release']);
    expect(result.missing).toEqual(['missing']);
  });

  it('requires at least one label name', async () => {
    const { svc } = buildService();
    await expect(
      run(svc, 'add_page_labels', { pageId: 'p1', names: [] }),
    ).rejects.toThrow('names is required');
  });
});

describe('MCP page content tools', () => {
  it('finds text inside a page', async () => {
    const { svc } = buildService();
    const result = (await run(svc, 'search_in_page', {
      pageId: 'p1',
      query: 'body',
    })) as any;

    expect(result.matches).toHaveLength(1);
    expect(result.matches[0].text).toContain('Body text.');
  });

  it('returns the outline when no sections are named', async () => {
    const { svc } = buildService();
    const result = (await run(svc, 'read_page_sections', {
      pageId: 'p1',
    })) as any;

    expect(result.outline).toEqual([
      expect.objectContaining({ heading: 'Overview', level: 1 }),
    ]);
    expect(result.sections).toBeUndefined();
  });

  it('describes page elements and optionally the page outline', async () => {
    const { svc } = buildService();
    const schema = (await run(svc, 'get_page_schema')) as any;
    expect(schema.format).toBe('markdown');
    expect(schema.elements.length).toBeGreaterThan(5);

    const withPage = (await run(svc, 'get_page_schema', { pageId: 'p1' })) as any;
    expect(withPage.page.outline[0].heading).toBe('Overview');
  });

  it('edits a page and saves the rewritten markdown once', async () => {
    const { svc, stubs } = buildService();
    const result = (await run(svc, 'edit_page', {
      pageId: 'p1',
      edits: [
        { type: 'replace_text', find: 'Body text.', replace: 'New body.' },
        { type: 'append', markdown: '## Notes\nmore' },
      ],
    })) as any;

    expect(result.applied).toBe(2);
    const [, dto, editor] = stubs.pageService.update.mock.calls[0] as any[];
    expect(dto).toEqual(
      expect.objectContaining({
        pageId: 'p1',
        format: 'markdown',
        operation: 'replace',
      }),
    );
    expect(dto.content).toContain('New body.');
    expect(dto.content).toContain('## Notes');
    expect(dto.content).not.toContain('Body text.');
    expect(editor).toBe(user);
  });

  it('fails the edit when the anchor is missing instead of writing', async () => {
    const { svc, stubs } = buildService();
    await expect(
      run(svc, 'edit_page', {
        pageId: 'p1',
        edits: [{ type: 'replace_text', find: 'absent', replace: 'x' }],
      }),
    ).rejects.toThrow('Text not found: absent');

    expect(stubs.pageService.update).not.toHaveBeenCalled();
  });
});

describe('MCP edit attribution', () => {
  const initialize = (
    svc: McpService,
    params: Record<string, unknown>,
    userAgent?: string,
  ) =>
    svc.handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params },
      authContext,
      user,
      workspace,
      userAgent,
    );

  const callTool = (
    svc: McpService,
    name: string,
    args: Record<string, unknown>,
    userAgent?: string,
  ) =>
    svc.handleRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } },
      authContext,
      user,
      workspace,
      userAgent,
    );

  const lastSource = (stubs: any, method: 'update' | 'create' | 'duplicatePage') =>
    stubs.pageService[method].mock.calls.at(-1).at(-1);

  it('attributes edits to the client that initialized the session', async () => {
    const { svc, stubs } = buildService();

    await initialize(svc, {
      clientInfo: { name: 'claude-code', version: '2.0.1' },
    });
    await callTool(svc, 'edit_page', {
      pageId: 'p1',
      edits: [{ type: 'append', markdown: 'note' }],
    });

    expect(stubs.pageService.update).toHaveBeenCalledTimes(1);
    expect(lastSource(stubs, 'update')).toEqual({
      source: 'mcp',
      client: 'claude',
    });
  });

  it('labels page updates and creations from the same session', async () => {
    const { svc, stubs } = buildService();
    await initialize(svc, { clientInfo: { name: 'ChatGPT' } });

    await callTool(svc, 'update_page', { pageId: 'p1', content: 'hi' });
    await callTool(svc, 'create_page', { spaceId: 's1', title: 'New page' });

    expect(lastSource(stubs, 'update')).toEqual({
      source: 'mcp',
      client: 'chatgpt',
    });
    expect(stubs.pageService.create).toHaveBeenCalledWith(
      'u1',
      'w1',
      expect.any(Object),
      { editSource: { source: 'mcp', client: 'chatgpt' } },
    );
  });

  it('attributes duplicated pages to the client too', async () => {
    const { svc, stubs } = buildService();
    await initialize(svc, { clientInfo: { name: 'Cursor' } });

    await callTool(svc, 'duplicate_page', { pageId: 'p1' });

    expect(stubs.pageService.duplicatePage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p1' }),
      undefined,
      user,
      { source: 'mcp', client: 'cursor' },
    );
  });

  it('falls back to the request user agent on a cold instance', async () => {
    const { svc, stubs } = buildService();

    await callTool(
      svc,
      'update_page',
      { pageId: 'p1', content: 'hi' },
      'Visual Studio Code/1.94.0',
    );

    expect(lastSource(stubs, 'update')).toEqual({
      source: 'mcp',
      client: 'vscode',
    });
  });

  it('uses the generic MCP source when the client is unknown', async () => {
    const { svc, stubs } = buildService();

    await callTool(
      svc,
      'update_page',
      { pageId: 'p1', content: 'hi' },
      'curl/8.7.1',
    );

    expect(lastSource(stubs, 'update')).toEqual({ source: 'mcp' });
  });

  it('keeps the remembered client when a later request has no hint', async () => {
    const { svc, stubs } = buildService();
    await initialize(svc, { clientInfo: { name: 'Claude Desktop' } });

    await callTool(svc, 'update_page', { pageId: 'p1', content: 'a' }, 'node');
    await callTool(svc, 'update_page', { pageId: 'p1', content: 'b' });

    expect(stubs.pageService.update).toHaveBeenCalledTimes(2);
    for (const call of stubs.pageService.update.mock.calls as any[]) {
      expect(call[3]).toEqual({ source: 'mcp', client: 'claude' });
    }
  });
});
