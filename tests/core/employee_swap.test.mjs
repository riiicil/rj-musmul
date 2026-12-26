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
const { BlobStore } = require('../../electron/dist/workforce/blobs.js');
const {
  pickLooseAccount,
  swapTrigger
} = require('../../electron/dist/workforce/employeeRules.js');
const { EmployeeStore } = require('../../electron/dist/workforce/employeeStore.js');
const { EmployeeService } = require('../../electron/dist/workforce/employeeService.js');
const { AccountLeaseCoordinator } = require('../../electron/dist/workforce/lease.js');
const { MuseFiles } = require('../../electron/dist/workforce/museFiles.js');

function createHarness() {
  FakeHttpChannel.museFs.clear();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-swap-'));
  const opened = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'bak'));
  const store = new EmployeeStore(opened.db);
  const blobs = new BlobStore(path.join(dir, 'employees'));
  const leases = new AccountLeaseCoordinator();
  const accounts = new Map();
  const channels = new Map();
  const holdLog = [];
  const channelRefs = new Map();
  let now = 1_700_000_000_000;

  const getChannel = (id) => {
    let ch = channels.get(id);
    if (!ch) {
      ch = new FakeHttpChannel(id, {});
      channels.set(id, ch);
    }
    return ch;
  };

  const service = new EmployeeService(store, blobs, {
    now: () => now,
    accounts: () => [...accounts.values()],
    account: (id) => accounts.get(id) ?? null,
    files: (id, opts) => new MuseFiles(getChannel(id), { retryDelaysMs: [0, 0], wake: opts?.wake }),
    channelOpen: (id) => getChannel(id).isOpen(),
    useChannel: (id) => {
      channelRefs.set(id, (channelRefs.get(id) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const next = (channelRefs.get(id) ?? 1) - 1;
        if (next <= 0) channelRefs.delete(id);
        else channelRefs.set(id, next);
      };
    },
    hold: (id) => {
      const h = leases.holdForSwap(id, { label: 'swap' });
      return h ? { release: () => h.release(), signal: h.signal } : null;
    },
    holdEmployee: (id, label) => {
      const h = leases.holdForEmployee(id, { label });
      if (!h) return null;
      holdLog.push({ phase: 'acquire', id, label });
      return {
        signal: h.signal,
        release: () => {
          holdLog.push({ phase: 'release', id, label });
          h.release();
        }
      };
    },
    emit: () => undefined,
    log: () => undefined
  });

  return {
    store,
    blobs,
    leases,
    accounts,
    holdLog,
    channelRefs,
    service,
    tickTime: (ms) => {
      now += ms;
    },
    cleanup: () => {
      service.stop();
      opened.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('previewSwap and 7-step verified swap work in merge and clean modes with AccountLease exclusivity', async () => {
  const h = createHarness();
  try {
    h.accounts.set('a1', { id: 'a1', alias: 'Src', state: 'ready', lastActiveAt: 100 });
    h.accounts.set('a2', { id: 'a2', alias: 'DstMerge', state: 'ready', lastActiveAt: 50 });
    h.accounts.set('a3', { id: 'a3', alias: 'DstClean', state: 'ready', lastActiveAt: 20 });

    const fs1 = FakeHttpChannel.fsOf('a1');
    fs1.seed('IDENTITY.md', 'Employee Identity');
    fs1.seed('memory/shared.md', 'Same content');
    fs1.seed('memory/emp.md', 'Employee note');

    const fs2 = FakeHttpChannel.fsOf('a2');
    fs2.seed('IDENTITY.md', 'Old Dst Identity');
    fs2.seed('memory/shared.md', 'Same content');
    fs2.seed('memory/extra.md', 'Extra kept in merge');

    const emp = await h.service.createFromAccount({ name: 'Swapper', accountId: 'a1' });

    const preview = await h.service.previewSwap(emp.id, 'a2', 'merge');
    assert.equal(preview.written, 2);
    assert.equal(preview.deleted, 0);
    assert.equal(preview.matched, 1);
    assert.equal(preview.kept, 1);
    assert.equal(h.leases.isBusy('a2'), false);
    assert.equal(h.channelRefs.size, 0);
    assert.deepEqual(
      h.holdLog.map((e) => `${e.phase}:${e.id}:${e.label}`),
      [
        'acquire:a1:employee-adopt',
        'release:a1:employee-adopt',
        'acquire:a2:swap-preview',
        'release:a2:swap-preview'
      ]
    );

    // Hold a job on a2 -> previewSwap and swap must refuse while destination is busy
    const busyJob = h.leases.holdForJob('a2', { label: 'busy-job' });
    assert.ok(busyJob);
    await assert.rejects(() => h.service.previewSwap(emp.id, 'a2', 'merge'), /busy/i);
    await assert.rejects(() => h.service.swap(emp.id, 'a2', { mode: 'merge' }), /busy/i);
    busyJob.release();

    // Merge swap succeeds (including inSwap doSync without self-deadlock) and releases lease
    h.holdLog.length = 0;
    const sw1 = await h.service.swap(emp.id, 'a2', { mode: 'merge' });
    assert.equal(sw1.state, 'done');
    assert.equal(sw1.step, 7);
    assert.equal(h.service.get(emp.id).accountId, 'a2');
    assert.equal(h.leases.isBusy('a1'), false);
    assert.equal(h.leases.isBusy('a2'), false);
    assert.equal(h.channelRefs.size, 0);
    assert.deepEqual(h.holdLog, []);
    assert.equal(fs2.text('IDENTITY.md'), 'Employee Identity');
    assert.equal(fs2.text('memory/emp.md'), 'Employee note');
    assert.equal(fs2.text('memory/extra.md'), 'Extra kept in merge');

    // Clean swap deletes destination extras in memory/
    const fs3 = FakeHttpChannel.fsOf('a3');
    fs3.seed('memory/stale.md', 'Should be deleted');
    fs3.seed('workspace/user/private.txt', 'Never touch user workspace');
    const previewClean = await h.service.previewSwap(emp.id, 'a3', 'clean');
    assert.deepEqual(previewClean.deletePaths, ['memory/stale.md']);

    const sw2 = await h.service.swap(emp.id, 'a3', { mode: 'clean' });
    assert.equal(sw2.state, 'done');
    assert.equal(h.service.get(emp.id).accountId, 'a3');
    assert.equal(fs3.get('memory/stale.md'), undefined);
    assert.equal(fs3.text('workspace/user/private.txt'), 'Never touch user workspace');
    assert.equal(fs3.text('IDENTITY.md'), 'Employee Identity');
  } finally {
    h.cleanup();
  }
});

test('mid-swap fault injection records failed step and supports retrySwap', async () => {
  const h = createHarness();
  try {
    h.accounts.set('s1', { id: 's1', alias: 'Src', state: 'ready', lastActiveAt: 10 });
    h.accounts.set('s2', { id: 's2', alias: 'Dst', state: 'ready', lastActiveAt: 5 });
    FakeHttpChannel.fsOf('s1').seed('IDENTITY.md', 'Mover');
    FakeHttpChannel.fsOf('s1').seed('memory/a.md', 'Data A');

    const emp = await h.service.createFromAccount({ name: 'Mover', accountId: 's1' });
    const dst = FakeHttpChannel.fsOf('s2');
    dst.faults.push({ route: 'write', path: 'memory/a.md', status: 403 });

    const failed = await h.service.swap(emp.id, 's2', { mode: 'clean' });
    assert.equal(failed.state, 'failed');
    assert.equal(failed.step, 4);
    assert.equal(failed.errorPath, 'memory/a.md');
    assert.equal(h.service.get(emp.id).accountId, 's1');
    assert.equal(h.leases.isBusy('s2'), false);

    // Retry succeeds cleanly
    const retried = await h.service.retrySwap(failed.id);
    assert.equal(retried.state, 'done');
    assert.equal(retried.step, 7);
    assert.equal(h.service.get(emp.id).accountId, 's2');
    assert.equal(dst.text('memory/a.md'), 'Data A');
  } finally {
    h.cleanup();
  }
});

test('undoSwap restores swap-touched files and preserves externally edited post-swap files', async () => {
  const h = createHarness();
  try {
    h.accounts.set('u1', { id: 'u1', alias: 'Src', state: 'ready', lastActiveAt: 10 });
    h.accounts.set('u2', { id: 'u2', alias: 'Dst', state: 'ready', lastActiveAt: 5 });
    FakeHttpChannel.fsOf('u1').seed('IDENTITY.md', 'New Identity');
    FakeHttpChannel.fsOf('u1').seed('memory/a.md', 'New A');
    FakeHttpChannel.fsOf('u1').seed('memory/b.md', 'New B');

    const dst = FakeHttpChannel.fsOf('u2');
    dst.seed('IDENTITY.md', 'Original Dst Identity');
    dst.seed('memory/a.md', 'Original A');
    dst.faults.push({ route: 'write', path: 'memory/b.md', status: 403 });

    const emp = await h.service.createFromAccount({ name: 'Undoer', accountId: 'u1' });
    const failed = await h.service.swap(emp.id, 'u2', { mode: 'clean' });
    assert.equal(failed.state, 'failed');
    assert.equal(dst.text('IDENTITY.md'), 'New Identity');
    assert.equal(dst.text('memory/a.md'), 'New A');

    // Simulate an external edit to memory/a.md after the failed swap
    dst.seed('memory/a.md', 'Edited externally after swap');

    const undone = await h.service.undoSwap(failed.id);
    assert.equal(undone.state, 'undone');
    assert.equal(dst.text('IDENTITY.md'), 'Original Dst Identity');
    assert.equal(dst.text('memory/a.md'), 'Edited externally after swap');
  } finally {
    h.cleanup();
  }
});

test('recover marks interrupted running swaps as failed', () => {
  const h = createHarness();
  try {
    const emp = h.service.create({ name: 'RecoverMe' });
    const sw = h.store.insertSwap(
      {
        employeeId: emp.id,
        fromAccountId: 'a1',
        fromAlias: 'A1',
        toAccountId: 'a2',
        toAlias: 'A2',
        mode: 'merge',
        reason: 'manual'
      },
      1000
    );
    assert.equal(sw.state, 'running');
    h.service.recover();
    const after = h.store.getSwap(sw.id);
    assert.equal(after.state, 'failed');
    assert.match(after.error, /App closed/i);
  } finally {
    h.cleanup();
  }
});

test('swapTrigger and autoSwap only fire on needs_login/limit_reached and pick oldest idle account', async () => {
  assert.equal(swapTrigger({ state: 'needs_login' }), 'needs_login');
  assert.equal(swapTrigger({ state: 'limit_reached' }), 'limit_reached');
  assert.equal(swapTrigger({ state: 'ready', quotaBlocked: true }), 'limit_reached');
  assert.equal(swapTrigger({ state: 'checkpoint' }), null);
  assert.equal(swapTrigger({ state: 'proxy_error' }), null);
  assert.equal(swapTrigger({ state: 'cooling_down' }), null);
  assert.equal(swapTrigger({ state: 'paused' }), null);

  const picked = pickLooseAccount(
    [
      { id: 'x1', alias: 'Zed', state: 'ready', lastActiveAt: 500 },
      { id: 'x2', alias: 'Alpha', state: 'ready', lastActiveAt: 100 },
      { id: 'x3', alias: 'Busy', state: 'ready', lastActiveAt: 1 }
    ],
    new Set(['x3'])
  );
  assert.equal(picked?.id, 'x2');

  const h = createHarness();
  try {
    h.accounts.set('src', { id: 'src', alias: 'Src', state: 'ready', lastActiveAt: 500 });
    h.accounts.set('spare1', { id: 'spare1', alias: 'Spare1', state: 'ready', lastActiveAt: 200 });
    h.accounts.set('spare2', { id: 'spare2', alias: 'Spare2', state: 'ready', lastActiveAt: 50 });
    FakeHttpChannel.fsOf('src').seed('IDENTITY.md', 'AutoSwapper');

    const emp = await h.service.createFromAccount({
      name: 'AutoSwapper',
      accountId: 'src',
      autoSwap: true
    });

    // Checkpoint must NOT trigger auto-swap
    h.accounts.set('src', { id: 'src', alias: 'Src', state: 'checkpoint', lastActiveAt: 500 });
    h.service.tick();
    await h.service.idle();
    assert.equal(h.service.get(emp.id).accountId, 'src');

    // needs_login triggers auto-swap to spare2 (oldest lastActiveAt)
    h.accounts.set('src', { id: 'src', alias: 'Src', state: 'needs_login', lastActiveAt: 500 });
    h.service.tick();
    await h.service.idle();
    assert.equal(h.service.get(emp.id).accountId, 'spare2');
    assert.equal(FakeHttpChannel.fsOf('spare2').text('IDENTITY.md'), 'AutoSwapper');
  } finally {
    h.cleanup();
  }
});
