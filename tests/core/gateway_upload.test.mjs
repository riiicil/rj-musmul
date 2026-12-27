import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

const {
  INLINE_DOC_MAX_BYTES,
  UPLOAD_CHUNK_BYTES,
  fsBodyAllowed,
  isUploadPath,
  normaliseFsReply,
  uploadTarget,
  uploadToWorkspace
} = require('../../electron/dist/gateway/upload.js');

const {
  FsResult,
  SendItem
} = require('../../electron/dist/gateway/bridge.js');

const {
  normaliseHistory,
  stripAttachmentMarkers
} = require('../../electron/dist/gateway/events.js');

const {
  FakeHttpChannel
} = require('../../electron/dist/gateway/fakeGateway.js');

function memFs(opts = {}) {
  const files = new Map();
  const calls = [];
  let writes = 0;
  const fs = async (op, body) => {
    calls.push({
      op,
      body: {
        ...body,
        data_base64: body.data_base64 === undefined ? undefined : `${String(body.data_base64).length} chars`
      }
    });
    const ok = (extra = {}) => ({ status: 200, ok: true, size: null, kind: null, error: null, ...extra });
    if (op === 'write') {
      if (opts.failWriteAt === writes++) {
        return { status: opts.failStatus ?? null, ok: false, size: null, kind: null, error: 'write_failed' };
      }
      const piece = Buffer.from(String(body.data_base64), 'base64');
      const prev = body.append ? (files.get(String(body.path)) ?? Buffer.alloc(0)) : Buffer.alloc(0);
      files.set(String(body.path), Buffer.concat([prev, piece]));
      return ok();
    }
    if (op === 'stat') {
      const f = files.get(String(body.path));
      return f
        ? ok({ kind: 'file', size: f.length + (opts.wrongSize ? 1 : 0) })
        : { status: 404, ok: false, size: null, kind: null, error: 'not_found' };
    }
    if (op === 'rename') {
      files.set(String(body.destination), files.get(String(body.source)));
      files.delete(String(body.source));
      return ok();
    }
    files.delete(String(body.path));
    return ok();
  };
  return { fs, files, calls };
}

const toBase64 = (b) => Buffer.from(b).toString('base64');
const target = uploadTarget('Cafe Report Q3 (final).csv', 7, 'ab12', '0f9e8d7c-1111-2222-3333-444455556666');

test('uploadTarget and isUploadPath enforce flat workspace/user/files paths', () => {
  assert.equal(target.final, 'workspace/user/files/Cafe_Report_Q3__final__7_ab12.csv');
  assert.equal(target.part, 'workspace/user/files/.upload-0f9e8d7c-1111-2222-3333-444455556666.part');
  assert.equal(isUploadPath(target.final), true);
  assert.equal(isUploadPath('/workspace/user/files/a.csv'), false);
  assert.equal(isUploadPath('workspace/user/files/../secret'), false);
  assert.equal(isUploadPath('workspace/user/files/sub/a.csv'), false);
  assert.equal(isUploadPath('workspace/other/a.csv'), false);
  assert.match(uploadTarget('..', 0, 'zz', 'u').final, /^workspace\/user\/files\/[A-Za-z0-9._-]+$/);
});

test('fsBodyAllowed permits only write/stat/rename/delete on valid upload paths', () => {
  assert.equal(fsBodyAllowed('write', { path: target.part, data_base64: '' }), true);
  assert.equal(fsBodyAllowed('rename', { source: target.part, destination: target.final }), true);
  assert.equal(fsBodyAllowed('rename', { source: target.part, destination: 'workspace/user/x.csv' }), false);
  assert.equal(fsBodyAllowed('read', { path: target.part }), false);
  assert.equal(fsBodyAllowed('delete', { path: 'workspace/user/files/../../etc' }), false);
  assert.equal(fsBodyAllowed('stat', null), false);
});

test('uploadToWorkspace streams 5 MiB in 512 KiB chunks, verifies stat, and renames atomically', async () => {
  const data = new Uint8Array(5 * 1024 * 1024).map((_, i) => (i * 31) % 251);
  const m = memFs();
  const progress = [];
  const out = await uploadToWorkspace(
    { fs: m.fs, toBase64, onProgress: (n) => progress.push(n) },
    data,
    target
  );
  assert.equal(out, target.final);
  const writes = m.calls.filter((c) => c.op === 'write');
  assert.equal(writes.length, 10);
  assert.deepEqual(
    writes.map((w) => [w.body.overwrite, w.body.append, w.body.create_parent]),
    [[true, false, true], ...Array(9).fill([false, true, false])]
  );
  assert.ok(writes.every((w) => w.body.path === target.part));
  assert.deepEqual(m.calls.map((c) => c.op).slice(-2), ['stat', 'rename']);
  assert.equal(Buffer.compare(m.files.get(target.final), Buffer.from(data)), 0);
  assert.equal(m.files.has(target.part), false);
  assert.equal(progress.at(-1), data.length);
  assert.equal(UPLOAD_CHUNK_BYTES, 524_288);
});

