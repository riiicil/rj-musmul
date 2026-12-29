// Main-process side of one account's direct gateway channel.
// The protocol client runs inside the account's hidden lightweight page
// (dist/page/gatewayPage.iife.js); this module validates every reply against
// bridge schemas and enforces fail-closed proxy checks before creating pages.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AckResult,
  CancelResult,
  ConnectResult,
  FileNextResult,
  FileStartResult,
  FsResult,
  HistoryResult,
  PfsResult,
  PollResult,
  ProbeResult,
  SessionsResult,
  StateResult,
  StreamResult,
  type BridgeSchema,
  type SendItem,
  type WakeTraceResult
} from './bridge';
import { MUSE_UNREACHABLE } from './client';
import { stripAttachmentMarkers, type GwHistory, type GwSessionState } from './events';
import {
  GW_CONNECT_TIMEOUT_MS,
  GW_FETCH_PARALLEL,
  GW_FETCH_TIMEOUT_MS,
  GW_FILE_HEAD_TIMEOUT_MS,
  GW_FILE_PIECE_WAIT_MS,
  GW_HISTORY_LIMIT,
  GW_JSON_TIMEOUT_MS,
  GW_NODE_ID,
  GW_ORIGIN,
  GW_PAGE_URL,
  GW_PROXY_CHECK_URL,
  GW_SESSION_LIST_LIMIT,
  classifyGatewaySignal,
  isDirect,
  type GatewaySignal
} from './httpProtocol';
import { PFS_OP_BUDGET_MS, type PfsOp, type PfsReply } from './profileFs';
import {
  FS_REQUEST_TIMEOUT_MS,
  uploadTarget,
  uploadToWorkspace,
  type FsOp
} from './upload';

export const HTTP_PAGE_UNLOAD_MS = 5 * 60_000;

export type HttpReason =
  | 'connect_failed'
  | 'stream_lost'
  | 'protocol_mismatch'
  | 'fetch_failed'
  | 'no_ack'
  | 'global_off'
  | 'incompatible'
  | 'mode_ui';

export class ChannelError extends Error {
  constructor(
    message: string,
    /** HttpReason for technical failures, 'proxy' for blocked/DIRECT routes, 'cancelled' for aborts, or a Muse signal. */
    readonly reason: HttpReason | 'proxy' | 'cancelled' | GatewaySignal,
    readonly status: number | null = null
  ) {
    super(message);
  }
}

export interface HttpChannel {
  /** Connects (page, proxy check, token, handshake) if not open. */
  connect(signal?: AbortSignal): Promise<void>;
  /** True when the last successful connect had to wake a suspended Muse machine first. */
  readonly lastWoke?: boolean;
  /** Wake trace diagnostics from the last connect attempt, or null when no wake occurred. */
  readonly lastWake?: WakeTraceResult | null;
  /** Last known socket state (refreshed by poll/connect/checkOpen and after failed calls). */
  isOpen(): boolean;
  /** Queries the page for real socket state and refreshes isOpen(). */
  checkOpen(): Promise<boolean>;
  send(sessionId: string, items: SendItem[]): Promise<number>;
  ack(stream: number): Promise<AckResult>;
  subscribe(sessionId: string): Promise<void>;
  poll(): Promise<PollResult>;
  history(sessionId: string): Promise<GwHistory>;
  /** Returns the conversation state from Muse's session list, or null when not present. */
  sessionState(sessionId: string): Promise<GwSessionState | null>;
  /** Requests cancellation of the running turn; never throws and never opens a closed channel. */
  cancelTurn(sessionId: string): Promise<boolean>;
  fetchFile(
    path: string,
    maxBytes: number,
    signal: AbortSignal
  ): Promise<{ data: Uint8Array; contentType: string | null }>;
  /** Uploads a file into the account workspace and returns its path for a file_ref item. */
  uploadFile(data: Uint8Array, filename: string, signal: AbortSignal): Promise<string>;
  /** Executes one scoped profile file operation inside the account's channel page. */
  profileFs(op: PfsOp, args: Record<string, unknown>): Promise<PfsReply>;
  /** Reads raw bytes of one profile file via /fs/raw (empty files are valid). */
  profileRead(path: string, maxBytes: number, signal: AbortSignal): Promise<Uint8Array>;
  /** Read-only check: token + handshake + session list probe without sending a prompt. */
  probe(): Promise<{ ok: boolean; reason: ChannelError['reason'] | null; message: string }>;
  /** Closes the connection; keeps the light page cached until unloadAfterMs unless unloadPage is true. */
  close(opts?: { unloadPage?: boolean }): void;
  /** Working set of the channel page in bytes, when available. */
  memoryBytes?(): number | null;
}

