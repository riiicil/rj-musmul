// Folder and project organization for accounts, saved side chats, decision notes,
// and bounded /thread/new -> /thread/<id> side-chat tracking.
//
// Ported and adapted from bahan/muse-deck/src-tauri/src/organize.rs and lib.rs.
// English-only, zero native emoji.

import crypto from 'node:crypto';
import type { SqliteDatabase } from '../storage/db';
import { AUTH_POPUP_HOSTS } from '../network/isolation';

export const MAX_FOLDERS = 100;
export const MAX_PROJECTS = 100;
export const MAX_CHATS_PER_PROJECT = 500;
export const MAX_NAME_CHARS = 80;
export const MAX_TITLE_CHARS = 120;
export const MAX_URL_CHARS = 2048;
export const MAX_TAGS_PER_CHAT = 12;
export const MAX_TAG_CHARS = 32;
export const MAX_DECISIONS_PER_PROJECT = 200;
export const MAX_DECISION_CHARS = 2000;
export const CHAT_STATUSES = ['running', 'done', 'stuck'] as const;
export const MAX_DECISION_TS = 4_102_444_800;

export const NEW_CHAT_URL = 'https://muse.ai/thread/new';
export const DEFAULT_NEW_CHAT_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_NEW_CHAT_SETTLE_MS = 3_000;
export const STABLE_POLLS_REQUIRED = 2;

export type ChatStatus = '' | (typeof CHAT_STATUSES)[number];

export interface AccountFolder {
  id: string;
  name: string;
  collapsed: boolean;
}

export interface SavedChat {
  id: string;
  title: string;
  url: string;
  accountId: string;
  tags: string[];
  status: ChatStatus;
}

export interface DecisionNote {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

export interface Project {
  id: string;
  name: string;
  collapsed: boolean;
  chats: SavedChat[];
  decisions: DecisionNote[];
}

export interface AccountFolderLink {
  accountId: string;
  folderId: string | null;
}

export interface NewChatTracking {
  id: string;
  projectId: string;
  accountId: string;
  title: string;
  startedAt: number;
  expiresAt: number;
  settleUntil: number;
  settleMs: number;
  allowLoopback: boolean;
  baseline: string[];
  candidateUrl: string | null;
  candidateCount: number;
  signInSeen: boolean;
}

export interface NewChatPollInput {
  now: number;
  projectExists: boolean;
  accountExists: boolean;
  accountSleeping: boolean;
  locked: boolean;
  routeAllowed: boolean;
  currentUrl: string | null;
  existingUrlsInProject?: readonly string[];
}

export type NewChatPollResult =
  | { status: 'idle' }
  | { status: 'waiting' }
  | { status: 'timeout' }
  | { status: 'already-saved'; url: string }
  | { status: 'captured'; url: string; projectId: string; accountId: string; title: string }
  | { status: 'error'; reason: 'project-gone' | 'account-gone' | 'account-sleeping' | 'project-full' };

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/;
const CONTROL_CHAR_GLOBAL_RE = /[\x00-\x1f\x7f-\x9f]/g;
const FORMAT_CHAR_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]/;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const THREAD_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const SINGLE_SEG_ID_RE = /^[a-z0-9_-]+$/;
const WHITESPACE_OR_CTRL_OR_BS_RE = /[\s\x00-\x1f\x7f-\x9f\\]/;

const NON_CHAT_FIRST_SEGMENTS = new Set<string>([
  'login',
  'signin',
  'sign-in',
  'auth',
  'settings',
  'account',
  'accounts',
  'profile',
  'help',
  'support',
  'pricing',
  'download',
  'explore',
  'home',
  'main',
  'chats',
  's',
  'share',
  'leak'
]);

const SIGN_IN_FIRST_SEGMENTS = new Set<string>(['login', 'signin', 'sign-in', 'auth']);

function isFormatChar(ch: string): boolean {
  return FORMAT_CHAR_RE.test(ch);
}

function isControlChar(ch: string): boolean {
  return CONTROL_CHAR_RE.test(ch);
}

export function safeIdComponent(id: string): string {
  if (typeof id === 'string' && SAFE_ID_RE.test(id)) {
    return id;
  }
  const bytes = Buffer.from(String(id ?? ''), 'utf8');
  let hash = 0xcbf29ce484222325n;
  const prime = 0x00000100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return `invalid-${hash.toString(16).padStart(16, '0')}`;
}

