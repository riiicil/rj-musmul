import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');
const { openDatabase } = require('../../electron/dist/storage/db.js');
const { FakeHttpChannel } = require('../../electron/dist/gateway/fakeGateway.js');
const { AccountLeaseCoordinator } = require('../../electron/dist/workforce/lease.js');
const { BlobStore } = require('../../electron/dist/workforce/blobs.js');
const { EmployeeStore } = require('../../electron/dist/workforce/employeeStore.js');
const { EmployeeService } = require('../../electron/dist/workforce/employeeService.js');
const { WorkforceCommandError } = require('../../electron/dist/workforce/employeeRules.js');
const { MuseFiles } = require('../../electron/dist/workforce/museFiles.js');
const { TaskService } = require('../../electron/dist/workforce/taskService.js');
const {
  CHAT_OUTPUT_FILE_MAX_BYTES,
  CHAT_OUTPUT_TURN_MAX_BYTES,
  HTTP_MEDIA_GRACE_MS,
  HTTP_VIDEO_MEDIA_GRACE_MS,
  IMAGE_INLINE_MAX_BYTES,
  PRIORITY_BUMPED,
  StudioCommandError,
  classifyMuseReply,
  fitImage,
  fittedName,
  isInProgressMediaAck,
  isRetryableError,
  limitOutputs,
  looksLikeSegment,
  museSandboxLocator,
  nextMuseChainStep,
  parseBatchText,
  sniffMediaMime,
  stripHatchWidgetTokens,
  validateMuseExtend
} = require('../../electron/dist/workforce/studioRules.js');
const { classifyGatewaySignal } = require('../../electron/dist/gateway/httpProtocol.js');
const { StudioMediaStore, thumbResizeDims } = require('../../electron/dist/workforce/studioMedia.js');
const { StudioStore } = require('../../electron/dist/workforce/studioStore.js');
const {
  StudioCoordinator,
  isPathInsideDir,
  rerootLibraryAssetPath,
  rerootRefPath
} = require('../../electron/dist/workforce/studioCoordinator.js');

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function makePng(seed = 0, padBytes = 0) {
  const out = Buffer.alloc(PNG_1PX.length + 4 + padBytes);
  PNG_1PX.copy(out);
  out.writeUInt32BE(seed >>> 0, PNG_1PX.length);
  return new Uint8Array(out);
}

function makeMp4(seed = 0, durationMs = 10_000, padBytes = 0) {
  const len = Math.max(64, 64 + padBytes);
  const b = Buffer.alloc(len);
  b.writeUInt32BE(24, 0);
  b.write('ftyp', 4, 'ascii');
  b.write('isom', 8, 'ascii');
  b.writeUInt32BE(seed >>> 0, 32);
  b.write('DURA', 40, 'ascii');
  b.writeUInt32BE(Math.max(1, Math.round(durationMs)), 44);
  return new Uint8Array(b);
}

function makeWebp(seed = 0, width = 64, height = 64) {
  const b = Buffer.alloc(34);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(26, 4);
  b.write('WEBP', 8, 'ascii');
  b.write('VP8X', 12, 'ascii');
  b.writeUInt32LE(10, 16);
  const w = Math.max(0, width - 1);
  const h = Math.max(0, height - 1);
  b[24] = w & 0xff;
  b[25] = (w >> 8) & 0xff;
  b[26] = (w >> 16) & 0xff;
  b[27] = h & 0xff;
  b[28] = (h >> 8) & 0xff;
  b[29] = (h >> 16) & 0xff;
  b.writeUInt32BE(seed >>> 0, 30);
  return new Uint8Array(b);
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fastTimings(overrides = {}) {
  return {
    ackTimeoutMs: 500,
    reconnectDelaysMs: [5, 10],
    fetchRetryDelaysMs: [5, 10, 15],
    reconcileReads: 2,
    reconcileSpanMs: 20,
    reconcileGiveUpMs: 200,
    stableGapMs: 15,
    mediaGraceMs: 60,
    videoMediaGraceMs: 60,
    idleCloseMs: 500,
    pollMs: 5,
    historyFallbackMs: 15,
    preSendBudgetMs: 1_000,
    timeoutMs: { chat: 3_000, image: 3_000, video: 3_000 },
    submitGap: () => 0,
    ...overrides
  };
}

function makeHarness({
  accounts = [{ id: 'acc-1', alias: 'Account A', state: 'ready', quotaBlocked: false, lastActiveAt: 0, maxConcurrent: 10 }],
  channelConfigs = {},
  staffOf = undefined,
  shrinkImage = undefined,
  trashItem = undefined,
  openPath = undefined,
  showItemInFolder = undefined,
  probe = undefined,
  now = () => Date.now(),
  timings = {}
} = {}) {
  FakeHttpChannel.sessions.clear();
  FakeHttpChannel.workspace.clear();
  FakeHttpChannel.museFs.clear();

  const dir = makeTempDir('rjmm-studio-');
  const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
  const studioStore = new StudioStore(dbRes.db);
  const media = new StudioMediaStore({
    libraryDir: () => path.join(dir, 'library'),
    thumbsDir: path.join(dir, 'thumbs'),
    refsDir: path.join(dir, 'refs'),
    probe
  });
  const leases = new AccountLeaseCoordinator();
  const channels = new Map();
  const events = [];
  const notices = [];
  const trashedPaths = [];
  const openedPaths = [];
  const shownPaths = [];
  const accountList = accounts.map((a) => ({ ...a }));

  const channelFor = (id) => {
    let ch = channels.get(id);
    if (!ch) {
      ch = new FakeHttpChannel(id, channelConfigs[id] ?? { ackDelayMs: 5, completeMs: 15 });
      channels.set(id, ch);
    }
    return ch;
  };

  let taskService = null;
  const coord = new StudioCoordinator({
    store: studioStore,
    media,
    leases,
    channelFor,
    dropChannel: (id) => {
      channels.get(id)?.close({ unloadPage: true });
      channels.delete(id);
    },
    accounts: () => accountList,
    account: (id) => accountList.find((a) => a.id === id) ?? null,
    staffOf,
    shrinkImage,
    trashItem:
      trashItem ??
      (async (p) => {
        trashedPaths.push(p);
        fs.rmSync(p, { force: true });
      }),
    showItemInFolder: showItemInFolder ?? ((p) => shownPaths.push(p)),
    openPath:
      openPath ??
      (async (p) => {
        openedPaths.push(p);
        return '';
      }),
    emit: (type, payload) => events.push({ type, payload }),
    notify: (n) => notices.push(n),
    jobChanged: (job) => {
      taskService?.onJob(job);
    },
    log: () => undefined,
    now,
    timers: false,
    timings: fastTimings(timings)
  });

  const makeWorkforce = () => {
    const blobs = new BlobStore(path.join(dir, 'employees'));
    const empStore = new EmployeeStore(dbRes.db);
    const employees = new EmployeeService(empStore, blobs, {
      now,
      accounts: () => accountList,
      account: (id) => accountList.find((a) => a.id === id) ?? null,
      files: (id, opts) => new MuseFiles(channelFor(id), { wake: opts?.wake }),
      channelOpen: (id) => channelFor(id).isOpen(),
      hold: (id) => {
        const h = leases.holdForSwap(id, { label: 'swap' });
        return h ? { release: () => h.release(), signal: h.signal } : null;
      },
      emit: (type, payload) => events.push({ type: `wf:${type}`, payload }),
      log: () => undefined
    });
    taskService = new TaskService(empStore, employees, {
      now,
      account: (id) => accountList.find((a) => a.id === id) ?? null,
      job: (jobId) => coord.getTaskJobRecord(jobId),
      assets: (jobId) => coord.getAssetsForJob(jobId),
      createChatJob: (input) => {
        try {
          return coord.createChatJob({
            prompt: input.prompt,
            accountPref: input.accountId,
            conversationId: input.conversationId,
            clientRequestId: input.clientRequestId,
            origin: 'workforce',
            bind: true
          });
        } catch (err) {
          if (err instanceof StudioCommandError) {
            throw new WorkforceCommandError(err.message, err.code);
          }
          throw err;
        }
      },
      cancelJob: (jobId, opts) => coord.cancelJob(jobId, opts),
      deleteJob: (jobId) => coord.deleteJob(jobId, { allowWorkforce: true }),
      emit: (type, payload) => events.push({ type: `task:${type}`, payload }),
      log: () => undefined
    });
    return { empStore, employees, taskService };
  };

  const cleanup = async () => {
    taskService?.stop();
    await coord.stop();
    dbRes.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    dir,
    db: dbRes.db,
    studioStore,
    media,
    leases,
    channels,
    channelFor,
    accountList,
    events,
    notices,
    trashedPaths,
    openedPaths,
    shownPaths,
    coord,
    makeWorkforce,
    cleanup
  };
}

async function waitFor(predicate, timeoutMs = 4_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('pure rules: fitImage, sniffMediaMime, parseBatchText, and extend helpers', () => {
  // Opaque image shrinks via JPEG quality then scale down.
  const opaqueCalls = [];
  const opaque = fitImage(
    {
      width: 2000,
      height: 1000,
      hasAlpha: false,
      encode(format, scale, quality) {
        opaqueCalls.push({ format, scale, quality });
        if (format === 'jpeg' && scale <= 0.7 && quality <= 85) {
          return new Uint8Array(100);
        }
        return new Uint8Array(IMAGE_INLINE_MAX_BYTES + 10);
      }
    },
    IMAGE_INLINE_MAX_BYTES
  );
  assert.ok(opaque);
  assert.equal(opaque.mime, 'image/jpeg');
  assert.ok(opaque.scale <= 0.7);
  assert.ok(opaqueCalls.every((c) => c.format === 'jpeg'));
  assert.equal(fittedName('photo.png', 'image/jpeg'), 'photo.jpg');
  assert.equal(fittedName('photo.jpeg', 'image/jpeg'), 'photo.jpeg');

  // Alpha image preserves PNG.
  const alphaCalls = [];
  const alpha = fitImage(
    {
      width: 1000,
      height: 1000,
      hasAlpha: true,
      encode(format, scale) {
        alphaCalls.push({ format, scale });
        return new Uint8Array(scale <= 0.55 ? 500 : IMAGE_INLINE_MAX_BYTES + 1);
      }
    },
    IMAGE_INLINE_MAX_BYTES
  );
  assert.ok(alpha);
  assert.equal(alpha.mime, 'image/png');
  assert.ok(alphaCalls.every((c) => c.format === 'png'));

  // Unshrinkable image returns null.
  assert.equal(
    fitImage(
      {
        width: 100,
        height: 100,
        hasAlpha: false,
        encode: () => new Uint8Array(IMAGE_INLINE_MAX_BYTES + 500)
      },
      IMAGE_INLINE_MAX_BYTES
    ),
    null
  );

  // sniffMediaMime rejects HTML disguised as mp4 and accepts real magic bytes.
  assert.equal(sniffMediaMime(Buffer.from('<html>not video</html>')), null);
  assert.equal(sniffMediaMime(makePng(1)), 'image/png');
  assert.equal(sniffMediaMime(makeMp4(1, 5000)), 'video/mp4');

  // parseBatchText parses .txt and .csv.
  const txtRes = parseBatchText('# comment\nFirst prompt\n\nSecond prompt\n', {
    defaults: { kind: 'image', mode: 'text', repeat: 2 },
    fileExists: () => false
  });
  assert.equal(txtRes.validCount, 2);
  assert.equal(txtRes.errorCount, 0);
  assert.equal(txtRes.totalJobs, 4);

  const csvRes = parseBatchText(
    'prompt,kind,mode,reference,repeat\n"Scene 1",video,text,,1\n"Bad ref",image,reference,missing.png,1\n',
    {
      defaults: { kind: 'image', mode: 'text', repeat: 1 },
      fileExists: () => false
    },
    'batch.csv'
  );
  assert.equal(csvRes.validCount, 1);
  assert.equal(csvRes.errorCount, 1);
  assert.equal(csvRes.totalJobs, 1);

  // Extend rules.
  assert.equal(museSandboxLocator('/workspace/abc/t0/0-video.mp4'), 'sandbox://workspace/abc/t0/0-video.mp4');
  assert.equal(museSandboxLocator('/workspace/../secret.mp4'), null);
  assert.equal(museSandboxLocator('/workspace/out/image.png'), null);
  assert.equal(validateMuseExtend({ mode: 'auto', plan: { type: 'steps', value: 2 } }, 6, 10_000), null);
  assert.ok(validateMuseExtend({ mode: 'directive', directive: '   ', plan: { type: 'steps', value: 1 } }, 6, 10_000));
  assert.ok(validateMuseExtend({ mode: 'auto', plan: { type: 'target', value: 15 } }, 6, 15_000));
  assert.equal(looksLikeSegment(10_000, 8_000), true);
  assert.equal(looksLikeSegment(10_000, 10_000), false);
  assert.equal(
    nextMuseChainStep({ plan: { type: 'steps', value: 2 }, maxSteps: 6, stepsDone: 1, sourceMs: 10_000, outputMs: 20_000 }).action,
    'continue'
  );
  assert.equal(
    nextMuseChainStep({ plan: { type: 'steps', value: 2 }, maxSteps: 6, stepsDone: 2, sourceMs: 10_000, outputMs: 20_000 }).action,
    'complete'
  );
  assert.equal(
    nextMuseChainStep({ plan: { type: 'steps', value: 2 }, maxSteps: 6, stepsDone: 1, sourceMs: 10_000, outputMs: 10_200 }).action,
    'stop'
  );
});

test('queue scheduling, repeat, idempotency, priority, load balance, and swap lease exclusivity', async () => {
  const h = makeHarness({
    accounts: [
      { id: 'acc-1', alias: 'A', state: 'ready', quotaBlocked: false, lastActiveAt: 10, maxConcurrent: 1 },
      { id: 'acc-2', alias: 'B', state: 'ready', quotaBlocked: false, lastActiveAt: 20, maxConcurrent: 1 }
    ]
  });
  try {
    // Repeat + idempotency replay.
    const first = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'Neon alley in rain',
      repeat: 2,
      clientRequestId: 'idem-1'
    });
    assert.equal(first.length, 2);
    const replayed = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'Neon alley in rain',
      repeat: 2,
      clientRequestId: 'idem-1'
    });
    assert.deepEqual(replayed, first);

    const bumped = h.coord.prioritizeJob(first[1]);
    assert.equal(bumped.priority, PRIORITY_BUMPED);

    await waitFor(
      () => first.every((id) => h.coord.getJobDetail(id).job.state === 'completed'),
      4_000,
      'both repeated image jobs completed'
    );
    const usedAccounts = new Set(first.map((id) => h.coord.getJobDetail(id).job.accountId));
    assert.equal(usedAccounts.size, 2, 'should balance across acc-1 and acc-2');

    // Exclusive swap lease blocks scheduling on acc-1 until released.
    const swapLease = h.leases.holdForSwap('acc-1', { label: 'swap' });
    assert.ok(swapLease);
    const [heldJobId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'Portrait under swap lease',
      accountPref: 'acc-1'
    });
    h.coord.schedule();
    assert.equal(h.coord.getJobDetail(heldJobId).job.state, 'queued');

    swapLease.release();
    await waitFor(
      () => h.coord.getJobDetail(heldJobId).job.state === 'completed',
      4_000,
      'job resumes after swap lease release'
    );
  } finally {
    await h.cleanup();
  }
});

