import { INLINE_DOC_MAX_BYTES, isUploadPath } from './upload';
import { PFS_CODES, PFS_LIST_MAX, type PfsCode } from './profileFs';

// Zero-dependency strict runtime validators for every payload crossing from the gateway page into main.
// A message failing validation or exceeding size limits is treated as a protocol mismatch.

export const BRIDGE_CHUNK_MAX = 4 * 1024 * 1024;
const B64_CHUNK_MAX = Math.ceil(BRIDGE_CHUNK_MAX / 3) * 4;
const INLINE_B64_MAX = Math.ceil(INLINE_DOC_MAX_BYTES / 3) * 4 + 4;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export type SafeParseResult<T> = { success: true; data: T } | { success: false; error: string };

export interface BridgeSchema<T> {
  safeParse(v: unknown): SafeParseResult<T>;
  parse(v: unknown): T;
}

type CheckResult<T> = { ok: true; data: T } | { ok: false; error: string };
type Check<T> = (v: unknown, path: string) => CheckResult<T>;

const ok = <T>(data: T): CheckResult<T> => ({ ok: true, data });
const fail = (path: string, msg: string): CheckResult<never> => ({ ok: false, error: `${path}: ${msg}` });
const isPlainObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function makeSchema<T>(check: Check<T>): BridgeSchema<T> {
  return {
    safeParse(v: unknown): SafeParseResult<T> {
      const r = check(v, '$');
      return r.ok ? { success: true, data: r.data } : { success: false, error: r.error };
    },
    parse(v: unknown): T {
      const r = check(v, '$');
      if (!r.ok) throw new Error(`Invalid bridge payload: ${r.error}`);
      return r.data;
    },
  };
}

const cBool: Check<boolean> = (v, p) => (typeof v === 'boolean' ? ok(v) : fail(p, 'expected boolean'));

const cLit =
  <T extends string | number | boolean>(lit: T): Check<T> =>
  (v, p) =>
    v === lit ? ok(lit) : fail(p, `expected ${JSON.stringify(lit)}`);

const cEnum =
  <T extends string>(values: readonly T[]): Check<T> =>
  (v, p) =>
    typeof v === 'string' && (values as readonly string[]).includes(v)
      ? ok(v as T)
      : fail(p, `expected one of ${values.join('|')}`);

const cStr =
  (max: number, min = 0, re?: RegExp): Check<string> =>
  (v, p) => {
    if (typeof v !== 'string') return fail(p, 'expected string');
    if (v.length < min) return fail(p, `length < ${min}`);
    if (v.length > max) return fail(p, `length > ${max}`);
    if (re && !re.test(v)) return fail(p, 'invalid format');
    return ok(v);
  };

const cShortStr = (max: number): Check<string> => cStr(max);

const cNum =
  (opts: { int?: boolean; min?: number } = {}): Check<number> =>
  (v, p) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return fail(p, 'expected finite number');
    if (opts.int && !Number.isInteger(v)) return fail(p, 'expected integer');
    if (opts.min !== undefined && v < opts.min) return fail(p, `expected >= ${opts.min}`);
    return ok(v);
  };

const cInt = cNum({ int: true });
const cNonNeg = cNum({ min: 0 });
const cNonNegInt = cNum({ int: true, min: 0 });
const cPosInt = cNum({ int: true, min: 1 });
const cAnyNum = cNum();

const cNull =
  <T>(inner: Check<T>): Check<T | null> =>
  (v, p) =>
    v === null ? ok(null) : inner(v, p);

const cArr =
  <T>(inner: Check<T>, max: number, min = 0): Check<T[]> =>
  (v, p) => {
    if (!Array.isArray(v)) return fail(p, 'expected array');
    if (v.length < min) return fail(p, `array length < ${min}`);
    if (v.length > max) return fail(p, `array length > ${max}`);
    const out: T[] = [];
    for (let i = 0; i < v.length; i++) {
      const r = inner(v[i], `${p}[${i}]`);
      if (!r.ok) return r;
      out.push(r.data);
    }
    return ok(out);
  };

const cRefine =
  <T>(inner: Check<T>, pred: (v: T) => boolean, msg: string): Check<T> =>
  (v, p) => {
    const r = inner(v, p);
    if (!r.ok) return r;
    return pred(r.data) ? r : fail(p, msg);
  };

