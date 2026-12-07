#!/usr/bin/env node
/**
 * Puts scrcpy-server (Apache-2.0, Genymobile) into resources/scrcpy-server/ for the built-in Android
 * phone screen (src/main/output/androidScreenHub.ts); electron-builder ships it as
 * resources/scrcpy-server. The app pushes it to the phone over its own ADB connection, so users
 * install neither adb nor scrcpy.
 *
 *   node scripts/fetch-scrcpy-server.cjs           # download if missing or changed (npm run build does this)
 *   node scripts/fetch-scrcpy-server.cjs --check   # only verify, exit 1 when missing
 *
 * The version must equal SCRCPY_SERVER_VERSION in androidScreenHub.ts: the server refuses a client
 * of another version. The file is checked against the release's SHA-256 before it is kept.
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');

const VERSION = '3.3.3';
const SHA256 = '7e70323ba7f259649dd4acce97ac4fefbae8102b2c6d91e2e7be613fd5354be0';
const SERVER_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${VERSION}/scrcpy-server-v${VERSION}`;
const LICENSE_URL = `https://raw.githubusercontent.com/Genymobile/scrcpy/v${VERSION}/LICENSE`;

const dir = path.resolve(__dirname, '..', 'resources', 'scrcpy-server');
const serverFile = path.join(dir, 'scrcpy-server');
const licenseFile = path.join(dir, 'LICENSE');

function get(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'fetch-scrcpy-server' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(get(new URL(res.headers.location, url).href, redirects - 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode} for ${url}`)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const valid = () => fs.existsSync(serverFile) && sha256(fs.readFileSync(serverFile)) === SHA256 && fs.existsSync(licenseFile);

async function main() {
  if (valid()) { console.log(`scrcpy-server v${VERSION} is in place.`); return; }
  if (process.argv.includes('--check')) {
    console.error(`scrcpy-server v${VERSION} is missing: run node scripts/fetch-scrcpy-server.cjs`);
    process.exit(1);
  }
  fs.mkdirSync(dir, { recursive: true });
  console.log(`Downloading ${SERVER_URL}`);
  const server = await get(SERVER_URL);
  const digest = sha256(server);
  if (digest !== SHA256) throw new Error(`scrcpy-server checksum mismatch: ${digest}`);
  const license = await get(LICENSE_URL);
  if (!/Apache License/.test(license.toString('utf8'))) throw new Error('Unexpected scrcpy LICENSE file');
  fs.writeFileSync(serverFile, server);
  fs.writeFileSync(licenseFile, license);
  fs.writeFileSync(path.join(dir, 'README.md'), [
    '# scrcpy-server',
    '',
    `scrcpy-server v${VERSION} from https://github.com/Genymobile/scrcpy (Copyright (C) Genymobile, Romain Vimont).`,
    'Licensed under the Apache License 2.0 (see LICENSE). Unmodified; source: https://github.com/Genymobile/scrcpy/tree/v' + VERSION + '/server',
    '',
    'The app pushes it to an Android phone over USB (ADB via Tango, MIT) to read the phone screen.',
    '',
  ].join('\n'));
  console.log(`scrcpy-server v${VERSION} saved to ${path.relative(process.cwd(), dir)}`);
}

main().catch((error) => { console.error(error.message || error); process.exit(1); });
