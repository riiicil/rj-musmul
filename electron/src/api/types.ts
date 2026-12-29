// Shared types, constants, scope rules, RFC 9457 problem details, key/token
// crypto helpers, network policy, and token-bucket rate limiting for the
// RJ Musmul local Agent API, MCP server, OAuth 2.1, and tunnel sidecar.
// Pure TypeScript / Node built-ins only; English-only; zero native emoji.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// ------------------------------------------------------------------ core types

export type ApiScope = 'read' | 'generate' | 'staff';
export type ApiAccess = 'local' | 'lan';

export const API_BUCKETS = {
  create: { capacity: 30, perMinute: 120 },
  read: { capacity: 60, perMinute: 240 },
  upload: { capacity: 10, perMinute: 60 },
  publicRead: { capacity: 30, perMinute: 60 },
  oauthRegister: { capacity: 10, perMinute: 20 },
  oauthRegisterGlobal: { capacity: 20, perMinute: 30 },
  authfail: { capacity: 10, perMinute: 20 },
  authfailGlobal: { capacity: 40, perMinute: 120 }
} as const;

export type ApiBucket = keyof typeof API_BUCKETS;

export interface KeyCtx {
  id: string;
  name: string;
  scope: ApiScope;
  via: 'key' | 'oauth';
  base: string;
}

