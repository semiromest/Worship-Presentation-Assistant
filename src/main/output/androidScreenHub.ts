import { generateKeyPairSync } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { hostname } from 'node:os';
import type { Adb } from '@yume-chan/adb';
import type { AdbDaemonWebUsbDevice, AdbDaemonWebUsbDeviceObserver } from '@yume-chan/adb-daemon-webusb';
import type { AdbScrcpyClient, AdbScrcpyOptionsLatest } from '@yume-chan/adb-scrcpy';
import type { ScrcpyMediaStreamPacket } from '@yume-chan/scrcpy';
import {
  ANDROID_CAPTURE, ANDROID_KEY_PREFIX, MODEL_NAME_PROPS, androidErrorCode, androidKey, phoneDisplayName, uniqueBySerial,
  type AndroidDeviceInfo, type AndroidScreenError, type AndroidScreenState, type AndroidScreenStatus,
} from '../../shared/androidScreen';
import type { PhoneVideoMessage } from '../../shared/phoneLink';
import type { EncodedTarget } from './dshowHub';
import { renameWithRetry } from '../atomicFile';

/**
 * Android phone screens over USB without adb.exe or the scrcpy app: Tango (MIT) speaks the ADB
 * protocol through the native `usb` module, pushes the bundled scrcpy-server to the phone and reads
 * its H.264 stream. One session per phone that some window needs (studio, control preview, slides);
 * packets are forwarded like a phone camera's.
 *
 * Must match the bundled server exactly: scrcpy-server refuses a client of another version.
 */
export const SCRCPY_SERVER_VERSION = '3.3.3';

export interface AndroidScreenHubOptions {
  /** Path of the bundled scrcpy-server file. */
  serverPath: string;
  /** Where this computer's ADB key (PKCS#8, DER) is kept; the phone remembers it after "Allow". */
  keyFile: string;
  onVideo: (target: EncodedTarget, message: PhoneVideoMessage) => void;
  onState: (state: AndroidScreenState) => void;
}

type Tango = {
  Adb: typeof import('@yume-chan/adb').Adb;
  AdbDaemonTransport: typeof import('@yume-chan/adb').AdbDaemonTransport;
  AdbScrcpyClient: typeof import('@yume-chan/adb-scrcpy').AdbScrcpyClient;
  AdbScrcpyOptionsLatest: typeof import('@yume-chan/adb-scrcpy').AdbScrcpyOptionsLatest;
  DefaultServerPath: string;
  WritableStream: typeof import('@yume-chan/stream-extra').WritableStream;
  ReadableStream: typeof import('@yume-chan/stream-extra').ReadableStream;
  observer: AdbDaemonWebUsbDeviceObserver;
};

interface Session {
  serial: string;
  closed: boolean;
  adb: Adb | null;
  client: AdbScrcpyClient<AdbScrcpyOptionsLatest<true>> | null;
  config: Uint8Array | null;
  frames: number;
  bytes: number;
  pts: number;
  lastReset: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryDelay: number;
  starting: boolean;
  status: AndroidScreenStatus;
}

const RETRY_MIN = 1500;
const RETRY_MAX = 10_000;
const RESET_INTERVAL = 2000;
const IDLE_STATUS: AndroidScreenStatus = { running: false, fps: 0, kbps: 0, width: 0, height: 0, error: null, detail: '' };

/** SPS/PPS before a keyframe's slices: every window's decoder can start on any keyframe. */
export function withConfig(config: Uint8Array | null, data: Uint8Array): Uint8Array {
  if (!config?.byteLength) return data;
  const out = new Uint8Array(config.byteLength + data.byteLength);
  out.set(config, 0);
  out.set(data, config.byteLength);
  return out;
}

export class AndroidScreenHub {
  private tango: Promise<Tango | null> | null = null;
  private loadError: 'usb' | 'server' | null = null;
  private server: Uint8Array | null = null;
  private names = new Map<string, string>();
  private plugged: AndroidDeviceInfo[] = [];
  private studio = new Set<string>();
  private previews = new Set<string>();
  private slides = new Set<string>();
  private readonly sessions = new Map<string, Session>();
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(private readonly opts: AndroidScreenHubOptions) {}

