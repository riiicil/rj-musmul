// Lifecycle coordinator for the RJ Musmul Agent API:
// - Persists non-secret config in SQLite `settings` table (off by default on boot)
// - Persists secrets in AsyncVault (api_signing_secret, api_oauth_jwk, api_tunnel_token)
// - Coordinates ApiStore, OAuthStore, OAuthService, OAuthHttp, ApiService, StaffApi,
//   McpHandler, TunnelManager, ApiServer, and RateLimiter
// Pure TypeScript / Node built-ins only; English-only; zero native emoji.

import { randomBytes } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import type { SqliteDatabase } from '../storage/db';
import type { EmployeeService } from '../workforce/employeeService';
import type { StudioCoordinator } from '../workforce/studioCoordinator';
import type { TaskService } from '../workforce/taskService';
import { McpHandler } from './mcp';
import {
  OAuthHttp,
  OAuthService,
  OAuthStore,
  createEphemeralKeyPair,
  loadOrCreateKeyPair,
  type ClientView,
  type ConsentView,
  type KeyPair,
  type SecretStore
} from './oauth';
import { openApiDocument } from './openapi';
import { ApiServer, type ServerPolicy } from './server';
import { ApiService, StaffApi, type ApiAccountSummary } from './service';
import { ApiStore, keyView } from './store';
import { TUNNEL_HOST_RE, TunnelManager, currentTunnelBinary, type TunnelDeps } from './tunnel';
import {
  API_BUCKETS,
  API_DEFAULT_PORT,
  API_KEY_MAX_ACTIVE,
  API_KEY_NAME_MAX,
  API_KEY_TOUCH_MS,
  API_PORT_MAX,
  API_PORT_MIN,
  LOOPBACK_NAMES,
  RateLimiter,
  generateApiKey,
  isApiScope,
  isPrivateSource,
  type ApiAccess,
  type ApiBucket,
  type ApiKeyView,
  type ApiRequestLog,
  type ApiScope,
  type KeyCtx,
  type TunnelStatus
} from './types';

// ------------------------------------------------------------------ config & vault keys

export type ApiTunnelMode = 'off' | 'quick' | 'named';

export const API_SETTING_KEYS = {
  enabled: 'api_enabled',
  port: 'api_port',
  access: 'api_access',
  tunnelMode: 'api_tunnel_mode',
  tunnelHostname: 'api_tunnel_hostname'
} as const;

export const API_VAULT_KEYS = {
  signingSecret: 'api_signing_secret',
  oauthJwk: 'api_oauth_jwk',
  tunnelToken: 'api_tunnel_token'
} as const;

export interface ApiVaultLike {
  get(ref: string): Promise<string | null> | string | null;
  set(ref: string, value: string): Promise<void> | void;
  delete(ref: string): Promise<void> | void;
}

export interface ApiConfigState {
  enabled: boolean;
  port: number;
  access: ApiAccess;
  tunnelMode: ApiTunnelMode;
  tunnelHostname: string;
}

export interface ApiConfigPatch {
  enabled?: boolean;
  port?: number;
  access?: ApiAccess;
  tunnelMode?: ApiTunnelMode;
  tunnelHostname?: string;
}

export interface ApiStatusView {
  enabled: boolean;
  port: number;
  access: ApiAccess;
  tunnelMode: ApiTunnelMode;
  tunnelHostname: string;
  listening: boolean;
  localUrl: string | null;
  lanUrls: string[];
  urls: string[];
  error: string | null;
  suggestedPort: number | null;
  instanceId: string;
  tunnel: TunnelStatus;
  keys: ApiKeyView[];
  oauth: {
    clients: ClientView[];
    pending: ConsentView[];
  };
  waitsInFlight: number;
}

export interface ApiControllerDeps {
  db: SqliteDatabase;
  studio: StudioCoordinator;
  employees?: EmployeeService | null;
  tasks?: TaskService | null;
  vault: ApiVaultLike;
  accounts: () => ApiAccountSummary[];
  subscribeJobChanged?: (fn: (jobId: string) => void) => () => void;
  version: string;
  toolsDir: string;
  dataDir?: string;
  now?: () => number;
  failDelayMs?: number;
  onChange?: (status: ApiStatusView) => void;
  onOAuthConsent?: (consent: ConsentView) => void;
  log?: (
    level: 'info' | 'warn' | 'error',
    scope: string,
    msg: string,
    data?: Record<string, unknown>
  ) => void;
  tunnel?: Partial<Omit<TunnelDeps, 'onChange' | 'instanceId' | 'binDir' | 'log'>>;
  networkInterfaces?: () => ReturnType<typeof os.networkInterfaces>;
}

