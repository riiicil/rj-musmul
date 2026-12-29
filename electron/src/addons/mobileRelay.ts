// E2EE Mobile Companion PWA Relay (LAN/Tailscale HTTP + Self-Hosted Cloudflare Worker WS).
// Pure TypeScript / Node built-ins only; zero Electron imports; English-only; zero native emoji.
// Reference logic adapted and hardened from bahan/muse-switcher/windows/src-tauri/src/relay.rs (MIT).

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { SqliteDatabase } from '../storage/db';
import type { AsyncVault } from '../storage/vault';
import { encodeQr, qrToSvg } from './qrCode';

// ------------------------------------------------------------------ constants

export const DEFAULT_RELAY_BASE_URL = '';
export const DEFAULT_RELAY_PORT = 18422;
export const MIN_RELAY_PORT = 1024;
export const MAX_RELAY_PORT = 65535;

export const RELAY_AAD = 'rjmm-relay-v1';
export const RELAY_SUBPROTOCOL = 'rjmm-relay-v1';
export const RELAY_WORKER_SERVICE = 'rj-musmul-relay';

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_FRAME_BYTES = 64 * 1024;
export const MAX_CLOCK_SKEW_MS = 120_000;
export const AUTH_FAIL_DELAY_MS = 300;
export const PAIRING_RATE_LIMIT_MAX = 60;
export const PAIRING_RATE_WINDOW_MS = 60_000;
export const AUTH_FAIL_IP_LIMIT_MAX = 10;
export const AUTH_FAIL_IP_WINDOW_MS = 60_000;
export const NONCE_LRU_MAX = 4096;
export const RPC_MAX_MESSAGES_LIMIT = 100;
export const RPC_MAX_SEND_TEXT_CHARS = 8000;
export const WORKER_ROOM_BYTES = 18; // 18 bytes -> 24 base64url chars
export const WORKER_KEY_BYTES = 32;
export const WORKER_TOKEN_BYTES = 32;
export const WORKER_TEST_TIMEOUT_MS = 6000;
export const WS_DECRYPT_FAIL_LIMIT = 5;
export const WS_DECRYPT_COOLDOWN_MS = 10_000;

export const MOBILE_PWA_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'";

export const ALLOWED_PWA_FILES: ReadonlySet<string> = Object.freeze(
  new Set([
    'index.html',
    'app.js',
    'transport.js',
    'aes_gcm.js',
    'styles.css',
    'manifest.webmanifest',
    'sw.js',
    'icon.png',
    'fonts/inter-var.woff2',
    'fonts/jetbrains-mono-var.woff2'
  ])
);

export const MOBILE_RELAY_SETTINGS_KEYS = Object.freeze({
  enabled: 'mobile_relay_enabled',
  bindHost: 'mobile_relay_bind_host',
  port: 'mobile_relay_port',
  workerBaseUrl: 'mobile_relay_worker_url',
  roomId: 'mobile_relay_room_id'
});

export const MOBILE_RELAY_VAULT_KEYS = Object.freeze({
  keyPrefix: 'mobileRelay:key:',
  hostToken: 'mobileRelay:hostToken',
  workerSecret: 'mobileRelay:workerSecret'
});

const MOBILE_STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff'
};

const RELAY_AAD_BUF = Buffer.from(RELAY_AAD, 'utf8');
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
// RFC 6455 / RFC 9110 HTTP token characters safe for Sec-WebSocket-Protocol subprotocols.
const WORKER_SECRET_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,256}$/;
const IPV4_STRICT_RE = /^(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/;
const DEFAULT_RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000, 15_000, 30_000];
const DEFAULT_WS_PING_INTERVAL_MS = 20_000;
const DEFAULT_WS_STALE_TIMEOUT_MS = 45_000;

// ------------------------------------------------------------------ types

export type RelayPairingMode = 'lan' | 'worker';

export interface RelayEnvelope {
  v: 1;
  iv: string;
  ct: string;
}

export interface RelayRpcRequest {
  id: string;
  ts: number;
  nonce: string;
  method: string;
  params?: Record<string, unknown>;
}

export interface RelayRpcResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface BindableInterface {
  address: string;
  name: string;
  kind: 'tailscale' | 'lan' | 'loopback';
  label: string;
}

