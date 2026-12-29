// Download filename resolution, sanitization, atomic reservation, and magic-byte sniffing.
// Ported from bahan/muse-deck/src-tauri/src/download.rs.
//
// Executables and scripts are deliberately excluded from magic-byte sniffing so an
// unknown binary is never silently renamed to a runnable extension like .exe.

import fs from 'node:fs';
import path from 'node:path';

export interface SniffedKind {
  ext: string;
  category: string;
  aliases: readonly string[];
}

export interface DownloadEvent {
  url: string;
  state: 'completed' | 'cancelled' | 'interrupted';
  path: string;
}

const RESERVED_DEVICE_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

const GENERIC_STEMS = new Set([
  'download', 'downloads', 'file', 'files', 'unknown', 'untitled', 'blob', 'data',
  'attachment', 'index', 'default', 'output', 'result', 'media', 'image', 'video',
  'photo', 'picture', 'document'
]);

function trimTrailingDotsAndSpaces(value: string): string {
  return value.replace(/[. ]+$/, '');
}

function isDangerousFormatChar(code: number): boolean {
  if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
    return true;
  }
  return (
    code === 0x00ad ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0xfeff
  );
}

export function splitDownloadName(name: string): { stem: string; ext: string | null } {
  const dot = name.lastIndexOf('.');
  if (dot > 0) {
    const stem = name.slice(0, dot);
    const ext = name.slice(dot + 1);
    if (stem.length > 0 && ext.length > 0 && ext.length <= 10) {
      return { stem, ext: ext.toLowerCase() };
    }
  }
  return { stem: name, ext: null };
}

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) {
    return input;
  }
  let out = '';
  let used = 0;
  for (const ch of input) {
    const bytes = Buffer.byteLength(ch, 'utf8');
    if (used + bytes > maxBytes) {
      break;
    }
    out += ch;
    used += bytes;
  }
  return out;
}

export function sanitizeDownloadName(raw: string): string {
  let cleaned = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (isDangerousFormatChar(code) || '/\\:*?"<>|'.includes(ch)) {
      cleaned += '_';
    } else {
      cleaned += ch;
    }
  }
  cleaned = trimTrailingDotsAndSpaces(cleaned.trim());
  let { stem, ext } = splitDownloadName(cleaned);
  stem = trimTrailingDotsAndSpaces(stem);
  if (RESERVED_DEVICE_NAMES.has(stem.toUpperCase())) {
    stem = `${stem}_`;
  }
  const extBytes = ext ? Buffer.byteLength(ext, 'utf8') + 1 : 0;
  const stemBudget = Math.max(0, 200 - extBytes);
  if (Buffer.byteLength(stem, 'utf8') > stemBudget) {
    stem = trimTrailingDotsAndSpaces(truncateUtf8Bytes(stem, stemBudget));
  }
  if (ext && stem.length > 0) {
    return `${stem}.${ext}`;
  }
  return stem;
}

const DATA_URL_MIME_EXT: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/mp4': 'm4a',
  'application/pdf': 'pdf',
  'application/json': 'json',
  'application/zip': 'zip',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'text/html': 'html'
};

export function extractDataUrlExtension(rawUrl: string): string | null {
  if (!rawUrl || !rawUrl.startsWith('data:')) {
    return null;
  }
  const comma = rawUrl.indexOf(',');
  if (comma <= 5) {
    return null;
  }
  const meta = rawUrl.slice(5, comma).toLowerCase();
  const mime = meta.split(';')[0]?.trim() ?? '';
  return DATA_URL_MIME_EXT[mime] ?? null;
}

export function isDirWritable(dir: string): boolean {
  const probe = path.join(dir, `.rjmm-probe-${process.pid}-${Date.now()}`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(probe, 'wx');
    fs.closeSync(fd);
    fd = null;
    fs.unlinkSync(probe);
    return true;
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EEXIST';
  }
}

function isGenericStem(stem: string): boolean {
  const lower = stem.toLowerCase();
  const base = lower.replace(/[0-9_\- ()]+$/, '');
  const suffix = lower.slice(base.length);
  const trimmed =
    !suffix || suffix.startsWith('_') || suffix.startsWith('-') || suffix.startsWith(' ') || suffix.startsWith('(')
      ? base
      : lower;
  return GENERIC_STEMS.has(trimmed);
}

