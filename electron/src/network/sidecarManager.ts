// Verified sidecar process supervisor for wireproxy, xray, ssh, and cloudflared.
// Adapted from muse-deck/src-tauri/src/tunnel.rs and muse4ai/desktop/src/main/api/{tunnel,childProc}.ts.
//
// Enforces:
// - SHA-256 verification before spawn (whenever an expected digest is provided or pinned)
// - Atomic exclusive 0600 secret runtime configs with random suffixes + stale cleanup
// - Minimal child environment with GOMEMLIMIT=32MiB and GOGC=50 for Go sidecars
// - Continuous stdout/stderr pipe draining (bounded sanitized first line only)
// - PID + executable-path ledger for safe orphan reaping
// - taskkill /pid <pid> /T /F teardown on Windows

import { execFile, execFileSync, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { buildSshTunnelArgs } from './altroute';

export type SidecarKind = 'wireproxy' | 'xray' | 'ssh' | 'cloudflared';

export class SidecarHashMismatchError extends Error {
  constructor(
    public readonly expected: string,
    public readonly actual: string,
    public readonly filePath: string
  ) {
    super(`Sidecar SHA-256 mismatch for ${path.basename(filePath)}. Binary rejected.`);
    this.name = 'SidecarHashMismatchError';
  }
}

export class SidecarStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SidecarStartError';
  }
}

export class SidecarAbortedError extends SidecarStartError {
  readonly aborted = true;

  constructor(message = 'Sidecar startup was cancelled.') {
    super(message);
    this.name = 'SidecarAbortedError';
  }
}

export interface SidecarLedgerEntry {
  id: string;
  kind: SidecarKind;
  pid: number;
  exe: string;
  configPath?: string;
  startedAt: number;
}

export interface SidecarHandle {
  readonly id: string;
  readonly kind: SidecarKind;
  readonly pid: number;
  readonly socksPort: number;
  readonly healthPort?: number;
  readonly configPath: string;
  processExited(): boolean;
  pongReady(): Promise<boolean>;
  stop(): Promise<void>;
}

/** Pinned sidecar release metadata (archive and extracted executable SHA-256s). */
export const PINNED_SIDECARS = {
  wireproxy: {
    version: 'v1.1.3',
    license: 'ISC',
    repo: 'windtf/wireproxy',
    archives: {
      'x86_64-pc-windows-msvc': {
        file: 'wireproxy_windows_amd64.tar.gz',
        sha256: 'bce041ea9fe0f8a3351301dcbe29cdf6a523bb25cf9c62f17ebb5699a8051d0f',
        exe: 'wireproxy.exe',
        exeSha256: 'b176b561fd8bf15d828fcab484cfd5b4fb941cb9f61807901ca64b955af27e1f'
      },
      'x86_64-apple-darwin': {
        file: 'wireproxy_darwin_amd64.tar.gz',
        sha256: '5d89742a0f381d9508d3ad828a0d300dceee24fa49015427eaff42a23f7a50bd',
        exe: 'wireproxy',
        exeSha256: null
      },
      'aarch64-apple-darwin': {
        file: 'wireproxy_darwin_arm64.tar.gz',
        sha256: '28d34342c48c309b628d9c06ab4efc05b82fba49821f360605c02139c02547a5',
        exe: 'wireproxy',
        exeSha256: null
      },
      'x86_64-unknown-linux-gnu': {
        file: 'wireproxy_linux_amd64.tar.gz',
        sha256: 'e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c',
        exe: 'wireproxy',
        exeSha256: null
      },
      'aarch64-unknown-linux-gnu': {
        file: 'wireproxy_linux_arm64.tar.gz',
        sha256: '370e00bd2167960d1ecd1c3c1439715bbaa94a0a110a2040468670c9af6021b6',
        exe: 'wireproxy',
        exeSha256: null
      }
    }
  },
  xray: {
    version: 'v26.11.9',
    license: 'MPL-2.0',
    repo: 'XTLS/Xray-core',
    archives: {
      'x86_64-pc-windows-msvc': {
        file: 'Xray-windows-64.zip',
        sha256: '1262522266337b824f07beb8e1375786b437683b3890105469088f8e17e0a69d',
        exe: 'xray.exe',
        exeSha256: '1ca7a2cf61ba2c5d20b21a80d405b57933939751081cb289f07bd8ddf7cc3185'
      },
      'x86_64-apple-darwin': {
        file: 'Xray-macos-64.zip',
        sha256: '488963e676e06f5e48547f9dd38116aaca8de4234959b4272ae8f284e658dfd0',
        exe: 'xray',
        exeSha256: null
      },
      'aarch64-apple-darwin': {
        file: 'Xray-macos-arm64-v8a.zip',
        sha256: '233f0c66681cd0726f81a6b2b6ed6a5710869e312047b522e46ed53035bebd26',
        exe: 'xray',
        exeSha256: null
      },
      'x86_64-unknown-linux-gnu': {
        file: 'Xray-linux-64.zip',
        sha256: 'b651f7e1d9966ee2c1b1ee1bf8b52c72771824d3065dce96bbc8bcc19ed95f82',
        exe: 'xray',
        exeSha256: null
      },
      'aarch64-unknown-linux-gnu': {
        file: 'Xray-linux-arm64-v8a.zip',
        sha256: '64ed6858982a7f5eb85d88b811089063bd4f17561f4c8f44e0f1dc8e6f6430be',
        exe: 'xray',
        exeSha256: null
      }
    }
  },
  cloudflared: {
    version: '2026.10.4',
    license: 'Apache-2.0',
    repo: 'cloudflare/cloudflared',
    // Verified on-demand in Phase 3 (api/tunnel.ts).
    archives: {}
  }
} as const;

