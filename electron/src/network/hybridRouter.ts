// Unified fail-closed hybrid network router.
// Coordinates Global Built-in VPN (wireproxy), Per-Account Proxy/Tunnel (xray, ssh, socks5, http),
// and explicit opt-in Direct routing on top of Forwarder, RouteGatePool, RouteMachine,
// HealthTracker, ReverifyTracker, and SidecarManager.
//
// Invariant: default/error route state is always blocked (`127.0.0.1:9` dead-end + blocked forwarder).
// Zero silent fallback to the real IP.

import { buildXrayConfig, parseXrayLink, validateSshFields } from './altroute';
import { DEAD_END_RULES, DIRECT_RULES } from './directConnection';
import { Forwarder, type FrontProxy, type Upstream } from './forwarder';
import {
  HealthTracker,
  ReverifyTracker,
  RouteGatePool,
  RouteMachine,
  ipProvesRouteChange,
  sameIp,
  type RoutePhase
} from './routeGate';
import {
  freePort,
  type SidecarHandle,
  type SidecarManager
} from './sidecarManager';
import { buildWireproxyConf, parseWireguardConf } from './wgconf';

export const GLOBAL_SCOPE_ID = 'global';
export const DEFAULT_BYPASS_RULES = '<-loopback>';

export type AccountRouteMode = 'global_vpn' | 'account_proxy' | 'direct';

export type NetworkProfileSpec =
  | { kind: 'wireguard'; profileId: string; label: string; confText: string; countryHint?: string }
  | { kind: 'vless' | 'vmess'; profileId: string; label: string; linkText: string; countryHint?: string }
  | {
      kind: 'ssh';
      profileId: string;
      label: string;
      host: string;
      port: number;
      username: string;
      privateKeyPem?: string;
      knownHostsEntry: string;
      countryHint?: string;
    }
  | {
      kind: 'socks5' | 'http';
      profileId: string;
      label: string;
      host: string;
      port: number;
      username?: string;
      password?: string;
      front?: FrontProxy;
      countryHint?: string;
    };

export interface SessionProxyConfig {
  mode: 'fixed_servers';
  proxyRules: string;
  proxyBypassRules: string;
}

export interface SessionProxyAdapter {
  setProxy(config: SessionProxyConfig): Promise<void>;
  closeAllConnections(): Promise<void>;
}

export interface IpProber {
  probeDirectIp(): Promise<string | null>;
  probeThroughForwarder(proxyUrl: string): Promise<string | null>;
}

export interface ScopeStatus {
  scopeId: string;
  phase: RoutePhase;
  label: string;
  kind: NetworkProfileSpec['kind'] | 'direct' | 'blocked';
  profileId?: string | null;
  countryHint: string | null;
  exitIp: string | null;
  directIp: string | null;
  forwarderPort: number | null;
  error: string | null;
  updatedAt: number;
  superseded?: boolean;
}

export interface HudRouteSummary {
  globalPhase: RoutePhase;
  globalLabel: string;
  countryHint: string | null;
  exitIp: string | null;
  connectedScopes: number;
  failedScopes: number;
}

interface AccountBinding {
  accountId: string;
  session: SessionProxyAdapter;
  mode: AccountRouteMode;
}

interface ScopeState {
  scopeId: string;
  machine: RouteMachine;
  health: HealthTracker;
  reverify: ReverifyTracker;
  forwarder: Forwarder | null;
  sidecar: SidecarHandle | null;
  profileId: string | null;
  activeAbort: AbortController | null;
  directIp: string | null;
  exitIp: string | null;
  label: string;
  kind: ScopeStatus['kind'];
  countryHint: string | null;
  error: string | null;
  updatedAt: number;
}

function deadEndConfig(): SessionProxyConfig {
  return {
    mode: 'fixed_servers',
    proxyRules: DEAD_END_RULES,
    proxyBypassRules: DEFAULT_BYPASS_RULES
  };
}