// ------------------------------------------------------------------ ApiController

export class ApiController {
  readonly instanceId = randomBytes(12).toString('hex');
  private readonly selfCheckToken = randomBytes(16).toString('hex');
  readonly store: ApiStore;
  readonly oauthStore: OAuthStore;
  readonly service: ApiService;
  readonly staff: StaffApi | null;
  readonly tunnel: TunnelManager;
  readonly server: ApiServer;
  private oauthService: OAuthService;
  private oauthHttp: OAuthHttp;
  private readonly limiter = new RateLimiter<ApiBucket>(API_BUCKETS);

  private signingSecretValue: string | null = null;
  private listenError: string | null = null;
  private suggestedPort: number | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly touched = new Map<string, number>();
  private pruneTimer: NodeJS.Timeout | null = null;
  private emitTimer: NodeJS.Timeout | null = null;
  private expiryTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly d: ApiControllerDeps) {
    this.store = new ApiStore(d.db);
    this.oauthStore = new OAuthStore(d.db);
    this.oauthService = this.buildOAuthService(createEphemeralKeyPair());
    this.oauthHttp = new OAuthHttp({
      svc: this.oauthService,
      log: (level, msg, data) => d.log?.(level, 'oauth', msg, data)
    });

    this.service = new ApiService({
      studio: d.studio,
      store: this.store,
      accounts: d.accounts,
      signingSecret: () => this.signingSecret(),
      isKeyActive: (keyId) => this.subject(keyId) !== null,
      now: () => this.now(),
      version: d.version,
      subject: (id) => this.subject(id),
      taskFileVisible: (assetId, who) => this.staff?.taskFileVisible(assetId, who) ?? false,
      subscribeJobChanged: d.subscribeJobChanged
    });

    this.staff =
      d.employees && d.tasks
        ? new StaffApi({
            employees: d.employees,
            tasks: d.tasks,
            studio: d.studio,
            accounts: d.accounts,
            signingSecret: () => this.signingSecret(),
            isKeyActive: (keyId) => this.subject(keyId) !== null,
            now: () => this.now(),
            subject: (id) => this.subject(id)
          })
        : null;

    const mcp = new McpHandler({
      service: this.service,
      staff: this.staff,
      version: d.version,
      take: (ctx, bucket) => this.limiter.consumeOrThrow(ctx.id, bucket, this.now())
    });

    this.server = new ApiServer({
      service: this.service,
      staff: this.staff,
      mcp,
      store: this.store,
      limiter: this.limiter,
      authenticate: (token, base) => this.authenticate(token, base),
      oauth: () => this.oauthHttp,
      policy: () => this.policy(),
      instanceId: this.instanceId,
      version: d.version,
      selfCheckToken: this.selfCheckToken,
      dataDir: d.dataDir,
      now: () => this.now(),
      openapi: () => this.getOpenApi(),
      log: (level, msg, data) => d.log?.(level, 'api', msg, data),
      failDelayMs: d.failDelayMs
    });

    this.tunnel = new TunnelManager({
      binDir: d.toolsDir,
      binary: currentTunnelBinary(),
      instanceId: this.instanceId,
      selfCheckToken: this.selfCheckToken,
      fetch: globalThis.fetch.bind(globalThis),
      ...d.tunnel,
      log: (level, msg, data) => d.log?.(level, 'tunnel', msg, data),
      onChange: () => this.emitSoon()
    });
  }

  get oauth(): OAuthService {
    return this.oauthService;
  }

  private buildOAuthService(keys: KeyPair): OAuthService {
    return new OAuthService({
      store: this.oauthStore,
      keys,
      now: () => this.now(),
      log: (level, msg, data) => this.d.log?.(level, 'oauth', msg, data),
      notify: (consent) => this.d.onOAuthConsent?.(consent),
      onChange: () => this.emitSoon()
    });
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  // ------------------------------------------------------------------ settings & vault

  private getSetting(key: string, fallback: string): string {
    const row = this.d.db.prepare('SELECT value FROM settings WHERE key=?').get(key) as
      | { value?: string }
      | undefined;
    return row?.value ?? fallback;
  }

  private setSetting(key: string, value: string): void {
    this.d.db
      .prepare(
        'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
      )
      .run(key, value);
  }

  private readConfig(): ApiConfigState {
    const enabled = this.getSetting(API_SETTING_KEYS.enabled, '0') === '1';
    const rawPort = Number(this.getSetting(API_SETTING_KEYS.port, String(API_DEFAULT_PORT)));
    const port =
      Number.isInteger(rawPort) && rawPort >= API_PORT_MIN && rawPort <= API_PORT_MAX
        ? rawPort
        : API_DEFAULT_PORT;
    const rawAccess = this.getSetting(API_SETTING_KEYS.access, 'local');
    const access: ApiAccess = rawAccess === 'lan' ? 'lan' : 'local';
    const rawTunnel = this.getSetting(API_SETTING_KEYS.tunnelMode, 'off');
    const tunnelMode: ApiTunnelMode =
      rawTunnel === 'quick' || rawTunnel === 'named' ? rawTunnel : 'off';
    const rawHost = this.getSetting(API_SETTING_KEYS.tunnelHostname, '').trim().toLowerCase();
    const tunnelHostname = rawHost && TUNNEL_HOST_RE.test(rawHost) ? rawHost : '';
    return { enabled, port, access, tunnelMode, tunnelHostname };
  }

  private async safeVaultGet(ref: string): Promise<string | null> {
    try {
      return await this.d.vault.get(ref);
    } catch {
      return null;
    }
  }

  private async safeVaultSet(ref: string, value: string): Promise<void> {
    try {
      await this.d.vault.set(ref, value);
    } catch (err) {
      this.d.log?.('warn', 'api', 'Failed to persist secret to vault', {
        ref,
        error: String(err)
      });
    }
  }

  private signingSecret(): string {
    if (!this.signingSecretValue) {
      this.signingSecretValue = randomBytes(32).toString('hex');
    }
    return this.signingSecretValue;
  }

  private async loadVaultSecrets(): Promise<void> {
    // 1. Download signing secret (32-byte random hex)
    let signing = await this.safeVaultGet(API_VAULT_KEYS.signingSecret);
    if (!signing) {
      signing = randomBytes(32).toString('hex');
      await this.safeVaultSet(API_VAULT_KEYS.signingSecret, signing);
    }
    this.signingSecretValue = signing;

    // 2. OAuth ES256 JWK keypair via loadOrCreateKeyPair bridged over AsyncVault
    const storedJwk = await this.safeVaultGet(API_VAULT_KEYS.oauthJwk);
    let generatedJwk: string | null = null;
    const syncAdapter: SecretStore = {
      get: () => storedJwk,
      set: (_key, value) => {
        generatedJwk = value;
      }
    };
    const keyPair = loadOrCreateKeyPair(syncAdapter);
    if (generatedJwk !== null) {
      await this.safeVaultSet(API_VAULT_KEYS.oauthJwk, generatedJwk);
    }
    this.oauthService = this.buildOAuthService(keyPair);
    this.oauthHttp = new OAuthHttp({
      svc: this.oauthService,
      log: (level, msg, data) => this.d.log?.(level, 'oauth', msg, data)
    });

    // 3. Optional Cloudflare named tunnel token
    const tunnelToken = await this.safeVaultGet(API_VAULT_KEYS.tunnelToken);
    this.tunnel.setHasToken(Boolean(tunnelToken));
  }

  // ------------------------------------------------------------------ lifecycle

  async init(): Promise<void> {
    this.stopped = false;
    await this.loadVaultSecrets();
    await this.tunnel.cleanupOrphan().catch(() => 'none');
    this.prune();
    this.pruneTimer = setInterval(() => this.prune(), 15 * 60_000);
    this.pruneTimer.unref?.();
    await this.apply();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    if (this.expiryTimer) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    await this.serial(async () => {
      await Promise.all([this.tunnel.stop(), this.server.close()]);
    });
  }

  killNow(): void {
    this.stopped = true;
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    if (this.expiryTimer) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    this.tunnel.killNow();
  }

  private prune(): void {
    try {
      const oauthGone = this.oauthService.prune(this.now());
      if (oauthGone > 0) {
        this.d.log?.('info', 'api', 'Pruned expired OAuth records', { removed: oauthGone });
      }
    } catch (err) {
      this.d.log?.('warn', 'api', 'OAuth prune failed', { error: String(err) });
    }
    try {
      const logGone = this.store.pruneRequests(this.now());
      if (logGone > 0) {
        this.d.log?.('info', 'api', 'Pruned old API request logs', { removed: logGone });
      }
      const replyGone = this.store.pruneReplies(this.now());
      if (replyGone > 0) {
        this.d.log?.('info', 'api', 'Pruned expired API idempotency replies', { removed: replyGone });
      }
      this.limiter.sweep(this.now());
    } catch (err) {
      this.d.log?.('warn', 'api', 'Request log prune failed', { error: String(err) });
    }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private apply(): Promise<ApiStatusView> {
    return this.serial(async () => {
      const cfg = this.readConfig();
      if (!cfg.enabled || this.stopped) {
        await Promise.all([this.tunnel.stop(), this.server.close()]);
        this.listenError = null;
        this.suggestedPort = null;
        this.emitNow();
        return this.getStatus();
      }

      const wantHost = cfg.access === 'lan' ? '::' : '127.0.0.1';
      const cur = this.server.address();
      const needsRebind =
        !cur ||
        cur.port !== cfg.port ||
        (cur.host === '127.0.0.1') !== (wantHost === '127.0.0.1');

      if (needsRebind) {
        await this.tunnel.stop();
        await this.server.close();
        this.listenError = await this.listen(wantHost, cfg.port);
      }

      if (this.server.listening && cfg.tunnelMode !== 'off') {
        const token =
          cfg.tunnelMode === 'named'
            ? (await this.safeVaultGet(API_VAULT_KEYS.tunnelToken)) ?? undefined
            : undefined;
        this.tunnel.start({
          mode: cfg.tunnelMode,
          originPort: cfg.port,
          hostname: cfg.tunnelMode === 'named' ? cfg.tunnelHostname : undefined,
          token
        });
      } else {
        await this.tunnel.stop();
      }

      this.emitNow();
      return this.getStatus();
    });
  }

  private async listen(host: string, port: number): Promise<string | null> {
    this.suggestedPort = null;
    try {
      await this.server.listen(host, port);
      this.d.log?.('info', 'api', 'Agent API listening', { host, port });
      return null;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (host === '::' && (code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL')) {
        return this.listen('0.0.0.0', port);
      }
      this.d.log?.('warn', 'api', 'Agent API failed to bind port', { host, port, code });
      if (code === 'EADDRINUSE' || code === 'EACCES') {
        this.suggestedPort = await findFreePort(host, port);
      }
      const hint = this.suggestedPort
        ? `Try free port ${this.suggestedPort}.`
        : 'Choose another port.';
      if (code === 'EADDRINUSE') {
        return `Port ${port} is already in use by another process. ${hint}`;
      }
      if (code === 'EACCES') {
        return `Permission denied binding port ${port}. ${hint}`;
      }
      return `Failed to bind port ${port} (${code ?? 'error'}).`;
    }
  }

  // ------------------------------------------------------------------ public API (IPC & tests)

  getStatus(): ApiStatusView {
    const cfg = this.readConfig();
    const addr = this.server.address();
    const tunnel = this.tunnel.getStatus();
    const localUrl = addr ? `http://127.0.0.1:${addr.port}` : null;
    const lanUrls =
      addr && cfg.access === 'lan'
        ? this.lanAddresses()
            .filter((ip) => !ip.includes(':') && isPrivateSource(ip))
            .map((ip) => `http://${ip}:${addr.port}`)
        : [];
    const urls: string[] = [];
    if (tunnel.state === 'online' && tunnel.url) urls.push(tunnel.url);
    urls.push(...lanUrls);
    if (localUrl) urls.push(localUrl);

    return {
      enabled: cfg.enabled,
      port: cfg.port,
      access: cfg.access,
      tunnelMode: cfg.tunnelMode,
      tunnelHostname: cfg.tunnelHostname,
      listening: Boolean(addr),
      localUrl,
      lanUrls,
      urls,
      error: cfg.enabled ? this.listenError : null,
      suggestedPort: cfg.enabled && this.listenError ? this.suggestedPort : null,
      instanceId: this.instanceId,
      tunnel,
      keys: this.listKeys(),
      oauth: {
        clients: this.listOAuthClients(),
        pending: this.pendingConsents()
      },
      waitsInFlight: this.service.waitsInFlight() + (this.staff?.waitsInFlight() ?? 0)
    };
  }

  async updateConfig(patch: ApiConfigPatch): Promise<ApiStatusView> {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Config patch must be an object.');
    }

    const updates: Array<[string, string]> = [];

    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') {
        throw new Error('`enabled` must be a boolean.');
      }
      updates.push([API_SETTING_KEYS.enabled, patch.enabled ? '1' : '0']);
    }

    if (patch.port !== undefined) {
      if (
        typeof patch.port !== 'number' ||
        !Number.isInteger(patch.port) ||
        patch.port < API_PORT_MIN ||
        patch.port > API_PORT_MAX
      ) {
        throw new Error(`Port must be an integer between ${API_PORT_MIN} and ${API_PORT_MAX}.`);
      }
      updates.push([API_SETTING_KEYS.port, String(patch.port)]);
    }

    if (patch.access !== undefined) {
      if (patch.access !== 'local' && patch.access !== 'lan') {
        throw new Error('Access mode must be "local" or "lan".');
      }
      updates.push([API_SETTING_KEYS.access, patch.access]);
    }

    if (patch.tunnelMode !== undefined) {
      if (
        patch.tunnelMode !== 'off' &&
        patch.tunnelMode !== 'quick' &&
        patch.tunnelMode !== 'named'
      ) {
        throw new Error('Tunnel mode must be "off", "quick", or "named".');
      }
      updates.push([API_SETTING_KEYS.tunnelMode, patch.tunnelMode]);
    }

    if (patch.tunnelHostname !== undefined) {
      if (typeof patch.tunnelHostname !== 'string') {
        throw new Error('Tunnel hostname must be a string.');
      }
      const host = patch.tunnelHostname
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '');
      if (host && !TUNNEL_HOST_RE.test(host)) {
        throw new Error('Invalid tunnel hostname (example: api.example.com).');
      }
      updates.push([API_SETTING_KEYS.tunnelHostname, host]);
    }

    for (const [k, v] of updates) {
      this.setSetting(k, v);
    }

    return this.apply();
  }

  listKeys(): ApiKeyView[] {
    return this.store.listKeys().map((k) => keyView(k));
  }

  createKey(nameRaw: string, scope: ApiScope): { key: ApiKeyView; token: string } {
    const name = String(nameRaw ?? '').trim().replace(/\s+/g, ' ');
    if (!name) {
      throw new Error('Key name is required.');
    }
    if ([...name].length > API_KEY_NAME_MAX) {
      throw new Error(`Key name must be at most ${API_KEY_NAME_MAX} characters.`);
    }
    if (!isApiScope(scope)) {
      throw new Error('Scope must be "read", "generate", or "staff".');
    }
    if (this.store.activeKeys().length >= API_KEY_MAX_ACTIVE) {
      throw new Error(
        `Maximum of ${API_KEY_MAX_ACTIVE} active API keys reached; revoke an unused key first.`
      );
    }
    if (this.store.activeNameTaken(name)) {
      throw new Error('An active API key with that name already exists.');
    }

    let generated = generateApiKey();
    while (this.store.getKey(generated.id)) {
      generated = generateApiKey();
    }

    const row = this.store.insertKey({
      id: generated.id,
      name,
      scope,
      tokenSha256: generated.tokenSha256,
      now: this.now()
    });
    this.d.log?.('info', 'api', 'API key created', { keyId: row.id, scope });
    this.emitNow();
    return { key: keyView(row), token: generated.token };
  }

  revokeKey(id: string): ApiStatusView {
    if (!this.store.revokeKey(id, this.now())) {
      throw new Error('API key not found or already revoked.');
    }
    this.limiter.forget(id);
    this.d.log?.('info', 'api', 'API key revoked', { keyId: id });
    this.emitNow();
    return this.getStatus();
  }

  recentRequests(limit = 50): ApiRequestLog[] {
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
    return this.store.recentRequests(safeLimit);
  }

  listOAuthClients(): ClientView[] {
    return this.oauthService.listClients(this.now());
  }

  revokeOAuthClient(id: string): ApiStatusView {
    this.oauthService.revokeClient(id, this.now());
    this.limiter.forget(id);
    this.emitNow();
    return this.getStatus();
  }

  pendingConsents(): ConsentView[] {
    return this.oauthService.pendingConsents(this.now());
  }

  getTunnelStatus(): TunnelStatus {
    return this.tunnel.getStatus();
  }

  async setTunnelToken(token: string): Promise<ApiStatusView> {
    const cleaned = String(token ?? '').trim();
    if (cleaned.length < 20 || cleaned.length > 4096 || /\s/.test(cleaned)) {
      throw new Error('Invalid Cloudflare tunnel token.');
    }
    await this.d.vault.set(API_VAULT_KEYS.tunnelToken, cleaned);
    this.tunnel.setHasToken(true);
    return this.apply();
  }

  async clearTunnelToken(): Promise<ApiStatusView> {
    await this.d.vault.delete(API_VAULT_KEYS.tunnelToken);
    this.tunnel.setHasToken(false);
    return this.apply();
  }

  retryTunnel(): ApiStatusView {
    this.tunnel.retry();
    return this.getStatus();
  }

  getOpenApi(): Record<string, unknown> {
    return openApiDocument(this.d.version, Boolean(this.staff));
  }

  // ------------------------------------------------------------------ auth & host policy

  subject(id: string): { scope: ApiScope } | null {
    const key = this.store.getKey(id);
    if (key) return key.revokedAt === null ? { scope: key.scope } : null;
    return this.oauthService.subject(id, this.now());
  }

  authenticate(token: string, base: string): KeyCtx | null {
    const key = this.store.findKeyByToken(token);
    if (key) {
      const now = this.now();
      if (now - (this.touched.get(key.id) ?? 0) >= API_KEY_TOUCH_MS) {
        this.touched.set(key.id, now);
        this.store.touchKey(key.id, now);
        this.emitSoon();
      }
      return {
        id: key.id,
        name: key.name,
        scope: key.scope,
        via: 'key',
        base
      };
    }
    return this.oauthService.context(token, base, this.now());
  }

  private lanAddresses(): string[] {
    const out: string[] = [];
    const ifs = (this.d.networkInterfaces ?? os.networkInterfaces)();
    for (const list of Object.values(ifs)) {
      for (const addr of list ?? []) {
        if (addr.internal) continue;
        out.push(addr.address.split('%')[0].toLowerCase());
      }
    }
    return out;
  }

  private policy(): ServerPolicy {
    const cfg = this.readConfig();
    const lan = cfg.access === 'lan';
    const publicHosts = cfg.tunnelMode !== 'off' ? this.tunnel.publicHosts() : [];
    return {
      access: cfg.access,
      port: cfg.port,
      localNames: lan ? [...LOOPBACK_NAMES, ...this.lanAddresses()] : [...LOOPBACK_NAMES],
      machineName: lan ? os.hostname() : null,
      publicHosts
    };
  }

  // ------------------------------------------------------------------ notifications

  private emitNow(): void {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    if (this.stopped) return;
    try {
      const status = this.getStatus();
      this.d.onChange?.(status);
      this.armConsentExpiry(status.oauth.pending.map((p) => p.expiresAt));
    } catch (err) {
      this.d.log?.('warn', 'api', 'Skipped API status event', { error: String(err) });
    }
  }

  private emitSoon(): void {
    if (this.emitTimer || this.stopped) return;
    this.emitTimer = setTimeout(() => this.emitNow(), 150);
    this.emitTimer.unref?.();
  }

  private armConsentExpiry(deadlines: number[]): void {
    if (this.expiryTimer) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    if (this.stopped || deadlines.length === 0) return;
    const wait = Math.max(250, Math.min(...deadlines) - this.now() + 50);
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null;
      this.emitSoon();
    }, wait);
    this.expiryTimer.unref?.();
  }
}

/** Finds the first free TCP port after `from` (up to `tries` attempts) on `host`. */
export async function findFreePort(host: string, from: number, tries = 50): Promise<number | null> {
  for (let p = from + 1; p <= Math.min(API_PORT_MAX, from + tries); p += 1) {
    const free = await new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen({ host, port: p, exclusive: true }, () => srv.close(() => resolve(true)));
    });
    if (free) return p;
  }
  return null;
}