export interface ApiKeyView {
  id: string;
  name: string;
  scope: ApiScope;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface ApiRequestLog {
  seq: number;
  ts: number;
  keyName: string | null;
  method: string;
  route: string;
  status: number;
  durationMs: number;
  code: string | null;
  ipMasked: string | null;
  via: 'local' | 'lan' | 'tunnel' | 'domain';
}

export type TunnelState =
  | 'off'
  | 'downloading'
  | 'starting'
  | 'verifying'
  | 'online'
  | 'retrying'
  | 'error';

export interface TunnelStatus {
  state: TunnelState;
  progress: number | null;
  url: string | null;
  error: string | null;
  since: number | null;
  attempt: number;
  hasToken: boolean;
}

export type ApiJobStatus =
  | 'queued'
  | 'running'
  | 'needs_review'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

// ------------------------------------------------------------------ constants

export const API_DEFAULT_PORT = 47821;
export const API_PORT_MIN = 1024;
export const API_PORT_MAX = 65535;

export const API_KEY_PREFIX = 'msk_';
export const API_KEY_MAX_ACTIVE = 20;
export const API_KEY_NAME_MAX = 40;
export const API_AUTH_FAIL_DELAY_MS = 300;
export const API_KEY_TOUCH_MS = 60_000;

export const API_JSON_MAX_BYTES = 64 * 1024;
export const API_CHAT_JSON_MAX_BYTES = 256 * 1024;
export const API_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
export const API_IMPORT_MAX_BYTES = 80 * 1024 * 1024;
export const API_MCP_REF_MAX_BYTES = 8 * 1024 * 1024;
export const API_MCP_MAX_BYTES = 12 * 1024 * 1024;
export const MCP_FILE_TEXT_MAX_BYTES = 256 * 1024;

export const API_WAIT_MAX_S = 50;
export const API_WAITS_PER_KEY = 8;
export const API_WAITS_TOTAL = 32;
export const TASK_WAIT_MAX_S = 120;
export const TASK_WAIT_DEFAULT_S = 50;
export const TASK_WAITS_PER_KEY = 40;
export const TASK_WAITS_TOTAL = 200;

export const API_LIST_DEFAULT = 20;
export const API_LIST_MAX = 100;
export const API_IDEMPOTENCY_MAX = 100;
export const API_UNFINISHED_PER_KEY = 400;
export const API_OPEN_TASKS_PER_KEY = 400;

export const API_SIGNED_URL_TTL_S = 3600;
export const EXPORT_LINK_TTL_S = 600;

export const API_LOG_RETENTION_DAYS = 14;
export const API_LOG_MAX_ROWS = 20_000;
export const API_LOG_PRUNE_INTERVAL = 250;

export const API_REPLIES_TTL_MS = 24 * 3_600_000;
export const API_REPLIES_MAX_ROWS = 5_000;
export const API_REPLIES_PRUNE_INTERVAL = 100;

export const RATE_LIMITER_MAX_BUCKETS = 10_000;

export const API_HEADERS_TIMEOUT_MS = 10_000;
export const API_REQUEST_TIMEOUT_MS = 120_000;
export const API_KEEPALIVE_TIMEOUT_MS = 5_000;
export const API_MAX_CONNECTIONS = 128;
export const API_MAX_REQUESTS_PER_SOCKET = 100;
export const API_MAX_HEADER_BYTES = 16 * 1024;

export const SELFCHECK_HEADER = 'x-rjmm-selfcheck';

export function selfCheckHeaders(token?: string): Record<string, string> {
  return token
    ? { 'User-Agent': 'RJMusmul-selfcheck', [SELFCHECK_HEADER]: token }
    : { 'User-Agent': 'RJMusmul-selfcheck' };
}

// ------------------------------------------------------------------ scopes

export const API_SCOPES: readonly ApiScope[] = ['read', 'generate', 'staff'];

const SCOPE_RANK: Record<ApiScope, number> = {
  read: 0,
  generate: 1,
  staff: 2
};

export const API_SCOPE_LABEL: Record<ApiScope, string> = {
  read: 'Read only',
  generate: 'Generate and cancel',
  staff: 'Manage employees'
};

export function isApiScope(v: unknown): v is ApiScope {
  return typeof v === 'string' && (API_SCOPES as readonly string[]).includes(v);
}

export function parseApiScope(v: unknown): ApiScope {
  return isApiScope(v) ? v : 'read';
}

export function scopeAllows(have: ApiScope, need: ApiScope): boolean {
  return SCOPE_RANK[have] >= SCOPE_RANK[need];
}

export function widestScope(scopes: readonly string[]): ApiScope {
  if (scopes.includes('staff')) return 'staff';
  if (scopes.includes('generate')) return 'generate';
  return 'read';
}

export function scopeRefusal(need: ApiScope): string {
  if (need === 'staff') {
    return 'This credential does not have the "staff" scope. Create a "Manage employees" API key or re-authorize the connected app with staff permission.';
  }
  if (need === 'generate') {
    return 'This credential only has read access. Create a "Generate and cancel" API key or grant the "generate" scope to submit work.';
  }
  return 'This credential does not have sufficient scope for this operation.';
}

// ------------------------------------------------------------------ RFC 9457 problems

export type ApiErrorCode =
  | 'invalid_request'
  | 'invalid_api_key'
  | 'insufficient_scope'
  | 'not_found'
  | 'method_not_allowed'
  | 'upload_too_large'
  | 'body_too_large'
  | 'unsupported_media_type'
  | 'capability_unavailable'
  | 'idempotency_conflict'
  | 'rate_limited'
  | 'queue_full'
  | 'too_many_waits'
  | 'job_not_cancellable'
  | 'source_not_extendable'
  | 'conversation_busy'
  | 'attachment_limit'
  | 'unsupported_attachment'
  | 'conversation_account_mismatch'
  | 'chain_not_cancellable'
  | 'asset_gone'
  | 'asset_in_use'
  | 'job_not_finished'
  | 'download_expired'
  | 'origin_forbidden'
  | 'forbidden_network'
  | 'misdirected_request'
  | 'conflict'
  | 'employee_busy'
  | 'account_unavailable'
  | 'no_account'
  | 'confirmation_required'
  | 'limit_exceeded'
  | 'internal_error';

const PROBLEM_TITLES: Record<ApiErrorCode, string> = {
  invalid_request: 'Invalid request',
  invalid_api_key: 'Invalid API key',
  insufficient_scope: 'Insufficient scope',
  not_found: 'Not found',
  method_not_allowed: 'Method not allowed',
  upload_too_large: 'Upload too large',
  body_too_large: 'Request body too large',
  unsupported_media_type: 'Unsupported media type',
  capability_unavailable: 'Capability unavailable',
  idempotency_conflict: 'Idempotency key reused with a different request',
  rate_limited: 'Rate limited',
  queue_full: 'Too many unfinished jobs',
  too_many_waits: 'Too many concurrent waits',
  job_not_cancellable: 'Job cannot be cancelled',
  source_not_extendable: 'Video cannot be extended',
  conversation_busy: 'Conversation is busy or unresolved',
  attachment_limit: 'Attachment limit exceeded',
  unsupported_attachment: 'Unsupported attachment',
  conversation_account_mismatch: 'Conversation belongs to another account',
  chain_not_cancellable: 'Extend chain cannot be cancelled',
  asset_gone: 'File is no longer available',
  asset_in_use: 'File is still in use',
  job_not_finished: 'Job has not finished',
  download_expired: 'Download link is invalid or expired',
  origin_forbidden: 'Browser origin is not allowed',
  forbidden_network: 'Source network is not allowed',
  misdirected_request: 'Unknown Host header',
  conflict: 'Conflict with current state',
  employee_busy: 'Employee is busy',
  account_unavailable: 'Account is unavailable',
  no_account: 'Employee has no assigned account',
  confirmation_required: 'Confirmation required',
  limit_exceeded: 'Profile limit exceeded',
  internal_error: 'Internal error'
};

export interface ProblemFieldError {
  path: string;
  message: string;
}

export interface ApiErrorExtra {
  retryAfter?: number;
  retryAfterS?: number;
  errors?: ProblemFieldError[];
}

export class ApiError extends Error {
  readonly retryAfter?: number;
  readonly errors?: ProblemFieldError[];

  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    readonly detail: string,
    extra: ApiErrorExtra = {}
  ) {
    super(detail);
    this.name = 'ApiError';
    this.retryAfter = extra.retryAfter ?? extra.retryAfterS;
    this.errors = extra.errors;
  }
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: ApiErrorCode;
  request_id: string;
  errors?: ProblemFieldError[];
  retry_after?: number;
}

