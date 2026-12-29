// Local loopback hot-switch HTTP proxy for Muse Code CLI (:18421/v1) and its controller.
// Pure TypeScript / Node built-ins only; English-only; zero native emoji.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import type { SqliteDatabase } from '../storage/db';
import type { AsyncVault } from '../storage/vault';
import {
  MUSE_CODE_MAX_MODELS,
  MUSE_CODE_MAX_MODEL_META_KEYS,
  MUSE_CODE_PRESETS,
  applyProviderAt,
  hasBaseUrlOriginChanged,
  isMuseCodeAuthMode,
  isMuseCodePresetKind,
  maskApiKey,
  normalizeBaseUrl,
  parseModelMetaCache,
  readStatusAt,
  restoreBackupAt,
  settingsFilePath,
  testProvider as runTestProvider,
  validateHttpBaseUrl,
  type MuseCodeAuthMode,
  type MuseCodeModelMeta,
  type MuseCodeModelMetaSnapshot,
  type MuseCodePreset,
  type MuseCodePresetKind,
  type MuseCodeProviderRecord,
  type MuseCodeProviderSecret,
  type MuseCodeProxyStatus,
  type MuseCodeStatus,
  type MuseCodeTestResult
} from './museCodeConfig';
import { estimateTokens, type ExternalApiUsage, type UsageTracker } from './usageTracker';

export const MUSE_CODE_PROXY_DEFAULT_PORT = 18421;
export const MUSE_CODE_PROXY_MIN_PORT = 1024;
export const MUSE_CODE_PROXY_MAX_PORT = 65535;
export const MAX_PROXY_BODY_BYTES = 16 * 1024 * 1024;
export const MAX_PROXY_RESPONSE_BYTES = 16 * 1024 * 1024;
export const MAX_PROXY_ERROR_BODY_BYTES = 256 * 1024;
export const MAX_SSE_ESTIMATE_BYTES = 256 * 1024;
export const MAX_SSE_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_SSE_TOTAL_DURATION_MS = 10 * 60 * 1000;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 300_000;

export const MUSE_CODE_SETTING_KEYS = {
  proxyEnabled: 'muse_code_proxy_enabled',
  proxyPort: 'muse_code_proxy_port',
  proxyAuthEnabled: 'muse_code_proxy_auth_enabled',
  forceModel: 'muse_code_force_model',
  activeProviderId: 'muse_code_active_provider_id',
  modelMetaCache: 'muse_code_model_meta_cache'
} as const;

export const MUSE_CODE_VAULT_KEYS = {
  keyPrefix: 'muse_code_key:',
  proxyToken: 'muse_code_proxy_token'
} as const;

const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'authorization',
  'content-length',
  'connection',
  'transfer-encoding',
  'accept-encoding',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'upgrade'
]);

export interface MuseCodeProxyServerOptions {
  onChange?: () => void;
  fetchImpl?: typeof fetch;
  upstreamTimeoutMs?: number;
  maxSseBytes?: number;
  maxSseDurationMs?: number;
  loadModelMeta?: () => MuseCodeModelMetaSnapshot | null | undefined;
  saveModelMeta?: (snapshot: MuseCodeModelMetaSnapshot) => void;
}

export interface MuseCodeVaultLike {
  get(ref: string): Promise<string | null> | string | null;
  set(ref: string, value: string): Promise<void> | void;
  delete(ref: string): Promise<void> | void;
}

export interface MuseCodeProviderInput {
  id?: string;
  name: string;
  preset?: MuseCodePresetKind;
  baseUrl: string;
  model?: string;
  authMode?: MuseCodeAuthMode;
  apiKey?: string;
  clearApiKey?: boolean;
  lastLatencyMs?: number | null;
  availableModels?: string[];
  modelMeta?: Record<string, MuseCodeModelMeta>;
}

export interface MuseCodeTestInput {
  providerId?: string;
  baseUrl?: string;
  apiKey?: string;
  authMode?: MuseCodeAuthMode;
  timeoutMs?: number;
}

export interface MuseCodeProxyConfigPatch {
  enabled?: boolean;
  port?: number;
  requireLocalAuth?: boolean;
  rotateToken?: boolean;
  forceProviderModel?: boolean;
}

export interface MuseCodeControllerOptions {
  db: SqliteDatabase;
  vault: AsyncVault | MuseCodeVaultLike;
  usage: UsageTracker;
  settingsPath?: string;
  onChange?: (status: MuseCodeStatus) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
  loadModelMeta?: () => MuseCodeModelMetaSnapshot | null | undefined;
  saveModelMeta?: (snapshot: MuseCodeModelMetaSnapshot) => void;
}

interface ProviderDbRow {
  id: string;
  name: string;
  preset: string;
  base_url: string;
  model: string;
  auth_mode: string;
  last_latency_ms: number | null;
  available_models: string;
  created_at: number;
  updated_at: number;
}

export function isAllowedLoopbackHost(
  hostHeader: string | undefined,
  expectedPort?: number
): boolean {
  if (!hostHeader || !hostHeader.trim()) {
    return false;
  }
  const raw = hostHeader.trim().toLowerCase();
  let hostOnly = '';
  let portStr = '';

  if (raw.startsWith('[')) {
    const closeIdx = raw.indexOf(']');
    if (closeIdx === -1) return false;
    hostOnly = raw.slice(1, closeIdx);
    const rest = raw.slice(closeIdx + 1);
    if (rest) {
      if (!/^:\d{1,5}$/.test(rest)) {
        return false;
      }
      portStr = rest.slice(1);
    }
    if (hostOnly !== '::1') {
      return false;
    }
  } else {
    const parts = raw.split(':');
    if (parts.length > 2) {
      return false;
    }
    hostOnly = parts[0];
    if (parts.length === 2) {
      if (!/^\d{1,5}$/.test(parts[1])) {
        return false;
      }
      portStr = parts[1];
    }
    if (hostOnly !== '127.0.0.1' && hostOnly !== 'localhost') {
      return false;
    }
  }

  if (portStr) {
    const parsedPort = Number(portStr);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      return false;
    }
    if (expectedPort !== undefined && expectedPort > 0 && parsedPort !== expectedPort) {
      return false;
    }
  } else if (expectedPort !== undefined && expectedPort > 0) {
    return false;
  }

  return true;
}

function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !expectedToken) {
    return false;
  }
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return false;
  }
  const candidate = authHeader.slice(7).trim();
  if (!candidate) {
    return false;
  }
  const a = createHash('sha256').update(candidate, 'utf8').digest();
  const b = createHash('sha256').update(expectedToken, 'utf8').digest();
  return timingSafeEqual(a, b);
}

export function resolveUpstreamUrl(baseUrl: string, reqPath: string): string | null {
  const cleanBase = normalizeBaseUrl(baseUrl);
  if (!cleanBase) {
    return null;
  }
  let base: URL;
  try {
    base = new URL(cleanBase);
  } catch {
    return null;
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    return null;
  }
  if (!reqPath || !reqPath.startsWith('/') || reqPath.includes('\\')) {
    return null;
  }

  const qIdx = reqPath.indexOf('?');
  const rawPath = qIdx === -1 ? reqPath : reqPath.slice(0, qIdx);
  const rawQuery = qIdx === -1 ? '' : reqPath.slice(qIdx);

  if (rawPath.includes('\\') || rawPath.split('/').some((seg) => seg === '..')) {
    return null;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (
    decodedPath.includes('\\') ||
    decodedPath.includes('\0') ||
    decodedPath.split('/').some((seg) => seg === '..')
  ) {
    return null;
  }

  let subPath: string;
  if (rawPath.startsWith('/v1/')) {
    subPath = rawPath.slice(4);
  } else if (rawPath === '/v1') {
    subPath = '';
  } else {
    subPath = rawPath.slice(1);
  }

  const basePath = base.pathname.replace(/\/+$/, '') || '/';
  const baseWithSlash = basePath === '/' ? `${base.origin}/` : `${base.origin}${basePath}/`;

  let resolved: URL;
  try {
    if (!subPath) {
      resolved = new URL(`${basePath}${rawQuery}`, base.origin);
    } else {
      if (subPath.startsWith('/')) {
        return null;
      }
      resolved = new URL(`${subPath}${rawQuery}`, baseWithSlash);
    }
  } catch {
    return null;
  }

  if (resolved.origin !== base.origin) {
    return null;
  }
  if (basePath === '/') {
    if (!resolved.pathname.startsWith('/')) {
      return null;
    }
  } else if (resolved.pathname !== basePath && !resolved.pathname.startsWith(`${basePath}/`)) {
    return null;
  }

  return resolved.toString();
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (part && typeof part === 'object' && !Array.isArray(part)) {
        const text = (part as { text?: unknown }).text;
        if (typeof text === 'string') {
          parts.push(text);
        }
      }
    }
    return parts.join('\n');
  }
  return '';
}

function extractEstimatedInputText(json: Record<string, unknown>): string {
  const chunks: string[] = [];
  if (Array.isArray(json.messages)) {
    for (const msg of json.messages) {
      if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
        const text = extractTextFromContent((msg as { content?: unknown }).content);
        if (text) {
          chunks.push(text);
        }
      }
    }
  } else if (typeof json.input === 'string') {
    chunks.push(json.input);
  } else if (Array.isArray(json.input)) {
    for (const item of json.input) {
      if (typeof item === 'string') {
        chunks.push(item);
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const text = extractTextFromContent((item as { content?: unknown }).content);
        if (text) {
          chunks.push(text);
        }
      }
    }
  } else if (typeof json.prompt === 'string') {
    chunks.push(json.prompt);
  }
  return chunks.join('\n');
}

function extractUsageObject(
  usageObj: unknown
): { inputTokens: number; outputTokens: number; totalTokens: number } | null {
  if (!usageObj || typeof usageObj !== 'object' || Array.isArray(usageObj)) {
    return null;
  }
  const u = usageObj as Record<string, unknown>;
  const rawIn = u.prompt_tokens ?? u.input_tokens;
  const rawOut = u.completion_tokens ?? u.output_tokens;
  const rawTot = u.total_tokens;
  const inputTokens = typeof rawIn === 'number' && Number.isFinite(rawIn) && rawIn > 0 ? Math.trunc(rawIn) : 0;
  const outputTokens = typeof rawOut === 'number' && Number.isFinite(rawOut) && rawOut > 0 ? Math.trunc(rawOut) : 0;
  const totalCandidate =
    typeof rawTot === 'number' && Number.isFinite(rawTot) && rawTot > 0
      ? Math.trunc(rawTot)
      : inputTokens + outputTokens;
  const totalTokens = Math.max(totalCandidate, inputTokens + outputTokens);
  if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0) {
    return null;
  }
  return { inputTokens, outputTokens, totalTokens };
}