export interface RelayPairingRecord {
  id: string;
  label: string;
  mode: RelayPairingMode;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

export interface RelayPairResult {
  pairingId: string;
  label: string;
  mode: RelayPairingMode;
  url: string;
  svg: string;
  createdAt: number;
}

export interface MobileRelayConfigPatch {
  enabled?: boolean;
  bindHost?: string;
  port?: number;
  workerBaseUrl?: string;
  workerSecret?: string;
}

export interface MobileRelayStatus {
  enabled: boolean;
  bindHost: string;
  port: number;
  workerBaseUrl: string;
  roomId: string;
  lanRunning: boolean;
  lanUrl: string | null;
  lanError: string | null;
  workerConfigured: boolean;
  workerSecretConfigured: boolean;
  workerConnected: boolean;
  workerPeers: number;
  workerError: string | null;
  activePairingCount: number;
}

export interface WorkerTestResult {
  ok: boolean;
  normalizedUrl: string;
  wsUrl: string;
  latencyMs: number | null;
  detail: string;
}

export interface MobileRelayRpcHandlers {
  ping: () => Promise<{ pong: true; ts: number; version: string }> | { pong: true; ts: number; version: string };
  status: () =>
    | Promise<{
        version: string;
        accountCount: number;
        route: {
          phase: string;
          label: string;
          exitIp: string | null;
          countryHint: string | null;
        };
      }>
    | {
        version: string;
        accountCount: number;
        route: {
          phase: string;
          label: string;
          exitIp: string | null;
          countryHint: string | null;
        };
      };
  listAccounts: () =>
    | Promise<{
        accounts: Array<{
          id: string;
          name: string;
          routeMode: string;
          routeOpen: boolean;
          sleeping: boolean;
        }>;
      }>
    | {
        accounts: Array<{
          id: string;
          name: string;
          routeMode: string;
          routeOpen: boolean;
          sleeping: boolean;
        }>;
      };
  listGroupChats: () =>
    | Promise<{
        chats: Array<{
          id: string;
          name: string;
          mode: string;
          memberCount: number;
          messageCount: number;
          running: boolean;
          lastMessageAt: number | null;
        }>;
      }>
    | {
        chats: Array<{
          id: string;
          name: string;
          mode: string;
          memberCount: number;
          messageCount: number;
          running: boolean;
          lastMessageAt: number | null;
        }>;
      };
  getGroupChatMessages: (
    chatId: string,
    limit: number
  ) =>
    | Promise<{
        chatId: string;
        name: string;
        mode: string;
        running: boolean;
        messages: Array<{
          id: string;
          seq: number;
          role: string;
          senderAlias: string;
          senderKind: string | null;
          content: string;
          status: string;
          errorMessage: string | null;
          createdAt: number;
        }>;
      }>
    | {
        chatId: string;
        name: string;
        mode: string;
        running: boolean;
        messages: Array<{
          id: string;
          seq: number;
          role: string;
          senderAlias: string;
          senderKind: string | null;
          content: string;
          status: string;
          errorMessage: string | null;
          createdAt: number;
        }>;
      };
  sendGroupChatMessage: (
    chatId: string,
    text: string
  ) =>
    | Promise<{
        chatId: string;
        runId: string;
        userMessageId: string;
      }>
    | {
        chatId: string;
        runId: string;
        userMessageId: string;
      };
}

export interface WebSocketLike {
  readyState: number;
  protocol?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

export type WebSocketConstructorLike = new (
  url: string,
  protocols?: string | string[]
) => WebSocketLike;

export interface MobileRelayServiceOptions {
  db: SqliteDatabase;
  vault: AsyncVault;
  mobileDir: string;
  rpc: MobileRelayRpcHandlers;
  onChange?: (status: MobileRelayStatus) => void;
  now?: () => number;
  authFailDelayMs?: number;
  reconnectBackoffMs?: number[];
  wsPingIntervalMs?: number;
  wsStaleTimeoutMs?: number;
  webSocketFactory?: (url: string, protocols: string[]) => WebSocketLike;
  fetchImpl?: typeof fetch;
  networkInterfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

export class MobileRelayError extends Error {
  constructor(
    message: string,
    public readonly code: string = 'validation'
  ) {
    super(message);
    this.name = 'MobileRelayError';
  }
}

// ------------------------------------------------------------------ pure helpers

export function toBase64Url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString('base64url');
}

export function fromBase64Url(raw: string): Buffer | null {
  if (typeof raw !== 'string' || raw.length === 0 || !BASE64URL_RE.test(raw)) {
    return null;
  }
  try {
    const buf = Buffer.from(raw, 'base64url');
    if (buf.length === 0) {
      return null;
    }
    return buf;
  } catch {
    return null;
  }
}

export function generateRandomBase64Url(numBytes: number): string {
  return crypto.randomBytes(numBytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeEqualHex(aHex: string, bHex: string): boolean {
  if (
    typeof aHex !== 'string' ||
    typeof bHex !== 'string' ||
    aHex.length !== 64 ||
    bHex.length !== 64
  ) {
    return false;
  }
  const aBuf = Buffer.from(aHex, 'hex');
  const bBuf = Buffer.from(bHex, 'hex');
  if (aBuf.length !== 32 || bBuf.length !== 32) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function redactUrlFragment(raw: string): string {
  const hashIdx = raw.indexOf('#');
  return hashIdx >= 0 ? `${raw.slice(0, hashIdx)}#<redacted>` : raw;
}

/**
 * Normalizes a self-hosted Cloudflare Worker base URL.
 * Accepts ONLY `https://...` (or `http://127.0.0.1` / `http://localhost` for local dev),
 * strips any path/query/fragment, and derives the corresponding `wss://` (or `ws://`) base.
 */
export function normalizeRelayBaseUrl(
  raw: string
): { httpBase: string; wsBase: string } | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === '0.0.0.0') {
    return null;
  }
  if (parsed.protocol === 'https:') {
    const httpBase = parsed.origin;
    const wsBase = `wss://${parsed.host}`;
    return { httpBase, wsBase };
  }
  if (parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
    const httpBase = parsed.origin;
    const wsBase = `ws://${parsed.host}`;
    return { httpBase, wsBase };
  }
  return null;
}

function parseStrictIpv4Octets(ip: string): [number, number, number, number] | null {
  if (typeof ip !== 'string' || !IPV4_STRICT_RE.test(ip) || !net.isIPv4(ip)) {
    return null;
  }
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [parts[0], parts[1], parts[2], parts[3]];
}

export function classifyBindHost(ip: string): 'tailscale' | 'lan' | 'loopback' | null {
  const octets = parseStrictIpv4Octets(ip);
  if (!octets) {
    return null;
  }
  const [a, b, c, d] = octets;
  // Explicitly reject 0.0.0.0
  if (a === 0 && b === 0 && c === 0 && d === 0) {
    return null;
  }
  if (a === 127 && b === 0 && c === 0 && d === 1) {
    return 'loopback';
  }
  // Tailscale CGNAT 100.64.0.0/10
  if (a === 100 && b >= 64 && b <= 127) {
    return 'tailscale';
  }
  // Private RFC1918
  if (a === 10) {
    return 'lan';
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return 'lan';
  }
  if (a === 192 && b === 168) {
    return 'lan';
  }
  return null;
}

export function isAllowedBindHost(ip: string): boolean {
  return classifyBindHost(ip) !== null;
}

export function listBindableInterfaces(
  ifacesOverride?: NodeJS.Dict<os.NetworkInterfaceInfo[]>
): BindableInterface[] {
  const ifaces = ifacesOverride ?? os.networkInterfaces();
  const seen = new Set<string>();
  const ranked: Array<{ score: number; item: BindableInterface }> = [];

  for (const [ifaceName, entries] of Object.entries(ifaces)) {
    if (!entries) {
      continue;
    }
    for (const entry of entries) {
      if (!entry || entry.family !== 'IPv4' || !entry.address) {
        continue;
      }
      const kind = classifyBindHost(entry.address);
      if (!kind || seen.has(entry.address)) {
        continue;
      }
      seen.add(entry.address);

      const lowName = ifaceName.toLowerCase();
      let score = 50;
      if (kind === 'loopback') {
        score = 10;
      } else if (kind === 'tailscale') {
        score = 88;
      } else if (
        lowName.includes('wi-fi') ||
        lowName.includes('wifi') ||
        lowName.includes('wlan') ||
        lowName.includes('ethernet') ||
        lowName === 'en0'
      ) {
        score = 95;
      } else if (entry.address.startsWith('192.168.')) {
        score = 85;
      } else if (entry.address.startsWith('10.')) {
        score = 80;
      }

      const kindTag =
        kind === 'tailscale' ? 'Tailscale' : kind === 'loopback' ? 'Loopback' : 'LAN';
      const label =
        kind === 'loopback'
          ? `${entry.address} (Loopback - Local only)`
          : `${entry.address} (${ifaceName} - ${kindTag})`;
      ranked.push({
        score,
        item: {
          address: entry.address,
          name: ifaceName,
          kind,
          label
        }
      });
    }
  }

  if (!seen.has('127.0.0.1')) {
    ranked.push({
      score: 10,
      item: {
        address: '127.0.0.1',
        name: 'lo',
        kind: 'loopback',
        label: '127.0.0.1 (Loopback - Local only)'
      }
    });
  }

  ranked.sort((a, b) => b.score - a.score || a.item.address.localeCompare(b.item.address));
  return ranked.map((r) => r.item);
}

// ------------------------------------------------------------------ E2EE AES-256-GCM envelope

export function encryptEnvelope(plaintextObj: unknown, keyBase64Url: string): RelayEnvelope {
  const keyBuf = fromBase64Url(keyBase64Url);
  if (!keyBuf || keyBuf.length !== WORKER_KEY_BYTES) {
    throw new MobileRelayError('Invalid AES-256-GCM key length.', 'crypto');
  }
  const ivBuf = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, ivBuf);
  cipher.setAAD(RELAY_AAD_BUF);
  const plainBuf = Buffer.from(JSON.stringify(plaintextObj), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  const combined = Buffer.concat([ciphertext, tag]);
  return {
    v: 1,
    iv: toBase64Url(ivBuf),
    ct: toBase64Url(combined)
  };
}

export function decryptEnvelope(envelope: unknown, keyBase64Url: string): unknown {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new MobileRelayError('Envelope must be a JSON object.', 'invalid_envelope');
  }
  const obj = envelope as Record<string, unknown>;
  if (obj.v !== 1 || typeof obj.iv !== 'string' || typeof obj.ct !== 'string') {
    throw new MobileRelayError('Unsupported or incomplete envelope.', 'invalid_envelope');
  }
  const keyBuf = fromBase64Url(keyBase64Url);
  const ivBuf = fromBase64Url(obj.iv);
  const ctBuf = fromBase64Url(obj.ct);
  if (
    !keyBuf ||
    keyBuf.length !== WORKER_KEY_BYTES ||
    !ivBuf ||
    ivBuf.length !== 12 ||
    !ctBuf ||
    ctBuf.length < 16
  ) {
    throw new MobileRelayError('Malformed envelope cryptographic fields.', 'invalid_envelope');
  }

  const ciphertext = ctBuf.subarray(0, ctBuf.length - 16);
  const tag = ctBuf.subarray(ctBuf.length - 16);

  let plainBuf: Buffer;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, ivBuf);
    decipher.setAAD(RELAY_AAD_BUF);
    decipher.setAuthTag(tag);
    plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new MobileRelayError('Envelope authentication failed.', 'invalid_envelope');
  }

  try {
    return JSON.parse(plainBuf.toString('utf8'));
  } catch {
    throw new MobileRelayError('Envelope plaintext is not valid JSON.', 'invalid_envelope');
  }
}

// ------------------------------------------------------------------ replay LRU & rate buckets

