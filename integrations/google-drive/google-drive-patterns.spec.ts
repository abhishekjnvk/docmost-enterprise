import { googleDrivePatterns, googleFileLabel } from './google-drive-patterns';

function match(url: string) {
  for (const pattern of googleDrivePatterns) {
    const result = url.match(pattern.regex);
    if (result) return { type: pattern.type, match: result };
  }
  return null;
}

describe('google drive patterns', () => {
  it.each([
    ['https://docs.google.com/document/d/1AbC-d_1/edit', 'google-doc'],
    ['https://docs.google.com/spreadsheets/d/1AbC-d_2/edit#gid=0', 'google-sheet'],
    ['https://docs.google.com/presentation/d/1AbC-d_3/edit', 'google-slides'],
    ['https://docs.google.com/forms/d/1AbC-d_4/viewform', 'google-form'],
    ['https://drive.google.com/file/d/1AbC-d_5/view', 'google-drive-file'],
  ])('matches %s as %s', (url, type) => {
    const result = match(url);
    expect(result?.type).toBe(type);
    expect(result?.match[1]).toMatch(/^1AbC-d_/);
  });

  it('ignores other google hosts', () => {
    expect(match('https://calendar.google.com/calendar/u/0/r')).toBeNull();
  });

  it('labels every native file type', () => {
    expect(googleFileLabel('application/vnd.google-apps.document')).toBe('Google Doc');
    expect(googleFileLabel('application/vnd.google-apps.spreadsheet')).toBe('Google Sheet');
    expect(googleFileLabel('application/pdf')).toBe('Google Drive file');
  });
});
