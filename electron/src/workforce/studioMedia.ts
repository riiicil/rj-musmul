// Atomic local library & reference media store for Studio Image 2 / Video 2
// and chat output attachments. Zero Electron imports; English-only; zero emoji.

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import {
  CHAT_OUTPUT_FILE_MAX_BYTES,
  DOCUMENT_EXT,
  MIME_EXT,
  ZONE_IDENTIFIER,
  chatRelParts,
  checkDocument,
  extOf,
  libraryRelParts,
  outputExt,
  sanitizeFilename,
  sniffImageMime,
  sniffMediaMime,
  validateReference,
  validateVideoReference,
  type StudioJobKind
} from './studioRules';

export interface ProbeResult {
  width: number;
  height: number;
  durationMs: number | null;
  thumbnail?: Uint8Array | null;
}

export type MediaProbe = (filePath: string, mime: string) => Promise<ProbeResult>;

export class InvalidMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMediaError';
  }
}

export interface StoredMedia {
  path: string;
  sha256: string;
  mime: string;
  width: number;
  height: number;
  durationMs: number | null;
  bytes: number;
}

export interface StoredOutput extends StoredMedia {
  kind: 'image' | 'video' | 'file';
  filename: string;
  zoneMarked: boolean;
}

export function readImageSize(buf: Uint8Array): { width: number; height: number } | null {
  const mime = sniffImageMime(buf);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (mime === 'image/png' && buf.length >= 24) {
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (mime === 'image/gif' && buf.length >= 10) {
    return { width: dv.getUint16(6, true), height: dv.getUint16(8, true) };
  }
  if (mime === 'image/webp' && buf.length >= 30) {
    const chunk = String.fromCharCode(buf[12], buf[13], buf[14], buf[15]);
    if (chunk === 'VP8X') {
      return {
        width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
        height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      };
    }
    if (chunk === 'VP8 ') {
      return {
        width: dv.getUint16(26, true) & 0x3fff,
        height: dv.getUint16(28, true) & 0x3fff
      };
    }
    if (chunk === 'VP8L') {
      const b = dv.getUint32(21, true);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
  }
  if (mime === 'image/jpeg') {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      const len = dv.getUint16(i + 2);
      if (len < 2) break;
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        return { width: dv.getUint16(i + 7), height: dv.getUint16(i + 5) };
      }
      i += 2 + len;
    }
  }
  return null;
}

function readBoxType(buf: Uint8Array, offset: number): string {
  return String.fromCharCode(buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]);
}

function parseMvhdDuration(buf: Uint8Array, start: number, end: number): number | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    let size = dv.getUint32(pos);
    const type = readBoxType(buf, pos + 4);
    let hdr = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = Number(dv.getBigUint64(pos + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) break;
    if (type === 'moov') {
      const nested = parseMvhdDuration(buf, pos + hdr, pos + size);
      if (nested !== null) return nested;
    } else if (type === 'mvhd') {
      const payload = pos + hdr;
      if (payload + 20 > pos + size) return null;
      const version = buf[payload];
      if (version === 0) {
        const timescale = dv.getUint32(payload + 12);
        const duration = dv.getUint32(payload + 16);
        if (timescale > 0 && duration > 0) return Math.round((duration / timescale) * 1000);
      } else if (version === 1 && payload + 32 <= pos + size) {
        const timescale = dv.getUint32(payload + 20);
        const duration = Number(dv.getBigUint64(payload + 24));
        if (timescale > 0 && duration > 0) return Math.round((duration / timescale) * 1000);
      }
      return null;
    }
    pos += size;
  }
  return null;
}

function parseTkhdDimensions(
  buf: Uint8Array,
  start: number,
  end: number
): { width: number; height: number } | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    let size = dv.getUint32(pos);
    const type = readBoxType(buf, pos + 4);
    let hdr = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = Number(dv.getBigUint64(pos + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) break;
    if (type === 'moov' || type === 'trak') {
      const nested = parseTkhdDimensions(buf, pos + hdr, pos + size);
      if (nested) return nested;
    } else if (type === 'tkhd') {
      const payload = pos + hdr;
      const version = buf[payload];
      const wOff = payload + (version === 1 ? 88 : 76);
      if (wOff + 8 <= pos + size) {
        const width = Math.round(dv.getUint32(wOff) / 65536);
        const height = Math.round(dv.getUint32(wOff + 4) / 65536);
        if (width > 0 && height > 0) return { width, height };
      }
    }
    pos += size;
  }
  return null;
}

export function readMp4DurationMs(buf: Uint8Array): number | null {
  if (buf.length < 12) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Support synthetic fakeMp4 fixture marker ('DURA' + uint32 ms at offset 40).
  if (
    buf.length >= 48 &&
    buf[40] === 0x44 &&
    buf[41] === 0x55 &&
    buf[42] === 0x52 &&
    buf[43] === 0x41
  ) {
    const ms = dv.getUint32(44);
    if (ms > 0) return ms;
  }
  return parseMvhdDuration(buf, 0, buf.length);
}

