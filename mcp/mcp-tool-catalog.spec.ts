import { MCP_TOOLS as CORE_CATALOG } from '../../core/workspace/mcp-tools.constants';
import {
  DEFAULT_MCP_TOOL_NAMES,
  MCP_TOOLS,
  MCP_TOOL_NAMES,
  WRITE_TOOLS,
  isMcpToolEnabled,
  isMcpToolName,
  resolveEnabledMcpToolNames,
} from './mcp-tool-catalog';

describe('MCP tool catalog', () => {
  it('implements exactly the tools the workspace catalog advertises', () => {
    // drift guard: core owns the product metadata, this module owns the tools
    expect(MCP_TOOL_NAMES).toEqual(CORE_CATALOG.map((tool) => tool.name));
  });

  it('derives wire definitions from the workspace catalog', () => {
    expect(MCP_TOOLS).toHaveLength(CORE_CATALOG.length);

    for (const [index, definition] of MCP_TOOLS.entries()) {
      const tool = CORE_CATALOG[index];
      expect(definition.name).toBe(tool.name);
      expect(definition.description).toBe(tool.description);
      expect(definition.inputSchema).toEqual(
        expect.objectContaining({ type: 'object' }),
      );
      // a schema is present for every advertised tool, never the fallback
      expect(
        Object.keys(
          (definition.inputSchema as { properties?: Record<string, unknown> })
            .properties ?? {},
        ).length > 0 ||
          ['list_spaces', 'get_current_user'].includes(tool.name),
      ).toBe(true);
    }
  });

  it('keeps tool names unique and defaults a subset of the catalog', () => {
    expect(new Set(MCP_TOOL_NAMES).size).toBe(MCP_TOOL_NAMES.length);
    expect(DEFAULT_MCP_TOOL_NAMES.length).toBeGreaterThan(0);
    expect(MCP_TOOL_NAMES).toEqual(
      expect.arrayContaining(DEFAULT_MCP_TOOL_NAMES),
    );
    expect(DEFAULT_MCP_TOOL_NAMES).toEqual(
      CORE_CATALOG.filter((tool) => tool.defaultEnabled).map(
        (tool) => tool.name,
      ),
    );
  });

  it('treats every write-scoped catalog tool as a write tool', () => {
    expect([...WRITE_TOOLS].sort()).toEqual(
      CORE_CATALOG.filter((tool) => tool.scope === 'write')
        .map((tool) => tool.name)
        .sort(),
    );
  });

  it('recognises catalog names only', () => {
    expect(isMcpToolName('get_page')).toBe(true);
    expect(isMcpToolName('not_a_tool')).toBe(false);
    expect(isMcpToolName(undefined)).toBe(false);
    expect(isMcpToolName(42)).toBe(false);
    expect(isMcpToolName('toString')).toBe(false);
  });

  describe('resolveEnabledMcpToolNames', () => {
    it('falls back to the default tools when the workspace has no selection', () => {
      expect(resolveEnabledMcpToolNames(undefined)).toEqual(
        DEFAULT_MCP_TOOL_NAMES,
      );
      expect(resolveEnabledMcpToolNames(null)).toEqual(DEFAULT_MCP_TOOL_NAMES);
      expect(resolveEnabledMcpToolNames({})).toEqual(DEFAULT_MCP_TOOL_NAMES);
    });

    it('keeps an explicit empty selection empty', () => {
      expect(resolveEnabledMcpToolNames({ mcpTools: [] })).toEqual([]);
    });

    it('returns the selection in catalog order and drops unknown names', () => {
      const enabled = resolveEnabledMcpToolNames({
        mcpTools: ['create_page', 'get_page', 'removed_tool', 7 as any],
      });

      expect(enabled).toEqual(['get_page', 'create_page']);
      expect(MCP_TOOL_NAMES.indexOf('get_page')).toBeLessThan(
        MCP_TOOL_NAMES.indexOf('create_page'),
      );
    });

    it('ignores duplicates', () => {
      expect(
        resolveEnabledMcpToolNames({ mcpTools: ['get_page', 'get_page'] }),
      ).toEqual(['get_page']);
    });
  });

  describe('isMcpToolEnabled', () => {
    it('treats unset settings as the defaults', () => {
      expect(isMcpToolEnabled(undefined, 'get_page')).toBe(true);
    });

    it('honours an explicit selection', () => {
      const settings = { mcpTools: ['get_page'] };
      expect(isMcpToolEnabled(settings, 'get_page')).toBe(true);
      expect(isMcpToolEnabled(settings, 'create_page')).toBe(false);
    });

    it('is false for unknown tools', () => {
      expect(isMcpToolEnabled({ mcpTools: ['get_page'] }, 'nope')).toBe(false);
    });
  });
});
