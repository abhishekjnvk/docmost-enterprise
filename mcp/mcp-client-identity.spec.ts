import {
  McpClientRegistry,
  mcpClientKey,
  mcpEditSource,
  resolveMcpClient,
} from './mcp-client-identity';

describe('resolveMcpClient', () => {
  it.each([
    ['claude-code/2.0.1', 'claude'],
    ['Claude Desktop', 'claude'],
    ['anthropic-claude', 'claude'],
    ['ChatGPT-Connector/1.2', 'chatgpt'],
    ['openai-mcp/0.3', 'chatgpt'],
    ['Cursor/0.42.3 (darwin arm64)', 'cursor'],
    ['Visual Studio Code/1.94', 'vscode'],
    ['vscode-mcp/1.0', 'vscode'],
  ])('maps %s to %s', (hint, expected) => {
    expect(resolveMcpClient(hint)).toBe(expected);
  });

  it('prefers Cursor over the VS Code agent it embeds', () => {
    expect(resolveMcpClient('cursor vscode/1.9')).toBe('cursor');
  });

  it('uses later hints when earlier ones are unknown', () => {
    expect(resolveMcpClient('node/22', undefined, 'Claude Desktop')).toBe(
      'claude',
    );
  });

  it('returns nothing for unknown or empty hints', () => {
    expect(resolveMcpClient()).toBeUndefined();
    expect(resolveMcpClient(undefined, null, '', '   ')).toBeUndefined();
    expect(resolveMcpClient('curl/8.7.1')).toBeUndefined();
  });
});

describe('mcpClientKey', () => {
  it('keys OAuth requests by grant', () => {
    expect(mcpClientKey({ oauth: { grantId: 'g1' } }, 'w1', 'u1')).toBe(
      'oauth:g1',
    );
  });

  it('keys API keys by key id', () => {
    expect(mcpClientKey({ apiKey: { id: 'k1' } }, 'w1', 'u1')).toBe('key:k1');
  });

  it('falls back to the workspace user for a plain session', () => {
    expect(mcpClientKey({ authType: 'access' }, 'w1', 'u1')).toBe('user:w1:u1');
  });

  it('has no key without ids', () => {
    expect(mcpClientKey({}, '', '')).toBeNull();
  });
});

describe('mcpEditSource', () => {
  it('labels a known client', () => {
    expect(mcpEditSource('claude')).toEqual({
      source: 'mcp',
      client: 'claude',
    });
  });

  it('falls back to plain MCP', () => {
    expect(mcpEditSource()).toEqual({ source: 'mcp' });
  });
});

describe('McpClientRegistry', () => {
  it('remembers and recalls a client', () => {
    const registry = new McpClientRegistry();

    registry.remember('oauth:g1', 'cursor');
    expect(registry.recall('oauth:g1')).toBe('cursor');
  });

  it('expires entries after the ttl', () => {
    const registry = new McpClientRegistry(1000);

    registry.remember('k', 'claude', 5_000);
    expect(registry.recall('k', 5_500)).toBe('claude');
    expect(registry.recall('k', 6_000)).toBeUndefined();
    expect(registry.size).toBe(0);
  });

  it('refreshes the ttl when the client reconnects', () => {
    const registry = new McpClientRegistry(1000);

    registry.remember('k', 'claude', 0);
    registry.remember('k', 'chatgpt', 900);
    expect(registry.recall('k', 1_500)).toBe('chatgpt');
    expect(registry.size).toBe(1);
  });

  it('evicts the stalest entry when full', () => {
    const registry = new McpClientRegistry(10_000, 2);

    registry.remember('a', 'claude', 0);
    registry.remember('b', 'cursor', 10);
    registry.remember('c', 'vscode', 20);

    expect(registry.size).toBe(2);
    expect(registry.recall('a', 30)).toBeUndefined();
    expect(registry.recall('b', 30)).toBe('cursor');
    expect(registry.recall('c', 30)).toBe('vscode');
  });

  it('ignores empty keys', () => {
    const registry = new McpClientRegistry();

    registry.remember('', 'claude');
    expect(registry.recall('')).toBeUndefined();
    expect(registry.size).toBe(0);
  });
});