  getState(): AndroidScreenState {
    const statuses: Record<string, AndroidScreenStatus> = {};
    for (const [serial, s] of this.sessions) statuses[serial] = s.status;
    return { available: !this.loadError, reason: this.loadError, devices: this.devices(), statuses };
  }

  /** Starts watching USB for phones (first call) and returns what is plugged in. */
  async list(): Promise<AndroidScreenState> {
    await this.load();
    this.emit();
    return this.getState();
  }

  setStudioNeeds(serials: string[]): void { this.studio = new Set(serials); this.reconcile(); }
  setPreviews(serials: string[]): void { this.previews = new Set(serials.slice(0, 4)); this.reconcile(); }
  setSlideNeeds(serials: string[]): void { this.slides = new Set(serials); this.reconcile(); }

  wants(key: string): { studio: boolean; control: boolean } {
    const serial = key.startsWith(ANDROID_KEY_PREFIX) ? key.slice(ANDROID_KEY_PREFIX.length) : key;
    return { studio: this.studio.has(serial), control: this.previews.has(serial) };
  }

  /** A window's decoder has no keyframe: ask the phone to restart its encoder (throttled). */
  requestKeyframe(key: string): void {
    if (!key.startsWith(ANDROID_KEY_PREFIX)) return;
    const session = this.sessions.get(key.slice(ANDROID_KEY_PREFIX.length));
    const controller = session?.client?.controller;
    if (!session || !controller || !session.status.running) return;
    const now = Date.now();
    if (now - session.lastReset < RESET_INTERVAL) return;
    session.lastReset = now;
    controller.resetVideo().catch(() => { /* the next periodic keyframe comes within a second */ });
  }

  dispose(): void {
    this.disposed = true;
    this.studio.clear(); this.previews.clear(); this.slides.clear();
    this.reconcile();
    void this.tango?.then((t) => t?.observer.stop());
  }

  /** Phones plugged in now, by model name once one was opened. */
  private devices(): AndroidDeviceInfo[] {
    return this.plugged.map((d) => ({ serial: d.serial, name: this.names.get(d.serial) ?? d.name }));
  }

  private load(): Promise<Tango | null> {
    this.tango ??= (async () => {
      try {
        this.server = new Uint8Array(await fs.readFile(this.opts.serverPath));
      } catch {
        this.loadError = 'server';
        return null;
      }
      try {
        const usbModule = await import('usb');
        const WebUSB = usbModule.WebUSB ?? (usbModule as unknown as { default: typeof usbModule }).default.WebUSB;
        const [adb, webusb, scrcpyAdb, scrcpy, streams] = await Promise.all([
          import('@yume-chan/adb'), import('@yume-chan/adb-daemon-webusb'), import('@yume-chan/adb-scrcpy'),
          import('@yume-chan/scrcpy'), import('@yume-chan/stream-extra'),
        ]);
        const usb = new WebUSB({ allowAllDevices: true });
        const observer = await new webusb.AdbDaemonWebUsbDeviceManager(usb).trackDevices();
        const update = (list: readonly AdbDaemonWebUsbDevice[]) => {
          // The USB layer can report one phone twice (two handles for the same device on Windows): one row per serial.
          this.plugged = uniqueBySerial(list).map((d) => ({ serial: d.serial, name: this.names.get(d.serial) ?? (d.name || d.serial) }));
          this.reconcile(true);
        };
        observer.onListChange(update);
        update(observer.current);
        return {
          Adb: adb.Adb, AdbDaemonTransport: adb.AdbDaemonTransport,
          AdbScrcpyClient: scrcpyAdb.AdbScrcpyClient, AdbScrcpyOptionsLatest: scrcpyAdb.AdbScrcpyOptionsLatest,
          DefaultServerPath: scrcpy.DefaultServerPath, WritableStream: streams.WritableStream, ReadableStream: streams.ReadableStream,
          observer,
        };
      } catch (error) {
        console.warn('[android] USB unavailable:', error);
        this.loadError = 'usb';
        return null;
      }
    })();
    return this.tango;
  }

  private wanted(): Set<string> {
    return new Set([...this.studio, ...this.previews, ...this.slides]);
  }

