// Pure TypeScript account lease coordinator shared between interactive Deck turns,
// background Workforce jobs, exclusive AI Employee profile operations, and account swaps.
// Zero Electron imports so Node unit tests can exercise all exclusivity rules directly.

import { randomUUID } from 'node:crypto';

export type AccountLeaseKind = 'deck' | 'job' | 'employee' | 'swap';

export interface AccountLeaseHandle {
  readonly id: string;
  readonly accountId: string;
  readonly kind: AccountLeaseKind;
  readonly acquiredAt: number;
  readonly label?: string;
  readonly signal: AbortSignal;
  isReleased(): boolean;
  release(): void;
}

export interface AccountLeaseSummary {
  accountId: string;
  exclusiveKind: 'employee' | 'swap' | null;
  exclusiveLabel: string | null;
  activeJobs: number;
  deckActive: boolean;
  busy: boolean;
}

interface ActiveLeaseEntry {
  id: string;
  accountId: string;
  kind: AccountLeaseKind;
  acquiredAt: number;
  label?: string;
  controller: AbortController;
  released: boolean;
}

interface AccountLeaseState {
  exclusive: ActiveLeaseEntry | null;
  jobs: Map<string, ActiveLeaseEntry>;
  decks: Map<string, ActiveLeaseEntry>;
}

const DEFAULT_MAX_CONCURRENT_JOBS = 10;

export class AccountLeaseCoordinator {
  private readonly accounts = new Map<string, AccountLeaseState>();
  private readonly listeners = new Set<(accountId: string, summary: AccountLeaseSummary) => void>();

  private assertAccountId(accountId: string): void {
    if (typeof accountId !== 'string' || !accountId.trim()) {
      throw new Error('Account ID must not be empty.');
    }
  }

  private getOrCreateState(accountId: string): AccountLeaseState {
    let state = this.accounts.get(accountId);
    if (!state) {
      state = {
        exclusive: null,
        jobs: new Map(),
        decks: new Map()
      };
      this.accounts.set(accountId, state);
    }
    return state;
  }

  private buildSummary(accountId: string, state: AccountLeaseState | undefined): AccountLeaseSummary {
    const exclusive = state?.exclusive ?? null;
    const activeJobs = state?.jobs.size ?? 0;
    const deckActive = Boolean(state && state.decks.size > 0);
    return {
      accountId,
      exclusiveKind:
        exclusive && (exclusive.kind === 'employee' || exclusive.kind === 'swap')
          ? exclusive.kind
          : null,
      exclusiveLabel: exclusive?.label ?? null,
      activeJobs,
      deckActive,
      busy: Boolean(exclusive || activeJobs > 0 || deckActive)
    };
  }

  private cleanupIfEmpty(accountId: string, state: AccountLeaseState): void {
    if (!state.exclusive && state.jobs.size === 0 && state.decks.size === 0) {
      this.accounts.delete(accountId);
    }
  }

