// Main-process file operations for one Muse account profile.
// Enforces dual-gate scope checks before calling HttpChannel, reads bytes
// exclusively through /fs/raw, writes in <= 256 KiB chunks with full restart
// on lost answers, and verifies every write with a read-back SHA-256 check.

import { ChannelError, type HttpChannel } from '../gateway/httpChannel';
import {
  KEEP_NAME,
  type PfsCode,
  type PfsEntry,
  type PfsOp,
  type PfsReply
} from '../gateway/profileFs';
import { sha256Hex } from './blobs';
import type { ApplyStep, FileRef, RemoteEntry, SkippedFile } from './employeeRules';
import {
  CONFIG_DIR,
  CONFIG_FILES,
  HOME_FILES,
  MEMORY_DIR,
  PROFILE_FILE_MAX,
  PROFILE_FILES_MAX,
  SKILLS_DIR,
  checkProfileOp,
  checkRelPath,
  writePieces
} from './profileScope';

export type MuseFilesCode =
  | 'refused'
  | 'not_found'
  | 'conflict'
  | 'mismatch'
  | 'limit'
  | 'channel'
  | 'muse'
  | 'cancelled';

export class MuseFilesError extends Error {
  constructor(
    message: string,
    readonly code: MuseFilesCode,
    readonly path: string | null = null,
    readonly status: number | null = null,
    readonly detail: string | null = null,
    readonly reason: ChannelError['reason'] | null = null
  ) {
    super(message);
    this.name = 'MuseFilesError';
  }
}

export interface MuseTree {
  files: RemoteEntry[];
  dirs: string[];
  keeps: string[];
  skipped: SkippedFile[];
}

export interface ApplyResult {
  written: number;
  deleted: number;
  leftKeeps: string[];
}

export interface MuseFilesOptions {
  retryDelaysMs?: readonly number[];
  parallel?: number;
  connect?: (signal: AbortSignal) => Promise<void>;
  wake?: boolean;
}

const HOME_SET: ReadonlySet<string> = new Set(HOME_FILES);
const CONFIG_NAMES: ReadonlySet<string> = new Set(
  CONFIG_FILES.map((p) => p.slice(CONFIG_DIR.length + 1))
);
const UNSURE: ReadonlySet<PfsCode> = new Set<PfsCode>(['timeout', 'gateway', 'lost']);
const TRANSIENT: ReadonlySet<string> = new Set(['stream_lost', 'connect_failed', 'fetch_failed']);
const DIRS_MAX = 2000;
const DEPTH_MAX = 32;

const sleep = (ms: number): Promise<void> =>
  new Promise<void>((res) => setTimeout(res, ms));

export class MuseFiles {
  private readonly delays: readonly number[];
  private readonly parallel: number;
  private readonly connect: ((signal: AbortSignal) => Promise<void>) | null;
  private readonly wake: boolean;
  private ready = false;

  constructor(
    private readonly channel: HttpChannel,
    opts: MuseFilesOptions = {}
  ) {
    this.delays = opts.retryDelaysMs ?? [1_000, 3_000];
    this.parallel = Math.max(1, Math.min(2, opts.parallel ?? 2));
    this.connect = opts.connect ?? null;
    this.wake = opts.wake ?? true;
  }

  private check(signal: AbortSignal): void {
    if (signal.aborted) {
      throw new MuseFilesError('Operation cancelled.', 'cancelled');
    }
  }

  private async open(signal: AbortSignal): Promise<void> {
    if (this.ready && this.channel.isOpen()) return;
    this.ready = false;
    if (!(await this.channel.checkOpen())) {
      if (!this.wake) {
        throw new MuseFilesError(
          'Account channel is not open.',
          'channel',
          null,
          null,
          null,
          'stream_lost'
        );
      }
      if (this.connect) await this.connect(signal);
      else await this.channel.connect(signal);
    }
    this.ready = true;
  }

