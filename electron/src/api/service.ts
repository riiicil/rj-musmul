// Business-logic facade behind the RJ Musmul REST API and MCP server.
// Routes every operation through the authoritative StudioCoordinator,
// EmployeeService, and TaskService with strict scope enforcement (read < generate < staff),
// key ownership isolation, RFC 9457 error mapping, idempotency, and signed links.
// Zero Electron imports; zero external runtime dependencies; English-only; zero native emoji.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { publicMuseText, type MuseChoice } from '../gateway/museChoices';
import {
  APPLY_MODES,
  EMPLOYEE_STATUS_LABEL,
  SKIP_REASON_LABEL,
  SWAP_REASON_LABEL,
  SWAP_STATE_LABEL,
  SWAP_STEPS,
  WorkforceCommandError,
  type ApplyMode,
  type EmployeeView,
  type FileView,
  type SnapshotInfo,
  type Swap,
  type WorkforceAccount,
  type WorkforceAccountState
} from '../workforce/employeeRules';
import type { EmployeeService } from '../workforce/employeeService';
import { PROFILE_FILE_MAX } from '../workforce/profileScope';
import type { ExtendChainView, StudioCoordinator } from '../workforce/studioCoordinator';
import {
  CHAT_ATTACH_MAX,
  CHAT_PROMPT_MAX,
  ERROR_LABEL,
  EXTEND_DIRECTIVE_MAX,
  EXTEND_TARGET_MAX_S,
  EXTEND_TARGET_MIN_S,
  EXTEND_TARGET_STEP_S,
  JOB_LABEL,
  MUSE_EXTEND_MAX_STEPS,
  PROMPT_MAX,
  REF_MAX_PER_JOB,
  REF_MIMES,
  REPEAT_MAX,
  REPEAT_MIN,
  StudioCommandError,
  TERMINAL,
  claimsDocument,
  extOf,
  museExtendEligibility,
  normaliseDirective,
  sniffMediaMime,
  validatePrompt,
  type ChainPlan,
  type ChainStatus,
  type ExtendMode,
  type StudioJobKind,
  type StudioJobMode,
  type StudioJobOperation,
  type StudioJobState
} from '../workforce/studioRules';
import type { AssetRecord, JobRow } from '../workforce/studioStore';
import {
  TASK_ENDED,
  TASK_LABEL,
  TASK_OPEN,
  TASK_STATES,
  parseTaskCode,
  taskActions,
  taskCode,
  taskEventText,
  type Giver,
  type Task,
  type TaskDetail,
  type TaskFileView,
  type TaskService,
  type TaskState,
  type Viewer
} from '../workforce/taskService';
import type { ApiStore } from './store';
import {
  API_BUCKETS,
  API_CHAT_JSON_MAX_BYTES,
  API_IDEMPOTENCY_MAX,
  API_IMPORT_MAX_BYTES,
  API_JSON_MAX_BYTES,
  API_LIST_DEFAULT,
  API_LIST_MAX,
  API_OPEN_TASKS_PER_KEY,
  API_SIGNED_URL_TTL_S,
  API_UNFINISHED_PER_KEY,
  API_UPLOAD_MAX_BYTES,
  API_WAIT_MAX_S,
  API_WAITS_PER_KEY,
  API_WAITS_TOTAL,
  ApiError,
  EXPORT_LINK_TTL_S,
  TASK_WAIT_DEFAULT_S,
  TASK_WAIT_MAX_S,
  TASK_WAITS_PER_KEY,
  TASK_WAITS_TOTAL,
  fingerprint,
  scopeAllows,
  scopeRefusal,
  signDownloadToken,
  verifyDownloadToken,
  type ApiJobStatus,
  type ApiScope,
  type KeyCtx
} from './types';

// ------------------------------------------------------------------ shared helpers & view types

const iso = (t: number | null | undefined): string | null =>
  typeof t === 'number' && t > 0 ? new Date(t).toISOString() : null;

export interface ApiAccountSummary extends WorkforceAccount {
  mediaWhenStaffed?: boolean;
  weeklyUsedPct?: number | null;
  additionalMillions?: number | null;
  stateUntil?: number | null;
}

export const ACCOUNT_GROUP: Record<
  WorkforceAccountState,
  'ready' | 'busy' | 'waiting' | 'needs_user' | 'paused'
> = {
  ready: 'ready',
  busy: 'busy',
  cooling_down: 'waiting',
  limit_reached: 'waiting',
  new: 'needs_user',
  logging_in: 'needs_user',
  needs_login: 'needs_user',
  checkpoint: 'needs_user',
  proxy_error: 'needs_user',
  takeover: 'needs_user',
  paused: 'paused'
};

export const API_STATUSES: readonly ApiJobStatus[] = [
  'queued',
  'running',
  'needs_review',
  'succeeded',
  'failed',
  'cancelled'
];

const JOB_STATE_TO_API: Record<StudioJobState, ApiJobStatus> = {
  queued: 'queued',
  held: 'queued',
  retry_wait: 'queued',
  preparing: 'queued',
  submitting: 'running',
  submitted: 'running',
  generating: 'running',
  downloading: 'running',
  download_retry: 'running',
  needs_review: 'needs_review',
  completed: 'succeeded',
  failed: 'failed',
  cancelled: 'cancelled'
};

export function apiStatus(state: StudioJobState): ApiJobStatus {
  return JOB_STATE_TO_API[state];
}

export function statesFor(status: ApiJobStatus): StudioJobState[] {
  return (Object.keys(JOB_STATE_TO_API) as StudioJobState[]).filter(
    (s) => JOB_STATE_TO_API[s] === status
  );
}

export function isSettled(state: StudioJobState): boolean {
  return TERMINAL.has(state) || state === 'needs_review';
}

export function chainSettled(status: ChainStatus): boolean {
  return (
    status === 'completed' ||
    status === 'stopped' ||
    status === 'cancelled' ||
    status === 'needs_review'
  );
}

export const IDEMPOTENCY_RE = /^[\x20-\x7e]+$/;

export function checkIdempotencyKey(raw: string | string[] | undefined | null): string | null {
  if (raw === undefined || raw === null) return null;
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (!v || v.length > API_IDEMPOTENCY_MAX || !IDEMPOTENCY_RE.test(v)) {
    throw new ApiError(
      400,
      'invalid_request',
      `Idempotency-Key must be 1-${API_IDEMPOTENCY_MAX} printable ASCII characters.`,
      { errors: [{ path: 'Idempotency-Key', message: 'Invalid format' }] }
    );
  }
  return v;
}

export function bodyRequestId(
  body: unknown,
  header: string | null
): { body: Record<string, unknown>; idem: string | null } {
  const obj = assertPlainObject(body);
  if (!('request_id' in obj) || obj.request_id === undefined) {
    return { body: obj, idem: header };
  }
  const { request_id, ...rest } = obj;
  if (typeof request_id !== 'string') {
    throw invalid('`request_id` must be a string.', 'request_id');
  }
  const v = checkIdempotencyKey(request_id);
  if (header !== null && v !== header) {
    throw invalid('`request_id` does not match Idempotency-Key; send only one.', 'request_id');
  }
  return { body: rest, idem: v };
}

function invalid(detail: string, fieldPath = '(body)'): ApiError {
  return new ApiError(400, 'invalid_request', detail, {
    errors: [{ path: fieldPath, message: detail }]
  });
}

function assertPlainObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalid('Request body must be a JSON object.');
  }
  return raw as Record<string, unknown>;
}

function rejectUnknownKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  const extra = Object.keys(obj).filter((k) => !allowed.has(k));
  if (extra.length) {
    throw new ApiError(
      400,
      'invalid_request',
      `Unsupported field(s): ${extra.join(', ')}.`,
      { errors: extra.map((k) => ({ path: k, message: 'Unsupported field' })) }
    );
  }
}

function readOptionalString(
  obj: Record<string, unknown>,
  key: string,
  opts: { min?: number; max?: number } = {}
): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw invalid(`\`${key}\` must be a string.`, key);
  if (opts.min !== undefined && v.length < opts.min) {
    throw invalid(`\`${key}\` must be at least ${opts.min} character(s).`, key);
  }
  if (opts.max !== undefined && v.length > opts.max) {
    throw invalid(`\`${key}\` must be at most ${opts.max} character(s).`, key);
  }
  return v;
}

function readRequiredString(
  obj: Record<string, unknown>,
  key: string,
  opts: { min?: number; max?: number } = {}
): string {
  const v = readOptionalString(obj, key, opts);
  if (v === undefined) throw invalid(`\`${key}\` is required.`, key);
  return v;
}

function readOptionalInt(
  obj: Record<string, unknown>,
  key: string,
  opts: { min?: number; max?: number } = {}
): number | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw invalid(`\`${key}\` must be an integer.`, key);
  }
  if (opts.min !== undefined && v < opts.min) {
    throw invalid(`\`${key}\` must be at least ${opts.min}.`, key);
  }
  if (opts.max !== undefined && v > opts.max) {
    throw invalid(`\`${key}\` must be at most ${opts.max}.`, key);
  }
  return v;
}

function readOptionalBool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw invalid(`\`${key}\` must be a boolean.`, key);
  return v;
}

function readOptionalStringArray(
  obj: Record<string, unknown>,
  key: string,
  opts: { minItems?: number; maxItems?: number; itemMin?: number; itemMax?: number } = {}
): string[] | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw invalid(`\`${key}\` must be an array.`, key);
  if (opts.minItems !== undefined && v.length < opts.minItems) {
    throw invalid(`\`${key}\` requires at least ${opts.minItems} item(s).`, key);
  }
  if (opts.maxItems !== undefined && v.length > opts.maxItems) {
    throw invalid(`\`${key}\` allows at most ${opts.maxItems} item(s).`, key);
  }
  const out: string[] = [];
  for (let i = 0; i < v.length; i += 1) {
    const item = v[i];
    if (typeof item !== 'string') {
      throw invalid(`\`${key}[${i}]\` must be a string.`, `${key}.${i}`);
    }
    if (opts.itemMin !== undefined && item.length < opts.itemMin) {
      throw invalid(`\`${key}[${i}]\` must not be empty.`, `${key}.${i}`);
    }
    if (opts.itemMax !== undefined && item.length > opts.itemMax) {
      throw invalid(`\`${key}[${i}]\` exceeds ${opts.itemMax} characters.`, `${key}.${i}`);
    }
    out.push(item);
  }
  return out;
}

function clampWait(waitSec: number | undefined, max: number): number {
  if (waitSec === undefined || waitSec === 0) return 0;
  if (typeof waitSec !== 'number' || !Number.isInteger(waitSec) || waitSec < 0 || waitSec > max) {
    throw invalid(`Wait duration must be an integer between 0 and ${max} seconds.`, 'wait');
  }
  return waitSec;
}

// ------------------------------------------------------------------ API view types

export interface ApiOutput {
  asset_id: string;
  kind: AssetRecord['kind'];
  mime: string;
  filename: string | null;
  width: number;
  height: number;
  duration_ms: number | null;
  bytes: number;
  sha256: string;
  download_url: string | null;
  download_expires_at: string | null;
  available: boolean;
  conversation_id: string | null;
}

export interface ApiJob {
  id: string;
  kind: StudioJobKind;
  mode: StudioJobMode;
  prompt: string;
  status: ApiJobStatus;
  state: StudioJobState;
  label: string;
  account: string | null;
  error: { code: string; message: string } | null;
  note: string | null;
  needs_human: boolean;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  version: number;
  site: 'muse';
  operation: StudioJobOperation;
  source_asset_id: string | null;
  chain_id: string | null;
  step: number | null;
  outputs: ApiOutput[];
  path: 'http' | null;
  conversation_id: string | null;
  result: { text: string; text_truncated: boolean; choices: MuseChoice[] } | null;
  warnings: string[];
}

export interface ApiChainStep {
  step: number;
  job_id: string;
  status: ApiJobStatus;
  state: StudioJobState;
  duration_ms: number | null;
  output: ApiOutput | null;
}

