import { Injectable, Logger } from '@nestjs/common';
import { proxyFetch } from '../../../common/proxy-fetch';
import {
  ProviderApiError,
  TokenInvalidError,
  UnfurlForbiddenError,
  UnfurlResult,
} from '../../../core/integration/registry/integration-provider.interface';
import { encodeUnsafeText } from '../../../core/integration/utils/integration.utils';
import {
  StorageBytes,
  StorageItem,
  StorageKind,
  StoragePage,
  StoragePreview,
} from '../shared/storage.types';
import {
  RASTER_MIME_TYPES,
  coalesceText,
  extensionOf,
  mimeTypeFor,
} from '../shared/file-types';

const DROPBOX_RPC = 'https://api.dropboxapi.com/2';
const DROPBOX_CONTENT = 'https://content.dropboxapi.com/2';
const REQUEST_TIMEOUT_MS = 20_000;
// A page of the file browser, not a download manager.
const MAX_STORAGE_BYTES = 25 * 1024 * 1024;
const PAGE_LIMIT = 100;

type DropboxMetadata = {
  '.tag': 'file' | 'folder' | 'deleted';
  id?: string;
  name?: string;
  path_display?: string;
  path_lower?: string;
  size?: number;
  server_modified?: string;
  client_modified?: string;
};

@Injectable()
export class DropboxService {
  private readonly logger = new Logger(DropboxService.name);

  async getAccount(
    accessToken: string,
  ): Promise<{ id: string; displayName?: string }> {
    const data = await this.rpc<any>(
      accessToken,
      'users/get_current_account',
      null,
    );
    return {
      id: String(data?.account_id ?? ''),
      ...(data?.name?.display_name
        ? { displayName: String(data.name.display_name) }
        : {}),
    };
  }

  async resolve(accessToken: string, url: string): Promise<StorageItem> {
    const parsed = parseDropboxUrl(url);
    if (!parsed) {
      throw new ProviderApiError('Dropbox', 400, 'not a Dropbox link');
    }

    // Our own home links keep the item id in the query string.
    const storedId = parsed.searchParams.get('docmost_item_id');
    if (storedId) return this.item(accessToken, storedId);

    if (parsed.pathname.startsWith('/home') && !storedId) {
      throw new ProviderApiError('Dropbox', 400, 'link has no item id');
    }

    const shared = await this.rpc<any>(
      accessToken,
      'sharing/get_shared_link_metadata',
      { url },
    );
    const metadata = shared as DropboxMetadata;
    if (!metadata?.id) {
      throw new ProviderApiError('Dropbox', 400, 'shared link has no item id');
    }
    return toStorageItem(metadata);
  }

  async item(accessToken: string, itemId: string): Promise<StorageItem> {
    const metadata = await this.rpc<DropboxMetadata>(
      accessToken,
      'files/get_metadata',
      { path: normalizePath(itemId) },
    );
    return toStorageItem(metadata);
  }

  async children(
    accessToken: string,
    folderId?: string,
    cursor?: string,
  ): Promise<StoragePage> {
    const data = cursor
      ? await this.rpc<any>(accessToken, 'files/list_folder/continue', {
          cursor,
        })
      : await this.rpc<any>(accessToken, 'files/list_folder', {
          path: folderId ? normalizePath(folderId) : '',
          limit: PAGE_LIMIT,
          include_deleted: false,
        });
    return toPage(data);
  }

  async search(
    accessToken: string,
    query: string,
    cursor?: string,
  ): Promise<StoragePage> {
    const data = cursor
      ? await this.rpc<any>(accessToken, 'files/search/continue_v2', { cursor })
      : await this.rpc<any>(accessToken, 'files/search_v2', {
          query,
          options: { max_results: PAGE_LIMIT, file_status: { '.tag': 'active' } },
        });

    const entries: DropboxMetadata[] = Array.isArray(data?.matches)
      ? data.matches
          .map((match: any) => match?.metadata?.metadata)
          .filter((entry: unknown): entry is DropboxMetadata => !!entry)
      : [];
    return {
      items: entries
        .map((entry) => safeItem(entry))
        .filter((item): item is StorageItem => item !== null),
      ...(data?.has_more && data?.cursor ? { nextCursor: String(data.cursor) } : {}),
    };
  }

