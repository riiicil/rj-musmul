import { checkProfileOp, checkRelPath, dirOf, PROFILE_WRITE_CHUNK } from '../workforce/profileScope';

// Only path through which the app accesses Muse's file service for employee profiles.
// `runProfileFs` runs inside the account's hidden gateway page so path scope is enforced a second time immediately
// before hitting Muse.
//  - File contents are read exclusively through `/fs/raw` (`profileRawPath`); `/fs/read` injects notes into home files.
//  - Writes create at most ONE missing parent folder, only after verifying the folder above it exists.
//  - Folders are created by writing a fixed placeholder file (`KEEP_NAME`), removed later by `unkeep`.
//  - Folder paths are never passed to `/fs/delete`; `delete` stats the target first and proceeds only for files.

/** Placeholder file used to materialize an empty directory. Name and contents are fixed here. */
export const KEEP_NAME = '.rjmusmul-keep';
/** Base64 of `rjmusmul\n` (9 bytes). */
export const KEEP_B64 = 'cmptdXNtdWwK';
export const KEEP_SIZE = 9;
/** Maximum entries allowed in a single directory listing. */
export const PFS_LIST_MAX = 5000;
/** Timeout for one list/stat/delete call. */
export const PFS_CALL_TIMEOUT_MS = 45_000;
/** Timeout for one write call. */
export const PFS_WRITE_TIMEOUT_MS = 120_000;
/** Maximum base64 character length for a single write chunk. */
export const PFS_B64_MAX = Math.ceil(PROFILE_WRITE_CHUNK / 3) * 4;

export type PfsOp = 'list' | 'stat' | 'write' | 'delete' | 'mkdir' | 'unkeep';
export const PFS_OPS: readonly PfsOp[] = ['list', 'stat', 'write', 'delete', 'mkdir', 'unkeep'];
/** Worst-case time budget per operation, used by main process guards. */
export const PFS_OP_BUDGET_MS: Record<PfsOp, number> = {
  list: PFS_CALL_TIMEOUT_MS,
  stat: PFS_CALL_TIMEOUT_MS,
  write: PFS_CALL_TIMEOUT_MS + PFS_WRITE_TIMEOUT_MS,
  delete: 2 * PFS_CALL_TIMEOUT_MS,
  mkdir: 2 * PFS_CALL_TIMEOUT_MS + PFS_WRITE_TIMEOUT_MS,
  unkeep: 2 * PFS_CALL_TIMEOUT_MS,
};

export type PfsCode =
  | 'ok'
  /** Refused locally by this bridge; no request was sent to Muse. */
  | 'refused'
  | 'not_found'
  | 'exists'
  | 'not_file'
  | 'not_dir'
  | 'no_parent'
  | 'too_many'
  | 'denied'
  /** No answer before timeout; remote state may or may not have changed. */
  | 'timeout'
  /** HTTP 5xx from the gateway proxy in front of Muse. */
  | 'gateway'
  /** Channel failed inside the page (socket closed). */
  | 'lost'
  | 'bad_reply'
  | 'failed';
export const PFS_CODES: readonly PfsCode[] = [
  'ok',
  'refused',
  'not_found',
  'exists',
  'not_file',
  'not_dir',
  'no_parent',
  'too_many',
  'denied',
  'timeout',
  'gateway',
  'lost',
  'bad_reply',
  'failed',
];

export type PfsKind = 'file' | 'dir' | 'other';

export interface PfsEntry {
  name: string;
  kind: PfsKind;
  size: number | null;
  /** Unix epoch milliseconds reported by Muse, or null if omitted. */
  mtime: number | null;
}

export interface PfsStat {
  kind: PfsKind;
  size: number | null;
  mtime: number | null;
}

/** Result handed back to main; never carries file contents. */
export interface PfsReply {
  ok: boolean;
  /** HTTP status of the last request sent to Muse; null if none was sent or it timed out. */
  status: number | null;
  code: PfsCode;
  /** English refusal reason or shortened Muse error message. */
  message: string | null;
  entries?: PfsEntry[];
  stat?: PfsStat | null;
  /** mkdir: true when this call created the directory placeholder. */
  created?: boolean;
}

/** Executes one JSON request against Muse's gateway daemon. May throw when the channel is down. */
export type PfsJson = (method: 'POST', path: string, body: unknown, ms: number) => Promise<{ status: number | null; data: unknown }>;

const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});