test('inline image fit <= 2 MiB, chunked uploadFile, no-ack reconcile, CONTENT_REFUSED, and fetch retry', async () => {
  let shrinkCalls = 0;
  const h = makeHarness({
    shrinkImage: (bytes, maxBytes) => {
      shrinkCalls += 1;
      assert.ok(bytes.length > maxBytes);
      return { bytes: makePng(99, 128), mime: 'image/jpeg', scale: 0.55 };
    },
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        sent: [],
        fsCalls: [],
        script: [
          { phase: 'ack', noAck: true, delivered: true },
          { phase: 'fetch', error: 'fetch_failed' }
        ],
        reply: (prompt, _items, turnIdx) => {
          if (prompt.includes('forbidden')) {
            return { text: 'This violates our content policy and cannot be created.', files: [] };
          }
          return {
            text: 'Here is your image',
            files: [{ name: `out-${turnIdx}.png`, mime: 'image/png', bytes: makePng(turnIdx + 10) }]
          };
        }
      }
    }
  });
  try {
    // >2 MiB image ref triggers shrinkImage to <= 2 MiB.
    const bigPng = makePng(7, IMAGE_INLINE_MAX_BYTES + 16_384);
    const imgRef = await h.coord.addReferenceBytes(bigPng, 'huge.png');
    const [imgJobId] = h.coord.createJobs({
      kind: 'image',
      mode: 'reference',
      prompt: 'Restyle with warm rim lighting',
      referenceIds: [imgRef.id]
    });
    await waitFor(
      () => h.coord.getJobDetail(imgJobId).job.state === 'completed',
      4_000,
      'big image ref job completes via reconcile + fetch retry'
    );
    assert.equal(shrinkCalls, 1);
    const cfg = h.channelFor('acc-1').cfg;
    assert.equal(cfg.sent.length, 1, 'no-ack reconcile must not send twice');
    const sentImg = cfg.sent[0].items.find((i) => i.type === 'image');
    assert.ok(sentImg);
    assert.equal(sentImg.mime_type, 'image/jpeg');
    assert.equal(sentImg.filename, 'huge.jpg');
    assert.ok(h.coord.getJobDetail(imgJobId).job.downloadAttempts >= 2);

    // >2 MiB video ref triggers chunked workspace upload (file_ref).
    const bigMp4 = makeMp4(5, 10_000, IMAGE_INLINE_MAX_BYTES + 64_000);
    const vidRef = await h.coord.addReferenceBytes(bigMp4, 'clip.mp4');
    cfg.reply = () => ({
      text: 'Edited video',
      files: [{ name: 'edited.mp4', mime: 'video/mp4', bytes: makeMp4(6, 10_000) }]
    });
    const [vidJobId] = h.coord.createJobs({
      kind: 'video',
      mode: 'reference',
      prompt: 'Add film grain',
      referenceIds: [vidRef.id]
    });
    await waitFor(
      () => h.coord.getJobDetail(vidJobId).job.state === 'completed',
      4_000,
      'big video ref uploaded via file_ref'
    );
    assert.ok(cfg.fsCalls.some((c) => c.op === 'write'));
    assert.ok(cfg.fsCalls.some((c) => c.op === 'stat'));
    assert.ok(cfg.fsCalls.some((c) => c.op === 'rename'));
    const vidSent = cfg.sent[1].items.find((i) => i.type === 'file_ref');
    assert.ok(vidSent && vidSent.path.startsWith('workspace/user/files/'));

    // CONTENT_REFUSED fails cleanly and refuses direct retry.
    cfg.reply = () => ({
      text: 'This violates our content policy and cannot be created.',
      files: []
    });
    const [refusedId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'forbidden test prompt'
    });
    await waitFor(
      () => h.coord.getJobDetail(refusedId).job.state === 'failed',
      4_000,
      'content refusal job fails'
    );
    assert.equal(h.coord.getJobDetail(refusedId).job.errorClass, 'CONTENT_REFUSED');
    assert.throws(() => h.coord.retryJob(refusedId), StudioCommandError);
  } finally {
    await h.cleanup();
  }
});

test('batches: draft, start, pause, resume, retryBatchFailed, cancelBatchRemaining, batchFromAssets, and CSV export', async () => {
  const h = makeHarness({
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: (prompt) => {
          if (prompt.includes('refused')) {
            return { text: 'Against our content policy guideline.', files: [] };
          }
          return {
            text: 'Done',
            files: [{ name: 'b.png', mime: 'image/png', bytes: makePng(prompt.length) }]
          };
        }
      }
    }
  });
  try {
    const parsed = h.coord.parseBatch('First scene\nrefused scene\n', {
      kind: 'image',
      mode: 'text',
      repeat: 1
    });
    const draft = h.coord.saveBatchDraft({
      name: 'Launch Pack',
      settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: parsed.rows
    });
    assert.equal(draft.state, 'draft');

    await h.coord.startBatch(draft.id);
    const paused = h.coord.pauseBatch(draft.id);
    assert.equal(paused.state, 'paused');

    h.coord.resumeBatch(draft.id);
    await waitFor(() => {
      const b = h.coord.listBatches().find((x) => x.id === draft.id);
      return b && b.counts.completed === 1 && b.counts.failed === 1;
    }, 4_000, 'batch completes 1 and fails 1');

    // CONTENT_REFUSED is not retryable.
    assert.throws(() => h.coord.retryBatchFailed(draft.id), StudioCommandError);

    // Seed a transient failed job directly and confirm retryBatchFailed picks it up.
    const transient = h.studioStore.insertJob({
      batchId: draft.id,
      kind: 'image',
      mode: 'text',
      prompt: 'Transient retry row',
      referenceIds: [],
      accountPref: 'auto',
      state: 'failed',
      priority: 0,
      clientRequestId: null,
      now: Date.now()
    });
    h.studioStore.updateJob(transient.id, { errorClass: 'PROVIDER_ERROR' }, Date.now());
    const retried = h.coord.retryBatchFailed(draft.id);
    assert.equal(retried.state, 'running');
    await waitFor(
      () => h.coord.getJobDetail(transient.id).job.state === 'completed',
      4_000,
      'transient batch job retries and completes'
    );

    const imgAssets = h.coord.queryAssets({ kind: 'image' }).items;
    assert.ok(imgAssets.length >= 2);
    const videoDraft = h.coord.batchFromAssets([imgAssets[0].id]);
    assert.equal(videoDraft.rows[0].kind, 'video');
    assert.equal(videoDraft.rows[0].mode, 'reference');
    await h.coord.startBatch(videoDraft.id);
    const cancelled = h.coord.cancelBatchRemaining(videoDraft.id);
    assert.equal(cancelled.state, 'cancelled');

    const { csv } = h.coord.exportBatchCsv(draft.id);
    assert.ok(csv.includes('prompt,kind,mode,state,account,error,files'));
    assert.ok(csv.includes('First scene'));
  } finally {
    await h.cleanup();
  }
});

