#!/usr/bin/env node
/**
 * Puts an LGPL ffmpeg (no x264, no other GPL parts) into resources/ffmpeg/<platform>-<arch>/ for the
 * live stream feature; electron-builder ships it as resources/ffmpeg. Run before `npm run build`:
 *
 *   node scripts/fetch-ffmpeg.cjs            # Windows x64: BtbN LGPL build (NVENC, QSV, AMF, MF)
 *   node scripts/fetch-ffmpeg.cjs --from <ffmpeg binary>   # any platform: copy and check your own build
 *
 * The binary is checked before it is kept: it must run, report no --enable-gpl/--enable-nonfree, list
 * rtmps and an H.264 hardware encoder. macOS has no trusted LGPL prebuilt: build one (e.g. with
 * --enable-videotoolbox --enable-securetransport, without --enable-gpl) and pass it with --from.
 *
 * LGPL duties when shipping it: the licence text goes next to the binary (done here) and the app
 * names the FFmpeg project and where its source is (resources/ffmpeg/README.md, about box).
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const target = `${process.platform}-${process.arch}`;
const dir = path.join(root, 'resources', 'ffmpeg', target);
const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
// FFmpeg-Builds (formerly BtbN): release-branch LGPL build, static, Windows x64. BtbN rotates the release
// branches it builds (n7.1 → n8.1 → …), so the asset is looked up in the `latest` release instead of
// being hard-coded. FFMPEG_URL overrides the lookup.
// The project moved from BtbN/FFmpeg-Builds to the FFmpeg-Builds organisation; redirects are followed too.
const BTBN_LATEST = 'https://api.github.com/repos/FFmpeg-Builds/FFmpeg-Builds/releases/tags/latest';
const RELEASE_ASSET = /^ffmpeg-n(\d+)\.(\d+)-latest-win64-lgpl-\1\.\2\.zip$/;

function getJson(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': 'fetch-ffmpeg', Accept: 'application/vnd.github+json' };
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;
    https.get(url, { headers }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(getJson(new URL(res.headers.location, url).href, redirects - 1));
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(new Error(`HTTP ${res.statusCode} for ${url}`)); return; }
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    }).on('error', reject);
  });
}

/** The oldest release branch BtbN still builds: the most settled one. */
async function windowsUrl() {
  if (process.env.FFMPEG_URL) return process.env.FFMPEG_URL;
  const release = await getJson(BTBN_LATEST);
  const builds = (release.assets ?? [])
    .map((asset) => ({ asset, match: RELEASE_ASSET.exec(asset.name) }))
    .filter(({ match }) => match)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]) || Number(a.match[2]) - Number(b.match[2]));
  if (!builds.length) throw new Error('No release-branch win64 LGPL build found in FFmpeg-Builds "latest".');
  return builds[0].asset.browser_download_url;
}

function download(url, file, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'fetch-ffmpeg' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(download(new URL(res.headers.location, url).href, file, redirects - 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode} for ${url}`)); return; }
      const out = fs.createWriteStream(file);
      res.pipe(out);
      out.on('finish', () => out.close(resolve));
      out.on('error', reject);
    }).on('error', reject);
  });
}

function check(binary) {
  const version = execFileSync(binary, ['-hide_banner', '-version'], { encoding: 'utf8' });
  const config = /configuration:(.*)/.exec(version)?.[1] ?? '';
  if (/--enable-gpl|--enable-nonfree/.test(config)) throw new Error('This ffmpeg is a GPL or non-free build: it must not be shipped with the app.');
  const protocols = execFileSync(binary, ['-hide_banner', '-protocols'], { encoding: 'utf8' });
  if (!/^\s*rtmps\s*$/m.test(protocols)) throw new Error('This ffmpeg cannot send RTMPS (Facebook and Instagram need it).');
  const encoders = execFileSync(binary, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  const h264 = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'h264_videotoolbox', 'libopenh264'].filter((e) => encoders.includes(` ${e} `));
  if (!h264.length) throw new Error('This ffmpeg has no usable H.264 encoder.');
  if (!/^\s*A\S*\s+aac\s/m.test(encoders)) throw new Error('This ffmpeg has no AAC encoder.');
  return { version: /ffmpeg version (\S+)/.exec(version)?.[1] ?? '?', h264 };
}

async function main() {
  const fromIndex = process.argv.indexOf('--from');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, exe);
  if (fromIndex > 0) {
    const source = process.argv[fromIndex + 1];
    if (!source) throw new Error('--from needs a path');
    check(source);
    fs.copyFileSync(source, dest);
    if (process.platform !== 'win32') fs.chmodSync(dest, 0o755);
  } else {
    if (target !== 'win32-x64') throw new Error(`No prebuilt LGPL ffmpeg is fetched for ${target}; pass your own with --from.`);
    const AdmZip = require('adm-zip');
    const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ffmpeg-'));
    const zipFile = path.join(tmp, 'ffmpeg.zip');
    const url = await windowsUrl();
    console.log(`Downloading ${url}`);
    await download(url, zipFile);
    const zip = new AdmZip(zipFile);
    const entries = zip.getEntries();
    const bin = entries.find((e) => /\/bin\/ffmpeg\.exe$/.test(e.entryName));
    const license = entries.find((e) => /\/LICENSE(\.txt)?$/i.test(e.entryName));
    if (!bin) throw new Error('ffmpeg.exe not found in the archive');
    fs.writeFileSync(path.join(tmp, exe), bin.getData());
    check(path.join(tmp, exe));
    fs.copyFileSync(path.join(tmp, exe), dest);
    if (license) fs.writeFileSync(path.join(dir, 'LICENSE.txt'), license.getData());
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const { version, h264 } = check(dest);
  if (!fs.existsSync(path.join(dir, 'LICENSE.txt'))) {
    fs.writeFileSync(path.join(dir, 'LICENSE.txt'), 'FFmpeg is licensed under the GNU Lesser General Public License (LGPL) version 2.1 or later.\nSee https://ffmpeg.org/legal.html and https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html\n');
  }
  console.log(`ffmpeg ${version} (LGPL) → ${path.relative(root, dest)}; H.264 encoders: ${h264.join(', ')}`);
}

main().catch((error) => { console.error(error.message); process.exit(1); });
