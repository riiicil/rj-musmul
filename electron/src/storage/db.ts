import fs from 'node:fs';
import path from 'node:path';

export interface SqliteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export interface SqliteModule {
  DatabaseSync: new (filePath: string, opts?: { readOnly?: boolean }) => SqliteDatabase;
}

export const SCHEMA_VERSION = 9;

export const CONNECTION_PRAGMAS =
  'PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;';

export const MIGRATIONS: Record<number, string> = {
  1: `
CREATE TABLE IF NOT EXISTS meta(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folders(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  collapsed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS network_profiles(
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('wireguard', 'vless', 'vmess', 'ssh', 'socks5', 'http')),
  label TEXT NOT NULL,
  host TEXT NOT NULL DEFAULT '',
  port INTEGER NOT NULL DEFAULT 0,
  country_hint TEXT,
  front_proxy TEXT,
  tofu_fingerprint TEXT,
  secret_ref TEXT,
  config_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  partition_key TEXT NOT NULL UNIQUE,
  folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
  email TEXT,
  email_autofill INTEGER NOT NULL DEFAULT 1,
  sleeping INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  route_mode TEXT NOT NULL DEFAULT 'global_vpn' CHECK(route_mode IN ('global_vpn', 'account_proxy', 'direct')),
  route_profile_id TEXT REFERENCES network_profiles(id) ON DELETE SET NULL,
  isolation_json TEXT NOT NULL DEFAULT '{}',
  last_url TEXT,
  last_active_at INTEGER,
  weekly_used_pct INTEGER,
  additional_millions INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accounts_folder ON accounts(folder_id);
CREATE INDEX IF NOT EXISTS idx_accounts_route_profile ON accounts(route_profile_id);
`,
  2: `
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  collapsed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS project_chats(
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  account_id TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT '' CHECK(status IN ('', 'running', 'done', 'stuck')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS project_notes(
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auto_approve_rules(
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  smart INTEGER NOT NULL DEFAULT 0,
  warned INTEGER NOT NULL DEFAULT 0,
  trusted_sites_json TEXT NOT NULL DEFAULT '[]',
  trusted_categories_json TEXT NOT NULL DEFAULT '[]',
  trusted_chats_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auto_approve_logs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  account_id TEXT NOT NULL,
  site TEXT NOT NULL DEFAULT '',
  category TEXT,
  chat TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  matched_by TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS media_permissions(
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  host TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('microphone', 'camera')),
  decision TEXT NOT NULL CHECK(decision IN ('allow', 'block')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(account_id, host, kind)
);
CREATE INDEX IF NOT EXISTS idx_project_chats_project ON project_chats(project_id);
CREATE INDEX IF NOT EXISTS idx_project_notes_project ON project_notes(project_id);
CREATE INDEX IF NOT EXISTS idx_auto_approve_logs_account_ts ON auto_approve_logs(account_id, ts);
`,
  3: `
CREATE TABLE IF NOT EXISTS employees(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  handle TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  avatar INTEGER NOT NULL DEFAULT 0,
  account_id TEXT,
  swap_mode TEXT NOT NULL DEFAULT 'merge',
  auto_swap INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER,
  sync_error TEXT,
  sync_error_at INTEGER,
  skipped TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS employees_account ON employees(account_id) WHERE account_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS employee_files(
  employee_id TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime INTEGER,
  PRIMARY KEY(employee_id, path)
);
CREATE TABLE IF NOT EXISTS employee_snapshots(
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'profile',
  reason TEXT NOT NULL,
  account_id TEXT,
  account_alias TEXT,
  files TEXT NOT NULL DEFAULT '[]',
  dirs TEXT NOT NULL DEFAULT '[]',
  skipped TEXT NOT NULL DEFAULT '[]',
  file_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  swap_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS employee_snapshots_emp ON employee_snapshots(employee_id, created_at);
CREATE TABLE IF NOT EXISTS employee_swaps(
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL,
  from_account_id TEXT,
  from_alias TEXT,
  to_account_id TEXT NOT NULL,
  to_alias TEXT NOT NULL,
  mode TEXT NOT NULL,
  reason TEXT NOT NULL,
  state TEXT NOT NULL,
  step INTEGER NOT NULL DEFAULT 0,
  source_snapshot_id TEXT,
  source_age_ms INTEGER,
  dest_snapshot_id TEXT,
  written INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  matched INTEGER NOT NULL DEFAULT 0,
  kept INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  error_path TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  undone_at INTEGER,
  rev INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS employee_swaps_emp ON employee_swaps(employee_id, started_at);
CREATE TABLE IF NOT EXISTS employee_tasks(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id TEXT NOT NULL,
  employee_name TEXT NOT NULL,
  employee_handle TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  state TEXT NOT NULL,
  owner_id TEXT,
  owner_label TEXT,
  client_request_id TEXT UNIQUE,
  fingerprint TEXT,
  turn_count INTEGER NOT NULL DEFAULT 0,
  autonomous INTEGER NOT NULL DEFAULT 0,
  auto_reply_count INTEGER NOT NULL DEFAULT 0,
  account_id TEXT,
  conversation_id TEXT,
  job_id TEXT,
  error TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  rev INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS employee_tasks_emp ON employee_tasks(employee_id, seq);
CREATE INDEX IF NOT EXISTS employee_tasks_owner ON employee_tasks(owner_id, seq);
CREATE INDEX IF NOT EXISTS employee_tasks_state ON employee_tasks(state);
CREATE TABLE IF NOT EXISTS employee_task_turns(
  task_seq INTEGER NOT NULL,
  no INTEGER NOT NULL,
  origin TEXT NOT NULL DEFAULT 'user',
  message TEXT NOT NULL,
  state TEXT NOT NULL,
  job_id TEXT,
  account_id TEXT,
  carried INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  PRIMARY KEY(task_seq, no)
);
CREATE INDEX IF NOT EXISTS employee_task_turns_job ON employee_task_turns(job_id) WHERE job_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS employee_task_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS employee_task_events_task ON employee_task_events(task_seq, id);
`,
  4: `
CREATE TABLE IF NOT EXISTS batches(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  settings TEXT NOT NULL,
  rows TEXT NOT NULL DEFAULT '[]',
  rev INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  batch_id TEXT,
  kind TEXT NOT NULL,
  mode TEXT NOT NULL,
  operation TEXT NOT NULL DEFAULT 'generate',
  prompt TEXT NOT NULL,
  reference_ids TEXT NOT NULL DEFAULT '[]',
  account_pref TEXT NOT NULL DEFAULT 'auto',
  account_id TEXT,
  bound_account_id TEXT,
  source_asset_id TEXT,
  chain_id TEXT,
  step_index INTEGER,
  extend_mode TEXT,
  directive TEXT,
  state TEXT NOT NULL,
  state_until INTEGER,
  priority INTEGER NOT NULL DEFAULT 0,
  attempt_no INTEGER NOT NULL DEFAULT 0,
  pre_submit_failures INTEGER NOT NULL DEFAULT 0,
  download_attempts INTEGER NOT NULL DEFAULT 0,
  error_class TEXT,
  error_message TEXT,
  remote_ref TEXT,
  remote_session_id TEXT,
  baseline_user_msgs INTEGER,
  submit_intent_at INTEGER,
  accepted_at INTEGER,
  result_text TEXT,
  result_text_truncated INTEGER NOT NULL DEFAULT 0,
  outputs_truncated INTEGER NOT NULL DEFAULT 0,
  choices TEXT NOT NULL DEFAULT '[]',
  conversation_id TEXT,
  client_request_id TEXT,
  api_key_id TEXT,
  api_fingerprint TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER,
  seen INTEGER NOT NULL DEFAULT 1,
  rev INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state);
CREATE INDEX IF NOT EXISTS jobs_batch ON jobs(batch_id);
CREATE INDEX IF NOT EXISTS jobs_client ON jobs(client_request_id);
CREATE INDEX IF NOT EXISTS jobs_account_intent ON jobs(account_id, submit_intent_at);
CREATE INDEX IF NOT EXISTS jobs_session ON jobs(remote_session_id) WHERE remote_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS jobs_conversation ON jobs(conversation_id, seq) WHERE conversation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS jobs_chain_step ON jobs(chain_id, step_index) WHERE chain_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS attempts(
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  account_id TEXT,
  phase TEXT NOT NULL,
  path TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  outcome TEXT,
  error_class TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS attempts_job ON attempts(job_id);
CREATE TABLE IF NOT EXISTS refs(
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image',
  mime TEXT NOT NULL,
  filename TEXT,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS remote_sources(
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  owner_account_id TEXT NOT NULL,
  owner_identity_fp TEXT NOT NULL,
  muse_source TEXT,
  status TEXT NOT NULL DEFAULT 'ok',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS remote_sources_owner ON remote_sources(owner_account_id);
CREATE TABLE IF NOT EXISTS assets(
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  batch_id TEXT,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  filename TEXT,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  bytes INTEGER NOT NULL,
  favorite INTEGER NOT NULL DEFAULT 0,
  trashed_at INTEGER,
  missing INTEGER NOT NULL DEFAULT 0,
  zone_marked INTEGER NOT NULL DEFAULT 0,
  account_alias TEXT,
  prompt TEXT NOT NULL DEFAULT '',
  parent_asset_id TEXT,
  chain_id TEXT,
  step_index INTEGER,
  remote_source_id TEXT,
  created_at INTEGER NOT NULL,
  rev INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS assets_created ON assets(created_at);
CREATE INDEX IF NOT EXISTS assets_job ON assets(job_id);
CREATE INDEX IF NOT EXISTS assets_batch ON assets(batch_id);
CREATE INDEX IF NOT EXISTS assets_chain ON assets(chain_id, created_at);
CREATE TABLE IF NOT EXISTS extend_chains(
  id TEXT PRIMARY KEY,
  account_id TEXT,
  root_asset_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  directive TEXT,
  plan TEXT NOT NULL,
  max_steps INTEGER NOT NULL,
  steps_done INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  reason TEXT,
  last_asset_id TEXT,
  last_duration_ms INTEGER,
  priority INTEGER NOT NULL DEFAULT 0,
  api_key_id TEXT,
  client_request_id TEXT UNIQUE,
  api_fingerprint TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  rev INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS extend_chains_api ON extend_chains(api_key_id);
CREATE TABLE IF NOT EXISTS muse_conversations(
  id TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL,
  conversation TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'media',
  owner_api_key_id TEXT,
  tip_asset_id TEXT,
  reserved_chain_id TEXT,
  unresolved_job_id TEXT,
  busy_job_id TEXT,
  PRIMARY KEY(account_id, conversation)
);
`,
  5: `
CREATE TABLE IF NOT EXISTS api_keys(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  token_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_active_name ON api_keys(name_key) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS api_requests(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  key_id TEXT,
  method TEXT NOT NULL,
  route TEXT NOT NULL,
  status INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  code TEXT,
  ip_masked TEXT,
  via TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_requests_ts ON api_requests(ts);
CREATE TABLE IF NOT EXISTS api_replies(
  client_request_id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_clients(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  scope TEXT NOT NULL,
  grant_types TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS oauth_codes(
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  code_sha256 TEXT NOT NULL,
  challenge TEXT NOT NULL,
  method TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS oauth_tokens(
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  family TEXT NOT NULL,
  scope TEXT NOT NULL,
  refresh_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  replaced_at INTEGER
);
CREATE TABLE IF NOT EXISTS oauth_consents(
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  challenge TEXT NOT NULL,
  method TEXT NOT NULL,
  state TEXT,
  pairing TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  decided_at INTEGER,
  decision TEXT
);
`,
  6: `
CREATE TABLE IF NOT EXISTS muse_code_providers(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  preset TEXT NOT NULL,
  base_url TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  auth_mode TEXT NOT NULL DEFAULT 'bearer',
  last_latency_ms INTEGER,
  available_models TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_daily(
  date TEXT NOT NULL,
  kind TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  turns INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  exact_requests INTEGER NOT NULL DEFAULT 0,
  quota_delta_percent INTEGER NOT NULL DEFAULT 0,
  last_seen_used_percent INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(date, kind, entity_key)
);
CREATE INDEX IF NOT EXISTS idx_usage_daily_date ON usage_daily(date);
CREATE TABLE IF NOT EXISTS usage_hourly(
  hour_start_ms INTEGER NOT NULL,
  kind TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  turns INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  exact_requests INTEGER NOT NULL DEFAULT 0,
  quota_delta_percent INTEGER NOT NULL DEFAULT 0,
  last_seen_used_percent INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(hour_start_ms, kind, entity_key)
);
CREATE INDEX IF NOT EXISTS idx_usage_hourly_ts ON usage_hourly(hour_start_ms);
`,
  7: `
CREATE TABLE IF NOT EXISTS group_chats(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'commander' CHECK(mode IN ('parallel', 'commander', 'review', 'a2a_relay')),
  template_id TEXT,
  shared_context TEXT NOT NULL DEFAULT '',
  max_relay_hops INTEGER NOT NULL DEFAULT 3,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS group_chat_members(
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL CHECK(kind IN ('muse', 'openai', 'cli')),
  alias TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  account_id TEXT,
  provider_id TEXT,
  model_override TEXT,
  cli_id TEXT,
  conversation_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_chat_members_group ON group_chat_members(group_id, sort_order);
CREATE TABLE IF NOT EXISTS group_chat_messages(
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  run_id TEXT,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
  member_id TEXT,
  sender_kind TEXT,
  sender_alias TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'done' CHECK(status IN ('pending', 'running', 'done', 'error', 'cancelled', 'interrupted')),
  error_message TEXT,
  quote_message_id TEXT,
  stage TEXT,
  hop INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_chat_messages_group_seq ON group_chat_messages(group_id, seq);
CREATE INDEX IF NOT EXISTS idx_group_chat_messages_status ON group_chat_messages(status);
`,
  8: `
CREATE TABLE IF NOT EXISTS relay_pairings(
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('lan','worker')),
  token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_relay_pairings_mode_active ON relay_pairings(mode, revoked_at);
`,
  9: `
ALTER TABLE jobs ADD COLUMN origin TEXT NOT NULL DEFAULT 'studio' CHECK(origin IN ('studio', 'direct_chat', 'group_chat', 'workforce'));
CREATE INDEX IF NOT EXISTS idx_jobs_origin ON jobs(origin, seq);
UPDATE jobs
   SET origin = 'group_chat'
 WHERE kind = 'chat'
   AND (
     client_request_id LIKE 'gc\\_%' ESCAPE '\\'
     OR prompt LIKE 'Your role in this group chat:%'
   );
UPDATE jobs
   SET origin = 'workforce'
 WHERE kind = 'chat'
   AND origin = 'studio'
   AND client_request_id LIKE 'staff-turn:%';
UPDATE jobs
   SET origin = 'direct_chat'
 WHERE kind = 'chat'
   AND origin = 'studio'
   AND (
     client_request_id LIKE 'chat\\_%' ESCAPE '\\'
     OR api_key_id IS NULL
   );
`
};

