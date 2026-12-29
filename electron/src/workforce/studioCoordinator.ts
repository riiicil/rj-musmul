// Pure TypeScript Studio coordinator: Image 2 / Video 2 queue scheduling,
// Direct Gateway job execution, <= 2 MiB inline image fitting, chunked
// workspace uploads, no-ack history reconciliation, batches, cumulative video
// extend chains, local library, and OS Trash integration. Zero Electron imports.

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SendItem } from '../gateway/bridge';
import {
  TERMINAL_STATUS,
  sessionSaysDone,
  turnLooksDone,
  type GwEvent,
  type GwFile,
  type GwHistory,
  type GwTurn
} from '../gateway/events';
import { ChannelError, type HttpChannel } from '../gateway/httpChannel';
import {
  GW_HISTORY_FALLBACK_MS,
  GW_POLL_MS,
  classifyGatewaySignal
} from '../gateway/httpProtocol';
import { UploadError } from '../gateway/upload';
import { autoWorkOf } from './employeeRules';
import type { AccountLeaseCoordinator } from './lease';
import { InvalidMediaError, type StudioMediaStore, type StoredOutput } from './studioMedia';
import {
  AFTER_SUBMIT,
  CHAT_ATTACH_FILE_MAX,
  CHAT_ATTACH_MAX,
  CHAT_ATTACH_TOTAL_MAX,
  CHAT_OUTPUT_FILE_MAX_BYTES,
  CHAT_OUTPUT_TURN_MAX_BYTES,
  DEFAULT_GLOBAL_CONCURRENCY,
  DISK_PAUSE_BYTES,
  DISK_WARN_BYTES,
  ERROR_LABEL,
  HTTP_ACK_TIMEOUT_MS,
  HTTP_FETCH_RETRY_DELAYS_MS,
  HTTP_IDLE_CLOSE_MS,
  HTTP_MEDIA_GRACE_MS,
  HTTP_RECONCILE_GIVE_UP_MS,
  HTTP_RECONCILE_READS,
  HTTP_RECONCILE_SPAN_MS,
  HTTP_RECONNECT_DELAYS_MS,
  HTTP_STABLE_READ_GAP_MS,
  HTTP_TIMEOUT_MS,
  HTTP_VIDEO_MEDIA_GRACE_MS,
  IMAGE_INLINE_MAX_BYTES,
  JOB_LABEL,
  MUSE_EXTEND_MAX_STEPS,
  MUSE_EXTEND_TIMEOUT_MS,
  PRE_SUBMIT,
  PRIORITY_BATCH,
  PRIORITY_BUMPED,
  PRIORITY_STANDALONE,
  REF_MAX_PER_JOB,
  REPEAT_MAX,
  REPEAT_MIN,
  StudioCommandError,
  TERMINAL,
  ageHttpHealth,
  assertTransition,
  buildMessage,
  buildMuseExtendMessage,
  canOpenFile,
  canPreviewText,
  classifyMuseReply,
  extOf,
  fittedName,
  httpUsable,
  incompatibleAppWide,
  initialHealth,
  isInProgressMediaAck,
  isRetryableError,
  isShrinkableImage,
  leafName,
  limitOutputs,
  looksLikeSegment,
  museExtendEligibility,
  museSandboxLocator,
  nextMuseChainStep,
  normaliseDirective,
  outputExt,
  parseBatchText,
  preSubmitRetryDelay,
  publicJob,
  recordHttpFailure,
  recordHttpSuccess,
  remainingSteps,
  samePrompt,
  scheduleStudioJobs,
  stripHatchWidgetTokens,
  submitGap,
  summarizeBatch,
  truncateUtf8,
  validateChatPrompt,
  validateMuseExtend,
  validatePrompt,
  type Batch,
  type BatchRow,
  type BatchSettings,
  type ChainPlan,
  type ChainStatus,
  type ErrorClass,
  type ExtendInfo,
  type ExtendMode,
  type FittedImage,
  type HttpHealth,
  type HttpReason,
  type SendTurn,
  type StudioAccount,
  type StudioJobKind,
  type StudioJobMode,
  type StudioJobState
} from './studioRules';
import {
  DEFAULT_JOB_ATTEMPTS_LIMIT,
  MAX_JOB_ATTEMPTS_LIMIT,
  type AssetQuery,
  type AssetRecord,
  type AttemptRow,
  type ChainRow,
  type JobOrigin,
  type JobQuery,
  type JobRow,
  type MuseSourceRef,
  type OriginFilter,
  type RefRow,
  type StudioStore
} from './studioStore';
import type { TaskAssetRecord, TaskJobRecord } from './taskService';
import type { WorkforceAccount } from './employeeRules';
import { isTaskTurnRequest } from './taskService';

export const GW_CONV_PREFIX = 'gw:';
export const PRE_SEND_CONNECT_BUDGET_MS = 90_000;

const MEDIA_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'mp4']);
const TECH_REASONS = new Set<HttpReason>([
  'connect_failed',
  'stream_lost',
  'protocol_mismatch',
  'fetch_failed',
  'no_ack'
]);
const SIGNAL_CLASS: Record<string, ErrorClass> = {
  needs_login: 'SESSION_EXPIRED',
  checkpoint: 'CHECKPOINT',
  quota: 'QUOTA_LIMIT',
  anomaly: 'ANOMALY_REPORTED',
  daemon_startup: 'PRE_SUBMIT_TRANSIENT',
  proxy: 'PROXY_FAILED'
};
const TECH_CLASS: Record<string, ErrorClass> = {
  connect_failed: 'HTTP_CONNECT_FAILED',
  stream_lost: 'HTTP_STREAM_LOST',
  protocol_mismatch: 'HTTP_PROTOCOL_MISMATCH',
  fetch_failed: 'HTTP_FETCH_FAILED',
  no_ack: 'HTTP_STREAM_LOST'
};

export interface StudioTimings {
  ackTimeoutMs: number;
  reconnectDelaysMs: readonly number[];
  fetchRetryDelaysMs: readonly number[];
  reconcileReads: number;
  reconcileSpanMs: number;
  reconcileGiveUpMs: number;
  stableGapMs: number;
  mediaGraceMs: number;
  videoMediaGraceMs?: number;
  idleCloseMs: number;
  pollMs: number;
  historyFallbackMs: number;
  preSendBudgetMs: number;
  timeoutMs: { chat: number; image: number; video: number };
  submitGap: () => number;
}

export const DEFAULT_STUDIO_TIMINGS: StudioTimings = {
  ackTimeoutMs: HTTP_ACK_TIMEOUT_MS,
  reconnectDelaysMs: HTTP_RECONNECT_DELAYS_MS,
  fetchRetryDelaysMs: HTTP_FETCH_RETRY_DELAYS_MS,
  reconcileReads: HTTP_RECONCILE_READS,
  reconcileSpanMs: HTTP_RECONCILE_SPAN_MS,
  reconcileGiveUpMs: HTTP_RECONCILE_GIVE_UP_MS,
  stableGapMs: HTTP_STABLE_READ_GAP_MS,
  mediaGraceMs: HTTP_MEDIA_GRACE_MS,
  videoMediaGraceMs: HTTP_VIDEO_MEDIA_GRACE_MS,
  idleCloseMs: HTTP_IDLE_CLOSE_MS,
  pollMs: GW_POLL_MS,
  historyFallbackMs: GW_HISTORY_FALLBACK_MS,
  preSendBudgetMs: PRE_SEND_CONNECT_BUDGET_MS,
  timeoutMs: HTTP_TIMEOUT_MS,
  submitGap: () => submitGap()
};

export interface StudioNotice {
  kind: 'batch_done' | 'chain_done' | 'chain' | 'review' | 'info';
  title: string;
  body: string;
  route: string;
}

export interface StudioCoordinatorDeps {
  store: StudioStore;
  media: StudioMediaStore;
  leases: AccountLeaseCoordinator;
  channelFor: (accountId: string) => HttpChannel;
  dropChannel?: (accountId: string) => void;
  accounts: () => WorkforceAccount[];
  account: (id: string) => WorkforceAccount | null;
  staffOf?: (accountId: string) => { busy: boolean; mediaWhenStaffed?: boolean } | null;
  shrinkImage?: (bytes: Uint8Array, maxBytes: number) => FittedImage | null;
  trashItem: (filePath: string) => Promise<void>;
  showItemInFolder?: (filePath: string) => void;
  openPath?: (filePath: string) => Promise<string>;
  diskFree?: (dir: string) => Promise<number | null>;
  emit: (type: string, payload: unknown) => void;
  notify?: (n: StudioNotice) => void;
  jobChanged?: (job: { id: string; kind: StudioJobKind }) => void;
  log: (
    level: 'info' | 'warn' | 'error',
    scope: string,
    msg: string,
    data?: Record<string, unknown>
  ) => void;
  now?: () => number;
  timers?: boolean;
  timings?: Partial<StudioTimings>;
  globalConcurrency?: number;
}

export interface ExtendChainView {
  id: string;
  accountId: string | null;
  rootAssetId: string;
  mode: ExtendMode;
  directive: string | null;
  plan: ChainPlan;
  maxSteps: number;
  stepsDone: number;
  status: ChainStatus;
  reason: string | null;
  lastAssetId: string | null;
  lastDurationMs: number | null;
  currentJobId: string | null;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export interface ChainStepView {
  step: number;
  jobId: string;
  state: StudioJobState;
  assetId: string | null;
  durationMs: number | null;
  at: number;
}

export interface JobDetailOptions {
  attemptsLimit?: number;
  attemptsOffset?: number;
}

export interface JobDetailResult {
  job: Omit<JobRow, 'remoteSessionId' | 'baselineUserMsgs'>;
  attempts: AttemptRow[];
  attemptsTotal: number;
  attemptsLimit: number;
  attemptsOffset: number;
  attemptsTruncated: boolean;
  assets: AssetRecord[];
}

export interface StudioSnapshot {
  jobs: Array<Omit<JobRow, 'remoteSessionId' | 'baselineUserMsgs'> & { assets: AssetRecord[] }>;
  batches: Batch[];
  chains: ExtendChainView[];
  counts: {
    unfinished: number;
    review: number;
    failedUnseen: number;
    running: number;
    assets: number;
  };
  diskState: 'ok' | 'warn' | 'paused';
  diskFreeBytes: number | null;
  compat: 'ok' | 'incompatible' | 'unknown';
  busyConversations: Record<string, string>;
  rev: number;
}

class AbortedError extends Error {
  constructor() {
    super('Aborted.');
    this.name = 'AbortedError';
  }
}

class TurnFailedError extends Error {
  constructor(
    readonly cls: ErrorClass,
    message: string,
    readonly review = false
  ) {
    super(message);
    this.name = 'TurnFailedError';
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new AbortedError();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new AbortedError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new AbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    (timer as { unref?: () => void }).unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function withBudget<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ChannelError('Timed out connecting to Muse direct channel.', 'connect_failed'));
    }, Math.max(1, ms));
    (timer as { unref?: () => void }).unref?.();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function resolveRealPathBestEffort(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    // Target may not exist yet; resolve nearest existing ancestor to catch symlinked parent dirs.
    const missing: string[] = [];
    let cur = resolved;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) {
        return resolved;
      }
      missing.push(path.basename(cur));
      cur = parent;
      try {
        const realParent = fs.realpathSync(cur);
        return path.join(realParent, ...missing.reverse());
      } catch {
        // Keep walking up.
      }
    }
  }
}

