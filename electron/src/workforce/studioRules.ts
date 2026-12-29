// Pure TypeScript domain rules for RJ Musmul Studio (Image 2 / Video 2 queue,
// direct chat turns, batches, video extend chains, attachment validation,
// inline image fitting <= 2 MiB, scheduling, and HTTP health tracking).
// Zero Electron imports; English-only; zero native emoji.

import type { MuseChoice } from '../gateway/museChoices';
import { INLINE_DOC_MAX_BYTES } from '../gateway/upload';
import { takesAutoJob, type AutoWork, type WorkforceAccount } from './employeeRules';
import type { TaskJobState } from './taskService';

// ------------------------------------------------------------------ core types & constants

export type StudioJobKind = 'image' | 'video' | 'chat';
export type StudioJobMode = 'text' | 'reference';
export type StudioJobOperation = 'generate' | 'extend';
export type StudioJobState = TaskJobState;
export type ExtendMode = 'auto' | 'directive';
export type ChainStatus = 'running' | 'waiting' | 'needs_review' | 'completed' | 'stopped' | 'cancelled';
export type BatchState = 'draft' | 'running' | 'paused' | 'completed' | 'cancelled';
export type HttpState = 'unknown' | 'healthy' | 'degraded' | 'down' | 'off';
export type HttpReason =
  | 'connect_failed'
  | 'stream_lost'
  | 'protocol_mismatch'
  | 'fetch_failed'
  | 'no_ack'
  | 'global_off'
  | 'incompatible'
  | 'mode_ui';

export type ErrorClass =
  | 'PRE_SUBMIT_TRANSIENT'
  | 'AMBIGUOUS_SUBMIT'
  | 'SESSION_EXPIRED'
  | 'CHECKPOINT'
  | 'QUOTA_LIMIT'
  | 'CONTENT_REFUSED'
  | 'REGION_UNAVAILABLE'
  | 'PROVIDER_ERROR'
  | 'PROXY_FAILED'
  | 'UI_CHANGED'
  | 'DOWNLOAD_FAILED'
  | 'NOT_ACCEPTED'
  | 'EMPTY_RESPONSE'
  | 'HTTP_CONNECT_FAILED'
  | 'HTTP_STREAM_LOST'
  | 'HTTP_PROTOCOL_MISMATCH'
  | 'HTTP_FETCH_FAILED'
  | 'ANOMALY_REPORTED'
  | 'UNKNOWN';

export type Check<T> = { ok: true; value: T } | { ok: false; reason: string };

export class StudioCommandError extends Error {
  constructor(
    message: string,
    readonly code: string = 'invalid'
  ) {
    super(message);
    this.name = 'StudioCommandError';
  }
}

export const PROMPT_MAX = 4000;
export const CHAT_PROMPT_MAX = 32_000;
export const REPEAT_MIN = 1;
export const REPEAT_MAX = 4;
export const REF_MAX_PER_JOB = 50;
export const REF_MAX_BYTES = 20 * 1024 * 1024;
export const REF_MAX_EDGE = 8192;
export const REF_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const BATCH_MAX_JOBS = 1000;

export const CHAT_ATTACH_MAX = 10;
export const CHAT_ATTACH_FILE_MAX = 20 * 1024 * 1024;
export const CHAT_ATTACH_TOTAL_MAX = 50 * 1024 * 1024;
export const CHAT_FILENAME_MAX = 120;
export const CHAT_TEXT_MAX_BYTES = 1024 * 1024;
export const CHAT_OUTPUT_FILES_MAX = 20;
export const CHAT_OUTPUT_FILE_MAX_BYTES = 1024 ** 3;
export const CHAT_OUTPUT_TURN_MAX_BYTES = 2 * 1024 ** 3;
export const CHAT_PREVIEW_TEXT_MAX_BYTES = 2 * 1024 * 1024;
export const IMAGE_INLINE_MAX_BYTES = INLINE_DOC_MAX_BYTES;

export const PRIORITY_BATCH = 0;
export const PRIORITY_STANDALONE = 1;
export const PRIORITY_BUMPED = 2;

export const PRE_SUBMIT_RETRY_DELAYS_MS = [30_000, 120_000] as const;
export const DOWNLOAD_RETRY_DELAYS_MS = [5_000, 15_000, 45_000] as const;

export const DISK_WARN_BYTES = 2 * 1024 ** 3;
export const DISK_PAUSE_BYTES = 500 * 1024 ** 2;

export const DEFAULT_GLOBAL_CONCURRENCY = 40;
export const DEFAULT_PER_ACCOUNT_CONCURRENCY = 10;

// ------------------------------------------------------------------ job state machine

export const JOB_LABEL: Record<StudioJobState, string> = {
  queued: 'Queued',
  held: 'Held',
  retry_wait: 'Waiting to retry',
  preparing: 'Preparing',
  submitting: 'Submitting',
  submitted: 'Generating',
  generating: 'Generating',
  downloading: 'Downloading',
  download_retry: 'Retrying download',
  completed: 'Completed',
  failed: 'Failed',
  needs_review: 'Needs review',
  cancelled: 'Cancelled'
};

export const ERROR_LABEL: Record<ErrorClass, string> = {
  PRE_SUBMIT_TRANSIENT: 'Temporary error before sending to Muse',
  AMBIGUOUS_SUBMIT: 'Could not confirm whether Muse accepted this turn',
  SESSION_EXPIRED: 'Account session expired',
  CHECKPOINT: 'Account requires verification',
  QUOTA_LIMIT: 'Account reached its usage limit',
  CONTENT_REFUSED: 'Muse refused this prompt or content',
  REGION_UNAVAILABLE: 'Feature is unavailable in this account region',
  PROVIDER_ERROR: 'Muse encountered a technical error',
  PROXY_FAILED: 'Account route or proxy failed',
  UI_CHANGED: 'Muse interface changed unexpectedly',
  DOWNLOAD_FAILED: 'Failed to download output file',
  NOT_ACCEPTED: 'Muse did not accept this turn',
  EMPTY_RESPONSE: 'Muse returned an empty response',
  HTTP_CONNECT_FAILED: 'Direct gateway failed to connect',
  HTTP_STREAM_LOST: 'Direct gateway connection was lost',
  HTTP_PROTOCOL_MISMATCH: 'Direct gateway protocol mismatch',
  HTTP_FETCH_FAILED: 'Failed to fetch file over direct gateway',
  ANOMALY_REPORTED: 'Muse reported unusual activity',
  UNKNOWN: 'Unknown error'
};

