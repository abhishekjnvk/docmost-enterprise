import { UnfurlPattern } from '../../../core/integration/registry/integration-provider.interface';

// Mirrors the google_docs patterns in
// packages/editor-ext/src/lib/integration-link/integration-link-patterns.ts.
// Every pattern captures the file id in match[1]; the type names are shared with
// the client, which labels the card from them.
export const googleDrivePatterns: UnfurlPattern[] = [
  {
    type: 'google-doc',
    regex: /^https?:\/\/docs\.google\.com\/document\/d\/([\w-]+)/,
  },
  {
    type: 'google-sheet',
    regex: /^https?:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)/,
  },
  {
    type: 'google-slides',
    regex: /^https?:\/\/docs\.google\.com\/presentation\/d\/([\w-]+)/,
  },
  {
    type: 'google-form',
    regex: /^https?:\/\/docs\.google\.com\/forms\/d\/([\w-]+)/,
  },
  {
    type: 'google-drive-file',
    regex: /^https?:\/\/drive\.google\.com\/file\/d\/([\w-]+)/,
  },
];

export const GOOGLE_DRIVE_HOSTS = ['docs.google.com', 'drive.google.com'];

// The label the client shows for a native file, and the offline description.
export function googleFileLabel(mimeType: string | undefined): string {
  switch (mimeType) {
    case 'application/vnd.google-apps.document':
      return 'Google Doc';
    case 'application/vnd.google-apps.spreadsheet':
      return 'Google Sheet';
    case 'application/vnd.google-apps.presentation':
      return 'Google Slides';
    case 'application/vnd.google-apps.form':
      return 'Google Form';
    case 'application/vnd.google-apps.folder':
      return 'Google Drive folder';
    default:
      return 'Google Drive file';
  }
}