function isOpaqueToken(stem: string): boolean {
  if (/^[0-9]+$/.test(stem)) {
    return true;
  }
  if (/^[0-9a-fA-F-]+$/.test(stem) && stem.length >= 16) {
    return true;
  }
  if (
    stem.length >= 24 &&
    !stem.includes(' ') &&
    /^[A-Za-z0-9_-]+$/.test(stem) &&
    /[0-9]/.test(stem) &&
    /[A-Za-z]/.test(stem)
  ) {
    return true;
  }
  return false;
}

export function meaningfulFilename(raw: string): string | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const parts = raw.split(/[/\\]/);
  const base = parts[parts.length - 1] ?? raw;
  const name = sanitizeDownloadName(base);
  const { stem } = splitDownloadName(name);
  if (!stem || isGenericStem(stem) || isOpaqueToken(stem)) {
    return null;
  }
  return name;
}

export function extractUrlFilename(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol === 'data:' || url.protocol === 'blob:') {
    return null;
  }
  const queryKeys = new Set(['filename', 'file_name', 'name', 'download', 'response-content-disposition']);
  for (const [key, value] of url.searchParams.entries()) {
    if (queryKeys.has(key)) {
      const idx = value.lastIndexOf('filename=');
      const candidate = (idx >= 0 ? value.slice(idx + 'filename='.length) : value).replace(/^"+|"+$/g, '');
      if (candidate) {
        return candidate;
      }
    }
  }
  const segments = url.pathname.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) {
    return null;
  }
  const last = segments[segments.length - 1];
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function startsWithBytes(buf: Uint8Array, magic: readonly number[]): boolean {
  if (buf.length < magic.length) {
    return false;
  }
  for (let i = 0; i < magic.length; i += 1) {
    if (buf[i] !== magic[i]) {
      return false;
    }
  }
  return true;
}

