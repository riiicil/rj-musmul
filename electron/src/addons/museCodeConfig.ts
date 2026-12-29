// Muse Code CLI configuration, provider presets, backup management, and endpoint testing.
// Pure TypeScript / Node built-ins only; English-only; zero native emoji.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type MuseCodePresetKind =
  | 'magpie'
  | 'openrouter'
  | 'gemini'
  | 'openai'
  | 'claude'
  | 'deepseek'
  | 'ollama'
  | 'custom';

export const MUSE_CODE_MAX_MODELS = 2000;
export const MUSE_CODE_MAX_MODEL_META_KEYS = 4000;
export const MUSE_CODE_TEST_MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface MuseCodeModelMeta {
  supported_parameters?: string[];
  context_length?: number;
  mode?: string;
}

export type MuseCodeModelMetaSnapshot = Record<string, MuseCodeModelMeta>;

function normalizeModelMetaEntry(raw: unknown): MuseCodeModelMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const meta: MuseCodeModelMeta = {};
  if (Array.isArray(rec.supported_parameters)) {
    const params = [
      ...new Set(
        rec.supported_parameters
          .filter((p): p is string => typeof p === 'string')
          .map((p) => p.trim().toLowerCase())
          .filter(Boolean)
      )
    ];
    if (params.length > 0) {
      meta.supported_parameters = params;
    }
  }
  const rawCtx = rec.context_length;
  if (typeof rawCtx === 'number' && Number.isFinite(rawCtx) && rawCtx > 0) {
    meta.context_length = Math.trunc(rawCtx);
  }
  if (typeof rec.mode === 'string' && rec.mode.trim()) {
    meta.mode = rec.mode.trim().toLowerCase();
  }
  if (
    meta.supported_parameters === undefined &&
    meta.context_length === undefined &&
    meta.mode === undefined
  ) {
    return null;
  }
  return meta;
}

/**
 * Parses and sanitizes a persisted modelMetaCache JSON string or object snapshot.
 */
export function parseModelMetaCache(
  raw: unknown,
  maxKeys = MUSE_CODE_MAX_MODEL_META_KEYS
): MuseCodeModelMetaSnapshot {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return {};
    try {
      obj = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return {};
  }
  const out: MuseCodeModelMetaSnapshot = {};
  const dangerousKeys = new Set(['__proto__', 'constructor', 'prototype']);
  const entries = Object.entries(obj as Record<string, unknown>);
  const limit = Math.max(0, Math.trunc(maxKeys));
  let count = 0;
  for (const [key, val] of entries) {
    if (count >= limit) break;
    if (!key || dangerousKeys.has(key)) {
      continue;
    }
    const colonIdx = key.indexOf(':');
    if (colonIdx <= 0 || colonIdx === key.length - 1) continue;
    const providerPart = key.slice(0, colonIdx);
    const modelPart = key.slice(colonIdx + 1);
    if (dangerousKeys.has(providerPart) || dangerousKeys.has(modelPart)) {
      continue;
    }
    const normalized = normalizeModelMetaEntry(val);
    if (!normalized) continue;
    out[key] = normalized;
    count += 1;
  }
  return out;
}

export type MuseCodeAuthMode = 'bearer' | 'none';

export interface MuseCodePreset {
  preset: MuseCodePresetKind;
  label: string;
  defaultName: string;
  baseUrl: string;
  authMode: MuseCodeAuthMode;
  defaultModel: string;
  hint: string;
}

export interface MuseCodeProviderRecord {
  id: string;
  name: string;
  preset: MuseCodePresetKind;
  baseUrl: string;
  model: string;
  authMode: MuseCodeAuthMode;
  hasApiKey: boolean;
  maskedApiKey: string | null;
  lastLatencyMs: number | null;
  availableModels: string[];
  createdAt: number;
  updatedAt: number;
}

export interface MuseCodeProviderSecret extends MuseCodeProviderRecord {
  apiKey: string;
  apiKeyResetRequired?: boolean;
}

export interface MuseCodeProxyStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  baseUrl: string;
  requireLocalAuth: boolean;
  hasLocalToken: boolean;
  forceProviderModel: boolean;
  activeProviderId: string | null;
  activeProviderName: string | null;
  activeModel: string | null;
  requestsHandled: number;
  lastError: string | null;
}

