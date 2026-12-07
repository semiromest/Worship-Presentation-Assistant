#!/usr/bin/env node
/**
 * Writes build/third-party/THIRD_PARTY_NOTICES.txt: the licence of every package the app ships,
 * plus the binaries and runtimes that do not come from npm (NDI, FFmpeg, libvips, cloudflared, scrcpy, fonts).
 *
 * The package list is the dependency tree of package.json "dependencies" plus the dev packages that
 * Vite bundles into the app (BUNDLED_DEV), resolved through package-lock.json the way Node resolves them.
 * A package without a licence file gets the standard text of its licence. Run by `npm run build`;
 * `--check` writes nothing and exits 1 when a shipped package has a licence it cannot name.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const out = path.join(root, 'build', 'third-party', 'THIRD_PARTY_NOTICES.txt');
const check = process.argv.includes('--check');

/** devDependencies that are imported by src/ and so end up inside the bundled app. */
const BUNDLED_DEV = ['mediabunny', 'google-auth-library'];

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const entries = lock.packages;

/** Node's lookup: node_modules/<name> next to the requiring package, then each parent up to the root. */
function resolve(fromKey, name) {
  let base = fromKey;
  for (;;) {
    const key = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (entries[key]) return key;
    if (!base) return null;
    const cut = base.lastIndexOf('/node_modules/');
    base = cut === -1 ? '' : base.slice(0, cut);
  }
}

const seen = new Set();
const queue = [...Object.keys(pkg.dependencies || {}), ...BUNDLED_DEV].map((name) => resolve('', name)).filter(Boolean);
while (queue.length) {
  const key = queue.pop();
  if (seen.has(key)) continue;
  const entry = entries[key];
  // Optional platform packages (other OS/CPU builds) are not installed and not shipped.
  if (!fs.existsSync(path.join(root, key))) continue;
  seen.add(key);
  for (const name of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies })) {
    const dep = resolve(key, name);
    if (dep) queue.push(dep);
  }
}

const LICENSE_FILE = /^(licen[sc]e|copying|notice)(\.|-|$)/i;
function licenseTexts(dir) {
  return fs.readdirSync(dir)
    .filter((file) => LICENSE_FILE.test(file) && fs.statSync(path.join(dir, file)).isFile())
    .sort()
    .map((file) => fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim());
}

function licenseName(entry, manifest) {
  const value = entry.license ?? manifest.license ?? manifest.licenses;
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v : v.type)).join(' OR ');
  if (value && typeof value === 'object') return value.type;
  return value || 'UNKNOWN';
}