/** Converts a timestamp (seconds, ms, numeric string, or ISO date) into epoch milliseconds. */
export function toMillis(v: unknown): number | null {
  let n: number | null = null;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && v.trim()) n = /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : Date.parse(v);
  if (n === null || !Number.isFinite(n) || n <= 0) return null;
  return Math.round(n < 1e11 ? n * 1000 : n);
}

function kindOf(v: unknown): PfsKind {
  return v === 'file' ? 'file' : v === 'dir' || v === 'directory' || v === 'folder' ? 'dir' : 'other';
}

function sizeOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function errorText(status: number | null, data: unknown): string | null {
  const d = rec(data);
  const e = rec(d.error);
  const text = `${typeof e.code === 'string' ? e.code : ''} ${
    typeof e.message === 'string' ? e.message : typeof d.error === 'string' ? d.error : ''
  }`.trim();
  return (text || (status === null ? '' : `HTTP ${status}`)).slice(0, 200) || null;
}

function failure(status: number | null, data: unknown, lost = false): PfsReply {
  const code: PfsCode = lost
    ? 'lost'
    : status === null
      ? 'timeout'
      : status === 404
        ? 'not_found'
        : status === 409
          ? 'exists'
          : status === 401 || status === 403
            ? 'denied'
            : status >= 500
              ? 'gateway'
              : 'failed';
  return { ok: false, status, code, message: errorText(status, data) };
}

const refused = (message: string): PfsReply => ({ ok: false, status: null, code: 'refused', message });
const done = (status: number | null = 200): PfsReply => ({ ok: true, status, code: 'ok', message: null });
const nope = (code: PfsCode, status: number | null, message: string): PfsReply => ({ ok: false, status, code, message });

function accepted(r: { status: number | null; data: unknown }): boolean {
  return r.status === 200 && rec(r.data).ok !== false;
}

/** Normalises a `/fs/list` reply into entries, or null when missing an entries array. */
export function normaliseList(data: unknown): { entries: PfsEntry[]; tooMany: boolean } | null {
  const d = rec(data);
  const raw = Array.isArray(d.entries) ? d.entries : Array.isArray(rec(d.result).entries) ? (rec(d.result).entries as unknown[]) : null;
  if (!raw) return null;
  if (raw.length > PFS_LIST_MAX) return { entries: [], tooMany: true };
  const entries: PfsEntry[] = [];
  for (const item of raw) {
    const e = rec(item);
    const name = e.name;
    if (typeof name !== 'string' || !name || name.length > 512 || name.includes('/') || name === '.' || name === '..') continue;
    const kind = kindOf(e.type ?? e.kind);
    entries.push({ name, kind, size: kind === 'file' ? sizeOf(e.size) : null, mtime: toMillis(e.modifiedAt ?? e.modified_ms ?? e.mtime) });
  }
  return { entries, tooMany: false };
}

/** Normalises a `/fs/stat` reply into metadata, or null when kind/type is absent. */
export function normaliseStat(data: unknown): PfsStat | null {
  const d = rec(data);
  const r = d.result && typeof d.result === 'object' ? rec(d.result) : d;
  if (r.kind === undefined && r.type === undefined) return null;
  const kind = kindOf(r.kind ?? r.type);
  return { kind, size: kind === 'file' ? sizeOf(r.size) : null, mtime: toMillis(r.modified_ms ?? r.modifiedAt ?? r.mtime) };
}

/** Returns the percent-encoded `/fs/raw` path for a readable profile file, or null if refused. */
export function profileRawPath(path: unknown): string | null {
  const c = checkProfileOp('read', path);
  if (!c.ok) return null;
  try {
    return `/${c.path.split('/').map(encodeURIComponent).join('/')}`;
  } catch {
    return null;
  }
}