export interface ApiChain {
  id: string;
  site: 'muse';
  conversation_id: string | null;
  status: ChainStatus;
  stop_reason: string | null;
  mode: ExtendMode;
  directive: string | null;
  plan: { times: number } | { target_seconds: number };
  max_steps: number;
  steps_done: number;
  account: string | null;
  source_asset_id: string;
  created_at: string;
  updated_at: string;
  version: number;
  steps: ApiChainStep[];
  latest_output: ApiOutput | null;
}

export interface ApiTaskFile {
  asset_id: string;
  name: string;
  mime: string;
  bytes: number;
  kind: string;
  download_url: string | null;
  download_expires_at: string | null;
}

export interface ApiTask {
  id: string;
  employee: { id: string; handle: string; name: string };
  title: string;
  status: TaskState;
  label: string;
  note: string | null;
  error: { message: string } | null;
  turn_count: number;
  autonomous: boolean;
  auto_reply_count: number;
  given_by: string | null;
  actions: string[];
  created_at: string | null;
  updated_at: string | null;
  started_at: string | null;
  ended_at: string | null;
  version: number;
  account?: string | null;
  prompt?: string;
  result?: { text: string; truncated: boolean; choices: MuseChoice[]; files: ApiTaskFile[] } | null;
  turns?: Array<{
    no: number;
    origin: 'user' | 'autonomous';
    message: string;
    status: string;
    new_conversation: boolean;
    error: string | null;
    created_at: string | null;
    started_at: string | null;
    ended_at: string | null;
    answer: { text: string; truncated: boolean; choices: MuseChoice[] } | null;
    files: ApiTaskFile[];
    account?: string | null;
  }>;
  events?: Array<{ at: string | null; kind: string; text: string }>;
}

// ------------------------------------------------------------------ ApiService

export interface ApiServiceDeps {
  studio: StudioCoordinator;
  store: ApiStore;
  accounts: () => ApiAccountSummary[];
  signingSecret: () => string;
  isKeyActive: (keyId: string) => boolean;
  now?: () => number;
  version: string;
  subject?: (id: string) => { scope: ApiScope } | null;
  taskFileVisible?: (assetId: string, who: { id: string; scope: ApiScope }) => boolean;
  subscribeJobChanged?: (fn: (jobId: string) => void) => () => void;
}

const CREATE_MEDIA_KEYS = new Set([
  'kind',
  'prompt',
  'mode',
  'reference_id',
  'reference_asset_id',
  'reference_ids',
  'repeat',
  'account',
  'site',
  'request_id'
]);

const CREATE_CHAT_KEYS = new Set([
  'kind',
  'prompt',
  'attachments',
  'conversation_id',
  'account',
  'request_id'
]);

const EXTEND_KEYS = new Set(['mode', 'directive', 'times', 'target_seconds', 'request_id']);

interface NormalisedMediaCreate {
  kind: 'image' | 'video';
  mode: StudioJobMode;
  prompt: string;
  reference_id: string | null;
  reference_asset_id: string | null;
  reference_ids?: string[];
  repeat: number;
  account: string;
}

interface NormalisedChatCreate {
  kind: 'chat';
  prompt: string;
  attachments: string[];
  conversation_id: string | null;
  account: string;
}

interface NormalisedExtend {
  mode: ExtendMode;
  directive: string | null;
  plan: ChainPlan;
}

function parseMediaCreate(raw: Record<string, unknown>): {
  norm: NormalisedMediaCreate;
  requestId: string | null;
} {
  rejectUnknownKeys(raw, CREATE_MEDIA_KEYS);
  const kind = raw.kind;
  if (kind !== 'image' && kind !== 'video') {
    throw invalid('`kind` must be "image" or "video".', 'kind');
  }
  const site = readOptionalString(raw, 'site');
  if (site !== undefined && site !== 'muse') {
    throw new ApiError(
      400,
      'capability_unavailable',
      'Only site "muse" is supported in RJ Musmul.'
    );
  }
  const prompt = readRequiredString(raw, 'prompt');
  const pCheck = validatePrompt(prompt);
  if (!pCheck.ok) {
    throw invalid(pCheck.reason, 'prompt');
  }
  const modeRaw = readOptionalString(raw, 'mode');
  if (modeRaw !== undefined && modeRaw !== 'text' && modeRaw !== 'reference') {
    throw invalid('`mode` must be "text" or "reference".', 'mode');
  }
  const referenceId = readOptionalString(raw, 'reference_id', { min: 1, max: 100 });
  const referenceAssetId = readOptionalString(raw, 'reference_asset_id', { min: 1, max: 100 });
  const referenceIds = readOptionalStringArray(raw, 'reference_ids', {
    minItems: 1,
    maxItems: REF_MAX_PER_JOB,
    itemMin: 1,
    itemMax: 100
  });
  if (referenceId && referenceAssetId) {
    throw invalid(
      'Specify only one of `reference_id` or `reference_asset_id`.',
      'reference_id'
    );
  }
  if (referenceIds && (referenceId || referenceAssetId)) {
    throw invalid(
      '`reference_ids` cannot be combined with `reference_id` or `reference_asset_id`.',
      'reference_ids'
    );
  }
  const hasRef = Boolean(referenceIds?.length || referenceId || referenceAssetId);
  const mode: StudioJobMode = (modeRaw as StudioJobMode | undefined) ?? (hasRef ? 'reference' : 'text');
  if (mode === 'reference' && !hasRef) {
    throw invalid(
      'Reference mode requires `reference_id`, `reference_ids`, or `reference_asset_id`.',
      'mode'
    );
  }
  if (mode === 'text' && hasRef) {
    throw invalid('Text mode does not accept reference files.', 'mode');
  }
  const repeat = readOptionalInt(raw, 'repeat') ?? 1;
  if (repeat < REPEAT_MIN || repeat > REPEAT_MAX) {
    throw invalid(`\`repeat\` must be between ${REPEAT_MIN} and ${REPEAT_MAX}.`, 'repeat');
  }
  const account = (readOptionalString(raw, 'account', { min: 1, max: 100 }) ?? 'auto').trim() || 'auto';
  const reqIdRaw = readOptionalString(raw, 'request_id');
  const requestId = reqIdRaw !== undefined ? checkIdempotencyKey(reqIdRaw) : null;

  return {
    norm: {
      kind,
      mode,
      prompt: pCheck.value,
      reference_id: referenceId ?? null,
      reference_asset_id: referenceAssetId ?? null,
      ...(referenceIds ? { reference_ids: referenceIds } : {}),
      repeat,
      account
    },
    requestId
  };
}

function parseChatCreate(raw: Record<string, unknown>): {
  norm: NormalisedChatCreate;
  requestId: string | null;
} {
  rejectUnknownKeys(raw, CREATE_CHAT_KEYS);
  if (raw.kind !== undefined && raw.kind !== 'chat') {
    throw invalid('`kind` must be "chat".', 'kind');
  }
  if (Array.isArray(raw.attachments) && raw.attachments.length > CHAT_ATTACH_MAX) {
    throw new ApiError(400, 'attachment_limit', `At most ${CHAT_ATTACH_MAX} attachments allowed.`);
  }
  const prompt = readRequiredString(raw, 'prompt');
  if (!prompt.trim()) {
    throw invalid('`prompt` must not be empty.', 'prompt');
  }
  if ([...prompt].length > CHAT_PROMPT_MAX) {
    throw invalid(`\`prompt\` exceeds ${CHAT_PROMPT_MAX} characters.`, 'prompt');
  }
  const attachments =
    readOptionalStringArray(raw, 'attachments', {
      maxItems: CHAT_ATTACH_MAX,
      itemMin: 1,
      itemMax: 100
    }) ?? [];
  const conversationId = readOptionalString(raw, 'conversation_id', { min: 1, max: 100 }) ?? null;
  const account = (readOptionalString(raw, 'account', { min: 1, max: 100 }) ?? 'auto').trim() || 'auto';
  const reqIdRaw = readOptionalString(raw, 'request_id');
  const requestId = reqIdRaw !== undefined ? checkIdempotencyKey(reqIdRaw) : null;

  return {
    norm: {
      kind: 'chat',
      prompt: prompt.trim(),
      attachments,
      conversation_id: conversationId,
      account
    },
    requestId
  };
}

function parseExtendBody(raw: Record<string, unknown>): {
  norm: NormalisedExtend;
  requestId: string | null;
} {
  rejectUnknownKeys(raw, EXTEND_KEYS);
  const modeRaw = readOptionalString(raw, 'mode') ?? 'auto';
  if (modeRaw !== 'auto' && modeRaw !== 'directive') {
    throw invalid('`mode` must be "auto" or "directive".', 'mode');
  }
  const times = readOptionalInt(raw, 'times');
  const targetSeconds = readOptionalInt(raw, 'target_seconds');
  if (times !== undefined && targetSeconds !== undefined) {
    throw invalid('Specify either `times` or `target_seconds`, not both.', 'times');
  }
  const plan: ChainPlan =
    targetSeconds !== undefined
      ? { type: 'target', value: targetSeconds }
      : { type: 'steps', value: times ?? 1 };
  if (plan.type === 'steps' && (plan.value < 1 || plan.value > MUSE_EXTEND_MAX_STEPS)) {
    throw invalid(`\`times\` must be between 1 and ${MUSE_EXTEND_MAX_STEPS}.`, 'times');
  }
  if (
    plan.type === 'target' &&
    (plan.value < EXTEND_TARGET_MIN_S ||
      plan.value > EXTEND_TARGET_MAX_S ||
      plan.value % EXTEND_TARGET_STEP_S !== 0)
  ) {
    throw invalid(
      `\`target_seconds\` must be ${EXTEND_TARGET_MIN_S}-${EXTEND_TARGET_MAX_S} in ${EXTEND_TARGET_STEP_S}s increments.`,
      'target_seconds'
    );
  }
  const dirRaw = readOptionalString(raw, 'directive', { max: EXTEND_DIRECTIVE_MAX * 4 });
  if (modeRaw === 'auto' && dirRaw !== undefined && normaliseDirective(dirRaw)) {
    throw invalid('`directive` is only allowed when `mode` is "directive".', 'directive');
  }
  const directive = modeRaw === 'directive' ? normaliseDirective(dirRaw) : null;
  if (modeRaw === 'directive' && !directive) {
    throw invalid('`directive` is required when `mode` is "directive".', 'directive');
  }
  if (directive && directive.length > EXTEND_DIRECTIVE_MAX) {
    throw invalid(`\`directive\` must be at most ${EXTEND_DIRECTIVE_MAX} characters.`, 'directive');
  }
  const reqIdRaw = readOptionalString(raw, 'request_id');
  const requestId = reqIdRaw !== undefined ? checkIdempotencyKey(reqIdRaw) : null;
  return { norm: { mode: modeRaw, directive, plan }, requestId };
}

function mapChatError(e: StudioCommandError): ApiError {
  switch (e.code) {
    case 'attachment_limit':
      return new ApiError(400, 'attachment_limit', e.message);
    case 'conversation_busy':
      return new ApiError(409, 'conversation_busy', e.message);
    case 'conversation_account_mismatch':
      return new ApiError(422, 'conversation_account_mismatch', e.message);
    case 'capability':
      return new ApiError(422, 'capability_unavailable', e.message);
    case 'not_found':
      return new ApiError(404, 'not_found', e.message);
    default:
      return new ApiError(400, 'invalid_request', e.message);
  }
}

export class ApiService {
  private readonly waitsByKey = new Map<string, number>();
  private waitsTotal = 0;
  private readonly trashing = new Map<string, Promise<boolean>>();

  constructor(private readonly d: ApiServiceDeps) {}

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  requireScope(ctx: KeyCtx, need: ApiScope): void {
    if (!scopeAllows(ctx.scope, need)) {
      throw new ApiError(403, 'insufficient_scope', scopeRefusal(need));
    }
  }

  waitsInFlight(): number {
    return this.waitsTotal;
  }

  // ------------------------------------------------------------------ status