export interface ChannelPage {
  eval<T>(code: string, timeoutMs?: number): Promise<T>;
  resolveProxy(url: string): Promise<string>;
  memoryBytes(): number | null;
  destroy(): void;
}

export interface GatewayChannelState {
  hasChannel: boolean;
  hasPage: boolean;
  open: boolean;
  memoryBytes: number | null;
}

export interface GatewayChannelManagerOptions {
  getSession: (accountId: string) => Electron.Session;
  prepareSession: (accountId: string, sess: Electron.Session) => Promise<void> | void;
  isRouteOpen: (accountId: string) => boolean;
  isDirectAllowed: (accountId: string) => boolean;
  scriptLoader?: () => string;
  unloadAfterMs?: number;
  electronLoader?: () => typeof import('electron');
  onChannelClose?: (accountId: string) => void;
}

function parse<T>(schema: BridgeSchema<T>, value: unknown, what: string): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new ChannelError(
      `Direct channel returned unexpected data (${what}).`,
      'protocol_mismatch'
    );
  }
  return r.data;
}

const js = (v: unknown): string => JSON.stringify(v);
/** reset.code returned when the channel page refuses to read outside the profile scope. */
const PAGE_REFUSED = -5;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ChannelError('Cancelled.', 'cancelled');
  }
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new ChannelError('Cancelled.', 'cancelled'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new ChannelError('Cancelled.', 'cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function loadElectron(): typeof import('electron') {
  return require('electron') as typeof import('electron');
}

/**
 * Resolves the bundled gateway page IIFE script relative to baseDir (default __dirname).
 * From dist/gateway/, ../page/gatewayPage.iife.js points to dist/page/gatewayPage.iife.js.
 */
export function resolveGatewayPageScriptPath(baseDir: string = __dirname): string {
  return path.resolve(baseDir, '..', 'page', 'gatewayPage.iife.js');
}

export class ElectronHttpChannel implements HttpChannel {
  private page: ChannelPage | null = null;
  private pageGen = 0;
  private ensurePagePromise: Promise<ChannelPage> | null = null;
  private connectOp: {
    promise: Promise<void>;
    waiters: number;
    internalAbort: AbortController;
  } | null = null;
  private probePromise: Promise<{
    ok: boolean;
    reason: ChannelError['reason'] | null;
    message: string;
  }> | null = null;
  private open = false;
  private authFails = 0;
  private unloadTimer: ReturnType<typeof setTimeout> | null = null;
  private fetchSlots = GW_FETCH_PARALLEL;
  private fetchWaiters: Array<() => void> = [];
  private uploadSeq = 0;

  lastWoke = false;
  lastWake: WakeTraceResult | null = null;

  constructor(
    private deps: {
      openPage: () => Promise<ChannelPage>;
      script: () => string;
      unloadAfterMs?: number;
      directAllowed?: () => boolean;
      isInUse?: () => boolean;
    }
  ) {}

  isOpen(): boolean {
    return this.open;
  }

  hasPage(): boolean {
    return Boolean(this.page);
  }

  private cancelUnload(): void {
    if (this.unloadTimer) {
      clearTimeout(this.unloadTimer);
      this.unloadTimer = null;
    }
  }

  private async ensurePage(signal?: AbortSignal): Promise<ChannelPage> {
    throwIfAborted(signal);
    this.cancelUnload();
    if (!this.ensurePagePromise) {
      const gen = this.pageGen;
      const run = this.ensurePageOnce(gen).finally(() => {
        if (this.ensurePagePromise === run) {
          this.ensurePagePromise = null;
        }
      });
      this.ensurePagePromise = run;
    }
    return raceAbort(this.ensurePagePromise, signal);
  }

  private async ensurePageOnce(gen: number): Promise<ChannelPage> {
    this.cancelUnload();
    if (!this.page) {
      const opened = await this.deps.openPage();
      if (gen !== this.pageGen) {
        try {
          opened.destroy();
        } catch {
          // Already destroyed.
        }
        throw new ChannelError('Direct channel was closed.', 'connect_failed');
      }
      this.page = opened;
    }
    const p = this.page;
    let installed = false;
    try {
      installed = await p.eval<boolean>(
        "typeof window.__msg === 'object' && window.__msg !== null",
        5_000
      );
    } catch {
      if (this.page === p) {
        this.page = null;
      }
      this.open = false;
      try {
        p.destroy();
      } catch {
        // Already destroyed.
      }
      throw new ChannelError('Direct channel page did not respond.', 'connect_failed');
    }

    if (gen !== this.pageGen || this.page !== p) {
      throw new ChannelError('Direct channel was closed.', 'connect_failed');
    }

    if (!this.open || !installed) {
      let origin: unknown = null;
      try {
        origin = await p.eval<string>('location.origin', 5_000);
      } catch {
        // Treat unreadable origin as non-Muse page and recycle it.
      }
      if (gen !== this.pageGen || this.page !== p) {
        throw new ChannelError('Direct channel was closed.', 'connect_failed');
      }
      if (origin !== GW_ORIGIN) {
        this.page = null;
        this.open = false;
        try {
          p.destroy();
        } catch {
          // Already destroyed.
        }
        throw new ChannelError(MUSE_UNREACHABLE, 'connect_failed');
      }
    }

    if (!installed) {
      this.open = false;
      await p.eval(this.deps.script(), 10_000);
      if (gen !== this.pageGen || this.page !== p) {
        throw new ChannelError('Direct channel was closed.', 'connect_failed');
      }
    }
    return p;
  }

  private async call<T>(
    schema: BridgeSchema<T>,
    expr: string,
    what: string,
    timeoutMs = GW_JSON_TIMEOUT_MS + 5_000,
    signal?: AbortSignal
  ): Promise<T> {
    throwIfAborted(signal);
    const p = await this.ensurePage(signal);
    throwIfAborted(signal);
    let raw: unknown;
    try {
      raw = await raceAbort(p.eval(`window.__msg.${expr}`, timeoutMs), signal);
    } catch (e) {
      if (e instanceof ChannelError && e.reason === 'cancelled') {
        throw e;
      }
      await this.checkOpen();
      const detail = String((e as Error)?.message ?? e).slice(0, 120);
      throw new ChannelError(`Direct channel error (${what}): ${detail}`, 'stream_lost');
    }
    return parse(schema, raw, what);
  }

  async checkOpen(): Promise<boolean> {
    const p = this.page;
    if (!p || !this.open) {
      this.open = this.open && Boolean(p);
      return this.open;
    }
    try {
      this.open = parse(StateResult, await p.eval('window.__msg.state()', 5_000), 'state').open;
    } catch {
      this.open = false;
    }
    return this.open;
  }

  async connect(signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    if (this.probePromise) {
      await raceAbort(
        this.probePromise.then(
          () => undefined,
          () => undefined
        ),
        signal
      );
      throwIfAborted(signal);
    }

    let op = this.connectOp;
    if (!op) {
      const internalAbort = new AbortController();
      const created: {
        promise: Promise<void>;
        waiters: number;
        internalAbort: AbortController;
      } = {
        promise: Promise.resolve(),
        waiters: 0,
        internalAbort
      };
      created.promise = this.connectOnce(internalAbort.signal).finally(() => {
        if (this.connectOp === created) {
          this.connectOp = null;
        }
      });
      // Prevent unhandled rejection when all callers abort before connectOnce settles.
      created.promise.catch(() => undefined);
      this.connectOp = created;
      op = created;
    }

    op.waiters += 1;
    try {
      await raceAbort(op.promise, signal);
    } finally {
      op.waiters -= 1;
      if (signal?.aborted && op.waiters <= 0) {
        op.internalAbort.abort();
        if (this.connectOp === op) {
          this.connectOp = null;
        }
      }
    }
  }

  private async connectOnce(signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const p = await this.ensurePage(signal);
    throwIfAborted(signal);
    if (this.open) {
      const st = parse(
        StateResult,
        await raceAbort(p.eval('window.__msg.state()', 5_000), signal),
        'state'
      );
      if (st.open) {
        return;
      }
      this.open = false;
    }
    throwIfAborted(signal);
    const resolved = await raceAbort(
      p.resolveProxy(GW_PROXY_CHECK_URL).catch(() => 'DIRECT'),
      signal
    );
    throwIfAborted(signal);
    if (isDirect(resolved) && !this.deps.directAllowed?.()) {
      throw new ChannelError('Account proxy is unavailable for direct channel.', 'proxy');
    }
    this.lastWake = null;
    const r = await this.call(ConnectResult, 'connect()', 'connect', GW_CONNECT_TIMEOUT_MS, signal);
    throwIfAborted(signal);
    this.lastWake = r.wake ?? null;
    if (r.ok) {
      this.open = true;
      this.authFails = 0;
      this.lastWoke = r.woke === true;
      return;
    }
    const signalClass = classifyGatewaySignal(r.status, r.step, r.message);
    if (signalClass === 'needs_login') {
      this.authFails += 1;
      if (this.authFails >= 2) {
        throw new ChannelError(r.message, 'needs_login', r.status);
      }
    } else if (signalClass) {
      throw new ChannelError(r.message, signalClass, r.status);
    }
    throw new ChannelError(r.message, r.reason, r.status);
  }

  async send(sessionId: string, items: SendItem[]): Promise<number> {
    const res = await this.call(
      StreamResult,
      `send(${js(sessionId)}, ${js(items)}, ${js(GW_NODE_ID)})`,
      'send',
      60_000
    );
    return res.stream;
  }

  async ack(stream: number): Promise<AckResult> {
    return this.call(AckResult, `ack(${js(stream)})`, 'ack', 10_000);
  }

  async subscribe(sessionId: string): Promise<void> {
    await this.call(StreamResult, `subscribe(${js(sessionId)})`, 'subscribe', 15_000);
  }

  async poll(): Promise<PollResult> {
    const r = await this.call(PollResult, 'poll()', 'poll', 10_000);
    this.open = r.open;
    return r;
  }

  async history(sessionId: string): Promise<GwHistory> {
    const r = await this.call(
      HistoryResult,
      `history(${js(sessionId)}, ${GW_HISTORY_LIMIT})`,
      'history',
      GW_JSON_TIMEOUT_MS + 10_000
    );
    if (r.status === null) {
      throw new ChannelError('Timed out reading conversation history.', 'stream_lost');
    }
    if (r.status === 404) {
      return { turns: [], userMsgs: 0, unknownShape: false };
    }
    if (r.status !== 200) {
      const signal = classifyGatewaySignal(r.status, null, r.reset?.reason ?? null);
      throw new ChannelError(
        `Reading conversation history failed with HTTP ${r.status}.`,
        signal ?? 'stream_lost',
        r.status
      );
    }
    if (!r.history) {
      throw new ChannelError('Conversation history returned an unexpected shape.', 'protocol_mismatch');
    }
    return {
      ...r.history,
      turns: r.history.turns.map((t) => ({
        ...t,
        user: { ...t.user, prompt: stripAttachmentMarkers(t.user.text) }
      }))
    };
  }

  async sessionState(sessionId: string): Promise<GwSessionState | null> {
    const r = await this.call(
      SessionsResult,
      `sessions(${GW_SESSION_LIST_LIMIT})`,
      'sessions',
      GW_JSON_TIMEOUT_MS + 10_000
    );
    if (r.status === null) {
      throw new ChannelError('Timed out reading session list.', 'stream_lost');
    }
    if (r.status !== 200) {
      const signal = classifyGatewaySignal(r.status, null, r.reset?.reason ?? null);
      throw new ChannelError(
        `Reading session list failed with HTTP ${r.status}.`,
        signal ?? 'stream_lost',
        r.status
      );
    }
    if (!r.sessions) {
      throw new ChannelError('Session list returned an unexpected shape.', 'protocol_mismatch');
    }
    const hit = r.sessions.find((x) => x.id === sessionId);
    return hit ? { status: hit.status, updatedAtMs: hit.updatedAtMs } : null;
  }

  async cancelTurn(sessionId: string): Promise<boolean> {
    if (!this.open) {
      return false;
    }
    try {
      return (await this.call(CancelResult, `cancel(${js(sessionId)})`, 'cancel', 20_000)).ok;
    } catch {
      return false;
    }
  }

  private async withFetchSlot<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    if (signal.aborted) {
      throw new ChannelError('Cancelled.', 'cancelled');
    }
    while (this.fetchSlots <= 0) {
      await new Promise<void>((resolve, reject) => {
        const waiter = (): void => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = (): void => {
          const idx = this.fetchWaiters.indexOf(waiter);
          if (idx !== -1) {
            this.fetchWaiters.splice(idx, 1);
          }
          reject(new ChannelError('Cancelled.', 'cancelled'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        this.fetchWaiters.push(waiter);
      });
      if (signal.aborted) {
        if (this.fetchSlots > 0) {
          this.fetchWaiters.shift()?.();
        }
        throw new ChannelError('Cancelled.', 'cancelled');
      }
    }
    this.fetchSlots -= 1;
    try {
      return await run();
    } finally {
      this.fetchSlots += 1;
      this.fetchWaiters.shift()?.();
    }
  }

  fetchFile(
    filePath: string,
    maxBytes: number,
    signal: AbortSignal
  ): Promise<{ data: Uint8Array; contentType: string | null }> {
    return this.withFetchSlot(signal, () =>
      this.fetchOne(
        `fileStart(${js(filePath)}, ${maxBytes}, ${GW_FILE_HEAD_TIMEOUT_MS})`,
        maxBytes,
        signal,
        false
      )
    );
  }

  async profileFs(op: PfsOp, args: Record<string, unknown>): Promise<PfsReply> {
    return this.call(PfsResult, `pfs(${js(op)}, ${js(args)})`, `pfs.${op}`, PFS_OP_BUDGET_MS[op] + 15_000);
  }

  async profileRead(filePath: string, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
    const r = await this.withFetchSlot(signal, () =>
      this.fetchOne(
        `pfsReadStart(${js(filePath)}, ${maxBytes}, ${GW_FILE_HEAD_TIMEOUT_MS})`,
        maxBytes,
        signal,
        true
      )
    );
    return r.data;
  }

  private async fetchOne(
    startExpr: string,
    maxBytes: number,
    signal: AbortSignal,
    allowEmpty: boolean
  ): Promise<{ data: Uint8Array; contentType: string | null }> {
    const start = await this.call(
      FileStartResult,
      startExpr,
      'fileStart',
      GW_FILE_HEAD_TIMEOUT_MS + 15_000,
      signal
    );
    if (!start.fid && start.reset?.code === PAGE_REFUSED) {
      throw new ChannelError('Path is outside the employee profile scope.', 'fetch_failed');
    }
    if (!start.fid) {
      throw new ChannelError(
        `Failed to download file (HTTP ${start.status ?? 'timeout'}).`,
        'fetch_failed',
        start.status
      );
    }
    if (start.length !== null && start.length > maxBytes) {
      await this.page
        ?.eval(`window.__msg && window.__msg.fileDone(${js(start.fid)})`, 5_000)
        .catch(() => undefined);
      throw new ChannelError(`File is too large (${start.length} bytes).`, 'fetch_failed');
    }

    const parts: Buffer[] = [];
    let total = 0;
    const deadline = Date.now() + GW_FETCH_TIMEOUT_MS;
    try {
      for (;;) {
        if (signal.aborted) {
          throw new ChannelError('Cancelled.', 'cancelled');
        }
        if (Date.now() > deadline) {
          throw new ChannelError(
            `File download exceeded ${Math.round(GW_FETCH_TIMEOUT_MS / 60_000)} minutes.`,
            'fetch_failed'
          );
        }
        const r = await this.call(
          FileNextResult,
          `fileNext(${js(start.fid)}, ${GW_FILE_PIECE_WAIT_MS})`,
          'fileNext',
          GW_FILE_PIECE_WAIT_MS + 15_000,
          signal
        );
        if (signal.aborted) {
          throw new ChannelError('Cancelled.', 'cancelled');
        }
        if (r.b64) {
          const b = Buffer.from(r.b64, 'base64');
          total += b.length;
          if (total > maxBytes) {
            throw new ChannelError(`File exceeded size limit (> ${maxBytes} bytes).`, 'fetch_failed');
          }
          parts.push(b);
        }
        if (r.reset) {
          throw new ChannelError(`Failed to download file (${r.reset.reason}).`, 'fetch_failed');
        }
        if (r.done) {
          break;
        }
      }
    } finally {
      await this.page
        ?.eval(`window.__msg && window.__msg.fileDone(${js(start.fid)})`, 5_000)
        .catch(() => undefined);
    }

    if (!total && !allowEmpty) {
      throw new ChannelError('Downloaded file is empty.', 'fetch_failed');
    }
    if (start.length !== null && total !== start.length) {
      throw new ChannelError(
        `Downloaded file is incomplete (${total}/${start.length} bytes).`,
        'fetch_failed'
      );
    }
    return { data: new Uint8Array(Buffer.concat(parts, total)), contentType: start.contentType };
  }

  async uploadFile(data: Uint8Array, filename: string, signal: AbortSignal): Promise<string> {
    const target = uploadTarget(filename, this.uploadSeq++, randomUUID().slice(0, 4), randomUUID());
    const fsCall = (op: FsOp, body: Record<string, unknown>) =>
      this.call(FsResult, `fs(${js(op)}, ${js(body)})`, `fs.${op}`, FS_REQUEST_TIMEOUT_MS + 15_000);
    return uploadToWorkspace(
      {
        fs: fsCall,
        toBase64: (b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64'),
        signal
      },
      data,
      target
    );
  }

  async probe(): Promise<{ ok: boolean; reason: ChannelError['reason'] | null; message: string }> {
    if (this.probePromise) {
      return this.probePromise;
    }
    const run = (async () => {
      if (this.connectOp) {
        await this.connectOp.promise.catch(() => undefined);
      }
      try {
        const p = await this.ensurePage();
        const resolved = await p.resolveProxy(GW_PROXY_CHECK_URL).catch(() => 'DIRECT');
        if (isDirect(resolved) && !this.deps.directAllowed?.()) {
          return {
            ok: false,
            reason: 'proxy' as const,
            message: 'Account proxy is unavailable for direct channel.'
          };
        }
        const r = await this.call(
          ProbeResult,
          'probe()',
          'probe',
          GW_CONNECT_TIMEOUT_MS + GW_JSON_TIMEOUT_MS + 5_000
        );
        this.open = r.ok;
        if (r.ok) {
          return { ok: true, reason: null, message: '' };
        }
        const signal = classifyGatewaySignal(r.status, r.step, r.message);
        return { ok: false, reason: signal ?? ('connect_failed' as const), message: r.message };
      } catch (e) {
        if (e instanceof ChannelError) {
          return { ok: false, reason: e.reason, message: e.message };
        }
        return { ok: false, reason: 'connect_failed' as const, message: String(e).slice(0, 200) };
      }
    })().finally(() => {
      if (this.probePromise === run) {
        this.probePromise = null;
      }
    });
    this.probePromise = run;
    return run;
  }

  close(opts: { unloadPage?: boolean } = {}): void {
    this.open = false;
    this.cancelUnload();
    if (this.connectOp) {
      this.connectOp.internalAbort.abort();
      this.connectOp = null;
    }
    if (opts.unloadPage) {
      this.pageGen += 1;
      this.ensurePagePromise = null;
    }
    const p = this.page;
    if (!p) {
      return;
    }
    const closed = p.eval('window.__msg && window.__msg.close()', 3_000).catch(() => undefined);
    const unload = (): void => {
      if (this.page !== p || this.open) {
        return;
      }
      this.page = null;
      void closed.finally(() => {
        try {
          p.destroy();
        } catch {
          // Already destroyed.
        }
      });
    };
    if (opts.unloadPage) {
      unload();
      return;
    }
    const scheduleUnload = (): void => {
      this.unloadTimer = setTimeout(() => {
        this.unloadTimer = null;
        if (this.page !== p || this.open) {
          return;
        }
        if (this.deps.isInUse?.()) {
          scheduleUnload();
          return;
        }
        unload();
      }, this.deps.unloadAfterMs ?? HTTP_PAGE_UNLOAD_MS);
      (this.unloadTimer as { unref?: () => void }).unref?.();
    };
    scheduleUnload();
  }

  memoryBytes(): number | null {
    return this.page?.memoryBytes() ?? null;
  }
}

export class GatewayChannelManager {
  private readonly getSession: (accountId: string) => Electron.Session;
  private readonly prepareSession: (accountId: string, sess: Electron.Session) => Promise<void> | void;
  private readonly isRouteOpen: (accountId: string) => boolean;
  private readonly isDirectAllowed: (accountId: string) => boolean;
  private readonly scriptLoader: () => string;
  private readonly unloadAfterMs?: number;
  private readonly electronLoader: () => typeof import('electron');
  private readonly onChannelClose?: (accountId: string) => void;

  private readonly channels = new Map<string, ElectronHttpChannel>();
  private readonly epochs = new Map<string, number>();
  private readonly useCounts = new Map<string, number>();
  private readonly openingPromises = new Map<string, Promise<ChannelPage>>();

  constructor(opts: GatewayChannelManagerOptions) {
    this.getSession = opts.getSession;
    this.prepareSession = opts.prepareSession;
    this.isRouteOpen = opts.isRouteOpen;
    this.isDirectAllowed = opts.isDirectAllowed;
    this.scriptLoader =
      opts.scriptLoader ?? (() => fs.readFileSync(resolveGatewayPageScriptPath(), 'utf8'));
    this.unloadAfterMs = opts.unloadAfterMs;
    this.electronLoader = opts.electronLoader ?? loadElectron;
    this.onChannelClose = opts.onChannelClose;
  }

  private epochFor(accountId: string): number {
    return this.epochs.get(accountId) ?? 0;
  }

  private bumpEpoch(accountId: string): void {
    this.epochs.set(accountId, this.epochFor(accountId) + 1);
    this.openingPromises.delete(accountId);
  }

  useChannel(accountId: string): () => void {
    this.useCounts.set(accountId, (this.useCounts.get(accountId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = (this.useCounts.get(accountId) ?? 0) - 1;
      if (next <= 0) {
        this.useCounts.delete(accountId);
      } else {
        this.useCounts.set(accountId, next);
      }
    };
  }

  isChannelInUse(accountId: string): boolean {
    return (this.useCounts.get(accountId) ?? 0) > 0;
  }

  private openPageForAccount(accountId: string): Promise<ChannelPage> {
    const existing = this.openingPromises.get(accountId);
    if (existing) {
      return existing;
    }
    const opening = this.openPageForAccountOnce(accountId).finally(() => {
      if (this.openingPromises.get(accountId) === opening) {
        this.openingPromises.delete(accountId);
      }
    });
    this.openingPromises.set(accountId, opening);
    return opening;
  }

  private async openPageForAccountOnce(accountId: string): Promise<ChannelPage> {
    if (!this.isRouteOpen(accountId)) {
      throw new ChannelError('Account route is blocked.', 'proxy');
    }

    const epoch = this.epochFor(accountId);
    const sess = this.getSession(accountId);
    await this.prepareSession(accountId, sess);

    if (epoch !== this.epochFor(accountId)) {
      throw new ChannelError('Direct channel was closed.', 'connect_failed');
    }
    if (!this.isRouteOpen(accountId)) {
      throw new ChannelError('Account route is blocked.', 'proxy');
    }

    const { BrowserWindow, app } = this.electronLoader();
    const win = new BrowserWindow({
      show: false,
      width: 480,
      height: 320,
      backgroundColor: '#07080a',
      webPreferences: {
        session: sess,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        spellcheck: false,
        images: false
      }
    });

    let gone = false;
    let destroyedByCaller = false;
    let closeRequested = false;
    let destroyFallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const clearDestroyFallback = (): void => {
      if (destroyFallbackTimer) {
        clearTimeout(destroyFallbackTimer);
        destroyFallbackTimer = null;
      }
    };

    const forceDestroy = (): void => {
      clearDestroyFallback();
      try {
        if (!win.isDestroyed()) {
          win.destroy();
        }
      } catch {
        // Ignore teardown errors on already-destroyed windows.
      }
    };

    const destroyWindow = (): void => {
      destroyedByCaller = true;
      gone = true;
      if (closeRequested) {
        return;
      }
      closeRequested = true;
      try {
        if (win.isDestroyed()) {
          return;
        }
        win.once('closed', clearDestroyFallback);
        destroyFallbackTimer = setTimeout(() => {
          destroyFallbackTimer = null;
          forceDestroy();
        }, 500);
        (destroyFallbackTimer as { unref?: () => void }).unref?.();
        win.close();
      } catch {
        forceDestroy();
      }
    };

    win.setMenu(null);
    win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => {
      event.preventDefault();
    });
    win.webContents.on('will-redirect', (event, url) => {
      try {
        if (new URL(url).origin !== GW_ORIGIN) {
          event.preventDefault();
        }
      } catch {
        event.preventDefault();
      }
    });
    win.webContents.on('render-process-gone', () => {
      if (destroyedByCaller) {
        return;
      }
      gone = true;
      const ch = this.channels.get(accountId);
      if (ch) {
        ch.close({ unloadPage: true });
      }
      destroyWindow();
      this.onChannelClose?.(accountId);
    });

    try {
      await win.loadURL(GW_PAGE_URL);
    } catch {
      destroyWindow();
      throw new ChannelError(MUSE_UNREACHABLE, 'connect_failed');
    }

    if (epoch !== this.epochFor(accountId)) {
      destroyWindow();
      throw new ChannelError('Direct channel was closed.', 'connect_failed');
    }
    if (!this.isRouteOpen(accountId)) {
      destroyWindow();
      throw new ChannelError('Account route is blocked.', 'proxy');
    }

    return {
      eval: async <T>(code: string, timeoutMs = 15_000): Promise<T> => {
        if (gone || win.isDestroyed()) {
          throw new Error('Direct channel page is closed.');
        }
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          return await Promise.race([
            win.webContents.executeJavaScript(code, false) as Promise<T>,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => {
                reject(new Error(`Direct channel evaluation timed out after ${timeoutMs} ms.`));
              }, timeoutMs);
              (timer as { unref?: () => void }).unref?.();
            })
          ]);
        } finally {
          if (timer) {
            clearTimeout(timer);
          }
        }
      },
      resolveProxy: (url: string) => sess.resolveProxy(url),
      memoryBytes: () => {
        try {
          if (gone || win.isDestroyed()) {
            return null;
          }
          if (!app || typeof app.getAppMetrics !== 'function') {
            return null;
          }
          const pid = win.webContents.getOSProcessId();
          const metric = app.getAppMetrics().find((m) => m.pid === pid);
          if (!metric || typeof metric.memory?.workingSetSize !== 'number') {
            return null;
          }
          return metric.memory.workingSetSize * 1024;
        } catch {
          return null;
        }
      },
      destroy: destroyWindow
    };
  }

  channelFor(accountId: string): ElectronHttpChannel {
    let channel = this.channels.get(accountId);
    if (!channel) {
      channel = new ElectronHttpChannel({
        openPage: () => this.openPageForAccount(accountId),
        script: this.scriptLoader,
        unloadAfterMs: this.unloadAfterMs,
        directAllowed: () => this.isDirectAllowed(accountId),
        isInUse: () => this.isChannelInUse(accountId)
      });
      this.channels.set(accountId, channel);
    }
    return channel;
  }

  probeAccount(
    accountId: string
  ): Promise<{ ok: boolean; reason: ChannelError['reason'] | null; message: string }> {
    return this.channelFor(accountId).probe();
  }

  getChannelState(accountId: string): GatewayChannelState {
    const channel = this.channels.get(accountId);
    return {
      hasChannel: Boolean(channel),
      hasPage: channel ? channel.hasPage() : false,
      open: channel ? channel.isOpen() : false,
      memoryBytes: channel ? channel.memoryBytes() : null
    };
  }

  closeAccount(accountId: string, opts?: { unloadPage?: boolean }): void {
    this.bumpEpoch(accountId);
    const channel = this.channels.get(accountId);
    if (!channel) {
      return;
    }
    channel.close(opts);
    this.onChannelClose?.(accountId);
  }

  dropAccount(accountId: string): void {
    this.bumpEpoch(accountId);
    const channel = this.channels.get(accountId);
    if (!channel) {
      return;
    }
    this.channels.delete(accountId);
    channel.close({ unloadPage: true });
    this.onChannelClose?.(accountId);
  }

  closeAccounts(accountIds: readonly string[], opts?: { unloadPage?: boolean }): void {
    for (const accountId of accountIds) {
      this.closeAccount(accountId, opts);
    }
  }

  disposeAll(): void {
    const entries = Array.from(this.channels.entries());
    this.channels.clear();
    for (const [accountId, channel] of entries) {
      this.bumpEpoch(accountId);
      channel.close({ unloadPage: true });
      this.onChannelClose?.(accountId);
    }
  }
}
