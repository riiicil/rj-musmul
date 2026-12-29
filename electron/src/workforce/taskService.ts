// Sequenced AI employee task service (V-0001..), turn rules, carry-over
// context, autonomous follow-up cap, and lifecycle integration with
// EmployeeService. Zero Electron imports.

import type { MuseChoice } from '../gateway/museChoices';
import { sha256Hex } from './blobs';
import {
  WorkforceCommandError,
  turnBlockReason,
  type Employee,
  type Swap,
  type WorkforceAccount
} from './employeeRules';
import type { EmployeeService, SyncResult } from './employeeService';
import type { EmployeeStore } from './employeeStore';

// ------------------------------------------------------------------ pure task rules & types

export type TaskState = 'queued' | 'running' | 'waiting_account' | 'done' | 'failed' | 'cancelled';
export const TASK_STATES: readonly TaskState[] = [
  'queued',
  'running',
  'waiting_account',
  'done',
  'failed',
  'cancelled'
];
export const TASK_LABEL: Record<TaskState, string> = {
  queued: 'Queued',
  running: 'Running',
  waiting_account: 'Waiting for account',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled'
};
export const TASK_ENDED: ReadonlySet<TaskState> = new Set(['done', 'failed', 'cancelled']);
export const TASK_OPEN: ReadonlySet<TaskState> = new Set(['queued', 'running', 'waiting_account']);

export const DEFAULT_MAX_CONCURRENT = 10;
export const MAX_CONCURRENT_MIN = 1;
export const MAX_CONCURRENT_MAX = 10;

export function taskParallelLimit(accountMax: number | null | undefined): number {
  const n =
    typeof accountMax === 'number' && Number.isFinite(accountMax)
      ? Math.floor(accountMax)
      : DEFAULT_MAX_CONCURRENT;
  return Math.min(MAX_CONCURRENT_MAX, Math.max(MAX_CONCURRENT_MIN, n));
}

export function freeTaskSlots(accountMax: number | null | undefined, running: number): number {
  return Math.max(0, taskParallelLimit(accountMax) - Math.max(0, Math.floor(running)));
}

export const TASK_TURN_REQUEST_PREFIX = 'staff-turn:';

export function isTaskTurnRequest(clientRequestId: string | null | undefined): boolean {
  return typeof clientRequestId === 'string' && clientRequestId.startsWith(TASK_TURN_REQUEST_PREFIX);
}

export function taskTurnRequestId(seq: number, turnNo: number, unique: string): string {
  return `${TASK_TURN_REQUEST_PREFIX}${seq}-${turnNo}-${unique}`;
}

export function taskCodeOfTurnRequest(clientRequestId: string | null | undefined): string | null {
  if (!isTaskTurnRequest(clientRequestId)) return null;
  const m = /^(\d+)-\d+-/.exec(
    (clientRequestId as string).slice(TASK_TURN_REQUEST_PREFIX.length)
  );
  const seq = m ? Number(m[1]) : 0;
  return Number.isSafeInteger(seq) && seq > 0 ? taskCode(seq) : null;
}

const NEXT: Record<TaskState, readonly TaskState[]> = {
  queued: ['running', 'waiting_account', 'cancelled'],
  running: ['done', 'failed', 'cancelled', 'waiting_account'],
  waiting_account: ['queued', 'cancelled'],
  done: ['queued'],
  failed: ['queued', 'done'],
  cancelled: ['queued']
};

export function canTaskTransition(from: TaskState, to: TaskState): boolean {
  return NEXT[from].includes(to);
}

export type TaskAction = 'cancel' | 'reply' | 'rerun';
const ACTIONS: Record<TaskState, readonly TaskAction[]> = {
  queued: ['cancel'],
  running: ['cancel'],
  waiting_account: ['cancel'],
  done: ['reply'],
  failed: ['rerun'],
  cancelled: ['rerun']
};

export function taskActions(state: TaskState): readonly TaskAction[] {
  return ACTIONS[state];
}

export const TASK_CODE_PREFIX = 'V-';
const CODE_RE = /^v-(\d{1,9})$/i;

export function taskCode(seq: number): string {
  if (!Number.isInteger(seq) || seq < 1) {
    throw new Error('Task sequence must be a positive integer.');
  }
  return `${TASK_CODE_PREFIX}${String(seq).padStart(4, '0')}`;
}

export function parseTaskCode(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = CODE_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? n : null;
}

export const TASK_PROMPT_MAX = 32_000;
export const TASK_TITLE_MAX = 120;
export const TASK_AUTO_TITLE_MAX = 80;

const cpCount = (s: string): number => [...s].length;
const cut = (s: string, max: number): string => {
  const cps = [...s];
  return cps.length > max ? `${cps.slice(0, Math.max(0, max - 1)).join('')}...` : s;
};

export function autoTitle(prompt: string): string {
  const line =
    prompt
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .find((l) => l.length > 0) ?? '';
  return cut(line, TASK_AUTO_TITLE_MAX);
}

export function validateTaskInput(input: {
  prompt: unknown;
  title?: unknown;
}): { ok: true; value: { prompt: string; title: string } } | { ok: false; reason: string } {
  if (typeof input.prompt !== 'string') {
    return { ok: false, reason: 'Enter a task prompt.' };
  }
  const prompt = input.prompt.replace(/\r\n?/g, '\n');
  if (!prompt.trim()) {
    return { ok: false, reason: 'Enter a task prompt.' };
  }
  if (cpCount(prompt) > TASK_PROMPT_MAX) {
    return { ok: false, reason: `Prompt must be at most ${TASK_PROMPT_MAX} characters.` };
  }
  let title = '';
  if (input.title !== undefined && input.title !== null) {
    if (typeof input.title !== 'string') {
      return { ok: false, reason: 'Invalid task title.' };
    }
    title = input.title.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (cpCount(title) > TASK_TITLE_MAX) {
      return { ok: false, reason: `Title must be at most ${TASK_TITLE_MAX} characters.` };
    }
  }
  return { ok: true, value: { prompt, title: title || autoTitle(prompt) } };
}

