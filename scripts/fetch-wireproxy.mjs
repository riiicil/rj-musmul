/**
 * Download the pinned wireproxy release (windtf/wireproxy, ISC) and verify
 * its SHA-256 against the official release checksums before extracting it
 * into electron/resources/tools/ (or --out-dir). Binaries are never committed to git.
 *
 * Usage: node scripts/fetch-wireproxy.mjs [--out-dir <dir>] [--all] [target-triple ...]
 */
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WIREPROXY_VERSION = 'v1.1.3';
const BASE = `https://github.com/windtf/wireproxy/releases/download/${WIREPROXY_VERSION}`;

export const WIREPROXY_ASSETS = {
  'x86_64-pc-windows-msvc': {
    file: 'wireproxy_windows_amd64.tar.gz',
    sha256: 'bce041ea9fe0f8a3351301dcbe29cdf6a523bb25cf9c62f17ebb5699a8051d0f',
    exe: 'wireproxy.exe'
  },
  'x86_64-apple-darwin': {
    file: 'wireproxy_darwin_amd64.tar.gz',
    sha256: '5d89742a0f381d9508d3ad828a0d300dceee24fa49015427eaff42a23f7a50bd',
    exe: 'wireproxy'
  },
  'aarch64-apple-darwin': {
    file: 'wireproxy_darwin_arm64.tar.gz',
    sha256: '28d34342c48c309b628d9c06ab4efc05b82fba49821f360605c02139c02547a5',
    exe: 'wireproxy'
  },
  'x86_64-unknown-linux-gnu': {
    file: 'wireproxy_linux_amd64.tar.gz',
    sha256: 'e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c',
    exe: 'wireproxy'
  },
  'aarch64-unknown-linux-gnu': {
    file: 'wireproxy_linux_arm64.tar.gz',
    sha256: '370e00bd2167960d1ecd1c3c1439715bbaa94a0a110a2040468670c9af6021b6',
    exe: 'wireproxy'
  }
};

export function hostTriple(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`;
  const map = {
    'win32-x64': 'x86_64-pc-windows-msvc',
    'darwin-x64': 'x86_64-apple-darwin',
    'darwin-arm64': 'aarch64-apple-darwin',
    'linux-x64': 'x86_64-unknown-linux-gnu',
    'linux-arm64': 'aarch64-unknown-linux-gnu'
  };
  if (!map[key]) {
    throw new Error(`Unsupported host platform: ${key}`);
  }
  return map[key];
}

function parseArgs(argv) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  let outDir = path.join(root, 'electron', 'resources', 'tools');
  let all = false;
  const targets = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') {
      all = true;
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (!arg.startsWith('--')) {
      targets.push(arg);
    }
  }
  return { outDir, all, targets };
}

async function fetchOne(triple, outDir) {
  const asset = WIREPROXY_ASSETS[triple];
  if (!asset) {
    throw new Error(
      `Unknown target: ${triple}. Options: ${Object.keys(WIREPROXY_ASSETS).join(', ')}`
    );
  }
  fs.mkdirSync(outDir, { recursive: true });
  const destExe = path.join(outDir, asset.exe);
  const url = `${BASE}/${asset.file}`;
  console.log(`[wireproxy] downloading ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Download failed: HTTP ${res.status} ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const digest = crypto.createHash('sha256').update(buf).digest('hex');
  if (digest !== asset.sha256) {
    throw new Error(
      `SHA-256 mismatch for ${asset.file}. Expected ${asset.sha256}, got ${digest}. Binary rejected.`
    );
  }
  console.log(`[wireproxy] sha256 OK ${asset.file}`);

  const tmpDir = fs.mkdtempSync(path.join(outDir, '.extract-'));
  const tmpTar = path.join(tmpDir, asset.file);
  fs.writeFileSync(tmpTar, buf);
  try {
    execFileSync('tar', ['-xzf', tmpTar, '-C', tmpDir], { stdio: 'inherit' });
    const extracted = path.join(tmpDir, asset.exe);
    if (!fs.existsSync(extracted)) {
      throw new Error(
        `After extraction, ${asset.exe} was not found. Contents: ${fs.readdirSync(tmpDir).join(', ')}`
      );
    }
    fs.copyFileSync(extracted, destExe);
    const exeDigest = crypto
      .createHash('sha256')
      .update(fs.readFileSync(destExe))
      .digest('hex');
    fs.writeFileSync(`${destExe}.sha256`, `${exeDigest}  ${asset.exe}\n`, 'utf8');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(destExe, 0o755);
  }
  console.log(`[wireproxy] ready: ${destExe}`);
}

async function main() {
  const { outDir, all, targets } = parseArgs(process.argv.slice(2));
  const selected = all ? Object.keys(WIREPROXY_ASSETS) : targets.length ? targets : [hostTriple()];
  for (const target of selected) {
    await fetchOne(target, outDir);
  }
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