interface FieldSpec {
  check: Check<unknown>;
  optional?: boolean;
}

const opt = <T>(check: Check<T>): { check: Check<T>; optional: true } => ({ check, optional: true });

function cObj<T>(shape: Record<string, Check<unknown> | FieldSpec>): Check<T> {
  const entries = Object.entries(shape);
  return (v, p) => {
    if (!isPlainObj(v)) return fail(p, 'expected object');
    const out: Record<string, unknown> = {};
    for (const [k, spec] of entries) {
      const val = v[k];
      if (typeof spec === 'function') {
        const r = spec(val, `${p}.${k}`);
        if (!r.ok) return r;
        out[k] = r.data;
      } else {
        if (val === undefined && spec.optional) continue;
        const r = spec.check(val, `${p}.${k}`);
        if (!r.ok) return r;
        out[k] = r.data;
      }
    }
    return ok(out as T);
  };
}

interface ResetValue {
  code: number;
  reason: string;
}

interface GwErrorValue {
  code: string | null;
  message: string | null;
}

interface GwFileValue {
  path: string;
  mime: string | null;
  byteLen: number | null;
  name: string | null;
}

const cReset = cNull(cObj<ResetValue>({ code: cInt, reason: cShortStr(200) }));
const cGwError = cObj<GwErrorValue>({ code: cNull(cShortStr(100)), message: cNull(cShortStr(300)) });
const cGwFile = cObj<GwFileValue>({
  path: cShortStr(4_000),
  mime: cNull(cShortStr(200)),
  byteLen: cNull(cNonNeg),
  name: cNull(cShortStr(400)),
});

/** Diagnostic wake trace returned on connect. */
export interface WakeTraceResult {
  states: string[];
  ms: number;
  tries: number;
}
const cWakeTrace = cObj<WakeTraceResult>({
  states: cArr(cShortStr(30), 12),
  ms: cNonNeg,
  tries: cNonNegInt,
});
export const WakeTraceResult: BridgeSchema<WakeTraceResult> = makeSchema(cWakeTrace);

export type ConnectResult =
  | { ok: true; vmState: string | null; woke?: boolean; wake?: WakeTraceResult }
  | {
      ok: false;
      reason: 'connect_failed' | 'stream_lost' | 'protocol_mismatch' | 'fetch_failed';
      step: string | null;
      status: number | null;
      message: string;
      wake?: WakeTraceResult;
    };
const cConnectOk = cObj<Extract<ConnectResult, { ok: true }>>({
  ok: cLit(true),
  vmState: cNull(cShortStr(50)),
  woke: opt(cBool),
  wake: opt(cWakeTrace),
});
const cConnectFail = cObj<Extract<ConnectResult, { ok: false }>>({
  ok: cLit(false),
  reason: cEnum(['connect_failed', 'stream_lost', 'protocol_mismatch', 'fetch_failed'] as const),
  step: cNull(cShortStr(30)),
  status: cNull(cInt),
  message: cShortStr(300),
  wake: opt(cWakeTrace),
});
export const ConnectResult: BridgeSchema<ConnectResult> = makeSchema<ConnectResult>((v, p) => {
  if (!isPlainObj(v)) return fail(p, 'expected object');
  if (v.ok === true) return cConnectOk(v, p);
  if (v.ok === false) return cConnectFail(v, p);
  return fail(`${p}.ok`, 'expected boolean literal');
});

export interface StreamResult {
  stream: number;
}
export const StreamResult: BridgeSchema<StreamResult> = makeSchema(cObj<StreamResult>({ stream: cPosInt }));

export interface AckResult {
  done: boolean;
  status: number | null;
  ack: { sessionId: string | null; isThread: boolean | null; ok: boolean | null; error: GwErrorValue | null } | null;
  reset: ResetValue | null;
}
const cAckObj = cObj<NonNullable<AckResult['ack']>>({
  sessionId: cNull(cShortStr(100)),
  isThread: cNull(cBool),
  ok: cNull(cBool),
  error: cNull(cGwError),
});
export const AckResult: BridgeSchema<AckResult> = makeSchema(
  cObj<AckResult>({
    done: cBool,
    status: cNull(cInt),
    ack: cNull(cAckObj),
    reset: cReset,
  })
);

