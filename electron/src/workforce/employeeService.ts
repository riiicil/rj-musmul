// AI Employee lifecycle service: pull/verify profile sync, local blob storage,
// 30-snapshot retention, ZIP export/import, and 7-step verified account swap
// with retry and undo. Zero Electron imports.

import { sha256Hex, BlobError, type BlobStore } from './blobs';
import {
  APPLY_MODES,
  ARCHIVE_MANIFEST,
  ARCHIVE_MANIFEST_MAX,
  CARD_CHARS,
  CARD_FILES,
  SNAPSHOT_REASON,
  WorkforceCommandError,
  applyCounts,
  applySteps,
  archiveEntryName,
  archiveFileName,
  buildManifest,
  busyReason,
  checkArchive,
  diffFiles,
  employeeStatus,
  expectedAfterApply,
  hasNothingToLoad,
  listSkills,
  makeHandle,
  manifestJson,
  mergeSync,
  pickLooseAccount,
  planApply,
  planSync,
  resolveEmployeeRef,
  sameFiles,
  snapshotsToPrune,
  swapTrigger,
  undoScope,
  validateDescription,
  validateEmployeeName,
  validateHandle,
  type ApplyInput,
  type ApplyMode,
  type Employee,
  type EmployeeDetail,
  type EmployeeProgress,
  type EmployeeView,
  type FileRef,
  type FileView,
  type LocalEntry,
  type ProfileCard,
  type SkippedFile,
  type Snapshot,
  type SnapshotInfo,
  type Swap,
  type SwapPreview,
  type SwapReason,
  type WorkforceAccount
} from './employeeRules';
import type { EmployeeStore } from './employeeStore';
import { MuseFilesError, type ApplyResult, type MuseFiles } from './museFiles';
import {
  PROFILE_FILE_MAX,
  PROFILE_FILES_MAX,
  PROFILE_TOTAL_MAX,
  checkProfileOp,
  isDeletable,
  isRestorable,
  parentDirs,
  profileGroup
} from './profileScope';
import { ZipError, makeZip, readZip } from './zip';

// ------------------------------------------------------------------ pull & verify

export interface PullResult {
  entries: LocalEntry[];
  dirs: string[];
  keeps: string[];
  skipped: SkippedFile[];
  read: number;
}

export class PullError extends Error {
  constructor(
    message: string,
    readonly path: string | null = null
  ) {
    super(message);
    this.name = 'PullError';
  }
}

export async function pullProfile(
  files: MuseFiles,
  blobs: BlobStore,
  employeeId: string,
  known: readonly LocalEntry[],
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void
): Promise<PullResult> {
  const tree = await files.tree(signal);
  const have = known.filter((k) => blobs.has(employeeId, k.sha256));
  const plan = planSync(tree.files, have);
  if (!plan.ok) throw new PullError(plan.reason);
  const listed = new Map(plan.read.map((r) => [r.path, r]));
  const fresh: LocalEntry[] = [];
  let done = 0;
  onProgress?.(0, plan.read.length);
  await files.readEach(
    plan.read.map((r) => r.path),
    signal,
    (filePath, bytes) => {
      const put = blobs.put(employeeId, bytes);
      const r = listed.get(filePath)!;
      fresh.push({
        path: filePath,
        sha256: put.sha256,
        size: put.size,
        mtime: put.size === r.size ? r.mtime : null
      });
      onProgress?.(++done, plan.read.length);
    }
  );
  return {
    entries: mergeSync(plan.keep, fresh),
    dirs: tree.dirs,
    keeps: tree.keeps,
    skipped: [...plan.skipped, ...tree.skipped],
    read: plan.read.length
  };
}

export interface VerifyResult {
  entries: LocalEntry[];
  dirs: string[];
  keeps: string[];
  skipped: SkippedFile[];
}

export async function verifyLoaded(
  files: MuseFiles,
  blobs: BlobStore,
  employeeId: string,
  expected: readonly FileRef[],
  mode: ApplyMode,
  protect: ReadonlySet<string>,
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void
): Promise<VerifyResult> {
  const pulled = await pullProfile(files, blobs, employeeId, [], signal, onProgress);
  const got = new Map(pulled.entries.map((e) => [e.path, e]));
  for (const want of expected) {
    const g = got.get(want.path);
    if (!g) {
      throw new MuseFilesError('Read-back did not find written file.', 'mismatch', want.path);
    }
    if (g.sha256 !== want.sha256 || g.size !== want.size) {
      throw new MuseFilesError(
        'Read-back bytes did not match written content.',
        'mismatch',
        want.path
      );
    }
  }
  const wanted = new Set(expected.map((f) => f.path));
  for (const e of pulled.entries) {
    if (wanted.has(e.path) || protect.has(e.path) || !isRestorable(e.path)) continue;
    if (mode === 'clean' && isDeletable(e.path)) {
      throw new MuseFilesError(
        'Extra file remained on destination after clean swap.',
        'mismatch',
        e.path
      );
    }
  }
  return {
    entries: pulled.entries,
    dirs: pulled.dirs,
    keeps: pulled.keeps,
    skipped: pulled.skipped
  };
}

// ------------------------------------------------------------------ service types

export interface EmployeeHost {
  now(): number;
  accounts(): WorkforceAccount[];
  account(id: string): WorkforceAccount | null;
  files(accountId: string, opts?: { wake?: boolean }): MuseFiles;
  channelOpen(accountId: string): boolean;
  useChannel?(accountId: string): () => void;
  hold(accountId: string): { release(): void; signal: AbortSignal } | null;
  holdEmployee?(accountId: string, label?: string): { release(): void; signal: AbortSignal } | null;
  emit(type: string, payload: unknown): void;
  notify?(n: { kind: 'info'; title: string; body: string; route: string }): void;
  log(
    level: 'info' | 'warn' | 'error',
    scope: string,
    msg: string,
    data?: Record<string, unknown>
  ): void;
}

export interface EmployeeServiceOptions {
  afterTurnSyncMs?: number;
  periodicSyncMs?: number;
  destCacheMs?: number;
}

export interface EmployeeInput {
  name: unknown;
  handle?: unknown;
  description?: unknown;
  avatar?: unknown;
  swapMode?: unknown;
  autoSwap?: unknown;
}

export type EmployeeUpdate = Partial<EmployeeInput>;

export interface SyncResult {
  changed: boolean;
  changedFiles: number;
  read: number;
  files: number;
  snapshotId: string | null;
}

export interface ExportResult {
  fileName: string;
  bytes: Buffer;
  files: number;
  ageMs: number | null;
}

const NOT_FOUND = 'Employee not found.';
const NO_ACCOUNT = 'Employee has no assigned account.';
const DEST_BUSY = 'Destination account is busy; wait for it to become idle and retry.';
const INTERRUPTED = 'App closed while account swap was in progress.';
const NOTHING_TO_LOAD = 'Employee profile has no restorable files; use Merge mode instead.';

class StepError extends Error {
  constructor(
    message: string,
    readonly path: string | null = null
  ) {
    super(message);
  }
}

const ERROR_CODE: Record<MuseFilesError['code'], string> = {
  refused: 'invalid',
  not_found: 'not_found',
  conflict: 'conflict',
  mismatch: 'mismatch',
  limit: 'limit',
  channel: 'account',
  muse: 'muse',
  cancelled: 'cancelled'
};

function describe(e: unknown): { message: string; path: string | null; code: string } {
  if (e instanceof MuseFilesError) {
    return { message: e.message, path: e.path, code: ERROR_CODE[e.code] };
  }
  if (e instanceof StepError || e instanceof PullError) {
    return { message: e.message, path: e.path, code: 'invalid' };
  }
  if (e instanceof WorkforceCommandError) {
    return { message: e.message, path: null, code: e.code };
  }
  if (e instanceof BlobError || e instanceof ZipError) {
    return { message: e.message, path: null, code: 'invalid' };
  }
  return { message: 'Unexpected error while handling employee profile.', path: null, code: 'internal' };
}