test('video extend chains: 2-step cumulative extend, segment-only stop, cancelChain, and continueChain', async () => {
  let stepCounter = 0;
  const h = makeHarness({
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: (prompt) => {
          stepCounter += 1;
          if (prompt.startsWith('Extend the exact video')) {
            if (prompt.includes('SHORT_SEGMENT')) {
              return {
                text: 'Segment only',
                files: [{ name: `seg-${stepCounter}.mp4`, mime: 'video/mp4', bytes: makeMp4(stepCounter, 4_000) }]
              };
            }
            const dur = 10_000 + stepCounter * 10_000;
            return {
              text: 'Extended cumulative video',
              files: [{ name: `ext-${stepCounter}.mp4`, mime: 'video/mp4', bytes: makeMp4(stepCounter, dur) }]
            };
          }
          return {
            text: 'Root video',
            files: [{ name: 'root.mp4', mime: 'video/mp4', bytes: makeMp4(1, 10_000) }]
          };
        }
      }
    }
  });
  try {
    const [rootJobId] = h.coord.createJobs({
      kind: 'video',
      mode: 'text',
      prompt: 'Ocean waves at dusk'
    });
    await waitFor(
      () => h.coord.getJobDetail(rootJobId).job.state === 'completed',
      4_000,
      'root video completed'
    );
    const rootAsset = h.coord.getJobDetail(rootJobId).assets[0];
    assert.equal(rootAsset.hasMuseSource, true);
    assert.equal(h.coord.getExtendEligibility(rootAsset.id)?.ok, true);

    // 2-step cumulative extend chain.
    const started = h.coord.startExtend({
      assetId: rootAsset.id,
      mode: 'auto',
      plan: { type: 'steps', value: 2 },
      clientRequestId: 'chain-2step'
    });
    assert.equal(started.replayed, false);
    assert.deepEqual(
      h.coord.startExtend({
        assetId: rootAsset.id,
        mode: 'auto',
        plan: { type: 'steps', value: 2 },
        clientRequestId: 'chain-2step'
      }).replayed,
      true
    );

    await waitFor(
      () => h.coord.getChainDetail(started.chain.id).chain.status === 'completed',
      5_000,
      '2-step chain completes'
    );
    const detail = h.coord.getChainDetail(started.chain.id);
    assert.equal(detail.chain.stepsDone, 2);
    assert.equal(detail.steps.length, 2);
    assert.ok(detail.chain.lastDurationMs > 20_000);

    // Segment-only shorter output stops as needs_review.
    const segChain = h.coord.startExtend({
      assetId: detail.chain.lastAssetId,
      mode: 'directive',
      directive: 'SHORT_SEGMENT',
      plan: { type: 'steps', value: 2 }
    });
    await waitFor(
      () => h.coord.getChainDetail(segChain.chain.id).chain.status === 'needs_review',
      4_000,
      'segment-only output pauses chain for review'
    );

    // Cancel + continue chain from root video 2.
    stepCounter = 0;
    const [root2JobId] = h.coord.createJobs({
      kind: 'video',
      mode: 'text',
      prompt: 'City skyline timelapse'
    });
    await waitFor(
      () => h.coord.getJobDetail(root2JobId).job.state === 'completed',
      4_000,
      'second root video completed'
    );
    const root2 = h.coord.getJobDetail(root2JobId).assets[0];
    const chain2 = h.coord.startExtend({
      assetId: root2.id,
      mode: 'auto',
      plan: { type: 'steps', value: 2 }
    });
    const cancelled = h.coord.cancelChain(chain2.chain.id);
    assert.equal(cancelled.status, 'cancelled');

    const continued = h.coord.continueChain(chain2.chain.id);
    assert.equal(continued.status, 'running');
    await waitFor(
      () => h.coord.getChainDetail(chain2.chain.id).chain.status === 'completed',
      5_000,
      'continued chain completes'
    );
  } finally {
    await h.cleanup();
  }
});

test('local library: dedup, favorite, rescan missing/restored, OS Trash blocks extend, and RISKY_EXT blocked', async () => {
  const h = makeHarness();
  try {
    const [vidJobId] = h.coord.createJobs({
      kind: 'video',
      mode: 'text',
      prompt: 'Forest canopy drone shot'
    });
    await waitFor(
      () => h.coord.getJobDetail(vidJobId).job.state === 'completed',
      4_000,
      'video created in library'
    );
    const asset = h.coord.getJobDetail(vidJobId).assets[0];
    assert.ok(fs.existsSync(asset.path));

    // SHA-256 dedup.
    const dup = await h.media.store({
      jobId: 'dup-job',
      n: 1,
      bytes: new Uint8Array(fs.readFileSync(asset.path)),
      expectedKind: 'video',
      batchName: null,
      at: Date.now(),
      existingShas: [asset.sha256]
    });
    assert.equal(dup.duplicateOf, asset.sha256);

    // Favorite & query.
    h.coord.favoriteAsset(asset.id, true);
    assert.equal(h.coord.queryAssets({ favoriteOnly: true }).total, 1);

    // Rescan detects missing then restored.
    const backupBytes = fs.readFileSync(asset.path);
    fs.rmSync(asset.path);
    const scan1 = await h.coord.rescanLibrary();
    assert.equal(scan1.missing, 1);
    assert.equal(h.coord.getAsset(asset.id).missing, true);
    fs.writeFileSync(asset.path, backupBytes);
    const scan2 = await h.coord.rescanLibrary();
    assert.equal(scan2.restored, 1);
    assert.equal(h.coord.getAsset(asset.id).missing, false);

    // openAssetFile allows mp4 and rejects risky executable extension.
    assert.equal(await h.coord.openAssetFile(asset.id), true);
    assert.equal(h.openedPaths.length, 1);
    const riskyPath = path.join(h.dir, 'payload.exe');
    fs.writeFileSync(riskyPath, 'MZ');
    const riskyAsset = h.studioStore.insertAsset({
      jobId: vidJobId,
      batchId: null,
      path: riskyPath,
      sha256: 'deadbeef',
      kind: 'file',
      mime: 'application/octet-stream',
      filename: 'payload.exe',
      width: 0,
      height: 0,
      durationMs: null,
      bytes: 2,
      accountAlias: 'A',
      prompt: 'test',
      createdAt: Date.now()
    });
    await assert.rejects(() => h.coord.openAssetFile(riskyAsset.id), StudioCommandError);

    // OS Trash moves file, sets trashedAt, and blocks video extend.
    const trashed = await h.coord.trashAssets([asset.id]);
    assert.deepEqual(trashed, { trashed: 1, failed: 0 });
    assert.equal(h.trashedPaths.length, 1);
    assert.ok(h.coord.getAsset(asset.id).trashedAt);
    assert.equal(h.coord.getExtendEligibility(asset.id)?.ok, false);
  } finally {
    await h.cleanup();
  }
});

test('end-to-end TaskService + StudioCoordinator: V-0001 assign, reply continuation, and cancel stopRemote', async () => {
  const h = makeHarness({
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        cancelled: [],
        reply: (prompt) => {
          if (prompt.includes('HOLD_TURN')) {
            return { text: 'Working...' };
          }
          return {
            text: `Answered: ${prompt}`,
            files: [
              {
                name: 'notes.md',
                mime: 'text/markdown',
                bytes: Buffer.from(`# Notes\n${prompt}\n`, 'utf8')
              }
            ]
          };
        }
      }
    }
  });
  try {
    const { employees, taskService } = h.makeWorkforce();
    FakeHttpChannel.fsOf('acc-1').seed('IDENTITY.md', 'Aria');
    const emp = await employees.createFromAccount({ name: 'Aria', accountId: 'acc-1' });
    const t1 = taskService.assign({ employee: emp.id, prompt: 'Draft release summary' });
    assert.equal(t1.code, 'V-0001');

    await waitFor(() => taskService.get(t1.code).state === 'done', 4_000, 'V-0001 done');
    const detail1 = taskService.detail(t1.code);
    assert.ok(detail1.turns[0].answer?.text.includes('Draft release summary'));
    assert.equal(detail1.turns[0].files.length, 1);
    assert.ok(detail1.task.conversationId);

    // Follow-up reply continues in the same conversation handle.
    taskService.reply(t1.code, 'Make it shorter');
    await waitFor(
      () => taskService.get(t1.code).state === 'done' && taskService.get(t1.code).turnCount === 2,
      4_000,
      'V-0001 turn 2 done'
    );
    const detail2 = taskService.detail(t1.code);
    assert.equal(detail2.task.conversationId, detail1.task.conversationId);
    assert.ok(detail2.turns[1].answer?.text.includes('Make it shorter'));

    // Cancel running task calls cancelTurn(sessionId) remotely.
    const cfg = h.channelFor('acc-1').cfg;
    cfg.holdTurns = true;
    const t2 = taskService.assign({ employee: emp.id, prompt: 'HOLD_TURN long job' });
    await waitFor(() => {
      const task = taskService.get(t2.code);
      return task.state === 'running' && task.jobId && h.coord.getJobDetail(task.jobId).job.state === 'generating';
    }, 4_000, 't2 generating');
    taskService.cancel(t2.code);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(taskService.get(t2.code).state, 'cancelled');
    assert.equal(cfg.cancelled.length, 1);
  } finally {
    await h.cleanup();
  }
});

test('staffed Auto media rotation: busy stays queued, idle runs image and video only', async () => {
  let busy = true;
  const h = makeHarness({
    staffOf: () => ({ busy, mediaWhenStaffed: true }),
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: (prompt, _items, turnIdx) => ({
          text: 'Generated',
          files: prompt.includes('Quiet courtyard at dawn')
            ? [{ name: `out-${turnIdx}.png`, mime: 'image/png', bytes: makePng(turnIdx + 1) }]
            : [{ name: `out-${turnIdx}.mp4`, mime: 'video/mp4', bytes: makeMp4(turnIdx + 1, 5_000) }]
        })
      }
    }
  });
  try {
    const [imgJobId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'Quiet courtyard at dawn',
      accountPref: 'auto'
    });
    const [vidJobId] = h.coord.createJobs({
      kind: 'video',
      mode: 'text',
      prompt: 'Slow pan over courtyard',
      accountPref: 'auto'
    });
    const chatJobId = h.coord.createChatJob({
      prompt: 'Quick staffed chat check',
      accountPref: 'auto'
    });

    h.coord.schedule();
    assert.equal(h.coord.getJobDetail(imgJobId).job.state, 'queued');
    assert.equal(h.coord.getJobDetail(vidJobId).job.state, 'queued');
    assert.equal(h.coord.getJobDetail(chatJobId).job.state, 'queued');

    busy = false;
    h.coord.schedule();

    await waitFor(
      () =>
        h.coord.getJobDetail(imgJobId).job.state === 'completed' &&
        h.coord.getJobDetail(vidJobId).job.state === 'completed',
      4_000,
      'Auto image and video jobs completed on idle staffed account'
    );
    assert.equal(h.coord.getJobDetail(imgJobId).job.accountId, 'acc-1');
    assert.equal(h.coord.getJobDetail(vidJobId).job.accountId, 'acc-1');
    assert.equal(h.coord.getJobDetail(chatJobId).job.state, 'queued');
  } finally {
    await h.cleanup();
  }
});

