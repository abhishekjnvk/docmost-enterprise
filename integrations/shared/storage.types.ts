// Shapes the client's cloud-storage feature already expects from
// `/integrations/<provider>/<action>`; see apps/client/src/features/cloud-storage.
export type StorageKind = 'file' | 'folder';

export type StorageItem = {
  provider: string;
  kind: StorageKind;
  itemId: string;
  name: string;
  webUrl: string;
  size?: number;
  mimeType?: string;
  modifiedAt?: string;
  modifiedBy?: string;
  parentPath?: string;
  hasThumbnail?: boolean;
};

export type StoragePage = {
  items: StorageItem[];
  nextCursor?: string;
};

// 'embed' renders a provider iframe, 'content' streams bytes we render ourselves.
export type StoragePreview =
  | { type: 'embed'; url: string }
  | { type: 'content'; contentType: string }
  | { type: 'unsupported' };

export type StorageBytes = {
  bytes: Buffer;
  contentType: string;
  name?: string;
};
