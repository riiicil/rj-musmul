// Large attachment uploads on the direct channel.
// Muse closes the connection when a single request exceeds ~4 MiB on the wire, so larger files are written in
// 512 KiB chunks to a hidden `.upload-<uuid>.part` file via POST /fs/write, verified with /fs/stat, renamed via
// /fs/rename, and referenced with a `file_ref` chat item. Pure TypeScript, zero Electron or page imports.

/** Raw bytes per /fs/write request (~700 KB base64 on the wire). */
export const UPLOAD_CHUNK_BYTES = 512 * 1024;
/** Largest document sent inline in `/chat/stream`; larger files use workspace upload. */
export const INLINE_DOC_MAX_BYTES = 2 * 1024 * 1024;
/** Workspace folder Muse uses for uploaded attachments (relative path required). */
export const UPLOAD_DIR = 'workspace/user/files/';
/** Per-request timeout for one /fs/* reply. */
export const FS_REQUEST_TIMEOUT_MS = 120_000;

export type FsOp = 'write' | 'stat' | 'rename' | 'delete';

/** Normalised /fs/* reply returned by the page and validated by bridge schemas in main. */
export interface FsReply {
  status: number | null;
  ok: boolean;
  size: number | null;
  kind: string | null;
  error: string | null;
}

/** Allows only plain filenames directly inside `UPLOAD_DIR` (no traversal, no leading slash). */
export function isUploadPath(p: unknown): p is string {
  if (typeof p !== 'string' || !p.startsWith(UPLOAD_DIR) || p.length > 300) return false;
  const leaf = p.slice(UPLOAD_DIR.length);
  return /^[A-Za-z0-9._-]{1,200}$/.test(leaf) && leaf !== '.' && leaf !== '..' && !leaf.includes('..');
}

/** Validates `/fs/*` request bodies forwarded by the page: every path must satisfy `isUploadPath`. */
export function fsBodyAllowed(op: unknown, body: unknown): op is FsOp {
  if (op !== 'write' && op !== 'stat' && op !== 'rename' && op !== 'delete') return false;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  if (op === 'rename') return isUploadPath(b.source) && isUploadPath(b.destination);
  return isUploadPath(b.path);
}

/** Builds safe final and temporary `.part` paths under `UPLOAD_DIR`. */
export function uploadTarget(filename: string, seq: number, rand4: string, uuid: string): { final: string; part: string } {
  const dot = filename.lastIndexOf('.');
  const stemRaw = dot > 0 ? filename.slice(0, dot) : filename;
  const extRaw = dot > 0 ? filename.slice(dot) : '';
  const stem = (stemRaw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_').slice(0, 120) || 'file').replace(/^\.+/, '_');
  const ext = extRaw.replace(/[^a-zA-Z0-9.]/g, '_').replace(/\.{2,}/g, '.').slice(0, 16);
  const tag = rand4.replace(/[^a-z0-9]/gi, '').slice(0, 8) || '0000';
  return {
    final: `${UPLOAD_DIR}${stem}_${seq}_${tag}${ext}`,
    part: `${UPLOAD_DIR}.upload-${uuid.replace(/[^a-f0-9-]/gi, '')}.part`,
  };
}

export interface UploadDeps {
  fs(op: FsOp, body: Record<string, unknown>): Promise<FsReply>;
  toBase64(bytes: Uint8Array): string;
  signal?: AbortSignal;
  onProgress?(sentBytes: number, totalBytes: number): void;
}

export class UploadError extends Error {
  constructor(
    message: string,
    readonly step: FsOp | 'size',
    readonly status: number | null
  ) {
    super(message);
  }
}

function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new UploadError('Upload aborted.', 'write', null);
}

/**
 * Uploads `data` to `target.part` in chunks, verifies size via `/fs/stat`, renames to `target.final`, and returns
 * the final path. On any failure, deletes the temporary part file (best effort) and throws `UploadError`.
 */
export async function uploadToWorkspace(deps: UploadDeps, data: Uint8Array, target: { final: string; part: string }): Promise<string> {
  if (!isUploadPath(target.final) || !isUploadPath(target.part)) {
    throw new UploadError('Invalid upload path.', 'write', null);
  }
  const total = data.length;
  const pieces = Math.max(1, Math.ceil(total / UPLOAD_CHUNK_BYTES));
  try {
    for (let i = 0; i < pieces; i++) {
      aborted(deps.signal);
      const piece = data.subarray(i * UPLOAD_CHUNK_BYTES, Math.min(total, (i + 1) * UPLOAD_CHUNK_BYTES));
      const r = await deps.fs('write', {
        path: target.part,
        data_base64: deps.toBase64(piece),
        overwrite: i === 0,
        append: i !== 0,
        create_parent: i === 0,
      });
      if (!r.ok) {
        throw new UploadError(`Muse rejected chunk ${i + 1}/${pieces}${r.error ? `: ${r.error}` : ''}`, 'write', r.status);
      }
      deps.onProgress?.(Math.min(total, (i + 1) * UPLOAD_CHUNK_BYTES), total);
    }
    aborted(deps.signal);
    const st = await deps.fs('stat', { path: target.part });
    if (!st.ok || st.kind !== 'file' || st.size !== total) {
      throw new UploadError(`Uploaded file size mismatch (${st.size ?? '?'}/${total} bytes)`, 'size', st.status);
    }
    const rn = await deps.fs('rename', { source: target.part, destination: target.final, create_parent: true, overwrite: true });
    if (!rn.ok) {
      throw new UploadError(`Muse failed to rename uploaded file${rn.error ? `: ${rn.error}` : ''}`, 'rename', rn.status);
    }
    return target.final;
  } catch (e) {
    await deps.fs('delete', { path: target.part, recursive: false }).catch(() => undefined);
    throw e instanceof UploadError ? e : new UploadError(String((e as Error)?.message ?? e).slice(0, 200), 'write', null);
  }
}

/** Page side: normalises a raw `/fs/*` JSON reply into `FsReply` without echoing file contents. */
export function normaliseFsReply(status: number | null, data: unknown): FsReply {
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const res = d.result && typeof d.result === 'object' ? (d.result as Record<string, unknown>) : {};
  const err = d.error && typeof d.error === 'object' ? (d.error as Record<string, unknown>) : null;
  const ok = status === 200 && d.ok === true;
  return {
    status,
    ok,
    size: typeof res.size === 'number' ? res.size : null,
    kind: typeof res.kind === 'string' ? res.kind.slice(0, 40) : null,
    error: err
      ? `${String(err.code ?? '')} ${String(err.message ?? '')}`.trim().slice(0, 200) || null
      : ok
        ? null
        : status === null
          ? 'timeout'
          : `HTTP ${status}`,
  };
}
