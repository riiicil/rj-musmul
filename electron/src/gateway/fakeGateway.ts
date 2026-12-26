// Scripted in-memory fake for one account's direct gateway channel.
// Simulates acks, completion events, history, files, workspace uploads, and profile files
// without touching the network or Electron APIs.

import { randomUUID } from 'node:crypto';
import { PfsResult, type AckResult, type PollResult, type SendItem } from './bridge';
import type { GwEvent, GwFile, GwHistory, GwSessionState, GwTurn } from './events';
import { FakeMuseFs } from './fakeMuseFs';
import { ChannelError, type HttpChannel } from './httpChannel';
import type { MuseChoice } from './museChoices';
import { profileRawPath, runProfileFs, type PfsOp, type PfsReply } from './profileFs';
import { uploadTarget, uploadToWorkspace, type FsOp, type FsReply } from './upload';

const PNG_1PX = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
);

function fakePng(seed: number): Uint8Array {
  const out = new Uint8Array(PNG_1PX.length + 4);
  out.set(PNG_1PX);
  new DataView(out.buffer).setUint32(PNG_1PX.length, seed >>> 0);
  return out;
}

function fakeMp4(seed = 0, durationMs?: number): Uint8Array {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(24, 0);
  b.write('ftyp', 4, 'ascii');
  b.write('isom', 8, 'ascii');
  b.writeUInt32BE(seed >>> 0, 32);
  if (durationMs !== undefined) {
    b.write('DURA', 40, 'ascii');
    b.writeUInt32BE(Math.max(1, Math.round(durationMs)), 44);
  }
  return Uint8Array.from(b);
}

export interface FakeReply {
  text?: string;
  choices?: MuseChoice[];
  files?: { name: string; mime: string; bytes: Uint8Array; declaredBytes?: number | null }[];
  status?: 'completed' | 'failed';
  /** Delay before files appear in history after the turn completes (no files event emitted). */
  filesLateMs?: number;
  /** Simulates a file-only widget reply with no assistant text or turn task status. */
  filesOnly?: boolean;
  /** Simulates an early streamed assistant message marked ready before turn completion. */
  early?: { text: string; fromMs?: number };
}

export type FakeGwStep =
  | { phase: 'connect'; error: ChannelError['reason']; status?: number }
  | { phase: 'send'; error: ChannelError['reason'] }
  /** Ack carries a Muse error payload (signals or provider refusal). */
  | { phase: 'ack'; ackError: { status: number; code?: string; message: string } }
  /** No ack arrives; delivered controls whether Muse recorded the message. */
  | { phase: 'ack'; noAck: true; delivered: boolean }
  | { phase: 'history'; error: ChannelError['reason'] }
  | { phase: 'sessions'; error: ChannelError['reason'] }
  | { phase: 'fetch'; error: ChannelError['reason'] }
  | { phase: 'poll'; drop: true }
  | { phase: 'probe'; error: ChannelError['reason'] }
  /** Next workspace /fs/write responds with this status (null simulates timeout). */
  | { phase: 'upload'; status: number | null };

export interface FakeGwConfig {
  ackDelayMs?: number;
  completeMs?: number;
  /** Emits task.status completed events when true/omitted; false leaves completion in history only. */
  emitCompleted?: boolean;
  reply?: (prompt: string, items: SendItem[], turnIndex: number, sessionId: string) => FakeReply;
  script?: FakeGwStep[];
  /** Recorded sends for duplicate-send assertions. */
  sent?: { sessionId: string; prompt: string; items: SendItem[] }[];
  connects?: number;
  /** Recorded workspace /fs/* calls in order. */
  fsCalls?: { op: FsOp; path: string }[];
  /** Simulates a server-side idle socket drop detected on the next call or checkOpen(). */
  serverDrop?: boolean;
  memory?: number;
  /** Conversation IDs passed to cancelTurn(), in order. */
  cancelled?: string[];
  /** Forces cancelTurn() to return false. */
  cancelRefused?: boolean;
  /** While true, no turn completes regardless of completeMs. */
  holdTurns?: boolean;
}

