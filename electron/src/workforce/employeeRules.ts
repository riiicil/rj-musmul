// Pure TypeScript domain rules, types, planners, retention, and archive checks
// for AI employees. Zero Electron or external dependencies.

import {
  HOME_FILES,
  PROFILE_FILE_MAX,
  PROFILE_FILES_MAX,
  PROFILE_TOTAL_MAX,
  SKILLS_DIR,
  checkRelPath,
  comparePaths,
  dirOf,
  inProfile,
  isDeletable,
  isRestorable,
  parentDirs,
  profileGroup,
  type ProfileGroup
} from './profileScope';

export type Check<T> = { ok: true; value: T } | { ok: false; reason: string };

export class WorkforceCommandError extends Error {
  constructor(
    message: string,
    readonly code: string = 'invalid'
  ) {
    super(message);
    this.name = 'WorkforceCommandError';
  }
}

// ------------------------------------------------------------------ identity

export const EMPLOYEE_NAME_MAX = 60;
export const EMPLOYEE_DESCRIPTION_MAX = 280;
export const HANDLE_MIN = 2;
export const HANDLE_MAX = 40;
export const EMPLOYEE_ID_PREFIX = 'em_';
export const HANDLE_FALLBACK = 'employee';

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const cpCount = (s: string): number => [...s].length;
const cut = (s: string, max: number): string => {
  const cps = [...s];
  return cps.length > max ? `${cps.slice(0, Math.max(0, max - 1)).join('')}...` : s;
};

export const nameKey = (s: string): string =>
  s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

export function validateEmployeeName(
  raw: unknown,
  existing: readonly string[],
  self?: string | null
): Check<string> {
  if (typeof raw !== 'string') return { ok: false, reason: 'Enter an employee name.' };
  const v = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!v) return { ok: false, reason: 'Enter an employee name.' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(v)) {
    return { ok: false, reason: 'Name must not contain control characters.' };
  }
  if (cpCount(v) > EMPLOYEE_NAME_MAX) {
    return { ok: false, reason: `Name must be at most ${EMPLOYEE_NAME_MAX} characters.` };
  }
  const k = nameKey(v);
  const mine = self === null || self === undefined ? null : nameKey(self);
  if (existing.some((e) => nameKey(e) === k && nameKey(e) !== mine)) {
    return { ok: false, reason: 'An employee with that name already exists.' };
  }
  return { ok: true, value: v };
}

export function validateDescription(raw: unknown): Check<string> {
  if (raw === null || raw === undefined) return { ok: true, value: '' };
  if (typeof raw !== 'string') return { ok: false, reason: 'Invalid description.' };
  const v = raw.normalize('NFC').trim();
  if (cpCount(v) > EMPLOYEE_DESCRIPTION_MAX) {
    return { ok: false, reason: `Description must be at most ${EMPLOYEE_DESCRIPTION_MAX} characters.` };
  }
  return { ok: true, value: v };
}

export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u0110\u0111]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const clipSlug = (s: string, max: number): string => s.slice(0, max).replace(/-+$/g, '');

