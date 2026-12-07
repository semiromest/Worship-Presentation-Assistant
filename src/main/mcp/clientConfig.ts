import { MCP_SERVER_NAME } from '../../shared/mcp';
import type { BridgeCommand } from './bridgeFiles';

// Text-level edits of the AI apps' own settings files. Each function changes only this
// app's entry and returns null when nothing needs to change. Anything that can't be
// understood safely throws ConfigError, and the file is then left alone.

export class ConfigError extends Error {}

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value);

// ─── Claude Desktop (JSON) ──────────────────────────────────────────────────

function parseDesktop(text: string): { config: JsonObject; servers: JsonObject } {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let config: unknown = {};
  if (body.trim()) {
    try {
      config = JSON.parse(body);
    } catch {
      throw new ConfigError('not valid JSON');
    }
  }
  if (!isObject(config)) throw new ConfigError('not a JSON object');
  const servers = config.mcpServers ?? {};
  if (!isObject(servers)) throw new ConfigError('"mcpServers" is not an object');
  return { config, servers };
}

const sameEntry = (entry: unknown, expected: BridgeCommand) =>
  isObject(entry) && entry.command === expected.command && JSON.stringify(entry.args) === JSON.stringify(expected.args);

export function hasDesktopEntry(text: string, expected: BridgeCommand): boolean {
  return sameEntry(parseDesktop(text).servers[MCP_SERVER_NAME], expected);
}

export function addDesktopEntry(text: string, expected: BridgeCommand): string | null {
  const { config, servers } = parseDesktop(text);
  if (sameEntry(servers[MCP_SERVER_NAME], expected)) return null;
  return JSON.stringify({ ...config, mcpServers: { ...servers, [MCP_SERVER_NAME]: expected } }, null, 2) + '\n';
}

export function removeDesktopEntry(text: string): string | null {
  const { config, servers } = parseDesktop(text);
  if (!(MCP_SERVER_NAME in servers)) return null;
  const rest = { ...servers };
  delete rest[MCP_SERVER_NAME];
  return JSON.stringify({ ...config, mcpServers: rest }, null, 2) + '\n';
}

// ─── Claude Code (read only; the claude command itself makes the changes) ───

export function claudeCodeUrl(text: string): string | null {
  try {
    const { servers } = parseDesktop(text);
    const entry = servers[MCP_SERVER_NAME];
    if (!isObject(entry)) return null;
    return typeof entry.url === 'string' ? entry.url : '';
  } catch {
    return null;
  }
}

// ─── Codex (TOML) ───────────────────────────────────────────────────────────

const HEADER = /^\s*\[/;
const SECTION = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*["']?${MCP_SERVER_NAME}["']?\\s*\\]\\s*(#.*)?$`);
const SUBSECTION = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*["']?${MCP_SERVER_NAME}["']?\\s*\\.`);
const URL_LINE = /^\s*url\s*=\s*(["'])(.*?)\1\s*(#.*)?$/;

interface CodexFile {
  lines: string[];
  /** Line range of our table, header included; null when it isn't there. */
  section: { start: number; end: number } | null;
}

function parseCodex(text: string): CodexFile {
  // Headers inside multi-line strings and inline tables need a real TOML parser; don't guess.
  if (/"""|'''/.test(text)) {
    if (text.includes(MCP_SERVER_NAME)) throw new ConfigError('multi-line strings');
  }
  const lines = text.split('\n');
  if (lines.some((line) => /^\s*(mcp_servers|"mcp_servers"|'mcp_servers')\s*[=.]/.test(line) || /^\s*\[\s*["']mcp_servers["']/.test(line))) {
    throw new ConfigError('unsupported mcp_servers layout');
  }
  // [mcp_servers] followed by worship-presentation = { … } or worship-presentation.url = …
  if (lines.some((line) => new RegExp(`^\\s*["']?${MCP_SERVER_NAME}["']?\\s*[=.]`).test(line))) {
    throw new ConfigError('unsupported entry layout');
  }
  const starts = lines.flatMap((line, index) => (SECTION.test(line.trimEnd()) ? [index] : []));
  if (starts.length > 1) throw new ConfigError('duplicate entry');
  if (!starts.length) {
    if (lines.some((line) => SUBSECTION.test(line))) throw new ConfigError('incomplete entry');
    return { lines, section: null };
  }
  const next = lines.findIndex((line, index) => index > starts[0] && HEADER.test(line));
  return { lines, section: { start: starts[0], end: next < 0 ? lines.length : next } };
}

function codexUrl({ lines, section }: CodexFile): { index: number; url: string } | null {
  if (!section) return null;
  for (let index = section.start + 1; index < section.end; index++) {
    const match = URL_LINE.exec(lines[index].trimEnd());
    if (match) return { index, url: match[2] };
  }
  return null;
}

export function hasCodexEntry(text: string, url: string): boolean {
  const file = parseCodex(text);
  if (codexUrl(file)?.url !== url || !file.section) return false;
  return !file.lines.slice(file.section.start, file.section.end).some((line) => /^\s*enabled\s*=\s*false\b/.test(line));
}

export function addCodexEntry(text: string, url: string): string | null {
  const file = parseCodex(text);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  if (!file.section) {
    const gap = !text ? '' : text.endsWith('\n') ? eol : eol + eol;
    return `${text}${gap}[mcp_servers.${MCP_SERVER_NAME}]${eol}url = "${url}"${eol}`;
  }
  if (hasCodexEntry(text, url)) return null;
  const current = codexUrl(file);
  // An entry of the same name that starts a program instead belongs to someone else.
  if (!current) throw new ConfigError('entry has no url');
  const lines = [...file.lines];
  const ending = (line: string) => (line.endsWith('\r') ? '\r' : '');
  lines[current.index] = `url = "${url}"${ending(lines[current.index])}`;
  for (let index = file.section.start + 1; index < file.section.end; index++) {
    if (/^\s*enabled\s*=\s*false\b/.test(lines[index])) lines[index] = `enabled = true${ending(lines[index])}`;
  }
  return lines.join('\n');
}

export function removeCodexEntry(text: string): string | null {
  const { lines, section } = parseCodex(text);
  if (!section) return null;
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    // Codex adds sub-tables such as [mcp_servers.<name>.tools.x]; alone they would be an invalid entry.
    if (HEADER.test(line)) skipping = SECTION.test(line.trimEnd()) || SUBSECTION.test(line);
    if (!skipping) kept.push(line);
  }
  return kept.join('\n').replace(/(\r?\n){3,}$/, '$1');
}