const SECRET_MARKERS = ['privatekey', 'presharedkey', 'password', 'uuid', 'token', 'secret'];
const KEEP_ENV_KEYS = [
  'SystemRoot',
  'SYSTEMROOT',
  'SystemDrive',
  'windir',
  'WINDIR',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'ProgramData',
  'PATH',
  'Path',
  'HOME',
  'LANG'
];

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export async function verifyBinarySha256(
  filePath: string,
  expectedSha256: string,
  opts?: { deleteOnMismatch?: boolean }
): Promise<void> {
  const expected = expectedSha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new SidecarStartError('Expected sidecar SHA-256 digest is invalid.');
  }
  const actual = (await sha256File(filePath)).toLowerCase();
  if (actual !== expected) {
    if (opts?.deleteOnMismatch) {
      fs.rmSync(filePath, { force: true });
    }
    throw new SidecarHashMismatchError(expected, actual, filePath);
  }
}

export function extractZipEntry(buf: Buffer, wantedName: string): Buffer {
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

export type XrayTargetTriple = keyof typeof PINNED_SIDECARS.xray.archives;

export function hostSidecarTriple(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): XrayTargetTriple {
  const key = `${platform}-${arch}`;
  const map: Record<string, XrayTargetTriple> = {
    'win32-x64': 'x86_64-pc-windows-msvc',
    'darwin-x64': 'x86_64-apple-darwin',
    'darwin-arm64': 'aarch64-apple-darwin',
    'linux-x64': 'x86_64-unknown-linux-gnu',
    'linux-arm64': 'aarch64-unknown-linux-gnu'
  };
  const triple = map[key];
  if (!triple) {
    throw new SidecarStartError(`Unsupported host platform for Xray install: ${key}`);
  }
  return triple;
}

/** Return the embedded executable SHA-256 digest for a pinned sidecar binary, or null if unpinned. */
export function getPinnedSidecarExeSha256(
  kind: SidecarKind,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  if (kind !== 'wireproxy' && kind !== 'xray') {
    return null;
  }
  let triple: XrayTargetTriple;
  try {
    triple = hostSidecarTriple(platform, arch);
  } catch {
    return null;
  }
  const entry = PINNED_SIDECARS[kind].archives[triple];
  const digest = typeof entry?.exeSha256 === 'string' ? entry.exeSha256.trim().toLowerCase() : '';
  return /^[0-9a-f]{64}$/.test(digest) ? digest : null;
}

export async function installXrayBinary(
  localToolsDir: string,
  opts?: {
    platform?: NodeJS.Platform;
    arch?: string;
    fetchFn?: typeof fetch;
    expectedArchiveSha256?: string;
  }
): Promise<{ version: string; exe: string; sha256: string; source: 'local' }> {
  const platform = opts?.platform ?? process.platform;
  const triple = hostSidecarTriple(platform, opts?.arch ?? process.arch);
  const asset = PINNED_SIDECARS.xray.archives[triple];
  const expected = (opts?.expectedArchiveSha256 ?? asset.sha256).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new SidecarStartError('Pinned Xray archive SHA-256 digest is invalid.');
  }
  const fetchFn = opts?.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new SidecarStartError('HTTP fetch is unavailable for Xray installation.');
  }

  const url = `https://github.com/${PINNED_SIDECARS.xray.repo}/releases/download/${PINNED_SIDECARS.xray.version}/${asset.file}`;
  const res = await fetchFn(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new SidecarStartError(`Xray download failed (HTTP ${res.status}).`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const actual = createHash('sha256').update(buf).digest('hex').toLowerCase();
  if (actual !== expected) {
    throw new SidecarHashMismatchError(expected, actual, asset.file);
  }

  const extracted = extractZipEntry(buf, asset.exe);
  fs.mkdirSync(localToolsDir, { recursive: true });
  const destExe = path.join(localToolsDir, asset.exe);
  const tmpExe = `${destExe}.tmp-${randomUUID().replace(/-/g, '')}`;
  const tmpDigest = `${destExe}.sha256.tmp-${randomUUID().replace(/-/g, '')}`;
  const exeDigest = createHash('sha256').update(extracted).digest('hex');

  try {
    fs.writeFileSync(tmpExe, extracted);
    if (platform !== 'win32') {
      fs.chmodSync(tmpExe, 0o755);
    }
    fs.renameSync(tmpExe, destExe);
    fs.writeFileSync(tmpDigest, `${exeDigest}  ${asset.exe}\n`, 'utf8');
    fs.renameSync(tmpDigest, `${destExe}.sha256`);
  } catch (err) {
    fs.rmSync(tmpExe, { force: true });
    fs.rmSync(tmpDigest, { force: true });
    throw err;
  }

  return {
    version: PINNED_SIDECARS.xray.version,
    exe: asset.exe,
    sha256: exeDigest,
    source: 'local'
  };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Could not allocate free loopback port.')));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Write a runtime secret config atomically using exclusive create (`wx`) and owner-only
 * permissions (`0600`) with a random suffix so concurrent starts never overwrite each other.
 */
export function writeSecretConfig(
  runtimeDir: string,
  prefix: string,
  extension: string,
  contents: string
): string {
  fs.mkdirSync(runtimeDir, { recursive: true });
  const extSuffix = extension ? `.${extension}` : '';
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const token = randomUUID().replace(/-/g, '');
    const filePath = path.join(runtimeDir, `${prefix}-${token}${extSuffix}`);
    let fd: number | null = null;
    try {
      fd = fs.openSync(
        filePath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
        0o600
      );
      fs.writeFileSync(fd, contents, 'utf8');
      fs.closeSync(fd);
      fd = null;
      return filePath;
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close failure on cleanup.
        }
        fs.rmSync(filePath, { force: true });
      }
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') {
        continue;
      }
      throw new SidecarStartError(`Could not write sidecar runtime config: ${String(err)}`);
    }
  }
  throw new SidecarStartError('Could not allocate a unique sidecar runtime config file.');
}

