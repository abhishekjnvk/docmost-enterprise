import { UnfurlPattern } from '../../../core/integration/registry/integration-provider.interface';

// Mirrors the slack patterns in
// packages/editor-ext/src/lib/integration-link/integration-link-patterns.ts.
// A message captures the channel in match[1] and the p-form timestamp in match[2].
export const slackPatterns: UnfurlPattern[] = [
  {
    type: 'slack-message',
    regex:
      /^https?:\/\/[a-z0-9-]+\.slack\.com\/archives\/([a-zA-Z0-9-]+)\/p(\d+)(?:\?thread_ts=[\d.]+&cid=[A-Za-z\d]+)?$/,
  },
  {
    type: 'slack-channel',
    regex: /^https?:\/\/[a-z0-9-]+\.slack\.com\/archives\/([a-zA-Z0-9-]+)\/?$/,
  },
];

// "p1738000000123456" is the message ts without its dot.
export function slackTs(digits: string): string {
  if (digits.length <= 10) return digits;
  return `${digits.slice(0, 10)}.${digits.slice(10)}`;
}

export function slackTeamHost(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