test('classifyMuseReply safety/region refusals, webp thumb fallback, and unknown no-media reply persistence', async () => {
  const safetyReply = "That image request was blocked by the safety check, so I couldn't generate it.";
  const regionReply =
    "video generation still isn't available for this account in its country/region, and retrying won't fix it. [[hatch_widget:widget-c68348ebef0b]]";
  const expectedRegionClean =
    "video generation still isn't available for this account in its country/region, and retrying won't fix it.";
  const unknownReply = 'I need a bit more detail about the lighting and framing before creating that.';

  assert.equal(classifyMuseReply(safetyReply), 'refused');
  assert.equal(classifyMuseReply(regionReply), 'region_unavailable');
  assert.equal(classifyMuseReply(unknownReply), 'unknown');
  assert.equal(isRetryableError('CONTENT_REFUSED'), false);
  assert.equal(isRetryableError('REGION_UNAVAILABLE'), false);
  assert.equal(stripHatchWidgetTokens(regionReply), expectedRegionClean);

  const h = makeHarness({
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: (prompt) => {
          if (prompt.includes('SAFETY_BLOCK')) {
            return { text: safetyReply, files: [] };
          }
          if (prompt.includes('REGION_BLOCK')) {
            return { text: regionReply, files: [] };
          }
          if (prompt.includes('UNKNOWN_NO_MEDIA')) {
            return { text: unknownReply, files: [] };
          }
          return {
            text: 'Generated WebP image',
            files: [{ name: 'scene.webp', mime: 'image/webp', bytes: makeWebp(42) }]
          };
        }
      }
    }
  });
  try {
    // Safety refusal fails as non-retryable CONTENT_REFUSED.
    const [safetyJobId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'SAFETY_BLOCK test'
    });
    await waitFor(
      () => h.coord.getJobDetail(safetyJobId).job.state === 'failed',
      4_000,
      'safety refusal job fails'
    );
    const safetyJob = h.coord.getJobDetail(safetyJobId).job;
    assert.equal(safetyJob.errorClass, 'CONTENT_REFUSED');
    assert.equal(safetyJob.resultText, safetyReply);
    assert.throws(() => h.coord.retryJob(safetyJobId), StudioCommandError);

    // Region unavailability fails as non-retryable REGION_UNAVAILABLE with clean text and guidance.
    const [regionJobId] = h.coord.createJobs({
      kind: 'video',
      mode: 'text',
      prompt: 'REGION_BLOCK test'
    });
    await waitFor(
      () => h.coord.getJobDetail(regionJobId).job.state === 'failed',
      4_000,
      'region refusal job fails'
    );
    const regionJob = h.coord.getJobDetail(regionJobId).job;
    assert.equal(regionJob.errorClass, 'REGION_UNAVAILABLE');
    assert.equal(regionJob.resultText, expectedRegionClean);
    assert.equal(regionJob.errorMessage.includes('[[hatch_widget:'), false);
    assert.match(regionJob.errorMessage, /Try another account or generate an image\./);
    assert.throws(() => h.coord.retryJob(regionJobId), StudioCommandError);

    // Unknown no-media text reply includes snippet in errorMessage and stores resultText.
    const [unknownJobId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'UNKNOWN_NO_MEDIA test'
    });
    await waitFor(
      () => h.coord.getJobDetail(unknownJobId).job.state === 'needs_review',
      4_000,
      'unknown no-media job enters needs_review'
    );
    const unknownJob = h.coord.getJobDetail(unknownJobId).job;
    assert.equal(unknownJob.errorClass, 'UNKNOWN');
    assert.equal(unknownJob.resultText, unknownReply);
    assert.equal(unknownJob.errorMessage, `Muse returned no media: "${unknownReply}"`);

    // WebP image asset without a JPEG thumbnail falls back to a.path in getAssetThumbPath.
    const [webpJobId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'WEBP_IMAGE test'
    });
    await waitFor(
      () => h.coord.getJobDetail(webpJobId).job.state === 'completed',
      4_000,
      'webp image job completes'
    );
    const webpAsset = h.coord.getJobDetail(webpJobId).assets[0];
    assert.equal(webpAsset.kind, 'image');
    assert.equal(webpAsset.mime, 'image/webp');
    assert.equal(fs.existsSync(h.media.thumbPath(webpAsset.sha256)), false);
    const thumbPath = await h.coord.getAssetThumbPath(webpAsset.id);
    assert.equal(thumbPath, webpAsset.path);
  } finally {
    await h.cleanup();
  }
});

test('deleteJob removes settled jobs and attempts while preserving library assets and rejecting active jobs', async () => {
  const h = makeHarness({
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: (prompt) => {
          if (prompt.includes('REFUSE_ME')) {
            return { text: 'This violates our content policy and cannot be created.', files: [] };
          }
          if (prompt.includes('REVIEW_ME')) {
            return { text: 'Could you clarify the framing?', files: [] };
          }
          return {
            text: 'Generated image',
            files: [{ name: 'keep-me.png', mime: 'image/png', bytes: makePng(31) }]
          };
        }
      }
    }
  });
  try {
    // Completed job with asset on disk.
    const [completedId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'Completed scene to delete from queue'
    });
    await waitFor(
      () => h.coord.getJobDetail(completedId).job.state === 'completed',
      4_000,
      'completed job finishes'
    );
    const asset = h.coord.getJobDetail(completedId).assets[0];
    assert.ok(asset && fs.existsSync(asset.path));
    assert.ok(h.studioStore.attemptsForJob(completedId).length > 0);

    // Failed job.
    const [failedId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'REFUSE_ME prompt'
    });
    await waitFor(
      () => h.coord.getJobDetail(failedId).job.state === 'failed',
      4_000,
      'failed job settles'
    );

    // Cancelled job.
    const cancelledRow = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      mode: 'text',
      prompt: 'Cancelled prompt',
      referenceIds: [],
      accountPref: 'auto',
      state: 'cancelled',
      priority: 0,
      clientRequestId: null,
      now: Date.now()
    });

    // Needs review job (not settled -> must reject delete).
    const [reviewId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'REVIEW_ME prompt'
    });
    await waitFor(
      () => h.coord.getJobDetail(reviewId).job.state === 'needs_review',
      4_000,
      'review job enters needs_review'
    );

    // Active queued job (account held by swap lease so it stays queued).
    const swapLease = h.leases.holdForSwap('acc-1', { label: 'hold-queued' });
    const [queuedId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'Active queued prompt'
    });
    assert.equal(h.coord.getJobDetail(queuedId).job.state, 'queued');

    // Active generating job (holdTurns keeps it generating).
    swapLease.release();
    const cfg = h.channelFor('acc-1').cfg;
    cfg.holdTurns = true;
    const [generatingId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'Active generating prompt'
    });
    await waitFor(
      () => h.coord.getJobDetail(generatingId).job.state === 'generating',
      4_000,
      'generating job reaches generating state'
    );

    // Seed another queued job while acc-1 is busy at maxConcurrent or insert directly.
    const queuedDirect = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      mode: 'text',
      prompt: 'Direct queued job',
      referenceIds: [],
      accountPref: 'auto',
      state: 'queued',
      priority: 0,
      clientRequestId: null,
      now: Date.now()
    });

    // Reject active states.
    assert.throws(() => h.coord.deleteJob(queuedDirect.id), StudioCommandError);
    assert.throws(() => h.coord.deleteJob(generatingId), StudioCommandError);
    assert.throws(() => h.coord.deleteJob(reviewId), StudioCommandError);

    // Missing job returns { deleted: false }.
    assert.deepEqual(h.coord.deleteJob('jb_does_not_exist'), { deleted: false });

    // Delete completed, failed, and cancelled jobs.
    assert.deepEqual(h.coord.deleteJob(completedId), { deleted: true });
    assert.deepEqual(h.coord.deleteJob(failedId), { deleted: true });
    assert.deepEqual(h.coord.deleteJob(cancelledRow.id), { deleted: true });

    // Jobs and attempts are removed.
    assert.equal(h.studioStore.getJob(completedId), null);
    assert.equal(h.studioStore.getJob(failedId), null);
    assert.equal(h.studioStore.getJob(cancelledRow.id), null);
    assert.equal(h.studioStore.attemptsForJob(completedId).length, 0);

    // Library asset row and disk file remain intact.
    const keptAsset = h.coord.getAsset(asset.id);
    assert.ok(keptAsset);
    assert.equal(keptAsset.path, asset.path);
    assert.equal(fs.existsSync(asset.path), true);
    assert.equal(h.coord.queryAssets({}).total, 1);

    // Active jobs remain intact.
    assert.ok(h.studioStore.getJob(queuedDirect.id));
    assert.ok(h.studioStore.getJob(generatingId));
    assert.ok(h.studioStore.getJob(reviewId));
  } finally {
    await h.cleanup();
  }
});

test('clearFinishedJobs removes all settled jobs while keeping active jobs and library assets intact', async () => {
  const h = makeHarness({
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: () => ({
          text: 'Done',
          files: [{ name: 'clear-test.png', mime: 'image/png', bytes: makePng(77) }]
        })
      }
    }
  });
  try {
    // Nothing finished yet.
    assert.deepEqual(h.coord.clearFinishedJobs(), { deleted: 0 });

    // Create 1 completed job with a library asset on disk.
    const [completedId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'Completed job for clearFinishedJobs'
    });
    await waitFor(
      () => h.coord.getJobDetail(completedId).job.state === 'completed',
      4_000,
      'completed job finishes'
    );
    const asset = h.coord.getJobDetail(completedId).assets[0];
    assert.ok(asset && fs.existsSync(asset.path));

    // Seed 1 failed, 1 cancelled, 1 queued, and 1 needs_review job.
    const now = Date.now();
    const failedJob = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      mode: 'text',
      prompt: 'Failed settled job',
      referenceIds: [],
      accountPref: 'auto',
      state: 'failed',
      priority: 0,
      clientRequestId: null,
      now
    });
    const cancelledJob = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      mode: 'text',
      prompt: 'Cancelled settled job',
      referenceIds: [],
      accountPref: 'auto',
      state: 'cancelled',
      priority: 0,
      clientRequestId: null,
      now
    });
    const queuedJob = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      mode: 'text',
      prompt: 'Queued active job',
      referenceIds: [],
      accountPref: 'auto',
      state: 'queued',
      priority: 0,
      clientRequestId: null,
      now
    });
    const reviewJob = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      mode: 'text',
      prompt: 'Needs review active job',
      referenceIds: [],
      accountPref: 'auto',
      state: 'needs_review',
      priority: 0,
      clientRequestId: null,
      now
    });

    const res = h.coord.clearFinishedJobs();
    assert.deepEqual(res, { deleted: 3 });

    // Settled jobs and their attempts are gone.
    assert.equal(h.studioStore.getJob(completedId), null);
    assert.equal(h.studioStore.getJob(failedJob.id), null);
    assert.equal(h.studioStore.getJob(cancelledJob.id), null);
    assert.equal(h.studioStore.attemptsForJob(completedId).length, 0);

    // Active jobs remain.
    assert.ok(h.studioStore.getJob(queuedJob.id));
    assert.ok(h.studioStore.getJob(reviewJob.id));

    // Library asset record and media file on disk are untouched.
    const kept = h.coord.getAsset(asset.id);
    assert.ok(kept);
    assert.equal(fs.existsSync(kept.path), true);
    assert.equal(h.coord.queryAssets({}).total, 1);

    // Calling again returns 0.
    assert.deepEqual(h.coord.clearFinishedJobs(), { deleted: 0 });
  } finally {
    await h.cleanup();
  }
});