interface Turn {
  user: string;
  items: SendItem[];
  at: number;
  doneAt: number;
  reply: FakeReply;
  announced: boolean;
}

/** Default fake reply generator for image, video, extend, and plain text prompts. */
export function defaultFakeReply(prompt: string, _items?: unknown, turnIndex = 0): FakeReply {
  if (prompt.startsWith('Extend the exact video')) {
    return {
      text: 'Here is the cumulative video',
      files: [
        {
          name: `extended-${turnIndex}.mp4`,
          mime: 'video/mp4',
          bytes: fakeMp4(turnIndex, (turnIndex + 1) * 10_000)
        }
      ]
    };
  }
  if (/^(Generate an image|Edit the attached image)/.test(prompt)) {
    return {
      text: 'Here is your image',
      files: [{ name: 'image.png', mime: 'image/png', bytes: fakePng(prompt.length) }]
    };
  }
  if (/^(Generate a short video|Animate the attached image|Edit the attached video)/.test(prompt)) {
    return {
      text: 'Here is your video',
      files: [{ name: 'video.mp4', mime: 'video/mp4', bytes: fakeMp4(prompt.length) }]
    };
  }
  return { text: `Reply: ${prompt.slice(0, 200)}` };
}

export class FakeHttpChannel implements HttpChannel {
  static sessions = new Map<string, { account: string; turns: Turn[] }>();
  /** Per-account fake workspace storage keyed by `${account}|${path}`. */
  static workspace = new Map<string, Uint8Array>();
  /** Per-account fake Muse home folder for profile file operations. */
  static museFs = new Map<string, FakeMuseFs>();

  private uploadSeq = 0;
  private open = false;
  private nextStream = 1;
  private acks = new Map<number, { sessionId: string; readyAt: number; result: AckResult | null }>();
  private subscribed = new Set<string>();
  private queue: GwEvent[] = [];
  private dropped = false;

  closedCount = 0;
  lastCloseUnloaded: boolean | null = null;

  constructor(
    public accountId: string,
    public cfg: FakeGwConfig = {}
  ) {}

  static fsOf(accountId: string): FakeMuseFs {
    let fs = FakeHttpChannel.museFs.get(accountId);
    if (!fs) {
      fs = new FakeMuseFs();
      FakeHttpChannel.museFs.set(accountId, fs);
    }
    return fs;
  }

  static uploaded(accountId: string, path: string): Uint8Array | undefined {
    return FakeHttpChannel.workspace.get(`${accountId}|${path}`);
  }

  private take<P extends FakeGwStep['phase']>(
    phase: P
  ): Extract<FakeGwStep, { phase: P }> | undefined {
    const s = this.cfg.script;
    if (!s) return undefined;
    const i = s.findIndex((x) => x.phase === phase);
    return i < 0 ? undefined : (s.splice(i, 1)[0] as Extract<FakeGwStep, { phase: P }>);
  }

  isOpen(): boolean {
    return this.open;
  }

  private dead(): boolean {
    if (this.cfg.serverDrop) {
      this.cfg.serverDrop = false;
      this.dropped = true;
      this.subscribed.clear();
    }
    if (this.dropped) {
      this.open = false;
    }
    return this.dropped;
  }

  async checkOpen(): Promise<boolean> {
    this.dead();
    return this.open;
  }

  async connect(): Promise<void> {
    this.cfg.connects = (this.cfg.connects ?? 0) + 1;
    this.dropped = false;
    const step = this.take('connect');
    if (step) {
      this.open = false;
      throw new ChannelError(`fake connect ${step.error}`, step.error, step.status ?? null);
    }
    this.open = true;
  }