/** Remove stale secret runtime configs left behind by a crash. */
export function cleanupStaleConfigs(
  runtimeDir: string,
  opts?: { excludePaths?: Iterable<string>; platform?: NodeJS.Platform }
): number {
  let entries: string[];
  try {
    entries = fs.readdirSync(runtimeDir);
  } catch {
    return 0;
  }
  const platform = opts?.platform ?? process.platform;
  const normalizePath = (p: string): string =>
    platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  const excluded = new Set<string>();
  if (opts?.excludePaths) {
    for (const p of opts.excludePaths) {
      if (p) {
        excluded.add(normalizePath(p));
      }
    }
  }
  let removed = 0;
  for (const name of entries) {
    const ours =
      (name.startsWith('wireproxy-') && name.endsWith('.conf')) ||
      (name.startsWith('xray-') && name.endsWith('.json')) ||
      name.startsWith('ssh-key-') ||
      name.startsWith('ssh-known-hosts-');
    if (ours) {
      const fullPath = path.join(runtimeDir, name);
      if (excluded.has(normalizePath(fullPath))) {
        continue;
      }
      try {
        fs.rmSync(fullPath, { force: true });
        removed += 1;
      } catch {
        // Best-effort cleanup.
      }
    }
  }
  return removed;
}

/** Extract the first non-empty line, bounded to 200 chars, redacting lines with secret markers. */
export function sanitizeFirstLine(text: string): string {
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (line.length === 0) {
      continue;
    }
    const lower = line.toLowerCase();
    if (SECRET_MARKERS.some((marker) => lower.includes(marker))) {
      return 'The engine rejected its config.';
    }
    return line.length > 200 ? line.slice(0, 200) : line;
  }
  return '';
}

