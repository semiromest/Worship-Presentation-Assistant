/**
 * Live stream settings and stream keys, in userData/live-stream.json. Keys are encrypted with the OS
 * keychain (Electron safeStorage: DPAPI on Windows, Keychain on macOS) and never sent to a renderer.
 * Without OS encryption keys are kept for this session only, never written in plain text.
 */
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import {
  DEFAULT_LIVE_SETTINGS, defaultVertical, isLivePlatform, keyHint, MAX_LIVE_DESTINATIONS, normalizeLiveSettings, validKey, validServer,
  type LiveDestination, type LiveDestinationInput, type LiveStreamSettings,
} from '../../shared/liveStream';
import { renameWithRetry } from '../atomicFile';

export interface SecretCipher {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

type Stored = { settings?: unknown; keys?: Record<string, string> };

export type LiveSettingsPatch = Partial<Pick<LiveStreamSettings, 'source' | 'quality' | 'encoder' | 'videoKbps' | 'ffmpegPath' | 'verticalLayout'>>;

export class LiveStreamStore {
  private settings: LiveStreamSettings = DEFAULT_LIVE_SETTINGS;
  /** Decrypted keys by destination id (main process memory only). */
  private readonly keys = new Map<string, string>();
  /** Encrypted keys as stored. */
  private sealed: Record<string, string> = {};
  private loaded: Promise<void> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string, private readonly cipher: SecretCipher) {}

  /** Keys survive a restart (OS encryption is available). */
  get persistsKeys(): boolean { return this.cipher.available(); }

  load(): Promise<void> {
    return (this.loaded ??= (async () => {
      let stored: Stored = {};
      try { stored = JSON.parse(await fs.readFile(this.file, 'utf8')) as Stored; } catch { /* first run or unreadable */ }
      const settings = normalizeLiveSettings(stored.settings);
      this.sealed = stored.keys && typeof stored.keys === 'object' ? { ...stored.keys } : {};
      for (const d of settings.destinations) {
        const sealed = this.sealed[d.id];
        let key: string | null = null;
        if (typeof sealed === 'string' && this.cipher.available()) {
          try { key = validKey(this.cipher.decrypt(Buffer.from(sealed, 'base64'))); } catch { /* other user or machine */ }
        }
        if (key) this.keys.set(d.id, key);
        d.hasKey = !!key;
        d.keyHint = key ? keyHint(key) : null;
      }
      this.settings = settings;
    })());
  }

  get(): LiveStreamSettings {
    return { ...this.settings, destinations: this.settings.destinations.map((d) => ({ ...d })) };
  }

  key(id: string): string | null { return this.keys.get(id) ?? null; }

  async update(patch: LiveSettingsPatch): Promise<LiveStreamSettings> {
    await this.load();
    this.settings = normalizeLiveSettings({ ...this.settings, ...patch, destinations: this.settings.destinations });
    await this.save();
    return this.get();
  }

  /** Adds or changes a destination. Throws on invalid input (the renderer validates first). */
  async saveDestination(input: LiveDestinationInput): Promise<LiveDestination> {
    await this.load();
    if (!input || !isLivePlatform(input.platform)) throw new Error('Invalid platform');
    const server = validServer(input.platform, input.server);
    if (!server) throw new Error('Invalid server address');
    const existing = typeof input.id === 'string' ? this.settings.destinations.find((d) => d.id === input.id) : undefined;
    if (!existing && this.settings.destinations.length >= MAX_LIVE_DESTINATIONS) throw new Error('Too many destinations');
    let key: string | null = null;
    if (typeof input.key === 'string' && input.key.trim()) {
      key = validKey(input.key);
      if (!key) throw new Error('Invalid stream key');
    }
    const id = existing?.id ?? crypto.randomUUID();
    if (key) {
      this.keys.set(id, key);
      if (this.cipher.available()) this.sealed[id] = this.cipher.encrypt(key).toString('base64');
    }
    const stored = this.keys.get(id) ?? null;
    const destination: LiveDestination = {
      id,
      platform: input.platform,
      name: typeof input.name === 'string' ? input.name.trim().slice(0, 60) : '',
      server,
      enabled: input.enabled !== false,
      vertical: typeof input.vertical === 'boolean' ? input.vertical
        : existing && existing.platform === input.platform ? existing.vertical : defaultVertical(input.platform),
      hasKey: !!stored,
      keyHint: stored ? keyHint(stored) : null,
    };
    this.settings = {
      ...this.settings,
      destinations: existing
        ? this.settings.destinations.map((d) => (d.id === id ? destination : d))
        : [...this.settings.destinations, destination],
    };
    await this.save();
    return { ...destination };
  }

  async removeDestination(id: string): Promise<void> {
    await this.load();
    this.settings = { ...this.settings, destinations: this.settings.destinations.filter((d) => d.id !== id) };
    this.keys.delete(id);
    delete this.sealed[id];
    await this.save();
  }

  private save(): Promise<void> {
    const destinations = this.settings.destinations.map(({ hasKey: _h, keyHint: _k, ...rest }) => rest);
    const keys: Record<string, string> = {};
    for (const d of this.settings.destinations) if (this.sealed[d.id]) keys[d.id] = this.sealed[d.id];
    const body = JSON.stringify({ settings: { ...this.settings, destinations }, keys }, null, 2);
    // Writes are queued so two quick changes cannot interleave.
    this.writing = this.writing.catch(() => {}).then(async () => {
      const tmp = `${this.file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, body, { mode: 0o600 });
      await renameWithRetry(tmp, this.file);
    });
    return this.writing;
  }
}
