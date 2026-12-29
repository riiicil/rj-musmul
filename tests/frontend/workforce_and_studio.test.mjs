import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ShimDocument } from './_dom_shim.mjs';

const INDEX_HTML = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
const BODY_MATCH = INDEX_HTML.match(/<body>([\s\S]*)<\/body>/i);
const BODY_HTML = BODY_MATCH ? BODY_MATCH[1] : '';

function b64Utf8(str) {
  return Buffer.from(str, 'utf8').toString('base64');
}

function fromB64Utf8(b64) {
  return Buffer.from(b64, 'base64').toString('utf8');
}

async function flush(ms = 20) {
  await new Promise((r) => setTimeout(r, ms));
}

function createWorkforceStudioMock() {
  const pushListeners = new Map();
  const overlayEvents = [];
  const calls = {
    createEmployee: [],
    createEmployeeFromAccount: [],
    writeEmployeeFile: [],
    previewSwap: [],
    swapAccount: [],
    retrySwap: [],
    undoSwap: [],
    restoreSnapshot: [],
    assignTask: [],
    replyTask: [],
    rerunTask: [],
    cancelTask: [],
    deleteTask: [],
    createJobs: [],
    prioritizeJob: [],
    cancelJob: [],
    retryJob: [],
    deleteJob: [],
    clearFinishedJobs: [],
    resolveReview: [],
    saveBatchDraft: [],
    startBatch: [],
    pauseBatch: [],
    resumeBatch: [],
    cancelBatchRemaining: [],
    retryBatchFailed: [],
    deleteBatch: [],
    deleteBatchDraft: [],
    cancelChain: [],
    continueChain: [],
    favoriteAsset: [],
    referenceFromAsset: [],
    startExtend: [],
    trashAssets: [],
    rescanLibrary: []
  };

  const accounts = [
    {
      id: 'acc-1',
      name: '@alpha',
      routeMode: 'global_vpn',
      routeOpen: true,
      sleeping: false,
      pinned: false,
      radarStatus: 'idle',
      active: true,
      awake: true
    },
    {
      id: 'acc-2',
      name: '@beta',
      routeMode: 'global_vpn',
      routeOpen: true,
      sleeping: false,
      pinned: false,
      radarStatus: 'idle',
      active: false,
      awake: false
    }
  ];

  const employees = [
    {
      id: 'em_1',
      name: 'Scriptwriter',
      handle: 'scriptwriter',
      description: 'Writes short-form scripts',
      avatar: 0,
      accountId: 'acc-1',
      accountAlias: '@alpha',
      swapMode: 'merge',
      autoSwap: false,
      syncedAt: Date.now() - 120_000,
      syncError: null,
      syncErrorAt: null,
      skipped: [],
      createdAt: Date.now() - 600_000,
      updatedAt: Date.now() - 120_000,
      rev: 1,
      status: 'idle',
      accountTrouble: null,
      progress: null,
      fileCount: 2,
      totalBytes: 120,
      currentTask: { code: 'V-0001', title: 'Draft launch hook', state: 'done' },
      openTasks: 0,
      runningTasks: 0,
      suggestion: null
    }
  ];

  const files = new Map([
    ['em_1:IDENTITY.md', '# Identity\nInitial'],
    ['em_1:SOUL.md', '# Soul\nDirect'],
    ['em_1:MEMORY.md', '# Memory\nEmpty'],
    ['em_1:skills/hooks/SKILL.md', '---\nname: Hooks\ndescription: Short hooks\n---\nWrite crisp hooks.']
  ]);

  const tasks = [
    {
      seq: 1,
      code: 'V-0001',
      employeeId: 'em_1',
      employeeName: 'Scriptwriter',
      employeeHandle: 'scriptwriter',
      title: 'Draft launch hook',
      prompt: 'Draft 3 hooks',
      state: 'done',
      ownerId: null,
      ownerLabel: null,
      turnCount: 1,
      autonomous: false,
      autoReplyCount: 0,
      accountId: 'acc-1',
      conversationId: 'conv-1',
      jobId: 'job-chat-1',
      error: null,
      note: null,
      createdAt: Date.now() - 90_000,
      updatedAt: Date.now() - 30_000,
      startedAt: Date.now() - 80_000,
      endedAt: Date.now() - 30_000,
      rev: 2
    }
  ];

  const jobs = [
    {
      seq: 1,
      id: 'job-1',
      batchId: null,
      kind: 'image',
      mode: 'text',
      operation: 'generate',
      prompt: 'Neon studio microphone on obsidian desk',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      boundAccountId: null,
      state: 'queued',
      priority: 1,
      errorClass: null,
      errorMessage: null,
      clientRequestId: 'req-1',
      createdAt: Date.now() - 60_000,
      updatedAt: Date.now() - 60_000,
      rev: 1,
      assets: []
    },
    {
      seq: 2,
      id: 'job-2',
      batchId: null,
      kind: 'video',
      mode: 'text',
      operation: 'generate',
      prompt: 'Slow pan over rain-lit window',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      boundAccountId: null,
      state: 'needs_review',
      priority: 1,
      errorClass: 'AMBIGUOUS_SUBMIT',
      errorMessage: 'Could not confirm acceptance',
      clientRequestId: 'req-2',
      createdAt: Date.now() - 50_000,
      updatedAt: Date.now() - 40_000,
      rev: 2,
      assets: []
    },
    {
      seq: 3,
      id: 'job-3',
      batchId: null,
      kind: 'image',
      mode: 'text',
      operation: 'generate',
      prompt: 'Policy refused prompt',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      boundAccountId: null,
      state: 'failed',
      priority: 1,
      errorClass: 'CONTENT_REFUSED',
      errorMessage: 'Muse refused this prompt',
      clientRequestId: 'req-3',
      createdAt: Date.now() - 45_000,
      updatedAt: Date.now() - 35_000,
      rev: 2,
      assets: []
    }
  ];

  const batches = [
    {
      id: 'b-1',
      name: 'Launch Pack',
      createdAt: Date.now() - 100_000,
      state: 'running',
      settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: [],
      counts: { total: 4, queued: 1, held: 0, running: 1, completed: 1, failed: 1, needsReview: 0, cancelled: 0 },
      rev: 1
    }
  ];

  const chains = [
    {
      id: 'ch-1',
      accountId: 'acc-1',
      rootAssetId: 'ast-vid-1',
      mode: 'directive',
      directive: 'Zoom slowly into neon sign',
      plan: { type: 'steps', value: 3 },
      maxSteps: 6,
      stepsDone: 1,
      status: 'stopped',
      reason: 'Muse did not extend duration.',
      lastAssetId: 'ast-vid-1',
      lastDurationMs: 10_000,
      currentJobId: null,
      createdAt: Date.now() - 40_000,
      updatedAt: Date.now() - 20_000,
      rev: 2
    }
  ];

  const assets = [
    {
      id: 'ast-img-1',
      jobId: 'job-1',
      batchId: null,
      path: 'C:\\data\\library\\img1.png',
      sha256: 'a'.repeat(64),
      kind: 'image',
      mime: 'image/png',
      filename: 'img1.png',
      width: 1024,
      height: 1024,
      durationMs: null,
      bytes: 120_000,
      favorite: false,
      trashedAt: null,
      missing: false,
      zoneMarked: false,
      accountAlias: '@alpha',
      prompt: 'Neon microphone still',
      hasMuseSource: false,
      createdAt: Date.now() - 30_000,
      rev: 1
    },
    {
      id: 'ast-vid-1',
      jobId: 'job-2',
      batchId: null,
      path: 'C:\\data\\library\\vid1.mp4',
      sha256: 'b'.repeat(64),
      kind: 'video',
      mime: 'video/mp4',
      filename: 'vid1.mp4',
      width: 1280,
      height: 720,
      durationMs: 10_000,
      bytes: 2_000_000,
      favorite: true,
      trashedAt: null,
      missing: false,
      zoneMarked: false,
      accountAlias: '@alpha',
      prompt: 'Rain-lit window pan',
      hasMuseSource: true,
      createdAt: Date.now() - 20_000,
      rev: 1
    }
  ];

  const studioSnapshot = () => ({
    jobs,
    batches,
    chains,
    counts: {
      unfinished: jobs.filter((j) => ['queued', 'needs_review'].includes(j.state)).length,
      review: jobs.filter((j) => j.state === 'needs_review').length,
      failedUnseen: jobs.filter((j) => j.state === 'failed').length,
      running: 1,
      assets: assets.length
    },
    diskState: 'ok',
    diskFreeBytes: 10_000_000_000,
    compat: 'ok',
    busyConversations: {},
    rev: 1
  });

  const bridge = {
    getAppStatus: async () => ({
      version: '0.1.0-dev.0',
      platform: 'win32',
      dataDir: 'C:\\Users\\test\\.rjmusmul',
      dbSchemaVersion: 4,
      dbMode: 'WAL',
      vault: { level: 'os', backend: 'dpapi', unreadable: 0, entryCount: 0 },
      routeLabel: 'SG',
      routePhase: 'connected',
      activeViews: 1,
      maxViews: 8
    }),
    setOverlayOpen: async (open) => {
      overlayEvents.push(Boolean(open));
      return Boolean(open);
    },
    setRoute: async (r) => r,
    setInsets: async (i) => i,
    deck: {
      getSnapshot: async () => ({
        accounts,
        activeAccountId: 'acc-1',
        navigation: null,
        folders: [],
        projects: [],
        pendingDecisions: [],
        autoApproveLogs: [],
        autoApproveConfig: null,
        sideChatActive: false,
        routeGlobal: { phase: 'connected', label: 'SG', exitIp: '198.51.100.1', error: null },
        routeAccounts: {},
        routeHud: { globalPhase: 'connected', globalLabel: 'SG', countryHint: 'SG', exitIp: '198.51.100.1' },
        profiles: []
      })
    },
    settings: {
      get: async () => ({
        globalHotkey: 'ctrl+alt+v',
        autoSleepMinutes: 0,
        defaultIsolation: {
          timezoneMode: 'auto',
          customTimezone: 'UTC',
          languageMode: 'auto',
          customLanguage: 'en-US',
          geolocation: 'block',
          blockWebrtc: true
        },
        places: [],
        sidecars: {
          wireproxy: { available: true, source: 'bundled' },
          xray: { available: false, source: 'missing' }
        }
      }),
      update: async (p) => p
    },
    workforce: {
      listEmployees: async () => employees,
      getEmployee: async (id) => employees.find((e) => e.id === id),
      getEmployeeDetail: async (id) => ({
        employee: employees.find((e) => e.id === id),
        files: [
          { path: 'IDENTITY.md', size: 20, sha256: '1'.repeat(64), group: 'home', restorable: true },
          { path: 'skills/hooks/SKILL.md', size: 60, sha256: '2'.repeat(64), group: 'skills', restorable: true }
        ],
        skills: [
          { dir: 'hooks', name: 'Hooks', description: 'Short hooks', path: 'skills/hooks/SKILL.md', files: 1 }
        ],
        snapshots: [
          { id: 'sn-1', employeeId: id, kind: 'profile', reason: 'Backup', accountId: 'acc-1', accountAlias: '@alpha', fileCount: 2, totalBytes: 80, swapId: null, createdAt: Date.now() - 60_000 }
        ],
        swaps: [
          { id: 'sw-1', employeeId: id, fromAccountId: 'acc-1', fromAlias: '@alpha', toAccountId: 'acc-2', toAlias: '@beta', mode: 'merge', reason: 'manual', state: 'failed', step: 4, written: 1, deleted: 0, matched: 1, kept: 0, error: 'Temporary drop', errorPath: 'SOUL.md', startedAt: Date.now() - 50_000, endedAt: Date.now() - 40_000, undoneAt: null, rev: 2 }
        ],
        cards: []
      }),
      createEmployee: async (input) => {
        calls.createEmployee.push(input);
        const created = {
          ...employees[0],
          id: `em_${employees.length + 1}`,
          name: input.name,
          handle: input.handle || input.name.toLowerCase(),
          accountId: null,
          accountAlias: null,
          status: 'needs_account'
        };
        employees.push(created);
        return created;
      },
      createEmployeeFromAccount: async (input) => {
        calls.createEmployeeFromAccount.push(input);
        const created = { ...employees[0], id: `em_${employees.length + 1}`, name: input.name, accountId: input.accountId };
        employees.push(created);
        return created;
      },
      updateEmployee: async (id, patch) => ({ ...employees.find((e) => e.id === id), ...patch }),
      deleteEmployee: async () => ({ ok: true }),
      detachEmployee: async (id) => employees.find((e) => e.id === id),
      syncEmployee: async () => ({ changed: true, changedFiles: 1, read: 1, files: 2, snapshotId: 'sn-2' }),
      readEmployeeFile: async (id, filePath) => {
        const key = `${id}:${filePath}`;
        if (!files.has(key)) throw new Error('File does not exist in employee profile.');
        const txt = files.get(key);
        return { path: filePath, size: txt.length, sha256: '3'.repeat(64), contentBase64: b64Utf8(txt) };
      },
      writeEmployeeFile: async (id, filePath, contentBase64) => {
        calls.writeEmployeeFile.push({ id, filePath, text: fromB64Utf8(contentBase64) });
        files.set(`${id}:${filePath}`, fromB64Utf8(contentBase64));
        return { ok: true };
      },
      restoreSnapshot: async (id, snapId) => {
        calls.restoreSnapshot.push({ id, snapId });
        return { ok: true };
      },
      exportZip: async () => ({ fileName: 'scriptwriter.zip', files: 2, ageMs: 0, zipBase64: b64Utf8('PK') }),
      importZip: async () => employees[0],
      previewSwap: async (id, toAccountId, mode) => {
        calls.previewSwap.push({ id, toAccountId, mode });
        return { toAccountId, toAlias: '@beta', mode, written: 2, deleted: 1, matched: 0, kept: 0, deletePaths: ['old.md'], skipped: [] };
      },
      swapAccount: async (id, toAccountId, opts) => {
        calls.swapAccount.push({ id, toAccountId, opts });
        return { id: 'sw-2', state: 'done', toAlias: '@beta' };
      },
      retrySwap: async (swapId) => {
        calls.retrySwap.push(swapId);
        return { id: swapId, state: 'done' };
      },
      undoSwap: async (swapId) => {
        calls.undoSwap.push(swapId);
        return { id: swapId, state: 'undone' };
      },
      listTasks: async () => tasks,
      getTaskDetail: async (code) => ({
        task: tasks.find((t) => t.code === code),
        turns: [
          {
            no: 1,
            origin: 'user',
            message: 'Draft 3 hooks',
            state: 'done',
            answer: { text: 'Hook 1, Hook 2, Hook 3', truncated: false, choices: [] },
            files: []
          }
        ],
        events: [{ id: 1, taskSeq: 1, at: Date.now() - 30_000, kind: 'answered', data: { files: 0 } }]
      }),
      assignTask: async (input) => {
        calls.assignTask.push(input);
        const created = { ...tasks[0], seq: 2, code: 'V-0002', title: input.title || input.prompt, state: 'queued' };
        tasks.unshift(created);
        return created;
      },
      replyTask: async (code, message) => {
        calls.replyTask.push({ code, message });
        return tasks[0];
      },
      rerunTask: async (code) => {
        calls.rerunTask.push(code);
        return tasks[0];
      },
      cancelTask: async (code) => {
        calls.cancelTask.push(code);
        return tasks[0];
      },
      deleteTask: async (code) => {
        calls.deleteTask.push(code);
        return { ok: true };
      }
    },
    studio: {
      getSnapshot: async () => studioSnapshot(),
      createJobs: async (input) => {
        calls.createJobs.push(input);
        return ['job-new-1'];
      },
      createChatJob: async () => ({}),
      queryJobs: async (q = {}) => {
        const list = q?.batchId ? jobs.filter((j) => j.batchId === q.batchId) : jobs;
        return { items: list, total: list.length };
      },
      getJobDetail: async (id) => ({
        job: jobs.find((j) => j.id === id),
        attempts: [{ id: 'att-1', phase: 'generate', outcome: 'queued', accountId: 'acc-1', note: null }],
        assets: []
      }),
      jobStateCounts: async () => ({}),
      cancelJob: async (id, opts) => {
        calls.cancelJob.push({ id, opts });
        return jobs[0];
      },
      retryJob: async (id) => {
        calls.retryJob.push(id);
        return jobs[0];
      },
      deleteJob: async (id) => {
        calls.deleteJob.push(id);
        return { deleted: true };
      },
      clearFinishedJobs: async () => {
        calls.clearFinishedJobs.push(true);
        return { deleted: 1 };
      },
      retryNow: async () => jobs[0],
      prioritizeJob: async (id) => {
        calls.prioritizeJob.push(id);
        return jobs[0];
      },
      changeJobAccount: async () => jobs[0],
      resolveReview: async (id, resolution) => {
        calls.resolveReview.push({ id, resolution });
        return jobs[1];
      },
      markFailedSeen: async () => ({ ok: true }),
      conversationView: async () => ({}),
      pickReferenceFile: async () => ({
        id: 'ref-1',
        filename: 'style.png',
        kind: 'image',
        width: 512,
        height: 512,
        bytes: 40_000
      }),
      addReferenceBytes: async () => ({}),
      pickChatAttachment: async () => null,
      referenceFromAsset: async (assetId) => {
        calls.referenceFromAsset.push(assetId);
        return { id: `ref-${assetId}`, filename: 'img1.png', kind: 'image', width: 1024, height: 1024, bytes: 120_000 };
      },
      parseBatch: async (text) => ({
        rows: text
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((prompt, idx) => ({ line: idx + 1, prompt, kind: 'image', mode: 'text', reference: null, repeat: 1, error: null })),
        validCount: text.split('\n').filter((l) => l.trim()).length,
        errorCount: 0,
        totalJobs: text.split('\n').filter((l) => l.trim()).length,
        batchError: null
      }),
      saveBatchDraft: async (input) => {
        calls.saveBatchDraft.push(input);
        return { id: 'b-new', name: input.name, state: 'draft', counts: { total: 1, completed: 0, failed: 0, needsReview: 0 } };
      },
      startBatch: async (id) => {
        calls.startBatch.push(id);
        return batches[0];
      },
      pauseBatch: async (id) => {
        calls.pauseBatch.push(id);
        return batches[0];
      },
      resumeBatch: async (id) => {
        calls.resumeBatch.push(id);
        return batches[0];
      },
      cancelBatchRemaining: async (id) => {
        calls.cancelBatchRemaining.push(id);
        return batches[0];
      },
      retryBatchFailed: async (id) => {
        calls.retryBatchFailed.push(id);
        return batches[0];
      },
      deleteBatch: async (id) => {
        calls.deleteBatch.push(id);
        return { deleted: true };
      },
      deleteBatchDraft: async (id) => {
        calls.deleteBatchDraft.push(id);
        return { ok: true };
      },
      listBatches: async () => batches,
      batchFromAssets: async () => batches[0],
      exportBatchCsv: async () => ({ canceled: false }),
      getExtendEligibility: async () => ({ ok: true, reason: null, waitNote: null }),
      startExtend: async (input) => {
        calls.startExtend.push(input);
        return { chain: chains[0], jobIds: ['job-ext-1'], replayed: false };
      },
      cancelChain: async (id) => {
        calls.cancelChain.push(id);
        return chains[0];
      },
      continueChain: async (id) => {
        calls.continueChain.push(id);
        return chains[0];
      },
      getChainDetail: async () => ({
        chain: chains[0],
        steps: [{ step: 1, jobId: 'job-s1', state: 'completed', durationMs: 10_000, at: Date.now() }],
        root: assets[1]
      }),
      listChains: async () => chains,
      queryAssets: async () => ({ items: assets, total: assets.length }),
      favoriteAsset: async (id, val) => {
        calls.favoriteAsset.push({ id, val });
        return { ...assets[0], favorite: val };
      },
      trashAssets: async (ids) => {
        calls.trashAssets.push(ids);
        return { trashed: ids.length, failed: 0 };
      },
      rescanLibrary: async () => {
        calls.rescanLibrary.push(true);
        return { missing: 0, restored: 0, thumbs: 1 };
      },
      openAssetFolder: () => true,
      openAssetFile: async () => true,
      readChatText: async () => ({ text: 'Hello', filename: 'note.txt' })
    },
    windowControls: {
      minimize: async () => {},
      maximizeOrRestore: async () => false,
      close: async () => {}
    },
    on: (channel, listener) => {
      pushListeners.set(channel, listener);
      return () => pushListeners.delete(channel);
    }
  };

  return { bridge, calls, pushListeners, overlayEvents };
}

