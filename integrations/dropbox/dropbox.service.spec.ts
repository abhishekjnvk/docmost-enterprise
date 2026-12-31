import { proxyFetch } from '../../../common/proxy-fetch';
import { ProviderApiError, TokenInvalidError } from '../../../core/integration/registry/integration-provider.interface';
import { DropboxService } from './dropbox.service';

jest.mock('../../../common/proxy-fetch', () => ({
  proxyFetch: jest.fn(),
}));

const mockFetch = proxyFetch as unknown as jest.Mock;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function route(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): void {
  mockFetch.mockImplementation(async (url: string, init: RequestInit) =>
    handler(url, init),
  );
}

const fileMetadata = {
  '.tag': 'file',
  id: 'id:abc123',
  name: 'Report.pdf',
  path_display: '/Docs/Report.pdf',
  size: 1234,
  server_modified: '2026-01-02T03:04:05Z',
};

describe('DropboxService', () => {
  const service = new DropboxService();

  beforeEach(() => {
    mockFetch.mockReset();
  });

  it('resolves our own home links through the stored item id', async () => {
    route(() => json(fileMetadata));

    const item = await service.resolve(
      'token',
      'https://www.dropbox.com/home?docmost_item_id=id%3Aabc123',
    );

    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://api.dropboxapi.com/2/files/get_metadata',
    );
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      path: 'id:abc123',
    });
    expect(item).toMatchObject({
      provider: 'dropbox',
      kind: 'file',
      itemId: 'id:abc123',
      name: 'Report.pdf',
      mimeType: 'application/pdf',
      size: 1234,
      hasThumbnail: false,
    });
  });

  it('resolves a share link through the sharing api', async () => {
    route(() => json({ ...fileMetadata, name: 'Shared.xlsx' }));

    const item = await service.resolve(
      'token',
      'https://www.dropbox.com/scl/fi/xyz/Shared.xlsx?rlkey=key',
    );

    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://api.dropboxapi.com/2/sharing/get_shared_link_metadata',
    );
    expect(item.name).toBe('Shared.xlsx');
  });

  it('rejects a non-dropbox link before any request', async () => {
    await expect(
      service.resolve('token', 'https://example.com/home'),
    ).rejects.toBeInstanceOf(ProviderApiError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('pages a folder and reports the cursor', async () => {
    route(() =>
      json({
        entries: [
          fileMetadata,
          { ...fileMetadata, '.tag': 'deleted', id: 'id:gone' },
          {
            '.tag': 'folder',
            id: 'id:folder',
            name: 'Docs',
            path_display: '/Docs',
          },
        ],
        has_more: true,
        cursor: 'cursor-2',
      }),
    );

    const page = await service.children('token', 'id:root');

    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://api.dropboxapi.com/2/files/list_folder',
    );
    expect(page.items.map((item) => item.itemId)).toEqual([
      'id:abc123',
      'id:folder',
    ]);
    expect(page.items[1].kind).toBe('folder');
    expect(page.nextCursor).toBe('cursor-2');
  });

  it('continues a folder listing from a cursor', async () => {
    route(() => json({ entries: [], has_more: false }));

    const page = await service.children('token', undefined, 'cursor-2');

    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://api.dropboxapi.com/2/files/list_folder/continue',
    );
    expect(page.items).toEqual([]);
    expect(page.nextCursor).toBeUndefined();
  });

  it('flattens search matches', async () => {
    route(() =>
      json({
        matches: [{ metadata: { metadata: fileMetadata } }],
        has_more: false,
      }),
    );

    const page = await service.search('token', 'report');

    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://api.dropboxapi.com/2/files/search_v2',
    );
    expect(page.items).toHaveLength(1);
  });

  it('offers byte previews for pdf and raster files only', async () => {
    route(() => json(fileMetadata));
    await expect(service.preview('token', 'id:abc123')).resolves.toEqual({
      type: 'content',
      contentType: 'application/pdf',
    });

    route(() => json({ ...fileMetadata, name: 'notes.zip' }));
    await expect(service.preview('token', 'id:abc123')).resolves.toEqual({
      type: 'unsupported',
    });
  });

  it('streams file bytes with the metadata mime when the header is generic', async () => {
    route((url) => {
      if (url.endsWith('/files/get_metadata')) return json(fileMetadata);
      return new Response(Buffer.from('%PDF-1.4'), {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'Dropbox-API-Result': JSON.stringify(fileMetadata),
        },
      });
    });

    const bytes = await service.content('token', 'id:abc123');

    expect(bytes.contentType).toBe('application/pdf');
    expect(bytes.bytes.byteLength).toBeGreaterThan(0);
    expect(mockFetch.mock.calls[1][0]).toBe(
      'https://content.dropboxapi.com/2/files/download',
    );
    expect(
      JSON.parse(String(mockFetch.mock.calls[1][1].headers['Dropbox-API-Arg'])),
    ).toEqual({ path: 'id:abc123' });
  });

  it('asks for a jpeg thumbnail through the content host', async () => {
    route(
      () =>
        new Response(Buffer.from('jpeg'), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        }),
    );

    const bytes = await service.thumbnail('token', 'id:abc123');

    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://content.dropboxapi.com/2/files/get_thumbnail_v2',
    );
    const arg = JSON.parse(
      String(mockFetch.mock.calls[0][1].headers['Dropbox-API-Arg']),
    );
    expect(arg.size).toEqual({ '.tag': 'w256h256' });
    expect(bytes.contentType).toBe('image/jpeg');
  });

  it('maps a revoked token and a missing path', async () => {
    route(() => json({ error_summary: 'invalid_access_token/' }, 401));
    await expect(service.item('token', 'id:abc')).rejects.toBeInstanceOf(
      TokenInvalidError,
    );

    route(() =>
      json({ error_summary: 'path/not_found/..' }, 409),
    );
    await expect(service.item('token', 'id:abc')).rejects.toMatchObject({
      status: 404,
    });
  });
});