export interface MuseCodeStatus {
  cliInstalled: boolean;
  cliPath: string | null;
  settingsPath: string;
  settingsExists: boolean;
  hasBackup: boolean;
  backupPath: string;
  activeProviderId: string | null;
  currentBaseUrl: string | null;
  currentAuth: string | null;
  currentModel: string | null;
  usingProxy: boolean;
  proxy: MuseCodeProxyStatus | null;
}

export interface MuseCodeTestResult {
  ok: boolean;
  latencyMs: number;
  statusCode: number | null;
  modelCount?: number;
  models: string[];
  modelMeta?: Record<string, MuseCodeModelMeta>;
  message: string;
}

export interface MuseCodeProxyApplyOptions {
  baseUrl: string;
  localBearerToken?: string | null;
}

export const MUSE_CODE_PRESETS: readonly MuseCodePreset[] = [
  {
    preset: 'magpie',
    label: 'Local Magpie',
    defaultName: 'Magpie Local Gateway',
    baseUrl: 'http://127.0.0.1:3425/v1',
    authMode: 'none',
    defaultModel: '',
    hint: 'Zero-config local Magpie gateway (auth: none).'
  },
  {
    preset: 'openrouter',
    label: 'OpenRouter',
    defaultName: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    authMode: 'bearer',
    defaultModel: 'anthropic/claude-sonnet-5.6',
    hint: 'One key for Gemini, GPT, Claude, and DeepSeek.'
  },
  {
    preset: 'gemini',
    label: 'Gemini OpenAI-Compat',
    defaultName: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    authMode: 'bearer',
    defaultModel: 'gemini-4-neon',
    hint: 'Direct Google AI Studio OpenAI-compatible endpoint.'
  },
  {
    preset: 'openai',
    label: 'OpenAI / GPT',
    defaultName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    authMode: 'bearer',
    defaultModel: 'gpt-5.4',
    hint: 'Direct OpenAI API endpoint.'
  },
  {
    preset: 'claude',
    label: 'Claude (Compat Gateway)',
    defaultName: 'Claude (OpenRouter)',
    baseUrl: 'https://openrouter.ai/api/v1',
    authMode: 'bearer',
    defaultModel: 'anthropic/claude-sonnet-5.6',
    hint: 'Muse Code requires OpenAI-compatible endpoints: use OpenRouter, local Magpie, or a compatible relay (direct api.anthropic.com is unsupported).'
  },
  {
    preset: 'deepseek',
    label: 'DeepSeek',
    defaultName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    authMode: 'bearer',
    defaultModel: 'deepseek-chat',
    hint: 'Direct DeepSeek API endpoint.'
  },
  {
    preset: 'ollama',
    label: 'Ollama (Local)',
    defaultName: 'Ollama Local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    authMode: 'none',
    defaultModel: '',
    hint: 'Local Ollama OpenAI-compatible server (auth: none).'
  },
  {
    preset: 'custom',
    label: 'Custom Relay / Local',
    defaultName: 'Custom API',
    baseUrl: '',
    authMode: 'bearer',
    defaultModel: '',
    hint: 'Any OpenAI-compatible relay, CLIProxyAPI, or Ollama.'
  }
];

const VALID_PRESETS = new Set<string>(MUSE_CODE_PRESETS.map((p) => p.preset));

export function isMuseCodePresetKind(value: unknown): value is MuseCodePresetKind {
  return typeof value === 'string' && VALID_PRESETS.has(value);
}

export function isMuseCodeAuthMode(value: unknown): value is MuseCodeAuthMode {
  return value === 'bearer' || value === 'none';
}

export function normalizeBaseUrl(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/\/+$/, '');
}

export function baseUrlOrigin(raw: string): string | null {
  const clean = normalizeBaseUrl(raw);
  if (!clean) {
    return null;
  }
  try {
    return new URL(clean).origin.toLowerCase();
  } catch {
    return null;
  }
}

export function hasBaseUrlOriginChanged(previousBaseUrl: string, nextBaseUrl: string): boolean {
  const prevOrigin = baseUrlOrigin(previousBaseUrl);
  const nextOrigin = baseUrlOrigin(nextBaseUrl);
  if (!prevOrigin || !nextOrigin) {
    return normalizeBaseUrl(previousBaseUrl) !== normalizeBaseUrl(nextBaseUrl);
  }
  return prevOrigin !== nextOrigin;
}