export const TERMINAL: ReadonlySet<StudioJobState> = new Set([
  'completed',
  'failed',
  'cancelled'
]);
export const PRE_SUBMIT: ReadonlySet<StudioJobState> = new Set([
  'queued',
  'held',
  'preparing',
  'retry_wait'
]);
export const IN_FLIGHT: ReadonlySet<StudioJobState> = new Set([
  'preparing',
  'submitting',
  'submitted',
  'generating',
  'downloading',
  'download_retry'
]);
export const AFTER_SUBMIT: ReadonlySet<StudioJobState> = new Set([
  'submitted',
  'generating',
  'downloading',
  'download_retry'
]);

const TRANSITIONS: Record<StudioJobState, readonly StudioJobState[]> = {
  queued: ['preparing', 'held', 'cancelled', 'queued'],
  held: ['queued', 'cancelled'],
  preparing: ['submitting', 'retry_wait', 'queued', 'held', 'cancelled', 'failed'],
  submitting: ['submitted', 'retry_wait', 'needs_review', 'failed', 'queued', 'cancelled'],
  submitted: ['generating', 'downloading', 'needs_review', 'failed', 'cancelled'],
  generating: ['downloading', 'needs_review', 'failed', 'cancelled'],
  downloading: ['completed', 'download_retry', 'failed', 'needs_review', 'cancelled'],
  download_retry: ['downloading', 'failed', 'needs_review', 'cancelled'],
  retry_wait: ['queued', 'cancelled', 'held'],
  needs_review: ['downloading', 'queued', 'cancelled', 'completed'],
  completed: [],
  failed: ['queued'],
  cancelled: ['queued']
};

export function canTransition(from: StudioJobState, to: StudioJobState): boolean {
  return TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: StudioJobState,
    public readonly to: StudioJobState
  ) {
    super(`Cannot transition job from "${JOB_LABEL[from]}" to "${JOB_LABEL[to]}".`);
    this.name = 'InvalidTransitionError';
  }
}

export function assertTransition(from: StudioJobState, to: StudioJobState): void {
  if (!canTransition(from, to)) {
    throw new InvalidTransitionError(from, to);
  }
}

export function isRetryableError(e: ErrorClass | null): boolean {
  return e !== 'CONTENT_REFUSED' && e !== 'REGION_UNAVAILABLE';
}

export function preSubmitRetryDelay(
  failuresSoFar: number,
  maxRetries = PRE_SUBMIT_RETRY_DELAYS_MS.length
): number | null {
  if (failuresSoFar < 1 || failuresSoFar > maxRetries) return null;
  return PRE_SUBMIT_RETRY_DELAYS_MS[
    Math.min(failuresSoFar - 1, PRE_SUBMIT_RETRY_DELAYS_MS.length - 1)
  ];
}

export function downloadRetryDelay(downloadFailures: number): number | null {
  if (downloadFailures < 1 || downloadFailures > DOWNLOAD_RETRY_DELAYS_MS.length) return null;
  return DOWNLOAD_RETRY_DELAYS_MS[downloadFailures - 1];
}

export function publicJob<
  T extends { remoteRef: string | null; remoteSessionId?: unknown; baselineUserMsgs?: unknown }
>(j: T): Omit<T, 'remoteSessionId' | 'baselineUserMsgs'> {
  const { remoteSessionId: _sid, baselineUserMsgs: _base, ...rest } = j;
  return {
    ...rest,
    remoteRef: rest.remoteRef ? 'muse' : null
  };
}

// ------------------------------------------------------------------ prompt & media validation

export function validatePrompt(raw: string): Check<string> {
  const v = (raw ?? '').trim();
  if (!v) return { ok: false, reason: 'Enter a prompt before submitting.' };
  if (v.length > PROMPT_MAX) {
    return {
      ok: false,
      reason: `Prompt exceeds ${PROMPT_MAX} characters (got ${v.length}).`
    };
  }
  return { ok: true, value: v };
}

export type ChatPromptResult = { ok: true; value: string } | { ok: false; error: string };

export function validateChatPrompt(text: unknown): ChatPromptResult {
  if (typeof text !== 'string') return { ok: false, error: 'Enter a message for Muse.' };
  const value = text.trim();
  if (!value) return { ok: false, error: 'Enter a message for Muse.' };
  const len = [...value].length;
  if (len > CHAT_PROMPT_MAX) {
    return {
      ok: false,
      error: `Message length (${len}) exceeds maximum of ${CHAT_PROMPT_MAX} characters.`
    };
  }
  return { ok: true, value };
}

export interface RefMeta {
  mime: string;
  bytes: number;
  width: number;
  height: number;
}

export function validateReference(m: RefMeta): Check<RefMeta> {
  if (!(REF_MIMES as readonly string[]).includes(m.mime)) {
    return { ok: false, reason: 'Only PNG, JPEG, or WEBP reference images are supported.' };
  }
  if (m.bytes <= 0) return { ok: false, reason: 'Reference image is empty.' };
  if (m.bytes > REF_MAX_BYTES) {
    return { ok: false, reason: `Reference image exceeds ${REF_MAX_BYTES / 1024 / 1024} MiB.` };
  }
  if (m.width <= 0 || m.height <= 0) {
    return { ok: false, reason: 'Could not read image dimensions.' };
  }
  if (m.width > REF_MAX_EDGE || m.height > REF_MAX_EDGE) {
    return { ok: false, reason: `Image edge exceeds ${REF_MAX_EDGE} px.` };
  }
  return { ok: true, value: m };
}