function extractChoiceContent(val: Record<string, unknown>, isDelta: boolean): string {
  const choices = val.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0];
    if (first && typeof first === 'object' && !Array.isArray(first)) {
      const fObj = first as Record<string, unknown>;
      if (isDelta) {
        const delta = fObj.delta;
        if (delta && typeof delta === 'object' && !Array.isArray(delta)) {
          const c = (delta as { content?: unknown }).content;
          if (typeof c === 'string') return c;
        }
      } else {
        const msg = fObj.message;
        if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
          const c = (msg as { content?: unknown }).content;
          if (typeof c === 'string') return c;
        }
        if (typeof fObj.text === 'string') {
          return fObj.text;
        }
      }
    }
  }
  if (!isDelta && typeof val.output_text === 'string') {
    return val.output_text;
  }
  return '';
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': String(Buffer.byteLength(body, 'utf8')),
    Connection: 'close'
  });
  res.end(body);
}

function sendJsonError(res: http.ServerResponse, status: number, message: string): void {
  sendJson(res, status, {
    error: {
      message,
      type: 'rj_musmul_proxy_error'
    }
  });
}

function validateProxyPort(port: number): number {
  if (
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    (port !== 0 && (port < MUSE_CODE_PROXY_MIN_PORT || port > MUSE_CODE_PROXY_MAX_PORT))
  ) {
    throw new Error(
      `Proxy port must be 0 or an integer between ${MUSE_CODE_PROXY_MIN_PORT} and ${MUSE_CODE_PROXY_MAX_PORT}.`
    );
  }
  return port;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body exceeds the 16 MiB limit.');
    this.name = 'PayloadTooLargeError';
  }
}

class ClientDisconnectError extends Error {
  constructor() {
    super('Client disconnected.');
    this.name = 'ClientDisconnectError';
  }
}

function isClientDisconnect(
  res: http.ServerResponse,
  ac: AbortController,
  err?: unknown
): boolean {
  if (ac.signal.reason instanceof ClientDisconnectError || err instanceof ClientDisconnectError) {
    return true;
  }
  const reason = ac.signal.reason;
  if (
    reason instanceof Error &&
    (reason.message.startsWith('Upstream timed out') ||
      reason.message.startsWith('Upstream SSE stream exceeded'))
  ) {
    return false;
  }
  return res.destroyed || (res.closed && !res.writableEnded);
}