export function isValidId(id: string): boolean {
  return typeof id === 'string' && id.length > 0 && safeIdComponent(id) === id;
}

export function cleanName(raw: string): string {
  const stripped = String(raw ?? '').replace(CONTROL_CHAR_GLOBAL_RE, '').trim();
  const capped = Array.from(stripped).slice(0, MAX_NAME_CHARS).join('');
  if (!capped) {
    throw new Error('Write a name first.');
  }
  return capped;
}

export function cleanTitle(raw: string): string {
  const stripped = String(raw ?? '').replace(CONTROL_CHAR_GLOBAL_RE, '').trim();
  const capped = Array.from(stripped).slice(0, MAX_TITLE_CHARS).join('');
  if (!capped) {
    throw new Error('Write a title for this side chat first.');
  }
  return capped;
}

export function cleanTag(raw: string): string {
  let tag = '';
  let pendingSpace = false;
  for (const ch of Array.from(String(raw ?? ''))) {
    if (isControlChar(ch) || isFormatChar(ch)) {
      continue;
    }
    if (/\s/.test(ch)) {
      pendingSpace = tag.length > 0;
      continue;
    }
    if (pendingSpace) {
      tag += ' ';
      pendingSpace = false;
    }
    tag += ch;
  }
  const cleaned = tag.replace(/^#+/, '').trim();
  if (!cleaned) {
    throw new Error('Write a label first.');
  }
  if (Array.from(cleaned).length > MAX_TAG_CHARS) {
    throw new Error(`That label is too long -- keep it to ${MAX_TAG_CHARS} characters or fewer.`);
  }
  return cleaned;
}

export function tagKey(tag: string): string {
  return String(tag ?? '').toLowerCase();
}

export function cleanDecision(raw: string): string {
  let out = '';
  for (const ch of Array.from(String(raw ?? ''))) {
    if (ch === '\n' || (!isControlChar(ch) && !isFormatChar(ch))) {
      out += ch;
    }
  }
  const trimmed = out.trim();
  if (!trimmed) {
    throw new Error('Write the decision first.');
  }
  if (Array.from(trimmed).length > MAX_DECISION_CHARS) {
    throw new Error(`That note is too long -- keep it to ${MAX_DECISION_CHARS} characters or fewer.`);
  }
  return trimmed;
}

export function isValidChatStatus(status: string): status is ChatStatus {
  return status === '' || (CHAT_STATUSES as readonly string[]).includes(status);
}

export function validateMuseUrl(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed.length > MAX_URL_CHARS) {
    throw new Error('Paste a muse.ai link first.');
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('That link does not look like a muse.ai link.');
  }
  const hostOk = url.hostname.toLowerCase() === 'muse.ai';
  const portOk = url.port === '' || url.port === '443';
  if (
    url.protocol !== 'https:' ||
    !hostOk ||
    url.username !== '' ||
    url.password !== '' ||
    !portOk
  ) {
    throw new Error('Only https://muse.ai links can be saved as side chats.');
  }
  return url.toString();
}

export function validateMuseThreadUrl(raw: string): string {
  const invalid = () => new Error('That side-chat link is not valid.');
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_URL_CHARS ||
    WHITESPACE_OR_CTRL_OR_BS_RE.test(raw)
  ) {
    throw invalid();
  }
  const schemeIdx = raw.indexOf('://');
  if (schemeIdx === -1) {
    throw invalid();
  }
  const scheme = raw.slice(0, schemeIdx);
  if (scheme.toLowerCase() !== 'https') {
    throw invalid();
  }
  const rest = raw.slice(schemeIdx + 3);
  const slashIdx = rest.indexOf('/');
  if (slashIdx === -1) {
    throw invalid();
  }
  const authority = rest.slice(0, slashIdx);
  const urlPath = rest.slice(slashIdx + 1);
  const host = authority.endsWith(':443') ? authority.slice(0, -4) : authority;
  if (host.toLowerCase() !== 'muse.ai') {
    throw invalid();
  }
  if (!urlPath.startsWith('thread/')) {
    throw invalid();
  }
  const threadId = urlPath.slice('thread/'.length);
  if (!THREAD_ID_RE.test(threadId)) {
    throw invalid();
  }
  return `https://muse.ai/thread/${threadId}`;
}