test('deleteBatch removes draft and settled batches while preserving library assets and rejecting running or paused batches', async () => {
  const h = makeHarness({
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: (prompt) => ({
          text: 'Batch asset',
          files: [{ name: 'batch-out.png', mime: 'image/png', bytes: makePng(prompt.length + 50) }]
        })
      }
    }
  });
  try {
    // Missing batch returns { deleted: false }.
    assert.deepEqual(h.coord.deleteBatch('bt_missing'), { deleted: false });

    // Draft batch deletes cleanly.
    const parsedDraft = h.coord.parseBatch('Draft prompt 1\n', {
      kind: 'image',
      mode: 'text',
      repeat: 1
    });
    const draft = h.coord.saveBatchDraft({
      name: 'Draft To Delete',
      settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: parsedDraft.rows
    });
    assert.deepEqual(h.coord.deleteBatch(draft.id), { deleted: true });
    assert.equal(h.studioStore.getBatch(draft.id), null);

    // Settled completed batch: deletes batch, settled jobs, attempts; detaches and keeps assets + disk files.
    const parsedDone = h.coord.parseBatch('Batch scene A\nBatch scene B\n', {
      kind: 'image',
      mode: 'text',
      repeat: 1
    });
    const doneBatch = h.coord.saveBatchDraft({
      name: 'Completed Batch',
      settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: parsedDone.rows
    });
    await h.coord.startBatch(doneBatch.id);
    await waitFor(
      () => h.studioStore.getBatch(doneBatch.id)?.state === 'completed',
      4_000,
      'completed batch finishes'
    );
    const batchJobs = h.studioStore.jobsForBatch(doneBatch.id);
    assert.equal(batchJobs.length, 2);
    const batchAssets = h.coord.queryAssets({ batchId: doneBatch.id }).items;
    assert.equal(batchAssets.length, 2);
    for (const a of batchAssets) {
      assert.equal(fs.existsSync(a.path), true);
    }

    assert.deepEqual(h.coord.deleteBatch(doneBatch.id), { deleted: true });
    assert.equal(h.studioStore.getBatch(doneBatch.id), null);
    for (const j of batchJobs) {
      assert.equal(h.studioStore.getJob(j.id), null);
      assert.equal(h.studioStore.attemptsForJob(j.id).length, 0);
    }
    for (const a of batchAssets) {
      const kept = h.coord.getAsset(a.id);
      assert.ok(kept, 'asset record must remain in library');
      assert.equal(kept.batchId, null, 'asset batchId should be detached');
      assert.equal(fs.existsSync(kept.path), true, 'asset file on disk must remain');
    }
    assert.equal(h.coord.queryAssets({}).total, 2);

    // Running and paused batches must be rejected.
    const cfg = h.channelFor('acc-1').cfg;
    cfg.holdTurns = true;
    const parsedRunning = h.coord.parseBatch('Running row 1\nRunning row 2\n', {
      kind: 'image',
      mode: 'text',
      repeat: 1
    });
    const runningBatch = h.coord.saveBatchDraft({
      name: 'Running Batch',
      settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: parsedRunning.rows
    });
    await h.coord.startBatch(runningBatch.id);
    assert.equal(h.studioStore.getBatch(runningBatch.id)?.state, 'running');
    assert.throws(() => h.coord.deleteBatch(runningBatch.id), StudioCommandError);

    h.coord.pauseBatch(runningBatch.id);
    assert.equal(h.studioStore.getBatch(runningBatch.id)?.state, 'paused');
    assert.throws(() => h.coord.deleteBatch(runningBatch.id), StudioCommandError);

    // After cancelling remaining, batch becomes cancelled and can be deleted cleanly.
    h.coord.cancelBatchRemaining(runningBatch.id);
    assert.equal(h.studioStore.getBatch(runningBatch.id)?.state, 'cancelled');
    assert.deepEqual(h.coord.deleteBatch(runningBatch.id), { deleted: true });
    assert.equal(h.studioStore.getBatch(runningBatch.id), null);
  } finally {
    await h.cleanup();
  }
});

test('3.4 F-01-LIVE: relocated library assets prefer in-dataDir reroot even when original path exists, and readers use resolveAssetPath', async () => {
  const h = makeHarness();
  const externalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-f01-orig-'));
  try {
    const extLibDir = path.join(externalRoot, 'library', '2026-12');
    fs.mkdirSync(extLibDir, { recursive: true });
    const extImgPath = path.join(extLibDir, 'orig.png');
    const extTxtPath = path.join(extLibDir, 'note.txt');
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    fs.writeFileSync(extImgPath, pngBytes);
    fs.writeFileSync(extTxtPath, 'original-external-content', 'utf8');

    // Cloned copies inside the active harness libraryDir.
    const localLibDir = path.join(h.media.libraryDir(), '2026-12');
    fs.mkdirSync(localLibDir, { recursive: true });
    const localImgPath = path.join(localLibDir, 'orig.png');
    const localTxtPath = path.join(localLibDir, 'note.txt');
    fs.writeFileSync(localImgPath, pngBytes);
    fs.writeFileSync(localTxtPath, 'cloned-local-content', 'utf8');

    const imgAsset = h.studioStore.insertAsset({
      jobId: 'jb_f01_img',
      batchId: null,
      path: extImgPath,
      sha256: 'a'.repeat(64),
      kind: 'image',
      mime: 'image/png',
      filename: 'orig.png',
      width: 1,
      height: 1,
      durationMs: null,
      bytes: pngBytes.length,
      accountAlias: 'acc-1',
      prompt: 'Relocated portrait',
      createdAt: Date.now()
    });
    const txtAsset = h.studioStore.insertAsset({
      jobId: 'jb_f01_txt',
      batchId: null,
      path: extTxtPath,
      sha256: 'b'.repeat(64),
      kind: 'file',
      mime: 'text/plain',
      filename: 'note.txt',
      width: 0,
      height: 0,
      durationMs: null,
      bytes: 20,
      accountAlias: 'acc-1',
      prompt: 'Relocated note',
      createdAt: Date.now()
    });

    // Even though extImgPath STILL exists on disk, resolveAssetPath must reroot into h.media.libraryDir().
    assert.equal(h.coord.getAssetFilePath(imgAsset.id), localImgPath);
    assert.equal(rerootLibraryAssetPath(extImgPath, h.media.libraryDir()), localImgPath);
    assert.equal(isPathInsideDir(localImgPath, h.media.libraryDir()), true);
    assert.equal(isPathInsideDir(extImgPath, h.media.libraryDir()), false);

    // readChatText, referenceFromAsset, and batchFromAssets must all read from the rerooted local path.
    const chatPreview = h.coord.readChatText(txtAsset.id);
    assert.equal(chatPreview.text, 'cloned-local-content');

    const refRow = await h.coord.referenceFromAsset(imgAsset.id);
    assert.ok(refRow.id);

    const batch = h.coord.batchFromAssets([imgAsset.id]);
    assert.equal(batch.rows.length, 1);
    assert.equal(batch.rows[0].reference, localImgPath);

    // Unrerootable external file outside libraryDir must resolve to null (never leak external paths).
    const outsideOnly = path.join(externalRoot, 'secret.txt');
    fs.writeFileSync(outsideOnly, 'do-not-read', 'utf8');
    const badAsset = h.studioStore.insertAsset({
      jobId: 'jb_f01_bad',
      batchId: null,
      path: outsideOnly,
      sha256: 'c'.repeat(64),
      kind: 'file',
      mime: 'text/plain',
      filename: 'secret.txt',
      width: 0,
      height: 0,
      durationMs: null,
      bytes: 11,
      accountAlias: 'acc-1',
      prompt: 'Bad external path',
      createdAt: Date.now()
    });
    assert.equal(h.coord.getAssetFilePath(badAsset.id), null);
    assert.throws(() => h.coord.readChatText(badAsset.id), StudioCommandError);

    // Realpath containment check rejects symlink/junction escaping baseDir when supported by OS.
    const escapeLink = path.join(localLibDir, 'escape-link');
    try {
      fs.symlinkSync(externalRoot, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
      assert.equal(
        isPathInsideDir(path.join(escapeLink, 'secret.txt'), h.media.libraryDir()),
        false,
        'symlink/junction escaping libraryDir must be rejected by realpath check'
      );
    } catch {
      // Skip symlink assertion only if filesystem disallows junctions/symlinks.
    }
  } finally {
    fs.rmSync(externalRoot, { recursive: true, force: true });
    await h.cleanup();
  }
});

test('K37-07: exportBatchCsv neutralizes CSV formula triggers and resolves relocated asset paths', async () => {
  const h = makeHarness({
    accounts: [
      { id: 'acc-1', alias: '@creator', state: 'ready', quotaBlocked: false, lastActiveAt: 0, maxConcurrent: 10 }
    ]
  });
  const externalRoot = makeTempDir('rjmm-csv-ext-');
  try {
    const batch = h.coord.saveBatchDraft({
      name: 'Formula Safety Batch',
      settings: { kind: 'image', mode: 'text', accountPref: 'acc-1', repeat: 1 },
      rows: [
        { line: 1, prompt: '=HYPERLINK("http://evil.test","click")', reference: null },
        { line: 2, prompt: '+cmd|calc', reference: null },
        { line: 3, prompt: '-1+1', reference: null },
        { line: 4, prompt: '@SUM(A1:A2)', reference: null },
        { line: 5, prompt: '\tTabbedPrompt', reference: null },
        { line: 6, prompt: '\rCRPrompt', reference: null },
        { line: 7, prompt: ' =1+1', reference: null },
        { line: 8, prompt: '   +SUM(A1:A2)', reference: null }
      ]
    });
    const now = Date.now();
    const jobs = [];
    for (let i = 0; i < batch.rows.length; i += 1) {
      const row = batch.rows[i];
      const inserted = h.studioStore.insertJob({
        batchId: batch.id,
        kind: 'image',
        mode: 'text',
        operation: 'generate',
        prompt: row.prompt,
        referenceIds: [],
        accountPref: 'acc-1',
        state: i === 0 ? 'failed' : 'completed',
        priority: 0,
        clientRequestId: null,
        now: now + i
      });
      const job = h.studioStore.updateJob(
        inserted.id,
        {
          accountId: 'acc-1',
          errorMessage: i === 0 ? '=ERR("boom")' : null
        },
        now + i
      );
      jobs.push(job);
    }

    // Relocated asset whose raw DB path points to an old external folder while file exists in local libraryDir.
    const localLibDir = path.join(h.media.libraryDir(), '2026-04');
    fs.mkdirSync(localLibDir, { recursive: true });
    const localImgPath = path.join(localLibDir, 'relocated.png');
    fs.writeFileSync(localImgPath, makePng(7));

    const oldExternalPath = path.join(externalRoot, 'library', '2026-04', 'relocated.png');
    fs.mkdirSync(path.dirname(oldExternalPath), { recursive: true });
    fs.writeFileSync(oldExternalPath, makePng(7));

    h.studioStore.insertAsset({
      jobId: jobs[1].id,
      batchId: batch.id,
      path: oldExternalPath,
      sha256: 'd'.repeat(64),
      kind: 'image',
      mime: 'image/png',
      filename: 'relocated.png',
      width: 1,
      height: 1,
      durationMs: null,
      bytes: 16,
      accountAlias: '@creator',
      prompt: '+cmd|calc',
      createdAt: now
    });

    // Unresolvable asset falls back to raw path (and gets neutralized if starting with a formula char).
    h.studioStore.insertAsset({
      jobId: jobs[2].id,
      batchId: batch.id,
      path: '=missing/file.png',
      sha256: 'e'.repeat(64),
      kind: 'image',
      mime: 'image/png',
      filename: 'file.png',
      width: 1,
      height: 1,
      durationMs: null,
      bytes: 16,
      accountAlias: '@creator',
      prompt: '-1+1',
      createdAt: now
    });

    const { csv } = h.coord.exportBatchCsv(batch.id);
    assert.ok(csv.startsWith('\uFEFFprompt,kind,mode,state,account,error,files\r\n'));
    assert.ok(csv.includes(`"'=HYPERLINK(""http://evil.test"",""click"")"`), 'leading = must be neutralized');
    assert.ok(csv.includes(`"'+cmd|calc"`), 'leading + must be neutralized');
    assert.ok(csv.includes(`"'-1+1"`), 'leading - must be neutralized');
    assert.ok(csv.includes(`"'@SUM(A1:A2)"`), 'leading @ must be neutralized');
    assert.ok(csv.includes(`"'\tTabbedPrompt"`), 'leading tab must be neutralized');
    assert.ok(csv.includes(`"'\rCRPrompt"`), 'leading CR must be neutralized');
    assert.ok(csv.includes(`"' =1+1"`), 'leading whitespace before = must be neutralized');
    assert.ok(csv.includes(`"'   +SUM(A1:A2)"`), 'leading whitespace before + must be neutralized');
    assert.ok(csv.includes(`"'@creator"`), 'account alias starting with @ must be neutralized');
    assert.ok(csv.includes(`"'=ERR(""boom"")"`), 'error cell starting with = must be neutralized');
    assert.ok(csv.includes(`"${localImgPath}"`), 'exportBatchCsv must resolve relocated asset paths via resolveAssetPath');
    assert.equal(csv.includes(oldExternalPath), false, 'raw external path must not be emitted when rerooted');
    assert.ok(csv.includes(`"'=missing/file.png"`), 'unresolvable fallback asset path must be formula-neutralized');
  } finally {
    fs.rmSync(externalRoot, { recursive: true, force: true });
    await h.cleanup();
  }
});

test('K37-08: resolveReview rejects invalid or non-string resolution values with validation error', async () => {
  const h = makeHarness();
  try {
    const now = Date.now();
    const inserted = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      mode: 'text',
      operation: 'generate',
      prompt: 'Needs review prompt',
      referenceIds: [],
      accountPref: 'acc-1',
      state: 'needs_review',
      priority: 0,
      clientRequestId: null,
      now
    });
    const job = h.studioStore.updateJob(
      inserted.id,
      { accountId: 'acc-1', remoteRef: 'rem-1' },
      now
    );

    for (const bad of ['bogus', '', 'IMPORT', null, undefined, 123, {}]) {
      assert.throws(
        () => h.coord.resolveReview(job.id, bad),
        (err) => err instanceof StudioCommandError && err.code === 'validation',
        `expected validation StudioCommandError for resolution=${String(bad)}`
      );
    }

    // Job must remain untouched in needs_review after rejected resolutions.
    assert.equal(h.studioStore.getJob(job.id).state, 'needs_review');

    // Valid resolution still works cleanly.
    const dismissed = h.coord.resolveReview(job.id, 'dismiss');
    assert.equal(dismissed.state, 'cancelled');
  } finally {
    await h.cleanup();
  }
});

