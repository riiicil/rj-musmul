import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');
const { openDatabase } = require('../../electron/dist/storage/db.js');
const {
  MAX_CHATS_PER_PROJECT,
  MAX_DECISIONS_PER_PROJECT,
  MAX_DECISION_CHARS,
  MAX_DECISION_TS,
  MAX_NAME_CHARS,
  MAX_TAGS_PER_CHAT,
  MAX_TAG_CHARS,
  NewSideChatTracker,
  OrganizeStore,
  captureCandidate,
  cleanDecision,
  cleanName,
  cleanTag,
  cleanTitle,
  isValidChatStatus,
  isValidId,
  reorderItems,
  safeIdComponent,
  sanitizeOrganizeState,
  tagKey,
  validateMuseThreadUrl,
  validateMuseUrl,
  validateOrganizeStrict
} = require('../../electron/dist/deck/organize.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('validateMuseUrl accepts only https://muse.ai without subdomains, creds, or non-443 ports', () => {
  assert.equal(validateMuseUrl('https://muse.ai/chat/abc'), 'https://muse.ai/chat/abc');
  assert.equal(validateMuseUrl(' https://muse.ai/ '), 'https://muse.ai/');
  assert.equal(validateMuseUrl('https://muse.ai:443/thread/123'), 'https://muse.ai/thread/123');
  for (const bad of [
    'http://muse.ai/chat/abc',
    'https://www.muse.ai/chat/abc',
    'https://api.muse.ai/chat/abc',
    'https://muse.ai.evil.example/chat',
    'https://evil.example/?next=muse.ai',
    'https://user:pass@muse.ai/chat',
    'https://muse.ai:8443/chat',
    'javascript:alert(1)',
    'muse.ai/chat/abc',
    ''
  ]) {
    assert.throws(() => validateMuseUrl(bad), `expected rejection for ${bad}`);
  }
});

test('validateMuseThreadUrl enforces exact canonical shape without normalization tricks', () => {
  for (const good of [
    'https://muse.ai/thread/12345678',
    'https://muse.ai/thread/AbC-123-xYz9',
    'https://muse.ai/thread/a1b2c3d4-e5f6-7890-abcd-ef1234567890'
  ]) {
    assert.equal(validateMuseThreadUrl(good), good);
  }
  const longest = `https://muse.ai/thread/${'a'.repeat(64)}`;
  assert.equal(validateMuseThreadUrl(longest), longest);
  assert.equal(
    validateMuseThreadUrl('https://muse.ai:443/thread/12345678'),
    'https://muse.ai/thread/12345678'
  );
  assert.equal(
    validateMuseThreadUrl('HTTPS://MUSE.AI/thread/12345678'),
    'https://muse.ai/thread/12345678'
  );

  const tooLong = `https://muse.ai/thread/${'a'.repeat(65)}`;
  for (const bad of [
    'http://muse.ai/thread/12345678',
    '//muse.ai/thread/12345678',
    'javascript:alert(1)',
    'data:text/html,hi',
    'https://www.muse.ai/thread/12345678',
    'https://muse.ai.evil.example/thread/12345678',
    'https://evil-muse.ai/thread/12345678',
    'https://muse.ai./thread/12345678',
    'https://muse.ai@evil.example/thread/12345678',
    'https://user:pass@muse.ai/thread/12345678',
    'https://user@muse.ai/thread/12345678',
    'https://muse.ai:8443/thread/12345678',
    'https://muse.ai:80/thread/12345678',
    'https://muse.ai:0443/thread/12345678',
    'https://muse.ai:/thread/12345678',
    'https://muse.ai:443:443/thread/12345678',
    ' https://muse.ai/thread/12345678',
    'https://muse.ai/thread/12345678 ',
    'https://muse.ai\\thread\\12345678',
    'https://muse.ai\t/thread/12345678',
    'https://muse.ai/',
    'https://muse.ai/thread',
    'https://muse.ai/thread/',
    'https://muse.ai/thread/new',
    'https://muse.ai/chat/12345678',
    'https://muse.ai/Thread/12345678',
    'https://muse.ai/thread/12345678/',
    'https://muse.ai/thread/12345678/extra',
    'https://muse.ai//thread/12345678',
    'https://muse.ai/thread//12345678',
    'https://muse.ai/./thread/12345678',
    'https://muse.ai/thread/../thread/12345678',
    'https://muse.ai/%2e/thread/12345678',
    'https://muse.ai/thread/%2e%2e/thread/12345678',
    'https://muse.ai/thread/12345678?next=/evil',
    'https://muse.ai/thread/12345678?',
    'https://muse.ai/thread/12345678#frag',
    'https://muse.ai/thread/12345678#',
    'https://muse.ai/thread/1234567',
    'https://muse.ai/thread/abc_def1',
    'https://muse.ai/thread/abc.def1',
    'https://muse.ai/thread/abc%2fdef1',
    'https://muse.ai/thread/%31%32%33%34%35%36%37%38',
    'https://muse.ai/thread/abc+def1',
    'https://muse.ai/thread/abc~def1',
    tooLong,
    ''
  ]) {
    assert.throws(() => validateMuseThreadUrl(bad), `expected rejection for ${JSON.stringify(bad)}`);
  }
});

