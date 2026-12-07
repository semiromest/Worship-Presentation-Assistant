import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeDevice, diagnosePhoneAccess, RemoteAccessLog } from './remoteAccessLog';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

test('describeDevice names iPhones with their iOS version', () => {
  assert.equal(describeDevice(IPHONE), 'iPhone (iOS 17.5)');
  assert.equal(describeDevice('Mozilla/5.0 (Linux; Android 14; Pixel 8)'), 'Android 14');
  assert.equal(describeDevice(undefined), 'No browser info');
});

test('the log ignores loopback requests and keeps a bounded history', () => {
  const log = new RemoteAccessLog();
  log.record({ ip: '127.0.0.1', device: 'x', kind: 'page' });
  log.record({ ip: '::1', device: 'x', kind: 'page' });
  assert.equal(log.entries().length, 0);
  for (let i = 0; i < 60; i++) log.record({ ip: '::ffff:192.168.1.5', device: 'iPhone (iOS 17.5)', kind: 'api' });
  assert.equal(log.entries().length, 40);
  assert.equal(log.entries()[0].ip, '192.168.1.5');
});

test('no request at all points at the network, not the app', () => {
  const [finding] = diagnosePhoneAccess([]);
  assert.equal(finding.label, 'phoneRequests');
  assert.equal(finding.severity, 'warning');
  assert.match(finding.hint ?? '', /Wi-Fi Assist/);
});

test('a page without a live connection and a script crash are both reported', () => {
  const at = 1000;
  const findings = diagnosePhoneAccess([
    { at, ip: '192.168.1.5', device: 'iPhone (iOS 12.4)', kind: 'page' },
    { at, ip: '192.168.1.5', device: 'iPhone (iOS 12.4)', kind: 'script-error', detail: 'SyntaxError: Unexpected token' },
  ], at + 5000);
  const labels = findings.map(f => f.label);
  assert.deepEqual(labels, ['phoneRequests', 'phoneScriptError', 'phoneSocket']);
  assert.match(findings[1].detail, /SyntaxError/);
  assert.match(findings[1].hint ?? '', /Update iOS/);
});

test('a refused access key is reported until the phone gets in', () => {
  const entry = { at: 1, ip: '10.0.0.9', device: 'iPhone (iOS 18.1)' };
  assert.ok(diagnosePhoneAccess([{ ...entry, kind: 'unauthorized' }]).some(f => f.label === 'phoneUnauthorized'));
  const ok = diagnosePhoneAccess([{ ...entry, kind: 'unauthorized' }, { ...entry, kind: 'page' }, { ...entry, kind: 'socket' }]);
  assert.deepEqual(ok.map(f => f.label), ['phoneRequests']);
});