function asCommand(e: unknown): WorkforceCommandError {
  if (e instanceof WorkforceCommandError) return e;
  const d = describe(e);
  return new WorkforceCommandError(d.message, d.code);
}

const decodeUtf8 = (b: Uint8Array): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return null;
  }
};

export class EmployeeService {
  private readonly afterTurnMs: number;
  private readonly periodicMs: number;
  private readonly destCacheMs: number;
  private readonly syncs = new Map<string, Promise<SyncResult>>();
  private readonly swapping = new Set<string>();
  private readonly destBusy = new Set<string>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly progress = new Map<string, EmployeeProgress>();
  private readonly afterTurn = new Map<string, number>();
  private readonly lastAttempt = new Map<string, number>();
  private readonly destCache = new Map<
    string,
    { employeeId: string; at: number; entries: LocalEntry[] }
  >();
  private readonly autoNoticed = new Set<string>();
  private readonly aborts = new Set<AbortController>();
  private stopped = false;
  private readonly syncListeners = new Set<(employeeId: string, r: SyncResult) => void>();
  private readonly swapListeners = new Set<(s: Swap) => void>();
  private readonly removedListeners = new Set<
    (employeeId: string, cancelledTasks: number[]) => void
  >();
  private readonly lostListeners = new Set<(employeeId: string, alias: string | null) => void>();

  constructor(
    private readonly store: EmployeeStore,
    private readonly blobs: BlobStore,
    private readonly host: EmployeeHost,
    opts: EmployeeServiceOptions = {}
  ) {
    this.afterTurnMs = opts.afterTurnSyncMs ?? 2_000;
    this.periodicMs = opts.periodicSyncMs ?? 10 * 60_000;
    this.destCacheMs = opts.destCacheMs ?? 10 * 60_000;
  }

  private now(): number {
    return this.host.now();
  }

  private must(id: string): Employee {
    const e = typeof id === 'string' ? this.store.getEmployee(id) : null;
    if (!e) throw new WorkforceCommandError(NOT_FOUND, 'not_found');
    return e;
  }