export function isPathInsideDir(
  filePath: string,
  baseDir: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!filePath || !baseDir) return false;
  const p = platform === 'win32' ? path.win32 : path.posix;
  let resolvedBase = p.resolve(baseDir);
  let resolvedFile = p.resolve(filePath);
  if (platform === process.platform) {
    resolvedBase = resolveRealPathBestEffort(resolvedBase);
    resolvedFile = resolveRealPathBestEffort(resolvedFile);
  }
  const normBase = platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase;
  const normFile = platform === 'win32' ? resolvedFile.toLowerCase() : resolvedFile;
  const rel = p.relative(normBase, normFile);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${p.sep}`) || rel.startsWith('../')) return false;
  if (p.isAbsolute(rel)) return false;
  if (platform === 'win32' && (/^[a-z]:/i.test(rel) || rel.startsWith('\\\\'))) return false;
  return true;
}

export function rerootLibraryAssetPath(storedPath: string, libraryDir: string): string | null {
  if (typeof storedPath !== 'string' || typeof libraryDir !== 'string') return null;
  const trimmed = storedPath.trim();
  const base = libraryDir.trim();
  if (!trimmed || !base || trimmed.includes('\0')) return null;

  const normalized = trimmed.replace(/\\/g, '/');
  const lower = normalized.toLowerCase();
  const marker = '/library/';
  const markerIdx = lower.lastIndexOf(marker);

  let tail: string;
  if (markerIdx !== -1) {
    tail = normalized.slice(markerIdx + marker.length);
  } else if (lower.startsWith('library/')) {
    tail = normalized.slice('library/'.length);
  } else {
    if (
      normalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalized) ||
      path.isAbsolute(trimmed) ||
      path.win32.isAbsolute(trimmed)
    ) {
      return null;
    }
    tail = normalized;
  }

  if (!tail || tail.startsWith('/') || /^[a-zA-Z]:/.test(tail)) return null;
  const rawSegments = tail.split('/');
  const segments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '..' || /^[a-zA-Z]:/.test(seg)) return null;
    if (seg === '.') continue;
    segments.push(seg);
  }
  if (!segments.length) return null;

  const candidate = path.join(base, ...segments);
  return isPathInsideDir(candidate, base) ? candidate : null;
}

export function rerootRefPath(storedPath: string, refsDir: string): string | null {
  if (typeof storedPath !== 'string' || typeof refsDir !== 'string') return null;
  const trimmed = storedPath.trim();
  const base = refsDir.trim();
  if (!trimmed || !base || trimmed.includes('\0')) return null;

  const normalized = trimmed.replace(/\\/g, '/');
  const lower = normalized.toLowerCase();
  const marker = '/refs/';
  const markerIdx = lower.lastIndexOf(marker);

  let tail: string;
  if (markerIdx !== -1) {
    tail = normalized.slice(markerIdx + marker.length);
  } else if (lower.startsWith('refs/')) {
    tail = normalized.slice('refs/'.length);
  } else {
    if (
      normalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalized) ||
      path.isAbsolute(trimmed) ||
      path.win32.isAbsolute(trimmed)
    ) {
      return null;
    }
    tail = normalized;
  }

  if (!tail || tail.startsWith('/') || /^[a-zA-Z]:/.test(tail)) return null;
  const rawSegments = tail.split('/');
  const segments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '..' || /^[a-zA-Z]:/.test(seg)) return null;
    if (seg === '.') continue;
    segments.push(seg);
  }
  if (!segments.length) return null;

  const candidate = path.join(base, ...segments);
  return isPathInsideDir(candidate, base) ? candidate : null;
}

export function attachmentName(ref: { filename?: string | null; sha256: string; mime: string }): string {
  // eslint-disable-next-line no-control-regex
  const given = (ref.filename ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120);
  return given || `ref-${ref.sha256.slice(0, 12)}.${outputExt(null, null, ref.mime)}`;
}

export function sentText(
  job: Pick<JobRow, 'kind' | 'mode' | 'prompt'>,
  referenceMedia?: 'image' | 'video'
): string {
  return job.kind === 'chat' ? job.prompt : buildMessage(job.kind, job.mode, job.prompt, referenceMedia);
}

export function wantedMedia(kind: StudioJobKind, files: readonly GwFile[]): GwFile[] {
  const prefix = kind === 'video' ? 'video/' : 'image/';
  const re = kind === 'video' ? /\.(mp4|mov|webm)$/i : /\.(png|jpe?g|webp|gif)$/i;
  return files.filter((f) => (f.mime ? f.mime.startsWith(prefix) : re.test(f.path)));
}

function userSaid(prompt: string, turn: GwTurn): boolean {
  return (
    samePrompt(prompt, turn.user.text) ||
    (turn.user.prompt !== turn.user.text && samePrompt(prompt, turn.user.prompt))
  );
}

export function matchTurn(
  h: GwHistory,
  prompt: string,
  baseline: number | null
): { kind: 'found'; turn: GwTurn } | { kind: 'missing' } | { kind: 'ambiguous' } {
  if (baseline === null) {
    const hits = h.turns.filter((t) => userSaid(prompt, t));
    if (hits.length === 1) return { kind: 'found', turn: hits[0] };
    if (hits.length > 1 || (h.turns.length > 0 && hits.length === 0)) {
      return h.turns.length ? { kind: 'ambiguous' } : { kind: 'missing' };
    }
    return { kind: 'missing' };
  }
  if (h.userMsgs <= baseline) return { kind: 'missing' };
  const t = h.turns[baseline];
  if (h.userMsgs === baseline + 1 && t && userSaid(prompt, t)) {
    return { kind: 'found', turn: t };
  }
  return { kind: 'ambiguous' };
}

export function sourceInHistory(h: GwHistory, output: string): 'ok' | 'missing' | 'not_tip' {
  const videoTurns = h.turns.filter((t) => wantedMedia('video', t.files).length > 0);
  const holds = (t: GwTurn): boolean => t.files.some((f) => museSandboxLocator(f.path) === output);
  if (!videoTurns.some(holds)) return 'missing';
  return holds(videoTurns[videoTurns.length - 1]) ? 'ok' : 'not_tip';
}

function mergeFiles(a: readonly GwFile[], b: readonly GwFile[]): GwFile[] {
  const out = [...a];
  for (const f of b) {
    if (!out.some((x) => x.path === f.path)) out.push(f);
  }
  return out;
}

type Listener = (e: GwEvent | { kind: 'channel'; open: boolean }) => void;

export class StudioCoordinator {
  readonly store: StudioStore;
  readonly media: StudioMediaStore;
  readonly timings: StudioTimings;
  private readonly globalCap: number;

  private readonly running = new Map<
    string,
    { accountId: string; abort: AbortController; promise: Promise<void> }
  >();
  private readonly health = new Map<string, HttpHealth>();
  private readonly mismatch = new Map<string, number>();
  private compat: 'ok' | 'incompatible' | 'unknown' = 'unknown';

  private readonly listeners = new Map<string, Map<string, Set<Listener>>>();
  private readonly subscribedByChannel = new WeakMap<HttpChannel, Set<string>>();
  private readonly subscribingByChannel = new WeakMap<HttpChannel, Map<string, Promise<void>>>();
  private readonly pumps = new Map<string, Promise<void>>();
  private readonly connecting = new Map<string, Promise<void>>();
  private readonly sendGate = new Map<string, Promise<void>>();
  private readonly lastSendAt = new Map<string, number>();
  private readonly holds = new Map<string, number>();

  private readonly batchDoneNotified = new Set<string>();
  private readonly chainNotified = new Set<string>();
  private readonly unsubLeases: () => void;

  private diskFreeBytes: number | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private schedTimer: ReturnType<typeof setTimeout> | null = null;
  private diskTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(private readonly d: StudioCoordinatorDeps) {
    this.store = d.store;
    this.media = d.media;
    this.timings = { ...DEFAULT_STUDIO_TIMINGS, ...d.timings };
    this.globalCap = d.globalConcurrency ?? DEFAULT_GLOBAL_CONCURRENCY;
    this.unsubLeases = d.leases.onChange((_accountId, summary) => {
      if (!summary.busy && !this.stopped) {
        this.requestSchedule();
      }
    });
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  // ------------------------------------------------------------------ lifecycle

  async init(): Promise<void> {
    this.recover();
    await this.refreshDisk();
    if (this.d.timers !== false) {
      this.tickTimer = setInterval(() => this.tick(), 1_000);
      this.tickTimer.unref?.();
      this.diskTimer = setInterval(() => void this.refreshDisk(), 60_000);
      this.diskTimer.unref?.();
    }
    this.requestSchedule();
  }

  recover(): { recovered: number; review: number } {
    const now = this.now();
    let recovered = 0;
    this.store.closeOpenAttempts(now, 'App closed before this attempt finished.');
    this.store.releaseFinishedConversationTurns();
    const nonTerminal = this.store.jobsInStates([
      'queued',
      'held',
      'preparing',
      'submitting',
      'submitted',
      'generating',
      'downloading',
      'download_retry',
      'retry_wait',
      'needs_review'
    ]);
    for (const j of nonTerminal) {
      if (j.state !== 'needs_review') recovered += 1;
      if (j.state === 'preparing' || (j.state === 'submitting' && !j.submitIntentAt)) {
        this.setJob(j, 'queued', { accountId: null });
      } else if (
        AFTER_SUBMIT.has(j.state) &&
        !j.remoteRef &&
        !j.remoteSessionId
      ) {
        this.setJob(j, 'needs_review', {
          errorClass: 'AMBIGUOUS_SUBMIT',
          errorMessage: 'Lost remote reference after restart.'
        });
      }
    }
    const activeIds = new Set(
      this.store
        .jobsInStates(['submitting', 'submitted', 'generating', 'downloading', 'download_retry'])
        .map((j) => j.id)
    );
    this.media.cleanupOrphans(activeIds);
    const review = this.store.countJobs(['needs_review']);
    this.d.log('info', 'studio', 'recovered queue', { recovered, review });
    return { recovered, review };
  }

  tick(): void {
    if (this.stopped) return;
    const now = this.now();
    for (const j of this.store.jobsInStates(['retry_wait'])) {
      if (j.stateUntil !== null && j.stateUntil <= now) {
        this.setJob(j, 'queued', { stateUntil: null });
      }
    }
    this.schedule();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubLeases();
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.schedTimer) {
      clearTimeout(this.schedTimer);
      this.schedTimer = null;
    }
    if (this.diskTimer) {
      clearInterval(this.diskTimer);
      this.diskTimer = null;
    }
    for (const r of this.running.values()) {
      r.abort.abort();
    }
    const pending = [...this.running.values()].map((r) => r.promise.catch(() => undefined));
    if (pending.length) {
      await Promise.allSettled(pending);
    }
    this.listeners.clear();
  }

  async idle(): Promise<void> {
    for (;;) {
      const pending = [...this.running.values()].map((r) => r.promise);
      if (!pending.length) return;
      await Promise.allSettled(pending);
    }
  }

  onAccountChanged(): void {
    if (!this.stopped) {
      this.requestSchedule();
    }
  }

  accountRemoved(accountId: string): void {
    for (const [jobId, r] of [...this.running.entries()]) {
      if (r.accountId !== accountId) continue;
      const j = this.store.getJob(jobId);
      if (j && PRE_SUBMIT.has(j.state)) {
        this.setJob(j, 'queued', { accountId: null });
      } else if (j && !TERMINAL.has(j.state) && j.state !== 'needs_review') {
        this.setJob(j, 'needs_review', {
          errorClass: 'AMBIGUOUS_SUBMIT',
          errorMessage: 'Account was removed while this job was running.'
        });
      }
      r.abort.abort();
    }
    const now = this.now();
    for (const c of this.store.chainsForAccount(accountId, ['running', 'waiting', 'needs_review'])) {
      this.store.updateChain(
        c.id,
        { status: 'stopped', reason: 'The account owning this video was removed.' },
        now
      );
      this.emitChain(c.id);
    }
    for (const j of this.store.jobsInStates(['queued', 'held', 'retry_wait', 'preparing'])) {
      if (j.boundAccountId === accountId) {
        this.setJob(j, 'cancelled', {
          errorMessage: 'The account owning this task or video was removed.',
          stateUntil: null,
          accountId: null
        });
      } else if (j.accountPref === accountId) {
        this.emitJob(this.store.updateJob(j.id, { accountPref: 'auto' }, now));
      }
    }
    this.store.markSourcesOwnerRemoved(accountId);
    this.health.delete(accountId);
    this.mismatch.delete(accountId);
    this.listeners.delete(accountId);
    this.sendGate.delete(accountId);
    this.lastSendAt.delete(accountId);
    this.d.dropChannel?.(accountId);
    this.requestSchedule();
  }

  private async refreshDisk(): Promise<void> {
    if (!this.d.diskFree) return;
    try {
      this.diskFreeBytes = await this.d.diskFree(this.media.libraryDir());
    } catch {
      this.diskFreeBytes = null;
    }
  }

  diskState(): 'ok' | 'warn' | 'paused' {
    const f = this.diskFreeBytes;
    if (f === null) return 'ok';
    if (f < DISK_PAUSE_BYTES) return 'paused';
    if (f < DISK_WARN_BYTES) return 'warn';
    return 'ok';
  }

  // ------------------------------------------------------------------ HTTP health & channel pump

  private healthOf(id: string): HttpHealth {
    const h = ageHttpHealth(this.health.get(id) ?? initialHealth(), this.now());
    this.health.set(id, h);
    return h;
  }

  private recordFailure(accountId: string, reason: HttpReason): void {
    const before = this.healthOf(accountId);
    const { health } = recordHttpFailure(before, reason, this.now());
    this.health.set(accountId, health);
    if (reason === 'protocol_mismatch') {
      this.mismatch.set(accountId, this.now());
      if (this.compat !== 'incompatible' && incompatibleAppWide(this.mismatch, this.now())) {
        this.compat = 'incompatible';
        this.d.log('error', 'studio', 'gateway protocol mismatch across accounts', {
          count: this.mismatch.size
        });
        this.d.emit('compat', { compat: this.compat });
      }
    }
  }

  private recordSuccess(accountId: string): void {
    const before = this.healthOf(accountId);
    const next = recordHttpSuccess(before, this.now());
    this.health.set(accountId, next);
    this.mismatch.delete(accountId);
    if (this.compat === 'unknown') {
      this.compat = 'ok';
    }
  }

  useChannel(accountId: string): () => void {
    return this.holdChannel(accountId);
  }

  private holdChannel(accountId: string): () => void {
    this.holds.set(accountId, (this.holds.get(accountId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const n = (this.holds.get(accountId) ?? 1) - 1;
      if (n > 0) this.holds.set(accountId, n);
      else this.holds.delete(accountId);
    };
  }

  private async ensureConnected(
    accountId: string,
    signal?: AbortSignal,
    verify = false
  ): Promise<HttpChannel> {
    const ch = this.d.channelFor(accountId);
    if (ch.isOpen() && (!verify || (await ch.checkOpen()))) return ch;
    let p = this.connecting.get(accountId);
    if (!p) {
      p = (async () => {
        let lastErr: unknown = null;
        for (let i = 0; i <= this.timings.reconnectDelaysMs.length; i += 1) {
          try {
            await ch.connect(signal);
            this.subscribedByChannel.delete(ch);
            this.subscribingByChannel.delete(ch);
            await this.resubscribeAll(accountId, ch);
            return;
          } catch (err) {
            lastErr = err;
            if (
              signal?.aborted ||
              err instanceof AbortedError ||
              (err instanceof ChannelError && err.reason === 'cancelled')
            ) {
              throw new AbortedError();
            }
            if (
              err instanceof ChannelError &&
              err.reason !== 'connect_failed' &&
              err.reason !== 'stream_lost'
            ) {
              throw err;
            }
            if (i < this.timings.reconnectDelaysMs.length) {
              await sleep(this.timings.reconnectDelaysMs[i], signal);
            }
          }
        }
        throw lastErr instanceof ChannelError
          ? lastErr
          : new ChannelError(String(lastErr), 'connect_failed');
      })().finally(() => {
        this.connecting.delete(accountId);
      });
      this.connecting.set(accountId, p);
    }
    if (signal) {
      throwIfAborted(signal);
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          reject(new AbortedError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
        p!.then(
          () => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          },
          (err) => {
            signal.removeEventListener('abort', onAbort);
            reject(err);
          }
        );
      });
    } else {
      await p;
    }
    return ch;
  }

  private async paced(accountId: string, signal: AbortSignal): Promise<SendTurn> {
    const prev = this.sendGate.get(accountId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => {
      release = r;
    });
    this.sendGate.set(
      accountId,
      prev.then(() => mine)
    );
    let open = true;
    const end = (didSend: boolean): void => {
      if (!open) return;
      open = false;
      if (didSend) this.lastSendAt.set(accountId, this.now());
      release();
    };
    try {
      await prev;
      throwIfAborted(signal);
      const last = this.lastSendAt.get(accountId);
      if (last !== undefined) {
        const wait = last + this.timings.submitGap() - this.now();
        if (wait > 0) await sleep(wait, signal);
      }
    } catch (err) {
      end(false);
      throw err;
    }
    return { sent: () => end(true), cancel: () => end(false) };
  }

  private track(accountId: string, sessionId: string, listener: Listener): () => void {
    let byAcc = this.listeners.get(accountId);
    if (!byAcc) {
      byAcc = new Map();
      this.listeners.set(accountId, byAcc);
    }
    let set = byAcc.get(sessionId);
    if (!set) {
      set = new Set();
      byAcc.set(sessionId, set);
    }
    set.add(listener);
    if (!this.subscribedByChannel.get(this.d.channelFor(accountId))?.has(sessionId)) {
      void this.subscribe(accountId, sessionId);
    }
    if (!this.pumps.has(accountId)) {
      const p = this.pumpChannel(accountId).finally(() => {
        this.pumps.delete(accountId);
      });
      this.pumps.set(accountId, p);
    }
    return () => {
      set!.delete(listener);
      if (!set!.size) byAcc!.delete(sessionId);
    };
  }

  private async resubscribeAll(accountId: string, ch: HttpChannel): Promise<void> {
    for (const sid of [...(this.listeners.get(accountId)?.keys() ?? [])]) {
      try {
        await this.subscribe(accountId, sid, ch);
        if (!ch.isOpen()) return;
      } catch {
        return;
      }
    }
  }

  private async subscribe(
    accountId: string,
    sessionId: string,
    channel?: HttpChannel
  ): Promise<void> {
    const ch = channel ?? this.d.channelFor(accountId);
    if (!ch.isOpen()) return;
    if (this.subscribedByChannel.get(ch)?.has(sessionId)) return;
    let inFlight = this.subscribingByChannel.get(ch);
    const existing = inFlight?.get(sessionId);
    if (existing) return existing;
    const p = (async () => {
      try {
        await ch.subscribe(sessionId);
        let done = this.subscribedByChannel.get(ch);
        if (!done) {
          done = new Set();
          this.subscribedByChannel.set(ch, done);
        }
        done.add(sessionId);
      } catch {
        // Pump will resubscribe on reconnect.
      }
    })().finally(() => {
      const cur = this.subscribingByChannel.get(ch);
      if (cur?.get(sessionId) === p) {
        cur.delete(sessionId);
        if (!cur.size) this.subscribingByChannel.delete(ch);
      }
    });
    if (!inFlight) {
      inFlight = new Map();
      this.subscribingByChannel.set(ch, inFlight);
    }
    inFlight.set(sessionId, p);
    return p;
  }

  private emitChannelEvent(
    accountId: string,
    ev: GwEvent | { kind: 'channel'; open: boolean },
    sessionId?: string
  ): void {
    const byAcc = this.listeners.get(accountId);
    if (!byAcc) return;
    const sets = sessionId ? [byAcc.get(sessionId)] : [...byAcc.values()];
    for (const s of sets) {
      for (const l of [...(s ?? [])]) {
        l(ev);
      }
    }
  }

  private async pumpChannel(accountId: string): Promise<void> {
    let idleSince: number | null = null;
    while (!this.stopped) {
      const tracking = this.listeners.get(accountId)?.size ?? 0;
      if (tracking === 0) {
        if (this.holds.get(accountId)) {
          idleSince = null;
          await sleep(this.timings.pollMs * 5).catch(() => undefined);
          continue;
        }
        idleSince ??= Date.now();
        if (Date.now() - idleSince >= this.timings.idleCloseMs) {
          const idleCh = this.d.channelFor(accountId);
          this.subscribedByChannel.delete(idleCh);
          this.subscribingByChannel.delete(idleCh);
          idleCh.close();
          return;
        }
        await sleep(Math.min(this.timings.pollMs * 5, this.timings.idleCloseMs)).catch(
          () => undefined
        );
        continue;
      }
      idleSince = null;
      const ch = this.d.channelFor(accountId);
      try {
        if (!ch.isOpen()) {
          await this.ensureConnected(accountId);
          this.emitChannelEvent(accountId, { kind: 'channel', open: true });
        }
        const r = await ch.poll();
        for (const ev of r.events) {
          if (ev.sess) this.emitChannelEvent(accountId, ev, ev.sess);
        }
        if (!r.open) {
          this.subscribedByChannel.delete(ch);
          this.subscribingByChannel.delete(ch);
          this.emitChannelEvent(accountId, { kind: 'channel', open: false });
        }
      } catch {
        this.subscribedByChannel.delete(ch);
        this.subscribingByChannel.delete(ch);
        this.emitChannelEvent(accountId, { kind: 'channel', open: false });
        await sleep(
          this.timings.reconnectDelaysMs[this.timings.reconnectDelaysMs.length - 1] ?? 10_000
        ).catch(() => undefined);
        continue;
      }
      await sleep(this.timings.pollMs).catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------ state & events

  private emitJob(job: JobRow | null | undefined): void {
    if (!job) return;
    this.d.emit('job', publicJob(job));
    try {
      this.d.jobChanged?.({ id: job.id, kind: job.kind });
    } catch (err) {
      this.d.log('error', 'studio', 'jobChanged listener failed', {
        jobId: job.id,
        error: String((err as Error)?.message ?? err)
      });
    }
  }

  private emitAsset(asset: AssetRecord): void {
    this.d.emit('asset', asset);
  }

  private emitBatch(batchId: string | null): void {
    if (!batchId) return;
    const b = this.store.getBatch(batchId);
    if (b) this.d.emit('batch', b);
  }

  private emitChain(chainId: string): void {
    const c = this.store.getChain(chainId);
    if (c) this.d.emit('chain', this.chainView(c));
  }

  private setJob(jobOrId: JobRow | string, to: StudioJobState, patch: Partial<JobRow> = {}): JobRow {
    const cur =
      typeof jobOrId === 'string' ? this.store.getJob(jobOrId)! : this.store.getJob(jobOrId.id)!;
    if (cur.state !== to) {
      assertTransition(cur.state, to);
    }
    const extra: Partial<JobRow> = {};
    if (to === 'failed') extra.seen = false;
    if (TERMINAL.has(to) && patch.completedAt === undefined) {
      extra.completedAt = this.now();
    }
    const updated = this.store.updateJob(cur.id, { ...patch, ...extra, state: to }, this.now());
    if (TERMINAL.has(to)) {
      this.store.releaseConversationTurn(cur.id);
    }
    this.emitJob(updated);
    if (cur.state !== to) {
      if (updated.batchId) this.onBatchJobChanged(updated.batchId);
      if (updated.chainId) this.onChainJobChanged(updated, cur.state);
      if (to === 'needs_review') {
        this.d.notify?.({
          kind: 'review',
          title: 'Job needs review',
          body: updated.prompt.slice(0, 80),
          route: `/studio/jobs/${updated.id}`
        });
      }
    }
    return updated;
  }

  private onBatchJobChanged(batchId: string): void {
    const b = this.store.getBatch(batchId);
    if (!b) return;
    const c = b.counts;
    const active = c.queued + c.held + c.running;
    if (b.state === 'running' && active === 0 && c.total > 0) {
      this.store.updateBatch(batchId, { state: 'completed' });
      if (!this.batchDoneNotified.has(batchId)) {
        this.batchDoneNotified.add(batchId);
        this.d.notify?.({
          kind: 'batch_done',
          title: `Batch completed: ${b.name}`,
          body: `${c.completed}/${c.total} completed`,
          route: `/studio/batches/${batchId}`
        });
      }
    }
    this.emitBatch(batchId);
  }

  // ------------------------------------------------------------------ scheduler

  requestSchedule(): void {
    if (this.stopped || this.schedTimer) return;
    this.schedTimer = setTimeout(() => {
      this.schedTimer = null;
      this.schedule();
    }, 0);
    (this.schedTimer as { unref?: () => void }).unref?.();
  }

  private runningOnAccount(accountId: string): number {
    let n = 0;
    for (const r of this.running.values()) {
      if (r.accountId === accountId) n += 1;
    }
    return n;
  }

  private buildSchedAccounts(): StudioAccount[] {
    return this.d.accounts().map((acc) => {
      const lease = this.d.leases.getSummary(acc.id);
      const staff = this.d.staffOf?.(acc.id) ?? null;
      const h = this.healthOf(acc.id);
      return {
        ...acc,
        running: this.runningOnAccount(acc.id),
        locked: lease.exclusiveKind !== null || lease.deckActive,
        httpUsable: this.compat !== 'incompatible' && httpUsable(h),
        httpDegraded: h.state === 'degraded',
        quotaRank: acc.quotaBlocked ? 3 : 0,
        autoWork: staff
          ? autoWorkOf({
              staffed: true,
              mediaWhenStaffed: staff.mediaWhenStaffed === true,
              employeeBusy: staff.busy
            })
          : 'all'
      };
    });
  }

  schedule(): void {
    if (this.stopped) return;
    const queuedAll = this.store.jobsInStates(['queued']);
    const resumable = this.store
      .jobsInStates(['submitting', 'submitted', 'generating', 'downloading', 'download_retry'])
      .filter((j) => !this.running.has(j.id) && Boolean(j.accountId));

    // Reconcile/resume in-flight jobs that already have an account first.
    for (const job of resumable) {
      if (!job.accountId) continue;
      const acc = this.d.account(job.accountId);
      if (!acc || acc.state !== 'ready') continue;
      this.startRun(job, job.accountId, true);
    }

    const queued = queuedAll.filter((j) => !this.running.has(j.id));
    if (!queued.length) return;

    const assignments = scheduleStudioJobs({
      queued: queued.map((j) => ({
        id: j.id,
        kind: j.kind,
        accountPref: j.accountPref,
        boundAccountId: j.boundAccountId,
        priority: j.priority,
        seq: j.seq
      })),
      accounts: this.buildSchedAccounts(),
      globalCap: this.globalCap,
      totalRunning: this.running.size
    });

    for (const a of assignments) {
      const job = this.store.getJob(a.jobId);
      if (!job || job.state !== 'queued' || this.running.has(job.id)) continue;
      this.startRun(job, a.accountId, false);
    }
  }

  private startRun(job: JobRow, accountId: string, reconcile: boolean): void {
    const acc = this.d.account(accountId);
    const lease = this.d.leases.holdForJob(accountId, {
      label: `studio:${job.kind}`,
      maxConcurrent: acc?.maxConcurrent
    });
    if (!lease) return;

    const abort = new AbortController();
    const onLeaseAbort = (): void => abort.abort();
    lease.signal.addEventListener('abort', onLeaseAbort, { once: true });

    const promise = this.runHttpJob(job.id, accountId, abort, reconcile)
      .catch((err) => {
        this.d.log('error', 'studio', 'unhandled job error', {
          jobId: job.id,
          error: String((err as Error)?.stack ?? err).slice(0, 600)
        });
      })
      .finally(() => {
        lease.signal.removeEventListener('abort', onLeaseAbort);
        lease.release();
        this.running.delete(job.id);
        if (!this.stopped) {
          this.requestSchedule();
        }
      });

    this.running.set(job.id, { accountId, abort, promise });
  }

  // ------------------------------------------------------------------ HTTP job execution

  private async runHttpJob(
    jobId: string,
    accountId: string,
    abort: AbortController,
    reconcile: boolean
  ): Promise<void> {
    let job = this.store.getJob(jobId);
    if (!job) return;
    const extend = job.operation === 'extend';
    if (!reconcile) {
      job = this.setJob(job, 'preparing', {
        accountId,
        startedAt: this.now(),
        attemptNo: job.attemptNo + 1,
        errorClass: null,
        errorMessage: null,
        stateUntil: null
      });
    }
    const attemptId = this.store.insertAttempt({
      jobId,
      accountId,
      phase: reconcile ? 'reconcile' : extend ? 'extend' : 'generate',
      path: 'http',
      startedAt: this.now()
    });
    const seen = new Set<HttpReason>();
    const failHealth = (reason: HttpReason): void => {
      if (seen.has(reason)) return;
      seen.add(reason);
      this.recordFailure(accountId, reason);
    };
    let afterSend = reconcile;
    const releaseChannel = this.holdChannel(accountId);

    try {
      if (!reconcile) {
        let ch: HttpChannel;
        try {
          ch = await withBudget(
            this.ensureConnected(accountId, abort.signal, true),
            this.timings.preSendBudgetMs
          );
        } catch (err) {
          this.handleBeforeSend(job.id, accountId, err, attemptId, failHealth);
          return;
        }

        const source = extend ? this.extendSource(job, accountId) : null;
        let items: SendItem[];
        try {
          items = source
            ? [{ type: 'text', text: this.jobText(job, accountId) }]
            : await this.buildSendItems(job, ch, abort.signal);
        } catch (err) {
          if (!(err instanceof UploadError)) throw err;
          throwIfAborted(abort.signal);
          const signal =
            err.status === null ? null : classifyGatewaySignal(err.status, null, err.message);
          if (signal && signal !== 'needs_login') {
            this.handleBeforeSend(
              job.id,
              accountId,
              new ChannelError(err.message, signal, err.status),
              attemptId,
              failHealth
            );
            return;
          }
          if (!signal && err.status !== null && err.status >= 400 && err.status < 500) {
            throw new TurnFailedError(
              'PROVIDER_ERROR',
              `Muse rejected attachment: ${err.message}`.slice(0, 300)
            );
          }
          this.handleBeforeSend(
            job.id,
            accountId,
            new ChannelError(err.message, 'stream_lost', err.status),
            attemptId,
            failHealth
          );
          return;
        }

        let sessionId: string;
        let baseline: number | null = null;
        if (source) {
          sessionId = source.conversation.slice(GW_CONV_PREFIX.length);
          let hist: GwHistory;
          try {
            hist = await ch.history(sessionId);
          } catch (err) {
            this.handleBeforeSend(job.id, accountId, err, attemptId, failHealth);
            return;
          }
          const proof = sourceInHistory(hist, source.output);
          if (proof !== 'ok') {
            throw new TurnFailedError(
              'UNKNOWN',
              proof === 'missing'
                ? 'Source video was not found in this account conversation history.'
                : 'Source video is no longer the latest video in this conversation.'
            );
          }
          baseline = hist.userMsgs;
        } else if (job.conversationId) {
          const conv = this.store.museConversationById(job.conversationId);
          if (!conv || !conv.conversation.startsWith(GW_CONV_PREFIX) || conv.accountId !== accountId) {
            throw new TurnFailedError('UNKNOWN', 'Conversation handle could not be resolved.');
          }
          sessionId = conv.conversation.slice(GW_CONV_PREFIX.length);
          try {
            baseline = (await ch.history(sessionId)).userMsgs;
          } catch (err) {
            this.handleBeforeSend(job.id, accountId, err, attemptId, failHealth);
            return;
          }
        } else {
          sessionId = randomUUID();
        }

        const turn = await this.paced(accountId, abort.signal);
        try {
          throwIfAborted(abort.signal);
          if (source) {
            this.store.markMuseUnresolved(accountId, source.conversation, job.id);
          }
          job = this.setJob(job.id, 'submitting', {
            remoteSessionId: sessionId,
            baselineUserMsgs: baseline,
            submitIntentAt: this.now()
          });
          afterSend = true;
        } catch (err) {
          turn.cancel();
          throw err;
        }
        turn.sent();

        let stream: number | null = null;
        try {
          stream = await ch.send(sessionId, items);
        } catch (err) {
          if (err instanceof ChannelError && err.reason === 'daemon_startup') {
            this.retryPreSubmit(job.id, attemptId, err.message, Boolean(source));
            return;
          }
          if (err instanceof ChannelError && (SIGNAL_CLASS[err.reason] || err.reason === 'proxy')) {
            throw err;
          }
          stream = null;
        }
        throwIfAborted(abort.signal);

        const ack = stream === null ? null : await this.waitAck(ch, stream, abort.signal);
        throwIfAborted(abort.signal);
        if (ack && ack.status === 200 && ack.ack?.ok !== false && !ack.ack?.error) {
          const sid = ack.ack?.sessionId && ack.ack.sessionId !== sessionId ? ack.ack.sessionId : null;
          job = this.setJob(job.id, 'submitted', {
            acceptedAt: this.now(),
            ...(sid ? { remoteSessionId: sid } : {})
          });
          this.recordSuccess(accountId);
        } else if (
          ack &&
          ack.done &&
          (ack.ack?.error || (ack.status !== null && ack.status !== 200))
        ) {
          const signal = classifyGatewaySignal(
            ack.status,
            ack.ack?.error?.code ?? null,
            ack.ack?.error?.message ?? null
          );
          const msg = ack.ack?.error?.message ?? `Muse rejected turn (HTTP ${ack.status}).`;
          if (signal === 'daemon_startup') {
            this.retryPreSubmit(job.id, attemptId, msg, Boolean(source));
            return;
          }
          if (signal) {
            throw new TurnFailedError(SIGNAL_CLASS[signal], msg);
          }
          this.store.endAttempt(attemptId, {
            endedAt: this.now(),
            outcome: 'refused',
            errorClass: 'PROVIDER_ERROR',
            note: msg
          });
          this.setJob(job.id, 'failed', {
            errorClass: 'PROVIDER_ERROR',
            errorMessage: `Muse rejected turn: ${msg}`.slice(0, 300)
          });
          return;
        } else {
          const ok = await this.reconcile(job.id, accountId, abort.signal, failHealth);
          if (!ok) return;
          job = this.store.getJob(job.id)!;
        }
      } else if (job.state === 'submitting') {
        const ok = await this.reconcile(job.id, accountId, abort.signal, failHealth);
        if (!ok) return;
        job = this.store.getJob(job.id)!;
      }

      if (job.state === 'submitted') {
        job = this.setJob(job, 'generating');
      }
      if (!['generating', 'downloading', 'download_retry'].includes(job.state)) return;

      const followed = await this.follow(job.id, accountId, abort.signal, failHealth);
      if (!followed) return;
      throwIfAborted(abort.signal);
      this.store.endAttempt(attemptId, { endedAt: this.now(), outcome: 'generated' });
      await this.collect(
        job.id,
        accountId,
        followed.turn,
        followed.files,
        abort.signal,
        failHealth,
        followed.earlier
      );
    } catch (err) {
      if (abort.signal.aborted || err instanceof AbortedError) {
        this.store.endAttempt(attemptId, { endedAt: this.now(), outcome: 'aborted' });
        const cur = this.store.getJob(jobId);
        if (cur && cur.state === 'preparing') {
          this.setJob(cur, 'queued', { accountId: null });
        }
        return;
      }
      if (err instanceof TurnFailedError) {
        this.store.endAttempt(attemptId, {
          endedAt: this.now(),
          outcome: err.review ? 'review' : 'failed',
          errorClass: err.cls,
          note: err.message
        });
        this.setJob(jobId, err.review ? 'needs_review' : 'failed', {
          errorClass: err.cls,
          errorMessage: err.message
        });
        return;
      }
      if (err instanceof ChannelError) {
        const cls = SIGNAL_CLASS[err.reason] ?? TECH_CLASS[err.reason] ?? 'UNKNOWN';
        if (TECH_REASONS.has(err.reason as HttpReason)) {
          failHealth(err.reason as HttpReason);
        }
        if (!afterSend) {
          this.handleBeforeSend(jobId, accountId, err, attemptId, failHealth);
          return;
        }
        this.store.endAttempt(attemptId, {
          endedAt: this.now(),
          outcome: 'error',
          errorClass: cls,
          note: err.message
        });
        if (cls === 'QUOTA_LIMIT') {
          this.setJob(jobId, 'failed', { errorClass: cls, errorMessage: ERROR_LABEL.QUOTA_LIMIT });
        } else {
          this.setJob(jobId, 'needs_review', { errorClass: cls, errorMessage: err.message });
        }
        return;
      }
      const msg = String((err as Error)?.message ?? err).slice(0, 300);
      this.store.endAttempt(attemptId, {
        endedAt: this.now(),
        outcome: 'error',
        errorClass: 'UNKNOWN',
        note: msg
      });
      this.setJob(jobId, afterSend ? 'needs_review' : 'failed', {
        errorClass: afterSend ? 'AMBIGUOUS_SUBMIT' : 'UNKNOWN',
        errorMessage: msg
      });
    } finally {
      releaseChannel();
    }
  }

  private retryPreSubmit(
    jobId: string,
    attemptId: string,
    note: string,
    clearUnresolved: boolean
  ): void {
    const job = this.store.getJob(jobId);
    if (!job) return;
    if (clearUnresolved) {
      this.store.clearMuseUnresolved(job.id);
    }
    const failures = job.preSubmitFailures + 1;
    const delay = preSubmitRetryDelay(failures);
    const msg = note.slice(0, 300) || ERROR_LABEL.PRE_SUBMIT_TRANSIENT;
    this.store.endAttempt(attemptId, {
      endedAt: this.now(),
      outcome: 'not_sent',
      errorClass: 'PRE_SUBMIT_TRANSIENT',
      note: msg
    });
    const resetPatch = {
      accountId: null,
      submitIntentAt: null,
      baselineUserMsgs: null,
      remoteSessionId: job.conversationId ? job.remoteSessionId : null,
      errorClass: 'PRE_SUBMIT_TRANSIENT' as const,
      errorMessage: msg,
      preSubmitFailures: failures
    };
    if (delay === null) {
      this.setJob(job, 'failed', resetPatch);
    } else {
      this.setJob(job, 'retry_wait', {
        ...resetPatch,
        stateUntil: this.now() + delay
      });
    }
  }

  private handleBeforeSend(
    jobId: string,
    _accountId: string,
    err: unknown,
    attemptId: string,
    failHealth: (r: HttpReason) => void
  ): void {
    if (err instanceof AbortedError) {
      this.store.endAttempt(attemptId, { endedAt: this.now(), outcome: 'aborted' });
      const cur = this.store.getJob(jobId);
      if (cur && cur.state === 'preparing') this.setJob(cur, 'queued', { accountId: null });
      return;
    }
    if (err instanceof ChannelError && err.reason === 'daemon_startup') {
      const cur = this.store.getJob(jobId);
      if (!cur || (cur.state !== 'preparing' && cur.state !== 'submitting')) {
        this.store.endAttempt(attemptId, {
          endedAt: this.now(),
          outcome: 'not_sent',
          errorClass: 'PRE_SUBMIT_TRANSIENT',
          note: err.message
        });
        return;
      }
      this.retryPreSubmit(jobId, attemptId, err.message, false);
      return;
    }
    const reason: HttpReason =
      err instanceof ChannelError && TECH_REASONS.has(err.reason as HttpReason)
        ? (err.reason as HttpReason)
        : 'connect_failed';
    const isSignal =
      err instanceof ChannelError && Boolean(SIGNAL_CLASS[err.reason] || err.reason === 'proxy');
    if (!isSignal) {
      failHealth(reason);
    }
    const cls: ErrorClass =
      err instanceof ChannelError
        ? (SIGNAL_CLASS[err.reason] ?? TECH_CLASS[reason] ?? 'UNKNOWN')
        : 'HTTP_CONNECT_FAILED';
    const msg = err instanceof Error ? err.message : String(err);
    this.store.endAttempt(attemptId, {
      endedAt: this.now(),
      outcome: 'not_sent',
      errorClass: cls,
      note: msg
    });
    const job = this.store.getJob(jobId);
    if (!job || job.state !== 'preparing') return;

    if (isSignal) {
      this.setJob(job, 'queued', {
        accountId: null,
        errorClass: cls,
        errorMessage: ERROR_LABEL[cls]
      });
      return;
    }
    const failures = job.preSubmitFailures + 1;
    const delay = preSubmitRetryDelay(failures);
    if (delay === null) {
      this.setJob(job, 'failed', {
        accountId: null,
        errorClass: cls,
        errorMessage: ERROR_LABEL[cls],
        preSubmitFailures: failures
      });
    } else {
      this.setJob(job, 'retry_wait', {
        accountId: null,
        stateUntil: this.now() + delay,
        errorClass: cls,
        errorMessage: ERROR_LABEL[cls],
        preSubmitFailures: failures
      });
    }
  }

  private async buildSendItems(
    job: JobRow,
    ch: HttpChannel,
    signal: AbortSignal
  ): Promise<SendItem[]> {
    const items: SendItem[] = [];
    for (const id of job.referenceIds) {
      const ref = this.store.getRef(id);
      if (!ref) {
        throw new TurnFailedError('UNKNOWN', 'Reference file is no longer available on disk.');
      }
      const refPath = this.resolveRefPath(ref.path);
      if (!refPath) {
        throw new TurnFailedError('UNKNOWN', 'Reference file is no longer available on disk.');
      }
      const bytes = new Uint8Array(fs.readFileSync(refPath));
      const filename = attachmentName(ref);
      if (ref.kind === 'image') {
        if (bytes.length > IMAGE_INLINE_MAX_BYTES) {
          const fitted = isShrinkableImage(ref.mime)
            ? (this.d.shrinkImage?.(bytes, IMAGE_INLINE_MAX_BYTES) ?? null)
            : null;
          if (!fitted || fitted.bytes.length > IMAGE_INLINE_MAX_BYTES) {
            throw new TurnFailedError(
              'UNKNOWN',
              'Reference image exceeds 2 MiB inline limit and could not be resized.'
            );
          }
          this.d.log('info', 'studio', 'image fitted <= 2 MiB', {
            jobId: job.id,
            from: bytes.length,
            to: fitted.bytes.length,
            mime: fitted.mime,
            scale: fitted.scale
          });
          items.push({
            type: 'image',
            mime_type: fitted.mime,
            data_base64: Buffer.from(fitted.bytes).toString('base64'),
            filename: fittedName(filename, fitted.mime)
          });
          continue;
        }
        items.push({
          type: 'image',
          mime_type: ref.mime,
          data_base64: Buffer.from(bytes).toString('base64'),
          filename
        });
        continue;
      }
      if (bytes.length <= IMAGE_INLINE_MAX_BYTES) {
        items.push({
          type: 'file',
          mime_type: ref.mime,
          data_base64: Buffer.from(bytes).toString('base64'),
          filename
        });
        continue;
      }
      const uploadedPath = await ch.uploadFile(bytes, filename, signal);
      items.push({
        type: 'file_ref',
        mime_type: ref.mime,
        path: uploadedPath,
        filename
      });
    }
    items.push({ type: 'text', text: sentText(job, this.refMedia(job)) });
    return items;
  }

  private refMedia(job: JobRow): 'image' | 'video' | undefined {
    if (job.kind === 'chat' || job.mode !== 'reference') return undefined;
    return job.referenceIds.some((id) => this.store.getRef(id)?.mime === 'video/mp4')
      ? 'video'
      : 'image';
  }

  private extendSource(job: JobRow, accountId: string): MuseSourceRef {
    const sourceId = job.sourceAssetId ? this.store.assetRemoteSourceId(job.sourceAssetId) : null;
    const rs = sourceId ? this.store.getRemoteSource(sourceId) : null;
    if (
      !rs?.museSource ||
      rs.ownerAccountId !== accountId ||
      !rs.museSource.conversation.startsWith(GW_CONV_PREFIX)
    ) {
      throw new TurnFailedError('UNKNOWN', 'Lost Muse conversation source for this video.');
    }
    return rs.museSource;
  }

  private jobText(job: JobRow, accountId: string): string {
    if (job.operation !== 'extend') {
      return sentText(job, this.refMedia(job));
    }
    return buildMuseExtendMessage(
      this.extendSource(job, accountId).output,
      job.extendMode ?? 'auto',
      job.directive
    );
  }

  private async waitAck(ch: HttpChannel, stream: number, signal: AbortSignal) {
    const end = Date.now() + this.timings.ackTimeoutMs;
    const step = Math.max(5, Math.min(250, this.timings.ackTimeoutMs / 10));
    for (;;) {
      throwIfAborted(signal);
      const a = await ch.ack(stream).catch(() => null);
      throwIfAborted(signal);
      if (a?.done) return a;
      if (Date.now() >= end) return null;
      await sleep(Math.min(step, Math.max(1, end - Date.now())), signal);
    }
  }

  private async reconcile(
    jobId: string,
    accountId: string,
    signal: AbortSignal,
    failHealth: (r: HttpReason) => void
  ): Promise<boolean> {
    const t = this.timings;
    const started = Date.now();
    const gap = t.reconcileReads > 1 ? t.reconcileSpanMs / (t.reconcileReads - 1) : 0;
    let reads = 0;
    let noAckCounted = false;

    for (;;) {
      throwIfAborted(signal);
      const job = this.store.getJob(jobId)!;
      const sid = job.remoteSessionId;
      if (!sid) {
        this.setJob(jobId, 'failed', {
          errorClass: 'NOT_ACCEPTED',
          errorMessage: ERROR_LABEL.NOT_ACCEPTED
        });
        return false;
      }
      let hist: GwHistory | null = null;
      try {
        const ch = await this.ensureConnected(accountId, signal, true);
        hist = await ch.history(sid);
      } catch (err) {
        if (err instanceof ChannelError && (SIGNAL_CLASS[err.reason] || err.reason === 'proxy')) {
          throw err;
        }
        if (err instanceof AbortedError) throw err;
        hist = null;
      }
      if (hist) {
        reads += 1;
        const verdict = matchTurn(hist, this.jobText(job, accountId), job.baselineUserMsgs);
        if (verdict.kind === 'found') {
          this.setJob(jobId, 'submitted', { acceptedAt: job.acceptedAt ?? this.now() });
          this.recordSuccess(accountId);
          return true;
        }
        if (verdict.kind === 'ambiguous') {
          this.setJob(jobId, 'needs_review', {
            errorClass: 'AMBIGUOUS_SUBMIT',
            errorMessage: 'Conversation contains unexpected messages; review manually.'
          });
          return false;
        }
        if (!noAckCounted) {
          noAckCounted = true;
          failHealth('no_ack');
        }
        if (reads >= t.reconcileReads && Date.now() - started >= t.reconcileSpanMs) {
          this.setJob(jobId, 'failed', {
            errorClass: 'NOT_ACCEPTED',
            errorMessage: ERROR_LABEL.NOT_ACCEPTED
          });
          return false;
        }
      } else if (Date.now() - started >= t.reconcileGiveUpMs) {
        this.setJob(jobId, 'needs_review', {
          errorClass: 'AMBIGUOUS_SUBMIT',
          errorMessage: 'Could not verify whether Muse received this turn.'
        });
        return false;
      }
      await sleep(
        hist ? gap : Math.min(t.reconnectDelaysMs[t.reconnectDelaysMs.length - 1] ?? 10_000, 60_000),
        signal
      );
    }
  }

  private async follow(
    jobId: string,
    accountId: string,
    signal: AbortSignal,
    failHealth: (r: HttpReason) => void
  ): Promise<{ turn: GwTurn; files: GwFile[]; earlier: Set<string> } | null> {
    const t = this.timings;
    let job = this.store.getJob(jobId)!;
    const sid = job.remoteSessionId!;
    const kind = job.kind;
    const timeout =
      job.operation === 'extend'
        ? Math.max(t.timeoutMs[kind], MUSE_EXTEND_TIMEOUT_MS)
        : t.timeoutMs[kind];
    const start = Date.now();
    let wake: (() => void) | null = null;
    let completed = false;
    let channelDownSince: number | null = null;
    const eventFiles: GwFile[] = [];

    const off = this.track(accountId, sid, (ev) => {
      if (ev.kind === 'channel') {
        channelDownSince = ev.open ? null : (channelDownSince ?? Date.now());
      } else if (ev.kind === 'status' && TERMINAL_STATUS.has(ev.status ?? '')) {
        completed = true;
      } else if (ev.kind === 'files') {
        for (const f of ev.files ?? []) {
          if (!eventFiles.some((x) => x.path === f.path)) eventFiles.push(f);
        }
      }
      wake?.();
    });

    let lastDone: { at: number; updated: number | null } | null = null;
    let streamLostCounted = false;
    let mediaWaitSince: number | null = null;
    let sessionDoneSince: { at: number; sig: string } | null = null;
    let sessionCheckedAt = 0;

    try {
      for (;;) {
        throwIfAborted(signal);
        const waitMs =
          mediaWaitSince !== null || sessionDoneSince
            ? t.stableGapMs
            : completed
              ? 0
              : lastDone
                ? t.stableGapMs
                : t.historyFallbackMs;
        if (waitMs > 0) {
          await new Promise<void>((resolve) => {
            const onAbort = (): void => {
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(() => {
              signal.removeEventListener('abort', onAbort);
              resolve();
            }, waitMs);
            (timer as { unref?: () => void }).unref?.();
            wake = () => {
              clearTimeout(timer);
              signal.removeEventListener('abort', onAbort);
              resolve();
            };
            signal.addEventListener('abort', onAbort, { once: true });
          });
          wake = null;
        }
        throwIfAborted(signal);

        job = this.store.getJob(jobId)!;
        let hist: GwHistory | null = null;
        try {
          const ch = await this.ensureConnected(accountId, signal);
          hist = await ch.history(sid);
          channelDownSince = null;
        } catch (err) {
          if (err instanceof ChannelError && (SIGNAL_CLASS[err.reason] || err.reason === 'proxy')) {
            throw err;
          }
          if (err instanceof AbortedError) throw err;
          channelDownSince ??= Date.now();
          if (!streamLostCounted && err instanceof ChannelError) {
            streamLostCounted = true;
            failHealth(
              TECH_REASONS.has(err.reason as HttpReason)
                ? (err.reason as HttpReason)
                : 'stream_lost'
            );
          }
        }

        if (!hist) {
          if (channelDownSince !== null && Date.now() - channelDownSince >= t.reconcileGiveUpMs) {
            throw new TurnFailedError(
              'HTTP_STREAM_LOST',
              'Could not fetch result because the direct channel remained unavailable.',
              true
            );
          }
          continue;
        }

        const m = matchTurn(hist, this.jobText(job, accountId), job.baselineUserMsgs);
        const turn = m.kind === 'found' ? m.turn : null;
        const files = (): GwFile[] => mergeFiles(turn?.files ?? [], eventFiles);
        const result = () => ({
          turn: turn!,
          files: files(),
          earlier: new Set(
            hist!.turns
              .slice(0, Math.max(0, hist!.turns.indexOf(turn!)))
              .flatMap((x) => x.files.map((f) => f.path))
          )
        });

        const looksDone = Boolean(turn && turnLooksDone(turn));
        let sessionDone = false;
        if (
          turn &&
          !looksDone &&
          (files().length > 0 || Boolean(turn.assistant?.text)) &&
          Date.now() - sessionCheckedAt >= t.stableGapMs - 5
        ) {
          sessionCheckedAt = Date.now();
          const st = await this.readSessionState(accountId, sid, signal);
          const sig = `${files().length}|${turn.assistant?.updatedAtMs ?? ''}|${turn.assistant?.text.length ?? -1}`;
          if (!sessionSaysDone(st, turn, files().length)) {
            sessionDoneSince = null;
          } else if (
            sessionDoneSince &&
            sessionDoneSince.sig === sig &&
            Date.now() - sessionDoneSince.at >= t.stableGapMs - 5
          ) {
            sessionDone = true;
          } else if (!sessionDoneSince || sessionDoneSince.sig !== sig) {
            sessionDoneSince = { at: Date.now(), sig };
          }
        } else if (looksDone) {
          sessionDoneSince = null;
        }

        if (turn && (looksDone || sessionDone)) {
          const upd = turn.assistant?.updatedAtMs ?? null;
          const prev = lastDone as { at: number; updated: number | null } | null;
          const done =
            sessionDone ||
            completed ||
            Boolean(turn.status && TERMINAL_STATUS.has(turn.status)) ||
            Boolean(prev && prev.updated === upd && Date.now() - prev.at >= t.stableGapMs - 5);
          if (done) {
            const waitForMedia =
              kind !== 'chat' && turn.status !== 'failed' && !wantedMedia(kind, files()).length;
            if (!waitForMedia) return result();
            const replyText = stripHatchWidgetTokens(turn.assistant?.text ?? '');
            const replyCls = replyText ? classifyMuseReply(replyText) : 'unknown';
            if (
              replyCls === 'quota' ||
              replyCls === 'region_unavailable' ||
              replyCls === 'refused' ||
              replyCls === 'provider_error'
            ) {
              return result();
            }
            const videoGrace = t.videoMediaGraceMs ?? HTTP_VIDEO_MEDIA_GRACE_MS;
            const baseGrace = kind === 'video' ? videoGrace : t.mediaGraceMs;
            const graceMs = isInProgressMediaAck(replyText)
              ? Math.max(baseGrace, videoGrace)
              : baseGrace;
            mediaWaitSince ??= Date.now();
            if (Date.now() - mediaWaitSince >= graceMs) return result();
          }
          if (!done || prev?.updated !== upd) {
            lastDone = { at: Date.now(), updated: upd };
          }
        } else {
          lastDone = null;
        }

        if (Date.now() - start >= timeout) {
          if (turn && (turnLooksDone(turn) || sessionDone)) return result();
          throw new TurnFailedError(
            'UNKNOWN',
            `Muse did not finish within ${Math.round(timeout / 60_000)} minute(s).`,
            true
          );
        }
      }
    } finally {
      off();
    }
  }

  private async readSessionState(accountId: string, sid: string, signal: AbortSignal) {
    try {
      const ch = await this.ensureConnected(accountId, signal);
      return await ch.sessionState(sid);
    } catch (err) {
      if (err instanceof AbortedError) throw err;
      if (err instanceof ChannelError && (SIGNAL_CLASS[err.reason] || err.reason === 'proxy')) {
        throw err;
      }
      return null;
    }
  }

  private async collect(
    jobId: string,
    accountId: string,
    turn: GwTurn,
    files: GwFile[],
    signal: AbortSignal,
    failHealth: (r: HttpReason) => void,
    earlier: Set<string>
  ): Promise<void> {
    let job = this.store.getJob(jobId)!;
    if (job.state !== 'downloading') {
      job = this.setJob(job, 'downloading');
    }
    const text = stripHatchWidgetTokens(turn.assistant?.text ?? '');
    if (turn.choices?.length || job.choices.length) {
      job = this.setJob(job.id, job.state, { choices: turn.choices ?? [] });
    }
    if (job.kind !== 'chat') {
      if (job.choices.length) {
        const cut = truncateUtf8(text);
        if (cut.truncated) {
          const stored = await this.media.storeChatOutput({
            jobId,
            n: 1,
            bytes: new TextEncoder().encode(text),
            declaredName: 'full-reply.md',
            declaredMime: 'text/markdown',
            declaredBytes: null,
            at: this.now(),
            existingShas: this.store.assetsForJob(jobId).map((a) => a.sha256)
          });
          if (!('duplicateOf' in stored)) this.insertStoredOutput(job, accountId, stored);
        }
        const convId =
          job.conversationId ??
          (job.remoteSessionId
            ? this.store.ensureChatConversation(
                accountId,
                `${GW_CONV_PREFIX}${job.remoteSessionId}`,
                job.apiKeyId
              )
            : null);
        job = this.setJob(job.id, job.state, {
          resultText: cut.text,
          resultTextTruncated: cut.truncated,
          conversationId: convId
        });
      }
      await this.collectMedia(job, accountId, turn, files, signal, failHealth, earlier);
      return;
    }

    const cut = truncateUtf8(text);
    const priorShas = new Set(
      job.conversationId
        ? this.store
            .jobsForConversation(job.conversationId)
            .filter((j) => j.seq < job.seq)
            .flatMap((j) => this.store.assetsForJob(j.id).map((a) => a.sha256))
        : []
    );
    const candidates = files
      .filter((f) => !earlier.has(f.path) || priorShas.size > 0)
      .sort((a, b) => Number(earlier.has(a.path)) - Number(earlier.has(b.path)));
    const replyBytes = cut.truncated ? new TextEncoder().encode(text) : null;
    const { kept, truncated: listTruncated } = limitOutputs(candidates, {
      initialBytes: replyBytes?.length ?? 0
    });
    let truncated = listTruncated;
    let totalBytes = 0;
    const shas: string[] = [];
    let n = 0;
    if (replyBytes) {
      n += 1;
      const stored = await this.media.storeChatOutput({
        jobId,
        n,
        bytes: replyBytes,
        declaredName: 'full-reply.md',
        declaredMime: 'text/markdown',
        declaredBytes: null,
        at: this.now(),
        existingShas: shas
      });
      if (!('duplicateOf' in stored)) {
        shas.push(stored.sha256);
        totalBytes += stored.bytes;
        this.insertStoredOutput(job, accountId, stored);
      }
    }
    for (const f of kept) {
      throwIfAborted(signal);
      if (totalBytes >= CHAT_OUTPUT_TURN_MAX_BYTES) {
        truncated = true;
        break;
      }
      n += 1;
      const bytes = await this.fetchWithRetry(
        job,
        accountId,
        f,
        CHAT_OUTPUT_FILE_MAX_BYTES,
        signal,
        failHealth
      );
      if (!bytes) return;
      throwIfAborted(signal);
      if (earlier.has(f.path) && priorShas.has(createHash('sha256').update(bytes).digest('hex'))) {
        continue;
      }
      if (
        bytes.length > CHAT_OUTPUT_FILE_MAX_BYTES ||
        totalBytes + bytes.length > CHAT_OUTPUT_TURN_MAX_BYTES
      ) {
        truncated = true;
        continue;
      }
      try {
        const stored = await this.media.storeChatOutput({
          jobId,
          n,
          bytes,
          declaredName: f.name ?? leafName(f.path),
          declaredMime: f.mime,
          declaredBytes: f.byteLen,
          at: this.now(),
          existingShas: shas
        });
        if ('duplicateOf' in stored) continue;
        shas.push(stored.sha256);
        totalBytes += stored.bytes;
        this.insertStoredOutput(job, accountId, stored);
      } catch (err) {
        if (!(err instanceof InvalidMediaError)) throw err;
        this.setJob(jobId, 'needs_review', {
          errorClass: 'DOWNLOAD_FAILED',
          errorMessage: `Muse returned an invalid output file: ${err.message}`
        });
        return;
      }
    }
    this.media.cleanupStaging(jobId);
    if (!cut.text && shas.length === 0) {
      this.setJob(jobId, 'failed', {
        errorClass: 'EMPTY_RESPONSE',
        errorMessage: ERROR_LABEL.EMPTY_RESPONSE
      });
      return;
    }
    const conversationId =
      job.conversationId ??
      (job.remoteSessionId
        ? this.store.ensureChatConversation(
            accountId,
            `${GW_CONV_PREFIX}${job.remoteSessionId}`,
            job.apiKeyId
          )
        : null);
    this.setJob(jobId, 'completed', {
      resultText: cut.text,
      resultTextTruncated: cut.truncated,
      outputsTruncated: truncated,
      conversationId,
      errorClass: null,
      errorMessage: null,
      completedAt: this.now()
    });
    this.recordSuccess(accountId);
  }

  private insertStoredOutput(job: JobRow, accountId: string, stored: StoredOutput): void {
    const asset = this.store.insertAsset({
      jobId: job.id,
      batchId: job.batchId,
      path: stored.path,
      sha256: stored.sha256,
      kind: stored.kind,
      mime: stored.mime,
      filename: stored.filename,
      width: stored.width,
      height: stored.height,
      durationMs: stored.durationMs,
      bytes: stored.bytes,
      zoneMarked: stored.zoneMarked,
      accountAlias: this.d.account(accountId)?.alias ?? null,
      prompt: job.prompt,
      createdAt: this.now()
    });
    this.emitAsset(asset);
  }

  private insertMediaAsset(
    job: JobRow,
    accountId: string,
    stored: {
      path: string;
      sha256: string;
      mime: string;
      width: number;
      height: number;
      durationMs: number | null;
      bytes: number;
    },
    museSource?: MuseSourceRef
  ): AssetRecord {
    return this.store.tx(() => {
      const source = museSource
        ? this.store.insertRemoteSource({
            ownerAccountId: accountId,
            ownerIdentityFp: `${GW_CONV_PREFIX}${accountId}`,
            museSource,
            createdAt: this.now()
          })
        : null;
      const asset = this.store.insertAsset({
        jobId: job.id,
        batchId: job.batchId,
        path: stored.path,
        sha256: stored.sha256,
        kind: job.kind === 'video' ? 'video' : 'image',
        mime: stored.mime,
        filename: path.basename(stored.path),
        width: stored.width,
        height: stored.height,
        durationMs: stored.durationMs,
        bytes: stored.bytes,
        accountAlias: this.d.account(accountId)?.alias ?? null,
        prompt: job.prompt,
        parentAssetId: job.sourceAssetId,
        chainId: job.chainId,
        stepIndex: job.stepIndex,
        remoteSourceId: source?.id ?? null,
        createdAt: this.now()
      });
      if (source?.museSource) {
        this.store.setMuseTip(accountId, source.museSource.conversation, asset.id);
      }
      return asset;
    });
  }

  private async collectMedia(
    job: JobRow,
    accountId: string,
    turn: GwTurn,
    files: GwFile[],
    signal: AbortSignal,
    failHealth: (r: HttpReason) => void,
    earlier: Set<string>
  ): Promise<void> {
    const source = job.operation === 'extend' ? this.extendSource(job, accountId) : null;
    const wanted = wantedMedia(job.kind, files).filter(
      (f) => !source || (museSandboxLocator(f.path) !== source.output && !earlier.has(f.path))
    );

    if (!wanted.length) {
      const text = stripHatchWidgetTokens(turn.assistant?.text ?? '');
      if (text) {
        const cut = truncateUtf8(text);
        if (cut.truncated) {
          const stored = await this.media.storeChatOutput({
            jobId: job.id,
            n: 1,
            bytes: new TextEncoder().encode(text),
            declaredName: 'full-reply.md',
            declaredMime: 'text/markdown',
            declaredBytes: null,
            at: this.now(),
            existingShas: this.store.assetsForJob(job.id).map((a) => a.sha256)
          });
          if (!('duplicateOf' in stored)) this.insertStoredOutput(job, accountId, stored);
          this.media.cleanupStaging(job.id);
        }
        const convId =
          job.conversationId ??
          (job.remoteSessionId
            ? this.store.ensureChatConversation(
                accountId,
                `${GW_CONV_PREFIX}${job.remoteSessionId}`,
                job.apiKeyId
              )
            : null);
        this.setJob(job.id, job.state, {
          resultText: cut.text,
          resultTextTruncated: cut.truncated,
          conversationId: convId
        });
      }
      const cls = classifyMuseReply(text);
      if (cls === 'quota') {
        throw new ChannelError('Muse reported quota limit.', 'quota');
      }
      if (cls === 'region_unavailable') {
        const base = text.slice(0, 260) || ERROR_LABEL.REGION_UNAVAILABLE;
        const guidance = /try another account/i.test(base)
          ? base
          : `${base} Try another account or generate an image.`;
        throw new TurnFailedError('REGION_UNAVAILABLE', guidance);
      }
      if (cls === 'refused') {
        throw new TurnFailedError(
          'CONTENT_REFUSED',
          text.slice(0, 300) || ERROR_LABEL.CONTENT_REFUSED
        );
      }
      if (cls === 'provider_error' || turn.status === 'failed') {
        throw new TurnFailedError(
          'PROVIDER_ERROR',
          `Muse hit a technical error without returning media${text ? `: "${text.slice(0, 160)}"` : ''}`
        );
      }
      if (cls === 'media_pending') {
        throw new TurnFailedError('UNKNOWN', 'Muse reported media output but attached no file.', true);
      }
      if (files.length && job.kind === 'video' && files.some((f) => f.mime?.startsWith('image/'))) {
        throw new TurnFailedError('UNKNOWN', 'Muse returned an image instead of a video.', true);
      }
      throw new TurnFailedError(
        'UNKNOWN',
        text ? `Muse returned no media: "${text.slice(0, 260)}"` : 'Muse returned no media file.',
        Boolean(text)
      );
    }

    let picked: Array<{ f: GwFile; bytes: Uint8Array | null }> = wanted.map((f) => ({
      f,
      bytes: null
    }));
    if (source) {
      const srcSha = job.sourceAssetId
        ? (this.store.getAsset(job.sourceAssetId)?.sha256 ?? null)
        : null;
      picked = [];
      for (const f of wanted) {
        const bytes = await this.fetchWithRetry(
          job,
          accountId,
          f,
          CHAT_OUTPUT_FILE_MAX_BYTES,
          signal,
          failHealth
        );
        if (!bytes) return;
        if (srcSha && createHash('sha256').update(bytes).digest('hex') === srcSha) continue;
        picked.push({ f, bytes });
      }
      if (picked.length !== 1 || !museSandboxLocator(picked[0].f.path)) {
        throw new TurnFailedError(
          'AMBIGUOUS_SUBMIT',
          'Could not identify the cumulative extended video.',
          true
        );
      }
    }

    const sessionKey = job.remoteSessionId ? `${GW_CONV_PREFIX}${job.remoteSessionId}` : null;
    const conversationId = source
      ? job.conversationId
      : (job.conversationId ??
          (sessionKey
            ? this.store.ensureChatConversation(accountId, sessionKey, job.apiKeyId)
            : null));
    const bindable = job.kind === 'video' && Boolean(sessionKey) && picked.length === 1;
    const batch = job.batchId ? this.store.getBatch(job.batchId) : null;
    const shas = this.store.assetsForJob(job.id).map((a) => a.sha256);
    const chain = job.chainId ? { id: job.chainId, step: job.stepIndex ?? 1 } : null;

    for (let i = 0; i < picked.length; i += 1) {
      throwIfAborted(signal);
      while (this.diskState() === 'paused') {
        await sleep(5_000, signal);
        await this.refreshDisk();
      }
      const bytes =
        picked[i].bytes ??
        (await this.fetchWithRetry(
          job,
          accountId,
          picked[i].f,
          CHAT_OUTPUT_FILE_MAX_BYTES,
          signal,
          failHealth
        ));
      if (!bytes) return;
      throwIfAborted(signal);
      try {
        const stored = await this.media.store({
          jobId: job.id,
          n: i + 1,
          bytes,
          expectedKind: job.kind === 'video' ? 'video' : 'image',
          batchName: batch?.name ?? null,
          at: this.now(),
          existingShas: shas,
          chain
        });
        if ('duplicateOf' in stored) continue;
        shas.push(stored.sha256);
        const output = bindable ? museSandboxLocator(picked[i].f.path) : null;
        const museSource =
          output && sessionKey
            ? {
                conversation: sessionKey,
                turn: `t${job.baselineUserMsgs ?? 0}`,
                output
              }
            : undefined;
        this.emitAsset(this.insertMediaAsset(job, accountId, stored, museSource));
      } catch (err) {
        if (!(err instanceof InvalidMediaError)) throw err;
        this.setJob(job.id, 'needs_review', {
          errorClass: 'DOWNLOAD_FAILED',
          errorMessage: err.message
        });
        return;
      }
    }

    this.media.cleanupStaging(job.id);
    this.recordSuccess(accountId);
    if (job.chainId) {
      this.completeChainStep(job.id, conversationId);
      return;
    }
    this.setJob(job.id, 'completed', {
      errorClass: null,
      errorMessage: null,
      conversationId,
      completedAt: this.now()
    });
  }

  private async fetchWithRetry(
    job: JobRow,
    accountId: string,
    f: GwFile,
    maxBytes: number,
    signal: AbortSignal,
    failHealth: (r: HttpReason) => void
  ): Promise<Uint8Array | null> {
    const delays = this.timings.fetchRetryDelaysMs;
    let last = '';
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      throwIfAborted(signal);
      const attId = this.store.insertAttempt({
        jobId: job.id,
        accountId,
        phase: 'download',
        path: 'http',
        startedAt: this.now()
      });
      this.store.updateJob(
        job.id,
        { downloadAttempts: (this.store.getJob(job.id)?.downloadAttempts ?? 0) + 1 },
        this.now()
      );
      try {
        const ch = await this.ensureConnected(accountId, signal);
        const r = await ch.fetchFile(f.path, maxBytes, signal);
        if (f.byteLen !== null && r.data.length !== f.byteLen) {
          throw new ChannelError(
            `Downloaded file is incomplete (${r.data.length}/${f.byteLen} bytes).`,
            'fetch_failed'
          );
        }
        this.store.endAttempt(attId, { endedAt: this.now(), outcome: 'downloaded' });
        if (this.store.getJob(job.id)?.state === 'download_retry') {
          this.setJob(job.id, 'downloading');
        }
        return r.data;
      } catch (err) {
        if (
          signal.aborted ||
          err instanceof AbortedError ||
          (err instanceof ChannelError && err.reason === 'cancelled')
        ) {
          this.store.endAttempt(attId, { endedAt: this.now(), outcome: 'aborted' });
          throw new AbortedError();
        }
        if (err instanceof ChannelError && (SIGNAL_CLASS[err.reason] || err.reason === 'proxy')) {
          throw err;
        }
        last = err instanceof Error ? err.message : String(err);
        this.store.endAttempt(attId, {
          endedAt: this.now(),
          outcome: 'download_failed',
          errorClass: 'HTTP_FETCH_FAILED',
          note: last
        });
        if (attempt < delays.length) {
          this.setJob(job.id, 'download_retry', { errorMessage: last });
          await sleep(delays[attempt], signal);
        }
      }
    }
    failHealth('fetch_failed');
    this.setJob(job.id, 'needs_review', {
      errorClass: 'DOWNLOAD_FAILED',
      errorMessage: `Download failed after ${delays.length + 1} attempts: ${last}`.slice(0, 300)
    });
    return null;
  }

  // ------------------------------------------------------------------ video extend chains

  private insertChainJob(chain: ChainRow, sourceAssetId: string, stepIndex: number): JobRow {
    const root = this.store.getAsset(chain.rootAssetId);
    return this.store.insertJob({
      batchId: null,
      kind: 'video',
      origin: 'studio',
      mode: 'text',
      operation: 'extend',
      prompt: root?.prompt || 'Extend video',
      referenceIds: [],
      accountPref: chain.accountId ?? 'auto',
      boundAccountId: chain.accountId,
      sourceAssetId,
      chainId: chain.id,
      stepIndex,
      extendMode: chain.mode,
      directive: chain.directive,
      state: 'queued',
      priority: chain.priority,
      clientRequestId: null,
      apiKeyId: chain.apiKeyId,
      now: this.now()
    });
  }

  private completeChainStep(jobId: string, conversationId: string | null): void {
    let next: JobRow | null = null;
    const job = this.store.getJob(jobId)!;
    this.store.tx(() => {
      const done = this.setJob(job, 'completed', {
        errorClass: null,
        errorMessage: null,
        conversationId,
        completedAt: this.now()
      });
      next = this.advanceChain(done);
    });
    if (next) this.emitJob(next);
    if (job.chainId) {
      this.emitChain(job.chainId);
      this.notifyChainEnd(job.chainId);
    }
    this.requestSchedule();
  }

  private advanceChain(job: JobRow): JobRow | null {
    const chain = job.chainId ? this.store.getChain(job.chainId) : null;
    if (!chain) return null;
    const outputs = this.store.assetsForJob(job.id).filter((a) => a.kind === 'video');
    const out = outputs.sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))[0] ?? null;
    const source = job.sourceAssetId ? this.store.getAsset(job.sourceAssetId) : null;
    const stepsDone = chain.stepsDone + 1;
    const base = {
      stepsDone,
      lastAssetId: out?.id ?? chain.lastAssetId,
      lastDurationMs: out?.durationMs ?? chain.lastDurationMs
    };
    const now = this.now();
    this.store.clearMuseUnresolved(job.id);
    if (chain.status === 'cancelled' || chain.status === 'stopped') {
      this.store.updateChain(chain.id, base, now);
      return null;
    }
    if (looksLikeSegment(source?.durationMs ?? null, out?.durationMs ?? null)) {
      this.store.updateChain(
        chain.id,
        {
          ...base,
          status: 'needs_review',
          reason: 'Muse returned a shorter segment instead of a cumulative video.'
        },
        now
      );
      return null;
    }
    const decision = nextMuseChainStep({
      plan: chain.plan,
      maxSteps: chain.maxSteps,
      stepsDone,
      sourceMs: source?.durationMs ?? null,
      outputMs: out?.durationMs ?? null
    });
    if (decision.action === 'continue' && out) {
      this.store.updateChain(chain.id, { ...base, status: 'running', reason: null }, now);
      return this.insertChainJob(chain, out.id, (job.stepIndex ?? stepsDone) + 1);
    }
    this.store.updateChain(
      chain.id,
      {
        ...base,
        status: decision.action === 'complete' ? 'completed' : 'stopped',
        reason: decision.action === 'continue' ? 'Muse did not extend the video.' : decision.reason
      },
      now
    );
    this.store.releaseMuseConversation(chain.id);
    return null;
  }

  private onChainJobChanged(job: JobRow, from: StudioJobState): void {
    const chain = job.chainId ? this.store.getChain(job.chainId) : null;
    if (!chain) return;
    const k = job.stepIndex ?? chain.stepsDone + 1;
    const live = chain.status === 'running' || chain.status === 'waiting';
    const now = this.now();
    if (job.state === 'failed' || job.state === 'cancelled') {
      this.store.clearMuseUnresolved(job.id);
    }
    if (job.state === 'failed' && live) {
      this.store.updateChain(
        chain.id,
        {
          status: 'stopped',
          reason: `Step ${k} failed: ${job.errorMessage || (job.errorClass ? ERROR_LABEL[job.errorClass] : 'unknown error')}`
        },
        now
      );
      this.notifyChainEnd(chain.id);
    } else if (job.state === 'needs_review' && live) {
      this.store.updateChain(
        chain.id,
        { status: 'needs_review', reason: `Step ${k} needs review.` },
        now
      );
      this.notifyChainEnd(chain.id);
    } else if (job.state === 'cancelled' && (live || chain.status === 'needs_review')) {
      this.store.updateChain(
        chain.id,
        { status: 'stopped', reason: from === 'needs_review' ? `Step ${k} dismissed.` : `Step ${k} cancelled.` },
        now
      );
    } else if (
      (job.state === 'queued' || job.state === 'downloading') &&
      from === 'needs_review' &&
      chain.status === 'needs_review'
    ) {
      this.store.updateChain(chain.id, { status: 'running', reason: null }, now);
    } else if (job.state === 'completed') {
      return;
    }
    const after = this.store.getChain(chain.id);
    if (after && (after.status === 'stopped' || after.status === 'cancelled')) {
      this.store.releaseMuseConversation(chain.id);
    }
    this.emitChain(chain.id);
  }

  private chainView(row: ChainRow): ExtendChainView {
    const { priority: _p, clientRequestId: _c, apiFingerprint: _f, apiKeyId: _k, ...view } = row;
    if (row.status === 'running' && row.currentJobId) {
      const j = this.store.getJob(row.currentJobId);
      if (j && (j.state === 'queued' || j.state === 'held')) {
        const acc = row.accountId ? this.d.account(row.accountId) : null;
        if (acc && (acc.state !== 'ready' || acc.quotaBlocked)) {
          return {
            ...view,
            status: 'waiting',
            reason: `Waiting for ${acc.alias} (${acc.quotaBlocked ? 'quota limit' : acc.state}).`
          };
        }
      }
    }
    return view;
  }

  private notifyChainEnd(id: string): void {
    const c = this.store.getChain(id);
    if (!c || !['completed', 'stopped', 'needs_review'].includes(c.status)) return;
    const key = `${id}:${c.status}:${c.stepsDone}`;
    if (this.chainNotified.has(key)) return;
    this.chainNotified.add(key);
    const route = `/studio/chains/${id}`;
    if (c.status === 'completed') {
      this.d.notify?.({
        kind: 'chain_done',
        title: `Video extend chain completed (${c.stepsDone} step(s))`,
        body: c.reason ?? '',
        route
      });
    } else {
      this.d.notify?.({
        kind: 'chain',
        title: c.status === 'stopped' ? 'Video extend chain stopped' : 'Video extend chain needs review',
        body: c.reason ?? '',
        route
      });
    }
  }

  getExtendEligibility(assetId: string): ExtendInfo | null {
    const asset = this.store.getAsset(assetId);
    if (!asset) return null;
    const owner = asset.sourceOwnerId ? this.d.account(asset.sourceOwnerId) : null;
    return museExtendEligibility(asset, owner);
  }

  startExtend(input: {
    assetId: string;
    mode: ExtendMode;
    directive?: string | null;
    plan: ChainPlan;
    clientRequestId?: string;
    api?: { keyId: string; fingerprint: string };
  }): { chain: ExtendChainView; jobIds: string[]; replayed: boolean } {
    const reqId = input.clientRequestId?.trim() || `ext_${randomUUID()}`;
    const existing = this.store.chainByClientRequest(reqId);
    if (existing) {
      return {
        chain: this.chainView(existing),
        jobIds: this.store.jobsForChain(existing.id).map((j) => j.id),
        replayed: true
      };
    }
    const asset = this.store.getAsset(input.assetId);
    if (!asset) throw new StudioCommandError('Asset not found.', 'not_found');
    const owner = asset.sourceOwnerId ? this.d.account(asset.sourceOwnerId) : null;
    const info = museExtendEligibility(asset, owner);
    if (!info) throw new StudioCommandError('Only videos can be extended.', 'not_extendable');
    if (!info.ok) {
      throw new StudioCommandError(info.reason ?? 'This video cannot be extended.', 'not_extendable');
    }
    const err = validateMuseExtend(
      { mode: input.mode, directive: input.directive, plan: input.plan },
      MUSE_EXTEND_MAX_STEPS,
      asset.durationMs
    );
    if (err) throw new StudioCommandError(err, 'validation');
    if (!owner) throw new StudioCommandError('Owner account not found.', 'not_extendable');
    const sourceId = this.store.assetRemoteSourceId(asset.id);
    const museSource = sourceId ? this.store.getRemoteSource(sourceId)?.museSource : null;
    if (!museSource) {
      throw new StudioCommandError('Video has no direct gateway source.', 'not_extendable');
    }
    const directive = input.mode === 'directive' ? normaliseDirective(input.directive) : null;

    const { chain, job } = this.store.tx(() => {
      const branch = this.store.museConversation(owner.id, museSource.conversation);
      if (!branch || branch.tipAssetId !== asset.id) {
        throw new StudioCommandError(
          'Source video is no longer the confirmed head of its conversation.',
          'not_extendable'
        );
      }
      if (branch.reservedChainId || branch.unresolvedJobId) {
        throw new StudioCommandError(
          'This conversation already has an active or unresolved extend chain.',
          'conversation_busy'
        );
      }
      const c = this.store.insertChain({
        accountId: owner.id,
        rootAssetId: asset.id,
        mode: input.mode,
        directive,
        plan: input.plan,
        maxSteps: MUSE_EXTEND_MAX_STEPS,
        priority: input.api ? PRIORITY_BATCH : PRIORITY_STANDALONE,
        apiKeyId: input.api?.keyId ?? null,
        clientRequestId: reqId,
        apiFingerprint: input.api?.fingerprint ?? null,
        now: this.now()
      });
      if (!this.store.reserveMuseConversation(owner.id, museSource.conversation, c.id)) {
        throw new StudioCommandError('Conversation is busy.', 'conversation_busy');
      }
      return { chain: c, job: this.insertChainJob(c, asset.id, 1) };
    });

    this.emitJob(job);
    this.emitChain(chain.id);
    this.requestSchedule();
    return {
      chain: this.chainView(this.store.getChain(chain.id)!),
      jobIds: [job.id],
      replayed: false
    };
  }

  cancelChain(id: string): ExtendChainView {
    const c = this.mustChain(id);
    if (c.status === 'completed' || c.status === 'stopped' || c.status === 'cancelled') {
      throw new StudioCommandError('Extend chain has already stopped.', 'state');
    }
    this.store.updateChain(id, { status: 'cancelled', reason: 'Cancelled by user.' }, this.now());
    try {
      const cur = c.currentJobId ? this.store.getJob(c.currentJobId) : null;
      if (
        cur &&
        [
          'queued',
          'held',
          'retry_wait',
          'preparing',
          'submitting',
          'submitted',
          'generating',
          'downloading',
          'download_retry',
          'needs_review'
        ].includes(cur.state)
      ) {
        this.cancelJob(cur.id, { stopRemote: true });
      }
    } finally {
      this.store.releaseMuseConversation(id);
      this.emitChain(id);
    }
    return this.chainView(this.store.getChain(id)!);
  }

  continueChain(id: string): ExtendChainView {
    const c = this.mustChain(id);
    if (!['stopped', 'cancelled', 'needs_review'].includes(c.status)) {
      throw new StudioCommandError('Extend chain is currently running or already completed.', 'state');
    }
    if (c.currentJobId) {
      throw new StudioCommandError('Resolve the active step before continuing this chain.', 'state');
    }
    if (remainingSteps(c.plan, c.stepsDone, c.maxSteps) <= 0) {
      throw new StudioCommandError('Extend chain has no remaining steps.', 'state');
    }
    const sourceAssetId = c.lastAssetId ?? c.rootAssetId;
    const asset = this.store.getAsset(sourceAssetId);
    if (!asset) throw new StudioCommandError('Source video asset not found.', 'not_found');
    const owner = asset.sourceOwnerId ? this.d.account(asset.sourceOwnerId) : null;
    const info = museExtendEligibility(asset, owner);
    if (!info?.ok || !owner) {
      throw new StudioCommandError(info?.reason ?? 'This video cannot be extended.', 'not_extendable');
    }
    const nextIndex = Math.max(0, ...this.store.jobsForChain(id).map((j) => j.stepIndex ?? 0)) + 1;
    const job = this.store.tx(() => {
      const rsId = this.store.assetRemoteSourceId(asset.id);
      const museSource = rsId ? this.store.getRemoteSource(rsId)?.museSource : null;
      if (
        !museSource ||
        this.store.museConversation(owner.id, museSource.conversation)?.tipAssetId !== asset.id ||
        !this.store.reserveMuseConversation(owner.id, museSource.conversation, id)
      ) {
        throw new StudioCommandError(
          'Conversation is unresolved or busy.',
          'conversation_busy'
        );
      }
      this.store.updateChain(id, { status: 'running', reason: null }, this.now());
      return this.insertChainJob(this.store.getChain(id)!, sourceAssetId, nextIndex);
    });
    this.emitJob(job);
    this.emitChain(id);
    this.requestSchedule();
    return this.chainView(this.store.getChain(id)!);
  }

  getChainDetail(id: string): { chain: ExtendChainView; steps: ChainStepView[]; root: AssetRecord | null } {
    const c = this.mustChain(id);
    const steps: ChainStepView[] = this.store.jobsForChain(id).map((j) => {
      const out =
        this.store
          .assetsForJob(j.id)
          .filter((a) => a.kind === 'video')
          .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))[0] ?? null;
      return {
        step: j.stepIndex ?? 0,
        jobId: j.id,
        state: j.state,
        assetId: out?.id ?? null,
        durationMs: out?.durationMs ?? null,
        at: j.completedAt ?? j.createdAt
      };
    });
    return { chain: this.chainView(c), steps, root: this.store.getAsset(c.rootAssetId) };
  }

  listChains(): ExtendChainView[] {
    return this.store.listChains().map((c) => this.chainView(c));
  }

  private mustChain(id: string): ChainRow {
    const c = this.store.getChain(id);
    if (!c) throw new StudioCommandError('Extend chain not found.', 'not_found');
    return c;
  }

  // ------------------------------------------------------------------ job commands

  createJobs(input: {
    kind: 'image' | 'video';
    mode: StudioJobMode;
    prompt: string;
    referenceIds?: string[];
    accountPref?: string;
    repeat?: number;
    clientRequestId?: string;
    api?: { keyId: string; fingerprint: string };
  }): string[] {
    const reqId = input.clientRequestId?.trim() || `req_${randomUUID()}`;
    const existing = this.store.jobsByClientRequest(reqId);
    if (existing.length) return existing.map((j) => j.id);

    const p = validatePrompt(input.prompt);
    if (!p.ok) throw new StudioCommandError(p.reason, 'validation');

    const repeat = input.repeat ?? 1;
    if (!Number.isInteger(repeat) || repeat < REPEAT_MIN || repeat > REPEAT_MAX) {
      throw new StudioCommandError(
        `Repeat count must be between ${REPEAT_MIN} and ${REPEAT_MAX}.`,
        'validation'
      );
    }

    const refIds = [...new Set(input.referenceIds ?? [])];
    if (input.mode === 'reference' && (refIds.length < 1 || refIds.length > REF_MAX_PER_JOB)) {
      throw new StudioCommandError(
        `Reference mode requires 1-${REF_MAX_PER_JOB} reference files.`,
        'validation'
      );
    }
    if (input.mode === 'text' && refIds.length) {
      throw new StudioCommandError('Text mode does not accept reference files.', 'validation');
    }
    for (const rid of refIds) {
      if (!this.store.getRef(rid)) {
        throw new StudioCommandError('Reference file not found.', 'not_found');
      }
    }
    if (refIds.some((id) => this.store.getRef(id)?.mime.startsWith('video/')) && input.kind !== 'video') {
      throw new StudioCommandError('Video references are only supported for video editing.', 'validation');
    }
    if (refIds.filter((id) => this.store.getRef(id)?.mime.startsWith('video/')).length > 1) {
      throw new StudioCommandError('At most 1 MP4 video reference is supported per job.', 'validation');
    }

    const accountPref = input.accountPref?.trim() || 'auto';
    if (accountPref !== 'auto' && !this.d.account(accountPref)) {
      throw new StudioCommandError('Account not found.', 'not_found');
    }

    const now = this.now();
    const ids = this.store.tx(() =>
      Array.from({ length: repeat }, () =>
        this.store.insertJob({
          batchId: null,
          kind: input.kind,
          origin: 'studio',
          mode: input.mode,
          prompt: p.value,
          referenceIds: refIds,
          accountPref,
          state: 'queued',
          priority: input.api ? PRIORITY_BATCH : PRIORITY_STANDALONE,
          clientRequestId: reqId,
          apiKeyId: input.api?.keyId ?? null,
          apiFingerprint: input.api?.fingerprint ?? null,
          now
        }).id
      )
    );
    for (const id of ids) this.emitJob(this.store.getJob(id));
    this.requestSchedule();
    return ids;
  }

  createChatJob(input: {
    prompt: string;
    referenceIds?: string[];
    accountPref?: string;
    clientRequestId?: string;
    conversationId?: string | null;
    origin?: JobOrigin;
    api?: { keyId: string; fingerprint: string };
    bind?: boolean;
  }): string {
    const reqId = input.clientRequestId?.trim() || `chat_${randomUUID()}`;
    const existing = this.store.jobsByClientRequest(reqId);
    if (existing.length) return existing[0].id;

    const p = validateChatPrompt(input.prompt);
    if (!p.ok) throw new StudioCommandError(p.error, 'validation');

    const refIds = [...new Set(input.referenceIds ?? [])];
    if (refIds.length > CHAT_ATTACH_MAX) {
      throw new StudioCommandError(
        `At most ${CHAT_ATTACH_MAX} attachments allowed.`,
        'attachment_limit'
      );
    }
    let total = 0;
    for (const rid of refIds) {
      const ref = this.store.getRef(rid);
      if (!ref) throw new StudioCommandError('Attachment not found.', 'not_found');
      total += ref.bytes;
    }
    if (total > CHAT_ATTACH_TOTAL_MAX) {
      throw new StudioCommandError('Total attachment size exceeds 50 MiB.', 'attachment_limit');
    }

    let accountPref = input.accountPref?.trim() || 'auto';
    let bound: string | null = null;
    const convId = input.conversationId ?? null;
    if (convId) {
      const conv = this.store.museConversationById(convId);
      if (
        !conv ||
        conv.kind !== 'chat' ||
        (input.api && conv.ownerApiKeyId !== input.api.keyId)
      ) {
        throw new StudioCommandError('Conversation not found.', 'not_found');
      }
      if (!conv.conversation.startsWith(GW_CONV_PREFIX)) {
        throw new StudioCommandError(
          'Conversation was not created via direct gateway.',
          'capability'
        );
      }
      if (accountPref !== 'auto' && accountPref !== conv.accountId) {
        throw new StudioCommandError(
          'Conversation belongs to a different account.',
          'conversation_account_mismatch'
        );
      }
      bound = conv.accountId;
      accountPref = conv.accountId;
    } else if (accountPref !== 'auto' && !this.d.account(accountPref)) {
      throw new StudioCommandError('Account not found.', 'not_found');
    }

    if (input.bind && !bound) {
      if (accountPref === 'auto') {
        throw new StudioCommandError('Account not found.', 'not_found');
      }
      bound = accountPref;
    }

    const resolvedOrigin: JobOrigin =
      input.origin ??
      (reqId.startsWith('gc_')
        ? 'group_chat'
        : isTaskTurnRequest(reqId)
          ? 'workforce'
          : input.api
            ? 'studio'
            : 'direct_chat');

    if (
      resolvedOrigin === 'direct_chat' &&
      accountPref === 'auto' &&
      this.d.accounts().length === 0
    ) {
      throw new StudioCommandError(
        'No Muse account is configured. Add and sign in to an account in Deck first.',
        'unavailable'
      );
    }

    const now = this.now();
    const id = this.store.tx(() => {
      const job = this.store.insertJob({
        batchId: null,
        kind: 'chat',
        origin: resolvedOrigin,
        mode: 'text',
        prompt: p.value,
        referenceIds: refIds,
        accountPref,
        boundAccountId: bound,
        conversationId: convId,
        state: 'queued',
        priority: input.api ? PRIORITY_BATCH : PRIORITY_STANDALONE,
        clientRequestId: reqId,
        apiKeyId: input.api?.keyId ?? null,
        apiFingerprint: input.api?.fingerprint ?? null,
        now
      });
      if (convId && !this.store.reserveConversationTurn(convId, job.id)) {
        throw new StudioCommandError(
          'Conversation already has an active turn.',
          'conversation_busy'
        );
      }
      return job.id;
    });

    this.emitJob(this.store.getJob(id));
    this.requestSchedule();
    return id;
  }

  cancelJob(jobId: string, opts: { stopRemote?: boolean } = {}): JobRow {
    const j = this.mustJob(jobId);
    if (['queued', 'held', 'retry_wait', 'preparing'].includes(j.state)) {
      const r = this.running.get(jobId);
      const out = this.setJob(j, 'cancelled', { stateUntil: null });
      r?.abort.abort();
      return out;
    }
    if (j.state === 'submitting' || j.state === 'submitted' || j.state === 'generating') {
      const r = this.running.get(jobId);
      const out = this.setJob(j, 'cancelled', {
        stateUntil: null,
        errorMessage: 'Stopped waiting locally; Muse may still finish this turn.'
      });
      r?.abort.abort();
      if (opts.stopRemote) this.stopRemoteTurn(j);
      return out;
    }
    if (j.state === 'downloading' || j.state === 'download_retry') {
      const r = this.running.get(jobId);
      const out = this.setJob(j, 'cancelled', { stateUntil: null });
      r?.abort.abort();
      this.media.cleanupStaging(jobId);
      return out;
    }
    if (j.state === 'needs_review') {
      return this.setJob(j, 'cancelled', {});
    }
    throw new StudioCommandError(
      `Cannot cancel job in state "${JOB_LABEL[j.state]}".`,
      'state'
    );
  }

  private stopRemoteTurn(j: JobRow): void {
    const sid = j.remoteSessionId;
    if (!j.accountId || !sid) return;
    const ch = this.d.channelFor(j.accountId);
    void ch.cancelTurn(sid).catch(() => undefined);
  }

  retryJob(jobId: string): JobRow {
    const j = this.mustJob(jobId);
    if (isTaskTurnRequest(j.clientRequestId)) {
      throw new StudioCommandError(
        'This job belongs to an employee task; rerun it from the task instead.',
        'state'
      );
    }
    if (j.state === 'failed' && !isRetryableError(j.errorClass)) {
      throw new StudioCommandError(
        'Content refusal errors cannot be retried directly; edit the prompt instead.',
        'state'
      );
    }
    if (j.state !== 'failed' && j.state !== 'cancelled') {
      throw new StudioCommandError(
        `Cannot retry job in state "${JOB_LABEL[j.state]}".`,
        'state'
      );
    }
    if (j.conversationId && !this.store.reserveConversationTurn(j.conversationId, j.id)) {
      throw new StudioCommandError(
        'Conversation already has an active turn.',
        'conversation_busy'
      );
    }
    const out = this.setJob(j, 'queued', {
      accountId: null,
      errorClass: null,
      errorMessage: null,
      preSubmitFailures: 0,
      downloadAttempts: 0,
      remoteRef: null,
      submitIntentAt: null,
      acceptedAt: null,
      completedAt: null,
      stateUntil: null
    });
    this.requestSchedule();
    return out;
  }

  retryNow(jobId: string): JobRow {
    const j = this.mustJob(jobId);
    if (j.state !== 'retry_wait') {
      throw new StudioCommandError('Job is not waiting to retry.', 'state');
    }
    const out = this.setJob(j, 'queued', { stateUntil: null });
    this.requestSchedule();
    return out;
  }

  prioritizeJob(jobId: string): JobRow {
    const j = this.mustJob(jobId);
    if (j.state !== 'queued') {
      throw new StudioCommandError('Only queued jobs can be prioritized.', 'state');
    }
    const out = this.store.updateJob(jobId, { priority: PRIORITY_BUMPED }, this.now());
    this.emitJob(out);
    this.requestSchedule();
    return out;
  }

  changeJobAccount(jobId: string, accountPref: string): JobRow {
    const j = this.mustJob(jobId);
    if (j.state !== 'queued') {
      throw new StudioCommandError('Only queued jobs can change account.', 'state');
    }
    if (isTaskTurnRequest(j.clientRequestId)) {
      throw new StudioCommandError(
        'Employee task turns are locked to the employee account.',
        'state'
      );
    }
    if (j.boundAccountId) {
      throw new StudioCommandError('Bound jobs cannot be moved to another account.', 'state');
    }
    if (accountPref !== 'auto' && !this.d.account(accountPref)) {
      throw new StudioCommandError('Account not found.', 'not_found');
    }
    const out = this.store.updateJob(jobId, { accountPref }, this.now());
    this.emitJob(out);
    this.requestSchedule();
    return out;
  }

  resolveReview(jobId: string, resolution: 'import' | 'resend' | 'dismiss'): JobRow {
    if (resolution !== 'import' && resolution !== 'resend' && resolution !== 'dismiss') {
      throw new StudioCommandError(
        'Invalid review resolution. Expected import, resend, or dismiss.',
        'validation'
      );
    }
    const j = this.mustJob(jobId);
    if (j.state !== 'needs_review') {
      throw new StudioCommandError('Job does not need review.', 'state');
    }
    if (resolution === 'dismiss') {
      return this.setJob(j, 'cancelled', {});
    }
    if (resolution === 'resend') {
      if (isTaskTurnRequest(j.clientRequestId)) {
        throw new StudioCommandError(
          'Employee task turns must be rerun from the task itself.',
          'state'
        );
      }
      const out = this.setJob(j, 'queued', {
        accountId: null,
        remoteRef: null,
        submitIntentAt: null,
        acceptedAt: null,
        errorClass: null,
        errorMessage: null,
        preSubmitFailures: 0,
        downloadAttempts: 0
      });
      this.requestSchedule();
      return out;
    }
    if ((!j.remoteRef && !j.remoteSessionId) || !j.accountId) {
      throw new StudioCommandError('No remote reference is available to resume this job.', 'state');
    }
    const out = this.setJob(j, 'downloading', { errorClass: null, errorMessage: null });
    this.requestSchedule();
    return out;
  }

  getJobDetail(jobId: string, opts: JobDetailOptions = {}): JobDetailResult {
    const j = this.mustJob(jobId);
    const rawLimit = opts.attemptsLimit;
    const rawOffset = opts.attemptsOffset;
    const attemptsLimit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(MAX_JOB_ATTEMPTS_LIMIT, Math.max(1, Math.floor(rawLimit)))
        : DEFAULT_JOB_ATTEMPTS_LIMIT;
    const attemptsOffset =
      typeof rawOffset === 'number' && Number.isFinite(rawOffset)
        ? Math.max(0, Math.floor(rawOffset))
        : 0;
    const attemptsTotal = this.store.countAttemptsForJob(jobId);
    const attempts = this.store.attemptsForJob(jobId, {
      limit: attemptsLimit,
      offset: attemptsOffset
    });
    return {
      job: publicJob(j),
      attempts,
      attemptsTotal,
      attemptsLimit,
      attemptsOffset,
      attemptsTruncated: attempts.length < attemptsTotal,
      assets: this.store.assetsForJob(jobId)
    };
  }

  queryJobs(q: JobQuery = {}) {
    const page = this.store.queryJobs(q);
    const assetMap = this.store.assetsForJobs(page.items.map((j) => j.id));
    return {
      ...page,
      items: page.items.map((j) => ({
        ...publicJob(j),
        assets: assetMap.get(j.id) ?? []
      }))
    };
  }

  jobStateCounts(batchId?: string | null, search?: string, opts?: OriginFilter): Record<string, number> {
    return this.store.stateCounts(batchId, search, opts);
  }

  markFailedSeen(): void {
    this.store.markFailedSeen();
  }

  deleteJob(jobId: string, opts?: { allowWorkforce?: boolean }): { deleted: boolean } {
    const j = this.store.getJob(jobId);
    if (!j) return { deleted: false };
    if (!TERMINAL.has(j.state)) {
      throw new StudioCommandError('Cannot delete an active job. Cancel it first.', 'state');
    }
    if (
      !opts?.allowWorkforce &&
      (j.origin === 'workforce' || isTaskTurnRequest(j.clientRequestId))
    ) {
      throw new StudioCommandError(
        'AI Employee task turn jobs cannot be deleted from Studio.',
        'state'
      );
    }
    const deleted = this.store.deleteJob(jobId);
    if (deleted) {
      this.d.emit('job.deleted', { id: jobId, batchId: j.batchId });
      if (j.batchId) this.emitBatch(j.batchId);
    }
    return { deleted };
  }

  clearFinishedJobs(): { deleted: number } {
    const deleted = this.store.clearFinishedJobs();
    if (deleted > 0) {
      this.d.emit('jobs.cleared', { deleted });
    }
    return { deleted };
  }

  getTaskJobRecord(jobId: string): TaskJobRecord | null {
    const j = this.store.getJob(jobId);
    if (!j) return null;
    return {
      id: j.id,
      kind: j.kind,
      state: j.state,
      accountId: j.accountId,
      conversationId: j.conversationId,
      submitIntentAt: j.submitIntentAt,
      acceptedAt: j.acceptedAt,
      resultText: j.resultText,
      resultTextTruncated: j.resultTextTruncated,
      choices: j.choices,
      errorMessage: j.errorMessage,
      errorClass: j.errorClass
    };
  }

  getAssetsForJob(jobId: string): TaskAssetRecord[] {
    return this.store.assetsForJob(jobId).map((a) => ({
      id: a.id,
      filename: a.filename,
      path: this.resolveAssetPath(a) ?? a.path,
      mime: a.mime,
      bytes: a.bytes,
      kind: a.kind,
      trashedAt: a.trashedAt
    }));
  }

  conversationView(handle: string, apiKeyId?: string | null) {
    const conv = this.store.museConversationById(handle);
    if (
      !conv ||
      conv.kind !== 'chat' ||
      (apiKeyId !== undefined && apiKeyId !== null && conv.ownerApiKeyId !== apiKeyId)
    ) {
      throw new StudioCommandError('Conversation not found.', 'not_found');
    }
    const jobs = this.store.jobsForConversation(handle);
    return {
      conversationId: handle,
      accountId: conv.accountId,
      accountAlias: this.d.account(conv.accountId)?.alias ?? null,
      busy: Boolean(conv.busyJobId),
      turns: jobs.map((j) => ({
        job: publicJob(j),
        assets: this.store.assetsForJob(j.id)
      }))
    };
  }

  private mustJob(id: string): JobRow {
    const j = this.store.getJob(id);
    if (!j) throw new StudioCommandError('Job not found.', 'not_found');
    return j;
  }

  // ------------------------------------------------------------------ references & attachments

  async addReferenceBytes(bytes: Uint8Array, name: string): Promise<RefRow> {
    let imported;
    try {
      imported = await this.media.importReference(bytes);
    } catch (err) {
      if (err instanceof InvalidMediaError) {
        throw new StudioCommandError(err.message, 'validation');
      }
      throw err;
    }
    const existing = this.store.findRefBySha(imported.sha256);
    if (existing) return existing;
    return this.store.insertRef({
      sha256: imported.sha256,
      path: this.media.toStoredRefPath(imported.path),
      kind: imported.mime.startsWith('video/') ? 'video' : 'image',
      mime: imported.mime,
      filename: name,
      width: imported.width,
      height: imported.height,
      durationMs: imported.durationMs,
      bytes: imported.bytes,
      now: this.now()
    });
  }

  async addReferencePath(filePath: string): Promise<RefRow> {
    let st: fs.Stats;
    try {
      st = fs.statSync(filePath);
    } catch {
      throw new StudioCommandError('Reference file not found.', 'not_found');
    }
    if (!st.isFile()) throw new StudioCommandError('Path is not a file.', 'validation');
    if (st.size > CHAT_ATTACH_FILE_MAX) {
      throw new StudioCommandError('Reference file exceeds 20 MiB.', 'attachment_limit');
    }
    return this.addReferenceBytes(
      new Uint8Array(fs.readFileSync(filePath)),
      path.basename(filePath)
    );
  }

  async addChatAttachmentBytes(bytes: Uint8Array, name: string): Promise<RefRow> {
    if (bytes.length > CHAT_ATTACH_FILE_MAX) {
      throw new StudioCommandError('Attachment exceeds 20 MiB.', 'attachment_limit');
    }
    if (MEDIA_EXT.has(extOf(name))) {
      return this.addReferenceBytes(bytes, name);
    }
    let doc;
    try {
      doc = this.media.importDocument(bytes, name);
    } catch (err) {
      if (err instanceof InvalidMediaError) {
        throw new StudioCommandError(err.message, 'unsupported_file');
      }
      throw err;
    }
    const existing = this.store.findRefBySha(doc.sha256);
    if (existing) return existing;
    return this.store.insertRef({
      sha256: doc.sha256,
      path: this.media.toStoredRefPath(doc.path),
      kind: 'document',
      mime: doc.mime,
      filename: doc.filename,
      width: 0,
      height: 0,
      bytes: doc.bytes,
      now: this.now()
    });
  }

  async addChatAttachmentPath(filePath: string): Promise<RefRow> {
    let st: fs.Stats;
    try {
      st = fs.statSync(filePath);
    } catch {
      throw new StudioCommandError('Attachment file not found.', 'not_found');
    }
    if (!st.isFile()) throw new StudioCommandError('Path is not a file.', 'validation');
    if (st.size > CHAT_ATTACH_FILE_MAX) {
      throw new StudioCommandError('Attachment exceeds 20 MiB.', 'attachment_limit');
    }
    return this.addChatAttachmentBytes(
      new Uint8Array(fs.readFileSync(filePath)),
      path.basename(filePath)
    );
  }

  async referenceFromAsset(assetId: string): Promise<RefRow> {
    const a = this.store.getAsset(assetId);
    if (!a || a.trashedAt) throw new StudioCommandError('Asset not found.', 'not_found');
    const filePath = this.resolveAssetPath(a);
    if (!filePath) throw new StudioCommandError('Asset file is missing.', 'not_found');
    return this.addReferencePath(filePath);
  }

  readChatText(assetId: string): { text: string; filename: string } {
    const a = this.store.getAsset(assetId);
    if (!a || a.trashedAt) throw new StudioCommandError('Asset not found.', 'not_found');
    const filePath = this.resolveAssetPath(a);
    if (!filePath) throw new StudioCommandError('Asset file is missing.', 'not_found');
    const name = a.filename ?? path.basename(filePath);
    if (!canPreviewText(name, a.bytes)) {
      throw new StudioCommandError('This file cannot be previewed inline.', 'unsupported_file');
    }
    return { text: fs.readFileSync(filePath, 'utf8'), filename: name };
  }

  // ------------------------------------------------------------------ batches

  parseBatch(
    text: string,
    defaults: { kind: 'image' | 'video'; mode: StudioJobMode; repeat: number },
    fileName?: string,
    baseDir?: string
  ) {
    const resolve = (p: string): string =>
      path.isAbsolute(p) || !baseDir ? p : path.join(baseDir, p);
    const res = parseBatchText(
      text,
      { defaults, fileExists: (p) => fs.existsSync(resolve(p)) },
      fileName
    );
    if (baseDir) {
      for (const r of res.rows) {
        if (r.reference) r.reference = resolve(r.reference);
      }
    }
    return res;
  }

  saveBatchDraft(input: {
    id?: string | null;
    name?: string;
    settings: BatchSettings;
    rows: BatchRow[];
  }): Batch {
    if (
      !isPlainObject(input) ||
      (input.id !== undefined && input.id !== null && typeof input.id !== 'string') ||
      (input.name !== undefined && typeof input.name !== 'string') ||
      !isPlainObject(input.settings) ||
      !Array.isArray(input.rows)
    ) {
      throw new StudioCommandError('Invalid batch draft payload.', 'validation');
    }
    const settings = input.settings as Record<string, unknown>;
    if (
      (settings.kind !== 'image' && settings.kind !== 'video') ||
      (settings.mode !== 'text' && settings.mode !== 'reference') ||
      typeof settings.accountPref !== 'string' ||
      !settings.accountPref.trim() ||
      typeof settings.repeat !== 'number' ||
      !Number.isInteger(settings.repeat) ||
      settings.repeat < REPEAT_MIN ||
      settings.repeat > REPEAT_MAX
    ) {
      throw new StudioCommandError('Invalid batch settings.', 'validation');
    }
    for (const rawRow of input.rows) {
      if (!isPlainObject(rawRow) || typeof rawRow.prompt !== 'string') {
        throw new StudioCommandError('Invalid batch row payload.', 'validation');
      }
      if (rawRow.line !== undefined && (typeof rawRow.line !== 'number' || !Number.isInteger(rawRow.line) || rawRow.line < 1)) {
        throw new StudioCommandError('Batch row line must be a positive integer.', 'validation');
      }
      if (
        rawRow.repeat !== undefined &&
        (typeof rawRow.repeat !== 'number' ||
          !Number.isInteger(rawRow.repeat) ||
          rawRow.repeat < REPEAT_MIN ||
          rawRow.repeat > REPEAT_MAX)
      ) {
        throw new StudioCommandError(
          `Batch row repeat must be an integer between ${REPEAT_MIN} and ${REPEAT_MAX}.`,
          'validation'
        );
      }
      if (rawRow.kind !== undefined && rawRow.kind !== 'image' && rawRow.kind !== 'video') {
        throw new StudioCommandError('Batch row kind must be image or video.', 'validation');
      }
      if (rawRow.mode !== undefined && rawRow.mode !== 'text' && rawRow.mode !== 'reference') {
        throw new StudioCommandError('Batch row mode must be text or reference.', 'validation');
      }
      if (rawRow.reference !== undefined && rawRow.reference !== null && typeof rawRow.reference !== 'string') {
        throw new StudioCommandError('Batch row reference must be a string or null.', 'validation');
      }
      if (rawRow.error !== undefined && rawRow.error !== null && typeof rawRow.error !== 'string') {
        throw new StudioCommandError('Batch row error must be a string or null.', 'validation');
      }
    }
    const name =
      (input.name ?? '').trim() || `Batch ${new Date(this.now()).toISOString().slice(0, 10)}`;
    if (input.id) {
      const b = this.mustBatch(input.id);
      if (b.state !== 'draft') {
        throw new StudioCommandError('Only draft batches can be edited.', 'state');
      }
      const out = this.store.updateBatch(input.id, {
        name,
        settings: input.settings,
        rows: input.rows
      });
      this.d.emit('batch', out);
      return out;
    }
    const out = this.store.insertBatch({
      name,
      state: 'draft',
      settings: input.settings,
      rows: input.rows,
      now: this.now()
    });
    this.d.emit('batch', out);
    return out;
  }

  async startBatch(batchId: string, providedRefMap?: Map<string, string>): Promise<Batch> {
    const b = this.mustBatch(batchId);
    if (b.state !== 'draft') {
      throw new StudioCommandError('Batch has already started.', 'state');
    }
    const summary = summarizeBatch(b.rows);
    if (summary.batchError) throw new StudioCommandError(summary.batchError, 'validation');
    const valid = b.rows.filter((r) => !r.error);
    if (!valid.length || summary.totalJobs <= 0) {
      throw new StudioCommandError('Batch has no valid rows to run.', 'validation');
    }
    for (const r of valid) {
      if (!Number.isInteger(r.repeat) || r.repeat < REPEAT_MIN || r.repeat > REPEAT_MAX) {
        throw new StudioCommandError(
          `Row ${r.line}: repeat count must be an integer between ${REPEAT_MIN} and ${REPEAT_MAX}.`,
          'validation'
        );
      }
    }

    const refMap = providedRefMap ? new Map(providedRefMap) : new Map<string, string>();
    for (const row of valid) {
      if (!row.reference || refMap.has(row.reference)) continue;
      try {
        const ref = await this.addReferencePath(row.reference);
        refMap.set(row.reference, ref.id);
      } catch (err) {
        throw new StudioCommandError(
          `Row ${row.line}: ${String((err as Error)?.message ?? err)}`,
          'validation'
        );
      }
    }

    const now = this.now();
    this.store.tx(() => {
      for (const r of valid) {
        const refId = r.reference ? refMap.get(r.reference) : undefined;
        if (r.mode === 'reference' && !refId) {
          throw new StudioCommandError(`Row ${r.line}: missing reference file.`, 'validation');
        }
        for (let k = 0; k < r.repeat; k += 1) {
          this.store.insertJob({
            batchId,
            kind: r.kind,
            origin: 'studio',
            mode: r.mode,
            prompt: r.prompt,
            referenceIds: refId ? [refId] : [],
            accountPref: b.settings.accountPref || 'auto',
            state: 'queued',
            priority: PRIORITY_BATCH,
            clientRequestId: null,
            now
          });
        }
      }
      this.store.updateBatch(batchId, { state: 'running' });
    });

    this.emitBatch(batchId);
    this.requestSchedule();
    return this.store.getBatch(batchId)!;
  }

  pauseBatch(id: string): Batch {
    const b = this.mustBatch(id);
    if (b.state !== 'running') {
      throw new StudioCommandError('Batch is not running.', 'state');
    }
    const toAbort: string[] = [];
    const now = this.now();
    this.store.tx(() => {
      for (const j of this.store.jobsForBatch(id, ['queued', 'retry_wait', 'preparing'])) {
        this.store.updateJob(j.id, { state: 'held', stateUntil: null, accountId: null }, now);
        if (j.state === 'preparing') toAbort.push(j.id);
      }
      this.store.updateBatch(id, { state: 'paused' });
    });
    for (const jid of toAbort) this.running.get(jid)?.abort.abort();
    for (const j of this.store.jobsForBatch(id)) this.emitJob(j);
    this.emitBatch(id);
    return this.store.getBatch(id)!;
  }

  resumeBatch(id: string): Batch {
    const b = this.mustBatch(id);
    if (b.state !== 'paused') {
      throw new StudioCommandError('Batch is not paused.', 'state');
    }
    const now = this.now();
    this.store.tx(() => {
      for (const j of this.store.jobsForBatch(id, ['held'])) {
        this.store.updateJob(j.id, { state: 'queued' }, now);
      }
      this.store.updateBatch(id, { state: 'running' });
    });
    for (const j of this.store.jobsForBatch(id)) this.emitJob(j);
    this.onBatchJobChanged(id);
    this.requestSchedule();
    return this.store.getBatch(id)!;
  }

  cancelBatchRemaining(id: string): Batch {
    const b = this.mustBatch(id);
    if (b.state !== 'running' && b.state !== 'paused') {
      throw new StudioCommandError('Batch has no remaining jobs to cancel.', 'state');
    }
    const toAbort: string[] = [];
    const now = this.now();
    this.store.tx(() => {
      for (const j of this.store.jobsForBatch(id, ['queued', 'held', 'retry_wait', 'preparing'])) {
        this.store.updateJob(
          j.id,
          { state: 'cancelled', completedAt: now, stateUntil: null },
          now
        );
        if (j.state === 'preparing') toAbort.push(j.id);
      }
      this.store.updateBatch(id, { state: 'cancelled' });
    });
    for (const jid of toAbort) this.running.get(jid)?.abort.abort();
    for (const j of this.store.jobsForBatch(id)) this.emitJob(j);
    this.emitBatch(id);
    return this.store.getBatch(id)!;
  }

  retryBatchFailed(id: string): Batch {
    this.mustBatch(id);
    let retried = 0;
    const now = this.now();
    this.store.tx(() => {
      for (const j of this.store.jobsForBatch(id, ['failed'])) {
        if (!isRetryableError(j.errorClass)) continue;
        this.store.updateJob(
          j.id,
          {
            state: 'queued',
            accountId: null,
            errorClass: null,
            errorMessage: null,
            preSubmitFailures: 0,
            downloadAttempts: 0,
            remoteRef: null,
            submitIntentAt: null,
            acceptedAt: null,
            completedAt: null,
            stateUntil: null
          },
          now
        );
        retried += 1;
      }
      if (retried > 0) {
        this.store.updateBatch(id, { state: 'running' });
      }
    });
    if (!retried) {
      throw new StudioCommandError('No retryable failed jobs in this batch.', 'state');
    }
    this.batchDoneNotified.delete(id);
    for (const j of this.store.jobsForBatch(id)) this.emitJob(j);
    this.emitBatch(id);
    this.requestSchedule();
    return this.store.getBatch(id)!;
  }

  deleteBatchDraft(id: string): void {
    const b = this.mustBatch(id);
    if (b.state !== 'draft') {
      throw new StudioCommandError('Only draft batches can be deleted.', 'state');
    }
    this.store.deleteBatch(id);
    this.d.emit('batch.deleted', { id });
  }

  deleteBatch(batchId: string): { deleted: boolean } {
    const b = this.store.getBatch(batchId);
    if (!b) return { deleted: false };
    if (b.state === 'running' || b.state === 'paused') {
      throw new StudioCommandError(
        'Cannot delete a running or paused batch. Cancel it first.',
        'state'
      );
    }
    const deleted = this.store.deleteBatch(batchId);
    if (deleted) {
      this.batchDoneNotified.delete(batchId);
      this.d.emit('batch.deleted', { id: batchId });
    }
    return { deleted };
  }

  listBatches(): Batch[] {
    return this.store.listBatches();
  }

  batchFromAssets(assetIds: readonly string[]): Batch {
    const rows: BatchRow[] = [];
    let line = 1;
    for (const id of assetIds) {
      const a = this.store.getAsset(id);
      if (!a || a.trashedAt || a.kind !== 'image' || a.missing) continue;
      const filePath = this.resolveAssetPath(a);
      if (!filePath) continue;
      rows.push({
        line,
        prompt: a.prompt,
        kind: 'video',
        mode: 'reference',
        reference: filePath,
        repeat: 1,
        error: null
      });
      line += 1;
    }
    if (!rows.length) {
      throw new StudioCommandError('Select at least one available image asset.', 'validation');
    }
    return this.saveBatchDraft({
      name: `Image to video ${new Date(this.now()).toISOString().slice(0, 10)}`,
      settings: { kind: 'video', mode: 'reference', accountPref: 'auto', repeat: 1 },
      rows
    });
  }

  exportBatchCsv(id: string): { name: string; csv: string } {
    const b = this.mustBatch(id);
    const q = (s: unknown): string => {
      let text = String(s ?? '');
      if (/^\s*[=+\-@\t\r]/.test(text)) {
        text = `'${text}`;
      }
      return `"${text.replace(/"/g, '""')}"`;
    };
    const lines = [['prompt', 'kind', 'mode', 'state', 'account', 'error', 'files'].join(',')];
    const accounts = new Map(this.d.accounts().map((a) => [a.id, a.alias]));
    for (const j of this.store.jobsForBatch(id)) {
      const files = this.store
        .assetsForJob(j.id)
        .map((a) => this.resolveAssetPath(a) ?? a.path)
        .join(' | ');
      lines.push(
        [
          q(j.prompt),
          j.kind,
          j.mode,
          q(JOB_LABEL[j.state]),
          q(j.accountId ? (accounts.get(j.accountId) ?? '') : ''),
          q(j.errorMessage ?? ''),
          q(files)
        ].join(',')
      );
    }
    return { name: b.name, csv: `\uFEFF${lines.join('\r\n')}\r\n` };
  }

  private mustBatch(id: string): Batch {
    const b = this.store.getBatch(id);
    if (!b) throw new StudioCommandError('Batch not found.', 'not_found');
    return b;
  }

  // ------------------------------------------------------------------ library & OS Trash

  queryAssets(q: AssetQuery = {}) {
    return this.store.queryAssets(q);
  }

  getAsset(assetId: string): AssetRecord | null {
    return this.store.getAsset(assetId);
  }

  favoriteAsset(assetId: string, value: boolean): AssetRecord {
    const a = this.store.getAsset(assetId);
    if (!a) throw new StudioCommandError('Asset not found.', 'not_found');
    const out = this.store.updateAsset(assetId, { favorite: Boolean(value) });
    this.emitAsset(out);
    return out;
  }

  resolveAssetPath(a: AssetRecord): string | null {
    const libDir = this.media.libraryDir();
    if (a.path && isPathInsideDir(a.path, libDir) && fs.existsSync(a.path)) {
      return a.path;
    }
    const rerooted = rerootLibraryAssetPath(a.path, libDir);
    if (rerooted && isPathInsideDir(rerooted, libDir) && fs.existsSync(rerooted)) {
      return rerooted;
    }
    return null;
  }

  resolveRefPath(storedPath: string): string | null {
    const refsDir = this.media.refsDir();
    if (
      storedPath &&
      path.isAbsolute(storedPath) &&
      isPathInsideDir(storedPath, refsDir) &&
      fs.existsSync(storedPath)
    ) {
      return storedPath;
    }
    const rerooted = rerootRefPath(storedPath, refsDir);
    if (rerooted && isPathInsideDir(rerooted, refsDir) && fs.existsSync(rerooted)) {
      return rerooted;
    }
    return null;
  }

  async trashAssets(assetIds: readonly string[]): Promise<{ trashed: number; failed: number }> {
    let trashed = 0;
    let failed = 0;
    const now = this.now();
    for (const id of assetIds) {
      const a = this.store.getAsset(id);
      if (!a || a.trashedAt) continue;
      try {
        const filePath = this.resolveAssetPath(a);
        if (filePath) {
          await this.d.trashItem(filePath);
        }
        const out = this.store.updateAsset(id, { trashedAt: now });
        this.emitAsset(out);
        trashed += 1;
      } catch (err) {
        failed += 1;
        this.d.log('warn', 'studio', 'failed to move asset to OS trash', {
          assetId: id,
          error: String((err as Error)?.message ?? err)
        });
      }
    }
    return { trashed, failed };
  }

  async rescanLibrary(): Promise<{ missing: number; restored: number; thumbs: number }> {
    let missing = 0;
    let restored = 0;
    let thumbs = 0;
    for (const a of this.store.allAssets()) {
      if (a.trashedAt) continue;
      const resolved = this.resolveAssetPath(a);
      if (!resolved) {
        if (!a.missing) {
          this.emitAsset(this.store.updateAsset(a.id, { missing: true }));
          missing += 1;
        }
        continue;
      }
      const pathChanged = resolved !== a.path;
      if (pathChanged) {
        this.emitAsset(this.store.updateAsset(a.id, { path: resolved, missing: false }));
        restored += 1;
      } else if (a.missing) {
        this.emitAsset(this.store.updateAsset(a.id, { missing: false }));
        restored += 1;
      }
      if (a.kind !== 'file' && !fs.existsSync(this.media.thumbPath(a.sha256))) {
        if (await this.media.regenerateThumb(resolved, a.mime, a.sha256).catch(() => null)) {
          thumbs += 1;
        }
      }
    }
    return { missing, restored, thumbs };
  }

  getAssetFilePath(assetId: string): string | null {
    const a = this.store.getAsset(assetId);
    if (!a || a.trashedAt) return null;
    return this.resolveAssetPath(a);
  }

  async getAssetThumbPath(assetId: string): Promise<string | null> {
    const a = this.store.getAsset(assetId);
    if (!a || a.trashedAt || a.kind === 'file') return null;
    const thumb = this.media.thumbPath(a.sha256);
    if (fs.existsSync(thumb)) return thumb;
    const filePath = this.resolveAssetPath(a);
    if (!filePath) return null;
    const generated = await this.media
      .regenerateThumb(filePath, a.mime, a.sha256)
      .catch(() => null);
    if (generated) return generated;
    if (a.kind === 'image' && fs.existsSync(filePath)) return filePath;
    return null;
  }

  openAssetFolder(assetId: string): boolean {
    const a = this.store.getAsset(assetId);
    const filePath = a && !a.trashedAt ? this.resolveAssetPath(a) : null;
    if (!filePath) {
      throw new StudioCommandError('Asset file is missing.', 'missing');
    }
    if (!this.d.showItemInFolder) return false;
    this.d.showItemInFolder(filePath);
    return true;
  }

  async openAssetFile(assetId: string): Promise<boolean> {
    const a = this.store.getAsset(assetId);
    if (!a || a.trashedAt) throw new StudioCommandError('Asset not found.', 'not_found');
    const filePath = this.resolveAssetPath(a);
    if (!filePath) {
      this.emitAsset(this.store.updateAsset(a.id, { missing: true }));
      throw new StudioCommandError('Asset file is missing.', 'missing');
    }
    const name = a.filename ?? path.basename(filePath);
    if (!canOpenFile(name)) {
      throw new StudioCommandError(
        'This file type cannot be opened directly for safety; reveal it in its folder instead.',
        'unsupported_file'
      );
    }
    if (!this.d.openPath) return false;
    const err = await this.d.openPath(filePath);
    if (err) throw new StudioCommandError(err, 'open_failed');
    return true;
  }

  getSnapshot(): StudioSnapshot {
    const studioFilter: OriginFilter = { excludeOrigins: ['group_chat', 'direct_chat'] };
    const jobsPage = this.queryJobs({ limit: 100, ...studioFilter });
    const assetsPage = this.store.queryAssets({ limit: 1 });
    return {
      jobs: jobsPage.items,
      batches: this.listBatches(),
      chains: this.listChains(),
      counts: {
        unfinished: this.store.countUnfinished(studioFilter),
        review: this.store.countJobs(['needs_review'], studioFilter),
        failedUnseen: this.store.countFailedUnseen(studioFilter),
        running: this.running.size,
        assets: assetsPage.total
      },
      diskState: this.diskState(),
      diskFreeBytes: this.diskFreeBytes,
      compat: this.compat,
      busyConversations: this.store.busyConversations(),
      rev: this.store.currentRev()
    };
  }
}