export class NonceLru {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly maxSize: number = NONCE_LRU_MAX,
    private readonly ttlMs: number = MAX_CLOCK_SKEW_MS * 2
  ) {}

  checkAndRecord(nonce: string, now: number): boolean {
    const existing = this.seen.get(nonce);
    if (existing !== undefined) {
      if (now - existing <= this.ttlMs) {
        return false;
      }
      this.seen.delete(nonce);
    }
    this.seen.set(nonce, now);
    if (this.seen.size > this.maxSize) {
      for (const [k, ts] of this.seen) {
        if (now - ts > this.ttlMs || this.seen.size > this.maxSize) {
          this.seen.delete(k);
        }
        if (this.seen.size <= this.maxSize) {
          break;
        }
      }
    }
    return true;
  }

  clear(): void {
    this.seen.clear();
  }
}

class SlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxCount: number,
    private readonly windowMs: number
  ) {}

  private prune(key: string, now: number): number[] {
    const list = this.buckets.get(key);
    if (!list) {
      return [];
    }
    const cutoff = now - this.windowMs;
    let idx = 0;
    while (idx < list.length && list[idx] <= cutoff) {
      idx += 1;
    }
    if (idx > 0) {
      list.splice(0, idx);
    }
    if (list.length === 0) {
      this.buckets.delete(key);
      return [];
    }
    return list;
  }

  isLimited(key: string, now: number): boolean {
    return this.prune(key, now).length >= this.maxCount;
  }

  consume(key: string, now: number): boolean {
    const list = this.prune(key, now);
    if (list.length >= this.maxCount) {
      return false;
    }
    list.push(now);
    this.buckets.set(key, list);
    this.trimIfHuge(now);
    return true;
  }

  record(key: string, now: number): number {
    const list = this.prune(key, now);
    list.push(now);
    this.buckets.set(key, list);
    this.trimIfHuge(now);
    return list.length;
  }

  clear(): void {
    this.buckets.clear();
  }

  private trimIfHuge(now: number): void {
    if (this.buckets.size <= 1024) {
      return;
    }
    for (const k of this.buckets.keys()) {
      this.prune(k, now);
      if (this.buckets.size <= 512) {
        break;
      }
    }
  }
}

// ------------------------------------------------------------------ safe static path helper

function isInsideRoot(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveSafeStaticFile(mobileDir: string, rawSubPath: string): string | null {
  if (!mobileDir) {
    return null;
  }
  const lower = rawSubPath.toLowerCase();
  if (
    rawSubPath.includes('\\') ||
    rawSubPath.includes('..') ||
    rawSubPath.includes('\0') ||
    lower.includes('%2e') ||
    lower.includes('%5c') ||
    lower.includes('%00')
  ) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSubPath);
  } catch {
    return null;
  }
  if (
    decoded.includes('\\') ||
    decoded.includes('..') ||
    decoded.includes('\0') ||
    decoded.startsWith('/')
  ) {
    return null;
  }
  const rel = decoded === '' ? 'index.html' : decoded;
  if (!ALLOWED_PWA_FILES.has(rel)) {
    return null;
  }
  const resolvedRoot = path.resolve(mobileDir);
  const candidate = path.resolve(resolvedRoot, rel);
  if (!isInsideRoot(candidate, resolvedRoot)) {
    return null;
  }

  try {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realCand = fs.realpathSync(candidate);
    if (!isInsideRoot(realCand, realRoot)) {
      return null;
    }
    if (!fs.statSync(realCand).isFile()) {
      return null;
    }
    return realCand;
  } catch {
    return null;
  }
}

function delayMs(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

function parseBearerToken(header: string | undefined): string | null {
  if (typeof header !== 'string') {
    return null;
  }
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) {
    return null;
  }
  const token = trimmed.slice(7).trim();
  if (token.length < 16 || token.length > 256 || !BASE64URL_RE.test(token)) {
    return null;
  }
  return token;
}

// ------------------------------------------------------------------ main service

interface PairingDbRow {
  id: string;
  label: string;
  mode: RelayPairingMode;
  token_hash: string;
  created_at: number;
  last_seen_at: number | null;
  revoked_at: number | null;
}

export class MobileRelayService {
  private readonly db: SqliteDatabase;
  private readonly vault: AsyncVault;
  private readonly mobileDir: string;
  private readonly rpc: MobileRelayRpcHandlers;
  private readonly onChange?: (status: MobileRelayStatus) => void;
  private readonly now: () => number;
  private readonly authFailDelayMs: number;
  private readonly reconnectBackoffMs: number[];
  private readonly wsPingIntervalMs: number;
  private readonly wsStaleTimeoutMs: number;
  private readonly webSocketFactory: (url: string, protocols: string[]) => WebSocketLike;
  private readonly fetchImpl: typeof fetch;
  private readonly networkInterfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  private readonly log?: (level: 'info' | 'warn' | 'error', msg: string) => void;

  private server: http.Server | null = null;
  private boundHost = '';
  private boundPort = 0;
  private lanError: string | null = null;

  private ws: WebSocketLike | null = null;
  private wsGen = 0;
  private wsConnected = false;
  private wsPeers = 0;
  private wsError: string | null = null;
  private wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wsPingTimer: ReturnType<typeof setInterval> | null = null;
  private wsLastRxAt = 0;
  private wsBackoffIndex = 0;
  private wsDecryptFailCount = 0;
  private wsDecryptCooldownUntil = 0;

  private opQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  private readonly pairingKeyCache = new Map<string, string | null>();
  private activeWorkerPairingIdsCache: string[] | null = null;
  private workerSecretCache: string | null | undefined = undefined;

  private readonly nonceLru = new NonceLru(NONCE_LRU_MAX, MAX_CLOCK_SKEW_MS * 2);
  private readonly pairingLimiter = new SlidingWindowLimiter(
    PAIRING_RATE_LIMIT_MAX,
    PAIRING_RATE_WINDOW_MS
  );
  private readonly authFailLimiter = new SlidingWindowLimiter(
    AUTH_FAIL_IP_LIMIT_MAX,
    AUTH_FAIL_IP_WINDOW_MS
  );

  constructor(opts: MobileRelayServiceOptions) {
    this.db = opts.db;
    this.vault = opts.vault;
    this.mobileDir = opts.mobileDir;
    this.rpc = opts.rpc;
    this.onChange = opts.onChange;
    this.now = opts.now ?? (() => Date.now());
    this.authFailDelayMs = opts.authFailDelayMs ?? AUTH_FAIL_DELAY_MS;
    this.reconnectBackoffMs = opts.reconnectBackoffMs ?? DEFAULT_RECONNECT_BACKOFF_MS;
    this.wsPingIntervalMs = opts.wsPingIntervalMs ?? DEFAULT_WS_PING_INTERVAL_MS;
    this.wsStaleTimeoutMs = opts.wsStaleTimeoutMs ?? DEFAULT_WS_STALE_TIMEOUT_MS;
    this.webSocketFactory =
      opts.webSocketFactory ??
      ((url, protocols) => {
        const Ctor = (globalThis as unknown as { WebSocket?: WebSocketConstructorLike }).WebSocket;
        if (!Ctor) {
          throw new MobileRelayError('WebSocket client is unavailable in this runtime.', 'unavailable');
        }
        return new Ctor(url, protocols);
      });
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.networkInterfaces = opts.networkInterfaces ?? (() => os.networkInterfaces());
    this.log = opts.log;
  }

  // ---------------------------------------------------------------- settings & config