  status(ctx: KeyCtx) {
    this.requireScope(ctx, 'read');
    const accounts = this.d.accounts();
    const groups = { ready: 0, busy: 0, waiting: 0, needs_user: 0, paused: 0 };
    for (const a of accounts) {
      groups[ACCOUNT_GROUP[a.state]] += 1;
    }
    const anyReady = accounts.some((a) => a.state === 'ready' && !a.quotaBlocked);
    const snap = this.d.studio.getSnapshot();
    const compatOk = snap.compat !== 'incompatible';
    const capReady = anyReady && compatOk;

    return {
      service: 'rj-musmul',
      version: this.d.version,
      capabilities: {
        image_from_text: capReady,
        image_edit: capReady,
        video_from_text: capReady,
        video_from_image: capReady,
        'muse.video.extend': capReady,
        chat: capReady
      },
      accounts: {
        total: accounts.length,
        ...groups,
        items: accounts.map((a) => ({
          alias: a.alias,
          group: ACCOUNT_GROUP[a.state],
          waiting_until:
            a.state === 'limit_reached' || a.state === 'cooling_down'
              ? iso(a.stateUntil ?? null)
              : null,
          quota: {
            weekly_used_percent: a.weeklyUsedPct ?? null,
            additional_millions: a.additionalMillions ?? null,
            blocked: Boolean(a.quotaBlocked)
          },
          max_concurrent: a.maxConcurrent ?? 10
        }))
      },
      bridge: {
        http_enabled: true,
        http_compat: snap.compat
      },
      key: {
        name: ctx.name,
        scope: ctx.scope,
        unfinished_jobs: this.d.store.countUnfinished(ctx.id)
      },
      limits: {
        create_per_minute: API_BUCKETS.create.perMinute,
        create_burst: API_BUCKETS.create.capacity,
        read_per_minute: API_BUCKETS.read.perMinute,
        upload_per_minute: API_BUCKETS.upload.perMinute,
        unfinished_jobs_per_key: API_UNFINISHED_PER_KEY,
        wait_max_seconds: API_WAIT_MAX_S,
        json_body_max_bytes: API_JSON_MAX_BYTES,
        upload_max_bytes: API_UPLOAD_MAX_BYTES,
        prompt_max_chars: PROMPT_MAX,
        repeat_max: REPEAT_MAX,
        chat_prompt_max_chars: CHAT_PROMPT_MAX,
        chat_attachments_max: CHAT_ATTACH_MAX,
        chat_json_body_max_bytes: API_CHAT_JSON_MAX_BYTES
      },
      notes: [
        'RJ Musmul returns exactly what Muse returns and does not verify generated content.',
        'Jobs on the same Muse account share that account memory and history; assign separate accounts to isolate independent agents.'
      ]
    };
  }

  // ------------------------------------------------------------------ job creation

  private queueAvailabilityWarnings(): string[] {
    const accounts = this.d.accounts();
    if (accounts.length === 0) {
      return ['No ready Muse account is currently available to execute this job.'];
    }
    const anyReady = accounts.some((a) => a.state === 'ready' && !a.quotaBlocked);
    const snap = this.d.studio.getSnapshot();
    if (!anyReady || snap.compat === 'incompatible') {
      return ['No ready Muse account is currently available to execute this job.'];
    }
    return [];
  }

  async createMediaJobs(
    ctx: KeyCtx,
    body: Record<string, unknown>,
    idempotencyKey?: string | null,
    waitSec?: number,
    signal?: AbortSignal
  ): Promise<{ replayed: boolean; jobs: ApiJob[]; warnings?: string[] }> {
    this.requireScope(ctx, 'generate');
    const raw = assertPlainObject(body);
    if (raw.kind === 'chat') {
      const chatRes = await this.createChatJob(ctx, raw, idempotencyKey, waitSec, signal);
      return {
        replayed: chatRes.replayed,
        jobs: chatRes.jobs,
        ...(chatRes.warnings?.length ? { warnings: chatRes.warnings } : {})
      };
    }

    const waitS = clampWait(waitSec, API_WAIT_MAX_S);
    const headerIdem = checkIdempotencyKey(idempotencyKey);
    const { norm, requestId } = parseMediaCreate(raw);
    if (headerIdem !== null && requestId !== null && headerIdem !== requestId) {
      throw invalid('`request_id` does not match Idempotency-Key; send only one.', 'request_id');
    }
    const idem = headerIdem ?? requestId;
    const fp = fingerprint(norm);
    const crid = `api:${ctx.id}:${idem ?? randomUUID()}`;

    if (idem) {
      const replayed = this.replayJobs(crid, fp, ctx);
      if (replayed) return { replayed: true, jobs: replayed };
    }

    if (this.d.store.countUnfinished(ctx.id) + norm.repeat > API_UNFINISHED_PER_KEY) {
      throw new ApiError(
        429,
        'queue_full',
        `Key already has ${API_UNFINISHED_PER_KEY} unfinished jobs; wait for some to finish before queueing more.`,
        { retryAfter: 60 }
      );
    }

    const accountPref = this.resolveAccount(norm.account);
    let refIds: string[] = [];
    const missingRef = (field: string): ApiError =>
      new ApiError(
        400,
        'invalid_request',
        'Reference file not found; upload it via POST /v1/references first.',
        { errors: [{ path: field, message: 'Not found' }] }
      );

    if (norm.reference_ids?.length) {
      for (const rid of norm.reference_ids) {
        if (!this.d.studio.store.getRef(rid)) throw missingRef('reference_ids');
      }
      refIds = norm.reference_ids;
    } else if (norm.reference_id) {
      if (!this.d.studio.store.getRef(norm.reference_id)) throw missingRef('reference_id');
      refIds = [norm.reference_id];
    } else if (norm.reference_asset_id) {
      refIds = [(await this.referenceFromOwnAsset(ctx, norm.reference_asset_id)).id];
    }

    let ids: string[];
    try {
      ids = this.d.studio.createJobs({
        kind: norm.kind,
        mode: norm.mode,
        prompt: norm.prompt,
        referenceIds: refIds,
        accountPref,
        repeat: norm.repeat,
        clientRequestId: crid,
        api: { keyId: ctx.id, fingerprint: fp }
      });
    } catch (e) {
      if (e instanceof StudioCommandError) {
        throw new ApiError(
          400,
          e.code === 'capability' ? 'capability_unavailable' : 'invalid_request',
          e.message
        );
      }
      throw e;
    }

    let rows = ids.map((id) => this.d.studio.store.getJob(id)!);
    if (rows.some((j) => j.apiKeyId !== ctx.id || j.apiFingerprint !== fp)) {
      throw this.idempotencyConflict();
    }

    const initialViews = rows.map((j) => this.jobView(j, ctx));
    const warnings = this.queueAvailabilityWarnings();
    if (idem) {
      this.d.store.saveReply(crid, JSON.stringify(initialViews), this.now());
    }

    if (waitS > 0 && rows.length > 0 && !rows.every((j) => isSettled(j.state))) {
      await this.waitUntil(
        ctx,
        waitS,
        () => ids.map((id) => this.d.studio.store.getJob(id)!),
        (cur) => cur.every((j) => isSettled(j.state)),
        (changedId) => ids.includes(changedId),
        signal
      );
      rows = ids.map((id) => this.d.studio.store.getJob(id)!);
      return {
        replayed: false,
        jobs: rows.map((j) => this.jobView(j, ctx)),
        ...(warnings.length ? { warnings } : {})
      };
    }

    return {
      replayed: false,
      jobs: initialViews,
      ...(warnings.length ? { warnings } : {})
    };
  }

  async createChatJob(
    ctx: KeyCtx,
    body: Record<string, unknown>,
    idempotencyKey?: string | null,
    waitSec?: number,
    signal?: AbortSignal
  ): Promise<{ replayed: boolean; jobs: ApiJob[]; job: ApiJob; warnings?: string[] }> {
    this.requireScope(ctx, 'generate');
    const raw = assertPlainObject(body);
    const waitS = clampWait(waitSec, API_WAIT_MAX_S);
    const headerIdem = checkIdempotencyKey(idempotencyKey);
    const { norm, requestId } = parseChatCreate(raw);
    if (headerIdem !== null && requestId !== null && headerIdem !== requestId) {
      throw invalid('`request_id` does not match Idempotency-Key; send only one.', 'request_id');
    }
    const idem = headerIdem ?? requestId;
    const fp = fingerprint(norm);
    const crid = `api:${ctx.id}:${idem ?? randomUUID()}`;

    if (idem) {
      const replayed = this.replayJobs(crid, fp, ctx);
      if (replayed && replayed.length > 0) {
        return { replayed: true, jobs: replayed, job: replayed[0] };
      }
    }

    if (this.d.store.countUnfinished(ctx.id) + 1 > API_UNFINISHED_PER_KEY) {
      throw new ApiError(
        429,
        'queue_full',
        `Key already has ${API_UNFINISHED_PER_KEY} unfinished jobs; wait for some to finish before queueing more.`,
        { retryAfter: 60 }
      );
    }

    const accountPref = this.resolveAccount(norm.account);
    for (const rid of norm.attachments) {
      if (!this.d.studio.store.getRef(rid)) {
        throw new ApiError(
          400,
          'invalid_request',
          'Attachment reference not found; upload it via POST /v1/references first.',
          { errors: [{ path: 'attachments', message: 'Not found' }] }
        );
      }
    }

    if (norm.conversation_id) {
      const meta = this.d.studio.store.museConversationById(norm.conversation_id);
      if (meta && meta.kind === 'media') {
        const { row } = this.ownMediaConversation(ctx, norm.conversation_id);
        if (row.reservedChainId || row.unresolvedJobId) {
          throw new ApiError(
            409,
            'conversation_busy',
            'Conversation has an active extend chain or unresolved step.'
          );
        }
        throw new ApiError(
          422,
          'capability_unavailable',
          'Media-only conversation cannot be continued with a chat turn.'
        );
      }
    }

    let id: string;
    try {
      id = this.d.studio.createChatJob({
        prompt: norm.prompt,
        referenceIds: norm.attachments,
        accountPref,
        clientRequestId: crid,
        conversationId: norm.conversation_id,
        api: { keyId: ctx.id, fingerprint: fp }
      });
    } catch (e) {
      if (e instanceof StudioCommandError) throw mapChatError(e);
      throw e;
    }

    let job = this.d.studio.store.getJob(id)!;
    if (job.apiKeyId !== ctx.id || job.apiFingerprint !== fp) {
      throw this.idempotencyConflict();
    }

    const initialView = this.jobView(job, ctx);
    const warnings = this.queueAvailabilityWarnings();
    if (idem) {
      this.d.store.saveReply(crid, JSON.stringify([initialView]), this.now());
    }

    if (waitS > 0 && !isSettled(job.state)) {
      job = await this.waitUntil(
        ctx,
        waitS,
        () => this.d.studio.store.getJob(id)!,
        (cur) => isSettled(cur.state),
        (changedId) => changedId === id,
        signal
      );
      const latest = this.jobView(job, ctx);
      return {
        replayed: false,
        jobs: [latest],
        job: latest,
        ...(warnings.length ? { warnings } : {})
      };
    }

    return {
      replayed: false,
      jobs: [initialView],
      job: initialView,
      ...(warnings.length ? { warnings } : {})
    };
  }

  // ------------------------------------------------------------------ job reads & cancel

  async getJob(
    ctx: KeyCtx,
    jobId: string,
    waitSec?: number,
    signal?: AbortSignal,
    opts?: { afterVersion?: number | null; until?: 'change' | 'settled' }
  ): Promise<ApiJob> {
    this.requireScope(ctx, 'read');
    let j = this.ownJob(ctx, jobId);
    const waitS = clampWait(waitSec, API_WAIT_MAX_S);
    if (waitS > 0) {
      const start = j;
      const afterVersion = opts?.afterVersion ?? null;
      const done =
        opts?.until === 'settled'
          ? (x: JobRow) => isSettled(x.state)
          : afterVersion !== null
            ? (x: JobRow) => x.rev > afterVersion || isSettled(x.state)
            : (x: JobRow) => x.state !== start.state || isSettled(x.state);
      if (!done(start)) {
        j = await this.waitUntil(
          ctx,
          waitS,
          () => this.d.studio.store.getJob(jobId)!,
          done,
          (changedId) => changedId === jobId,
          signal
        );
      }
    }
    return this.jobView(j, ctx);
  }

