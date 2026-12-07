import type { NdiPortAck, NdiPortMessage, NdiPortTarget } from '../../shared/ndiStudio';
import { packedRowBytes } from '../../shared/pixelFormats';

/**
 * Received NDI video arrives over a MessagePort straight from the receiver process (main never copies
 * frames). The preload hands the port over as a window message { wpaNdiPort: target }; a newer port
 * (after a reload or a receiver restart) replaces the old one. Every message is acknowledged once its
 * handlers ran, which lets the receiver send the next (newest) frame.
 */
type Handler = (message: NdiPortMessage) => void;

const handlers = new Map<NdiPortTarget, Set<Handler>>();
const ports = new Map<NdiPortTarget, MessagePort>();
/** Main remembers a request and sends a new port whenever a receiver process starts. */
const requested = new Set<NdiPortTarget>();
let listening = false;

function valid(message: NdiPortMessage): boolean {
  return !!message && typeof message.source === 'string' && message.data instanceof Uint8Array &&
    Number.isInteger(message.width) && message.width > 0 && Number.isInteger(message.height) && message.height > 0 &&
    ['rgba', 'rgbx', 'bgra', 'bgrx', 'uyvy'].includes(message.format) && (message.format !== 'uyvy' || message.width % 2 === 0) &&
    message.data.byteLength === packedRowBytes(message.format, message.width) * message.height;
}

function onWindowMessage(event: MessageEvent): void {
  const target = (event.data as { wpaNdiPort?: unknown } | null)?.wpaNdiPort;
  if (event.source !== window || (target !== 'studio' && target !== 'control' && target !== 'slides')) return;
  const [port] = event.ports;
  if (!port) return;
  ports.get(target)?.close();
  ports.set(target, port);
  port.onmessage = (portEvent: MessageEvent<NdiPortMessage>) => {
    const message = portEvent.data;
    if (!message || typeof message.source !== 'string') return;
    if (valid(message)) {
      for (const fn of handlers.get(target) ?? []) {
        try { fn(message); } catch { /* one broken consumer must not stop the others */ }
      }
    }
    port.postMessage({ type: 'ack', source: message.source } satisfies NdiPortAck);
  };
}

/** Receives NDI port messages for `target`; the first subscriber asks main for the port. */
export function subscribeNdiPort(target: NdiPortTarget, handler: Handler): () => void {
  if (!listening) { listening = true; window.addEventListener('message', onWindowMessage); }
  let set = handlers.get(target);
  if (!set) { set = new Set(); handlers.set(target, set); }
  set.add(handler);
  if (!requested.has(target)) {
    requested.add(target);
    void window.electronAPI?.ndiConnect?.(target).catch(() => { requested.delete(target); });
  }
  return () => { set!.delete(handler); };
}
