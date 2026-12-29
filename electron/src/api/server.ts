// Local Agent API HTTP server (REST /v1 + Streamable HTTP /mcp + OAuth 2.1).
// Pure Node built-ins only (node:http, node:fs, node:crypto, node:path).
// No CORS headers, strict Host validation, RFC 9457 Problem Details, Range streaming.
// English-only; zero native emoji.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net, { type Socket } from 'node:net';
import path from 'node:path';
import { PROFILE_FILE_MAX } from '../workforce/profileScope';
import { isPathInsideDir } from '../workforce/studioCoordinator';
import type { McpHandler } from './mcp';
import { isOAuthPath, originOf, type OAuthHttp } from './oauth';
import { bodyRequestId, checkIdempotencyKey, type ApiService, type StaffApi } from './service';
import type { ApiStore, RequestRecord } from './store';
import {
  API_AUTH_FAIL_DELAY_MS,
  API_CHAT_JSON_MAX_BYTES,
  API_HEADERS_TIMEOUT_MS,
  API_IMPORT_MAX_BYTES,
  API_JSON_MAX_BYTES,
  API_KEEPALIVE_TIMEOUT_MS,
  API_LIST_DEFAULT,
  API_LIST_MAX,
  API_MAX_CONNECTIONS,
  API_MAX_HEADER_BYTES,
  API_MAX_REQUESTS_PER_SOCKET,
  API_MCP_MAX_BYTES,
  API_REQUEST_TIMEOUT_MS,
  API_UPLOAD_MAX_BYTES,
  API_WAIT_MAX_S,
  ApiError,
  RateLimiter,
  SELFCHECK_HEADER,
  TASK_WAIT_DEFAULT_S,
  TASK_WAIT_MAX_S,
  bearerToken,
  checkHost,
  isLoopback,
  isPrivateSource,
  maskIp,
  normalizeIp,
  toProblem,
  type ApiAccess,
  type ApiBucket,
  type ApiScope,
  type HostPolicy,
  type KeyCtx
} from './types';

// ------------------------------------------------------------------ route table

interface RouteDef {
  template: string;
  methods: readonly string[];
  auth: 'none' | 'key' | 'key-or-signature';
  match: RegExp;
}