test('names, titles, tags, decisions, statuses, and safeIdComponent clean and validate strictly', () => {
  assert.equal(isValidId('folder_1-a'), true);
  assert.equal(isValidId('../evil'), false);
  assert.match(safeIdComponent('../evil'), /^invalid-[0-9a-f]{16}$/);

  assert.equal(cleanName('  Work\t'), 'Work');
  assert.throws(() => cleanName('   '));
  assert.equal(Array.from(cleanName('x'.repeat(200))).length, MAX_NAME_CHARS);
  assert.throws(() => cleanTitle(''));

  assert.equal(cleanTag('  #Priority  '), 'Priority');
  assert.equal(cleanTag('market   research'), 'market research');
  assert.equal(cleanTag('alpha\u200bbeta\u202e'), 'alphabeta');
  assert.throws(() => cleanTag('   '));
  assert.throws(() => cleanTag('#'));
  assert.throws(() => cleanTag('\u200b\ufeff'));
  assert.equal(cleanTag('x'.repeat(MAX_TAG_CHARS)).length, MAX_TAG_CHARS);
  assert.throws(() => cleanTag('x'.repeat(MAX_TAG_CHARS + 1)));
  assert.equal(tagKey('PRIORITY'), tagKey('priority'));

  assert.equal(cleanDecision('  Use option X.\nReason: Y.  '), 'Use option X.\nReason: Y.');
  assert.throws(() => cleanDecision('  \n '));
  assert.equal(cleanDecision('x'.repeat(MAX_DECISION_CHARS)).length, MAX_DECISION_CHARS);
  assert.throws(() => cleanDecision('x'.repeat(MAX_DECISION_CHARS + 1)));

  assert.equal(isValidChatStatus(''), true);
  assert.equal(isValidChatStatus('running'), true);
  assert.equal(isValidChatStatus('done'), true);
  assert.equal(isValidChatStatus('stuck'), true);
  assert.equal(isValidChatStatus('paused-ish'), false);
});