/** Build a minimal child environment; Go sidecars get GOMEMLIMIT=32MiB and GOGC=50. */
export function buildSidecarEnv(
  goSidecar: boolean,
  extra?: Record<string, string | undefined>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of KEEP_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  if (goSidecar) {
    env.GOMEMLIMIT = '32MiB';
    env.GOGC = '50';
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) {
        env[key] = value;
      }
    }
  }
  return env;
}

/** Continuously drain a child stdout/stderr stream so OS pipes never fill and stall the engine. */
export function drainStream(stream: NodeJS.ReadableStream | null): { getFirstLine: () => string } {
  let captured = '';
  let firstLine = '';
  if (stream) {
    stream.on('data', (chunk: Buffer | string) => {
      if (captured.length < 512) {
        captured += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        const candidate = sanitizeFirstLine(captured);
        if (candidate.length > 0 && firstLine.length === 0) {
          firstLine = candidate;
        }
      }
    });
    stream.on('error', () => {
      // Pipe errors during teardown are non-fatal.
    });
  }
  return {
    getFirstLine: () => firstLine
  };
}

function realOrSame(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

export function sameExecutablePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  }
  if (platform === 'darwin') {
    return a === b || realOrSame(a) === realOrSame(b);
  }
  return a === b;
}

export function defaultProcessPath(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return Promise.resolve(null);
  }
  if (process.platform === 'linux') {
    try {
      return Promise.resolve(fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ''));
    } catch {
      return Promise.resolve(null);
    }
  }
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$p = Get-Process -Id ${Math.trunc(pid)} -ErrorAction SilentlyContinue; if ($p) { $p.Path }`
        ],
        { windowsHide: true, timeout: 10_000 },
        (err, stdout) => {
          resolve(err ? null : stdout.trim() || null);
        }
      );
    });
  }
  try {
    process.kill(pid, 0);
    return Promise.resolve('');
  } catch {
    return Promise.resolve(null);
  }
}

export function terminateProcessTree(
  pid: number,
  opts?: {
    platform?: NodeJS.Platform;
    execFileSyncFn?: typeof execFileSync;
    killFn?: (targetPid: number, signal?: NodeJS.Signals | number) => void;
  }
): void {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  const platform = opts?.platform ?? process.platform;
  if (platform === 'win32') {
    const run = opts?.execFileSyncFn ?? execFileSync;
    try {
      run('taskkill', ['/pid', String(Math.trunc(pid)), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10_000
      });
    } catch {
      // Process may have already exited.
    }
    return;
  }
  const kill = opts?.killFn ?? ((p, sig) => process.kill(p, sig));
  try {
    kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  try {
    kill(pid, 'SIGKILL');
  } catch {
    // Already exited.
  }
}

export async function terminateProcessTreeAsync(
  pid: number,
  opts?: {
    platform?: NodeJS.Platform;
    execFileFn?: typeof execFile;
    killFn?: (targetPid: number, signal?: NodeJS.Signals | number) => void;
  }
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  const platform = opts?.platform ?? process.platform;
  if (platform === 'win32') {
    const run = opts?.execFileFn ?? execFile;
    await new Promise<void>((resolve) => {
      try {
        run(
          'taskkill',
          ['/pid', String(Math.trunc(pid)), '/T', '/F'],
          { windowsHide: true, timeout: 10_000 },
          () => resolve()
        );
      } catch {
        resolve();
      }
    });
    return;
  }
  const kill = opts?.killFn ?? ((p, sig) => process.kill(p, sig));
  try {
    kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  try {
    kill(pid, 'SIGKILL');
  } catch {
    // Already exited.
  }
}

/**
 * Resolve sidecar binary following Hybrid D-3:
 * - `wireproxy`: env override -> extraResources/tools -> localToolsDir
 * - `xray` / `cloudflared`: env override -> localToolsDir -> extraResources/tools
 * - `ssh`: env override -> system `ssh`
 */
export function resolveSidecarBinary(
  kind: SidecarKind,
  opts: {
    extraResourcesDir?: string;
    localToolsDir: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  }
): string | null {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const envKey = `RJ_MUSMUL_${kind.toUpperCase()}_BIN`;
  const override = env[envKey];
  if (override && fs.existsSync(override)) {
    return override;
  }
  if (kind === 'ssh') {
    return platform === 'win32' ? 'ssh.exe' : 'ssh';
  }
  const exeName = platform === 'win32' ? `${kind}.exe` : kind;
  const candidates: string[] = [];
  if (kind === 'wireproxy') {
    if (opts.extraResourcesDir) {
      candidates.push(path.join(opts.extraResourcesDir, 'tools', exeName));
    }
    candidates.push(path.join(opts.localToolsDir, exeName));
  } else {
    candidates.push(path.join(opts.localToolsDir, exeName));
    if (opts.extraResourcesDir) {
      candidates.push(path.join(opts.extraResourcesDir, 'tools', exeName));
    }
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

const LEDGER_FILE = 'sidecars.json';

function readLedger(ledgerPath: string): SidecarLedgerEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as unknown;
    return Array.isArray(raw) ? (raw as SidecarLedgerEntry[]) : [];
  } catch {
    return [];
  }
}

function writeLedger(ledgerPath: string, entries: SidecarLedgerEntry[]): void {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const tmp = `${ledgerPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), 'utf8');
  fs.renameSync(tmp, ledgerPath);
}