  async preview(accessToken: string, itemId: string): Promise<StoragePreview> {
    const metadata = await this.rpc<DropboxMetadata>(
      accessToken,
      'files/get_metadata',
      { path: normalizePath(itemId) },
    );

    const name = metadata.name ?? '';
    const mime = mimeTypeFor(name) ?? '';
    if (mime === 'application/pdf' || RASTER_MIME_TYPES.has(mime)) {
      return { type: 'content', contentType: mime };
    }
    // Dropbox Paper and HTML exports render through the client's table view.
    if (extensionOf(name) === 'paper' || mime === 'text/html') {
      return { type: 'content', contentType: 'text/html' };
    }
    return { type: 'unsupported' };
  }

  async content(accessToken: string, itemId: string): Promise<StorageBytes> {
    const path = normalizePath(itemId);
    const metadata = await this.rpc<DropboxMetadata>(
      accessToken,
      'files/get_metadata',
      { path },
    );
    const name = metadata.name ?? '';

    if (extensionOf(name) === 'paper') {
      const exported = await this.contentFetch(
        accessToken,
        'files/export',
        { path },
      );
      return { ...exported, name, contentType: 'text/html' };
    }

    const downloaded = await this.contentFetch(
      accessToken,
      'files/download',
      { path },
    );
    return {
      ...downloaded,
      name,
      contentType:
        downloaded.contentType && downloaded.contentType !== 'application/octet-stream'
          ? downloaded.contentType
          : (mimeTypeFor(name) ?? 'application/octet-stream'),
    };
  }

  async thumbnail(accessToken: string, itemId: string): Promise<StorageBytes> {
    const result = await this.contentFetch(
      accessToken,
      'files/get_thumbnail_v2',
      {
        resource: { '.tag': 'path', path: normalizePath(itemId) },
        format: { '.tag': 'jpeg' },
        size: { '.tag': 'w256h256' },
        mode: { '.tag': 'strict' },
      },
    );
    return { ...result, contentType: result.contentType ?? 'image/jpeg' };
  }

  /** A pasted Dropbox link becomes a file card when the account can see it. */
  async unfurl(accessToken: string, url: string): Promise<UnfurlResult> {
    const item = await this.resolve(accessToken, url);
    const isFolder = item.kind === 'folder';
    return {
      title: encodeUnsafeText(item.name || 'Dropbox item'),
      description: isFolder ? 'Dropbox folder' : 'Dropbox file',
      url,
      provider: 'dropbox',
      metadata: {
        name: item.name,
        kind: item.kind,
        ...(item.mimeType ? { mimeType: item.mimeType } : {}),
        ...(item.modifiedAt ? { updatedAt: item.modifiedAt } : {}),
      },
    };
  }

  private async rpc<T>(
    accessToken: string,
    method: string,
    body: unknown,
  ): Promise<T> {
    const response = await proxyFetch(`${DROPBOX_RPC}/${method}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body ?? {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status >= 300 && response.status < 400) {
      throw new ProviderApiError('Dropbox', 502, 'unexpected redirect');
    }
    if (response.status === 401) {
      throw new TokenInvalidError('Dropbox API error: 401 Unauthorized');
    }
    if (!response.ok) {
      throw await this.mapError(response);
    }
    return (await response.json()) as T;
  }

  // Content endpoints take their arguments in a header, not the body.
  private async contentFetch(
    accessToken: string,
    method: string,
    arg: unknown,
  ): Promise<StorageBytes> {
    const response = await proxyFetch(`${DROPBOX_CONTENT}/${method}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Dropbox-API-Arg': JSON.stringify(arg),
      },
      body: '',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status >= 300 && response.status < 400) {
      throw new ProviderApiError('Dropbox', 502, 'unexpected redirect');
    }
    if (response.status === 401) {
      throw new TokenInvalidError('Dropbox API error: 401 Unauthorized');
    }
    if (!response.ok) {
      throw await this.mapError(response);
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > MAX_STORAGE_BYTES) {
      throw new ProviderApiError('Dropbox', 502, 'file is too large to preview');
    }