export function sanitizeOrganizeState(
  folders: AccountFolder[],
  projects: Project[],
  accountIds: ReadonlySet<string>,
  accountFolders: AccountFolderLink[]
): {
  folders: AccountFolder[];
  projects: Project[];
  accountFolders: AccountFolderLink[];
} {
  const seenFolders = new Set<string>();
  const cleanFolders: AccountFolder[] = [];
  for (const folder of folders) {
    if (!isValidId(folder.id) || seenFolders.has(folder.id)) {
      continue;
    }
    let name: string;
    try {
      name = cleanName(folder.name);
    } catch {
      continue;
    }
    seenFolders.add(folder.id);
    cleanFolders.push({
      id: folder.id,
      name,
      collapsed: Boolean(folder.collapsed)
    });
    if (cleanFolders.length >= MAX_FOLDERS) {
      break;
    }
  }

  const folderIdSet = new Set(cleanFolders.map((f) => f.id));
  const cleanLinks: AccountFolderLink[] = accountFolders.map((link) => ({
    accountId: link.accountId,
    folderId: link.folderId && folderIdSet.has(link.folderId) ? link.folderId : null
  }));

  const seenProjects = new Set<string>();
  const seenItems = new Set<string>();
  const cleanProjects: Project[] = [];

  for (const project of projects) {
    if (!isValidId(project.id) || seenProjects.has(project.id)) {
      continue;
    }
    let projName: string;
    try {
      projName = cleanName(project.name);
    } catch {
      continue;
    }
    seenProjects.add(project.id);

    const cleanChats: SavedChat[] = [];
    for (const chat of project.chats ?? []) {
      if (!isValidId(chat.id) || seenItems.has(chat.id)) {
        continue;
      }
      let title: string;
      let url: string;
      try {
        title = cleanTitle(chat.title);
        url = validateMuseUrl(chat.url);
      } catch {
        continue;
      }
      seenItems.add(chat.id);
      const accountId = accountIds.has(chat.accountId) ? chat.accountId : '';
      const seenTags = new Set<string>();
      const tags: string[] = [];
      for (const rawTag of chat.tags ?? []) {
        try {
          const cleaned = cleanTag(rawTag);
          const key = tagKey(cleaned);
          if (!seenTags.has(key)) {
            seenTags.add(key);
            tags.push(cleaned);
            if (tags.length >= MAX_TAGS_PER_CHAT) {
              break;
            }
          }
        } catch {
          // Drop invalid tags without discarding the saved chat.
        }
      }
      const status: ChatStatus = isValidChatStatus(chat.status ?? '') ? (chat.status as ChatStatus) : '';
      cleanChats.push({ id: chat.id, title, url, accountId, tags, status });
      if (cleanChats.length >= MAX_CHATS_PER_PROJECT) {
        break;
      }
    }

    const cleanDecisions: DecisionNote[] = [];
    for (const note of project.decisions ?? []) {
      if (!isValidId(note.id) || seenItems.has(note.id)) {
        continue;
      }
      let text: string;
      try {
        text = cleanDecision(note.text);
      } catch {
        continue;
      }
      seenItems.add(note.id);
      const createdAt = Math.min(MAX_DECISION_TS, Math.max(0, Math.trunc(note.createdAt || 0)));
      const updatedAt = Math.max(
        createdAt,
        Math.min(MAX_DECISION_TS, Math.max(0, Math.trunc(note.updatedAt || 0)))
      );
      cleanDecisions.push({ id: note.id, text, createdAt, updatedAt });
    }
    const boundedDecisions =
      cleanDecisions.length > MAX_DECISIONS_PER_PROJECT
        ? cleanDecisions.slice(cleanDecisions.length - MAX_DECISIONS_PER_PROJECT)
        : cleanDecisions;

    cleanProjects.push({
      id: project.id,
      name: projName,
      collapsed: Boolean(project.collapsed),
      chats: cleanChats,
      decisions: boundedDecisions
    });
    if (cleanProjects.length >= MAX_PROJECTS) {
      break;
    }
  }

  return {
    folders: cleanFolders,
    projects: cleanProjects,
    accountFolders: cleanLinks
  };
}