function waitForDrain(res: http.ServerResponse, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || res.destroyed || res.writableEnded) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    const cleanup = (): void => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onDrain = (): void => {
      cleanup();
      resolve(!signal.aborted && !res.destroyed && !res.writableEnded);
    };
    const onClose = (): void => {
      cleanup();
      resolve(false);
    };
    const onError = (): void => {
      cleanup();
      resolve(false);
    };
    const onAbort = (): void => {
      cleanup();
      resolve(false);
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

// ------------------------------------------------------------------ 3-Layer Payload Sanitizer

const L1_OPTIONAL_PARAMS = [
  'temperature',
  'top_p',
  'stop',
  'seed',
  'presence_penalty',
  'frequency_penalty',
  'reasoning',
  'reasoning_effort',
  'verbosity'
] as const;

const REACTIVE_DETECTABLE_PARAMS = [
  'stream_options',
  'temperature',
  'top_p',
  'max_tokens',
  'max_completion_tokens',
  'seed',
  'stop',
  'presence_penalty',
  'frequency_penalty',
  'reasoning_effort',
  'reasoning',
  'verbosity'
] as const;

const OPENAI_REASONING_RE = /^(?:o1|o3|o4|gpt-5|gpt-6)(?:$|[.\-_:])/;

export interface SanitizeChatPayloadContext {
  providerId?: string;
  preset?: MuseCodePresetKind | string;
  baseUrl?: string;
  model?: string;
  supportedParameters?: readonly string[] | null;
  learnedUnsupported?: ReadonlySet<string> | readonly string[] | null;
  forceProviderModel?: boolean;
  providerModel?: string;
}

export interface SanitizeChatPayloadResult {
  payload: Record<string, unknown>;
  resolvedModel: string;
  stripped: string[];
  remapped: Array<{ from: string; to: string }>;
  changed: boolean;
}

export function sanitizeChatPayload(
  payload: Record<string, unknown>,
  ctx: SanitizeChatPayloadContext = {}
): SanitizeChatPayloadResult {
  const out: Record<string, unknown> = { ...payload };
  const stripped: string[] = [];
  const remapped: Array<{ from: string; to: string }> = [];
  let changed = false;

  const stripKey = (key: string): void => {
    if (Object.prototype.hasOwnProperty.call(out, key) && out[key] !== undefined) {
      delete out[key];
      stripped.push(key);
      changed = true;
    }
  };

  const remapKey = (from: string, to: string): void => {
    if (!Object.prototype.hasOwnProperty.call(out, from) || out[from] === undefined) {
      return;
    }
    if (out[to] === undefined) {
      out[to] = out[from];
      remapped.push({ from, to });
    } else {
      stripped.push(from);
    }
    delete out[from];
    changed = true;
  };

  // Model resolution & optional forceProviderModel rewrite.
  const providerModel = String(ctx.providerModel ?? '').trim();
  const reqModel = typeof out.model === 'string' ? out.model.trim() : '';
  let resolvedModel = '';
  if (ctx.forceProviderModel === true && providerModel) {
    if (out.model !== providerModel) {
      out.model = providerModel;
      changed = true;
    }
    resolvedModel = providerModel;
  } else if (reqModel) {
    resolvedModel = reqModel;
  } else if (providerModel) {
    out.model = providerModel;
    changed = true;
    resolvedModel = providerModel;
  } else {
    resolvedModel = String(ctx.model ?? '').trim();
  }

  const effectiveModel = (resolvedModel || String(ctx.model ?? '').trim()).toLowerCase();

  // Layer 1: Metadata-driven sanitization via cached supported_parameters.
  const hasL1 = Array.isArray(ctx.supportedParameters) && ctx.supportedParameters.length > 0;
  let supportsMaxTokens = false;
  let supportsMaxCompletion = false;
  let supportsTemperature = false;
  if (hasL1) {
    const supported = new Set(
      ctx.supportedParameters!
        .map((p) => String(p).trim().toLowerCase())
        .filter(Boolean)
    );
    supportsMaxTokens = supported.has('max_tokens');
    supportsMaxCompletion = supported.has('max_completion_tokens');
    supportsTemperature = supported.has('temperature');

    for (const param of L1_OPTIONAL_PARAMS) {
      if (!supported.has(param)) {
        stripKey(param);
      }
    }

    if (out.max_tokens !== undefined && !supportsMaxTokens && supportsMaxCompletion) {
      remapKey('max_tokens', 'max_completion_tokens');
    } else if (out.max_completion_tokens !== undefined && !supportsMaxCompletion && supportsMaxTokens) {
      remapKey('max_completion_tokens', 'max_tokens');
    }
  }

  // Layer 2: Provider and model-family heuristics.
  let host = '';
  if (ctx.baseUrl) {
    try {
      host = new URL(normalizeBaseUrl(ctx.baseUrl)).hostname.toLowerCase();
    } catch {
      host = ctx.baseUrl.toLowerCase();
    }
  }
  const preset = String(ctx.preset ?? '').toLowerCase();
  const isOpenRouter =
    preset === 'openrouter' || host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  const isGemini =
    preset === 'gemini' ||
    host === 'generativelanguage.googleapis.com' ||
    host.endsWith('.googleapis.com');

  const slashIdx = effectiveModel.lastIndexOf('/');
  const baseModel = slashIdx >= 0 ? effectiveModel.slice(slashIdx + 1) : effectiveModel;
  const isOpenAiReasoning = OPENAI_REASONING_RE.test(baseModel);
  const isAnthropic = effectiveModel.includes('claude');

  if (isOpenAiReasoning) {
    if (!hasL1 || !supportsMaxTokens || supportsMaxCompletion) {
      remapKey('max_tokens', 'max_completion_tokens');
    }
    if (!hasL1 || !supportsTemperature) {
      stripKey('temperature');
    }
    stripKey('top_p');
    stripKey('presence_penalty');
    stripKey('frequency_penalty');
    stripKey('stop');
  }

  if (isGemini) {
    if (!hasL1 || !supportsMaxCompletion || supportsMaxTokens) {
      remapKey('max_completion_tokens', 'max_tokens');
    }
    stripKey('presence_penalty');
    stripKey('frequency_penalty');
    stripKey('provider');
    stripKey('transforms');
    stripKey('route');
    stripKey('models');
  }

  if (isAnthropic) {
    stripKey('seed');
    stripKey('presence_penalty');
    stripKey('frequency_penalty');
    if (out.temperature !== undefined && out.top_p !== undefined) {
      stripKey('top_p');
    }
  }

  if (!isOpenRouter) {
    stripKey('transforms');
    stripKey('route');
    if (out.provider !== null && typeof out.provider === 'object') {
      stripKey('provider');
    }
  }

  // Layer 3 learned unsupported parameters from previous 400/422 responses.
  if (ctx.learnedUnsupported) {
    const learnedSet = new Set<string>();
    for (const p of ctx.learnedUnsupported) {
      const clean = String(p).trim().toLowerCase();
      if (clean) learnedSet.add(clean);
    }
    for (const key of learnedSet) {
      if (key === 'max_tokens') {
        if (out.max_tokens !== undefined) {
          if (!learnedSet.has('max_completion_tokens')) {
            remapKey('max_tokens', 'max_completion_tokens');
          } else {
            stripKey('max_tokens');
          }
        }
      } else if (key === 'max_completion_tokens') {
        if (out.max_completion_tokens !== undefined) {
          if (!learnedSet.has('max_tokens')) {
            remapKey('max_completion_tokens', 'max_tokens');
          } else {
            stripKey('max_completion_tokens');
          }
        }
      } else {
        stripKey(key);
      }
    }
  }

  return {
    payload: out,
    resolvedModel,
    stripped,
    remapped,
    changed
  };
}

const VALUE_RANGE_OR_MODEL_ERROR_RE =
  /\b(?:must|should)\s+be\s+(?:between|at\s+least|at\s+most|greater\s+than|less\s+than|>=|<=|>|<|in\s+the\s+range|in\s*[\[\(]|a\s+valid\s+(?:number|integer|float|positive)|positive|non-negative)\b|\bout\s+of\s+range\b|\b(?:exceeds?|greater\s+than|less\s+than|above|below)\s+(?:the\s+)?(?:max(?:imum)?|min(?:imum)?|limit|allowed|supported)\b|\btoo\s+(?:large|small|high|low|long|many)\b|\b(?:value\s+error|invalid\s+value\s+for|expected\s+(?:a|an)\s+(?:number|integer|float|string|boolean|array|object)|minimum\s+(?:value|is)|maximum\s+(?:value|is)|range\s*[:\[])\b|\b(?:model\s+(?:not\s+found|does\s+not\s+exist|is\s+not\s+available|unavailable)|unknown\s+model|no\s+such\s+model|invalid\s+model|model_not_found)\b|\b(?:context\s+(?:length|window)|maximum\s+context|quota|rate\s+limit|insufficient\s+(?:balance|credits|quota))\b/i;

const EXPLICIT_UNSUPPORTED_CODE_RE =
  /^(?:unsupported_parameter|unknown_parameter|extra_forbidden|unrecognized_parameter|disallowed_parameter)$/i;

const NON_UNSUPPORTED_CODE_RE =
  /^(?:model_not_found|invalid_model|context_length_exceeded|rate_limit_exceeded|insufficient_quota|value_error|greater_than_equal|less_than_equal|greater_than|less_than|int_parsing|float_parsing|string_type|bool_type|missing)$/i;

const EXPLICIT_UNSUPPORTED_TEXT_RE =
  /\b(?:unsupported\s+(?:param(?:eter)?|field|argument|option)|unknown\s+(?:param(?:eter)?|field|argument|option)|unexpected\s+(?:keyword|param(?:eter)?|field|argument)|unrecognized\s+(?:request\s+argument|param(?:eter)?|field|option)|extra\s+(?:inputs?|fields?)\s+(?:are\s+)?not\s+permitted|not\s+supported|not\s+allowed|not\s+permitted|disallowed|forbidden\s+(?:param(?:eter)?|field)|does\s+not\s+support\s+(?:the\s+)?(?:param(?:eter)?|field|argument)|does\s+not\s+accept|cannot\s+be\s+used|instead\s+of|replaced\s+by|deprecated)\b/i;

function isParamRejectionMessage(message: string, code: string): boolean {
  const cleanCode = code.trim().toLowerCase();
  if (cleanCode && NON_UNSUPPORTED_CODE_RE.test(cleanCode)) {
    return false;
  }
  if (cleanCode && EXPLICIT_UNSUPPORTED_CODE_RE.test(cleanCode)) {
    return true;
  }
  const cleanMsg = message.trim();
  if (!cleanMsg) {
    return Boolean(cleanCode && EXPLICIT_UNSUPPORTED_CODE_RE.test(cleanCode));
  }
  if (VALUE_RANGE_OR_MODEL_ERROR_RE.test(cleanMsg)) {
    return false;
  }
  return EXPLICIT_UNSUPPORTED_TEXT_RE.test(cleanMsg);
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesParamRejectionInText(text: string, param: string): boolean {
  if (VALUE_RANGE_OR_MODEL_ERROR_RE.test(text)) {
    return false;
  }
  const p = escapeRegexLiteral(param);
  // Require strict non-identifier / non-hyphen / non-slash boundaries so model names like `gpt-5-temperature` never match.
  const lead = '(?:^|[\\s\'"`(,:\\[{])';
  const trail = '(?:$|[\\s\'"`),:;.\\]}])';
  const beforeRe = new RegExp(
    `(?:unsupported|unknown|unexpected|unrecognized|disallowed|forbidden|extra|invalid)\\s+(?:parameter|param|field|argument|key|property|option|input)?[^.\\n]{0,48}${lead}${p}${trail}`,
    'i'
  );
  const afterRe = new RegExp(
    `${lead}${p}${trail}[^.\\n]{0,48}(?:unsupported|not\\s+supported|not\\s+allowed|not\\s+permitted|unknown|unexpected|unrecognized|forbidden|disallowed|does\\s+not\\s+accept|cannot\\s+be\\s+used|deprecated)`,
    'i'
  );
  const insteadRe = new RegExp(
    `(?:instead\\s+of|replaced\\s+by)\\s+[^.\\n]{0,24}${lead}${p}${trail}|${lead}${p}${trail}[^.\\n]{0,36}(?:use\\s+['"\`]?[a-z0-9_]+['"\`]?\\s+instead)`,
    'i'
  );
  return beforeRe.test(text) || afterRe.test(text) || insteadRe.test(text);
}

export function detectRejectedParams(
  errorText: string,
  sentPayload: Record<string, unknown>
): string[] {
  const found = new Set<string>();
  const detectableSet = new Set<string>(REACTIVE_DETECTABLE_PARAMS);
  let textToScan = errorText;
  let parsedStructured = false;

  // 1. Check structured JSON error fields (e.g., error.param, detail[].loc).
  try {
    const parsed = JSON.parse(errorText) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      parsedStructured = true;
      const obj = parsed as Record<string, unknown>;
      const errObj =
        obj.error && typeof obj.error === 'object' && !Array.isArray(obj.error)
          ? (obj.error as Record<string, unknown>)
          : null;
      const messageParts: string[] = [];
      if (errObj) {
        const errMsg = typeof errObj.message === 'string' ? errObj.message : '';
        const errCode =
          typeof errObj.code === 'string'
            ? errObj.code
            : typeof errObj.type === 'string'
              ? errObj.type
              : '';
        if (errMsg) messageParts.push(errMsg);
        if (typeof errObj.param === 'string') {
          const p = errObj.param.trim().toLowerCase();
          if (detectableSet.has(p) && sentPayload[p] !== undefined && isParamRejectionMessage(errMsg, errCode)) {
            found.add(p);
          }
        }
        if (errMsg && isParamRejectionMessage(errMsg, errCode)) {
          for (const param of REACTIVE_DETECTABLE_PARAMS) {
            if (sentPayload[param] !== undefined && !found.has(param) && matchesParamRejectionInText(errMsg, param)) {
              found.add(param);
            }
          }
        }
      }
      if (Array.isArray(obj.detail)) {
        for (const item of obj.detail) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const rec = item as { loc?: unknown; msg?: unknown; type?: unknown };
            const msg = typeof rec.msg === 'string' ? rec.msg : '';
            const typeCode = typeof rec.type === 'string' ? rec.type : '';
            if (msg) messageParts.push(msg);
            if (!isParamRejectionMessage(msg, typeCode)) {
              continue;
            }
            if (Array.isArray(rec.loc)) {
              for (const seg of rec.loc) {
                if (typeof seg === 'string') {
                  const p = seg.trim().toLowerCase();
                  if (detectableSet.has(p) && sentPayload[p] !== undefined) {
                    found.add(p);
                  }
                }
              }
            }
          }
        }
      }
      if (messageParts.length > 0) {
        textToScan = messageParts.join('\n');
      } else if (typeof obj.message === 'string') {
        textToScan = obj.message;
      } else {
        textToScan = '';
      }
    }
  } catch {
    // Non-JSON error body: fall through to text inspection.
  }

  // 2. Inspect error message lines for explicit parameter-rejection phrases (skipping value-range and model errors).
  if (!parsedStructured || found.size === 0) {
    const segments = textToScan.split(/\r?\n/);
    for (const seg of segments) {
      const trimmed = seg.trim();
      if (!trimmed || VALUE_RANGE_OR_MODEL_ERROR_RE.test(trimmed)) {
        continue;
      }
      for (const param of REACTIVE_DETECTABLE_PARAMS) {
        if (sentPayload[param] === undefined || found.has(param)) {
          continue;
        }
        if (matchesParamRejectionInText(trimmed, param)) {
          found.add(param);
        }
      }
    }
  }

  return [...found];
}

async function readBoundedRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const clHeader = req.headers['content-length'];
  if (clHeader !== undefined) {
    const declared = Number(Array.isArray(clHeader) ? clHeader[0] : clHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      throw new PayloadTooLargeError();
    }
  }
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, total));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });

    req.on('aborted', () => {
      if (settled) return;
      settled = true;
      reject(new Error('Client request aborted.'));
    });
  });
}

async function readBoundedResponseBuffer(
  resp: Response,
  maxBytes: number,
  signal?: AbortSignal
): Promise<{ buffer: Buffer; truncated: boolean }> {
  if (!resp.body) {
    return { buffer: Buffer.alloc(0), truncated: false };
  }
  const reader = resp.body.getReader();
  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  if (signal?.aborted) {
    onAbort();
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors.
    }
    throw signal.reason instanceof Error ? signal.reason : new Error('Aborted');
  }
  signal?.addEventListener('abort', onAbort, { once: true });

  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw signal.reason instanceof Error ? signal.reason : new Error('Aborted');
      }
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw signal.reason instanceof Error ? signal.reason : new Error('Aborted');
      }
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(Buffer.from(value.buffer, value.byteOffset, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      total += value.byteLength;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors.
    }
  }

  return {
    buffer: chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, total),
    truncated
  };
}

// ------------------------------------------------------------------ MuseCodeProxyServer

export class MuseCodeProxyServer {
  private static readonly MAX_LEARNED_CACHE_KEYS = 500;
  private static readonly MAX_MODEL_META_CACHE_KEYS = MUSE_CODE_MAX_MODEL_META_KEYS;
  private server: http.Server | null = null;
  private readonly sockets = new Set<net.Socket>();
  private enabled = false;
  private running = false;
  private port = MUSE_CODE_PROXY_DEFAULT_PORT;
  private activeProvider: MuseCodeProviderSecret | null = null;
  private localBearerToken: string | null = null;
  private forceProviderModel = false;
  private requestsHandled = 0;
  private lastError: string | null = null;
  private readonly modelMetaCache = new Map<string, MuseCodeModelMeta>();
  private readonly learnedUnsupported = new Map<string, Set<string>>();
  private readonly fetchImpl: typeof fetch;
  private readonly upstreamTimeoutMs: number;
  private readonly maxSseBytes: number;
  private readonly maxSseDurationMs: number;
  private readonly onChange?: () => void;
  private readonly loadModelMetaFn?: () => MuseCodeModelMetaSnapshot | null | undefined;
  private readonly saveModelMetaFn?: (snapshot: MuseCodeModelMetaSnapshot) => void;

