// Settings → AI connection: lets Claude or Codex on this computer add slides through MCP.
// Off by default. "Connect" does the whole setup; no API key, file editing or commands.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, CircleCheck, Copy, ExternalLink, Link2, Loader2, LogIn, Plug, RefreshCw, SquareTerminal } from 'lucide-react';
import type { McpClientId, McpClientResult, McpClientState, McpStatus } from '../../shared/mcp';
import { playSfx } from '../sfx';
import { cn } from '../utils';
import SettingSwitch from './SettingSwitch';

const CARD = 'rounded-xl border border-white/10 bg-surface-raised p-4';
const BUTTON = 'inline-flex shrink-0 items-center justify-center gap-2 font-medium active:scale-[0.96] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';
const SECONDARY = cn('workspace-secondary-action', BUTTON);
const PRIMARY = cn('rounded-lg bg-blue-600 px-4 py-2 text-sm hover:bg-blue-500', BUTTON);

const CLIENTS: Record<McpClientId, { name: string; hint: string; next: string; download: string }> = {
  'claude-desktop': {
    name: 'Claude Desktop',
    hint: 'aiConnection.desktopHint',
    next: 'aiConnection.desktopNext',
    download: 'https://claude.com/download',
  },
  'claude-code': {
    name: 'Claude Code',
    hint: 'aiConnection.claudeCodeHint',
    next: 'aiConnection.claudeCodeNext',
    download: 'https://code.claude.com/docs/en/setup',
  },
  codex: {
    name: 'Codex',
    hint: 'aiConnection.codexHint',
    next: 'aiConnection.codexNext',
    download: 'https://openai.com/codex/',
  },
};

const ERRORS: Record<NonNullable<McpClientResult['error']>, string> = {
  'not-found': 'aiConnection.errorNotFound',
  'config-unreadable': 'aiConnection.errorConfig',
  'server-off': 'aiConnection.errorServer',
  failed: 'aiConnection.errorFailed',
};

type Action = 'connect' | 'disconnect' | 'sign-in' | 'start';

function ClientCard({ client, running, busy, disabled, error, waiting, onAction }: {
  client: McpClientState;
  running: boolean;
  busy: boolean;
  disabled: boolean;
  error?: string;
  /** The sign-in window is open. */
  waiting: boolean;
  onAction: (action: Action) => void;
}) {
  const { t } = useTranslation();
  const { name, hint, next, download } = CLIENTS[client.id];
  const ready = client.connected && running;
  const needsSignIn = ready && client.signIn === 'needed';
  const badge = !client.installed
    ? 'aiConnection.notFound'
    : needsSignIn ? 'aiConnection.signInNeeded'
      : ready ? 'aiConnection.ready'
        : 'aiConnection.notConnected';

  return (
    <section className={cn(CARD, 'space-y-3')} aria-label={name} aria-busy={busy} data-client={client.id}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold">{name}</h4>
            <span
              role="status"
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                needsSignIn ? 'bg-amber-500/15 text-amber-200' : ready ? 'bg-emerald-500/15 text-emerald-200' : 'bg-white/10 text-white/65'
              )}
            >
              {ready && !needsSignIn && <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />}
              {t(badge)}
            </span>
          </div>
          <p className="mt-1 text-sm leading-relaxed text-white/60">{t(hint)}</p>
        </div>

        {!client.installed ? (
          <a href={download} target="_blank" rel="noreferrer" aria-label={`${t('aiConnection.download')}: ${name}`} className={SECONDARY}>
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            {t('aiConnection.download')}
          </a>
        ) : !ready ? (
          <button type="button" disabled={disabled} onClick={() => onAction('connect')} aria-label={`${t('aiConnection.connect')}: ${name}`} className={PRIMARY}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
            {t('aiConnection.connect')}
          </button>
        ) : needsSignIn ? (
          <button type="button" disabled={disabled} onClick={() => onAction('sign-in')} aria-label={`${t('aiConnection.signIn')}: ${name}`} className={PRIMARY}>
            <LogIn className="h-4 w-4" aria-hidden="true" />
            {t('aiConnection.signIn')}
          </button>
        ) : client.canOpen ? (
          <button type="button" disabled={disabled} onClick={() => onAction('start')} aria-label={`${t('aiConnection.open')}: ${name}`} className={SECONDARY}>
            <SquareTerminal className="h-4 w-4" aria-hidden="true" />
            {t('aiConnection.open')}
          </button>
        ) : null}
      </div>

      {ready && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-3">
          <p className="min-w-0 flex-1 basis-60 text-sm leading-relaxed text-white/75">
            {t(needsSignIn ? (waiting ? 'aiConnection.signInWaiting' : 'aiConnection.signInHint') : next)}
          </p>
          <button type="button" disabled={disabled} onClick={() => onAction('disconnect')} aria-label={`${t('aiConnection.disconnect')}: ${name}`} className="text-sm text-white/55 underline-offset-4 hover:text-white hover:underline disabled:opacity-40">
            {t('aiConnection.disconnect')}
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    </section>
  );
}