test('sanitizeOrganizeState repairs references while validateOrganizeStrict rejects damage', () => {
  const repaired = sanitizeOrganizeState(
    [
      { id: 'f1', name: '  Work  ', collapsed: false },
      { id: 'f1', name: 'Dupe', collapsed: false },
      { id: '../evil', name: 'Traversal', collapsed: false },
      { id: 'f2', name: '   ', collapsed: false }
    ],
    [
      {
        id: 'p1',
        name: 'Launch',
        collapsed: true,
        chats: [
          {
            id: 'c1',
            title: 'Plan',
            url: 'https://muse.ai/chat/1',
            accountId: 'a1',
            tags: ['Key', 'key', '  #research ', '', 'x'.repeat(MAX_TAG_CHARS + 5)],
            status: 'invented'
          },
          { id: 'c2', title: 'Evil', url: 'https://evil.example/chat', accountId: 'a1', tags: [], status: '' },
          { id: 'c3', title: 'Gone', url: 'https://muse.ai/chat/3', accountId: 'missing', tags: [], status: '' },
          { id: 'c1', title: 'Dupe', url: 'https://muse.ai/chat/dupe', accountId: 'a1', tags: [], status: '' }
        ],
        decisions: [
          { id: 'd1', text: '  Decision A  ', createdAt: -5, updatedAt: Number.MAX_SAFE_INTEGER },
          { id: 'd1', text: 'dupe id', createdAt: 1, updatedAt: 1 },
          { id: 'd2', text: '   ', createdAt: 1, updatedAt: 1 }
        ]
      }
    ],
    new Set(['a1']),
    [
      { accountId: 'a1', folderId: 'f1' },
      { accountId: 'a2', folderId: 'missing' }
    ]
  );

  assert.equal(repaired.folders.length, 1);
  assert.equal(repaired.folders[0].name, 'Work');
  assert.equal(repaired.accountFolders[0].folderId, 'f1');
  assert.equal(repaired.accountFolders[1].folderId, null);
  assert.equal(repaired.projects[0].chats.length, 2);
  assert.equal(repaired.projects[0].chats[0].accountId, 'a1');
  assert.deepEqual(repaired.projects[0].chats[0].tags, ['Key', 'research']);
  assert.equal(repaired.projects[0].chats[0].status, '');
  assert.equal(repaired.projects[0].chats[1].id, 'c3');
  assert.equal(repaired.projects[0].chats[1].accountId, '');
  assert.equal(repaired.projects[0].decisions.length, 1);
  assert.equal(repaired.projects[0].decisions[0].text, 'Decision A');
  assert.equal(repaired.projects[0].decisions[0].createdAt, 0);
  assert.equal(repaired.projects[0].decisions[0].updatedAt, MAX_DECISION_TS);

  const makeGood = () => [
    {
      id: 'p1',
      name: 'Launch',
      collapsed: false,
      chats: [
        { id: 'c1', title: 'Chat', url: 'https://muse.ai/chat/1', accountId: 'a1', tags: ['alpha'], status: 'running' }
      ],
      decisions: [{ id: 'd1', text: 'Decision A', createdAt: 100, updatedAt: 100 }]
    }
  ];
  assert.doesNotThrow(() => validateOrganizeStrict([{ id: 'f1', name: 'Work', collapsed: false }], makeGood()));
  assert.throws(() => validateOrganizeStrict([{ id: 'p1', name: 'Collision', collapsed: false }], makeGood()));

  let bad = makeGood();
  bad[0].chats[0].status = 'unknown';
  assert.throws(() => validateOrganizeStrict([], bad));

  bad = makeGood();
  bad[0].chats[0].tags.push('ALPHA');
  assert.throws(() => validateOrganizeStrict([], bad));

  bad = makeGood();
  bad[0].chats[0].tags = ['  #alpha '];
  assert.throws(() => validateOrganizeStrict([], bad));

  bad = makeGood();
  bad[0].chats[0].tags = Array.from({ length: MAX_TAGS_PER_CHAT + 1 }, (_, i) => `t${i}`);
  assert.throws(() => validateOrganizeStrict([], bad));

  bad = makeGood();
  bad[0].decisions[0].updatedAt = 99;
  assert.throws(() => validateOrganizeStrict([], bad));

  bad = makeGood();
  bad[0].decisions[0].id = 'c1';
  assert.throws(() => validateOrganizeStrict([], bad));

  bad = makeGood();
  bad[0].decisions = Array.from({ length: MAX_DECISIONS_PER_PROJECT + 1 }, (_, i) => ({
    id: `d${i}`,
    text: 'x',
    createdAt: 1,
    updatedAt: 1
  }));
  assert.throws(() => validateOrganizeStrict([], bad));
});