function bytesAt(buf: Uint8Array, offset: number, ascii: string): boolean {
  if (offset + ascii.length > buf.length) {
    return false;
  }
  for (let i = 0; i < ascii.length; i += 1) {
    if (buf[offset + i] !== ascii.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function startsWithAscii(buf: Uint8Array, ascii: string): boolean {
  return bytesAt(buf, 0, ascii);
}

function containsAsciiWindow(buf: Uint8Array, needle: string, maxOffset = buf.length, caseInsensitive = false): boolean {
  const limit = Math.min(buf.length - needle.length, maxOffset);
  const target = caseInsensitive ? needle.toLowerCase() : needle;
  for (let i = 0; i <= limit; i += 1) {
    let matched = true;
    for (let j = 0; j < target.length; j += 1) {
      let byte = buf[i + j];
      if (caseInsensitive && byte >= 65 && byte <= 90) {
        byte += 32;
      }
      if (byte !== target.charCodeAt(j)) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return true;
    }
  }
  return false;
}

export function sniffMagicBytes(head: Uint8Array): SniffedKind | null {
  if (startsWithBytes(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: 'png', category: 'image', aliases: [] };
  }
  if (startsWithBytes(head, [0xff, 0xd8, 0xff])) {
    return { ext: 'jpg', category: 'image', aliases: ['jpeg', 'jfif'] };
  }
  if (startsWithAscii(head, 'GIF87a') || startsWithAscii(head, 'GIF89a')) {
    return { ext: 'gif', category: 'image', aliases: [] };
  }
  if (startsWithAscii(head, 'RIFF')) {
    if (bytesAt(head, 8, 'WEBP')) {
      return { ext: 'webp', category: 'image', aliases: [] };
    }
    if (bytesAt(head, 8, 'WAVE')) {
      return { ext: 'wav', category: 'audio', aliases: ['wave'] };
    }
    if (bytesAt(head, 8, 'AVI ')) {
      return { ext: 'avi', category: 'video', aliases: [] };
    }
  }
  if (bytesAt(head, 4, 'ftyp') && head.length >= 12) {
    const brand = String.fromCharCode(head[8], head[9], head[10], head[11]);
    if (brand === 'avif' || brand === 'avis') {
      return { ext: 'avif', category: 'image', aliases: [] };
    }
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'mif1' || brand === 'msf1') {
      return { ext: 'heic', category: 'image', aliases: ['heif'] };
    }
    if (brand === 'qt  ') {
      return { ext: 'mov', category: 'video', aliases: ['qt'] };
    }
    if (brand === 'M4A ' || brand === 'M4B ' || brand === 'M4P ') {
      return { ext: 'm4a', category: 'audio', aliases: ['m4b'] };
    }
    if (brand === '3gp4' || brand === '3gp5' || brand === '3gpp') {
      return { ext: '3gp', category: 'video', aliases: [] };
    }
    return { ext: 'mp4', category: 'video', aliases: ['m4v'] };
  }
  if (startsWithBytes(head, [0x1a, 0x45, 0xdf, 0xa3])) {
    if (containsAsciiWindow(head, 'webm')) {
      return { ext: 'webm', category: 'video', aliases: [] };
    }
    return { ext: 'mkv', category: 'video', aliases: ['mka', 'mks'] };
  }
  if (
    startsWithAscii(head, 'ID3') ||
    startsWithBytes(head, [0xff, 0xfb]) ||
    startsWithBytes(head, [0xff, 0xf3]) ||
    startsWithBytes(head, [0xff, 0xf2])
  ) {
    return { ext: 'mp3', category: 'audio', aliases: [] };
  }
  if (startsWithAscii(head, 'OggS')) {
    return { ext: 'ogg', category: 'audio', aliases: ['oga', 'ogv', 'opus'] };
  }
  if (startsWithAscii(head, 'fLaC')) {
    return { ext: 'flac', category: 'audio', aliases: [] };
  }
  if (startsWithAscii(head, '%PDF-')) {
    return { ext: 'pdf', category: 'document', aliases: [] };
  }
  if (startsWithBytes(head, [0x50, 0x4b, 0x03, 0x04])) {
    return {
      ext: 'zip',
      category: 'archive',
      aliases: ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'jar', 'apk']
    };
  }
  if (startsWithBytes(head, [0x1f, 0x8b])) {
    return { ext: 'gz', category: 'archive', aliases: ['gzip', 'tgz'] };
  }
  if (startsWithAscii(head, 'Rar!')) {
    return { ext: 'rar', category: 'archive', aliases: [] };
  }
  if (startsWithBytes(head, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return { ext: '7z', category: 'archive', aliases: [] };
  }
  if (
    startsWithBytes(head, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWithBytes(head, [0x4d, 0x4d, 0x00, 0x2a])
  ) {
    return { ext: 'tif', category: 'image', aliases: ['tiff'] };
  }
  if (startsWithBytes(head, [0x00, 0x00, 0x01, 0x00])) {
    return { ext: 'ico', category: 'image', aliases: [] };
  }
  if (
    startsWithAscii(head, 'BM') &&
    head.length >= 26 &&
    head[6] === 0 &&
    head[7] === 0 &&
    head[8] === 0 &&
    head[9] === 0
  ) {
    return { ext: 'bmp', category: 'image', aliases: [] };
  }

  // Skip leading ASCII whitespace for unambiguous text signatures.
  let wsEnd = 0;
  while (wsEnd < head.length && (head[wsEnd] === 0x20 || head[wsEnd] === 0x09 || head[wsEnd] === 0x0a || head[wsEnd] === 0x0d || head[wsEnd] === 0x0c || head[wsEnd] === 0x0b)) {
    wsEnd += 1;
  }
  const text = head.subarray(wsEnd);
  if (text.length === 0) {
    return null;
  }
  const prefix = Buffer.from(text.subarray(0, Math.min(text.length, 15))).toString('latin1').toLowerCase();
  if (prefix.startsWith('<!doctype html') || prefix.startsWith('<html')) {
    return { ext: 'html', category: 'document', aliases: ['htm'] };
  }
  if (prefix.startsWith('<svg') || (prefix.startsWith('<?xml') && containsAsciiWindow(text, '<svg', 4096, true))) {
    return { ext: 'svg', category: 'image', aliases: [] };
  }
  if (text[0] === 0x7b || text[0] === 0x5b) {
    if (
      containsAsciiWindow(head, '":') ||
      containsAsciiWindow(head, '",') ||
      head.includes(0x7d) ||
      head.includes(0x5d)
    ) {
      return { ext: 'json', category: 'document', aliases: [] };
    }
  }
  return null;
}

export function formatDownloadTimestamp(epochSeconds: number = Math.floor(Date.now() / 1000)): string {
  const secs = Math.max(0, Math.floor(epochSeconds));
  const days = Math.floor(secs / 86_400);
  const daySecs = secs % 86_400;
  const z = days + 719_468;
  const era = Math.floor((z >= 0 ? z : z - 146_096) / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  let y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  if (m <= 2) {
    y += 1;
  }
  const pad2 = (n: number): string => String(n).padStart(2, '0');
  const pad4 = (n: number): string => String(n).padStart(4, '0');
  return `${pad4(y)}${pad2(m)}${pad2(d)}-${pad2(Math.floor(daySecs / 3600))}${pad2(Math.floor((daySecs % 3600) / 60))}${pad2(daySecs % 60)}`;
}

export function computeFinalName(current: string, kind: SniffedKind | null, timestamp: string): string | null {
  const { stem, ext } = splitDownloadName(current);
  const stemMeaningful = meaningfulFilename(current) !== null;
  if (kind) {
    // Text sniffing is a guess: notes.txt starting with "[TODO]" is not JSON,
    // and HTML/SVG inside a .txt must never be renamed to a scriptable extension.
    if (
      (kind.ext === 'json' || kind.ext === 'html' || kind.ext === 'svg') &&
      stemMeaningful &&
      ext !== null &&
      ext !== 'bin'
    ) {
      return null;
    }
    const extOk = ext !== null && (ext === kind.ext || kind.aliases.includes(ext));
    if (stemMeaningful && extOk) {
      return null;
    }
    const nextStem = stemMeaningful ? stem : `muse-${kind.category}-${timestamp}`;
    const nextExt = extOk && ext ? ext : kind.ext;
    return `${nextStem}.${nextExt}`;
  }
  if (stemMeaningful) {
    return null;
  }
  return `muse-download-${timestamp}.${ext ?? 'bin'}`;
}

function readHead(filePath: string): Uint8Array | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(8192);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
  }
}

function reserveUniquePlaceholder(dir: string, name: string): string | null {
  const { stem, ext } = splitDownloadName(name);
  const suffix = ext ? `.${ext}` : '';
  for (let counter = 0; counter < 10_000; counter += 1) {
    const candidate = path.join(dir, counter === 0 ? name : `${stem} (${counter})${suffix}`);
    let fd: number | null = null;
    try {
      fd = fs.openSync(candidate, 'wx');
      fs.closeSync(fd);
      fd = null;
      return candidate;
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error.
        }
      }
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') {
        continue;
      }
      return null;
    }
  }
  return null;
}

