import { UnfurlPattern } from '../../../core/integration/registry/integration-provider.interface';
import { escapeForRegex } from '../../../core/integration/utils/integration.utils';

// Mirrors packages/editor-ext/src/lib/integration-link/integration-link-patterns.ts
// so a URL the client turns into a card resolves to the same pattern here.
// Every pattern captures the issue key in match[1].
export const HOST_AGNOSTIC_PATTERNS: UnfurlPattern[] = [
  {
    type: 'jira-issue',
    regex:
      /^https?:\/\/(?![^?#]*(?:\/(?:\.|%2[eE]){1,2}(?:[\/?#]|$)|\\))[^\/]+\/browse\/([A-Za-z0-9]+-\d+)/,
  },
  {
    type: 'jira-issue',
    regex:
      /^https?:\/\/(?![^?#]*(?:\/(?:\.|%2[eE]){1,2}(?:[\/?#]|$)|\\))[^\/]+\/secure\/RapidBoard\.jspa\?(?:.*&)?selectedIssue=([A-Za-z0-9]+-\d+)/,
  },
  {
    type: 'jira-issue',
    regex:
      /^https?:\/\/(?![^?#]*(?:\/(?:\.|%2[eE]){1,2}(?:[\/?#]|$)|\\))[A-Za-z0-9-]+\.[Aa][Tt][Ll][Aa][Ss][Ss][Ii][Aa][Nn]\.[Nn][Ee][Tt]\/jira\/software(?:\/c)?\/projects\/[\w-]+\/boards\/\d+(?:\/\w+)?\?(?:.*&)?selectedIssue=([A-Za-z0-9]+-\d+)/,
  },
];

/**
 * A Jira Data Center install can live under a context path (/jira/browse/KEY-1).
 * Those links are only claimed once the site URL is known, so a random
 * `/some/path/browse/ABC-1` on an unrelated host is not mistaken for Jira.
 */
export function buildJiraPatterns(siteUrl?: string): UnfurlPattern[] {
  const base = siteUrl ? parseSiteUrl(siteUrl) : null;
  // Until the site is known only the plain /browse/ and board forms match.
  if (!base) return [...HOST_AGNOSTIC_PATTERNS];

  // Once it is, every path segment belongs to that one host: a context-path
  // install (/jira/browse/KEY-1) is claimed and other hosts are left alone.
  const prefix = escapeForRegex(
    `${base.protocol}//${base.hostname}${base.port ? `:${base.port}` : ''}${base.pathname.replace(/\/+$/, '')}`,
  );
  return [
    {
      type: 'jira-issue',
      regex: new RegExp(
        `${prefix}(?:\\/[^\\/?#]+)*?\\/browse\\/([A-Za-z0-9]+-\\d+)`,
        'i',
      ),
    },
    {
      type: 'jira-issue',
      regex: new RegExp(
        `${prefix}(?:\\/[^\\/?#]+)*?\\/secure\\/RapidBoard\\.jspa\\?(?:.*&)?selectedIssue=([A-Za-z0-9]+-\\d+)`,
        'i',
      ),
    },
    // A cloud board sits on the same host but under /jira/software.
    HOST_AGNOSTIC_PATTERNS[2],
  ];
}

export function parseSiteUrl(value: string): URL | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed;
  } catch {
    return null;
  }
}