export interface OpenResult {
  db: SqliteDatabase;
  migratedFrom: number | null;
  backupPath: string | null;
}

export class MigrationError extends Error {
  constructor(
    message: string,
    public readonly restoredFrom: string | null
  ) {
    super(message);
    this.name = 'MigrationError';
  }
}

export class CorruptStoreError extends MigrationError {
  constructor(message: string) {
    super(message, null);
    this.name = 'CorruptStoreError';
  }
}

const CORRUPT_RE = /not a database|malformed|corrupt|file is encrypted/i;

export function loadNodeSqlite(): SqliteModule {
  // Loaded dynamically so TypeScript types stay clean without relying on bleeding-edge @types/node defs.
  return require('node:sqlite') as SqliteModule;
}

const txStateByDb = new WeakMap<SqliteDatabase, { depth: number; seq: number }>();

/**
 * Runs `fn` inside a transaction shared across all stores bound to the same
 * SqliteDatabase connection. Nested calls use unique SAVEPOINTs so cross-store
 * transactions (for example EmployeeStore.tx calling StudioStore.tx) compose cleanly.
 */
export function runInTransaction<T>(db: SqliteDatabase, fn: () => T): T {
  let state = txStateByDb.get(db);
  if (!state) {
    state = { depth: 0, seq: 0 };
    txStateByDb.set(db, state);
  }
  if (state.depth === 0) {
    db.exec('BEGIN IMMEDIATE');
    state.depth = 1;
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already rolled back.
      }
      throw err;
    } finally {
      state.depth = 0;
    }
  }

  state.seq += 1;
  const sp = `rjmm_sp_${state.seq}`;
  state.depth += 1;
  db.exec(`SAVEPOINT ${sp}`);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      db.exec(`RELEASE SAVEPOINT ${sp}`);
    } catch {
      // Ignore savepoint rollback failure.
    }
    throw err;
  } finally {
    state.depth -= 1;
  }
}