test('4.3 P4B-01: job origin tags isolate Group Chat and Direct Chat from Studio Queue and protect history from clearFinishedJobs', async () => {
  const h = makeHarness();
  try {
    const now = Date.now();
    const dcId = h.coord.createChatJob({
      prompt: 'Direct chat hello',
      accountPref: 'acc-1',
      origin: 'direct_chat'
    });
    const gcId = h.coord.createChatJob({
      prompt: 'Your role in this group chat: Analyst',
      accountPref: 'acc-1',
      clientRequestId: 'gc_run1_m1',
      origin: 'group_chat'
    });
    const wfId = h.coord.createChatJob({
      prompt: 'Staff turn prompt',
      accountPref: 'acc-1',
      clientRequestId: 'staff-turn:t1:1',
      origin: 'workforce'
    });
    const [studioId] = h.coord.createJobs({
      kind: 'image',
      mode: 'text',
      prompt: 'Studio image prompt',
      accountPref: 'acc-1'
    });

    assert.equal(h.studioStore.getJob(dcId).origin, 'direct_chat');
    assert.equal(h.studioStore.getJob(gcId).origin, 'group_chat');
    assert.equal(h.studioStore.getJob(wfId).origin, 'workforce');
    assert.equal(h.studioStore.getJob(studioId).origin, 'studio');

    // Mark all 4 settled.
    for (const id of [dcId, gcId, wfId, studioId]) {
      h.studioStore.updateJob(id, { state: 'completed', completedAt: now }, now);
    }

    // Studio snapshot excludes group_chat and direct_chat.
    const snap = h.coord.getSnapshot();
    const snapIds = new Set(snap.jobs.map((j) => j.id));
    assert.equal(snapIds.has(studioId), true);
    assert.equal(snapIds.has(dcId), false);
    assert.equal(snapIds.has(gcId), false);

    // Query by origin isolates Direct Chat cleanly even when Studio has > 100 jobs.
    for (let i = 0; i < 105; i += 1) {
      h.studioStore.insertJob({
        batchId: null,
        kind: 'image',
        origin: 'studio',
        mode: 'text',
        prompt: `Studio filler ${i}`,
        referenceIds: [],
        accountPref: 'auto',
        state: 'completed',
        priority: 0,
        clientRequestId: null,
        now: now + i + 1
      });
    }
    assert.equal(h.coord.getSnapshot().jobs.length, 100);
    const dcPage = h.coord.queryJobs({ kind: 'chat', origin: 'direct_chat', limit: 500 });
    assert.equal(dcPage.total, 1);
    assert.equal(dcPage.items[0].id, dcId);

    // clearFinishedJobs deletes studio settled jobs, skips direct_chat, group_chat, and workforce.
    const cleared = h.coord.clearFinishedJobs();
    assert.equal(cleared.deleted, 106);
    assert.ok(h.studioStore.getJob(dcId), 'direct_chat history must survive clearFinishedJobs');
    assert.ok(h.studioStore.getJob(gcId), 'group_chat turns must survive clearFinishedJobs');
    assert.ok(h.studioStore.getJob(wfId), 'workforce task turns must survive clearFinishedJobs');
    assert.equal(h.studioStore.getJob(studioId), null);
    assert.throws(
      () => h.coord.deleteJob(wfId),
      (err) => err instanceof StudioCommandError && err.code === 'state'
    );
    assert.deepEqual(h.coord.deleteJob(wfId, { allowWorkforce: true }), { deleted: true });
    assert.equal(h.studioStore.getJob(wfId), null);
  } finally {
    await h.cleanup();
  }
});

test('4.6 M-01: completed AI Employee task answers survive clearFinishedJobs and reject user deleteJob, while TaskService.remove cleans up', async () => {
  const h = makeHarness({
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: () => ({
          text: 'Persisted AI Employee answer that must survive Studio Clear Finished.'
        })
      }
    }
  });
  try {
    const { employees, taskService } = h.makeWorkforce();
    FakeHttpChannel.fsOf('acc-1').seed('IDENTITY.md', 'Analyst');
    const emp = await employees.createFromAccount({ name: 'Analyst', accountId: 'acc-1' });
    const task = taskService.assign({
      employee: emp.id,
      title: 'Quarterly summary',
      prompt: 'Summarize Q4 highlights.'
    });

    await waitFor(
      () => taskService.get(task.code).state === 'done',
      5_000,
      'workforce task completion'
    );

    const detailBefore = taskService.detail(task.code);
    assert.equal(detailBefore.turns.length, 1);
    const wfJobId = detailBefore.turns[0].jobId;
    assert.ok(wfJobId);
    assert.equal(
      detailBefore.turns[0].answer?.text,
      'Persisted AI Employee answer that must survive Studio Clear Finished.'
    );

    // Also add a normal settled Studio job to verify clearFinishedJobs still removes Studio rows.
    const now = Date.now();
    const studioJob = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      origin: 'studio',
      mode: 'text',
      prompt: 'Studio settled job',
      referenceIds: [],
      accountPref: 'acc-1',
      state: 'completed',
      priority: 0,
      clientRequestId: null,
      now
    });

    const cleared = h.coord.clearFinishedJobs();
    assert.equal(cleared.deleted, 1);
    assert.equal(h.studioStore.getJob(studioJob.id), null);
    assert.ok(h.studioStore.getJob(wfJobId), 'workforce job must remain after clearFinishedJobs');

    // User-facing deleteJob rejects workforce task turn jobs.
    assert.throws(
      () => h.coord.deleteJob(wfJobId),
      (err) =>
        err instanceof StudioCommandError &&
        err.code === 'state' &&
        /AI Employee task turn jobs cannot be deleted from Studio/.test(err.message)
    );

    // TaskService.detail() still renders the persisted answer intact.
    const detailAfter = taskService.detail(task.code);
    assert.equal(
      detailAfter.turns[0].answer?.text,
      'Persisted AI Employee answer that must survive Studio Clear Finished.'
    );

    // TaskService.remove() uses { allowWorkforce: true } to clean up the ended turn job.
    taskService.remove(task.code);
    assert.equal(h.studioStore.getJob(wfJobId), null);
  } finally {
    await h.cleanup();
  }
});

test('4.6 M-24: cancelJob safely cancels submitting, downloading, and download_retry jobs and cancelChain always releases conversation', async () => {
  const h = makeHarness({
    accounts: [
      { id: 'acc-1', alias: 'Alpha', state: 'ready', quotaBlocked: false, lastActiveAt: 0, maxConcurrent: 4 }
    ]
  });
  try {
    const now = Date.now();
    const states = ['submitting', 'downloading', 'download_retry'];
    for (const st of states) {
      const inserted = h.studioStore.insertJob({
        batchId: null,
        kind: 'image',
        origin: 'studio',
        mode: 'text',
        prompt: `Cancel in ${st}`,
        referenceIds: [],
        accountPref: 'acc-1',
        state: st,
        priority: 0,
        clientRequestId: null,
        now
      });
      const cancelled = h.coord.cancelJob(inserted.id, { stopRemote: true });
      assert.equal(cancelled.state, 'cancelled', `job in ${st} must transition to cancelled`);
      assert.equal(cancelled.stateUntil, null);
    }

    // cancelChain with active job in downloading must cancel job and release the reserved Muse conversation.
    const rootAsset = h.studioStore.insertAsset({
      jobId: 'jb_seed',
      batchId: null,
      path: path.join(h.dir, 'seed.mp4'),
      sha256: 'a'.repeat(64),
      kind: 'video',
      mime: 'video/mp4',
      filename: 'seed.mp4',
      width: 640,
      height: 360,
      durationMs: 10_000,
      bytes: 128,
      accountAlias: 'Alpha',
      prompt: 'Seed video',
      createdAt: now
    });
    const convKey = 'gw:conv-m24-1';
    h.studioStore.setMuseTip('acc-1', convKey, rootAsset.id);
    const chain = h.studioStore.insertChain({
      rootAssetId: rootAsset.id,
      accountId: 'acc-1',
      mode: 'auto',
      directive: null,
      plan: { kind: 'steps', steps: 2 },
      maxSteps: 2,
      priority: 1,
      apiKeyId: null,
      clientRequestId: null,
      apiFingerprint: null,
      now
    });
    assert.equal(h.studioStore.reserveMuseConversation('acc-1', convKey, chain.id), true);
    const chainJob = h.studioStore.insertJob({
      batchId: null,
      kind: 'video',
      origin: 'studio',
      mode: 'text',
      operation: 'extend',
      prompt: 'Extend step 1',
      referenceIds: [],
      accountPref: 'acc-1',
      boundAccountId: 'acc-1',
      sourceAssetId: rootAsset.id,
      chainId: chain.id,
      stepIndex: 1,
      state: 'downloading',
      priority: 1,
      clientRequestId: null,
      now
    });
    h.studioStore.updateChain(chain.id, { currentJobId: chainJob.id }, now);

    const cancelledChain = h.coord.cancelChain(chain.id);
    assert.equal(cancelledChain.status, 'cancelled');
    assert.equal(h.studioStore.getJob(chainJob.id)?.state, 'cancelled');
    assert.equal(
      h.studioStore.museConversation('acc-1', convKey)?.busyJobId,
      null,
      'cancelChain must release reserved Muse conversation'
    );

    // Even if cancelJob throws unexpectedly inside cancelChain, finally must still release the conversation.
    const convKey2 = 'gw:conv-m24-2';
    h.studioStore.setMuseTip('acc-1', convKey2, rootAsset.id);
    const chain2 = h.studioStore.insertChain({
      rootAssetId: rootAsset.id,
      accountId: 'acc-1',
      mode: 'auto',
      directive: null,
      plan: { kind: 'steps', steps: 2 },
      maxSteps: 2,
      priority: 1,
      apiKeyId: null,
      clientRequestId: null,
      apiFingerprint: null,
      now
    });
    assert.equal(h.studioStore.reserveMuseConversation('acc-1', convKey2, chain2.id), true);
    const chain2Job = h.studioStore.insertJob({
      batchId: null,
      kind: 'video',
      origin: 'studio',
      mode: 'text',
      operation: 'extend',
      prompt: 'Extend step throw',
      referenceIds: [],
      accountPref: 'acc-1',
      boundAccountId: 'acc-1',
      sourceAssetId: rootAsset.id,
      chainId: chain2.id,
      stepIndex: 1,
      state: 'submitting',
      priority: 1,
      clientRequestId: null,
      now
    });
    h.studioStore.updateChain(chain2.id, { currentJobId: chain2Job.id }, now);

    const origCancelJob = h.coord.cancelJob.bind(h.coord);
    h.coord.cancelJob = () => {
      throw new Error('simulated cancel failure');
    };
    try {
      assert.throws(() => h.coord.cancelChain(chain2.id), /simulated cancel failure/);
      assert.equal(
        h.studioStore.museConversation('acc-1', convKey2)?.busyJobId,
        null,
        'cancelChain finally must release Muse conversation even on error'
      );
    } finally {
      h.coord.cancelJob = origCancelJob;
    }
  } finally {
    await h.cleanup();
  }
});