interface RequestedDownload {
  url: string;
  destination: string;
  atMs: number;
}

export class DownloadFinalizer {
  private readonly reserved = new Set<string>();
  private readonly requested: RequestedDownload[] = [];

  recentDestination(url: string, nowMs: number = Date.now()): string | null {
    for (let i = this.requested.length - 1; i >= 0; i -= 1) {
      const entry = this.requested[i];
      if (entry.url === url && nowMs - entry.atMs < 750) {
        return entry.destination;
      }
    }
    return null;
  }

  noteRequested(url: string, destination: string, nowMs: number = Date.now()): void {
    const cutoff = nowMs - 3_600_000;
    for (let i = this.requested.length - 1; i >= 0; i -= 1) {
      if (this.requested[i].atMs < cutoff) {
        this.requested.splice(i, 1);
      }
    }
    this.requested.push({ url, destination, atMs: nowMs });
  }

  takeFinished(url: string, filePath?: string | null): string | null {
    let idx = -1;
    if (filePath) {
      const resolved = path.resolve(filePath);
      idx = this.requested.findIndex((r) => path.resolve(r.destination) === resolved);
    }
    if (idx === -1) {
      idx = this.requested.findIndex((r) => r.url === url);
    }
    if (idx === -1) {
      return null;
    }
    const [removed] = this.requested.splice(idx, 1);
    return removed.destination;
  }