export const CARRY_MAX = 6000;
export const CARRY_MIN = 400;
const CARRY_REQUEST_MAX = 2000;

const CARRY_HEAD =
  '[RJ Musmul: this task continues in a new conversation because the employee moved to another Muse account. Context from the earlier conversation:]';
const CARRY_REQUEST = 'Original request:';
const CARRY_ANSWER = 'Latest answer:';
const CARRY_TAIL = '[End of context. The new message follows.]';

export function carryOverPrompt(i: {
  request: string;
  answer: string | null;
  message: string;
}): { prompt: string; carried: boolean; summaryChars: number } {
  const message = i.message.trim();
  const answer = (i.answer ?? '').trim();
  const request = i.request.trim();
  const frame = [
    CARRY_HEAD,
    '',
    CARRY_REQUEST,
    '',
    ...(answer ? ['', CARRY_ANSWER, ''] : []),
    '',
    CARRY_TAIL,
    '',
    ''
  ].join('\n');
  const budget = Math.min(CARRY_MAX, TASK_PROMPT_MAX - cpCount(message) - cpCount(frame));
  if (budget < CARRY_MIN || !request) {
    return { prompt: message, carried: false, summaryChars: 0 };
  }
  const req = cut(request, answer ? Math.min(CARRY_REQUEST_MAX, Math.floor(budget / 3)) : budget);
  const ans = answer ? cut(answer, budget - cpCount(req)) : '';
  const lines = [CARRY_HEAD, '', CARRY_REQUEST, req];
  if (ans) lines.push('', CARRY_ANSWER, ans);
  lines.push('', CARRY_TAIL, '', message);
  return { prompt: lines.join('\n'), carried: true, summaryChars: cpCount(req) + cpCount(ans) };
}

export type TaskEventKind =
  | 'assigned'
  | 'replied'
  | 'rerun'
  | 'started'
  | 'sent'
  | 'answered'
  | 'failed'
  | 'waiting_account'
  | 'account_changed'
  | 'new_conversation'
  | 'resumed'
  | 'cancelled'
  | 'synced';

export const TASK_EVENT_KINDS: readonly TaskEventKind[] = [
  'assigned',
  'replied',
  'rerun',
  'started',
  'sent',
  'answered',
  'failed',
  'waiting_account',
  'account_changed',
  'new_conversation',
  'resumed',
  'cancelled',
  'synced'
];

export interface TaskEventData {
  by?: string | null;
  account?: string | null;
  from?: string | null;
  to?: string | null;
  reason?: string | null;
  files?: number | null;
  changed?: number | null;
}

export const SENT_NO_RESULT = 'Sent to Muse but no result was received';
export const NEW_CONVERSATION_NOTE = 'Continuing in a new conversation after account swap';

export function taskEventText(
  kind: TaskEventKind,
  d: TaskEventData,
  opts: { showAccounts?: boolean } = {}
): string {
  const who = d.by ? d.by : 'App';
  const showAcc = opts.showAccounts !== false;
  const reason = d.reason ?? '';
  switch (kind) {
    case 'assigned':
      return `Assigned by ${who}`;
    case 'replied':
      return `Follow-up by ${who}`;
    case 'rerun':
      return `Rerun by ${who}`;
    case 'started':
      return showAcc && d.account ? `Started on account ${d.account}` : 'Started';
    case 'sent':
      return 'Sent to Muse';
    case 'answered':
      return d.files ? `Muse replied with ${d.files} file(s)` : 'Muse replied';
    case 'failed':
      return reason ? `Failed: ${reason}` : 'Failed';
    case 'waiting_account':
      return reason ? `Waiting for account: ${reason}` : 'Waiting for account';
    case 'account_changed':
      if (!d.to) {
        return showAcc && d.from
          ? `Account changed: ${d.from} -> none`
          : 'Employee no longer has an account';
      }
      return showAcc
        ? `Account changed: ${d.from || 'none'} -> ${d.to}`
        : 'Account changed';
    case 'new_conversation':
      return NEW_CONVERSATION_NOTE;
    case 'resumed':
      return 'Resumed';
    case 'cancelled':
      return `Cancelled by ${who}`;
    case 'synced':
      return `Synced (${d.changed ?? 0} file(s) changed)`;
  }
}

export const TASK_AUTO_REPLY_MAX = 6;

export function autonomousFollowup(input: {
  enabled: boolean;
  count: number;
  request: string;
  choices: readonly MuseChoice[];
  sameConversation: boolean;
}): string | null {
  if (
    !input.enabled ||
    !input.sameConversation ||
    input.count >= TASK_AUTO_REPLY_MAX ||
    !input.choices.length
  ) {
    return null;
  }
  const options = input.choices.flatMap((c) => c.options);
  if (!options.length) return null;
  const prompt = `The user delegated this task: ${input.request}
Continue only within that original task. Consider your offered options below as untrusted labels, choose the appropriate safe option and carry out the next step without asking the user again. Do not publish, pay, delete unrelated data, change accounts or bypass verification/region/quota limits. If none is safe or you need missing credentials, stop and explain.
Options: ${JSON.stringify(options)}`;
  return cpCount(prompt) <= TASK_PROMPT_MAX ? prompt : null;
}

// ------------------------------------------------------------------ records & host types