export function validateOrganizeStrict(folders: readonly AccountFolder[], projects: readonly Project[]): void {
  if (folders.length > MAX_FOLDERS || projects.length > MAX_PROJECTS) {
    throw new Error('That data contains an implausible number of folders or projects. Nothing was changed.');
  }
  const ids = new Set<string>();

  for (const folder of folders) {
    if (!isValidId(folder.id) || ids.has(folder.id)) {
      throw new Error('That data contains a duplicate or invalid folder. Nothing was changed.');
    }
    ids.add(folder.id);
    try {
      cleanName(folder.name);
    } catch {
      throw new Error('That data contains a folder without a name. Nothing was changed.');
    }
  }

  for (const project of projects) {
    if (!isValidId(project.id) || ids.has(project.id)) {
      throw new Error('That data contains a duplicate or invalid project. Nothing was changed.');
    }
    ids.add(project.id);
    try {
      cleanName(project.name);
    } catch {
      throw new Error('That data contains a project without a name. Nothing was changed.');
    }
    if (project.chats.length > MAX_CHATS_PER_PROJECT) {
      throw new Error('That data contains an implausible number of saved chats. Nothing was changed.');
    }
    for (const chat of project.chats) {
      if (!isValidId(chat.id) || ids.has(chat.id)) {
        throw new Error('That data contains a duplicate or invalid saved chat. Nothing was changed.');
      }
      ids.add(chat.id);
      try {
        cleanTitle(chat.title);
      } catch {
        throw new Error('That data contains a saved chat without a title. Nothing was changed.');
      }
      try {
        validateMuseUrl(chat.url);
      } catch {
        throw new Error('That data contains a saved chat that is not a muse.ai link. Nothing was changed.');
      }
      if (chat.tags.length > MAX_TAGS_PER_CHAT) {
        throw new Error('That data contains a saved chat with too many labels. Nothing was changed.');
      }
      const tagKeys = new Set<string>();
      for (const tag of chat.tags) {
        let cleaned: string;
        try {
          cleaned = cleanTag(tag);
        } catch {
          throw new Error('That data contains an invalid label. Nothing was changed.');
        }
        const key = tagKey(tag);
        if (cleaned !== tag || tagKeys.has(key)) {
          throw new Error('That data contains a duplicate or invalid label. Nothing was changed.');
        }
        tagKeys.add(key);
      }
      if (!isValidChatStatus(chat.status)) {
        throw new Error('That data contains a saved chat with an unknown status. Nothing was changed.');
      }
    }

    if (project.decisions.length > MAX_DECISIONS_PER_PROJECT) {
      throw new Error('That data contains an implausible number of decision notes. Nothing was changed.');
    }
    for (const note of project.decisions) {
      if (!isValidId(note.id) || ids.has(note.id)) {
        throw new Error('That data contains a duplicate or invalid decision note. Nothing was changed.');
      }
      ids.add(note.id);
      let cleaned: string;
      try {
        cleaned = cleanDecision(note.text);
      } catch {
        throw new Error('That data contains an invalid decision note. Nothing was changed.');
      }
      if (
        cleaned !== note.text ||
        !Number.isInteger(note.createdAt) ||
        !Number.isInteger(note.updatedAt) ||
        note.createdAt < 0 ||
        note.createdAt > MAX_DECISION_TS ||
        note.updatedAt < note.createdAt ||
        note.updatedAt > MAX_DECISION_TS
      ) {
        throw new Error('That data contains an invalid decision note. Nothing was changed.');
      }
    }
  }
}

export function reorderItems<T>(items: T[], from: number, to: number): T[] {
  if (!Number.isInteger(from) || from < 0 || from >= items.length) {
    throw new Error('That item no longer exists.');
  }
  const target = Math.min(items.length - 1, Math.max(0, Math.trunc(to)));
  if (from === target) {
    return items.slice();
  }
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return next;
}

function urlKey(url: URL): string {
  const copy = new URL(url.toString());
  copy.hash = '';
  copy.search = '';
  const text = copy.toString();
  return text.endsWith('/') ? text.slice(0, -1) : text;
}

