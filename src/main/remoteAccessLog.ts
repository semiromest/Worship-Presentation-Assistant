/**
 * What the phone actually did, seen from the computer.
 *
 * Local self-tests can pass while a phone still cannot connect. This log keeps
 * the last few requests that arrived from other devices, so diagnostics can say
 * whether the phone's request ever reached this computer, whether its access key
 * was missing, whether the page loaded but the live connection did not, and
 * whether the page's script crashed on the phone (old iOS Safari, for example).
 */

export type RemoteAccessKind = 'page' | 'unauthorized' | 'api' | 'socket' | 'socket-rejected' | 'script-error';

export interface RemoteAccessEntry {
  at: number;
  ip: string;
  device: string;
  kind: RemoteAccessKind;
  detail?: string;
}

const LIMIT = 40;

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return true;
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

/** Short, readable device name such as "iPhone (iOS 17.5)" from a User-Agent. */
export function describeDevice(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const ios = /(iPhone|iPad|iPod).*?OS (\d+)[_.](\d+)/.exec(ua);
  if (ios) return `${ios[1]} (iOS ${ios[2]}.${ios[3]})`;
  // iPadOS 13+ reports itself as a Mac; touch support is not visible here.
  if (/Macintosh/.test(ua) && /Mobile\//.test(ua)) return 'iPad';
  const android = /Android (\d+(?:\.\d+)?)/.exec(ua);
  if (android) return `Android ${android[1]}`;
  if (/Windows/.test(ua)) return 'Windows';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Linux/.test(ua)) return 'Linux';
  return ua ? 'Unknown device' : 'No browser info';
}

export const isAppleMobile = (device: string) => /^(iPhone|iPad|iPod)/.test(device);

export class RemoteAccessLog {
  private items: RemoteAccessEntry[] = [];

  record(entry: Omit<RemoteAccessEntry, 'at'> & { at?: number }): void {
    if (isLoopbackAddress(entry.ip)) return;
    this.items.push({ ...entry, ip: entry.ip.replace(/^::ffff:/, ''), at: entry.at ?? Date.now(), detail: entry.detail?.slice(0, 300) });
    if (this.items.length > LIMIT) this.items.splice(0, this.items.length - LIMIT);
  }

  entries(): RemoteAccessEntry[] { return [...this.items]; }

  clear(): void { this.items = []; }
}

export interface PhoneAccessFinding {
  label: string;
  pass: boolean;
  detail: string;
  severity: 'info' | 'warning' | 'error';
  hint?: string;
}

const ago = (at: number, now: number) => `${Math.max(0, Math.round((now - at) / 1000))} s ago`;

/** Turns the log into the diagnostics' findings, newest information first. */
export function diagnosePhoneAccess(entries: RemoteAccessEntry[], now = Date.now()): PhoneAccessFinding[] {
  const findings: PhoneAccessFinding[] = [];
  if (!entries.length) {
    findings.push({
      label: 'phoneRequests',
      pass: false,
      severity: 'warning',
      detail: 'No request from a phone has reached this computer since the app started',
      hint: 'Open the link on the phone, then run the check again. If still nothing arrives, the phone cannot reach this computer: '
        + 'make sure it is on the same Wi-Fi (not a guest network, not mobile data), turn off "Wi-Fi Assist" and any VPN or iCloud Private Relay on the iPhone, '
        + 'and check that the router does not isolate clients (AP/client isolation).',
    });
    return findings;
  }

  const last = entries[entries.length - 1];
  const devices = [...new Set(entries.map(e => `${e.device} ${e.ip}`))].slice(-3).join(', ');
  findings.push({
    label: 'phoneRequests',
    pass: true,
    severity: 'info',
    detail: `Requests arrived from: ${devices} (last ${ago(last.at, now)})`,
  });

  const byDevice = new Map<string, RemoteAccessEntry[]>();
  for (const entry of entries) byDevice.set(entry.ip, [...(byDevice.get(entry.ip) ?? []), entry]);

  for (const [ip, list] of byDevice) {
    const device = list[list.length - 1].device;
    const name = `${device} (${ip})`;
    const has = (kind: RemoteAccessKind) => list.some(e => e.kind === kind);
    const lastOf = (kind: RemoteAccessKind) => [...list].reverse().find(e => e.kind === kind);

    const scriptError = lastOf('script-error');
    if (scriptError) {
      findings.push({
        label: 'phoneScriptError',
        pass: false,
        severity: 'error',
        detail: `The remote page crashed on ${name}: ${scriptError.detail ?? 'unknown error'}`,
        hint: isAppleMobile(device) ? 'Update iOS (Settings > General > Software Update), or open the link in Safari instead of an in-app browser.' : 'Update the phone\'s browser and try again.',
      });
    }
    if (has('unauthorized') && !has('page') && !has('socket')) {
      findings.push({
        label: 'phoneUnauthorized',
        pass: false,
        severity: 'error',
        detail: `${name} reached the computer but without a valid access key`,
        hint: 'Scan the current QR code again; old bookmarks or a typed address without "?token=" are refused.',
      });
    }
    if (has('page') && !has('socket')) {
      const rejected = lastOf('socket-rejected');
      findings.push({
        label: 'phoneSocket',
        pass: false,
        severity: 'error',
        detail: rejected
          ? `${name} loaded the page but its live connection was refused (${rejected.detail ?? 'forbidden'})`
          : `${name} loaded the page but never opened the live connection`,
        hint: isAppleMobile(device)
          ? 'Close the tab and open the link again in Safari. Disable content blockers for this page and turn off Lockdown Mode or Private Relay if they are on.'
          : 'Reload the page; a proxy, content blocker or security app may be blocking WebSocket traffic.',
      });
    }
  }
  return findings;
}