function ExampleCard() {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    const ok = await window.electronAPI.writeClipboardText(t('aiConnection.example')).catch(() => false);
    playSfx(ok ? 'success' : 'error');
    if (!ok) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };

  return (
    <section className={cn(CARD, 'space-y-3')} aria-label={t('aiConnection.exampleTitle')}>
      <div>
        <h4 className="text-sm font-semibold">{t('aiConnection.exampleTitle')}</h4>
        <p className="mt-1 text-sm leading-relaxed text-white/60">{t('aiConnection.exampleHint')}</p>
      </div>
      <div className="flex items-start gap-2 rounded-lg border border-white/10 bg-black/25 p-3">
        <p dir="auto" className="min-w-0 flex-1 select-text text-sm leading-relaxed text-white/85">{t('aiConnection.example')}</p>
        <button type="button" onClick={() => void copy()} className={SECONDARY}>
          {copied ? <Check className="h-4 w-4 text-emerald-300" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
          <span aria-live="polite">{t(copied ? 'aiConnection.copied' : 'aiConnection.copy')}</span>
        </button>
      </div>
    </section>
  );
}

/** `active`: the page is visible. Looking for AI apps runs their commands, so it only happens then. */
export default function AiConnectionSettings({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [clients, setClients] = useState<McpClientState[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<McpClientId | 'server' | null>(null);
  const [changeFailed, setChangeFailed] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [clientError, setClientError] = useState<{ id: McpClientId; text: string } | null>(null);
  const [waiting, setWaiting] = useState<McpClientId | null>(null);
  const latestCheck = useRef(0);

  useEffect(() => {
    let alive = true;
    const unsubscribe = window.electronAPI?.onMcpStatus?.((next) => { if (alive) setStatus(next); });
    void window.electronAPI?.mcpGetStatus?.()
      .then((next) => { if (alive) setStatus((current) => current ?? next); })
      .catch(() => {});
    return () => { alive = false; unsubscribe?.(); };
  }, []);

  const refresh = useCallback(async () => {
    const check = ++latestCheck.current;
    setChecking(true);
    setCheckFailed(false);
    try {
      const next = await window.electronAPI.mcpListClients?.();
      if (next && check === latestCheck.current) setClients(next);
    } catch {
      if (check === latestCheck.current) setCheckFailed(true);
    } finally {
      if (check === latestCheck.current) setChecking(false);
    }
  }, []);

  const cancelCheck = useCallback(() => {
    latestCheck.current++;
    setChecking(false);
  }, []);

  // Coming back from the sign-in window updates the page without another click.
  useEffect(() => {
    if (!active) return;
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      cancelCheck();
    };
  }, [active, refresh, cancelCheck]);

  // Desktop only; the web version has no local server.
  if (!status) return null;

  const changeServer = async (enabled: boolean) => {
    if (busy) return;
    setBusy('server');
    setChangeFailed(false);
    try {
      const next = await window.electronAPI.mcpSetEnabled?.(enabled);
      if (next) setStatus(next);
    } catch {
      setChangeFailed(true);
      playSfx('error');
    } finally {
      setBusy(null);
    }
  };

  const runAction = async (id: McpClientId, action: Action) => {
    if (busy) return;
    setBusy(id);
    setClientError(null);
    let result: McpClientResult | undefined;
    try {
      const api = window.electronAPI;
      result =
        action === 'connect' ? await api.mcpConnectClient?.(id)
          : action === 'disconnect' ? await api.mcpDisconnectClient?.(id)
            : await api.mcpOpenClient?.(id, action);
    } catch {
      /* shown below */
    }
    if (result?.ok) {
      playSfx('success');
      setWaiting(action === 'sign-in' ? id : null);
    } else {
      playSfx('error');
      setClientError({ id, text: t(ERRORS[result?.error ?? 'failed'], { app: CLIENTS[id].name }) });
    }
    await refresh();
    setBusy(null);
  };

  const statusText = status.error
    ? t(status.error === 'port-in-use' ? 'aiConnection.portInUse' : 'aiConnection.startFailed')
    : !status.running
      ? t('aiConnection.off')
      : status.lastClient
        ? t('aiConnection.connected', { client: status.lastClient })
        : t('aiConnection.waiting');

  return (
    <>
      <section id="settings-item-ai-connection" tabIndex={-1} className={cn('settings-simple-card', CARD)} aria-label={t('aiConnection.title')} aria-busy={busy === 'server'}>
        <div className="settings-row flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-2">
            <Plug className={cn('h-4 w-4 shrink-0', status.running ? 'text-emerald-300' : 'text-white/55')} aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">{t('aiConnection.title')}</h3>
              <p className="text-sm leading-relaxed text-white/60">{t('aiConnection.description')}</p>
            </div>
          </div>
          <SettingSwitch checked={status.enabled} onCheckedChange={(next) => void changeServer(next)} label={t('aiConnection.title')} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p role="status" className={cn('text-sm', status.error ? 'text-amber-200' : status.running ? 'text-emerald-200' : 'text-white/60')}>
            {statusText}
          </p>
          {status.error && (
            <button type="button" disabled={!!busy} onClick={() => void changeServer(true)} className={SECONDARY}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {t('aiConnection.retry')}
            </button>
          )}
        </div>
        {changeFailed && <p role="alert" className="mt-2 text-sm text-red-300">{t('aiConnection.changeFailed')}</p>}
        <p className="mt-3 text-xs leading-relaxed text-white/60">{t('aiConnection.privacy')}</p>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <div className="min-w-0 flex-1 basis-60">
          <h4 className="font-semibold">{t('aiConnection.chooseTitle')}</h4>
          <p className="mt-1 text-sm leading-relaxed text-white/60">{t('aiConnection.chooseHint')}</p>
        </div>
        <button type="button" disabled={checking || !!busy} onClick={() => void refresh()} className={SECONDARY}>
          <RefreshCw className={cn('h-4 w-4', checking && 'animate-spin')} aria-hidden="true" />
          {t('aiConnection.refresh')}
        </button>
      </div>
      {checkFailed && <p role="alert" className="text-sm text-red-300">{t('aiConnection.checkFailed')}</p>}
      {!clients && checking && <p role="status" className="text-sm text-white/60">{t('aiConnection.checking')}</p>}
      {clients?.map((client) => (
        <ClientCard
          key={client.id}
          client={client}
          running={status.running}
          busy={busy === client.id}
          disabled={!!busy}
          error={clientError?.id === client.id ? clientError.text : undefined}
          waiting={waiting === client.id}
          onAction={(action) => void runAction(client.id, action)}
        />
      ))}

      {status.running && clients?.some((client) => client.connected) && <ExampleCard />}
    </>
  );
}