  listJobs(
    ctx: KeyCtx,
    query: { status?: string; limit?: number; cursor?: string } = {}
  ): { jobs: ApiJob[]; next_cursor: string | null } {
    this.requireScope(ctx, 'read');
    let states: StudioJobState[] | null = null;
    if (query.status !== undefined && query.status !== '') {
      if (!(API_STATUSES as readonly string[]).includes(query.status)) {
        throw invalid(`\`status\` must be one of: ${API_STATUSES.join(', ')}.`, 'status');
      }
      states = statesFor(query.status as ApiJobStatus);
    }
    let cursor: number | null = null;
    if (query.cursor !== undefined && query.cursor !== '') {
      if (!/^\d{1,15}$/.test(query.cursor)) {
        throw invalid('`cursor` must be the exact `next_cursor` value from a previous page.', 'cursor');
      }
      cursor = Number(query.cursor);
    }
    const limit = query.limit ?? API_LIST_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > API_LIST_MAX) {
      throw invalid(`\`limit\` must be an integer between 1 and ${API_LIST_MAX}.`, 'limit');
    }

    const page = this.d.store.jobIdsPage(ctx.id, states, cursor, limit);
    return {
      jobs: page.ids.map((id) => this.jobView(this.d.studio.store.getJob(id)!, ctx)),
      next_cursor: page.nextCursor === null ? null : String(page.nextCursor)
    };
  }

  cancelJob(ctx: KeyCtx, jobId: string): ApiJob {
    this.requireScope(ctx, 'generate');
    const j = this.ownJob(ctx, jobId);
    if (j.state === 'needs_review') {
      throw new ApiError(
        409,
        'job_not_cancellable',
        'Job is waiting for human review in RJ Musmul and cannot be cancelled via API.'
      );
    }
    if (TERMINAL.has(j.state)) {
      throw new ApiError(
        409,
        'job_not_cancellable',
        `Job has already finished (${apiStatus(j.state)}) and cannot be cancelled.`
      );
    }
    try {
      const updated = this.d.studio.cancelJob(jobId, { stopRemote: true });
      return this.jobView(updated, ctx);
    } catch (e) {
      if (e instanceof StudioCommandError) {
        throw new ApiError(409, 'job_not_cancellable', e.message);
      }
      throw e;
    }
  }

  // ------------------------------------------------------------------ references & outputs

  referenceIdBySha(sha256: string): string | null {
    return this.d.studio.store.findRefBySha(sha256)?.id ?? null;
  }

  async uploadReference(
    ctx: KeyCtx,
    bytes: Uint8Array,
    filename: string,
    _mime?: string
  ) {
    this.requireScope(ctx, 'generate');
    if (!bytes || bytes.length === 0) {
      throw invalid('Upload body must not be empty.');
    }
    if (bytes.length > API_UPLOAD_MAX_BYTES) {
      throw new ApiError(
        413,
        'upload_too_large',
        `Upload exceeds maximum size of ${API_UPLOAD_MAX_BYTES / 1024 / 1024} MiB.`
      );
    }
    const cleanName = (filename || '').trim() || 'upload';
    const sniffed = sniffMediaMime(bytes);
    const isMedia =
      Boolean(sniffed) &&
      ((REF_MIMES as readonly string[]).includes(sniffed!) || sniffed === 'video/mp4');

    try {
      if (isMedia) {
        const r = await this.d.studio.addReferenceBytes(bytes, cleanName);
        return {
          reference_id: r.id,
          kind: sniffed === 'video/mp4' ? ('video' as const) : ('image' as const),
          mime: r.mime,
          filename: filename ? r.filename : null,
          width: r.width,
          height: r.height,
          duration_ms: r.durationMs,
          bytes: r.bytes,
          sha256: r.sha256
        };
      }
      const r = await this.d.studio.addChatAttachmentBytes(bytes, cleanName);
      return {
        reference_id: r.id,
        kind: 'document' as const,
        mime: r.mime,
        filename: r.filename ?? cleanName,
        width: null,
        height: null,
        duration_ms: null,
        bytes: r.bytes,
        sha256: r.sha256
      };
    } catch (e) {
      if (e instanceof StudioCommandError) {
        if (e.code === 'unsupported_file') {
          if (claimsDocument(cleanName)) {
            throw new ApiError(
              415,
              'unsupported_attachment',
              `File "${cleanName}" is not a valid ${extOf(cleanName).toUpperCase()} document: ${e.message}`.slice(0, 300)
            );
          }
          throw new ApiError(
            415,
            'unsupported_media_type',
            'Supported uploads are PNG, JPEG, WEBP, MP4, or CSV/TXT/MD/JSON/PDF documents.'
          );
        }
        if (e.code === 'attachment_limit') {
          throw new ApiError(413, 'upload_too_large', e.message);
        }
        throw new ApiError(400, 'invalid_request', e.message);
      }
      throw e;
    }
  }

  async trashOutput(
    ctx: KeyCtx,
    assetId: string
  ): Promise<{ asset_id: string; job_id: string; trashed: true; already_trashed: boolean }> {
    this.requireScope(ctx, 'generate');
    const a =
      this.d.store.assetOwner(assetId) === ctx.id ? this.d.studio.getAsset(assetId) : null;
    if (!a) {
      throw new ApiError(404, 'not_found', 'Output asset not found for this key.');
    }
    const baseOut = { asset_id: a.id, job_id: a.jobId, trashed: true as const };
    if (a.trashedAt) {
      return { ...baseOut, already_trashed: true };
    }
    const job = this.d.studio.store.getJob(a.jobId);
    if (!job || !TERMINAL.has(job.state)) {
      throw new ApiError(
        409,
        'job_not_finished',
        'Owning job has not finished yet; wait for completion or cancel it before trashing outputs.'
      );
    }
    if (this.d.store.openChainUsingAsset(a.id)) {
      throw new ApiError(
        409,
        'asset_in_use',
        'Asset is currently used by an active video extend chain.'
      );
    }

    let run = this.trashing.get(a.id);
    const first = !run;
    if (!run) {
      run = this.d.studio
        .trashAssets([a.id])
        .then((r) => r.failed === 0)
        .finally(() => {
          this.trashing.delete(a.id);
        });
      this.trashing.set(a.id, run);
    }
    if (!(await run)) {
      throw new ApiError(
        409,
        'asset_in_use',
        'Could not move file to OS trash; it may be open in another application.'
      );
    }
    return { ...baseOut, already_trashed: !first };
  }

  assetDownloadLink(
    base: string,
    assetId: string,
    keyId: string
  ): { url: string; expiresAt: number } {
    const exp = Math.floor(this.now() / 1000) + API_SIGNED_URL_TTL_S;
    const sig = signDownloadToken(this.d.signingSecret(), {
      kind: 'asset',
      targetId: assetId,
      keyId,
      exp
    });
    const cleanBase = base.replace(/\/+$/, '');
    return {
      url: `${cleanBase}/v1/assets/${encodeURIComponent(assetId)}/content?sig=${encodeURIComponent(sig)}`,
      expiresAt: exp
    };
  }

  resolveAssetDownload(
    assetId: string,
    auth: { ctx?: KeyCtx; sig?: string }
  ): { path: string; mime: string; filename: string; bytes: number; sha256: string; keyId: string } {
    let keyId: string;
    if (auth.ctx) {
      this.requireScope(auth.ctx, 'read');
      if (!this.mayReadAsset(assetId, auth.ctx)) {
        throw new ApiError(404, 'not_found', 'Output asset not found for this key.');
      }
      keyId = auth.ctx.id;
    } else if (auth.sig) {
      const bad = (): ApiError =>
        new ApiError(
          403,
          'download_expired',
          'Download link is invalid or expired; request the job or task again for a fresh link.'
        );
      const payload = verifyDownloadToken(
        this.d.signingSecret(),
        auth.sig,
        Math.floor(this.now() / 1000)
      );
      if (!payload || payload.kind !== 'asset' || payload.targetId !== assetId) {
        throw bad();
      }
      if (!this.d.isKeyActive(payload.keyId)) {
        throw bad();
      }
      const sub = this.subjectOf(payload.keyId);
      if (!sub || !this.mayReadAsset(assetId, { id: payload.keyId, scope: sub.scope })) {
        throw bad();
      }
      keyId = payload.keyId;
    } else {
      throw new ApiError(401, 'invalid_api_key', 'Missing API key or signed download token.');
    }

    const asset = this.d.studio.getAsset(assetId);
    if (!asset) {
      throw new ApiError(404, 'not_found', 'Asset not found.');
    }
    const filePath = this.d.studio.getAssetFilePath(assetId);
    if (!filePath || asset.missing || asset.trashedAt) {
      throw new ApiError(410, 'asset_gone', 'File was moved or deleted from disk.');
    }
    let size = asset.bytes;
    try {
      size = fs.statSync(filePath).size;
    } catch {
      throw new ApiError(410, 'asset_gone', 'File was moved or deleted from disk.');
    }
    return {
      path: filePath,
      mime: asset.mime,
      filename: asset.filename ?? path.basename(filePath),
      bytes: size,
      sha256: asset.sha256,
      keyId
    };
  }

  // ------------------------------------------------------------------ extend & conversations

  async extendFromAsset(
    ctx: KeyCtx,
    assetId: string,
    body: Record<string, unknown>,
    idempotencyKey?: string | null,
    waitSec?: number,
    signal?: AbortSignal
  ): Promise<{ replayed: boolean; chain: ApiChain; jobs: ApiJob[] }> {
    this.requireScope(ctx, 'generate');
    const raw = assertPlainObject(body ?? {});
    const waitS = clampWait(waitSec, API_WAIT_MAX_S);
    const headerIdem = checkIdempotencyKey(idempotencyKey);
    const { norm, requestId } = parseExtendBody(raw);
    if (headerIdem !== null && requestId !== null && headerIdem !== requestId) {
      throw invalid('`request_id` does not match Idempotency-Key; send only one.', 'request_id');
    }
    const idem = headerIdem ?? requestId;
    const fp = fingerprint({ asset_id: assetId, ...norm });
    const crid = `api:${ctx.id}:${idem ?? randomUUID()}`;

    if (idem) {
      const replayed = this.replayChain(crid, fp, ctx);
      if (replayed) return replayed;
    }

    const own =
      this.d.store.assetOwner(assetId) === ctx.id ? this.d.studio.getAsset(assetId) : null;
    if (!own) {
      throw new ApiError(404, 'not_found', 'Output asset not found for this key.');
    }

    return this.startChain(ctx, assetId, norm, fp, crid, idem, waitS, signal);
  }

  getConversation(ctx: KeyCtx, convId: string) {
    this.requireScope(ctx, 'read');
    const conv = this.d.studio.store.museConversationById(convId);
    if (!conv) {
      throw new ApiError(404, 'not_found', 'Conversation not found for this key.');
    }
    if (conv.kind === 'chat') {
      if (conv.ownerApiKeyId !== ctx.id) {
        throw new ApiError(404, 'not_found', 'Conversation not found for this key.');
      }
      const turns = this.d.studio.store
        .jobsForConversation(convId)
        .filter((j) => j.apiKeyId === ctx.id)
        .sort((x, y) => x.seq - y.seq);
      const tip = conv.tipAssetId ? this.d.studio.getAsset(conv.tipAssetId) : null;
      const video =
        tip && tip.kind === 'video' && this.d.store.assetOwner(tip.id) === ctx.id
          ? this.videoHead(ctx, conv, tip)
          : null;
      return {
        conversation_id: conv.id,
        account: this.accountAlias(conv.accountId),
        kind: 'chat' as const,
        busy: Boolean(conv.busyJobId || conv.reservedChainId || conv.unresolvedJobId),
        turns: turns.map((j) => ({
          job_id: j.id,
          operation:
            j.operation === 'extend'
              ? ('extend' as const)
              : j.kind === 'chat'
                ? ('chat' as const)
                : ('generate' as const),
          status: apiStatus(j.state),
          created_at: iso(j.createdAt)
        })),
        video
      };
    }

    const { row, tip } = this.ownMediaConversation(ctx, convId);
    return {
      conversation_id: row.id,
      site: 'muse' as const,
      ...this.videoHead(ctx, row, tip)
    };
  }

  async extendFromConversation(
    ctx: KeyCtx,
    convId: string,
    body: Record<string, unknown>,
    idempotencyKey?: string | null,
    waitSec?: number,
    signal?: AbortSignal
  ): Promise<{ replayed: boolean; chain: ApiChain; jobs: ApiJob[] }> {
    this.requireScope(ctx, 'generate');
    const raw = assertPlainObject(body ?? {});
    const waitS = clampWait(waitSec, API_WAIT_MAX_S);
    const headerIdem = checkIdempotencyKey(idempotencyKey);
    const { norm, requestId } = parseExtendBody(raw);
    if (headerIdem !== null && requestId !== null && headerIdem !== requestId) {
      throw invalid('`request_id` does not match Idempotency-Key; send only one.', 'request_id');
    }
    const idem = headerIdem ?? requestId;
    const fp = fingerprint({ conversation_id: convId, ...norm });
    const crid = `api:${ctx.id}:${idem ?? randomUUID()}`;

    if (idem) {
      const replayed = this.replayChain(crid, fp, ctx);
      if (replayed) return replayed;
    }

    const { row, tip } = this.ownMediaConversation(ctx, convId);
    if (row.unresolvedJobId || row.reservedChainId) {
      throw new ApiError(
        409,
        'conversation_busy',
        'Conversation already has an active extend chain or unresolved step.'
      );
    }
    return this.startChain(ctx, tip.id, norm, fp, crid, idem, waitS, signal);
  }

  async getExtendChain(
    ctx: KeyCtx,
    chainId: string,
    waitSec?: number,
    signal?: AbortSignal,
    opts?: { until?: 'change' | 'settled' }
  ): Promise<ApiChain> {
    this.requireScope(ctx, 'read');
    this.ownChain(ctx, chainId);
    const waitS = clampWait(waitSec, API_WAIT_MAX_S);
    if (waitS > 0) {
      const read = (): ExtendChainView => this.d.studio.getChainDetail(chainId).chain;
      const start = read();
      const done =
        opts?.until === 'settled'
          ? (c: ExtendChainView) => chainSettled(c.status)
          : (c: ExtendChainView) =>
              chainSettled(c.status) || c.status !== start.status || c.stepsDone !== start.stepsDone;
      if (!done(start)) {
        await this.waitUntil(
          ctx,
          waitS,
          read,
          done,
          (changedJobId) => this.d.studio.store.getJob(changedJobId)?.chainId === chainId,
          signal
        );
      }
    }
    return this.chainView(chainId, ctx);
  }

  cancelExtendChain(ctx: KeyCtx, chainId: string): ApiChain {
    this.requireScope(ctx, 'generate');
    this.ownChain(ctx, chainId);
    try {
      this.d.studio.cancelChain(chainId);
    } catch (e) {
      if (e instanceof StudioCommandError) {
        throw new ApiError(409, 'chain_not_cancellable', e.message);
      }
      throw e;
    }
    return this.chainView(chainId, ctx);
  }

  // ------------------------------------------------------------------ private helpers

  private subjectOf(keyId: string): { scope: ApiScope } | null {
    if (this.d.subject) return this.d.subject(keyId);
    const row = this.d.store.getKey(keyId);
    if (row && row.revokedAt === null) return { scope: row.scope };
    if (this.d.isKeyActive(keyId)) return { scope: 'read' };
    return null;
  }

  private mayReadAsset(assetId: string, who: { id: string; scope: ApiScope }): boolean {
    return (
      this.d.store.assetOwner(assetId) === who.id ||
      (this.d.taskFileVisible?.(assetId, who) ?? false)
    );
  }

  private accountAlias(accountId: string | null): string | null {
    if (!accountId) return null;
    return this.d.accounts().find((a) => a.id === accountId)?.alias ?? null;
  }

  private resolveAccount(aliasOrId: string): string {
    if (aliasOrId.toLowerCase() === 'auto') return 'auto';
    const want = aliasOrId.trim().toLowerCase();
    const all = this.d.accounts();
    const hit =
      all.find((a) => a.id === aliasOrId.trim()) ??
      all.find((a) => a.alias.toLowerCase() === want);
    if (!hit) {
      throw new ApiError(
        400,
        'invalid_request',
        `Account "${aliasOrId}" was not found; use "auto" or a valid account alias.`,
        { errors: [{ path: 'account', message: 'Not found' }] }
      );
    }
    return hit.id;
  }

  private async referenceFromOwnAsset(ctx: KeyCtx, assetId: string) {
    const a = this.d.studio.getAsset(assetId);
    if (!a || this.d.store.assetOwner(assetId) !== ctx.id) {
      throw new ApiError(
        400,
        'invalid_request',
        'Reference asset was not found among this key outputs.',
        { errors: [{ path: 'reference_asset_id', message: 'Not found' }] }
      );
    }
    if (a.trashedAt || a.missing) {
      throw new ApiError(410, 'asset_gone', 'Reference asset was moved or deleted from disk.');
    }
    try {
      return await this.d.studio.referenceFromAsset(assetId);
    } catch (e) {
      if (e instanceof StudioCommandError) throw new ApiError(400, 'invalid_request', e.message);
      throw e;
    }
  }

  private ownJob(ctx: KeyCtx, jobId: string): JobRow {
    const j = this.d.studio.store.getJob(jobId);
    if (!j || j.apiKeyId !== ctx.id) {
      throw new ApiError(404, 'not_found', 'Job not found for this key.');
    }
    return j;
  }

  private ownChain(ctx: KeyCtx, chainId: string) {
    const c = this.d.studio.store.getChain(chainId);
    if (!c || c.apiKeyId !== ctx.id) {
      throw new ApiError(404, 'not_found', 'Extend chain not found for this key.');
    }
    return c;
  }

  private ownMediaConversation(ctx: KeyCtx, convId: string) {
    const row = this.d.studio.store.museConversationById(convId);
    const tip = row?.tipAssetId ? this.d.studio.getAsset(row.tipAssetId) : null;
    if (!row || !tip || this.d.store.assetOwner(tip.id) !== ctx.id) {
      throw new ApiError(404, 'not_found', 'Conversation not found for this key.');
    }
    return { row, tip };
  }

  private conversationOfAsset(a: AssetRecord): string | null {
    if (a.kind !== 'video' || !a.remoteSourceId) return null;
    const rs = this.d.studio.store.getRemoteSource(a.remoteSourceId);
    if (!rs?.museSource?.conversation) return null;
    return (
      this.d.studio.store.museConversation(rs.ownerAccountId, rs.museSource.conversation)?.id ??
      null
    );
  }

  private videoHead(
    ctx: KeyCtx,
    row: { reservedChainId: string | null; unresolvedJobId: string | null },
    tip: AssetRecord
  ) {
    const chain = row.reservedChainId ? this.d.studio.store.getChain(row.reservedChainId) : null;
    const pending = row.unresolvedJobId ? this.d.studio.store.getJob(row.unresolvedJobId) : null;
    const owner = tip.sourceOwnerId
      ? (this.d.accounts().find((a) => a.id === tip.sourceOwnerId) ?? null)
      : null;
    const info = museExtendEligibility(tip, owner);
    const status: 'ready' | 'busy' | 'needs_review' =
      pending?.state === 'needs_review'
        ? 'needs_review'
        : row.unresolvedJobId || row.reservedChainId
          ? 'busy'
          : 'ready';
    const busyReason =
      status === 'needs_review'
        ? 'An extend step is waiting for human review in RJ Musmul.'
        : status === 'busy'
          ? 'An extend chain is currently running in this conversation.'
          : null;
    return {
      status,
      can_extend: status === 'ready' && Boolean(info?.ok),
      reason: busyReason ?? (info?.ok ? info.waitNote : (info?.reason ?? 'Video cannot be extended.')),
      active_chain_id: chain && chain.apiKeyId === ctx.id ? chain.id : null,
      latest_output: this.outputView(tip, ctx)
    };
  }

  private outputView(a: AssetRecord, ctx: KeyCtx): ApiOutput {
    const available = !a.trashedAt && !a.missing;
    const link = available ? this.assetDownloadLink(ctx.base, a.id, ctx.id) : null;
    return {
      asset_id: a.id,
      kind: a.kind,
      mime: a.mime,
      filename: a.filename ?? null,
      width: a.width,
      height: a.height,
      duration_ms: a.durationMs,
      bytes: a.bytes,
      sha256: a.sha256,
      download_url: link?.url ?? null,
      download_expires_at: link ? new Date(link.expiresAt * 1000).toISOString() : null,
      available,
      conversation_id: this.conversationOfAsset(a)
    };
  }

  private jobView(j: JobRow, ctx: KeyCtx): ApiJob {
    const assets = this.d.studio.store.assetsForJob(j.id);
    const failed = j.state === 'failed';
    const cancelledNote = j.state === 'cancelled' ? j.errorMessage : null;
    const convFromAsset = assets.map((a) => this.conversationOfAsset(a)).find((c) => Boolean(c)) ?? null;
    const hasResult =
      ((j.kind === 'chat' || j.choices.length > 0) && j.state === 'completed') ||
      (j.resultText !== null && (j.state === 'needs_review' || j.state === 'failed'));

    return {
      id: j.id,
      kind: j.kind,
      mode: j.mode,
      prompt: j.prompt,
      status: apiStatus(j.state),
      state: j.state,
      label: JOB_LABEL[j.state],
      account: this.accountAlias(j.accountId),
      error:
        failed && j.errorClass
          ? { code: j.errorClass, message: j.errorMessage || ERROR_LABEL[j.errorClass] }
          : null,
      note:
        cancelledNote ??
        (j.state === 'needs_review'
          ? 'Waiting for human review in RJ Musmul.'
          : j.state === 'retry_wait'
            ? j.errorMessage
            : null),
      needs_human: j.state === 'needs_review',
      created_at: iso(j.createdAt)!,
      updated_at: iso(j.updatedAt)!,
      completed_at: iso(j.completedAt),
      version: j.rev,
      site: 'muse',
      operation: j.operation,
      source_asset_id: j.sourceAssetId,
      chain_id: j.chainId,
      step: j.stepIndex,
      outputs: assets.map((a) => this.outputView(a, ctx)),
      path: j.submitIntentAt !== null || j.state === 'completed' ? 'http' : null,
      conversation_id: j.conversationId ?? convFromAsset,
      result: hasResult
        ? {
            text: publicMuseText(j.resultText ?? ''),
            text_truncated: Boolean(j.resultTextTruncated),
            choices: j.choices ?? []
          }
        : null,
      warnings: j.outputsTruncated ? ['outputs_truncated'] : []
    };
  }

  private chainView(chainId: string, ctx: KeyCtx): ApiChain {
    const detail = this.d.studio.getChainDetail(chainId);
    const c = detail.chain;
    const rootAsset = detail.root;
    const convId = rootAsset ? this.conversationOfAsset(rootAsset) : null;
    const latest =
      c.stepsDone > 0 && c.lastAssetId ? this.d.studio.getAsset(c.lastAssetId) : null;
    return {
      id: c.id,
      site: 'muse',
      conversation_id: convId,
      status: c.status,
      stop_reason: c.reason,
      mode: c.mode,
      directive: c.directive,
      plan: c.plan.type === 'steps' ? { times: c.plan.value } : { target_seconds: c.plan.value },
      max_steps: c.maxSteps,
      steps_done: c.stepsDone,
      account: this.accountAlias(c.accountId),
      source_asset_id: c.rootAssetId,
      created_at: iso(c.createdAt)!,
      updated_at: iso(c.updatedAt)!,
      version: c.rev,
      steps: detail.steps.map((s) => {
        const asset = s.assetId ? this.d.studio.getAsset(s.assetId) : null;
        return {
          step: s.step,
          job_id: s.jobId,
          status: apiStatus(s.state),
          state: s.state,
          duration_ms: asset?.durationMs ?? s.durationMs ?? null,
          output: asset ? this.outputView(asset, ctx) : null
        };
      }),
      latest_output: latest ? this.outputView(latest, ctx) : null
    };
  }

  private idempotencyConflict(): ApiError {
    return new ApiError(
      422,
      'idempotency_conflict',
      'Idempotency-Key was already used for a different request; generate a new key for new input.'
    );
  }

  private replayJobs(crid: string, fp: string, ctx: KeyCtx): ApiJob[] | null {
    const existing = this.d.studio.store.jobsByClientRequest(crid);
    if (!existing.length) return null;
    if (existing.some((j) => j.apiKeyId !== ctx.id || j.apiFingerprint !== fp)) {
      throw this.idempotencyConflict();
    }
    const saved = this.d.store.getReply(crid);
    if (saved) {
      try {
        return JSON.parse(saved) as ApiJob[];
      } catch {
        // Fall back to fresh view.
      }
    }
    return existing.map((j) => this.jobView(j, ctx));
  }

  private replayChain(
    crid: string,
    fp: string,
    ctx: KeyCtx
  ): { replayed: boolean; chain: ApiChain; jobs: ApiJob[] } | null {
    const existing = this.d.studio.store.chainByClientRequest(crid);
    if (!existing) return null;
    if (existing.apiKeyId !== ctx.id || existing.apiFingerprint !== fp) {
      throw this.idempotencyConflict();
    }
    const saved = this.d.store.getReply(crid);
    if (saved) {
      try {
        return { replayed: true, ...(JSON.parse(saved) as { chain: ApiChain; jobs: ApiJob[] }) };
      } catch {
        // Fall back to fresh view.
      }
    }
    return {
      replayed: true,
      chain: this.chainView(existing.id, ctx),
      jobs: this.d.studio.store
        .jobsForChain(existing.id)
        .slice(0, 1)
        .map((j) => this.jobView(j, ctx))
    };
  }

  private async startChain(
    ctx: KeyCtx,
    assetId: string,
    norm: NormalisedExtend,
    fp: string,
    crid: string,
    idem: string | null,
    waitS: number,
    signal?: AbortSignal
  ): Promise<{ replayed: boolean; chain: ApiChain; jobs: ApiJob[] }> {
    if (this.d.store.countUnfinished(ctx.id) + 1 > API_UNFINISHED_PER_KEY) {
      throw new ApiError(
        429,
        'queue_full',
        `Key already has ${API_UNFINISHED_PER_KEY} unfinished jobs; wait for some to finish before queueing more.`,
        { retryAfter: 60 }
      );
    }

    let r: ReturnType<StudioCoordinator['startExtend']>;
    try {
      r = this.d.studio.startExtend({
        assetId,
        mode: norm.mode,
        directive: norm.directive,
        plan: norm.plan,
        clientRequestId: crid,
        api: { keyId: ctx.id, fingerprint: fp }
      });
    } catch (e) {
      if (e instanceof StudioCommandError) {
        if (e.code === 'not_found') throw new ApiError(404, 'not_found', e.message);
        if (e.code === 'not_extendable') throw new ApiError(409, 'source_not_extendable', e.message);
        if (e.code === 'conversation_busy') throw new ApiError(409, 'conversation_busy', e.message);
        if (e.code === 'capability') throw new ApiError(422, 'capability_unavailable', e.message);
        throw new ApiError(400, 'invalid_request', e.message);
      }
      throw e;
    }

    if (r.replayed && this.d.studio.store.getChain(r.chain.id)?.apiFingerprint !== fp) {
      throw this.idempotencyConflict();
    }

    const initialOut = {
      chain: this.chainView(r.chain.id, ctx),
      jobs: r.jobIds.map((id) => this.jobView(this.d.studio.store.getJob(id)!, ctx))
    };
    if (idem) {
      this.d.store.saveReply(crid, JSON.stringify(initialOut), this.now());
    }

    if (!r.replayed && waitS > 0 && !chainSettled(initialOut.chain.status)) {
      await this.waitUntil(
        ctx,
        waitS,
        () => this.d.studio.getChainDetail(r.chain.id).chain,
        (c) => chainSettled(c.status),
        (changedId) => this.d.studio.store.getJob(changedId)?.chainId === r.chain.id,
        signal
      );
      return {
        replayed: false,
        chain: this.chainView(r.chain.id, ctx),
        jobs: this.d.studio.store
          .jobsForChain(r.chain.id)
          .map((j) => this.jobView(j, ctx))
      };
    }

    return { replayed: r.replayed, ...initialOut };
  }

  private waitUntil<T>(
    ctx: KeyCtx,
    seconds: number,
    read: () => T,
    done: (t: T) => boolean,
    matches: (jobId: string) => boolean,
    signal?: AbortSignal
  ): Promise<T> {
    const mine = this.waitsByKey.get(ctx.id) ?? 0;
    if (mine >= API_WAITS_PER_KEY || this.waitsTotal >= API_WAITS_TOTAL) {
      throw new ApiError(
        429,
        'too_many_waits',
        `At most ${API_WAITS_PER_KEY} concurrent waits per key; retry shortly.`,
        { retryAfter: 2 }
      );
    }
    if (signal?.aborted) return Promise.resolve(read());
    this.waitsByKey.set(ctx.id, mine + 1);
    this.waitsTotal += 1;

    return new Promise<T>((resolve) => {
      let finished = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => void) | null = null;

      const finish = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (pollTimer) clearInterval(pollTimer);
        unsubscribe?.();
        signal?.removeEventListener('abort', finish);
        const left = (this.waitsByKey.get(ctx.id) ?? 1) - 1;
        if (left <= 0) this.waitsByKey.delete(ctx.id);
        else this.waitsByKey.set(ctx.id, left);
        this.waitsTotal -= 1;
        resolve(read());
      };

      const check = (): void => {
        if (!finished && done(read())) finish();
      };

      if (this.d.subscribeJobChanged) {
        unsubscribe = this.d.subscribeJobChanged((jobId) => {
          if (matches(jobId)) setImmediate(check);
        });
      } else {
        pollTimer = setInterval(check, 100);
        pollTimer.unref?.();
      }

      const timer = setTimeout(finish, seconds * 1000);
      timer.unref?.();
      signal?.addEventListener('abort', finish, { once: true });
      check();
    });
  }
}