export function captureCandidate(
  raw: string,
  baseline: readonly string[],
  allowLoopback = false
): string | null {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const isLoopback =
    allowLoopback && url.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost');
  if (!isLoopback) {
    try {
      validateMuseUrl(raw);
    } catch {
      return null;
    }
  }
  if (url.username !== '' || url.password !== '') {
    return null;
  }
  const segments = url.pathname
    .split('/')
    .filter((part) => part.length > 0)
    .map((part) => part.toLowerCase());
  const first = segments[0];
  if (!first) {
    return null;
  }
  if (
    NON_CHAT_FIRST_SEGMENTS.has(first) ||
    first.startsWith('__muse-deck') ||
    first.startsWith('__rj-musmul')
  ) {
    return null;
  }
  if (
    segments.length === 1 &&
    (first === 'chat' || first === 'new' || first === 'new-chat' || first === 'c' || first === 'thread')
  ) {
    return null;
  }
  if (
    segments.length === 2 &&
    (segments[1] === 'new' || segments[1] === 'new-chat' || segments[1] === 'main') &&
    (first === 'chat' || first === 'c' || first === 'thread')
  ) {
    return null;
  }
  const chatShaped =
    (segments.length === 2 && (first === 'chat' || first === 'c' || first === 'thread')) ||
    (segments.length === 1 && first.length >= 12 && SINGLE_SEG_ID_RE.test(first));
  if (!chatShaped) {
    return null;
  }

  const key = urlKey(url);
  for (const seen of baseline) {
    try {
      if (urlKey(new URL(seen)) === key) {
        return null;
      }
    } catch {
      // Ignore malformed baseline entries.
    }
  }
  url.hash = '';
  url.search = '';
  return url.toString();
}

export function looksLikeSignInUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (AUTH_POPUP_HOSTS.some((h) => host === h || host.endsWith('.' + h))) {
    return true;
  }
  const first = url.pathname
    .split('/')
    .find((part) => part.length > 0)
    ?.toLowerCase();
  return first ? SIGN_IN_FIRST_SEGMENTS.has(first) : false;
}

export class NewSideChatTracker {
  private tracking: NewChatTracking | null = null;

  start(opts: {
    id?: string;
    projectId: string;
    accountId: string;
    title: string;
    baselineUrls?: readonly string[];
    now?: number;
    timeoutMs?: number;
    settleMs?: number;
    allowLoopback?: boolean;
  }): NewChatTracking {
    if (this.tracking) {
      throw new Error('A new side chat is already being tracked. Cancel it or wait for it to finish.');
    }
    const title = cleanTitle(opts.title);
    const now = opts.now ?? Date.now();
    const timeoutMs = opts.timeoutMs ?? DEFAULT_NEW_CHAT_TIMEOUT_MS;
    const settleMs = opts.settleMs ?? DEFAULT_NEW_CHAT_SETTLE_MS;
    const baseline = Array.from(
      new Set([NEW_CHAT_URL, 'https://muse.ai/', ...(opts.baselineUrls ?? [])])
    );

    this.tracking = {
      id: opts.id ?? crypto.randomUUID(),
      projectId: opts.projectId,
      accountId: opts.accountId,
      title,
      startedAt: now,
      expiresAt: now + timeoutMs,
      settleUntil: now + settleMs,
      settleMs,
      allowLoopback: Boolean(opts.allowLoopback),
      baseline,
      candidateUrl: null,
      candidateCount: 0,
      signInSeen: false
    };
    return this.getState()!;
  }

  cancel(): boolean {
    if (!this.tracking) {
      return false;
    }
    this.tracking = null;
    return true;
  }

  getState(): NewChatTracking | null {
    if (!this.tracking) {
      return null;
    }
    return {
      ...this.tracking,
      baseline: this.tracking.baseline.slice()
    };
  }