  private async fs(op: FsOp, body: Record<string, unknown>): Promise<FsReply> {
    const path = String(op === 'rename' ? body.source : body.path);
    (this.cfg.fsCalls ??= []).push({ op, path });
    const key = (p: unknown): string => `${this.accountId}|${String(p)}`;
    const ws = FakeHttpChannel.workspace;
    if (op === 'write') {
      const step = this.take('upload');
      if (step) {
        return {
          status: step.status,
          ok: false,
          size: null,
          kind: null,
          error: step.status === null ? 'timeout' : `HTTP ${step.status}`
        };
      }
      const piece = Buffer.from(String(body.data_base64 ?? ''), 'base64');
      const prev = body.append === true ? (ws.get(key(path)) ?? new Uint8Array(0)) : new Uint8Array(0);
      ws.set(key(path), new Uint8Array(Buffer.concat([prev, piece])));
      return { status: 200, ok: true, size: null, kind: null, error: null };
    }
    if (op === 'stat') {
      const f = ws.get(key(path));
      return f
        ? { status: 200, ok: true, size: f.length, kind: 'file', error: null }
        : { status: 404, ok: false, size: null, kind: null, error: 'not_found' };
    }
    if (op === 'rename') {
      const f = ws.get(key(body.source));
      if (!f) {
        return { status: 404, ok: false, size: null, kind: null, error: 'not_found' };
      }
      ws.delete(key(body.source));
      ws.set(key(body.destination), f);
      return { status: 200, ok: true, size: null, kind: null, error: null };
    }
    ws.delete(key(path));
    return { status: 200, ok: true, size: null, kind: null, error: null };
  }

  async uploadFile(data: Uint8Array, filename: string, signal: AbortSignal): Promise<string> {
    if (!this.open) throw new ChannelError('closed', 'stream_lost');
    const target = uploadTarget(
      filename,
      this.uploadSeq++,
      Math.random().toString(36).slice(2, 6),
      randomUUID()
    );
    return uploadToWorkspace(
      {
        fs: (op, body) => this.fs(op, body),
        toBase64: (b) => Buffer.from(b).toString('base64'),
        signal
      },
      data,
      target
    );
  }

  async profileFs(op: PfsOp, args: Record<string, unknown>): Promise<PfsReply> {
    if (this.dead() || !this.open) throw new ChannelError('closed', 'stream_lost');
    const reply = PfsResult.parse(
      await runProfileFs(FakeHttpChannel.fsOf(this.accountId).json, op, args)
    );
    if (reply.code === 'lost') this.dropped = true;
    return reply;
  }

  async profileRead(path: string, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
    if (this.dead() || !this.open) throw new ChannelError('closed', 'stream_lost');
    if (signal.aborted) throw new ChannelError('cancelled', 'fetch_failed');
    const raw = profileRawPath(path);
    if (!raw) throw new ChannelError('refused by page', 'fetch_failed');
    let r: { status: number | null; bytes: Uint8Array };
    try {
      r = FakeHttpChannel.fsOf(this.accountId).raw(raw);
    } catch {
      this.dropped = true;
      throw new ChannelError('closed', 'stream_lost');
    }
    if (r.status !== 200) {
      throw new ChannelError(`fake raw ${r.status ?? 'timeout'}`, 'fetch_failed', r.status);
    }
    if (r.bytes.length > maxBytes) throw new ChannelError('too large', 'fetch_failed');
    return r.bytes;
  }

  async send(sessionId: string, items: SendItem[]): Promise<number> {
    if (this.dead() || !this.open) throw new ChannelError('closed', 'stream_lost');
    const step = this.take('send');
    if (step) throw new ChannelError(`fake send ${step.error}`, step.error);
    const missingRef = items.some(
      (i) => i.type === 'file_ref' && !FakeHttpChannel.workspace.has(`${this.accountId}|${i.path}`)
    );
    if (missingRef) {
      const id = this.nextStream++;
      this.acks.set(id, {
        sessionId,
        readyAt: Date.now(),
        result: {
          done: true,
          status: 400,
          ack: {
            sessionId: null,
            isThread: null,
            ok: false,
            error: { code: 'file_not_found', message: 'attachment not found' }
          },
          reset: null
        }
      });
      return id;
    }

    const prompt = items
      .filter((i): i is Extract<SendItem, { type: 'text' }> => i.type === 'text')
      .map((i) => i.text)
      .join('\n');
    const ackStep = this.take('ack');
    const id = this.nextStream++;
    const now = Date.now();
    const deliver = !ackStep || !('noAck' in ackStep) || ackStep.delivered;
    const refused = ackStep && 'ackError' in ackStep ? ackStep.ackError : null;
    if (deliver && !refused) {
      (this.cfg.sent ??= []).push({ sessionId, prompt, items });
      let conv = FakeHttpChannel.sessions.get(sessionId);
      if (!conv) {
        conv = { account: this.accountId, turns: [] };
        FakeHttpChannel.sessions.set(sessionId, conv);
      }
      const reply = (this.cfg.reply ?? defaultFakeReply)(
        prompt,
        items,
        conv.turns.length,
        sessionId
      );
      conv.turns.push({
        user: prompt,
        items,
        at: now,
        doneAt: now + (this.cfg.completeMs ?? 20),
        reply,
        announced: false
      });
    }

    const result: AckResult | null =
      ackStep && 'noAck' in ackStep
        ? null
        : refused
          ? {
              done: true,
              status: refused.status,
              ack: {
                sessionId: null,
                isThread: null,
                ok: false,
                error: { code: refused.code ?? null, message: refused.message }
              },
              reset: null
            }
          : {
              done: true,
              status: 200,
              ack: { sessionId, isThread: true, ok: true, error: null },
              reset: null
            };
    this.acks.set(id, { sessionId, readyAt: now + (this.cfg.ackDelayMs ?? 5), result });
    return id;
  }