export function readSchemaVersion(db: SqliteDatabase): number {
  try {
    const row = db
      .prepare("SELECT value FROM meta WHERE key='schema_version'")
      .get() as { value?: string } | undefined;
    return row?.value ? Number(row.value) : 0;
  } catch {
    return 0;
  }
}

/**
 * Deletes an account and clears any dangling `project_chats.account_id`
 * references inside a single transaction (compatible with existing DBs).
 */
export function deleteAccountRecords(db: SqliteDatabase, accountId: string): void {
  runInTransaction(db, () => {
    db.prepare("UPDATE project_chats SET account_id = '' WHERE account_id = ?").run(accountId);
    const hasGroupMembers = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='group_chat_members'")
      .get();
    if (hasGroupMembers) {
      db.prepare('DELETE FROM group_chat_members WHERE account_id = ?').run(accountId);
    }
    db.prepare('DELETE FROM accounts WHERE id = ?').run(accountId);
  });
}

export function requirePlainObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

export function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string.`);
  }
  return value;
}

export function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required.`);
  }
  return value.trim();
}

export function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string.`);
  }
  return value;
}

export function optionalNullableString(value: unknown, label: string): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string or null.`);
  }
  return value;
}

export function requireOneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string
): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new Error(`${label} must be one of: ${allowed.join(', ')}.`);
  }
  return value as T;
}