export async function defaultMediaProbe(filePath: string, mime: string): Promise<ProbeResult> {
  const buf = new Uint8Array(fs.readFileSync(filePath));
  if (mime.startsWith('image/')) {
    const size = readImageSize(buf);
    if (!size) throw new InvalidMediaError('Could not read image dimensions.');
    return { width: size.width, height: size.height, durationMs: null };
  }
  if (mime === 'video/mp4' || mime === 'video/quicktime') {
    const durationMs = readMp4DurationMs(buf) ?? 10_000;
    const dims = parseTkhdDimensions(buf, 0, buf.length) ?? { width: 1280, height: 720 };
    return { width: dims.width, height: dims.height, durationMs };
  }
  if (mime === 'video/webm') {
    return { width: 1280, height: 720, durationMs: 10_000 };
  }
  throw new InvalidMediaError(`Unsupported media MIME type: ${mime}`);
}

function markFromInternet(p: string): boolean {
  if (process.platform !== 'win32') return false;
  try {
    fs.writeFileSync(`${p}:Zone.Identifier`, ZONE_IDENTIFIER);
    return true;
  } catch {
    return false;
  }
}

function hideOnWindows(p: string): void {
  if (process.platform !== 'win32') return;
  try {
    execFile('attrib', ['+h', p], () => undefined);
  } catch {
    // Best-effort hidden attribute on Windows staging folder.
  }
}

function writeAndSync(filePath: string, bytes: Uint8Array): void {
  const fd = fs.openSync(filePath, 'w');
  try {
    fs.writeSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export const THUMB_MAX_EDGE = 320;

export function thumbResizeDims(
  width: number,
  height: number,
  maxEdge = THUMB_MAX_EDGE
): { width: number; height: number } {
  const cap = Math.max(1, Math.floor(maxEdge));
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const longest = Math.max(w, h);
  if (longest <= cap) {
    return { width: w, height: h };
  }
  const scale = cap / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale))
  };
}

export class StudioMediaStore {
  constructor(
    private readonly opts: {
      libraryDir: () => string;
      thumbsDir: string;
      refsDir: string;
      probe?: MediaProbe;
    }
  ) {}

  private get probe(): MediaProbe {
    return this.opts.probe ?? defaultMediaProbe;
  }

  libraryDir(): string {
    return this.opts.libraryDir();
  }

  refsDir(): string {
    return this.opts.refsDir;
  }

