import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

const {
  HOME_FILES,
  PROFILE_GROUPS,
  PROFILE_WRITE_CHUNK,
  checkProfileOp,
  checkRelPath,
  comparePaths,
  dirOf,
  inProfile,
  isDeletable,
  isRestorable,
  parentDirs,
  profileGroup,
  writePieces
} = require('../../electron/dist/workforce/profileScope.js');

const {
  KEEP_B64,
  KEEP_NAME,
  KEEP_SIZE,
  PFS_B64_MAX,
  PFS_LIST_MAX,
  normaliseList,
  normaliseStat,
  profileRawPath,
  runProfileFs,
  toMillis
} = require('../../electron/dist/gateway/profileFs.js');

const {
  FAKE_READ_NOTE,
  FakeMuseFs
} = require('../../electron/dist/gateway/fakeMuseFs.js');

const {
  FakeHttpChannel
} = require('../../electron/dist/gateway/fakeGateway.js');

const {
  AccountLeaseCoordinator
} = require('../../electron/dist/workforce/lease.js');

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const bytesOf = (s) => new Uint8Array(Buffer.from(s, 'utf8'));
const OUTSIDE = [
  'workspace/user/a.txt',
  '../x',
  '/etc/passwd',
  'memory/../../x',
  'config/workspace-state.json'
];

function setupAccount(id = 'acc-pfs') {
  FakeHttpChannel.museFs.clear();
  const fs = FakeHttpChannel.fsOf(id);
  const ch = new FakeHttpChannel(id, {});
  return { fs, ch };
}

test('profileScope validates paths, groups, writability, deletability, parentDirs, and writePieces', () => {
  assert.equal(HOME_FILES.length, 8);
  assert.deepEqual(PROFILE_GROUPS, ['home', 'memory', 'skills', 'config']);
  assert.equal(checkRelPath('').ok, false);
  assert.equal(checkRelPath('/abs').ok, false);
  assert.equal(checkRelPath('a\\b').ok, false);
  assert.equal(checkRelPath('a//b').ok, false);
  assert.equal(checkRelPath('a/./b').ok, false);
  assert.equal(checkRelPath('a/../b').ok, false);
  assert.equal(checkRelPath('a\u0000b').ok, false);
  assert.equal(checkRelPath('x'.repeat(513)).ok, false);
  assert.deepEqual(checkRelPath('memory/2026-12-01.md'), { ok: true, path: 'memory/2026-12-01.md' });

  assert.equal(profileGroup('SOUL.md'), 'home');
  assert.equal(profileGroup('memory/note.md'), 'memory');
  assert.equal(profileGroup('workspace/custom-skills/s1/SKILL.md'), 'skills');
  assert.equal(profileGroup('config/skills.yaml'), 'config');
  assert.equal(profileGroup('workspace/user/private.txt'), null);
  assert.equal(inProfile('SOUL.md'), true);
  assert.equal(inProfile('workspace/user/private.txt'), false);

  assert.equal(isRestorable('SOUL.md'), true);
  assert.equal(isRestorable('config/skills.yaml'), false);
  assert.equal(isDeletable('SOUL.md'), false);
  assert.equal(isDeletable('memory/a.md'), true);
  assert.equal(isDeletable('workspace/custom-skills/s/SKILL.md'), true);
  assert.equal(isDeletable('config/home.yaml'), false);

  assert.equal(checkProfileOp('list', '.').ok, true);
  assert.equal(checkProfileOp('write', 'config/home.yaml').ok, false);
  assert.equal(checkProfileOp('delete', 'IDENTITY.md').ok, false);
  assert.equal(checkProfileOp('mkdir', 'workspace/user').ok, false);
  assert.equal(checkProfileOp('mkdir', 'workspace').ok, true);

  assert.deepEqual(parentDirs('memory/a/b/c.md'), ['memory', 'memory/a', 'memory/a/b']);
  assert.equal(dirOf('SOUL.md'), '.');
  assert.equal(dirOf('memory/a/b.md'), 'memory/a');

  assert.deepEqual(writePieces(0), [{ offset: 0, length: 0, append: false }]);
  assert.deepEqual(writePieces(PROFILE_WRITE_CHUNK), [{ offset: 0, length: PROFILE_WRITE_CHUNK, append: false }]);
  assert.deepEqual(writePieces(PROFILE_WRITE_CHUNK + 1), [
    { offset: 0, length: PROFILE_WRITE_CHUNK, append: false },
    { offset: PROFILE_WRITE_CHUNK, length: 1, append: true }
  ]);
  assert.throws(() => writePieces(-1));
  assert.throws(() => writePieces(10, 0));

  assert.equal(comparePaths('a', 'b'), -1);
  assert.equal(comparePaths('b', 'a'), 1);
  assert.equal(comparePaths('a', 'a'), 0);
});