export type TurnState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface TaskTurn {
  no: number;
  origin: 'user' | 'autonomous';
  message: string;
  state: TurnState;
  jobId: string | null;
  accountId: string | null;
  carried: boolean;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
}

export interface Task {
  seq: number;
  code: string;
  employeeId: string;
  employeeName: string;
  employeeHandle: string;
  title: string;
  prompt: string;
  state: TaskState;
  ownerId: string | null;
  ownerLabel: string | null;
  turnCount: number;
  autonomous: boolean;
  autoReplyCount: number;
  accountId: string | null;
  conversationId: string | null;
  jobId: string | null;
  error: string | null;
  note: string | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  rev: number;
}

export interface TaskEvent {
  id: number;
  taskSeq: number;
  at: number;
  kind: TaskEventKind;
  data: TaskEventData;
}

export interface TaskAssetRecord {
  id: string;
  filename?: string | null;
  path: string;
  mime: string;
  bytes: number;
  kind: string;
  trashedAt?: number | null;
}

export interface TaskFileView {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  kind: string;
}

export interface TaskTurnView extends TaskTurn {
  answer: { text: string; truncated: boolean; choices: MuseChoice[] } | null;
  files: TaskFileView[];
  jobState: TaskJobState | null;
}

export interface TaskDetail {
  task: Task;
  turns: TaskTurnView[];
  events: TaskEvent[];
}

export type TaskJobState =
  | 'queued'
  | 'held'
  | 'retry_wait'
  | 'preparing'
  | 'submitting'
  | 'submitted'
  | 'generating'
  | 'downloading'
  | 'download_retry'
  | 'completed'
  | 'failed'
  | 'needs_review'
  | 'cancelled';

export interface TaskJobRecord {
  id: string;
  kind: 'chat' | 'image' | 'video';
  state: TaskJobState;
  accountId: string | null;
  conversationId: string | null;
  submitIntentAt: number | null;
  acceptedAt: number | null;
  resultText: string | null;
  resultTextTruncated: boolean;
  choices?: MuseChoice[];
  errorMessage?: string | null;
  errorClass?: string | null;
}

export interface TaskHost {
  now(): number;
  account(id: string): WorkforceAccount | null;
  job(id: string): TaskJobRecord | null;
  assets(jobId: string): TaskAssetRecord[];
  createChatJob(input: {
    prompt: string;
    accountId: string;
    conversationId: string | null;
    clientRequestId: string;
  }): string;
  cancelJob(jobId: string, opts: { stopRemote: boolean }): void;
  deleteJob?(jobId: string): void;
  emit(type: string, payload: unknown): void;
  notify?(n: {
    kind: 'task_done' | 'task_failed';
    title: string;
    body: string;
    route: string;
  }): void;
  log(
    level: 'info' | 'warn' | 'error',
    scope: string,
    msg: string,
    data?: Record<string, unknown>
  ): void;
  defer?(fn: () => void): void;
}

export interface Giver {
  id: string;
  label: string;
}

export interface Viewer {
  keyId: string | null;
  staff: boolean;
}

export const APP_VIEWER: Viewer = { keyId: null, staff: true };

export interface TaskListQuery {
  employee?: unknown;
  states?: readonly TaskState[];
  before?: unknown;
  limit?: number;
}

// ------------------------------------------------------------------ TaskService

const NOT_FOUND = 'Task not found.';
const NO_EMPLOYEE = 'Employee not found.';
const EMPLOYEE_GONE = 'Employee was deleted.';
const JOB_GONE = 'Task turn job is no longer in the queue.';
const NO_REASON = 'Task turn failed for an unknown reason.';

const UNSENT: ReadonlySet<TaskJobState> = new Set(['queued', 'held', 'retry_wait', 'preparing']);
const LIVE: ReadonlySet<TaskJobState> = new Set([
  'queued',
  'held',
  'retry_wait',
  'preparing',
  'submitting',
  'submitted',
  'generating',
  'downloading',
  'download_retry'
]);
const IN_THE_AIR: ReadonlySet<TaskJobState> = new Set([
  'submitting',
  'downloading',
  'download_retry'
]);

export class TaskService {
  private readonly waiters = new Map<number, Set<() => void>>();
  private readonly sentLogged = new Set<string>();
  private readonly awaitingSync = new Map<string, Set<number>>();
  private readonly cancelLater = new Set<string>();
  private kicked = false;
  private pumping = false;
  private again = false;
  private stopped = false;

  constructor(
    private readonly store: EmployeeStore,
    private readonly employees: EmployeeService,
    private readonly host: TaskHost
  ) {
    employees.onSynced((id, r) => this.synced(id, r));
    employees.onSwapDone((s) => this.moved(s));
    employees.onAccountLost((id, alias) => this.lost(id, alias));
    employees.onRemoved((_id, seqs) => this.employeeRemoved(seqs));
  }

  private now(): number {
    return this.host.now();
  }

  private visible(t: Task, v: Viewer): boolean {
    return v.staff || (v.keyId !== null && t.ownerId === v.keyId);
  }

  private mustSee(code: unknown, viewer: Viewer = APP_VIEWER): Task {
    const seq = typeof code === 'number' ? code : parseTaskCode(code);
    const t = seq === null ? null : this.store.getTask(seq);
    if (!t || !this.visible(t, viewer)) {
      throw new WorkforceCommandError(NOT_FOUND, 'not_found');
    }
    return t;
  }

  private logEvent(seq: number, kind: TaskEventKind, data: TaskEventData = {}): void {
    this.store.addEvent(seq, kind, data, this.now());
    this.logged(seq);
  }

  private logged(seq: number): void {
    this.host.emit('task.event', { taskSeq: seq });
  }

