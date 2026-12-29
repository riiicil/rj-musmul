// Pinned on-demand cloudflared sidecar manager for RJ Musmul Agent API.
// Enforces:
// - Pinned release SHA-256 verification before every spawn (delete & refuse on mismatch)
// - On-demand download into injected binDir with atomic temp-file rename (and strict .tgz extraction on darwin-arm64)
// - Named tunnel token passed strictly via child environment TUNNEL_TOKEN (never argv, config, or logs)
// - Continuous bounded stdout/stderr draining + quick-tunnel trycloudflare.com hostname parsing
// - Minimal child env with GOMEMLIMIT=32MiB and GOGC=50 for Go sidecars
// - PID + executable-path orphan reaping and Windows taskkill /pid <pid> /T /F teardown
// - Public /v1/health verification via selfCheckHeaders + instance_id match

import { execFile, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import { terminateProcessTree } from '../network/sidecarManager';
import {
  selfCheckHeaders,
  type TunnelState,
  type TunnelStatus
} from './types';

const gunzip = promisify(zlib.gunzip);

// ------------------------------------------------------------------ pinned builds

export const TUNNEL_VERSION = '2026.10.4';

export interface TunnelArchiveSpec {
  sha256: string;
  entry: string;
  entryBytes: number;
}

export interface TunnelBinary {
  url: string;
  /** SHA-256 of the executable, re-checked before every start (or of the extracted file for archive builds). */
  sha256: string;
  /** Approximate download size in bytes for progress calculation when Content-Length is absent. */
  bytes: number;
  file: string;
  /** Present when Cloudflare ships this platform as a .tgz archive (darwin-arm64). */
  archive?: TunnelArchiveSpec;
}

export const TUNNEL_BINARIES: Record<string, TunnelBinary> = {
  'win32-x64': {
    url: `https://github.com/cloudflare/cloudflared/releases/download/${TUNNEL_VERSION}/cloudflared-windows-amd64.exe`,
    sha256: '411b16d40c8d872243efeb52c550053d00af0a8a97fbb32e730fb8aba429eaa8',
    bytes: 55_344_848,
    file: `cloudflared-${TUNNEL_VERSION}.exe`
  },
  'linux-x64': {
    url: `https://github.com/cloudflare/cloudflared/releases/download/${TUNNEL_VERSION}/cloudflared-linux-amd64`,
    sha256: 'ae5e8add7884b0531d66bbca4570d1de491ff6da51e4ebe7eb160cdf241d9e42',
    bytes: 40_247_428,
    file: `cloudflared-${TUNNEL_VERSION}`
  },
  'darwin-arm64': {
    url: `https://github.com/cloudflare/cloudflared/releases/download/${TUNNEL_VERSION}/cloudflared-darwin-arm64.tgz`,
    sha256: '49e7963072b2ca83fb44c09f4d4a7cda52d390c0c9c6f55bac83454a5bc43910',
    bytes: 19_834_425,
    file: `cloudflared-${TUNNEL_VERSION}`,
    archive: {
      sha256: '68b6bc4080ac1330234db2a9002d07f98b000537a1bd531a687b660d4160fa7f',
      entry: 'cloudflared',
      entryBytes: 39_485_008
    }
  }
};

export function currentTunnelBinary(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): TunnelBinary | null {
  return TUNNEL_BINARIES[`${platform}-${arch}`] ?? null;
}

export const TUNNEL_RESTART_DELAYS_S = [2, 5, 15, 30, 60] as const;
export const TUNNEL_STOP_TIMEOUT_MS = 3_000;
export const TUNNEL_ONLINE_TIMEOUT_MS = 90_000;
export const TUNNEL_STABLE_MS = 5 * 60_000;
export const TUNNEL_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
export const TUNNEL_HEALTH_INTERVAL_MS = 60_000;
export const TUNNEL_FAIL_THRESHOLD = 3;

export const TUNNEL_HOST_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const TUNNEL_MSG = {
  hashMismatch: 'Tunnel binary SHA-256 verification failed; the corrupted file was deleted. Click Retry to download again.',
  download: 'Failed to download cloudflared tunnel binary. Check network connectivity and retry.',
  unsupported: 'Cloudflare tunnel is not supported on this platform architecture.',
  noEdge: 'Unable to connect to Cloudflare edge. Check outbound firewall rules (port 7844).',
  quickRefused: 'Cloudflare refused to allocate a quick tunnel hostname (rate limited). Retry shortly.',
  badToken: 'Invalid Cloudflare tunnel token. Verify and re-enter the token from Cloudflare Zero Trust.',
  verify: 'Tunnel started, but the public URL did not respond with this RJ Musmul instance ID. Check hostname routing.',
  gaveUp: 'Tunnel stopped 5 consecutive times. Click Retry to restart.',
  missingNamed: 'Named tunnel requires both a tunnel token and a public hostname.',
  badHostname: 'Invalid named tunnel hostname (example: api.example.com).',
  lost: 'Tunnel connectivity lost; reconnecting.'
} as const;

// ------------------------------------------------------------------ errors & helpers

export class TunnelHashMismatchError extends Error {
  constructor(
    public readonly expected: string,
    public readonly actual: string,
    public readonly filePath?: string
  ) {
    super(
      filePath
        ? `Tunnel binary SHA-256 mismatch for ${path.basename(filePath)}; binary rejected.`
        : 'Tunnel binary SHA-256 mismatch; binary rejected.'
    );
    this.name = 'TunnelHashMismatchError';
  }
}

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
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

function removeFile(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Best-effort cleanup.
  }
}