/** Executes one scoped profile file operation against Muse after validating with `checkProfileOp`. */
export async function runProfileFs(json: PfsJson, op: unknown, args: unknown): Promise<PfsReply> {
  const a = rec(args);
  const call = async (route: string, body: Rec, ms: number): Promise<{ status: number | null; data: unknown; lost: boolean }> => {
    try {
      const r = await json('POST', `/fs/${route}`, body, ms);
      return { status: r.status, data: r.data, lost: false };
    } catch (e) {
      return { status: null, data: { error: { message: String((e as Error)?.message ?? e) } }, lost: true };
    }
  };
  const stat = async (path: string): Promise<PfsReply> => {
    const r = await call('stat', { path }, PFS_CALL_TIMEOUT_MS);
    if (!accepted(r)) return failure(r.status, r.data, r.lost);
    const st = normaliseStat(r.data);
    return st ? { ...done(r.status), stat: st } : nope('bad_reply', r.status, 'Unexpected Muse response.');
  };
  const list = async (path: string): Promise<PfsReply> => {
    const r = await call('list', { path }, PFS_CALL_TIMEOUT_MS);
    if (!accepted(r)) return failure(r.status, r.data, r.lost);
    const l = normaliseList(r.data);
    if (!l) return nope('bad_reply', r.status, 'Unexpected Muse response.');
    if (l.tooMany) return nope('too_many', r.status, 'Directory contains too many entries.');
    return { ...done(r.status), entries: l.entries };
  };
  const drop = async (path: string): Promise<PfsReply> => {
    const r = await call('delete', { path, recursive: false }, PFS_CALL_TIMEOUT_MS);
    return accepted(r) ? done(r.status) : failure(r.status, r.data, r.lost);
  };
  const isDir = async (dir: string): Promise<PfsReply> => {
    if (dir === '.') return done(null);
    const st = await stat(dir);
    if (!st.ok) return st.code === 'not_found' ? nope('no_parent', st.status, 'Parent directory is missing.') : st;
    return st.stat?.kind === 'dir' ? st : nope('not_dir', st.status, 'Path is not a directory.');
  };

  switch (op) {
    case 'list': {
      const c = checkProfileOp('list', a.path);
      return c.ok ? list(c.path) : refused(c.reason);
    }
    case 'stat': {
      const c = checkProfileOp('stat', a.path);
      return c.ok ? stat(c.path) : refused(c.reason);
    }
    case 'write': {
      const c = checkProfileOp('write', a.path);
      if (!c.ok) return refused(c.reason);
      const b64 = a.b64;
      if (typeof b64 !== 'string' || b64.length > PFS_B64_MAX || b64.length % 4 !== 0 || !B64_RE.test(b64)) {
        return refused('Invalid write payload.');
      }
      const append = a.append === true;
      const makeParent = a.makeParent === true;
      if (makeParent) {
        const parent = checkProfileOp('mkdir', dirOf(c.path));
        if (append || !parent.ok) return refused('Operation is not permitted on this profile.');
        const up = await isDir(dirOf(parent.path));
        if (!up.ok) return up;
      }
      const r = await call('write', { path: c.path, data_base64: b64, overwrite: !append, append, create_parent: makeParent }, PFS_WRITE_TIMEOUT_MS);
      if (accepted(r)) return done(r.status);
      return r.status === 404 ? nope('no_parent', 404, errorText(404, r.data) ?? 'HTTP 404') : failure(r.status, r.data, r.lost);
    }
    case 'delete': {
      const c = checkProfileOp('delete', a.path);
      if (!c.ok) return refused(c.reason);
      const st = await stat(c.path);
      if (!st.ok) return st;
      if (st.stat?.kind !== 'file') return nope('not_file', st.status, 'Path is not a file.');
      return drop(c.path);
    }
    case 'mkdir': {
      const c = checkProfileOp('mkdir', a.path);
      if (!c.ok) return refused(c.reason);
      const keep = checkRelPath(`${c.path}/${KEEP_NAME}`);
      if (!keep.ok) return refused(keep.reason);
      const st = await stat(c.path);
      if (st.ok) {
        return st.stat?.kind === 'dir' ? { ...done(st.status), created: false } : nope('not_dir', st.status, 'Path is not a directory.');
      }
      if (st.code !== 'not_found') return st;
      const up = await isDir(dirOf(c.path));
      if (!up.ok) return up;
      const w = await call('write', { path: keep.path, data_base64: KEEP_B64, overwrite: true, append: false, create_parent: true }, PFS_WRITE_TIMEOUT_MS);
      return accepted(w) ? { ...done(w.status), created: true } : failure(w.status, w.data, w.lost);
    }
    case 'unkeep': {
      const c = checkProfileOp('mkdir', a.path);
      if (!c.ok) return refused(c.reason);
      const keep = checkRelPath(`${c.path}/${KEEP_NAME}`);
      if (!keep.ok) return refused(keep.reason);
      const st = await stat(keep.path);
      if (!st.ok) return st.code === 'not_found' ? done(st.status) : st;
      if (st.stat?.kind !== 'file' || st.stat.size !== KEEP_SIZE) return nope('not_file', st.status, 'Path is not a file.');
      return drop(keep.path);
    }
    default:
      return refused('Operation is not permitted on this profile.');
  }
}