  constructor(
    private readonly usage: UsageTracker,
    opts: MuseCodeProxyServerOptions = {}
  ) {
    this.onChange = opts.onChange;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.upstreamTimeoutMs = opts.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
    this.maxSseBytes =
      typeof opts.maxSseBytes === 'number' && Number.isFinite(opts.maxSseBytes) && opts.maxSseBytes > 0
        ? Math.trunc(opts.maxSseBytes)
        : MAX_SSE_TOTAL_BYTES;
    this.maxSseDurationMs =
      typeof opts.maxSseDurationMs === 'number' &&
      Number.isFinite(opts.maxSseDurationMs) &&
      opts.maxSseDurationMs > 0
        ? Math.trunc(opts.maxSseDurationMs)
        : MAX_SSE_TOTAL_DURATION_MS;
    this.loadModelMetaFn = opts.loadModelMeta;
    this.saveModelMetaFn = opts.saveModelMeta;
    this.reloadModelMeta();
  }

  private cacheKey(providerId: string, model: string): string {
    return `${providerId}:${model.trim().toLowerCase()}`;
  }

  exportModelMeta(): MuseCodeModelMetaSnapshot {
    const out: MuseCodeModelMetaSnapshot = {};
    for (const [k, v] of this.modelMetaCache.entries()) {
      out[k] = {
        ...(v.supported_parameters ? { supported_parameters: [...v.supported_parameters] } : {}),
        ...(v.context_length !== undefined ? { context_length: v.context_length } : {}),
        ...(v.mode !== undefined ? { mode: v.mode } : {})
      };
    }
    return out;
  }

  reloadModelMeta(): void {
    if (!this.loadModelMetaFn) return;
    try {
      const raw = this.loadModelMetaFn();
      if (!raw) return;
      const sanitized = parseModelMetaCache(raw, MuseCodeProxyServer.MAX_MODEL_META_CACHE_KEYS);
      this.modelMetaCache.clear();
      for (const [k, v] of Object.entries(sanitized)) {
        this.modelMetaCache.set(k, v);
      }
    } catch {
      // Ignore corrupt persisted model metadata on boot.
    }
  }

  private persistModelMeta(): void {
    if (!this.saveModelMetaFn) return;
    try {
      this.saveModelMetaFn(this.exportModelMeta());
    } catch {
      // Keep proxy functional if persistence callback fails.
    }
  }

  setProviderModelMeta(
    providerId: string,
    modelMeta: Record<string, MuseCodeModelMeta> | undefined
  ): void {
    let mutated = false;
    const prefix = `${providerId}:`;
    for (const k of [...this.modelMetaCache.keys()]) {
      if (k.startsWith(prefix)) {
        this.modelMetaCache.delete(k);
        mutated = true;
      }
    }
    if (modelMeta) {
      for (const [model, meta] of Object.entries(modelMeta)) {
        const key = this.cacheKey(providerId, model);
        if (
          !this.modelMetaCache.has(key) &&
          this.modelMetaCache.size >= MuseCodeProxyServer.MAX_MODEL_META_CACHE_KEYS
        ) {
          const oldest = this.modelMetaCache.keys().next().value;
          if (oldest !== undefined) {
            this.modelMetaCache.delete(oldest);
          }
        }
        this.modelMetaCache.set(key, meta);
        mutated = true;
      }
    }
    if (mutated) {
      this.persistModelMeta();
    }
  }

  getModelMeta(providerId: string, model: string): MuseCodeModelMeta | undefined {
    if (!providerId || !model.trim()) return undefined;
    return this.modelMetaCache.get(this.cacheKey(providerId, model));
  }

  getLearnedUnsupported(providerId: string, model: string): ReadonlySet<string> | undefined {
    if (!providerId || !model.trim()) return undefined;
    return this.learnedUnsupported.get(this.cacheKey(providerId, model));
  }

  private recordLearnedUnsupported(
    providerId: string,
    model: string,
    params: readonly string[]
  ): void {
    if (!providerId || !model.trim() || params.length === 0) return;
    const key = this.cacheKey(providerId, model);
    let set = this.learnedUnsupported.get(key);
    if (!set) {
      if (this.learnedUnsupported.size >= MuseCodeProxyServer.MAX_LEARNED_CACHE_KEYS) {
        const oldest = this.learnedUnsupported.keys().next().value;
        if (oldest !== undefined) {
          this.learnedUnsupported.delete(oldest);
        }
      }
      set = new Set<string>();
      this.learnedUnsupported.set(key, set);
    }
    for (const p of params) {
      const clean = p.trim().toLowerCase();
      if (clean) set.add(clean);
    }
  }

  clearProviderCaches(providerId: string): void {
    const prefix = `${providerId}:`;
    let metaMutated = false;
    for (const k of [...this.modelMetaCache.keys()]) {
      if (k.startsWith(prefix)) {
        this.modelMetaCache.delete(k);
        metaMutated = true;
      }
    }
    for (const k of [...this.learnedUnsupported.keys()]) {
      if (k.startsWith(prefix)) {
        this.learnedUnsupported.delete(k);
      }
    }
    if (metaMutated) {
      this.persistModelMeta();
    }
  }

  setActiveProvider(provider: MuseCodeProviderSecret | null): void {
    this.activeProvider = provider ? { ...provider } : null;
    this.onChange?.();
  }

  setLocalBearerToken(token: string | null): void {
    const cleaned = token ? token.trim() : '';
    this.localBearerToken = cleaned.length > 0 ? cleaned : null;
    this.onChange?.();
  }

  setForceProviderModel(force: boolean): void {
    this.forceProviderModel = Boolean(force);
    this.onChange?.();
  }

  status(): MuseCodeProxyStatus {
    return {
      enabled: this.enabled,
      running: this.running,
      port: this.port,
      baseUrl: `http://127.0.0.1:${this.port}/v1`,
      requireLocalAuth: this.localBearerToken !== null,
      hasLocalToken: this.localBearerToken !== null,
      forceProviderModel: this.forceProviderModel,
      activeProviderId: this.activeProvider?.id ?? null,
      activeProviderName: this.activeProvider?.name ?? null,
      activeModel: this.activeProvider?.model.trim() || null,
      requestsHandled: this.requestsHandled,
      lastError: this.lastError
    };
  }

  async start(port?: number): Promise<number> {
    const targetPort = port !== undefined ? validateProxyPort(port) : this.port;
    if (this.server && this.running && targetPort !== 0 && this.port === targetPort) {
      this.enabled = true;
      return this.port;
    }

    if (this.server) {
      await this.stop();
    }

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    srv.on('connection', (socket: net.Socket) => {
      this.sockets.add(socket);
      socket.on('close', () => {
        this.sockets.delete(socket);
      });
    });

    this.server = srv;
    this.enabled = true;

    try {
      const actualPort = await new Promise<number>((resolve, reject) => {
        const onError = (err: Error) => {
          srv.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          srv.off('error', onError);
          const addr = srv.address();
          if (addr && typeof addr === 'object') {
            resolve(addr.port);
          } else {
            resolve(targetPort);
          }
        };
        srv.once('error', onError);
        srv.once('listening', onListening);
        srv.listen(targetPort, '127.0.0.1');
      });

      this.port = actualPort;
      this.running = true;
      this.lastError = null;
      this.onChange?.();
      return actualPort;
    } catch (err) {
      this.server = null;
      this.running = false;
      this.enabled = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `Failed to bind 127.0.0.1:${targetPort}: ${msg}`;
      this.destroySockets();
      try {
        srv.close();
      } catch {
        // Ignore close errors after failed bind.
      }
      this.onChange?.();
      throw err;
    }
  }

  async stop(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.enabled = false;
    this.running = false;
    this.destroySockets();

    if (!srv) {
      this.onChange?.();
      return;
    }

    await new Promise<void>((resolve) => {
      try {
        srv.close(() => resolve());
        if (typeof srv.closeAllConnections === 'function') {
          srv.closeAllConnections();
        }
      } catch {
        resolve();
      }
    });
    this.onChange?.();
  }

  private destroySockets(): void {
    for (const socket of this.sockets) {
      try {
        socket.destroy();
      } catch {
        // Ignore socket destroy errors during teardown.
      }
    }
    this.sockets.clear();
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      // 1. Reject cross-origin browser requests (no CORS headers ever).
      if (req.headers.origin !== undefined) {
        sendJsonError(res, 403, 'Forbidden: cross-origin requests are not allowed.');
        return;
      }

      // 2. Reject non-loopback Host headers (DNS rebinding guard).
      const hostHeader = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
      if (!isAllowedLoopbackHost(hostHeader, this.port)) {
        sendJsonError(res, 403, 'Forbidden: loopback host required.');
        return;
      }

      const method = (req.method || 'GET').toUpperCase();
      const reqPath = req.url || '/';
      const pathname = reqPath.split('?')[0];

      // 3. Health endpoints (bypass optional local auth).
      if (method === 'GET' && (pathname === '/health' || pathname === '/v1/health')) {
        sendJson(res, 200, { ok: true, service: 'rj-musmul-muse-code-proxy' });
        return;
      }

      // 4. Optional local bearer token check (R-04).
      const requiredToken = this.localBearerToken;
      if (requiredToken !== null) {
        const authHeader = Array.isArray(req.headers.authorization)
          ? req.headers.authorization[0]
          : req.headers.authorization;
        if (!verifyBearerToken(authHeader, requiredToken)) {
          sendJsonError(res, 401, 'Unauthorized: valid local proxy bearer token required.');
          return;
        }
      }

      // 5. Active provider check.
      const provider = this.activeProvider;
      if (!provider) {
        sendJsonError(
          res,
          503,
          'No active Muse Code provider selected. Enable a provider before sending requests.'
        );
        return;
      }
      if (provider.apiKeyResetRequired && provider.authMode !== 'none' && !provider.apiKey.trim()) {
        const msg =
          'Active provider API key was cleared because Base URL origin changed. Re-enter your API key before sending requests.';
        this.lastError = msg;
        this.onChange?.();
        sendJsonError(res, 503, msg);
        return;
      }
      if (provider.authMode !== 'none' && (!provider.apiKey?.trim() || provider.apiKeyResetRequired)) {
        const msg = 'API key is missing or must be re-entered for this provider.';
        this.lastError = msg;
        this.onChange?.();
        sendJsonError(res, 503, msg);
        return;
      }

      const targetUrl = resolveUpstreamUrl(provider.baseUrl, reqPath);
      if (!targetUrl) {
        sendJsonError(res, 400, 'Bad request: invalid request path or upstream URL.');
        return;
      }

      // 6. Read request body with 16 MiB cap.
      let originalBody: Buffer;
      try {
        originalBody = await readBoundedRequestBody(req, MAX_PROXY_BODY_BYTES);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJsonError(res, 413, err.message);
          return;
        }
        sendJsonError(res, 400, 'Failed to read request body.');
        return;
      }