  reserveDestination(dir: string, url: string, suggested?: string | null): string {
    const dataExt = extractDataUrlExtension(url);
    const name =
      (suggested ? meaningfulFilename(suggested) : null) ??
      (() => {
        const fromUrl = extractUrlFilename(url);
        return fromUrl ? meaningfulFilename(fromUrl) : null;
      })() ??
      (dataExt ? `download.${dataExt}` : 'download.bin');

    const { stem, ext } = splitDownloadName(name);
    const suffix = ext ? `.${ext}` : '';
    let counter = 0;
    while (counter < 100_000) {
      const candidate = path.join(dir, counter === 0 ? name : `${stem} (${counter})${suffix}`);
      const key = path.resolve(candidate);
      if (!fs.existsSync(candidate) && !this.reserved.has(key)) {
        this.reserved.add(key);
        return candidate;
      }
      counter += 1;
    }
    const fallback = path.join(dir, `download-${Date.now()}.bin`);
    this.reserved.add(path.resolve(fallback));
    return fallback;
  }

  releaseDestination(filePath: string): void {
    this.reserved.delete(path.resolve(filePath));
  }

  finalizeFile(filePath: string, nowSeconds?: number): string {
    const dir = path.dirname(filePath);
    const current = path.basename(filePath);
    if (!current || !fs.existsSync(filePath)) {
      return filePath;
    }
    const head = readHead(filePath);
    const kind = head ? sniffMagicBytes(head) : null;
    const timestamp = formatDownloadTimestamp(nowSeconds);
    const newName = computeFinalName(current, kind, timestamp);
    if (!newName || newName === current) {
      return filePath;
    }
    const target = reserveUniquePlaceholder(dir, newName);
    if (!target) {
      return filePath;
    }
    try {
      fs.renameSync(filePath, target);
      return target;
    } catch {
      try {
        const stat = fs.statSync(target);
        if (stat.size === 0) {
          fs.unlinkSync(target);
          fs.renameSync(filePath, target);
          return target;
        }
      } catch {
        // Fall through to cleanup and preserve original file.
      }
      try {
        if (fs.existsSync(target) && fs.statSync(target).size === 0) {
          fs.unlinkSync(target);
        }
      } catch {
        // Ignore cleanup failure.
      }
      return filePath;
    }
  }

  discardPartial(filePath: string): boolean {
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        fs.unlinkSync(filePath);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  attachToSession(
    sess: Electron.Session,
    downloadDir: string,
    onEvent?: (event: DownloadEvent) => void
  ): void {
    sess.on('will-download', (_event, item) => {
      const url = item.getURL();
      const existing = this.recentDestination(url);
      if (existing) {
        item.setSavePath(existing);
        return;
      }
      let targetDir = downloadDir;
      try {
        fs.mkdirSync(targetDir, { recursive: true });
        if (!isDirWritable(targetDir)) {
          throw new Error('Download directory is not writable.');
        }
      } catch {
        targetDir = path.join(process.cwd(), 'downloads');
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const suggested = item.getFilename();
      const destPath = this.reserveDestination(targetDir, url, suggested);
      this.noteRequested(url, destPath);
      item.setSavePath(destPath);

      item.once('done', (_doneEvent, state) => {
        const recorded = this.takeFinished(url, destPath) ?? destPath;
        this.releaseDestination(recorded);
        if (state === 'completed') {
          if (fs.existsSync(recorded) && fs.statSync(recorded).isFile()) {
            const finalPath = this.finalizeFile(recorded);
            onEvent?.({ url, state: 'completed', path: finalPath });
          } else {
            onEvent?.({ url, state: 'interrupted', path: recorded });
          }
        } else {
          this.discardPartial(recorded);
          onEvent?.({ url, state: state === 'cancelled' ? 'cancelled' : 'interrupted', path: recorded });
        }
      });
    });
  }
}
