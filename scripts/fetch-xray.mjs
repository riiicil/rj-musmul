/**
 * Download the pinned Xray core release (XTLS/Xray-core, MPL-2.0) and verify
 * its SHA-256 against the official release digest before extracting it into
 * electron/resources/tools/ (or --out-dir). Binaries are never committed to git.
 *
 * Usage: node scripts/fetch-xray.mjs [--out-dir <dir>] [--all] [target-triple ...]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

export const XRAY_VERSION = 'v26.11.9';
const BASE = `https://github.com/XTLS/Xray-core/releases/download/${XRAY_VERSION}`;

export const XRAY_ASSETS = {
  'x86_64-pc-windows-msvc': {
    file: 'Xray-windows-64.zip',
    sha256: '1262522266337b824f07beb8e1375786b437683b3890105469088f8e17e0a69d',
    exe: 'xray.exe'
  },
  'x86_64-apple-darwin': {
    file: 'Xray-macos-64.zip',
    sha256: '488963e676e06f5e48547f9dd38116aaca8de4234959b4272ae8f284e658dfd0',
    exe: 'xray'
  },
  'aarch64-apple-darwin': {
    file: 'Xray-macos-arm64-v8a.zip',
    sha256: '233f0c66681cd0726f81a6b2b6ed6a5710869e312047b522e46ed53035bebd26',
    exe: 'xray'
  },
  'x86_64-unknown-linux-gnu': {
    file: 'Xray-linux-64.zip',
    sha256: 'b651f7e1d9966ee2c1b1ee1bf8b52c72771824d3065dce96bbc8bcc19ed95f82',
    exe: 'xray'
  },
  'aarch64-unknown-linux-gnu': {
    file: 'Xray-linux-arm64-v8a.zip',
    sha256: '64ed6858982a7f5eb85d88b811089063bd4f17561f4c8f44e0f1dc8e6f6430be',
    exe: 'xray'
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

/**
 * Extract one named file from a zip buffer (stored and deflate entries only).
 */
export function extractZipEntry(buf, wantedName) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 65536; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new Error('Not a zip file (no end-of-directory record).');
  }
  const entries = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries; n += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Corrupt zip central directory.');
    }
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (name === wantedName) {
      if (buf.readUInt32LE(localOffset) !== 0x04034b50) {
        throw new Error('Corrupt zip local header.');
      }
      const localNameLength = buf.readUInt16LE(localOffset + 26);
      const localExtraLength = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = buf.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) {
        return Buffer.from(compressed);
      }
      if (method === 8) {
        return zlib.inflateRawSync(compressed);
      }
      throw new Error(`Unsupported zip compression method ${method}.`);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error(`${wantedName} was not found inside the release zip.`);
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
  const asset = XRAY_ASSETS[triple];
  if (!asset) {
    throw new Error(
      `Unknown target: ${triple}. Options: ${Object.keys(XRAY_ASSETS).join(', ')}`
    );
  }
  fs.mkdirSync(outDir, { recursive: true });
  const destExe = path.join(outDir, asset.exe);
  const url = `${BASE}/${asset.file}`;
  console.log(`[xray] downloading ${url}`);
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
  console.log(`[xray] sha256 OK ${asset.file}`);
  const extracted = extractZipEntry(buf, asset.exe);
  fs.writeFileSync(destExe, extracted);
  const exeDigest = crypto.createHash('sha256').update(extracted).digest('hex');
  fs.writeFileSync(`${destExe}.sha256`, `${exeDigest}  ${asset.exe}\n`, 'utf8');
  if (process.platform !== 'win32') {
    fs.chmodSync(destExe, 0o755);
  }
  console.log(`[xray] ready: ${destExe}`);
}

async function main() {
  const { outDir, all, targets } = parseArgs(process.argv.slice(2));
  const selected = all ? Object.keys(XRAY_ASSETS) : targets.length ? targets : [hostTriple()];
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