  /** `plugged`: the USB list changed, so sessions waiting for their phone try again now. */
  private reconcile(plugged = false): void {
    const wanted = this.wanted();
    for (const [serial, session] of this.sessions) {
      if (!wanted.has(serial)) { void this.stop(session); this.sessions.delete(serial); }
    }
    for (const serial of wanted) {
      let session = this.sessions.get(serial);
      if (!session) {
        session = {
          serial, closed: false, adb: null, client: null, config: null, frames: 0, bytes: 0, pts: 0, lastReset: 0,
          retryTimer: null, retryDelay: RETRY_MIN, starting: false, status: { ...IDLE_STATUS },
        };
        this.sessions.set(serial, session);
        void this.start(session);
      } else if (plugged && !session.adb && !session.starting && this.plugged.some((d) => d.serial === serial)) {
        if (session.retryTimer) { clearTimeout(session.retryTimer); session.retryTimer = null; }
        void this.start(session);
      }
    }
    if (this.sessions.size && !this.statsTimer) this.statsTimer = setInterval(() => this.tick(), 1000);
    if (!this.sessions.size && this.statsTimer) { clearInterval(this.statsTimer); this.statsTimer = null; }
    this.emit();
  }

  private async start(session: Session): Promise<void> {
    if (session.starting || session.closed || this.disposed) return;
    session.starting = true;
    try {
      const tango = await this.load();
      if (session.closed) return;
      if (!tango || !this.server) {
        this.fail(session, this.loadError === 'server' ? 'server' : 'driver', this.loadError === 'usb' ? 'USB support failed to load' : '', false);
        return;
      }
      const device = tango.observer.current.find((d) => d.serial === session.serial);
      if (!device) { session.status = { ...IDLE_STATUS }; this.emit(); return; } // waits for the phone to be plugged in

      const connection = await device.connect();
      // The phone asks "Allow USB debugging?" the first time; say so if the answer takes a moment.
      const askTimer = setTimeout(() => { if (!session.closed) { session.status = { ...session.status, error: 'authorize', detail: '' }; this.emit(); } }, 700);
      let transport;
      try {
        transport = await tango.AdbDaemonTransport.authenticate({ serial: device.serial, connection, credentialStore: this.credentialStore() });
      } catch (error) {
        // A failed handshake leaves the USB connection open; release it so the next try can claim it.
        await connection.writable.close().catch(() => {});
        await connection.readable.cancel().catch(() => {});
        throw error;
      } finally {
        clearTimeout(askTimer);
      }
      const adb = new tango.Adb(transport);
      if (session.closed) { await adb.close().catch(() => {}); return; }
      session.adb = adb;
      // The name people know ("Redmi 13", "Galaxy S23"); ro.product.model is often a code ("24040RN64Y", "SM-S911B").
      const props = await Promise.all(MODEL_NAME_PROPS.map((p) => adb.getProp(p).catch(() => '')));
      const model = phoneDisplayName(props);
      if (model) { this.names.set(session.serial, model); this.plugged = this.devices(); this.emit(); }

      const server = this.server;
      await tango.AdbScrcpyClient.pushServer(adb, new tango.ReadableStream<Uint8Array>({ start(c) { c.enqueue(server); c.close(); } }));
      const options = new tango.AdbScrcpyOptionsLatest<true>({
        audio: false,
        control: true,
        clipboardAutosync: false,
        videoCodec: 'h264',
        maxSize: ANDROID_CAPTURE.maxSize,
        maxFps: ANDROID_CAPTURE.maxFps,
        videoBitRate: ANDROID_CAPTURE.videoBitRate,
        videoCodecOptions: `i-frame-interval=${ANDROID_CAPTURE.iFrameInterval}`,
      }, { version: SCRCPY_SERVER_VERSION });
      const client = await tango.AdbScrcpyClient.start(adb, tango.DefaultServerPath, options);
      if (session.closed) { await client.close().catch(() => {}); await adb.close().catch(() => {}); return; }
      session.client = client;
      void client.output.pipeTo(new tango.WritableStream<string>({ write: (line) => { if (line.trim()) console.info('[android]', line); } })).catch(() => {});
      void client.clipboard?.pipeTo(new tango.WritableStream<string>({ write: () => {} })).catch(() => {});

      const video = await client.videoStream;
      session.config = null;
      session.status = { ...IDLE_STATUS, width: video.width, height: video.height };
      this.emit();
      video.sizeChanged(({ width, height }) => { session.status = { ...session.status, width, height }; this.emit(); });
      const key = androidKey(session.serial);
      session.starting = false;
      await video.stream.pipeTo(new tango.WritableStream<ScrcpyMediaStreamPacket>({
        write: (packet) => {
          if (session.closed) return;
          if (packet.type === 'configuration') { session.config = packet.data; return; }
          const keyframe = packet.keyframe === true;
          const data = keyframe ? withConfig(session.config, packet.data) : packet.data;
          session.frames++;
          session.bytes += data.byteLength;
          session.pts = packet.pts !== undefined ? Number(packet.pts) : session.pts + 16_667;
          if (!session.status.running) { session.status = { ...session.status, running: true, error: null, detail: '' }; session.retryDelay = RETRY_MIN; this.emit(); }
          const message: PhoneVideoMessage = { key, codec: 'h264', width: video.width, height: video.height, keyframe, pts: session.pts, data };
          if (this.studio.has(session.serial)) this.opts.onVideo('studio', message);
          if (this.previews.has(session.serial)) this.opts.onVideo('control', message);
          if (this.slides.has(session.serial)) this.opts.onVideo('slides', message);
        },
      }));
      // The stream ended: the phone was unplugged, locked its ADB, or the server stopped.
      await this.teardown(session);
      if (!session.closed) this.retry(session, 'failed', 'The phone stopped sending its screen');
    } catch (error) {
      await this.teardown(session);
      if (session.closed) return;
      const code = androidErrorCode(error);
      const message = error instanceof Error ? error.message : String(error);
      console.warn('[android] session failed:', session.serial, message);
      this.retry(session, code, message.slice(0, 300));
    } finally {
      session.starting = false;
    }
  }