  private channelFailure(e: unknown, filePath: string | null): MuseFilesError {
    if (e instanceof MuseFilesError) return e;
    if (e instanceof ChannelError) {
      return new MuseFilesError(
        e.message,
        e.status === 404 ? 'not_found' : 'channel',
        filePath,
        e.status,
        null,
        e.reason
      );
    }
    return new MuseFilesError(
      'Lost connection to Muse during file transfer.',
      'channel',
      filePath,
      null,
      String((e as Error)?.message ?? e).slice(0, 200)
    );
  }

  private async op(
    opName: PfsOp,
    args: Record<string, unknown>,
    signal: AbortSignal,
    filePath: string
  ): Promise<PfsReply> {
    for (let attempt = 0; ; attempt++) {
      this.check(signal);
      let reply: PfsReply;
      try {
        await this.open(signal);
        reply = await this.channel.profileFs(opName, args);
      } catch (e) {
        this.ready = false;
        if (!(e instanceof ChannelError) || !TRANSIENT.has(e.reason)) {
          throw this.channelFailure(e, filePath);
        }
        reply = { ok: false, status: null, code: 'lost', message: e.message };
      }
      if (reply.code === 'lost') this.ready = false;
      if (reply.ok || !UNSURE.has(reply.code) || attempt >= this.delays.length) {
        return reply;
      }
      await sleep(this.delays[attempt]);
    }
  }

  private fail(r: PfsReply, filePath: string): never {
    const status = r.status;
    switch (r.code) {
      case 'refused':
        throw new MuseFilesError(
          r.message ?? 'Operation is not permitted on this profile.',
          'refused',
          filePath
        );
      case 'not_found':
        throw new MuseFilesError('File not found on Muse.', 'not_found', filePath, status, r.message);
      case 'no_parent':
        throw new MuseFilesError('Parent directory is missing.', 'conflict', filePath, status, r.message);
      case 'not_file':
        throw new MuseFilesError('Target path is not a file.', 'conflict', filePath, status);
      case 'not_dir':
        throw new MuseFilesError('Target path is not a directory.', 'conflict', filePath, status);
      case 'too_many':
        throw new MuseFilesError('Directory contains too many entries.', 'limit', filePath, status);
      case 'timeout':
        throw new MuseFilesError('Muse did not respond in time.', 'muse', filePath, null);
      case 'gateway':
        throw new MuseFilesError(
          `Muse returned a server error (HTTP ${status}).`,
          'muse',
          filePath,
          status,
          r.message
        );
      case 'lost':
        throw new MuseFilesError(
          'Lost connection to Muse during file operation.',
          'channel',
          filePath,
          null,
          r.message,
          'stream_lost'
        );
      case 'denied':
        throw new MuseFilesError(
          `Muse denied the operation (HTTP ${status}).`,
          'muse',
          filePath,
          status,
          r.message
        );
      case 'bad_reply':
        throw new MuseFilesError('Muse returned an unexpected response.', 'muse', filePath, status);
      default:
        throw new MuseFilesError(
          `Muse returned an error (HTTP ${status}).`,
          'muse',
          filePath,
          status,
          r.message
        );
    }
  }

  private scoped(what: Parameters<typeof checkProfileOp>[0], filePath: string): string {
    const c = checkProfileOp(what, filePath);
    if (!c.ok) {
      throw new MuseFilesError(c.reason, 'refused', typeof filePath === 'string' ? filePath : null);
    }
    return c.path;
  }

  async list(dir: string, signal: AbortSignal): Promise<PfsEntry[] | null> {
    const p = this.scoped('list', dir);
    const r = await this.op('list', { path: p }, signal, p);
    if (r.ok) return r.entries ?? [];
    if (r.code === 'not_found') return null;
    return this.fail(r, p);
  }