function parseIpv4FromHostname(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseMappedIpv4FromIpv6(bareHost: string): [number, number, number, number] | null {
  const lower = bareHost.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const tail = lower.slice('::ffff:'.length);
  const dotted = parseIpv4FromHostname(tail);
  if (dotted) return dotted;
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!hexMatch) return null;
  const hi = Number.parseInt(hexMatch[1], 16);
  const lo = Number.parseInt(hexMatch[2], 16);
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

function isLinkLocalOrBlockedHost(rawHost: string): boolean {
  const bare = rawHost.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const withoutZone = bare.split('%')[0];
  if (!withoutZone) return true;
  if (
    withoutZone === '0.0.0.0' ||
    withoutZone === '::' ||
    withoutZone === '0:0:0:0:0:0:0:0' ||
    withoutZone === 'metadata.google.internal'
  ) {
    return true;
  }
  const v4 = parseIpv4FromHostname(withoutZone) ?? parseMappedIpv4FromIpv6(withoutZone);
  if (v4) {
    const [a, b, c, d] = v4;
    if (a === 169 && b === 254) return true;
    if (a === 0 && b === 0 && c === 0 && d === 0) return true;
    return false;
  }
  // IPv6 link-local range fe80::/10 (fe80..febf)
  const firstGroup = withoutZone.split(':')[0];
  if (firstGroup && /^[0-9a-f]{4}$/i.test(firstGroup)) {
    const val = Number.parseInt(firstGroup, 16);
    if (val >= 0xfe80 && val <= 0xfebf) return true;
  }
  return false;
}

function isLoopbackHost(rawHost: string): boolean {
  const bare = rawHost.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (bare === 'localhost' || bare === '::1' || bare === '0:0:0:0:0:0:0:1') {
    return true;
  }
  const v4 = parseIpv4FromHostname(bare) ?? parseMappedIpv4FromIpv6(bare);
  if (v4) {
    return v4[0] === 127;
  }
  return false;
}

export function validateHttpBaseUrl(raw: string): string {
  const clean = normalizeBaseUrl(raw);
  if (!clean) {
    throw new Error('Base URL is required and must be a valid http or https URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('Base URL must be a valid http or https URL.');
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    throw new Error('Base URL must use http or https with a valid host.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Base URL must not contain embedded credentials.');
  }
  if (isLinkLocalOrBlockedHost(parsed.hostname)) {
    throw new Error('Base URL host is blocked (link-local, metadata, or unspecified address).');
  }
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    throw new Error(
      'Plain HTTP base URLs are allowed only for loopback hosts (127.0.0.1, localhost, ::1). Use HTTPS for remote endpoints.'
    );
  }
  return clean;
}

export function settingsFilePath(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  if (xdg) {
    return path.join(xdg, 'muse', 'settings.json');
  }
  const home = process.env.USERPROFILE?.trim() || process.env.HOME?.trim() || os.homedir() || '.';
  return path.join(home, '.config', 'muse', 'settings.json');
}

export function backupFilePathFor(settingsPath: string): string {
  return path.join(path.dirname(settingsPath), 'settings.json.rjmusmul.bak');
}

function isFileSafe(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

export function detectCliPath(): string | null {
  const candidates: string[] = [];
  const home = process.env.USERPROFILE?.trim() || process.env.HOME?.trim() || os.homedir();
  if (home) {
    candidates.push(
      path.join(home, '.local', 'bin', 'muse.exe'),
      path.join(home, '.local', 'bin', 'muse'),
      path.join(home, '.muse', 'bin', 'muse.exe'),
      path.join(home, '.muse', 'bin', 'muse')
    );
  }
  const localApp = process.env.LOCALAPPDATA?.trim();
  if (localApp) {
    candidates.push(
      path.join(localApp, 'Programs', 'muse', 'muse.exe'),
      path.join(localApp, 'muse', 'muse.exe')
    );
  }
  const pathEnv = process.env.PATH ?? '';
  if (pathEnv) {
    for (const dir of pathEnv.split(path.delimiter)) {
      const trimmed = dir.trim();
      if (!trimmed) continue;
      candidates.push(
        path.join(trimmed, 'muse.exe'),
        path.join(trimmed, 'muse.cmd'),
        path.join(trimmed, 'muse')
      );
    }
  }
  for (const candidate of candidates) {
    if (isFileSafe(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function maskAuthValue(auth: string | null | undefined): string | null {
  if (auth === null || auth === undefined) {
    return null;
  }
  const trimmed = String(auth);
  if (!trimmed) {
    return null;
  }
  if (trimmed.toLowerCase().startsWith('bearer ')) {
    const chars = [...trimmed];
    if (chars.length > 14) {
      const suffix = chars.slice(-4).join('');
      return `Bearer ****${suffix}`;
    }
    return 'Bearer ****';
  }
  return trimmed;
}

export function maskApiKey(apiKey: string | null | undefined): string | null {
  const trimmed = String(apiKey ?? '').trim();
  if (!trimmed) {
    return null;
  }
  const chars = [...trimmed];
  if (chars.length > 6) {
    return `****${chars.slice(-4).join('')}`;
  }
  return '****';
}

export function readStatusAt(
  settingsPath: string,
  providers: readonly MuseCodeProviderRecord[],
  savedActiveId?: string | null,
  proxyStatus?: MuseCodeProxyStatus | null
): MuseCodeStatus {
  const backupPath = backupFilePathFor(settingsPath);
  const cliPath = detectCliPath();
  const settingsExists = isFileSafe(settingsPath);
  const hasBackup = isFileSafe(backupPath);

  let currentBaseUrl: string | null = null;
  let currentAuth: string | null = null;
  let currentModel: string | null = null;

  if (settingsExists) {
    try {
      const raw = fs.readFileSync(settingsPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        const transport = obj.endpoint_transport;
        if (transport && typeof transport === 'object' && !Array.isArray(transport)) {
          const tObj = transport as Record<string, unknown>;
          if (typeof tObj.base_url === 'string' && tObj.base_url.trim()) {
            currentBaseUrl = tObj.base_url.trim();
          }
          if (typeof tObj.auth === 'string' && tObj.auth.trim()) {
            currentAuth = tObj.auth.trim();
          }
        }
        if (typeof obj.model === 'string' && obj.model.trim()) {
          currentModel = obj.model.trim();
        }
      }
    } catch {
      // Ignore malformed settings.json during status read.
    }
  }

  let usingProxy = false;
  let activeProviderId: string | null = null;

  if (currentBaseUrl) {
    const normCur = normalizeBaseUrl(currentBaseUrl);
    const matchesProxy =
      proxyStatus !== null &&
      proxyStatus !== undefined &&
      normalizeBaseUrl(proxyStatus.baseUrl) === normCur;

    if (matchesProxy) {
      usingProxy = true;
      if (savedActiveId && providers.some((p) => p.id === savedActiveId)) {
        activeProviderId = savedActiveId;
      } else {
        activeProviderId = proxyStatus?.activeProviderId ?? null;
      }
    } else if (
      savedActiveId &&
      providers.some((p) => p.id === savedActiveId && normalizeBaseUrl(p.baseUrl) === normCur)
    ) {
      activeProviderId = savedActiveId;
    } else {
      const exactMatch = providers.find(
        (p) =>
          normalizeBaseUrl(p.baseUrl) === normCur &&
          (currentModel === null || p.model === currentModel)
      );
      const baseMatch =
        exactMatch ?? providers.find((p) => normalizeBaseUrl(p.baseUrl) === normCur);
      activeProviderId = baseMatch?.id ?? null;
    }
  } else {
    activeProviderId = 'official';
  }

  return {
    cliInstalled: cliPath !== null,
    cliPath,
    settingsPath,
    settingsExists,
    hasBackup,
    backupPath,
    activeProviderId,
    currentBaseUrl,
    currentAuth: maskAuthValue(currentAuth),
    currentModel,
    usingProxy,
    proxy: proxyStatus ?? null
  };
}

function enforceMode0600(filePath: string): void {
  try {
    const lst = fs.lstatSync(filePath);
    if (lst.isFile() && !lst.isSymbolicLink()) {
      fs.chmodSync(filePath, 0o600);
    }
  } catch {
    // Ignore chmod failures on filesystems that do not enforce POSIX mode bits.
  }
}

function writeFileExclusive0600(targetPath: string, data: string | Buffer): boolean {
  const flags =
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
  let fd: number;
  try {
    fd = fs.openSync(targetPath, flags, 0o600);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
      enforceMode0600(targetPath);
      return false;
    }
    throw err;
  }
  try {
    try {
      fs.fchmodSync(fd, 0o600);
    } catch {
      // Ignore fchmod failures on filesystems without POSIX permissions.
    }
    fs.writeFileSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

function atomicWriteFile(targetPath: string, data: string | Buffer): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `${path.basename(targetPath)}.${process.pid}.${randomBytes(6).toString('hex')}.rjmusmul.tmp`
  );
  try {
    const fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      0o600
    );
    try {
      try {
        fs.fchmodSync(fd, 0o600);
      } catch {
        // Ignore fchmod failures on filesystems without POSIX permissions.
      }
      fs.writeFileSync(fd, data);
    } finally {
      fs.closeSync(fd);
    }
    // Atomic replacement without delete-then-rename race (POSIX rename(2) and Windows MoveFileExW replace atomically).
    fs.renameSync(tmpPath, targetPath);
    enforceMode0600(targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore temp cleanup failure.
    }
    throw err;
  }
}

export function applyProviderAt(
  settingsPath: string,
  provider: MuseCodeProviderSecret | null,
  proxyOpts?: MuseCodeProxyApplyOptions | null
): void {
  const dir = path.dirname(settingsPath);
  if (!dir) {
    throw new Error('Unable to resolve settings directory.');
  }
  fs.mkdirSync(dir, { recursive: true });

  const backupPath = backupFilePathFor(settingsPath);
  let root: Record<string, unknown> = {};

  if (isFileSafe(settingsPath)) {
    const rawBytes = fs.readFileSync(settingsPath);
    if (!isFileSafe(backupPath)) {
      writeFileExclusive0600(backupPath, rawBytes);
    } else {
      enforceMode0600(backupPath);
    }
    try {
      const parsed = JSON.parse(rawBytes.toString('utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        root = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      root = {};
    }
  }

  root.schema_version = 1;

  if (provider === null) {
    delete root.endpoint_transport;
    delete root.model;
  } else {
    const cleanBase = validateHttpBaseUrl(provider.baseUrl);
    const proxyBaseRaw = proxyOpts?.baseUrl ? normalizeBaseUrl(proxyOpts.baseUrl) : '';
    if (proxyBaseRaw) {
      const cleanProxyBase = validateHttpBaseUrl(proxyBaseRaw);
      const localToken = proxyOpts?.localBearerToken?.trim() ?? '';
      root.endpoint_transport = {
        base_url: cleanProxyBase,
        auth: localToken ? `Bearer ${localToken}` : 'none'
      };
    } else {
      let authVal: string;
      if (provider.authMode === 'none') {
        authVal = 'none';
      } else {
        const key = provider.apiKey.trim();
        authVal = key ? `Bearer ${key}` : 'bearer';
      }
      root.endpoint_transport = {
        base_url: cleanBase,
        auth: authVal
      };
    }

    const cleanModel = provider.model.trim();
    if (cleanModel) {
      root.model = cleanModel;
    } else {
      delete root.model;
    }
  }

  const pretty = `${JSON.stringify(root, null, 2)}\n`;
  atomicWriteFile(settingsPath, pretty);
}

export function restoreBackupAt(settingsPath: string): void {
  const backupPath = backupFilePathFor(settingsPath);
  if (!isFileSafe(backupPath)) {
    throw new Error('No automatic backup file found.');
  }
  const raw = fs.readFileSync(backupPath);
  atomicWriteFile(settingsPath, raw);
}

async function readBoundedResponseText(
  resp: Response,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; reason: 'too_large' }> {
  const rawLen = resp.headers?.get?.('content-length');
  if (rawLen !== null && rawLen !== undefined && rawLen.trim() !== '') {
    const parsed = Number(rawLen);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await resp.body?.cancel?.().catch(() => undefined);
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

export async function testProvider(
  baseUrl: string,
  apiKey: string,
  authMode: MuseCodeAuthMode | string,
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch; maxBodyBytes?: number } = {}
): Promise<MuseCodeTestResult> {
  let cleanBase: string;
  try {
    cleanBase = validateHttpBaseUrl(baseUrl);
  } catch (err) {
    return {
      ok: false,
      latencyMs: 0,
      statusCode: null,
      models: [],
      message: err instanceof Error ? err.message : 'Base URL must be a valid http or https URL.'
    };
  }

  const target = `${cleanBase}/models`;
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? Math.trunc(opts.timeoutMs)
      : 12_000;
  const maxBodyBytes =
    typeof opts.maxBodyBytes === 'number' &&
    Number.isFinite(opts.maxBodyBytes) &&
    opts.maxBodyBytes > 0
      ? Math.trunc(opts.maxBodyBytes)
      : MUSE_CODE_TEST_MAX_BODY_BYTES;

  const headers: Record<string, string> = {
    Accept: 'application/json'
  };
  const cleanKey = String(apiKey ?? '').trim();
  if (authMode !== 'none' && !cleanKey) {
    return {
      ok: false,
      latencyMs: 0,
      statusCode: null,
      modelCount: 0,
      models: [],
      message: 'API key is required for Bearer authentication.'
    };
  }
  if (authMode !== 'none' && cleanKey) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  timer.unref?.();

  const start = Date.now();
  try {
    const resp = await fetchFn(target, {
      method: 'GET',
      headers,
      signal: ac.signal,
      redirect: 'error'
    });
    const latencyMs = Math.max(1, Date.now() - start);
    const statusCode = resp.status;
    let body = '';
    try {
      const readRes = await readBoundedResponseText(resp, maxBodyBytes);
      if (!readRes.ok) {
        return {
          ok: false,
          latencyMs,
          statusCode,
          models: [],
          message: 'Provider /models response exceeded the 4 MiB size limit.'
        };
      }
      body = readRes.text;
    } catch {
      body = '';
    }

    if (statusCode < 200 || statusCode >= 300) {
      const snippet = body.trim().slice(0, 180);
      return {
        ok: false,
        latencyMs,
        statusCode,
        models: [],
        message: snippet ? `HTTP ${statusCode}: ${snippet}` : `HTTP ${statusCode}`
      };
    }

    const modelSet = new Set<string>();
    const rawMetaMap = new Map<string, MuseCodeModelMeta>();
    const isGeminiCompat = cleanBase.toLowerCase().includes('generativelanguage.googleapis.com');
    try {
      const parsed = JSON.parse(body) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const data = (parsed as { data?: unknown }).data;
        if (Array.isArray(data)) {
          for (const item of data) {
            if (item && typeof item === 'object' && !Array.isArray(item)) {
              const rec = item as Record<string, unknown>;
              const rawId = rec.id;
              if (typeof rawId === 'string' && rawId.trim()) {
                let modelId = rawId.trim();
                if (
                  modelId.startsWith('models/') &&
                  (isGeminiCompat || /^models\/gemini/i.test(modelId))
                ) {
                  modelId = modelId.slice('models/'.length).trim();
                }
                if (!modelId) continue;
                modelSet.add(modelId);

                const meta: MuseCodeModelMeta = {};
                if (Array.isArray(rec.supported_parameters)) {
                  const params = [
                    ...new Set(
                      rec.supported_parameters
                        .filter((p): p is string => typeof p === 'string')
                        .map((p) => p.trim().toLowerCase())
                        .filter(Boolean)
                    )
                  ];
                  if (params.length > 0) {
                    meta.supported_parameters = params;
                  }
                }
                const rawCtx = rec.context_length ?? rec.input_token_limit;
                if (typeof rawCtx === 'number' && Number.isFinite(rawCtx) && rawCtx > 0) {
                  meta.context_length = Math.trunc(rawCtx);
                }
                if (typeof rec.mode === 'string' && rec.mode.trim()) {
                  meta.mode = rec.mode.trim().toLowerCase();
                }
                if (
                  meta.supported_parameters !== undefined ||
                  meta.context_length !== undefined ||
                  meta.mode !== undefined
                ) {
                  rawMetaMap.set(modelId, meta);
                }
              }
            }
          }
        }
      }
    } catch {
      // Non-JSON or non-standard response still counts as reachable HTTP 2xx.
    }

    const models = [...modelSet].sort().slice(0, MUSE_CODE_MAX_MODELS);
    let modelMeta: Record<string, MuseCodeModelMeta> | undefined;
    if (rawMetaMap.size > 0) {
      const filtered: Record<string, MuseCodeModelMeta> = {};
      let count = 0;
      for (const m of models) {
        const entry = rawMetaMap.get(m);
        if (entry) {
          filtered[m] = entry;
          count += 1;
        }
      }
      if (count > 0) {
        modelMeta = filtered;
      }
    }

    const message =
      models.length === 0
        ? `Connected (${latencyMs}ms), no model list returned.`
        : `Connected (${latencyMs}ms), loaded ${models.length} model${models.length === 1 ? '' : 's'}.`;

    return {
      ok: true,
      latencyMs,
      statusCode,
      modelCount: models.length,
      models,
      ...(modelMeta ? { modelMeta } : {}),
      message
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - start);
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      latencyMs,
      statusCode: null,
      models: [],
      message: `Connection failed: ${detail}`
    };
  } finally {
    clearTimeout(timer);
  }
}
