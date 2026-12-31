import { MCP_TOOLS as MCP_TOOL_CATALOG } from '../../core/workspace/mcp-tools.constants';

/**
 * The MCP tool surface this server implements.
 *
 * `TOOL_INPUT_SCHEMAS` below is the single source of truth for tool names: a
 * tool exists only if it has a schema here, so nothing can be advertised to
 * clients without its arguments. The workspace catalog in core supplies the
 * human-facing metadata (group, description, default state, read/write scope),
 * and `mcp-tool-catalog.spec.ts` fails if the two lists ever drift apart.
 */

type JsonSchema = {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
};

const PAGE_ID = {
  pageId: { type: 'string', description: 'Page ID or slug ID.' },
} satisfies Record<string, unknown>;

/**
 * Input schema for every tool this server implements. The keys double as the
 * authoritative tool list, so a tool cannot be advertised without its arguments.
 */
const TOOL_INPUT_SCHEMAS = {
  search_pages: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      spaceId: { type: 'string' },
    },
    required: ['query'],
  },
  get_page: {
    type: 'object',
    properties: { ...PAGE_ID },
    required: ['pageId'],
  },
  list_pages: {
    type: 'object',
    properties: {
      spaceId: { type: 'string' },
      limit: { type: 'number' },
    },
    required: ['spaceId'],
  },
  list_child_pages: {
    type: 'object',
    properties: { ...PAGE_ID },
    required: ['pageId'],
  },
  search_in_page: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      query: { type: 'string', description: 'Text to look for, case-insensitive.' },
      limit: { type: 'number', description: 'Maximum matches, default 20.' },
    },
    required: ['pageId', 'query'],
  },
  read_page_sections: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      sections: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Heading titles to read. Omit to get the outline of the page instead.',
      },
    },
    required: ['pageId'],
  },
  get_page_schema: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      pageId: {
        type: 'string',
        description: 'Optional page ID to also return its current outline.',
      },
    },
  },
  search_attachments: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      spaceId: { type: 'string' },
    },
    required: ['query'],
  },
  list_page_attachments: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      limit: { type: 'number' },
    },
    required: ['pageId'],
  },
  get_attachment: {
    type: 'object',
    properties: { attachmentId: { type: 'string' } },
    required: ['attachmentId'],
  },
  update_page: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      title: { type: 'string' },
      content: { type: 'string', description: 'Markdown body.' },
      operation: { type: 'string', enum: ['replace', 'append', 'prepend'] },
    },
    required: ['pageId'],
  },
  edit_page: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      edits: {
        type: 'array',
        description:
          'Edits applied in order, then saved once. Each edit is one of: ' +
          '{type:"replace_text", find, replace, all?}, ' +
          '{type:"replace_section", heading, markdown}, ' +
          '{type:"insert_after", anchor, markdown}, ' +
          '{type:"append", markdown}.',
        items: { type: 'object' },
      },
    },
    required: ['pageId', 'edits'],
  },
  move_page: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      parentPageId: { type: 'string' },
      position: { type: 'string' },
    },
    required: ['pageId', 'position'],
  },
  move_page_to_space: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      spaceId: { type: 'string' },
    },
    required: ['pageId', 'spaceId'],
  },
  upload_attachment: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      fileName: { type: 'string', description: 'File name including extension.' },
      contentBase64: { type: 'string', description: 'Base64 file content.' },
      mimeType: { type: 'string' },
    },
    required: ['pageId', 'fileName', 'contentBase64'],
  },
  create_page: {
    type: 'object',
    properties: {
      spaceId: { type: 'string' },
      title: { type: 'string', description: 'Use "# Title" lines for headings.' },
      content: { type: 'string', description: 'Markdown body.' },
      parentPageId: { type: 'string' },
    },
    required: ['spaceId', 'title'],
  },
  duplicate_page: {
    type: 'object',
    properties: { ...PAGE_ID },
    required: ['pageId'],
  },
  copy_page_to_space: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      spaceId: { type: 'string' },
    },
    required: ['pageId', 'spaceId'],
  },
  get_comments: {
    type: 'object',
    properties: { ...PAGE_ID },
    required: ['pageId'],
  },
  create_comment: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      content: { type: 'string' },
      parentCommentId: { type: 'string' },
    },
    required: ['pageId', 'content'],
  },
  update_comment: {
    type: 'object',
    properties: {
      commentId: { type: 'string' },
      content: { type: 'string' },
    },
    required: ['commentId', 'content'],
  },
  list_labels: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      limit: { type: 'number' },
      cursor: { type: 'string' },
    },
  },
  add_page_labels: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      names: { type: 'array', items: { type: 'string' } },
    },
    required: ['pageId', 'names'],
  },
  remove_page_labels: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      names: { type: 'array', items: { type: 'string' } },
    },
    required: ['pageId', 'names'],
  },
  list_spaces: {
    type: 'object',
    properties: {},
  },
  get_space: {
    type: 'object',
    properties: { spaceId: { type: 'string', description: 'Space ID or slug.' } },
    required: ['spaceId'],
  },
  create_space: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      slug: { type: 'string' },
      description: { type: 'string' },
    },
    required: ['name'],
  },
  update_space: {
    type: 'object',
    properties: {
      spaceId: { type: 'string' },
      name: { type: 'string' },
      slug: { type: 'string' },
      description: { type: 'string' },
    },
    required: ['spaceId'],
  },
  list_templates: {
    type: 'object',
    properties: { spaceId: { type: 'string' } },
  },
  get_template: {
    type: 'object',
    properties: { templateId: { type: 'string' } },
    required: ['templateId'],
  },
  list_bases: {
    type: 'object',
    properties: {
      spaceId: { type: 'string', description: 'Limit the search to one space.' },
      query: { type: 'string', description: 'Match the base title.' },
      limit: { type: 'number' },
    },
  },
  get_base: {
    type: 'object',
    properties: { ...PAGE_ID },
    required: ['pageId'],
  },
  list_base_rows: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      limit: { type: 'number' },
      cursor: { type: 'string' },
      filter: {
        type: 'object',
        description: 'Base filter tree, same shape the web app sends.',
      },
    },
    required: ['pageId'],
  },
  get_base_row: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      rowId: { type: 'string' },
    },
    required: ['pageId', 'rowId'],
  },
  create_base: {
    type: 'object',
    properties: {
      spaceId: { type: 'string' },
      pageId: { type: 'string' },
      parentPageId: { type: 'string' },
      name: { type: 'string' },
      description: { type: 'string' },
      icon: { type: 'string' },
      template: {
        type: 'string',
        enum: ['kanban', 'calendar', 'timeline', 'form'],
      },
    },
  },
  create_base_property: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      name: { type: 'string' },
      type: {
        type: 'string',
        enum: [
          'text',
          'number',
          'select',
          'status',
          'multiSelect',
          'date',
          'person',
          'file',
          'page',
          'relation',
          'checkbox',
          'url',
          'email',
          'createdAt',
          'createdBy',
          'lastEditedAt',
          'lastEditedBy',
          'formula',
          'longText',
        ],
      },
      typeOptions: {
        type: 'object',
        description: 'Property specific options, e.g. select choices.',
      },
    },
    required: ['pageId', 'name', 'type'],
  },
  update_base_property: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      propertyId: { type: 'string' },
      name: { type: 'string' },
      type: { type: 'string' },
      typeOptions: { type: 'object' },
    },
    required: ['pageId', 'propertyId'],
  },
  create_base_rows: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      rows: {
        type: 'array',
        description:
          'Rows to add. Each entry maps property IDs to cell values.',
        items: { type: 'object' },
      },
    },
    required: ['pageId', 'rows'],
  },
  update_base_rows: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      rows: {
        type: 'array',
        description: 'Entries of {rowId, cells} to update.',
        items: { type: 'object' },
      },
    },
    required: ['pageId', 'rows'],
  },
  create_base_view: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      name: { type: 'string' },
      type: {
        type: 'string',
        enum: ['table', 'kanban', 'calendar', 'timeline', 'form'],
      },
      config: { type: 'object' },
    },
    required: ['pageId', 'name'],
  },
  update_base_view: {
    type: 'object',
    properties: {
      ...PAGE_ID,
      viewId: { type: 'string' },
      name: { type: 'string' },
      type: { type: 'string' },
      config: { type: 'object' },
      position: { type: 'string' },
    },
    required: ['pageId', 'viewId'],
  },
  get_current_user: {
    type: 'object',
    properties: {},
  },
  list_workspace_members: {
    type: 'object',
    properties: { limit: { type: 'number' } },
  },
} as const satisfies Record<string, JsonSchema>;