test('uploadToWorkspace cleans up .part on failed chunk, size mismatch, or AbortSignal', async () => {
  const data = new Uint8Array(3 * 1024 * 1024);
  const m1 = memFs({ failWriteAt: 2, failStatus: 413 });
  await assert.rejects(
    () => uploadToWorkspace({ fs: m1.fs, toBase64 }, data, target),
    (err) => err.step === 'write' && err.status === 413
  );
  assert.deepEqual(m1.calls.map((c) => c.op), ['write', 'write', 'write', 'delete']);
  assert.equal(m1.files.size, 0);

  const m2 = memFs({ wrongSize: true });
  await assert.rejects(
    () => uploadToWorkspace({ fs: m2.fs, toBase64 }, data, target),
    (err) => err.step === 'size'
  );
  assert.equal(m2.calls.some((c) => c.op === 'rename'), false);
  assert.equal(m2.files.size, 0);

  const ctl = new AbortController();
  const m3 = memFs();
  const abortingFs = async (op, body) => {
    const r = await m3.fs(op, body);
    if (op === 'write') ctl.abort();
    return r;
  };
  await assert.rejects(
    () => uploadToWorkspace({ fs: abortingFs, toBase64, signal: ctl.signal }, new Uint8Array(2 * UPLOAD_CHUNK_BYTES + 1), target),
    /abort|cancel/i
  );
  assert.deepEqual(m3.calls.map((c) => c.op), ['write', 'delete']);
});

test('SendItem, FsResult, and normaliseFsReply enforce inline cap and upload path rules', () => {
  assert.equal(SendItem.safeParse({ type: 'file_ref', mime_type: 'text/csv', path: target.final, filename: 'a.csv' }).success, true);
  assert.equal(SendItem.safeParse({ type: 'file_ref', mime_type: 'text/csv', path: '/etc/passwd', filename: 'a.csv' }).success, false);
  assert.equal(SendItem.safeParse({ type: 'file_ref', mime_type: 'text/csv', path: 'workspace/user/files/../a.csv', filename: 'a.csv' }).success, false);

  const maxB64 = Math.ceil(INLINE_DOC_MAX_BYTES / 3) * 4;
  assert.equal(SendItem.safeParse({ type: 'file', mime_type: 'text/csv', data_base64: 'A'.repeat(maxB64), filename: 'a.csv' }).success, true);
  assert.equal(SendItem.safeParse({ type: 'file', mime_type: 'text/csv', data_base64: 'A'.repeat(maxB64 + 8), filename: 'a.csv' }).success, false);

  const okFs = FsResult.safeParse(normaliseFsReply(200, { ok: true, result: { path: '/workspace/user/files/x', kind: 'file', size: 11 } }));
  assert.equal(okFs.success, true);
  assert.equal(okFs.data.ok, true);
  assert.equal(okFs.data.size, 11);
  assert.equal(okFs.data.kind, 'file');

  const badFs = normaliseFsReply(400, { ok: false, error: { code: 'invalid_params', message: 'absolute paths are not allowed' } });
  assert.equal(badFs.ok, false);
  assert.equal(badFs.error, 'invalid_params absolute paths are not allowed');

  const timedOut = normaliseFsReply(null, null);
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error, 'timeout');
});

test('stripAttachmentMarkers strips only leading attachment marker lines in history', () => {
  const imgText = '[image:image/png workspace/user/media_library/image/ref-2efc2054cc43.png]\nEdit the attached image';
  const twoText = '[image:image/png workspace/user/media_library/image/a.png]\n[file:video/mp4 workspace/user/media_library/video/b.mp4]\nTrim video';
  assert.equal(stripAttachmentMarkers(imgText), 'Edit the attached image');
  assert.equal(stripAttachmentMarkers(twoText), 'Trim video');
  assert.equal(stripAttachmentMarkers('No attachments'), 'No attachments');
  assert.equal(stripAttachmentMarkers('Ask\n[file:text/csv x.csv]'), 'Ask\n[file:text/csv x.csv]');
  assert.equal(stripAttachmentMarkers('[file:text/csv x.csv]'), '[file:text/csv x.csv]');

  const h = normaliseHistory({
    result: {
      chat_events: [
        { event_name: 'message.user', display_text: imgText, display_text_ready: true },
        { event_name: 'message.assistant', display_text: 'Updated', display_text_ready: true }
      ]
    }
  });
  assert.equal(h.turns[0].user.text, imgText);
  assert.equal(h.turns[0].user.prompt, 'Edit the attached image');
});

