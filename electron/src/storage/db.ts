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

export const SCHEMA_VERSION = 1;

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