  /** Retries while the phone is plugged in (a busy or refused phone is tried again after a pause). */
  private retry(session: Session, code: AndroidScreenError, detail: string): void {
    if (!this.plugged.some((d) => d.serial === session.serial)) {
      session.status = { ...IDLE_STATUS }; // unplugged: it starts again when the phone comes back
      this.emit();
      return;
    }
    this.fail(session, code, detail, true);
  }

  private fail(session: Session, code: AndroidScreenError, detail: string, retry: boolean): void {
    session.status = { ...IDLE_STATUS, error: code, detail };
    this.emit();
    if (!retry || session.closed) return;
    if (session.retryTimer) clearTimeout(session.retryTimer);
    session.retryTimer = setTimeout(() => { session.retryTimer = null; void this.start(session); }, session.retryDelay);
    session.retryDelay = Math.min(RETRY_MAX, session.retryDelay * 2);
  }

  private async teardown(session: Session): Promise<void> {
    const { client, adb } = session;
    session.client = null;
    session.adb = null;
    await client?.close().catch(() => {});
    await adb?.close().catch(() => {});
  }

  private async stop(session: Session): Promise<void> {
    session.closed = true;
    if (session.retryTimer) clearTimeout(session.retryTimer);
    await this.teardown(session);
  }

  /** One RSA key for this computer, made on first use; the phone lists it as "WPA@<computer>". */
  private credentialStore() {
    const file = this.opts.keyFile;
    const name = `WPA@${hostname()}`.slice(0, 60);
    return {
      async generateKey() {
        const { privateKey } = generateKeyPairSync('rsa', {
          modulusLength: 2048, publicExponent: 65537,
          privateKeyEncoding: { type: 'pkcs8', format: 'der' },
          publicKeyEncoding: { type: 'spki', format: 'der' },
        });
        // Atomic: a half-written key would make every paired phone ask for "Allow" again.
        const temp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(temp, privateKey, { mode: 0o600 });
        await renameWithRetry(temp, file);
        return { buffer: new Uint8Array(privateKey), name };
      },
      async *iterateKeys() {
        // Only a missing file means "no key yet"; any other error must not lead to a new key replacing the trusted one.
        const stored = await fs.readFile(file).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (stored?.byteLength) yield { buffer: new Uint8Array(stored), name };
      },
    };
  }

  private tick(): void {
    let changed = false;
    for (const s of this.sessions.values()) {
      if (!s.status.running && !s.frames) continue;
      s.status = { ...s.status, fps: s.frames, kbps: Math.round((s.bytes * 8) / 1000) };
      s.frames = 0; s.bytes = 0;
      changed = true;
    }
    if (changed) this.emit();
  }

  private emit(): void { this.opts.onState(this.getState()); }
}