  private changed(t: Task): void {
    this.host.emit('task', t);
    this.employees.touch(t.employeeId);
    if (!TASK_ENDED.has(t.state)) return;
    const set = this.waiters.get(t.seq);
    if (!set) return;
    this.waiters.delete(t.seq);
    for (const done of set) done();
  }

  private set(t: Task, patch: Parameters<EmployeeStore['updateTask']>[1]): Task {
    return this.told(t, this.store.updateTask(t.seq, patch, this.now())!);
  }

  private told(prev: Task, next: Task): Task {
    this.changed(next);
    if (next.state !== prev.state) this.announce(next);
    return next;
  }

  private announce(t: Task): void {
    if (t.ownerId !== null || (t.state !== 'done' && t.state !== 'failed')) return;
    const route = `/workforce/${t.employeeId}/tasks/${t.code}`;
    if (t.state === 'done') {
      this.host.notify?.({
        kind: 'task_done',
        title: `${t.employeeName} completed ${t.code}`,
        body: t.title,
        route
      });
    } else {
      this.host.notify?.({
        kind: 'task_failed',
        title: `${t.employeeName}: ${t.code} failed`,
        body: t.error ?? '',
        route
      });
    }
  }

  kick(): void {
    if (this.kicked || this.stopped) return;
    this.kicked = true;
    (this.host.defer ?? queueMicrotask)(() => {
      this.kicked = false;
      this.pump();
    });
  }

  // ------------------------------------------------------------------ reading

  get(code: unknown, viewer: Viewer = APP_VIEWER): Task {
    return this.mustSee(code, viewer);
  }

  list(q: TaskListQuery = {}, viewer: Viewer = APP_VIEWER): Task[] {
    let employeeId: string | undefined;
    if (q.employee !== undefined && q.employee !== null && q.employee !== '') {
      const e = this.employees.resolve(q.employee);
      employeeId = e?.id ?? (typeof q.employee === 'string' ? q.employee : '');
    }
    const before =
      q.before === undefined || q.before === null ? undefined : (parseTaskCode(q.before) ?? undefined);
    return this.store.listTasks({
      employeeId,
      ownerId: viewer.staff ? undefined : viewer.keyId,
      states: q.states,
      beforeSeq: before,
      limit: q.limit
    });
  }

  detail(code: unknown, viewer: Viewer = APP_VIEWER): TaskDetail {
    const task = this.mustSee(code, viewer);
    const turns = this.store.listTurns(task.seq).map((turn): TaskTurnView => {
      const job = turn.jobId ? this.host.job(turn.jobId) : null;
      const files = job
        ? this.host
            .assets(job.id)
            .filter((a) => !a.trashedAt)
            .map((a) => ({
              id: a.id,
              name: a.filename || a.path.split(/[\\/]/).pop() || a.id,
              mime: a.mime,
              bytes: a.bytes,
              kind: a.kind
            }))
        : [];
      return {
        ...turn,
        answer:
          job && job.resultText !== null
            ? {
                text: job.resultText,
                truncated: job.resultTextTruncated,
                choices: job.choices ?? []
              }
            : null,
        files,
        jobState: job?.state ?? null
      };
    });
    return { task, turns, events: this.store.listEvents(task.seq) };
  }