/**
 * Reap orphan sidecars recorded in `sidecars.json` only when the OS reports the PID is
 * still running the exact recorded executable path (never kills a reused unrelated PID).
 */
export async function cleanupOrphanSidecars(
  runtimeDir: string,
  opts?: {
    processPathFn?: (pid: number) => Promise<string | null>;
    terminateFn?: (pid: number) => void | Promise<void>;
    platform?: NodeJS.Platform;
    excludeIds?: Iterable<string>;
    excludePids?: Iterable<number>;
    excludePaths?: Iterable<string>;
  }
): Promise<{ killed: number; kept: number; removed: number }> {
  const ledgerPath = path.join(runtimeDir, LEDGER_FILE);
  const entries = readLedger(ledgerPath);
  const processPathFn = opts?.processPathFn ?? defaultProcessPath;
  const terminateFn =
    opts?.terminateFn ??
    ((pid: number) => terminateProcessTreeAsync(pid, { platform: opts?.platform }));
  const excludeIds = new Set(opts?.excludeIds ?? []);
  const excludePids = new Set(opts?.excludePids ?? []);
  const excludePaths = new Set<string>(opts?.excludePaths ?? []);
  const reapedIds = new Set<string>();

  let killed = 0;
  let kept = 0;
  for (const entry of entries) {
    if (excludeIds.has(entry.id) || (entry.pid > 0 && excludePids.has(entry.pid))) {
      if (entry.configPath) {
        excludePaths.add(entry.configPath);
      }
      continue;
    }
    reapedIds.add(entry.id);
    if (entry.configPath) {
      fs.rmSync(entry.configPath, { force: true });
    }
    if (!Number.isInteger(entry.pid) || entry.pid <= 0 || !entry.exe) {
      continue;
    }
    const actual = await processPathFn(entry.pid);
    if (actual === null) {
      continue;
    }
    if (actual.length > 0 && sameExecutablePath(actual, entry.exe, opts?.platform)) {
      await terminateFn(entry.pid);
      killed += 1;
    } else {
      kept += 1;
    }
  }

  const surviving = readLedger(ledgerPath).filter((entry) => !reapedIds.has(entry.id));
  for (const entry of surviving) {
    if (entry.configPath) {
      excludePaths.add(entry.configPath);
    }
  }
  if (surviving.length === 0) {
    fs.rmSync(ledgerPath, { force: true });
  } else {
    writeLedger(ledgerPath, surviving);
  }
  const removed = cleanupStaleConfigs(runtimeDir, {
    excludePaths,
    platform: opts?.platform
  });
  return { killed, kept, removed };
}

function defaultHttpHealthCheck(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/readyz', timeout: 800 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function defaultTcpProbe(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (ok: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface SidecarManagerOptions {
  runtimeDir: string;
  localToolsDir: string;
  extraResourcesDir?: string;
  spawnFn?: typeof nodeSpawn;
  processPathFn?: (pid: number) => Promise<string | null>;
  terminateFn?: (pid: number) => void | Promise<void>;
  healthCheckFn?: (port: number) => Promise<boolean>;
  tcpProbeFn?: (port: number) => Promise<boolean>;
  expectedSha256ByKind?: Partial<Record<SidecarKind, string>>;
}

interface ActiveSidecar {
  entry: SidecarLedgerEntry;
  handle: SidecarHandle;
  cleanupPaths: string[];
}

