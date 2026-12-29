// SQLite persistence store for Studio jobs, batches, attempts, reference files,
// remote Muse sources, library assets, video extend chains, and conversations.
// Zero Electron imports; nested SAVEPOINT transactions; English-only.

import { randomUUID } from 'node:crypto';
import type { MuseChoice } from '../gateway/museChoices';
import { runInTransaction, type SqliteDatabase } from '../storage/db';
import type {
  Batch,
  BatchCounts,
  BatchRow,
  BatchSettings,
  BatchState,
  ChainPlan,
  ChainStatus,
  ErrorClass,
  ExtendMode,
  StudioJobKind,
  StudioJobMode,
  StudioJobOperation,
  StudioJobState
} from './studioRules';

type Row = Record<string, unknown>;
const N = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const S = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const B = (v: boolean): number => (v ? 1 : 0);

function parseJson<T>(v: unknown, fallback: T): T {
  if (typeof v !== 'string' || v === '') return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

export interface MuseSourceRef {
  conversation: string;
  turn: string;
  output: string;
}

export type JobOrigin = 'studio' | 'direct_chat' | 'group_chat' | 'workforce';

export const DEFAULT_JOB_ATTEMPTS_LIMIT = 50;
export const MAX_JOB_ATTEMPTS_LIMIT = 500;

export const JOB_ORIGINS: readonly JobOrigin[] = Object.freeze([
  'studio',
  'direct_chat',
  'group_chat',
  'workforce'
]);

export interface OriginFilter {
  origin?: JobOrigin;
  origins?: readonly JobOrigin[];
  excludeOrigins?: readonly JobOrigin[];
}

export interface JobRow {
  seq: number;
  id: string;
  batchId: string | null;
  kind: StudioJobKind;
  origin: JobOrigin;
  mode: StudioJobMode;
  operation: StudioJobOperation;
  prompt: string;
  referenceIds: string[];
  accountPref: string;
  accountId: string | null;
  boundAccountId: string | null;
  sourceAssetId: string | null;
  chainId: string | null;
  stepIndex: number | null;
  extendMode: ExtendMode | null;
  directive: string | null;
  state: StudioJobState;
  stateUntil: number | null;
  priority: number;
  attemptNo: number;
  preSubmitFailures: number;
  downloadAttempts: number;
  errorClass: ErrorClass | null;
  errorMessage: string | null;
  remoteRef: string | null;
  remoteSessionId: string | null;
  baselineUserMsgs: number | null;
  submitIntentAt: number | null;
  acceptedAt: number | null;
  resultText: string | null;
  resultTextTruncated: boolean;
  outputsTruncated: boolean;
  choices: MuseChoice[];
  conversationId: string | null;
  clientRequestId: string | null;
  apiKeyId: string | null;
  apiFingerprint: string | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  completedAt: number | null;
  seen: boolean;
  rev: number;
}

export interface AttemptRow {
  id: string;
  jobId: string;
  accountId: string | null;
  phase: string;
  path: string | null;
  startedAt: number;
  endedAt: number | null;
  outcome: string | null;
  errorClass: ErrorClass | null;
  note: string | null;
}

export interface RefRow {
  id: string;
  sha256: string;
  path: string;
  kind: 'image' | 'video' | 'document';
  mime: string;
  filename: string | null;
  width: number;
  height: number;
  durationMs: number | null;
  bytes: number;
  createdAt: number;
}

export interface RemoteSourceRow {
  id: string;
  provider: 'muse';
  ownerAccountId: string;
  ownerIdentityFp: string;
  museSource: MuseSourceRef | null;
  status: 'ok' | 'owner_removed' | 'identity_changed';
  createdAt: number;
}

export interface AssetRecord {
  id: string;
  jobId: string;
  batchId: string | null;
  path: string;
  sha256: string;
  kind: 'image' | 'video' | 'file';
  mime: string;
  filename: string | null;
  width: number;
  height: number;
  durationMs: number | null;
  bytes: number;
  favorite: boolean;
  trashedAt: number | null;
  missing: boolean;
  zoneMarked: boolean;
  accountAlias: string | null;
  prompt: string;
  parentAssetId: string | null;
  chainId: string | null;
  stepIndex: number | null;
  remoteSourceId: string | null;
  sourceOwnerId: string | null;
  sourceStatus: 'ok' | 'owner_removed' | 'identity_changed' | null;
  hasMuseSource: boolean;
  createdAt: number;
  rev: number;
}

export interface ChainRow {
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
  priority: number;
  apiKeyId: string | null;
  clientRequestId: string | null;
  apiFingerprint: string | null;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export interface MuseConversationRow {
  id: string;
  accountId: string;
  conversation: string;
  kind: 'media' | 'chat';
  ownerApiKeyId: string | null;
  tipAssetId: string | null;
  reservedChainId: string | null;
  unresolvedJobId: string | null;
  busyJobId: string | null;
}

export interface JobQuery extends OriginFilter {
  states?: readonly StudioJobState[];
  batchId?: string | null;
  kind?: StudioJobKind;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface AssetQuery {
  kind?: 'image' | 'video' | 'file';
  batchId?: string | null;
  favoriteOnly?: boolean;
  includeTrashed?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

const ASSET_SELECT = `
  SELECT a.*,
         rs.owner_account_id AS rs_owner_account_id,
         rs.status AS rs_status,
         rs.muse_source AS rs_muse_source
    FROM assets a
    LEFT JOIN remote_sources rs ON rs.id = a.remote_source_id
`;

const JOB_COLS: Record<string, string> = {
  accountId: 'account_id',
  state: 'state',
  stateUntil: 'state_until',
  priority: 'priority',
  attemptNo: 'attempt_no',
  preSubmitFailures: 'pre_submit_failures',
  downloadAttempts: 'download_attempts',
  errorClass: 'error_class',
  errorMessage: 'error_message',
  remoteRef: 'remote_ref',
  remoteSessionId: 'remote_session_id',
  baselineUserMsgs: 'baseline_user_msgs',
  submitIntentAt: 'submit_intent_at',
  acceptedAt: 'accepted_at',
  resultText: 'result_text',
  resultTextTruncated: 'result_text_truncated',
  outputsTruncated: 'outputs_truncated',
  choices: 'choices',
  conversationId: 'conversation_id',
  startedAt: 'started_at',
  completedAt: 'completed_at',
  seen: 'seen',
  accountPref: 'account_pref'
};

const ASSET_COLS: Record<string, string> = {
  path: 'path',
  favorite: 'favorite',
  trashedAt: 'trashed_at',
  missing: 'missing',
  remoteSourceId: 'remote_source_id'
};

const CHAIN_COLS: Record<string, string> = {
  status: 'status',
  reason: 'reason',
  stepsDone: 'steps_done',
  lastAssetId: 'last_asset_id',
  lastDurationMs: 'last_duration_ms'
};

function dbVal(v: unknown): string | number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object') return JSON.stringify(v);
  return v as string | number;
}

function buildUpdate(
  map: Record<string, string>,
  patch: Record<string, unknown>
): { sets: string[]; vals: Array<string | number | null> } {
  const sets: string[] = [];
  const vals: Array<string | number | null> = [];
  for (const [k, v] of Object.entries(patch)) {
    const col = map[k];
    if (!col || v === undefined) continue;
    sets.push(`${col}=?`);
    vals.push(dbVal(v));
  }
  return { sets, vals };
}

function emptyBatchCounts(): BatchCounts {
  return {
    total: 0,
    queued: 0,
    held: 0,
    running: 0,
    completed: 0,
    failed: 0,
    needsReview: 0,
    cancelled: 0
  };
}

export class StudioStore {
  constructor(private readonly db: SqliteDatabase) {}

  tx<T>(fn: () => T): T {
    return runInTransaction(this.db, fn);
  }

  currentRev(): number {
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key='studio_rev'")
      .get() as { value?: string } | undefined;
    return row?.value ? Number(row.value) : 0;
  }

  private nextRev(): number {
    const next = this.currentRev() + 1;
    this.db
      .prepare(
        "INSERT INTO meta(key, value) VALUES('studio_rev', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      )
      .run(String(next));
    return next;
  }

  // ------------------------------------------------------------------ mappers

  private mapJob(r: Row): JobRow {
    return {
      seq: Number(r.seq),
      id: String(r.id),
      batchId: S(r.batch_id),
      kind: String(r.kind) as StudioJobKind,
      origin: (S(r.origin) ?? 'studio') as JobOrigin,
      mode: String(r.mode) as StudioJobMode,
      operation: (S(r.operation) ?? 'generate') as StudioJobOperation,
      prompt: String(r.prompt),
      referenceIds: parseJson<string[]>(r.reference_ids, []),
      accountPref: String(r.account_pref),
      accountId: S(r.account_id),
      boundAccountId: S(r.bound_account_id),
      sourceAssetId: S(r.source_asset_id),
      chainId: S(r.chain_id),
      stepIndex: N(r.step_index),
      extendMode: S(r.extend_mode) as ExtendMode | null,
      directive: S(r.directive),
      state: String(r.state) as StudioJobState,
      stateUntil: N(r.state_until),
      priority: Number(r.priority ?? 0),
      attemptNo: Number(r.attempt_no ?? 0),
      preSubmitFailures: Number(r.pre_submit_failures ?? 0),
      downloadAttempts: Number(r.download_attempts ?? 0),
      errorClass: S(r.error_class) as ErrorClass | null,
      errorMessage: S(r.error_message),
      remoteRef: S(r.remote_ref),
      remoteSessionId: S(r.remote_session_id),
      baselineUserMsgs: N(r.baseline_user_msgs),
      submitIntentAt: N(r.submit_intent_at),
      acceptedAt: N(r.accepted_at),
      resultText: S(r.result_text),
      resultTextTruncated: Boolean(r.result_text_truncated),
      outputsTruncated: Boolean(r.outputs_truncated),
      choices: parseJson<MuseChoice[]>(r.choices, []),
      conversationId: S(r.conversation_id),
      clientRequestId: S(r.client_request_id),
      apiKeyId: S(r.api_key_id),
      apiFingerprint: S(r.api_fingerprint),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      startedAt: N(r.started_at),
      completedAt: N(r.completed_at),
      seen: Boolean(r.seen),
      rev: Number(r.rev ?? 0)
    };
  }

  private mapAttempt(r: Row): AttemptRow {
    return {
      id: String(r.id),
      jobId: String(r.job_id),
      accountId: S(r.account_id),
      phase: String(r.phase),
      path: S(r.path),
      startedAt: Number(r.started_at),
      endedAt: N(r.ended_at),
      outcome: S(r.outcome),
      errorClass: S(r.error_class) as ErrorClass | null,
      note: S(r.note)
    };
  }

  private mapRef(r: Row): RefRow {
    return {
      id: String(r.id),
      sha256: String(r.sha256),
      path: String(r.path),
      kind: (S(r.kind) ?? 'image') as RefRow['kind'],
      mime: String(r.mime),
      filename: S(r.filename),
      width: Number(r.width ?? 0),
      height: Number(r.height ?? 0),
      durationMs: N(r.duration_ms),
      bytes: Number(r.bytes),
      createdAt: Number(r.created_at)
    };
  }

  private mapRemoteSource(r: Row): RemoteSourceRow {
    return {
      id: String(r.id),
      provider: 'muse',
      ownerAccountId: String(r.owner_account_id),
      ownerIdentityFp: String(r.owner_identity_fp),
      museSource: parseJson<MuseSourceRef | null>(r.muse_source, null),
      status: (S(r.status) ?? 'ok') as RemoteSourceRow['status'],
      createdAt: Number(r.created_at)
    };
  }

  private mapAsset(r: Row): AssetRecord {
    const museRaw = S(r.rs_muse_source);
    return {
      id: String(r.id),
      jobId: String(r.job_id),
      batchId: S(r.batch_id),
      path: String(r.path),
      sha256: String(r.sha256),
      kind: String(r.kind) as AssetRecord['kind'],
      mime: String(r.mime),
      filename: S(r.filename),
      width: Number(r.width ?? 0),
      height: Number(r.height ?? 0),
      durationMs: N(r.duration_ms),
      bytes: Number(r.bytes),
      favorite: Boolean(r.favorite),
      trashedAt: N(r.trashed_at),
      missing: Boolean(r.missing),
      zoneMarked: Boolean(r.zone_marked),
      accountAlias: S(r.account_alias),
      prompt: String(r.prompt ?? ''),
      parentAssetId: S(r.parent_asset_id),
      chainId: S(r.chain_id),
      stepIndex: N(r.step_index),
      remoteSourceId: S(r.remote_source_id),
      sourceOwnerId: S(r.rs_owner_account_id),
      sourceStatus: S(r.rs_status) as AssetRecord['sourceStatus'],
      hasMuseSource: Boolean(museRaw && museRaw !== 'null'),
      createdAt: Number(r.created_at),
      rev: Number(r.rev ?? 0)
    };
  }

  private mapChain(r: Row): ChainRow {
    const id = String(r.id);
    const cur = this.db
      .prepare(
        `SELECT id FROM jobs
          WHERE chain_id=? AND state IN ('queued','held','retry_wait','preparing','submitting','submitted','generating','downloading','download_retry','needs_review')
          ORDER BY step_index DESC, seq DESC LIMIT 1`
      )
      .get(id) as { id?: string } | undefined;
    return {
      id,
      accountId: S(r.account_id),
      rootAssetId: String(r.root_asset_id),
      mode: String(r.mode) as ExtendMode,
      directive: S(r.directive),
      plan: parseJson<ChainPlan>(r.plan, { type: 'steps', value: 1 }),
      maxSteps: Number(r.max_steps),
      stepsDone: Number(r.steps_done ?? 0),
      status: String(r.status) as ChainStatus,
      reason: S(r.reason),
      lastAssetId: S(r.last_asset_id),
      lastDurationMs: N(r.last_duration_ms),
      currentJobId: cur?.id ?? null,
      priority: Number(r.priority ?? 0),
      apiKeyId: S(r.api_key_id),
      clientRequestId: S(r.client_request_id),
      apiFingerprint: S(r.api_fingerprint),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      rev: Number(r.rev ?? 0)
    };
  }

  private mapConv(r: Row): MuseConversationRow {
    return {
      id: String(r.id),
      accountId: String(r.account_id),
      conversation: String(r.conversation),
      kind: (S(r.kind) ?? 'media') as MuseConversationRow['kind'],
      ownerApiKeyId: S(r.owner_api_key_id),
      tipAssetId: S(r.tip_asset_id),
      reservedChainId: S(r.reserved_chain_id),
      unresolvedJobId: S(r.unresolved_job_id),
      busyJobId: S(r.busy_job_id)
    };
  }

  private computeBatchCounts(batchId: string): BatchCounts {
    const counts = emptyBatchCounts();
    const rows = this.db
      .prepare('SELECT state, COUNT(*) AS n FROM jobs WHERE batch_id=? GROUP BY state')
      .all(batchId) as Array<{ state: StudioJobState; n: number }>;
    for (const r of rows) {
      const n = Number(r.n);
      counts.total += n;
      if (r.state === 'queued' || r.state === 'retry_wait') counts.queued += n;
      else if (r.state === 'held') counts.held += n;
      else if (
        r.state === 'preparing' ||
        r.state === 'submitting' ||
        r.state === 'submitted' ||
        r.state === 'generating' ||
        r.state === 'downloading' ||
        r.state === 'download_retry'
      ) {
        counts.running += n;
      } else if (r.state === 'completed') counts.completed += n;
      else if (r.state === 'failed') counts.failed += n;
      else if (r.state === 'needs_review') counts.needsReview += n;
      else if (r.state === 'cancelled') counts.cancelled += n;
    }
    return counts;
  }

  private mapBatch(r: Row): Batch {
    const id = String(r.id);
    return {
      id,
      name: String(r.name),
      createdAt: Number(r.created_at),
      state: String(r.state) as BatchState,
      settings: parseJson<BatchSettings>(r.settings, {
        kind: 'image',
        mode: 'text',
        accountPref: 'auto',
        repeat: 1
      }),
      rows: parseJson<BatchRow[]>(r.rows, []),
      counts: this.computeBatchCounts(id),
      rev: Number(r.rev ?? 0)
    };
  }

  // ------------------------------------------------------------------ batches

  insertBatch(input: {
    id?: string;
    name: string;
    state: BatchState;
    settings: BatchSettings;
    rows: BatchRow[];
    now: number;
  }): Batch {
    const id = input.id ?? `bt_${randomUUID()}`;
    const rev = this.nextRev();
    this.db
      .prepare(
        'INSERT INTO batches(id, name, created_at, state, settings, rows, rev) VALUES(?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        id,
        input.name,
        input.now,
        input.state,
        JSON.stringify(input.settings),
        JSON.stringify(input.rows),
        rev
      );
    return this.getBatch(id)!;
  }

  getBatch(id: string): Batch | null {
    const r = this.db.prepare('SELECT * FROM batches WHERE id=?').get(id) as Row | undefined;
    return r ? this.mapBatch(r) : null;
  }

  listBatches(limit = 200): Batch[] {
    const rows = this.db
      .prepare('SELECT * FROM batches ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(limit) as Row[];
    return rows.map((r) => this.mapBatch(r));
  }

  updateBatch(
    id: string,
    patch: Partial<{ name: string; state: BatchState; settings: BatchSettings; rows: BatchRow[] }>
  ): Batch {
    const sets: string[] = [];
    const vals: Array<string | number | null> = [];
    if (patch.name !== undefined) {
      sets.push('name=?');
      vals.push(patch.name);
    }
    if (patch.state !== undefined) {
      sets.push('state=?');
      vals.push(patch.state);
    }
    if (patch.settings !== undefined) {
      sets.push('settings=?');
      vals.push(JSON.stringify(patch.settings));
    }
    if (patch.rows !== undefined) {
      sets.push('rows=?');
      vals.push(JSON.stringify(patch.rows));
    }
    sets.push('rev=?');
    vals.push(this.nextRev(), id);
    this.db.prepare(`UPDATE batches SET ${sets.join(', ')} WHERE id=?`).run(...vals);
    return this.getBatch(id)!;
  }

  deleteBatch(batchId: string): boolean {
    return this.tx(() => {
      const existing = this.db
        .prepare('SELECT id FROM batches WHERE id=?')
        .get(batchId) as { id?: string } | undefined;
      if (!existing) return false;

      // Detach assets from this batch without deleting any asset records or media files on disk.
      const assetCount = this.db
        .prepare('SELECT COUNT(*) AS n FROM assets WHERE batch_id=?')
        .get(batchId) as { n: number };
      if (Number(assetCount?.n ?? 0) > 0) {
        this.db
          .prepare('UPDATE assets SET batch_id=NULL, rev=? WHERE batch_id=?')
          .run(this.nextRev(), batchId);
      }

      // Clear stale conversation references, attempts, and settled jobs belonging to this batch.
      this.db
        .prepare(
          `UPDATE muse_conversations SET busy_job_id=NULL
            WHERE busy_job_id IN (
              SELECT id FROM jobs WHERE batch_id=? AND state IN ('completed', 'failed', 'cancelled')
            )`
        )
        .run(batchId);
      this.db
        .prepare(
          `UPDATE muse_conversations SET unresolved_job_id=NULL
            WHERE unresolved_job_id IN (
              SELECT id FROM jobs WHERE batch_id=? AND state IN ('completed', 'failed', 'cancelled')
            )`
        )
        .run(batchId);
      this.db
        .prepare(
          `DELETE FROM attempts
            WHERE job_id IN (
              SELECT id FROM jobs WHERE batch_id=? AND state IN ('completed', 'failed', 'cancelled')
            )`
        )
        .run(batchId);
      this.db
        .prepare("DELETE FROM jobs WHERE batch_id=? AND state IN ('completed', 'failed', 'cancelled')")
        .run(batchId);

      // Detach any remaining non-settled jobs so no dangling batch_id remains.
      this.db.prepare('UPDATE jobs SET batch_id=NULL WHERE batch_id=?').run(batchId);

      const res = this.db.prepare('DELETE FROM batches WHERE id=?').run(batchId) as {
        changes?: number;
      };
      const deleted = Number(res?.changes ?? 0) > 0;
      if (deleted) {
        this.nextRev();
      }
      return deleted;
    });
  }

  // ------------------------------------------------------------------ jobs

  insertJob(input: {
    id?: string;
    batchId: string | null;
    kind: StudioJobKind;
    origin?: JobOrigin;
    mode: StudioJobMode;
    operation?: StudioJobOperation;
    prompt: string;
    referenceIds: string[];
    accountPref: string;
    boundAccountId?: string | null;
    sourceAssetId?: string | null;
    chainId?: string | null;
    stepIndex?: number | null;
    extendMode?: ExtendMode | null;
    directive?: string | null;
    state: StudioJobState;
    priority: number;
    conversationId?: string | null;
    clientRequestId: string | null;
    apiKeyId?: string | null;
    apiFingerprint?: string | null;
    now: number;
  }): JobRow {
    const id = input.id ?? `jb_${randomUUID()}`;
    const rev = this.nextRev();
    this.db
      .prepare(
        `INSERT INTO jobs(
          id, batch_id, kind, origin, mode, operation, prompt, reference_ids, account_pref,
          bound_account_id, source_asset_id, chain_id, step_index, extend_mode, directive,
          state, priority, conversation_id, client_request_id, api_key_id, api_fingerprint,
          created_at, updated_at, seen, rev
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        id,
        input.batchId,
        input.kind,
        input.origin ?? 'studio',
        input.mode,
        input.operation ?? 'generate',
        input.prompt,
        JSON.stringify(input.referenceIds),
        input.accountPref,
        input.boundAccountId ?? null,
        input.sourceAssetId ?? null,
        input.chainId ?? null,
        input.stepIndex ?? null,
        input.extendMode ?? null,
        input.directive ?? null,
        input.state,
        input.priority,
        input.conversationId ?? null,
        input.clientRequestId,
        input.apiKeyId ?? null,
        input.apiFingerprint ?? null,
        input.now,
        input.now,
        rev
      );
    return this.getJob(id)!;
  }

  getJob(id: string): JobRow | null {
    const r = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as Row | undefined;
    return r ? this.mapJob(r) : null;
  }

  updateJob(id: string, patch: Partial<JobRow>, now: number): JobRow {
    const { sets, vals } = buildUpdate(JOB_COLS, patch as Record<string, unknown>);
    sets.push('updated_at=?', 'rev=?');
    vals.push(now, this.nextRev(), id);
    this.db.prepare(`UPDATE jobs SET ${sets.join(', ')} WHERE id=?`).run(...vals);
    return this.getJob(id)!;
  }

  deleteJob(jobId: string): boolean {
    return this.tx(() => {
      const existing = this.db
        .prepare('SELECT id FROM jobs WHERE id=?')
        .get(jobId) as { id?: string } | undefined;
      if (!existing) return false;

      // Never delete assets or media files on disk (assets.job_id is NOT NULL without FK).
      this.db
        .prepare('UPDATE muse_conversations SET busy_job_id=NULL WHERE busy_job_id=?')
        .run(jobId);
      this.db
        .prepare('UPDATE muse_conversations SET unresolved_job_id=NULL WHERE unresolved_job_id=?')
        .run(jobId);
      this.db.prepare('DELETE FROM attempts WHERE job_id=?').run(jobId);
      const res = this.db.prepare('DELETE FROM jobs WHERE id=?').run(jobId) as {
        changes?: number;
      };
      const deleted = Number(res?.changes ?? 0) > 0;
      if (deleted) {
        this.nextRev();
      }
      return deleted;
    });
  }

  clearFinishedJobs(): number {
    return this.tx(() => {
      const targetWhere =
        "state IN ('completed', 'failed', 'cancelled') AND origin NOT IN ('direct_chat', 'group_chat', 'workforce')";
      const countRow = this.db
        .prepare(`SELECT COUNT(*) AS n FROM jobs WHERE ${targetWhere}`)
        .get() as { n: number };
      if (Number(countRow?.n ?? 0) === 0) return 0;

      // Never delete assets, media files, Direct Chat history, Group Chat turns, or AI Employee workforce task turns.
      this.db
        .prepare(
          `UPDATE muse_conversations SET busy_job_id=NULL
            WHERE busy_job_id IN (SELECT id FROM jobs WHERE ${targetWhere})`
        )
        .run();
      this.db
        .prepare(
          `UPDATE muse_conversations SET unresolved_job_id=NULL
            WHERE unresolved_job_id IN (SELECT id FROM jobs WHERE ${targetWhere})`
        )
        .run();
      this.db
        .prepare(`DELETE FROM attempts WHERE job_id IN (SELECT id FROM jobs WHERE ${targetWhere})`)
        .run();
      const res = this.db
        .prepare(`DELETE FROM jobs WHERE ${targetWhere}`)
        .run() as { changes?: number };
      const deleted = Number(res?.changes ?? 0);
      if (deleted > 0) {
        this.nextRev();
      }
      return deleted;
    });
  }

  jobsByClientRequest(clientRequestId: string): JobRow[] {
    const rows = this.db
      .prepare('SELECT * FROM jobs WHERE client_request_id=? ORDER BY seq ASC')
      .all(clientRequestId) as Row[];
    return rows.map((r) => this.mapJob(r));
  }

  jobsInStates(states: readonly StudioJobState[]): JobRow[] {
    if (!states.length) return [];
    const ph = states.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM jobs WHERE state IN (${ph}) ORDER BY priority DESC, seq ASC`)
      .all(...states) as Row[];
    return rows.map((r) => this.mapJob(r));
  }

  jobsForBatch(batchId: string, states?: readonly StudioJobState[]): JobRow[] {
    if (states && states.length) {
      const ph = states.map(() => '?').join(', ');
      const rows = this.db
        .prepare(`SELECT * FROM jobs WHERE batch_id=? AND state IN (${ph}) ORDER BY seq ASC`)
        .all(batchId, ...states) as Row[];
      return rows.map((r) => this.mapJob(r));
    }
    const rows = this.db
      .prepare('SELECT * FROM jobs WHERE batch_id=? ORDER BY seq ASC')
      .all(batchId) as Row[];
    return rows.map((r) => this.mapJob(r));
  }

  jobsForChain(chainId: string): JobRow[] {
    const rows = this.db
      .prepare('SELECT * FROM jobs WHERE chain_id=? ORDER BY step_index ASC, seq ASC')
      .all(chainId) as Row[];
    return rows.map((r) => this.mapJob(r));
  }

  jobsForConversation(conversationId: string): JobRow[] {
    const rows = this.db
      .prepare('SELECT * FROM jobs WHERE conversation_id=? ORDER BY seq ASC')
      .all(conversationId) as Row[];
    return rows.map((r) => this.mapJob(r));
  }

  private pushOriginFilter(where: string[], params: Array<string | number>, opts?: OriginFilter): void {
    if (!opts) return;
    if (opts.origin) {
      where.push('origin=?');
      params.push(opts.origin);
    }
    if (opts.origins?.length) {
      where.push(`origin IN (${opts.origins.map(() => '?').join(', ')})`);
      params.push(...opts.origins);
    }
    if (opts.excludeOrigins?.length) {
      where.push(`origin NOT IN (${opts.excludeOrigins.map(() => '?').join(', ')})`);
      params.push(...opts.excludeOrigins);
    }
  }

  queryJobs(q: JobQuery = {}): { items: JobRow[]; total: number } {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (q.states?.length) {
      where.push(`state IN (${q.states.map(() => '?').join(', ')})`);
      params.push(...q.states);
    }
    if (q.batchId !== undefined && q.batchId !== null) {
      where.push('batch_id=?');
      params.push(q.batchId);
    }
    if (q.kind) {
      where.push('kind=?');
      params.push(q.kind);
    }
    this.pushOriginFilter(where, params, q);
    if (q.search?.trim()) {
      where.push('LOWER(prompt) LIKE ?');
      params.push(`%${q.search.trim().toLowerCase()}%`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS n FROM jobs ${whereSql}`)
      .get(...params) as { n: number };
    const limit = Math.min(500, Math.max(1, q.limit ?? 100));
    const offset = Math.max(0, q.offset ?? 0);
    const rows = this.db
      .prepare(`SELECT * FROM jobs ${whereSql} ORDER BY seq DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Row[];
    return { items: rows.map((r) => this.mapJob(r)), total: Number(totalRow?.n ?? 0) };
  }

  countJobs(states: readonly StudioJobState[], opts?: OriginFilter): number {
    if (!states.length) return 0;
    const where: string[] = [`state IN (${states.map(() => '?').join(', ')})`];
    const params: Array<string | number> = [...states];
    this.pushOriginFilter(where, params, opts);
    const r = this.db
      .prepare(`SELECT COUNT(*) AS n FROM jobs WHERE ${where.join(' AND ')}`)
      .get(...params) as { n: number };
    return Number(r?.n ?? 0);
  }

  countUnfinished(opts?: OriginFilter): number {
    return this.countJobs(
      [
        'queued',
        'held',
        'retry_wait',
        'preparing',
        'submitting',
        'submitted',
        'generating',
        'downloading',
        'download_retry'
      ],
      opts
    );
  }

  countFailedUnseen(opts?: OriginFilter): number {
    const where: string[] = ["state='failed'", 'seen=0'];
    const params: Array<string | number> = [];
    this.pushOriginFilter(where, params, opts);
    const r = this.db
      .prepare(`SELECT COUNT(*) AS n FROM jobs WHERE ${where.join(' AND ')}`)
      .get(...params) as { n: number };
    return Number(r?.n ?? 0);
  }

  markFailedSeen(opts?: OriginFilter): void {
    const where: string[] = ["state='failed'", 'seen=0'];
    const params: Array<string | number> = [];
    if (opts) {
      this.pushOriginFilter(where, params, opts);
    } else {
      where.push("origin NOT IN ('direct_chat', 'group_chat', 'workforce')");
    }
    this.db.prepare(`UPDATE jobs SET seen=1 WHERE ${where.join(' AND ')}`).run(...params);
  }

  stateCounts(batchId?: string | null, search?: string, opts?: OriginFilter): Record<string, number> {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (batchId) {
      where.push('batch_id=?');
      params.push(batchId);
    }
    this.pushOriginFilter(where, params, opts);
    if (search?.trim()) {
      where.push('LOWER(prompt) LIKE ?');
      params.push(`%${search.trim().toLowerCase()}%`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT state, COUNT(*) AS n FROM jobs ${whereSql} GROUP BY state`)
      .all(...params) as Array<{ state: string; n: number }>;
    const out: Record<string, number> = {};
    for (const r of rows) out[r.state] = Number(r.n);
    return out;
  }

  lastHttpSuccessAt(): number | null {
    const r = this.db
      .prepare("SELECT MAX(completed_at) AS at FROM jobs WHERE state='completed'")
      .get() as { at?: number | null } | undefined;
    return r?.at !== undefined && r?.at !== null ? Number(r.at) : null;
  }

  // ------------------------------------------------------------------ attempts

  insertAttempt(input: {
    jobId: string;
    accountId: string | null;
    phase: string;
    path: string;
    startedAt: number;
  }): string {
    const id = `at_${randomUUID()}`;
    this.db
      .prepare(
        'INSERT INTO attempts(id, job_id, account_id, phase, path, started_at) VALUES(?, ?, ?, ?, ?, ?)'
      )
      .run(id, input.jobId, input.accountId, input.phase, input.path, input.startedAt);
    return id;
  }

  endAttempt(
    id: string,
    patch: { endedAt: number; outcome: string; errorClass?: ErrorClass | null; note?: string | null }
  ): void {
    this.db
      .prepare('UPDATE attempts SET ended_at=?, outcome=?, error_class=?, note=? WHERE id=?')
      .run(
        patch.endedAt,
        patch.outcome,
        patch.errorClass ?? null,
        patch.note ?? null,
        id
      );
  }

  countAttemptsForJob(jobId: string): number {
    const r = this.db
      .prepare('SELECT COUNT(*) AS n FROM attempts WHERE job_id=?')
      .get(jobId) as { n: number };
    return Number(r?.n ?? 0);
  }

  attemptsForJob(jobId: string, opts?: { limit?: number; offset?: number }): AttemptRow[] {
    if (opts && (opts.limit !== undefined || opts.offset !== undefined)) {
      const limit =
        typeof opts.limit === 'number' && Number.isFinite(opts.limit)
          ? Math.min(MAX_JOB_ATTEMPTS_LIMIT, Math.max(1, Math.floor(opts.limit)))
          : DEFAULT_JOB_ATTEMPTS_LIMIT;
      const offset =
        typeof opts.offset === 'number' && Number.isFinite(opts.offset)
          ? Math.max(0, Math.floor(opts.offset))
          : 0;
      const rows = this.db
        .prepare('SELECT * FROM attempts WHERE job_id=? ORDER BY started_at ASC, rowid ASC LIMIT ? OFFSET ?')
        .all(jobId, limit, offset) as Row[];
      return rows.map((r) => this.mapAttempt(r));
    }
    const rows = this.db
      .prepare('SELECT * FROM attempts WHERE job_id=? ORDER BY started_at ASC, rowid ASC')
      .all(jobId) as Row[];
    return rows.map((r) => this.mapAttempt(r));
  }

  closeOpenAttempts(now: number, note: string): number {
    const res = this.db
      .prepare(
        "UPDATE attempts SET ended_at=?, outcome='interrupted', note=? WHERE ended_at IS NULL"
      )
      .run(now, note) as { changes?: number };
    return Number(res?.changes ?? 0);
  }

  // ------------------------------------------------------------------ refs

  findRefBySha(sha256: string): RefRow | null {
    const r = this.db.prepare('SELECT * FROM refs WHERE sha256=?').get(sha256) as Row | undefined;
    return r ? this.mapRef(r) : null;
  }

  getRef(id: string): RefRow | null {
    const r = this.db.prepare('SELECT * FROM refs WHERE id=?').get(id) as Row | undefined;
    return r ? this.mapRef(r) : null;
  }

  insertRef(input: {
    sha256: string;
    path: string;
    kind?: RefRow['kind'];
    mime: string;
    filename?: string | null;
    width: number;
    height: number;
    durationMs?: number | null;
    bytes: number;
    now: number;
  }): RefRow {
    const existing = this.findRefBySha(input.sha256);
    if (existing) return existing;
    const id = `rf_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO refs(id, sha256, path, kind, mime, filename, width, height, duration_ms, bytes, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sha256,
        input.path,
        input.kind ?? 'image',
        input.mime,
        input.filename ?? null,
        input.width,
        input.height,
        input.durationMs ?? null,
        input.bytes,
        input.now
      );
    return this.getRef(id)!;
  }

  // ------------------------------------------------------------------ remote sources

  insertRemoteSource(input: {
    ownerAccountId: string;
    ownerIdentityFp: string;
    museSource: MuseSourceRef | null;
    createdAt: number;
  }): RemoteSourceRow {
    const id = `rs_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO remote_sources(id, provider, owner_account_id, owner_identity_fp, muse_source, status, created_at)
         VALUES(?, 'muse', ?, ?, ?, 'ok', ?)`
      )
      .run(
        id,
        input.ownerAccountId,
        input.ownerIdentityFp,
        input.museSource ? JSON.stringify(input.museSource) : null,
        input.createdAt
      );
    return this.getRemoteSource(id)!;
  }

  getRemoteSource(id: string): RemoteSourceRow | null {
    const r = this.db
      .prepare('SELECT * FROM remote_sources WHERE id=?')
      .get(id) as Row | undefined;
    return r ? this.mapRemoteSource(r) : null;
  }

  markSourcesOwnerRemoved(accountId: string): number {
    const res = this.db
      .prepare("UPDATE remote_sources SET status='owner_removed' WHERE owner_account_id=?")
      .run(accountId) as { changes?: number };
    return Number(res?.changes ?? 0);
  }

  // ------------------------------------------------------------------ assets

  insertAsset(input: {
    jobId: string;
    batchId: string | null;
    path: string;
    sha256: string;
    kind: AssetRecord['kind'];
    mime: string;
    filename?: string | null;
    width: number;
    height: number;
    durationMs: number | null;
    bytes: number;
    zoneMarked?: boolean;
    accountAlias: string | null;
    prompt: string;
    parentAssetId?: string | null;
    chainId?: string | null;
    stepIndex?: number | null;
    remoteSourceId?: string | null;
    createdAt: number;
  }): AssetRecord {
    const id = `as_${randomUUID()}`;
    const rev = this.nextRev();
    this.db
      .prepare(
        `INSERT INTO assets(
          id, job_id, batch_id, path, sha256, kind, mime, filename, width, height,
          duration_ms, bytes, favorite, trashed_at, missing, zone_marked, account_alias,
          prompt, parent_asset_id, chain_id, step_index, remote_source_id, created_at, rev
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.jobId,
        input.batchId,
        input.path,
        input.sha256,
        input.kind,
        input.mime,
        input.filename ?? null,
        input.width,
        input.height,
        input.durationMs,
        input.bytes,
        B(Boolean(input.zoneMarked)),
        input.accountAlias,
        input.prompt,
        input.parentAssetId ?? null,
        input.chainId ?? null,
        input.stepIndex ?? null,
        input.remoteSourceId ?? null,
        input.createdAt,
        rev
      );
    return this.getAsset(id)!;
  }

  getAsset(id: string): AssetRecord | null {
    const r = this.db
      .prepare(`${ASSET_SELECT} WHERE a.id=?`)
      .get(id) as Row | undefined;
    return r ? this.mapAsset(r) : null;
  }

  updateAsset(
    id: string,
    patch: Partial<
      Pick<AssetRecord, 'path' | 'favorite' | 'trashedAt' | 'missing' | 'remoteSourceId'>
    >
  ): AssetRecord {
    const { sets, vals } = buildUpdate(ASSET_COLS, patch as Record<string, unknown>);
    sets.push('rev=?');
    vals.push(this.nextRev(), id);
    this.db.prepare(`UPDATE assets SET ${sets.join(', ')} WHERE id=?`).run(...vals);
    return this.getAsset(id)!;
  }

  assetsForJob(jobId: string): AssetRecord[] {
    const rows = this.db
      .prepare(`${ASSET_SELECT} WHERE a.job_id=? ORDER BY a.created_at ASC, a.rowid ASC`)
      .all(jobId) as Row[];
    return rows.map((r) => this.mapAsset(r));
  }

  assetsForJobs(jobIds: readonly string[]): Map<string, AssetRecord[]> {
    const out = new Map<string, AssetRecord[]>();
    if (!jobIds.length) return out;
    const ph = jobIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`${ASSET_SELECT} WHERE a.job_id IN (${ph}) ORDER BY a.created_at ASC, a.rowid ASC`)
      .all(...jobIds) as Row[];
    for (const r of rows) {
      const a = this.mapAsset(r);
      const list = out.get(a.jobId);
      if (list) list.push(a);
      else out.set(a.jobId, [a]);
    }
    return out;
  }

  queryAssets(q: AssetQuery = {}): { items: AssetRecord[]; total: number } {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (!q.includeTrashed) where.push('a.trashed_at IS NULL');
    if (q.kind) {
      where.push('a.kind=?');
      params.push(q.kind);
    }
    if (q.batchId !== undefined && q.batchId !== null) {
      where.push('a.batch_id=?');
      params.push(q.batchId);
    }
    if (q.favoriteOnly) where.push('a.favorite=1');
    if (q.search?.trim()) {
      where.push('(LOWER(a.prompt) LIKE ? OR LOWER(COALESCE(a.filename, \'\')) LIKE ?)');
      const term = `%${q.search.trim().toLowerCase()}%`;
      params.push(term, term);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS n FROM assets a ${whereSql}`)
      .get(...params) as { n: number };
    const limit = Math.min(500, Math.max(1, q.limit ?? 120));
    const offset = Math.max(0, q.offset ?? 0);
    const rows = this.db
      .prepare(`${ASSET_SELECT} ${whereSql} ORDER BY a.created_at DESC, a.rowid DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Row[];
    return { items: rows.map((r) => this.mapAsset(r)), total: Number(totalRow?.n ?? 0) };
  }

  allAssets(): AssetRecord[] {
    const rows = this.db
      .prepare(`${ASSET_SELECT} ORDER BY a.created_at DESC, a.rowid DESC`)
      .all() as Row[];
    return rows.map((r) => this.mapAsset(r));
  }

  assetRemoteSourceId(assetId: string): string | null {
    const r = this.db
      .prepare('SELECT remote_source_id FROM assets WHERE id=?')
      .get(assetId) as { remote_source_id?: string | null } | undefined;
    return r?.remote_source_id ?? null;
  }

  attachRemoteSource(assetId: string, remoteSourceId: string): boolean {
    const res = this.db
      .prepare('UPDATE assets SET remote_source_id=?, rev=? WHERE id=? AND remote_source_id IS NULL')
      .run(remoteSourceId, this.nextRev(), assetId) as { changes?: number };
    return Number(res?.changes ?? 0) > 0;
  }

  // ------------------------------------------------------------------ extend chains

  insertChain(input: {
    accountId: string | null;
    rootAssetId: string;
    mode: ExtendMode;
    directive: string | null;
    plan: ChainPlan;
    maxSteps: number;
    priority: number;
    apiKeyId?: string | null;
    clientRequestId: string;
    apiFingerprint?: string | null;
    now: number;
  }): ChainRow {
    const id = `ch_${randomUUID()}`;
    const rev = this.nextRev();
    this.db
      .prepare(
        `INSERT INTO extend_chains(
          id, account_id, root_asset_id, mode, directive, plan, max_steps, steps_done,
          status, reason, last_asset_id, last_duration_ms, priority, api_key_id,
          client_request_id, api_fingerprint, created_at, updated_at, rev
        ) VALUES(?, ?, ?, ?, ?, ?, ?, 0, 'running', NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.accountId,
        input.rootAssetId,
        input.mode,
        input.directive,
        JSON.stringify(input.plan),
        input.maxSteps,
        input.priority,
        input.apiKeyId ?? null,
        input.clientRequestId,
        input.apiFingerprint ?? null,
        input.now,
        input.now,
        rev
      );
    return this.getChain(id)!;
  }

  getChain(id: string): ChainRow | null {
    const r = this.db
      .prepare('SELECT * FROM extend_chains WHERE id=?')
      .get(id) as Row | undefined;
    return r ? this.mapChain(r) : null;
  }

  chainByClientRequest(clientRequestId: string): ChainRow | null {
    const r = this.db
      .prepare('SELECT * FROM extend_chains WHERE client_request_id=?')
      .get(clientRequestId) as Row | undefined;
    return r ? this.mapChain(r) : null;
  }

  updateChain(
    id: string,
    patch: Partial<Pick<ChainRow, 'status' | 'reason' | 'stepsDone' | 'lastAssetId' | 'lastDurationMs'>>,
    now: number
  ): ChainRow {
    const { sets, vals } = buildUpdate(CHAIN_COLS, patch as Record<string, unknown>);
    sets.push('updated_at=?', 'rev=?');
    vals.push(now, this.nextRev(), id);
    this.db.prepare(`UPDATE extend_chains SET ${sets.join(', ')} WHERE id=?`).run(...vals);
    return this.getChain(id)!;
  }

  listChains(limit = 200): ChainRow[] {
    const rows = this.db
      .prepare('SELECT * FROM extend_chains ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(limit) as Row[];
    return rows.map((r) => this.mapChain(r));
  }

  chainsForAccount(accountId: string, statuses?: readonly ChainStatus[]): ChainRow[] {
    if (statuses?.length) {
      const ph = statuses.map(() => '?').join(', ');
      const rows = this.db
        .prepare(
          `SELECT * FROM extend_chains WHERE account_id=? AND status IN (${ph}) ORDER BY created_at DESC`
        )
        .all(accountId, ...statuses) as Row[];
      return rows.map((r) => this.mapChain(r));
    }
    const rows = this.db
      .prepare('SELECT * FROM extend_chains WHERE account_id=? ORDER BY created_at DESC')
      .all(accountId) as Row[];
    return rows.map((r) => this.mapChain(r));
  }

  // ------------------------------------------------------------------ muse conversations

  ensureChatConversation(
    accountId: string,
    conversation: string,
    ownerApiKeyId: string | null = null
  ): string {
    const existing = this.museConversation(accountId, conversation);
    if (existing) return existing.id;
    const id = `cv_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO muse_conversations(id, account_id, conversation, kind, owner_api_key_id)
         VALUES(?, ?, ?, 'chat', ?)`
      )
      .run(id, accountId, conversation, ownerApiKeyId);
    return this.museConversation(accountId, conversation)!.id;
  }

  museConversation(accountId: string, conversation: string): MuseConversationRow | null {
    const r = this.db
      .prepare('SELECT * FROM muse_conversations WHERE account_id=? AND conversation=?')
      .get(accountId, conversation) as Row | undefined;
    return r ? this.mapConv(r) : null;
  }

  museConversationById(id: string): MuseConversationRow | null {
    const r = this.db
      .prepare('SELECT * FROM muse_conversations WHERE id=?')
      .get(id) as Row | undefined;
    return r ? this.mapConv(r) : null;
  }

  setMuseTip(accountId: string, conversation: string, assetId: string): void {
    const existing = this.museConversation(accountId, conversation);
    if (existing) {
      this.db
        .prepare('UPDATE muse_conversations SET tip_asset_id=? WHERE id=?')
        .run(assetId, existing.id);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO muse_conversations(id, account_id, conversation, kind, tip_asset_id)
         VALUES(?, ?, ?, 'media', ?)`
      )
      .run(`cv_${randomUUID()}`, accountId, conversation, assetId);
  }

  reserveMuseConversation(accountId: string, conversation: string, chainId: string): boolean {
    const res = this.db
      .prepare(
        `UPDATE muse_conversations SET reserved_chain_id=?
          WHERE account_id=? AND conversation=?
            AND (reserved_chain_id IS NULL OR reserved_chain_id=?)
            AND unresolved_job_id IS NULL`
      )
      .run(chainId, accountId, conversation, chainId) as { changes?: number };
    return Number(res?.changes ?? 0) > 0;
  }

  releaseMuseConversation(chainId: string): void {
    this.db
      .prepare('UPDATE muse_conversations SET reserved_chain_id=NULL WHERE reserved_chain_id=?')
      .run(chainId);
  }

  markMuseUnresolved(accountId: string, conversation: string, jobId: string): void {
    this.db
      .prepare(
        'UPDATE muse_conversations SET unresolved_job_id=? WHERE account_id=? AND conversation=?'
      )
      .run(jobId, accountId, conversation);
  }

  clearMuseUnresolved(jobId: string): void {
    this.db
      .prepare('UPDATE muse_conversations SET unresolved_job_id=NULL WHERE unresolved_job_id=?')
      .run(jobId);
  }

  reserveConversationTurn(conversationId: string, jobId: string): boolean {
    const res = this.db
      .prepare(
        `UPDATE muse_conversations SET busy_job_id=?
          WHERE id=? AND (busy_job_id IS NULL OR busy_job_id=?)`
      )
      .run(jobId, conversationId, jobId) as { changes?: number };
    return Number(res?.changes ?? 0) > 0;
  }

  releaseConversationTurn(jobId: string): void {
    this.db
      .prepare('UPDATE muse_conversations SET busy_job_id=NULL WHERE busy_job_id=?')
      .run(jobId);
  }

  releaseFinishedConversationTurns(): number {
    const res = this.db
      .prepare(
        `UPDATE muse_conversations SET busy_job_id=NULL
          WHERE busy_job_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM jobs j
               WHERE j.id = muse_conversations.busy_job_id
                 AND j.state IN ('queued','held','retry_wait','preparing','submitting','submitted','generating','downloading','download_retry','needs_review')
            )`
      )
      .run() as { changes?: number };
    return Number(res?.changes ?? 0);
  }

  busyConversations(): Record<string, string> {
    const rows = this.db
      .prepare('SELECT id, busy_job_id FROM muse_conversations WHERE busy_job_id IS NOT NULL')
      .all() as Array<{ id: string; busy_job_id: string }>;
    const out: Record<string, string> = {};
    for (const r of rows) out[r.id] = r.busy_job_id;
    return out;
  }
}