    const contentType =
      response.headers.get('content-type')?.split(';')[0].trim() ??
      'application/octet-stream';
    return { bytes, contentType };
  }

  // Dropbox reports failures as JSON with an error_summary string.
  private async mapError(response: Response): Promise<Error> {
    const raw = await response.text().catch(() => '');
    const summary = readErrorSummary(raw);
    const retryAfter = parseRetryAfter(response.headers.get('retry-after'));

    if (response.status === 429) {
      return new ProviderApiError('Dropbox', 429, 'too many requests', retryAfter);
    }
    if (/not_found|path\/not_found/.test(summary)) {
      return new ProviderApiError('Dropbox', 404, summary);
    }
    if (
      /not_authorized|insufficient_scope|access_denied|no_permission|disabled_for_app/.test(
        summary,
      )
    ) {
      return new UnfurlForbiddenError(`Dropbox API error: ${summary}`);
    }
    if (response.status === 409) {
      return new ProviderApiError('Dropbox', 400, summary);
    }
    this.logger.debug(`Dropbox ${response.status}: ${summary}`);
    return new ProviderApiError('Dropbox', response.status, summary);
  }
}

function normalizePath(itemId: string): string {
  const value = itemId.trim();
  if (!value) throw new ProviderApiError('Dropbox', 400, 'missing item id');
  if (value.startsWith('id:') || value.startsWith('/')) return value;
  return `/${value}`;
}

function parseDropboxUrl(value: string): URL | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'dropbox.com' && host !== 'www.dropbox.com') return null;
    return parsed;
  } catch {
    return null;
  }
}

function toStorageItem(metadata: DropboxMetadata): StorageItem {
  const kind: StorageKind = metadata['.tag'] === 'folder' ? 'folder' : 'file';
  const path = metadata.path_display ?? '';
  const name = coalesceText(metadata.name, 1024) ?? 'Dropbox item';
  const item: StorageItem = {
    provider: 'dropbox',
    kind,
    itemId: metadata.id ?? '',
    name,
    webUrl: `https://www.dropbox.com/home${encodeDropboxPath(path)}`,
    ...(metadata.size !== undefined ? { size: metadata.size } : {}),
    ...(kind === 'file' && mimeTypeFor(name) ? { mimeType: mimeTypeFor(name)! } : {}),
    ...(metadata.server_modified
      ? { modifiedAt: new Date(metadata.server_modified).toISOString() }
      : metadata.client_modified
        ? { modifiedAt: new Date(metadata.client_modified).toISOString() }
        : {}),
    ...(path ? { parentPath: path.slice(0, path.lastIndexOf('/')) } : {}),
    ...(kind === 'file' ? { hasThumbnail: hasThumbnail(name) } : {}),
  };
  return item;
}

function safeItem(metadata: DropboxMetadata): StorageItem | null {
  if (!metadata?.id || metadata['.tag'] === 'deleted') return null;
  return toStorageItem(metadata);
}

function toPage(data: any): StoragePage {
  const entries: DropboxMetadata[] = Array.isArray(data?.entries) ? data.entries : [];
  return {
    items: entries
      .map((entry) => safeItem(entry))
      .filter((item): item is StorageItem => item !== null),
    ...(data?.has_more && data?.cursor ? { nextCursor: String(data.cursor) } : {}),
  };
}

function hasThumbnail(name: string): boolean {
  const mime = mimeTypeFor(name);
  return Boolean(mime && RASTER_MIME_TYPES.has(mime));
}

// Encode each segment but keep the leading slash that the home URL expects.
function encodeDropboxPath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function readErrorSummary(raw: string): string {
  try {
    const body = JSON.parse(raw);
    return String(body?.error_summary ?? body?.error ?? 'unknown_error').slice(0, 200);
  } catch {
    return raw.replace(/\s+/g, ' ').trim().slice(0, 200) || 'unknown_error';
  }
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (!Number.isFinite(seconds)) return undefined;
  return Math.min(120, Math.max(1, Math.round(seconds)));
}