export function normalizeParseBatchDefaults(
  raw: unknown
): { kind: 'image' | 'video'; mode: 'text' | 'reference'; repeat: number } {
  const obj = raw === undefined || raw === null ? {} : requirePlainObject(raw, 'Batch defaults');
  let kind: 'image' | 'video' = 'image';
  if (obj.kind !== undefined) {
    kind = requireOneOf(obj.kind, ['image', 'video'] as const, 'Batch default kind');
  }
  let mode: 'text' | 'reference' = 'text';
  if (obj.mode !== undefined) {
    mode = requireOneOf(obj.mode, ['text', 'reference'] as const, 'Batch default mode');
  }
  let repeat = 1;
  if (obj.repeat !== undefined) {
    if (typeof obj.repeat !== 'number' || !Number.isFinite(obj.repeat)) {
      throw new Error('Batch default repeat must be a finite number.');
    }
    repeat = Math.max(1, Math.min(20, Math.trunc(obj.repeat)));
  }
  return { kind, mode, repeat };
}

export function openDatabase(
  sqlite: SqliteModule,
  file: string,
  backupDir: string,
  opts: {
    targetVersion?: number;
    migrations?: Record<number, string>;
    now?: () => number;
  } = {}
): OpenResult {
  const target = opts.targetVersion ?? SCHEMA_VERSION;
  const migrations = opts.migrations ?? MIGRATIONS;
  const now = opts.now ?? Date.now;

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  const existed = fs.existsSync(file);
  let db: SqliteDatabase;

  try {
    db = new sqlite.DatabaseSync(file);
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    if (CORRUPT_RE.test(msg)) {
      throw new CorruptStoreError(`Local database is corrupt (${msg}).`);
    }
    throw err;
  }

  try {
    db.exec(CONNECTION_PRAGMAS);
    const integrity = db.prepare('PRAGMA quick_check').get() as Record<string, string> | undefined;
    if (integrity && Object.values(integrity)[0] !== 'ok') {
      throw new CorruptStoreError('Local database failed integrity check (PRAGMA quick_check).');
    }
  } catch (err) {
    try {
      db.close();
    } catch {
      // Ignore close errors while handling corrupt store.
    }
    if (err instanceof CorruptStoreError) {
      throw err;
    }
    const msg = String((err as Error)?.message ?? err);
    if (CORRUPT_RE.test(msg)) {
      throw new CorruptStoreError(`Local database is corrupt (${msg}).`);
    }
    throw err;
  }

  const current = readSchemaVersion(db);
  if (current > target) {
    db.close();
    throw new MigrationError(
      `Database schema version (v${current}) is newer than this app supports (v${target}).`,
      null
    );
  }

  if (current === target) {
    return { db, migratedFrom: null, backupPath: null };
  }

  let backupPath: string | null = null;
  if (existed && current > 0) {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    backupPath = path.join(backupDir, `before-v${target}-from-v${current}-${now()}.sqlite`);
    db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
  }

  try {
    for (let v = current + 1; v <= target; v += 1) {
      const sql = migrations[v];
      if (!sql) {
        throw new Error(`Missing migration step for schema v${v}.`);
      }
      db.exec('BEGIN IMMEDIATE');
      db.exec(sql);
      db.prepare(
        "INSERT INTO meta(key, value) VALUES('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).run(String(v));
      db.exec('COMMIT');
    }
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Already rolled back.
    }
    db.close();
    if (backupPath && fs.existsSync(backupPath)) {
      for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(file + suffix, { force: true });
      }
      fs.copyFileSync(backupPath, file);
    }
    throw new MigrationError(
      `Database migration failed: ${String((err as Error)?.message ?? err)}`,
      backupPath
    );
  }

  return { db, migratedFrom: existed ? current : null, backupPath };
}

