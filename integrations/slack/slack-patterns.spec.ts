import { slackPatterns, slackTs } from './slack-patterns';

function match(url: string) {
  for (const pattern of slackPatterns) {
    const result = url.match(pattern.regex);
    if (result) return { type: pattern.type, match: result };
  }
  return null;
}

describe('slack patterns', () => {
  it('captures the channel and timestamp of a message permalink', () => {
    const result = match(
      'https://acme.slack.com/archives/C0123ABCD/p1738000000123456',
    );
    expect(result?.type).toBe('slack-message');
    expect(result?.match[1]).toBe('C0123ABCD');
    expect(slackTs(result!.match[2])).toBe('1738000000.123456');
  });

  it('accepts the thread query slack appends', () => {
    const result = match(
      'https://acme.slack.com/archives/C0123ABCD/p1738000000123456?thread_ts=1738000000.000100&cid=C0123ABCD',
    );
    expect(result?.type).toBe('slack-message');
  });

  it('captures a channel permalink', () => {
    const result = match('https://acme.slack.com/archives/C0123ABCD');
    expect(result).toMatchObject({ type: 'slack-channel' });
    expect(result?.match[1]).toBe('C0123ABCD');
  });

  it('keeps short timestamps unchanged', () => {
    expect(slackTs('1738000000')).toBe('1738000000');
  });

  it('ignores slack files links', () => {
    expect(match('https://acme.slack.com/files/U123/F456/report.pdf')).toBeNull();
  });
});
