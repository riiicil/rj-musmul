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
const { BlobError, BlobStore, sha256Hex } = require('../../electron/dist/workforce/blobs.js');
const {
  ARCHIVE_MANIFEST,
  SNAPSHOT_KEEP_NEWEST,
  listSkills,
  readSkillFrontMatter,
  snapshotsToPrune
} = require('../../electron/dist/workforce/employeeRules.js');
const { EmployeeStore } = require('../../electron/dist/workforce/employeeStore.js');
const { EmployeeService } = require('../../electron/dist/workforce/employeeService.js');
const { MuseFiles } = require('../../electron/dist/workforce/museFiles.js');
const { TaskService } = require('../../electron/dist/workforce/taskService.js');
const { PROFILE_WRITE_CHUNK } = require('../../electron/dist/workforce/profileScope.js');
const { makeZip } = require('../../electron/dist/workforce/zip.js');

const utf8 = (s) => new Uint8Array(Buffer.from(s, 'utf8'));

function createHarness() {
  FakeHttpChannel.museFs.clear();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-emp-'));
  const opened = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'bak'));
  const store = new EmployeeStore(opened.db);
  const blobs = new BlobStore(path.join(dir, 'employees'));
  const accounts = new Map();
  const channels = new Map();
  const events = [];
  let now = 1_700_000_000_000;

  const getChannel = (id) => {
    let ch = channels.get(id);
    if (!ch) {
      ch = new FakeHttpChannel(id, {});
      channels.set(id, ch);
    }
    return ch;
  };

  const host = {
    now: () => now,
    accounts: () => [...accounts.values()],
    account: (id) => accounts.get(id) ?? null,
    files: (id, opts) => new MuseFiles(getChannel(id), { retryDelaysMs: [0, 0], wake: opts?.wake }),
    channelOpen: (id) => getChannel(id).isOpen(),
    hold: () => ({ release: () => undefined, signal: new AbortController().signal }),
    emit: (type, payload) => events.push({ type, payload }),
    log: () => undefined
  };

  const service = new EmployeeService(store, blobs, host, {
    afterTurnSyncMs: 1000,
    periodicSyncMs: 60_000
  });
  const tasks = new TaskService(store, service, {
    now: () => now,
    account: (id) => accounts.get(id) ?? null,
    job: () => null,
    assets: () => [],
    createChatJob: () => 'unused',
    cancelJob: () => undefined,
    emit: (type, payload) => events.push({ type, payload }),
    log: () => undefined
  });

  return {
    dir,
    db: opened.db,
    store,
    blobs,
    accounts,
    channels,
    getChannel,
    service,
    tasks,
    events,
    tickTime: (ms) => {
      now += ms;
    },
    setNow: (t) => {
      now = t;
    },
    cleanup: () => {
      tasks.stop();
      service.stop();
      opened.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('BlobStore enforces ID/hash safety, write-once integrity check, GC, and removal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-blob-'));
  try {
    const blobs = new BlobStore(dir);
    assert.throws(() => blobs.employeeDir('../escape'), BlobError);
    assert.throws(() => blobs.employeeDir('not-an-employee'), BlobError);
    assert.throws(() => blobs.get('em_abc', 'bad-hash'), BlobError);

    const a = blobs.put('em_test-1', utf8('hello world'));
    const b = blobs.put('em_test-1', utf8('second file'));
    assert.equal(blobs.has('em_test-1', a.sha256), true);
    assert.equal(blobs.get('em_test-1', a.sha256).toString('utf8'), 'hello world');
    assert.equal(blobs.usage('em_test-1'), a.size + b.size);

    // Stale temp file and unreferenced blob are removed by collect()
    const blobDir = path.join(dir, 'em_test-1', 'blobs');
    fs.writeFileSync(path.join(blobDir, 'leftover.tmp'), 'tmp');
    assert.equal(blobs.collect('em_test-1', [a.sha256]), 1);
    assert.deepEqual(blobs.list('em_test-1'), [a.sha256]);
    assert.equal(fs.existsSync(path.join(blobDir, 'leftover.tmp')), false);

    // Corrupt blob throws BlobError on read
    fs.writeFileSync(path.join(blobDir, a.sha256), 'tampered!');
    assert.throws(() => blobs.get('em_test-1', a.sha256), BlobError);

    blobs.removeEmployee('em_test-1');
    assert.equal(fs.existsSync(path.join(dir, 'em_test-1')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EmployeeService supports create, update, resolve, remove with confirmation and task cancellation', () => {
  const h = createHarness();
  try {
    const emp = h.service.create({ name: 'Content Writer', description: 'Drafts posts' });
    assert.equal(emp.handle, 'content-writer');
    assert.equal(emp.status, 'needs_account');

    assert.throws(() => h.service.create({ name: 'content writer' }), /already exists/i);
    const updated = h.service.update(emp.id, { name: 'Senior Writer', autoSwap: true });
    assert.equal(updated.name, 'Senior Writer');
    assert.equal(updated.autoSwap, true);
    assert.equal(h.service.resolve(emp.id)?.id, emp.id);
    assert.equal(h.service.resolve('content-writer')?.id, emp.id);
    assert.equal(h.service.resolve('SENIOR WRITER')?.id, emp.id);

    const task = h.tasks.assign({ employee: emp.id, prompt: 'Draft announcement' });
    assert.equal(h.tasks.get(task.code).state, 'queued');

    assert.throws(() => h.service.remove(emp.id, 'wrong name'), /exact employee name/i);
    h.blobs.put(emp.id, utf8('profile data'));
    h.service.remove(emp.id, 'Senior Writer');

    assert.throws(() => h.service.get(emp.id), /not found/i);
    assert.equal(h.tasks.get(task.code).state, 'cancelled');
    assert.equal(fs.existsSync(h.blobs.employeeDir(emp.id)), false);
  } finally {
    h.cleanup();
  }
});

test('createFromAccount, incremental sync, writeFile with lost-chunk restart, restore, and skills', async () => {
  const h = createHarness();
  try {
    h.accounts.set('acc-1', { id: 'acc-1', alias: 'Alpha', state: 'ready', lastActiveAt: 100 });
    const rfs = FakeHttpChannel.fsOf('acc-1');
    rfs.seed('IDENTITY.md', '# Writer\n');
    rfs.seed('SOUL.md', 'Direct tone.\n');
    rfs.seed('memory/2026-12-01.md', 'Note 1\n', 5000);
    rfs.seed(
      'workspace/custom-skills/blog-writer/SKILL.md',
      '---\nname: "Blog Writer"\ndescription: >\n  Writes structured\n  blog articles.\n---\n# Body\n',
      6000
    );

    const emp = await h.service.createFromAccount({ name: 'Alice', accountId: 'acc-1' });
    assert.equal(emp.accountId, 'acc-1');
    assert.equal(emp.fileCount, 4);
    assert.equal(emp.status, 'idle');

    const skills = h.service.skills(emp.id);
    assert.equal(skills.length, 1);
    assert.equal(skills[0].name, 'Blog Writer');
    assert.equal(skills[0].description, 'Writes structured blog articles.');
    assert.deepEqual(readSkillFrontMatter('no frontmatter'), { name: null, description: null });
    assert.equal(
      listSkills(['workspace/custom-skills/no-skill-md/notes.txt'], () => null).length,
      0
    );

    // Unchanged sync reads only home files (2) and skips memory/skills; creates no new snapshot
    const snapsBefore = h.service.snapshots(emp.id).length;
    const syncUnchanged = await h.service.sync(emp.id);
    assert.equal(syncUnchanged.changed, false);
    assert.equal(syncUnchanged.read, 2);
    assert.equal(syncUnchanged.snapshotId, null);
    assert.equal(h.service.snapshots(emp.id).length, snapsBefore);

    // Mutate memory file with new mtime and sync again
    const firstSnapId = h.service.snapshots(emp.id)[0].id;
    rfs.seed('memory/2026-12-01.md', 'Note 1 updated\n', 7000);
    const syncChanged = await h.service.sync(emp.id);
    assert.equal(syncChanged.changed, true);
    assert.equal(syncChanged.changedFiles, 1);
    assert.ok(syncChanged.snapshotId);

    // Chunked write (> 256 KiB) with lost answer on 2nd chunk restarts cleanly from offset 0
    const large = new Uint8Array(PROFILE_WRITE_CHUNK + 123);
    for (let i = 0; i < large.length; i++) large[i] = (i * 31) & 0xff;
    rfs.faults.push({ route: 'write', path: 'memory/large.bin', append: true, lost: true });
    await h.service.writeFile(emp.id, 'memory/large.bin', large);
    assert.equal(sha256Hex(rfs.get('memory/large.bin')), sha256Hex(large));
    assert.equal(h.service.readFile(emp.id, 'memory/large.bin').sha256, sha256Hex(large));

    // Restore first snapshot cleans memory/large.bin and restores original memory/2026-12-01.md
    await h.service.restore(emp.id, firstSnapId);
    assert.equal(rfs.get('memory/large.bin'), undefined);
    assert.equal(rfs.text('memory/2026-12-01.md'), 'Note 1\n');
    const detail = h.service.detail(emp.id);
    assert.equal(detail.cards.find((c) => c.path === 'IDENTITY.md')?.exists, true);
  } finally {
    h.cleanup();
  }
});

test('30-snapshot retention, daily keep, pinned swap protection, and periodic wake:false sync', async () => {
  const h = createHarness();
  try {
    const emp = h.service.create({ name: 'Retention Bot' });
    const dayMs = 24 * 60 * 60 * 1000;
    const now = Date.UTC(2026, 11, 26, 12, 0, 0);
    const metas = [];
    for (let i = 0; i < 40; i++) {
      metas.push({
        id: `sn_${String(i).padStart(2, '0')}`,
        createdAt: now - i * 60_000,
        pinned: i === 38
      });
    }
    const oldDaily = { id: 'sn_day20', createdAt: now - 20 * dayMs, pinned: false };
    const veryOld = { id: 'sn_day45', createdAt: now - 45 * dayMs, pinned: false };
    const pruned = snapshotsToPrune([...metas, oldDaily, veryOld], now);
    assert.ok(!pruned.includes('sn_38'), 'pinned snapshot must never be pruned');
    assert.ok(!pruned.includes('sn_day20'), 'newest daily snapshot within 30 days kept');
    assert.ok(pruned.includes('sn_day45'), 'snapshot older than 30 days pruned');
    assert.ok(pruned.length >= 40 - SNAPSHOT_KEEP_NEWEST);

    // Periodic tick with closed channel does NOT wake or open the channel
    h.accounts.set('acc-p', { id: 'acc-p', alias: 'Sleepy', state: 'ready', lastActiveAt: 1 });
    FakeHttpChannel.fsOf('acc-p').seed('IDENTITY.md', 'hi');
    await h.service.createFromAccount({ name: 'Sleeper', accountId: 'acc-p' });
    const ch = h.getChannel('acc-p');
    ch.close();
    assert.equal(ch.isOpen(), false);
    h.tickTime(120_000);
    h.service.tick();
    await h.service.idle();
    assert.equal(ch.isOpen(), false);
    assert.equal(emp.name, 'Retention Bot');
  } finally {
    h.cleanup();
  }
});

test('ZIP export/import round-trip and strict rejection of tampered hash, zip-slip, and undeclared files', async () => {
  const h = createHarness();
  try {
    const emp = h.service.create({ name: 'Archiver', description: 'Packaged role' });
    await h.service.writeFile(emp.id, 'IDENTITY.md', utf8('# Archiver\n'));
    await h.service.writeFile(emp.id, 'memory/notes.md', utf8('Saved knowledge.\n'));

    const exported = await h.service.exportZip(emp.id);
    assert.equal(exported.files, 2);
    assert.ok(exported.fileName.endsWith('.zip'));

    const imported = h.service.importZip(exported.bytes);
    assert.equal(imported.name, 'Archiver (2)');
    assert.equal(imported.accountId, null);
    assert.equal(imported.fileCount, 2);
    assert.equal(
      h.service.readFile(imported.id, 'memory/notes.md').bytes.toString('utf8'),
      'Saved knowledge.\n'
    );

    // Tampered hash rejected
    const badHashManifest = JSON.stringify({
      format: 1,
      app: 'rj-musmul',
      name: 'Bad Hash',
      description: '',
      files: [{ path: 'IDENTITY.md', sha256: '0'.repeat(64), size: 3 }]
    });
    const badHashZip = makeZip([
      { name: ARCHIVE_MANIFEST, data: utf8(badHashManifest) },
      { name: 'files/IDENTITY.md', data: utf8('abc') }
    ]);
    assert.throws(() => h.service.importZip(badHashZip), /hash mismatch/i);

    // Zip-slip rejected
    const slipZip = makeZip([
      { name: ARCHIVE_MANIFEST, data: utf8(badHashManifest) },
      { name: '../evil.txt', data: utf8('x') }
    ]);
    assert.throws(() => h.service.importZip(slipZip), /unsafe entry path/i);

    // Undeclared file rejected
    const validSha = sha256Hex(utf8('abc'));
    const extraManifest = JSON.stringify({
      format: 1,
      app: 'rj-musmul',
      name: 'Extra File',
      description: '',
      files: [{ path: 'IDENTITY.md', sha256: validSha, size: 3 }]
    });
    const extraZip = makeZip([
      { name: ARCHIVE_MANIFEST, data: utf8(extraManifest) },
      { name: 'files/IDENTITY.md', data: utf8('abc') },
      { name: 'files/memory/sneaky.md', data: utf8('nope') }
    ]);
    assert.throws(() => h.service.importZip(extraZip), /undeclared file/i);

    // Invalid manifest rejected
    const badManifestZip = makeZip([{ name: ARCHIVE_MANIFEST, data: utf8('{not-json') }]);
    assert.throws(() => h.service.importZip(badManifestZip), /could not be parsed/i);
  } finally {
    h.cleanup();
  }
});

test('detach and accountRemoved leave remote Muse files untouched', async () => {
  const h = createHarness();
  try {
    h.accounts.set('acc-d', { id: 'acc-d', alias: 'Delta', state: 'ready', lastActiveAt: 1 });
    const rfs = FakeHttpChannel.fsOf('acc-d');
    rfs.seed('IDENTITY.md', 'Keep me on Muse');
    const emp = await h.service.createFromAccount({ name: 'Detacher', accountId: 'acc-d' });

    const detached = await h.service.detach(emp.id);
    assert.equal(detached.accountId, null);
    assert.equal(rfs.text('IDENTITY.md'), 'Keep me on Muse');

    const emp2 = await h.service.createFromAccount({ name: 'Removed Acc', accountId: 'acc-d' });
    h.service.accountRemoved('acc-d', 'Delta');
    assert.equal(h.service.get(emp2.id).accountId, null);
    assert.equal(rfs.text('IDENTITY.md'), 'Keep me on Muse');
  } finally {
    h.cleanup();
  }
});

test('looseReady rejects proxy_error with actionable route-blocked message', async () => {
  const h = createHarness();
  try {
    h.accounts.set('acc-blocked', {
      id: 'acc-blocked',
      alias: 'Blocked',
      state: 'proxy_error',
      lastActiveAt: 1
    });
    h.accounts.set('acc-login', {
      id: 'acc-login',
      alias: 'Login',
      state: 'needs_login',
      lastActiveAt: 1
    });
    await assert.rejects(
      () => h.service.createFromAccount({ name: 'BlockedEmp', accountId: 'acc-blocked' }),
      (err) => {
        assert.equal(err.code, 'account');
        assert.equal(err.message, 'Account route is blocked. Connect the VPN/proxy first.');
        return true;
      }
    );
    await assert.rejects(
      () => h.service.createFromAccount({ name: 'LoginEmp', accountId: 'acc-login' }),
      (err) => {
        assert.equal(err.code, 'account');
        assert.equal(err.message, 'Destination account is not ready.');
        return true;
      }
    );
  } finally {
    h.cleanup();
  }
});

test('holdEmployee and useChannel are acquired and released across adopt, sync, write, and restore', async () => {
  FakeHttpChannel.museFs.clear();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-emp-hold-'));
  const opened = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'bak'));
  const store = new EmployeeStore(opened.db);
  const blobs = new BlobStore(path.join(dir, 'employees'));
  const accounts = new Map();
  const channels = new Map();
  const heldEvents = [];
  const activeHolds = new Map();
  const channelRefs = new Map();

  const getChannel = (id) => {
    let ch = channels.get(id);
    if (!ch) {
      ch = new FakeHttpChannel(id, {});
      channels.set(id, ch);
    }
    return ch;
  };

  const service = new EmployeeService(store, blobs, {
    now: () => 1_700_000_000_000,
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
    hold: () => null,
    holdEmployee: (id, label) => {
      if (activeHolds.has(id)) return null;
      const ac = new AbortController();
      activeHolds.set(id, ac);
      heldEvents.push({ phase: 'acquire', id, label });
      return {
        signal: ac.signal,
        release: () => {
          activeHolds.delete(id);
          heldEvents.push({ phase: 'release', id, label });
        }
      };
    },
    emit: () => undefined,
    log: () => undefined
  });

  try {
    accounts.set('acc-h', { id: 'acc-h', alias: 'Held', state: 'ready', lastActiveAt: 1 });
    FakeHttpChannel.fsOf('acc-h').seed('IDENTITY.md', '# Held\n');

    const emp = await service.createFromAccount({ name: 'Holder', accountId: 'acc-h' });
    const snapId = service.snapshots(emp.id)[0].id;
    await service.sync(emp.id);
    await service.writeFile(emp.id, 'memory/note.md', utf8('hello'));
    await service.restore(emp.id, snapId);

    assert.deepEqual(
      heldEvents.map((e) => `${e.phase}:${e.label}`),
      [
        'acquire:employee-adopt',
        'release:employee-adopt',
        'acquire:employee-sync',
        'release:employee-sync',
        'acquire:employee-write',
        'release:employee-write',
        'acquire:employee-restore',
        'release:employee-restore'
      ]
    );
    assert.equal(activeHolds.size, 0);
    assert.equal(channelRefs.size, 0);

    // When holdEmployee returns null, adopt/sync/write/restore refuse with busy
    activeHolds.set('acc-h', new AbortController());
    await assert.rejects(() => service.sync(emp.id), (err) => err.code === 'busy');
    await assert.rejects(
      () => service.writeFile(emp.id, 'memory/blocked.md', utf8('nope')),
      (err) => err.code === 'busy'
    );
    await assert.rejects(() => service.restore(emp.id, snapId), (err) => err.code === 'busy');
    activeHolds.clear();
  } finally {
    service.stop();
    opened.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createFromAccount aborts cleanly on lease abort or deleted account with no ghost row or orphan blobs', async () => {
  FakeHttpChannel.museFs.clear();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-emp-adopt-'));
  const opened = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'bak'));
  const store = new EmployeeStore(opened.db);
  const blobs = new BlobStore(path.join(dir, 'employees'));
  const accounts = new Map();
  let holdController = null;
  let onRead = null;

  const service = new EmployeeService(store, blobs, {
    now: () => 1_700_000_000_000,
    accounts: () => [...accounts.values()],
    account: (id) => accounts.get(id) ?? null,
    files: () => ({
      tree: async () => ({
        files: [{ path: 'IDENTITY.md', size: 5, mtime: 1 }],
        dirs: [],
        keeps: [],
        skipped: []
      }),
      readEach: async (paths, signal, cb) => {
        for (const p of paths) {
          onRead?.(p, signal);
          if (signal.aborted) {
            const err = new Error('Cancelled.');
            err.name = 'MuseFilesError';
            throw err;
          }
          cb(p, utf8('hello'));
        }
      }
    }),
    channelOpen: () => true,
    hold: () => null,
    holdEmployee: () => {
      holdController = new AbortController();
      return { signal: holdController.signal, release: () => undefined };
    },
    emit: () => undefined,
    log: () => undefined
  });

  try {
    // Case 1: lease abort signal fires mid-pullProfile
    accounts.set('acc-1', { id: 'acc-1', alias: 'One', state: 'ready', lastActiveAt: 1 });
    onRead = () => {
      accounts.delete('acc-1');
      holdController.abort();
    };
    await assert.rejects(() =>
      service.createFromAccount({ name: 'Ghost1', accountId: 'acc-1' })
    );
    assert.equal(store.listEmployees().length, 0);
    assert.deepEqual(blobs.listEmployeeIds(), []);

    // Case 2: account disappears before final tx() commit
    accounts.set('acc-2', { id: 'acc-2', alias: 'Two', state: 'ready', lastActiveAt: 1 });
    onRead = () => {
      accounts.delete('acc-2');
    };
    await assert.rejects(
      () => service.createFromAccount({ name: 'Ghost2', accountId: 'acc-2' }),
      (err) => {
        assert.equal(err.code, 'not_found');
        assert.equal(err.message, 'Account was deleted during adoption.');
        return true;
      }
    );
    assert.equal(store.listEmployees().length, 0);
    assert.deepEqual(blobs.listEmployeeIds(), []);
  } finally {
    service.stop();
    opened.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('recover sweeps orphan blob directories while preserving blank and attached employees', async () => {
  const h = createHarness();
  try {
    const blank = h.service.create({ name: 'Blank Emp' });
    h.blobs.put(blank.id, utf8('blank blob'));

    h.accounts.set('acc-a', { id: 'acc-a', alias: 'Attached', state: 'ready', lastActiveAt: 1 });
    FakeHttpChannel.fsOf('acc-a').seed('IDENTITY.md', '# Attached\n');
    const attached = await h.service.createFromAccount({ name: 'Attached Emp', accountId: 'acc-a' });

    const orphanId = 'em_00000000-0000-0000-0000-00000000dead';
    h.blobs.put(orphanId, utf8('orphan data'));
    const strayDir = path.join(h.dir, 'employees', 'not-an-employee-dir');
    fs.mkdirSync(strayDir, { recursive: true });

    h.service.recover();

    assert.equal(fs.existsSync(h.blobs.employeeDir(orphanId)), false);
    assert.equal(fs.existsSync(h.blobs.employeeDir(blank.id)), true);
    assert.equal(fs.existsSync(h.blobs.employeeDir(attached.id)), true);
    assert.equal(fs.existsSync(strayDir), true);
    assert.equal(h.service.get(blank.id).name, 'Blank Emp');
    assert.equal(h.service.get(attached.id).accountId, 'acc-a');
  } finally {
    h.cleanup();
  }
});

test('readFileOptional returns structured missing/existing results and validates paths and blobs', async () => {
  const h = createHarness();
  try {
    const emp = h.service.create({ name: 'Optional Reader' });
    await h.service.writeFile(emp.id, 'IDENTITY.md', utf8('# Reader\n'));

    const missing = h.service.readFileOptional(emp.id, 'memory/missing.md');
    assert.deepEqual(missing, {
      exists: false,
      path: 'memory/missing.md',
      bytes: null,
      sha256: null,
      size: 0
    });

    const missingConfig = h.service.readFileOptional(emp.id, 'config/home.yaml');
    assert.equal(missingConfig.exists, false);
    assert.equal(missingConfig.path, 'config/home.yaml');

    const present = h.service.readFileOptional(emp.id, 'IDENTITY.md');
    assert.equal(present.exists, true);
    assert.equal(present.path, 'IDENTITY.md');
    assert.equal(present.bytes.toString('utf8'), '# Reader\n');
    assert.equal(present.size, 9);
    assert.equal(present.sha256, sha256Hex(utf8('# Reader\n')));

    assert.throws(
      () => h.service.readFileOptional('em_missing', 'IDENTITY.md'),
      (err) => err.code === 'not_found'
    );
    assert.throws(
      () => h.service.readFileOptional(emp.id, '../etc/passwd'),
      (err) => err.code === 'invalid'
    );
    assert.throws(
      () => h.service.readFileOptional(emp.id, ''),
      (err) => err.code === 'invalid'
    );
    assert.throws(
      () => h.service.readFileOptional(emp.id, 'workspace/user/private.txt'),
      (err) => err.code === 'invalid'
    );

    // Missing blob bytes still throw even in readFileOptional
    h.blobs.remove(emp.id, present.sha256);
    assert.throws(
      () => h.service.readFileOptional(emp.id, 'IDENTITY.md'),
      (err) => err.code === 'invalid'
    );
  } finally {
    h.cleanup();
  }
});

test('K37-06: detach creates cold local snapshot and preserves syncError when live backup fails', async () => {
  FakeHttpChannel.museFs.clear();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-emp-detach-'));
  const opened = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'bak'));
  const store = new EmployeeStore(opened.db);
  const blobs = new BlobStore(path.join(dir, 'employees'));
  const accounts = new Map([
    ['acc-d', { id: 'acc-d', alias: 'Delta', state: 'ready', lastActiveAt: 1 }]
  ]);
  const logs = [];
  let now = 1_700_000_000_000;
  let blockLiveSync = false;

  const service = new EmployeeService(store, blobs, {
    now: () => now,
    accounts: () => [...accounts.values()],
    account: (id) => accounts.get(id) ?? null,
    files: (id) => {
      if (blockLiveSync) {
        return {
          tree: async () => {
            throw new Error('Route is blocked.');
          },
          readEach: async () => undefined
        };
      }
      return new MuseFiles(new FakeHttpChannel(id, {}), { retryDelaysMs: [0, 0] });
    },
    channelOpen: () => !blockLiveSync,
    hold: () => ({ release: () => undefined, signal: new AbortController().signal }),
    emit: () => undefined,
    log: (level, scope, msg, data) => logs.push({ level, scope, msg, data })
  });

  try {
    const rfs = FakeHttpChannel.fsOf('acc-d');
    rfs.seed('IDENTITY.md', '# Delta Identity\n');
    rfs.seed('SOUL.md', '# Delta Soul\n');
    const emp = await service.createFromAccount({ name: 'Cold Detacher', accountId: 'acc-d' });
    const beforeSnaps = store.listSnapshots(emp.id);
    assert.equal(beforeSnaps.length, 1);

    blockLiveSync = true;
    now += 5000;
    const detached = await service.detach(emp.id);
    assert.equal(detached.accountId, null);
    assert.ok(detached.syncError, 'syncError must be preserved when pre-detach live backup fails');
    assert.ok(
      typeof detached.syncErrorAt === 'number' && detached.syncErrorAt > 0,
      'syncErrorAt must be preserved when pre-detach live backup fails'
    );

    const afterSnaps = store.listSnapshots(emp.id);
    assert.equal(afterSnaps.length, 2, 'cold local detach snapshot must be created');
    assert.equal(afterSnaps[0].reason, 'Before detaching account');
    assert.equal(afterSnaps[0].fileCount, 2);

    const warnLog = logs.find(
      (entry) => entry.level === 'warn' && entry.msg === 'final backup before detach failed'
    );
    assert.ok(warnLog, 'detach must log a warning when live pre-detach backup fails');
    assert.equal(warnLog.data?.coldSnapshotId, afterSnaps[0].id);
  } finally {
    service.stop();
    opened.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