export class SidecarManager {
  private readonly runtimeDir: string;
  private readonly localToolsDir: string;
  private readonly extraResourcesDir?: string;
  private readonly spawnFn: typeof nodeSpawn;
  private readonly processPathFn: (pid: number) => Promise<string | null>;
  private readonly terminateFn: (pid: number) => void | Promise<void>;
  private readonly healthCheckFn: (port: number) => Promise<boolean>;
  private readonly tcpProbeFn: (port: number) => Promise<boolean>;
  private readonly expectedSha256ByKind: Partial<Record<SidecarKind, string>>;
  private readonly active = new Map<string, ActiveSidecar>();

  constructor(opts: SidecarManagerOptions) {
    this.runtimeDir = opts.runtimeDir;
    this.localToolsDir = opts.localToolsDir;
    this.extraResourcesDir = opts.extraResourcesDir;
    this.spawnFn = opts.spawnFn ?? nodeSpawn;
    this.processPathFn = opts.processPathFn ?? defaultProcessPath;
    this.terminateFn = opts.terminateFn ?? ((pid: number) => terminateProcessTreeAsync(pid));
    this.healthCheckFn = opts.healthCheckFn ?? defaultHttpHealthCheck;
    this.tcpProbeFn = opts.tcpProbeFn ?? defaultTcpProbe;
    this.expectedSha256ByKind = opts.expectedSha256ByKind ?? {};
  }

  private get ledgerPath(): string {
    return path.join(this.runtimeDir, LEDGER_FILE);
  }

  private syncLedger(): void {
    const entries = Array.from(this.active.values()).map((a) => a.entry);
    if (entries.length === 0) {
      fs.rmSync(this.ledgerPath, { force: true });
    } else {
      writeLedger(this.ledgerPath, entries);
    }
  }