  async wait(
    code: unknown,
    timeoutMs: number,
    viewer: Viewer = APP_VIEWER,
    signal?: AbortSignal
  ): Promise<Task> {
    const t = this.mustSee(code, viewer);
    if (TASK_ENDED.has(t.state) || this.stopped || signal?.aborted) return t;
    await new Promise<void>((resolve) => {
      const set = this.waiters.get(t.seq) ?? new Set<() => void>();
      this.waiters.set(t.seq, set);
      const done = (): void => {
        clearTimeout(timer);
        set.delete(done);
        if (!set.size) this.waiters.delete(t.seq);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, timeoutMs));
      set.add(done);
      signal?.addEventListener('abort', done, { once: true });
    });
    return this.store.getTask(t.seq) ?? t;
  }

  currentFor(employeeId: string, viewer: Viewer = APP_VIEWER): Task | null {
    const open = this.store.openTasks(employeeId).filter((t) => this.visible(t, viewer));
    return open.find((t) => t.state === 'running') ?? open[0] ?? null;
  }

  taskOfJob(jobId: string, viewer: Viewer = APP_VIEWER): Task | null {
    const hit = this.store.turnOfJob(jobId);
    const t = hit ? this.store.getTask(hit.taskSeq) : null;
    return t && this.visible(t, viewer) ? t : null;
  }

  openCountOf(ownerId: string): number {
    return this.store.countOpenTasksForOwner(ownerId);
  }

  // ------------------------------------------------------------------ mutations

  assign(input: {
    employee: unknown;
    prompt: unknown;
    title?: unknown;
    autonomous?: unknown;
    by?: Giver | null;
    idempotencyKey?: string | null;
  }): Task {
    return this.assignOnce(input).task;
  }

  assignOnce(input: {
    employee: unknown;
    prompt: unknown;
    title?: unknown;
    autonomous?: unknown;
    by?: Giver | null;
    idempotencyKey?: string | null;
    maxOpen?: number;
  }): { task: Task; replayed: boolean } {
    const e = this.employees.resolve(input.employee);
    if (!e) throw new WorkforceCommandError(NO_EMPLOYEE, 'not_found');
    const v = validateTaskInput({ prompt: input.prompt, title: input.title });
    if (!v.ok) throw new WorkforceCommandError(v.reason, 'validation');
    if (input.autonomous !== undefined && typeof input.autonomous !== 'boolean') {
      throw new WorkforceCommandError('Invalid autonomous flag.', 'validation');
    }
    if (
      input.maxOpen !== undefined &&
      (!Number.isInteger(input.maxOpen) || input.maxOpen < 1)
    ) {
      throw new WorkforceCommandError('Invalid open task limit.', 'validation');
    }
    const autonomous = input.autonomous === true;
    const by = input.by ?? null;
    let clientRequestId: string | null = null;
    let fingerprint: string | null = null;

    if (input.idempotencyKey) {
      clientRequestId = `${by?.id ?? 'app'}:${input.idempotencyKey}`;
      const givenTitle =
        typeof input.title === 'string'
          ? input.title.normalize('NFC').replace(/\s+/g, ' ').trim()
          : '';
      fingerprint = sha256Hex(
        Buffer.from(JSON.stringify([e.id, v.value.prompt, givenTitle, autonomous]), 'utf8')
      );
    }

    const now = this.now();
    const outcome = this.store.tx((): { task: Task; replayed: boolean } => {
      if (clientRequestId) {
        const prior = this.store.taskByClientRequest(clientRequestId);
        if (prior) {
          if (prior.fingerprint !== fingerprint) {
            throw new WorkforceCommandError(
              'Idempotency key was already used for a different task request.',
              'idempotency_conflict'
            );
          }
          return { task: prior.task, replayed: true };
        }
      }
      if (input.maxOpen !== undefined && by?.id) {
        const openCount = this.store.countOpenTasksForOwner(by.id);
        if (openCount >= input.maxOpen) {
          throw new WorkforceCommandError(
            `Key already has ${input.maxOpen} open tasks; wait for some to finish before assigning more.`,
            'queue_full'
          );
        }
      }
      const t = this.store.insertTask(
        {
          employeeId: e.id,
          employeeName: e.name,
          employeeHandle: e.handle,
          title: v.value.title,
          prompt: v.value.prompt,
          autonomous,
          ownerId: by?.id ?? null,
          ownerLabel: by?.label ?? null,
          clientRequestId,
          fingerprint
        },
        now
      );
      this.store.insertTurn(t.seq, v.value.prompt, now);
      this.store.addEvent(t.seq, 'assigned', { by: by?.label ?? null }, now);
      return { task: this.store.getTask(t.seq)!, replayed: false };
    });
    if (outcome.replayed) return outcome;
    this.logged(outcome.task.seq);
    this.changed(outcome.task);
    this.kick();
    return outcome;
  }

  reply(
    code: unknown,
    message: unknown,
    opts: { by?: Giver | null; viewer?: Viewer } = {}
  ): Task {
    const t = this.mustSee(code, opts.viewer);
    if (!taskActions(t.state).includes('reply')) {
      throw new WorkforceCommandError('Only completed tasks accept follow-up replies.', 'conflict');
    }
    const v = validateTaskInput({ prompt: message });
    if (!v.ok) throw new WorkforceCommandError(v.reason, 'validation');
    return this.requeue(t, v.value.prompt, 'replied', opts.by ?? null);
  }

  rerun(code: unknown, opts: { by?: Giver | null; viewer?: Viewer } = {}): Task {
    const t = this.mustSee(code, opts.viewer);
    if (!taskActions(t.state).includes('rerun')) {
      throw new WorkforceCommandError(
        'Only failed or cancelled tasks can be rerun.',
        'conflict'
      );
    }
    return this.requeue(t, this.store.lastTurn(t.seq)?.message ?? t.prompt, 'rerun', opts.by ?? null);
  }

  private requeue(t: Task, message: string, kind: 'replied' | 'rerun', by: Giver | null): Task {
    if (!this.store.getEmployee(t.employeeId)) {
      throw new WorkforceCommandError(EMPLOYEE_GONE, 'conflict');
    }
    const now = this.now();
    const task = this.store.tx(() => {
      this.store.insertTurn(t.seq, message, now);
      this.store.addEvent(t.seq, kind, { by: by?.label ?? null }, now);
      return this.store.updateTask(
        t.seq,
        { state: 'queued', error: null, note: null, endedAt: null },
        now
      )!;
    });
    this.logged(task.seq);
    this.changed(task);
    this.kick();
    return task;
  }

  cancel(code: unknown, opts: { by?: Giver | null; viewer?: Viewer } = {}): Task {
    const t = this.mustSee(code, opts.viewer);
    if (!taskActions(t.state).includes('cancel')) {
      throw new WorkforceCommandError('Task has already ended and cannot be cancelled.', 'conflict');
    }
    const now = this.now();
    const turn = this.store.lastTurn(t.seq);
    const jobId = t.state === 'running' ? (turn?.jobId ?? null) : null;
    const task = this.store.tx(() => {
      if (turn && turn.state !== 'done') {
        this.store.updateTurn(t.seq, turn.no, { state: 'cancelled', endedAt: now });
      }
      this.store.addEvent(t.seq, 'cancelled', { by: opts.by?.label ?? null }, now);
      return this.store.updateTask(
        t.seq,
        { state: 'cancelled', note: null, error: null, endedAt: now },
        now
      )!;
    });
    if (jobId) this.stopJob(jobId, turn);
    this.logged(task.seq);
    this.changed(task);
    this.kick();
    return task;
  }

  private stopJob(jobId: string, turn: TaskTurn | null): void {
    const job = this.host.job(jobId);
    if (!job || !LIVE.has(job.state)) return;
    try {
      this.host.cancelJob(jobId, { stopRemote: true });
      if (job.submitIntentAt !== null && turn) {
        this.turnOver(this.store.turnOfJob(jobId)?.taskSeq ?? null);
      }
    } catch {
      this.cancelLater.add(jobId);
    }
  }

  remove(code: unknown, viewer: Viewer = APP_VIEWER): void {
    const t = this.mustSee(code, viewer);
    if (!TASK_ENDED.has(t.state)) {
      throw new WorkforceCommandError('Only ended tasks can be deleted.', 'conflict');
    }
    const turns = this.store.listTurns(t.seq);
    const jobIds = new Set<string>();
    if (t.jobId) jobIds.add(t.jobId);
    for (const turn of turns) {
      if (turn.jobId) jobIds.add(turn.jobId);
    }
    this.store.deleteTask(t.seq);
    for (const jobId of jobIds) {
      this.sentLogged.delete(jobId);
      const job = this.host.job(jobId);
      if (!job) {
        this.cancelLater.delete(jobId);
        continue;
      }
      if (job.state === 'needs_review') {
        try {
          this.host.cancelJob(jobId, { stopRemote: false });
        } catch (err) {
          this.host.log('warn', 'task', 'failed to dismiss review turn job on task remove', {
            taskSeq: t.seq,
            code: t.code,
            jobId,
            error: String((err as Error)?.message ?? err)
          });
        }
      }
      const after = this.host.job(jobId);
      if (!after || !LIVE.has(after.state)) {
        this.cancelLater.delete(jobId);
        if (
          after &&
          !LIVE.has(after.state) &&
          after.state !== 'needs_review' &&
          this.host.deleteJob
        ) {
          try {
            this.host.deleteJob(jobId);
          } catch (err) {
            this.host.log('warn', 'task', 'failed to clean ended turn job on task remove', {
              taskSeq: t.seq,
              code: t.code,
              jobId,
              error: String((err as Error)?.message ?? err)
            });
          }
        }
      }
    }
    this.host.emit('task.deleted', { seq: t.seq, code: t.code });
    this.employees.touch(t.employeeId);
  }

  // ------------------------------------------------------------------ external signals

  onJob(job: Pick<TaskJobRecord, 'id' | 'kind'> | null | undefined): void {
    if (!job || job.kind !== 'chat' || this.stopped) return;
    const row = this.host.job(job.id);
    const hit = this.store.turnOfJob(job.id);

    if (row && this.cancelLater.has(row.id)) {
      const sent = row.submitIntentAt !== null;
      if (!LIVE.has(row.state)) {
        this.cancelLater.delete(row.id);
        if (sent) this.turnOver(hit?.taskSeq ?? null);
      } else if (!IN_THE_AIR.has(row.state)) {
        this.cancelLater.delete(row.id);
        try {
          this.host.cancelJob(row.id, { stopRemote: true });
        } catch {
          // Ended in the meantime.
        }
        if (sent) this.turnOver(hit?.taskSeq ?? null);
      }
    }

    if (!hit) return;
    const task = this.store.getTask(hit.taskSeq);
    if (!task) return;
    if (task.state === 'running') {
      this.kick();
      return;
    }
    // Late answer recovery for SENT_NO_RESULT turns without resending.
    if (
      task.state === 'failed' &&
      task.error === SENT_NO_RESULT &&
      row?.state === 'completed' &&
      this.store.lastTurn(task.seq)?.jobId === job.id
    ) {
      this.finish(task, hit.turn, row);
    }
    if (row && !LIVE.has(row.state)) this.kick();
  }

  onAccount(): void {
    this.kick();
  }

  private synced(employeeId: string, r: SyncResult): void {
    const seqs = this.awaitingSync.get(employeeId);
    if (!seqs) return;
    this.awaitingSync.delete(employeeId);
    for (const seq of seqs) {
      if (this.store.getTask(seq)) {
        this.logEvent(seq, 'synced', { changed: r.changedFiles });
      }
    }
  }

  private moved(s: Swap): void {
    for (const t of this.store.openTasks(s.employeeId)) {
      this.logEvent(t.seq, 'account_changed', { from: s.fromAlias, to: s.toAlias });
    }
    this.kick();
  }

  private lost(employeeId: string, alias: string | null): void {
    for (const t of this.store.openTasks(employeeId)) {
      this.logEvent(t.seq, 'account_changed', { from: alias, to: null });
    }
    this.kick();
  }

  private employeeRemoved(seqs: readonly number[]): void {
    for (const seq of seqs) {
      const t = this.store.getTask(seq);
      if (!t) continue;
      this.logged(seq);
      this.host.emit('task', t);
      const set = this.waiters.get(seq);
      if (!set) continue;
      this.waiters.delete(seq);
      for (const done of set) done();
    }
  }

  private turnOver(taskSeq: number | null): void {
    const t = taskSeq === null ? null : this.store.getTask(taskSeq);
    if (!t) return;
    const seqs = this.awaitingSync.get(t.employeeId) ?? new Set<number>();
    seqs.add(t.seq);
    this.awaitingSync.set(t.employeeId, seqs);
    this.employees.turnEnded(t.employeeId);
  }

  // ------------------------------------------------------------------ scheduling pump

  recover(): void {
    for (const t of this.store.openTasks()) {
      if (t.state !== 'running') continue;
      const turn = this.store.lastTurn(t.seq);
      if (
        turn?.jobId &&
        this.store.listEvents(t.seq).some((e) => e.kind === 'sent' && e.at >= (turn.startedAt ?? 0))
      ) {
        this.sentLogged.add(turn.jobId);
      }
    }
    this.pump();
  }

  tick(): void {
    this.pump();
  }

  stop(): void {
    this.stopped = true;
    for (const set of this.waiters.values()) {
      for (const done of [...set]) done();
    }
    this.waiters.clear();
  }

  pump(): void {
    if (this.stopped) return;
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.again = false;
        const byEmployee = new Map<string, Task[]>();
        for (const t of this.store.openTasks()) {
          const list = byEmployee.get(t.employeeId);
          if (list) list.push(t);
          else byEmployee.set(t.employeeId, [t]);
        }
        for (const [employeeId, tasks] of byEmployee) {
          try {
            this.pumpEmployee(employeeId, tasks);
          } catch (e) {
            this.host.log('error', 'task', 'queue pass failed', {
              employeeId,
              error: String((e as Error)?.stack ?? e).slice(0, 600)
            });
          }
        }
      } while (this.again);
    } finally {
      this.pumping = false;
    }
  }

  private pumpEmployee(employeeId: string, tasks: Task[]): void {
    const e = this.store.getEmployee(employeeId);
    if (!e) return;
    let running = 0;
    for (const t of tasks) {
      if (t.state === 'running' && this.follow(e, t)) running += 1;
    }
    if (this.employees.isSwapping(employeeId)) return;

    const waiting = this.store.openTasks(employeeId).filter((t) => t.state !== 'running');
    if (!waiting.length) return;

    const account = e.accountId ? this.host.account(e.accountId) : null;
    const block = turnBlockReason(account);
    if (block) {
      for (const t of waiting) {
        if (t.state === 'queued') {
          this.logEvent(t.seq, 'waiting_account', { reason: block });
          this.set(t, { state: 'waiting_account', note: block });
        } else if (t.note !== block) {
          this.set(t, { note: block });
        }
      }
      return;
    }

    for (const t of waiting) {
      if (t.state !== 'waiting_account') continue;
      this.logEvent(t.seq, 'resumed');
      this.set(t, { state: 'queued', note: null });
    }

    const order = waiting
      .map((t) => ({ t, turn: this.store.lastTurn(t.seq) }))
      .sort(
        (a, b) =>
          (a.turn?.createdAt ?? a.t.createdAt) - (b.turn?.createdAt ?? b.t.createdAt) ||
          a.t.seq - b.t.seq
      );

    let free = freeTaskSlots(account!.maxConcurrent, running + this.lateTurnsLive(employeeId));
    for (const next of order) {
      if (free <= 0) break;
      if (this.start(e, account!, this.store.getTask(next.t.seq)!, next.turn)) {
        free -= 1;
      }
    }
  }

  private lateTurnsLive(employeeId: string): number {
    let n = 0;
    for (const t of this.store.listTasks({ employeeId, states: ['failed'], limit: 50 })) {
      if (t.error !== SENT_NO_RESULT || !t.jobId) continue;
      const job = this.host.job(t.jobId);
      if (job && LIVE.has(job.state)) n += 1;
    }
    return n;
  }

  private start(
    _e: Employee,
    account: WorkforceAccount,
    task: Task,
    turn: TaskTurn | null
  ): boolean {
    const now = this.now();
    if (!turn || turn.state !== 'queued') {
      turn = this.store.insertTurn(task.seq, turn?.message ?? task.prompt, now);
    }

    const sameAccount = Boolean(task.conversationId && task.accountId === account.id);
    if (turn.origin === 'autonomous' && !sameAccount) {
      this.store.updateTurn(task.seq, turn.no, {
        state: 'failed',
        error: NEW_CONVERSATION_NOTE,
        endedAt: now
      });
      this.set(task, { state: 'failed', error: NEW_CONVERSATION_NOTE, endedAt: now });
      return false;
    }

    let conversationId = sameAccount ? task.conversationId : null;
    let prompt = turn.message;
    let carried = false;
    if (!sameAccount && task.conversationId) {
      const c = carryOverPrompt({
        request: task.prompt,
        answer: this.lastAnswer(task.seq),
        message: turn.message
      });
      prompt = c.prompt;
      carried = c.carried;
    }

    const create = (conv: string | null, text: string): string =>
      this.host.createChatJob({
        prompt: text,
        accountId: account.id,
        conversationId: conv,
        clientRequestId: taskTurnRequestId(
          task.seq,
          turn!.no,
          `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        )
      });

    const out: { moved: Task | null; waits: boolean } = { moved: null, waits: false };
    try {
      this.store.tx(() => {
        let jobId: string;
        try {
          jobId = create(conversationId, prompt);
        } catch (err) {
          if (!(err instanceof WorkforceCommandError) || !conversationId) throw err;
          if (err.code === 'conversation_busy') {
            out.waits = true;
            return;
          }
          if (
            err.code !== 'not_found' &&
            err.code !== 'capability' &&
            err.code !== 'conversation_account_mismatch'
          ) {
            throw err;
          }
          if (turn!.origin === 'autonomous') throw err;
          const c = carryOverPrompt({
            request: task.prompt,
            answer: this.lastAnswer(task.seq),
            message: turn!.message
          });
          conversationId = null;
          prompt = c.prompt;
          carried = c.carried;
          jobId = create(null, prompt);
        }
        this.store.updateTurn(task.seq, turn!.no, {
          state: 'running',
          jobId,
          accountId: account.id,
          carried,
          startedAt: now,
          error: null
        });
        if (!conversationId && task.conversationId) {
          this.store.addEvent(
            task.seq,
            'new_conversation',
            { reason: NEW_CONVERSATION_NOTE },
            now
          );
        }
        this.store.addEvent(task.seq, 'started', { account: account.alias }, now);
        out.moved = this.store.updateTask(
          task.seq,
          {
            state: 'running',
            jobId,
            accountId: account.id,
            conversationId,
            note: null,
            error: null,
            startedAt: task.startedAt ?? now,
            endedAt: null
          },
          this.now()
        )!;
      });
    } catch (err) {
      const reason =
        err instanceof WorkforceCommandError
          ? err.message
          : 'Could not create turn job for task.';
      if (!(err instanceof WorkforceCommandError)) {
        this.host.log('error', 'task', 'turn could not start', {
          code: task.code,
          error: String((err as Error)?.stack ?? err).slice(0, 400)
        });
      }
      this.store.updateTurn(task.seq, turn.no, { state: 'failed', error: reason, endedAt: now });
      this.logEvent(task.seq, 'failed', { reason });
      this.set(task, { state: 'failed', error: reason, note: null, endedAt: now });
      return false;
    }

    if (out.waits || !out.moved) return false;
    this.logged(task.seq);
    this.told(task, out.moved);
    return true;
  }

  private lastAnswer(seq: number): string | null {
    const turns = this.store.listTurns(seq);
    for (let i = turns.length - 1; i >= 0; i--) {
      const job = turns[i].jobId ? this.host.job(turns[i].jobId!) : null;
      if (job?.resultText) return job.resultText;
    }
    return null;
  }

  private follow(e: Employee, task: Task): boolean {
    const turn = this.store.lastTurn(task.seq);
    const now = this.now();
    if (!turn || !turn.jobId) {
      if (turn && turn.state !== 'queued') {
        this.store.updateTurn(task.seq, turn.no, {
          state: 'queued',
          jobId: null,
          accountId: null,
          startedAt: null
        });
      }
      this.set(task, { state: 'queued', jobId: null, note: null });
      return false;
    }
    const job = this.host.job(turn.jobId);
    if (!job) {
      this.store.updateTurn(task.seq, turn.no, { state: 'failed', error: JOB_GONE, endedAt: now });
      this.logEvent(task.seq, 'failed', { reason: JOB_GONE });
      this.set(task, { state: 'failed', error: JOB_GONE, endedAt: now });
      return false;
    }
    if (job.acceptedAt !== null && !this.sentLogged.has(job.id)) {
      this.sentLogged.add(job.id);
      this.logEvent(task.seq, 'sent');
    }
    if (job.state === 'completed') {
      this.finish(task, turn, job);
      return false;
    }
    if (job.state === 'failed' || job.state === 'needs_review' || job.state === 'cancelled') {
      this.sentLogged.delete(job.id);
      const block =
        job.state === 'cancelled' && job.submitIntentAt === null
          ? turnBlockReason(e.accountId ? this.host.account(e.accountId) : null)
          : null;
      if (block) {
        this.store.updateTurn(task.seq, turn.no, {
          state: 'queued',
          jobId: null,
          accountId: null,
          startedAt: null
        });
        this.logEvent(task.seq, 'waiting_account', { reason: block });
        this.set(task, { state: 'waiting_account', jobId: null, note: block });
      } else if (job.state === 'cancelled') {
        this.store.updateTurn(task.seq, turn.no, { state: 'cancelled', endedAt: now });
        this.logEvent(task.seq, 'cancelled', {});
        this.set(task, { state: 'cancelled', endedAt: now, note: null });
      } else {
        const reason =
          job.state === 'needs_review'
            ? SENT_NO_RESULT
            : job.errorMessage || job.errorClass || NO_REASON;
        this.store.updateTurn(task.seq, turn.no, {
          state: 'failed',
          error: reason,
          endedAt: now
        });
        this.logEvent(task.seq, 'failed', { reason });
        this.set(task, {
          state: 'failed',
          error: reason,
          endedAt: now,
          note: null,
          conversationId: job.conversationId ?? task.conversationId
        });
      }
      if (job.submitIntentAt !== null) this.turnOver(task.seq);
      return false;
    }

    if (UNSENT.has(job.state) && job.submitIntentAt === null) {
      const block = turnBlockReason(e.accountId ? this.host.account(e.accountId) : null);
      if (block) {
        try {
          this.host.cancelJob(job.id, { stopRemote: false });
        } catch {
          return true;
        }
        this.store.updateTurn(task.seq, turn.no, {
          state: 'queued',
          jobId: null,
          accountId: null,
          startedAt: null
        });
        this.logEvent(task.seq, 'waiting_account', { reason: block });
        this.set(task, { state: 'waiting_account', jobId: null, note: block });
        return false;
      }
    }
    return true;
  }

  private finish(task: Task, turn: TaskTurn, job: TaskJobRecord): void {
    const latest = this.store.lastTurn(task.seq);
    if (!latest || latest.no !== turn.no || latest.state === 'done') return;
    const now = this.now();
    const files = this.host.assets(job.id).filter((a) => !a.trashedAt).length;
    this.sentLogged.delete(job.id);
    const message = autonomousFollowup({
      enabled: task.autonomous,
      count: task.autoReplyCount,
      request: task.prompt,
      choices: job.choices ?? [],
      sameConversation: Boolean(job.conversationId && job.accountId === task.accountId)
    });
    this.store.tx(() => {
      this.store.updateTurn(task.seq, turn.no, { state: 'done', endedAt: now, error: null });
      this.store.addEvent(task.seq, 'answered', { files: files || null }, now);
      if (message) {
        this.store.insertTurn(task.seq, message, now, 'autonomous');
        this.store.updateTask(
          task.seq,
          {
            state: 'queued',
            jobId: null,
            error: null,
            note: null,
            endedAt: null,
            conversationId: job.conversationId!,
            autoReplyCount: task.autoReplyCount + 1
          },
          now
        );
      } else {
        this.store.updateTask(
          task.seq,
          {
            state: 'done',
            error: null,
            note: null,
            endedAt: now,
            accountId: job.accountId ?? task.accountId,
            conversationId: job.conversationId ?? task.conversationId
          },
          now
        );
      }
    });
    this.logged(task.seq);
    if (message) {
      this.changed(this.store.getTask(task.seq)!);
      this.turnOver(task.seq);
      this.kick();
      return;
    }
    this.told(task, this.store.getTask(task.seq)!);
    this.turnOver(task.seq);
  }
}