export interface PollResult {
  next: number;
  dropped: number;
  events: {
    sess: string | null;
    seq: number | null;
    kind: 'status' | 'files' | 'user' | 'done' | 'error' | 'other';
    status?: string;
    files?: GwFileValue[];
    error?: GwErrorValue;
    at: number;
  }[];
  open: boolean;
}
const cPollEvent = cObj<PollResult['events'][number]>({
  sess: cNull(cShortStr(100)),
  seq: cNull(cAnyNum),
  kind: cEnum(['status', 'files', 'user', 'done', 'error', 'other'] as const),
  status: opt(cShortStr(50)),
  files: opt(cArr(cGwFile, 200)),
  error: opt(cGwError),
  at: cAnyNum,
});
export const PollResult: BridgeSchema<PollResult> = makeSchema(
  cObj<PollResult>({
    next: cNonNegInt,
    dropped: cNonNegInt,
    events: cArr(cPollEvent, 2_000),
    open: cBool,
  })
);

interface HistoryTurn {
  user: { text: string; atMs: number | null };
  assistant: { text: string; ready: boolean; final: boolean; updatedAtMs: number | null } | null;
  status: string | null;
  files: GwFileValue[];
  choices?: { options: string[] }[];
}
export interface HistoryResult {
  status: number | null;
  history: { turns: HistoryTurn[]; userMsgs: number; unknownShape: boolean } | null;
  reset: ResetValue | null;
}
const cTurn = cObj<HistoryTurn>({
  user: cObj<HistoryTurn['user']>({ text: cShortStr(40_000), atMs: cNull(cAnyNum) }),
  assistant: cNull(
    cObj<NonNullable<HistoryTurn['assistant']>>({
      text: cShortStr(8 * 1024 * 1024),
      ready: cBool,
      final: cBool,
      updatedAtMs: cNull(cAnyNum),
    })
  ),
  status: cNull(cShortStr(50)),
  files: cArr(cGwFile, 500),
  choices: opt(cArr(cObj<{ options: string[] }>({ options: cArr(cShortStr(2000), 20, 1) }), 20)),
});
export const HistoryResult: BridgeSchema<HistoryResult> = makeSchema(
  cObj<HistoryResult>({
    status: cNull(cInt),
    history: cNull(
      cObj<NonNullable<HistoryResult['history']>>({
        turns: cArr(cTurn, 1_000),
        userMsgs: cNonNegInt,
        unknownShape: cBool,
      })
    ),
    reset: cReset,
  })
);

export interface SessionsResult {
  status: number | null;
  sessions: { id: string; status: string | null; updatedAtMs: number | null }[] | null;
  reset: ResetValue | null;
}
const cSessionItem = cObj<NonNullable<SessionsResult['sessions']>[number]>({
  id: cShortStr(100),
  status: cNull(cShortStr(50)),
  updatedAtMs: cNull(cAnyNum),
});
export const SessionsResult: BridgeSchema<SessionsResult> = makeSchema(
  cObj<SessionsResult>({
    status: cNull(cInt),
    sessions: cNull(cArr(cSessionItem, 200)),
    reset: cReset,
  })
);

export interface CancelResult {
  status: number | null;
  ok: boolean;
}
export const CancelResult: BridgeSchema<CancelResult> = makeSchema(cObj<CancelResult>({ status: cNull(cInt), ok: cBool }));

export interface FileStartResult {
  fid: string | null;
  status: number | null;
  contentType: string | null;
  length: number | null;
  reset: ResetValue | null;
}
export const FileStartResult: BridgeSchema<FileStartResult> = makeSchema(
  cObj<FileStartResult>({
    fid: cNull(cShortStr(40)),
    status: cNull(cInt),
    contentType: cNull(cShortStr(200)),
    length: cNull(cNonNegInt),
    reset: cReset,
  })
);

const cFileChunk = cStr(B64_CHUNK_MAX, 0, B64_RE);
export type FileChunkResult = string;
export const FileChunkResult: BridgeSchema<FileChunkResult> = makeSchema(cFileChunk);

export interface FileNextResult {
  b64: string;
  done: boolean;
  reset: ResetValue | null;
  timedOut: boolean;
}
export const FileNextResult: BridgeSchema<FileNextResult> = makeSchema(
  cObj<FileNextResult>({
    b64: cFileChunk,
    done: cBool,
    reset: cReset,
    timedOut: cBool,
  })
);