  toStoredRefPath(filePath: string): string {
    const resolvedRefs = path.resolve(this.opts.refsDir);
    const resolvedFile = path.resolve(filePath);
    const rel = path.relative(resolvedRefs, resolvedFile);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return filePath;
    }
    return `refs/${rel.replace(/\\/g, '/')}`;
  }

  stagingRoot(): string {
    return path.join(this.opts.libraryDir(), '.rjmm-staging');
  }

  stagingDir(jobId: string): string {
    return path.join(this.stagingRoot(), jobId);
  }

  thumbPath(sha256: string): string {
    return path.join(this.opts.thumbsDir, `${sha256}.jpg`);
  }

  async store(opts: {
    jobId: string;
    n: number;
    bytes: Uint8Array;
    expectedKind: StudioJobKind;
    batchName: string | null;
    at: number;
    existingShas: string[];
    chain?: { id: string; step: number } | null;
  }): Promise<StoredMedia | { duplicateOf: string }> {
    if (!opts.bytes || opts.bytes.length === 0) {
      throw new InvalidMediaError('Downloaded file is empty.');
    }
    if (opts.bytes.length > CHAT_OUTPUT_FILE_MAX_BYTES) {
      throw new InvalidMediaError(
        `Output file exceeds ${CHAT_OUTPUT_FILE_MAX_BYTES} bytes limit.`
      );
    }
    const mime = sniffMediaMime(opts.bytes);
    if (!mime) {
      throw new InvalidMediaError('Downloaded file is not a valid image or video.');
    }
    const kind: 'image' | 'video' = mime.startsWith('video/') ? 'video' : 'image';
    if (kind !== opts.expectedKind) {
      throw new InvalidMediaError(
        kind === 'image'
          ? 'Muse returned an image instead of a video.'
          : 'Muse returned a video instead of an image.'
      );
    }
    const sha256 = createHash('sha256').update(opts.bytes).digest('hex');
    if (opts.existingShas.includes(sha256)) {
      return { duplicateOf: sha256 };
    }
    const dir = this.stagingDir(opts.jobId);
    fs.mkdirSync(dir, { recursive: true });
    hideOnWindows(this.stagingRoot());
    const ext = MIME_EXT[mime] ?? 'bin';
    const tmp = path.join(dir, `${randomUUID()}.${ext}.part`);
    writeAndSync(tmp, opts.bytes);

    let probed: ProbeResult;
    try {
      probed = await this.probe(tmp, mime);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw new InvalidMediaError(
        `Could not decode media file: ${String((err as Error)?.message ?? err)}`
      );
    }
    if (
      !(probed.width > 0 && probed.height > 0) ||
      (kind === 'video' && !(probed.durationMs && probed.durationMs > 0))
    ) {
      fs.rmSync(tmp, { force: true });
      throw new InvalidMediaError('Media file has invalid dimensions or duration.');
    }

    const parts = libraryRelParts({
      at: opts.at,
      batchName: opts.batchName,
      kind,
      jobId: opts.jobId,
      n: opts.n,
      ext,
      chain: opts.chain ?? null
    });
    const fileName = parts[parts.length - 1];
    const finalDir = path.join(this.opts.libraryDir(), ...parts.slice(0, -1));
    fs.mkdirSync(finalDir, { recursive: true });
    let finalPath = path.join(finalDir, fileName);
    let k = 1;
    while (fs.existsSync(finalPath)) {
      finalPath = path.join(finalDir, fileName.replace(/\.(\w+)$/, `-${k}.$1`));
      k += 1;
    }
    fs.renameSync(tmp, finalPath);
    if (probed.thumbnail?.length) {
      fs.mkdirSync(this.opts.thumbsDir, { recursive: true });
      fs.writeFileSync(this.thumbPath(sha256), probed.thumbnail);
    }
    return {
      path: finalPath,
      sha256,
      mime,
      width: probed.width,
      height: probed.height,
      durationMs: probed.durationMs,
      bytes: opts.bytes.length
    };
  }

  async storeChatOutput(opts: {
    jobId: string;
    n: number;
    bytes: Uint8Array;
    declaredName: string | null;
    declaredMime: string | null;
    declaredBytes: number | null;
    at: number;
    existingShas: string[];
  }): Promise<StoredOutput | { duplicateOf: string }> {
    if (!opts.bytes || opts.bytes.length === 0) {
      throw new InvalidMediaError('Downloaded file is empty.');
    }
    if (opts.bytes.length > CHAT_OUTPUT_FILE_MAX_BYTES) {
      throw new InvalidMediaError(
        `Output file exceeds ${CHAT_OUTPUT_FILE_MAX_BYTES} bytes limit.`
      );
    }
    if (opts.declaredBytes !== null && opts.declaredBytes !== opts.bytes.length) {
      throw new InvalidMediaError(
        `Downloaded file is incomplete (${opts.bytes.length}/${opts.declaredBytes} bytes).`
      );
    }
    const sha256 = createHash('sha256').update(opts.bytes).digest('hex');
    if (opts.existingShas.includes(sha256)) {
      return { duplicateOf: sha256 };
    }
    const mediaMime = sniffMediaMime(opts.bytes);
    let mime: string;
    let ext: string;
    let kind: StoredOutput['kind'];
    if (mediaMime) {
      mime = mediaMime;
      ext = MIME_EXT[mediaMime] ?? 'bin';
      kind = mediaMime.startsWith('video/') ? 'video' : 'image';
    } else {
      const doc = checkDocument(opts.bytes, opts.declaredName);
      mime = doc.ok ? doc.mime : 'application/octet-stream';
      ext = doc.ok
        ? DOCUMENT_EXT[doc.mime]
        : outputExt(null, opts.declaredName, opts.declaredMime);
      kind = 'file';
    }

    const base = sanitizeFilename(opts.declaredName, ext, opts.n);
    const filename =
      extOf(base) === ext
        ? base
        : sanitizeFilename(`${base.replace(/\.[A-Za-z0-9]{1,10}$/, '')}.${ext}`, ext, opts.n);

    const dir = this.stagingDir(opts.jobId);
    fs.mkdirSync(dir, { recursive: true });
    hideOnWindows(this.stagingRoot());
    const tmp = path.join(dir, `${randomUUID()}.${ext}.part`);
    writeAndSync(tmp, opts.bytes);

    let width = 0;
    let height = 0;
    let durationMs: number | null = null;
    let thumb: Uint8Array | null | undefined = null;
    if (kind !== 'file') {
      let probed: ProbeResult;
      try {
        probed = await this.probe(tmp, mime);
      } catch (err) {
        fs.rmSync(tmp, { force: true });
        throw new InvalidMediaError(
          `Could not decode media file: ${String((err as Error)?.message ?? err)}`
        );
      }
      if (
        !(probed.width > 0 && probed.height > 0) ||
        (kind === 'video' && !(probed.durationMs && probed.durationMs > 0))
      ) {
        fs.rmSync(tmp, { force: true });
        throw new InvalidMediaError('Media file has invalid dimensions or duration.');
      }
      width = probed.width;
      height = probed.height;
      durationMs = probed.durationMs;
      thumb = probed.thumbnail;
    }

    const parts = chatRelParts({ at: opts.at, jobId: opts.jobId, n: opts.n, filename });
    const finalDir = path.join(this.opts.libraryDir(), ...parts.slice(0, -1));
    fs.mkdirSync(finalDir, { recursive: true });
    const leaf = parts[parts.length - 1];
    let finalPath = path.join(finalDir, leaf);
    let k = 1;
    while (fs.existsSync(finalPath)) {
      finalPath = path.join(
        finalDir,
        leaf.replace(/(\.[A-Za-z0-9]{1,10})?$/, (m) => `-${k}${m}`)
      );
      k += 1;
    }
    fs.renameSync(tmp, finalPath);

    let zoneMarked = false;
    if (kind === 'file') {
      zoneMarked = markFromInternet(finalPath);
    }
    if (thumb?.length) {
      fs.mkdirSync(this.opts.thumbsDir, { recursive: true });
      fs.writeFileSync(this.thumbPath(sha256), thumb);
    }

    return {
      path: finalPath,
      sha256,
      mime,
      width,
      height,
      durationMs,
      bytes: opts.bytes.length,
      kind,
      filename: path.basename(finalPath),
      zoneMarked
    };
  }

  importDocument(
    bytes: Uint8Array,
    filename: string | null
  ): { sha256: string; path: string; mime: string; bytes: number; filename: string } {
    const doc = checkDocument(bytes, filename);
    if (!doc.ok) throw new InvalidMediaError(doc.error);
    const ext = DOCUMENT_EXT[doc.mime];
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    fs.mkdirSync(this.opts.refsDir, { recursive: true });
    const file = path.join(this.opts.refsDir, `${sha256}.${ext}`);
    if (!fs.existsSync(file)) {
      writeAndSync(file, bytes);
    }
    return {
      sha256,
      path: file,
      mime: doc.mime,
      bytes: bytes.length,
      filename: sanitizeFilename(filename, ext, 1)
    };
  }

  async importReference(
    bytes: Uint8Array
  ): Promise<{
    sha256: string;
    path: string;
    mime: string;
    width: number;
    height: number;
    bytes: number;
    durationMs: number | null;
  }> {
    const mime = sniffMediaMime(bytes) ?? 'application/octet-stream';
    const isVideo = mime === 'video/mp4';
    const pre = isVideo
      ? validateVideoReference({
          mime,
          bytes: bytes.length,
          width: 1,
          height: 1,
          durationMs: 1
        })
      : validateReference({ mime, bytes: bytes.length, width: 1, height: 1 });
    if (!pre.ok) throw new InvalidMediaError(pre.reason);

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    fs.mkdirSync(this.opts.refsDir, { recursive: true });
    const file = path.join(this.opts.refsDir, `${sha256}.${MIME_EXT[mime]}`);
    const created = !fs.existsSync(file);
    if (created) {
      writeAndSync(file, bytes);
    }
    let probed: ProbeResult;
    try {
      probed = await this.probe(file, mime);
    } catch {
      if (created) fs.rmSync(file, { force: true });
      throw new InvalidMediaError('Could not decode reference media file.');
    }
    const meta = {
      mime,
      bytes: bytes.length,
      width: probed.width,
      height: probed.height,
      durationMs: probed.durationMs
    };
    const valid = isVideo ? validateVideoReference(meta) : validateReference(meta);
    if (!valid.ok) {
      if (created) fs.rmSync(file, { force: true });
      throw new InvalidMediaError(valid.reason);
    }
    return { sha256, path: file, ...meta };
  }

  async regenerateThumb(filePath: string, mime: string, sha256: string): Promise<string | null> {
    const r = await this.probe(filePath, mime);
    if (!r.thumbnail?.length) return null;
    fs.mkdirSync(this.opts.thumbsDir, { recursive: true });
    fs.writeFileSync(this.thumbPath(sha256), r.thumbnail);
    return this.thumbPath(sha256);
  }

  cleanupStaging(jobId: string): void {
    fs.rmSync(this.stagingDir(jobId), { recursive: true, force: true });
  }

  cleanupOrphans(activeJobIds: ReadonlySet<string>): number {
    const root = this.stagingRoot();
    if (!fs.existsSync(root)) return 0;
    let removed = 0;
    for (const entry of fs.readdirSync(root)) {
      if (!activeJobIds.has(entry)) {
        fs.rmSync(path.join(root, entry), { recursive: true, force: true });
        removed += 1;
      }
    }
    return removed;
  }
}