      const isChatOrComp =
        method === 'POST' &&
        (pathname.includes('/chat/completions') ||
          pathname.includes('/responses') ||
          pathname.includes('/completions'));

      let requestedModel = provider.model.trim();
      let isStream = false;
      let workingPayload: Record<string, unknown> | null = null;
      let bodyToSend = originalBody;
      let estInputText = '';

      if (isChatOrComp && originalBody.length > 0) {
        try {
          const parsed = JSON.parse(originalBody.toString('utf8')) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const json = parsed as Record<string, unknown>;
            const initialModel =
              this.forceProviderModel && provider.model.trim()
                ? provider.model.trim()
                : typeof json.model === 'string' && json.model.trim()
                  ? json.model.trim()
                  : provider.model.trim();
            const cachedMeta = this.getModelMeta(provider.id, initialModel);
            const learned = this.getLearnedUnsupported(provider.id, initialModel);

            const sanitized = sanitizeChatPayload(json, {
              providerId: provider.id,
              preset: provider.preset,
              baseUrl: provider.baseUrl,
              model: initialModel,
              supportedParameters: cachedMeta?.supported_parameters,
              learnedUnsupported: learned,
              forceProviderModel: this.forceProviderModel,
              providerModel: provider.model
            });

            workingPayload = sanitized.payload;
            requestedModel = sanitized.resolvedModel || initialModel;
            isStream = workingPayload.stream === true;
            estInputText = extractEstimatedInputText(workingPayload);

            let bodyModified = sanitized.changed;
            if (
              isStream &&
              pathname.includes('/chat/completions') &&
              workingPayload.stream_options === undefined &&
              !learned?.has('stream_options')
            ) {
              workingPayload.stream_options = { include_usage: true };
              bodyModified = true;
            }
            if (bodyModified) {
              bodyToSend = Buffer.from(JSON.stringify(workingPayload), 'utf8');
            }
          }
        } catch {
          // Forward non-JSON payloads verbatim.
        }
      }

      // 7. Build sanitized upstream headers (never forward local bearer token).
      const buildHeaders = (): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const [rawKey, rawVal] of Object.entries(req.headers)) {
          const key = rawKey.toLowerCase();
          if (HOP_BY_HOP_HEADERS.has(key) || rawVal === undefined) {
            continue;
          }
          out[key] = Array.isArray(rawVal) ? rawVal.join(', ') : rawVal;
        }
        out['accept-encoding'] = 'identity';
        if (provider.authMode !== 'none') {
          const upstreamKey = provider.apiKey.trim();
          out.authorization = `Bearer ${upstreamKey}`;
        }
        return out;
      };

      const ac = new AbortController();
      let upstreamTimer: ReturnType<typeof setTimeout> | null = null;
      const clearUpstreamTimer = (): void => {
        if (upstreamTimer !== null) {
          clearTimeout(upstreamTimer);
          upstreamTimer = null;
        }
      };
      const armUpstreamTimer = (): void => {
        clearUpstreamTimer();
        upstreamTimer = setTimeout(() => {
          ac.abort(new Error(`Upstream timed out after ${this.upstreamTimeoutMs}ms.`));
        }, this.upstreamTimeoutMs);
        upstreamTimer.unref?.();
      };
      const onClientClose = (): void => {
        if (!res.writableEnded) {
          ac.abort(new ClientDisconnectError());
        }
      };
      res.once('close', onClientClose);
      if (res.destroyed || (res.closed && !res.writableEnded)) {
        ac.abort(new ClientDisconnectError());
      }

      try {
        const sendUpstream = async (bodyBuf: Buffer): Promise<Response> => {
          armUpstreamTimer();
          const init: RequestInit = {
            method,
            headers: buildHeaders(),
            signal: ac.signal,
            redirect: 'error'
          };
          if (method !== 'GET' && method !== 'HEAD' && bodyBuf.length > 0) {
            init.body = new Uint8Array(bodyBuf);
          }
          return await this.fetchImpl(targetUrl, init);
        };

        // 8. Dispatch upstream with Layer 3 reactive 400/422 auto-sanitize retry (max 2 retries).
        const MAX_SANITIZE_RETRIES = 2;
        let currentPayload = workingPayload;
        let currentBody = bodyToSend;
        let upstreamResp!: Response;

        for (let attempt = 0; ; attempt += 1) {
          try {
            upstreamResp = await sendUpstream(currentBody);
          } catch (err) {
            if (isClientDisconnect(res, ac, err)) {
              return;
            }
            const msg = err instanceof Error ? err.message : String(err);
            this.lastError =
              attempt === 0 ? `Upstream request failed: ${msg}` : `Upstream retry failed: ${msg}`;
            this.onChange?.();
            sendJsonError(res, 502, this.lastError);
            return;
          }

          if (
            !isChatOrComp ||
            currentPayload === null ||
            attempt >= MAX_SANITIZE_RETRIES ||
            (upstreamResp.status !== 400 && upstreamResp.status !== 422)
          ) {
            break;
          }

          let errBuf: Buffer;
          try {
            armUpstreamTimer();
            const readRes = await readBoundedResponseBuffer(
              upstreamResp,
              MAX_PROXY_ERROR_BODY_BYTES,
              ac.signal
            );
            errBuf = readRes.buffer;
          } catch (err) {
            if (isClientDisconnect(res, ac, err)) {
              return;
            }
            const msg = err instanceof Error ? err.message : String(err);
            this.lastError = `Failed to read upstream error response: ${msg}`;
            this.onChange?.();
            sendJsonError(res, 502, this.lastError);
            return;
          }

          const errText = errBuf.toString('utf8');
          const rejected = detectRejectedParams(errText, currentPayload);
          if (rejected.length === 0) {
            const ctErr = upstreamResp.headers.get('content-type') || 'application/json';
            if (!res.destroyed && !res.writableEnded) {
              res.writeHead(upstreamResp.status, {
                'Content-Type': ctErr,
                'Content-Length': String(errBuf.length),
                Connection: 'close'
              });
              res.end(errBuf);
            }
            return;
          }

          this.recordLearnedUnsupported(provider.id, requestedModel, rejected);
          const resanitized = sanitizeChatPayload(currentPayload, {
            providerId: provider.id,
            preset: provider.preset,
            baseUrl: provider.baseUrl,
            model: requestedModel,
            supportedParameters: this.getModelMeta(provider.id, requestedModel)?.supported_parameters,
            learnedUnsupported: this.getLearnedUnsupported(provider.id, requestedModel),
            forceProviderModel: this.forceProviderModel,
            providerModel: provider.model
          });

          if (!resanitized.changed) {
            const ctErr = upstreamResp.headers.get('content-type') || 'application/json';
            if (!res.destroyed && !res.writableEnded) {
              res.writeHead(upstreamResp.status, {
                'Content-Type': ctErr,
                'Content-Length': String(errBuf.length),
                Connection: 'close'
              });
              res.end(errBuf);
            }
            return;
          }

          if (ac.signal.aborted) {
            return;
          }

          currentPayload = resanitized.payload;
          currentBody = Buffer.from(JSON.stringify(currentPayload), 'utf8');
        }

        const statusCode = upstreamResp.status;
        const contentType =
          upstreamResp.headers.get('content-type') ||
          (isStream ? 'text/event-stream' : 'application/json');
        const isSse = contentType.toLowerCase().includes('event-stream');

        if (isSse) {
          await this.forwardSseResponse(
            res,
            upstreamResp,
            statusCode,
            contentType,
            provider,
            requestedModel,
            estInputText,
            isChatOrComp,
            ac,
            armUpstreamTimer
          );
        } else {
          await this.forwardBufferedResponse(
            res,
            upstreamResp,
            statusCode,
            contentType,
            provider,
            requestedModel,
            estInputText,
            isChatOrComp,
            ac,
            armUpstreamTimer
          );
        }
      } finally {
        clearUpstreamTimer();
        res.off('close', onClientClose);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `Proxy internal error: ${msg}`;
      if (!res.headersSent) {
        sendJsonError(res, 500, this.lastError);
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  }

  private async forwardSseResponse(
    res: http.ServerResponse,
    upstreamResp: Response,
    statusCode: number,
    contentType: string,
    provider: MuseCodeProviderSecret,
    requestedModel: string,
    estInputText: string,
    isChatOrComp: boolean,
    ac: AbortController,
    armUpstreamTimer: () => void
  ): Promise<void> {
    if (ac.signal.aborted || res.destroyed || (res.closed && !res.writableEnded)) {
      await upstreamResp.body?.cancel().catch(() => undefined);
      return;
    }

    res.writeHead(statusCode, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      Connection: 'close'
    });
    res.flushHeaders?.();

    let exactIn = 0;
    let exactOut = 0;
    let exactTot = 0;
    let sawExact = false;
    let outText = '';
    let resolvedModel = requestedModel;
    let lineBuf = '';
    let lineBufOverflowed = false;
    const decoder = new TextDecoder('utf-8');

    const processLine = (rawLine: string): void => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      try {
        const parsed = JSON.parse(payload) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        const val = parsed as Record<string, unknown>;
        if (typeof val.model === 'string' && val.model.trim()) {
          resolvedModel = val.model.trim();
        }
        const usage = extractUsageObject(val.usage);
        if (usage) {
          exactIn = usage.inputTokens;
          exactOut = usage.outputTokens;
          exactTot = usage.totalTokens;
          sawExact = true;
        }
        const delta = extractChoiceContent(val, true);
        if (delta && outText.length < MAX_SSE_ESTIMATE_BYTES) {
          const remaining = MAX_SSE_ESTIMATE_BYTES - outText.length;
          outText += delta.length <= remaining ? delta : delta.slice(0, remaining);
        }
      } catch {
        // Ignore partial or non-JSON SSE data lines.
      }
    };

    const feedText = (text: string): void => {
      if (!text) return;
      let start = 0;
      for (;;) {
        const nl = text.indexOf('\n', start);
        if (nl === -1) {
          const tail = text.slice(start);
          if (!lineBufOverflowed) {
            if (lineBuf.length + tail.length <= MAX_SSE_ESTIMATE_BYTES) {
              lineBuf += tail;
            } else {
              lineBuf = '';
              lineBufOverflowed = true;
            }
          }
          break;
        }
        const seg = text.slice(start, nl);
        if (!lineBufOverflowed) {
          processLine(lineBuf + seg);
        }
        lineBuf = '';
        lineBufOverflowed = false;
        start = nl + 1;
      }
    };

    const bodyStream = upstreamResp.body;
    if (bodyStream) {
      const reader = bodyStream.getReader();
      const cancelReader = (): void => {
        void reader.cancel().catch(() => undefined);
      };
      const onSseAbort = (): void => {
        cancelReader();
      };
      const onSseResClose = (): void => {
        if (!res.writableEnded) {
          ac.abort(new ClientDisconnectError());
          cancelReader();
        }
      };

      ac.signal.addEventListener('abort', onSseAbort, { once: true });
      res.once('close', onSseResClose);

      const sseStartedAt = Date.now();
      let totalForwardedBytes = 0;
      const maxSseTimer = setTimeout(() => {
        if (!ac.signal.aborted) {
          ac.abort(
            new Error(
              `Upstream SSE stream exceeded maximum duration of ${this.maxSseDurationMs}ms.`
            )
          );
        }
      }, this.maxSseDurationMs);
      maxSseTimer.unref?.();

      try {
        if (ac.signal.aborted || res.destroyed || (res.closed && !res.writableEnded)) {
          if (!ac.signal.aborted) {
            ac.abort(new ClientDisconnectError());
          }
          cancelReader();
          throw ac.signal.reason instanceof Error
            ? ac.signal.reason
            : new Error('Upstream stream aborted.');
        }

        armUpstreamTimer();
        for (;;) {
          const { done, value } = await reader.read();
          if (ac.signal.aborted || res.destroyed || (res.closed && !res.writableEnded)) {
            if (!ac.signal.aborted) {
              ac.abort(new ClientDisconnectError());
            }
            cancelReader();
            throw ac.signal.reason instanceof Error
              ? ac.signal.reason
              : new Error('Upstream stream aborted.');
          }
          if (done) break;
          armUpstreamTimer();
          if (!value || value.byteLength === 0) continue;
          totalForwardedBytes += value.byteLength;
          if (totalForwardedBytes > this.maxSseBytes) {
            const capErr = new Error(
              `Upstream SSE stream exceeded maximum size of ${this.maxSseBytes} bytes.`
            );
            ac.abort(capErr);
            cancelReader();
            throw capErr;
          }
          if (Date.now() - sseStartedAt > this.maxSseDurationMs) {
            const durErr = new Error(
              `Upstream SSE stream exceeded maximum duration of ${this.maxSseDurationMs}ms.`
            );
            ac.abort(durErr);
            cancelReader();
            throw durErr;
          }
          if (!res.destroyed && !res.writableEnded) {
            const canContinue = res.write(
              Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            );
            if (!canContinue) {
              const drained = await waitForDrain(res, ac.signal);
              if (!drained) {
                if (!ac.signal.aborted && (res.destroyed || (res.closed && !res.writableEnded))) {
                  ac.abort(new ClientDisconnectError());
                }
                cancelReader();
                throw ac.signal.reason instanceof Error
                  ? ac.signal.reason
                  : new Error('SSE stream drain aborted.');
              }
            }
          }
          feedText(decoder.decode(value, { stream: true }));
        }
        feedText(decoder.decode());
        if (!lineBufOverflowed && lineBuf.trim()) {
          processLine(lineBuf);
        }
      } catch (err) {
        if (!isClientDisconnect(res, ac, err)) {
          const msg = err instanceof Error ? err.message : String(err);
          this.lastError = `Upstream stream interrupted: ${msg}`;
          this.onChange?.();
        }
        if (!res.destroyed) {
          res.destroy();
        }
        return;
      } finally {
        clearTimeout(maxSseTimer);
        ac.signal.removeEventListener('abort', onSseAbort);
        res.off('close', onSseResClose);
        try {
          reader.releaseLock();
        } catch {
          // Ignore lock release errors.
        }
      }
    }

    if (!res.destroyed && !res.writableEnded) {
      res.end();
    }

    if (statusCode >= 200 && statusCode <= 299 && isChatOrComp) {
      const recUsage: ExternalApiUsage = sawExact
        ? {
            inputTokens: exactIn,
            outputTokens: exactOut,
            totalTokens: exactTot,
            exact: true
          }
        : (() => {
            const inputTokens = estimateTokens(estInputText);
            const outputTokens = estimateTokens(outText);
            return {
              inputTokens,
              outputTokens,
              totalTokens: inputTokens + outputTokens,
              exact: false
            };
          })();

      this.requestsHandled += 1;
      this.lastError = null;
      this.usage.recordByok(
        'muse_code',
        provider.id,
        provider.name,
        resolvedModel || 'default',
        recUsage
      );
      this.onChange?.();
    }
  }

  private async forwardBufferedResponse(
    res: http.ServerResponse,
    upstreamResp: Response,
    statusCode: number,
    contentType: string,
    provider: MuseCodeProviderSecret,
    requestedModel: string,
    estInputText: string,
    isChatOrComp: boolean,
    ac: AbortController,
    armUpstreamTimer: () => void
  ): Promise<void> {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    if (upstreamResp.body) {
      const reader = upstreamResp.body.getReader();
      const onBufAbort = (): void => {
        void reader.cancel().catch(() => undefined);
      };
      ac.signal.addEventListener('abort', onBufAbort, { once: true });
      try {
        if (ac.signal.aborted || res.destroyed || (res.closed && !res.writableEnded)) {
          onBufAbort();
          throw ac.signal.reason instanceof Error
            ? ac.signal.reason
            : new Error('Upstream response aborted.');
        }
        armUpstreamTimer();
        for (;;) {
          const { done, value } = await reader.read();
          if (ac.signal.aborted || res.destroyed || (res.closed && !res.writableEnded)) {
            onBufAbort();
            throw ac.signal.reason instanceof Error
              ? ac.signal.reason
              : new Error('Upstream response aborted.');
          }
          if (done) break;
          armUpstreamTimer();
          if (!value || value.byteLength === 0) continue;
          totalBytes += value.byteLength;
          if (totalBytes > MAX_PROXY_RESPONSE_BYTES) {
            await reader.cancel().catch(() => undefined);
            this.lastError = 'Upstream response exceeds the 16 MiB limit.';
            this.onChange?.();
            sendJsonError(res, 502, this.lastError);
            return;
          }
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
      } catch (err) {
        if (isClientDisconnect(res, ac, err)) {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = `Failed to read upstream response: ${msg}`;
        this.onChange?.();
        sendJsonError(res, 502, this.lastError);
        return;
      } finally {
        ac.signal.removeEventListener('abort', onBufAbort);
        try {
          reader.releaseLock();
        } catch {
          // Ignore lock release errors.
        }
      }
    }

    const body = chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, totalBytes);
    res.writeHead(statusCode, {
      'Content-Type': contentType,
      'Content-Length': String(body.length),
      Connection: 'close'
    });
    res.end(body);

    if (statusCode >= 200 && statusCode <= 299 && isChatOrComp) {
      try {
        const parsed = JSON.parse(body.toString('utf8')) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const val = parsed as Record<string, unknown>;
          const resolvedModel =
            typeof val.model === 'string' && val.model.trim()
              ? val.model.trim()
              : requestedModel || 'default';
          const exact = extractUsageObject(val.usage);
          const recUsage: ExternalApiUsage = exact
            ? {
                inputTokens: exact.inputTokens,
                outputTokens: exact.outputTokens,
                totalTokens: exact.totalTokens,
                exact: true
              }
            : (() => {
                const outContent = extractChoiceContent(val, false);
                const inputTokens = estimateTokens(estInputText);
                const outputTokens = estimateTokens(outContent);
                return {
                  inputTokens,
                  outputTokens,
                  totalTokens: inputTokens + outputTokens,
                  exact: false
                };
              })();

          this.requestsHandled += 1;
          this.lastError = null;
          this.usage.recordByok('muse_code', provider.id, provider.name, resolvedModel, recUsage);
          this.onChange?.();
        }
      } catch {
        // Non-JSON response: skip usage accounting.
      }
    }
  }
}