const ROUTES: readonly RouteDef[] = [
  // Core routes (14) — exact 1:1 parity with openapi.ts
  { template: '/v1/health', methods: ['GET', 'HEAD'], auth: 'none', match: /^\/v1\/health$/ },
  { template: '/v1/openapi.json', methods: ['GET'], auth: 'none', match: /^\/v1\/openapi\.json$/ },
  { template: '/v1/status', methods: ['GET'], auth: 'key', match: /^\/v1\/status$/ },
  { template: '/v1/jobs', methods: ['GET', 'POST'], auth: 'key', match: /^\/v1\/jobs$/ },
  { template: '/v1/jobs/{id}', methods: ['GET'], auth: 'key', match: /^\/v1\/jobs\/([^/]+)$/ },
  {
    template: '/v1/jobs/{id}/cancel',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/jobs\/([^/]+)\/cancel$/
  },
  { template: '/v1/references', methods: ['POST'], auth: 'key', match: /^\/v1\/references$/ },
  { template: '/v1/assets/{id}', methods: ['DELETE'], auth: 'key', match: /^\/v1\/assets\/([^/]+)$/ },
  {
    template: '/v1/assets/{id}/content',
    methods: ['GET', 'HEAD'],
    auth: 'key-or-signature',
    match: /^\/v1\/assets\/([^/]+)\/content$/
  },
  {
    template: '/v1/assets/{id}/extend',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/assets\/([^/]+)\/extend$/
  },
  {
    template: '/v1/conversations/{id}',
    methods: ['GET'],
    auth: 'key',
    match: /^\/v1\/conversations\/([^/]+)$/
  },
  {
    template: '/v1/conversations/{id}/extend',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/conversations\/([^/]+)\/extend$/
  },
  {
    template: '/v1/extend-chains/{id}',
    methods: ['GET'],
    auth: 'key',
    match: /^\/v1\/extend-chains\/([^/]+)$/
  },
  {
    template: '/v1/extend-chains/{id}/cancel',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/extend-chains\/([^/]+)\/cancel$/
  },

  // Staff & workforce routes (21) — exact 1:1 parity with openapi.ts
  { template: '/v1/employees', methods: ['GET', 'POST'], auth: 'key', match: /^\/v1\/employees$/ },
  {
    template: '/v1/employees/import',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/employees\/import$/
  },
  {
    template: '/v1/employees/{ref}',
    methods: ['GET', 'PATCH', 'DELETE'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)$/
  },
  {
    template: '/v1/employees/{ref}/sync',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/sync$/
  },
  {
    template: '/v1/employees/{ref}/files',
    methods: ['GET'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/files$/
  },
  {
    template: '/v1/employees/{ref}/files/{path}',
    methods: ['GET', 'HEAD', 'PUT'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/files\/(.+)$/
  },
  {
    template: '/v1/employees/{ref}/snapshots',
    methods: ['GET'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/snapshots$/
  },
  {
    template: '/v1/employees/{ref}/snapshots/{id}/restore',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/snapshots\/([^/]+)\/restore$/
  },
  {
    template: '/v1/employees/{ref}/account',
    methods: ['POST', 'DELETE'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/account$/
  },
  {
    template: '/v1/employees/{ref}/swaps',
    methods: ['GET'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/swaps$/
  },
  {
    template: '/v1/employees/{ref}/swaps/{id}/retry',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/swaps\/([^/]+)\/retry$/
  },
  {
    template: '/v1/employees/{ref}/swaps/{id}/undo',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/swaps\/([^/]+)\/undo$/
  },
  {
    template: '/v1/employees/{ref}/export',
    methods: ['GET'],
    auth: 'key-or-signature',
    match: /^\/v1\/employees\/([^/]+)\/export$/
  },
  {
    template: '/v1/employees/{ref}/export-link',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/employees\/([^/]+)\/export-link$/
  },
  { template: '/v1/accounts', methods: ['GET'], auth: 'key', match: /^\/v1\/accounts$/ },
  { template: '/v1/tasks', methods: ['GET', 'POST'], auth: 'key', match: /^\/v1\/tasks$/ },
  { template: '/v1/tasks/{code}', methods: ['GET'], auth: 'key', match: /^\/v1\/tasks\/([^/]+)$/ },
  {
    template: '/v1/tasks/{code}/wait',
    methods: ['GET'],
    auth: 'key',
    match: /^\/v1\/tasks\/([^/]+)\/wait$/
  },
  {
    template: '/v1/tasks/{code}/messages',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/tasks\/([^/]+)\/messages$/
  },
  {
    template: '/v1/tasks/{code}/cancel',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/tasks\/([^/]+)\/cancel$/
  },
  {
    template: '/v1/tasks/{code}/rerun',
    methods: ['POST'],
    auth: 'key',
    match: /^\/v1\/tasks\/([^/]+)\/rerun$/
  },

  // Streamable HTTP MCP endpoint
  { template: '/mcp', methods: ['POST', 'GET', 'DELETE'], auth: 'key', match: /^\/mcp$/ }
];

/** Canonical route inventory (35 REST routes + /mcp) kept in 1:1 parity with openapi.ts. */
export const API_ROUTES: readonly { template: string; methods: readonly string[] }[] = ROUTES.map(
  (r) => ({ template: r.template, methods: r.methods })
);

const isStaffRoute = (template: string): boolean =>
  template === '/v1/accounts' ||
  template.startsWith('/v1/employees') ||
  template.startsWith('/v1/tasks');

// ------------------------------------------------------------------ types & helpers

export interface ServerPolicy {
  access: ApiAccess;
  port: number;
  /** Hostnames accepted with the bound port: loopback names plus LAN addresses when in LAN mode. */
  localNames: string[];
  machineName: string | null;
  /** Active tunnel hostnames accepted on port 443 / default port. */
  publicHosts: string[];
}

export interface ApiServerDeps {
  service: ApiService;
  staff?: StaffApi | null;
  mcp: McpHandler;
  store: ApiStore;
  limiter: RateLimiter<ApiBucket>;
  authenticate: (token: string, base: string) => KeyCtx | null;
  oauth?: OAuthHttp | (() => OAuthHttp | null) | null;
  policy: () => ServerPolicy;
  instanceId: string;
  version?: string;
  selfCheckToken?: string;
  dataDir?: string;
  now?: () => number;
  openapi: () => unknown;
  log?: (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>) => void;
  failDelayMs?: number;
  maxRequestsPerSocket?: number;
}

interface RequestCtx {
  requestId: string;
  started: number;
  keyId: string | null;
  code: string | null;
  route: string;
  via: RequestRecord['via'];
  ip: string;
  challenge?: string;
  logged?: boolean;
}

const SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

function decodePathPart(raw: string | undefined): string {
  try {
    return decodeURIComponent(raw ?? '');
  } catch {
    throw new ApiError(400, 'invalid_request', 'URL path contains malformed percent-encoding.');
  }
}

function profileMime(filePath: string): string {
  const ext = filePath.slice(filePath.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'md') return 'text/markdown; charset=utf-8';
  if (ext === 'json') return 'application/json; charset=utf-8';
  if (ext === 'txt' || ext === 'yaml' || ext === 'yml' || ext === 'toml') {
    return 'text/plain; charset=utf-8';
  }
  return 'application/octet-stream';
}

function parseIntParam(
  raw: string | null,
  name: string,
  min: number,
  max: number,
  fallback: number
): number {
  if (raw === null || raw === '') return fallback;
  if (!/^\d{1,10}$/.test(raw)) {
    throw new ApiError(400, 'invalid_request', `\`${name}\` must be an integer between ${min} and ${max}.`, {
      errors: [{ path: name, message: 'Invalid integer' }]
    });
  }
  const n = Number(raw);
  if (n < min || n > max) {
    throw new ApiError(400, 'invalid_request', `\`${name}\` must be between ${min} and ${max}.`, {
      errors: [{ path: name, message: `Must be between ${min} and ${max}` }]
    });
  }
  return n;
}

function parseOptionalWait(raw: string | null, max: number): number | undefined {
  if (raw === null || raw === '') return undefined;
  return parseIntParam(raw, 'wait', 0, max, 0);
}

function assertObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, 'invalid_request', 'Request body must be a JSON object.');
  }
  return raw as Record<string, unknown>;
}

function assertOnlyKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  const extra = Object.keys(obj).filter((k) => !allowed.has(k));
  if (extra.length > 0) {
    throw new ApiError(400, 'invalid_request', `Unsupported field(s): ${extra.join(', ')}.`, {
      errors: extra.map((k) => ({ path: k, message: 'Unsupported field' }))
    });
  }
}

/**
 * Aborts when the HTTP client disconnects before the response completes.
 * Uses `res` 'close' (not `req` 'close', which fires after request body end).
 */
export function disconnectSignal(res: ServerResponse): {
  signal: AbortSignal;
  dispose: () => void;
} {
  const ac = new AbortController();
  const onClose = (): void => {
    if (!res.writableEnded) ac.abort();
  };
  if (res.destroyed || res.socket?.destroyed) {
    ac.abort();
  } else {
    res.on('close', onClose);
  }
  return { signal: ac.signal, dispose: () => res.off('close', onClose) };
}

// ------------------------------------------------------------------ ApiServer

const API_LOG_SAMPLE_EVERY = 20;
const API_LOG_SAMPLE_MAX_KEYS = 256;

export class ApiServer {
  private server: http.Server | null = null;
  private readonly sockets = new Set<Socket>();
  private readonly logSamples = new Map<string, number>();
  private boundHost: string | null = null;
  private boundPort: number | null = null;
  private startedAt: number;

  constructor(private readonly d: ApiServerDeps) {
    this.startedAt = this.now();
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  private oauthHttp(): OAuthHttp | null {
    const o = this.d.oauth;
    if (!o) return null;
    return typeof o === 'function' ? o() : o;
  }

  get listening(): boolean {
    return Boolean(this.server?.listening);
  }

  address(): { host: string; port: number } | null {
    if (!this.server?.listening || this.boundHost === null || this.boundPort === null) {
      return null;
    }
    return { host: this.boundHost, port: this.boundPort };
  }

  listen(host: string, port: number): Promise<void> {
    if (this.server) {
      return Promise.reject(new Error('API server is already listening.'));
    }
    const server = http.createServer(
      {
        maxHeaderSize: API_MAX_HEADER_BYTES,
        requestTimeout: API_REQUEST_TIMEOUT_MS,
        headersTimeout: API_HEADERS_TIMEOUT_MS
      },
      (req, res) => {
        void this.handle(req, res);
      }
    );
    server.keepAliveTimeout = API_KEEPALIVE_TIMEOUT_MS;
    server.maxConnections = API_MAX_CONNECTIONS;
    server.maxRequestsPerSocket = this.d.maxRequestsPerSocket ?? API_MAX_REQUESTS_PER_SOCKET;
    server.on('connection', (sock) => {
      this.sockets.add(sock);
      sock.on('close', () => this.sockets.delete(sock));
    });
    server.on('clientError', (_err, socket) => {
      if (socket.writable) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      } else {
        socket.destroy();
      }
    });

    return new Promise((resolve, reject) => {
      const onError = (err: Error): void => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.removeListener('error', onError);
        server.on('error', (err) => this.d.log?.('error', 'API server error', { error: String(err) }));
        this.server = server;
        this.boundHost = host;
        this.boundPort = (server.address() as { port: number }).port;
        this.startedAt = this.now();
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen({ host, port, exclusive: true, ipv6Only: false });
    });
  }

  close(): Promise<void> {
    const s = this.server;
    this.server = null;
    this.boundHost = null;
    this.boundPort = null;
    if (!s) return Promise.resolve();
    return new Promise((resolve) => {
      s.close(() => resolve());
      for (const sock of this.sockets) {
        sock.destroy();
      }
      this.sockets.clear();
      s.closeAllConnections?.();
    });
  }

  // ------------------------------------------------------------------ request pipeline

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const remote = req.socket.remoteAddress ?? '';
    const c: RequestCtx = {
      requestId: randomBytes(6).toString('hex'),
      started: Date.now(),
      keyId: null,
      code: null,
      route: '(unknown)',
      via: isLoopback(remote) ? 'local' : 'lan',
      ip: remote
    };

    res.on('finish', () => this.record(req, res, c));
    res.on('close', () => {
      if (!res.writableFinished) this.record(req, res, c);
    });

    try {
      await this.pipeline(req, res, c);
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : this.internalError(err, c);
      if (!res.headersSent) {
        this.problem(res, c, apiErr);
      } else {
        res.destroy();
      }
    }
  }

  private internalError(err: unknown, c: RequestCtx): ApiError {
    this.d.log?.('error', 'Unhandled API request failure', {
      requestId: c.requestId,
      route: c.route,
      error: String((err as Error)?.stack ?? err)
    });
    return new ApiError(500, 'internal_error', 'Internal server error.');
  }

  private async pipeline(req: IncomingMessage, res: ServerResponse, c: RequestCtx): Promise<void> {
    const policy = this.d.policy();
    const method = req.method ?? 'GET';

    // LAN mode accepts private RFC1918/CGNAT/ULA/link-local sources only.
    if (policy.access === 'lan' && !isPrivateSource(c.ip)) {
      throw new ApiError(403, 'forbidden_network', 'Only private network sources are allowed.');
    }

    // No CORS support; OPTIONS preflights are always rejected.
    if (method === 'OPTIONS') {
      throw new ApiError(403, 'origin_forbidden', 'CORS and OPTIONS requests are not supported.');
    }

    const hostPolicy: HostPolicy = {
      port: policy.port,
      local: policy.localNames,
      public: policy.publicHosts,
      machineName: policy.access === 'lan' ? policy.machineName : null
    };
    const verdict = checkHost(req.headers.host, hostPolicy);
    if (!verdict.ok) {
      throw new ApiError(421, 'misdirected_request', 'Unrecognized Host header.');
    }

    if (verdict.via === 'public') {
      if (!isLoopback(c.ip)) {
        throw new ApiError(
          421,
          'misdirected_request',
          'Public Host headers are only accepted from loopback tunnel peers.'
        );
      }
      c.via = 'tunnel';
      const cf = req.headers['cf-connecting-ip'];
      const cfTrimmed = typeof cf === 'string' ? cf.trim() : '';
      if (cfTrimmed && net.isIP(cfTrimmed) !== 0) {
        c.ip = normalizeIp(cfTrimmed);
      }
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://placeholder');
    } catch {
      throw new ApiError(400, 'invalid_request', 'Malformed request URL.');
    }

    const base =
      verdict.via === 'public'
        ? `https://${req.headers.host}`
        : `http://${req.headers.host}`;

    const oauth = this.oauthHttp();

    // Reject browser Origin headers on all API routes; permit only same-origin OAuth consent POST.
    if (req.headers.origin !== undefined) {
      const sameOriginConsent =
        Boolean(oauth) &&
        url.pathname === '/oauth/authorize' &&
        method === 'POST' &&
        originOf(req.headers.origin) === originOf(base);
      if (!sameOriginConsent) {
        throw new ApiError(
          403,
          'origin_forbidden',
          'Browser Origin header is not allowed on API requests.'
        );
      }
    }

    // Dispatch OAuth 2.1 endpoints before API key auth (rate-limited by client IP).
    if (oauth && isOAuthPath(url.pathname)) {
      c.route = `oauth ${url.pathname}`;
      const oauthBucket: ApiBucket =
        url.pathname === '/oauth/authorize' ||
        (method === 'POST' &&
          (url.pathname === '/oauth/register' ||
            url.pathname === '/oauth/token' ||
            url.pathname === '/oauth/revoke'))
          ? 'create'
          : 'read';
      this.takeSubject(`oauth:${c.ip}`, oauthBucket);
      if (method === 'POST' && url.pathname === '/oauth/register') {
        this.takeSubject(`oauth-reg:${c.ip}`, 'oauthRegister');
        this.takeSubject('oauth-reg:global', 'oauthRegisterGlobal');
      }
      const handled = await oauth.handle(req, res, url, base, (r, s, max) =>
        this.readBody(r, s, max, 'body_too_large', 'Request body too large.')
      );
      if (handled) return;
    }

    // Match route (prefer a template accepting this HTTP method when paths overlap, e.g. /v1/employees/import).
    const fits = ROUTES.filter((r) => r.match.test(url.pathname));
    const route = fits.find((r) => r.methods.includes(method)) ?? fits[0];
    let key: KeyCtx | null = null;
    if (route) c.route = route.template;

    if (!route || route.auth !== 'none') {
      const isSigned =
        route?.auth === 'key-or-signature' &&
        req.headers.authorization === undefined &&
        url.searchParams.has('sig');
      if (!isSigned) {
        key = await this.authenticateRequest(req, res, c, base, oauth);
        c.keyId = key.id;
      }
    }

    if (!route) {
      throw new ApiError(404, 'not_found', 'Endpoint not found; see GET /v1/openapi.json.');
    }
    if (!route.methods.includes(method)) {
      res.setHeader('Allow', route.methods.join(', '));
      throw new ApiError(
        405,
        'method_not_allowed',
        `Method ${method} is not allowed; use ${route.methods.join(', ')}.`
      );
    }

    const parts = route.match.exec(url.pathname);
    const id = decodePathPart(parts?.[1]);

    if (isStaffRoute(route.template)) {
      return this.handleStaffRoute(req, res, c, {
        template: route.template,
        method,
        url,
        base,
        key,
        id,
        sub: decodePathPart(parts?.[2])
      });
    }

    return this.handleCoreRoute(req, res, c, {
      template: route.template,
      method,
      url,
      base,
      key,
      id
    });
  }

  // ------------------------------------------------------------------ core REST + MCP routes

  private async handleCoreRoute(
    req: IncomingMessage,
    res: ServerResponse,
    c: RequestCtx,
    r: {
      template: string;
      method: string;
      url: URL;
      base: string;
      key: KeyCtx | null;
      id: string;
    }
  ): Promise<void> {
    const { template, method, url, base, key, id } = r;

    switch (template) {
      case '/v1/health': {
        const self = req.headers[SELFCHECK_HEADER];
        const isSelfCheck = Boolean(
          this.d.selfCheckToken &&
            typeof self === 'string' &&
            sameSecret(self, this.d.selfCheckToken)
        );
        if (isSelfCheck) {
          c.logged = true;
        } else {
          this.takeSubject(`public:${c.ip}`, 'publicRead');
        }
        return this.sendJson(
          res,
          200,
          {
            ok: true,
            instance_id: this.d.instanceId,
            version: this.d.version ?? '0.1.0',
            uptime_ms: Math.max(0, this.now() - this.startedAt)
          },
          method === 'HEAD'
        );
      }

      case '/v1/openapi.json':
        this.takeSubject(`public:${c.ip}`, 'publicRead');
        return this.sendJson(res, 200, this.d.openapi());

      case '/v1/status':
        this.take(key!, 'read');
        return this.sendJson(res, 200, this.d.service.status(key!));

      case '/v1/jobs': {
        if (method === 'POST') {
          this.d.service.requireScope(key!, 'generate');
          this.take(key!, 'create');
          const idem = checkIdempotencyKey(req.headers['idempotency-key']);
          const waitS = parseOptionalWait(url.searchParams.get('wait'), API_WAIT_MAX_S);
          const { value, bytes } = await this.readJsonSized(
            req,
            res,
            API_CHAT_JSON_MAX_BYTES,
            'JSON body exceeds 256 KiB.'
          );
          if (bytes > API_JSON_MAX_BYTES && (value as { kind?: unknown } | null)?.kind !== 'chat') {
            throw new ApiError(413, 'body_too_large', 'JSON body exceeds 64 KiB.');
          }
          const { body, idem: idemKey } = bodyRequestId(value, idem);
          const gone = disconnectSignal(res);
          try {
            const created = await this.d.service.createMediaJobs(
              key!,
              body,
              idemKey,
              waitS,
              gone.signal
            );
            if (res.destroyed) return;
            res.setHeader('Location', `/v1/jobs/${created.jobs[0].id}`);
            if (created.replayed) res.setHeader('Idempotent-Replayed', 'true');
            const payload =
              created.warnings && created.warnings.length > 0
                ? { jobs: created.jobs, warnings: created.warnings }
                : { jobs: created.jobs };
            return this.sendJson(res, 202, payload);
          } finally {
            gone.dispose();
          }
        }
        this.take(key!, 'read');
        const limit = parseIntParam(
          url.searchParams.get('limit'),
          'limit',
          1,
          API_LIST_MAX,
          API_LIST_DEFAULT
        );
        const page = this.d.service.listJobs(key!, {
          status: url.searchParams.get('status') ?? undefined,
          limit,
          cursor: url.searchParams.get('cursor') ?? undefined
        });
        return this.sendJson(res, 200, page);
      }

      case '/v1/jobs/{id}': {
        this.take(key!, 'read');
        const waitS = parseOptionalWait(url.searchParams.get('wait'), API_WAIT_MAX_S);
        const av = url.searchParams.get('after_version');
        if (av !== null && !/^\d{1,15}$/.test(av)) {
          throw new ApiError(400, 'invalid_request', '`after_version` must be a non-negative integer.', {
            errors: [{ path: 'after_version', message: 'Invalid integer' }]
          });
        }
        const gone = disconnectSignal(res);
        try {
          const job = await this.d.service.getJob(key!, id, waitS, gone.signal, {
            afterVersion: av === null ? null : Number(av)
          });
          if (res.destroyed) return;
          return this.sendJson(res, 200, job);
        } finally {
          gone.dispose();
        }
      }

      case '/v1/jobs/{id}/cancel':
        this.d.service.requireScope(key!, 'generate');
        this.take(key!, 'read');
        await this.drain(req, res, API_JSON_MAX_BYTES);
        return this.sendJson(res, 200, this.d.service.cancelJob(key!, id));

      case '/v1/references': {
        this.d.service.requireScope(key!, 'generate');
        this.take(key!, 'upload');
        const ct = String(req.headers['content-type'] ?? '').toLowerCase();
        if (
          ct &&
          !/^(image\/(png|jpeg|webp)|video\/mp4|application\/octet-stream|text\/(csv|plain|markdown)|application\/(json|pdf))\b/.test(
            ct
          )
        ) {
          throw new ApiError(
            415,
            'unsupported_media_type',
            'Supported uploads are PNG, JPEG, WEBP, MP4, or CSV/TXT/MD/JSON/PDF raw file bytes.'
          );
        }
        let fileName = '';
        const xf = req.headers['x-file-name'];
        if (typeof xf === 'string' && xf) {
          try {
            fileName = decodeURIComponent(xf).slice(0, 300);
          } catch {
            throw new ApiError(400, 'invalid_request', 'X-File-Name must be valid percent-encoded UTF-8.');
          }
        }
        const bytes = await this.readBody(
          req,
          res,
          API_UPLOAD_MAX_BYTES,
          'upload_too_large',
          'Upload exceeds maximum size of 20 MiB.'
        );
        if (!bytes.length) {
          throw new ApiError(400, 'invalid_request', 'Request body must not be empty.');
        }
        const out = await this.d.service.uploadReference(key!, bytes, fileName, ct || undefined);
        return this.sendJson(res, 201, out);
      }

      case '/v1/assets/{id}':
        this.d.service.requireScope(key!, 'generate');
        this.take(key!, 'read');
        await this.drain(req, res, API_JSON_MAX_BYTES);
        return this.sendJson(res, 200, await this.d.service.trashOutput(key!, id));

      case '/v1/assets/{id}/content': {
        let asset: ReturnType<ApiService['resolveAssetDownload']>;
        if (key) {
          this.take(key, 'read');
          asset = this.d.service.resolveAssetDownload(id, { ctx: key });
        } else {
          this.takeSubject(`sig:${c.ip}`, 'read');
          const sig = url.searchParams.get('sig') ?? '';
          if (!sig) {
            throw new ApiError(
              403,
              'download_expired',
              'Download link is invalid or expired; request the job or task again for a fresh link.'
            );
          }
          try {
            asset = this.d.service.resolveAssetDownload(id, { sig });
          } catch (err) {
            if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
              this.chargeAuthFailure(res, c);
              await this.sleepAuthFailDelay();
            }
            throw err;
          }
          c.keyId = asset.keyId;
          this.takeSubject(asset.keyId, 'read');
        }
        if (this.d.dataDir && !isPathInsideDir(asset.path, this.d.dataDir)) {
          throw new ApiError(
            403,
            'invalid_request',
            'Asset file path is outside the allowed data directory.'
          );
        }
        return this.sendFile(
          req,
          res,
          asset.path,
          asset.mime,
          asset.sha256,
          asset.filename,
          method === 'HEAD'
        );
      }

      case '/v1/assets/{id}/extend': {
        this.d.service.requireScope(key!, 'generate');
        this.take(key!, 'create');
        const idem = checkIdempotencyKey(req.headers['idempotency-key']);
        const waitS = parseOptionalWait(url.searchParams.get('wait'), API_WAIT_MAX_S);
        const raw = await this.readJson(req, res);
        const { body, idem: idemKey } = bodyRequestId(raw, idem);
        const gone = disconnectSignal(res);
        try {
          const out = await this.d.service.extendFromAsset(
            key!,
            id,
            body,
            idemKey,
            waitS,
            gone.signal
          );
          if (res.destroyed) return;
          res.setHeader('Location', `/v1/extend-chains/${out.chain.id}`);
          if (out.replayed) res.setHeader('Idempotent-Replayed', 'true');
          return this.sendJson(res, 202, { chain: out.chain, jobs: out.jobs });
        } finally {
          gone.dispose();
        }
      }

      case '/v1/conversations/{id}':
        this.take(key!, 'read');
        return this.sendJson(res, 200, this.d.service.getConversation(key!, id));

      case '/v1/conversations/{id}/extend': {
        this.d.service.requireScope(key!, 'generate');
        this.take(key!, 'create');
        const idem = checkIdempotencyKey(req.headers['idempotency-key']);
        const waitS = parseOptionalWait(url.searchParams.get('wait'), API_WAIT_MAX_S);
        const raw = await this.readJson(req, res);
        const { body, idem: idemKey } = bodyRequestId(raw, idem);
        const gone = disconnectSignal(res);
        try {
          const out = await this.d.service.extendFromConversation(
            key!,
            id,
            body,
            idemKey,
            waitS,
            gone.signal
          );
          if (res.destroyed) return;
          res.setHeader('Location', `/v1/extend-chains/${out.chain.id}`);
          if (out.replayed) res.setHeader('Idempotent-Replayed', 'true');
          return this.sendJson(res, 202, { chain: out.chain, jobs: out.jobs });
        } finally {
          gone.dispose();
        }
      }

      case '/v1/extend-chains/{id}': {
        this.take(key!, 'read');
        const waitS = parseOptionalWait(url.searchParams.get('wait'), API_WAIT_MAX_S);
        const gone = disconnectSignal(res);
        try {
          const chain = await this.d.service.getExtendChain(key!, id, waitS, gone.signal);
          if (res.destroyed) return;
          return this.sendJson(res, 200, chain);
        } finally {
          gone.dispose();
        }
      }

      case '/v1/extend-chains/{id}/cancel':
        this.d.service.requireScope(key!, 'generate');
        this.take(key!, 'read');
        await this.drain(req, res, API_JSON_MAX_BYTES);
        return this.sendJson(res, 200, this.d.service.cancelExtendChain(key!, id));

      case '/mcp': {
        const gone = disconnectSignal(res);
        const body =
          method === 'POST'
            ? await this.readBody(
                req,
                res,
                API_MCP_MAX_BYTES,
                'body_too_large',
                'MCP request body exceeds 12 MiB.'
              )
            : Buffer.alloc(0);
        try {
          const out = await this.d.mcp.handle({
            method,
            headers: req.headers,
            body,
            ctx: key!,
            base,
            signal: gone.signal
          });
          if (out.logCode) c.code = out.logCode;
          if (res.destroyed) return;
          for (const [k, v] of Object.entries(out.headers ?? {})) {
            res.setHeader(k, v);
          }
          if (out.json === undefined) {
            this.applySecurityHeaders(res);
            res.writeHead(out.status);
            res.end();
            return;
          }
          return this.sendJson(res, out.status, out.json);
        } finally {
          gone.dispose();
        }
      }
    }

    throw new ApiError(404, 'not_found', 'Endpoint not found.');
  }

  // ------------------------------------------------------------------ staff & task routes

  private async handleStaffRoute(
    req: IncomingMessage,
    res: ServerResponse,
    c: RequestCtx,
    r: {
      template: string;
      method: string;
      url: URL;
      base: string;
      key: KeyCtx | null;
      id: string;
      sub: string;
    }
  ): Promise<void> {
    const staff = this.d.staff;
    if (!staff) {
      throw new ApiError(404, 'not_found', 'Endpoint not found; see GET /v1/openapi.json.');
    }
    const { template, method, url, id, sub } = r;
    const q = url.searchParams;

    // Signed-URL-capable export route is handled before requiring a bearer KeyCtx.
    if (template === '/v1/employees/{ref}/export') {
      const snapshot = q.get('snapshot');
      let zip: Awaited<ReturnType<StaffApi['exportZip']>>;
      if (r.key) {
        this.d.service.requireScope(r.key, 'staff');
        this.take(r.key, 'read');
        zip = await staff.exportZip(id, { ctx: r.key }, snapshot);
      } else {
        this.takeSubject(`sig:${c.ip}`, 'read');
        const sig = q.get('sig') ?? '';
        if (!sig) {
          throw new ApiError(
            403,
            'download_expired',
            'Export download link is invalid or expired; request a new export link.'
          );
        }
        try {
          zip = await staff.exportZip(
            id,
            { sig },
            snapshot,
            (verifiedKeyId) => {
              c.keyId = verifiedKeyId;
              this.takeSubject(verifiedKeyId, 'read');
            }
          );
        } catch (err) {
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            this.chargeAuthFailure(res, c);
            await this.sleepAuthFailDelay();
          }
          throw err;
        }
      }
      if (res.destroyed) return;
      const safeName = zip.fileName.replace(/[^A-Za-z0-9._-]/g, '_');
      return this.sendBytes(res, 200, Buffer.from(zip.bytes), 'application/zip', {
        'Content-Disposition': `attachment; filename="${safeName}"`
      });
    }

    const key = r.key!;
    const need = (scope: ApiScope, bucket: ApiBucket): void => {
      this.d.service.requireScope(key, scope);
      this.take(key, bucket);
    };
    const noBody = (): Promise<void> => this.drain(req, res, API_JSON_MAX_BYTES);

    switch (template) {
      case '/v1/employees': {
        if (method === 'GET') {
          need('read', 'read');
          return this.sendJson(res, 200, staff.listEmployees(key));
        }
        need('staff', 'create');
        const body = assertObject(await this.readJson(req, res));
        const out = await staff.createEmployee(key, body);
        res.setHeader('Location', `/v1/employees/${out.employee.id}`);
        return this.sendJson(res, 201, out);
      }

      case '/v1/employees/import': {
        need('staff', 'upload');
        const zip = await this.readBody(
          req,
          res,
          API_IMPORT_MAX_BYTES,
          'upload_too_large',
          'ZIP archive exceeds maximum size of 80 MiB.'
        );
        if (!zip.length) {
          throw new ApiError(400, 'invalid_request', 'Request body must contain ZIP bytes.');
        }
        const out = staff.importZip(key, zip, q.get('name'));
        res.setHeader('Location', `/v1/employees/${out.employee.id}`);
        return this.sendJson(res, 201, out);
      }

      case '/v1/employees/{ref}': {
        if (method === 'GET') {
          need('read', 'read');
          return this.sendJson(res, 200, staff.getEmployee(key, id));
        }
        need('staff', 'create');
        if (method === 'PATCH') {
          const body = assertObject(await this.readJson(req, res));
          return this.sendJson(res, 200, staff.updateEmployee(key, id, body));
        }
        // DELETE: confirm_name via query param or JSON body.
        let confirm = q.get('confirm_name');
        const hasBody =
          Number(req.headers['content-length'] ?? 0) > 0 ||
          req.headers['transfer-encoding'] !== undefined;
        if (confirm === null && hasBody) {
          const obj = assertObject(await this.readJson(req, res));
          assertOnlyKeys(obj, new Set(['confirm_name']));
          if (typeof obj.confirm_name !== 'string') {
            throw new ApiError(400, 'invalid_request', '`confirm_name` must be a string.', {
              errors: [{ path: 'confirm_name', message: 'Must be a string' }]
            });
          }
          confirm = obj.confirm_name;
        } else {
          await noBody();
        }
        return this.sendJson(res, 200, staff.deleteEmployee(key, id, confirm ?? ''));
      }

      case '/v1/employees/{ref}/sync': {
        need('staff', 'create');
        await noBody();
        const out = await staff.syncEmployee(key, id);
        if (res.destroyed) return;
        return this.sendJson(res, 200, out);
      }

      case '/v1/employees/{ref}/files':
        need('staff', 'read');
        return this.sendJson(res, 200, staff.listFiles(key, id));

      case '/v1/employees/{ref}/files/{path}': {
        if (method === 'PUT') {
          need('staff', 'upload');
          const bytes = await this.readBody(
            req,
            res,
            PROFILE_FILE_MAX,
            'upload_too_large',
            `Profile file exceeds maximum size of ${PROFILE_FILE_MAX / (1024 * 1024)} MiB.`
          );
          const out = await staff.writeFile(key, id, sub, { rawBytes: bytes });
          if (res.destroyed) return;
          return this.sendJson(res, 200, out);
        }
        need('staff', 'read');
        const file = staff.readFile(key, id, sub);
        return this.sendBytes(
          res,
          200,
          file.bytes,
          profileMime(file.path),
          { ETag: `"${file.sha256}"` },
          method === 'HEAD'
        );
      }

      case '/v1/employees/{ref}/snapshots':
        need('staff', 'read');
        return this.sendJson(res, 200, staff.listSnapshots(key, id));

      case '/v1/employees/{ref}/snapshots/{id}/restore': {
        need('staff', 'create');
        await noBody();
        const out = await staff.restoreSnapshot(key, id, sub);
        if (res.destroyed) return;
        return this.sendJson(res, 200, out);
      }

      case '/v1/employees/{ref}/account': {
        need('staff', 'create');
        if (method === 'DELETE') {
          await noBody();
          const out = await staff.setAccount(key, id, null);
          if (res.destroyed) return;
          return this.sendJson(res, 200, out);
        }
        const obj = assertObject(await this.readJson(req, res));
        assertOnlyKeys(obj, new Set(['account', 'mode']));
        if (typeof obj.account !== 'string' || !obj.account.trim()) {
          throw new ApiError(400, 'invalid_request', '`account` must be a non-empty string.', {
            errors: [{ path: 'account', message: 'Required string' }]
          });
        }
        if (obj.mode !== undefined && obj.mode !== 'merge' && obj.mode !== 'clean') {
          throw new ApiError(400, 'invalid_request', '`mode` must be "merge" or "clean".', {
            errors: [{ path: 'mode', message: 'Must be merge or clean' }]
          });
        }
        const out = await staff.setAccount(
          key,
          id,
          obj.account,
          obj.mode as 'merge' | 'clean' | undefined
        );
        if (res.destroyed) return;
        return this.sendJson(res, 200, out);
      }

      case '/v1/employees/{ref}/swaps':
        need('staff', 'read');
        return this.sendJson(res, 200, staff.listSwaps(key, id));

      case '/v1/employees/{ref}/swaps/{id}/retry':
      case '/v1/employees/{ref}/swaps/{id}/undo': {
        need('staff', 'create');
        await noBody();
        const out = template.endsWith('/retry')
          ? await staff.retrySwap(key, id, sub)
          : await staff.undoSwap(key, id, sub);
        if (res.destroyed) return;
        return this.sendJson(res, 200, out);
      }

      case '/v1/employees/{ref}/export-link':
        need('staff', 'read');
        await noBody();
        return this.sendJson(res, 200, staff.createExportLink(key, id, q.get('snapshot')));

      case '/v1/accounts':
        need('staff', 'read');
        return this.sendJson(res, 200, staff.listAccounts(key));

      case '/v1/tasks': {
        if (method === 'GET') {
          need('read', 'read');
          const limit = parseIntParam(q.get('limit'), 'limit', 1, API_LIST_MAX, API_LIST_DEFAULT);
          return this.sendJson(
            res,
            200,
            staff.listTasks(key, {
              employee: q.get('employee'),
              status: q.get('status'),
              before: q.get('before'),
              limit
            })
          );
        }
        need('generate', 'create');
        const headerIdem = checkIdempotencyKey(req.headers['idempotency-key']);
        const waitS = parseOptionalWait(q.get('wait'), TASK_WAIT_MAX_S);
        const { value } = await this.readJsonSized(
          req,
          res,
          API_CHAT_JSON_MAX_BYTES,
          'JSON body exceeds 256 KiB.'
        );
        const { body, idem } = bodyRequestId(value, headerIdem);
        const gone = disconnectSignal(res);
        try {
          const out = await staff.createTask(key, body, idem, waitS, gone.signal);
          if (res.destroyed) return;
          res.setHeader('Location', `/v1/tasks/${out.task.id}`);
          if (out.replayed) res.setHeader('Idempotent-Replayed', 'true');
          const payload =
            out.timed_out !== undefined
              ? { task: out.task, timed_out: out.timed_out }
              : { task: out.task };
          return this.sendJson(res, out.replayed ? 200 : 201, payload);
        } finally {
          gone.dispose();
        }
      }

      case '/v1/tasks/{code}':
        need('read', 'read');
        return this.sendJson(res, 200, staff.getTask(key, id));

      case '/v1/tasks/{code}/wait': {
        need('read', 'read');
        const seconds = parseIntParam(
          q.get('timeout'),
          'timeout',
          0,
          TASK_WAIT_MAX_S,
          TASK_WAIT_DEFAULT_S
        );
        const gone = disconnectSignal(res);
        try {
          const out = await staff.waitTask(key, id, seconds, gone.signal);
          if (res.destroyed) return;
          return this.sendJson(res, 200, out);
        } finally {
          gone.dispose();
        }
      }

      case '/v1/tasks/{code}/messages': {
        need('generate', 'create');
        const { value } = await this.readJsonSized(
          req,
          res,
          API_CHAT_JSON_MAX_BYTES,
          'JSON body exceeds 256 KiB.'
        );
        const obj = assertObject(value);
        assertOnlyKeys(obj, new Set(['message']));
        if (typeof obj.message !== 'string') {
          throw new ApiError(400, 'invalid_request', '`message` must be a string.', {
            errors: [{ path: 'message', message: 'Required string' }]
          });
        }
        const out = await staff.replyTask(key, id, obj.message);
        if (res.destroyed) return;
        return this.sendJson(res, 200, out);
      }

      case '/v1/tasks/{code}/cancel':
        need('generate', 'read');
        await noBody();
        return this.sendJson(res, 200, staff.cancelTask(key, id));

      case '/v1/tasks/{code}/rerun':
        need('generate', 'create');
        await noBody();
        return this.sendJson(res, 200, staff.rerunTask(key, id));
    }

    throw new ApiError(404, 'not_found', 'Endpoint not found.');
  }

  // ------------------------------------------------------------------ auth, rate limits & I/O

  private async sleepAuthFailDelay(): Promise<void> {
    const delayMs = this.d.failDelayMs ?? API_AUTH_FAIL_DELAY_MS;
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  private chargeAuthFailure(res: ServerResponse, c: RequestCtx): void {
    res.setHeader('Connection', 'close');
    this.takeSubject(`authfail:${c.ip}`, 'authfail');
    this.takeSubject('authfail:global', 'authfailGlobal');
  }

  private async authenticateRequest(
    req: IncomingMessage,
    res: ServerResponse,
    c: RequestCtx,
    base: string,
    oauth: OAuthHttp | null
  ): Promise<KeyCtx> {
    const token = bearerToken(req.headers.authorization);
    const key = token ? this.d.authenticate(token, base) : null;
    if (key) return key;

    this.chargeAuthFailure(res, c);
    await this.sleepAuthFailDelay();
    c.code = 'invalid_api_key';
    if (oauth) {
      c.challenge = oauth.challenge(base, token ? 'invalid_token' : 'missing_token');
    }
    throw new ApiError(
      401,
      'invalid_api_key',
      token
        ? 'API key or access token is invalid or revoked.'
        : 'Missing Authorization: Bearer token.'
    );
  }

  private take(key: KeyCtx, bucket: ApiBucket): void {
    this.takeSubject(key.id, bucket);
  }

  private takeSubject(subject: string, bucket: ApiBucket): void {
    this.d.limiter.consumeOrThrow(subject, bucket, this.now());
  }

  private async readJsonSized(
    req: IncomingMessage,
    res: ServerResponse,
    max: number,
    detail: string
  ): Promise<{ value: unknown; bytes: number }> {
    const ct = String(req.headers['content-type'] ?? '').toLowerCase();
    if (!ct.startsWith('application/json')) {
      throw new ApiError(415, 'unsupported_media_type', 'Content-Type must be application/json.');
    }
    const buf = await this.readBody(req, res, max, 'body_too_large', detail);
    if (!buf.length) {
      throw new ApiError(400, 'invalid_request', 'Request body must not be empty.');
    }
    try {
      return { value: JSON.parse(buf.toString('utf8')), bytes: buf.length };
    } catch {
      throw new ApiError(400, 'invalid_request', 'Request body is not valid JSON.');
    }
  }

  private async readJson(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    const { value } = await this.readJsonSized(
      req,
      res,
      API_JSON_MAX_BYTES,
      'JSON body exceeds 64 KiB.'
    );
    return value;
  }

  private readBody(
    req: IncomingMessage,
    res: ServerResponse | null,
    max: number,
    code: 'upload_too_large' | 'body_too_large',
    detail: string
  ): Promise<Buffer> {
    const tooBig = (): ApiError => new ApiError(413, code, detail);
    const drainCap = max * 2;
    const declared = Number(req.headers['content-length'] ?? Number.NaN);
    if (Number.isFinite(declared) && declared > drainCap) {
      res?.setHeader('Connection', 'close');
      req.resume();
      return Promise.reject(tooBig());
    }

    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      const fail = (err: unknown): void => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      req.on('data', (chunk: Buffer) => {
        if (settled) return;
        size += chunk.length;
        if (size > drainCap) {
          res?.setHeader('Connection', 'close');
          req.pause();
          fail(tooBig());
          return;
        }
        if (size <= max) {
          chunks.push(chunk);
        } else {
          chunks.length = 0;
        }
      });
      req.on('end', () => {
        if (settled) return;
        if (size > max) {
          res?.setHeader('Connection', 'close');
          fail(tooBig());
          return;
        }
        settled = true;
        resolve(Buffer.concat(chunks));
      });
      req.on('error', (err) => fail(err));
    });
  }

  private async drain(req: IncomingMessage, res: ServerResponse, max: number): Promise<void> {
    await this.readBody(req, res, max, 'body_too_large', 'Request body too large.');
  }

  private applySecurityHeaders(res: ServerResponse): void {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      res.setHeader(k, v);
    }
  }

  private sendJson(res: ServerResponse, status: number, body: unknown, headOnly = false): void {
    const data = Buffer.from(JSON.stringify(body), 'utf8');
    this.applySecurityHeaders(res);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(data.length)
    });
    res.end(headOnly ? undefined : data);
  }

  private sendBytes(
    res: ServerResponse,
    status: number,
    data: Buffer,
    mime: string,
    headers: Record<string, string> = {},
    headOnly = false
  ): void {
    this.applySecurityHeaders(res);
    for (const [k, v] of Object.entries(headers)) {
      res.setHeader(k, v);
    }
    res.writeHead(status, {
      'Content-Type': mime,
      'Content-Length': String(data.length)
    });
    res.end(headOnly ? undefined : data);
  }

  private problem(res: ServerResponse, c: RequestCtx, err: ApiError): void {
    c.code = err.code;
    if (err.status === 401) {
      res.setHeader('WWW-Authenticate', c.challenge ?? 'Bearer realm="rj-musmul"');
      res.setHeader('Connection', 'close');
    }
    if (typeof err.retryAfter === 'number' && err.retryAfter > 0) {
      res.setHeader('Retry-After', String(err.retryAfter));
    }
    const data = Buffer.from(JSON.stringify(toProblem(err, c.requestId)), 'utf8');
    this.applySecurityHeaders(res);
    res.setHeader('X-Request-Id', c.requestId);
    res.writeHead(err.status, {
      'Content-Type': 'application/problem+json; charset=utf-8',
      'Content-Length': String(data.length)
    });
    res.end(data);
  }

  private sendFile(
    req: IncomingMessage,
    res: ServerResponse,
    file: string,
    mime: string,
    sha256: string,
    filename: string,
    headOnly: boolean
  ): void {
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      throw new ApiError(410, 'asset_gone', 'File was moved or deleted from disk.');
    }

    const etag = `"${sha256}"`;
    this.applySecurityHeaders(res);
    res.setHeader('ETag', etag);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mime);

    const baseName = path.basename(filename || file);
    const ascii = baseName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(baseName)}`
    );

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }

    const size = st.size;
    let start = 0;
    let end = size - 1;
    let status = 200;
    const range = req.headers.range;
    if (typeof range === 'string' && range.startsWith('bytes=') && !range.includes(',')) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (m[1] === '' && m[2] === '')) {
        res.setHeader('Content-Range', `bytes */${size}`);
        res.writeHead(416);
        res.end();
        return;
      }
      if (m[1] === '') {
        const suffixLen = Number(m[2]);
        if (suffixLen === 0) {
          res.setHeader('Content-Range', `bytes */${size}`);
          res.writeHead(416);
          res.end();
          return;
        }
        start = Math.max(0, size - suffixLen);
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
      }
      if (size === 0 || start >= size || start > end) {
        res.setHeader('Content-Range', `bytes */${size}`);
        res.writeHead(416);
        res.end();
        return;
      }
      status = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }

    if (size === 0) {
      res.writeHead(status, { 'Content-Length': '0' });
      res.end();
      return;
    }

    res.writeHead(status, { 'Content-Length': String(end - start + 1) });
    if (headOnly) {
      res.end();
      return;
    }

    const stream = fs.createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  private shouldLogRequest(status: number, route: string): boolean {
    const isNoisyStatus = status === 401 || status === 421 || status === 429;
    const isPublicRead =
      (route === '/v1/health' || route === '/v1/openapi.json') && status === 200;
    if (!isNoisyStatus && !isPublicRead) {
      return true;
    }
    const sampleKey = isNoisyStatus ? `${status}:${route}` : route;
    const count = this.logSamples.get(sampleKey) ?? 0;
    if (!this.logSamples.has(sampleKey) && this.logSamples.size >= API_LOG_SAMPLE_MAX_KEYS) {
      const oldest = this.logSamples.keys().next().value;
      if (oldest !== undefined) this.logSamples.delete(oldest);
    }
    this.logSamples.set(sampleKey, count + 1);
    return count % API_LOG_SAMPLE_EVERY === 0;
  }

  private record(req: IncomingMessage, res: ServerResponse, c: RequestCtx): void {
    if (c.logged) return;
    c.logged = true;
    const status = res.writableFinished ? res.statusCode : 499;
    if (!this.shouldLogRequest(status, c.route)) {
      return;
    }
    try {
      this.d.store.insertRequest({
        ts: this.now(),
        keyId: c.keyId,
        method: req.method ?? '?',
        route: c.route,
        status,
        durationMs: Date.now() - c.started,
        code: c.code,
        ipMasked: maskIp(c.ip) || null,
        via: c.via
      });
    } catch (err) {
      this.d.log?.('warn', 'Failed to record API request log', { error: String(err) });
    }
  }
}
