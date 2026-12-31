import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DropboxStorageController } from './dropbox-storage.controller';

// The actions apps/client/src/features/cloud-storage/storage-service.ts posts to.
const CLIENT_ACTIONS = [
  'resolve',
  'item',
  'children',
  'search',
  'preview',
  'content',
  'thumbnail',
];

describe('DropboxStorageController routes', () => {
  it('is mounted where the client posts', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, DropboxStorageController),
    ).toBe('integrations/dropbox');
  });

  it('exposes every action the file browser calls, as POST', () => {
    for (const action of CLIENT_ACTIONS) {
      const handler = (DropboxStorageController.prototype as any)[action];
      expect(typeof handler).toBe('function');
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(action);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
        RequestMethod.POST,
      );
    }
  });
});