// ------------------------------------------------------------------ MuseCodeController

export class MuseCodeController {
  readonly proxy: MuseCodeProxyServer;
  private readonly settingsPath: string;
  private readonly now: () => number;
  private readonly keyMetaCache = new Map<
    string,
    { hasApiKey: boolean; maskedApiKey: string | null }
  >();
  private readonly keyReentryRequiredIds = new Set<string>();
  private stopped = false;

  constructor(private readonly opts: MuseCodeControllerOptions) {
    this.settingsPath = opts.settingsPath ?? settingsFilePath();
    this.now = opts.now ?? Date.now;
    const loadModelMeta =
      opts.loadModelMeta ??
      (() => {
        try {
          const raw = this.getSetting(MUSE_CODE_SETTING_KEYS.modelMetaCache, '');
          return raw ? parseModelMetaCache(raw) : undefined;
        } catch {
          return undefined;
        }
      });
    const saveModelMeta =
      opts.saveModelMeta ??
      ((snapshot: MuseCodeModelMetaSnapshot) => {
        try {
          this.setSetting(MUSE_CODE_SETTING_KEYS.modelMetaCache, JSON.stringify(snapshot));
        } catch {
          // Keep proxy running if persisting model metadata fails.
        }
      });
    this.proxy = new MuseCodeProxyServer(opts.usage, {
      fetchImpl: opts.fetchImpl,
      onChange: () => this.emitChange(),
      loadModelMeta,
      saveModelMeta
    });
  }

  private getSetting(key: string, fallback: string): string {
    const row = this.opts.db.prepare('SELECT value FROM settings WHERE key=?').get(key) as
      | { value?: string }
      | undefined;
    return row?.value ?? fallback;
  }

  private setSetting(key: string, value: string): void {
    this.opts.db
      .prepare(
        'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
      )
      .run(key, value);
  }

  private keyVaultRef(providerId: string): string {
    return `${MUSE_CODE_VAULT_KEYS.keyPrefix}${providerId}`;
  }

  private async safeVaultGet(ref: string): Promise<string | null> {
    try {
      return await this.opts.vault.get(ref);
    } catch {
      return null;
    }
  }