function realOrSame(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

export function sameExecutablePath(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform
): boolean {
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
        (err, stdout) => resolve(err ? null : stdout.trim() || null)
      );
    });
  }
  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      execFile(
        '/usr/sbin/lsof',
        ['-a', '-p', String(Math.trunc(pid)), '-d', 'txt', '-Fn'],
        { timeout: 10_000 },
        (_err, stdout) => {
          const text = String(stdout ?? '');
          for (const line of text.split('\n')) {
            if (line.startsWith('n/')) {
              resolve(line.slice(1));
              return;
            }
          }
          try {
            process.kill(pid, 0);
            resolve('');
          } catch {
            resolve(null);
          }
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

/** Minimal environment for cloudflared (Go sidecar limits + optional TUNNEL_TOKEN only in env). */
export function buildTunnelEnv(token?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of KEEP_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  env.GOMEMLIMIT = '32MiB';
  env.GOGC = '50';
  if (token) {
    env.TUNNEL_TOKEN = token;
  }
  return env;
}

const STRICT_TAR_SLACK = 1024 * 1024;

export interface StrictTarEntry {
  entry: string;
  bytes: number;
}

/**
 * Strict tar.gz extraction for macOS cloudflared archives:
 * - Bounded gunzip output (prevents gzip bombs)
 * - Verifies every tar header checksum
 * - Allows only regular files and directories with clean relative paths (no '..', no symlinks/PAX)
 * - Requires exact entry name and exact pinned byte size
 */
export async function extractTarGzEntryStrict(buf: Buffer, want: StrictTarEntry): Promise<Buffer> {
  let tar: Buffer;
  try {
    tar = await gunzip(buf, { maxOutputLength: want.bytes + STRICT_TAR_SLACK });
  } catch (e) {
    throw new Error(
      e instanceof RangeError || (e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
        ? 'Archive inflates beyond the pinned size.'
        : 'Not a valid gzip archive.'
    );
  }

  const field = (offset: number, len: number): string => {
    const slice = tar.subarray(offset, offset + len);
    const zero = slice.indexOf(0);
    return slice.toString('utf8', 0, zero < 0 ? len : zero);
  };
  const norm = (name: string): string => name.replace(/^(\.\/)+/, '');

  let found: Buffer | null = null;
  let off = 0;
  for (;;) {
    if (off + 512 > tar.length) {
      throw new Error('Truncated tar archive.');
    }
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) {
      break;
    }
    let sum = 0;
    for (let i = 0; i < 512; i += 1) {
      sum += i >= 148 && i < 156 ? 32 : header[i];
    }
    const stored = parseInt(field(off + 148, 8).trim() || '-1', 8);
    if (stored !== sum) {
      throw new Error('Corrupt tar header checksum.');
    }
    const sizeText = field(off + 124, 12).trim();
    if (!/^[0-7]+$/.test(sizeText)) {
      throw new Error('Corrupt tar entry size.');
    }
    const size = parseInt(sizeText, 8);
    const type = String.fromCharCode(header[156] || 48);
    const prefix = field(off + 257, 6).startsWith('ustar') ? field(off + 345, 155) : '';
    const name = norm(prefix ? `${prefix}/${field(off, 100)}` : field(off, 100));
    if (type !== '0' && type !== '5') {
      throw new Error(`Refused tar entry type ${JSON.stringify(type)}.`);
    }
    if (type === '5' && (name === '' || name === '.')) {
      off += 512 + Math.ceil(size / 512) * 512;
      continue;
    }
    if (!name || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) {
      throw new Error('Refused unsafe tar entry path.');
    }
    const dataEnd = off + 512 + size;
    if (dataEnd > tar.length) {
      throw new Error('Truncated tar entry data.');
    }
    if (type === '0' && name === norm(want.entry)) {
      if (found) {
        throw new Error(`${want.entry} appears multiple times in archive.`);
      }
      if (size !== want.bytes) {
        throw new Error(`${want.entry} has ${size} bytes, expected ${want.bytes}.`);
      }
      found = Buffer.from(tar.subarray(off + 512, dataEnd));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }

  if (!found) {
    throw new Error(`${want.entry} not found in archive.`);
  }
  return found;
}

export async function downloadVerified(opts: {
  url: string;
  dest: string;
  sha256: string;
  expectedBytes: number;
  maxBytes?: number;
  timeoutMs: number;
  fetchFn: typeof fetch;
  cancelled: () => boolean;
  onProgress: (progress: number) => void;
}): Promise<number> {
  const part = `${opts.dest}.part`;
  const maxBytes = opts.maxBytes ?? Math.max(opts.expectedBytes * 2, 128 * 1024 * 1024);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeoutMs);
  try {
    const maxRedirects = 5;
    let currentUrl = opts.url;
    let res: Response | null = null;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch {
        throw new Error('Download URL is invalid.');
      }
      if (parsed.protocol !== 'https:') {
        throw new Error(`Refused non-HTTPS download URL protocol: ${parsed.protocol}`);
      }
      res = await opts.fetchFn(currentUrl, { signal: ac.signal, redirect: 'manual' });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel?.().catch(() => undefined);
        if (!location) {
          throw new Error(`Redirect HTTP ${res.status} missing Location header.`);
        }
        if (hop === maxRedirects) {
          throw new Error('Too many redirects while downloading tunnel binary.');
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          throw new Error('Redirect Location URL is invalid.');
        }
        if (nextUrl.protocol !== 'https:') {
          throw new Error(`Refused redirect to non-HTTPS protocol: ${nextUrl.protocol}`);
        }
        currentUrl = nextUrl.toString();
        continue;
      }
      break;
    }
    if (!res) {
      throw new Error('Download failed without response.');
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const rawContentLength = res.headers.get('content-length');
    const contentLength = rawContentLength !== null ? Number(rawContentLength) : Number.NaN;
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      ac.abort();
      await res.body?.cancel?.().catch(() => undefined);
      throw new Error(`Download exceeds maximum allowed size (${maxBytes} bytes).`);
    }
    const total =
      Number.isFinite(contentLength) && contentLength > 0 ? contentLength : opts.expectedBytes;
    const hash = createHash('sha256');
    const out = fs.createWriteStream(part);
    let got = 0;
    let lastReport = 0;

    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        for (;;) {
          if (opts.cancelled()) {
            ac.abort();
            await reader.cancel().catch(() => undefined);
            throw new Error('cancelled');
          }
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          got += value.length;
          if (got > maxBytes) {
            ac.abort();
            await reader.cancel().catch(() => undefined);
            throw new Error(`Download exceeds maximum allowed size (${maxBytes} bytes).`);
          }
          hash.update(value);
          if (!out.write(value)) {
            await new Promise<void>((r) => out.once('drain', r));
          }
          const now = Date.now();
          if (now - lastReport > 250) {
            lastReport = now;
            opts.onProgress(Math.min(1, got / Math.max(1, total)));
          }
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        if (opts.cancelled()) {
          throw new Error('cancelled');
        }
        got = buf.length;
        if (got > maxBytes) {
          ac.abort();
          throw new Error(`Download exceeds maximum allowed size (${maxBytes} bytes).`);
        }
        hash.update(buf);
        if (!out.write(buf)) {
          await new Promise<void>((r) => out.once('drain', r));
        }
        opts.onProgress(1);
      }
    } finally {
      await new Promise<void>((resolve) => {
        if (out.closed) {
          resolve();
          return;
        }
        out.once('close', () => resolve());
        out.once('error', () => resolve());
        out.end();
      });
    }

    const digest = hash.digest('hex').toLowerCase();
    const expected = opts.sha256.toLowerCase();
    if (digest !== expected) {
      throw new TunnelHashMismatchError(expected, digest, opts.dest);
    }
    fs.renameSync(part, opts.dest);
    return got;
  } catch (err) {
    removeFile(part);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------------ manager

export interface TunnelRun {
  mode: 'quick' | 'named';
  originPort: number;
  /** Named tunnels: public hostname configured in Cloudflare. */
  hostname?: string;
  /** Named tunnels: connector token (passed via TUNNEL_TOKEN env only). */
  token?: string;
}

export interface TunnelDeps {
  binDir: string;
  binary: TunnelBinary | null;
  instanceId: string;
  /** Per-run secret sent on health checks so /v1/health probes stay out of request logs. */
  selfCheckToken?: string;
  fetch?: typeof fetch;
  log?: (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>) => void;
  onChange?: (status: TunnelStatus) => void;
  now?: () => number;
  spawn?: typeof nodeSpawn;
  processPath?: (pid: number) => Promise<string | null>;
  kill?: (pid: number) => void;
  delaysS?: readonly number[];
  onlineTimeoutMs?: number;
  probeIntervalMs?: number;
  healthIntervalMs?: number;
  failThreshold?: number;
  platform?: NodeJS.Platform;
}

export class TunnelManager {
  private status: TunnelStatus = {
    state: 'off',
    progress: null,
    url: null,
    error: null,
    since: null,
    attempt: 0,
    hasToken: false
  };
  private child: ChildProcess | null = null;
  private retiring = new WeakSet<ChildProcess>();
  private seq = 0;
  private gen = 0;
  private healthTimer: NodeJS.Timeout | null = null;
  private healthFails = 0;
  private run: TunnelRun | null = null;
  private hostname: string | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  private stderrBudget = { windowStart: 0, lines: 0 };
  private lastStderrError: string | null = null;

  constructor(private readonly d: TunnelDeps) {}

  get exePath(): string | null {
    return this.d.binary ? path.join(this.d.binDir, this.d.binary.file) : null;
  }

  private get pidFile(): string {
    return path.join(this.d.binDir, 'tunnel.pid');
  }

  private get configFile(): string {
    return path.join(this.d.binDir, 'cloudflared-rjmm.yml');
  }

  private get platform(): NodeJS.Platform {
    return this.d.platform ?? process.platform;
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  private fetchFn(): typeof fetch {
    return this.d.fetch ?? globalThis.fetch;
  }

  private log(level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>): void {
    this.d.log?.(level, msg, data);
  }

  getStatus(): TunnelStatus {
    return { ...this.status };
  }

  /** Hostnames the API server must accept as public hosts right now (including during verification). */
  publicHosts(): string[] {
    return this.hostname ? [this.hostname] : [];
  }

  childPid(): number | null {
    return this.child?.pid ?? null;
  }

  private set(state: TunnelState, patch: Partial<TunnelStatus> = {}): void {
    const changed = state !== this.status.state;
    this.status = {
      ...this.status,
      ...patch,
      state,
      since: changed ? this.now() : this.status.since
    };
    this.d.onChange?.(this.getStatus());
  }

  setHasToken(v: boolean): void {
    if (this.status.hasToken !== v) {
      this.status = { ...this.status, hasToken: v };
      this.d.onChange?.(this.getStatus());
    }
  }

  // ---------------------------------------------------------------- lifecycle

  start(run: TunnelRun): void {
    const normalizedRun: TunnelRun =
      run.mode === 'named' && typeof run.hostname === 'string'
        ? { ...run, hostname: run.hostname.trim().toLowerCase() }
        : run;
    if (
      normalizedRun.mode === 'named' &&
      normalizedRun.hostname !== undefined &&
      (!normalizedRun.hostname || !TUNNEL_HOST_RE.test(normalizedRun.hostname))
    ) {
      const seq = ++this.seq;
      void this.halt().then(() => {
        if (seq !== this.seq) {
          return;
        }
        this.hostname = null;
        this.set('error', { error: TUNNEL_MSG.badHostname, url: null, progress: null });
      });
      return;
    }
    const same =
      this.run !== null &&
      JSON.stringify(this.run) === JSON.stringify(normalizedRun) &&
      this.status.state !== 'error' &&
      this.status.state !== 'off';
    if (same) {
      return;
    }
    const seq = ++this.seq;
    void this.halt().then(() => {
      if (seq !== this.seq) {
        return;
      }
      this.run = normalizedRun;
      this.status.attempt = 0;
      void this.launch(++this.gen);
    });
  }

  retry(): void {
    if (!this.run) {
      return;
    }
    const run = this.run;
    this.run = null;
    this.start(run);
  }

  async stop(): Promise<void> {
    ++this.seq;
    await this.halt();
  }

  private killPid(pid: number): void {
    if (this.d.kill) {
      this.d.kill(pid);
      return;
    }
    terminateProcessTree(pid, { platform: this.platform });
  }

  private terminateChild(child: ChildProcess): void {
    const pid = child.pid;
    if (this.d.kill && pid && pid > 0) {
      try {
        this.d.kill(pid);
      } catch {
        // Ignore kill errors.
      }
    } else if (!this.d.spawn && pid && pid > 0 && this.platform === 'win32') {
      terminateProcessTree(pid, { platform: 'win32' });
    }
    try {
      child.kill();
    } catch {
      // Child already exited.
    }
  }

  private async halt(): Promise<void> {
    this.gen += 1;
    this.run = null;
    this.hostname = null;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
    this.stopHealth();

    const child = this.child;
    this.child = null;
    if (child) {
      this.retiring.add(child);
    }
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            if (child.pid && !this.d.spawn && this.platform === 'win32') {
              terminateProcessTree(child.pid, { platform: 'win32' });
            }
            child.kill('SIGKILL');
          } catch {
            // Already gone.
          }
          resolve();
        }, TUNNEL_STOP_TIMEOUT_MS);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          this.terminateChild(child);
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }

    removeFile(this.pidFile);
    if (this.status.state !== 'off' || this.status.url || this.status.error) {
      this.set('off', { url: null, error: null, progress: null, attempt: 0 });
    }
  }

  /** Synchronous kill for app shutdown. */
  killNow(): void {
    this.gen += 1;
    this.seq += 1;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
    this.stopHealth();
    if (this.child) {
      this.retiring.add(this.child);
      this.terminateChild(this.child);
    }
    this.child = null;
    removeFile(this.pidFile);
  }

  /** Reaps a leftover cloudflared process only when both PID and executable path match ours. */
  async cleanupOrphan(): Promise<'none' | 'killed' | 'kept'> {
    let rec: { pid?: unknown; exe?: unknown } | null = null;
    try {
      rec = JSON.parse(fs.readFileSync(this.pidFile, 'utf8')) as { pid?: unknown; exe?: unknown };
    } catch {
      return 'none';
    }
    removeFile(this.pidFile);
    if (
      !rec ||
      typeof rec.pid !== 'number' ||
      !Number.isInteger(rec.pid) ||
      rec.pid <= 0 ||
      typeof rec.exe !== 'string'
    ) {
      return 'none';
    }
    const actual = await (this.d.processPath ?? defaultProcessPath)(rec.pid);
    const ours = this.exePath;
    if (
      actual &&
      ours &&
      sameExecutablePath(actual, rec.exe, this.platform) &&
      sameExecutablePath(actual, ours, this.platform)
    ) {
      try {
        this.killPid(rec.pid);
        this.log('info', 'Stopped leftover cloudflared tunnel process.', { pid: rec.pid });
        return 'killed';
      } catch {
        return 'kept';
      }
    }
    if (actual !== null) {
      this.log('info', 'Leftover tunnel PID belongs to another executable; leaving untouched.', {
        pid: rec.pid
      });
    }
    return actual === null ? 'none' : 'kept';
  }

  // ---------------------------------------------------------------- pinned binary

  /**
   * Ensures the pinned cloudflared binary exists and matches its SHA-256.
   * Re-verifies SHA-256 before every spawn; deletes corrupted files and throws TunnelHashMismatchError.
   */
  async ensureBinary(gen: number = this.gen): Promise<string> {
    const b = this.d.binary;
    const exe = this.exePath;
    if (!b || !exe) {
      throw new Error(TUNNEL_MSG.unsupported);
    }
    fs.mkdirSync(this.d.binDir, { recursive: true });

    if (fs.existsSync(exe)) {
      const actual = (await sha256File(exe)).toLowerCase();
      const expected = b.sha256.toLowerCase();
      if (actual === expected) {
        return exe;
      }
      removeFile(exe);
      this.log('warn', 'Tunnel binary SHA-256 mismatch; deleted corrupted binary.', {
        expected,
        actual
      });
      throw new TunnelHashMismatchError(expected, actual, exe);
    }

    this.set('downloading', { progress: 0, error: null });
    if (b.archive) {
      return this.ensureFromArchive(gen, b, b.archive, exe);
    }

    try {
      const got = await downloadVerified({
        url: b.url,
        dest: exe,
        sha256: b.sha256,
        expectedBytes: b.bytes,
        timeoutMs: TUNNEL_DOWNLOAD_TIMEOUT_MS,
        fetchFn: this.fetchFn(),
        cancelled: () => gen !== this.gen,
        onProgress: (progress) => this.set('downloading', { progress })
      });
      if (this.platform !== 'win32') {
        fs.chmodSync(exe, 0o755);
      }
      this.log('info', 'Tunnel binary downloaded and verified.', { bytes: got });
      return exe;
    } catch (err) {
      if (err instanceof TunnelHashMismatchError) {
        this.log('warn', 'Downloaded tunnel binary SHA-256 mismatch.', {
          expected: err.expected,
          actual: err.actual
        });
        throw err;
      }
      if ((err as Error)?.message === 'cancelled') {
        throw err;
      }
      this.log('warn', 'Tunnel binary download failed.', { error: String(err) });
      throw new Error(TUNNEL_MSG.download);
    }
  }

  private async ensureFromArchive(
    gen: number,
    b: TunnelBinary,
    archiveSpec: TunnelArchiveSpec,
    exe: string
  ): Promise<string> {
    const archivePath = path.join(this.d.binDir, path.basename(new URL(b.url).pathname));
    const part = `${exe}.part`;
    try {
      const got = await downloadVerified({
        url: b.url,
        dest: archivePath,
        sha256: archiveSpec.sha256,
        expectedBytes: b.bytes,
        timeoutMs: TUNNEL_DOWNLOAD_TIMEOUT_MS,
        fetchFn: this.fetchFn(),
        cancelled: () => gen !== this.gen,
        onProgress: (progress) => this.set('downloading', { progress })
      });
      let data: Buffer;
      try {
        data = await extractTarGzEntryStrict(await fs.promises.readFile(archivePath), {
          entry: archiveSpec.entry,
          bytes: archiveSpec.entryBytes
        });
      } catch (err) {
        this.log('warn', 'Tunnel archive rejected during extraction.', {
          error: (err as Error).message
        });
        throw new TunnelHashMismatchError(archiveSpec.sha256, 'invalid-archive', archivePath);
      }
      const actual = createHash('sha256').update(data).digest('hex').toLowerCase();
      const expected = b.sha256.toLowerCase();
      if (actual !== expected) {
        throw new TunnelHashMismatchError(expected, actual, exe);
      }
      fs.writeFileSync(part, data, { mode: 0o755 });
      if (this.platform !== 'win32') {
        fs.chmodSync(part, 0o755);
      }
      fs.renameSync(part, exe);
      this.log('info', 'Tunnel archive binary extracted and verified.', { bytes: got });
      return exe;
    } catch (err) {
      if (err instanceof TunnelHashMismatchError) {
        this.log('warn', 'Downloaded tunnel archive SHA-256 mismatch.', {
          expected: err.expected,
          actual: err.actual
        });
        throw err;
      }
      if ((err as Error)?.message === 'cancelled') {
        throw err;
      }
      this.log('warn', 'Tunnel archive download failed.', { error: String(err) });
      throw new Error(TUNNEL_MSG.download);
    } finally {
      removeFile(archivePath);
      removeFile(part);
    }
  }

  // ---------------------------------------------------------------- run loop

  private async launch(gen: number): Promise<void> {
    const run = this.run;
    if (!run || gen !== this.gen) {
      return;
    }
    if (run.mode === 'named' && (!run.token || !run.hostname)) {
      this.hostname = null;
      this.set('error', { error: TUNNEL_MSG.missingNamed, url: null, progress: null });
      return;
    }
    const namedHost = run.mode === 'named' ? run.hostname!.trim().toLowerCase() : null;
    if (run.mode === 'named' && (!namedHost || !TUNNEL_HOST_RE.test(namedHost))) {
      this.hostname = null;
      this.set('error', { error: TUNNEL_MSG.badHostname, url: null, progress: null });
      return;
    }

    let exe: string;
    try {
      exe = await this.ensureBinary(gen);
    } catch (err) {
      if (gen !== this.gen) {
        return;
      }
      const message =
        err instanceof TunnelHashMismatchError
          ? TUNNEL_MSG.hashMismatch
          : (err as Error)?.message || TUNNEL_MSG.download;
      this.hostname = null;
      this.set('error', { error: message, progress: null, url: null });
      return;
    }

    if (gen !== this.gen) {
      return;
    }
    this.set('starting', { progress: null, error: null, url: null });

    const metricsPort = await freePort();
    if (gen !== this.gen) {
      return;
    }

    fs.mkdirSync(this.d.binDir, { recursive: true });
    fs.writeFileSync(
      this.configFile,
      '# RJ Musmul: intentionally empty so any machine-wide cloudflared config is ignored.\n',
      'utf8'
    );

    const args = [
      'tunnel',
      '--config',
      this.configFile,
      '--no-autoupdate',
      '--metrics',
      `127.0.0.1:${metricsPort}`,
      '--loglevel',
      'info'
    ];
    if (run.mode === 'quick') {
      args.push('--url', `http://127.0.0.1:${run.originPort}`);
    } else {
      args.push('run');
    }

    this.hostname = namedHost;
    this.lastStderrError = null;

    let child: ChildProcess;
    try {
      child = (this.d.spawn ?? nodeSpawn)(exe, args, {
        windowsHide: true,
        shell: false,
        env: buildTunnelEnv(run.mode === 'named' ? run.token : undefined),
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      this.log('error', 'Failed to spawn cloudflared process.', { error: String(err) });
      this.failed(gen, TUNNEL_MSG.noEdge);
      return;
    }

    this.child = child;
    if (child.pid) {
      fs.writeFileSync(
        this.pidFile,
        JSON.stringify({ pid: child.pid, exe, startedAt: this.now() }),
        'utf8'
      );
    }

    const createFeeder = () => {
      let buf = '';
      return (chunk: Buffer | string) => {
        buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          this.onStderr(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
        }
        if (buf.length > 16_384) {
          buf = '';
        }
      };
    };

    child.stdout?.on('data', createFeeder());
    child.stderr?.on('data', createFeeder());
    child.stdout?.on('error', () => {
      // Pipe teardown error is non-fatal.
    });
    child.stderr?.on('error', () => {
      // Pipe teardown error is non-fatal.
    });
    child.on('error', (err) => {
      this.log('warn', 'Tunnel child process error.', { error: String(err) });
    });
    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null;
      }
      if (this.retiring.has(child) || gen !== this.gen) {
        return;
      }
      this.stopHealth();
      this.log('warn', 'Tunnel process exited unexpectedly.', { code, signal });
      removeFile(this.pidFile);
      this.failed(gen, this.lastStderrError ?? TUNNEL_MSG.noEdge);
    });

    const deadline = Date.now() + (this.d.onlineTimeoutMs ?? TUNNEL_ONLINE_TIMEOUT_MS);
    const interval = this.d.probeIntervalMs ?? 2_000;
    while (gen === this.gen && Date.now() < deadline && this.child === child) {
      if (!this.hostname) {
        this.hostname = await this.readQuickHostname(metricsPort);
      }
      if (this.hostname) {
        if (this.status.state !== 'verifying') {
          this.set('verifying', { url: `https://${this.hostname}` });
        }
        if (await this.probe(this.hostname)) {
          if (gen !== this.gen) {
            return;
          }
          this.set('online', { url: `https://${this.hostname}`, error: null });
          this.log('info', 'Tunnel is online and verified.', { mode: run.mode });
          this.stableTimer = setTimeout(() => {
            if (gen === this.gen) {
              this.status.attempt = 0;
            }
          }, TUNNEL_STABLE_MS);
          this.stableTimer.unref?.();
          this.startHealth(gen, child);
          return;
        }
      }
      await new Promise((r) => setTimeout(r, interval));
    }

    if (gen !== this.gen || this.child !== child) {
      return;
    }
    this.log('warn', 'Tunnel did not verify before timeout.', {
      mode: run.mode,
      hasHostname: Boolean(this.hostname)
    });
    const reason = this.lastStderrError ?? (this.hostname ? TUNNEL_MSG.verify : TUNNEL_MSG.noEdge);
    this.child = null;
    this.retiring.add(child);
    this.terminateChild(child);
    removeFile(this.pidFile);
    this.failed(gen, reason);
  }

  // ---------------------------------------------------------------- health monitoring

  private stopHealth(): void {
    if (this.healthTimer) {
      clearTimeout(this.healthTimer);
      this.healthTimer = null;
    }
    this.healthFails = 0;
  }

  private startHealth(gen: number, child: ChildProcess): void {
    this.stopHealth();
    const tick = (): void => {
      this.healthTimer = setTimeout(async () => {
        this.healthTimer = null;
        if (gen !== this.gen || this.child !== child || !this.hostname) {
          return;
        }
        const ok = await this.probe(this.hostname);
        if (gen !== this.gen || this.child !== child) {
          return;
        }
        if (ok) {
          this.healthFails = 0;
          tick();
          return;
        }
        this.healthFails += 1;
        this.log('warn', 'Tunnel periodic health check failed.', { fails: this.healthFails });
        if (this.healthFails < (this.d.failThreshold ?? TUNNEL_FAIL_THRESHOLD)) {
          tick();
          return;
        }
        this.healthFails = 0;
        this.child = null;
        this.retiring.add(child);
        this.terminateChild(child);
        removeFile(this.pidFile);
        this.failed(gen, TUNNEL_MSG.lost);
      }, this.d.healthIntervalMs ?? TUNNEL_HEALTH_INTERVAL_MS);
      this.healthTimer.unref?.();
    };
    tick();
  }

  private failed(gen: number, reason: string): void {
    if (gen !== this.gen) {
      return;
    }
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
    const attempt = this.status.attempt + 1;
    const delays = this.d.delaysS ?? TUNNEL_RESTART_DELAYS_S;
    if (attempt > delays.length) {
      this.hostname = null;
      this.set('error', { error: `${TUNNEL_MSG.gaveUp} (${reason})`, url: null, attempt });
      return;
    }
    const delayS = delays[attempt - 1];
    this.set('retrying', { error: reason, url: null, attempt });
    const nextNamedHost =
      this.run?.mode === 'named' ? (this.run.hostname?.trim().toLowerCase() ?? '') : '';
    this.hostname =
      this.run?.mode === 'named' && TUNNEL_HOST_RE.test(nextNamedHost) ? nextNamedHost : null;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (gen === this.gen) {
        void this.launch(gen);
      }
    }, delayS * 1000);
    this.retryTimer.unref?.();
  }

  private async readQuickHostname(metricsPort: number): Promise<string | null> {
    try {
      const res = await this.fetchFn()(`http://127.0.0.1:${metricsPort}/quicktunnel`, {
        signal: AbortSignal.timeout(2_000),
        redirect: 'error'
      });
      if (!res.ok) {
        return null;
      }
      const data = (await res.json()) as { hostname?: unknown };
      const host = typeof data.hostname === 'string' ? data.hostname.trim().toLowerCase() : '';
      return TUNNEL_HOST_RE.test(host) ? host : null;
    } catch {
      return null;
    }
  }

  private async probe(hostname: string): Promise<boolean> {
    try {
      const res = await this.fetchFn()(`https://${hostname}/v1/health`, {
        signal: AbortSignal.timeout(8_000),
        headers: selfCheckHeaders(this.d.selfCheckToken),
        redirect: 'error'
      });
      if (!res.ok) {
        return false;
      }
      const data = (await res.json()) as { instance_id?: unknown; instance?: unknown };
      const remoteId =
        typeof data.instance_id === 'string'
          ? data.instance_id
          : typeof data.instance === 'string'
            ? data.instance
            : null;
      return remoteId === this.d.instanceId;
    } catch {
      return false;
    }
  }

  private onStderr(raw: string): void {
    let line = raw.trim();
    if (!line) {
      return;
    }
    if (this.run?.token && line.includes(this.run.token)) {
      line = line.split(this.run.token).join('[REDACTED]');
    }
    if (/failed to (request|unmarshal) quick tunnel|429 Too Many Requests/i.test(line)) {
      this.lastStderrError = TUNNEL_MSG.quickRefused;
    } else if (/Unauthorized|invalid tunnel secret|token is not valid|Provided Tunnel token/i.test(line)) {
      this.lastStderrError = TUNNEL_MSG.badToken;
    } else if (/failed to dial to edge|dial tcp .*7844|edge discovery: error/i.test(line)) {
      this.lastStderrError = TUNNEL_MSG.noEdge;
    }
    if (!this.hostname && this.run?.mode === 'quick') {
      const match = /https:\/\/([a-z0-9-]+\.trycloudflare\.com)/i.exec(line);
      if (match) {
        this.hostname = match[1].toLowerCase();
      }
    }
    const now = Date.now();
    if (now - this.stderrBudget.windowStart > 60_000) {
      this.stderrBudget = { windowStart: now, lines: 0 };
    }
    if (this.stderrBudget.lines < 30) {
      this.stderrBudget.lines += 1;
      this.log(/ERR|error/i.test(line) ? 'warn' : 'info', 'cloudflared', {
        line: line.slice(0, 300)
      });
    }
  }
}
