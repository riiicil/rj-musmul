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
const { EmployeeStore } = require('../../electron/dist/workforce/employeeStore.js');
const { EmployeeService } = require('../../electron/dist/workforce/employeeService.js');
const { WorkforceCommandError } = require('../../electron/dist/workforce/employeeRules.js');
const { MuseFiles } = require('../../electron/dist/workforce/museFiles.js');
const {
  APP_VIEWER,
  SENT_NO_RESULT,
  TASK_AUTO_REPLY_MAX,
  TaskService,
  autoTitle,
  carryOverPrompt,
  isTaskTurnRequest,
  parseTaskCode,
  taskCode,
  taskCodeOfTurnRequest,
  validateTaskInput
} = require('../../electron/dist/workforce/taskService.js');

function createHarness() {
  FakeHttpChannel.museFs.clear();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-task-'));
  const opened = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'bak'));
  const store = new EmployeeStore(opened.db);
  const blobs = new BlobStore(path.join(dir, 'employees'));
  const accounts = new Map();
  const jobs = new Map();
  const cancelled = [];
  const deletedJobs = [];
  let jobSeq = 0;
  let now = 1_700_000_000_000;
  let failCancelInAir = false;

  const employees = new EmployeeService(store, blobs, {
    now: () => now,
    accounts: () => [...accounts.values()],
    account: (id) => accounts.get(id) ?? null,
    files: (id) => new MuseFiles(new FakeHttpChannel(id, {}), { retryDelaysMs: [0, 0] }),
    channelOpen: () => true,
    hold: () => ({ release: () => undefined, signal: new AbortController().signal }),
    emit: () => undefined,
    log: () => undefined
  });

  const tasks = new TaskService(store, employees, {
    now: () => now,
    account: (id) => accounts.get(id) ?? null,
    job: (id) => jobs.get(id) ?? null,
    assets: () => [],
    createChatJob: ({ prompt, accountId, conversationId, clientRequestId }) => {
      const id = `job-${++jobSeq}`;
      jobs.set(id, {
        id,
        kind: 'chat',
        state: 'queued',
        accountId,
        conversationId: conversationId ?? `conv-${id}`,
        submitIntentAt: null,
        acceptedAt: null,
        resultText: null,
        resultTextTruncated: false,
        choices: [],
        prompt,
        clientRequestId
      });
      return id;
    },
    cancelJob: (jobId, opts) => {
      if (failCancelInAir) throw new Error('in flight');
      const j = jobs.get(jobId);
      if (j) j.state = 'cancelled';
      cancelled.push({ jobId, opts });
    },
    deleteJob: (jobId) => {
      jobs.delete(jobId);
      deletedJobs.push(jobId);
    },
    emit: () => undefined,
    log: () => undefined,
    defer: (fn) => fn()
  });

  return {
    store,
    accounts,
    jobs,
    cancelled,
    deletedJobs,
    employees,
    tasks,
    setFailCancelInAir: (v) => {
      failCancelInAir = v;
    },
    tickTime: (ms) => {
      now += ms;
    },
    cleanup: () => {
      tasks.stop();
      employees.stop();
      opened.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('task code helpers, validation, idempotency, and monotonic V-0001 numbering', () => {
  assert.equal(taskCode(1), 'V-0001');
  assert.equal(parseTaskCode('v-42'), 42);
  assert.equal(parseTaskCode('invalid'), null);
  assert.equal(autoTitle('  First line\nSecond line'), 'First line');
  assert.equal(validateTaskInput({ prompt: '   ' }).ok, false);
  assert.equal(isTaskTurnRequest('staff-turn:1-1-abc'), true);
  assert.equal(taskCodeOfTurnRequest('staff-turn:7-2-abc'), 'V-0007');

  const h = createHarness();
  try {
    const emp = h.employees.create({ name: 'Coder' });
    const first = h.tasks.assignOnce({
      employee: emp.id,
      prompt: 'Write unit tests',
      idempotencyKey: 'req-1'
    });
    assert.equal(first.replayed, false);
    assert.equal(first.task.code, 'V-0001');

    const replay = h.tasks.assignOnce({
      employee: emp.id,
      prompt: 'Write unit tests',
      idempotencyKey: 'req-1'
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.task.code, 'V-0001');

    assert.throws(
      () =>
        h.tasks.assignOnce({
          employee: emp.id,
          prompt: 'Different prompt',
          idempotencyKey: 'req-1'
        }),
      /Idempotency key/i
    );

    // Cancel and delete V-0001 -> next task MUST be V-0002 (never reused)
    h.tasks.cancel('V-0001');
    h.tasks.remove('V-0001');
    const second = h.tasks.assign({ employee: emp.id, prompt: 'Second task' });
    assert.equal(second.code, 'V-0002');
  } finally {
    h.cleanup();
  }
});

test('maxConcurrent FIFO slots, waiting_account resume after swap, and carry-over context', async () => {
  const h = createHarness();
  try {
    h.accounts.set('acc-1', {
      id: 'acc-1',
      alias: 'One',
      state: 'ready',
      lastActiveAt: 1,
      maxConcurrent: 2
    });
    h.accounts.set('acc-2', {
      id: 'acc-2',
      alias: 'Two',
      state: 'ready',
      lastActiveAt: 2,
      maxConcurrent: 2
    });
    FakeHttpChannel.fsOf('acc-1').seed('IDENTITY.md', 'Worker');
    const emp = await h.employees.createFromAccount({ name: 'Worker', accountId: 'acc-1' });

    const t1 = h.tasks.assign({ employee: emp.id, prompt: 'Task 1' });
    const t2 = h.tasks.assign({ employee: emp.id, prompt: 'Task 2' });
    const t3 = h.tasks.assign({ employee: emp.id, prompt: 'Task 3' });

    assert.equal(h.tasks.get(t1.code).state, 'running');
    assert.equal(h.tasks.get(t2.code).state, 'running');
    assert.equal(h.tasks.get(t3.code).state, 'queued');

    // Complete Task 1 -> Task 3 immediately starts
    const j1 = h.jobs.get(h.tasks.get(t1.code).jobId);
    j1.acceptedAt = Date.now();
    j1.state = 'completed';
    j1.resultText = 'Answer 1';
    h.tasks.onJob(j1);
    assert.equal(h.tasks.get(t1.code).state, 'done');
    assert.equal(h.tasks.get(t3.code).state, 'running');

    // Complete Task 2 and Task 3 so swap can run
    for (const code of [t2.code, t3.code]) {
      const j = h.jobs.get(h.tasks.get(code).jobId);
      j.state = 'completed';
      j.resultText = `Done ${code}`;
      h.tasks.onJob(j);
    }

    // Swap to acc-2, then reply on t1 -> new conversation carries original request & latest answer
    const sw = await h.employees.swap(emp.id, 'acc-2', { mode: 'merge' });
    assert.equal(sw.state, 'done');

    h.tasks.reply(t1.code, 'Follow-up after swap');
    const t1After = h.tasks.get(t1.code);
    assert.equal(t1After.state, 'running');
    assert.equal(t1After.accountId, 'acc-2');
    const followJob = h.jobs.get(t1After.jobId);
    assert.match(followJob.prompt, /Original request:/);
    assert.match(followJob.prompt, /Task 1/);
    assert.match(followJob.prompt, /Answer 1/);
    assert.match(followJob.prompt, /Follow-up after swap/);

    const carried = carryOverPrompt({
      request: 'Req',
      answer: 'Ans',
      message: 'x'.repeat(31_900)
    });
    assert.equal(carried.carried, false);

    // Unattached employee parks task in waiting_account
    const orphan = h.employees.create({ name: 'Orphan' });
    const waitTask = h.tasks.assign({ employee: orphan.id, prompt: 'Hold me' });
    assert.equal(h.tasks.get(waitTask.code).state, 'waiting_account');
  } finally {
    h.cleanup();
  }
});

test('SENT_NO_RESULT never auto-resends, supports late completion, and deferred cancelLater works', async () => {
  const h = createHarness();
  try {
    h.accounts.set('a1', {
      id: 'a1',
      alias: 'A1',
      state: 'ready',
      lastActiveAt: 1,
      maxConcurrent: 1
    });
    FakeHttpChannel.fsOf('a1').seed('IDENTITY.md', 'Careful');
    const emp = await h.employees.createFromAccount({ name: 'Careful', accountId: 'a1' });

    const t1 = h.tasks.assign({ employee: emp.id, prompt: 'Fragile task' });
    const j1 = h.jobs.get(h.tasks.get(t1.code).jobId);
    j1.submitIntentAt = Date.now();
    j1.state = 'needs_review';
    h.tasks.onJob(j1);
    assert.equal(h.tasks.get(t1.code).state, 'failed');
    assert.equal(h.tasks.get(t1.code).error, SENT_NO_RESULT);
    assert.equal(h.jobs.size, 1);

    // Late answer turns up -> completes without sending a new turn
    j1.state = 'completed';
    j1.resultText = 'Late result recovered';
    h.tasks.onJob(j1);
    assert.equal(h.tasks.get(t1.code).state, 'done');
    assert.equal(h.jobs.size, 1);

    // Deferred cancel when job is in the air
    const t2 = h.tasks.assign({ employee: emp.id, prompt: 'In flight cancel' });
    const j2 = h.jobs.get(h.tasks.get(t2.code).jobId);
    j2.state = 'submitting';
    h.setFailCancelInAir(true);
    h.tasks.cancel(t2.code);
    assert.equal(h.tasks.get(t2.code).state, 'cancelled');
    assert.equal(h.cancelled.length, 0);

    h.setFailCancelInAir(false);
    j2.state = 'submitted';
    h.tasks.onJob(j2);
    assert.equal(h.cancelled.length, 1);
    assert.equal(h.cancelled[0].jobId, j2.id);
  } finally {
    h.cleanup();
  }
});

test('autonomous follow-up caps at 6 turns and viewer scoping isolates non-staff keys', async () => {
  const h = createHarness();
  try {
    h.accounts.set('a1', {
      id: 'a1',
      alias: 'A1',
      state: 'ready',
      lastActiveAt: 1,
      maxConcurrent: 5
    });
    FakeHttpChannel.fsOf('a1').seed('IDENTITY.md', 'Auto');
    const emp = await h.employees.createFromAccount({ name: 'Auto', accountId: 'a1' });

    const t = h.tasks.assign({
      employee: emp.id,
      prompt: 'Research topic',
      autonomous: true,
      by: { id: 'key-1', label: 'Key One' }
    });

    // Viewer scoping
    assert.equal(h.tasks.list({}, { keyId: 'key-2', staff: false }).length, 0);
    assert.equal(h.tasks.list({}, { keyId: 'key-1', staff: false }).length, 1);
    assert.equal(h.tasks.list({}, APP_VIEWER).length, 1);
    assert.throws(() => h.tasks.get(t.code, { keyId: 'key-2', staff: false }), /not found/i);

    for (let i = 0; i < TASK_AUTO_REPLY_MAX + 1; i++) {
      const cur = h.tasks.get(t.code);
      assert.equal(cur.state, 'running');
      const j = h.jobs.get(cur.jobId);
      j.state = 'completed';
      j.resultText = `Step ${i}`;
      j.choices = [{ id: 'c1', question: 'Next?', options: ['Continue', 'Stop'] }];
      h.tasks.onJob(j);
    }

    const done = h.tasks.get(t.code);
    assert.equal(done.state, 'done');
    assert.equal(done.autoReplyCount, TASK_AUTO_REPLY_MAX);
    const turns = h.store.listTurns(done.seq);
    assert.equal(turns.length, TASK_AUTO_REPLY_MAX + 1);
    assert.equal(turns[0].origin, 'user');
    assert.equal(turns[TASK_AUTO_REPLY_MAX].origin, 'autonomous');
  } finally {
    h.cleanup();
  }
});

test('K37-09: taskService.remove cleans ended and needs_review staff-turn jobs while leaving live jobs intact', async () => {
  const h = createHarness();
  try {
    h.accounts.set('a1', {
      id: 'a1',
      alias: 'A1',
      state: 'ready',
      lastActiveAt: 1,
      maxConcurrent: 5
    });
    FakeHttpChannel.fsOf('a1').seed('IDENTITY.md', 'Cleaner');
    const emp = await h.employees.createFromAccount({ name: 'Cleaner', accountId: 'a1' });

    // 1. Completed task -> remove deletes its ended staff-turn job.
    const tDone = h.tasks.assign({ employee: emp.id, prompt: 'Complete me' });
    const doneJobId = h.tasks.get(tDone.code).jobId;
    assert.ok(doneJobId);
    const doneJob = h.jobs.get(doneJobId);
    doneJob.state = 'completed';
    doneJob.resultText = 'Finished.';
    h.tasks.onJob(doneJob);
    assert.equal(h.tasks.get(tDone.code).state, 'done');

    h.tasks.remove(tDone.code);
    assert.equal(h.jobs.has(doneJobId), false);
    assert.ok(h.deletedJobs.includes(doneJobId));

    // 2. Task failed via needs_review -> remove cancels review job (stopRemote: false) and deletes it.
    const tReview = h.tasks.assign({ employee: emp.id, prompt: 'Ambiguous send' });
    const reviewJobId = h.tasks.get(tReview.code).jobId;
    const reviewJob = h.jobs.get(reviewJobId);
    reviewJob.submitIntentAt = Date.now();
    reviewJob.state = 'needs_review';
    h.tasks.onJob(reviewJob);
    assert.equal(h.tasks.get(tReview.code).state, 'failed');

    h.tasks.remove(tReview.code);
    assert.ok(
      h.cancelled.some((c) => c.jobId === reviewJobId && c.opts?.stopRemote === false),
      'needs_review turn job must be dismissed before deletion'
    );
    assert.equal(h.jobs.has(reviewJobId), false);
    assert.ok(h.deletedJobs.includes(reviewJobId));

    // 3. Cancelled task whose turn job is still submitting in-flight -> remove must NOT delete live job.
    const tLive = h.tasks.assign({ employee: emp.id, prompt: 'Still submitting' });
    const liveJobId = h.tasks.get(tLive.code).jobId;
    const liveJob = h.jobs.get(liveJobId);
    liveJob.state = 'submitting';
    h.setFailCancelInAir(true);
    h.tasks.cancel(tLive.code);
    assert.equal(h.tasks.get(tLive.code).state, 'cancelled');

    h.tasks.remove(tLive.code);
    assert.equal(h.jobs.has(liveJobId), true, 'still-live submitting job must not be force-deleted');
    assert.equal(h.deletedJobs.includes(liveJobId), false);

    // Once the live job settles to submitted, cancelLater still fires via onJob.
    h.setFailCancelInAir(false);
    liveJob.state = 'submitted';
    h.tasks.onJob(liveJob);
    assert.equal(liveJob.state, 'cancelled');
  } finally {
    h.cleanup();
  }
});

test('5.1 M-88: assignOnce enforces maxOpen atomically inside transaction while allowing idempotent replay', () => {
  const h = createHarness();
  try {
    const emp = h.employees.create({ name: 'Capped' });
    const by = { id: 'key-cap', label: 'Key Cap' };

    const first = h.tasks.assignOnce({
      employee: emp.id,
      prompt: 'First open task',
      by,
      idempotencyKey: 'cap-1',
      maxOpen: 2
    });
    const second = h.tasks.assignOnce({
      employee: emp.id,
      prompt: 'Second open task',
      by,
      idempotencyKey: 'cap-2',
      maxOpen: 2
    });
    assert.equal(h.tasks.openCountOf(by.id), 2);
    assert.equal(first.replayed, false);
    assert.equal(second.replayed, false);

    // Third distinct request hits maxOpen and rolls back cleanly without inserting rows.
    assert.throws(
      () =>
        h.tasks.assignOnce({
          employee: emp.id,
          prompt: 'Over cap task',
          by,
          idempotencyKey: 'cap-3',
          maxOpen: 2
        }),
      (err) => err instanceof WorkforceCommandError && err.code === 'queue_full'
    );
    assert.equal(h.tasks.openCountOf(by.id), 2);
    assert.equal(h.tasks.list({ ownerId: by.id }).length, 2);

    // Idempotent replay succeeds even while at cap.
    const replay = h.tasks.assignOnce({
      employee: emp.id,
      prompt: 'First open task',
      by,
      idempotencyKey: 'cap-1',
      maxOpen: 2
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.task.code, first.task.code);

    // Invalid maxOpen fails validation.
    assert.throws(
      () => h.tasks.assignOnce({ employee: emp.id, prompt: 'Bad cap', by, maxOpen: 0 }),
      (err) => err instanceof WorkforceCommandError && err.code === 'validation'
    );
  } finally {
    h.cleanup();
  }
});