test('dual-gate path refusal produces zero FakeMuseFs calls across runProfileFs and FakeHttpChannel', async () => {
  const { fs, ch } = setupAccount();
  for (const p of OUTSIDE) {
    for (const op of ['list', 'stat', 'write', 'delete', 'mkdir', 'unkeep']) {
      const r = await runProfileFs(fs.json, op, { path: p, b64: '', append: false });
      assert.equal(r.ok, false, `${op} ${p}`);
      assert.equal(r.code, 'refused', `${op} ${p}`);
      assert.equal(r.status, null, `${op} ${p}`);
    }
    assert.equal(profileRawPath(p), null, p);
  }

  assert.equal((await runProfileFs(fs.json, 'rename', { path: 'memory/a.md' })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'read', { path: 'SOUL.md' })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'write', { path: 'config/skills.yaml', b64: '' })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'write', { path: 'memory', b64: '' })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'delete', { path: 'SOUL.md' })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'delete', { path: 'memory' })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'mkdir', { path: 'workspace/user' })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'list', { path: 'workspace' })).code, 'refused');

  // Invalid base64 or > 256 KiB piece refused
  assert.equal((await runProfileFs(fs.json, 'write', { path: 'memory/a.md', b64: 'not base64!' })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'write', { path: 'memory/a.md', b64: 'abc' })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'write', { path: 'memory/a.md', b64: 'A'.repeat(PFS_B64_MAX + 4) })).code, 'refused');
  assert.equal((await runProfileFs(fs.json, 'write', { path: 'memory/a.md' })).code, 'refused');
  assert.deepEqual(fs.calls, []);

  // FakeHttpChannel.profileRead also refuses outside paths before calling raw
  await ch.connect();
  for (const p of OUTSIDE) {
    await assert.rejects(() => ch.profileRead(p, 1000, new AbortController().signal));
  }
  assert.deepEqual(fs.called('raw'), []);
});

test('exact-byte /fs/raw bypasses /fs/read note and preserves CRLF, empty, all 256 bytes, accents, and &+#? names', async () => {
  const { fs, ch } = setupAccount();
  await ch.connect();

  const soul = '# SOUL\r\nVoice: calm, concise, direct.\r\n';
  fs.seed('SOUL.md', soul);
  const legacyRead = await fs.json('POST', '/fs/read', { path: 'SOUL.md' }, 1);
  assert.equal(legacyRead.data.content, FAKE_READ_NOTE + soul);
  fs.calls.length = 0;

  const gotSoul = await ch.profileRead('SOUL.md', 4096, new AbortController().signal);
  assert.equal(sha256Hex(gotSoul), sha256Hex(bytesOf(soul)));
  assert.deepEqual(fs.called('read'), []);
  assert.deepEqual(fs.called('raw'), ['SOUL.md']);

  const allBytes = new Uint8Array(256).map((_, i) => i);
  const samples = [
    ['IDENTITY.md', bytesOf('Role: Writer\nTone: crisp\n')],
    ['MEMORY.md', new Uint8Array(0)],
    ['memory/2026-12-04.md', bytesOf('line 1\r\nline 2\r\ncafe resume naive\r\n')],
    ['memory/bank/all-bytes.bin', allBytes],
    ['workspace/custom-skills/café-skill/SKILL.md', bytesOf('---\nname: Cafe Skill\n---\n')],
    ['memory/a&b+c#d?e.md', bytesOf('percent-encoded segment')],
    ['config/skills.yaml', bytesOf('skills: []\n')]
  ];
  for (const [p, b] of samples) fs.seed(p, b);
  for (const [p, b] of samples) {
    const got = await ch.profileRead(p, 4096, new AbortController().signal);
    assert.equal(got.length, b.length, p);
    assert.equal(sha256Hex(got), sha256Hex(b), p);
  }
  assert.deepEqual(fs.called('read'), []);
});