test('reorderItems clamps target and rejects out-of-range source', () => {
  assert.deepEqual(reorderItems(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(reorderItems(['a', 'b', 'c'], 2, 99), ['a', 'b', 'c']);
  assert.throws(() => reorderItems(['a', 'b', 'c'], 9, 0));
});

test('captureCandidate enforces shape, baseline, signal prefix, and loopback gating', () => {
  const baseline = [
    'https://muse.ai/thread/new',
    'https://muse.ai/',
    'https://muse.ai/thread/11111111-2222-3333-4444-555555555555/'
  ];
  assert.equal(
    captureCandidate('https://muse.ai/thread/550e8400-e29b-41d4-a716-446655440000?x=1#top', baseline, false),
    'https://muse.ai/thread/550e8400-e29b-41d4-a716-446655440000'
  );
  assert.equal(captureCandidate('https://muse.ai/chat/abc-123', baseline, false), 'https://muse.ai/chat/abc-123');
  assert.equal(captureCandidate('https://muse.ai/c/xyz#frag', baseline, false), 'https://muse.ai/c/xyz');
  assert.ok(captureCandidate('https://muse.ai/78d5af70-be3f-44b8', baseline, false));

  for (const rejected of [
    'https://muse.ai/',
    'https://muse.ai/thread/11111111-2222-3333-4444-555555555555#top',
    'https://muse.ai/thread/new',
    'https://muse.ai/thread/NEW',
    'https://muse.ai/thread/main',
    'https://muse.ai/chat/new',
    'https://muse.ai/explore',
    'https://muse.ai/settings/profile',
    'https://muse.ai/login',
    'https://muse.ai/__rj-musmul-agent/working',
    'https://muse.ai/__muse-deck-agent/working',
    'https://evil.example/chat/abc',
    'http://muse.ai/chat/abc'
  ]) {
    assert.equal(captureCandidate(rejected, baseline, false), null, rejected);
  }
  assert.equal(captureCandidate('https://muse.ai/thread/new', [], false), null);

  const loopBase = ['http://127.0.0.1:8765/thread/new', 'http://127.0.0.1:8765/'];
  assert.equal(captureCandidate('http://127.0.0.1:8765/thread/new', loopBase, true), null);
  assert.ok(captureCandidate('http://127.0.0.1:8765/thread/smoke-1', loopBase, true));
  assert.equal(captureCandidate('http://127.0.0.1:8765/thread/smoke-1', loopBase, false), null);
});

test('NewSideChatTracker handles settle, route block, sign-in detour, stability, terminal states, and cancel', () => {
  const tracker = new NewSideChatTracker();
  assert.equal(
    tracker.poll({
      now: 0,
      projectExists: true,
      accountExists: true,
      accountSleeping: false,
      locked: false,
      routeAllowed: true,
      currentUrl: 'https://muse.ai/thread/11111111-aaaa-bbbb-cccc-000000000001'
    }).status,
    'idle'
  );

  tracker.start({
    projectId: 'p1',
    accountId: 'a1',
    title: '  Side Research  ',
    now: 1000,
    settleMs: 3000,
    timeoutMs: 60_000
  });
  assert.throws(() => tracker.start({ projectId: 'p1', accountId: 'a1', title: 'Second' }));

  const basePoll = {
    projectExists: true,
    accountExists: true,
    accountSleeping: false,
    locked: false,
    routeAllowed: true,
    existingUrlsInProject: []
  };

  // Within settle window -> recorded in baseline, still waiting.
  assert.equal(
    tracker.poll({ ...basePoll, now: 2000, currentUrl: 'https://muse.ai/thread/old-main-id' }).status,
    'waiting'
  );
  // Route blocked extends settle window.
  assert.equal(
    tracker.poll({ ...basePoll, now: 5000, routeAllowed: false, currentUrl: 'https://muse.ai/thread/new-1' }).status,
    'waiting'
  );
  // Sign-in detour adds URL to baseline and resets settle window.
  assert.equal(
    tracker.poll({ ...basePoll, now: 9000, currentUrl: 'https://accounts.google.com/signin' }).status,
    'waiting'
  );
  assert.equal(
    tracker.poll({ ...basePoll, now: 9500, currentUrl: 'https://muse.ai/thread/landing-after-login' }).status,
    'waiting'
  );
  // Locked does not capture.
  assert.equal(
    tracker.poll({ ...basePoll, now: 13_000, locked: true, currentUrl: 'https://muse.ai/thread/final-chat-1' }).status,
    'waiting'
  );
  // First stable poll -> waiting.
  assert.equal(
    tracker.poll({ ...basePoll, now: 13_800, currentUrl: 'https://muse.ai/thread/final-chat-1' }).status,
    'waiting'
  );
  // Second stable poll -> captured.
  const captured = tracker.poll({
    ...basePoll,
    now: 14_600,
    currentUrl: 'https://muse.ai/thread/final-chat-1'
  });
  assert.deepEqual(captured, {
    status: 'captured',
    url: 'https://muse.ai/thread/final-chat-1',
    projectId: 'p1',
    accountId: 'a1',
    title: 'Side Research'
  });

  // Already-saved detection.
  tracker.start({ projectId: 'p1', accountId: 'a1', title: 'Dup', now: 1000, settleMs: 0, timeoutMs: 10_000 });
  tracker.poll({
    ...basePoll,
    now: 1000,
    currentUrl: 'https://muse.ai/thread/dup-1',
    existingUrlsInProject: ['https://muse.ai/thread/dup-1']
  });
  assert.equal(
    tracker.poll({
      ...basePoll,
      now: 1800,
      currentUrl: 'https://muse.ai/thread/dup-1',
      existingUrlsInProject: ['https://muse.ai/thread/dup-1']
    }).status,
    'already-saved'
  );

  // Project full.
  tracker.start({ projectId: 'p1', accountId: 'a1', title: 'Full', now: 1000, settleMs: 0, timeoutMs: 10_000 });
  const fullList = Array.from({ length: MAX_CHATS_PER_PROJECT }, (_, i) => `https://muse.ai/thread/existing-${i}`);
  tracker.poll({ ...basePoll, now: 1000, currentUrl: 'https://muse.ai/thread/new-overflow', existingUrlsInProject: fullList });
  assert.deepEqual(
    tracker.poll({ ...basePoll, now: 1800, currentUrl: 'https://muse.ai/thread/new-overflow', existingUrlsInProject: fullList }),
    { status: 'error', reason: 'project-full' }
  );

  // Timeout, gone, sleeping, cancel.
  tracker.start({ projectId: 'p1', accountId: 'a1', title: 'T', now: 1000, settleMs: 0, timeoutMs: 5000 });
  assert.equal(tracker.poll({ ...basePoll, now: 6000, currentUrl: null }).status, 'timeout');

  tracker.start({ projectId: 'p1', accountId: 'a1', title: 'P', now: 1000, settleMs: 0 });
  assert.deepEqual(tracker.poll({ ...basePoll, now: 1000, projectExists: false, currentUrl: null }), {
    status: 'error',
    reason: 'project-gone'
  });

  tracker.start({ projectId: 'p1', accountId: 'a1', title: 'A', now: 1000, settleMs: 0 });
  assert.deepEqual(tracker.poll({ ...basePoll, now: 1000, accountExists: false, currentUrl: null }), {
    status: 'error',
    reason: 'account-gone'
  });

  tracker.start({ projectId: 'p1', accountId: 'a1', title: 'S', now: 1000, settleMs: 0 });
  assert.deepEqual(tracker.poll({ ...basePoll, now: 1000, accountSleeping: true, currentUrl: null }), {
    status: 'error',
    reason: 'account-sleeping'
  });

  tracker.start({ projectId: 'p1', accountId: 'a1', title: 'C', now: 1000, settleMs: 0 });
  assert.equal(tracker.cancel(), true);
  assert.equal(tracker.cancel(), false);
  assert.equal(tracker.getState(), null);
});

test('OrganizeStore persists folders, ungroups accounts on delete, and manages projects/chats/decisions', () => {
  const dir = makeTempDir('rjmm-org-');
  try {
    const res = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
    try {
      const store = new OrganizeStore(res.db);
      const f1 = store.createFolder('Production', 100);
      const f2 = store.createFolder('Research', 101);
      store.reorderFolders([f2.id, f1.id]);
      assert.deepEqual(store.listFolders().map((f) => f.id), [f2.id, f1.id]);

      store.renameFolder(f1.id, 'Prod Ops');
      store.setFolderCollapsed(f1.id, true);
      const updatedFolder = store.listFolders().find((f) => f.id === f1.id);
      assert.equal(updatedFolder.name, 'Prod Ops');
      assert.equal(updatedFolder.collapsed, true);

      res.db
        .prepare(
          'INSERT INTO accounts(id, name, partition_key, folder_id, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)'
        )
        .run('a1', 'Writer', 'acc-a1', f1.id, 100, 100);

      store.deleteFolder(f1.id);
      const acc = res.db.prepare('SELECT id, folder_id FROM accounts WHERE id=?').get('a1');
      assert.equal(acc.id, 'a1');
      assert.equal(acc.folder_id, null);

      const proj = store.createProject('Launch', 200);
      store.renameProject(proj.id, 'Launch v1', 201);
      store.setProjectCollapsed(proj.id, true);

      const chat = store.saveChat({
        projectId: proj.id,
        title: 'Hook Draft',
        url: 'https://muse.ai/thread/hook-draft-1',
        accountId: 'a1',
        tags: ['#Priority', 'priority', 'copy'],
        status: 'running',
        nowSecs: 202
      });
      assert.deepEqual(chat.tags, ['Priority', 'copy']);
      store.updateChat(chat.id, { status: 'done', title: 'Hook Final' });

      const note = store.addDecision(proj.id, 'Ship with teal accent', 203);
      store.updateDecision(note.id, 'Ship with teal accent + dark canvas', 210);

      const projects = store.listProjects();
      assert.equal(projects.length, 1);
      assert.equal(projects[0].name, 'Launch v1');
      assert.equal(projects[0].collapsed, true);
      assert.equal(projects[0].chats[0].title, 'Hook Final');
      assert.equal(projects[0].chats[0].status, 'done');
      assert.equal(projects[0].decisions[0].text, 'Ship with teal accent + dark canvas');
      assert.equal(projects[0].decisions[0].updatedAt, 210);

      store.deleteChat(chat.id);
      store.deleteDecision(note.id);
      assert.equal(store.listProjects()[0].chats.length, 0);
      assert.equal(store.listProjects()[0].decisions.length, 0);

      store.deleteProject(proj.id);
      assert.equal(store.listProjects().length, 0);

      assert.throws(() => store.renameProject('non-existent-id', 'Ghost'), /Project not found/);
    } finally {
      res.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
