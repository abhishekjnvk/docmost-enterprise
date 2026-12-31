import { UnfurlPattern } from '../../../core/integration/registry/integration-provider.interface';

// Mirrors the dropbox pattern in
// packages/editor-ext/src/lib/integration-link/integration-link-patterns.ts.
// Share links carry no ids in the URL, so the item is resolved through the API.
export const dropboxPatterns: UnfurlPattern[] = [
  {
    type: 'dropbox-item',
    regex:
      /^https:\/\/(?:www\.)?dropbox\.com\/(?:home(?:[/?#]|$)|scl\/(?:fi|fo)\/|s\/|sh\/)/,
  },
];

export const DROPBOX_HOSTS = ['dropbox.com', 'www.dropbox.com'];

export function isDropboxHost(hostname: string): boolean {
  return DROPBOX_HOSTS.includes(hostname.toLowerCase());
}