  private emitChange(accountId: string): void {
    if (this.listeners.size === 0) {
      return;
    }
    const summary = this.getSummary(accountId);
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(accountId, summary);
      } catch {
        // Isolate listener failures so lease transitions always complete cleanly.
      }
    }
  }

  private createHandle(entry: ActiveLeaseEntry): AccountLeaseHandle {
    const release = (): void => {
      if (entry.released) {
        return;
      }
      entry.released = true;
      const state = this.accounts.get(entry.accountId);
      if (state) {
        if (entry.kind === 'employee' || entry.kind === 'swap') {
          if (state.exclusive === entry) {
            state.exclusive = null;
          }
        } else if (entry.kind === 'job') {
          state.jobs.delete(entry.id);
        } else if (entry.kind === 'deck') {
          state.decks.delete(entry.id);
        }
        this.cleanupIfEmpty(entry.accountId, state);
      }
      this.emitChange(entry.accountId);
    };

    return {
      id: entry.id,
      accountId: entry.accountId,
      kind: entry.kind,
      acquiredAt: entry.acquiredAt,
      ...(entry.label !== undefined ? { label: entry.label } : {}),
      signal: entry.controller.signal,
      isReleased: () => entry.released,
      release
    };
  }

  private holdExclusive(
    accountId: string,
    kind: 'employee' | 'swap',
    opts?: { label?: string }
  ): AccountLeaseHandle | null {
    this.assertAccountId(accountId);
    const current = this.accounts.get(accountId);
    if (current && (current.exclusive !== null || current.jobs.size > 0 || current.decks.size > 0)) {
      return null;
    }
    const state = current ?? this.getOrCreateState(accountId);
    const entry: ActiveLeaseEntry = {
      id: randomUUID(),
      accountId,
      kind,
      acquiredAt: Date.now(),
      label: opts?.label,
      controller: new AbortController(),
      released: false
    };
    state.exclusive = entry;
    this.emitChange(accountId);
    return this.createHandle(entry);
  }

  holdForEmployee(accountId: string, opts?: { label?: string }): AccountLeaseHandle | null {
    return this.holdExclusive(accountId, 'employee', opts);
  }

  holdForSwap(accountId: string, opts?: { label?: string }): AccountLeaseHandle | null {
    return this.holdExclusive(accountId, 'swap', opts);
  }

  holdForJob(
    accountId: string,
    opts?: { label?: string; maxConcurrent?: number }
  ): AccountLeaseHandle | null {
    this.assertAccountId(accountId);
    const maxConcurrent =
      opts?.maxConcurrent !== undefined && Number.isFinite(opts.maxConcurrent)
        ? Math.floor(opts.maxConcurrent)
        : DEFAULT_MAX_CONCURRENT_JOBS;
    if (maxConcurrent <= 0) {
      return null;
    }
    const current = this.accounts.get(accountId);
    if (
      current &&
      (current.exclusive !== null || current.decks.size > 0 || current.jobs.size >= maxConcurrent)
    ) {
      return null;
    }
    const state = current ?? this.getOrCreateState(accountId);
    const entry: ActiveLeaseEntry = {
      id: randomUUID(),
      accountId,
      kind: 'job',
      acquiredAt: Date.now(),
      label: opts?.label,
      controller: new AbortController(),
      released: false
    };
    state.jobs.set(entry.id, entry);
    this.emitChange(accountId);
    return this.createHandle(entry);
  }

  holdForDeck(accountId: string, opts?: { label?: string }): AccountLeaseHandle | null {
    this.assertAccountId(accountId);
    const current = this.accounts.get(accountId);
    if (current && current.exclusive !== null) {
      return null;
    }
    const state = current ?? this.getOrCreateState(accountId);
    const entry: ActiveLeaseEntry = {
      id: randomUUID(),
      accountId,
      kind: 'deck',
      acquiredAt: Date.now(),
      label: opts?.label,
      controller: new AbortController(),
      released: false
    };
    state.decks.set(entry.id, entry);
    this.emitChange(accountId);
    return this.createHandle(entry);
  }

  hasWriteLease(accountId: string): boolean {
    const state = this.accounts.get(accountId);
    return Boolean(state && state.exclusive !== null);
  }

  isBusy(accountId: string): boolean {
    const state = this.accounts.get(accountId);
    return Boolean(state && (state.exclusive !== null || state.jobs.size > 0 || state.decks.size > 0));
  }

  getSummary(accountId: string): AccountLeaseSummary {
    return this.buildSummary(accountId, this.accounts.get(accountId));
  }

  listSummaries(): AccountLeaseSummary[] {
    const out: AccountLeaseSummary[] = [];
    for (const [accountId, state] of this.accounts.entries()) {
      const summary = this.buildSummary(accountId, state);
      if (summary.busy) {
        out.push(summary);
      }
    }
    return out;
  }

  abortAccount(accountId: string, reason?: string): number {
    const state = this.accounts.get(accountId);
    if (!state) {
      return 0;
    }
    const entries: ActiveLeaseEntry[] = [];
    if (state.exclusive) {
      entries.push(state.exclusive);
    }
    entries.push(...state.jobs.values());
    entries.push(...state.decks.values());
    if (entries.length === 0) {
      this.accounts.delete(accountId);
      return 0;
    }

    // Clear state before aborting and notifying so observers see the released state immediately.
    this.accounts.delete(accountId);
    for (const entry of entries) {
      entry.released = true;
      entry.controller.abort(reason);
    }
    this.emitChange(accountId);
    return entries.length;
  }

  abortAll(reason?: string): number {
    const accountIds = Array.from(this.accounts.keys());
    let total = 0;
    for (const accountId of accountIds) {
      total += this.abortAccount(accountId, reason);
    }
    return total;
  }

  onChange(listener: (accountId: string, summary: AccountLeaseSummary) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