// ------------------------------------------------------------------ StaffApi

export interface StaffApiDeps {
  employees: EmployeeService;
  tasks: TaskService;
  studio: StudioCoordinator;
  accounts: () => ApiAccountSummary[];
  signingSecret: () => string;
  isKeyActive: (keyId: string) => boolean;
  now?: () => number;
  subject?: (id: string) => { scope: ApiScope } | null;
}

const EMPLOYEE_CREATE_KEYS = new Set([
  'name',
  'handle',
  'description',
  'avatar',
  'swap_mode',
  'auto_swap',
  'account'
]);

const EMPLOYEE_UPDATE_KEYS = new Set([
  'name',
  'handle',
  'description',
  'avatar',
  'swap_mode',
  'auto_swap'
]);

const TASK_CREATE_KEYS = new Set([
  'employee',
  'prompt',
  'title',
  'autonomous',
  'request_id'
]);

export function mapStaffError(e: unknown): ApiError | null {
  if (e instanceof ApiError) return e;
  if (!(e instanceof WorkforceCommandError)) return null;
  const m = e.message;
  switch (e.code) {
    case 'not_found':
      return new ApiError(404, 'not_found', m);
    case 'busy':
      return new ApiError(409, 'employee_busy', m, { retryAfter: 5 });
    case 'conflict':
      return new ApiError(409, 'conflict', m);
    case 'idempotency_conflict':
      return new ApiError(409, 'idempotency_conflict', m);
    case 'no_account':
      return new ApiError(409, 'no_account', m);
    case 'account':
      return new ApiError(409, 'account_unavailable', m);
    case 'confirm':
      return new ApiError(400, 'confirmation_required', m);
    case 'limit':
      return new ApiError(413, 'limit_exceeded', m);
    case 'muse':
    case 'mismatch':
      return new ApiError(502, 'account_unavailable', m);
    case 'cancelled':
      return new ApiError(409, 'conflict', m);
    case 'internal':
      return new ApiError(500, 'internal_error', m);
    default:
      return new ApiError(400, 'invalid_request', m);
  }
}