export type McpToolName = keyof typeof TOOL_INPUT_SCHEMAS;

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const EMPTY_INPUT_SCHEMA: JsonSchema = { type: 'object', properties: {} };

/** The workspace catalog the settings page renders. */
export const WORKSPACE_TOOL_CATALOG = MCP_TOOL_CATALOG;

/** Wire definitions advertised to MCP clients, derived from the catalog. */
export const MCP_TOOLS: McpToolDefinition[] = MCP_TOOL_CATALOG.map((tool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema:
    TOOL_INPUT_SCHEMAS[tool.name as McpToolName] ?? EMPTY_INPUT_SCHEMA,
}));

export const CATALOG_TOOL_NAMES = new Set<string>(
  MCP_TOOL_CATALOG.map((tool) => tool.name),
);

/** Derived from the catalog so a new write tool can never miss its scope check. */
export const WRITE_TOOLS = new Set<string>(
  MCP_TOOL_CATALOG.filter((tool) => tool.scope === 'write').map(
    (tool) => tool.name,
  ),
);

export const MCP_TOOL_NAMES = Object.keys(
  TOOL_INPUT_SCHEMAS,
) as McpToolName[];

export const DEFAULT_MCP_TOOL_NAMES: McpToolName[] = MCP_TOOL_CATALOG.filter(
  (tool) => tool.defaultEnabled,
)
  .map((tool) => tool.name)
  .filter(isMcpToolName);

export interface McpToolSettings {
  mcpTools?: string[];
}

export function isMcpToolName(name: unknown): name is McpToolName {
  return (
    typeof name === 'string' &&
    Object.prototype.hasOwnProperty.call(TOOL_INPUT_SCHEMAS, name)
  );
}

/**
 * Tools a workspace's AI assistants may use.
 *
 * A workspace without an explicit selection gets every default-enabled tool.
 * A saved selection keeps catalog order and silently drops unknown names, so a
 * removed tool never blocks the rest.
 */
export function resolveEnabledMcpToolNames(
  settings?: McpToolSettings | null,
): McpToolName[] {
  const configured = settings?.mcpTools;
  if (!Array.isArray(configured)) {
    return [...DEFAULT_MCP_TOOL_NAMES];
  }

  const wanted = new Set(
    configured.filter((name): name is string => typeof name === 'string'),
  );
  return MCP_TOOL_NAMES.filter((name) => wanted.has(name));
}

export function isMcpToolEnabled(
  settings: McpToolSettings | null | undefined,
  toolName: unknown,
): boolean {
  return (
    isMcpToolName(toolName) &&
    resolveEnabledMcpToolNames(settings).includes(toolName)
  );
}
