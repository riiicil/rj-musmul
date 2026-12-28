// Route state machine, generation-locked gate, and health trackers.
// Adapted from muse-deck/src-tauri/src/route.rs and extended with RouteGatePool
// for hybrid (global VPN + per-account override) scoping.

import * as net from 'node:net';

export type RoutePref =
  | { kind: 'direct' }
  | { kind: 'vpn' }
  | {
      kind: 'manual';
      proxyType: 'socks5' | 'http';
      host: string;
      port: number;
      username: string;
      front?: { host: string; port: number };
    }
  | { kind: 'xray'; profileId: string }
  | { kind: 'ssh'; profileId: string };

export function isDirectRoute(pref: RoutePref): boolean {
  return pref.kind === 'direct';
}

export function routeKindLabel(pref: RoutePref): RoutePref['kind'] {
  return pref.kind;
}

export function altProfileId(pref: RoutePref): string | null {
  if (pref.kind === 'xray' || pref.kind === 'ssh') {
    return pref.profileId;
  }
  return null;
}

/**
 * Validates whether a manual-proxy preference is structurally usable so a remembered
 * previous route can never smuggle in an invalid proxy type, host, or port.
 */
export function manualRouteValid(proxyType: string, host: string, port: number): boolean {
  const trimmed = host.trim();
  return (
    (proxyType === 'socks5' || proxyType === 'http') &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535 &&
    trimmed.length > 0 &&
    trimmed.length <= 253 &&
    /^[A-Za-z0-9._:[\]-]+$/.test(trimmed)
  );
}

/**
 * Returns the remembered previous non-direct route only if it still points at a real
 * and kind-matching resource.
 */
export function sanitizedPreviousRoute(
  previous: RoutePref | null | undefined,
  hasVpnProfile: boolean,
  altKind: (id: string) => string | null | undefined
): RoutePref | null {
  if (!previous) {
    return null;
  }
  switch (previous.kind) {
    case 'direct':
      return null;
    case 'vpn':
      return hasVpnProfile ? { kind: 'vpn' } : null;
    case 'manual':
      if (!manualRouteValid(previous.proxyType, previous.host, previous.port)) {
        return null;
      }
      return {
        kind: 'manual',
        proxyType: previous.proxyType,
        host: previous.host.trim(),
        port: previous.port,
        username: previous.username,
        ...(previous.front ? { front: { ...previous.front } } : {})
      };
    case 'xray': {
      const kind = altKind(previous.profileId);
      return kind && kind !== 'ssh' ? { kind: 'xray', profileId: previous.profileId } : null;
    }
    case 'ssh': {
      const kind = altKind(previous.profileId);
      return kind === 'ssh' ? { kind: 'ssh', profileId: previous.profileId } : null;
    }
  }
}

/**
 * What turning direct mode off should restore: the sanitized previous route when still
 * valid, otherwise VPN when a profile exists, otherwise null.
 */
export function restorablePreviousRoute(
  previous: RoutePref | null | undefined,
  hasVpnProfile: boolean,
  altKind: (id: string) => string | null | undefined
): RoutePref | null {
  return sanitizedPreviousRoute(previous, hasVpnProfile, altKind) ?? (hasVpnProfile ? { kind: 'vpn' } : null);
}

/**
 * Serializes route requests against route applies under one logical lock and monotonic
 * generation counter so stale async applies can never flip traffic after a newer request.
 */
export class RouteGate {
  private generation = 0;
  private chain: Promise<void> = Promise.resolve();

  current(): number {
    return this.generation;
  }

  isCurrent(generation: number): boolean {
    return this.generation === generation;
  }

  runIfCurrent<T>(generation: number, flip: () => T): T | null {
    if (!this.isCurrent(generation)) {
      return null;
    }
    return flip();
  }

  requestDecided<T>(
    decide: () => T | null,
    register: (decided: T) => void
  ): { generation: number; value: T } | null {
    const decided = decide();
    if (decided === null) {
      return null;
    }
    this.generation += 1;
    const generation = this.generation;
    register(decided);
    return { generation, value: decided };
  }

  requestDecidedIfCurrent<T>(
    expected: number,
    decide: () => T | null,
    register: (decided: T) => void
  ): { generation: number; value: T } | null {
    if (!this.isCurrent(expected)) {
      return null;
    }
    return this.requestDecided(decide, register);
  }

  private withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  runIfCurrentAsync<T>(generation: number, flip: () => Promise<T> | T): Promise<T | null> {
    return this.withLock(async () => {
      if (!this.isCurrent(generation)) {
        return null;
      }
      return await flip();
    });
  }

  requestDecidedAsync<T>(
    decide: () => Promise<T | null> | T | null,
    register: (decided: T) => Promise<void> | void
  ): Promise<{ generation: number; value: T } | null> {
    return this.withLock(async () => {
      const decided = await decide();
      if (decided === null) {
        return null;
      }
      this.generation += 1;
      const generation = this.generation;
      await register(decided);
      return { generation, value: decided };
    });
  }

  requestDecidedIfCurrentAsync<T>(
    expected: number,
    decide: () => Promise<T | null> | T | null,
    register: (decided: T) => Promise<void> | void
  ): Promise<{ generation: number; value: T } | null> {
    return this.withLock(async () => {
      if (!this.isCurrent(expected)) {
        return null;
      }
      const decided = await decide();
      if (decided === null) {
        return null;
      }
      this.generation += 1;
      const generation = this.generation;
      await register(decided);
      return { generation, value: decided };
    });
  }
}