export class StaffApi {
  private readonly waitsByKey = new Map<string, number>();
  private waitsTotal = 0;

  constructor(private readonly d: StaffApiDeps) {}

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  private need(ctx: KeyCtx, scope: ApiScope): void {
    if (!scopeAllows(ctx.scope, scope)) {
      throw new ApiError(403, 'insufficient_scope', scopeRefusal(scope));
    }
  }

  private isStaff(ctx: KeyCtx): boolean {
    return scopeAllows(ctx.scope, 'staff');
  }

  private viewer(ctx: KeyCtx): Viewer {
    return { keyId: ctx.id, staff: this.isStaff(ctx) };
  }

  private giver(ctx: KeyCtx): Giver {
    return { id: ctx.id, label: ctx.name };
  }

  private run<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      throw mapStaffError(e) ?? e;
    }
  }

  private async runAsync<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw mapStaffError(e) ?? e;
    }
  }

  private employeeId(ref: unknown): string {
    const e = typeof ref === 'string' && ref.trim() ? this.d.employees.resolve(ref.trim()) : null;
    if (!e) throw new ApiError(404, 'not_found', 'Employee not found.');
    return e.id;
  }

  private accountAlias(accountId: string | null): string | null {
    if (!accountId) return null;
    return this.d.accounts().find((a) => a.id === accountId)?.alias ?? null;
  }

  private accountId(ref: string): string {
    const want = ref.trim();
    const key = want.toLowerCase();
    const all = this.d.accounts();
    const hit =
      all.find((a) => a.id === want) ?? all.find((a) => a.alias.toLowerCase() === key);
    if (!hit) throw new ApiError(404, 'not_found', 'Account not found.');
    return hit.id;
  }

  private assetLink(base: string, assetId: string, keyId: string): { url: string; expiresAt: number } {
    const exp = Math.floor(this.now() / 1000) + API_SIGNED_URL_TTL_S;
    const sig = signDownloadToken(this.d.signingSecret(), {
      kind: 'asset',
      targetId: assetId,
      keyId,
      exp
    });
    const cleanBase = base.replace(/\/+$/, '');
    return {
      url: `${cleanBase}/v1/assets/${encodeURIComponent(assetId)}/content?sig=${encodeURIComponent(sig)}`,
      expiresAt: exp
    };
  }

  waitsInFlight(): number {
    return this.waitsTotal;
  }

  taskFileVisible(assetId: string, who: { id: string; scope: ApiScope }): boolean {
    const a = this.d.studio.getAsset(assetId);
    if (!a?.jobId) return false;
    return (
      this.d.tasks.taskOfJob(a.jobId, {
        keyId: who.id,
        staff: scopeAllows(who.scope, 'staff')
      }) !== null
    );
  }

  // ------------------------------------------------------------------ view builders

  private employeeItem(
    v: EmployeeView,
    staff: boolean,
    full = false,
    viewer: Viewer | null = null
  ) {
    const current = staff ? v.currentTask : viewer ? this.d.tasks.currentFor(v.id, viewer) : null;
    const base = {
      id: v.id,
      handle: v.handle,
      name: v.name,
      description: v.description,
      avatar: v.avatar,
      status: v.status,
      label: EMPLOYEE_STATUS_LABEL[v.status],
      has_account: v.accountId !== null,
      open_tasks: v.openTasks,
      running_tasks: v.runningTasks,
      current_task: current
        ? { id: current.code, title: current.title, status: current.state }
        : null,
      last_backup_at: iso(v.syncedAt),
      created_at: iso(v.createdAt),
      updated_at: iso(v.updatedAt),
      version: v.rev
    };
    if (!staff) return base;
    const staffFields = {
      ...base,
      account: v.accountAlias,
      account_trouble: v.accountTrouble,
      suggested_account: v.suggestion
        ? { alias: v.suggestion.alias, reason: v.suggestion.reason }
        : null,
      swap_mode: v.swapMode,
      auto_swap: v.autoSwap,
      files: v.fileCount,
      bytes: v.totalBytes,
      backup_error: v.syncError ? { message: v.syncError, at: iso(v.syncErrorAt) } : null,
      progress: v.progress
        ? {
            kind: v.progress.kind,
            step: v.progress.step ?? null,
            done: v.progress.done,
            total: v.progress.total
          }
        : null
    };
    if (!full) return staffFields;
    return {
      ...staffFields,
      skills: this.d.employees.skills(v.id).map((s) => ({
        dir: s.dir,
        name: s.name,
        description: s.description,
        path: s.path,
        files: s.files
      })),
      skipped_files: v.skipped.map((s) => ({
        path: s.path,
        bytes: s.size,
        reason: s.reason,
        label: SKIP_REASON_LABEL[s.reason]
      }))
    };
  }

  private fileItem(f: FileView) {
    return {
      path: f.path,
      bytes: f.size,
      sha256: f.sha256,
      group: f.group,
      editable: f.restorable
    };
  }

  private snapshotItem(s: SnapshotInfo) {
    return {
      id: s.id,
      reason: s.reason,
      account: s.accountAlias,
      files: s.fileCount,
      bytes: s.totalBytes,
      created_at: iso(s.createdAt)
    };
  }

  private swapItem(s: Swap) {
    return {
      id: s.id,
      from_account: s.fromAlias,
      to_account: s.toAlias,
      mode: s.mode,
      reason: s.reason,
      reason_label: SWAP_REASON_LABEL[s.reason],
      status: s.state,
      label: SWAP_STATE_LABEL[s.state],
      step: s.step,
      step_label: s.step >= 1 && s.step <= SWAP_STEPS.length ? SWAP_STEPS[s.step - 1] : null,
      files_written: s.written,
      files_deleted: s.deleted,
      files_matched: s.matched,
      files_kept: s.kept,
      error: s.error ? { message: s.error, path: s.errorPath } : null,
      started_at: iso(s.startedAt),
      ended_at: iso(s.endedAt),
      undone_at: iso(s.undoneAt)
    };
  }

  private taskFileLinks(files: TaskFileView[], ctx: KeyCtx): ApiTaskFile[] {
    return files.map((f) => {
      const a = this.d.studio.getAsset(f.id);
      const ok = Boolean(a && !a.trashedAt && !a.missing);
      const link = ok ? this.assetLink(ctx.base, f.id, ctx.id) : null;
      return {
        asset_id: f.id,
        name: f.name,
        mime: f.mime,
        bytes: f.bytes,
        kind: f.kind,
        download_url: link?.url ?? null,
        download_expires_at: link ? new Date(link.expiresAt * 1000).toISOString() : null
      };
    });
  }

  private taskItem(t: Task, ctx: KeyCtx): ApiTask {
    const out: ApiTask = {
      id: t.code,
      employee: { id: t.employeeId, handle: t.employeeHandle, name: t.employeeName },
      title: t.title,
      status: t.state,
      label: TASK_LABEL[t.state],
      note: t.note,
      error: t.error ? { message: t.error } : null,
      turn_count: t.turnCount,
      autonomous: Boolean(t.autonomous),
      auto_reply_count: t.autoReplyCount ?? 0,
      given_by: t.ownerLabel,
      actions: [...taskActions(t.state)],
      created_at: iso(t.createdAt),
      updated_at: iso(t.updatedAt),
      started_at: iso(t.startedAt),
      ended_at: iso(t.endedAt),
      version: t.rev
    };
    if (this.isStaff(ctx)) {
      out.account = this.accountAlias(t.accountId);
    }
    return out;
  }

  private taskFull(detail: TaskDetail, ctx: KeyCtx): ApiTask {
    const staff = this.isStaff(ctx);
    const turns = detail.turns.map((turn) => {
      const row: NonNullable<ApiTask['turns']>[number] = {
        no: turn.no,
        origin: turn.origin ?? 'user',
        message: turn.message,
        status: turn.state,
        new_conversation: turn.carried,
        error: turn.error,
        created_at: iso(turn.createdAt),
        started_at: iso(turn.startedAt),
        ended_at: iso(turn.endedAt),
        answer: turn.answer
          ? {
              text: publicMuseText(turn.answer.text),
              truncated: turn.answer.truncated,
              choices: turn.answer.choices ?? []
            }
          : null,
        files: this.taskFileLinks(turn.files, ctx)
      };
      if (staff) {
        row.account = this.accountAlias(turn.accountId);
      }
      return row;
    });
    const last = turns[turns.length - 1];
    return {
      ...this.taskItem(detail.task, ctx),
      prompt: detail.task.prompt,
      result:
        last && last.status === 'done' && last.answer
          ? {
              text: last.answer.text,
              truncated: last.answer.truncated,
              choices: last.answer.choices,
              files: last.files
            }
          : null,
      turns,
      events: detail.events.map((e) => ({
        at: iso(e.at),
        kind: e.kind,
        text: taskEventText(e.kind, e.data, { showAccounts: staff })
      }))
    };
  }

  private fullTask(code: unknown, ctx: KeyCtx): ApiTask {
    return this.taskFull(this.d.tasks.detail(code, this.viewer(ctx)), ctx);
  }

  // ------------------------------------------------------------------ employees: read

  listEmployees(ctx: KeyCtx) {
    this.need(ctx, 'read');
    const staff = this.isStaff(ctx);
    const viewer = this.viewer(ctx);
    return {
      employees: this.d.employees.list().map((v) => this.employeeItem(v, staff, false, viewer))
    };
  }

  getEmployee(ctx: KeyCtx, ref: string) {
    this.need(ctx, 'read');
    const id = this.employeeId(ref);
    return {
      employee: this.run(() =>
        this.employeeItem(this.d.employees.get(id), this.isStaff(ctx), true, this.viewer(ctx))
      )
    };
  }

  // ------------------------------------------------------------------ employees: staff management

  async createEmployee(ctx: KeyCtx, body: Record<string, unknown>) {
    this.need(ctx, 'staff');
    const raw = assertPlainObject(body);
    rejectUnknownKeys(raw, EMPLOYEE_CREATE_KEYS);
    const name = readRequiredString(raw, 'name');
    const handle = readOptionalString(raw, 'handle');
    const description = readOptionalString(raw, 'description');
    const avatar = readOptionalInt(raw, 'avatar');
    const swapMode = readOptionalString(raw, 'swap_mode');
    if (swapMode !== undefined && !APPLY_MODES.includes(swapMode as ApplyMode)) {
      throw invalid('`swap_mode` must be "merge" or "clean".', 'swap_mode');
    }
    const autoSwap = readOptionalBool(raw, 'auto_swap');
    const account = readOptionalString(raw, 'account', { min: 1, max: 200 });

    const input = {
      name,
      handle,
      description,
      avatar,
      swapMode: swapMode as ApplyMode | undefined,
      autoSwap
    };
    const v = await this.runAsync(async () =>
      account === undefined
        ? this.d.employees.create(input)
        : this.d.employees.createFromAccount({ ...input, accountId: this.accountId(account) })
    );
    return { employee: this.employeeItem(v, true, true) };
  }

  updateEmployee(ctx: KeyCtx, ref: string, body: Record<string, unknown>) {
    this.need(ctx, 'staff');
    const raw = assertPlainObject(body);
    rejectUnknownKeys(raw, EMPLOYEE_UPDATE_KEYS);
    const name = readOptionalString(raw, 'name');
    const handle = readOptionalString(raw, 'handle');
    const description = readOptionalString(raw, 'description');
    const avatar = readOptionalInt(raw, 'avatar');
    const swapMode = readOptionalString(raw, 'swap_mode');
    if (swapMode !== undefined && !APPLY_MODES.includes(swapMode as ApplyMode)) {
      throw invalid('`swap_mode` must be "merge" or "clean".', 'swap_mode');
    }
    const autoSwap = readOptionalBool(raw, 'auto_swap');
    const id = this.employeeId(ref);
    const v = this.run(() =>
      this.d.employees.update(id, {
        name,
        handle,
        description,
        avatar,
        swapMode: swapMode as ApplyMode | undefined,
        autoSwap
      })
    );
    return { employee: this.employeeItem(v, true, true) };
  }

  deleteEmployee(ctx: KeyCtx, ref: string, confirmName: string) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    this.run(() => this.d.employees.remove(id, confirmName));
    return { deleted: true, id };
  }

  async syncEmployee(ctx: KeyCtx, ref: string) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    const r = await this.runAsync(() => this.d.employees.sync(id));
    return {
      changed: r.changed,
      changed_files: r.changedFiles,
      files: r.files,
      files_read: r.read,
      snapshot_id: r.snapshotId,
      employee: this.employeeItem(this.d.employees.get(id), true)
    };
  }

  listFiles(ctx: KeyCtx, ref: string) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    return { files: this.run(() => this.d.employees.files(id)).map((f) => this.fileItem(f)) };
  }

  readFile(
    ctx: KeyCtx,
    ref: string,
    filePath: string
  ): { path: string; bytes: Buffer; sha256: string; size: number } {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    if (typeof filePath !== 'string' || !filePath) {
      throw invalid('Missing file path.', 'path');
    }
    return this.run(() => this.d.employees.readFile(id, filePath));
  }

  async writeFile(
    ctx: KeyCtx,
    ref: string,
    filePath: string,
    input: { text?: string; base64?: string; rawBytes?: Uint8Array }
  ) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    if (typeof filePath !== 'string' || !filePath) {
      throw invalid('Missing file path.', 'path');
    }
    const provided =
      Number(input.text !== undefined) +
      Number(input.base64 !== undefined) +
      Number(input.rawBytes !== undefined);
    if (provided !== 1) {
      throw invalid('Provide exactly one of `text`, `base64`, or raw file bytes.', 'body');
    }
    let bytes: Uint8Array;
    if (input.rawBytes !== undefined) {
      bytes = input.rawBytes;
    } else if (input.text !== undefined) {
      if (typeof input.text !== 'string') throw invalid('`text` must be a string.', 'text');
      bytes = Buffer.from(input.text, 'utf8');
    } else {
      if (typeof input.base64 !== 'string') throw invalid('`base64` must be a string.', 'base64');
      const cleaned = input.base64.replace(/\s+/g, '');
      if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
        throw invalid('`base64` is not valid base64.', 'base64');
      }
      bytes = Buffer.from(cleaned, 'base64');
    }
    if (bytes.length > PROFILE_FILE_MAX) {
      throw new ApiError(
        413,
        'upload_too_large',
        `Profile file exceeds maximum size of ${PROFILE_FILE_MAX / 1024 / 1024} MiB.`
      );
    }

    const f = await this.runAsync(() => this.d.employees.writeFile(id, filePath, bytes));
    const latestSnap = this.d.employees.snapshots(id)[0]?.id ?? null;
    return { file: this.fileItem(f), snapshot_id: latestSnap };
  }

  listSnapshots(ctx: KeyCtx, ref: string) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    return {
      snapshots: this.run(() => this.d.employees.snapshots(id)).map((s) => this.snapshotItem(s))
    };
  }

  async restoreSnapshot(ctx: KeyCtx, ref: string, snapshotId: string) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    const v = await this.runAsync(() => this.d.employees.restore(id, snapshotId));
    return { employee: this.employeeItem(v, true, true) };
  }

  // ------------------------------------------------------------------ accounts & swaps

  listAccounts(ctx: KeyCtx) {
    this.need(ctx, 'staff');
    return {
      accounts: this.d.accounts().map((a) => {
        const owner = this.d.employees.ownerOf(a.id);
        const mediaWhenStaffed = Boolean(a.mediaWhenStaffed);
        return {
          id: a.id,
          alias: a.alias,
          group: ACCOUNT_GROUP[a.state],
          state: a.state,
          employee: owner ? { id: owner.id, handle: owner.handle, name: owner.name } : null,
          available: !owner && a.state === 'ready' && !a.quotaBlocked,
          media_rotation: !owner || mediaWhenStaffed,
          media_when_staffed: mediaWhenStaffed,
          max_concurrent: a.maxConcurrent ?? 10
        };
      })
    };
  }

  async setAccount(
    ctx: KeyCtx,
    ref: string,
    accountRef: string | null,
    mode?: 'merge' | 'clean'
  ) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    if (accountRef === null) {
      const v = await this.runAsync(() => this.d.employees.detach(id));
      return { employee: this.employeeItem(v, true, true) };
    }
    if (typeof accountRef !== 'string' || !accountRef.trim()) {
      throw invalid('`account` must be an account alias/id or null.', 'account');
    }
    if (mode !== undefined && !APPLY_MODES.includes(mode)) {
      throw invalid('`mode` must be "merge" or "clean".', 'mode');
    }
    const to = this.accountId(accountRef);
    const swap = await this.runAsync(() => this.d.employees.swap(id, to, { mode }));
    return this.swapResult(swap);
  }

  listSwaps(ctx: KeyCtx, ref: string) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    return { swaps: this.run(() => this.d.employees.swaps(id)).map((s) => this.swapItem(s)) };
  }

  private ownSwap(employeeId: string, swapId: string): void {
    if (!this.d.employees.swaps(employeeId).some((s) => s.id === swapId)) {
      throw new ApiError(404, 'not_found', 'Swap record not found for this employee.');
    }
  }

  async retrySwap(ctx: KeyCtx, ref: string, swapId: string) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    this.run(() => this.ownSwap(id, swapId));
    return this.swapResult(await this.runAsync(() => this.d.employees.retrySwap(swapId)));
  }

  async undoSwap(ctx: KeyCtx, ref: string, swapId: string) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    this.run(() => this.ownSwap(id, swapId));
    return this.swapResult(await this.runAsync(() => this.d.employees.undoSwap(swapId)));
  }

  private swapResult(swap: Swap) {
    return {
      swap: this.swapItem(swap),
      employee: this.employeeItem(this.d.employees.get(swap.employeeId), true)
    };
  }

  // ------------------------------------------------------------------ ZIP export & import

  createExportLink(ctx: KeyCtx, ref: string, snapshotId?: string | null) {
    this.need(ctx, 'staff');
    const id = this.employeeId(ref);
    const snapId = snapshotId || null;
    if (snapId) {
      this.run(() => this.d.employees.snapshot(id, snapId));
    }
    const exp = Math.floor(this.now() / 1000) + EXPORT_LINK_TTL_S;
    const sig = signDownloadToken(this.d.signingSecret(), {
      kind: 'export',
      targetId: id,
      keyId: ctx.id,
      snapshotId: snapId,
      exp
    });
    const cleanBase = ctx.base.replace(/\/+$/, '');
    const snapQuery = snapId ? `&snapshot=${encodeURIComponent(snapId)}` : '';
    const e = this.d.employees.get(id);
    return {
      download_url: `${cleanBase}/v1/employees/${encodeURIComponent(id)}/export?sig=${encodeURIComponent(sig)}${snapQuery}`,
      download_expires_at: new Date(exp * 1000).toISOString(),
      employee: { id: e.id, handle: e.handle, name: e.name },
      files: snapId ? this.d.employees.snapshot(id, snapId).fileCount : e.fileCount
    };
  }

  async exportZip(
    ref: string,
    auth: { ctx?: KeyCtx; sig?: string },
    snapshotId?: string | null,
    onVerified?: (keyId: string) => void
  ): Promise<{ fileName: string; bytes: Buffer; files: number; ageMs: number | null; keyId: string }> {
    let id: string;
    let resolvedSnap: string | null = snapshotId ?? null;
    let keyId: string;

    if (auth.ctx) {
      this.need(auth.ctx, 'staff');
      id = this.employeeId(ref);
      keyId = auth.ctx.id;
    } else if (auth.sig) {
      const bad = (): ApiError =>
        new ApiError(
          403,
          'download_expired',
          'Export download link is invalid or expired; request a new export link.'
        );
      const payload = verifyDownloadToken(
        this.d.signingSecret(),
        auth.sig,
        Math.floor(this.now() / 1000)
      );
      if (!payload || payload.kind !== 'export') throw bad();
      if (!this.d.isKeyActive(payload.keyId)) throw bad();
      if (this.d.subject) {
        const sub = this.d.subject(payload.keyId);
        if (!sub || !scopeAllows(sub.scope, 'staff')) throw bad();
      }
      const emp = this.d.employees.resolve(ref.trim());
      if (!emp || emp.id !== payload.targetId) throw bad();
      const tokenSnap = payload.snapshotId ?? null;
      if (snapshotId !== undefined && (snapshotId || null) !== tokenSnap) {
        throw bad();
      }
      id = emp.id;
      resolvedSnap = tokenSnap;
      keyId = payload.keyId;
    } else {
      throw new ApiError(401, 'invalid_api_key', 'Missing API key or signed export token.');
    }

    onVerified?.(keyId);

    const r = await this.runAsync(() => this.d.employees.exportZip(id, { snapshotId: resolvedSnap }));
    return {
      fileName: r.fileName,
      bytes: r.bytes,
      files: r.files,
      ageMs: r.ageMs,
      keyId
    };
  }

  importZip(ctx: KeyCtx, bytes: Uint8Array, name?: string | null) {
    this.need(ctx, 'staff');
    if (!bytes || bytes.length === 0) {
      throw invalid('ZIP body must not be empty.');
    }
    if (bytes.length > API_IMPORT_MAX_BYTES) {
      throw new ApiError(
        413,
        'upload_too_large',
        `ZIP exceeds maximum size of ${API_IMPORT_MAX_BYTES / 1024 / 1024} MiB.`
      );
    }
    const v = this.run(() => this.d.employees.importZip(bytes, name ? { name } : {}));
    return { employee: this.employeeItem(v, true, true) };
  }

  // ------------------------------------------------------------------ tasks

  listTasks(
    ctx: KeyCtx,
    query: {
      employee?: string | null;
      status?: string | null;
      before?: string | null;
      limit?: number | null;
    } = {}
  ) {
    this.need(ctx, 'read');
    let states: TaskState[] | undefined;
    if (query.status) {
      if (query.status === 'open') {
        states = [...TASK_OPEN];
      } else if ((TASK_STATES as readonly string[]).includes(query.status)) {
        states = [query.status as TaskState];
      } else {
        throw invalid(
          `\`status\` must be one of: ${[...TASK_STATES, 'open'].join(', ')}.`,
          'status'
        );
      }
    }
    if (query.before && parseTaskCode(query.before) === null) {
      throw invalid('`before` must be a valid task code such as V-0012.', 'before');
    }
    const limit = query.limit ?? API_LIST_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > API_LIST_MAX) {
      throw invalid(`\`limit\` must be an integer between 1 and ${API_LIST_MAX}.`, 'limit');
    }

    const rows = this.run(() =>
      this.d.tasks.list(
        {
          employee: query.employee || undefined,
          states,
          before: query.before || undefined,
          limit: limit + 1
        },
        this.viewer(ctx)
      )
    );
    const page = rows.slice(0, limit);
    return {
      tasks: page.map((t) => this.taskItem(t, ctx)),
      next_before: rows.length > limit && page.length ? taskCode(page[page.length - 1].seq) : null
    };
  }

  getTask(ctx: KeyCtx, code: string): { task: ApiTask } {
    this.need(ctx, 'read');
    return this.run(() => ({ task: this.fullTask(code, ctx) }));
  }

  async waitTask(
    ctx: KeyCtx,
    code: string,
    timeoutSec?: number,
    signal?: AbortSignal
  ): Promise<{ task: ApiTask; timed_out: boolean }> {
    this.need(ctx, 'read');
    const seconds = clampWait(timeoutSec ?? TASK_WAIT_DEFAULT_S, TASK_WAIT_MAX_S);
    const viewer = this.viewer(ctx);
    const first = this.run(() => this.d.tasks.get(code, viewer));

    if (!TASK_ENDED.has(first.state) && seconds > 0 && !signal?.aborted) {
      const mine = this.waitsByKey.get(ctx.id) ?? 0;
      if (mine >= TASK_WAITS_PER_KEY || this.waitsTotal >= TASK_WAITS_TOTAL) {
        throw new ApiError(
          429,
          'too_many_waits',
          `At most ${TASK_WAITS_PER_KEY} concurrent task waits per key; retry shortly.`,
          { retryAfter: 2 }
        );
      }
      this.waitsByKey.set(ctx.id, mine + 1);
      this.waitsTotal += 1;
      try {
        await this.d.tasks.wait(first.seq, seconds * 1000, viewer, signal);
      } finally {
        const left = (this.waitsByKey.get(ctx.id) ?? 1) - 1;
        if (left <= 0) this.waitsByKey.delete(ctx.id);
        else this.waitsByKey.set(ctx.id, left);
        this.waitsTotal -= 1;
      }
    }

    const task = this.run(() => this.fullTask(first.code, ctx));
    return { task, timed_out: !TASK_ENDED.has(task.status) };
  }

  async createTask(
    ctx: KeyCtx,
    body: Record<string, unknown>,
    idempotencyKey?: string | null,
    waitSec?: number,
    signal?: AbortSignal
  ): Promise<{ task: ApiTask; replayed: boolean; timed_out?: boolean }> {
    this.need(ctx, 'generate');
    const raw = assertPlainObject(body);
    rejectUnknownKeys(raw, TASK_CREATE_KEYS);
    const employee = readRequiredString(raw, 'employee', { min: 1, max: 200 });
    const prompt = readRequiredString(raw, 'prompt');
    const title = readOptionalString(raw, 'title');
    const autonomous = readOptionalBool(raw, 'autonomous');
    const headerIdem = checkIdempotencyKey(idempotencyKey);
    const bodyIdemRaw = readOptionalString(raw, 'request_id');
    const bodyIdem = bodyIdemRaw !== undefined ? checkIdempotencyKey(bodyIdemRaw) : null;
    if (headerIdem !== null && bodyIdem !== null && headerIdem !== bodyIdem) {
      throw invalid('`request_id` does not match Idempotency-Key; send only one.', 'request_id');
    }
    const idem = headerIdem ?? bodyIdem;
    const waitS = clampWait(waitSec, TASK_WAIT_MAX_S);

    const created = this.run(() => {
      const before = this.d.tasks.openCountOf(ctx.id);
      const r = this.d.tasks.assignOnce({
        employee,
        prompt,
        title,
        autonomous,
        by: this.giver(ctx),
        idempotencyKey: idem
      });
      if (!r.replayed && before + 1 > API_OPEN_TASKS_PER_KEY) {
        this.d.tasks.cancel(r.task.code, { by: this.giver(ctx), viewer: this.viewer(ctx) });
        this.d.tasks.remove(r.task.code, this.viewer(ctx));
        throw new ApiError(
          429,
          'queue_full',
          `Key already has ${API_OPEN_TASKS_PER_KEY} open tasks; wait for some to finish before assigning more.`,
          { retryAfter: 60 }
        );
      }
      return { task: this.fullTask(r.task.code, ctx), replayed: r.replayed };
    });

    if (waitS > 0 && !TASK_ENDED.has(created.task.status)) {
      const waited = await this.waitTask(ctx, created.task.id, waitS, signal);
      return { task: waited.task, replayed: created.replayed, timed_out: waited.timed_out };
    }
    return created;
  }

  async replyTask(
    ctx: KeyCtx,
    code: string,
    message: string,
    waitSec?: number,
    signal?: AbortSignal
  ): Promise<{ task: ApiTask; timed_out?: boolean }> {
    this.need(ctx, 'generate');
    if (typeof message !== 'string') {
      throw invalid('`message` must be a string.', 'message');
    }
    const waitS = clampWait(waitSec, TASK_WAIT_MAX_S);
    const replied = this.run(() => ({
      task: this.fullTask(
        this.d.tasks.reply(code, message, { by: this.giver(ctx), viewer: this.viewer(ctx) }).code,
        ctx
      )
    }));

    if (waitS > 0 && !TASK_ENDED.has(replied.task.status)) {
      const waited = await this.waitTask(ctx, replied.task.id, waitS, signal);
      return { task: waited.task, timed_out: waited.timed_out };
    }
    return replied;
  }

  cancelTask(ctx: KeyCtx, code: string): { task: ApiTask } {
    this.need(ctx, 'generate');
    return this.run(() => ({
      task: this.fullTask(
        this.d.tasks.cancel(code, { by: this.giver(ctx), viewer: this.viewer(ctx) }).code,
        ctx
      )
    }));
  }

  rerunTask(ctx: KeyCtx, code: string): { task: ApiTask } {
    this.need(ctx, 'generate');
    return this.run(() => ({
      task: this.fullTask(
        this.d.tasks.rerun(code, { by: this.giver(ctx), viewer: this.viewer(ctx) }).code,
        ctx
      )
    }));
  }
}