  async tree(signal: AbortSignal): Promise<MuseTree> {
    const out: MuseTree = { files: [], dirs: [], keeps: [], skipped: [] };
    const addFile = (filePath: string, e: PfsEntry): void => {
      if (e.size === null) {
        throw new MuseFilesError('Muse returned an unexpected response.', 'muse', filePath);
      }
      out.files.push({ path: filePath, size: e.size, mtime: e.mtime });
      if (out.files.length > PROFILE_FILES_MAX * 2) {
        throw new MuseFilesError('Remote profile contains too many files.', 'limit', filePath);
      }
    };
    const walk = async (dir: string, depth: number): Promise<void> => {
      const entries = await this.list(dir, signal);
      if (!entries) return;
      for (const e of entries) {
        const filePath = `${dir}/${e.name}`;
        if (e.name === KEEP_NAME && e.kind === 'file') {
          out.keeps.push(dir);
          continue;
        }
        if (e.kind === 'other') continue;
        if (!checkRelPath(filePath).ok) {
          if (e.kind === 'file') {
            out.skipped.push({ path: filePath, size: e.size ?? 0, reason: 'bad_name' });
          }
          continue;
        }
        if (e.kind === 'file') {
          addFile(filePath, e);
        } else {
          out.dirs.push(filePath);
          if (out.dirs.length > DIRS_MAX || depth >= DEPTH_MAX) {
            throw new MuseFilesError('Remote profile contains too many folders.', 'limit', filePath);
          }
          await walk(filePath, depth + 1);
        }
      }
    };

    const home = await this.list('.', signal);
    if (!home) {
      throw new MuseFilesError('Muse returned an unexpected response.', 'muse', '.');
    }
    for (const e of home) {
      if (e.kind === 'file' && HOME_SET.has(e.name)) addFile(e.name, e);
    }
    const hasDir = (name: string): boolean => home.some((e) => e.name === name && e.kind === 'dir');
    if (hasDir(MEMORY_DIR)) {
      out.dirs.push(MEMORY_DIR);
      await walk(MEMORY_DIR, 1);
    }
    if (hasDir('workspace')) {
      out.dirs.push('workspace');
      // Only custom-skills under workspace is inspected; user workspace files stay untouched.
      if ((await this.list(SKILLS_DIR, signal)) !== null) {
        out.dirs.push(SKILLS_DIR);
        await walk(SKILLS_DIR, 2);
      }
    }
    if (hasDir(CONFIG_DIR)) {
      for (const e of (await this.list(CONFIG_DIR, signal)) ?? []) {
        if (e.kind === 'file' && CONFIG_NAMES.has(e.name)) {
          addFile(`${CONFIG_DIR}/${e.name}`, e);
        }
      }
    }
    return out;
  }

  async read(filePath: string, signal: AbortSignal): Promise<Uint8Array> {
    const p = this.scoped('read', filePath);
    for (let attempt = 0; ; attempt++) {
      this.check(signal);
      try {
        await this.open(signal);
        return await this.channel.profileRead(p, PROFILE_FILE_MAX, signal);
      } catch (e) {
        this.ready = false;
        this.check(signal);
        const transient = e instanceof ChannelError && TRANSIENT.has(e.reason) && e.status !== 404;
        if (!transient || attempt >= this.delays.length) {
          throw this.channelFailure(e, p);
        }
        await sleep(this.delays[attempt]);
      }
    }
  }