function forwarderConfig(port: number): SessionProxyConfig {
  return {
    mode: 'fixed_servers',
    proxyRules: `socks5://127.0.0.1:${port}`,
    proxyBypassRules: DEFAULT_BYPASS_RULES
  };
}

function directConfig(): SessionProxyConfig {
  return {
    mode: 'fixed_servers',
    proxyRules: DIRECT_RULES,
    proxyBypassRules: DEFAULT_BYPASS_RULES
  };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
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

export interface HybridNetworkRouterOptions {
  sidecars: SidecarManager;
  prober: IpProber;
  createForwarder?: () => Promise<Forwarder>;
  probeRetryDelaysMs?: number[];
}

export class HybridNetworkRouter {
  private readonly sidecars: SidecarManager;
  private readonly prober: IpProber;
  private readonly createForwarder: () => Promise<Forwarder>;
  private readonly probeRetryDelaysMs: number[];
  private readonly gates = new RouteGatePool();
  private readonly scopes = new Map<string, ScopeState>();
  private readonly accounts = new Map<string, AccountBinding>();
  private readonly sessionLocks = new Map<string, Promise<unknown>>();
  private readonly listeners = new Set<(status: ScopeStatus) => void>();
  private readonly healthInFlight = new Set<string>();
  private shutdownRequested = false;

  constructor(opts: HybridNetworkRouterOptions) {
    this.sidecars = opts.sidecars;
    this.prober = opts.prober;
    this.createForwarder = opts.createForwarder ?? (() => Forwarder.start());
    this.probeRetryDelaysMs = opts.probeRetryDelaysMs ?? [250, 600];
  }

  private ensureScope(scopeId: string): ScopeState {
    let state = this.scopes.get(scopeId);
    if (!state) {
      state = {
        scopeId,
        machine: new RouteMachine(),
        health: new HealthTracker(),
        reverify: new ReverifyTracker(),
        forwarder: null,
        sidecar: null,
        profileId: null,
        activeAbort: null,
        directIp: null,
        exitIp: null,
        label: 'Blocked',
        kind: 'blocked',
        countryHint: null,
        error: null,
        updatedAt: Date.now()
      };
      this.scopes.set(scopeId, state);
    }
    return state;
  }

  private cancelScopeInFlight(state: ScopeState): void {
    if (state.activeAbort) {
      const controller = state.activeAbort;
      state.activeAbort = null;
      controller.abort();
    }
  }

  private async ensureForwarder(state: ScopeState): Promise<Forwarder> {
    if (!state.forwarder) {
      state.forwarder = await this.createForwarder();
    }
    return state.forwarder;
  }

  private snapshot(state: ScopeState, extra?: { superseded?: boolean }): ScopeStatus {
    return {
      scopeId: state.scopeId,
      phase: state.machine.phase,
      label: state.label,
      kind: state.kind,
      profileId: state.profileId,
      countryHint: state.countryHint,
      exitIp: state.exitIp,
      directIp: state.directIp,
      forwarderPort: state.forwarder?.port ?? null,
      error: state.error,
      updatedAt: state.updatedAt,
      ...(extra?.superseded ? { superseded: true } : {})
    };
  }

  private emit(state: ScopeState): void {
    state.updatedAt = Date.now();
    const snap = this.snapshot(state);
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private affectedBindings(scopeId: string): AccountBinding[] {
    if (scopeId === GLOBAL_SCOPE_ID) {
      return Array.from(this.accounts.values()).filter((a) => a.mode === 'global_vpn');
    }
    const single = this.accounts.get(scopeId);
    return single ? [single] : [];
  }

  private withSessionLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.sessionLocks.get(accountId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined
    );
    this.sessionLocks.set(accountId, tail);
    void tail.finally(() => {
      if (this.sessionLocks.get(accountId) === tail) {
        this.sessionLocks.delete(accountId);
      }
    });
    return run;
  }

  private withScopeSessionLock<T>(scopeId: string, fn: () => Promise<T>): Promise<T> {
    if (scopeId === GLOBAL_SCOPE_ID) {
      return fn();
    }
    return this.withSessionLock(scopeId, fn);
  }

  private async pinSessions(bindings: AccountBinding[], config: SessionProxyConfig): Promise<void> {
    for (const binding of bindings) {
      await binding.session.setProxy(config);
      await binding.session.closeAllConnections().catch(() => undefined);
    }
  }

  onStatusChange(listener: (status: ScopeStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getStatus(scopeId: string = GLOBAL_SCOPE_ID): ScopeStatus {
    return this.snapshot(this.ensureScope(scopeId));
  }

  getHudSummary(): HudRouteSummary {
    const globalState = this.ensureScope(GLOBAL_SCOPE_ID);
    let connectedScopes = 0;
    let failedScopes = 0;
    for (const state of this.scopes.values()) {
      if (state.machine.phase === 'connected') {
        connectedScopes += 1;
      } else if (state.machine.phase === 'failed') {
        failedScopes += 1;
      }
    }
    return {
      globalPhase: globalState.machine.phase,
      globalLabel: globalState.label,
      countryHint: globalState.countryHint,
      exitIp: globalState.exitIp,
      connectedScopes,
      failedScopes
    };
  }

  /**
   * Returns true only when the account's active route mode is verified open:
   * global_vpn requires global connected, account_proxy requires account scope connected,
   * and direct requires explicit opt-in direct mode. Everything else stays fail-closed.
   */
  isAccountRouteOpen(accountId: string, mode: AccountRouteMode): boolean {
    if (mode === 'global_vpn') {
      return this.scopes.get(GLOBAL_SCOPE_ID)?.machine.phase === 'connected';
    }
    if (mode === 'account_proxy') {
      return this.scopes.get(accountId)?.machine.phase === 'connected';
    }
    if (mode === 'direct') {
      const state = this.scopes.get(accountId);
      return Boolean(state && state.kind === 'direct' && state.machine.phase === 'off');
    }
    return false;
  }

  private configForBinding(binding: AccountBinding): SessionProxyConfig {
    if (binding.mode === 'global_vpn') {
      const g = this.scopes.get(GLOBAL_SCOPE_ID);
      if (g?.machine.phase === 'connected' && g.forwarder) {
        return forwarderConfig(g.forwarder.port);
      }
      return deadEndConfig();
    }
    if (binding.mode === 'account_proxy') {
      const s = this.scopes.get(binding.accountId);
      if (s?.machine.phase === 'connected' && s.forwarder) {
        return forwarderConfig(s.forwarder.port);
      }
      return deadEndConfig();
    }
    if (binding.mode === 'direct') {
      const s = this.scopes.get(binding.accountId);
      if (s && s.kind === 'direct' && s.machine.phase === 'off') {
        return directConfig();
      }
      return deadEndConfig();
    }
    return deadEndConfig();
  }

  listAccountStatuses(): Record<string, ScopeStatus> {
    const out: Record<string, ScopeStatus> = {};
    for (const [scopeId, state] of this.scopes.entries()) {
      if (scopeId === GLOBAL_SCOPE_ID) {
        continue;
      }
      out[scopeId] = this.snapshot(state);
    }
    return out;
  }

  async setAccountMode(accountId: string, mode: AccountRouteMode): Promise<void> {
    await this.withSessionLock(accountId, async () => {
      const binding = this.accounts.get(accountId);
      if (!binding) {
        return;
      }
      binding.mode = mode;
      await this.pinSessions([binding], this.configForBinding(binding));
    });
  }

  /**
   * Register an account session. Pins fail-closed on `DEAD_END_RULES` unless the
   * selected route mode is already verified open.
   */
  async registerAccountSession(
    accountId: string,
    session: SessionProxyAdapter,
    mode: AccountRouteMode
  ): Promise<void> {
    await this.withSessionLock(accountId, async () => {
      const binding: AccountBinding = { accountId, session, mode };
      this.accounts.set(accountId, binding);
      await this.pinSessions([binding], this.configForBinding(binding));
    });
  }

  /**
   * Serializes resolving the account route mode and pinning its session under a
   * per-account lock without bumping RouteGate generations or cancelling connects.
   */
  async registerAccountSessionLocked(
    accountId: string,
    session: SessionProxyAdapter,
    resolveMode: () => AccountRouteMode
  ): Promise<void> {
    await this.withSessionLock(accountId, async () => {
      const mode = resolveMode();
      const binding: AccountBinding = { accountId, session, mode };
      this.accounts.set(accountId, binding);
      await this.pinSessions([binding], this.configForBinding(binding));
    });
  }

  async connectGlobal(profile: NetworkProfileSpec): Promise<ScopeStatus> {
    return this.connectScope(GLOBAL_SCOPE_ID, profile);
  }

  async connectAccount(accountId: string, profile: NetworkProfileSpec): Promise<ScopeStatus> {
    return this.connectScope(accountId, profile, { setBindingMode: 'account_proxy' });
  }

  /**
   * Explicitly opt an account into direct routing (no proxy). Only allowed for per-account
   * scope; never used as a fallback on error.
   */
  async connectAccountDirect(accountId: string): Promise<ScopeStatus> {
    const gate = this.gates.get(accountId);
    const state = this.ensureScope(accountId);
    this.cancelScopeInFlight(state);
    const req = await gate.requestDecidedAsync(
      () => (this.shutdownRequested ? null : true),
      async () => {
        this.cancelScopeInFlight(state);
        state.machine.apply('begin_direct');
        state.label = 'Direct (Opt-In)';
        state.kind = 'direct';
        state.profileId = null;
        state.countryHint = null;
        state.error = null;
        state.exitIp = null;
        state.health.reset();
        state.reverify.reset();
        if (state.sidecar) {
          const oldSidecar = state.sidecar;
          state.sidecar = null;
          await oldSidecar.stop();
        }
        const fwd = await this.ensureForwarder(state);
        await this.withSessionLock(accountId, async () => {
          const binding = this.accounts.get(accountId);
          if (binding) {
            binding.mode = 'direct';
          }
          fwd.setMode({ kind: 'blocked' });
          await this.pinSessions(this.affectedBindings(accountId), deadEndConfig());
        });
        this.emit(state);
      }
    );
    if (!req) {
      return this.snapshot(state, { superseded: true });
    }

    const applied = await gate.runIfCurrentAsync(req.generation, async () => {
      const fwd = await this.ensureForwarder(state);
      await this.withSessionLock(accountId, async () => {
        fwd.setMode({ kind: 'direct' });
        await this.pinSessions(this.affectedBindings(accountId), directConfig());
      });
      state.machine.apply('direct_ready');
      this.emit(state);
      return true;
    });
    if (applied === null) {
      return this.snapshot(state, { superseded: true });
    }
    return this.snapshot(state);
  }

  private async startProfileSidecar(
    profile: NetworkProfileSpec,
    socksPort: number,
    signal?: AbortSignal
  ): Promise<{ upstream: Upstream; sidecar: SidecarHandle | null }> {
    if (profile.kind === 'wireguard') {
      const parsed = parseWireguardConf(profile.confText);
      const conf = buildWireproxyConf(parsed, socksPort);
      const handle = await this.sidecars.startWireproxy(conf, { socksPort, signal });
      return {
        upstream: { kind: 'socks5', host: '127.0.0.1', port: handle.socksPort },
        sidecar: handle
      };
    }
    if (profile.kind === 'vless' || profile.kind === 'vmess') {
      const link = parseXrayLink(profile.linkText);
      const configJson = JSON.stringify(buildXrayConfig(link, socksPort));
      const handle = await this.sidecars.startXray(configJson, { socksPort, signal });
      return {
        upstream: { kind: 'socks5', host: '127.0.0.1', port: handle.socksPort },
        sidecar: handle
      };
    }
    if (profile.kind === 'ssh') {
      validateSshFields(profile.host, profile.port, profile.username);
      const handle = await this.sidecars.startSsh({
        host: profile.host,
        port: profile.port,
        username: profile.username,
        socksPort,
        privateKeyPem: profile.privateKeyPem,
        knownHostsEntry: profile.knownHostsEntry,
        signal
      });
      return {
        upstream: { kind: 'socks5', host: '127.0.0.1', port: handle.socksPort },
        sidecar: handle
      };
    }
    if (profile.kind !== 'socks5' && profile.kind !== 'http') {
      throw new Error(`Unsupported route profile kind: ${String((profile as { kind?: unknown }).kind)}`);
    }
    const upstream: Upstream = {
      kind: profile.kind,
      host: profile.host,
      port: profile.port,
      ...(profile.username !== undefined ? { username: profile.username } : {}),
      ...(profile.password !== undefined ? { password: profile.password } : {}),
      ...(profile.front ? { front: { ...profile.front } } : {})
    };
    return { upstream, sidecar: null };
  }

  private async failScope(
    state: ScopeState,
    message: string,
    sidecarToStop?: SidecarHandle | null
  ): Promise<void> {
    if (sidecarToStop && state.sidecar === sidecarToStop) {
      state.sidecar = null;
    }
    if (sidecarToStop) {
      await sidecarToStop.stop();
    }
    if (state.sidecar && state.sidecar !== sidecarToStop) {
      const currentSidecar = state.sidecar;
      state.sidecar = null;
      await currentSidecar.stop();
    }
    if (state.forwarder) {
      state.forwarder.setMode({ kind: 'blocked' });
    }
    state.profileId = null;
    state.exitIp = null;
    state.error = message;
    state.machine.apply('failed');
    await this.withScopeSessionLock(state.scopeId, async () => {
      await this.pinSessions(this.affectedBindings(state.scopeId), deadEndConfig());
    });
    this.emit(state);
  }

  private async connectScope(
    scopeId: string,
    profile: NetworkProfileSpec,
    opts?: { setBindingMode?: AccountRouteMode }
  ): Promise<ScopeStatus> {
    const gate = this.gates.get(scopeId);
    const state = this.ensureScope(scopeId);
    const abortController = new AbortController();

    this.cancelScopeInFlight(state);

    const req = await gate.requestDecidedAsync(
      () => (this.shutdownRequested ? null : profile),
      async (chosen) => {
        this.cancelScopeInFlight(state);
        state.activeAbort = abortController;
        state.machine.apply('begin_connect');
        state.label = chosen.label;
        state.kind = chosen.kind;
        state.profileId = chosen.profileId;
        state.countryHint = chosen.countryHint ?? null;
        state.error = null;
        state.exitIp = null;
        state.health.reset();
        state.reverify.reset();
        const fwd = await this.ensureForwarder(state);
        await this.withScopeSessionLock(scopeId, async () => {
          if (opts?.setBindingMode) {
            const binding = this.accounts.get(scopeId);
            if (binding) {
              binding.mode = opts.setBindingMode;
            }
          }
          fwd.setMode({ kind: 'blocked' });
          await this.pinSessions(this.affectedBindings(scopeId), deadEndConfig());
        });
        if (state.sidecar) {
          const oldSidecar = state.sidecar;
          state.sidecar = null;
          await oldSidecar.stop();
        }
        this.emit(state);
      }
    );

    if (!req) {
      return this.snapshot(state, { superseded: true });
    }

    const isSuperseded = (): boolean =>
      this.shutdownRequested || abortController.signal.aborted || !gate.isCurrent(req.generation);

    // Probe baseline direct IP in parallel with cold sidecar startup to cut handshake latency.
    const directIpPromise = this.prober.probeDirectIp().catch(() => null);

    let launchedSidecar: SidecarHandle | null = null;
    let upstream: Upstream;
    try {
      const allocatedPort =
        profile.kind === 'wireguard' ||
        profile.kind === 'vless' ||
        profile.kind === 'vmess' ||
        profile.kind === 'ssh'
          ? await freePort()
          : 0;
      if (isSuperseded()) {
        return this.snapshot(state, { superseded: true });
      }
      const started = await this.startProfileSidecar(profile, allocatedPort, abortController.signal);
      launchedSidecar = started.sidecar;
      upstream = started.upstream;
    } catch (err) {
      if (isSuperseded()) {
        return this.snapshot(state, { superseded: true });
      }
      const applied = await gate.runIfCurrentAsync(req.generation, async () => {
        if (state.activeAbort === abortController) {
          state.activeAbort = null;
        }
        await this.failScope(state, err instanceof Error ? err.message : String(err), null);
        return true;
      });
      if (applied === null) {
        return this.snapshot(state, { superseded: true });
      }
      return this.snapshot(state);
    }

    if (isSuperseded()) {
      if (launchedSidecar) {
        await launchedSidecar.stop();
      }
      return this.snapshot(state, { superseded: true });
    }

    const directIp = await directIpPromise;
    if (isSuperseded()) {
      if (launchedSidecar) {
        await launchedSidecar.stop();
      }
      return this.snapshot(state, { superseded: true });
    }

    const fwd = await this.ensureForwarder(state);
    fwd.setMode(upstream);

    let exitIp = await this.prober.probeThroughForwarder(fwd.proxyUrl()).catch(() => null);
    for (const delayMs of this.probeRetryDelaysMs) {
      if (exitIp !== null || isSuperseded()) {
        break;
      }
      await sleepAbortable(delayMs, abortController.signal);
      if (isSuperseded()) {
        break;
      }
      exitIp = await this.prober.probeThroughForwarder(fwd.proxyUrl()).catch(() => null);
    }

    if (isSuperseded()) {
      if (launchedSidecar) {
        await launchedSidecar.stop();
      }
      return this.snapshot(state, { superseded: true });
    }

    const applied = await gate.runIfCurrentAsync(req.generation, async () => {
      if (state.activeAbort === abortController) {
        state.activeAbort = null;
      }
      if (!exitIp || !ipProvesRouteChange(directIp, exitIp)) {
        const reason = !directIp
          ? 'Could not determine baseline direct IP to verify the route changed.'
          : !exitIp
            ? 'Could not verify exit IP through the route.'
            : 'Route exit IP matches the direct IP; traffic remains blocked.';
        state.directIp = directIp;
        await this.failScope(state, reason, launchedSidecar);
        return 'failed';
      }

      try {
        await this.withScopeSessionLock(scopeId, async () => {
          await this.pinSessions(this.affectedBindings(scopeId), forwarderConfig(fwd.port));
        });
      } catch (err) {
        await this.failScope(
          state,
          err instanceof Error ? err.message : String(err),
          launchedSidecar
        );
        return 'failed';
      }
      state.sidecar = launchedSidecar;
      state.directIp = directIp;
      state.exitIp = exitIp;
      state.error = null;
      state.machine.apply('verified');
      this.emit(state);
      return 'connected';
    });

    if (applied === null) {
      if (launchedSidecar) {
        await launchedSidecar.stop();
      }
      return this.snapshot(state, { superseded: true });
    }

    return this.snapshot(state);
  }

  /** Fail-closed disconnect: blocks forwarder, pins sessions to dead-end, stops sidecar. */
  async disconnectScope(scopeId: string = GLOBAL_SCOPE_ID): Promise<ScopeStatus> {
    const gate = this.gates.get(scopeId);
    const state = this.ensureScope(scopeId);
    // Abort any in-flight startup immediately so disconnect does not wait on sidecar timeout.
    this.cancelScopeInFlight(state);
    await gate.requestDecidedAsync(
      () => true,
      async () => {
        this.cancelScopeInFlight(state);
        if (state.sidecar) {
          const oldSidecar = state.sidecar;
          state.sidecar = null;
          await oldSidecar.stop();
        }
        if (state.forwarder) {
          state.forwarder.setMode({ kind: 'blocked' });
        }
        state.profileId = null;
        state.exitIp = null;
        state.label = 'Blocked';
        state.kind = 'blocked';
        state.countryHint = null;
        state.error = null;
        state.health.reset();
        state.reverify.reset();
        state.machine.apply('disconnect');
        await this.withScopeSessionLock(scopeId, async () => {
          await this.pinSessions(this.affectedBindings(scopeId), deadEndConfig());
        });
        this.emit(state);
      }
    );
    return this.snapshot(state);
  }

  /**
   * Run one health check tick on a connected scope.
   * Never drops a tunnel on stale ICMP pong alone without a TCP exit-IP cross-check.
   */
  async checkHealth(scopeId: string = GLOBAL_SCOPE_ID): Promise<'keep' | 'cross_check' | 'drop'> {
    if (this.healthInFlight.has(scopeId)) {
      return 'keep';
    }
    const state = this.scopes.get(scopeId);
    if (!state || state.machine.phase !== 'connected') {
      return 'keep';
    }

    this.healthInFlight.add(scopeId);
    try {
      const gate = this.gates.get(scopeId);
      const gen = gate.current();
      const sidecarRef = state.sidecar;
      const forwarderRef = state.forwarder;

      if (sidecarRef && sidecarRef.processExited()) {
        const dropped = await gate.runIfCurrentAsync(gen, async () => {
          if (state.machine.phase !== 'connected' || state.sidecar !== sidecarRef) {
            return false;
          }
          state.health.observeProcessExited();
          await this.failScope(state, 'Route engine process exited unexpectedly.', sidecarRef);
          return true;
        });
        return dropped ? 'drop' : 'keep';
      }

      const pongReady = sidecarRef ? await sidecarRef.pongReady().catch(() => false) : true;
      const action = await gate.runIfCurrentAsync(gen, async () => {
        if (state.machine.phase !== 'connected' || state.sidecar !== sidecarRef) {
          return null;
        }
        const nextAction = state.health.observePong(pongReady);
        if (nextAction === 'drop') {
          await this.failScope(state, 'Route health check failed.', sidecarRef);
        }
        return nextAction;
      });
      if (action === null) {
        return 'keep';
      }
      if (action === 'drop') {
        return 'drop';
      }
      if (action === 'cross_check' && forwarderRef) {
        const probeIp = await this.prober.probeThroughForwarder(forwarderRef.proxyUrl()).catch(() => null);
        const reverifyAction = await gate.runIfCurrentAsync(gen, async () => {
          if (
            state.machine.phase !== 'connected' ||
            state.sidecar !== sidecarRef ||
            state.forwarder !== forwarderRef
          ) {
            return null;
          }
          const outcome = !probeIp
            ? 'failed'
            : state.directIp && sameIp(state.directIp, probeIp)
              ? 'direct'
              : 'changed';
          const decision = state.reverify.observe(outcome);
          if (decision === 'drop') {
            await this.failScope(state, 'Exit IP reverted to direct IP; route blocked.', sidecarRef);
            return 'drop' as const;
          }
          if (outcome === 'changed' && probeIp) {
            const ipChanged = !state.exitIp || !sameIp(state.exitIp, probeIp);
            state.exitIp = probeIp;
            if (ipChanged) {
              this.emit(state);
            }
          }
          return decision;
        });
        return reverifyAction ?? 'keep';
      }
      return action;
    } finally {
      this.healthInFlight.delete(scopeId);
    }
  }

  async shutdown(): Promise<void> {
    this.shutdownRequested = true;
    for (const state of this.scopes.values()) {
      this.cancelScopeInFlight(state);
    }
    const stopTasks: Array<Promise<unknown>> = [];
    for (const state of this.scopes.values()) {
      if (state.sidecar) {
        const s = state.sidecar;
        state.sidecar = null;
        stopTasks.push(s.stop());
      }
      if (state.forwarder) {
        const f = state.forwarder;
        state.forwarder = null;
        stopTasks.push(f.close());
      }
    }
    if (stopTasks.length > 0) {
      await Promise.allSettled(stopTasks);
    }
    await this.sidecars.stopAll();
    this.accounts.clear();
  }
}