test('FakeHttpChannel end-to-end covers upload, file_ref send/ack, subscribe/poll, filesOnly, history, cancel, fetch, probe, and serverDrop', async () => {
  FakeHttpChannel.sessions.clear();
  FakeHttpChannel.workspace.clear();

  const ch = new FakeHttpChannel('acc-upload', { ackDelayMs: 0, completeMs: 0 });
  assert.equal(ch.isOpen(), false);
  await ch.connect();
  assert.equal(ch.isOpen(), true);
  assert.equal(ch.cfg.connects, 1);

  // Upload file and verify stored bytes
  const payload = new Uint8Array(600_000).map((_, i) => (i * 13) % 251);
  const uploadedPath = await ch.uploadFile(payload, 'metrics.csv', new AbortController().signal);
  assert.equal(isUploadPath(uploadedPath), true);
  assert.equal(Buffer.compare(Buffer.from(FakeHttpChannel.uploaded('acc-upload', uploadedPath)), Buffer.from(payload)), 0);

  // Missing file_ref returns 400 ack
  const badStream = await ch.send('sess-missing', [
    { type: 'file_ref', mime_type: 'text/csv', path: 'workspace/user/files/missing.csv', filename: 'missing.csv' },
    { type: 'text', text: 'Summarize missing' }
  ]);
  const badAck = await ch.ack(badStream);
  assert.equal(badAck.done, true);
  assert.equal(badAck.status, 400);
  assert.equal(badAck.ack.ok, false);
  assert.equal(badAck.ack.error.code, 'file_not_found');

  // Valid file_ref send + ack + subscribe + poll + history markers + fetchFile
  const sid = '11111111-2222-3333-4444-555555555555';
  await ch.subscribe(sid);
  const okStream = await ch.send(sid, [
    { type: 'file_ref', mime_type: 'text/csv', path: uploadedPath, filename: 'metrics.csv' },
    { type: 'text', text: 'Generate an image from metrics' }
  ]);
  const okAck = await ch.ack(okStream);
  assert.equal(okAck.done, true);
  assert.equal(okAck.status, 200);
  assert.equal(okAck.ack.ok, true);
  assert.equal(okAck.ack.sessionId, sid);

  await new Promise((r) => setTimeout(r, 5));
  const polled = await ch.poll();
  assert.equal(polled.open, true);
  assert.deepEqual(polled.events.map((e) => e.kind), ['files', 'status']);
  const filePath = polled.events[0].files[0].path;

  const fetched = await ch.fetchFile(filePath, 1_000_000, new AbortController().signal);
  assert.equal(fetched.contentType, 'image/png');
  assert.ok(fetched.data.length > 0);
  await assert.rejects(() => ch.fetchFile(filePath, 2, new AbortController().signal), /too large/i);
  await assert.rejects(() => ch.fetchFile('/workspace/00000000/t9/0-none.png', 1000, new AbortController().signal), /not found/i);

  const hist = await ch.history(sid);
  assert.equal(hist.userMsgs, 1);
  assert.equal(hist.turns[0].user.prompt, 'Generate an image from metrics');
  assert.match(hist.turns[0].user.text, /^\[file:text\/csv workspace\/user\/files\//);

  // filesOnly turn completes via sessionState with no live status event
  const filesOnlySid = '22222222-2222-3333-4444-555555555555';
  const fo = new FakeHttpChannel('acc-fo', {
    ackDelayMs: 0,
    completeMs: 0,
    reply: () => ({ filesOnly: true, files: [{ name: 'run.bat', mime: 'text/plain', bytes: Buffer.from('@echo off\n') }] })
  });
  await fo.connect();
  await fo.subscribe(filesOnlySid);
  const foStream = await fo.send(filesOnlySid, [{ type: 'text', text: 'make run.bat' }]);
  assert.equal((await fo.ack(foStream)).ack.ok, true);
  await new Promise((r) => setTimeout(r, 5));
  const foPoll = await fo.poll();
  assert.equal(foPoll.events.length, 0);
  const foHist = await fo.history(filesOnlySid);
  assert.equal(foHist.turns[0].assistant, null);
  assert.equal(foHist.turns[0].status, null);
  assert.equal(foHist.turns[0].files.length, 1);
  const st = await fo.sessionState(filesOnlySid);
  assert.equal(st.status, 'completed');

  // cancelTurn records conversation id and respects cancelRefused
  assert.equal(await ch.cancelTurn(sid), true);
  assert.deepEqual(ch.cfg.cancelled, [sid]);
  ch.cfg.cancelRefused = true;
  assert.equal(await ch.cancelTurn(sid), false);

  // probe ok & scripted failure
  assert.deepEqual(await ch.probe(), { ok: true, reason: null, message: '' });
  ch.cfg.script = [{ phase: 'probe', error: 'needs_login' }];
  assert.equal((await ch.probe()).reason, 'needs_login');

  // serverDrop detected by checkOpen
  ch.cfg.serverDrop = true;
  assert.equal(ch.isOpen(), true);
  assert.equal(await ch.checkOpen(), false);
  assert.equal(ch.isOpen(), false);
});
