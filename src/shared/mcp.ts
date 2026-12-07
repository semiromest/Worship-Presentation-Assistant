/** Types shared by the local MCP server (main process) and the control window that runs its tools. */

export const MCP_SERVER_NAME = 'worship-presentation';
/** Fixed, because the address is saved in each AI app's own settings. */
export const MCP_PORT = 47821;

export const MCP_TOOL_NAMES = ['get_presentation', 'search_songs', 'get_scripture', 'list_templates', 'add_to_presentation'] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export type McpToolResult = { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

/** A tool call sent to the control window. Nothing may be changed after `deadline` (epoch ms). */
export interface McpToolRequest {
  id: string;
  tool: McpToolName;
  args: Record<string, unknown>;
  deadline: number;
}

export interface McpStatus {
  enabled: boolean;
  running: boolean;
  url: string;
  error?: 'port-in-use' | 'start-failed';
  /** The client that connected most recently in this session, e.g. "claude-code". */
  lastClient?: string;
  /** Epoch ms of the latest accepted request in this session. */
  lastActivity?: number;
}

/** AI apps the Settings page can connect with one click. */
export const MCP_CLIENT_IDS = ['claude-desktop', 'claude-code', 'codex'] as const;
export type McpClientId = (typeof MCP_CLIENT_IDS)[number];

export interface McpClientState {
  id: McpClientId;
  installed: boolean;
  /** This app's entry is in the client's settings. */
  connected: boolean;
  signIn: 'ok' | 'needed' | 'unknown';
  /** Its command was found, so it can be opened in a terminal window. */
  canOpen: boolean;
}

export interface McpClientResult {
  ok: boolean;
  error?: 'not-found' | 'config-unreadable' | 'server-off' | 'failed';
}

export const MCP_MAX_ITEMS = 50;