test('profileFs mkdir, unkeep (.rjmusmul-keep), single-level parent check, file-only delete, and fault injection', async () => {
  const { fs, ch } = setupAccount();
  assert.equal(KEEP_NAME, '.rjmusmul-keep');
  assert.equal(KEEP_SIZE, 9);
  assert.equal(Buffer.from(KEEP_B64, 'base64').toString('utf8'), 'rjmusmul\n');

  await ch.connect();
  fs.mkdirp('memory');

  // mkdir creates placeholder once, second call reports created: false
  const mk1 = await ch.profileFs('mkdir', { path: 'memory/bank' });
  assert.equal(mk1.ok, true);
  assert.equal(mk1.created, true);
  assert.equal(fs.isDir('memory/bank'), true);
  assert.equal(fs.text(`memory/bank/${KEEP_NAME}`), 'rjmusmul\n');
  const mk2 = await ch.profileFs('mkdir', { path: 'memory/bank' });
  assert.equal(mk2.ok, true);
  assert.equal(mk2.created, false);

  // Two missing levels refused before write (O-1)
  fs.calls.length = 0;
  const twoLvl = await ch.profileFs('mkdir', { path: 'memory/x/y' });
  assert.equal(twoLvl.ok, false);
  assert.equal(twoLvl.code, 'no_parent');
  assert.deepEqual(fs.called('write'), []);
  assert.equal(fs.isDir('memory/x'), false);

  // makeParent write allows 1 missing level, refuses 2 missing levels before write
  const oneLvlWrite = await ch.profileFs('write', { path: 'memory/new/a.md', b64: Buffer.from('ok').toString('base64'), append: false, makeParent: true });
  assert.equal(oneLvlWrite.ok, true);
  assert.equal(fs.text('memory/new/a.md'), 'ok');
  fs.calls.length = 0;
  const twoLvlWrite = await ch.profileFs('write', { path: 'memory/p/q/a.md', b64: Buffer.from('no').toString('base64'), append: false, makeParent: true });
  assert.equal(twoLvlWrite.ok, false);
  assert.equal(twoLvlWrite.code, 'no_parent');
  assert.deepEqual(fs.called('write'), []);

  // unkeep removes app placeholder only; user file of different size stays
  const uk = await ch.profileFs('unkeep', { path: 'memory/bank' });
  assert.equal(uk.ok, true);
  assert.equal(fs.get(`memory/bank/${KEEP_NAME}`), undefined);
  assert.equal(fs.isDir('memory/bank'), true);
  fs.seed(`memory/other/${KEEP_NAME}`, 'custom user file');
  const ukUser = await ch.profileFs('unkeep', { path: 'memory/other' });
  assert.equal(ukUser.ok, false);
  assert.equal(ukUser.code, 'not_file');
  assert.equal(fs.text(`memory/other/${KEEP_NAME}`), 'custom user file');

  // Folder delete is refused; dirDeletes stays empty
  fs.seed('memory/bank/world.md', 'x');
  const delDir = await ch.profileFs('delete', { path: 'memory/bank' });
  assert.equal(delDir.ok, false);
  assert.equal(delDir.code, 'not_file');
  assert.deepEqual(fs.dirDeletes, []);
  const delFile = await ch.profileFs('delete', { path: 'memory/bank/world.md' });
  assert.equal(delFile.ok, true);
  assert.equal(fs.get('memory/bank/world.md'), undefined);

  // Fault injection: 404, 409, timeout, lost
  assert.equal((await ch.profileFs('stat', { path: 'memory/missing.md' })).code, 'not_found');
  fs.faults.push({ route: 'write', path: 'memory/c.md', status: 409 });
  assert.equal((await ch.profileFs('write', { path: 'memory/c.md', b64: '', append: false })).code, 'exists');
  fs.faults.push({ route: 'stat', path: 'memory/c.md', status: null });
  assert.equal((await ch.profileFs('stat', { path: 'memory/c.md' })).code, 'timeout');
  fs.faults.push({ route: 'list', path: 'memory', lost: true });
  const lostReply = await ch.profileFs('list', { path: 'memory' });
  assert.equal(lostReply.code, 'lost');
  await assert.rejects(() => ch.profileFs('list', { path: 'memory' }), (e) => e.reason === 'stream_lost');

  // Pure normalisers
  assert.equal(toMillis(1_700_000_000), 1_700_000_000_000);
  assert.equal(toMillis('1700000000000'), 1_700_000_000_000);
  assert.equal(toMillis('bad'), null);
  assert.deepEqual(
    normaliseList({ entries: [{ name: 'ok.md', type: 'file', size: 3, mtime: 100 }, { name: 'a/b', type: 'file' }, { name: '..', type: 'dir' }] }),
    { entries: [{ name: 'ok.md', kind: 'file', size: 3, mtime: 100_000 }], tooMany: false }
  );
  assert.deepEqual(
    normaliseList({ entries: Array.from({ length: PFS_LIST_MAX + 1 }, (_, i) => ({ name: `f${i}`, type: 'file' })) }),
    { entries: [], tooMany: true }
  );
  assert.deepEqual(
    normaliseStat({ result: { kind: 'file', size: 42, modified_ms: 1_700_000_000_123 } }),
    { kind: 'file', size: 42, mtime: 1_700_000_000_123 }
  );
});

