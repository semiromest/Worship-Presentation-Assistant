import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

// Finds and runs the user's own "claude" and "codex" commands, unmodified.
// Arguments are always fixed text from this app, never input from a page or an AI model.

export interface RunResult {
  ok: boolean;
  stdout: string;
}

export interface CliHost {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
}

/** Folders where the official installers put their commands; apps don't always get the full PATH. */
function searchFolders({ platform, env, home }: CliHost): string[] {
  const fromPath = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':');
  const known =
    platform === 'win32'
      ? [path.join(home, '.local', 'bin'), env.APPDATA ? path.join(env.APPDATA, 'npm') : '']
      : [path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return [...new Set([...fromPath, ...known])].filter(
    // The Store alias folder can hold a "claude" that opens the desktop app instead of the command.
    (dir) => path.isAbsolute(dir) && !/[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(dir)
  );
}

export function findCli(name: 'claude' | 'codex', host: CliHost): string | null {
  const files = host.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const dir of searchFolders(host)) {
    for (const file of files) {
      const candidate = path.join(dir, file);
      // cmd.exe would expand or split on these characters even inside quotes.
      if (host.platform === 'win32' && /["%!\r\n]/.test(candidate)) continue;
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        if (host.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** npm-installed commands need "node", which is normally in the same folder. */
function childEnv(cli: string, host: CliHost): NodeJS.ProcessEnv {
  const key = Object.keys(host.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  const separator = host.platform === 'win32' ? ';' : ':';
  return { ...host.env, [key]: [path.dirname(cli), host.env[key]].filter(Boolean).join(separator) };
}

export function runCli(cli: string, args: readonly string[], host: CliHost, timeout = 20_000): Promise<RunResult> {
  // Node can't start .cmd files directly.
  const viaShell = host.platform === 'win32' && /\.cmd$/i.test(cli);
  const file = viaShell ? host.env.ComSpec ?? 'cmd.exe' : cli;
  const argv = viaShell ? ['/d', '/s', '/c', `""${cli}" ${args.join(' ')}"`] : [...args];
  return new Promise((resolve) => {
    const child = execFile(
      file,
      argv,
      { cwd: host.home, env: childEnv(cli, host), timeout, windowsHide: true, windowsVerbatimArguments: viaShell, maxBuffer: 1024 * 1024 },
      (error, stdout) => resolve({ ok: !error, stdout: String(stdout) })
    );
    child.stdin?.end();
  });
}

/** Opens a normal, visible terminal window, so the user signs in inside the official tool. */
export function openInTerminal(cli: string, args: readonly string[], host: CliHost, scriptDir: string): Promise<boolean> {
  const started = (file: string, argv: string[], verbatim = false) =>
    new Promise<boolean>((resolve) => {
      const child = spawn(file, argv, {
        cwd: host.home,
        env: { ...childEnv(cli, host), WPA_CLI: cli },
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
      });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    });

  if (host.platform === 'win32') {
    // Two shells parse this line, so a path with spaces or "&" can't be quoted safely in it.
    // Only the new window (/v:on) reads the path, from WPA_CLI, after its line has been parsed.
    const inner = ['"!WPA_CLI!"', ...args].join(' ');
    const line = `start "${path.basename(cli, path.extname(cli))}" cmd.exe /d /v:on /s /k "${inner}"`;
    return started(host.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], true);
  }
  if (host.platform === 'darwin') {
    const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    const script = path.join(scriptDir, 'open-terminal.command');
    fs.mkdirSync(scriptDir, { recursive: true });
    fs.writeFileSync(script, `#!/bin/bash\ncd ~\nexport PATH=${quote(path.dirname(cli))}:"$PATH"\nexec ${[cli, ...args].map(quote).join(' ')}\n`);
    fs.chmodSync(script, 0o700);
    return started('/usr/bin/open', ['-a', 'Terminal', script]);
  }
  return Promise.resolve(false);
}