  async ack(stream: number): Promise<AckResult> {
    const a = this.acks.get(stream);
    if (!a) {
      return {
        done: true,
        status: null,
        ack: null,
        reset: { code: -4, reason: 'unknown stream' }
      };
    }
    if (!a.result || Date.now() < a.readyAt) {
      return { done: false, status: null, ack: null, reset: null };
    }
    this.acks.delete(stream);
    return a.result;
  }

  async subscribe(sessionId: string): Promise<void> {
    if (!this.open) throw new ChannelError('closed', 'stream_lost');
    this.subscribed.add(sessionId);
  }

  async cancelTurn(sessionId: string): Promise<boolean> {
    if (this.dead() || !this.open) return false;
    (this.cfg.cancelled ??= []).push(sessionId);
    return !this.cfg.cancelRefused;
  }

  async poll(): Promise<PollResult> {
    this.dead();
    const drop = this.take('poll');
    if (drop) {
      this.open = false;
      this.subscribed.clear();
      this.closedCount += 1;
    }
    const now = Date.now();
    if (this.open && this.cfg.emitCompleted !== false) {
      for (const sid of this.subscribed) {
        const conv = FakeHttpChannel.sessions.get(sid);
        for (const t of conv?.turns ?? []) {
          if (!t.announced && this.finished(t, now)) {
            t.announced = true;
            if (t.reply.filesOnly) continue;
            if (t.reply.files?.length && !t.reply.filesLateMs) {
              this.queue.push({
                sess: sid,
                seq: null,
                kind: 'files',
                files: t.reply.files.map((f, i) =>
                  this.fileRef(sid, conv!.turns.indexOf(t), i, f)
                ),
                at: now
              });
            }
            this.queue.push({
              sess: sid,
              seq: null,
              kind: 'status',
              status: t.reply.status ?? 'completed',
              at: now
            });
          }
        }
      }
    }
    const events = this.queue.splice(0);
    return { next: 0, dropped: 0, events, open: this.open };
  }

  private finished(t: Turn, now: number): boolean {
    return !this.cfg.holdTurns && now >= t.doneAt;
  }

  private fileRef(
    sid: string,
    turn: number,
    i: number,
    f: { name: string; mime: string; bytes: Uint8Array; declaredBytes?: number | null }
  ): GwFile {
    return {
      path: `/workspace/${sid.slice(0, 8)}/t${turn}/${i}-${f.name}`,
      mime: f.mime,
      byteLen: f.declaredBytes === undefined ? f.bytes.length : f.declaredBytes,
      name: f.name
    };
  }