const authorOf = (manifest) => {
  const a = manifest.author;
  return (typeof a === 'string' ? a : a?.name)?.replace(/\s*[<(].*$/, '') || `the ${manifest.name} authors`;
};
const MIT = (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
const ISC = (holder) => `ISC License

Copyright (c) ${holder}

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;
const LICENSE_URLS = {
  'Apache-2.0': 'https://www.apache.org/licenses/LICENSE-2.0',
  'MPL-2.0': 'https://mozilla.org/MPL/2.0/',
  'BSD-3-Clause': 'https://opensource.org/license/bsd-3-clause',
};
/** For a package that ships no licence file: the standard text for its SPDX licence, or null. */
function fallbackText(license, manifest, repository) {
  const holder = authorOf(manifest);
  if (license === 'MIT') return MIT(holder);
  if (license === 'ISC') return ISC(holder);
  const ids = license.replace(/[()]/g, '').split(/\s+(?:AND|OR)\s+/);
  if (!ids.every((id) => LICENSE_URLS[id])) return null;
  const source = repository ? `\nSource code: ${repository}` : '';
  return `Copyright ${holder}. Licensed under ${license}; this package ships no licence file.\n${ids.map((id) => `${id}: ${LICENSE_URLS[id]}`).join('\n')}${source}`;
}

const packages = new Map();
const missing = [];
for (const key of seen) {
  const dir = path.join(root, key);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const id = `${manifest.name}@${manifest.version}`;
  if (packages.has(id)) continue;
  const license = licenseName(entries[key], manifest);
  const repository = (typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url)?.replace(/^git\+/, '');
  const texts = licenseTexts(dir);
  if (!texts.length) {
    const fallback = fallbackText(license, manifest, repository);
    if (fallback) texts.push(fallback); else missing.push(`${id} (${license})`);
  }
  packages.set(id, { id, license, repository, texts });
}

const rule = '='.repeat(78);
const section = (title, body) => `${rule}\n${title}\n${rule}\n\n${body.trim()}\n\n`;

const header = `Worship Presentation Assistant - third-party notices

Worship Presentation Assistant is licensed under the MIT License (see LICENSE).
It includes the third-party software listed below. Each part is licensed by
its own authors under the terms reproduced here; the MIT License of this
application does not apply to them.

`;

const special = [
  section('NDI(R) runtime (Processing.NDI.Lib.x64.dll)', `
NDI(R) is a registered trademark of Vizrt NDI AB. This application uses the NDI(R)
runtime to send and receive video over the network and is not made, endorsed
or certified by Vizrt NDI AB. More about NDI: https://ndi.video/

The NDI runtime is copyright (c) 2023-2025 Vizrt NDI AB. All rights reserved.
It is provided under the NDI SDK License Agreement, not under the MIT License
of this application. You may not modify, reverse engineer, decompile or
disassemble the NDI runtime. The NDI runtime is provided "as is", without any
warranty of any kind; to the extent permitted by law, Vizrt NDI AB and its
licensors are not liable for any damages arising from its use.
`),
  section('FFmpeg', `
This software uses libraries from the FFmpeg project (https://ffmpeg.org/),
licensed under the GNU Lesser General Public License (LGPL) version 2.1 or later.
The bundled ffmpeg.exe is an unmodified LGPL build from
https://github.com/BtbN/FFmpeg-Builds; its licence is shipped next to it
(resources/ffmpeg/LICENSE.txt) and its source code is available at
https://ffmpeg.org/download.html and https://github.com/BtbN/FFmpeg-Builds.
FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.
`),
  section('libvips (bundled with sharp)', `
The sharp image library ships libvips and its dependencies as prebuilt shared
libraries (@img/sharp-* packages). libvips is licensed under the GNU Lesser
General Public License version 3 or later; it is dynamically linked and may be
replaced. Source code: https://github.com/libvips/libvips and
https://github.com/lovell/sharp-libvips. The licences of every library in
that build are listed in the @img/sharp-* package below and at
https://github.com/lovell/sharp-libvips/blob/main/THIRD-PARTY-NOTICES.md.
`),
  section('cloudflared', `
cloudflared.exe is distributed unmodified from
https://github.com/cloudflare/cloudflared under the Apache License 2.0.
Copyright Cloudflare, Inc. The full licence text is shipped next to it
(resources/cloudflared/LICENSE).
`),
  section('scrcpy-server', `
scrcpy-server is distributed unmodified from https://github.com/Genymobile/scrcpy
under the Apache License 2.0. Copyright (C) 2018 Genymobile, Copyright (C)
2018-2025 Romain Vimont. The full licence text is shipped next to it
(resources/scrcpy-server/LICENSE).
`),
  section('Fonts', `
The fonts in resources/fonts are licensed under the SIL Open Font License 1.1.
Each font folder contains its OFL.txt with the copyright of its authors.
`),
  section('Electron and Chromium', `
This application is built on Electron (MIT License) and Chromium. Their
licences are shipped with the application as LICENSE.electron.txt and
LICENSES.chromium.html.
`),
];

const sorted = [...packages.values()].sort((a, b) => a.id.localeCompare(b.id));
const list = sorted.map((p) => `  ${p.id}  (${p.license})`).join('\n');
const bodies = sorted.map((p) => section(
  `${p.id} - ${p.license}${p.repository ? `\n${p.repository}` : ''}`,
  p.texts.length ? p.texts.join('\n\n---\n\n') : `Licensed under ${p.license}. The package ships no licence file.`,
)).join('');

const text = header + special.join('') + section(`npm packages (${sorted.length})`, list) + bodies;

if (check) {
  if (missing.length) {
    console.error(`No licence file in ${missing.length} shipped package(s):\n  ${missing.join('\n  ')}`);
    process.exitCode = 1;
  }
} else {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text.replace(/\n/g, process.platform === 'win32' ? '\r\n' : '\n'));
  console.log(`Wrote ${path.relative(root, out)}: ${sorted.length} packages${missing.length ? `, ${missing.length} without a licence file` : ''}.`);
}