export function validateVideoReference(m: RefMeta & { durationMs: number | null }): Check<typeof m> {
  if (m.mime !== 'video/mp4') return { ok: false, reason: 'Only MP4 video references are supported.' };
  if (!Number.isFinite(m.bytes) || m.bytes <= 0 || m.bytes > REF_MAX_BYTES) {
    return { ok: false, reason: 'Reference video must be non-empty and at most 20 MiB.' };
  }
  if (
    ![m.width, m.height, m.durationMs].every(
      (v) => typeof v === 'number' && Number.isFinite(v) && v > 0
    )
  ) {
    return { ok: false, reason: 'Could not read video dimensions or duration.' };
  }
  return { ok: true, value: m };
}

function ascii(buf: Uint8Array, start: number, len: number): string {
  let s = '';
  for (let i = start; i < start + len && i < buf.length; i += 1) {
    s += String.fromCharCode(buf[i]);
  }
  return s;
}

export function sniffImageMime(buf: Uint8Array): string | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 12 && ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WEBP') {
    return 'image/webp';
  }
  if (buf.length >= 6 && ascii(buf, 0, 4) === 'GIF8') {
    return 'image/gif';
  }
  return null;
}

export function sniffMediaMime(buf: Uint8Array): string | null {
  const img = sniffImageMime(buf);
  if (img) return img;
  if (buf.length >= 12 && ascii(buf, 4, 4) === 'ftyp') {
    const brand = ascii(buf, 8, 4);
    if (brand.startsWith('qt')) return 'video/quicktime';
    return 'video/mp4';
  }
  if (
    buf.length >= 4 &&
    buf[0] === 0x1a &&
    buf[1] === 0x45 &&
    buf[2] === 0xdf &&
    buf[3] === 0xa3
  ) {
    return 'video/webm';
  }
  return null;
}

export const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov'
};

// ------------------------------------------------------------------ documents & filenames

export type DocumentMime =
  | 'text/csv'
  | 'text/plain'
  | 'text/markdown'
  | 'application/json'
  | 'application/pdf';

export const DOCUMENT_EXT: Record<DocumentMime, string> = {
  'text/csv': 'csv',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/json': 'json',
  'application/pdf': 'pdf'
};

const EXT_TO_DOC: Record<string, DocumentMime> = {
  csv: 'text/csv',
  txt: 'text/plain',
  text: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  pdf: 'application/pdf'
};

export function extOf(name: string | null | undefined): string {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(name ?? ''));
  return m ? m[1].toLowerCase() : '';
}

export function claimsDocument(name: string | null | undefined): boolean {
  return extOf(name) in EXT_TO_DOC;
}

function startsWithAscii(b: Uint8Array, s: string): boolean {
  if (b.length < s.length) return false;
  for (let i = 0; i < s.length; i += 1) {
    if (b[i] !== s.charCodeAt(i)) return false;
  }
  return true;
}

function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export type DocumentCheck = { ok: true; mime: DocumentMime } | { ok: false; error: string };

