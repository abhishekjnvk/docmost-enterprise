import { Injectable } from '@nestjs/common';
import {
  ProviderAccount,
  ProviderApiError,
  UnfurlForbiddenError,
  UnfurlResult,
} from '../../../core/integration/registry/integration-provider.interface';
import { providerApiFetch } from '../../../core/integration/utils/provider-fetch';
import {
  encodeUnsafeText,
  toProviderAccount,
} from '../../../core/integration/utils/integration.utils';
import { googleFileLabel } from './google-drive-patterns';

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const USERINFO_API = 'https://openidconnect.googleapis.com/v1/userinfo';

const FILE_FIELDS = [
  'id',
  'name',
  'mimeType',
  'modifiedTime',
  'size',
  'webViewLink',
  'owners(displayName,emailAddress)',
  'lastModifyingUser(displayName,photoLink)',
].join(',');

@Injectable()
export class GoogleDriveService {
  async getAccount(accessToken: string): Promise<ProviderAccount> {
    const response = await providerApiFetch('Google Drive', USERINFO_API, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = await response.json();
    return toProviderAccount({
      id: data?.sub,
      displayName: data?.name,
      username: data?.email,
    });
  }

  /**
   * Drive answers 404 both for a missing file and for one the token cannot see,
   * which is exactly the "no card" outcome UnfurlForbiddenError produces.
   */
  async unfurlFile(
    accessToken: string,
    fileId: string,
    url: string,
  ): Promise<UnfurlResult> {
    const params = new URLSearchParams({
      fields: FILE_FIELDS,
      supportsAllDrives: 'true',
    });
    let data: any;
    try {
      const response = await providerApiFetch(
        'Google Drive',
        `${DRIVE_API}/${encodeURIComponent(fileId)}?${params.toString()}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      data = await response.json();
    } catch (error) {
      if (error instanceof ProviderApiError && error.status === 404) {
        throw new UnfurlForbiddenError('Google Drive file is not accessible');
      }
      throw error;
    }

    const label = googleFileLabel(data?.mimeType);
    const owner: string | undefined =
      data?.owners?.[0]?.displayName ?? data?.owners?.[0]?.emailAddress;
    const description = owner ? `${label} · ${owner}` : label;

    return {
      title: encodeUnsafeText(String(data?.name ?? label)),
      description: encodeUnsafeText(description),
      url,
      provider: 'google_docs',
      ...(data?.lastModifyingUser?.displayName
        ? { author: encodeUnsafeText(String(data.lastModifyingUser.displayName)) }
        : owner
          ? { author: encodeUnsafeText(owner) }
          : {}),
      ...(data?.lastModifyingUser?.photoLink
        ? { authorAvatarUrl: String(data.lastModifyingUser.photoLink) }
        : {}),
      metadata: {
        ...(data?.mimeType ? { mimeType: String(data.mimeType) } : {}),
        ...(data?.modifiedTime ? { updatedAt: String(data.modifiedTime) } : {}),
        ...(data?.size ? { size: String(data.size) } : {}),
        kind: data?.mimeType === 'application/vnd.google-apps.folder' ? 'folder' : 'file',
      },
    };
  }
}
