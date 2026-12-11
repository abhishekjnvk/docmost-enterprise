import { AttachmentRepo } from '@docmost/db/repos/attachment/attachment.repo';
import { StorageService } from '../../integrations/storage/storage.service';
import { AttachmentType } from '../../core/attachment/attachment.constants';
import { getAttachmentFolderPath } from '../../core/attachment/attachment.utils';
import { sanitizeFileName } from '../../common/helpers';
import { v7 as uuid7 } from 'uuid';

const MIME_TO_EXT: Record<string, { ext: string; mime: string }> = {
  'image/png': { ext: '.png', mime: 'image/png' },
  'image/jpeg': { ext: '.jpg', mime: 'image/jpeg' },
  'image/jpg': { ext: '.jpg', mime: 'image/jpeg' },
  'image/gif': { ext: '.gif', mime: 'image/gif' },
  'image/webp': { ext: '.webp', mime: 'image/webp' },
  'image/svg+xml': { ext: '.svg', mime: 'image/svg+xml' },
  'image/bmp': { ext: '.bmp', mime: 'image/bmp' },
  'image/tiff': { ext: '.tiff', mime: 'image/tiff' },
};

export async function uploadImportedImage(opts: {
  storageService: StorageService;
  attachmentRepo: AttachmentRepo;
  buffer: Buffer;
  contentType?: string;
  baseName: string;
  workspaceId: string;
  spaceId: string;
  pageId: string;
  userId: string;
}): Promise<string> {
  const normalizedMime = (opts.contentType ?? 'image/png').toLowerCase().trim();
  const mapped = MIME_TO_EXT[normalizedMime] ?? {
    ext: '.png',
    mime: normalizedMime.startsWith('image/') ? normalizedMime : 'image/png',
  };

  const attachmentId = uuid7();
  const safeBase = sanitizeFileName(opts.baseName) || 'image';
  const fileName = `${safeBase}${mapped.ext}`;
  const storageFilePath = `${getAttachmentFolderPath(
    AttachmentType.File,
    opts.workspaceId,
  )}/${attachmentId}/${fileName}`;

  await opts.storageService.upload(storageFilePath, opts.buffer);

  await opts.attachmentRepo.insertAttachment({
    id: attachmentId,
    type: AttachmentType.File,
    filePath: storageFilePath,
    fileName,
    fileSize: opts.buffer.length,
    mimeType: mapped.mime,
    fileExt: mapped.ext,
    creatorId: opts.userId,
    workspaceId: opts.workspaceId,
    pageId: opts.pageId,
    spaceId: opts.spaceId,
  });

  return `/api/files/${attachmentId}/${encodeURIComponent(fileName)}`;
}
