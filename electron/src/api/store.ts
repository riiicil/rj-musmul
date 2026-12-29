// SQLite persistence for API keys (SHA-256 digests only), request audit logs,
// idempotent response cache, and key-scoped job/asset ownership lookups.
// Zero Electron imports; English-only; zero native emoji.

import type { SqliteDatabase } from '../storage/db';
import { TERMINAL, type StudioJobState } from '../workforce/studioRules';
import {
  API_LOG_MAX_ROWS,
  API_LOG_PRUNE_INTERVAL,
  API_LOG_RETENTION_DAYS,
  API_REPLIES_MAX_ROWS,
  API_REPLIES_PRUNE_INTERVAL,
  API_REPLIES_TTL_MS,
  DUMMY_HASH,
  keyPrefix,
  parseApiScope,
  parseKeyId,
  sha256Hex,
  timingSafeStringEqual,
  type ApiKeyView,
  type ApiRequestLog,
  type ApiScope
} from './types';

export interface ApiStoreOptions {
  maxLogRows?: number;
  logPruneInterval?: number;
  maxReplies?: number;
  replyPruneInterval?: number;
  replyTtlMs?: number;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  scope: ApiScope;
  tokenSha256: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface RequestRecord {
  ts: number;
  keyId: string | null;
  method: string;
  route: string;
  status: number;
  durationMs: number;
  code: string | null;
  ipMasked: string | null;
  via: 'local' | 'lan' | 'tunnel' | 'domain';
}

type Row = Record<string, unknown>;
const N = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const S = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function mapKey(r: Row): ApiKeyRow {
  return {
    id: String(r.id),
    name: String(r.name),
    scope: parseApiScope(r.scope),
    tokenSha256: String(r.token_sha256),
    createdAt: Number(r.created_at),
    lastUsedAt: N(r.last_used_at),
    revokedAt: N(r.revoked_at)
  };
}

export function keyView(k: ApiKeyRow): ApiKeyView {
  return {
    id: k.id,
    name: k.name,
    scope: k.scope,
    prefix: keyPrefix(k.id),
    createdAt: k.createdAt,
    lastUsedAt: k.lastUsedAt,
    revokedAt: k.revokedAt
  };
}

const TERMINAL_LIST = [...TERMINAL];

function normalizeNameKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export class ApiStore {
  private readonly maxLogRows: number;
  private readonly logPruneInterval: number;
  private readonly maxReplies: number;
  private readonly replyPruneInterval: number;
  private readonly replyTtlMs: number;
  private logsSincePrune = 0;
  private repliesSincePrune = 0;

  constructor(
    private readonly db: SqliteDatabase,
    opts: ApiStoreOptions = {}
  ) {
    this.maxLogRows = opts.maxLogRows ?? API_LOG_MAX_ROWS;
    this.logPruneInterval = opts.logPruneInterval ?? API_LOG_PRUNE_INTERVAL;
    this.maxReplies = opts.maxReplies ?? API_REPLIES_MAX_ROWS;
    this.replyPruneInterval = opts.replyPruneInterval ?? API_REPLIES_PRUNE_INTERVAL;
    this.replyTtlMs = opts.replyTtlMs ?? API_REPLIES_TTL_MS;
  }

  keyView(k: ApiKeyRow): ApiKeyView {
    return keyView(k);
  }

  // ------------------------------------------------------------------ keys

  listKeys(): ApiKeyRow[] {
    const rows = this.db
      .prepare('SELECT * FROM api_keys ORDER BY created_at DESC, id ASC')
      .all() as Row[];
    return rows.map(mapKey);
  }

  getKey(id: string): ApiKeyRow | null {
    const r = this.db.prepare('SELECT * FROM api_keys WHERE id=?').get(id) as Row | undefined;
    return r ? mapKey(r) : null;
  }

  findKeyByToken(token: string): ApiKeyRow | null {
    const keyId = parseKeyId(token);
    const row = keyId ? this.getKey(keyId) : null;
    const digest = sha256Hex(token);
    const ok = timingSafeStringEqual(digest, row ? row.tokenSha256 : DUMMY_HASH);
    if (!row || row.revokedAt !== null || !ok) return null;
    return row;
  }

  activeKeys(): ApiKeyRow[] {
    return this.listKeys().filter((k) => k.revokedAt === null);
  }

  activeNameTaken(name: string): boolean {
    const r = this.db
      .prepare('SELECT 1 FROM api_keys WHERE name_key=? AND revoked_at IS NULL')
      .get(normalizeNameKey(name));
    return Boolean(r);
  }

  insertKey(k: {
    id: string;
    name: string;
    scope: ApiScope;
    tokenSha256: string;
    now: number;
  }): ApiKeyRow {
    this.db
      .prepare(
        'INSERT INTO api_keys(id, name, name_key, scope, token_sha256, created_at) VALUES(?, ?, ?, ?, ?, ?)'
      )
      .run(k.id, k.name, normalizeNameKey(k.name), k.scope, k.tokenSha256, k.now);
    return this.getKey(k.id)!;
  }

  revokeKey(id: string, now: number): boolean {
    const res = this.db
      .prepare('UPDATE api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
      .run(now, id) as { changes?: number };
    return Number(res?.changes ?? 0) > 0;
  }

  touchKey(id: string, now: number): void {
    this.db.prepare('UPDATE api_keys SET last_used_at=? WHERE id=?').run(now, id);
  }

  // ------------------------------------------------------------------ request log

  insertRequest(r: RequestRecord): void {
    this.db
      .prepare(
        'INSERT INTO api_requests(ts, key_id, method, route, status, duration_ms, code, ip_masked, via) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        r.ts,
        r.keyId,
        r.method,
        r.route,
        r.status,
        Math.round(r.durationMs),
        r.code,
        r.ipMasked,
        r.via
      );
    this.logsSincePrune += 1;
    if (this.logsSincePrune >= this.logPruneInterval) {
      this.logsSincePrune = 0;
      this.pruneRequests(r.ts);
    }
  }

  recentRequests(limit = 50): ApiRequestLog[] {
    const rows = this.db
      .prepare(
        `SELECT r.*, COALESCE(k.name, o.name) AS key_name
           FROM api_requests r
           LEFT JOIN api_keys k ON k.id = r.key_id
           LEFT JOIN oauth_clients o ON o.id = r.key_id
          ORDER BY r.seq DESC
          LIMIT ?`
      )
      .all(limit) as Row[];
    return rows.map((r) => ({
      seq: Number(r.seq),
      ts: Number(r.ts),
      keyName: S(r.key_name),
      method: String(r.method),
      route: String(r.route),
      status: Number(r.status),
      durationMs: Number(r.duration_ms),
      code: S(r.code),
      ipMasked: S(r.ip_masked),
      via: (S(r.via) ?? 'local') as ApiRequestLog['via']
    }));
  }

  countRequests(): number {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM api_requests').get() as Row;
    return Number(r.n ?? 0);
  }

  pruneRequests(now: number): number {
    this.logsSincePrune = 0;
    const cutoff = now - API_LOG_RETENTION_DAYS * 86_400_000;
    const oldRes = this.db
      .prepare('DELETE FROM api_requests WHERE ts < ?')
      .run(cutoff) as { changes?: number };
    let removed = Number(oldRes?.changes ?? 0);
    const extra = this.countRequests() - this.maxLogRows;
    if (extra > 0) {
      const capRes = this.db
        .prepare(
          'DELETE FROM api_requests WHERE seq IN (SELECT seq FROM api_requests ORDER BY seq ASC LIMIT ?)'
        )
        .run(extra) as { changes?: number };
      removed += Number(capRes?.changes ?? 0);
    }
    return removed;
  }

  // ------------------------------------------------------------------ idempotent replies

  countReplies(): number {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM api_replies').get() as Row;
    return Number(r.n ?? 0);
  }

  pruneReplies(now: number): number {
    this.repliesSincePrune = 0;
    const cutoff = now - this.replyTtlMs;
    const oldRes = this.db
      .prepare('DELETE FROM api_replies WHERE created_at < ?')
      .run(cutoff) as { changes?: number };
    let removed = Number(oldRes?.changes ?? 0);
    const extra = this.countReplies() - this.maxReplies;
    if (extra > 0) {
      const capRes = this.db
        .prepare(
          'DELETE FROM api_replies WHERE rowid IN (SELECT rowid FROM api_replies ORDER BY created_at ASC, rowid ASC LIMIT ?)'
        )
        .run(extra) as { changes?: number };
      removed += Number(capRes?.changes ?? 0);
    }
    return removed;
  }

  saveReply(clientRequestId: string, body: string, now: number): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO api_replies(client_request_id, body, created_at) VALUES(?, ?, ?)'
      )
      .run(clientRequestId, body, now);
    this.repliesSincePrune += 1;
    if (this.repliesSincePrune >= this.replyPruneInterval) {
      this.repliesSincePrune = 0;
      this.pruneReplies(now);
    }
  }