export function checkDocument(bytes: Uint8Array, filename: string | null | undefined): DocumentCheck {
  if (bytes.length === 0) return { ok: false, error: 'File is empty.' };
  if (startsWithAscii(bytes, '%PDF-')) {
    const tail = new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
    return tail.includes('%%EOF')
      ? { ok: true, mime: 'application/pdf' }
      : { ok: false, error: 'PDF file is truncated or invalid.' };
  }
  const ext = extOf(filename);
  if (EXT_TO_DOC[ext] === 'application/pdf') {
    return { ok: false, error: 'File is not a valid PDF.' };
  }
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const body = bytes.subarray(start);
  if (body.includes(0)) return { ok: false, error: 'File contains binary bytes.' };
  const text = decodeUtf8Strict(body);
  if (text === null) return { ok: false, error: 'Text file must be valid UTF-8.' };
  const wantJson = EXT_TO_DOC[ext] === 'application/json';
  if (wantJson || (!ext && /^\s*[[{]/.test(text))) {
    try {
      JSON.parse(text);
      return { ok: true, mime: 'application/json' };
    } catch {
      if (wantJson) return { ok: false, error: 'JSON file could not be parsed.' };
    }
  }
  const mime = EXT_TO_DOC[ext];
  if (mime) return { ok: true, mime };
  if (ext && !mime) return { ok: false, error: `Unsupported file extension .${ext}.` };
  return { ok: true, mime: 'text/plain' };
}

// eslint-disable-next-line no-control-regex
const BAD_NAME = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
const RESERVED_WIN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeFilename(
  name: string | null | undefined,
  fallbackExt: string,
  n = 1
): string {
  let base = String(name ?? '').normalize('NFC');
  base = base.split(/[\\/]/).pop() ?? '';
  base = base.replace(BAD_NAME, '').replace(/^[.\s]+|[.\s]+$/g, '').replace(/\s+/g, ' ');
  const detectedExt = extOf(base);
  const ext = detectedExt || fallbackExt.replace(/^\./, '').toLowerCase();
  let stem = detectedExt ? base.slice(0, -(detectedExt.length + 1)) : base;
  stem = stem.replace(/[.\s]+$/g, '');
  if (!stem || RESERVED_WIN.test(stem)) {
    stem = stem ? `${stem}-` : `file-${n}`;
  }
  const room = Math.max(1, CHAT_FILENAME_MAX - (ext ? ext.length + 1 : 0));
  if ([...stem].length > room) {
    stem = [...stem].slice(0, room).join('').replace(/[.\s]+$/g, '') || `file-${n}`;
  }
  return ext ? `${stem}.${ext}` : stem;
}

export function truncateUtf8(
  text: string,
  maxBytes = CHAT_TEXT_MAX_BYTES
): { text: string; truncated: boolean } {
  const enc = new TextEncoder().encode(text);
  if (enc.length <= maxBytes) return { text, truncated: false };
  let end = maxBytes;
  while (end > 0 && (enc[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return { text: new TextDecoder().decode(enc.subarray(0, end)), truncated: true };
}

export interface DeclaredFile {
  path: string;
  mime: string | null;
  byteLen: number | null;
  actualBytes?: number | null;
  name?: string | null;
}

export function limitOutputs<T extends DeclaredFile>(
  files: T[],
  opts?: { initialBytes?: number }
): { kept: T[]; truncated: boolean } {
  const kept: T[] = [];
  const initRaw = opts?.initialBytes ?? 0;
  let total = Number.isFinite(initRaw) && initRaw > 0 ? initRaw : 0;
  let truncated = false;
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    if (kept.length >= CHAT_OUTPUT_FILES_MAX) {
      truncated = true;
      continue;
    }
    const rawSize = f.actualBytes !== undefined ? f.actualBytes : f.byteLen;
    if (rawSize !== null && (!Number.isFinite(rawSize) || rawSize < 0)) {
      truncated = true;
      continue;
    }
    const size = rawSize ?? 0;
    if (size > CHAT_OUTPUT_FILE_MAX_BYTES || total + size > CHAT_OUTPUT_TURN_MAX_BYTES) {
      truncated = true;
      continue;
    }
    total += size;
    kept.push(f);
  }
  return { kept, truncated };
}

export const RISKY_EXT = new Set([
  'exe', 'dll', 'bat', 'cmd', 'com', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh',
  'msi', 'msp', 'scr', 'lnk', 'hta', 'cpl', 'reg', 'jar', 'pif', 'application', 'gadget', 'msc',
  'scf', 'url', 'inf', 'sys', 'html', 'htm', 'svg', 'xml', 'iso', 'img', 'vhd', 'vhdx'
]);

const OPENABLE_EXT = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a', 'ogg',
  'pdf', 'txt', 'md', 'csv', 'json'
]);

export function canOpenFile(filename: string): boolean {
  const ext = extOf(filename);
  return OPENABLE_EXT.has(ext) && !RISKY_EXT.has(ext);
}

export function canPreviewText(filename: string, bytes: number): boolean {
  return ['txt', 'md', 'csv', 'json'].includes(extOf(filename)) && bytes <= CHAT_PREVIEW_TEXT_MAX_BYTES;
}

export const ZONE_IDENTIFIER = '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=about:internet\r\n';

export function outputExt(
  sniffedExt: string | null,
  declaredName: string | null | undefined,
  declaredMime: string | null | undefined
): string {
  if (sniffedExt) return sniffedExt;
  const fromName = extOf(declaredName);
  if (fromName) return fromName;
  const m = String(declaredMime ?? '').toLowerCase();
  const map: Record<string, string> = {
    'text/csv': 'csv',
    'text/plain': 'txt',
    'text/markdown': 'md',
    'application/json': 'json',
    'application/pdf': 'pdf',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'video/mp4': 'mp4',
    'audio/mpeg': 'mp3'
  };
  return map[m] ?? 'bin';
}

export function leafName(p: string): string {
  const clean = String(p ?? '').split('?')[0];
  const leaf = clean.split(/[\\/]/).pop() ?? '';
  try {
    return decodeURIComponent(leaf);
  } catch {
    return leaf;
  }
}

export function samePrompt(sent: string, seen: string | null | undefined): boolean {
  return (
    String(seen ?? '')
      .replace(/^\s*(You:|User message:)\s*/i, '')
      .replace(/\s*\u{1F44D}\s*$/u, '')
      .trim() === sent.trim()
  );
}

// ------------------------------------------------------------------ naming helpers

const pad2 = (n: number): string => String(n).padStart(2, '0');

export function sanitizeFolderName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let s = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = `_${s}`;
  if (s.length > 60) s = s.slice(0, 60).trim();
  return s || 'Batch';
}

export function libraryRelParts(opts: {
  at: number;
  batchName: string | null;
  kind: 'image' | 'video';
  jobId: string;
  n: number;
  ext: string;
  chain?: { id: string; step: number } | null;
}): string[] {
  const d = new Date(opts.at);
  const month = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  const short = opts.jobId.replace(/-/g, '').slice(0, 6);
  if (opts.chain) {
    const chainShort = opts.chain.id.replace(/-/g, '').slice(0, 6);
    const suffix = opts.n > 1 ? `_${opts.n}` : '';
    return [month, 'Extend', chainShort, `${stamp}_video_${short}_s${opts.chain.step}${suffix}.${opts.ext}`];
  }
  const folder = opts.batchName ? sanitizeFolderName(opts.batchName) : 'Single';
  const file = `${stamp}_${opts.kind === 'image' ? 'img' : 'vid'}_${short}_${opts.n}.${opts.ext}`;
  return [month, folder, file];
}

export function chatRelParts(opts: {
  at: number;
  jobId: string;
  n: number;
  filename: string;
}): string[] {
  const d = new Date(opts.at);
  const month = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  const short = opts.jobId.replace(/-/g, '').slice(0, 6);
  return [month, 'Chat', `${stamp}_${short}_${opts.n}_${opts.filename}`];
}

// ------------------------------------------------------------------ image fit (<= 2 MiB)

export interface FitCodec {
  width: number;
  height: number;
  hasAlpha: boolean;
  encode(format: 'jpeg' | 'png', scale: number, quality: number): Uint8Array;
}

export interface FittedImage {
  bytes: Uint8Array;
  mime: 'image/jpeg' | 'image/png';
  scale: number;
}

export const SHRINKABLE_IMAGE_MIMES = ['image/png', 'image/jpeg'] as const;

export function isShrinkableImage(mime: string): boolean {
  return (SHRINKABLE_IMAGE_MIMES as readonly string[]).includes(mime);
}

const JPEG_QUALITIES = [92, 85, 75] as const;
const FIT_SCALES = [1, 0.85, 0.7, 0.55, 0.45, 0.35, 0.25, 0.18, 0.12] as const;

export function fitImage(codec: FitCodec, maxBytes: number): FittedImage | null {
  if (!(codec.width > 0 && codec.height > 0)) return null;
  for (const scale of FIT_SCALES) {
    if (Math.round(codec.width * scale) < 16 || Math.round(codec.height * scale) < 16) break;
    if (codec.hasAlpha) {
      const bytes = codec.encode('png', scale, 100);
      if (bytes.length > 0 && bytes.length <= maxBytes) {
        return { bytes, mime: 'image/png', scale };
      }
      continue;
    }
    for (const q of JPEG_QUALITIES) {
      const bytes = codec.encode('jpeg', scale, q);
      if (bytes.length > 0 && bytes.length <= maxBytes) {
        return { bytes, mime: 'image/jpeg', scale };
      }
    }
  }
  return null;
}

export function fittedName(name: string, mime: FittedImage['mime']): string {
  const ext = mime === 'image/jpeg' ? 'jpg' : 'png';
  const cur = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase();
  if (cur === ext || (ext === 'jpg' && cur === 'jpeg')) return name;
  return `${cur ? name.slice(0, -(cur.length + 1)) : name}.${ext}`;
}

// ------------------------------------------------------------------ Muse prompt templates & reply classifier

const REPLY_QUOTA_RE =
  /out of credits|usage limit|limit reached|token limit|weekly limit (?:reached|hit)|you've reached your|\u989d\u5ea6\u4e0d\u8db3|\u79ef\u5206\u4e0d\u8db3|\u8fbe\u5230\u4e0a\u9650/i;
const REPLY_REGION_UNAVAILABLE_RE =
  /(?:video|image|media) generation (?:still )?(?:isn(?:'|\u2019)?t|is not) available|(?:isn(?:'|\u2019)?t|is not) available in (?:your|this|its) (?:country|region)|not available (?:for this account )?in (?:its|your|this) (?:country|region)|region on this account/i;
const REPLY_POLICY_RE =
  /\bpolic(?:y|ies)\b|guideline|\bviolat|inappropriate|harmful|sexually|explicit content|against (?:the|our|meta)|not (?:able|allowed|permitted) to (?:create|generate|make|depict)|can(?:'|\u2019)?t (?:create|generate|make|depict) (?:that|this|images? of|videos? of|content)|blocked by (?:the |our )?safety (?:check|filter|system)|safety (?:check|filter) blocked|couldn(?:'|\u2019)?t (?:create|generate|make|depict)/i;
const REPLY_IN_PROGRESS_RE =
  /\bon it\b|\bgenerating (?:your|the|a)\b|\bworking on (?:your|the|it|this)\b|\bcreating your (?:video|image)\b|\brendering (?:your|the|a)\b|\bstarting (?:your|the) (?:video|render|generation)\b|\bputting (?:your|the) video together\b|\bwill (?:share|send|post) (?:it|the video|the image) (?:once|when|as soon as)\b/i;
const HATCH_WIDGET_RE = /\[\[hatch_widget:[^\]]+\]\]/gi;
const REPLY_PROVIDER_ERROR_RE =
  /\bupstream\b|\bINTERNAL\b|bad gateway|gateway time-?out|service (?:is |was )?(?:temporarily |currently )?(?:unavailable|down|overloaded)|\boverloaded\b|temporarily unavailable|internal (?:server )?error|\bserver error\b|technical (?:issue|error|problem|difficult)|unexpected (?:error|issue|problem|glitch)|(?:hit|ran into|encountered) (?:an? )?(?:unexpected |internal |technical )?(?:error|glitch|issue|problem)|something went wrong|didn(?:'|\u2019)?t (?:generate|render|finish rendering)|(?:didn(?:'|\u2019)?t|did not) get (?:a |the )?finished (?:clip|video|image|file)|(?:generation|render(?:ing)?) (?:failed|errored|timed out)|(?:error|status|http|code|returned|got)\D{0,20}\b5\d\d\b|\b5\d\d\b\D{0,12}(?:error|bad gateway|service|upstream|internal)|(?:video|image|media|generation|generator) (?:service|tool|backend|api) (?:failed|errored|returned an error|is down|timed out)/i;