test('AccountLeaseCoordinator enforces job caps, exclusive write leases, deck pause, idempotency, onChange, and abort', () => {
  const coord = new AccountLeaseCoordinator();
  const events = [];
  const off = coord.onChange((summary) => events.push({ ...summary }));

  // Default job concurrency cap = 10
  const jobs = [];
  for (let i = 0; i < 10; i++) {
    const h = coord.holdForJob('a1', { label: `job-${i}` });
    assert.ok(h, `job ${i} should acquire`);
    jobs.push(h);
  }
  assert.equal(coord.holdForJob('a1', { label: 'job-10' }), null);
  assert.equal(coord.getSummary('a1').activeJobs, 10);
  assert.equal(coord.hasWriteLease('a1'), false);
  assert.equal(coord.isBusy('a1'), true);

  // Idempotent release does not double-decrement or emit duplicate notification
  const countBefore = events.length;
  jobs[0].release();
  assert.equal(jobs[0].isReleased(), true);
  assert.equal(events.length, countBefore + 1);
  jobs[0].release();
  assert.equal(events.length, countBefore + 1);
  assert.equal(coord.getSummary('a1').activeJobs, 9);

  // Custom maxConcurrent cap
  const c1 = coord.holdForJob('cap', { maxConcurrent: 2 });
  const c2 = coord.holdForJob('cap', { maxConcurrent: 2 });
  assert.ok(c1 && c2);
  assert.equal(coord.holdForJob('cap', { maxConcurrent: 2 }), null);
  c1.release();
  c2.release();

  // Deck lease allowed while jobs run, pauses new holdForJob acquisitions and blocks exclusive leases
  const deck = coord.holdForDeck('a1', { label: 'manual-turn' });
  assert.ok(deck);
  assert.equal(coord.getSummary('a1').deckActive, true);
  assert.equal(coord.holdForJob('a1', { label: 'blocked-by-deck' }), null);
  assert.equal(coord.holdForEmployee('a1', { label: 'blocked-by-deck' }), null);
  assert.equal(coord.holdForSwap('a1', { label: 'blocked-by-deck' }), null);
  deck.release();
  const afterDeck = coord.holdForJob('a1', { label: 'allowed-again' });
  assert.ok(afterDeck);

  // Exclusive employee/swap leases blocked while jobs active
  assert.equal(coord.holdForEmployee('a1', { label: 'sync' }), null);
  assert.equal(coord.holdForSwap('a1', { label: 'swap' }), null);
  for (const h of [...jobs, afterDeck]) h.release();
  assert.equal(coord.isBusy('a1'), false);

  // Standalone Deck lease (with zero jobs) also blocks exclusive employee/swap leases until released
  const deckOnly = coord.holdForDeck('a1', { label: 'Deck active view' });
  assert.ok(deckOnly);
  assert.equal(coord.getSummary('a1').deckActive, true);
  assert.equal(coord.holdForEmployee('a1', { label: 'sync' }), null);
  assert.equal(coord.holdForSwap('a1', { label: 'swap' }), null);
  deckOnly.release();
  assert.equal(coord.isBusy('a1'), false);

  // Employee lease blocks jobs, swaps, employees, and deck
  const emp = coord.holdForEmployee('a1', { label: 'apply-profile' });
  assert.ok(emp);
  assert.equal(coord.hasWriteLease('a1'), true);
  assert.equal(coord.getSummary('a1').exclusiveKind, 'employee');
  assert.equal(coord.getSummary('a1').exclusiveLabel, 'apply-profile');
  assert.equal(coord.holdForJob('a1'), null);
  assert.equal(coord.holdForEmployee('a1'), null);
  assert.equal(coord.holdForSwap('a1'), null);
  assert.equal(coord.holdForDeck('a1'), null);
  emp.release();
  assert.equal(coord.hasWriteLease('a1'), false);

  // Swap lease blocks jobs, swaps, employees, and deck
  const swap = coord.holdForSwap('a1', { label: 'swap-out' });
  assert.ok(swap);
  assert.equal(coord.getSummary('a1').exclusiveKind, 'swap');
  assert.equal(coord.holdForJob('a1'), null);
  assert.equal(coord.holdForDeck('a1'), null);
  assert.equal(coord.holdForEmployee('a1'), null);
  assert.equal(coord.holdForSwap('a1'), null);

  // abortAccount aborts only target account signal and releases lease
  const other = coord.holdForJob('a2', { label: 'stay' });
  assert.equal(coord.listSummaries().filter((s) => s.busy).length, 2);
  coord.abortAccount('a1', 'deleted');
  assert.equal(swap.signal.aborted, true);
  assert.equal(swap.isReleased(), true);
  assert.equal(coord.isBusy('a1'), false);
  assert.equal(other.signal.aborted, false);
  assert.equal(coord.isBusy('a2'), true);

  // abortAll aborts remaining accounts
  coord.abortAll('shutdown');
  assert.equal(other.signal.aborted, true);
  assert.equal(coord.isBusy('a2'), false);

  // Unsubscribe stops notifications
  const beforeOff = events.length;
  off();
  const quiet = coord.holdForJob('a3');
  quiet.release();
  assert.equal(events.length, beforeOff);
});