  getReply(clientRequestId: string, now?: number): string | null {
    const r = this.db
      .prepare('SELECT body, created_at FROM api_replies WHERE client_request_id=?')
      .get(clientRequestId) as Row | undefined;
    if (!r) return null;
    if (now !== undefined && Number(r.created_at) < now - this.replyTtlMs) {
      this.db.prepare('DELETE FROM api_replies WHERE client_request_id=?').run(clientRequestId);
      return null;
    }
    return String(r.body);
  }

  // ------------------------------------------------------------------ ownership & pagination

  countUnfinished(keyId: string): number {
    const ph = TERMINAL_LIST.map(() => '?').join(', ');
    const r = this.db
      .prepare(`SELECT COUNT(*) AS n FROM jobs WHERE api_key_id=? AND state NOT IN (${ph})`)
      .get(keyId, ...TERMINAL_LIST) as Row;
    return Number(r.n ?? 0);
  }

  jobOwner(jobId: string): string | null {
    const r = this.db
      .prepare('SELECT api_key_id FROM jobs WHERE id=?')
      .get(jobId) as Row | undefined;
    return r ? S(r.api_key_id) : null;
  }

  assetOwner(assetId: string): string | null {
    const r = this.db
      .prepare(
        'SELECT j.api_key_id AS k FROM assets a JOIN jobs j ON j.id = a.job_id WHERE a.id=?'
      )
      .get(assetId) as Row | undefined;
    return r ? S(r.k) : null;
  }