test('P1-10: video mediaGraceMs defaults to 150s and in-progress ack keeps polling until MP4 arrives', async () => {
  assert.equal(HTTP_MEDIA_GRACE_MS, 30_000);
  assert.equal(HTTP_VIDEO_MEDIA_GRACE_MS, 150_000);
  assert.equal(isInProgressMediaAck('On it - generating your slow pan over a calm dark ocean now.'), true);
  assert.equal(isInProgressMediaAck('Working on your video now.'), true);
  assert.equal(isInProgressMediaAck('Creating your video, please wait.'), true);
  assert.equal(isInProgressMediaAck('Rendering your clip.'), true);
  assert.equal(
    isInProgressMediaAck("video generation isn't available in your region on this account"),
    false
  );
  assert.equal(isInProgressMediaAck('Blocked by the safety check.'), false);

  const h = makeHarness({
    timings: { mediaGraceMs: 40, videoMediaGraceMs: 350, stableGapMs: 10, pollMs: 5 },
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 10,
        reply: () => ({
          text: 'On it - generating your slow pan over a calm dark ocean now.',
          files: []
        })
      }
    }
  });
  try {
    const [jobId] = h.coord.createJobs({
      kind: 'video',
      mode: 'text',
      prompt: 'Slow pan over a calm dark ocean'
    });
    await waitFor(() => {
      const s = h.studioStore.getJob(jobId)?.remoteSessionId;
      return Boolean(s && FakeHttpChannel.sessions.get(s)?.turns?.length > 0);
    }, 2_000, 'video job gets remote session and initial ack turn');
    const sid = h.studioStore.getJob(jobId).remoteSessionId;

    // Wait longer than image mediaGraceMs (40ms) but well under videoMediaGraceMs (350ms), then attach the MP4.
    await new Promise((r) => setTimeout(r, 110));
    assert.notEqual(
      h.coord.getJobDetail(jobId).job.state,
      'needs_review',
      'video ack must not cut off prematurely at image mediaGraceMs'
    );
    const mp4Bytes = makeMp4(77, 8_000);
    const sess = FakeHttpChannel.sessions.get(sid);
    sess.turns[sess.turns.length - 1].reply.files.push({
      name: 'ocean.mp4',
      mime: 'video/mp4',
      bytes: mp4Bytes
    });

    await waitFor(
      () => h.coord.getJobDetail(jobId).job.state === 'completed',
      4_000,
      'video job completes when MP4 arrives during extended grace'
    );
    const detail = h.coord.getJobDetail(jobId);
    assert.equal(detail.assets.length, 1);
    assert.equal(detail.assets[0].kind, 'video');
  } finally {
    await h.cleanup();
  }
});

test('P2-01: direct_chat rejects immediately with unavailable error when 0 accounts exist', async () => {
  const h = makeHarness({ accounts: [] });
  try {
    assert.throws(
      () => h.coord.createChatJob({ prompt: 'Hello Muse' }),
      (err) =>
        err instanceof StudioCommandError &&
        err.code === 'unavailable' &&
        /No Muse account is configured/i.test(err.message)
    );
    // Group chat and API jobs still queue normally without crashing.
    const apiJobId = h.coord.createChatJob({
      prompt: 'Queued via API',
      api: { keyId: 'k1', fingerprint: 'fp1' }
    });
    assert.equal(h.coord.getJobDetail(apiJobId).job.state, 'queued');
  } finally {
    await h.cleanup();
  }
});

test('P2-14: video poster JPEG thumbnail caching, webp resize/fallback, and imageFitElectron ffmpeg contract', async () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
  const src = fs.readFileSync(
    path.resolve(process.cwd(), 'electron/src/workforce/imageFitElectron.ts'),
    'utf8'
  );
  assert.match(src, /shell:\s*false/);
  assert.match(src, /'-ss',\s*'00:00:00\.5'/);
  assert.match(src, /'-vframes',\s*'1'/);
  assert.match(src, /'scale=320:-2'/);
  assert.match(src, /timeoutMs/);

  let posterAvailable = true;
  const h = makeHarness({
    probe: async (_filePath, mime) => {
      if (mime === 'video/mp4') {
        return {
          width: 1280,
          height: 720,
          durationMs: 8_000,
          thumbnail: posterAvailable ? fakeJpeg : null
        };
      }
      return { width: 64, height: 64, durationMs: null, thumbnail: null };
    },
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: (prompt) => {
          if (prompt.includes('POSTER_OK')) {
            return {
              text: 'Generated video',
              files: [{ name: 'clip1.mp4', mime: 'video/mp4', bytes: makeMp4(101, 8_000) }]
            };
          }
          if (prompt.includes('POSTER_NONE')) {
            return {
              text: 'Generated video',
              files: [{ name: 'clip2.mp4', mime: 'video/mp4', bytes: makeMp4(102, 8_000) }]
            };
          }
          return {
            text: 'Generated webp',
            files: [{ name: 'img.webp', mime: 'image/webp', bytes: makeWebp(103) }]
          };
        }
      }
    }
  });
  try {
    // Poster extracted -> saved as .jpg in thumbsDir and served by getAssetThumbPath
    const [okVidId] = h.coord.createJobs({ kind: 'video', mode: 'text', prompt: 'POSTER_OK' });
    await waitFor(
      () => h.coord.getJobDetail(okVidId).job.state === 'completed',
      4_000,
      'video poster ok completes'
    );
    const okAsset = h.coord.getJobDetail(okVidId).assets[0];
    const thumbFile = await h.coord.getAssetThumbPath(okAsset.id);
    assert.equal(thumbFile, h.media.thumbPath(okAsset.sha256));
    assert.ok(thumbFile.endsWith('.jpg'));
    assert.equal(fs.existsSync(thumbFile), true);

    // No ffmpeg/poster available -> gracefully returns null without throwing
    posterAvailable = false;
    const [noPosterId] = h.coord.createJobs({ kind: 'video', mode: 'text', prompt: 'POSTER_NONE' });
    await waitFor(
      () => h.coord.getJobDetail(noPosterId).job.state === 'completed',
      4_000,
      'video without poster completes'
    );
    const noPosterAsset = h.coord.getJobDetail(noPosterId).assets[0];
    assert.equal(await h.coord.getAssetThumbPath(noPosterAsset.id), null);

    // WebP image with empty nativeImage thumb safely falls back to raw .webp file
    const [webpId] = h.coord.createJobs({ kind: 'image', mode: 'text', prompt: 'WEBP_RAW' });
    await waitFor(
      () => h.coord.getJobDetail(webpId).job.state === 'completed',
      4_000,
      'webp raw completes'
    );
    const webpAsset = h.coord.getJobDetail(webpId).assets[0];
    assert.equal(await h.coord.getAssetThumbPath(webpAsset.id), webpAsset.path);
  } finally {
    await h.cleanup();
  }
});

test('P2-15: stripHatchWidgetTokens cleans resultText and errorMessage on region and unknown replies', async () => {
  const rawWidget =
    "Video generation isn't available in your region on this account. [[hatch_widget:widget-123456]]  \n\n\n";
  assert.equal(
    stripHatchWidgetTokens(rawWidget),
    "Video generation isn't available in your region on this account."
  );

  const h = makeHarness({
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 15,
        reply: (prompt) => {
          if (prompt.includes('CHAT_WIDGET')) {
            return { text: 'Here is your answer [[hatch_widget:widget-abc123]]', files: [] };
          }
          return { text: rawWidget, files: [] };
        }
      }
    }
  });
  try {
    const chatId = h.coord.createChatJob({ prompt: 'CHAT_WIDGET test' });
    await waitFor(
      () => h.coord.getJobDetail(chatId).job.state === 'completed',
      4_000,
      'chat job completes'
    );
    const chatJob = h.coord.getJobDetail(chatId).job;
    assert.equal(chatJob.resultText, 'Here is your answer');
    assert.equal(chatJob.resultText.includes('[[hatch_widget:'), false);

    const [vidId] = h.coord.createJobs({ kind: 'video', mode: 'text', prompt: 'VID_REGION' });
    await waitFor(
      () => h.coord.getJobDetail(vidId).job.state === 'failed',
      4_000,
      'region vid fails'
    );
    const vidJob = h.coord.getJobDetail(vidId).job;
    assert.equal(vidJob.errorClass, 'REGION_UNAVAILABLE');
    assert.equal(vidJob.errorMessage.includes('[[hatch_widget:'), false);
    assert.equal(vidJob.resultText.includes('[[hatch_widget:'), false);
  } finally {
    await h.cleanup();
  }
});

test('5.1 P2-LIVE-01: daemon startup ack error retries as PRE_SUBMIT_TRANSIENT with 30s/120s backoff', async () => {
  assert.equal(
    classifyGatewaySignal(503, null, 'chat.stream is not available until daemon startup completes'),
    'daemon_startup'
  );
  assert.equal(
    classifyGatewaySignal(200, null, 'Waiting for Daemon Startup'),
    'daemon_startup'
  );

  let fakeNow = 1_000_000;
  const h = makeHarness({
    now: () => fakeNow,
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 10,
        script: [
          {
            phase: 'ack',
            ackError: {
              status: 503,
              code: 'daemon_starting',
              message: 'chat.stream is not available until daemon startup completes'
            }
          },
          {
            phase: 'ack',
            ackError: {
              status: 503,
              code: 'daemon_starting',
              message: 'chat.stream is not available until daemon startup completes'
            }
          }
        ]
      }
    }
  });
  try {
    const [jobId] = h.coord.createJobs({ kind: 'image', mode: 'text', prompt: 'Warmup retry test' });
    await waitFor(
      () => h.coord.getJobDetail(jobId).job.state === 'retry_wait',
      4_000,
      'first daemon startup error enters retry_wait'
    );
    const first = h.coord.getJobDetail(jobId).job;
    assert.equal(first.errorClass, 'PRE_SUBMIT_TRANSIENT');
    assert.equal(first.preSubmitFailures, 1);
    assert.equal(first.submitIntentAt, null);
    assert.equal(first.stateUntil, fakeNow + 30_000);

    // Advance past 30s backoff -> second daemon startup error gets 120s backoff.
    fakeNow += 30_000;
    h.coord.tick();
    await waitFor(
      () => {
        const j = h.coord.getJobDetail(jobId).job;
        return j.state === 'retry_wait' && j.preSubmitFailures === 2;
      },
      4_000,
      'second daemon startup error enters 120s retry_wait'
    );
    const second = h.coord.getJobDetail(jobId).job;
    assert.equal(second.errorClass, 'PRE_SUBMIT_TRANSIENT');
    assert.equal(second.stateUntil, fakeNow + 120_000);

    // Advance past 120s backoff -> third attempt succeeds cleanly.
    fakeNow += 120_000;
    h.coord.tick();
    await waitFor(
      () => h.coord.getJobDetail(jobId).job.state === 'completed',
      4_000,
      'job succeeds after VM daemon finishes starting'
    );
  } finally {
    await h.cleanup();
  }
});