  private rowToPublic(row: ProviderDbRow): MuseCodeProviderRecord {
    const meta = this.keyMetaCache.get(row.id) ?? { hasApiKey: false, maskedApiKey: null };
    let availableModels: string[] = [];
    try {
      const parsed = JSON.parse(row.available_models) as unknown;
      if (Array.isArray(parsed)) {
        availableModels = parsed.filter((m): m is string => typeof m === 'string');
      }
    } catch {
      availableModels = [];
    }
    const preset: MuseCodePresetKind = isMuseCodePresetKind(row.preset) ? row.preset : 'custom';
    const authMode: MuseCodeAuthMode = isMuseCodeAuthMode(row.auth_mode) ? row.auth_mode : 'bearer';
    return {
      id: row.id,
      name: row.name,
      preset,
      baseUrl: row.base_url,
      model: row.model,
      authMode,
      hasApiKey: meta.hasApiKey,
      maskedApiKey: meta.maskedApiKey,
      lastLatencyMs: row.last_latency_ms ?? null,
      availableModels,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  private queryProviderRows(): ProviderDbRow[] {
    return this.opts.db
      .prepare(
        'SELECT id, name, preset, base_url, model, auth_mode, last_latency_ms, available_models, created_at, updated_at FROM muse_code_providers ORDER BY created_at ASC, id ASC'
      )
      .all() as ProviderDbRow[];
  }

  private queryProviderRow(id: string): ProviderDbRow | null {
    const row = this.opts.db
      .prepare(
        'SELECT id, name, preset, base_url, model, auth_mode, last_latency_ms, available_models, created_at, updated_at FROM muse_code_providers WHERE id=?'
      )
      .get(id) as ProviderDbRow | undefined;
    return row ?? null;
  }

  private async refreshKeyMeta(providerId: string): Promise<string> {
    const rawKey = (await this.safeVaultGet(this.keyVaultRef(providerId)))?.trim() ?? '';
    this.keyMetaCache.set(providerId, {
      hasApiKey: rawKey.length > 0,
      maskedApiKey: maskApiKey(rawKey)
    });
    return rawKey;
  }

  private async loadProviderSecret(id: string): Promise<MuseCodeProviderSecret | null> {
    const row = this.queryProviderRow(id);
    if (!row) return null;
    const apiKey = await this.refreshKeyMeta(row.id);
    if (apiKey.length > 0) {
      this.keyReentryRequiredIds.delete(row.id);
    }
    return {
      ...this.rowToPublic(row),
      apiKey,
      apiKeyResetRequired: this.keyReentryRequiredIds.has(row.id)
    };
  }

  private readProxyPortSetting(): number {
    const raw = Number(
      this.getSetting(MUSE_CODE_SETTING_KEYS.proxyPort, String(MUSE_CODE_PROXY_DEFAULT_PORT))
    );
    if (
      Number.isInteger(raw) &&
      (raw === 0 || (raw >= MUSE_CODE_PROXY_MIN_PORT && raw <= MUSE_CODE_PROXY_MAX_PORT))
    ) {
      return raw;
    }
    return MUSE_CODE_PROXY_DEFAULT_PORT;
  }

  private async ensureLocalBearerToken(rotate = false): Promise<string> {
    if (!rotate) {
      const existing = (await this.safeVaultGet(MUSE_CODE_VAULT_KEYS.proxyToken))?.trim();
      if (existing) {
        return existing;
      }
    }
    const generated = randomBytes(32).toString('base64url');
    await this.opts.vault.set(MUSE_CODE_VAULT_KEYS.proxyToken, generated);
    return generated;
  }

  private emitChange(): void {
    if (this.stopped) return;
    try {
      this.opts.onChange?.(this.getStatus());
    } catch {
      // Ignore observer errors.
    }
  }

  async init(): Promise<void> {
    this.stopped = false;
    this.proxy.reloadModelMeta();
    const rows = this.queryProviderRows();
    for (const row of rows) {
      await this.refreshKeyMeta(row.id);
    }

    const activeId = this.getSetting(MUSE_CODE_SETTING_KEYS.activeProviderId, '').trim();
    if (activeId) {
      const secret = await this.loadProviderSecret(activeId);
      this.proxy.setActiveProvider(secret);
    } else {
      this.proxy.setActiveProvider(null);
    }

    const requireLocalAuth =
      this.getSetting(MUSE_CODE_SETTING_KEYS.proxyAuthEnabled, '0') === '1';
    if (requireLocalAuth) {
      const token = await this.ensureLocalBearerToken(false);
      this.proxy.setLocalBearerToken(token);
    } else {
      this.proxy.setLocalBearerToken(null);
    }

    const forceModel = this.getSetting(MUSE_CODE_SETTING_KEYS.forceModel, '0') === '1';
    this.proxy.setForceProviderModel(forceModel);

    // OFF by default on boot unless explicitly enabled in settings.
    const enabled = this.getSetting(MUSE_CODE_SETTING_KEYS.proxyEnabled, '0') === '1';
    if (enabled) {
      const port = this.readProxyPortSetting();
      try {
        await this.proxy.start(port);
      } catch {
        // Proxy server already records lastError and resets running state; do not abort boot.
      }
    }

    this.emitChange();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.proxy.stop();
  }

  getStatus(): MuseCodeStatus {
    const rows = this.queryProviderRows();
    const providers = rows.map((row) => this.rowToPublic(row));
    const savedActiveId = this.getSetting(MUSE_CODE_SETTING_KEYS.activeProviderId, '').trim() || null;
    const proxyStatus = this.proxy.status();
    const configuredPort = this.readProxyPortSetting();
    const configuredEnabled = this.getSetting(MUSE_CODE_SETTING_KEYS.proxyEnabled, '0') === '1';
    const configuredAuth = this.getSetting(MUSE_CODE_SETTING_KEYS.proxyAuthEnabled, '0') === '1';
    const configuredForceModel = this.getSetting(MUSE_CODE_SETTING_KEYS.forceModel, '0') === '1';

    const effectiveProxy: MuseCodeProxyStatus = {
      ...proxyStatus,
      enabled: proxyStatus.running ? true : configuredEnabled,
      port: proxyStatus.running ? proxyStatus.port : configuredPort,
      baseUrl: `http://127.0.0.1:${proxyStatus.running ? proxyStatus.port : configuredPort}/v1`,
      requireLocalAuth: configuredAuth,
      forceProviderModel: configuredForceModel
    };

    return readStatusAt(this.settingsPath, providers, savedActiveId, effectiveProxy);
  }

  listPresets(): MuseCodePreset[] {
    return MUSE_CODE_PRESETS.map((p) => ({ ...p }));
  }

  async listProviders(): Promise<MuseCodeProviderRecord[]> {
    const rows = this.queryProviderRows();
    const out: MuseCodeProviderRecord[] = [];
    for (const row of rows) {
      await this.refreshKeyMeta(row.id);
      out.push(this.rowToPublic(row));
    }
    return out;
  }

  async saveProvider(input: MuseCodeProviderInput): Promise<MuseCodeProviderRecord> {
    if (!input || typeof input !== 'object') {
      throw new Error('Provider payload must be an object.');
    }
    const name = String(input.name ?? '').trim();
    if (!name) {
      throw new Error('Provider name is required.');
    }
    const cleanBase = validateHttpBaseUrl(input.baseUrl);
    const preset: MuseCodePresetKind = isMuseCodePresetKind(input.preset) ? input.preset : 'custom';
    const authMode: MuseCodeAuthMode = isMuseCodeAuthMode(input.authMode) ? input.authMode : 'bearer';
    const model = String(input.model ?? '').trim();
    const now = this.now();

    const requestedId = input.id?.trim();
    const existing = requestedId ? this.queryProviderRow(requestedId) : null;
    const id = existing ? existing.id : requestedId || `mcp_${randomBytes(8).toString('hex')}`;
    const createdAt = existing ? existing.created_at : now;

    const lastLatencyMs =
      input.lastLatencyMs !== undefined
        ? input.lastLatencyMs === null
          ? null
          : Math.max(0, Math.trunc(Number(input.lastLatencyMs)))
        : (existing?.last_latency_ms ?? null);

    let availableModelsJson = existing?.available_models ?? '[]';
    if (Array.isArray(input.availableModels)) {
      const cleaned = [
        ...new Set(
          input.availableModels
            .filter((m): m is string => typeof m === 'string')
            .map((m) => m.trim())
            .filter(Boolean)
        )
      ].slice(0, MUSE_CODE_MAX_MODELS);
      availableModelsJson = JSON.stringify(cleaned);
    }

    const originChanged = Boolean(
      existing && hasBaseUrlOriginChanged(existing.base_url, cleanBase)
    );
    const hasNewApiKey = typeof input.apiKey === 'string' && input.apiKey.trim().length > 0;

    // Store secret exclusively in AsyncVault, never in SQLite.
    if (input.clearApiKey === true) {
      await this.opts.vault.delete(this.keyVaultRef(id));
      this.keyMetaCache.delete(id);
      this.keyReentryRequiredIds.delete(id);
    } else if (hasNewApiKey) {
      await this.opts.vault.set(this.keyVaultRef(id), input.apiKey!.trim());
      this.keyMetaCache.delete(id);
      this.keyReentryRequiredIds.delete(id);
    } else if (originChanged) {
      // M-16 (AP-08): Clear old vaulted key when Base URL origin changes without a new key
      // so the previous Bearer token can never leak to a different host.
      const existingKey = (await this.safeVaultGet(this.keyVaultRef(id)))?.trim() ?? '';
      await this.opts.vault.delete(this.keyVaultRef(id));
      this.keyMetaCache.delete(id);
      if (existingKey.length > 0 && authMode !== 'none') {
        this.keyReentryRequiredIds.add(id);
      } else {
        this.keyReentryRequiredIds.delete(id);
      }
    } else if (authMode === 'none') {
      this.keyReentryRequiredIds.delete(id);
    }

    this.opts.db
      .prepare(
        `INSERT INTO muse_code_providers(
          id, name, preset, base_url, model, auth_mode, last_latency_ms, available_models, created_at, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name,
          preset=excluded.preset,
          base_url=excluded.base_url,
          model=excluded.model,
          auth_mode=excluded.auth_mode,
          last_latency_ms=excluded.last_latency_ms,
          available_models=excluded.available_models,
          updated_at=excluded.updated_at`
      )
      .run(id, name, preset, cleanBase, model, authMode, lastLatencyMs, availableModelsJson, createdAt, now);

    const secret = await this.loadProviderSecret(id);
    if (!secret) {
      throw new Error('Failed to load saved provider.');
    }

    if (existing && normalizeBaseUrl(existing.base_url) !== cleanBase) {
      this.proxy.clearProviderCaches(id);
    }
    if (input.modelMeta && typeof input.modelMeta === 'object' && !Array.isArray(input.modelMeta)) {
      this.proxy.setProviderModelMeta(id, input.modelMeta);
    }

    const activeId = this.getSetting(MUSE_CODE_SETTING_KEYS.activeProviderId, '').trim();
    if (activeId === id) {
      this.proxy.setActiveProvider(secret);
    }

    this.emitChange();
    const { apiKey: _redacted, apiKeyResetRequired: _reset, ...publicRecord } = secret;
    return publicRecord;
  }

  async deleteProvider(id: string): Promise<boolean> {
    const cleanId = String(id ?? '').trim();
    if (!cleanId) return false;
    const existing = this.queryProviderRow(cleanId);
    if (!existing) return false;

    this.opts.db.prepare('DELETE FROM muse_code_providers WHERE id=?').run(cleanId);
    await this.opts.vault.delete(this.keyVaultRef(cleanId));
    this.keyMetaCache.delete(cleanId);
    this.keyReentryRequiredIds.delete(cleanId);
    this.proxy.clearProviderCaches(cleanId);

    const activeId = this.getSetting(MUSE_CODE_SETTING_KEYS.activeProviderId, '').trim();
    if (activeId === cleanId) {
      this.setSetting(MUSE_CODE_SETTING_KEYS.activeProviderId, '');
      this.proxy.setActiveProvider(null);
    }

    this.emitChange();
    return true;
  }

  async applyProvider(providerId: string | null): Promise<MuseCodeStatus> {
    const cleanId = providerId ? providerId.trim() : '';
    if (!cleanId || cleanId === 'official') {
      applyProviderAt(this.settingsPath, null, null);
      this.setSetting(MUSE_CODE_SETTING_KEYS.activeProviderId, '');
      this.proxy.setActiveProvider(null);
      this.emitChange();
      return this.getStatus();
    }

    const secret = await this.loadProviderSecret(cleanId);
    if (!secret) {
      throw new Error(`Muse Code provider not found: ${cleanId}`);
    }

    const proxyEnabled = this.getSetting(MUSE_CODE_SETTING_KEYS.proxyEnabled, '0') === '1';
    if (proxyEnabled) {
      const requireLocalAuth =
        this.getSetting(MUSE_CODE_SETTING_KEYS.proxyAuthEnabled, '0') === '1';
      let localBearerToken: string | null = null;
      if (requireLocalAuth) {
        localBearerToken = await this.ensureLocalBearerToken(false);
      }

      const proxyStatus = this.proxy.status();
      const proxyPort = proxyStatus.running ? proxyStatus.port : this.readProxyPortSetting();
      applyProviderAt(this.settingsPath, secret, {
        baseUrl: `http://127.0.0.1:${proxyPort}/v1`,
        localBearerToken
      });
      this.proxy.setLocalBearerToken(localBearerToken);
    } else {
      applyProviderAt(this.settingsPath, secret, null);
    }

    this.setSetting(MUSE_CODE_SETTING_KEYS.activeProviderId, secret.id);
    this.proxy.setActiveProvider(secret);
    this.emitChange();
    return this.getStatus();
  }

  restoreBackup(): MuseCodeStatus {
    restoreBackupAt(this.settingsPath);
    this.emitChange();
    return this.getStatus();
  }

  async testProvider(input: MuseCodeTestInput): Promise<MuseCodeTestResult> {
    const rawInputBaseUrl = (input.baseUrl ?? '').trim();
    let baseUrl = rawInputBaseUrl;
    let authMode: MuseCodeAuthMode = isMuseCodeAuthMode(input.authMode) ? input.authMode : 'bearer';
    let apiKey = input.apiKey ?? '';
    let baseUrlOverridden = false;

    const providerId = input.providerId?.trim();
    if (providerId) {
      const secret = await this.loadProviderSecret(providerId);
      if (secret) {
        baseUrlOverridden =
          rawInputBaseUrl.length > 0 &&
          normalizeBaseUrl(rawInputBaseUrl) !== normalizeBaseUrl(secret.baseUrl);
        if (!baseUrl) baseUrl = secret.baseUrl;
        if (!input.authMode) authMode = secret.authMode;
        if (!apiKey.trim() && !baseUrlOverridden) {
          if (secret.apiKeyResetRequired && authMode !== 'none') {
            return {
              ok: false,
              latencyMs: 0,
              statusCode: null,
              modelCount: 0,
              models: [],
              message:
                'API key was cleared because the provider Base URL origin changed. Re-enter your API key before testing.'
            };
          }
          apiKey = secret.apiKey;
        }
      }
    }

    if (authMode !== 'none' && !String(apiKey ?? '').trim()) {
      return {
        ok: false,
        latencyMs: 0,
        statusCode: null,
        modelCount: 0,
        models: [],
        message: 'API key is required for Bearer authentication.'
      };
    }

    const result = await runTestProvider(baseUrl, apiKey, authMode, {
      timeoutMs: input.timeoutMs,
      fetchImpl: this.opts.fetchImpl
    });

    if (providerId && result.ok && !baseUrlOverridden) {
      if (result.modelMeta) {
        this.proxy.setProviderModelMeta(providerId, result.modelMeta);
      }
      const row = this.queryProviderRow(providerId);
      if (row) {
        const modelsJson =
          result.models.length > 0 ? JSON.stringify(result.models) : row.available_models;
        this.opts.db
          .prepare(
            'UPDATE muse_code_providers SET last_latency_ms=?, available_models=?, updated_at=? WHERE id=?'
          )
          .run(result.latencyMs, modelsJson, this.now(), providerId);
        this.emitChange();
      }
    }

    return result;
  }

  async updateProxyConfig(patch: MuseCodeProxyConfigPatch): Promise<MuseCodeStatus> {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Proxy config patch must be an object.');
    }

    const prevEnabled = this.getSetting(MUSE_CODE_SETTING_KEYS.proxyEnabled, '0') === '1';
    const prevPort = this.readProxyPortSetting();
    const prevRequireLocalAuth =
      this.getSetting(MUSE_CODE_SETTING_KEYS.proxyAuthEnabled, '0') === '1';
    const prevForceModel = this.getSetting(MUSE_CODE_SETTING_KEYS.forceModel, '0') === '1';

    let nextEnabled = prevEnabled;
    let nextPort = prevPort;
    let nextRequireLocalAuth = prevRequireLocalAuth;
    let nextForceModel = prevForceModel;
    let portChanged = false;

    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') {
        throw new Error('`enabled` must be a boolean.');
      }
      nextEnabled = patch.enabled;
    }