  poll(input: NewChatPollInput): NewChatPollResult {
    const t = this.tracking;
    if (!t) {
      return { status: 'idle' };
    }
    if (input.now >= t.expiresAt) {
      this.tracking = null;
      return { status: 'timeout' };
    }
    if (!input.projectExists) {
      this.tracking = null;
      return { status: 'error', reason: 'project-gone' };
    }
    if (!input.accountExists) {
      this.tracking = null;
      return { status: 'error', reason: 'account-gone' };
    }
    if (input.accountSleeping) {
      this.tracking = null;
      return { status: 'error', reason: 'account-sleeping' };
    }
    if (input.locked) {
      t.candidateUrl = null;
      t.candidateCount = 0;
      return { status: 'waiting' };
    }
    if (!input.routeAllowed) {
      t.candidateUrl = null;
      t.candidateCount = 0;
      t.settleUntil = input.now + t.settleMs;
      return { status: 'waiting' };
    }
    if (!input.currentUrl) {
      return { status: 'waiting' };
    }
    if (looksLikeSignInUrl(input.currentUrl)) {
      t.signInSeen = true;
      t.candidateUrl = null;
      t.candidateCount = 0;
      if (!t.baseline.includes(input.currentUrl)) {
        t.baseline.push(input.currentUrl);
      }
      t.settleUntil = input.now + t.settleMs;
      return { status: 'waiting' };
    }
    if (t.signInSeen || input.now < t.settleUntil) {
      t.signInSeen = false;
      if (!t.baseline.includes(input.currentUrl)) {
        t.baseline.push(input.currentUrl);
      }
      return { status: 'waiting' };
    }

    const found = captureCandidate(input.currentUrl, t.baseline, t.allowLoopback);
    if (!found) {
      t.candidateUrl = null;
      t.candidateCount = 0;
      return { status: 'waiting' };
    }

    if (t.candidateUrl === found) {
      t.candidateCount += 1;
    } else {
      t.candidateUrl = found;
      t.candidateCount = 1;
    }
    if (t.candidateCount < STABLE_POLLS_REQUIRED) {
      return { status: 'waiting' };
    }

    const existing = input.existingUrlsInProject ?? [];
    const { projectId, accountId, title } = t;
    this.tracking = null;

    if (existing.includes(found)) {
      return { status: 'already-saved', url: found };
    }
    if (existing.length >= MAX_CHATS_PER_PROJECT) {
      return { status: 'error', reason: 'project-full' };
    }
    return { status: 'captured', url: found, projectId, accountId, title };
  }
}

interface FolderRow {
  id: string;
  name: string;
  sort_order: number;
  collapsed: number;
}

interface ProjectRow {
  id: string;
  name: string;
  sort_order: number;
  collapsed: number;
}

interface ChatRow {
  id: string;
  project_id: string;
  title: string;
  url: string;
  account_id: string;
  tags_json: string;
  status: string;
}

interface NoteRow {
  id: string;
  project_id: string;
  text: string;
  created_at: number;
  updated_at: number;
}

function cleanChatTags(rawTags: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawTags ?? []) {
    const cleaned = cleanTag(raw);
    const key = tagKey(cleaned);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
  }
  if (out.length > MAX_TAGS_PER_CHAT) {
    throw new Error(`Keep labels to ${MAX_TAGS_PER_CHAT} or fewer per saved chat.`);
  }
  return out;
}

function parseTagsJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

export class OrganizeStore {
  constructor(private readonly db: SqliteDatabase) {}