export function dailyBackup(
  db: SqliteDatabase,
  backupDir: string,
  now: number = Date.now()
): string | null {
  const d = new Date(now);
  const key = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const target = path.join(backupDir, `daily-${key}.sqlite`);
  if (fs.existsSync(target)) {
    return null;
  }
  fs.mkdirSync(backupDir, { recursive: true });
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);

  const daily = fs
    .readdirSync(backupDir)
    .filter((f) => /^daily-\d{8}\.sqlite$/.test(f))
    .sort();
  for (const oldFile of daily.slice(0, Math.max(0, daily.length - 7))) {
    fs.rmSync(path.join(backupDir, oldFile), { force: true });
  }
  return target;
}

export function latestGoodBackup(
  sqlite: SqliteModule,
  backupDir: string
): { path: string; mtimeMs: number } | null {
  if (!fs.existsSync(backupDir)) {
    return null;
  }
  const files = fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith('.sqlite'))
    .map((f) => {
      const fullPath = path.join(backupDir, f);
      return { path: fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const entry of files) {
    try {
      const db = new sqlite.DatabaseSync(entry.path, { readOnly: true });
      try {
        const res = db.prepare('PRAGMA quick_check').get() as Record<string, string> | undefined;
        if (res && Object.values(res)[0] === 'ok' && readSchemaVersion(db) > 0) {
          return entry;
        }
      } finally {
        db.close();
      }
    } catch {
      // Unreadable backup; keep checking older backups.
    }
  }
  return null;
}

export function restoreFromBackup(
  file: string,
  backupPath: string,
  now: number = Date.now()
): string {
  const kept = `${file}.corrupt-${now}`;
  if (fs.existsSync(file)) {
    fs.renameSync(file, kept);
  }
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(file + suffix)) {
      fs.renameSync(file + suffix, kept + suffix);
    }
  }
  fs.copyFileSync(backupPath, file);
  return kept;
}

export function recoverDatabaseFromLatestBackup(
  sqlite: SqliteModule,
  file: string,
  backupDir: string,
  opts?: { dryRun?: boolean; now?: number }
):
  | { available: false; restored: false }
  | { available: true; restored: false; backupPath: string }
  | { available: true; restored: true; backupPath: string; keptPath: string } {
  const candidate = latestGoodBackup(sqlite, backupDir);
  if (!candidate) {
    return { available: false, restored: false };
  }
  if (opts?.dryRun) {
    return { available: true, restored: false, backupPath: candidate.path };
  }
  const keptPath = restoreFromBackup(file, candidate.path, opts?.now ?? Date.now());
  return { available: true, restored: true, backupPath: candidate.path, keptPath };
}
