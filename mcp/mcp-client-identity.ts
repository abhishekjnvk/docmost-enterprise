import type { PageEditSource } from '../../collaboration/page-edit-source';

/** MCP clients the page history UI knows how to label. */
export type McpClient = 'claude' | 'chatgpt' | 'cursor' | 'vscode';

// Order matters: Cursor reports a VS Code style user agent, so it is matched
// before the generic editor patterns.
const CLIENT_PATTERNS: ReadonlyArray<readonly [McpClient, RegExp]> = [
  ['claude', /claude|anthropic/i],
  ['chatgpt', /chatgpt|openai/i],
  ['cursor', /cursor/i],
  ['vscode', /visual studio code|vs-?code/i],
];

/**
 * Work out which MCP client is talking to us from any available hint, such as
 * the `clientInfo.name` sent on initialize or the request user agent.
 */
export function resolveMcpClient(
  ...hints: Array<string | undefined | null>
): McpClient | undefined {
  for (const hint of hints) {
    if (typeof hint !== 'string' || !hint.trim()) continue;
    for (const [client, pattern] of CLIENT_PATTERNS) {
      if (pattern.test(hint)) return client;
    }
  }
  return undefined;
}

/**
 * Stable identity for one client connection. A token or key belongs to a single
 * MCP client, so remembering the identity we saw on initialize is enough to
 * attribute the later tool calls of a stateless HTTP transport.
 */
export function mcpClientKey(
  authContext: any,
  workspaceId: string,
  userId: string,
): string | null {
  const grantId = authContext?.oauth?.grantId;
  if (grantId) return `oauth:${grantId}`;

  const apiKeyId = authContext?.apiKey?.id;
  if (apiKeyId) return `key:${apiKeyId}`;

  if (!workspaceId || !userId) return null;
  return `user:${workspaceId}:${userId}`;
}

export function mcpEditSource(client?: McpClient): PageEditSource {
  return client ? { source: 'mcp', client } : { source: 'mcp' };
}

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 1000;

/**
 * Remembers which MCP client a connection identified itself as. Small, bounded
 * and self-expiring: a miss only costs the generic "MCP" badge.
 */
export class McpClientRegistry {
  private readonly entries = new Map<
    string,
    { client: McpClient; expiresAt: number }
  >();

  constructor(
    private readonly ttlMs = DEFAULT_TTL_MS,
    private readonly maxEntries = DEFAULT_MAX_ENTRIES,
  ) {}

  remember(key: string, client: McpClient, now = Date.now()): void {
    if (!key) return;
    this.entries.delete(key);
    this.entries.set(key, { client, expiresAt: now + this.ttlMs });
    this.prune(now);
  }

  recall(key: string, now = Date.now()): McpClient | undefined {
    if (!key) return undefined;
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.client;
  }

  get size(): number {
    return this.entries.size;
  }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
    // Map keeps insertion order: the front holds the stalest entries.
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