  private getSetting(key: string, fallback = ''): string {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key) as
      | { value?: string }
      | undefined;
    return row?.value ?? fallback;
  }

  private setSetting(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
      )
      .run(key, value);
  }

  private readConfig(): {
    enabled: boolean;
    bindHost: string;
    port: number;
    workerBaseUrl: string;
    roomId: string;
  } {
    const enabled = this.getSetting(MOBILE_RELAY_SETTINGS_KEYS.enabled, '0') === '1';
    const rawHost = this.getSetting(MOBILE_RELAY_SETTINGS_KEYS.bindHost, '').trim();
    const bindHost = rawHost && isAllowedBindHost(rawHost) ? rawHost : '';
    const rawPort = Number(
      this.getSetting(MOBILE_RELAY_SETTINGS_KEYS.port, String(DEFAULT_RELAY_PORT))
    );
    const port =
      Number.isInteger(rawPort) && rawPort >= MIN_RELAY_PORT && rawPort <= MAX_RELAY_PORT
        ? rawPort
        : DEFAULT_RELAY_PORT;
    const rawWorker = this.getSetting(
      MOBILE_RELAY_SETTINGS_KEYS.workerBaseUrl,
      DEFAULT_RELAY_BASE_URL
    ).trim();
    const normWorker = rawWorker ? normalizeRelayBaseUrl(rawWorker) : null;
    const workerBaseUrl = normWorker ? normWorker.httpBase : DEFAULT_RELAY_BASE_URL;
    const roomId = this.getSetting(MOBILE_RELAY_SETTINGS_KEYS.roomId, '').trim();
    return { enabled, bindHost, port, workerBaseUrl, roomId };
  }

  private ensureRoomId(): string {
    const existing = this.getSetting(MOBILE_RELAY_SETTINGS_KEYS.roomId, '').trim();
    if (existing.length === 24 && BASE64URL_RE.test(existing)) {
      return existing;
    }
    const created = generateRandomBase64Url(WORKER_ROOM_BYTES);
    this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.roomId, created);
    return created;
  }

  private async loadWorkerSecret(): Promise<string | null> {
    if (this.workerSecretCache !== undefined) {
      return this.workerSecretCache;
    }
    let raw: string | null = null;
    try {
      raw = await this.vault.get(MOBILE_RELAY_VAULT_KEYS.workerSecret);
    } catch {
      raw = null;
    }
    const clean = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
    if (!this.disposed) {
      this.workerSecretCache = clean;
    }
    return clean;
  }

  private async ensureHostToken(): Promise<string> {
    const existing = await this.vault.get(MOBILE_RELAY_VAULT_KEYS.hostToken);
    if (existing && existing.length >= 32 && BASE64URL_RE.test(existing)) {
      return existing;
    }
    const token = generateRandomBase64Url(WORKER_TOKEN_BYTES);
    await this.vault.set(MOBILE_RELAY_VAULT_KEYS.hostToken, token);
    return token;
  }

  private countActivePairings(): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM relay_pairings WHERE revoked_at IS NULL')
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  private enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opQueue.then(fn, fn);
    this.opQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private clearKeyCaches(): void {
    this.pairingKeyCache.clear();
    this.activeWorkerPairingIdsCache = null;
    this.wsDecryptFailCount = 0;
    this.wsDecryptCooldownUntil = 0;
  }

  private getActiveWorkerPairingIds(): string[] {
    if (this.activeWorkerPairingIdsCache !== null) {
      return this.activeWorkerPairingIdsCache;
    }
    const rows = this.db
      .prepare(
        "SELECT id FROM relay_pairings WHERE mode='worker' AND revoked_at IS NULL ORDER BY COALESCE(last_seen_at, created_at) DESC"
      )
      .all() as Array<{ id: string }>;
    this.activeWorkerPairingIdsCache = rows.map((r) => r.id);
    return this.activeWorkerPairingIdsCache;
  }

  private async getCachedPairingKey(pairingId: string): Promise<string | null> {
    if (this.pairingKeyCache.has(pairingId)) {
      return this.pairingKeyCache.get(pairingId) ?? null;
    }
    let key: string | null = null;
    try {
      key = await this.vault.get(`${MOBILE_RELAY_VAULT_KEYS.keyPrefix}${pairingId}`);
    } catch {
      key = null;
    }
    if (!this.disposed) {
      this.pairingKeyCache.set(pairingId, key ?? null);
    }
    return key ?? null;
  }

  private async readFetchTextCapped(
    resp: Response,
    maxBytes: number
  ): Promise<{ ok: true; text: string } | { ok: false; reason: 'too_large' }> {
    const contentLen = resp.headers?.get?.('content-length');
    if (contentLen !== null && contentLen !== undefined && contentLen !== '') {
      const parsed = Number(contentLen);
      if (Number.isFinite(parsed) && parsed > maxBytes) {
        try {
          await resp.body?.cancel?.();
        } catch {
          // Ignore body cancel errors.
        }
        return { ok: false, reason: 'too_large' };
      }
    }

    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (!value) {
            continue;
          }
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, reason: 'too_large' };
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock?.();
      }
      return { ok: true, text: Buffer.concat(chunks, total).toString('utf8') };
    }

    const text = await resp.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      return { ok: false, reason: 'too_large' };
    }
    return { ok: true, text };
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new MobileRelayError('Mobile relay service has been disposed.', 'disposed');
    }
  }

  private async rotateRoomCredentials(): Promise<string> {
    const newRoomId = generateRandomBase64Url(WORKER_ROOM_BYTES);
    const newHostToken = generateRandomBase64Url(WORKER_TOKEN_BYTES);
    this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.roomId, newRoomId);
    await this.vault.set(MOBILE_RELAY_VAULT_KEYS.hostToken, newHostToken);
    this.wsDecryptFailCount = 0;
    this.wsDecryptCooldownUntil = 0;
    return newRoomId;
  }

  // ---------------------------------------------------------------- public API

  async init(): Promise<MobileRelayStatus> {
    return this.enqueueOp(async () => {
      this.assertNotDisposed();
      await this.loadWorkerSecret();
      const cfg = this.readConfig();
      if (cfg.enabled) {
        await this.applyRunningState();
      }
      return this.getStatus();
    });
  }

  listInterfaces(): BindableInterface[] {
    return listBindableInterfaces(this.networkInterfaces());
  }

  getStatus(): MobileRelayStatus {
    const cfg = this.readConfig();
    const lanRunning = Boolean(this.server && this.server.listening && this.boundHost && this.boundPort > 0);
    return {
      enabled: cfg.enabled,
      bindHost: cfg.bindHost,
      port: cfg.port,
      workerBaseUrl: cfg.workerBaseUrl,
      roomId: cfg.roomId,
      lanRunning,
      lanUrl: lanRunning ? `http://${this.boundHost}:${this.boundPort}/m/` : null,
      lanError: this.lanError,
      workerConfigured: Boolean(cfg.workerBaseUrl),
      workerSecretConfigured: Boolean(this.workerSecretCache),
      workerConnected: this.wsConnected,
      workerPeers: this.wsPeers,
      workerError: this.wsError,
      activePairingCount: this.countActivePairings()
    };
  }

  async configure(patch: MobileRelayConfigPatch): Promise<MobileRelayStatus> {
    return this.enqueueOp(async () => {
      this.assertNotDisposed();
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new MobileRelayError('Relay configuration patch must be an object.');
      }

      if (patch.bindHost !== undefined) {
        if (typeof patch.bindHost !== 'string') {
          throw new MobileRelayError('Bind host must be a string.');
        }
        const trimmedHost = patch.bindHost.trim();
        if (trimmedHost !== '' && !isAllowedBindHost(trimmedHost)) {
          throw new MobileRelayError(
            'Bind host must be a single private LAN, Tailscale, or 127.0.0.1 IPv4 address (0.0.0.0 is forbidden).'
          );
        }
        this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.bindHost, trimmedHost);
      }

      if (patch.port !== undefined) {
        if (
          typeof patch.port !== 'number' ||
          !Number.isInteger(patch.port) ||
          patch.port < MIN_RELAY_PORT ||
          patch.port > MAX_RELAY_PORT
        ) {
          throw new MobileRelayError(
            `Port must be an integer between ${MIN_RELAY_PORT} and ${MAX_RELAY_PORT}.`
          );
        }
        this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.port, String(patch.port));
      }

      if (patch.workerBaseUrl !== undefined) {
        if (typeof patch.workerBaseUrl !== 'string') {
          throw new MobileRelayError('Worker URL must be a string.');
        }
        const trimmedUrl = patch.workerBaseUrl.trim();
        if (trimmedUrl === '') {
          this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.workerBaseUrl, DEFAULT_RELAY_BASE_URL);
        } else {
          const normalized = normalizeRelayBaseUrl(trimmedUrl);
          if (!normalized) {
            throw new MobileRelayError(
              'Worker URL must use https:// (or http://127.0.0.1 / http://localhost for local dev).'
            );
          }
          this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.workerBaseUrl, normalized.httpBase);
        }
      }

      if (patch.workerSecret !== undefined) {
        if (typeof patch.workerSecret !== 'string') {
          throw new MobileRelayError('Worker secret must be a string.');
        }
        const trimmedSecret = patch.workerSecret.trim();
        if (trimmedSecret === '') {
          await this.vault.delete(MOBILE_RELAY_VAULT_KEYS.workerSecret);
          this.workerSecretCache = null;
        } else {
          if (!WORKER_SECRET_RE.test(trimmedSecret)) {
            throw new MobileRelayError(
              'Worker secret must be 1 to 256 WebSocket-safe token characters (letters, digits, or -._~!#$%&\'*+^`|~).'
            );
          }
          await this.vault.set(MOBILE_RELAY_VAULT_KEYS.workerSecret, trimmedSecret);
          this.workerSecretCache = trimmedSecret;
        }
      }

      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') {
          throw new MobileRelayError('Enabled flag must be a boolean.');
        }
        this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.enabled, patch.enabled ? '1' : '0');
      }

      await this.applyRunningState();
      const status = this.getStatus();
      this.emitChange(status);
      return status;
    });
  }

  async start(): Promise<MobileRelayStatus> {
    return this.enqueueOp(async () => {
      this.assertNotDisposed();
      this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.enabled, '1');
      await this.applyRunningState();
      const status = this.getStatus();
      this.emitChange(status);
      return status;
    });
  }

  async stop(): Promise<MobileRelayStatus> {
    return this.enqueueOp(async () => {
      if (this.disposed) {
        return this.getStatus();
      }
      this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.enabled, '0');
      await this.shutdownTransports();
      this.clearKeyCaches();
      const status = this.getStatus();
      this.emitChange(status);
      return status;
    });
  }

  async shutdown(): Promise<void> {
    return this.enqueueOp(async () => {
      this.disposed = true;
      await this.shutdownTransports();
      this.clearKeyCaches();
    });
  }

  async dispose(): Promise<void> {
    return this.shutdown();
  }

  listPairings(): RelayPairingRecord[] {
    const rows = this.db
      .prepare(
        'SELECT id, label, mode, created_at, last_seen_at, revoked_at FROM relay_pairings ORDER BY created_at DESC'
      )
      .all() as Array<{
      id: string;
      label: string;
      mode: RelayPairingMode;
      created_at: number;
      last_seen_at: number | null;
      revoked_at: number | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      mode: r.mode,
      createdAt: Number(r.created_at),
      lastSeenAt: r.last_seen_at !== null ? Number(r.last_seen_at) : null,
      revokedAt: r.revoked_at !== null ? Number(r.revoked_at) : null
    }));
  }

  async pair(input: { label: string; mode: RelayPairingMode }): Promise<RelayPairResult> {
    return this.enqueueOp(async () => {
      this.assertNotDisposed();
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new MobileRelayError('Pair input must be an object.');
      }
      const label = typeof input.label === 'string' ? input.label.trim().slice(0, 64) : '';
      if (!label) {
        throw new MobileRelayError('Device label is required.');
      }
      if (input.mode !== 'lan' && input.mode !== 'worker') {
        throw new MobileRelayError('Pairing mode must be lan or worker.');
      }

      const cfg = this.readConfig();
      if (input.mode === 'lan') {
        if (!this.server || !this.server.listening || !this.boundHost || !this.boundPort) {
          throw new MobileRelayError(
            'Start the Mobile Companion relay on a local interface before pairing a LAN device.',
            'not_running'
          );
        }
      } else {
        if (!cfg.workerBaseUrl) {
          throw new MobileRelayError(
            'Configure your self-hosted Cloudflare Worker URL before creating a Worker pairing.',
            'worker_unconfigured'
          );
        }
      }

      const pairingId = crypto.randomUUID();
      const aesKey = generateRandomBase64Url(WORKER_KEY_BYTES);
      const pairToken = generateRandomBase64Url(WORKER_TOKEN_BYTES);
      const tokenHash = sha256Hex(pairToken);
      const createdAt = this.now();

      let url = '';
      if (input.mode === 'lan') {
        url = `http://${this.boundHost}:${this.boundPort}/m/#t=${pairToken}&k=${aesKey}`;
      } else {
        const normalized = normalizeRelayBaseUrl(cfg.workerBaseUrl);
        if (!normalized) {
          throw new MobileRelayError('Configured Worker URL is invalid.');
        }
        const roomId = this.ensureRoomId();
        await this.ensureHostToken();
        const workerSecret = await this.loadWorkerSecret();
        const secretSuffix = workerSecret ? `&s=${encodeURIComponent(workerSecret)}` : '';
        url = `${normalized.httpBase}/m/#relay=${encodeURIComponent(normalized.wsBase)}&room=${roomId}&k=${aesKey}${secretSuffix}`;
      }

      await this.vault.set(`${MOBILE_RELAY_VAULT_KEYS.keyPrefix}${pairingId}`, aesKey);
      try {
        this.db
          .prepare(
            'INSERT INTO relay_pairings(id, label, mode, token_hash, created_at, last_seen_at, revoked_at) VALUES(?, ?, ?, ?, ?, NULL, NULL)'
          )
          .run(pairingId, label, input.mode, tokenHash, createdAt);
      } catch (err) {
        await this.vault.delete(`${MOBILE_RELAY_VAULT_KEYS.keyPrefix}${pairingId}`).catch(() => undefined);
        throw err;
      }

      this.pairingKeyCache.set(pairingId, aesKey);
      if (input.mode === 'worker') {
        this.activeWorkerPairingIdsCache = null;
      }

      const matrix = encodeQr(url);
      const svg = qrToSvg(matrix, { margin: 4 });

      if (input.mode === 'worker' && cfg.enabled && !this.ws) {
        this.startWorkerLoop(cfg.workerBaseUrl);
      }

      this.emitChange(this.getStatus());
      return {
        pairingId,
        label,
        mode: input.mode,
        url,
        svg,
        createdAt
      };
    });
  }

  async revoke(pairingId: string): Promise<{ ok: true; pairingId: string; roomRotated: boolean }> {
    return this.enqueueOp(async () => {
      this.assertNotDisposed();
      const cleanId = typeof pairingId === 'string' ? pairingId.trim() : '';
      if (!cleanId) {
        throw new MobileRelayError('Pairing ID is required.');
      }
      const existing = this.db
        .prepare('SELECT id, mode FROM relay_pairings WHERE id=?')
        .get(cleanId) as { id?: string; mode?: RelayPairingMode } | undefined;
      if (!existing) {
        throw new MobileRelayError('Pairing not found.', 'not_found');
      }
      const revokedAt = this.now();
      this.db
        .prepare('UPDATE relay_pairings SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
        .run(revokedAt, cleanId);
      await this.vault.delete(`${MOBILE_RELAY_VAULT_KEYS.keyPrefix}${cleanId}`);

      let roomRotated = false;
      if (existing.mode === 'worker') {
        this.pairingKeyCache.delete(cleanId);
        this.activeWorkerPairingIdsCache = null;
        const remainingWorkerIds = this.getActiveWorkerPairingIds();
        if (remainingWorkerIds.length === 0) {
          this.clearKeyCaches();
          await this.rotateRoomCredentials();
          roomRotated = true;
          const cfg = this.readConfig();
          if (cfg.enabled && cfg.workerBaseUrl) {
            this.startWorkerLoop(cfg.workerBaseUrl);
          } else {
            this.stopWorkerLoop();
          }
        }
      } else {
        this.pairingKeyCache.delete(cleanId);
      }

      this.emitChange(this.getStatus());
      return { ok: true, pairingId: cleanId, roomRotated };
    });
  }

  async testWorker(rawUrl: string): Promise<WorkerTestResult> {
    const normalized = normalizeRelayBaseUrl(rawUrl);
    if (!normalized) {
      return {
        ok: false,
        normalizedUrl: '',
        wsUrl: '',
        latencyMs: null,
        detail: 'Worker URL must use https:// (or http://127.0.0.1 / http://localhost for local dev).'
      };
    }

    const t0 = this.now();
    try {
      const resp = await this.fetchImpl(`${normalized.httpBase}/health`, {
        method: 'GET',
        redirect: 'error',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(WORKER_TEST_TIMEOUT_MS)
      });
      const latencyMs = Math.max(0, this.now() - t0);
      if (resp.status !== 200) {
        try {
          await resp.body?.cancel?.();
        } catch {
          // Ignore body cancel errors.
        }
        return {
          ok: false,
          normalizedUrl: normalized.httpBase,
          wsUrl: normalized.wsBase,
          latencyMs,
          detail: `Worker health endpoint returned HTTP ${resp.status}.`
        };
      }
      const bodyRes = await this.readFetchTextCapped(resp, MAX_BODY_BYTES);
      if (!bodyRes.ok) {
        return {
          ok: false,
          normalizedUrl: normalized.httpBase,
          wsUrl: normalized.wsBase,
          latencyMs,
          detail: 'Worker health response exceeded 64 KiB limit.'
        };
      }
      const text = bodyRes.text;
      let parsed: Record<string, unknown> | null = null;
      try {
        const rawJson = JSON.parse(text);
        if (rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson)) {
          parsed = rawJson as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.ok !== true || parsed.service !== RELAY_WORKER_SERVICE) {
        return {
          ok: false,
          normalizedUrl: normalized.httpBase,
          wsUrl: normalized.wsBase,
          latencyMs,
          detail: 'Endpoint did not identify as an RJ Musmul relay Worker.'
        };
      }
      return {
        ok: true,
        normalizedUrl: normalized.httpBase,
        wsUrl: normalized.wsBase,
        latencyMs,
        detail: `Relay Worker reachable (${latencyMs} ms).`
      };
    } catch (err) {
      const latencyMs = Math.max(0, this.now() - t0);
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        normalizedUrl: normalized.httpBase,
        wsUrl: normalized.wsBase,
        latencyMs,
        detail: `Could not reach Worker: ${msg}`
      };
    }
  }

  // ---------------------------------------------------------------- transport lifecycle

  private emitChange(status: MobileRelayStatus): void {
    try {
      this.onChange?.(status);
    } catch {
      // Never let UI listener errors crash relay transport.
    }
  }

  private async applyRunningState(): Promise<void> {
    const cfg = this.readConfig();
    if (!cfg.enabled) {
      await this.shutdownTransports();
      this.clearKeyCaches();
      return;
    }

    // Resolve single target interface (never 0.0.0.0)
    let targetHost = cfg.bindHost;
    if (!targetHost) {
      const available = this.listInterfaces();
      targetHost = available[0]?.address ?? '127.0.0.1';
      this.setSetting(MOBILE_RELAY_SETTINGS_KEYS.bindHost, targetHost);
    }
    if (!isAllowedBindHost(targetHost)) {
      await this.stopLanServer();
      this.lanError = 'Bind host is not an allowed private LAN, Tailscale, or loopback address.';
    } else if (!this.server || !this.server.listening || this.boundHost !== targetHost || this.boundPort !== cfg.port) {
      await this.stopLanServer();
      await this.startLanServer(targetHost, cfg.port);
    }

    if (cfg.workerBaseUrl) {
      this.startWorkerLoop(cfg.workerBaseUrl);
    } else {
      this.stopWorkerLoop();
    }
  }

  private async shutdownTransports(): Promise<void> {
    this.stopWorkerLoop();
    await this.stopLanServer();
  }

  private async startLanServer(bindHost: string, port: number): Promise<void> {
    if (!isAllowedBindHost(bindHost)) {
      throw new MobileRelayError(
        'Refusing to bind non-private or wildcard interface (0.0.0.0 is forbidden).'
      );
    }
    this.lanError = null;

    const srv = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res).catch((err) => {
        this.log?.('error', `LAN HTTP handler error: ${err instanceof Error ? err.message : String(err)}`);
        if (!res.headersSent) {
          this.sendJson(res, 500, { ok: false, error: 'internal_error' });
        } else {
          res.end();
        }
      });
    });
    srv.requestTimeout = 15_000;
    srv.headersTimeout = 10_000;

    try {
      await new Promise<void>((resolve, reject) => {
        const onErr = (err: Error) => {
          srv.removeListener('listening', onListen);
          reject(err);
        };
        const onListen = () => {
          srv.removeListener('error', onErr);
          resolve();
        };
        srv.once('error', onErr);
        srv.once('listening', onListen);
        srv.listen(port, bindHost);
      });
      const addr = srv.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      this.server = srv;
      this.boundHost = bindHost;
      this.boundPort = actualPort;
      this.lanError = null;
    } catch (err) {
      this.server = null;
      this.boundHost = '';
      this.boundPort = 0;
      this.lanError = `Failed to bind ${bindHost}:${port}: ${err instanceof Error ? err.message : String(err)}`;
      try {
        srv.close();
      } catch {
        // Ignore close errors after failed listen.
      }
    }
  }

  private async stopLanServer(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.boundHost = '';
    this.boundPort = 0;
    this.lanError = null;
    if (!srv) {
      return;
    }
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      try {
        srv.close(done);
        if (typeof srv.closeAllConnections === 'function') {
          srv.closeAllConnections();
        }
      } catch {
        resolve();
      }
    });
  }

  // ---------------------------------------------------------------- HTTP request handling

  private sendPlain(
    res: http.ServerResponse,
    status: number,
    contentType: string,
    body: Buffer | string,
    extraHeaders: Record<string, string> = {}
  ): void {
    const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    res.writeHead(status, {
      'Content-Type': contentType,
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders
    });
    res.end(buf);
  }

  private sendJson(
    res: http.ServerResponse,
    status: number,
    obj: unknown,
    extraHeaders: Record<string, string> = {}
  ): void {
    this.sendPlain(res, status, 'application/json; charset=utf-8', JSON.stringify(obj), extraHeaders);
  }

  private readBodyCapped(req: http.IncomingMessage): Promise<Buffer | 'too_large'> {
    return new Promise((resolve, reject) => {
      const contentLenHeader = req.headers['content-length'];
      if (contentLenHeader !== undefined) {
        const parsedLen = Number(contentLenHeader);
        if (!Number.isFinite(parsedLen) || parsedLen < 0 || parsedLen > MAX_BODY_BYTES) {
          req.resume();
          resolve('too_large');
          return;
        }
      }

      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;

      req.on('data', (chunk: Buffer | string) => {
        if (settled) {
          return;
        }
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        total += buf.length;
        if (total > MAX_BODY_BYTES) {
          settled = true;
          req.pause();
          resolve('too_large');
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (!settled) {
          settled = true;
          resolve(Buffer.concat(chunks, total));
        }
      });
      req.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    });
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    // 1. Strict Host header check (no DNS rebinding, no wildcard hosts)
    const expectedHost = `${this.boundHost}:${this.boundPort}`.toLowerCase();
    const actualHost = String(req.headers.host || '').trim().toLowerCase();
    if (!actualHost || actualHost !== expectedHost) {
      this.sendJson(res, 421, { ok: false, error: 'misdirected_host' });
      return;
    }

    // 2. Reject OPTIONS (no CORS preflight, zero CORS headers anywhere)
    const method = (req.method || 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      this.sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return;
    }

    const rawUrl = req.url || '/';
    const qIdx = rawUrl.indexOf('?');
    const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;

    // 3. Static Mobile PWA under /m and /m/*
    if (pathname === '/m' || pathname === '/m/' || pathname.startsWith('/m/')) {
      if (method !== 'GET') {
        this.sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      if (pathname === '/m') {
        res.writeHead(302, {
          Location: '/m/',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': MOBILE_PWA_CSP,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer'
        });
        res.end();
        return;
      }
      const subPath = pathname.slice('/m/'.length);
      const resolvedFile = resolveSafeStaticFile(this.mobileDir, subPath);
      if (!resolvedFile) {
        this.sendPlain(res, 404, 'text/plain; charset=utf-8', 'Not Found', {
          'Content-Security-Policy': MOBILE_PWA_CSP
        });
        return;
      }
      const ext = path.extname(resolvedFile).toLowerCase();
      const mime = MOBILE_STATIC_MIME[ext] || 'application/octet-stream';
      const bytes = await fs.promises.readFile(resolvedFile);
      this.sendPlain(res, 200, mime, bytes, {
        'Content-Security-Policy': MOBILE_PWA_CSP
      });
      return;
    }

    // 4. Encrypted RPC endpoint POST /rpc
    if (pathname === '/rpc') {
      if (method !== 'POST') {
        this.sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      await this.handleLanRpc(req, res);
      return;
    }

    this.sendPlain(res, 404, 'text/plain; charset=utf-8', 'Not Found');
  }

  private findMatchingLanPairing(token: string): PairingDbRow | null {
    const candidateHash = sha256Hex(token);
    const rows = this.db
      .prepare(
        "SELECT id, label, mode, token_hash, created_at, last_seen_at, revoked_at FROM relay_pairings WHERE mode='lan' AND revoked_at IS NULL"
      )
      .all() as PairingDbRow[];
    let matched: PairingDbRow | null = null;
    for (const row of rows) {
      if (timingSafeEqualHex(candidateHash, row.token_hash) && !matched) {
        matched = row;
      }
    }
    return matched;
  }

  private async handleLanRpc(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const now = this.now();
    const remoteIp = req.socket.remoteAddress || 'unknown';

    if (this.authFailLimiter.isLimited(remoteIp, now)) {
      this.sendJson(res, 429, { ok: false, error: 'rate_limited' });
      return;
    }

    const token = parseBearerToken(req.headers.authorization);
    const pairing = token ? this.findMatchingLanPairing(token) : null;
    if (!pairing) {
      this.authFailLimiter.record(remoteIp, now);
      await delayMs(this.authFailDelayMs);
      this.sendJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }

    if (!this.pairingLimiter.consume(pairing.id, now)) {
      this.sendJson(res, 429, { ok: false, error: 'rate_limited' });
      return;
    }

    const rawBody = await this.readBodyCapped(req);
    if (rawBody === 'too_large') {
      this.sendJson(res, 413, { ok: false, error: 'payload_too_large' }, { Connection: 'close' });
      return;
    }

    const aesKey = await this.getCachedPairingKey(pairing.id);
    if (!aesKey) {
      this.sendJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }

    let envelope: unknown;
    try {
      envelope = JSON.parse(rawBody.toString('utf8'));
    } catch {
      this.sendJson(res, 400, { ok: false, error: 'invalid_envelope' });
      return;
    }

    let decrypted: unknown;
    try {
      decrypted = decryptEnvelope(envelope, aesKey);
    } catch {
      this.sendJson(res, 400, { ok: false, error: 'invalid_envelope' });
      return;
    }

    const validated = this.validateRpcRequest(decrypted, this.now());
    if (!validated.ok) {
      this.sendJson(res, 400, { ok: false, error: validated.error });
      return;
    }

    this.touchPairingLastSeen(pairing.id, this.now());
    const rpcResp = await this.dispatchRpc(validated.request);
    const encryptedResp = encryptEnvelope(rpcResp, aesKey);
    this.sendJson(res, 200, encryptedResp);
  }

  // ---------------------------------------------------------------- Worker WebSocket host

  private startWorkerLoop(workerBaseUrl: string): void {
    if (this.disposed) {
      return;
    }
    const normalized = normalizeRelayBaseUrl(workerBaseUrl);
    if (!normalized) {
      this.stopWorkerLoop();
      return;
    }
    this.stopWorkerLoop();
    const gen = ++this.wsGen;
    this.wsBackoffIndex = 0;
    void this.connectWorker(normalized.wsBase, gen);
  }

  private stopWorkerLoop(): void {
    this.wsGen += 1;
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    if (this.wsPingTimer) {
      clearInterval(this.wsPingTimer);
      this.wsPingTimer = null;
    }
    const existing = this.ws;
    this.ws = null;
    this.wsConnected = false;
    this.wsPeers = 0;
    this.wsError = null;
    if (existing) {
      try {
        existing.close(1000, 'host_stopped');
      } catch {
        // Ignore close errors.
      }
    }
  }

  private scheduleWorkerReconnect(wsBase: string, gen: number): void {
    if (this.disposed || this.wsGen !== gen) {
      return;
    }
    const delay =
      this.reconnectBackoffMs[Math.min(this.wsBackoffIndex, this.reconnectBackoffMs.length - 1)] ??
      30_000;
    this.wsBackoffIndex = Math.min(this.wsBackoffIndex + 1, this.reconnectBackoffMs.length - 1);
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
    }
    this.wsReconnectTimer = setTimeout(() => {
      this.wsReconnectTimer = null;
      if (this.wsGen === gen) {
        void this.connectWorker(wsBase, gen);
      }
    }, delay);
    this.wsReconnectTimer.unref?.();
  }

  private async connectWorker(wsBase: string, gen: number): Promise<void> {
    if (this.disposed || this.wsGen !== gen) {
      return;
    }
    let hostToken: string;
    let roomId: string;
    let workerSecret: string | null;
    try {
      roomId = this.ensureRoomId();
      hostToken = await this.ensureHostToken();
      workerSecret = await this.loadWorkerSecret();
    } catch (err) {
      this.wsError = `Failed to load Worker credentials: ${err instanceof Error ? err.message : String(err)}`;
      this.emitChange(this.getStatus());
      this.scheduleWorkerReconnect(wsBase, gen);
      return;
    }

    if (this.wsGen !== gen) {
      return;
    }

    const wsUrl = `${wsBase}/ws?room=${encodeURIComponent(roomId)}&role=host`;
    const protocols = [RELAY_SUBPROTOCOL, `auth.${hostToken}`];
    if (workerSecret) {
      protocols.push(`secret.${workerSecret}`);
    }
    let socket: WebSocketLike;
    try {
      socket = this.webSocketFactory(wsUrl, protocols);
    } catch (err) {
      this.wsError = `Worker connection error: ${err instanceof Error ? err.message : String(err)}`;
      this.emitChange(this.getStatus());
      this.scheduleWorkerReconnect(wsBase, gen);
      return;
    }

    this.ws = socket;

    const cleanupTimers = () => {
      if (this.wsPingTimer) {
        clearInterval(this.wsPingTimer);
        this.wsPingTimer = null;
      }
    };

    socket.addEventListener('open', () => {
      if (this.wsGen !== gen) {
        try {
          socket.close(1000, 'stale_host');
        } catch {
          // Ignore.
        }
        return;
      }
      this.wsConnected = true;
      this.wsError = null;
      this.wsLastRxAt = this.now();
      this.wsBackoffIndex = 0;
      this.emitChange(this.getStatus());

      cleanupTimers();
      this.wsPingTimer = setInterval(() => {
        if (this.wsGen !== gen || this.ws !== socket) {
          cleanupTimers();
          return;
        }
        if (this.now() - this.wsLastRxAt > this.wsStaleTimeoutMs) {
          try {
            socket.close(1000, 'ping_timeout');
          } catch {
            // Ignore.
          }
          return;
        }
        try {
          socket.send(JSON.stringify({ type: 'ping' }));
        } catch {
          // Socket close handler will reconnect.
        }
      }, this.wsPingIntervalMs);
      this.wsPingTimer.unref?.();
    });

    socket.addEventListener('message', (event: unknown) => {
      if (this.wsGen !== gen || this.ws !== socket) {
        return;
      }
      this.wsLastRxAt = this.now();
      const data = (event as { data?: unknown })?.data;
      void this.handleWorkerFrame(socket, data);
    });

    socket.addEventListener('error', () => {
      if (this.wsGen !== gen) {
        return;
      }
      this.wsError = 'Worker WebSocket transport error.';
      this.emitChange(this.getStatus());
    });

    socket.addEventListener('close', () => {
      cleanupTimers();
      if (this.ws === socket) {
        this.ws = null;
      }
      if (this.wsGen !== gen) {
        return;
      }
      this.wsConnected = false;
      this.wsPeers = 0;
      this.emitChange(this.getStatus());
      this.scheduleWorkerReconnect(wsBase, gen);
    });
  }

  private async handleWorkerFrame(socket: WebSocketLike, rawData: unknown): Promise<void> {
    if (this.disposed || this.ws !== socket) {
      return;
    }
    let rawText = '';
    if (typeof rawData === 'string') {
      if (Buffer.byteLength(rawData, 'utf8') > MAX_FRAME_BYTES) {
        return;
      }
      rawText = rawData;
    } else if (rawData instanceof ArrayBuffer) {
      if (rawData.byteLength > MAX_FRAME_BYTES) {
        return;
      }
      rawText = Buffer.from(rawData).toString('utf8');
    } else if (ArrayBuffer.isView(rawData)) {
      if (rawData.byteLength > MAX_FRAME_BYTES) {
        return;
      }
      rawText = Buffer.from(rawData.buffer, rawData.byteOffset, rawData.byteLength).toString('utf8');
    } else {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return;
    }
    const obj = parsed as Record<string, unknown>;

    if (obj.type === 'presence' || obj.type === 'pong') {
      const peers = Number.isFinite(Number(obj.clients)) ? Math.max(0, Math.trunc(Number(obj.clients))) : 0;
      this.wsConnected = true;
      this.wsPeers = peers;
      this.emitChange(this.getStatus());
      return;
    }
    if (obj.type === 'error') {
      if (typeof obj.message === 'string' && obj.message.trim()) {
        this.wsError = `Worker error: ${obj.message.trim().slice(0, 120)}`;
        this.emitChange(this.getStatus());
      }
      return;
    }

    // Encrypted E2EE envelope: { v: 1, iv, ct }
    if (obj.v !== 1 || typeof obj.iv !== 'string' || typeof obj.ct !== 'string') {
      return;
    }

    const nowPre = this.now();
    if (this.wsDecryptCooldownUntil > nowPre) {
      return;
    }
    if (this.wsDecryptCooldownUntil > 0) {
      this.wsDecryptCooldownUntil = 0;
      this.wsDecryptFailCount = 0;
    }

    const activeWorkerIds = this.getActiveWorkerPairingIds();
    if (activeWorkerIds.length === 0) {
      return;
    }

    let matchedPairingId: string | null = null;
    let matchedKey = '';
    let decrypted: unknown = null;

    for (const pairingId of activeWorkerIds) {
      const key = await this.getCachedPairingKey(pairingId);
      if (this.disposed || this.ws !== socket) {
        return;
      }
      if (!key) {
        continue;
      }
      try {
        decrypted = decryptEnvelope(obj, key);
        matchedPairingId = pairingId;
        matchedKey = key;
        break;
      } catch {
        // Wrong pairing key; continue checking other active worker pairings.
      }
    }

    if (!matchedPairingId || !matchedKey) {
      this.wsDecryptFailCount += 1;
      if (this.wsDecryptFailCount >= WS_DECRYPT_FAIL_LIMIT) {
        this.wsDecryptCooldownUntil = this.now() + WS_DECRYPT_COOLDOWN_MS;
        this.log?.(
          'warn',
          `Throttling Worker frames for ${WS_DECRYPT_COOLDOWN_MS}ms after ${this.wsDecryptFailCount} consecutive decrypt failures.`
        );
      }
      return;
    }

    this.wsDecryptFailCount = 0;
    this.wsDecryptCooldownUntil = 0;

    const now = this.now();
    const rawReqId =
      decrypted && typeof decrypted === 'object' && !Array.isArray(decrypted) && typeof (decrypted as Record<string, unknown>).id === 'string'
        ? String((decrypted as Record<string, unknown>).id).slice(0, 128)
        : '';

    if (!this.pairingLimiter.consume(matchedPairingId, now)) {
      if (rawReqId) {
        this.sendEncryptedWs(socket, { id: rawReqId, ok: false, error: 'rate_limited' }, matchedKey);
      }
      return;
    }

    const validated = this.validateRpcRequest(decrypted, now);
    if (!validated.ok) {
      if (rawReqId) {
        this.sendEncryptedWs(socket, { id: rawReqId, ok: false, error: validated.error }, matchedKey);
      }
      return;
    }

    this.touchPairingLastSeen(matchedPairingId, now);
    const rpcResp = await this.dispatchRpc(validated.request);
    if (this.disposed || this.ws !== socket) {
      return;
    }
    this.sendEncryptedWs(socket, rpcResp, matchedKey);
  }

  private sendEncryptedWs(socket: WebSocketLike, resp: RelayRpcResponse, keyBase64Url: string): void {
    try {
      const envelope = encryptEnvelope(resp, keyBase64Url);
      const wire = JSON.stringify(envelope);
      if (Buffer.byteLength(wire, 'utf8') > MAX_FRAME_BYTES) {
        const fallback = encryptEnvelope(
          { id: resp.id, ok: false, error: 'response_too_large' },
          keyBase64Url
        );
        socket.send(JSON.stringify(fallback));
        return;
      }
      socket.send(wire);
    } catch {
      // Ignore send errors on closing sockets.
    }
  }

  // ---------------------------------------------------------------- request validation & RPC dispatch

  private touchPairingLastSeen(pairingId: string, now: number): void {
    try {
      this.db
        .prepare('UPDATE relay_pairings SET last_seen_at=? WHERE id=?')
        .run(now, pairingId);
    } catch {
      // Keep RPC responsive even if last_seen_at update fails transiently.
    }
  }

  private validateRpcRequest(
    raw: unknown,
    now: number
  ): { ok: true; request: RelayRpcRequest } | { ok: false; error: string } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'invalid_request' };
    }
    const obj = raw as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id || id.length > 128) {
      return { ok: false, error: 'invalid_request' };
    }
    const ts = obj.ts;
    if (typeof ts !== 'number' || !Number.isFinite(ts)) {
      return { ok: false, error: 'clock_skew' };
    }
    if (Math.abs(now - ts) > MAX_CLOCK_SKEW_MS) {
      return { ok: false, error: 'clock_skew' };
    }
    const nonce = typeof obj.nonce === 'string' ? obj.nonce.trim() : '';
    if (nonce.length < 8 || nonce.length > 128) {
      return { ok: false, error: 'invalid_request' };
    }
    if (!this.nonceLru.checkAndRecord(nonce, now)) {
      return { ok: false, error: 'replay_detected' };
    }
    const method = typeof obj.method === 'string' ? obj.method.trim() : '';
    if (!method || method.length > 64) {
      return { ok: false, error: 'invalid_request' };
    }
    let params: Record<string, unknown> = {};
    if (obj.params !== undefined && obj.params !== null) {
      if (typeof obj.params !== 'object' || Array.isArray(obj.params)) {
        return { ok: false, error: 'invalid_request' };
      }
      params = obj.params as Record<string, unknown>;
    }
    return {
      ok: true,
      request: { id, ts, nonce, method, params }
    };
  }

  private async dispatchRpc(req: RelayRpcRequest): Promise<RelayRpcResponse> {
    const params = req.params ?? {};
    try {
      switch (req.method) {
        case 'ping': {
          const result = await this.rpc.ping();
          return { id: req.id, ok: true, result };
        }
        case 'status': {
          const result = await this.rpc.status();
          return { id: req.id, ok: true, result };
        }
        case 'accounts.list': {
          const result = await this.rpc.listAccounts();
          return { id: req.id, ok: true, result };
        }
        case 'groupChat.list': {
          const result = await this.rpc.listGroupChats();
          return { id: req.id, ok: true, result };
        }
        case 'groupChat.messages': {
          const chatId = typeof params.chatId === 'string' ? params.chatId.trim() : '';
          if (!chatId) {
            return { id: req.id, ok: false, error: 'invalid_params' };
          }
          let limit = 50;
          if (params.limit !== undefined && params.limit !== null) {
            const num = Number(params.limit);
            if (!Number.isFinite(num) || num < 1) {
              return { id: req.id, ok: false, error: 'invalid_params' };
            }
            limit = Math.min(RPC_MAX_MESSAGES_LIMIT, Math.trunc(num));
          }
          const result = await this.rpc.getGroupChatMessages(chatId, limit);
          return { id: req.id, ok: true, result };
        }
        case 'groupChat.send': {
          const chatId = typeof params.chatId === 'string' ? params.chatId.trim() : '';
          const text = typeof params.text === 'string' ? params.text.trim() : '';
          if (!chatId || !text) {
            return { id: req.id, ok: false, error: 'invalid_params' };
          }
          if (text.length > RPC_MAX_SEND_TEXT_CHARS) {
            return { id: req.id, ok: false, error: 'text_too_long' };
          }
          const result = await this.rpc.sendGroupChatMessage(chatId, text);
          return { id: req.id, ok: true, result };
        }
        default:
          return { id: req.id, ok: false, error: 'unknown_method' };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { id: req.id, ok: false, error: msg || 'rpc_error' };
    }
  }
}
