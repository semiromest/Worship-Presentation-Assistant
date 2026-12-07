import fs from 'node:fs';
import path from 'node:path';
import { MCP_SERVER_NAME } from '../../shared/mcp';
import { MCP_INSTRUCTIONS, MCP_TOOLS } from './toolDefinitions';

// Claude Desktop can only start a local program, so a small script passes its messages
// to the app. The script uses what the system already has: nothing needs installing.

export interface BridgeScripts {
  powershell: string;
  perl: string;
}

export interface BridgeCommand {
  command: string;
  args: string[];
}

const SCRIPT_NAMES = { win32: 'bridge.ps1', darwin: 'bridge.pl' } as const;

/** How Claude Desktop starts the bridge, or null where Claude Desktop isn't supported. */
export function bridgeCommand(dir: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): BridgeCommand | null {
  if (platform === 'win32') {
    const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows';
    return {
      command: path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      // "Bypass" applies to this one process only; the system policy stays as it is.
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, SCRIPT_NAMES.win32)],
    };
  }
  if (platform === 'darwin') return { command: '/usr/bin/perl', args: [path.join(dir, SCRIPT_NAMES.darwin)] };
  return null;
}

export function writeBridgeFiles(
  dir: string,
  platform: NodeJS.Platform,
  scripts: BridgeScripts,
  url: string,
  version: string
): void {
  const files: Record<string, string> = {
    'url.txt': url,
    // The scripts add protocolVersion as the first property.
    'server.json': JSON.stringify({
      capabilities: { tools: {} },
      serverInfo: { name: MCP_SERVER_NAME, title: 'Worship Presentation Assistant', version },
      instructions: MCP_INSTRUCTIONS,
    }),
    'tools.json': JSON.stringify({ tools: MCP_TOOLS }),
  };
  if (platform === 'win32') files[SCRIPT_NAMES.win32] = scripts.powershell;
  if (platform === 'darwin') files[SCRIPT_NAMES.darwin] = scripts.perl;
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, content, 'utf8');
    fs.renameSync(temp, file);
  }
}