const REPLY_MEDIA_REPORT_RE =
  /\.(?:webp|png|jpe?g|mp4|webm)\b|imagine_media|deliverable|generated\s+.*image|verified\s+generated|artifact/i;
const REPLY_MEDIA_OFFER_RE =
  /want me to (?:animate|bring (?:it|this) to life|turn (?:it|this) into)|\banimate (?:it|this)\b|turn (?:it|this) into a (?:short )?video/i;

export type MuseReplyClass =
  | 'quota'
  | 'region_unavailable'
  | 'refused'
  | 'provider_error'
  | 'media_pending'
  | 'unknown';

export function stripHatchWidgetTokens(text: string): string {
  return String(text ?? '')
    .replace(HATCH_WIDGET_RE, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function classifyMuseReply(text: string): MuseReplyClass {
  const t = stripHatchWidgetTokens(text);
  if (REPLY_QUOTA_RE.test(t)) return 'quota';
  if (REPLY_REGION_UNAVAILABLE_RE.test(t)) return 'region_unavailable';
  if (REPLY_POLICY_RE.test(t)) return 'refused';
  if (REPLY_PROVIDER_ERROR_RE.test(t)) return 'provider_error';
  if (REPLY_MEDIA_REPORT_RE.test(t) || REPLY_MEDIA_OFFER_RE.test(t)) return 'media_pending';
  return 'unknown';
}

export function isInProgressMediaAck(text: string): boolean {
  const t = stripHatchWidgetTokens(text);
  if (!t) return false;
  const cls = classifyMuseReply(t);
  if (
    cls === 'quota' ||
    cls === 'region_unavailable' ||
    cls === 'refused' ||
    cls === 'provider_error'
  ) {
    return false;
  }
  return REPLY_IN_PROGRESS_RE.test(t);
}

export function buildMessage(
  kind: StudioJobKind,
  mode: StudioJobMode,
  prompt: string,
  referenceMedia?: 'image' | 'video'
): string {
  if (kind === 'video' && mode === 'reference' && referenceMedia === 'video') {
    return `Edit the attached video according to this request and return the edited MP4 video, not a still image. Use the uploaded video as the source, not a newly imagined scene: ${prompt}`;
  }
  if (kind === 'image' && mode === 'text') return `Generate an image: ${prompt}`;
  if (kind === 'image' && mode === 'reference') return `Edit the attached image: ${prompt}`;
  if (kind === 'video' && mode === 'text') return `Generate a short video: ${prompt}`;
  return `Animate the attached image into a short video, using it as the first frame: ${prompt}`;
}

// ------------------------------------------------------------------ video extend chains

export const MUSE_EXTEND_MAX_STEPS = 6;
export const MUSE_EXTEND_DEFAULT_STEPS = 1;
export const MUSE_EXTEND_TIMEOUT_MS = 600_000;
export const EXTEND_DIRECTIVE_MAX = 1000;
export const EXTEND_MIN_GROWTH_MS = 1000;
export const EXTEND_TARGET_MIN_S = 15;
export const EXTEND_TARGET_MAX_S = 60;
export const EXTEND_TARGET_STEP_S = 5;

export type ChainPlan = { type: 'steps'; value: number } | { type: 'target'; value: number };

export interface ExtendInfo {
  ok: boolean;
  reason: string | null;
  waitNote: string | null;
}

export type ChainDecision =
  | { action: 'continue' }
  | { action: 'complete'; reason: string }
  | { action: 'stop'; reason: string };

export function normaliseDirective(raw: string | null | undefined): string {
  return String(raw ?? '').trim();
}

export function museSandboxLocator(workspacePath: string): string | null {
  const p = String(workspacePath ?? '');
  // eslint-disable-next-line no-control-regex
  if (!/^\/workspace\/[^\u0000-\u001f?#\\%]+\.mp4$/i.test(p)) return null;
  if (p.slice(1).split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return null;
  return `sandbox:/${p}`;
}

export function buildMuseExtendMessage(
  source: string,
  mode: ExtendMode,
  directive?: string | null
): string {
  const description = mode === 'directive' ? String(directive ?? '').trim() : '';
  return `Extend the exact video ${JSON.stringify(source)} above by about 10 seconds. Use your available workspace tools (ffmpeg if available) to extract its actual last frame. Use that frame as the first frame of the continuation. Preserve the subject, scene, camera angle, motion and audio; no scene cut. Keep the entire original video unchanged, concatenate the continuation in your workspace and return one cumulative MP4, not only the new segment.${description ? ` Next scene instruction: ${description}` : ''}`;
}

export function validateMuseExtend(
  input: { mode: ExtendMode; directive?: string | null; plan: ChainPlan },
  maxSteps: number,
  sourceMs: number | null
): string | null {
  const cap = Math.min(MUSE_EXTEND_MAX_STEPS, Math.max(1, maxSteps));
  if (input.mode === 'directive') {
    const d = normaliseDirective(input.directive);
    if (!d) return 'Enter a scene direction for directive mode.';
    if (d.length > EXTEND_DIRECTIVE_MAX) {
      return `Directive must be at most ${EXTEND_DIRECTIVE_MAX} characters.`;
    }
  }
  const v = input.plan.value;
  if (input.plan.type === 'steps') {
    if (!Number.isInteger(v) || v < 1) return 'Step count must be at least 1.';
    if (v > cap) return `Step count must be at most ${cap}.`;
  } else {
    if (
      !Number.isInteger(v) ||
      v < EXTEND_TARGET_MIN_S ||
      v > EXTEND_TARGET_MAX_S ||
      v % EXTEND_TARGET_STEP_S !== 0
    ) {
      return `Target duration must be ${EXTEND_TARGET_MIN_S}-${EXTEND_TARGET_MAX_S}s in ${EXTEND_TARGET_STEP_S}s increments.`;
    }
    if (sourceMs === null || v * 1000 <= sourceMs) {
      return 'Target duration must be longer than the source video.';
    }
  }
  return null;
}

export function looksLikeSegment(sourceMs: number | null, outputMs: number | null): boolean {
  return sourceMs !== null && outputMs !== null && outputMs + 500 < sourceMs;
}

export function nextMuseChainStep(input: {
  plan: ChainPlan;
  maxSteps: number;
  stepsDone: number;
  sourceMs: number | null;
  outputMs: number | null;
}): ChainDecision {
  if (
    input.sourceMs === null ||
    input.outputMs === null ||
    input.outputMs - input.sourceMs < EXTEND_MIN_GROWTH_MS
  ) {
    return { action: 'stop', reason: 'Muse did not extend the video duration.' };
  }
  const { plan, maxSteps, stepsDone } = input;
  if (plan.type === 'steps' && stepsDone >= plan.value) {
    return { action: 'complete', reason: `Extended ${plan.value} step(s).` };
  }
  if (plan.type === 'target' && input.outputMs >= plan.value * 1000) {
    return { action: 'complete', reason: `Reached target duration (${plan.value}s).` };
  }
  if (stepsDone >= maxSteps) {
    return { action: 'stop', reason: `Reached max step limit (${maxSteps}).` };
  }
  return { action: 'continue' };
}

export function remainingSteps(plan: ChainPlan, stepsDone: number, maxSteps: number): number {
  const cap = Math.max(0, maxSteps - stepsDone);
  return plan.type === 'steps' ? Math.min(cap, Math.max(0, plan.value - stepsDone)) : cap;
}

export function museExtendEligibility(
  asset: {
    kind: string;
    hasMuseSource: boolean;
    sourceStatus: 'ok' | 'owner_removed' | 'identity_changed' | null;
    trashedAt: number | null;
    missing: boolean;
  },
  owner: WorkforceAccount | null
): ExtendInfo | null {
  if (asset.kind !== 'video') return null;
  const blocked = (reason: string): ExtendInfo => ({ ok: false, reason, waitNote: null });
  if (asset.trashedAt) return blocked('This video is in Trash.');
  if (asset.missing) return blocked('Source video file is missing.');
  if (!asset.hasMuseSource || !asset.sourceStatus) {
    return blocked('This video has no direct gateway conversation source.');
  }
  if (asset.sourceStatus === 'owner_removed' || !owner) {
    return blocked('The account that created this video was removed.');
  }
  if (asset.sourceStatus === 'identity_changed') {
    return blocked('Account identity changed since this video was generated.');
  }
  if (owner.state !== 'ready' || owner.quotaBlocked) {
    return {
      ok: true,
      reason: null,
      waitNote: `${owner.alias} is currently unavailable (${owner.quotaBlocked ? 'quota limit' : owner.state}); chain will wait.`
    };
  }
  return { ok: true, reason: null, waitNote: null };
}

// ------------------------------------------------------------------ batches

export interface BatchRow {
  line: number;
  prompt: string;
  kind: 'image' | 'video';
  mode: StudioJobMode;
  reference: string | null;
  repeat: number;
  error: string | null;
}

export interface BatchSettings {
  kind: 'image' | 'video';
  mode: StudioJobMode;
  accountPref: string;
  repeat: number;
}

export interface BatchCounts {
  total: number;
  queued: number;
  held: number;
  running: number;
  completed: number;
  failed: number;
  needsReview: number;
  cancelled: number;
}

export interface Batch {
  id: string;
  name: string;
  createdAt: number;
  state: BatchState;
  settings: BatchSettings;
  rows: BatchRow[];
  counts: BatchCounts;
  rev: number;
}

export interface ParseBatchOptions {
  defaults: { kind: 'image' | 'video'; mode: StudioJobMode; repeat: number };
  fileExists: (p: string) => boolean;
}

export interface ParseBatchResult {
  rows: BatchRow[];
  validCount: number;
  errorCount: number;
  totalJobs: number;
  batchError: string | null;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += c;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export function looksLikeCsv(text: string, fileName?: string): boolean {
  if (fileName) return fileName.toLowerCase().endsWith('.csv');
  const first = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0]?.toLowerCase() ?? '';
  return /^"?prompt"?\s*(,|$)/.test(first);
}

function validateBatchRow(row: BatchRow, opts: ParseBatchOptions): BatchRow {
  const p = validatePrompt(row.prompt);
  let error: string | null = null;
  if (!row.prompt.trim()) error = 'Missing prompt.';
  else if (!p.ok) error = p.reason;
  else if (
    !Number.isInteger(row.repeat) ||
    row.repeat < REPEAT_MIN ||
    row.repeat > REPEAT_MAX
  ) {
    error = `Repeat count must be between ${REPEAT_MIN} and ${REPEAT_MAX}.`;
  } else if (row.mode === 'reference' && !row.reference) {
    error = 'Reference mode requires a reference file path.';
  } else if (row.reference && !opts.fileExists(row.reference)) {
    error = 'Reference file not found.';
  }
  return { ...row, prompt: p.ok ? p.value : row.prompt.trim(), error };
}

export function summarizeBatch(rows: BatchRow[]): ParseBatchResult {
  const valid = rows.filter((r) => !r.error);
  const totalJobs = valid.reduce((sum, r) => sum + r.repeat, 0);
  const batchError =
    totalJobs > BATCH_MAX_JOBS
      ? `Maximum ${BATCH_MAX_JOBS} jobs per batch (got ${totalJobs}).`
      : null;
  return {
    rows,
    validCount: valid.length,
    errorCount: rows.length - valid.length,
    totalJobs,
    batchError
  };
}

export function parseBatchText(
  text: string,
  opts: ParseBatchOptions,
  fileName?: string
): ParseBatchResult {
  const rows: BatchRow[] = [];
  if (looksLikeCsv(text, fileName)) {
    const table = parseCsv(text);
    const header = (table.shift() ?? []).map((h) => h.trim().toLowerCase());
    const idx = (n: string): number => header.indexOf(n);
    if (idx('prompt') < 0) {
      return {
        rows: [],
        validCount: 0,
        errorCount: 0,
        totalJobs: 0,
        batchError: 'CSV file must include a "prompt" header column.'
      };
    }
    table.forEach((cells, i) => {
      const get = (n: string): string => (idx(n) >= 0 ? (cells[idx(n)] ?? '').trim() : '');
      const kindRaw = get('kind').toLowerCase();
      const modeRaw = get('mode').toLowerCase();
      const repeatRaw = get('repeat');
      const kind: 'image' | 'video' =
        kindRaw === 'video' ? 'video' : kindRaw === 'image' ? 'image' : opts.defaults.kind;
      const ref = get('reference') || null;
      const mode: StudioJobMode =
        modeRaw === 'reference'
          ? 'reference'
          : modeRaw === 'text'
            ? 'text'
            : ref
              ? 'reference'
              : opts.defaults.mode;
      let row: BatchRow = {
        line: i + 2,
        prompt: get('prompt'),
        kind,
        mode,
        reference: ref,
        repeat: repeatRaw ? Number(repeatRaw) : opts.defaults.repeat,
        error: null
      };
      if (kindRaw && kindRaw !== 'image' && kindRaw !== 'video') {
        row = { ...row, error: 'Column "kind" must be image or video.' };
      } else if (modeRaw && modeRaw !== 'text' && modeRaw !== 'reference') {
        row = { ...row, error: 'Column "mode" must be text or reference.' };
      } else {
        row = validateBatchRow(row, opts);
      }
      rows.push(row);
    });
  } else {
    text
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .forEach((raw, i) => {
        const line = raw.trim();
        if (!line || line.startsWith('#')) return;
        rows.push(
          validateBatchRow(
            {
              line: i + 1,
              prompt: line,
              kind: opts.defaults.kind,
              mode: opts.defaults.mode,
              reference: null,
              repeat: opts.defaults.repeat,
              error: null
            },
            opts
          )
        );
      });
  }
  return summarizeBatch(rows);
}

export const CSV_SAMPLE =
  'prompt,kind,mode,reference,repeat\n' +
  '"A coffee cup on a wooden desk in morning light",image,text,,2\n' +
  '"Change the cup color to soft teal",image,reference,C:\\Images\\cup.jpg,1\n' +
  '"Steam rising slowly with a static camera",video,reference,C:\\Images\\cup.jpg,1\n';

// ------------------------------------------------------------------ scheduling & HTTP health

export const HTTP_FAIL_WINDOW_MS = 10 * 60_000;
export const HTTP_FAIL_LIMIT = 3;
export const HTTP_PROBE_EVERY_MS = 15 * 60_000;
export const INCOMPATIBLE_ACCOUNTS = 2;
export const HTTP_RECONNECT_DELAYS_MS = [1_000, 3_000, 10_000] as const;
export const HTTP_FETCH_RETRY_DELAYS_MS = [2_000, 5_000, 15_000] as const;
export const HTTP_ACK_TIMEOUT_MS = 15_000;
export const HTTP_RECONCILE_READS = 3;
export const HTTP_RECONCILE_SPAN_MS = 120_000;
export const HTTP_RECONCILE_GIVE_UP_MS = 2 * 60 * 60_000;
export const HTTP_STABLE_READ_GAP_MS = 5_000;
export const HTTP_MEDIA_GRACE_MS = 30_000;
export const HTTP_VIDEO_MEDIA_GRACE_MS = 150_000;
export const HTTP_IDLE_CLOSE_MS = 60_000;
export const SUBMIT_GAP_MIN_MS = 400;
export const SUBMIT_GAP_MAX_MS = 1_200;
export const HTTP_TIMEOUT_MS = {
  chat: 20 * 60_000,
  image: 12 * 60_000,
  video: 25 * 60_000
} as const;

export interface HttpHealth {
  state: HttpState;
  failTimes: number[];
  reason: HttpReason | null;
  since: number | null;
  nextProbeAt: number | null;
  lastOkAt: number | null;
}

export function initialHealth(): HttpHealth {
  return {
    state: 'unknown',
    failTimes: [],
    reason: null,
    since: null,
    nextProbeAt: null,
    lastOkAt: null
  };
}

export function recordHttpFailure(
  h: HttpHealth,
  reason: HttpReason,
  now: number
): { health: HttpHealth; wentDown: boolean } {
  if (h.state === 'down' || h.state === 'off') {
    return { health: h, wentDown: false };
  }
  const failTimes = [...h.failTimes.filter((t) => now - t < HTTP_FAIL_WINDOW_MS), now];
  if (failTimes.length >= HTTP_FAIL_LIMIT) {
    return {
      health: {
        ...h,
        state: 'down',
        failTimes,
        reason,
        since: now,
        nextProbeAt: now + HTTP_PROBE_EVERY_MS
      },
      wentDown: true
    };
  }
  return {
    health: { ...h, state: 'degraded', failTimes, reason },
    wentDown: false
  };
}

export function recordHttpSuccess(h: HttpHealth, now: number): HttpHealth {
  if (h.state === 'off') return { ...h, lastOkAt: now };
  return {
    ...h,
    state: 'healthy',
    failTimes: [],
    reason: null,
    since: null,
    nextProbeAt: null,
    lastOkAt: now
  };
}

export function ageHttpHealth(h: HttpHealth, now: number): HttpHealth {
  if (h.state !== 'degraded') return h;
  const failTimes = h.failTimes.filter((t) => now - t < HTTP_FAIL_WINDOW_MS);
  if (failTimes.length === h.failTimes.length) return h;
  if (failTimes.length) return { ...h, failTimes };
  return {
    ...h,
    failTimes,
    state: h.lastOkAt !== null ? 'healthy' : 'unknown',
    reason: null
  };
}

export function httpUsable(h: HttpHealth): boolean {
  return h.state === 'unknown' || h.state === 'healthy' || h.state === 'degraded';
}

export function incompatibleAppWide(seen: ReadonlyMap<string, number>, now: number): boolean {
  let n = 0;
  for (const t of seen.values()) {
    if (now - t < HTTP_FAIL_WINDOW_MS) n += 1;
  }
  return n >= INCOMPATIBLE_ACCOUNTS;
}

export function submitGap(rand: () => number = Math.random): number {
  const r = Math.min(1, Math.max(0, rand()));
  return Math.round(SUBMIT_GAP_MIN_MS + (SUBMIT_GAP_MAX_MS - SUBMIT_GAP_MIN_MS) * r);
}

export interface StudioAccount extends WorkforceAccount {
  running: number;
  locked: boolean;
  httpUsable: boolean;
  httpDegraded: boolean;
  quotaRank: number;
  autoWork?: AutoWork;
}

export interface SchedJob {
  id: string;
  kind: StudioJobKind;
  accountPref: string;
  boundAccountId: string | null;
  priority: number;
  seq: number;
}

export function scheduleStudioJobs(input: {
  queued: SchedJob[];
  accounts: StudioAccount[];
  globalCap: number;
  totalRunning: number;
}): Array<{ jobId: string; accountId: string }> {
  const out: Array<{ jobId: string; accountId: string }> = [];
  const accounts = input.accounts.map((a) => ({
    ...a,
    max: Math.max(1, a.maxConcurrent || DEFAULT_PER_ACCOUNT_CONCURRENCY)
  }));
  let total = input.totalRunning;

  const sorted = [...input.queued].sort((a, b) => b.priority - a.priority || a.seq - b.seq);
  for (const job of sorted) {
    if (total >= input.globalCap) break;
    let candidates = accounts.filter(
      (a) =>
        a.state === 'ready' &&
        !a.quotaBlocked &&
        !a.locked &&
        a.httpUsable &&
        a.running < a.max
    );
    if (job.boundAccountId) {
      candidates = candidates.filter((a) => a.id === job.boundAccountId);
    } else if (job.accountPref !== 'auto') {
      candidates = candidates.filter((a) => a.id === job.accountPref);
    } else {
      candidates = candidates.filter((a) => takesAutoJob(a.autoWork, job.kind));
    }
    if (!candidates.length) continue;

    candidates.sort(
      (x, y) =>
        Number(x.httpDegraded) - Number(y.httpDegraded) ||
        x.running / x.max - y.running / y.max ||
        x.quotaRank - y.quotaRank ||
        (x.lastActiveAt ?? -Infinity) - (y.lastActiveAt ?? -Infinity) ||
        x.id.localeCompare(y.id)
    );
    const chosen = candidates[0];
    chosen.running += 1;
    total += 1;
    out.push({ jobId: job.id, accountId: chosen.id });
  }
  return out;
}

export interface SendTurn {
  sent(): void;
  cancel(): void;
}