export interface ProbeResult {
  ok: boolean;
  status: number | null;
  step: string | null;
  message: string;
}
export const ProbeResult: BridgeSchema<ProbeResult> = makeSchema(
  cObj<ProbeResult>({
    ok: cBool,
    status: cNull(cInt),
    step: cNull(cShortStr(30)),
    message: cShortStr(300),
  })
);

export interface StateResult {
  installed: boolean;
  open: boolean;
  openedAt: number | null;
  closedCode: number | null;
  errors: number;
}
export const StateResult: BridgeSchema<StateResult> = makeSchema(
  cObj<StateResult>({
    installed: cBool,
    open: cBool,
    openedAt: cNull(cAnyNum),
    closedCode: cNull(cInt),
    errors: cNonNegInt,
  })
);

export type SendItem =
  | { type: 'text'; text: string }
  | { type: 'file'; mime_type: string; data_base64: string; filename: string }
  | { type: 'image'; mime_type: string; data_base64: string; filename: string }
  | { type: 'file_ref'; mime_type: string; path: string; filename: string };
const cSendText = cObj<Extract<SendItem, { type: 'text' }>>({
  type: cLit('text'),
  text: cStr(32_000, 1),
});
const cSendFile = cObj<Extract<SendItem, { type: 'file' }>>({
  type: cLit('file'),
  mime_type: cShortStr(100),
  data_base64: cShortStr(INLINE_B64_MAX),
  filename: cShortStr(120),
});
const cSendImage = cObj<Extract<SendItem, { type: 'image' }>>({
  type: cLit('image'),
  mime_type: cShortStr(100),
  data_base64: cShortStr(INLINE_B64_MAX),
  filename: cShortStr(120),
});
const cSendFileRef = cObj<Extract<SendItem, { type: 'file_ref' }>>({
  type: cLit('file_ref'),
  mime_type: cShortStr(100),
  path: cRefine((v, p) => (typeof v === 'string' ? ok(v) : fail(p, 'expected string')), isUploadPath, 'invalid upload path'),
  filename: cShortStr(120),
});
export const SendItem: BridgeSchema<SendItem> = makeSchema<SendItem>((v, p) => {
  if (!isPlainObj(v)) return fail(p, 'expected object');
  switch (v.type) {
    case 'text':
      return cSendText(v, p);
    case 'file':
      return cSendFile(v, p);
    case 'image':
      return cSendImage(v, p);
    case 'file_ref':
      return cSendFileRef(v, p);
    default:
      return fail(`${p}.type`, 'expected text|file|image|file_ref');
  }
});

export interface FsResult {
  status: number | null;
  ok: boolean;
  size: number | null;
  kind: string | null;
  error: string | null;
}
export const FsResult: BridgeSchema<FsResult> = makeSchema(
  cObj<FsResult>({
    status: cNull(cInt),
    ok: cBool,
    size: cNull(cNonNeg),
    kind: cNull(cShortStr(40)),
    error: cNull(cShortStr(200)),
  })
);

type PfsKindValue = 'file' | 'dir' | 'other';
interface PfsMetaValue {
  kind: PfsKindValue;
  size: number | null;
  mtime: number | null;
}
export interface PfsResult {
  ok: boolean;
  status: number | null;
  code: PfsCode;
  message: string | null;
  entries?: { name: string; kind: PfsKindValue; size: number | null; mtime: number | null }[];
  stat?: PfsMetaValue | null;
  created?: boolean;
}
const cPfsKind = cEnum(['file', 'dir', 'other'] as const);
const cPfsMeta = {
  kind: cPfsKind,
  size: cNull(cNonNegInt),
  mtime: cNull(cNonNeg),
};
const cPfsEntry = cObj<NonNullable<PfsResult['entries']>[number]>({
  name: cStr(512, 1),
  ...cPfsMeta,
});
export const PfsResult: BridgeSchema<PfsResult> = makeSchema(
  cObj<PfsResult>({
    ok: cBool,
    status: cNull(cInt),
    code: cEnum(PFS_CODES),
    message: cNull(cShortStr(200)),
    entries: opt(cArr(cPfsEntry, PFS_LIST_MAX)),
    stat: opt(cNull(cObj<PfsMetaValue>(cPfsMeta))),
    created: opt(cBool),
  })
);