/** Manages per-scope RouteGate instances (`global` and per-account IDs). */
export class RouteGatePool {
  private readonly gates = new Map<string, RouteGate>();

  get(scopeId: string): RouteGate {
    let gate = this.gates.get(scopeId);
    if (!gate) {
      gate = new RouteGate();
      this.gates.set(scopeId, gate);
    }
    return gate;
  }

  delete(scopeId: string): boolean {
    return this.gates.delete(scopeId);
  }
}

export type RoutePhase = 'off' | 'connecting' | 'connected' | 'failed';
export type RouteEvent =
  | 'begin_connect'
  | 'verified'
  | 'failed'
  | 'begin_direct'
  | 'direct_ready'
  | 'disconnect';

export class RouteMachine {
  phase: RoutePhase = 'off';

  /** Account views may exist and load only when phase is `off` or `connected`. */
  trafficAllowed(): boolean {
    return this.phase === 'off' || this.phase === 'connected';
  }

  apply(event: RouteEvent): RoutePhase {
    switch (event) {
      case 'begin_connect':
      case 'begin_direct':
        this.phase = 'connecting';
        break;
      case 'verified':
        if (this.phase === 'connecting') {
          this.phase = 'connected';
        }
        break;
      case 'direct_ready':
        if (this.phase === 'connecting') {
          this.phase = 'off';
        }
        break;
      case 'disconnect':
        this.phase = 'off';
        break;
      case 'failed':
        this.phase = 'failed';
        break;
    }
    return this.phase;
  }
}

export type HealthAction = 'keep' | 'cross_check' | 'drop';

/** Consecutive stale-pong ticks (15 s interval -> ~45 s) tolerated before TCP cross-check. */
export const PONG_STALE_TICKS = 3;

export class HealthTracker {
  private staleTicks = 0;

  observeProcessExited(): HealthAction {
    this.staleTicks = 0;
    return 'drop';
  }

  observePong(ready: boolean): HealthAction {
    if (ready) {
      this.staleTicks = 0;
      return 'keep';
    }
    this.staleTicks += 1;
    if (this.staleTicks >= PONG_STALE_TICKS) {
      this.staleTicks = 0;
      return 'cross_check';
    }
    return 'keep';
  }

  reset(): void {
    this.staleTicks = 0;
  }
}

export type ProbeOutcome = 'changed' | 'direct' | 'failed';

export class ReverifyTracker {
  private failedProbes = 0;
  private directSeen = false;

  observe(outcome: ProbeOutcome): HealthAction {
    switch (outcome) {
      case 'changed':
        this.failedProbes = 0;
        this.directSeen = false;
        return 'keep';
      case 'direct':
        if (this.directSeen) {
          this.directSeen = false;
          return 'drop';
        }
        this.directSeen = true;
        return 'cross_check';
      case 'failed':
        this.failedProbes += 1;
        if (this.failedProbes >= 3) {
          this.failedProbes = 0;
          return 'cross_check';
        }
        return 'keep';
    }
  }

  reset(): void {
    this.failedProbes = 0;
    this.directSeen = false;
  }
}

function parseIpv4Octets(input: string): number[] | null {
  const parts = input.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (n < 0 || n > 255) {
      return null;
    }
    out.push(n);
  }
  return out;
}

function canonicalIpKey(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  const ver = net.isIP(s);
  if (ver === 4) {
    const octets = parseIpv4Octets(s);
    return octets ? `v4:${octets.join('.')}` : null;
  }
  if (ver !== 6) {
    return null;
  }

  let normalized = s;
  const v4Match = /:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(normalized);
  if (v4Match) {
    const v4 = parseIpv4Octets(v4Match[1]);
    if (!v4) {
      return null;
    }
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    normalized = normalized.slice(0, v4Match.index + 1) + `${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) {
    return null;
  }
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 2 && missing < 0) || (halves.length === 1 && left.length !== 8)) {
    return null;
  }
  const groupsRaw =
    halves.length === 2 ? [...left, ...Array<string>(missing).fill('0'), ...right] : left;
  if (groupsRaw.length !== 8) {
    return null;
  }
  const groups = groupsRaw.map((g) => parseInt(g, 16));

  // Unmap IPv4-mapped IPv6 (::ffff:a.b.c.d or ::ffff:XXYY:ZZWW) to canonical IPv4.
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    const o0 = (groups[6] >> 8) & 0xff;
    const o1 = groups[6] & 0xff;
    const o2 = (groups[7] >> 8) & 0xff;
    const o3 = groups[7] & 0xff;
    return `v4:${o0}.${o1}.${o2}.${o3}`;
  }

  return `v6:${groups.map((g) => g.toString(16).padStart(4, '0')).join(':')}`;
}

/**
 * Compares two IP strings canonically (handling compressed vs expanded IPv6, uppercase
 * hex, and IPv4-mapped IPv6). Falls back to trimmed string equality for non-IP strings.
 */
export function sameIp(a: string, b: string): boolean {
  const ka = canonicalIpKey(a);
  const kb = canonicalIpKey(b);
  if (ka !== null && kb !== null) {
    return ka === kb;
  }
  return a.trim() === b.trim();
}

/**
 * Returns true only when a known direct IP baseline exists and differs canonically from
 * `routeIp`. An unknown baseline never proves a route changed.
 */
export function ipProvesRouteChange(
  directIp: string | null | undefined,
  routeIp: string
): boolean {
  if (!directIp) {
    return false;
  }
  return !sameIp(directIp, routeIp);
}