test('5.1 R2:M-3: thumbResizeDims preserves aspect ratio <= 320px and WebP JPEG thumb caching works', async () => {
  assert.deepEqual(thumbResizeDims(1280, 720), { width: 320, height: 180 });
  assert.deepEqual(thumbResizeDims(720, 1280), { width: 180, height: 320 });
  assert.deepEqual(thumbResizeDims(64, 64), { width: 64, height: 64 });
  assert.deepEqual(thumbResizeDims(1000, 1000, 384), { width: 384, height: 384 });

  const imgFitSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'electron/src/workforce/imageFitElectron.ts'),
    'utf8'
  );
  assert.match(imgFitSrc, /extractImageThumbnail/);
  assert.match(imgFitSrc, /thumbResizeDims/);
  assert.match(imgFitSrc, /force_original_aspect_ratio=decrease/);

  const fakeThumb = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
  const h = makeHarness({
    probe: async (_filePath, mime) => ({
      width: mime === 'image/webp' ? 2048 : 64,
      height: mime === 'image/webp' ? 1024 : 64,
      durationMs: null,
      thumbnail: mime === 'image/webp' ? fakeThumb : null
    }),
    channelConfigs: {
      'acc-1': {
        ackDelayMs: 5,
        completeMs: 10,
        reply: () => ({
          text: 'WebP ready',
          files: [{ name: 'big.webp', mime: 'image/webp', bytes: makeWebp(99, 2048, 1024) }]
        })
      }
    }
  });
  try {
    const [jobId] = h.coord.createJobs({ kind: 'image', mode: 'text', prompt: 'WEBP_THUMB' });
    await waitFor(
      () => h.coord.getJobDetail(jobId).job.state === 'completed',
      4_000,
      'webp job completes'
    );
    const asset = h.coord.getJobDetail(jobId).assets[0];
    const served = await h.coord.getAssetThumbPath(asset.id);
    assert.equal(served, h.media.thumbPath(asset.sha256));
    assert.ok(served.endsWith('.jpg'));
    assert.equal(fs.existsSync(served), true);
  } finally {
    await h.cleanup();
  }
});

test('5.1 R2:L-8: getJobDetail caps and paginates attempt rows with totals metadata', async () => {
  const h = makeHarness();
  try {
    const now = Date.now();
    const job = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      origin: 'studio',
      mode: 'text',
      prompt: 'Many attempts',
      referenceIds: [],
      accountPref: 'auto',
      state: 'failed',
      priority: 1,
      clientRequestId: null,
      now
    });
    for (let i = 0; i < 65; i += 1) {
      h.studioStore.insertAttempt({
        jobId: job.id,
        accountId: 'acc-1',
        phase: 'generate',
        path: 'http',
        startedAt: now + i
      });
    }

    const def = h.coord.getJobDetail(job.id);
    assert.equal(def.attempts.length, 50);
    assert.equal(def.attemptsTotal, 65);
    assert.equal(def.attemptsLimit, 50);
    assert.equal(def.attemptsOffset, 0);
    assert.equal(def.attemptsTruncated, true);

    const page2 = h.coord.getJobDetail(job.id, { attemptsLimit: 50, attemptsOffset: 50 });
    assert.equal(page2.attempts.length, 15);
    assert.equal(page2.attemptsTotal, 65);
    assert.equal(page2.attemptsOffset, 50);
    assert.equal(page2.attemptsTruncated, true);

    const full = h.coord.getJobDetail(job.id, { attemptsLimit: 100, attemptsOffset: 0 });
    assert.equal(full.attempts.length, 65);
    assert.equal(full.attemptsTruncated, false);
  } finally {
    await h.cleanup();
  }
});

test('5.1 M-73: markFailedSeen scopes to studio origins and preserves non-studio unseen failures', async () => {
  const h = makeHarness();
  try {
    const now = Date.now();
    const origins = ['studio', 'direct_chat', 'group_chat', 'workforce'];
    const ids = {};
    for (const origin of origins) {
      const j = h.studioStore.insertJob({
        batchId: null,
        kind: origin === 'studio' ? 'image' : 'chat',
        origin,
        mode: 'text',
        prompt: `Fail ${origin}`,
        referenceIds: [],
        accountPref: 'auto',
        state: 'failed',
        priority: 1,
        clientRequestId: null,
        now
      });
      h.studioStore.updateJob(j.id, { seen: false }, now);
      ids[origin] = j.id;
    }

    assert.equal(h.studioStore.countFailedUnseen(), 4);
    h.coord.markFailedSeen();
    assert.equal(h.studioStore.getJob(ids.studio).seen, true);
    assert.equal(h.studioStore.getJob(ids.direct_chat).seen, false);
    assert.equal(h.studioStore.getJob(ids.group_chat).seen, false);
    assert.equal(h.studioStore.getJob(ids.workforce).seen, false);
    assert.equal(h.studioStore.countFailedUnseen(), 3);
  } finally {
    await h.cleanup();
  }
});

test('5.1 M-77 & M-78: getAssetsForJob reroutes assets and refs persist relative paths with legacy relocation', async () => {
  const h = makeHarness();
  const relocatedLib = makeTempDir('rjmm-reloc-lib-');
  try {
    const now = Date.now();
    const job = h.studioStore.insertJob({
      batchId: null,
      kind: 'image',
      origin: 'studio',
      mode: 'text',
      prompt: 'Relocate test',
      referenceIds: [],
      accountPref: 'auto',
      state: 'completed',
      priority: 1,
      clientRequestId: null,
      now
    });

    // M-77: getAssetsForJob resolves moved library asset path.
    const movedFile = path.join(h.media.libraryDir(), '2026-12', 'Single', 'moved.png');
    fs.mkdirSync(path.dirname(movedFile), { recursive: true });
    fs.writeFileSync(movedFile, makePng(7));
    const oldAbsAsset = path.join(relocatedLib, 'library', '2026-12', 'Single', 'moved.png');
    h.studioStore.insertAsset({
      jobId: job.id,
      batchId: null,
      path: oldAbsAsset,
      sha256: 'sha-moved',
      kind: 'image',
      mime: 'image/png',
      filename: 'moved.png',
      width: 1,
      height: 1,
      durationMs: null,
      bytes: 10,
      accountAlias: '@one',
      prompt: 'Relocate test',
      createdAt: now
    });
    const jobAssets = h.coord.getAssetsForJob(job.id);
    assert.equal(jobAssets.length, 1);
    assert.equal(jobAssets[0].path, movedFile);

    // M-78: addReferenceBytes persists relative refs/<sha>.<ext>, and rerootRefPath rejects traversal.
    const ref = await h.coord.addReferenceBytes(makePng(12), 'ref.png');
    assert.match(ref.path, /^refs\/[0-9a-f]{64}\.png$/);
    assert.equal(h.coord.resolveRefPath(ref.path), path.join(h.media.refsDir(), ref.path.slice('refs/'.length)));

    const legacyAbs = `C:\\old-data\\refs\\${ref.sha256}.png`;
    assert.equal(rerootRefPath(legacyAbs, h.media.refsDir()), path.join(h.media.refsDir(), `${ref.sha256}.png`));
    assert.equal(h.coord.resolveRefPath(legacyAbs), path.join(h.media.refsDir(), `${ref.sha256}.png`));
    assert.equal(rerootRefPath('refs/../../secret.txt', h.media.refsDir()), null);
    assert.equal(rerootRefPath('C:\\Windows\\System32\\cmd.exe', h.media.refsDir()), null);
  } finally {
    fs.rmSync(relocatedLib, { recursive: true, force: true });
    await h.cleanup();
  }
});

test('5.1 M-79b, M-79c, M-79d: subscribe dedupe, limitOutputs byte validation, and batch draft/start guards', async () => {
  // M-79c: limitOutputs rejects negative/NaN/Infinity and honors actualBytes & initialBytes.
  {
    const bad = limitOutputs([
      { path: '/a', mime: 'text/plain', byteLen: -5 },
      { path: '/b', mime: 'text/plain', byteLen: Number.NaN },
      { path: '/c', mime: 'text/plain', byteLen: Number.POSITIVE_INFINITY },
      { path: '/d', mime: 'text/plain', byteLen: 10, actualBytes: CHAT_OUTPUT_FILE_MAX_BYTES + 1 },
      { path: '/ok', mime: 'text/plain', byteLen: 128 }
    ]);
    assert.deepEqual(bad.kept.map((x) => x.path), ['/ok']);
    assert.equal(bad.truncated, true);

    const turnCap = limitOutputs(
      [{ path: '/e', mime: 'text/plain', byteLen: null, actualBytes: 100 }],
      { initialBytes: CHAT_OUTPUT_TURN_MAX_BYTES - 50 }
    );
    assert.equal(turnCap.kept.length, 0);
    assert.equal(turnCap.truncated, true);
  }

  const h = makeHarness();
  try {
    // M-79b: /chat/subscribe deduplicates per open channel across repeated listeners.
    const ch = h.channelFor('acc-1');
    await ch.connect();
    let subCalls = 0;
    const origSub = ch.subscribe.bind(ch);
    ch.subscribe = async (sid) => {
      subCalls += 1;
      return origSub(sid);
    };
    const u1 = h.coord.track('acc-1', 'sess-dedupe', () => undefined);
    const u2 = h.coord.track('acc-1', 'sess-dedupe', () => undefined);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(subCalls, 1);
    u1();
    u2();
    const u3 = h.coord.track('acc-1', 'sess-dedupe', () => undefined);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(subCalls, 1);
    u3();

    // M-79d: saveBatchDraft validates numeric/enum fields & startBatch rejects zero-job drafts.
    assert.throws(
      () =>
        h.coord.saveBatchDraft({
          name: 'Bad repeat',
          settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 0 },
          rows: []
        }),
      StudioCommandError
    );
    assert.throws(
      () =>
        h.coord.saveBatchDraft({
          name: 'Bad row repeat',
          settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
          rows: [{ line: 1, prompt: 'hi', kind: 'image', mode: 'text', reference: null, repeat: 99, error: null }]
        }),
      StudioCommandError
    );
    const emptyDraft = h.coord.saveBatchDraft({
      name: 'Empty Draft',
      settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: []
    });
    await assert.rejects(() => h.coord.startBatch(emptyDraft.id), StudioCommandError);

    const corruptDraft = h.studioStore.insertBatch({
      name: 'Zero Job Corrupt',
      state: 'draft',
      settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: [{ line: 1, prompt: 'hi', kind: 'image', mode: 'text', reference: null, repeat: 0, error: null }],
      now: Date.now()
    });
    await assert.rejects(() => h.coord.startBatch(corruptDraft.id), StudioCommandError);
  } finally {
    await h.cleanup();
  }
});