export function toProblem(err: ApiError, requestId: string): ProblemDetails {
  const out: ProblemDetails = {
    type: `https://rjmusmul.local/errors/${err.code}`,
    title: PROBLEM_TITLES[err.code] ?? 'Error',
    status: err.status,
    detail: err.detail,
    code: err.code,
    request_id: requestId
  };
  if (err.errors?.length) {
    out.errors = err.errors.map((e) => ({ path: e.path, message: e.message }));
  }
  if (typeof err.retryAfter === 'number' && err.retryAfter > 0) {
    out.retry_after = err.retryAfter;
  }
  return out;
}

// ------------------------------------------------------------------ keys & crypto

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const API_KEY_RE = /^msk_([0-9A-Za-z]{8})_([A-Za-z0-9_-]{43})$/;
export const DUMMY_HASH = '0'.repeat(64);

export function base62(len: number, rand: (n: number) => Buffer = randomBytes): string {
  let out = '';
  while (out.length < len) {
    for (const b of rand(len * 2)) {
      if (b >= 248) continue; // 248 = 62 * 4 for unbiased sampling
      out += BASE62[b % 62];
      if (out.length === len) break;
    }
  }
  return out;
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export interface GeneratedApiKey {
  id: string;
  token: string;
  tokenSha256: string;
  prefix: string;
}

export function generateApiKey(rand: (n: number) => Buffer = randomBytes): GeneratedApiKey {
  const id = base62(8, rand);
  const secret = rand(32).toString('base64url');
  const token = `${API_KEY_PREFIX}${id}_${secret}`;
  return {
    id,
    token,
    tokenSha256: sha256Hex(token),
    prefix: keyPrefix(id)
  };
}

export function parseKeyId(token: string): string | null {
  const m = API_KEY_RE.exec(token);
  return m ? m[1] : null;
}

export function keyPrefix(id: string): string {
  return `${API_KEY_PREFIX}${id}`;
}

export function bearerToken(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(raw);
  return m ? m[1] : null;
}

export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(',')}}`;
}

export function fingerprint(value: unknown): string {
  return sha256Hex(stableJson(value));
}

export interface DownloadTokenPayload {
  kind: 'asset' | 'export';
  targetId: string;
  keyId: string;
  snapshotId?: string | null;
  exp: number;
}

export function signDownloadToken(
  secret: string | Buffer,
  payload: DownloadTokenPayload
): string {
  const clean: DownloadTokenPayload = {
    kind: payload.kind,
    targetId: payload.targetId,
    keyId: payload.keyId,
    ...(payload.snapshotId !== undefined ? { snapshotId: payload.snapshotId } : {}),
    exp: Math.floor(payload.exp)
  };
  const body = Buffer.from(stableJson(clean), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(body, 'utf8').digest('base64url');
  return `${body}.${sig}`;
}

export function verifyDownloadToken(
  secret: string | Buffer,
  token: string,
  now: number = Math.floor(Date.now() / 1000)
): DownloadTokenPayload | null {
  if (typeof token !== 'string' || !token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return null;

  const expected = createHmac('sha256', secret).update(body, 'utf8').digest();
  const got = Buffer.from(sig, 'base64url');
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const p = parsed as Record<string, unknown>;
  if (p.kind !== 'asset' && p.kind !== 'export') return null;
  if (typeof p.targetId !== 'string' || !p.targetId) return null;
  if (typeof p.keyId !== 'string' || !p.keyId) return null;
  if (typeof p.exp !== 'number' || !Number.isSafeInteger(p.exp)) return null;
  if (p.snapshotId !== undefined && p.snapshotId !== null && typeof p.snapshotId !== 'string') {
    return null;
  }

  // Compare consistently whether caller passed Unix seconds or milliseconds.
  const nowComparable = p.exp < 1_000_000_000_000 && now >= 1_000_000_000_000
    ? Math.floor(now / 1000)
    : now;
  if (p.exp < nowComparable) return null;

  return {
    kind: p.kind,
    targetId: p.targetId,
    keyId: p.keyId,
    ...(p.snapshotId !== undefined ? { snapshotId: p.snapshotId as string | null } : {}),
    exp: p.exp
  };
}

// ------------------------------------------------------------------ network policy

export const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '::1'];

export function normalizeIp(ip: string | undefined | null): string {
  if (!ip) return '';
  let s = ip.trim().toLowerCase();
  const pct = s.indexOf('%');
  if (pct >= 0) s = s.slice(0, pct);
  if (s.startsWith('::ffff:') && /^\d+\.\d+\.\d+\.\d+$/.test(s.slice(7))) {
    s = s.slice(7);
  }
  return s;
}

function parseV4(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

function parseV6(ip: string): number[] | null {
  if (!ip.includes(':')) return null;
  const parts = ip.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const fill = parts.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (parts.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array<string>(fill).fill('0'), ...tail];
  if (all.length !== 8 || !all.every((h) => /^[0-9a-f]{1,4}$/.test(h))) return null;
  return all.map((h) => parseInt(h, 16));
}

export function isLoopback(ipRaw: string): boolean {
  const ip = normalizeIp(ipRaw);
  const a = parseV4(ip);
  if (a) return a[0] === 127;
  const b = parseV6(ip);
  return Boolean(b && b.slice(0, 7).every((x) => x === 0) && b[7] === 1);
}

export function isPrivateSource(ipRaw: string): boolean {
  const ip = normalizeIp(ipRaw);
  if (isLoopback(ip)) return true;
  const a = parseV4(ip);
  if (a) {
    if (a[0] === 10) return true;
    if (a[0] === 172 && a[1] >= 16 && a[1] <= 31) return true;
    if (a[0] === 192 && a[1] === 168) return true;
    if (a[0] === 100 && a[1] >= 64 && a[1] <= 127) return true;
    return false;
  }
  const b = parseV6(ip);
  if (!b) return false;
  if ((b[0] & 0xfe00) === 0xfc00) return true;
  if ((b[0] & 0xffc0) === 0xfe80) return true;
  return false;
}

export function maskIp(ipRaw: string): string {
  const ip = normalizeIp(ipRaw);
  const a = parseV4(ip);
  if (a) return `${a[0]}.${a[1]}.***.*${String(a[3]).slice(-1)}`;
  if (ip.includes(':')) return `${ip.split(':').slice(0, 2).join(':')}:****`;
  return ip ? '***' : '';
}

export interface HostName {
  name: string;
  port: number | null;
}

export function parseHost(raw: string | undefined): HostName | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || /[\s/@?#]/.test(s)) return null;
  let name: string;
  let port: string | undefined;
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 0) return null;
    name = s.slice(1, end);
    const rest = s.slice(end + 1);
    if (rest && !rest.startsWith(':')) return null;
    port = rest ? rest.slice(1) : undefined;
  } else {
    const parts = s.split(':');
    if (parts.length > 2) return null;
    name = parts[0];
    port = parts[1];
  }
  if (!name) return null;
  if (port !== undefined && !/^\d{1,5}$/.test(port)) return null;
  return { name, port: port === undefined ? null : Number(port) };
}

export interface HostPolicy {
  port: number;
  local: string[];
  public: string[];
  machineName?: string | null;
}

export type HostVerdict = { ok: true; via: 'local' | 'public' } | { ok: false };

export function checkHost(hostHeader: string | undefined, policy: HostPolicy): HostVerdict {
  const h = parseHost(hostHeader);
  if (!h) return { ok: false };
  if (
    policy.public.some((n) => n.toLowerCase() === h.name) &&
    (h.port === null || h.port === 443)
  ) {
    return { ok: true, via: 'public' };
  }
  if (h.port !== policy.port) return { ok: false };
  if (policy.local.some((n) => n.toLowerCase() === h.name)) {
    return { ok: true, via: 'local' };
  }
  const m = policy.machineName?.toLowerCase();
  if (m && (h.name === m || (!m.includes('.') && h.name === `${m}.local`))) {
    return { ok: true, via: 'local' };
  }
  return { ok: false };
}

// ------------------------------------------------------------------ rate limiter

export interface BucketSpec {
  capacity: number;
  perMinute: number;
}

export interface TakeResult {
  ok: boolean;
  retryAfterSec?: number;
  remaining: number;
}

class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly spec: BucketSpec,
    now: number
  ) {
    this.tokens = spec.capacity;
    this.last = now;
  }

  private refill(now: number): void {
    const perMs = this.spec.perMinute / 60_000;
    if (now > this.last) {
      this.tokens = Math.min(this.spec.capacity, this.tokens + (now - this.last) * perMs);
      this.last = now;
    }
  }

  take(now: number): TakeResult {
    this.refill(now);
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return { ok: true, remaining: Math.floor(this.tokens) };
    }
    const perMs = this.spec.perMinute / 60_000;
    const waitMs = (1 - this.tokens) / perMs;
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)),
      remaining: 0
    };
  }

  full(now: number): boolean {
    this.refill(now);
    return this.tokens >= this.spec.capacity;
  }
}

export class RateLimiter<B extends string> {
  private readonly buckets = new Map<string, TokenBucket>();

  constructor(
    private readonly specs: Record<B, BucketSpec>,
    private readonly maxBuckets: number = RATE_LIMITER_MAX_BUCKETS
  ) {}

  get size(): number {
    return this.buckets.size;
  }

  take(keyId: string, bucket: B, now: number = Date.now()): TakeResult {
    const k = `${keyId}\u0000${bucket}`;
    let b = this.buckets.get(k);
    if (!b) {
      if (this.buckets.size >= this.maxBuckets) {
        this.sweep(now);
        if (this.buckets.size >= this.maxBuckets) {
          return { ok: false, retryAfterSec: 1, remaining: 0 };
        }
      }
      const spec =
        this.specs[bucket] ?? (API_BUCKETS as Record<string, BucketSpec>)[bucket];
      b = new TokenBucket(spec, now);
      this.buckets.set(k, b);
    }
    return b.take(now);
  }

  consumeOrThrow(keyId: string, bucket: B, now: number = Date.now()): void {
    const res = this.take(keyId, bucket, now);
    if (!res.ok) {
      const wait = res.retryAfterSec ?? 1;
      throw new ApiError(
        429,
        'rate_limited',
        `Rate limit exceeded. Retry after ${wait} second(s).`,
        { retryAfter: wait }
      );
    }
  }

  sweep(now: number = Date.now()): void {
    for (const [k, b] of this.buckets) {
      if (b.full(now)) this.buckets.delete(k);
    }
  }

  forget(keyId: string): void {
    const prefix = `${keyId}\u0000`;
    for (const k of [...this.buckets.keys()]) {
      if (k.startsWith(prefix)) this.buckets.delete(k);
    }
  }
}