  listFolders(): AccountFolder[] {
    const rows = this.db
      .prepare('SELECT id, name, sort_order, collapsed FROM folders ORDER BY sort_order ASC, created_at ASC')
      .all() as FolderRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      collapsed: Boolean(row.collapsed)
    }));
  }

  createFolder(name: string, nowSecs: number = Math.floor(Date.now() / 1000)): AccountFolder {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM folders').get() as { cnt: number };
    if (Number(countRow.cnt) >= MAX_FOLDERS) {
      throw new Error(`Folder limit reached (${MAX_FOLDERS}).`);
    }
    const cleaned = cleanName(name);
    const maxRow = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM folders').get() as {
      m: number;
    };
    const id = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO folders(id, name, sort_order, collapsed, created_at) VALUES(?, ?, ?, 0, ?)')
      .run(id, cleaned, Number(maxRow.m) + 1, Math.trunc(nowSecs));
    return { id, name: cleaned, collapsed: false };
  }

  renameFolder(id: string, name: string): AccountFolder {
    const cleaned = cleanName(name);
    const existing = this.db
      .prepare('SELECT id, collapsed FROM folders WHERE id=?')
      .get(id) as { id: string; collapsed: number } | undefined;
    if (!existing) {
      throw new Error('Folder not found.');
    }
    this.db.prepare('UPDATE folders SET name=? WHERE id=?').run(cleaned, id);
    return { id: existing.id, name: cleaned, collapsed: Boolean(existing.collapsed) };
  }

  setFolderCollapsed(id: string, collapsed: boolean): void {
    this.db.prepare('UPDATE folders SET collapsed=? WHERE id=?').run(collapsed ? 1 : 0, id);
  }

  deleteFolder(id: string): void {
    // Accounts reference folders(id) ON DELETE SET NULL, so accounts ungroup and are never deleted.
    this.db.prepare('DELETE FROM folders WHERE id=?').run(id);
  }

  reorderFolders(orderedIds: readonly string[]): void {
    const stmt = this.db.prepare('UPDATE folders SET sort_order=? WHERE id=?');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      orderedIds.forEach((id, idx) => {
        stmt.run(idx, id);
      });
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Already rolled back.
      }
      throw err;
    }
  }

  listProjects(): Project[] {
    const projRows = this.db
      .prepare('SELECT id, name, sort_order, collapsed FROM projects ORDER BY sort_order ASC, created_at ASC')
      .all() as ProjectRow[];
    const chatRows = this.db
      .prepare(
        'SELECT id, project_id, title, url, account_id, tags_json, status FROM project_chats ORDER BY sort_order ASC, created_at ASC'
      )
      .all() as ChatRow[];
    const noteRows = this.db
      .prepare(
        'SELECT id, project_id, text, created_at, updated_at FROM project_notes ORDER BY created_at ASC, rowid ASC'
      )
      .all() as NoteRow[];

    const chatsByProject = new Map<string, SavedChat[]>();
    for (const row of chatRows) {
      const list = chatsByProject.get(row.project_id) ?? [];
      list.push({
        id: row.id,
        title: row.title,
        url: row.url,
        accountId: row.account_id,
        tags: parseTagsJson(row.tags_json),
        status: isValidChatStatus(row.status) ? (row.status as ChatStatus) : ''
      });
      chatsByProject.set(row.project_id, list);
    }

    const notesByProject = new Map<string, DecisionNote[]>();
    for (const row of noteRows) {
      const list = notesByProject.get(row.project_id) ?? [];
      list.push({
        id: row.id,
        text: row.text,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at)
      });
      notesByProject.set(row.project_id, list);
    }

    return projRows.map((row) => ({
      id: row.id,
      name: row.name,
      collapsed: Boolean(row.collapsed),
      chats: chatsByProject.get(row.id) ?? [],
      decisions: notesByProject.get(row.id) ?? []
    }));
  }

  createProject(name: string, nowSecs: number = Math.floor(Date.now() / 1000)): Project {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM projects').get() as { cnt: number };
    if (Number(countRow.cnt) >= MAX_PROJECTS) {
      throw new Error(`Project limit reached (${MAX_PROJECTS}).`);
    }
    const cleaned = cleanName(name);
    const maxRow = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM projects').get() as {
      m: number;
    };
    const id = crypto.randomUUID();
    const ts = Math.trunc(nowSecs);
    this.db
      .prepare(
        'INSERT INTO projects(id, name, sort_order, collapsed, created_at, updated_at) VALUES(?, ?, ?, 0, ?, ?)'
      )
      .run(id, cleaned, Number(maxRow.m) + 1, ts, ts);
    return { id, name: cleaned, collapsed: false, chats: [], decisions: [] };
  }

  renameProject(id: string, name: string, nowSecs: number = Math.floor(Date.now() / 1000)): void {
    const cleaned = cleanName(name);
    const res = this.db
      .prepare('UPDATE projects SET name=?, updated_at=? WHERE id=?')
      .run(cleaned, Math.trunc(nowSecs), id) as { changes?: number };
    if (Number(res?.changes ?? 0) === 0) {
      throw new Error('Project not found.');
    }
  }

  setProjectCollapsed(id: string, collapsed: boolean): void {
    this.db.prepare('UPDATE projects SET collapsed=? WHERE id=?').run(collapsed ? 1 : 0, id);
  }

  deleteProject(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id=?').run(id);
  }

  saveChat(input: {
    projectId: string;
    title: string;
    url: string;
    accountId: string;
    tags?: readonly string[];
    status?: string;
    nowSecs?: number;
  }): SavedChat {
    const projectExists = this.db.prepare('SELECT id FROM projects WHERE id=?').get(input.projectId);
    if (!projectExists) {
      throw new Error('Project not found.');
    }
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM project_chats WHERE project_id=?')
      .get(input.projectId) as { cnt: number };
    if (Number(countRow.cnt) >= MAX_CHATS_PER_PROJECT) {
      throw new Error(`Saved chat limit reached for this project (${MAX_CHATS_PER_PROJECT}).`);
    }
    const title = cleanTitle(input.title);
    const url = validateMuseUrl(input.url);
    const tags = cleanChatTags(input.tags);
    const status = input.status ?? '';
    if (!isValidChatStatus(status)) {
      throw new Error('Unknown saved chat status.');
    }
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM project_chats WHERE project_id=?')
      .get(input.projectId) as { m: number };
    const id = crypto.randomUUID();
    const ts = Math.trunc(input.nowSecs ?? Math.floor(Date.now() / 1000));
    this.db
      .prepare(
        'INSERT INTO project_chats(id, project_id, title, url, account_id, tags_json, status, sort_order, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(id, input.projectId, title, url, input.accountId ?? '', JSON.stringify(tags), status, Number(maxRow.m) + 1, ts);
    return { id, title, url, accountId: input.accountId ?? '', tags, status };
  }

  updateChat(
    chatId: string,
    patch: {
      title?: string;
      url?: string;
      accountId?: string;
      tags?: readonly string[];
      status?: string;
    }
  ): SavedChat {
    const row = this.db
      .prepare('SELECT id, project_id, title, url, account_id, tags_json, status FROM project_chats WHERE id=?')
      .get(chatId) as ChatRow | undefined;
    if (!row) {
      throw new Error('Saved chat not found.');
    }
    const title = patch.title !== undefined ? cleanTitle(patch.title) : row.title;
    const url = patch.url !== undefined ? validateMuseUrl(patch.url) : row.url;
    const accountId = patch.accountId !== undefined ? patch.accountId : row.account_id;
    const tags = patch.tags !== undefined ? cleanChatTags(patch.tags) : parseTagsJson(row.tags_json);
    const status = patch.status !== undefined ? patch.status : row.status;
    if (!isValidChatStatus(status)) {
      throw new Error('Unknown saved chat status.');
    }
    this.db
      .prepare('UPDATE project_chats SET title=?, url=?, account_id=?, tags_json=?, status=? WHERE id=?')
      .run(title, url, accountId, JSON.stringify(tags), status, chatId);
    return { id: row.id, title, url, accountId, tags, status };
  }

  deleteChat(chatId: string): void {
    this.db.prepare('DELETE FROM project_chats WHERE id=?').run(chatId);
  }

  addDecision(
    projectId: string,
    text: string,
    nowSecs: number = Math.floor(Date.now() / 1000)
  ): DecisionNote {
    const projectExists = this.db.prepare('SELECT id FROM projects WHERE id=?').get(projectId);
    if (!projectExists) {
      throw new Error('Project not found.');
    }
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM project_notes WHERE project_id=?')
      .get(projectId) as { cnt: number };
    if (Number(countRow.cnt) >= MAX_DECISIONS_PER_PROJECT) {
      throw new Error(`Decision note limit reached for this project (${MAX_DECISIONS_PER_PROJECT}).`);
    }
    const cleaned = cleanDecision(text);
    const ts = Math.min(MAX_DECISION_TS, Math.max(0, Math.trunc(nowSecs)));
    const id = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO project_notes(id, project_id, text, created_at, updated_at) VALUES(?, ?, ?, ?, ?)')
      .run(id, projectId, cleaned, ts, ts);
    return { id, text: cleaned, createdAt: ts, updatedAt: ts };
  }

  updateDecision(
    noteId: string,
    text: string,
    nowSecs: number = Math.floor(Date.now() / 1000)
  ): DecisionNote {
    const row = this.db
      .prepare('SELECT id, created_at FROM project_notes WHERE id=?')
      .get(noteId) as { id: string; created_at: number } | undefined;
    if (!row) {
      throw new Error('Decision note not found.');
    }
    const cleaned = cleanDecision(text);
    const createdAt = Math.min(MAX_DECISION_TS, Math.max(0, Math.trunc(Number(row.created_at))));
    const updatedAt = Math.max(createdAt, Math.min(MAX_DECISION_TS, Math.max(0, Math.trunc(nowSecs))));
    this.db.prepare('UPDATE project_notes SET text=?, updated_at=? WHERE id=?').run(cleaned, updatedAt, noteId);
    return { id: row.id, text: cleaned, createdAt, updatedAt };
  }

  deleteDecision(noteId: string): void {
    this.db.prepare('DELETE FROM project_notes WHERE id=?').run(noteId);
  }
}