    if (patch.port !== undefined) {
      const validPort = validateProxyPort(patch.port);
      portChanged = validPort !== prevPort;
      nextPort = validPort;
    }

    if (patch.requireLocalAuth !== undefined) {
      if (typeof patch.requireLocalAuth !== 'boolean') {
        throw new Error('`requireLocalAuth` must be a boolean.');
      }
      nextRequireLocalAuth = patch.requireLocalAuth;
    }

    if (patch.forceProviderModel !== undefined) {
      if (typeof patch.forceProviderModel !== 'boolean') {
        throw new Error('`forceProviderModel` must be a boolean.');
      }
      nextForceModel = patch.forceProviderModel;
    }

    // M-95: Bind/start (or stop) the proxy listener BEFORE persisting enabled/port settings
    // so a busy-port failure never leaves persisted state stuck enabled on a dead port.
    const prevLocalToken = prevRequireLocalAuth
      ? (await this.safeVaultGet(MUSE_CODE_VAULT_KEYS.proxyToken))?.trim() || null
      : null;

    let localBearerToken: string | null = prevLocalToken;
    let tokenMutated = false;

    if (!nextEnabled) {
      await this.proxy.stop();
      if (nextRequireLocalAuth) {
        localBearerToken = await this.ensureLocalBearerToken(patch.rotateToken === true);
        this.proxy.setLocalBearerToken(localBearerToken);
      } else {
        if (patch.rotateToken === true) {
          await this.ensureLocalBearerToken(true);
        }
        localBearerToken = null;
        this.proxy.setLocalBearerToken(null);
      }
      this.proxy.setForceProviderModel(nextForceModel);
    } else {
      const cur = this.proxy.status();
      if (nextRequireLocalAuth && !patch.rotateToken) {
        localBearerToken = await this.ensureLocalBearerToken(false);
        this.proxy.setLocalBearerToken(localBearerToken);
        tokenMutated = true;
      } else if (!nextRequireLocalAuth) {
        localBearerToken = null;
        this.proxy.setLocalBearerToken(null);
        tokenMutated = true;
      }

      if (!cur.running || portChanged) {
        try {
          const boundPort = await this.proxy.start(nextPort);
          if (nextPort !== 0 && boundPort !== nextPort) {
            nextPort = boundPort;
          }
        } catch (err) {
          if (tokenMutated) {
            this.proxy.setLocalBearerToken(prevLocalToken);
          }
          throw err;
        }
      }

      if (patch.rotateToken === true) {
        const rotated = await this.ensureLocalBearerToken(true);
        if (nextRequireLocalAuth) {
          localBearerToken = rotated;
          this.proxy.setLocalBearerToken(localBearerToken);
        }
      }
      this.proxy.setForceProviderModel(nextForceModel);
    }

    if (patch.enabled !== undefined) {
      this.setSetting(MUSE_CODE_SETTING_KEYS.proxyEnabled, nextEnabled ? '1' : '0');
    }
    if (patch.port !== undefined) {
      this.setSetting(MUSE_CODE_SETTING_KEYS.proxyPort, String(nextPort));
    }
    if (patch.requireLocalAuth !== undefined) {
      this.setSetting(
        MUSE_CODE_SETTING_KEYS.proxyAuthEnabled,
        nextRequireLocalAuth ? '1' : '0'
      );
    }
    if (patch.forceProviderModel !== undefined) {
      this.setSetting(MUSE_CODE_SETTING_KEYS.forceModel, nextForceModel ? '1' : '0');
    }

    const activeProviderId = this.getSetting(MUSE_CODE_SETTING_KEYS.activeProviderId, '').trim();
    if (activeProviderId && activeProviderId !== 'official') {
      const secret = await this.loadProviderSecret(activeProviderId);
      if (secret) {
        this.proxy.setActiveProvider(secret);
        if (nextEnabled) {
          const proxyStatus = this.proxy.status();
          const effectivePort = proxyStatus.running ? proxyStatus.port : this.readProxyPortSetting();
          applyProviderAt(this.settingsPath, secret, {
            baseUrl: `http://127.0.0.1:${effectivePort}/v1`,
            localBearerToken
          });
        } else {
          applyProviderAt(this.settingsPath, secret, null);
        }
      }
    }

    this.emitChange();
    return this.getStatus();
  }
}