  private isInsideLocalToolsDir(filePath: string): boolean {
    if (!this.localToolsDir) {
      return false;
    }
    const resolvedFile = path.resolve(filePath);
    const resolvedDir = path.resolve(this.localToolsDir);
    const normFile = process.platform === 'win32' ? resolvedFile.toLowerCase() : resolvedFile;
    const normDir = process.platform === 'win32' ? resolvedDir.toLowerCase() : resolvedDir;
    const rel = path.relative(normDir, normFile);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  private async resolveAndVerify(
    kind: SidecarKind,
    binaryOverride?: string,
    expectedSha256Override?: string
  ): Promise<string> {
    const binary =
      binaryOverride ??
      resolveSidecarBinary(kind, {
        extraResourcesDir: this.extraResourcesDir,
        localToolsDir: this.localToolsDir
      });
    if (!binary) {
      throw new SidecarStartError(
        `The route engine (${kind}) was not found. Install or fetch it before connecting.`
      );
    }
    const expected = expectedSha256Override ?? this.expectedSha256ByKind[kind];
    if (kind === 'wireproxy' || kind === 'xray') {
      if (!expected) {
        throw new SidecarStartError(
          `No pinned SHA-256 digest is configured for ${kind}. Execution refused.`
        );
      }
      const deleteOnMismatch = this.isInsideLocalToolsDir(binary);
      try {
        await verifyBinarySha256(binary, expected, { deleteOnMismatch });
      } catch (err) {
        if (deleteOnMismatch && err instanceof SidecarHashMismatchError) {
          fs.rmSync(`${binary}.sha256`, { force: true });
        }
        throw err;
      }
    } else if (expected) {
      await verifyBinarySha256(binary, expected, {
        deleteOnMismatch: this.isInsideLocalToolsDir(binary)
      });
    }
    return binary;
  }

  listActive(): SidecarLedgerEntry[] {
    return Array.from(this.active.values()).map((a) => ({ ...a.entry }));
  }

  async cleanupOrphans(): Promise<{ killed: number; kept: number; removed: number }> {
    const excludeIds: string[] = [];
    const excludePids: number[] = [];
    const excludePaths: string[] = [];
    for (const active of this.active.values()) {
      excludeIds.push(active.entry.id);
      if (active.entry.pid > 0) {
        excludePids.push(active.entry.pid);
      }
      for (const p of active.cleanupPaths) {
        excludePaths.push(p);
      }
    }
    return cleanupOrphanSidecars(this.runtimeDir, {
      processPathFn: this.processPathFn,
      terminateFn: this.terminateFn,
      excludeIds,
      excludePids,
      excludePaths
    });
  }

  async startWireproxy(
    configText: string,
    opts?: {
      socksPort?: number;
      healthPort?: number;
      timeoutMs?: number;
      binaryPath?: string;
      expectedSha256?: string;
      signal?: AbortSignal;
    }
  ): Promise<SidecarHandle> {
    if (opts?.signal?.aborted) {
      throw new SidecarAbortedError();
    }
    const binary = await this.resolveAndVerify('wireproxy', opts?.binaryPath, opts?.expectedSha256);
    if (opts?.signal?.aborted) {
      throw new SidecarAbortedError();
    }
    const socksPort = opts?.socksPort ?? (await freePort());
    let healthPort = opts?.healthPort ?? (await freePort());
    if (healthPort === socksPort) {
      healthPort = await freePort();
    }
    const timeoutMs = opts?.timeoutMs ?? 25_000;
    const configPath = writeSecretConfig(this.runtimeDir, 'wireproxy', 'conf', configText);

    return this.launchManaged({
      kind: 'wireproxy',
      binary,
      args: ['-c', configPath, '-i', `127.0.0.1:${healthPort}`],
      goSidecar: true,
      socksPort,
      healthPort,
      configPath,
      extraCleanupPaths: [configPath],
      timeoutMs,
      pollIntervalMs: 150,
      readyCheck: () => this.healthCheckFn(healthPort),
      pongCheck: () => this.healthCheckFn(healthPort),
      label: 'VPN engine',
      signal: opts?.signal
    });
  }

  async startXray(
    configJson: string,
    opts?: {
      socksPort?: number;
      timeoutMs?: number;
      binaryPath?: string;
      expectedSha256?: string;
      signal?: AbortSignal;
    }
  ): Promise<SidecarHandle> {
    if (opts?.signal?.aborted) {
      throw new SidecarAbortedError();
    }
    const binary = await this.resolveAndVerify('xray', opts?.binaryPath, opts?.expectedSha256);
    if (opts?.signal?.aborted) {
      throw new SidecarAbortedError();
    }
    const socksPort = opts?.socksPort ?? (await freePort());
    const timeoutMs = opts?.timeoutMs ?? 15_000;
    const configPath = writeSecretConfig(this.runtimeDir, 'xray', 'json', configJson);

    return this.launchManaged({
      kind: 'xray',
      binary,
      args: ['run', '-c', configPath],
      goSidecar: true,
      socksPort,
      configPath,
      extraCleanupPaths: [configPath],
      timeoutMs,
      pollIntervalMs: 150,
      readyCheck: () => this.tcpProbeFn(socksPort),
      pongCheck: () => this.tcpProbeFn(socksPort),
      label: 'Xray engine',
      signal: opts?.signal
    });
  }

  async startSsh(opts: {
    host: string;
    port: number;
    username: string;
    socksPort?: number;
    privateKeyPem?: string;
    knownHostsEntry: string;
    timeoutMs?: number;
    binaryPath?: string;
    signal?: AbortSignal;
  }): Promise<SidecarHandle> {
    if (opts.signal?.aborted) {
      throw new SidecarAbortedError();
    }
    const binary = await this.resolveAndVerify('ssh', opts.binaryPath);
    if (opts.signal?.aborted) {
      throw new SidecarAbortedError();
    }
    const socksPort = opts.socksPort ?? (await freePort());
    const timeoutMs = opts.timeoutMs ?? 20_000;
    const knownHostsPath = writeSecretConfig(
      this.runtimeDir,
      'ssh-known-hosts',
      'txt',
      opts.knownHostsEntry
    );
    const extraCleanupPaths = [knownHostsPath];
    let identityFile: string | undefined;
    if (opts.privateKeyPem && opts.privateKeyPem.trim().length > 0) {
      identityFile = writeSecretConfig(this.runtimeDir, 'ssh-key', 'pem', opts.privateKeyPem);
      extraCleanupPaths.push(identityFile);
    }

    let args: string[];
    try {
      args = buildSshTunnelArgs({
        host: opts.host,
        port: opts.port,
        username: opts.username,
        socksPort,
        identityFile,
        knownHostsFile: knownHostsPath
      });
    } catch (err) {
      for (const p of extraCleanupPaths) {
        fs.rmSync(p, { force: true });
      }
      throw err;
    }

    return this.launchManaged({
      kind: 'ssh',
      binary,
      args,
      goSidecar: false,
      socksPort,
      configPath: knownHostsPath,
      extraCleanupPaths,
      timeoutMs,
      pollIntervalMs: 150,
      readyCheck: () => this.tcpProbeFn(socksPort),
      pongCheck: () => this.tcpProbeFn(socksPort),
      label: 'SSH tunnel',
      signal: opts.signal
    });
  }

  private async launchManaged(spec: {
    kind: SidecarKind;
    binary: string;
    args: string[];
    goSidecar: boolean;
    socksPort: number;
    healthPort?: number;
    configPath: string;
    extraCleanupPaths: string[];
    timeoutMs: number;
    pollIntervalMs: number;
    readyCheck: () => Promise<boolean>;
    pongCheck: () => Promise<boolean>;
    label: string;
    signal?: AbortSignal;
  }): Promise<SidecarHandle> {
    const cleanupFiles = (): void => {
      for (const p of spec.extraCleanupPaths) {
        fs.rmSync(p, { force: true });
      }
    };
    if (spec.signal?.aborted) {
      cleanupFiles();
      throw new SidecarAbortedError(`The ${spec.label} startup was cancelled.`);
    }

    const id = randomUUID();
    let child: ChildProcess;
    try {
      child = this.spawnFn(spec.binary, spec.args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: buildSidecarEnv(spec.goSidecar)
      });
    } catch (err) {
      cleanupFiles();
      throw new SidecarStartError(`Could not start the ${spec.label}: ${String(err)}`);
    }

    drainStream(child.stdout);
    const stderrDrain = drainStream(child.stderr);

    let exited = false;
    let exitCode: number | null = null;
    let stopPromise: Promise<void> | null = null;
    const pid = child.pid ?? 0;

    const handle: SidecarHandle = {
      id,
      kind: spec.kind,
      pid,
      socksPort: spec.socksPort,
      ...(spec.healthPort !== undefined ? { healthPort: spec.healthPort } : {}),
      configPath: spec.configPath,
      processExited: () => exited || child.exitCode !== null || child.signalCode !== null,
      pongReady: () => spec.pongCheck(),
      stop: async () => {
        if (!stopPromise) {
          stopPromise = (async () => {
            this.active.delete(id);
            this.syncLedger();
            try {
              if (!exited && child.exitCode === null && child.signalCode === null && pid > 0) {
                await this.terminateFn(pid);
              }
            } finally {
              cleanupFiles();
            }
          })();
        }
        return stopPromise;
      }
    };

    const entry: SidecarLedgerEntry = {
      id,
      kind: spec.kind,
      pid,
      exe: spec.binary,
      configPath: spec.configPath,
      startedAt: Date.now()
    };
    // Register immediately after spawn so shutdown and orphan cleanup always see in-flight startups.
    this.active.set(id, { entry, handle, cleanupPaths: [...spec.extraCleanupPaths] });
    this.syncLedger();

    child.once('exit', (code) => {
      exited = true;
      exitCode = code;
      if (this.active.delete(id)) {
        this.syncLedger();
      }
    });
    child.once('error', () => {
      exited = true;
      if (this.active.delete(id)) {
        this.syncLedger();
      }
    });

    const onAbort = (): void => {
      void handle.stop();
    };
    spec.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const deadline = Date.now() + spec.timeoutMs;
      while (true) {
        if (spec.signal?.aborted) {
          await handle.stop();
          throw new SidecarAbortedError(`The ${spec.label} startup was cancelled.`);
        }
        if (exited || child.exitCode !== null || child.signalCode !== null) {
          const detail = stderrDrain.getFirstLine();
          await handle.stop();
          throw new SidecarStartError(
            `The ${spec.label} stopped immediately (code ${exitCode ?? child.exitCode ?? 'unknown'}).${detail ? ` ${detail}` : ''}`
          );
        }
        if (await spec.readyCheck()) {
          if (spec.signal?.aborted) {
            await handle.stop();
            throw new SidecarAbortedError(`The ${spec.label} startup was cancelled.`);
          }
          break;
        }
        if (spec.signal?.aborted) {
          await handle.stop();
          throw new SidecarAbortedError(`The ${spec.label} startup was cancelled.`);
        }
        if (Date.now() >= deadline) {
          await handle.stop();
          throw new SidecarStartError(
            `The ${spec.label} did not come up within ${Math.round(spec.timeoutMs / 1000)} seconds.`
          );
        }
        await sleepWithSignal(spec.pollIntervalMs, spec.signal);
      }
    } finally {
      spec.signal?.removeEventListener('abort', onAbort);
    }

    return handle;
  }

  async stop(id: string): Promise<void> {
    const entry = this.active.get(id);
    if (entry) {
      await entry.handle.stop();
    }
  }

  async stopAll(): Promise<void> {
    const handles = Array.from(this.active.values()).map((a) => a.handle);
    for (const handle of handles) {
      await handle.stop();
    }
  }
}