  jobIdsPage(
    keyId: string,
    states: readonly StudioJobState[] | null,
    cursor: number | null,
    limit: number
  ): { ids: string[]; nextCursor: number | null } {
    const args: Array<string | number> = [keyId];
    let where = 'api_key_id=?';
    if (states?.length) {
      where += ` AND state IN (${states.map(() => '?').join(', ')})`;
      args.push(...states);
    }
    if (cursor !== null) {
      where += ' AND seq < ?';
      args.push(cursor);
    }
    const rows = this.db
      .prepare(`SELECT id, seq FROM jobs WHERE ${where} ORDER BY seq DESC LIMIT ?`)
      .all(...args, limit + 1) as Row[];
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    return {
      ids: page.map((r) => String(r.id)),
      nextCursor: more ? Number(page[page.length - 1].seq) : null
    };
  }

  openChainUsingAsset(assetId: string): boolean {
    const r = this.db
      .prepare(
        `SELECT 1 FROM extend_chains c
          WHERE c.status IN ('running', 'waiting', 'needs_review')
            AND (
              c.root_asset_id = ?
              OR c.last_asset_id = ?
              OR EXISTS (SELECT 1 FROM assets a WHERE a.id = ? AND a.chain_id = c.id)
            )
          LIMIT 1`
      )
      .get(assetId, assetId, assetId);
    return Boolean(r);
  }
}
