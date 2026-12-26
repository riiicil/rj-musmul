// Defines which files on a Muse account belong to an employee profile. Pure TypeScript.
// This is the single policy gate deciding whether a path may be read, written, or deleted: main checks it first and
// the gateway page bundle checks it again before issuing any request. Paths are relative to the Muse home folder.

export const PROFILE_PATH_MAX = 512;
export const PROFILE_FILE_MAX = 4 * 1024 * 1024;
export const PROFILE_FILES_MAX = 2000;
export const PROFILE_TOTAL_MAX = 64 * 1024 * 1024;
/** Files larger than this are uploaded in chunks (256 KiB leaves headroom below the ~300 KiB measured limit). */
export const PROFILE_WRITE_CHUNK = 256 * 1024;

/** The eight files directly in the Muse home folder, in display order. */
export const HOME_FILES = [
  'IDENTITY.md',
  'SOUL.md',
  'MEMORY.md',
  'USER.md',
  'AGENTS.md',
  'TOOLS.md',
  'HEARTBEAT.md',
  'PROACTIVE_PREFERENCES.md',
] as const;
const HOME_SET: ReadonlySet<string> = new Set(HOME_FILES);
export const MEMORY_DIR = 'memory';
export const SKILLS_DIR = 'workspace/custom-skills';
export const CONFIG_DIR = 'config';
/** Backed up for reference, never overwritten onto another account. */
export const CONFIG_FILES = ['config/skills.yaml', 'config/home.yaml'] as const;
const CONFIG_SET: ReadonlySet<string> = new Set(CONFIG_FILES);

export type ProfileGroup = 'home' | 'memory' | 'skills' | 'config';
export const PROFILE_GROUPS: readonly ProfileGroup[] = ['home', 'memory', 'skills', 'config'];
export const PROFILE_GROUP_LABEL: Record<ProfileGroup, string> = {
  home: 'Home Files',
  memory: 'Memory',
  skills: 'Custom Skills',
  config: 'Config',
};

export type PathCheck = { ok: true; path: string } | { ok: false; reason: string };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Checks that a value is a valid relative Muse path: 1-512 chars, no leading `/`, no `\`, no control characters,
 * and no empty, `.`, or `..` segments. Paths are never rewritten; invalid paths are refused verbatim.
 */
export function checkRelPath(raw: unknown): PathCheck {
  if (typeof raw !== 'string' || raw.length === 0) return { ok: false, reason: 'Path is empty.' };
  if (raw.length > PROFILE_PATH_MAX) return { ok: false, reason: `Path exceeds ${PROFILE_PATH_MAX} characters.` };
  if (raw.startsWith('/') || raw.includes('\\') || CONTROL.test(raw)) return { ok: false, reason: 'Invalid path.' };
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') return { ok: false, reason: 'Invalid path.' };
  }
  return { ok: true, path: raw };
}

/** Returns the profile group for `path`, or null if it is outside the profile. Case-sensitive. */
export function profileGroup(path: string): ProfileGroup | null {
  if (!checkRelPath(path).ok) return null;
  if (HOME_SET.has(path)) return 'home';
  if (path.startsWith(`${MEMORY_DIR}/`)) return 'memory';
  if (path.startsWith(`${SKILLS_DIR}/`)) return 'skills';
  if (CONFIG_SET.has(path)) return 'config';
  return null;
}

export function inProfile(path: string): boolean {
  return profileGroup(path) !== null;
}

/** Files eligible to transfer to another account: all profile groups except config. */
export function isRestorable(path: string): boolean {
  const g = profileGroup(path);
  return g !== null && g !== 'config';
}

/** Extra destination files may be deleted only in memory or skills; home files are never deleted. */
export function isDeletable(path: string): boolean {
  const g = profileGroup(path);
  return g === 'memory' || g === 'skills';
}

/** Folders listed during profile sync, in walk order. `.` is inspected for the eight home files only. */
export const PROFILE_LIST_ROOTS = ['.', MEMORY_DIR, SKILLS_DIR, CONFIG_DIR] as const;

const under = (dir: string, root: string) => dir === root || dir.startsWith(`${root}/`);

function listable(dir: string): boolean {
  return dir === '.' || dir === CONFIG_DIR || under(dir, MEMORY_DIR) || under(dir, SKILLS_DIR);
}

/** Folders that may be created; `workspace` is allowed solely as the parent of `SKILLS_DIR`. */
function creatable(dir: string): boolean {
  return dir === 'workspace' || under(dir, MEMORY_DIR) || under(dir, SKILLS_DIR);
}

export type ProfileOp = 'list' | 'stat' | 'read' | 'write' | 'delete' | 'mkdir';
export const PROFILE_OPS: readonly ProfileOp[] = ['list', 'stat', 'read', 'write', 'delete', 'mkdir'];

const OUTSIDE = 'Path is outside the employee profile scope.';

/**
 * Single gate for employee profile file operations on Muse.
 * `write`/`delete` require restorable/deletable files, `read` requires any profile file, and `list`/`mkdir`
 * require profile folders. Anything else is refused before any network request is sent.
 */
export function checkProfileOp(op: ProfileOp, raw: unknown): PathCheck {
  if (op === 'list' && raw === '.') return { ok: true, path: '.' };
  const c = checkRelPath(raw);
  if (!c.ok) return c;
  const p = c.path;
  switch (op) {
    case 'list':
      return listable(p) ? c : { ok: false, reason: OUTSIDE };
    case 'stat':
      return inProfile(p) || listable(p) || creatable(p) ? c : { ok: false, reason: OUTSIDE };
    case 'read':
      return inProfile(p) ? c : { ok: false, reason: OUTSIDE };
    case 'write':
      if (profileGroup(p) === 'config') return { ok: false, reason: 'Config files are backup-only and cannot be written.' };
      return isRestorable(p) ? c : { ok: false, reason: OUTSIDE };
    case 'delete':
      if (profileGroup(p) === 'home') return { ok: false, reason: 'Home files can never be deleted.' };
      return isDeletable(p) ? c : { ok: false, reason: OUTSIDE };
    case 'mkdir':
      return creatable(p) ? c : { ok: false, reason: OUTSIDE };
    default:
      return { ok: false, reason: OUTSIDE };
  }
}

/** Returns parent folder paths shallowest first (`memory/a/b/c.md` -> `['memory', 'memory/a', 'memory/a/b']`). */
export function parentDirs(path: string): string[] {
  const segs = path.split('/');
  const out: string[] = [];
  for (let i = 1; i < segs.length; i++) out.push(segs.slice(0, i).join('/'));
  return out;
}

export function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '.' : path.slice(0, i);
}

export interface WritePiece {
  offset: number;
  length: number;
  /** false overwrites (first piece); true appends to the existing file. */
  append: boolean;
}

/** Splits a file of `size` bytes into upload pieces of at most `chunk` bytes (empty file = one empty overwrite). */
export function writePieces(size: number, chunk = PROFILE_WRITE_CHUNK): WritePiece[] {
  if (!Number.isInteger(size) || size < 0) throw new Error('size');
  if (!Number.isInteger(chunk) || chunk <= 0) throw new Error('chunk');
  if (size === 0) return [{ offset: 0, length: 0, append: false }];
  const out: WritePiece[] = [];
  for (let off = 0; off < size; off += chunk) {
    out.push({ offset: off, length: Math.min(chunk, size - off), append: off > 0 });
  }
  return out;
}

/** Deterministic code-point comparator used for file lists, plans, and manifests. */
export function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