  async history(sessionId: string): Promise<GwHistory> {
    const step = this.take('history');
    if (step) throw new ChannelError(`fake history ${step.error}`, step.error);
    if (this.dead() || !this.open) throw new ChannelError('closed', 'stream_lost');
    const conv = FakeHttpChannel.sessions.get(sessionId);
    if (!conv) return { turns: [], userMsgs: 0, unknownShape: false };
    const now = Date.now();
    const turns: GwTurn[] = conv.turns.map((t, idx) => {
      const done = this.finished(t, now);
      const early = Boolean(t.reply.early) && now >= t.at + (t.reply.early?.fromMs ?? 0);
      return {
        user: { text: museUserText(t.user, t.items), prompt: t.user, atMs: t.at },
        assistant:
          done && t.reply.text !== undefined && !t.reply.filesOnly
            ? { text: t.reply.text, ready: true, final: true, updatedAtMs: t.doneAt }
            : done
              ? null
              : early
                ? {
                    text: t.reply.early!.text,
                    ready: true,
                    final: false,
                    updatedAtMs: t.at + (t.reply.early?.fromMs ?? 0)
                  }
                : { text: '', ready: false, final: false, updatedAtMs: null },
        choices: done ? t.reply.choices ?? [] : [],
        status: done ? (t.reply.filesOnly ? null : (t.reply.status ?? 'completed')) : early ? null : 'running',
        files:
          done && now >= t.doneAt + (t.reply.filesLateMs ?? 0)
            ? (t.reply.files ?? []).map((f, i) => this.fileRef(sessionId, idx, i, f))
            : []
      };
    });
    return { turns, userMsgs: turns.length, unknownShape: false };
  }

  async sessionState(sessionId: string): Promise<GwSessionState | null> {
    const step = this.take('sessions');
    if (step) throw new ChannelError(`fake sessions ${step.error}`, step.error);
    if (this.dead() || !this.open) throw new ChannelError('closed', 'stream_lost');
    const conv = FakeHttpChannel.sessions.get(sessionId);
    const last = conv?.turns[conv.turns.length - 1];
    if (!last) return null;
    const done = this.finished(last, Date.now());
    return {
      status: done ? (last.reply.status ?? 'completed') : 'running',
      updatedAtMs: Math.floor((done ? last.doneAt : last.at) / 1000) * 1000
    };
  }

  async fetchFile(
    path: string,
    maxBytes: number
  ): Promise<{ data: Uint8Array; contentType: string | null }> {
    const step = this.take('fetch');
    if (step) throw new ChannelError(`fake fetch ${step.error}`, step.error);
    const m = /^\/workspace\/([0-9a-f-]{8})\/t(\d+)\/(\d+)-/.exec(path);
    if (!m) throw new ChannelError('not found', 'fetch_failed', 404);
    for (const [sid, conv] of FakeHttpChannel.sessions) {
      if (!sid.startsWith(m[1])) continue;
      const f = conv.turns[Number(m[2])]?.reply.files?.[Number(m[3])];
      if (!f) break;
      if (f.bytes.length > maxBytes) throw new ChannelError('too large', 'fetch_failed');
      return { data: f.bytes, contentType: f.mime };
    }
    throw new ChannelError('not found', 'fetch_failed', 404);
  }

  async probe(): Promise<{ ok: boolean; reason: ChannelError['reason'] | null; message: string }> {
    const step = this.take('probe');
    if (step) return { ok: false, reason: step.error, message: `fake probe ${step.error}` };
    this.open = true;
    return { ok: true, reason: null, message: '' };
  }

  close(opts: { unloadPage?: boolean } = {}): void {
    this.open = false;
    this.subscribed.clear();
    this.closedCount += 1;
    this.lastCloseUnloaded = Boolean(opts.unloadPage);
  }

  memoryBytes(): number | null {
    return this.cfg.memory ?? null;
  }
}

/** Muse's stored format for a user message with leading attachment marker lines. */
export function museUserText(prompt: string, items: SendItem[]): string {
  const marks = items.flatMap((i) => {
    if (i.type === 'image') {
      return [`[image:${i.mime_type} workspace/user/media_library/image/${i.filename}]`];
    }
    if (i.type === 'file') {
      return [`[file:${i.mime_type} workspace/user/files/${i.filename}]`];
    }
    if (i.type === 'file_ref') {
      return [`[file:${i.mime_type} ${i.path}]`];
    }
    return [];
  });
  return marks.length ? `${marks.join('\n')}\n${prompt}` : prompt;
}