function setupDom() {
  const doc = new ShimDocument();
  doc.body.innerHTML = BODY_HTML;
  const mock = createWorkforceStudioMock();
  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 820,
    addEventListener: () => {},
    removeEventListener: () => {},
    rjMusmul: mock.bridge
  };
  globalThis.rjMusmul = mock.bridge;
  return { doc, ...mock };
}

test('Workforce page renders employees, guards dirty markdown on push, edits skills, previews/runs swap, and manages tasks', async () => {
  const { doc, calls, pushListeners, overlayEvents } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await flush();
  navigateTo('workforce');
  await flush();

  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Workforce');
  assert.equal(doc.getElementById('wfEmployeeCount').textContent, 'EMPLOYEES (1)');
  const wfHeader = doc.getElementById('wfHeader');
  assert.ok(wfHeader && wfHeader.classList.contains('wf-topbar'));
  assert.equal(doc.getElementById('wfHeaderName'), null, 'Duplicate #wfHeaderName heading must be removed');
  assert.ok(wfHeader.getAttribute('aria-label').includes('Scriptwriter'));
  assert.equal(overlayEvents[overlayEvents.length - 1], true);

  // Search retains input instance while filtering
  const searchEl = doc.getElementById('wfSearchInput');
  searchEl.value = 'no-match';
  searchEl.dispatchEvent({ type: 'input' });
  assert.equal(doc.getElementById('wfSearchInput'), searchEl);
  assert.ok(doc.getElementById('wfEmployeeList').textContent.includes('No matching employees'));
  searchEl.value = '';
  searchEl.dispatchEvent({ type: 'input' });

  // Open task detail, reply to done task, assign a new task
  doc.querySelector('[data-wf-task-code="V-0001"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(doc.getElementById('wfTaskDetail').textContent.includes('Hook 1, Hook 2, Hook 3'));

  doc.getElementById('wfTaskReplyInput').value = 'Make them punchier';
  doc.getElementById('wfTaskReplyBtn').dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(calls.replyTask, [{ code: 'V-0001', message: 'Make them punchier' }]);

  doc.getElementById('wfTaskPrompt').value = 'Draft launch thread';
  doc.getElementById('wfTaskPrompt').dispatchEvent({ type: 'input' });
  doc.getElementById('wfTaskAutonomous').checked = true;
  doc.getElementById('wfAssignTaskBtn').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(calls.assignTask.length, 1);
  assert.equal(calls.assignTask[0].autonomous, true);

  // Markdown editor UTF-8 base64 round-trip & dirty push protection
  doc.querySelector('[data-wf-tab="identity"]').dispatchEvent({ type: 'click' });
  await flush();
  const editor = doc.getElementById('wfMarkdownEditor');
  assert.equal(editor.value, '# Identity\nInitial');
  editor.value = '# Identity\nEdited UTF-8: cafe';
  editor.dispatchEvent({ type: 'input' });
  assert.equal(getState().workforceEditorDirty, true);

  // Push event must NOT wipe dirty markdown editor
  pushListeners.get('rjmm:workforceChanged')({ type: 'employee', payload: {} });
  await flush();
  assert.equal(doc.getElementById('wfMarkdownEditor').value, '# Identity\nEdited UTF-8: cafe');

  doc.getElementById('wfEditorSaveBtn').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(calls.writeEmployeeFile.length, 1);
  assert.equal(calls.writeEmployeeFile[0].filePath, 'IDENTITY.md');
  assert.equal(calls.writeEmployeeFile[0].text, '# Identity\nEdited UTF-8: cafe');
  assert.equal(getState().workforceEditorDirty, false);

  // Skills pane and New Skill modal
  doc.querySelector('[data-wf-tab="skills"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(doc.getElementById('wfTabBody').textContent.includes('Hooks'));
  doc.getElementById('wfNewSkillBtn').dispatchEvent({ type: 'click' });
  doc.getElementById('wfSkillSlug').value = 'launch-copy';
  doc.getElementById('wfSkillName').value = 'Launch Copy';
  doc.getElementById('wfSkillBody').value = 'Be concise.';
  doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(calls.writeEmployeeFile[1].filePath, 'workspace/custom-skills/launch-copy/SKILL.md');

  // Backups pane: retry failed swap
  doc.querySelector('[data-wf-tab="backups"]').dispatchEvent({ type: 'click' });
  await flush();
  const retryBtn = doc.querySelectorAll('#wfTabBody button').find((b) => b.textContent === 'Retry Swap');
  assert.ok(retryBtn);
  retryBtn.dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(calls.retrySwap, ['sw-1']);

  // Swap Account modal: preview + start swap
  doc.getElementById('wfSwapBtn').dispatchEvent({ type: 'click' });
  doc.getElementById('wfPreviewSwapBtn').dispatchEvent({ type: 'click' });
  await flush();
  const swapSummary = doc.getElementById('wfSwapPreviewResult').querySelector('.wf-preview-metrics');
  assert.ok(swapSummary, 'Expected metric chips in Swap Account preview');
  assert.ok(swapSummary.textContent.includes('Write'));
  assert.ok(swapSummary.textContent.includes('2'));
  assert.equal(swapSummary.textContent.includes('|'), false);
  doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(calls.swapAccount.length, 1);
  assert.equal(calls.swapAccount[0].toAccountId, 'acc-2');

  // Create Employee modal (blank)
  doc.getElementById('wfCreateBtn').dispatchEvent({ type: 'click' });
  doc.getElementById('wfCreateName').value = 'Designer';
  doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(calls.createEmployee.length, 1);
  assert.equal(calls.createEmployee[0].name, 'Designer');
});

test('Studio page handles 4 tabs, composer + merged queue actions, batches, chains, library handoff, extend modal, and HUD queue pill', async () => {
  const { doc, calls, pushListeners } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await flush();
  // HUD queue pill prioritizes review count when a studio job needs review
  assert.equal(doc.getElementById('hudQueuePill').hidden, false);
  assert.equal(doc.getElementById('hudQueueText').textContent, 'Queue: 1 review');

  // Legacy studioTab === 'queue' normalizes to 'composer'
  setState({ studioTab: 'queue' });
  navigateTo('studio');
  await flush();
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Studio');
  assert.equal(getState().studioTab, 'composer');
  const studioTabs = doc.querySelectorAll('[data-studio-tab]').map((el) => el.getAttribute('data-studio-tab'));
  assert.deepEqual(studioTabs, ['composer', 'batches', 'chains', 'library']);

  // Composer: switch to video + reference, pick ref, queue job
  doc.querySelector('[data-studio-kind="video"]').dispatchEvent({ type: 'click' });
  doc.querySelector('[data-studio-mode="reference"]').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('studioRefPanel').hidden, false);
  doc.getElementById('studioAddRefBtn').dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(doc.getElementById('studioRefList').textContent.includes('style.png'));
  doc.getElementById('studioPromptInput').value = 'Animate neon microphone';
  doc.getElementById('studioPromptInput').dispatchEvent({ type: 'input' });
  doc.getElementById('studioGenerateBtn').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(calls.createJobs.length, 1);
  assert.equal(calls.createJobs[0].kind, 'video');
  assert.equal(calls.createJobs[0].mode, 'reference');
  assert.deepEqual(calls.createJobs[0].referenceIds, ['ref-1']);

  // Merged Queue panel on Composer tab: filter, prioritize queued, resolve review, CONTENT_REFUSED has no Retry
  const queuePanel = doc.querySelector('.studio-queue-panel');
  assert.ok(queuePanel);
  assert.ok(queuePanel.querySelector('#studioQueueSearch'));
  assert.ok(queuePanel.querySelector('#studioMarkSeenBtn'));
  assert.ok(queuePanel.querySelector('#studioQueueList'));
  assert.ok(queuePanel.querySelector('#studioQueuePagination'));
  assert.equal(queuePanel.querySelectorAll('[data-studio-qfilter]').length, 5);

  const refusedRow = doc.querySelector('[data-studio-job-id="job-3"]');
  assert.ok(refusedRow);
  refusedRow.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click' });
  const refusedMenuLabels = doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').map((b) => b.textContent.trim());
  assert.ok(!refusedMenuLabels.includes('Retry'), 'CONTENT_REFUSED must not show Retry');
  assert.ok(refusedMenuLabels.includes('Delete'), 'Failed job must show Delete');

  const queuedRow = doc.querySelector('[data-studio-job-id="job-1"]');
  queuedRow.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click' });
  doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').find((b) => b.textContent.trim() === 'Prioritize').dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(calls.prioritizeJob, ['job-1']);

  const reviewRow = doc.querySelector('[data-studio-job-id="job-2"]');
  reviewRow.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click' });
  doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').find((b) => b.textContent.trim() === 'Import').dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(calls.resolveReview, [{ id: 'job-2', resolution: 'import' }]);

  // Live push preserves queue search input
  const qSearch = doc.getElementById('studioQueueSearch');
  qSearch.value = 'neon';
  qSearch.dispatchEvent({ type: 'input' });
  pushListeners.get('rjmm:studioChanged')({ type: 'job', payload: {} });
  await flush();
  assert.equal(doc.getElementById('studioQueueSearch'), qSearch);
  assert.equal(qSearch.value, 'neon');

  // Batches tab: pause running batch + create new batch modal
  doc.querySelector('[data-studio-tab="batches"]').dispatchEvent({ type: 'click' });
  await flush();
  doc.querySelectorAll('#studioBatchList button').find((b) => b.textContent === 'Pause').dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(calls.pauseBatch, ['b-1']);

  doc.getElementById('studioNewBatchBtn').dispatchEvent({ type: 'click' });
  doc.getElementById('studioBatchName').value = 'Night Pack';
  doc.getElementById('studioBatchText').value = 'Prompt A\nPrompt B';
  doc.getElementById('studioParseBatchBtn').dispatchEvent({ type: 'click' });
  await flush();
  const batchSummary = doc.getElementById('studioBatchPreview').querySelector('.wf-preview-metrics');
  assert.ok(batchSummary, 'Expected metric chips in New Batch preview');
  assert.ok(batchSummary.textContent.includes('Valid'));
  assert.ok(batchSummary.textContent.includes('2'));
  assert.equal(batchSummary.textContent.includes('|'), false);
  doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(calls.saveBatchDraft.length, 1);
  assert.equal(calls.startBatch.length, 1);

  // Chains tab: continue stopped chain + open details modal
  doc.querySelector('[data-studio-tab="chains"]').dispatchEvent({ type: 'click' });
  await flush();
  doc.querySelectorAll('#studioChainList button').find((b) => b.textContent === 'Continue').dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(calls.continueChain, ['ch-1']);

  // Library tab: favorite, rescan, extend modal, use-as-ref handoff to composer
  doc.querySelector('[data-studio-tab="library"]').dispatchEvent({ type: 'click' });
  await flush();
  doc.getElementById('studioRescanBtn').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(calls.rescanLibrary.length, 1);

  const imgCard = doc.querySelector('[data-studio-asset-id="ast-img-1"]');
  imgCard.querySelector('[aria-label="Favorite"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.deepEqual(calls.favoriteAsset, [{ id: 'ast-img-1', val: true }]);

  const vidCard = doc.querySelector('[data-studio-asset-id="ast-vid-1"]');
  vidCard.querySelectorAll('button').find((b) => b.textContent === 'Extend').dispatchEvent({ type: 'click' });
  await flush();
  doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(calls.startExtend.length, 1);
  assert.equal(calls.startExtend[0].assetId, 'ast-vid-1');

  // Switch back to library and test Use as Ref -> Composer handoff
  doc.querySelector('[data-studio-tab="library"]').dispatchEvent({ type: 'click' });
  await flush();
  doc.querySelector('[data-studio-asset-id="ast-img-1"]').querySelectorAll('button').find((b) => b.textContent === 'Ref').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(getState().studioTab, 'composer');
  assert.equal(getState().studioComposerMode, 'reference');
  assert.deepEqual(calls.referenceFromAsset, ['ast-img-1']);
});

test('2.7 Workforce guards blocked accounts in pickers and handles missing employee files without errors', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  const blockedAccounts = [
    { id: 'acc-b1', name: '@blocked-one', routeMode: 'global_vpn', routeOpen: false, sleeping: false, pinned: false, radarStatus: 'idle', active: false, awake: false },
    { id: 'acc-o1', name: '@open-one', routeMode: 'global_vpn', routeOpen: true, sleeping: false, pinned: false, radarStatus: 'idle', active: false, awake: false }
  ];
  const origDeckSnap = globalThis.rjMusmul.deck.getSnapshot;
  const origReadFile = globalThis.rjMusmul.workforce.readEmployeeFile;
  globalThis.rjMusmul.deck.getSnapshot = async () => ({
    ...(await origDeckSnap()),
    accounts: blockedAccounts
  });
  globalThis.rjMusmul.workforce.readEmployeeFile = async (_id, filePath) => ({
    exists: false,
    path: filePath,
    size: 0,
    sha256: null,
    contentBase64: ''
  });

  try {
    await bootstrapApp();
    await flush();
    navigateTo('workforce');
    await flush();

    // Missing markdown file displays clean empty status and no error toast
    doc.querySelector('[data-wf-tab="memory"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.equal(doc.getElementById('wfMarkdownEditor').value, '');
    assert.equal(doc.getElementById('wfEditorStatus').textContent, 'File not created yet');
    assert.equal(doc.getElementById('toastRegion').textContent.trim(), '');

    // Create Employee (Adopt mode) disables blocked account and selects first open account
    doc.getElementById('wfCreateBtn').dispatchEvent({ type: 'click' });
    doc.querySelector('[data-wf-create-mode="adopt"]').dispatchEvent({ type: 'click' });
    const createSel = doc.getElementById('wfCreateAccount');
    const createOpts = createSel.querySelectorAll('option');
    const blockedCreateOpt = createOpts.find((o) => o.value === 'acc-b1');
    assert.equal(blockedCreateOpt.disabled, true);
    assert.equal(blockedCreateOpt.textContent, '@blocked-one (Blocked - connect VPN/proxy)');
    assert.equal(createSel.value, 'acc-o1');

    // Guard onSubmit rejects blocked account even if forced onto select
    doc.getElementById('wfCreateName').value = 'Blocked Adopt';
    createSel.value = 'acc-b1';
    doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.ok(doc.body.textContent.includes('Account route is blocked. Connect the VPN/proxy first.'));
    doc.querySelector('.rc-modal [data-action="cancel"]').dispatchEvent({ type: 'click' });
    await flush();

    // Swap Account modal disables blocked account and defaults to first open account
    setState({
      deckSnapshot: {
        accounts: blockedAccounts,
        activeAccountId: 'acc-b1',
        navigation: null,
        folders: [],
        projects: [],
        pendingDecisions: [],
        autoApproveLogs: [],
        autoApproveConfig: null,
        sideChatActive: false,
        routeGlobal: { phase: 'off', label: 'Blocked' },
        routeAccounts: {},
        routeHud: { globalPhase: 'off', globalLabel: 'Blocked' },
        profiles: []
      }
    });
    doc.getElementById('wfSwapBtn').dispatchEvent({ type: 'click' });
    const swapSel = doc.getElementById('wfSwapDest');
    const blockedSwapOpt = swapSel.querySelectorAll('option').find((o) => o.value === 'acc-b1');
    assert.equal(blockedSwapOpt.disabled, true);
    assert.equal(blockedSwapOpt.textContent, '@blocked-one (Blocked - connect VPN/proxy)');
    assert.equal(swapSel.value, 'acc-o1');

    swapSel.value = 'acc-b1';
    doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.ok(doc.body.textContent.includes('Account route is blocked. Connect the VPN/proxy first.'));
    doc.querySelector('.rc-modal [data-action="cancel"]').dispatchEvent({ type: 'click' });
    await flush();

    // File editor modal also handles { exists: false } cleanly
    doc.querySelector('[data-wf-tab="skills"]').dispatchEvent({ type: 'click' });
    await flush();
    const editSkillBtn = doc.querySelectorAll('#wfTabBody button').find((b) => b.textContent === 'Edit SKILL.md');
    editSkillBtn.dispatchEvent({ type: 'click' });
    await flush();
    const modalTa = doc.getElementById('wfModalFileText');
    assert.equal(modalTa.value, '');
    assert.equal(modalTa.disabled, false);
    assert.equal(modalTa.placeholder, 'File not created yet');
    doc.querySelector('.rc-modal [data-action="cancel"]').dispatchEvent({ type: 'click' });
  } finally {
    globalThis.rjMusmul.deck.getSnapshot = origDeckSnap;
    globalThis.rjMusmul.workforce.readEmployeeFile = origReadFile;
  }
});

test('2.8 Workforce & Studio UI craft: CustomSelect/switch wrappers, Studio centered topbar + syncStepper + Batch picker + drag-drop + pagination + empty card, Workforce Skills/Files/Memory + read-only View + Delete lock + Adopt spinner + Unbound/Attach + dirty draft persistence', async () => {
  const { doc, calls, pushListeners } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { getState, setState } = await import('../../frontend/state.js');

  let readFileCalls = 0;
  const origDetail = globalThis.rjMusmul.workforce.getEmployeeDetail;
  const origReadFile = globalThis.rjMusmul.workforce.readEmployeeFile;
  const origListEmployees = globalThis.rjMusmul.workforce.listEmployees;
  const origCreateFromAccount = globalThis.rjMusmul.workforce.createEmployeeFromAccount;
  const origQueryJobs = globalThis.rjMusmul.studio.queryJobs;
  const origStudioSnap = globalThis.rjMusmul.studio.getSnapshot;
  const origAddRefBytes = globalThis.rjMusmul.studio.addReferenceBytes;

  const unboundEmp = {
    id: 'em_unbound',
    name: 'Unbound Agent',
    handle: 'unbound',
    description: 'No account yet',
    avatar: 1,
    accountId: null,
    accountAlias: null,
    swapMode: 'merge',
    autoSwap: false,
    syncedAt: null,
    syncError: null,
    syncErrorAt: null,
    skipped: [],
    createdAt: Date.now() - 10_000,
    updatedAt: Date.now() - 10_000,
    rev: 1,
    status: 'needs_account',
    accountTrouble: null,
    progress: null,
    fileCount: 3,
    totalBytes: 200,
    currentTask: null,
    openTasks: 0,
    runningTasks: 0,
    suggestion: null
  };

  let addedRefBytes = [];
  globalThis.rjMusmul.studio.addReferenceBytes = async (b64, name) => {
    addedRefBytes.push({ b64, name });
    return { id: 'ref-drop-1', filename: name, kind: 'image', width: 256, height: 256, bytes: 12 };
  };

  globalThis.rjMusmul.workforce.listEmployees = async () => {
    const base = await origListEmployees();
    return base.some((e) => e.id === 'em_unbound') ? base : [...base, unboundEmp];
  };

  globalThis.rjMusmul.workforce.getEmployeeDetail = async (id) => {
    if (id === 'em_unbound') {
      return {
        employee: unboundEmp,
        files: [
          { path: 'IDENTITY.md', size: 20, sha256: '1'.repeat(64), group: 'home', restorable: true },
          { path: 'config/agent.json', size: 30, sha256: '2'.repeat(64), group: 'config', restorable: false },
          { path: 'memory/2026-12-26.md', size: 40, sha256: '3'.repeat(64), group: 'memory', restorable: true }
        ],
        skills: [
          { dir: 'hooks', name: 'Hooks', description: 'Short hooks', path: 'workspace/custom-skills/hooks/SKILL.md', files: 1 }
        ],
        snapshots: [],
        swaps: [],
        cards: []
      };
    }
    const d = await origDetail(id);
    return {
      ...d,
      files: [
        ...d.files,
        { path: 'config/agent.json', size: 30, sha256: '4'.repeat(64), group: 'config', restorable: false },
        { path: 'memory/2026-12-26.md', size: 40, sha256: '5'.repeat(64), group: 'memory', restorable: true }
      ]
    };
  };

  globalThis.rjMusmul.workforce.readEmployeeFile = async (id, filePath) => {
    readFileCalls += 1;
    if (filePath === 'config/agent.json') {
      return { exists: true, path: filePath, size: 16, sha256: '4'.repeat(64), contentBase64: b64Utf8('{"model":"v1"}') };
    }
    if (filePath === 'memory/2026-12-26.md') {
      return { exists: true, path: filePath, size: 12, sha256: '5'.repeat(64), contentBase64: b64Utf8('Daily log 1') };
    }
    return origReadFile(id, filePath);
  };

  try {
    await bootstrapApp();
    await flush();

    // --- WORKFORCE 2.8 ---
    setState({ workforceTab: 'tasks', workforceSelectedId: 'em_1', studioTab: 'composer', studioComposerMode: 'text', studioComposerRefs: [] });
    navigateTo('workforce');
    await flush();

    // P26U-05: Workforce task autonomous switch uses .rj-switch wrapper with .rj-switch-track
    const autoChk = doc.getElementById('wfTaskAutonomous');
    assert.ok(autoChk && autoChk.parentNode.classList.contains('rj-switch'));
    assert.ok(autoChk.parentNode.querySelector('.rj-switch-track'));

    // P26U-11: Concise tab labels (Identity / Soul / Memory)
    const wfTabLabels = doc.querySelectorAll('[data-wf-tab]').map((el) => el.textContent.trim());
    assert.ok(wfTabLabels.includes('Identity'));
    assert.ok(wfTabLabels.includes('Soul'));
    assert.ok(wfTabLabels.includes('Memory'));
    assert.equal(wfTabLabels.includes('IDENTITY.md'), false);

    // P26U-07: Skills vs Files / Memory Logs separation + collapsed memory/<date>.md + read-only View for config/*
    doc.querySelector('[data-wf-tab="skills"]').dispatchEvent({ type: 'click' });
    await flush();
    const skillsSection = doc.querySelector('[data-wf-section="skills"]');
    const filesSection = doc.querySelector('[data-wf-section="files"]');
    assert.ok(skillsSection && filesSection);
    assert.ok(skillsSection.textContent.includes('Hooks'));
    const memDetails = doc.getElementById('wfMemoryLogsDetails');
    assert.ok(memDetails && !memDetails.hasAttribute('open'));
    assert.ok(memDetails.textContent.includes('memory/2026-12-26.md'));

    // config/agent.json (restorable === false) has read-only View button instead of Edit
    const fileButtons = filesSection.querySelectorAll('button');
    const viewBtn = fileButtons.find((b) => b.getAttribute('aria-label') === 'View config/agent.json');
    assert.ok(viewBtn, 'Expected View button for config/agent.json');
    assert.equal(viewBtn.textContent.trim(), 'View');
    assert.equal(fileButtons.some((b) => b.getAttribute('aria-label') === 'Edit config/agent.json'), false);
    viewBtn.dispatchEvent({ type: 'click' });
    await flush();
    const roViewer = doc.querySelector('.wf-readonly-viewer');
    assert.ok(roViewer && roViewer.readOnly === true && roViewer.value.includes('"model":"v1"'));
    assert.equal(doc.querySelector('.rc-modal [data-action="submit"]'), null);
    closeAllModals({ immediate: true });

    // P26U-12: Dirty markdown draft persists across route switch + Reload confirms before discarding + ensureMarkdownLoaded skips missing file IPC
    doc.querySelector('[data-wf-tab="identity"]').dispatchEvent({ type: 'click' });
    await flush();
    const editor = doc.getElementById('wfMarkdownEditor');
    editor.value = '# Identity\nUnsaved across route switch';
    editor.dispatchEvent({ type: 'input' });
    assert.equal(getState().workforceEditorDirty, true);
    assert.ok(getState().workforceDrafts['em_1:IDENTITY.md']?.dirty);

    navigateTo('studio');
    await flush();
    navigateTo('workforce');
    await flush();
    assert.equal(doc.getElementById('wfMarkdownEditor').value, '# Identity\nUnsaved across route switch');
    assert.equal(getState().workforceEditorDirty, true);

    // Dirty Reload opens confirmation modal; Cancel preserves edits, Confirm discards
    doc.getElementById('wfEditorReloadBtn').dispatchEvent({ type: 'click' });
    await flush();
    assert.ok(doc.querySelector('.rc-modal'));
    doc.querySelector('.rc-modal [data-action="cancel"]').dispatchEvent({ type: 'click' });
    assert.equal(doc.getElementById('wfMarkdownEditor').value, '# Identity\nUnsaved across route switch');

    doc.getElementById('wfEditorReloadBtn').dispatchEvent({ type: 'click' });
    await flush();
    doc.querySelector('.rc-modal [data-action="confirm"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.equal(getState().workforceEditorDirty, false);

    // Switch to Soul tab (not in em_1 detail.files) -> ensureMarkdownLoaded skips readEmployeeFile IPC
    const readsBeforeSoul = readFileCalls;
    doc.querySelector('[data-wf-tab="soul"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.equal(readFileCalls, readsBeforeSoul, 'ensureMarkdownLoaded should skip IPC when file absent from detail.files');
    assert.equal(doc.getElementById('wfEditorStatus').textContent, 'File not created yet');

    // P26U-08 & P26U-09: Delete Employee modal placeholder & exact name lock + Adopt submittingLabel spinner
    doc.getElementById('wfOptionsBtn').dispatchEvent({ type: 'click' });
    await flush();
    // Options modal uses CustomSelect & .rj-switch
    assert.ok(doc.querySelector('.rc-modal .rj-select-wrapper'));
    assert.ok(doc.querySelector('.rc-modal .rj-switch .rj-switch-track'));
    doc.getElementById('wfDeleteEmployeeBtn').dispatchEvent({ type: 'click' });
    await flush();
    const delInput = doc.getElementById('wfDeleteConfirmName');
    const delSubmit = doc.querySelector('.rc-modal [data-action="submit"]');
    assert.equal(delInput.placeholder, 'Type name to confirm');
    assert.equal(delSubmit.disabled, true);
    delInput.value = 'Wrong Name';
    delInput.dispatchEvent({ type: 'input' });
    assert.equal(delSubmit.disabled, true);
    delInput.value = 'Scriptwriter';
    delInput.dispatchEvent({ type: 'input' });
    assert.equal(delSubmit.disabled, false);
    closeAllModals({ immediate: true });

    // Adopt modal shows 'Adopting...' submittingLabel + inline spinner while pending
    let releaseAdopt;
    globalThis.rjMusmul.workforce.createEmployeeFromAccount = () =>
      new Promise((resolve) => {
        releaseAdopt = () => resolve(unboundEmp);
      });
    doc.getElementById('wfCreateBtn').dispatchEvent({ type: 'click' });
    doc.querySelector('[data-wf-create-mode="adopt"]').dispatchEvent({ type: 'click' });
    assert.ok(doc.querySelector('.rc-modal .rj-select-wrapper'));
    doc.getElementById('wfCreateName').value = 'Adopted Agent';
    const adoptSubmit = doc.querySelector('.rc-modal [data-action="submit"]');
    adoptSubmit.dispatchEvent({ type: 'click' });
    assert.ok(adoptSubmit.classList.contains('is-submitting'));
    assert.ok(adoptSubmit.querySelector('.rc-btn-spinner svg'));
    assert.equal(adoptSubmit.querySelector('.rc-btn-label').textContent, 'Adopting\u2026');
    releaseAdopt();
    await flush();
    closeAllModals({ immediate: true });

    // P26U-10 / CP2: Unbound employee shows calm amber Unbound badge, Attach label, disabled Sync with title + data-tooltip-disabled, and removes redundant titles
    doc.querySelector('[data-wf-emp-id="em_unbound"]').dispatchEvent({ type: 'click' });
    await flush();
    const unboundRow = doc.querySelector('[data-wf-emp-id="em_unbound"]');
    assert.ok(unboundRow.querySelector('.badge--warn').textContent.includes('Unbound'));
    assert.equal(doc.getElementById('wfHeaderAccount').textContent, 'No account attached');
    assert.equal(doc.getElementById('wfHeader').querySelector('.badge--warn'), null);
    assert.equal(doc.getElementById('wfHeader').hasAttribute('title'), false);
    const syncBtn = doc.getElementById('wfSyncBtn');
    assert.equal(syncBtn.disabled, true);
    assert.equal(syncBtn.getAttribute('title'), 'Attach an account first');
    assert.equal(syncBtn.getAttribute('data-tooltip-disabled'), 'true');
    const swapBtn = doc.getElementById('wfSwapBtn');
    assert.equal(swapBtn.textContent.trim(), 'Attach');
    assert.equal(swapBtn.hasAttribute('title'), false);
    assert.equal(doc.getElementById('wfExportZipBtn').hasAttribute('title'), false);
    assert.ok(doc.getElementById('wfOptionsBtn').getAttribute('title').includes('Employee options'));
    swapBtn.dispatchEvent({ type: 'click' });
    await flush();
    assert.ok(doc.querySelector('.rc-modal-title').textContent.includes('Attach Account'));
    assert.ok(doc.querySelector('.rc-modal .rj-select-wrapper'));
    closeAllModals({ immediate: true });

    // #14: Blocked-only picker shows disabled placeholder and disables #wfPreviewSwapBtn
    setState({
      deckSnapshot: {
        ...getState().deckSnapshot,
        accounts: [
          { id: 'acc-only-blk', name: '@only-blocked', routeMode: 'global_vpn', routeOpen: false, sleeping: false, pinned: false, radarStatus: 'idle', active: false, awake: false }
        ]
      }
    });
    doc.getElementById('wfSwapBtn').dispatchEvent({ type: 'click' });
    await flush();
    const blkDest = doc.getElementById('wfSwapDest');
    assert.ok(blkDest.textContent.includes('No ready accounts (connect VPN/proxy)'));
    assert.equal(doc.getElementById('wfPreviewSwapBtn').disabled, true);
    closeAllModals({ immediate: true });

    // --- STUDIO 2.8 ---
    navigateTo('studio');
    await flush();

    // P26U-03: Centered .studio-topbar without duplicate "Studio" heading
    const topbar = doc.querySelector('.studio-topbar');
    assert.ok(topbar);
    assert.equal(topbar.querySelector('h2'), null, 'Duplicate Studio heading must be removed');
    assert.ok(topbar.querySelector('.rc-settings-tabs'));

    // P26U-05: Studio Composer select is enhanced by CustomSelect (.rj-select-wrapper sibling)
    const composerAccSel = doc.getElementById('studioAccountSelect');
    assert.ok(composerAccSel && composerAccSel.classList.contains('rj-select'));
    assert.ok(composerAccSel.parentNode.querySelector('.rj-select-wrapper'));

    // P26U-04: Limit hint, Ctrl+Enter hint, drag-drop ref zone, and empty queue card
    doc.querySelector('[data-studio-mode="reference"]').dispatchEvent({ type: 'click' });
    const refPanel = doc.getElementById('studioRefPanel');
    assert.ok(doc.getElementById('studioRefLimit').textContent.includes('1 MP4 / 50 images'));
    assert.ok(doc.querySelector('.studio-submit-hint').textContent.includes('Ctrl'));
    refPanel.dispatchEvent({ type: 'dragover', preventDefault() {} });
    assert.ok(refPanel.classList.contains('is-drag-over'));
    refPanel.dispatchEvent({
      type: 'drop',
      preventDefault() {},
      dataTransfer: {
        files: [{ name: 'drop.png', type: 'image/png', size: 4, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer }]
      }
    });
    await flush();
    assert.equal(refPanel.classList.contains('is-drag-over'), false);
    assert.equal(addedRefBytes.length, 1);
    assert.equal(addedRefBytes[0].name, 'drop.png');
    assert.equal(doc.getElementById('studioRefLimit').textContent, '1 / 50');

    // Empty queue renders balanced .studio-empty-card inside #studioQueueList
    const emptySnap = { ...(await origStudioSnap()), jobs: [], counts: { unfinished: 0, review: 0, failedUnseen: 0, running: 0, assets: 0 }, rev: 50 };
    globalThis.rjMusmul.studio.getSnapshot = async () => emptySnap;
    globalThis.rjMusmul.studio.queryJobs = async () => ({ items: [], total: 0 });
    setState({ studioSnapshot: emptySnap });
    pushListeners.get('rjmm:studioChanged')({ type: 'job', payload: {} });
    await flush();
    assert.ok(doc.querySelector('#studioQueueList .studio-empty-card'));
    globalThis.rjMusmul.studio.getSnapshot = origStudioSnap;

    // Queue server-side docked pagination (mountPaginationBar / .rc-ac-pagination) inside merged Composer right panel
    const baseSnap = await origStudioSnap();
    globalThis.rjMusmul.studio.queryJobs = async (q) => {
      const limit = Number(q?.limit) || 50;
      const offset = Number(q?.offset) || 0;
      const total = 60;
      const all = Array.from({ length: total }, (_, idx) => ({
        ...baseSnap.jobs[idx % baseSnap.jobs.length],
        id: `job-pg-${idx + 1}`,
        seq: idx + 1,
        state: idx === 0 ? 'completed' : idx === 1 ? 'cancelled' : idx === 2 ? 'generating' : baseSnap.jobs[idx % baseSnap.jobs.length].state
      }));
      return { items: all.slice(offset, offset + limit), total };
    };
    setState({ studioQueueFilter: 'all', studioQueueSearch: '', studioQueuePage: 1, studioQueuePageSize: 25 });
    pushListeners.get('rjmm:studioChanged')({ type: 'job', payload: {} });
    await flush();
    const queueDock = doc.getElementById('studioQueuePagination');
    assert.ok(queueDock.querySelector('.rc-ac-pagination'));
    assert.ok(queueDock.textContent.includes('Showing 1-25 of 60'));
    assert.ok(queueDock.textContent.includes('Page 1 of 3'));
    assert.equal(doc.getElementById('studioQueueLoadMoreBtn'), null);
    // Settled rows carry .is-settled dimming class, running row carries .is-running + .row-border-glow
    assert.ok(doc.querySelector('[data-studio-job-id="job-pg-1"]').classList.contains('is-settled'));
    assert.ok(doc.querySelector('[data-studio-job-id="job-pg-2"]').classList.contains('is-settled'));
    const runningRow = doc.querySelector('[data-studio-job-id="job-pg-3"]');
    assert.ok(runningRow.classList.contains('is-running'));
    assert.ok(runningRow.querySelector('.row-border-glow'));
    assert.ok(runningRow.querySelector('.studio-job-main'));
    assert.ok(runningRow.querySelector('.studio-job-right'));
    assert.ok(runningRow.querySelector('.status-dot-badge'));
    // Next page button advances to Page 2
    queueDock.querySelector('[data-page-action="next"]').dispatchEvent({ type: 'click', bubbles: true });
    await flush();
    assert.ok(queueDock.textContent.includes('Showing 26-50 of 60'));
    assert.ok(queueDock.textContent.includes('Page 2 of 3'));

    // Batches tab: 2-column .studio-batch-card with .status-dot-badge, bordered Export CSV, .is-running + preserved .row-border-glow, zero .studio-progress-fill
    doc.querySelector('[data-studio-tab="batches"]').dispatchEvent({ type: 'click' });
    await flush();
    const batchCard = doc.querySelector('[data-studio-batch-id="b-1"]');
    assert.ok(batchCard.querySelector('.studio-batch-main'));
    assert.ok(batchCard.querySelector('.studio-batch-right'));
    assert.ok(batchCard.querySelector('.status-dot-badge'));
    assert.equal(batchCard.querySelector('.studio-progress-fill'), null, 'Obsolete progress bar fill must be removed');
    assert.equal(batchCard.querySelector('.studio-progress-track'), null, 'Obsolete progress bar track must be removed');
    const pauseBatchBtn = batchCard.querySelectorAll('.studio-batch-actions button').find((b) => b.textContent.includes('Pause'));
    assert.ok(pauseBatchBtn && pauseBatchBtn.classList.contains('btn') && !pauseBatchBtn.classList.contains('btn--ghost'));
    assert.ok(batchCard.querySelector('.studio-batch-menu-btn'));
    assert.ok(batchCard.classList.contains('is-running'));
    const glowBefore = batchCard.querySelector('.row-border-glow');
    assert.ok(glowBefore);
    const updatedBatchSnap = {
      ...baseSnap,
      rev: 99,
      batches: [
        {
          ...baseSnap.batches[0],
          rev: 2,
          counts: { ...baseSnap.batches[0].counts, completed: 3 }
        }
      ]
    };
    globalThis.rjMusmul.studio.getSnapshot = async () => updatedBatchSnap;
    pushListeners.get('rjmm:studioChanged')({ type: 'batch', payload: {} });
    await flush();
    const glowAfter = doc.querySelector('[data-studio-batch-id="b-1"] .row-border-glow');
    assert.equal(glowAfter, glowBefore, 'Running border glow node must be preserved across live updates');

    // Batch Builder modal has .rj-select CustomSelect wrappers, #studioBatchFileInput, and #studioBatchRefHint in Reference mode
    doc.getElementById('studioNewBatchBtn').dispatchEvent({ type: 'click' });
    await flush();
    assert.ok(doc.getElementById('studioBatchFileInput'));
    assert.ok(doc.querySelectorAll('.rc-modal .rj-select-wrapper').length >= 3);
    const batchRefHint = doc.getElementById('studioBatchRefHint');
    assert.ok(batchRefHint);
    assert.equal(batchRefHint.hidden, true);
    const batchModeSel = doc.getElementById('studioBatchMode');
    batchModeSel.value = 'reference';
    batchModeSel.dispatchEvent({ type: 'change' });
    assert.equal(batchRefHint.hidden, false);
    assert.ok(batchRefHint.textContent.includes('prompt,reference'));
    closeAllModals({ immediate: true });

    // Extend modal: syncStepper updates bounds/buttons when planType changes
    doc.querySelector('[data-studio-tab="library"]').dispatchEvent({ type: 'click' });
    await flush();
    doc.querySelector('[data-studio-asset-id="ast-vid-1"]').querySelectorAll('button').find((b) => b.textContent === 'Extend').dispatchEvent({ type: 'click' });
    await flush();
    const planTypeSel = doc.getElementById('studioExtendPlanType');
    const planValInp = doc.getElementById('studioExtendPlanVal');
    assert.ok(planTypeSel.parentNode.querySelector('.rj-select-wrapper'));
    planTypeSel.value = 'target';
    planTypeSel.dispatchEvent({ type: 'change' });
    assert.equal(planValInp.getAttribute('min'), '15');
    assert.equal(planValInp.getAttribute('max'), '60');
    assert.equal(planValInp.parentNode.querySelector('[data-step="-1"]').disabled, false);
    closeAllModals({ immediate: true });
  } finally {
    globalThis.rjMusmul.workforce.getEmployeeDetail = origDetail;
    globalThis.rjMusmul.workforce.readEmployeeFile = origReadFile;
    globalThis.rjMusmul.workforce.listEmployees = origListEmployees;
    globalThis.rjMusmul.workforce.createEmployeeFromAccount = origCreateFromAccount;
    globalThis.rjMusmul.studio.queryJobs = origQueryJobs;
    globalThis.rjMusmul.studio.getSnapshot = origStudioSnap;
    globalThis.rjMusmul.studio.addReferenceBytes = origAddRefBytes;
  }
});

test('2.9 Workforce & Studio polish: slim .wf-topbar, unified .wf-composer Ctrl+Enter, flex-shrink CSS, Studio compact toggles, Auto (0 ready) alert, Library List/Grid + Shift+Click range select + docked pagination', async () => {
  const { doc, calls } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await flush();

  // 1. Workforce slim .wf-topbar + unified .wf-composer + Ctrl+Enter assign + CSS flex-shrink: 0 guard
  setState({ workforceTab: 'tasks', workforceSelectedId: 'em_1' });
  navigateTo('workforce');
  await flush();

  const wfTopbar = doc.getElementById('wfHeader');
  assert.ok(wfTopbar && wfTopbar.classList.contains('wf-topbar'));
  assert.ok(wfTopbar.querySelector('.wf-tabs'));
  assert.ok(wfTopbar.querySelector('#wfHeaderActions'));

  const composer = doc.querySelector('.wf-composer');
  assert.ok(composer);
  assert.ok(composer.querySelector('.wf-composer-head'));
  assert.ok(composer.querySelector('.wf-composer-foot'));
  assert.equal(composer.querySelector('.wf-composer-row'), null);

  const taskPrompt = doc.getElementById('wfTaskPrompt');
  taskPrompt.value = 'Write 3 launch bullets';
  taskPrompt.dispatchEvent({ type: 'input' });
  taskPrompt.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, shiftKey: false, isComposing: false, preventDefault() {} });
  await flush();
  assert.equal(calls.assignTask.length, 1);
  assert.equal(calls.assignTask[0].prompt, 'Write 3 launch bullets');

  // CSS static check: flex-shrink: 0 on .wf-topbar, .wf-tabs, .wf-section-block, details.wf-collapsible
  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  for (const sel of ['.wf-topbar', '.wf-tabs', '.wf-section-block', 'details.wf-collapsible']) {
    const idx = pagesCss.indexOf(sel);
    assert.ok(idx !== -1, `Expected ${sel} in pages.css`);
    const blockEnd = pagesCss.indexOf('}', idx);
    const block = pagesCss.slice(idx, blockEnd);
    assert.ok(block.includes('flex-shrink: 0'), `Expected flex-shrink: 0 on ${sel} in pages.css`);
  }

  // 2. Studio Composer: full-height .studio-body--composer, compact toggles, Auto (N ready) + .studio-inline-alert when 0 ready
  setState({ studioTab: 'composer', studioComposerMode: 'text' });
  navigateTo('studio');
  await flush();

  assert.ok(doc.getElementById('studioBody').classList.contains('studio-body--composer'));
  const compactGroups = doc.querySelectorAll('.studio-composer-toggles .rj-segment-group--compact');
  assert.equal(compactGroups.length, 2);

  const accSel = doc.getElementById('studioAccountSelect');
  const autoOpt = accSel.querySelector('option[value="auto"]');
  assert.equal(autoOpt.textContent, 'Auto (2 ready)');
  const alertEl = doc.getElementById('studioAutoAlert');
  assert.ok(alertEl && alertEl.classList.contains('studio-inline-alert'));
  assert.equal(alertEl.hidden, true, 'Alert must be hidden when ready accounts > 0');

  // When 0 accounts have routeOpen=true, Auto (0 ready) shows .studio-inline-alert
  const snapZero = {
    ...getState().deckSnapshot,
    accounts: getState().deckSnapshot.accounts.map((a) => ({ ...a, routeOpen: false }))
  };
  setState({ deckSnapshot: snapZero });
  navigateTo('workforce');
  navigateTo('studio');
  await flush();
  assert.equal(doc.getElementById('studioAccountSelect').querySelector('option[value="auto"]').textContent, 'Auto (0 ready)');
  assert.equal(doc.getElementById('studioAutoAlert').hidden, false);

  // 3. Studio Library: docked pagination bar, List/Grid toggle (.is-list-view), Shift+Click range select (.has-selection)
  const origQueryAssets = globalThis.rjMusmul.studio.queryAssets;
  const threeAssets = [
    { id: 'ast-1', kind: 'image', filename: 'a1.png', width: 512, height: 512, bytes: 1000, favorite: false, missing: false, accountAlias: '@alpha', prompt: 'One', hasMuseSource: false, createdAt: Date.now() },
    { id: 'ast-2', kind: 'image', filename: 'a2.png', width: 512, height: 512, bytes: 1000, favorite: false, missing: false, accountAlias: '@alpha', prompt: 'Two', hasMuseSource: false, createdAt: Date.now() },
    { id: 'ast-3', kind: 'image', filename: 'a3.png', width: 512, height: 512, bytes: 1000, favorite: false, missing: false, accountAlias: '@alpha', prompt: 'Three', hasMuseSource: false, createdAt: Date.now() }
  ];
  globalThis.rjMusmul.studio.queryAssets = async () => ({ items: threeAssets, total: 3 });
  try {
    doc.querySelector('[data-studio-tab="library"]').dispatchEvent({ type: 'click' });
    await flush();

    assert.ok(doc.getElementById('studioBody').classList.contains('studio-body--docked'));
    const libDock = doc.getElementById('studioLibraryPagination');
    assert.ok(libDock.querySelector('.rc-ac-pagination'));
    assert.ok(libDock.textContent.includes('Showing 1-3 of 3'));

    const grid = doc.getElementById('studioLibraryGrid');
    assert.equal(grid.classList.contains('is-list-view'), false);
    doc.querySelector('[data-studio-lview="list"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.equal(grid.classList.contains('is-list-view'), true);
    doc.querySelector('[data-studio-lview="grid"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.equal(grid.classList.contains('is-list-view'), false);

    // Shift+Click range select from ast-1 to ast-3 selects all 3
    const chk1 = doc.querySelector('[data-studio-asset-id="ast-1"] .studio-asset-check');
    const chk3 = doc.querySelector('[data-studio-asset-id="ast-3"] .studio-asset-check');
    chk1.checked = true;
    chk1.dispatchEvent({ type: 'click', shiftKey: false, stopPropagation() {} });
    chk3.checked = true;
    chk3.dispatchEvent({ type: 'click', shiftKey: true, stopPropagation() {} });
    assert.equal(grid.classList.contains('has-selection'), true);
    assert.equal(doc.querySelector('[data-studio-asset-id="ast-2"] .studio-asset-check').checked, true);
    assert.ok(doc.querySelector('.studio-selection-bar').textContent.includes('3 selected'));
  } finally {
    globalThis.rjMusmul.studio.queryAssets = origQueryAssets;
  }
});

test('CP2 Studio & Workforce refinements: Job Details Muse Reply, Library lightbox modal, and Workforce header/button title cleanup', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { getState, setState } = await import('../../frontend/state.js');

  const origGetJobDetail = globalThis.rjMusmul.studio.getJobDetail;
  globalThis.rjMusmul.studio.getJobDetail = async (id) => ({
    job: {
      id,
      kind: 'image',
      state: 'completed',
      prompt: 'Obsidian studio desk',
      resultText: 'Generated a crisp 1024x1024 still with teal rim light.',
      accountId: 'acc-1',
      accountPref: 'auto'
    },
    attempts: [{ id: 'att-1', phase: 'generate', outcome: 'ok', accountId: 'acc-1', note: null }],
    assets: [
      {
        id: 'ast-img-1',
        kind: 'image',
        filename: 'img1.png',
        bytes: 120_000,
        width: 1024,
        height: 1024,
        missing: false
      }
    ]
  });

  try {
    await bootstrapApp();
    await flush();

    // 1. Workforce bound employee: no redundant title on #wfHeader, #wfSyncBtn, #wfSwapBtn, #wfExportZipBtn
    setState({ workforceSelectedEmployeeId: 'em_1', workforceTab: 'tasks' });
    navigateTo('workforce');
    await flush();
    assert.equal(doc.getElementById('wfHeader').hasAttribute('title'), false);
    assert.equal(doc.getElementById('wfSyncBtn').hasAttribute('title'), false);
    assert.equal(doc.getElementById('wfSyncBtn').hasAttribute('data-tooltip-disabled'), false);
    assert.equal(doc.getElementById('wfSwapBtn').hasAttribute('title'), false);
    assert.equal(doc.getElementById('wfExportZipBtn').hasAttribute('title'), false);
    assert.ok(doc.getElementById('wfOptionsBtn').getAttribute('title').includes('Employee options'));

    // 2. Studio Job Details shows Muse Reply when resultText is present
    setState({ studioTab: 'composer' });
    navigateTo('studio');
    await flush();
    const row1 = doc.querySelector('[data-studio-job-id="job-1"]');
    assert.ok(row1);
    row1.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click' });
    doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').find((b) => b.textContent.trim() === 'Details').dispatchEvent({ type: 'click' });
    await flush();
    const detailBody = doc.querySelector('.rc-modal-body');
    assert.ok(detailBody.textContent.includes('Muse Reply'));
    assert.ok(detailBody.textContent.includes('Generated a crisp 1024x1024 still with teal rim light.'));
    closeAllModals({ immediate: true });

    // 3. Studio Library clicking .studio-asset-thumb opens openMediaPreviewModal lightbox
    doc.querySelector('[data-studio-tab="library"]').dispatchEvent({ type: 'click' });
    await flush();
    const imgCard = doc.querySelector('[data-studio-asset-id="ast-img-1"]');
    assert.ok(imgCard);
    const thumb = imgCard.querySelector('.studio-asset-thumb');
    assert.ok(thumb && thumb.classList.contains('is-previewable'));
    // Clicking checkbox inside thumb does NOT open lightbox
    const chk = thumb.querySelector('.studio-asset-check');
    thumb.dispatchEvent({ type: 'click', target: chk });
    assert.equal(doc.querySelector('.studio-lightbox-stage'), null);
    // Clicking thumb itself opens lightbox with app://rjmm/__media/asset/... + Open External + Reveal in Folder
    thumb.dispatchEvent({ type: 'click', target: thumb });
    await flush();
    const lightboxImg = doc.querySelector('.studio-lightbox-img');
    assert.ok(lightboxImg, 'Expected .studio-lightbox-img inside lightbox modal');
    assert.equal(lightboxImg.getAttribute('src') || lightboxImg.src, 'app://rjmm/__media/asset/ast-img-1');
    const footerLeft = doc.querySelector('.rc-modal-footer-left');
    assert.ok(footerLeft && footerLeft.textContent.includes('Open External'));
    assert.ok(footerLeft.textContent.includes('Reveal in Folder'));
    closeAllModals({ immediate: true });
  } finally {
    globalThis.rjMusmul.studio.getJobDetail = origGetJobDetail;
  }
});

test('Studio UX: compact Queue rows + popover menu actions, Clear Finished confirm modal, and Batches accordion + Delete Batch', async () => {
  const { doc, calls, pushListeners } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { getState, setState } = await import('../../frontend/state.js');

  const origStudioSnap = globalThis.rjMusmul.studio.getSnapshot;
  const origQueryJobs = globalThis.rjMusmul.studio.queryJobs;
  const origDeleteJob = globalThis.rjMusmul.studio.deleteJob;
  const origClearFinished = globalThis.rjMusmul.studio.clearFinishedJobs;
  const origDeleteBatch = globalThis.rjMusmul.studio.deleteBatch;
  const origDeleteBatchDraft = globalThis.rjMusmul.studio.deleteBatchDraft;

  let currentJobs = [
    {
      seq: 10,
      id: 'ux-job-done',
      batchId: 'ux-b-done',
      kind: 'image',
      mode: 'text',
      operation: 'generate',
      prompt: 'Obsidian desk studio light with teal accent and reflections across matte metal',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      boundAccountId: null,
      state: 'completed',
      priority: 1,
      errorClass: null,
      errorMessage: null,
      clientRequestId: 'ux-req-1',
      createdAt: Date.now() - 90_000,
      updatedAt: Date.now() - 60_000,
      rev: 2,
      assets: [
        {
          id: 'ast-ux-1',
          kind: 'image',
          filename: 'ux1.png',
          bytes: 80_000,
          width: 1024,
          height: 1024,
          missing: false
        }
      ]
    },
    {
      seq: 11,
      id: 'ux-job-queued',
      batchId: null,
      kind: 'image',
      mode: 'text',
      operation: 'generate',
      prompt: 'Short queued prompt',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      boundAccountId: null,
      state: 'queued',
      priority: 1,
      errorClass: null,
      errorMessage: null,
      clientRequestId: 'ux-req-2',
      createdAt: Date.now() - 55_000,
      updatedAt: Date.now() - 50_000,
      rev: 1,
      assets: []
    },
    {
      seq: 12,
      id: 'ux-job-review',
      batchId: 'ux-b-run',
      kind: 'video',
      mode: 'text',
      operation: 'generate',
      prompt: 'Rain-lit neon window',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      boundAccountId: null,
      state: 'needs_review',
      priority: 1,
      errorClass: 'AMBIGUOUS_SUBMIT',
      errorMessage: 'Needs confirmation',
      clientRequestId: 'ux-req-3',
      createdAt: Date.now() - 45_000,
      updatedAt: Date.now() - 40_000,
      rev: 1,
      assets: []
    },
    {
      seq: 13,
      id: 'ux-job-refused',
      batchId: null,
      kind: 'image',
      mode: 'text',
      operation: 'generate',
      prompt: 'Blocked by policy',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      boundAccountId: null,
      state: 'failed',
      priority: 1,
      errorClass: 'CONTENT_REFUSED',
      errorMessage: 'Muse refused this prompt',
      clientRequestId: 'ux-req-4',
      createdAt: Date.now() - 35_000,
      updatedAt: Date.now() - 30_000,
      rev: 1,
      assets: []
    },
    {
      seq: 14,
      id: 'ux-job-failed-net',
      batchId: 'ux-b-done',
      kind: 'image',
      mode: 'text',
      operation: 'generate',
      prompt: 'Transient network failure',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      boundAccountId: null,
      state: 'failed',
      priority: 1,
      errorClass: 'NETWORK_ERROR',
      errorMessage: 'Socket closed',
      clientRequestId: 'ux-req-5',
      createdAt: Date.now() - 25_000,
      updatedAt: Date.now() - 20_000,
      rev: 1,
      assets: []
    }
  ];

  let currentBatches = [
    {
      id: 'ux-b-run',
      name: 'Active Batch',
      createdAt: Date.now() - 100_000,
      state: 'running',
      settings: { kind: 'video', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: [],
      counts: { total: 2, queued: 0, held: 0, running: 1, completed: 0, failed: 0, needsReview: 1, cancelled: 0 },
      rev: 1
    },
    {
      id: 'ux-b-done',
      name: 'Settled Batch',
      createdAt: Date.now() - 80_000,
      state: 'completed',
      settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: [],
      counts: { total: 2, queued: 0, held: 0, running: 0, completed: 1, failed: 1, needsReview: 0, cancelled: 0 },
      rev: 1
    },
    {
      id: 'ux-b-draft',
      name: 'Draft Batch',
      createdAt: Date.now() - 60_000,
      state: 'draft',
      settings: { kind: 'image', mode: 'text', accountPref: 'auto', repeat: 1 },
      rows: [],
      counts: { total: 1, queued: 0, held: 0, running: 0, completed: 0, failed: 0, needsReview: 0, cancelled: 0 },
      rev: 1
    }
  ];

  let snapRev = 10;
  const makeSnap = () => ({
    jobs: currentJobs,
    batches: currentBatches,
    chains: [],
    counts: {
      unfinished: currentJobs.filter((j) => ['queued', 'needs_review'].includes(j.state)).length,
      review: currentJobs.filter((j) => j.state === 'needs_review').length,
      failedUnseen: currentJobs.filter((j) => j.state === 'failed').length,
      running: 1,
      assets: 1
    },
    diskState: 'ok',
    diskFreeBytes: 10_000_000_000,
    compat: 'ok',
    busyConversations: {},
    rev: snapRev
  });

  globalThis.rjMusmul.studio.getSnapshot = async () => makeSnap();
  globalThis.rjMusmul.studio.queryJobs = async (q = {}) => {
    const items = q?.batchId
      ? currentJobs.filter((j) => j.batchId === q.batchId)
      : currentJobs;
    return { items, total: items.length };
  };
  globalThis.rjMusmul.studio.deleteJob = async (id) => {
    calls.deleteJob.push(id);
    currentJobs = currentJobs.filter((j) => j.id !== id);
    snapRev += 1;
    return { deleted: true };
  };
  globalThis.rjMusmul.studio.clearFinishedJobs = async () => {
    calls.clearFinishedJobs.push(true);
    const before = currentJobs.length;
    currentJobs = currentJobs.filter((j) => !['completed', 'failed', 'cancelled'].includes(j.state));
    snapRev += 1;
    return { deleted: before - currentJobs.length };
  };
  globalThis.rjMusmul.studio.deleteBatch = async (id) => {
    calls.deleteBatch.push(id);
    currentBatches = currentBatches.filter((b) => b.id !== id);
    snapRev += 1;
    return { deleted: true };
  };
  globalThis.rjMusmul.studio.deleteBatchDraft = async (id) => {
    calls.deleteBatchDraft.push(id);
    currentBatches = currentBatches.filter((b) => b.id !== id);
    snapRev += 1;
    return { ok: true };
  };

  try {
    await bootstrapApp();
    await flush();
    setState({ studioTab: 'composer', studioQueueFilter: 'all', studioQueueSearch: '', studioQueuePage: 1 });
    navigateTo('studio');
    await flush();

    // 1. Compact Queue row structure: .studio-job-right has ONLY .status-dot-badge and .studio-row-menu-btn
    const doneRow = doc.querySelector('[data-studio-job-id="ux-job-done"]');
    assert.ok(doneRow);
    const rightCol = doneRow.querySelector('.studio-job-right');
    assert.equal(rightCol.children.length, 2, '.studio-job-right must contain exactly 2 children');
    assert.ok(rightCol.children[0].classList.contains('status-dot-badge'));
    assert.ok(rightCol.children[1].classList.contains('studio-row-menu-btn'));

    // Prompt tooltip only set when prompt length > 48
    assert.equal(doneRow.querySelector('.studio-job-prompt').getAttribute('title'), currentJobs[0].prompt);
    const queuedRow = doc.querySelector('[data-studio-job-id="ux-job-queued"]');
    assert.equal(queuedRow.querySelector('.studio-job-prompt').hasAttribute('title'), false);

    // 2. Popover opens on document.body, clears button title while open, restores on Escape close
    const doneMenuBtn = doneRow.querySelector('.studio-row-menu-btn');
    assert.equal(doneMenuBtn.getAttribute('title'), 'Job actions');
    doneMenuBtn.dispatchEvent({ type: 'click' });
    const openMenu = doc.getElementById('studioRowMenu');
    assert.ok(openMenu && openMenu.parentNode === doc.body && openMenu.classList.contains('studio-row-menu'));
    assert.equal(doneMenuBtn.hasAttribute('title'), false, 'Trigger title must be cleared while popover is open');
    assert.equal(doneMenuBtn.getAttribute('aria-expanded'), 'true');
    assert.ok(doneRow.classList.contains('is-menu-open'));
    const doneMenuItems = openMenu.querySelectorAll('.studio-row-menu-item').map((el) => el.textContent.trim());
    assert.deepEqual(doneMenuItems, ['Open Preview', 'Details', 'Delete']);
    assert.ok(openMenu.querySelector('.studio-row-menu-sep'));

    doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    assert.equal(doc.getElementById('studioRowMenu'), null);
    assert.equal(doneMenuBtn.getAttribute('title'), 'Job actions', 'Trigger title must be restored on close');
    assert.equal(doneMenuBtn.getAttribute('aria-expanded'), 'false');

    // Contextual actions across job states
    // Queued: Details, Prioritize, Change Account, Cancel (no Delete)
    queuedRow.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click' });
    const queuedLabels = doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').map((el) => el.textContent.trim());
    assert.deepEqual(queuedLabels, ['Details', 'Prioritize', 'Change Account', 'Cancel']);

    // Needs review: Details, Import, Resend, Dismiss (no Delete)
    const reviewRow = doc.querySelector('[data-studio-job-id="ux-job-review"]');
    reviewRow.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click' });
    const reviewLabels = doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').map((el) => el.textContent.trim());
    assert.deepEqual(reviewLabels, ['Details', 'Import', 'Resend', 'Dismiss']);

    // CONTENT_REFUSED failed: Details, Delete (Retry omitted)
    const refusedRow = doc.querySelector('[data-studio-job-id="ux-job-refused"]');
    refusedRow.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click' });
    const refusedLabels = doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').map((el) => el.textContent.trim());
    assert.deepEqual(refusedLabels, ['Details', 'Delete']);

    // Non-refused failed: Details, Retry, Delete -> click Delete calls studioApi.deleteJob
    const netFailRow = doc.querySelector('[data-studio-job-id="ux-job-failed-net"]');
    netFailRow.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click' });
    const netFailLabels = doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').map((el) => el.textContent.trim());
    assert.deepEqual(netFailLabels, ['Details', 'Retry', 'Delete']);
    doc.querySelector('#studioRowMenu [data-menu-action="delete"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.deepEqual(calls.deleteJob, ['ux-job-failed-net']);
    assert.equal(doc.querySelector('[data-studio-job-id="ux-job-failed-net"]'), null);

    // 3. #studioClearFinishedBtn appears when finished jobs exist, opens confirm modal stating Library media is kept, and calls clearFinishedJobs
    const clearBtn = doc.getElementById('studioClearFinishedBtn');
    assert.ok(clearBtn && clearBtn.hidden === false);
    clearBtn.dispatchEvent({ type: 'click' });
    await flush();
    const confirmModal = doc.querySelector('.rc-modal');
    assert.ok(confirmModal);
    assert.ok(confirmModal.textContent.includes('Library'));
    assert.ok(confirmModal.textContent.includes('kept'));
    confirmModal.querySelector('[data-action="confirm"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.equal(calls.clearFinishedJobs.length, 1);
    assert.equal(doc.getElementById('studioClearFinishedBtn').hidden, true);

    // 4. Batches accordion: expand/collapse, child compact rows, survives snapshot re-renders, batch popover menu + Delete Batch
    // Restore batch child jobs for accordion inspection
    currentJobs = [
      {
        seq: 20,
        id: 'ux-b-child-1',
        batchId: 'ux-b-done',
        kind: 'image',
        mode: 'text',
        operation: 'generate',
        prompt: 'Batch child one completed',
        referenceIds: [],
        accountPref: 'auto',
        accountId: 'acc-1',
        boundAccountId: null,
        state: 'completed',
        priority: 1,
        errorClass: null,
        errorMessage: null,
        clientRequestId: 'ux-bc-1',
        createdAt: Date.now() - 40_000,
        updatedAt: Date.now() - 35_000,
        rev: 1,
        assets: []
      },
      {
        seq: 21,
        id: 'ux-b-child-2',
        batchId: 'ux-b-done',
        kind: 'image',
        mode: 'text',
        operation: 'generate',
        prompt: 'Batch child two failed',
        referenceIds: [],
        accountPref: 'auto',
        accountId: 'acc-1',
        boundAccountId: null,
        state: 'failed',
        priority: 1,
        errorClass: 'NETWORK_ERROR',
        errorMessage: 'Timeout',
        clientRequestId: 'ux-bc-2',
        createdAt: Date.now() - 30_000,
        updatedAt: Date.now() - 25_000,
        rev: 1,
        assets: []
      }
    ];
    snapRev += 1;

    doc.querySelector('[data-studio-tab="batches"]').dispatchEvent({ type: 'click' });
    await flush();

    const settledBatchCard = doc.querySelector('[data-studio-batch-id="ux-b-done"]');
    assert.ok(settledBatchCard);
    assert.equal(settledBatchCard.classList.contains('is-expanded'), false);
    assert.equal(settledBatchCard.querySelector('.studio-batch-body').hidden, true);
    // Settled batch primary inline action is bordered Export CSV
    const settledExportBtn = settledBatchCard.querySelector('.studio-batch-actions button');
    assert.ok(settledExportBtn && settledExportBtn.textContent.includes('Export CSV') && !settledExportBtn.classList.contains('btn--ghost'));

    // Click .studio-batch-head expands accordion and loads compact child job rows
    settledBatchCard.querySelector('.studio-batch-head').dispatchEvent({ type: 'click', target: settledBatchCard.querySelector('.studio-batch-text') });
    await flush();
    assert.equal(settledBatchCard.classList.contains('is-expanded'), true);
    assert.equal(settledBatchCard.querySelector('.studio-batch-chevron-btn').getAttribute('aria-expanded'), 'true');
    assert.equal(settledBatchCard.querySelector('.studio-batch-body').hidden, false);
    const childRows = settledBatchCard.querySelectorAll('.studio-batch-jobs .studio-job-row');
    assert.equal(childRows.length, 2);
    assert.equal(childRows[0].querySelector('.studio-job-right').children.length, 2);

    // Expanded state survives live snapshot re-render
    snapRev += 1;
    pushListeners.get('rjmm:studioChanged')({ type: 'batch', payload: {} });
    await flush();
    assert.equal(settledBatchCard.classList.contains('is-expanded'), true);
    assert.equal(settledBatchCard.querySelector('.studio-batch-body').hidden, false);
    assert.equal(settledBatchCard.querySelectorAll('.studio-batch-jobs .studio-job-row').length, 2);

    // Clicking .studio-batch-chevron-btn collapses it
    settledBatchCard.querySelector('.studio-batch-chevron-btn').dispatchEvent({ type: 'click' });
    assert.equal(settledBatchCard.classList.contains('is-expanded'), false);
    assert.equal(settledBatchCard.querySelector('.studio-batch-body').hidden, true);

    // Active batch menu: Cancel Remaining, Export CSV (no Delete Batch while running)
    const runBatchCard = doc.querySelector('[data-studio-batch-id="ux-b-run"]');
    runBatchCard.querySelector('.studio-batch-menu-btn').dispatchEvent({ type: 'click' });
    const runBatchMenu = doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').map((el) => el.textContent.trim());
    assert.deepEqual(runBatchMenu, ['Cancel Remaining', 'Export CSV']);

    // Settled batch menu: Retry Failed, Export CSV, Delete Batch -> calls studioApi.deleteBatch
    settledBatchCard.querySelector('.studio-batch-menu-btn').dispatchEvent({ type: 'click' });
    const settledBatchMenu = doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').map((el) => el.textContent.trim());
    assert.deepEqual(settledBatchMenu, ['Retry Failed', 'Export CSV', 'Delete Batch']);
    doc.querySelector('#studioRowMenu [data-menu-action="delete-batch"]').dispatchEvent({ type: 'click' });
    await flush();
    const delBatchModal = doc.querySelector('.rc-modal');
    assert.ok(delBatchModal && delBatchModal.textContent.includes('Library'));
    delBatchModal.querySelector('[data-action="confirm"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.deepEqual(calls.deleteBatch, ['ux-b-done']);

    // Draft batch fallback to deleteBatchDraft when rjMusmul.studio.deleteBatch is absent
    globalThis.rjMusmul.studio.deleteBatch = undefined;
    const draftBatchCard = doc.querySelector('[data-studio-batch-id="ux-b-draft"]');
    draftBatchCard.querySelector('.studio-batch-menu-btn').dispatchEvent({ type: 'click' });
    const draftBatchMenu = doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').map((el) => el.textContent.trim());
    assert.deepEqual(draftBatchMenu, ['Delete Batch']);
    doc.querySelector('#studioRowMenu [data-menu-action="delete-batch"]').dispatchEvent({ type: 'click' });
    await flush();
    doc.querySelector('.rc-modal [data-action="confirm"]').dispatchEvent({ type: 'click' });
    await flush();
    assert.deepEqual(calls.deleteBatchDraft, ['ux-b-draft']);

    closeAllModals({ immediate: true });
  } finally {
    globalThis.rjMusmul.studio.getSnapshot = origStudioSnap;
    globalThis.rjMusmul.studio.queryJobs = origQueryJobs;
    globalThis.rjMusmul.studio.deleteJob = origDeleteJob;
    globalThis.rjMusmul.studio.clearFinishedJobs = origClearFinished;
    globalThis.rjMusmul.studio.deleteBatch = origDeleteBatch;
    globalThis.rjMusmul.studio.deleteBatchDraft = origDeleteBatchDraft;
  }
});

test('K37-05: Workforce Backups renders Undo Swap only on failed non-undone swaps with destSnapshotId', async () => {
  const { doc, calls } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { navigateTo } = await import('../../frontend/router.js');

  const origGetDetail = globalThis.rjMusmul.workforce.getEmployeeDetail;
  globalThis.rjMusmul.workforce.getEmployeeDetail = async (id) => {
    const base = await origGetDetail(id);
    return {
      ...base,
      swaps: [
        {
          id: 'sw-done',
          employeeId: id,
          fromAccountId: 'acc-1',
          fromAlias: '@alpha',
          toAccountId: 'acc-2',
          toAlias: '@beta',
          mode: 'merge',
          reason: 'manual',
          state: 'done',
          step: 7,
          written: 2,
          deleted: 0,
          matched: 2,
          kept: 0,
          error: null,
          errorPath: null,
          destSnapshotId: 'sn-done',
          startedAt: Date.now() - 90_000,
          endedAt: Date.now() - 80_000,
          undoneAt: null,
          rev: 1
        },
        {
          id: 'sw-failed-no-snap',
          employeeId: id,
          fromAccountId: 'acc-1',
          fromAlias: '@alpha',
          toAccountId: 'acc-2',
          toAlias: '@beta',
          mode: 'merge',
          reason: 'manual',
          state: 'failed',
          step: 2,
          written: 0,
          deleted: 0,
          matched: 0,
          kept: 0,
          error: 'Failed before snapshot',
          errorPath: null,
          destSnapshotId: null,
          startedAt: Date.now() - 70_000,
          endedAt: Date.now() - 60_000,
          undoneAt: null,
          rev: 2
        },
        {
          id: 'sw-failed-undone',
          employeeId: id,
          fromAccountId: 'acc-1',
          fromAlias: '@alpha',
          toAccountId: 'acc-2',
          toAlias: '@beta',
          mode: 'merge',
          reason: 'manual',
          state: 'failed',
          step: 4,
          written: 1,
          deleted: 0,
          matched: 1,
          kept: 0,
          error: 'Already undone',
          errorPath: 'SOUL.md',
          destSnapshotId: 'sn-already-undone',
          startedAt: Date.now() - 50_000,
          endedAt: Date.now() - 40_000,
          undoneAt: Date.now() - 30_000,
          rev: 3
        },
        {
          id: 'sw-failed-undoable',
          employeeId: id,
          fromAccountId: 'acc-1',
          fromAlias: '@alpha',
          toAccountId: 'acc-2',
          toAlias: '@beta',
          mode: 'merge',
          reason: 'manual',
          state: 'failed',
          step: 4,
          written: 1,
          deleted: 0,
          matched: 1,
          kept: 0,
          error: 'Mid-swap failure',
          errorPath: 'SOUL.md',
          destSnapshotId: 'sn-fail-dest',
          startedAt: Date.now() - 20_000,
          endedAt: Date.now() - 10_000,
          undoneAt: null,
          rev: 4
        }
      ]
    };
  };

  try {
    await bootstrapApp();
    await flush();
    navigateTo('workforce');
    await flush();

    doc.querySelector('[data-wf-tab="backups"]').dispatchEvent({ type: 'click' });
    await flush();

    const undoBtns = doc
      .querySelectorAll('#wfTabBody button')
      .filter((b) => b.textContent === 'Undo Swap');
    assert.equal(
      undoBtns.length,
      1,
      'Undo Swap must render only for failed non-undone swaps with destSnapshotId'
    );

    undoBtns[0].dispatchEvent({ type: 'click' });
    await flush();
    const confirmBtn = doc.querySelector('.rc-modal [data-action="confirm"]');
    assert.ok(confirmBtn, 'Undo Swap should open confirm modal');
    confirmBtn.dispatchEvent({ type: 'click' });
    await flush();
    assert.deepEqual(calls.undoSwap, ['sw-failed-undoable']);

    closeAllModals({ immediate: true });
  } finally {
    globalThis.rjMusmul.workforce.getEmployeeDetail = origGetDetail;
  }
});

test('Phase 4.6 M-01/M-24/M-41/M-45: Studio hides Delete on workforce jobs, Clear Finished copy, Cancel on submitting/downloading/download_retry, IME guard, and Workforce/Studio aria-labels', async () => {
  const { doc, calls } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');

  const flush = () => new Promise((r) => setTimeout(r, 20));
  const now = Date.now();
  const jobs = [
    {
      seq: 1,
      id: 'wf-turn-job',
      origin: 'workforce',
      kind: 'chat',
      mode: 'text',
      operation: 'generate',
      prompt: 'Completed employee task turn',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      state: 'completed',
      priority: 1,
      clientRequestId: 'staff-turn:t1:1',
      createdAt: now - 10_000,
      updatedAt: now - 5_000,
      rev: 1,
      assets: []
    },
    {
      seq: 2,
      id: 'st-submitting-job',
      origin: 'studio',
      kind: 'image',
      mode: 'text',
      operation: 'generate',
      prompt: 'Active submitting image',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      state: 'submitting',
      priority: 1,
      clientRequestId: 'st-sub-1',
      createdAt: now - 8_000,
      updatedAt: now - 4_000,
      rev: 1,
      assets: []
    },
    {
      seq: 3,
      id: 'st-dl-retry-job',
      origin: 'studio',
      kind: 'image',
      mode: 'text',
      operation: 'generate',
      prompt: 'Retrying download image',
      referenceIds: [],
      accountPref: 'auto',
      accountId: 'acc-1',
      state: 'download_retry',
      priority: 1,
      clientRequestId: 'st-dl-1',
      createdAt: now - 6_000,
      updatedAt: now - 2_000,
      rev: 1,
      assets: []
    }
  ];

  globalThis.rjMusmul.studio.getSnapshot = async () => ({
    jobs,
    batches: [],
    chains: [],
    counts: { unfinished: 2, review: 0, failedUnseen: 0, running: 1, completed: 1, assets: 0 },
    diskState: 'ok',
    diskFreeBytes: 10_000_000_000,
    compat: 'ok',
    busyConversations: {},
    rev: 99
  });
  globalThis.rjMusmul.studio.queryJobs = async () => ({ items: jobs, total: jobs.length });

  await bootstrapApp();
  await flush();

  // M-45: Workforce aria-labels on employee search, task title/prompt, reply, and markdown editor
  setState({ workforceSelectedEmployeeId: 'em_1', workforceTab: 'tasks' });
  navigateTo('workforce');
  await flush();
  assert.ok(doc.getElementById('wfSearchInput').getAttribute('aria-label'));
  assert.ok(doc.getElementById('wfTaskTitle').getAttribute('aria-label'));
  assert.ok(doc.getElementById('wfTaskPrompt').getAttribute('aria-label'));
  const replyInp = doc.getElementById('wfTaskReplyInput');
  if (replyInp) {
    assert.ok(replyInp.getAttribute('aria-label'));
  }
  doc.querySelector('[data-wf-tab="soul"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(doc.getElementById('wfMarkdownEditor').getAttribute('aria-label'));

  // Switch to Studio
  setState({ studioTab: 'composer', studioQueueFilter: 'all', studioQueueSearch: '', studioQueuePage: 1 });
  navigateTo('studio');
  await flush();

  // M-45: Studio queue & library search aria-labels
  assert.ok(doc.getElementById('studioQueueSearch').getAttribute('aria-label'));

  // M-41: Studio prompt Ctrl+Enter ignores IME composing events
  const promptEl = doc.getElementById('studioPromptInput');
  const beforeCreate = calls.createJobs.length;
  promptEl.value = 'Composing test prompt';
  promptEl.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, isComposing: true, preventDefault() {} });
  promptEl.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, keyCode: 229, preventDefault() {} });
  await flush();
  assert.equal(calls.createJobs.length, beforeCreate, 'IME composing Ctrl+Enter must not submit Studio job');

  // M-01: Workforce job row hides Delete action
  const wfRow = doc.querySelector('[data-studio-job-id="wf-turn-job"]');
  assert.ok(wfRow);
  wfRow.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click', stopPropagation() {} });
  await flush();
  assert.equal(
    doc.querySelector('#studioRowMenu [data-menu-action="delete"]'),
    null,
    'origin=workforce job must not offer per-row Delete action'
  );
  wfRow.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click', stopPropagation() {} });

  // M-24: submitting & download_retry jobs expose Cancel action
  for (const jobId of ['st-submitting-job', 'st-dl-retry-job']) {
    const row = doc.querySelector(`[data-studio-job-id="${jobId}"]`);
    assert.ok(row);
    row.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click', stopPropagation() {} });
    await flush();
    assert.ok(
      doc.querySelector('#studioRowMenu [data-menu-action="cancel"]'),
      `Job ${jobId} must expose Cancel action`
    );
    row.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click', stopPropagation() {} });
  }

  // M-01: Clear Finished confirm copy clarifies AI Employee answers, Direct/Group chats, and Library media are kept
  doc.getElementById('studioClearFinishedBtn').dispatchEvent({ type: 'click' });
  await flush();
  const confirmText = doc.querySelector('.rc-modal-body').textContent;
  assert.ok(confirmText.includes('AI Employee task answers'));
  assert.ok(confirmText.includes('Direct/Group chats'));
  assert.ok(confirmText.includes('Library media files are kept'));
  closeAllModals({ immediate: true });

  // Library tab search aria-label
  doc.querySelector('[data-studio-tab="library"]').dispatchEvent({ type: 'click' });
  await flush();
  assert.ok(doc.getElementById('studioLibrarySearch').getAttribute('aria-label'));
});

test('P1-09: Studio Lightbox replaces video element with codec fallback panel on error event', async () => {
  const { doc } = setupDom();
  const openedFiles = [];
  const openedFolders = [];
  const origOpenFile = globalThis.rjMusmul.studio.openAssetFile;
  const origOpenFolder = globalThis.rjMusmul.studio.openAssetFolder;
  globalThis.rjMusmul.studio.openAssetFile = async (id) => {
    openedFiles.push(id);
    return true;
  };
  globalThis.rjMusmul.studio.openAssetFolder = (id) => {
    openedFolders.push(id);
    return true;
  };
  try {
    const { bootstrapApp } = await import('../../frontend/app.js');
    const { navigateTo } = await import('../../frontend/router.js');
    const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');

    await bootstrapApp();
    await navigateTo('studio');
    await flush();

    doc.querySelector('[data-studio-tab="library"]').dispatchEvent({ type: 'click' });
    await flush();

    const vidCard = doc.querySelector('[data-studio-asset-id="ast-vid-1"]');
    assert.ok(vidCard, 'Expected seeded video asset ast-vid-1 in Library');
    const thumb = vidCard.querySelector('.studio-asset-thumb');
    assert.ok(thumb);
    thumb.dispatchEvent({ type: 'click', target: thumb });
    await flush();

    const videoEl = doc.querySelector('.studio-lightbox-video');
    assert.ok(videoEl, 'Expected <video> inside Lightbox before codec error');

    // Simulate Electron stock Chromium H.264/AAC MEDIA_ELEMENT_ERROR (code === 4)
    videoEl.error = { code: 4, message: 'MEDIA_ELEMENT_ERROR: Format error' };
    videoEl.dispatchEvent({ type: 'error' });
    await flush();

    assert.equal(doc.querySelector('.studio-lightbox-video'), null);
    const fallback = doc.querySelector('.studio-lightbox-fallback');
    assert.ok(fallback, 'Expected codec fallback panel after video error');
    assert.match(fallback.textContent, /cannot decode this video/i);

    const buttons = Array.from(fallback.querySelectorAll('button'));
    const openExtBtn = buttons.find((b) => b.textContent.includes('Open External'));
    const showFolderBtn = buttons.find((b) => b.textContent.includes('Show in Folder'));
    assert.ok(openExtBtn, 'Expected prominent Open External button in fallback panel');
    assert.ok(showFolderBtn, 'Expected Show in Folder button in fallback panel');

    openExtBtn.dispatchEvent({ type: 'click' });
    showFolderBtn.dispatchEvent({ type: 'click' });
    await flush();
    assert.deepEqual(openedFiles, ['ast-vid-1']);
    assert.deepEqual(openedFolders, ['ast-vid-1']);

    closeAllModals({ immediate: true });
  } finally {
    globalThis.rjMusmul.studio.openAssetFile = origOpenFile;
    globalThis.rjMusmul.studio.openAssetFolder = origOpenFolder;
  }
});

test('Batch 2 P1-07 & P2-04: Studio and Workforce submit preconditions disable reactively with tooltips, and Studio counter anchors in .studio-prompt-header', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');
  const { patchStudioLive } = await import('../../frontend/pages/studio.js');
  const { patchWorkforceLive } = await import('../../frontend/pages/workforce.js');

  await bootstrapApp();
  await flush();

  // --- Studio P2-04 & P1-07 ---
  setState({ studioTab: 'composer' });
  navigateTo('studio');
  await flush();

  const counterEl = doc.getElementById('studioPromptCounter');
  const promptHeader = counterEl?.parentNode;
  assert.ok(promptHeader && promptHeader.classList.contains('studio-prompt-header'), 'Counter must sit inside .studio-prompt-header');
  const promptLabel = promptHeader.querySelector('label[for="studioPromptInput"]');
  assert.ok(promptLabel && promptLabel.textContent === 'Prompt');

  const genBtn = doc.getElementById('studioGenerateBtn');
  const promptInp = doc.getElementById('studioPromptInput');
  // Ready accounts > 0, empty prompt -> disabled
  assert.equal(genBtn.disabled, true);
  assert.equal(genBtn.getAttribute('data-tooltip-disabled'), 'true');
  assert.equal(genBtn.title, 'Enter a prompt to queue.');

  // Ready accounts > 0, non-empty prompt -> enabled
  promptInp.value = 'Obsidian desk lamp';
  promptInp.dispatchEvent({ type: 'input' });
  assert.equal(genBtn.disabled, false);
  assert.equal(genBtn.getAttribute('data-tooltip-disabled'), null);
  assert.equal(counterEl.textContent, '18 / 4000');

  // Whitespace-only prompt -> disabled
  promptInp.value = '   ';
  promptInp.dispatchEvent({ type: 'input' });
  assert.equal(genBtn.disabled, true);
  assert.equal(genBtn.title, 'Enter a prompt to queue.');

  // Live snapshot drops ready accounts to 0 with empty prompt -> combined tooltip
  const savedDeck = getState().deckSnapshot;
  setState({
    deckSnapshot: {
      ...savedDeck,
      accounts: savedDeck.accounts.map((a) => ({ ...a, routeOpen: false }))
    }
  });
  patchStudioLive(getState());
  assert.equal(genBtn.disabled, true);
  assert.equal(genBtn.getAttribute('data-tooltip-disabled'), 'true');
  assert.equal(genBtn.title, 'Connect a ready Muse account and enter a prompt first.');

  // Ready accounts === 0 with prompt -> account tooltip
  promptInp.value = 'Neon mic';
  promptInp.dispatchEvent({ type: 'input' });
  assert.equal(genBtn.disabled, true);
  assert.equal(genBtn.title, 'Connect a ready Muse account first.');

  // Restore ready account -> re-enables reactively on live snapshot
  setState({ deckSnapshot: savedDeck });
  patchStudioLive(getState());
  assert.equal(genBtn.disabled, false);

  // --- Workforce P1-07 ---
  setState({ workforceSelectedEmployeeId: 'em_1', workforceTab: 'tasks' });
  navigateTo('workforce');
  await flush();

  const assignBtn = doc.getElementById('wfAssignTaskBtn');
  const briefInp = doc.getElementById('wfTaskPrompt');
  // Bound employee, empty brief -> disabled
  assert.equal(assignBtn.disabled, true);
  assert.equal(assignBtn.getAttribute('data-tooltip-disabled'), 'true');
  assert.equal(assignBtn.title, 'Enter a task brief to assign.');

  // Bound employee, non-empty brief -> enabled
  briefInp.value = 'Draft Q1 brief';
  briefInp.dispatchEvent({ type: 'input' });
  assert.equal(assignBtn.disabled, false);
  assert.equal(assignBtn.getAttribute('data-tooltip-disabled'), null);

  // Employee becomes Unbound with brief still typed -> disabled
  const savedEmployees = getState().workforceEmployees;
  setState({
    workforceEmployees: savedEmployees.map((e) => ({ ...e, accountId: null, accountAlias: null, status: 'needs_account' }))
  });
  patchWorkforceLive(getState());
  assert.equal(assignBtn.disabled, true);
  assert.equal(assignBtn.getAttribute('data-tooltip-disabled'), 'true');
  assert.equal(assignBtn.title, 'Attach an account first.');

  // Unbound employee, empty brief -> combined tooltip
  briefInp.value = '  ';
  briefInp.dispatchEvent({ type: 'input' });
  assert.equal(assignBtn.disabled, true);
  assert.equal(assignBtn.title, 'Attach an account and enter a task brief first.');

  // Re-attach account via live snapshot + enter brief -> enabled
  setState({ workforceEmployees: savedEmployees });
  patchWorkforceLive(getState());
  briefInp.value = 'Resume task';
  briefInp.dispatchEvent({ type: 'input' });
  assert.equal(assignBtn.disabled, false);
});

test('Phase 5.1 Tier A/B Studio & Workforce: sr-only h1, btn--accent-soft batch Start, keyboard asset preview, img width/height, and attempt cap', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { patchStudioLive } = await import('../../frontend/pages/studio.js');
  const flush = () => new Promise((r) => setTimeout(r, 20));

  const manyAttempts = Array.from({ length: 25 }, (_, i) => ({
    phase: `phase_${i + 1}`,
    outcome: 'ok',
    accountId: 'acc_1',
    note: ''
  }));
  const origDetail = globalThis.rjMusmul.studio.getJobDetail;
  const origQueryJobs = globalThis.rjMusmul.studio.queryJobs;
  const mockJob = { id: 'j_many', kind: 'image', state: 'completed', prompt: 'cap test', accountId: 'acc_1', updatedAt: Date.now() };
  globalThis.rjMusmul.studio.queryJobs = async () => ({ items: [mockJob], total: 1 });
  globalThis.rjMusmul.studio.getJobDetail = async () => ({
    job: { id: 'j_many', kind: 'image', state: 'completed', prompt: 'cap test', resultText: '' },
    attempts: manyAttempts,
    assets: []
  });

  try {
    await bootstrapApp();
    navigateTo('workforce');
    await flush();
    const wfH1 = doc.querySelector('#pageStage h1.sr-only');
    assert.ok(wfH1 && wfH1.textContent === 'Workforce');
    const wfSearchIcon = doc.querySelector('.wf-search-wrap .deck-search-icon');
    assert.equal(wfSearchIcon?.getAttribute('aria-hidden'), 'true');

    navigateTo('studio');
    await flush();
    setState({
      studioTab: 'batches',
      studioSnapshot: {
        rev: 10,
        counts: { unfinished: 1, running: 0, review: 0, failed: 0, completed: 1, assets: 1 },
        jobs: [{ id: 'j_many', kind: 'image', state: 'completed', prompt: 'cap test', accountId: 'acc_1', updatedAt: Date.now() }],
        batches: [{ id: 'b_draft', name: 'Draft Batch', state: 'draft', totalCount: 1, counts: { queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0 }, createdAt: Date.now(), updatedAt: Date.now() }],
        chains: []
      },
      studioAssets: {
        items: [{ id: 'a_prev', kind: 'image', filename: 'img.png', prompt: 'sunset', width: 640, height: 360, bytes: 1024, missing: false }],
        total: 1
      }
    });
    patchStudioLive(getState());
    await flush();

    const stH1 = doc.querySelector('#pageStage h1.sr-only');
    assert.ok(stH1 && stH1.textContent === 'Studio');
    const batchStart = doc.querySelector('[data-studio-batch-id="b_draft"] .studio-batch-actions button');
    assert.ok(batchStart);
    assert.equal(batchStart.textContent, 'Start');
    assert.equal(batchStart.classList.contains('btn--accent-soft'), true);
    assert.equal(batchStart.classList.contains('btn--primary'), false);

    // Library thumbnail keyboard preview + explicit img width/height
    setState({ studioTab: 'library' });
    patchStudioLive(getState());
    await flush();
    const thumb = doc.querySelector('.studio-asset-thumb');
    assert.equal(thumb.getAttribute('role'), 'button');
    assert.equal(thumb.getAttribute('tabindex'), '0');
    const img = thumb.querySelector('img');
    assert.equal(img.getAttribute('width'), '640');
    assert.equal(img.getAttribute('height'), '360');
    thumb.dispatchEvent({ type: 'keydown', key: 'Enter', target: thumb, preventDefault() {} });
    await flush();
    assert.equal(doc.querySelector('.rc-modal-title')?.textContent, 'img.png');
    const lbImg = doc.querySelector('.studio-lightbox-img');
    assert.equal(lbImg?.getAttribute('width'), '640');
    assert.equal(lbImg?.getAttribute('height'), '360');
    closeAllModals({ immediate: true });

    // Composer Job Details attempt cap (>20 renders Show all 25 attempts)
    setState({ studioTab: 'composer', studioQueueFilter: 'all', studioQueueSearch: '' });
    patchStudioLive(getState());
    await flush();
    const row = doc.querySelector('[data-studio-job-id="j_many"]');
    assert.ok(row);
    row.querySelector('.studio-row-menu-btn').dispatchEvent({ type: 'click' });
    doc.querySelectorAll('#studioRowMenu .studio-row-menu-item').find((b) => b.textContent.trim() === 'Details').dispatchEvent({ type: 'click' });
    await flush();
    assert.equal(doc.querySelectorAll('.wf-item-card--compact').length, 20);
    const showAllBtn = doc.querySelectorAll('.rc-modal-body button').find((b) => b.textContent === 'Show all 25 attempts');
    assert.ok(showAllBtn);
    showAllBtn.dispatchEvent({ type: 'click' });
    assert.equal(doc.querySelectorAll('.wf-item-card--compact').length, 25);
    closeAllModals({ immediate: true });
  } finally {
    globalThis.rjMusmul.studio.getJobDetail = origDetail;
    globalThis.rjMusmul.studio.queryJobs = origQueryJobs;
  }
});

test('Sub-Phase 5.3 A2/B2/B3/B4: Studio overlay select, framed Library video actions, Review badge class, and responsive Workforce task rows', async () => {
  const { doc } = setupDom();
  const { setState, getState } = await import('../../frontend/state.js');
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { renderStudioPage, patchStudioLive } = await import('../../frontend/pages/studio.js');
  const { renderWorkforcePage, patchWorkforceLive } = await import('../../frontend/pages/workforce.js');
  const stage = doc.getElementById('pageStage');

  // Studio: A2 overlay select, B4 Review warning pill classes, B2 framed Library video actions
  setState({
    studioTab: 'composer',
    studioSnapshot: {
      diskState: 'ok',
      compat: 'ok',
      counts: { unfinished: 1, running: 0, review: 1, failed: 0, completed: 1, assets: 1 },
      jobs: [],
      batches: [],
      chains: []
    },
    studioAssets: {
      items: [
        {
          id: 'vid_1',
          kind: 'video',
          filename: 'clip.mp4',
          prompt: 'ocean waves',
          width: 1280,
          height: 720,
          durationMs: 5000,
          bytes: 204800,
          favorite: true,
          missing: false
        }
      ],
      total: 1
    }
  });
  const cleanupStudio = renderStudioPage(stage);
  await flush();

  const accSel = doc.getElementById('studioAccountSelect');
  assert.ok(accSel, 'Expected #studioAccountSelect');
  const accInst = CustomSelect.instances.get(accSel);
  assert.ok(accInst && accInst.overlay === true, 'Expected #studioAccountSelect to enable overlay: true');

  const warnings = stage.querySelector('.studio-topbar-warnings');
  assert.ok(warnings, 'Expected .studio-topbar-warnings');
  assert.equal(warnings.classList.contains('has-only-review'), true);
  assert.ok(warnings.querySelector('.studio-topbar-review-badge[data-studio-warning="review"]'));

  setState({ studioTab: 'library' });
  patchStudioLive(getState());
  await flush();

  const acts = stage.querySelector('.studio-asset-actions');
  assert.ok(acts, 'Expected .studio-asset-actions');
  const primaryGroup = acts.querySelector('.studio-asset-actions-primary');
  const iconGroup = acts.querySelector('.studio-asset-actions-icons');
  assert.ok(primaryGroup && iconGroup, 'Expected primary and icon action groups');
  const primaryBtns = primaryGroup.querySelectorAll('button');
  assert.equal(primaryBtns.length, 2, 'Expected Ref and Extend buttons on video card');
  assert.equal(primaryBtns[0].textContent, 'Ref');
  assert.equal(primaryBtns[0].classList.contains('btn--ghost'), false);
  assert.equal(primaryBtns[0].classList.contains('btn--sm'), true);
  assert.equal(primaryBtns[1].textContent, 'Extend');
  assert.equal(primaryBtns[1].classList.contains('btn--ghost'), false);
  assert.equal(primaryBtns[1].classList.contains('btn--sm'), true);
  const iconBtns = iconGroup.querySelectorAll('button.studio-asset-icon-btn');
  assert.equal(iconBtns.length, 4, 'Expected star, open, reveal, and trash icon buttons');
  assert.equal(iconBtns[0].classList.contains('is-active'), true);
  cleanupStudio?.();

  // Workforce: B3 structured 2-line task row DOM + CSS invariants
  stage.innerHTML = '';
  const cleanupWf = renderWorkforcePage(stage);
  await flush();
  patchWorkforceLive(getState());
  await flush();
  const taskRow = stage.querySelector('.wf-task-row');
  assert.ok(taskRow, 'Expected at least one .wf-task-row');
  assert.ok(taskRow.querySelector('.wf-task-row-main .wf-task-code'));
  assert.ok(taskRow.querySelector('.wf-task-row-main .wf-task-title'));
  assert.ok(taskRow.querySelector('.wf-task-row-meta .badge'));
  assert.ok(taskRow.querySelector('.wf-task-row-meta .wf-task-time'));
  cleanupWf?.();

  const customSelectSrc = fs.readFileSync(path.resolve('frontend/components/custom_select.js'), 'utf8');
  assert.ok(customSelectSrc.includes('.studio-composer-card'));

  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  assert.ok(/\.studio-library-grid\s*\{[\s\S]*?minmax\(240px,\s*1fr\)/.test(pagesCss));
  assert.ok(/\.wf-task-code\s*\{[\s\S]*?white-space:\s*nowrap;[\s\S]*?flex-shrink:\s*0;/.test(pagesCss));
  assert.ok(pagesCss.includes('@media (max-width: 1040px)'));
  assert.ok(pagesCss.includes('.studio-topbar-review-badge'));
  assert.ok(pagesCss.includes('.studio-topbar-warnings.has-only-review'));
});

test('Sub-Phase 5.4 A7/A11/B8/B10/C6/C7: Studio metric chips, non-code Prompts textarea, 32px modal footer left buttons, framed Clear Finished/Details, pluralization, Workforce status priority & empty search disable', async () => {
  const { doc } = setupDom();
  const { setState, getState } = await import('../../frontend/state.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { renderWorkforcePage, patchWorkforceLive } = await import('../../frontend/pages/workforce.js');
  const { renderStudioPage } = await import('../../frontend/pages/studio.js');
  const stage = doc.getElementById('pageStage');

  // C6: Workforce empty state disables search and labels Import button clearly
  setState({ workforceEmployees: [], workforceSelectedEmployeeId: null });
  const cleanupWfEmpty = renderWorkforcePage(stage, getState());
  await flush();
  assert.equal(doc.getElementById('wfSearchInput').disabled, true);
  assert.ok(doc.getElementById('wfImportZipBtn').textContent.includes('Import'));
  assert.equal(doc.getElementById('wfImportZipBtn').classList.contains('btn--icon'), false);

  // B10: Sync Error and Waiting badges override Idle; A11: Employee Options footer left buttons drop btn--sm
  setState({
    workforceEmployees: [
      { id: 'e-err', name: 'ErrBot', status: 'idle', syncError: 'Disk full', accountId: 'a1', accountAlias: '@a1' },
      { id: 'e-wait', name: 'WaitBot', status: 'idle', syncError: null, currentTask: { code: 'V-1', state: 'waiting_account' }, accountId: 'a1', accountAlias: '@a1' }
    ],
    workforceSelectedEmployeeId: 'e-err'
  });
  patchWorkforceLive(getState());
  await flush();
  assert.equal(doc.getElementById('wfSearchInput').disabled, false);
  assert.equal(doc.querySelector('[data-wf-emp-id="e-err"] .badge').textContent, 'Sync Error');
  assert.equal(doc.querySelector('[data-wf-emp-id="e-wait"] .badge').textContent, 'Waiting');
  const optBtn = doc.getElementById('wfOptionsBtn');
  if (optBtn) {
    optBtn.dispatchEvent({ type: 'click' });
    await flush();
    const detachBtn = doc.getElementById('wfDetachBtn');
    const delBtn = doc.getElementById('wfDeleteEmployeeBtn');
    if (detachBtn) assert.equal(detachBtn.classList.contains('btn--sm'), false);
    if (delBtn) assert.equal(delBtn.classList.contains('btn--sm'), false);
    closeAllModals({ immediate: true });
  }
  cleanupWfEmpty?.();

  // Studio: A7 non-code Prompts textarea, A11 32px Save Draft button, B8 framed Clear Finished & Details + step pluralization, C7 job pluralization
  const origCreateJobs = globalThis.rjMusmul.studio.createJobs;
  const origGetSnapshot = globalThis.rjMusmul.studio.getSnapshot;
  const mockSnap = {
    jobs: [
      { id: 'jb-done', kind: 'image', mode: 'text', prompt: 'Done', state: 'completed', createdAt: Date.now() }
    ],
    batches: [],
    chains: [
      { id: 'ch-p1', status: 'running', mode: 'auto', stepsDone: 1, maxSteps: 1, plan: { type: 'steps', value: 1 }, lastDurationMs: 1000 },
      { id: 'ch-p4', status: 'running', mode: 'auto', stepsDone: 2, maxSteps: 4, plan: { type: 'steps', value: 4 }, lastDurationMs: 2000 }
    ],
    assets: [],
    counts: { queued: 0, running: 0, waiting: 0, review: 0, failedUnseen: 0 }
  };
  globalThis.rjMusmul.studio.createJobs = async () => ['jb-new-1'];
  globalThis.rjMusmul.studio.getSnapshot = async () => mockSnap;
  setState({
    studioTab: 'composer',
    studioComposerKind: 'image',
    deckSnapshot: {
      ...(getState().deckSnapshot || {}),
      accounts: [{ id: 'a1', name: '@ready', routeOpen: true, sleeping: false }]
    },
    studioSnapshot: mockSnap
  });
  const cleanupSt = renderStudioPage(stage, getState());
  await flush();

  // B8: Clear Finished is bordered .btn.btn--sm (not .btn--ghost)
  assert.equal(doc.getElementById('studioClearFinishedBtn').classList.contains('btn--ghost'), false);
  assert.equal(doc.getElementById('studioClearFinishedBtn').classList.contains('btn--sm'), true);

  // C7: Queued 1 image job (no "(s)")
  const promptEl = doc.getElementById('studioPromptInput');
  promptEl.value = 'obsidian cube';
  promptEl.dispatchEvent({ type: 'input' });
  const genBtn = doc.getElementById('studioGenerateBtn');
  assert.equal(genBtn.disabled, false);
  genBtn.dispatchEvent({ type: 'click' });
  await flush();
  const toastText = doc.getElementById('toastRegion')?.textContent || '';
  assert.ok(toastText.includes('Queued 1 image job'), `Expected toast with singular job, got: ${toastText}`);
  assert.equal(toastText.includes('job(s)'), false);
  globalThis.rjMusmul.studio.createJobs = origCreateJobs;

  // B8: Chains Details button bordered + proper singular/plural steps
  doc.querySelector('[data-studio-tab="chains"]').dispatchEvent({ type: 'click' });
  await flush();
  const chain1 = doc.querySelector('[data-studio-chain-id="ch-p1"]');
  const chain4 = doc.querySelector('[data-studio-chain-id="ch-p4"]');
  assert.ok(chain1.textContent.includes('1/1 step'));
  assert.equal(chain1.textContent.includes('step(s)'), false);
  assert.ok(chain4.textContent.includes('2/4 steps'));
  const detBtn = chain1.querySelector('button');
  assert.equal(detBtn.classList.contains('btn--ghost'), false);
  assert.equal(detBtn.classList.contains('btn--sm'), true);

  // A7 & A11: New Batch modal Prompts textarea has no field-textarea--code & Save Draft drops btn--sm
  doc.querySelector('[data-studio-tab="batches"]').dispatchEvent({ type: 'click' });
  await flush();
  doc.getElementById('studioNewBatchBtn').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(doc.getElementById('studioBatchText').classList.contains('field-textarea--code'), false);
  assert.equal(doc.getElementById('studioSaveBatchDraftBtn').classList.contains('btn--sm'), false);
  closeAllModals({ immediate: true });

  globalThis.rjMusmul.studio.getSnapshot = origGetSnapshot;
  cleanupSt?.();
});