  async readEach(
    paths: readonly string[],
    signal: AbortSignal,
    sink: (filePath: string, bytes: Uint8Array) => void | Promise<void>
  ): Promise<void> {
    let next = 0;
    let failed: unknown = null;
    const worker = async (): Promise<void> => {
      while (failed === null && next < paths.length) {
        const filePath = paths[next++];
        try {
          await sink(filePath, await this.read(filePath, signal));
        } catch (e) {
          failed ??= e;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.parallel, paths.length) }, worker)
    );
    if (failed !== null) throw failed;
  }

  async write(
    filePath: string,
    bytes: Uint8Array,
    signal: AbortSignal,
    opts: { makeParent?: boolean } = {}
  ): Promise<void> {
    const p = this.scoped('write', filePath);
    if (bytes.length > PROFILE_FILE_MAX) {
      throw new MuseFilesError('File exceeds maximum profile file size.', 'limit', p);
    }
    const want = sha256Hex(bytes);
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let last: PfsReply | null = null;

    for (let attempt = 0; attempt <= this.delays.length; attempt++) {
      if (attempt > 0) await sleep(this.delays[attempt - 1]);
      last = null;
      for (const piece of writePieces(bytes.length)) {
        this.check(signal);
        let r: PfsReply;
        try {
          await this.open(signal);
          r = await this.channel.profileFs('write', {
            path: p,
            b64: buf.subarray(piece.offset, piece.offset + piece.length).toString('base64'),
            append: piece.append,
            makeParent: opts.makeParent === true && !piece.append
          });
        } catch (e) {
          this.ready = false;
          if (!(e instanceof ChannelError) || !TRANSIENT.has(e.reason)) {
            throw this.channelFailure(e, p);
          }
          r = { ok: false, status: null, code: 'lost', message: e.message };
        }
        if (r.ok) continue;
        if (r.code === 'lost') this.ready = false;
        if (!UNSURE.has(r.code)) this.fail(r, p);
        last = r;
        break;
      }

      let back: Uint8Array | null = null;
      try {
        back = await this.read(p, signal);
      } catch (e) {
        if (!(e instanceof MuseFilesError) || e.code === 'cancelled' || e.code === 'refused') {
          throw e;
        }
        if (last === null && attempt >= this.delays.length) throw e;
      }
      if (back && back.length === bytes.length && sha256Hex(back) === want) {
        return;
      }
    }

    if (last) this.fail(last, p);
    throw new MuseFilesError('Read-back verification did not match written bytes.', 'mismatch', p);
  }

  async remove(filePath: string, signal: AbortSignal): Promise<boolean> {
    const p = this.scoped('delete', filePath);
    const r = await this.op('delete', { path: p }, signal, p);
    if (r.ok) return true;
    if (r.code === 'not_found') return false;
    return this.fail(r, p);
  }

  async mkdir(dir: string, signal: AbortSignal): Promise<boolean> {
    const p = this.scoped('mkdir', dir);
    const r = await this.op('mkdir', { path: p }, signal, p);
    return r.ok ? r.created === true : this.fail(r, p);
  }

  async unkeep(dir: string, signal: AbortSignal): Promise<boolean> {
    const p = this.scoped('mkdir', dir);
    const r = await this.op('unkeep', { path: p }, signal, p);
    if (r.ok) return true;
    if (r.code === 'not_file') return false;
    return this.fail(r, p);
  }

  async sweep(keeps: readonly string[], signal: AbortSignal): Promise<string[]> {
    const left: string[] = [];
    for (const dir of keeps) {
      this.check(signal);
      try {
        if (!(await this.unkeep(dir, signal))) left.push(dir);
      } catch (e) {
        if (e instanceof MuseFilesError && e.code === 'cancelled') throw e;
        left.push(dir);
      }
    }
    return left;
  }

  async apply(
    steps: readonly ApplyStep[],
    bytesOf: (file: FileRef) => Uint8Array | Promise<Uint8Array>,
    signal: AbortSignal,
    onStep?: (done: number, total: number, step: ApplyStep) => void,
    out: ApplyResult = { written: 0, deleted: 0, leftKeeps: [] }
  ): Promise<ApplyResult> {
    for (let i = 0; i < steps.length; i++) {
      this.check(signal);
      const step = steps[i];
      onStep?.(i, steps.length, step);
      switch (step.kind) {
        case 'delete':
          if (await this.remove(step.path, signal)) out.deleted += 1;
          break;
        case 'mkdir':
          await this.mkdir(step.dir, signal);
          break;
        case 'write': {
          const bytes = await bytesOf(step.file);
          if (bytes.length !== step.file.size || sha256Hex(bytes) !== step.file.sha256) {
            throw new MuseFilesError(
              'Local employee file blob is corrupted.',
              'mismatch',
              step.file.path
            );
          }
          await this.write(step.file.path, bytes, signal, { makeParent: step.makeParent });
          out.written += 1;
          break;
        }
        case 'unkeep':
          try {
            if (!(await this.unkeep(step.dir, signal))) out.leftKeeps.push(step.dir);
          } catch (e) {
            if (e instanceof MuseFilesError && e.code === 'cancelled') throw e;
            out.leftKeeps.push(step.dir);
          }
          break;
      }
    }
    if (steps.length > 0) {
      onStep?.(steps.length, steps.length, steps[steps.length - 1]);
    }
    return out;
  }
}