export function makeHandle(name: string, taken: readonly string[]): string {
  let base = clipSlug(slugify(name), HANDLE_MAX);
  if (base.length < HANDLE_MIN) base = HANDLE_FALLBACK;
  const used = new Set(taken.map((t) => t.toLowerCase()));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${clipSlug(base, HANDLE_MAX - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

export function validateHandle(
  raw: unknown,
  taken: readonly string[],
  self?: string | null
): Check<string> {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'Enter a handle.' };
  const v = raw.trim();
  if (v.length < HANDLE_MIN || v.length > HANDLE_MAX) {
    return { ok: false, reason: `Handle must be ${HANDLE_MIN}-${HANDLE_MAX} characters.` };
  }
  if (!HANDLE_RE.test(v)) {
    return { ok: false, reason: 'Handle may contain lowercase ASCII letters, digits, and hyphens only.' };
  }
  if (taken.some((t) => t === v && t !== self)) {
    return { ok: false, reason: 'That handle is already taken.' };
  }
  return { ok: true, value: v };
}

export function isEmployeeId(s: string): boolean {
  return s.startsWith(EMPLOYEE_ID_PREFIX) && s.length > EMPLOYEE_ID_PREFIX.length;
}

export interface EmployeeRefTarget {
  id: string;
  handle: string;
  name: string;
}

export function resolveEmployeeRef<T extends EmployeeRefTarget>(
  ref: unknown,
  all: readonly T[]
): T | null {
  if (typeof ref !== 'string') return null;
  const r = ref.trim();
  if (!r) return null;
  if (isEmployeeId(r)) return all.find((e) => e.id === r) ?? null;
  const lower = r.toLowerCase();
  const byHandle = all.find((e) => e.handle === lower);
  if (byHandle) return byHandle;
  const k = nameKey(r);
  return all.find((e) => nameKey(e.name) === k) ?? null;
}

// ------------------------------------------------------------------ status

export type EmployeeStatus = 'idle' | 'working' | 'syncing' | 'swapping' | 'needs_account';
export const EMPLOYEE_STATUSES: readonly EmployeeStatus[] = [
  'idle',
  'working',
  'syncing',
  'swapping',
  'needs_account'
];
export const EMPLOYEE_STATUS_LABEL: Record<EmployeeStatus, string> = {
  idle: 'Idle',
  working: 'Working',
  syncing: 'Syncing',
  swapping: 'Swapping account',
  needs_account: 'Needs account'
};

export interface StatusInput {
  accountId: string | null;
  swapping: boolean;
  syncing: boolean;
  working: boolean;
}

export function employeeStatus(i: StatusInput): EmployeeStatus {
  if (i.swapping) return 'swapping';
  if (i.syncing) return 'syncing';
  if (i.working) return 'working';
  if (!i.accountId) return 'needs_account';
  return 'idle';
}

export function busyReason(i: Pick<StatusInput, 'swapping' | 'syncing' | 'working'>): string | null {
  if (i.swapping) return 'Employee is currently swapping accounts.';
  if (i.syncing) return 'Employee is currently syncing its profile.';
  if (i.working) return 'Employee has running tasks; wait for them to finish or cancel them first.';
  return null;
}

// ------------------------------------------------------------------ skills

export const SKILL_FILE = 'SKILL.md';
export const SKILL_NAME_MAX = 80;
export const SKILL_DESCRIPTION_MAX = 300;

export interface SkillInfo {
  dir: string;
  name: string;
  description: string;
  path: string;
  files: number;
}

function unquote(v: string): string {
  const s = v.trim();
  if (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    return s.slice(1, -1).trim();
  }
  return s;
}

export function readSkillFrontMatter(text: string): {
  name: string | null;
  description: string | null;
} {
  const out: { name: string | null; description: string | null } = {
    name: null,
    description: null
  };
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return out;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return out;
  const fm = lines.slice(1, end);
  for (let i = 0; i < fm.length; i++) {
    const m = /^(name|description)\s*:\s*(.*)$/.exec(fm[i]);
    if (!m) continue;
    const key = m[1] as 'name' | 'description';
    let value = m[2].trim();
    if (value === '' || /^[>|][+-]?$/.test(value)) {
      const parts: string[] = [];
      while (i + 1 < fm.length && (/^\s+\S/.test(fm[i + 1]) || fm[i + 1].trim() === '')) {
        i++;
        if (fm[i].trim()) parts.push(fm[i].trim());
      }
      value = parts.join(' ');
    } else {
      value = unquote(value);
    }
    if (value && out[key] === null) out[key] = value;
  }
  return out;
}

export function listSkills(
  paths: readonly string[],
  textOf: (path: string) => string | null
): SkillInfo[] {
  const prefix = `${SKILLS_DIR}/`;
  const counts = new Map<string, number>();
  for (const p of paths) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) continue;
    const dir = rest.slice(0, slash);
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  const have = new Set(paths);
  const out: SkillInfo[] = [];
  for (const dir of [...counts.keys()].sort(comparePaths)) {
    const skillPath = `${prefix}${dir}/${SKILL_FILE}`;
    if (!have.has(skillPath)) continue;
    const fm = readSkillFrontMatter(textOf(skillPath) ?? '');
    out.push({
      dir,
      name: cut(fm.name ?? dir, SKILL_NAME_MAX),
      description: cut(fm.description ?? '', SKILL_DESCRIPTION_MAX),
      path: skillPath,
      files: counts.get(dir) ?? 1
    });
  }
  return out;
}

// ------------------------------------------------------------------ retention

export const SNAPSHOT_KEEP_NEWEST = 30;
export const SNAPSHOT_KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SnapshotMeta {
  id: string;
  createdAt: number;
  pinned: boolean;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

export function localDay(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function snapshotsToPrune(
  snaps: readonly SnapshotMeta[],
  now: number,
  dayOf: (t: number) => string = localDay
): string[] {
  const sorted = [...snaps].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
  const keep = new Set<string>();
  sorted.slice(0, SNAPSHOT_KEEP_NEWEST).forEach((s) => keep.add(s.id));
  const days = new Set<string>();
  const from = now - SNAPSHOT_KEEP_DAYS * DAY_MS;
  for (const s of sorted) {
    if (s.pinned) keep.add(s.id);
    if (s.createdAt < from || s.createdAt > now) continue;
    const day = dayOf(s.createdAt);
    if (days.has(day)) continue;
    days.add(day);
    keep.add(s.id);
  }
  return sorted.filter((s) => !keep.has(s.id)).map((s) => s.id);
}

export function unreferencedBlobs(
  stored: Iterable<string>,
  referenced: Iterable<string>
): string[] {
  const ref = new Set(referenced);
  const out: string[] = [];
  for (const h of stored) {
    if (!ref.has(h)) out.push(h);
  }
  return out.sort();
}

// ------------------------------------------------------------------ sync & apply planning

export interface FileRef {
  path: string;
  sha256: string;
  size: number;
}

export interface RemoteEntry {
  path: string;
  size: number;
  mtime: number | null;
}

export interface LocalEntry extends FileRef {
  mtime: number | null;
}

export interface SkippedFile {
  path: string;
  size: number;
  reason: 'too_large' | 'bad_name';
}

export const SKIP_REASON_LABEL: Record<SkippedFile['reason'], string> = {
  too_large: 'Skipped (too large)',
  bad_name: 'Skipped (invalid filename)'
};

export type SyncPlan =
  | {
      ok: true;
      read: RemoteEntry[];
      keep: LocalEntry[];
      removed: string[];
      skipped: SkippedFile[];
    }
  | { ok: false; reason: string };

const HOME_ORDER = new Map<string, number>(HOME_FILES.map((f, i) => [f, i]));
const GROUP_ORDER: Record<ProfileGroup, number> = { home: 0, memory: 1, skills: 2, config: 3 };

export function compareProfilePaths(a: string, b: string): number {
  const ga = profileGroup(a);
  const gb = profileGroup(b);
  const oa = ga ? GROUP_ORDER[ga] : 9;
  const ob = gb ? GROUP_ORDER[gb] : 9;
  if (oa !== ob) return oa - ob;
  if (ga === 'home' && gb === 'home') return (HOME_ORDER.get(a) ?? 0) - (HOME_ORDER.get(b) ?? 0);
  return comparePaths(a, b);
}

export function planSync(
  remote: readonly RemoteEntry[],
  local: readonly LocalEntry[]
): SyncPlan {
  const seen = new Set<string>();
  const inScope: RemoteEntry[] = [];
  const skipped: SkippedFile[] = [];
  let total = 0;

  for (const r of remote) {
    if (!inProfile(r.path) || seen.has(r.path)) continue;
    seen.add(r.path);
    if (!Number.isFinite(r.size) || r.size < 0) {
      return { ok: false, reason: 'Unexpected response from Muse.' };
    }
    if (r.size > PROFILE_FILE_MAX) {
      skipped.push({ path: r.path, size: r.size, reason: 'too_large' });
      continue;
    }
    inScope.push(r);
    total += r.size;
  }

  if (inScope.length > PROFILE_FILES_MAX) {
    return {
      ok: false,
      reason: `Profile has ${inScope.length} files (maximum ${PROFILE_FILES_MAX}).`
    };
  }
  if (total > PROFILE_TOTAL_MAX) {
    return {
      ok: false,
      reason: `Profile is ${Math.ceil(total / 1024 / 1024)} MiB (maximum ${PROFILE_TOTAL_MAX / 1024 / 1024} MiB).`
    };
  }

  const have = new Map(local.map((l) => [l.path, l]));
  const read: RemoteEntry[] = [];
  const keep: LocalEntry[] = [];

  for (const r of inScope) {
    const l = have.get(r.path);
    const unchanged =
      Boolean(l) &&
      profileGroup(r.path) !== 'home' &&
      r.mtime !== null &&
      l!.mtime === r.mtime &&
      l!.size === r.size;
    if (unchanged) keep.push(l!);
    else read.push(r);
  }

  read.sort((a, b) => compareProfilePaths(a.path, b.path));
  keep.sort((a, b) => compareProfilePaths(a.path, b.path));
  const removed = local
    .filter((l) => !seen.has(l.path))
    .map((l) => l.path)
    .sort(compareProfilePaths);
  skipped.sort((a, b) => compareProfilePaths(a.path, b.path));

  return { ok: true, read, keep, removed, skipped };
}

export function mergeSync(
  keep: readonly LocalEntry[],
  fresh: readonly LocalEntry[]
): LocalEntry[] {
  const out = new Map<string, LocalEntry>();
  for (const k of keep) out.set(k.path, k);
  for (const f of fresh) out.set(f.path, f);
  return [...out.values()].sort((a, b) => compareProfilePaths(a.path, b.path));
}

export function sameFiles(a: readonly FileRef[], b: readonly FileRef[]): boolean {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((f) => [f.path, f.sha256]));
  return b.every((f) => m.get(f.path) === f.sha256);
}

export interface FileDiff {
  added: string[];
  changed: string[];
  removed: string[];
}

export function diffFiles(before: readonly FileRef[], after: readonly FileRef[]): FileDiff {
  const b = new Map(before.map((f) => [f.path, f.sha256]));
  const a = new Map(after.map((f) => [f.path, f.sha256]));
  const added: string[] = [];
  const changed: string[] = [];
  for (const [p, h] of a) {
    if (!b.has(p)) added.push(p);
    else if (b.get(p) !== h) changed.push(p);
  }
  const removed = [...b.keys()].filter((p) => !a.has(p));
  return {
    added: added.sort(compareProfilePaths),
    changed: changed.sort(compareProfilePaths),
    removed: removed.sort(compareProfilePaths)
  };
}

export type ApplyMode = 'merge' | 'clean';
export const APPLY_MODES: readonly ApplyMode[] = ['merge', 'clean'];
export const APPLY_MODE_LABEL: Record<ApplyMode, string> = {
  merge: 'Merge',
  clean: 'Clean and replace'
};

export interface ApplyInput {
  source: readonly FileRef[];
  dest: readonly FileRef[];
  destDirs: readonly string[];
  protect?: readonly string[];
  mode: ApplyMode;
}

export type ApplyPlan =
  | {
      ok: true;
      mode: ApplyMode;
      mkdirs: string[];
      writes: FileRef[];
      same: FileRef[];
      deletes: string[];
      kept: string[];
    }
  | { ok: false; reason: string; path?: string };

const pathDepth = (p: string): number => p.split('/').length;

export function planApply(i: ApplyInput): ApplyPlan {
  const src = new Map<string, FileRef>();
  for (const f of i.source) {
    if (!inProfile(f.path)) {
      return { ok: false, reason: 'Path is outside the employee profile scope.', path: f.path };
    }
    if (isRestorable(f.path)) src.set(f.path, f);
  }
  const dst = new Map<string, FileRef>();
  for (const f of i.dest) {
    if (isRestorable(f.path)) dst.set(f.path, f);
  }
  const protect = new Set(i.protect ?? []);
  const writes: FileRef[] = [];
  const same: FileRef[] = [];
  for (const f of src.values()) {
    if (protect.has(f.path)) {
      return {
        ok: false,
        reason: 'Destination file is too large to back up and cannot be overwritten.',
        path: f.path
      };
    }
    if (dst.get(f.path)?.sha256 === f.sha256) same.push(f);
    else writes.push(f);
  }
  const deletes: string[] = [];
  const kept: string[] = [];
  for (const p of dst.keys()) {
    if (src.has(p)) continue;
    if (i.mode === 'clean' && isDeletable(p)) deletes.push(p);
    else kept.push(p);
  }
  for (const p of protect) {
    if (!src.has(p) && !dst.has(p)) kept.push(p);
  }

  const haveDirs = new Set(i.destDirs);
  const mk = new Set<string>();
  const goingAway = new Set(deletes);
  for (const f of writes) {
    if (haveDirs.has(f.path)) {
      return {
        ok: false,
        reason: 'A folder already exists on the destination with the same name as a file.',
        path: f.path
      };
    }
    for (const d of parentDirs(f.path)) {
      if (src.has(d)) {
        return {
          ok: false,
          reason: 'Profile contains a file with the same name as a required folder.',
          path: d
        };
      }
      if ((dst.has(d) && !goingAway.has(d)) || protect.has(d)) {
        return {
          ok: false,
          reason: 'Destination contains a file with the same name as a required folder.',
          path: d
        };
      }
      if (!haveDirs.has(d)) mk.add(d);
    }
  }

  const mkdirs = [...mk].sort((a, b) => pathDepth(a) - pathDepth(b) || comparePaths(a, b));
  return {
    ok: true,
    mode: i.mode,
    mkdirs,
    writes: writes.sort((a, b) => compareProfilePaths(a.path, b.path)),
    same: same.sort((a, b) => compareProfilePaths(a.path, b.path)),
    deletes: deletes.sort(compareProfilePaths),
    kept: kept.sort(compareProfilePaths)
  };
}

export type ApplyStep =
  | { kind: 'delete'; path: string }
  | { kind: 'mkdir'; dir: string }
  | { kind: 'write'; file: FileRef; makeParent: boolean }
  | { kind: 'unkeep'; dir: string };

export function applySteps(p: Extract<ApplyPlan, { ok: true }>): ApplyStep[] {
  const steps: ApplyStep[] = [];
  const mk = new Set(p.mkdirs);
  const early = p.deletes.filter((d) => mk.has(d));
  for (const path of early) steps.push({ kind: 'delete', path });

  const pending = [...p.writes];
  const keeps: string[] = [];
  for (const dir of p.mkdirs) {
    const at = pending.findIndex((f) => dirOf(f.path) === dir);
    if (at < 0) {
      steps.push({ kind: 'mkdir', dir });
      keeps.push(dir);
    } else {
      steps.push({ kind: 'write', file: pending.splice(at, 1)[0], makeParent: true });
    }
  }
  for (const file of pending) steps.push({ kind: 'write', file, makeParent: false });
  for (const dir of keeps.reverse()) steps.push({ kind: 'unkeep', dir });

  const first = new Set(early);
  for (const path of p.deletes) {
    if (!first.has(path)) steps.push({ kind: 'delete', path });
  }
  return steps;
}

export function expectedAfterApply(i: ApplyInput): FileRef[] {
  const out = new Map<string, FileRef>();
  for (const f of i.dest) {
    if (isRestorable(f.path) && !(i.mode === 'clean' && isDeletable(f.path))) {
      out.set(f.path, f);
    }
  }
  for (const f of i.source) {
    if (isRestorable(f.path)) out.set(f.path, f);
  }
  return [...out.values()].sort((a, b) => compareProfilePaths(a.path, b.path));
}

export function loadTouched(
  source: readonly FileRef[],
  backup: readonly FileRef[],
  mode: ApplyMode
): Set<string> {
  const before = new Map<string, string>();
  for (const f of backup) {
    if (isRestorable(f.path)) before.set(f.path, f.sha256);
  }
  const loaded = new Set<string>();
  const touched = new Set<string>();
  for (const f of source) {
    if (!isRestorable(f.path)) continue;
    loaded.add(f.path);
    if (before.get(f.path) !== f.sha256) touched.add(f.path);
  }
  if (mode === 'clean') {
    for (const p of before.keys()) {
      if (!loaded.has(p) && isDeletable(p)) touched.add(p);
    }
  }
  return touched;
}

export function undoScope(
  source: readonly FileRef[],
  backup: readonly FileRef[],
  current: readonly FileRef[],
  mode: ApplyMode,
  errorPath: string | null
): { restore: Set<string>; changed: string[] } {
  const loaded = new Map(source.map((f) => [f.path, f.sha256]));
  const before = new Map(backup.map((f) => [f.path, f.sha256]));
  const now = new Map(current.map((f) => [f.path, f.sha256]));
  const restore = new Set<string>();
  const changed: string[] = [];

  for (const path of loadTouched(source, backup, mode)) {
    const cur = now.get(path);
    if (cur === before.get(path)) continue;
    if (cur === loaded.get(path) || path === errorPath) restore.add(path);
    else changed.push(path);
  }
  changed.sort(compareProfilePaths);
  return { restore, changed };
}

export function hasNothingToLoad(files: readonly FileRef[]): boolean {
  return !files.some((f) => isRestorable(f.path));
}

export interface ApplyCounts {
  written: number;
  deleted: number;
  matched: number;
  kept: number;
}

export function applyCounts(p: Extract<ApplyPlan, { ok: true }>): ApplyCounts {
  return {
    written: p.writes.length,
    deleted: p.deletes.length,
    matched: p.same.length,
    kept: p.kept.length
  };
}

// ------------------------------------------------------------------ archive

export const ARCHIVE_FORMAT = 1;
export const ARCHIVE_MANIFEST = 'employee.json';
export const ARCHIVE_FILES_DIR = 'files/';
export const ARCHIVE_APP = 'rj-musmul';
export const ARCHIVE_MANIFEST_MAX = 2 * 1024 * 1024;

export interface ArchiveManifest {
  format: typeof ARCHIVE_FORMAT;
  app: string;
  name: string;
  handle: string | null;
  description: string;
  exportedAt: string;
  files: FileRef[];
}

export function buildManifest(
  e: { name: string; handle: string | null; description: string },
  files: readonly FileRef[],
  at: number
): ArchiveManifest {
  return {
    format: ARCHIVE_FORMAT,
    app: ARCHIVE_APP,
    name: e.name,
    handle: e.handle,
    description: e.description,
    exportedAt: new Date(at).toISOString(),
    files: files
      .filter((f) => inProfile(f.path))
      .map((f) => ({ path: f.path, sha256: f.sha256, size: f.size }))
      .sort((a, b) => compareProfilePaths(a.path, b.path))
  };
}

export function manifestJson(m: ArchiveManifest): string {
  return `${JSON.stringify(m, null, 2)}\n`;
}

export function archiveEntryName(filePath: string): string {
  return `${ARCHIVE_FILES_DIR}${filePath}`;
}

export function archiveFileName(handle: string, at: number): string {
  const d = new Date(at);
  return `${handle}-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}.zip`;
}

export interface ArchiveEntry {
  name: string;
  size: number;
}

export interface ArchiveFile extends FileRef {
  entry: string;
}

export type ArchiveCheck =
  | { ok: true; manifest: ArchiveManifest; files: ArchiveFile[] }
  | { ok: false; reason: string };

const SHA_RE = /^[0-9a-f]{64}$/;
const badArchive = (reason: string): ArchiveCheck => ({ ok: false, reason });
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function checkArchive(
  entries: readonly ArchiveEntry[],
  manifestText: string | null
): ArchiveCheck {
  if (manifestText === null) return badArchive('Archive is missing employee.json.');
  let raw: unknown;
  try {
    raw = JSON.parse(manifestText);
  } catch {
    return badArchive('employee.json could not be parsed.');
  }
  if (!isRecord(raw)) return badArchive('employee.json is not a valid object.');
  if (raw.format !== ARCHIVE_FORMAT) {
    return badArchive('Unsupported archive format; expected format 1.');
  }
  const name = validateEmployeeName(raw.name, []);
  if (!name.ok) return badArchive('employee.json is missing a valid employee name.');
  const description = validateDescription(raw.description);
  if (!description.ok) return badArchive(description.reason);
  if (!Array.isArray(raw.files)) return badArchive('employee.json is missing a files array.');
  if (raw.files.length > PROFILE_FILES_MAX) {
    return badArchive(`Archive exceeds ${PROFILE_FILES_MAX} files.`);
  }

  const files = new Map<string, FileRef>();
  let total = 0;
  for (const f of raw.files) {
    if (
      !isRecord(f) ||
      typeof f.path !== 'string' ||
      typeof f.sha256 !== 'string' ||
      typeof f.size !== 'number'
    ) {
      return badArchive('employee.json contains an invalid file entry.');
    }
    if (!checkRelPath(f.path).ok) return badArchive('Archive contains an invalid path.');
    if (!inProfile(f.path)) {
      return badArchive(`Archive contains a file outside the profile scope: ${f.path}`);
    }
    if (!SHA_RE.test(f.sha256)) return badArchive('employee.json contains an invalid SHA-256 hash.');
    if (!Number.isInteger(f.size) || f.size < 0) {
      return badArchive('employee.json contains an invalid file size.');
    }
    if (f.size > PROFILE_FILE_MAX) {
      return badArchive(`File exceeds ${PROFILE_FILE_MAX / 1024 / 1024} MiB: ${f.path}`);
    }
    if (files.has(f.path)) return badArchive(`Archive lists duplicate file: ${f.path}`);
    files.set(f.path, { path: f.path, sha256: f.sha256, size: f.size });
    total += f.size;
  }
  if (total > PROFILE_TOTAL_MAX) {
    return badArchive(`Archive exceeds ${PROFILE_TOTAL_MAX / 1024 / 1024} MiB total.`);
  }

  const seen = new Map<string, number>();
  for (const e of entries) {
    const n = e.name;
    if (seen.has(n)) return badArchive(`Archive contains duplicate entry: ${n}`);
    seen.set(n, e.size);
    if (n === ARCHIVE_MANIFEST) continue;
    const dir = n.endsWith('/');
    const inner = dir ? n.slice(0, -1) : n;
    if (!checkRelPath(inner).ok) return badArchive('Archive contains an invalid entry path.');
    if (inner !== ARCHIVE_FILES_DIR.slice(0, -1) && !inner.startsWith(ARCHIVE_FILES_DIR)) {
      return badArchive(`Archive contains an entry outside files/: ${n}`);
    }
    if (dir) continue;
    if (!files.has(inner.slice(ARCHIVE_FILES_DIR.length))) {
      return badArchive(`Archive contains an undeclared file: ${n}`);
    }
  }

  const out: ArchiveFile[] = [];
  for (const f of files.values()) {
    const entry = archiveEntryName(f.path);
    const size = seen.get(entry);
    if (size === undefined) return badArchive(`Archive is missing file: ${f.path}`);
    if (size !== f.size) return badArchive(`Archive size mismatch for: ${f.path}`);
    out.push({ ...f, entry });
  }
  out.sort((a, b) => compareProfilePaths(a.path, b.path));

  return {
    ok: true,
    manifest: {
      format: ARCHIVE_FORMAT,
      app: typeof raw.app === 'string' && raw.app.trim() ? raw.app : ARCHIVE_APP,
      name: name.value,
      handle: typeof raw.handle === 'string' ? raw.handle : null,
      description: description.value,
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
      files: out.map(({ path, sha256, size }) => ({ path, sha256, size }))
    },
    files: out
  };
}

// ------------------------------------------------------------------ accounts & swap triggers

export type WorkforceAccountState =
  | 'new'
  | 'logging_in'
  | 'ready'
  | 'busy'
  | 'needs_login'
  | 'limit_reached'
  | 'proxy_error'
  | 'paused'
  | 'checkpoint'
  | 'cooling_down'
  | 'takeover';

export interface WorkforceAccount {
  id: string;
  alias: string;
  state: WorkforceAccountState;
  quotaBlocked?: boolean;
  lastActiveAt?: number | null;
  maxConcurrent?: number;
}

export type SwapTrigger = 'needs_login' | 'limit_reached';

export function swapTrigger(
  a: Pick<WorkforceAccount, 'state' | 'quotaBlocked'>
): SwapTrigger | null {
  if (a.state === 'needs_login') return 'needs_login';
  if (a.state === 'limit_reached') return 'limit_reached';
  if ((a.state === 'ready' || a.state === 'busy') && a.quotaBlocked) return 'limit_reached';
  return null;
}

export function isLooseCandidate(
  a: Pick<WorkforceAccount, 'id' | 'alias' | 'state' | 'quotaBlocked' | 'lastActiveAt'>,
  attached: ReadonlySet<string>
): boolean {
  return a.state === 'ready' && !attached.has(a.id) && !a.quotaBlocked;
}

export function pickLooseAccount<
  T extends Pick<WorkforceAccount, 'id' | 'alias' | 'state' | 'quotaBlocked' | 'lastActiveAt'>
>(accounts: readonly T[], attached: ReadonlySet<string>): T | null {
  const candidates = accounts.filter((a) => isLooseCandidate(a, attached));
  candidates.sort((a, b) => {
    const la = a.lastActiveAt ?? -Infinity;
    const lb = b.lastActiveAt ?? -Infinity;
    if (la !== lb) return la - lb;
    const cmp = a.alias.localeCompare(b.alias, 'en');
    return cmp !== 0 ? cmp : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return candidates[0] ?? null;
}

export function accountTakesTurn(
  a: Pick<WorkforceAccount, 'state' | 'quotaBlocked'> | null | undefined
): boolean {
  return Boolean(a && (a.state === 'ready' || a.state === 'busy') && !a.quotaBlocked);
}

export interface RotationInput {
  staffed: boolean;
  mediaWhenStaffed: boolean;
  employeeBusy: boolean;
}

export function inMediaRotation(i: RotationInput): boolean {
  if (!i.staffed) return true;
  return i.mediaWhenStaffed && !i.employeeBusy;
}

export type AutoWork = 'all' | 'media' | 'none';

export function autoWorkOf(i: RotationInput): AutoWork {
  if (!i.staffed) return 'all';
  return inMediaRotation(i) ? 'media' : 'none';
}

export function takesAutoJob(
  autoWork: AutoWork | undefined,
  kind: 'image' | 'video' | 'chat'
): boolean {
  if (autoWork === undefined || autoWork === 'all') return true;
  return autoWork === 'media' && kind !== 'chat';
}

export const NO_MEDIA_ACCOUNT_NOTE = 'No account is currently available for image/video generation.';
export const NO_LOOSE_CHAT_NOTE =
  'No unassigned account is available for automatic chat; choose an account explicitly.';

export function rotationWaitNote(
  kind: 'image' | 'video' | 'chat',
  accounts: readonly { autoWork?: AutoWork }[]
): string | null {
  if (!accounts.length || accounts.some((a) => takesAutoJob(a.autoWork, kind))) return null;
  return kind === 'chat' ? NO_LOOSE_CHAT_NOTE : NO_MEDIA_ACCOUNT_NOTE;
}

export function turnBlockReason(
  a: Pick<WorkforceAccount, 'state' | 'quotaBlocked'> | null | undefined
): string | null {
  if (!a) return 'Employee has no assigned account.';
  if (accountTakesTurn(a)) return null;
  switch (a.state) {
    case 'needs_login':
    case 'new':
    case 'logging_in':
      return 'Account requires sign-in.';
    case 'limit_reached':
    case 'ready':
    case 'busy':
      return 'Account quota is exhausted.';
    case 'proxy_error':
      return 'Account route or proxy is unavailable.';
    case 'paused':
      return 'Account is paused.';
    case 'checkpoint':
      return 'Account requires a security checkpoint in Muse.';
    case 'cooling_down':
      return 'Account is cooling down after repeated errors.';
    case 'takeover':
      return 'Account is currently under manual control.';
    default:
      return 'Account is not ready.';
  }
}

// ------------------------------------------------------------------ core records & views

export interface Employee {
  id: string;
  name: string;
  handle: string;
  description: string;
  avatar: number;
  accountId: string | null;
  swapMode: ApplyMode;
  autoSwap: boolean;
  syncedAt: number | null;
  syncError: string | null;
  syncErrorAt: number | null;
  skipped: SkippedFile[];
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export type SnapshotKind = 'profile' | 'account_backup';

export const SNAPSHOT_REASON = {
  adopted: 'Adopted from account',
  sync: 'Backup',
  edit: 'Edited file',
  imported: 'Imported from ZIP',
  beforeRestore: 'Before restore',
  restored: 'Restored snapshot',
  beforeSwap: 'Before account swap',
  destBackup: 'Destination backup before swap',
  afterSwap: 'After account swap',
  detached: 'Before detaching account',
  beforeExport: 'Before ZIP export'
} as const;

export interface Snapshot {
  id: string;
  employeeId: string;
  kind: SnapshotKind;
  reason: string;
  accountId: string | null;
  accountAlias: string | null;
  files: FileRef[];
  dirs: string[];
  skipped: SkippedFile[];
  fileCount: number;
  totalBytes: number;
  swapId: string | null;
  createdAt: number;
}

export type SnapshotInfo = Omit<Snapshot, 'files' | 'dirs' | 'skipped'>;

export type SwapState = 'running' | 'done' | 'failed' | 'undone';
export type SwapReason = 'manual' | 'needs_login' | 'limit_reached' | 'attach';

export const SWAP_REASON_LABEL: Record<SwapReason, string> = {
  manual: 'Manual',
  needs_login: 'Sign-in required',
  limit_reached: 'Quota exhausted',
  attach: 'Attach account'
};

export const SWAP_STATE_LABEL: Record<SwapState, string> = {
  running: 'Swapping',
  done: 'Done',
  failed: 'Failed',
  undone: 'Undone'
};

export const SWAP_STEPS = [
  'Back up source account',
  'Back up destination account',
  'Plan transfer',
  'Write files',
  'Read back and verify SHA-256',
  'Attach employee',
  'Record history'
] as const;

export interface Swap {
  id: string;
  employeeId: string;
  fromAccountId: string | null;
  fromAlias: string | null;
  toAccountId: string;
  toAlias: string;
  mode: ApplyMode;
  reason: SwapReason;
  state: SwapState;
  step: number;
  sourceSnapshotId: string | null;
  sourceAgeMs: number | null;
  destSnapshotId: string | null;
  written: number;
  deleted: number;
  matched: number;
  kept: number;
  error: string | null;
  errorPath: string | null;
  startedAt: number;
  endedAt: number | null;
  undoneAt: number | null;
  rev: number;
}

export interface EmployeeProgress {
  kind: 'sync' | 'swap';
  step?: number;
  done: number;
  total: number;
}

export interface EmployeeView extends Employee {
  status: EmployeeStatus;
  accountAlias: string | null;
  fileCount: number;
  totalBytes: number;
  currentTask: { code: string; title: string; state: string } | null;
  openTasks: number;
  runningTasks: number;
  accountTrouble: SwapTrigger | null;
  progress: EmployeeProgress | null;
  suggestion: { reason: SwapReason; accountId: string; alias: string } | null;
}

export interface FileView {
  path: string;
  size: number;
  sha256: string;
  group: ProfileGroup;
  restorable: boolean;
}

export interface SwapPreview {
  toAccountId: string;
  toAlias: string;
  mode: ApplyMode;
  written: number;
  deleted: number;
  matched: number;
  kept: number;
  deletePaths: string[];
  skipped: SkippedFile[];
}

export const CARD_CHARS = 1200;
export const CARD_FILES = ['IDENTITY.md', 'SOUL.md', 'MEMORY.md'] as const;

export interface ProfileCard {
  path: string;
  exists: boolean;
  text: string;
  truncated: boolean;
}

export interface EmployeeDetail {
  employee: EmployeeView;
  files: FileView[];
  skills: SkillInfo[];
  snapshots: SnapshotInfo[];
  swaps: Swap[];
  cards: ProfileCard[];
}