  private signal(): { signal: AbortSignal; done(): void; abort(): void } {
    const ac = new AbortController();
    if (this.stopped) ac.abort();
    this.aborts.add(ac);
    return {
      signal: ac.signal,
      done: () => {
        this.aborts.delete(ac);
      },
      abort: () => ac.abort()
    };
  }

  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    this.chains.set(id, tail);
    void tail.then(() => {
      if (this.chains.get(id) === tail) this.chains.delete(id);
    });
    return next;
  }

  private holdOp(
    accountId: string,
    label: string
  ): { release(): void; signal: AbortSignal } | null {
    if (!this.host.holdEmployee) return null;
    const held = this.host.holdEmployee(accountId, label);
    if (!held) throw new WorkforceCommandError(DEST_BUSY, 'busy');
    return held;
  }

  private working(id: string): boolean {
    return this.store.openTasks(id).some((t) => t.state === 'running');
  }

  private setProgress(id: string, p: EmployeeProgress | null): void {
    if (p) this.progress.set(id, p);
    else this.progress.delete(id);
    this.host.emit('employee.progress', { employeeId: id, progress: p });
  }

  private changed(id: string): void {
    const e = this.store.getEmployee(id);
    if (e) this.host.emit('employee', this.view(e));
  }

  private emitSwap(s: Swap): void {
    this.host.emit('employee.swap', s);
    if (s.state === 'done') {
      for (const fn of this.swapListeners) fn(s);
    }
  }

  onSynced(fn: (employeeId: string, r: SyncResult) => void): void {
    this.syncListeners.add(fn);
  }

  onSwapDone(fn: (s: Swap) => void): void {
    this.swapListeners.add(fn);
  }

  onAccountLost(fn: (employeeId: string, alias: string | null) => void): void {
    this.lostListeners.add(fn);
  }

  onRemoved(fn: (employeeId: string, cancelledTasks: number[]) => void): void {
    this.removedListeners.add(fn);
  }

  staffOf(accountId: string): { employeeId: string; busy: boolean } | null {
    const e = this.store.employeeOfAccount(accountId);
    return e ? { employeeId: e.id, busy: this.store.openTasks(e.id).length > 0 } : null;
  }

  touch(id: string): void {
    this.changed(id);
  }

  private prune(id: string): void {
    if (this.swapping.has(id)) return;
    try {
      this.store.deleteSnapshots(snapshotsToPrune(this.store.snapshotMetas(id), this.now()));
      this.blobs.collect(id, this.store.referencedHashes(id));
    } catch (e) {
      this.host.log('warn', 'employee', 'snapshot prune failed', {
        id,
        error: String((e as Error)?.message ?? e).slice(0, 200)
      });
    }
  }

  private bytesOf(employeeId: string, f: FileRef): Buffer {
    return this.blobs.get(employeeId, f.sha256);
  }

  // ------------------------------------------------------------------ reading

  view(
    e: Employee,
    accounts?: readonly WorkforceAccount[],
    attached?: ReadonlySet<string>
  ): EmployeeView {
    const acc = e.accountId
      ? accounts
        ? (accounts.find((a) => a.id === e.accountId) ?? null)
        : this.host.account(e.accountId)
      : null;
    const trouble = acc ? swapTrigger(acc) : null;
    const open = this.store.openTasks(e.id);
    const running = open.filter((t) => t.state === 'running');
    const current = running[0] ?? open[0] ?? null;
    const totals = this.store.fileTotals(e.id);
    const swapping = this.swapping.has(e.id);
    let suggestion: EmployeeView['suggestion'] = null;
    if (acc && trouble && !swapping) {
      const loose = pickLooseAccount(
        accounts ?? this.host.accounts(),
        attached ?? this.store.attachedAccountIds()
      );
      if (loose) {
        suggestion = { reason: trouble, accountId: loose.id, alias: loose.alias };
      }
    }
    return {
      ...e,
      status: employeeStatus({
        accountId: acc && !trouble ? e.accountId : null,
        swapping,
        syncing: this.syncs.has(e.id),
        working: running.length > 0
      }),
      accountAlias: acc?.alias ?? null,
      accountTrouble: trouble,
      progress: this.progress.get(e.id) ?? null,
      fileCount: totals.count,
      totalBytes: totals.bytes,
      currentTask: current ? { code: current.code, title: current.title, state: current.state } : null,
      openTasks: open.length,
      runningTasks: running.length,
      suggestion
    };
  }

  list(): EmployeeView[] {
    const accounts = this.host.accounts();
    const attached = this.store.attachedAccountIds();
    return this.store.listEmployees().map((e) => this.view(e, accounts, attached));
  }

  resolve(ref: unknown): Employee | null {
    return resolveEmployeeRef(ref, this.store.listEmployees());
  }

  get(id: string): EmployeeView {
    return this.view(this.must(id));
  }

  detail(id: string): EmployeeDetail {
    const employee = this.get(id);
    const files = this.files(id);
    const skills = this.skills(id);
    const snapshots = this.snapshots(id);
    const swaps = this.swaps(id);
    const cards: ProfileCard[] = CARD_FILES.map((filePath) => {
      const entry = this.store.getFile(id, filePath);
      if (!entry) {
        return { path: filePath, exists: false, text: '', truncated: false };
      }
      try {
        const text = decodeUtf8(this.bytesOf(id, entry));
        if (text === null) {
          return { path: filePath, exists: true, text: '', truncated: false };
        }
        const cps = [...text];
        if (cps.length > CARD_CHARS) {
          return {
            path: filePath,
            exists: true,
            text: cps.slice(0, CARD_CHARS).join(''),
            truncated: true
          };
        }
        return { path: filePath, exists: true, text, truncated: false };
      } catch {
        return { path: filePath, exists: true, text: '', truncated: false };
      }
    });
    return { employee, files, skills, snapshots, swaps, cards };
  }

  ownerOf(accountId: string): Employee | null {
    return this.store.employeeOfAccount(accountId);
  }

  isSwapping(employeeId: string): boolean {
    return this.swapping.has(employeeId);
  }

  files(id: string): FileView[] {
    this.must(id);
    return this.store.listFiles(id).map((f) => ({
      path: f.path,
      size: f.size,
      sha256: f.sha256,
      group: profileGroup(f.path) ?? 'memory',
      restorable: isRestorable(f.path)
    }));
  }

  readFile(id: string, filePath: string): { path: string; bytes: Buffer; sha256: string; size: number } {
    this.must(id);
    const f = typeof filePath === 'string' ? this.store.getFile(id, filePath) : null;
    if (!f) throw new WorkforceCommandError('File does not exist in employee profile.', 'not_found');
    try {
      return { path: f.path, bytes: this.bytesOf(id, f), sha256: f.sha256, size: f.size };
    } catch (e) {
      throw asCommand(e);
    }
  }

  readFileOptional(
    id: string,
    filePath: string
  ):
    | { exists: true; path: string; bytes: Buffer; sha256: string; size: number }
    | { exists: false; path: string; bytes: null; sha256: null; size: 0 } {
    this.must(id);
    const c = checkProfileOp('read', filePath);
    if (!c.ok) throw new WorkforceCommandError(c.reason, 'invalid');
    const f = this.store.getFile(id, c.path);
    if (!f) {
      return { exists: false, path: c.path, bytes: null, sha256: null, size: 0 };
    }
    try {
      return {
        exists: true,
        path: f.path,
        bytes: this.bytesOf(id, f),
        sha256: f.sha256,
        size: f.size
      };
    } catch (e) {
      throw asCommand(e);
    }
  }

  skills(id: string) {
    this.must(id);
    const files = new Map(this.store.listFiles(id).map((f) => [f.path, f]));
    return listSkills([...files.keys()], (p) => {
      const f = files.get(p);
      if (!f || !p.endsWith('/SKILL.md')) return null;
      try {
        return decodeUtf8(this.bytesOf(id, f));
      } catch {
        return null;
      }
    });
  }

  snapshots(id: string): SnapshotInfo[] {
    this.must(id);
    return this.store.listSnapshots(id, 'profile');
  }

  snapshot(id: string, snapshotId: string): Snapshot {
    this.must(id);
    const s = typeof snapshotId === 'string' ? this.store.getSnapshot(snapshotId) : null;
    if (!s || s.employeeId !== id) {
      throw new WorkforceCommandError('Snapshot not found.', 'not_found');
    }
    return s;
  }

  swaps(id: string): Swap[] {
    this.must(id);
    return this.store.listSwaps(id);
  }

  // ------------------------------------------------------------------ CRUD

  private checked(
    input: EmployeeUpdate,
    self: Employee | null
  ): {
    name?: string;
    handle?: string;
    description?: string;
    avatar?: number;
    swapMode?: ApplyMode;
    autoSwap?: boolean;
  } {
    const all = this.store.listEmployees();
    const out: ReturnType<EmployeeService['checked']> = {};
    if (input.name !== undefined || !self) {
      const n = validateEmployeeName(
        input.name,
        all.map((e) => e.name),
        self?.name
      );
      if (!n.ok) throw new WorkforceCommandError(n.reason, 'invalid');
      out.name = n.value;
    }
    const handles = all.map((e) => e.handle);
    if (input.handle !== undefined && input.handle !== null && input.handle !== '') {
      const h = validateHandle(input.handle, handles, self?.handle);
      if (!h.ok) throw new WorkforceCommandError(h.reason, 'invalid');
      out.handle = h.value;
    } else if (!self) {
      out.handle = makeHandle(out.name!, handles);
    }
    if (input.description !== undefined || !self) {
      const d = validateDescription(input.description);
      if (!d.ok) throw new WorkforceCommandError(d.reason, 'invalid');
      out.description = d.value;
    }
    if (input.avatar !== undefined) {
      if (
        typeof input.avatar !== 'number' ||
        !Number.isInteger(input.avatar) ||
        input.avatar < 0 ||
        input.avatar > 999
      ) {
        throw new WorkforceCommandError('Invalid avatar index.', 'invalid');
      }
      out.avatar = input.avatar;
    }
    if (input.swapMode !== undefined) {
      if (!APPLY_MODES.includes(input.swapMode as ApplyMode)) {
        throw new WorkforceCommandError('Invalid swap mode.', 'invalid');
      }
      out.swapMode = input.swapMode as ApplyMode;
    }
    if (input.autoSwap !== undefined) {
      if (typeof input.autoSwap !== 'boolean') {
        throw new WorkforceCommandError('Invalid autoSwap flag.', 'invalid');
      }
      out.autoSwap = input.autoSwap;
    }
    return out;
  }

  create(input: EmployeeInput): EmployeeView {
    const c = this.checked(input, null);
    const e = this.store.insertEmployee(
      {
        name: c.name!,
        handle: c.handle!,
        description: c.description,
        avatar: c.avatar,
        swapMode: c.swapMode,
        autoSwap: c.autoSwap
      },
      this.now()
    );
    this.changed(e.id);
    return this.view(e);
  }

  async createFromAccount(input: EmployeeInput & { accountId: string }): Promise<EmployeeView> {
    const c = this.checked(input, null);
    const acc = this.looseReady(input.accountId, null);
    if (this.destBusy.has(acc.id)) throw new WorkforceCommandError(DEST_BUSY, 'busy');
    const held = this.holdOp(acc.id, 'employee-adopt');
    this.destBusy.add(acc.id);
    const empId = this.store.newEmployeeId();
    const s = this.signal();
    const onGone = (): void => s.abort();
    if (held) {
      held.signal.addEventListener('abort', onGone, { once: true });
      if (held.signal.aborted) s.abort();
    }
    const release = this.host.useChannel?.(acc.id);
    try {
      const pulled = await pullProfile(this.host.files(acc.id), this.blobs, empId, [], s.signal);
      const now = this.now();
      this.store.tx(() => {
        if (!this.host.account(acc.id)) {
          throw new WorkforceCommandError('Account was deleted during adoption.', 'not_found');
        }
        if (s.signal.aborted) {
          throw new WorkforceCommandError('Cancelled.', 'cancelled');
        }
        this.store.insertEmployee(
          {
            id: empId,
            name: c.name!,
            handle: c.handle!,
            description: c.description,
            avatar: c.avatar,
            accountId: acc.id,
            swapMode: c.swapMode,
            autoSwap: c.autoSwap
          },
          now
        );
        this.store.replaceFiles(empId, pulled.entries);
        this.store.insertSnapshot(
          {
            employeeId: empId,
            reason: SNAPSHOT_REASON.adopted,
            accountId: acc.id,
            accountAlias: acc.alias,
            files: pulled.entries
          },
          now
        );
        this.store.updateEmployee(
          empId,
          { accountId: acc.id, syncedAt: now, skipped: pulled.skipped },
          now
        );
      });
    } catch (err) {
      this.blobs.removeEmployee(empId);
      throw asCommand(err);
    } finally {
      if (held) held.signal.removeEventListener('abort', onGone);
      release?.();
      held?.release();
      s.done();
      this.destBusy.delete(acc.id);
    }
    this.changed(empId);
    return this.get(empId);
  }

  update(id: string, input: EmployeeUpdate): EmployeeView {
    const e = this.must(id);
    const c = this.checked(input, e);
    const u = this.store.updateEmployee(id, c, this.now())!;
    this.changed(id);
    return this.view(u);
  }

  remove(id: string, confirmName: unknown): void {
    const e = this.must(id);
    if (typeof confirmName !== 'string' || confirmName !== e.name) {
      throw new WorkforceCommandError('Type the exact employee name to delete.', 'confirm');
    }
    const busy = busyReason({
      swapping: this.swapping.has(id),
      syncing: this.syncs.has(id),
      working: this.working(id)
    });
    if (busy) throw new WorkforceCommandError(busy, 'busy');
    const now = this.now();
    const cancelled: number[] = [];
    this.store.tx(() => {
      for (const t of this.store.openTasks(id)) {
        const turn = this.store.lastTurn(t.seq);
        if (turn && turn.state !== 'done') {
          this.store.updateTurn(t.seq, turn.no, { state: 'cancelled', endedAt: now });
        }
        this.store.updateTask(
          t.seq,
          { state: 'cancelled', endedAt: now, note: null, error: 'Employee was deleted.' },
          now
        );
        this.store.addEvent(t.seq, 'cancelled', { reason: 'Employee was deleted.' }, now);
        cancelled.push(t.seq);
      }
      this.store.deleteEmployee(id);
    });
    try {
      this.blobs.removeEmployee(id);
    } catch (err) {
      this.host.log('warn', 'employee', 'blob removal failed', {
        id,
        error: String((err as Error)?.message ?? err).slice(0, 200)
      });
    }
    this.progress.delete(id);
    this.afterTurn.delete(id);
    this.lastAttempt.delete(id);
    this.chains.delete(id);
    for (const [k, v] of this.destCache) {
      if (v.employeeId === id) this.destCache.delete(k);
    }
    this.host.emit('employee.deleted', { id });
    for (const fn of this.removedListeners) fn(id, cancelled);
  }

  async detach(id: string): Promise<EmployeeView> {
    const e = this.must(id);
    if (!e.accountId) throw new WorkforceCommandError(NO_ACCOUNT, 'no_account');
    const busy = busyReason({
      swapping: this.swapping.has(id),
      syncing: false,
      working: this.working(id)
    });
    if (busy) throw new WorkforceCommandError(busy, 'busy');
    let liveBackupFailed = false;
    let backupErrorMsg: string | null = null;
    try {
      await this.runSync(e, SNAPSHOT_REASON.detached, { snapshot: 'always' });
    } catch (err) {
      const cmdErr = asCommand(err);
      if (cmdErr.code === 'cancelled') throw cmdErr;
      liveBackupFailed = true;
      backupErrorMsg = cmdErr.message;
      const localFiles = this.store.listFiles(id);
      let coldSnapshotId: string | null = null;
      if (localFiles.length > 0) {
        const snapNow = this.now();
        const acc = this.host.account(e.accountId);
        coldSnapshotId = this.store.insertSnapshot(
          {
            employeeId: id,
            reason: SNAPSHOT_REASON.detached,
            accountId: e.accountId,
            accountAlias: acc?.alias ?? null,
            files: localFiles
          },
          snapNow
        ).id;
        this.prune(id);
      }
      this.host.log('warn', 'employee', 'final backup before detach failed', {
        id,
        error: cmdErr.message,
        coldSnapshotId,
        localFileCount: localFiles.length
      });
    }
    if (this.swapping.has(id)) {
      throw new WorkforceCommandError('Employee is currently swapping accounts.', 'busy');
    }
    const alias = this.host.account(e.accountId)?.alias ?? null;
    const now = this.now();
    const cur = this.store.getEmployee(id);
    const patch: { accountId: null; syncError?: string; syncErrorAt?: number } = {
      accountId: null
    };
    if (liveBackupFailed && !cur?.syncError && backupErrorMsg) {
      patch.syncError = backupErrorMsg;
      patch.syncErrorAt = now;
    }
    this.store.updateEmployee(id, patch, now);
    this.afterTurn.delete(id);
    this.changed(id);
    for (const fn of this.lostListeners) fn(id, alias);
    return this.get(id);
  }

  accountRemoved(accountId: string, alias: string | null = null): void {
    this.destCache.delete(accountId);
    const e = this.store.detachAccount(accountId, this.now());
    if (!e) return;
    this.store.updateEmployee(e.id, { syncError: null, syncErrorAt: null }, this.now());
    this.afterTurn.delete(e.id);
    this.changed(e.id);
    for (const fn of this.lostListeners) fn(e.id, alias);
  }

  // ------------------------------------------------------------------ sync

  sync(id: string): Promise<SyncResult> {
    return this.runSync(this.must(id), SNAPSHOT_REASON.sync);
  }

  turnEnded(employeeId: string): void {
    this.afterTurn.set(employeeId, this.now() + this.afterTurnMs);
  }

  private runSync(
    e: Employee,
    reason: string,
    opts: { wake?: boolean; snapshot?: 'auto' | 'always' | 'never'; inSwap?: boolean } = {}
  ): Promise<SyncResult> {
    if (!e.accountId) return Promise.reject(new WorkforceCommandError(NO_ACCOUNT, 'no_account'));
    if (this.swapping.has(e.id) && !opts.inSwap) {
      return Promise.reject(
        new WorkforceCommandError('Employee is currently swapping accounts.', 'busy')
      );
    }
    const running = this.syncs.get(e.id);
    if (running) return running;
    const run = () => this.doSync(e.id, reason, opts);
    const p = (opts.inSwap ? run() : this.serial(e.id, run)).finally(() => {
      this.syncs.delete(e.id);
      this.setProgress(e.id, null);
      this.changed(e.id);
    });
    this.syncs.set(e.id, p);
    this.changed(e.id);
    return p;
  }

  private async doSync(
    id: string,
    reason: string,
    opts: { wake?: boolean; snapshot?: 'auto' | 'always' | 'never'; inSwap?: boolean }
  ): Promise<SyncResult> {
    const e = this.must(id);
    if (!e.accountId) throw new WorkforceCommandError(NO_ACCOUNT, 'no_account');
    const acc = this.host.account(e.accountId);
    const held = opts.inSwap ? null : this.holdOp(e.accountId, 'employee-sync');
    this.lastAttempt.set(id, this.now());
    const s = this.signal();
    const onGone = (): void => s.abort();
    if (held) {
      held.signal.addEventListener('abort', onGone, { once: true });
      if (held.signal.aborted) s.abort();
    }
    const release = this.host.useChannel?.(e.accountId);
    try {
      const before = this.store.listFiles(id);
      const pulled = await pullProfile(
        this.host.files(e.accountId, { wake: opts.wake !== false }),
        this.blobs,
        id,
        before,
        s.signal,
        (done, total) => this.setProgress(id, { kind: 'sync', done, total })
      );
      const changed = !sameFiles(before, pulled.entries);
      const now = this.now();
      let snapshotId: string | null = null;
      this.store.tx(() => {
        this.store.replaceFiles(id, pulled.entries);
        const want = opts.snapshot ?? 'auto';
        if (
          want === 'always' ||
          (want === 'auto' && (changed || this.store.latestSnapshot(id) === null))
        ) {
          snapshotId = this.store.insertSnapshot(
            {
              employeeId: id,
              reason,
              accountId: e.accountId,
              accountAlias: acc?.alias ?? null,
              files: pulled.entries
            },
            now
          ).id;
        }
        this.store.updateEmployee(
          id,
          { syncedAt: now, syncError: null, syncErrorAt: null, skipped: pulled.skipped },
          now
        );
      });
      this.prune(id);
      const d = diffFiles(before, pulled.entries);
      const result: SyncResult = {
        changed,
        changedFiles: d.added.length + d.changed.length + d.removed.length,
        read: pulled.read,
        files: pulled.entries.length,
        snapshotId
      };
      for (const fn of this.syncListeners) fn(id, result);
      return result;
    } catch (err) {
      const d = describe(err);
      const skipped =
        opts.wake === false && err instanceof MuseFilesError && err.code === 'channel';
      if (!skipped && d.code !== 'cancelled' && this.store.getEmployee(id)) {
        this.store.updateEmployee(id, { syncError: d.message, syncErrorAt: this.now() }, this.now());
      }
      if (!skipped && d.code !== 'cancelled') {
        const m = err instanceof MuseFilesError ? err : null;
        this.host.log('warn', 'employee', 'backup failed', {
          id,
          code: d.code,
          path: d.path,
          reason: m?.reason ?? null,
          status: m?.status ?? null,
          detail: m?.detail ? m.detail.slice(0, 200) : null,
          error: d.code === 'internal' ? String((err as Error)?.stack ?? err).slice(0, 600) : d.message
        });
      }
      throw asCommand(err);
    } finally {
      if (held) held.signal.removeEventListener('abort', onGone);
      release?.();
      held?.release();
      s.done();
    }
  }

  // ------------------------------------------------------------------ editing & restore

  async writeFile(id: string, filePath: unknown, bytes: Uint8Array): Promise<FileView> {
    this.must(id);
    const c = checkProfileOp('write', filePath);
    if (!c.ok) throw new WorkforceCommandError(c.reason, 'invalid');
    if (!(bytes instanceof Uint8Array)) {
      throw new WorkforceCommandError('Invalid file content.', 'invalid');
    }
    if (bytes.length > PROFILE_FILE_MAX) {
      throw new WorkforceCommandError('File exceeds maximum profile file size.', 'limit');
    }
    if (this.swapping.has(id)) {
      throw new WorkforceCommandError('Employee is currently swapping accounts.', 'busy');
    }
    const had = this.store.getFile(id, c.path);
    const totals = this.store.fileTotals(id);
    if (!had && totals.count + 1 > PROFILE_FILES_MAX) {
      throw new WorkforceCommandError('Profile has reached the maximum file count.', 'limit');
    }
    if (totals.bytes - (had?.size ?? 0) + bytes.length > PROFILE_TOTAL_MAX) {
      throw new WorkforceCommandError('Profile exceeds maximum total size.', 'limit');
    }

    return this.serial(id, async () => {
      const cur = this.must(id);
      if (this.swapping.has(id)) {
        throw new WorkforceCommandError('Employee is currently swapping accounts.', 'busy');
      }
      if (cur.accountId) {
        const held = this.holdOp(cur.accountId, 'employee-write');
        const s = this.signal();
        const onGone = (): void => s.abort();
        if (held) {
          held.signal.addEventListener('abort', onGone, { once: true });
          if (held.signal.aborted) s.abort();
        }
        const release = this.host.useChannel?.(cur.accountId);
        try {
          const files = this.host.files(cur.accountId);
          const made: string[] = [];
          for (const d of parentDirs(c.path)) {
            if (await files.mkdir(d, s.signal)) made.push(d);
          }
          await files.write(c.path, bytes, s.signal);
          if (made.length) await files.sweep(made.reverse(), s.signal);
        } catch (err) {
          throw asCommand(err);
        } finally {
          if (held) held.signal.removeEventListener('abort', onGone);
          release?.();
          held?.release();
          s.done();
        }
      }
      const put = this.blobs.put(id, bytes);
      const now = this.now();
      this.store.tx(() => {
        this.store.putFile(id, { path: c.path, sha256: put.sha256, size: put.size, mtime: null });
        const acc = cur.accountId ? this.host.account(cur.accountId) : null;
        this.store.insertSnapshot(
          {
            employeeId: id,
            reason: SNAPSHOT_REASON.edit,
            accountId: cur.accountId,
            accountAlias: acc?.alias ?? null,
            files: this.store.listFiles(id)
          },
          now
        );
        this.store.updateEmployee(id, { syncedAt: now }, now);
      });
      this.prune(id);
      this.changed(id);
      return {
        path: c.path,
        size: put.size,
        sha256: put.sha256,
        group: profileGroup(c.path)!,
        restorable: true
      };
    });
  }

  async restore(id: string, snapshotId: string): Promise<EmployeeView> {
    const e = this.must(id);
    const snap = this.snapshot(id, snapshotId);
    if (snap.kind !== 'profile') {
      throw new WorkforceCommandError('Snapshot not found.', 'not_found');
    }
    const busy = busyReason({
      swapping: this.swapping.has(id),
      syncing: false,
      working: this.working(id)
    });
    if (busy) throw new WorkforceCommandError(busy, 'busy');
    if (e.accountId && hasNothingToLoad(snap.files)) {
      throw new WorkforceCommandError(
        'Snapshot has no restorable files to load onto the account.',
        'invalid'
      );
    }

    return this.serial(id, async () => {
      const cur = this.must(id);
      const again = busyReason({
        swapping: this.swapping.has(id),
        syncing: false,
        working: this.working(id)
      });
      if (again) throw new WorkforceCommandError(again, 'busy');
      const now = this.now();
      if (!cur.accountId) {
        const files = snap.files.map((f) => ({ ...f, mtime: null }));
        for (const f of files) {
          if (!this.blobs.has(id, f.sha256)) {
            throw new WorkforceCommandError('Missing file bytes in local employee snapshot.', 'invalid');
          }
        }
        this.store.tx(() => {
          this.store.insertSnapshot(
            {
              employeeId: id,
              reason: SNAPSHOT_REASON.beforeRestore,
              files: this.store.listFiles(id)
            },
            now
          );
          this.store.replaceFiles(id, files);
          this.store.insertSnapshot(
            { employeeId: id, reason: SNAPSHOT_REASON.restored, files },
            now + 1
          );
          this.store.updateEmployee(id, { syncedAt: now }, now);
        });
      } else {
        const acc = this.host.account(cur.accountId);
        const held = this.holdOp(cur.accountId, 'employee-restore');
        const s = this.signal();
        const onGone = (): void => s.abort();
        if (held) {
          held.signal.addEventListener('abort', onGone, { once: true });
          if (held.signal.aborted) s.abort();
        }
        const release = this.host.useChannel?.(cur.accountId);
        try {
          const files = this.host.files(cur.accountId);
          const current = await pullProfile(
            files,
            this.blobs,
            id,
            this.store.listFiles(id),
            s.signal,
            (done, total) => this.setProgress(id, { kind: 'sync', done, total })
          );
          const beforeAt = this.now();
          this.store.tx(() => {
            this.store.replaceFiles(id, current.entries);
            this.store.insertSnapshot(
              {
                employeeId: id,
                reason: SNAPSHOT_REASON.beforeRestore,
                accountId: cur.accountId,
                accountAlias: acc?.alias ?? null,
                files: current.entries
              },
              beforeAt
            );
            this.store.updateEmployee(
              id,
              { syncedAt: beforeAt, syncError: null, syncErrorAt: null, skipped: current.skipped },
              beforeAt
            );
          });
          const protect = current.skipped.map((x) => x.path);
          const input: ApplyInput = {
            source: snap.files,
            dest: current.entries,
            destDirs: current.dirs,
            protect,
            mode: 'clean'
          };
          const plan = planApply(input);
          if (!plan.ok) throw new StepError(plan.reason, plan.path ?? null);
          if (current.keeps.length) await files.sweep(current.keeps, s.signal);
          await files.apply(
            applySteps(plan),
            (f) => this.bytesOf(id, f),
            s.signal,
            (done, total) => this.setProgress(id, { kind: 'sync', done, total })
          );
          const verified = await verifyLoaded(
            files,
            this.blobs,
            id,
            expectedAfterApply(input),
            'clean',
            new Set(protect),
            s.signal
          );
          const at = this.now();
          this.store.tx(() => {
            this.store.replaceFiles(id, verified.entries);
            this.store.insertSnapshot(
              {
                employeeId: id,
                reason: SNAPSHOT_REASON.restored,
                accountId: cur.accountId,
                accountAlias: acc?.alias ?? null,
                files: verified.entries
              },
              at
            );
            this.store.updateEmployee(id, { syncedAt: at, skipped: verified.skipped }, at);
          });
        } catch (err) {
          throw asCommand(err);
        } finally {
          if (held) held.signal.removeEventListener('abort', onGone);
          release?.();
          held?.release();
          s.done();
          this.setProgress(id, null);
        }
      }
      this.prune(id);
      this.changed(id);
      return this.get(id);
    });
  }

  // ------------------------------------------------------------------ ZIP archive

  async exportZip(id: string, opts: { snapshotId?: string | null } = {}): Promise<ExportResult> {
    let e = this.must(id);
    let files: FileRef[];
    let ageMs: number | null = null;
    if (opts.snapshotId) {
      files = this.snapshot(id, opts.snapshotId).files;
    } else {
      if (e.accountId && !this.swapping.has(id)) {
        try {
          await this.runSync(e, SNAPSHOT_REASON.beforeExport);
        } catch (err) {
          if (asCommand(err).code === 'cancelled') throw asCommand(err);
          e = this.must(id);
          ageMs = e.syncedAt === null ? null : Math.max(0, this.now() - e.syncedAt);
        }
      }
      files = this.store.listFiles(id);
    }
    e = this.must(id);
    const at = this.now();
    const manifest = buildManifest(
      { name: e.name, handle: e.handle, description: e.description },
      files,
      at
    );
    try {
      const entries: Array<{ name: string; data: Uint8Array }> = [
        { name: ARCHIVE_MANIFEST, data: Buffer.from(manifestJson(manifest), 'utf8') }
      ];
      for (const f of manifest.files) {
        entries.push({ name: archiveEntryName(f.path), data: this.bytesOf(id, f) });
      }
      return {
        fileName: archiveFileName(e.handle, at),
        bytes: makeZip(entries, new Date(at)),
        files: manifest.files.length,
        ageMs
      };
    } catch (err) {
      throw asCommand(err);
    }
  }

  importZip(zip: Uint8Array, opts: { name?: unknown } = {}): EmployeeView {
    let entries;
    try {
      entries = readZip(zip, {
        maxEntries: PROFILE_FILES_MAX * 2 + 64,
        maxFileBytes: Math.max(PROFILE_FILE_MAX, ARCHIVE_MANIFEST_MAX),
        maxTotalBytes: PROFILE_TOTAL_MAX + ARCHIVE_MANIFEST_MAX
      });
    } catch (err) {
      throw asCommand(err);
    }
    const m = entries.find((x) => x.name === ARCHIVE_MANIFEST && !x.dir);
    const text = m ? (m.data.length > ARCHIVE_MANIFEST_MAX ? '' : (decodeUtf8(m.data) ?? '')) : null;
    const check = checkArchive(
      entries.map((x) => ({ name: x.name, size: x.data.length })),
      text
    );
    if (!check.ok) throw new WorkforceCommandError(check.reason, 'invalid');
    const data = new Map(entries.map((x) => [x.name, x.data]));
    for (const f of check.files) {
      if (sha256Hex(data.get(f.entry)!) !== f.sha256) {
        throw new WorkforceCommandError(`Archive hash mismatch for ${f.path}.`, 'invalid');
      }
    }

    const all = this.store.listEmployees();
    let name: string;
    if (opts.name !== undefined && opts.name !== null && opts.name !== '') {
      const n = validateEmployeeName(
        opts.name,
        all.map((x) => x.name)
      );
      if (!n.ok) throw new WorkforceCommandError(n.reason, 'invalid');
      name = n.value;
    } else {
      name = check.manifest.name;
      for (
        let i = 2;
        !validateEmployeeName(
          name,
          all.map((x) => x.name)
        ).ok;
        i++
      ) {
        const suffix = ` (${i})`;
        name = `${[...check.manifest.name].slice(0, 60 - suffix.length).join('')}${suffix}`;
        if (i > all.length + 2) {
          throw new WorkforceCommandError('An employee with that name already exists.', 'invalid');
        }
      }
    }

    const now = this.now();
    const e = this.store.insertEmployee(
      {
        name,
        handle: makeHandle(
          name,
          all.map((x) => x.handle)
        ),
        description: check.manifest.description
      },
      now
    );
    try {
      const files: LocalEntry[] = check.files.map((f) => {
        const put = this.blobs.put(e.id, data.get(f.entry)!);
        return { path: f.path, sha256: put.sha256, size: put.size, mtime: null };
      });
      this.store.tx(() => {
        this.store.replaceFiles(e.id, files);
        this.store.insertSnapshot(
          { employeeId: e.id, reason: SNAPSHOT_REASON.imported, files },
          now
        );
        this.store.updateEmployee(e.id, { syncedAt: now }, now);
      });
    } catch (err) {
      this.store.deleteEmployee(e.id);
      this.blobs.removeEmployee(e.id);
      throw asCommand(err);
    }
    this.changed(e.id);
    return this.get(e.id);
  }

  // ------------------------------------------------------------------ account swap

  private looseReady(accountId: unknown, forEmployee: Employee | null): WorkforceAccount {
    const acc = typeof accountId === 'string' ? this.host.account(accountId) : null;
    if (!acc) throw new WorkforceCommandError('Account not found.', 'not_found');
    if (forEmployee && forEmployee.accountId === acc.id) {
      throw new WorkforceCommandError('Employee is already attached to that account.', 'invalid');
    }
    const owner = this.store.employeeOfAccount(acc.id);
    if (owner && owner.id !== forEmployee?.id) {
      throw new WorkforceCommandError(
        `Account is already assigned to employee "${owner.name}".`,
        'conflict'
      );
    }
    if (acc.state === 'proxy_error') {
      throw new WorkforceCommandError(
        'Account route is blocked. Connect the VPN/proxy first.',
        'account'
      );
    }
    if (acc.state !== 'ready') {
      throw new WorkforceCommandError('Destination account is not ready.', 'account');
    }
    return acc;
  }

  private cachedDest(accountId: string, employeeId: string): LocalEntry[] {
    const c = this.destCache.get(accountId);
    if (!c || c.employeeId !== employeeId || this.now() - c.at > this.destCacheMs) return [];
    return c.entries;
  }

  async previewSwap(id: string, toAccountId: string, mode?: ApplyMode): Promise<SwapPreview> {
    const e = this.must(id);
    const m = mode ?? e.swapMode;
    if (!APPLY_MODES.includes(m)) throw new WorkforceCommandError('Invalid swap mode.', 'invalid');
    const to = this.looseReady(toAccountId, e);
    if (this.destBusy.has(to.id)) throw new WorkforceCommandError(DEST_BUSY, 'busy');
    const held = this.holdOp(to.id, 'swap-preview');
    this.destBusy.add(to.id);
    const s = this.signal();
    const onGone = (): void => s.abort();
    if (held) {
      held.signal.addEventListener('abort', onGone, { once: true });
      if (held.signal.aborted) s.abort();
    }
    const release = this.host.useChannel?.(to.id);
    try {
      const pulled = await pullProfile(
        this.host.files(to.id),
        this.blobs,
        id,
        this.cachedDest(to.id, id),
        s.signal
      );
      this.destCache.set(to.id, { employeeId: id, at: this.now(), entries: pulled.entries });
      const plan = planApply({
        source: this.store.listFiles(id),
        dest: pulled.entries,
        destDirs: pulled.dirs,
        protect: pulled.skipped.map((x) => x.path),
        mode: m
      });
      if (!plan.ok) throw new StepError(plan.reason, plan.path ?? null);
      const c = applyCounts(plan);
      return {
        toAccountId: to.id,
        toAlias: to.alias,
        mode: m,
        written: c.written,
        deleted: c.deleted,
        matched: c.matched,
        kept: c.kept,
        deletePaths: plan.deletes,
        skipped: pulled.skipped
      };
    } catch (err) {
      throw asCommand(err);
    } finally {
      if (held) held.signal.removeEventListener('abort', onGone);
      release?.();
      held?.release();
      s.done();
      this.destBusy.delete(to.id);
    }
  }

  async swap(
    id: string,
    toAccountId: string,
    opts: { mode?: ApplyMode; reason?: SwapReason } = {}
  ): Promise<Swap> {
    const e = this.must(id);
    const mode = opts.mode ?? e.swapMode;
    if (!APPLY_MODES.includes(mode)) throw new WorkforceCommandError('Invalid swap mode.', 'invalid');
    const to = this.looseReady(toAccountId, e);
    const busy = busyReason({
      swapping: this.swapping.has(id),
      syncing: this.syncs.has(id),
      working: this.working(id)
    });
    if (busy) throw new WorkforceCommandError(busy, 'busy');
    if (this.destBusy.has(to.id)) throw new WorkforceCommandError(DEST_BUSY, 'busy');
    if (!e.accountId && mode === 'clean' && hasNothingToLoad(this.store.listFiles(id))) {
      throw new WorkforceCommandError(NOTHING_TO_LOAD, 'invalid');
    }
    const held = this.host.hold(to.id);
    if (!held) throw new WorkforceCommandError(DEST_BUSY, 'busy');
    const from = e.accountId ? this.host.account(e.accountId) : null;
    const swap = this.store.insertSwap(
      {
        employeeId: id,
        fromAccountId: e.accountId,
        fromAlias: from?.alias ?? null,
        toAccountId: to.id,
        toAlias: to.alias,
        mode,
        reason: opts.reason ?? (e.accountId ? 'manual' : 'attach')
      },
      this.now()
    );
    return this.runSwap(swap, held, false);
  }

  async retrySwap(swapId: string): Promise<Swap> {
    const swap = this.failedSwap(swapId);
    const e = this.must(swap.employeeId);
    if (e.accountId !== swap.fromAccountId) {
      throw new WorkforceCommandError(
        'Employee is now on a different account; start a new swap.',
        'conflict'
      );
    }
    const to = this.looseReady(swap.toAccountId, e);
    const busy = busyReason({
      swapping: this.swapping.has(e.id),
      syncing: this.syncs.has(e.id),
      working: this.working(e.id)
    });
    if (busy) throw new WorkforceCommandError(busy, 'busy');
    if (this.destBusy.has(to.id)) throw new WorkforceCommandError(DEST_BUSY, 'busy');
    const held = this.host.hold(to.id);
    if (!held) throw new WorkforceCommandError(DEST_BUSY, 'busy');
    const again = this.store.updateSwap(swap.id, {
      state: 'running',
      error: null,
      errorPath: null,
      endedAt: null
    })!;
    return this.runSwap(again, held, true);
  }

  private failedSwap(swapId: string): Swap {
    const swap = typeof swapId === 'string' ? this.store.getSwap(swapId) : null;
    if (!swap) throw new WorkforceCommandError('Swap record not found.', 'not_found');
    if (swap.state !== 'failed') {
      throw new WorkforceCommandError('Only failed swaps can be retried or undone.', 'invalid');
    }
    return swap;
  }

  private async runSwap(
    started: Swap,
    held: { release(): void; signal: AbortSignal },
    retry: boolean
  ): Promise<Swap> {
    let swap = started;
    const id = swap.employeeId;
    const to = swap.toAccountId;
    this.swapping.add(id);
    this.destBusy.add(to);
    const s = this.signal();
    const onGone = (): void => s.abort();
    held.signal.addEventListener('abort', onGone);
    if (held.signal.aborted) s.abort();
    const release = this.host.useChannel?.(to);
    let step = swap.step;
    const at = (n: number): void => {
      step = n;
      swap = this.store.updateSwap(swap.id, { step: n })!;
      this.setProgress(id, { kind: 'swap', step: n, done: 0, total: 0 });
      this.emitSwap(swap);
    };
    const tick = (n: number) => (done: number, total: number): void => {
      this.setProgress(id, { kind: 'swap', step: n, done, total });
    };
    const done: ApplyResult = { written: 0, deleted: 0, leftKeeps: [] };
    let planned: { matched: number; kept: number } | null = null;
    this.changed(id);

    try {
      await this.chains.get(id);
      let e = this.must(id);

      // Step 1: back up source account (or keep latest local copy if source is unreachable).
      let source =
        retry && swap.sourceSnapshotId ? this.store.getSnapshot(swap.sourceSnapshotId) : null;
      if (!source) {
        at(1);
        let age: number | null = null;
        if (e.accountId) {
          try {
            await this.runSync(e, SNAPSHOT_REASON.beforeSwap, { inSwap: true, snapshot: 'never' });
          } catch (err) {
            if (asCommand(err).code === 'cancelled') throw err;
            e = this.must(id);
            if (e.syncedAt === null) {
              throw new StepError(
                'No local backup exists and the source account could not be read.'
              );
            }
            age = Math.max(0, this.now() - e.syncedAt);
          }
          this.setProgress(id, { kind: 'swap', step: 1, done: 0, total: 0 });
        }
        const old = e.accountId ? this.host.account(e.accountId) : null;
        source = this.store.insertSnapshot(
          {
            employeeId: id,
            reason: SNAPSHOT_REASON.beforeSwap,
            accountId: e.accountId,
            accountAlias: old?.alias ?? swap.fromAlias,
            files: this.store.listFiles(id),
            swapId: swap.id
          },
          this.now()
        );
        swap = this.store.updateSwap(swap.id, {
          sourceSnapshotId: source.id,
          sourceAgeMs: age
        })!;
      }

      // Step 2: back up destination account before writing a single byte.
      const files = this.host.files(to);
      let backup = swap.destSnapshotId ? this.store.getSnapshot(swap.destSnapshotId) : null;
      let current: PullResult;
      if (!backup) {
        at(2);
        current = await pullProfile(
          files,
          this.blobs,
          id,
          this.cachedDest(to, id),
          s.signal,
          tick(2)
        );
        backup = this.store.insertSnapshot(
          {
            employeeId: id,
            kind: 'account_backup',
            reason: SNAPSHOT_REASON.destBackup,
            accountId: to,
            accountAlias: swap.toAlias,
            files: current.entries,
            dirs: current.dirs,
            skipped: current.skipped,
            swapId: swap.id
          },
          this.now()
        );
        swap = this.store.updateSwap(swap.id, { destSnapshotId: backup.id })!;
      } else {
        at(3);
        current = await pullProfile(files, this.blobs, id, [], s.signal, tick(3));
      }
      this.destCache.delete(to);

      // Step 3: plan transfer.
      at(3);
      const protect = [...new Set([...backup.skipped, ...current.skipped].map((x) => x.path))];
      const input: ApplyInput = {
        source: source.files,
        dest: current.entries,
        destDirs: current.dirs,
        protect,
        mode: swap.mode
      };
      if (swap.mode === 'clean' && hasNothingToLoad(source.files)) {
        throw new StepError(NOTHING_TO_LOAD);
      }
      const plan = planApply(input);
      if (!plan.ok) throw new StepError(plan.reason, plan.path ?? null);

      // Step 4: apply steps (deletes last).
      at(4);
      const c = applyCounts(plan);
      planned = { matched: c.matched, kept: c.kept };
      if (current.keeps.length) await files.sweep(current.keeps, s.signal);
      await files.apply(
        applySteps(plan),
        (f) => this.bytesOf(id, f),
        s.signal,
        tick(4),
        done
      );

      // Step 5: read back and verify every expected file SHA-256.
      at(5);
      const verified = await verifyLoaded(
        files,
        this.blobs,
        id,
        expectedAfterApply(input),
        swap.mode,
        new Set(protect),
        s.signal,
        tick(5)
      );

      // Steps 6 & 7: attach employee and record completion atomically.
      at(6);
      const now = this.now();
      swap = this.store.tx(() => {
        this.store.updateEmployee(
          id,
          {
            accountId: to,
            syncedAt: now,
            syncError: null,
            syncErrorAt: null,
            skipped: verified.skipped
          },
          now
        );
        this.store.replaceFiles(id, verified.entries);
        this.store.insertSnapshot(
          {
            employeeId: id,
            reason: SNAPSHOT_REASON.afterSwap,
            accountId: to,
            accountAlias: swap.toAlias,
            files: verified.entries,
            swapId: swap.id
          },
          now
        );
        return this.store.updateSwap(swap.id, {
          state: 'done',
          step: 7,
          written: done.written,
          deleted: done.deleted,
          matched: c.matched,
          kept: c.kept,
          error: null,
          errorPath: null,
          endedAt: now
        })!;
      });
      this.lastAttempt.set(id, now);
    } catch (err) {
      const d = describe(err);
      if (d.code === 'internal') {
        this.host.log('error', 'employee', 'swap failed unexpectedly', {
          id,
          step,
          error: String((err as Error)?.stack ?? err).slice(0, 600)
        });
      }
      const reached = planned
        ? {
            written: done.written,
            deleted: done.deleted,
            matched: planned.matched,
            kept: planned.kept
          }
        : {};
      swap = this.store.updateSwap(swap.id, {
        state: 'failed',
        step,
        ...reached,
        error: held.signal.aborted
          ? 'Destination account was removed while swap was running.'
          : d.message,
        errorPath: d.path,
        endedAt: this.now()
      })!;
    } finally {
      held.signal.removeEventListener('abort', onGone);
      release?.();
      held.release();
      s.done();
      this.swapping.delete(id);
      this.destBusy.delete(to);
      this.setProgress(id, null);
      this.prune(id);
      this.emitSwap(swap);
      this.changed(id);
    }
    return swap;
  }

  async undoSwap(swapId: string): Promise<Swap> {
    let swap = this.failedSwap(swapId);
    const backup = swap.destSnapshotId ? this.store.getSnapshot(swap.destSnapshotId) : null;
    if (!backup) {
      throw new WorkforceCommandError(
        'Swap never wrote to the destination account; nothing to undo.',
        'invalid'
      );
    }
    const id = swap.employeeId;
    this.must(id);
    const acc = this.host.account(swap.toAccountId);
    if (!acc) throw new WorkforceCommandError('Account not found.', 'not_found');
    const owner = this.store.employeeOfAccount(acc.id);
    if (owner) {
      throw new WorkforceCommandError(
        `Account is currently assigned to employee "${owner.name}".`,
        'conflict'
      );
    }
    if (acc.state !== 'ready') {
      throw new WorkforceCommandError('Destination account is not ready.', 'account');
    }
    if (this.swapping.has(id)) {
      throw new WorkforceCommandError('Employee is currently swapping accounts.', 'busy');
    }
    if (this.destBusy.has(acc.id)) throw new WorkforceCommandError(DEST_BUSY, 'busy');
    const held = this.host.hold(acc.id);
    if (!held) throw new WorkforceCommandError(DEST_BUSY, 'busy');

    this.swapping.add(id);
    this.destBusy.add(acc.id);
    const s = this.signal();
    const onGone = (): void => s.abort();
    held.signal.addEventListener('abort', onGone);
    const release = this.host.useChannel?.(acc.id);
    try {
      const files = this.host.files(acc.id);
      const current = await pullProfile(files, this.blobs, id, [], s.signal);
      const source = swap.sourceSnapshotId ? this.store.getSnapshot(swap.sourceSnapshotId) : null;
      const { restore: ours, changed } = undoScope(
        source?.files ?? [],
        backup.files,
        current.entries,
        swap.mode,
        swap.errorPath
      );
      const foreign = current.entries.filter((f) => !ours.has(f.path)).map((f) => f.path);
      const protect = [
        ...new Set([...backup.skipped, ...current.skipped].map((x) => x.path).concat(foreign, changed))
      ];
      const input: ApplyInput = {
        source: backup.files.filter((f) => ours.has(f.path)),
        dest: current.entries.filter((f) => ours.has(f.path)),
        destDirs: current.dirs,
        protect,
        mode: 'clean'
      };
      const plan = planApply(input);
      if (!plan.ok) throw new StepError(plan.reason, plan.path ?? null);
      if (current.keeps.length) await files.sweep(current.keeps, s.signal);
      await files.apply(applySteps(plan), (f) => this.bytesOf(id, f), s.signal);
      await verifyLoaded(
        files,
        this.blobs,
        id,
        expectedAfterApply(input),
        'clean',
        new Set(protect),
        s.signal
      );
      swap = this.store.updateSwap(swap.id, { state: 'undone', undoneAt: this.now() })!;
      if (changed.length) {
        this.host.log('info', 'employee', 'undo preserved externally modified files', {
          id,
          swap: swap.id,
          paths: changed.slice(0, 20),
          count: changed.length
        });
        const name = this.store.getEmployee(id)?.name ?? '';
        this.host.notify?.({
          kind: 'info',
          title: 'Undo preserved modified files',
          body: `${name}: left ${changed.length} file(s) modified after swap untouched (first: ${changed[0]}).`,
          route: `/workforce/${id}`
        });
      }
    } catch (err) {
      throw asCommand(err);
    } finally {
      held.signal.removeEventListener('abort', onGone);
      release?.();
      held.release();
      s.done();
      this.swapping.delete(id);
      this.destBusy.delete(acc.id);
      this.prune(id);
      this.emitSwap(swap);
      this.changed(id);
    }
    return swap;
  }

  // ------------------------------------------------------------------ clockwork

  recover(): void {
    for (const sw of this.store.runningSwaps()) {
      this.emitSwap(
        this.store.updateSwap(sw.id, {
          state: 'failed',
          error: INTERRUPTED,
          endedAt: this.now()
        })!
      );
    }
    const validIds = new Set(this.store.listEmployees().map((e) => e.id));
    const swept = this.blobs.sweepOrphans(validIds);
    if (swept > 0) {
      this.host.log('info', 'employee', 'swept orphan blob directories', { count: swept });
    }
  }

  tick(): void {
    if (this.stopped) return;
    const now = this.now();
    const accounts = this.host.accounts();
    const byId = new Map(accounts.map((a) => [a.id, a]));
    for (const e of this.store.listEmployees()) {
      if (!e.accountId || this.swapping.has(e.id)) continue;
      const acc = byId.get(e.accountId);
      if (!acc) continue;
      const trouble = swapTrigger(acc);

      if (trouble && e.autoSwap && !this.working(e.id) && !this.syncs.has(e.id)) {
        const last = this.store.listSwaps(e.id, 1)[0];
        const stuck = last?.state === 'failed' && last.fromAccountId === e.accountId;
        if (!stuck) {
          const loose = pickLooseAccount(accounts, this.store.attachedAccountIds());
          const key = `${e.id}|${e.accountId}|${trouble}`;
          if (loose && !this.destBusy.has(loose.id)) {
            this.autoNoticed.delete(key);
            void this.swap(e.id, loose.id, { mode: e.swapMode, reason: trouble }).catch((err) => {
              this.host.log('warn', 'employee', 'automatic swap refused', {
                id: e.id,
                error: asCommand(err).message
              });
            });
            continue;
          }
          if (!loose && !this.autoNoticed.has(key)) {
            this.autoNoticed.add(key);
            this.host.notify?.({
              kind: 'info',
              title: 'Employee needs an account',
              body: `${e.name}: no unassigned ready account is available for automatic swap.`,
              route: `/workforce/${e.id}`
            });
            this.changed(e.id);
          }
        }
      }
      if (trouble || this.syncs.has(e.id)) continue;

      const due = this.afterTurn.get(e.id);
      if (due !== undefined && due <= now) {
        this.afterTurn.delete(e.id);
        void this.runSync(e, SNAPSHOT_REASON.sync).catch(() => undefined);
        continue;
      }
      const last = Math.max(e.syncedAt ?? 0, this.lastAttempt.get(e.id) ?? 0);
      if (now - last >= this.periodicMs && this.host.channelOpen(e.accountId)) {
        this.lastAttempt.set(e.id, now);
        void this.runSync(e, SNAPSHOT_REASON.sync, { wake: false }).catch(() => undefined);
      }
    }
  }

  async idle(): Promise<void> {
    for (;;) {
      const waits = [...this.syncs.values(), ...this.chains.values()];
      if (!waits.length && !this.swapping.size) return;
      await Promise.allSettled(waits);
      if (this.swapping.size) await new Promise((r) => setTimeout(r, 5));
    }
  }

  stop(): void {
    this.stopped = true;
    for (const a of this.aborts) a.abort();
  }
}
