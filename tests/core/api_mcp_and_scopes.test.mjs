import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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
const { MuseFiles } = require('../../electron/dist/workforce/museFiles.js');
const { TaskService } = require('../../electron/dist/workforce/taskService.js');
const { StudioMediaStore } = require('../../electron/dist/workforce/studioMedia.js');
const { StudioStore } = require('../../electron/dist/workforce/studioStore.js');
const { StudioCoordinator } = require('../../electron/dist/workforce/studioCoordinator.js');
const { openApiDocument } = require('../../electron/dist/api/openapi.js');
const { ApiServer } = require('../../electron/dist/api/server.js');
const { ApiStore } = require('../../electron/dist/api/store.js');
const { ApiService, StaffApi } = require('../../electron/dist/api/service.js');
const {
  JSONRPC,
  META_CLIENT_CAPS,
  META_VERSION,
  McpHandler,
  STAFF_TOOLS,
  TOOLS,
  toolBucket,
  toolScope
} = require('../../electron/dist/api/mcp.js');
const { API_BUCKETS, RateLimiter, generateApiKey } = require('../../electron/dist/api/types.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpCall(port, { method = 'POST', path: reqPath = '/mcp', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload =
      body === null || body === undefined
        ? null
        : Buffer.isBuffer(body)
          ? body
          : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const reqHeaders = {
      Host: `127.0.0.1:${port}`,
      ...headers
    };
    if (payload && reqHeaders['Content-Length'] === undefined) {
      reqHeaders['Content-Length'] = String(payload.length);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let json = null;
          try {
            json = raw.length ? JSON.parse(raw.toString('utf8')) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, raw, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function createMcpHarness({ accounts = null } = {}) {
  FakeHttpChannel.sessions.clear();
  FakeHttpChannel.workspace.clear();
  FakeHttpChannel.museFs.clear();

  const dir = makeTempDir('rjmm-api-mcp-');
  const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
  const studioStore = new StudioStore(dbRes.db);
  const empStore = new EmployeeStore(dbRes.db);
  const blobs = new BlobStore(path.join(dir, 'employees'));
  const media = new StudioMediaStore({
    libraryDir: () => path.join(dir, 'library'),
    thumbsDir: path.join(dir, 'thumbs'),
    refsDir: path.join(dir, 'refs')
  });
  const leases = new AccountLeaseCoordinator();
  const accountList =
    accounts ?? [
      {
        id: 'acc-1',
        alias: 'Alpha',
        state: 'ready',
        quotaBlocked: false,
        lastActiveAt: 0,
        maxConcurrent: 10
      }
    ];
  const channels = new Map();
  const channelFor = (id) => {
    let ch = channels.get(id);
    if (!ch) {
      ch = new FakeHttpChannel(id, { ackDelayMs: 5, completeMs: 15 });
      channels.set(id, ch);
    }
    return ch;
  };

  // Seed a remote profile file on acc-1 so adopt/file operations succeed cleanly
  FakeHttpChannel.museFs.set(
    'acc-1',
    new Map([['SOUL.md', Buffer.from('# Initial Soul\n', 'utf8')]])
  );

  let taskService = null;
  const studio = new StudioCoordinator({
    store: studioStore,
    media,
    leases,
    channelFor,
    accounts: () => accountList,
    account: (id) => accountList.find((a) => a.id === id) ?? null,
    trashItem: async () => undefined,
    emit: () => undefined,
    jobChanged: (job) => taskService?.onJob(job),
    log: () => undefined,
    timers: false
  });

  const employees = new EmployeeService(empStore, blobs, {
    now: () => Date.now(),
    accounts: () => accountList,
    account: (id) => accountList.find((a) => a.id === id) ?? null,
    files: (id) => new MuseFiles(channelFor(id), { retryDelaysMs: [0, 0] }),
    channelOpen: () => true,
    hold: () => ({ release: () => undefined, signal: new AbortController().signal }),
    emit: () => undefined,
    log: () => undefined
  });

  taskService = new TaskService(empStore, employees, {
    now: () => Date.now(),
    account: (id) => accountList.find((a) => a.id === id) ?? null,
    job: (id) => studioStore.getJob(id),
    assets: (jobId) => studioStore.assetsForJob(jobId),
    createChatJob: ({ prompt, accountId, conversationId, clientRequestId }) =>
      studio.createChatJob({ prompt, accountId, conversationId, clientRequestId }),
    cancelJob: (jobId) => studio.cancelJob(jobId),
    emit: () => undefined,
    log: () => undefined,
    defer: (fn) => fn()
  });

  // Create one employee attached to acc-1 with profile files
  const emp = await employees.create({
    name: 'Research Analyst',
    handle: 'analyst',
    accountId: 'acc-1'
  });

  const apiStore = new ApiStore(dbRes.db);
  const limiter = new RateLimiter(API_BUCKETS);
  const signingSecret = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
  const subjectOf = (keyId) => {
    const k = apiStore.getKey(keyId);
    return k && k.revokedAt === null ? { scope: k.scope } : null;
  };

  const staff = new StaffApi({
    employees,
    tasks: taskService,
    studio,
    accounts: () => accountList,
    signingSecret: () => signingSecret,
    isKeyActive: (keyId) => subjectOf(keyId) !== null,
    subject: subjectOf
  });

  const service = new ApiService({
    studio,
    store: apiStore,
    accounts: () => accountList,
    signingSecret: () => signingSecret,
    isKeyActive: (keyId) => subjectOf(keyId) !== null,
    version: '0.1.0-dev.0',
    subject: subjectOf,
    taskFileVisible: (assetId, who) => staff.taskFileVisible(assetId, who)
  });

  const mcp = new McpHandler({
    service,
    staff,
    version: '0.1.0-dev.0',
    take: (ctx, bucket) => limiter.consumeOrThrow(ctx.id, bucket, Date.now())
  });

  let server;
  server = new ApiServer({
    service,
    staff,
    mcp,
    store: apiStore,
    limiter,
    authenticate: (token, base) => {
      const row = apiStore.findKeyByToken(token);
      if (!row) return null;
      return { id: row.id, name: row.name, scope: row.scope, via: 'key', base };
    },
    policy: () => ({
      access: 'local',
      port: server.address()?.port ?? 0,
      localNames: ['127.0.0.1', 'localhost', '::1', '[::1]'],
      machineName: null,
      publicHosts: []
    }),
    instanceId: 'inst-mcp-test',
    version: '0.1.0-dev.0',
    dataDir: dir,
    openapi: () => openApiDocument('0.1.0-dev.0', true),
    failDelayMs: 0
  });

  await server.listen('127.0.0.1', 0);
  const port = server.address().port;

  const issueKey = (name, scope) => {
    const gen = generateApiKey();
    apiStore.insertKey({
      id: gen.id,
      name,
      scope,
      tokenSha256: gen.tokenSha256,
      now: Date.now()
    });
    return gen.token;
  };

  const readToken = issueKey('Read Key', 'read');
  const genToken = issueKey('Generate Key', 'generate');
  const staffToken = issueKey('Staff Key', 'staff');

  const modernRpc = (token, method, params = {}, extraHeaders = {}) => {
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': method,
      ...extraHeaders
    };
    if (method === 'tools/call' && extraHeaders['Mcp-Name'] === undefined && typeof params.name === 'string') {
      headers['Mcp-Name'] = params.name;
    }
    return httpCall(port, {
      method: 'POST',
      path: '/mcp',
      headers,
      body: {
        jsonrpc: '2.0',
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            [META_VERSION]: '2026-07-28',
            [META_CLIENT_CAPS]: {}
          }
        }
      }
    });
  };

  const legacyRpc = (token, method, params = {}, version = '2025-11-25') =>
    httpCall(port, {
      method: 'POST',
      path: '/mcp',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'MCP-Protocol-Version': version
      },
      body: {
        jsonrpc: '2.0',
        id: 1,
        method,
        params
      }
    });

  const close = async () => {
    await server.close();
    studio.stop();
    dbRes.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    port,
    emp,
    readToken,
    genToken,
    staffToken,
    modernRpc,
    legacyRpc,
    close
  };
}

test('MCP tool catalog has exactly 33 unique tools (9 core + 24 staff) with strict schemas and annotations', () => {
  assert.equal(TOOLS.length, 33);
  assert.equal(STAFF_TOOLS.length, 24);
  assert.equal(TOOLS.length - STAFF_TOOLS.length, 9);

  const names = new Set();
  for (const t of TOOLS) {
    assert.equal(names.has(t.name), false, `duplicate tool name: ${t.name}`);
    names.add(t.name);
    assert.equal(typeof t.title, 'string');
    assert.ok(t.title.trim().length > 0, `empty title on ${t.name}`);
    assert.equal(typeof t.description, 'string');
    assert.ok(t.description.trim().length > 0, `empty description on ${t.name}`);
    assert.equal(t.inputSchema.type, 'object', `non-object inputSchema on ${t.name}`);
    assert.equal(
      t.inputSchema.additionalProperties,
      false,
      `additionalProperties must be false on ${t.name}`
    );
    assert.equal(typeof t.annotations, 'object');
    assert.equal(typeof t.annotations.readOnlyHint, 'boolean');
    assert.equal(typeof t.annotations.destructiveHint, 'boolean');
    assert.equal(typeof t.annotations.idempotentHint, 'boolean');
    assert.equal(typeof t.annotations.openWorldHint, 'boolean');
  }
});

test('MCP enforces strict scope isolation (read < generate < staff) and redacts employee details for non-staff keys', async () => {
  const h = await createMcpHarness();
  try {
    const scopeByName = new Map(TOOLS.map((t) => [t.name, toolScope(t)]));

    // 1. read scope
    const readList = await h.modernRpc(h.readToken, 'tools/list');
    assert.equal(readList.status, 200);
    const readNames = readList.json.result.tools.map((t) => t.name);
    assert.ok(readNames.length > 0);
    for (const name of readNames) {
      assert.equal(scopeByName.get(name), 'read', `read key saw non-read tool: ${name}`);
    }
    assert.equal(readNames.includes('muse_generate'), false);
    assert.equal(readNames.includes('task_create'), false);
    assert.equal(readNames.includes('employee_create'), false);
    assert.equal(readNames.includes('account_list'), false);

    // read key refused on generate & staff tools
    for (const [toolName, args] of [
      ['muse_generate', { kind: 'image', prompt: 'test' }],
      ['task_create', { employee: 'analyst', prompt: 'do work' }],
      ['employee_create', { name: 'New Hire' }],
      ['account_list', {}]
    ]) {
      const res = await h.modernRpc(h.readToken, 'tools/call', { name: toolName, arguments: args });
      assert.equal(res.status, 200);
      assert.equal(res.json.result.isError, true, `read key should be refused on ${toolName}`);
      assert.equal(res.json.result.structuredContent.error.code, 'insufficient_scope');
    }

    // read key calling employee_get gets redacted view (no account alias or files)
    const readEmp = await h.modernRpc(h.readToken, 'tools/call', {
      name: 'employee_get',
      arguments: { employee: 'analyst' }
    });
    assert.equal(readEmp.status, 200);
    assert.equal(readEmp.json.result.isError, false);
    const redactedEmp = readEmp.json.result.structuredContent.employee;
    assert.equal(redactedEmp.handle, 'analyst');
    assert.equal('account' in redactedEmp, false);
    assert.equal('files' in redactedEmp, false);

    // 2. generate scope
    const genList = await h.modernRpc(h.genToken, 'tools/list');
    assert.equal(genList.status, 200);
    const genNames = genList.json.result.tools.map((t) => t.name);
    assert.ok(genNames.includes('muse_status'));
    assert.ok(genNames.includes('muse_generate'));
    assert.ok(genNames.includes('task_create'));
    for (const name of genNames) {
      assert.notEqual(scopeByName.get(name), 'staff', `generate key saw staff tool: ${name}`);
    }

    for (const [toolName, args] of [
      ['account_list', {}],
      ['employee_files', { employee: 'analyst' }]
    ]) {
      const res = await h.modernRpc(h.genToken, 'tools/call', { name: toolName, arguments: args });
      assert.equal(res.status, 200);
      assert.equal(res.json.result.isError, true, `generate key should be refused on ${toolName}`);
      assert.equal(res.json.result.structuredContent.error.code, 'insufficient_scope');
    }

    // 3. staff scope sees all 33 tools and can call staff tools
    const staffList = await h.modernRpc(h.staffToken, 'tools/list');
    assert.equal(staffList.status, 200);
    assert.equal(staffList.json.result.tools.length, 33);

    const accRes = await h.modernRpc(h.staffToken, 'tools/call', {
      name: 'account_list',
      arguments: {}
    });
    assert.equal(accRes.status, 200);
    assert.equal(accRes.json.result.isError, false);
    assert.equal(accRes.json.result.structuredContent.accounts.length, 1);
    assert.equal(accRes.json.result.structuredContent.accounts[0].alias, 'Alpha');

    const writeRes = await h.modernRpc(h.staffToken, 'tools/call', {
      name: 'employee_file_write',
      arguments: {
        employee: 'analyst',
        path: 'MEMORY.md',
        text: '# Working Notes\nVerified via MCP.\n'
      }
    });
    assert.equal(writeRes.status, 200);
    assert.equal(writeRes.json.result.isError, false);

    const filesRes = await h.modernRpc(h.staffToken, 'tools/call', {
      name: 'employee_files',
      arguments: { employee: 'analyst' }
    });
    assert.equal(filesRes.status, 200);
    assert.equal(filesRes.json.result.isError, false);
    assert.ok(filesRes.json.result.structuredContent.files.some((f) => f.path === 'MEMORY.md'));

    const readRes = await h.modernRpc(h.staffToken, 'tools/call', {
      name: 'employee_file_read',
      arguments: { employee: 'analyst', path: 'MEMORY.md' }
    });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.json.result.isError, false);
    assert.equal(readRes.json.result.structuredContent.file.encoding, 'utf8');
    assert.match(readRes.json.result.structuredContent.file.text, /Verified via MCP/);
  } finally {
    await h.close();
  }
});

test('MCP dual-era 2026-07-28 + legacy 2025-11-25 protocol and HTTP 405/415 guards', async () => {
  const h = await createMcpHarness();
  try {
    // Modern 2026-07-28: server/discover, tools/list, resources/list, resources/read
    const discover = await h.modernRpc(h.readToken, 'server/discover');
    assert.equal(discover.status, 200);
    assert.equal(discover.json.result.resultType, 'complete');
    assert.equal(discover.json.result.cacheScope, 'public');
    assert.ok(typeof discover.json.result.ttlMs === 'number' && discover.json.result.ttlMs > 0);

    const toolsList = await h.modernRpc(h.readToken, 'tools/list');
    assert.equal(toolsList.status, 200);
    assert.equal(toolsList.json.result.resultType, 'complete');
    assert.equal(toolsList.json.result.cacheScope, 'private');
    assert.ok(typeof toolsList.json.result.ttlMs === 'number' && toolsList.json.result.ttlMs > 0);

    const resList = await h.modernRpc(h.readToken, 'resources/list');
    assert.equal(resList.status, 200);
    assert.equal(resList.json.result.resultType, 'complete');
    assert.equal(resList.json.result.cacheScope, 'public');
    assert.ok(typeof resList.json.result.ttlMs === 'number' && resList.json.result.ttlMs > 0);
    assert.ok(resList.json.result.resources.some((r) => r.uri === 'rjmusmul://guide'));

    const resRead = await h.modernRpc(h.readToken, 'resources/read', { uri: 'rjmusmul://guide' });
    assert.equal(resRead.status, 200);
    assert.equal(resRead.json.result.resultType, 'complete');
    assert.equal(resRead.json.result.cacheScope, 'public');
    assert.ok(typeof resRead.json.result.ttlMs === 'number' && resRead.json.result.ttlMs > 0);
    assert.match(resRead.json.result.contents[0].text, /RJ Musmul MCP Agent Guide/);

    // Mismatched Mcp-Method returns -32020
    const badMethod = await h.modernRpc(h.readToken, 'tools/list', {}, { 'Mcp-Method': 'ping' });
    assert.equal(badMethod.json.error.code, JSONRPC.HEADER_MISMATCH);
    assert.equal(badMethod.json.error.code, -32020);

    // Mismatched Mcp-Name on tools/call returns -32020
    const badName = await h.modernRpc(
      h.readToken,
      'tools/call',
      { name: 'muse_status', arguments: {} },
      { 'Mcp-Name': 'employee_list' }
    );
    assert.equal(badName.json.error.code, JSONRPC.HEADER_MISMATCH);
    assert.equal(badName.json.error.code, -32020);

    // Legacy 2025-11-25: initialize + tools/list omits ttlMs and cacheScope
    const initLegacy = await h.legacyRpc(
      h.readToken,
      'initialize',
      { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
      '2025-11-25'
    );
    assert.equal(initLegacy.status, 200);
    assert.equal(initLegacy.json.result.protocolVersion, '2025-11-25');

    const legacyTools = await h.legacyRpc(h.readToken, 'tools/list', {}, '2025-11-25');
    assert.equal(legacyTools.status, 200);
    assert.ok(Array.isArray(legacyTools.json.result.tools));
    assert.equal('ttlMs' in legacyTools.json.result, false);
    assert.equal('cacheScope' in legacyTools.json.result, false);
    assert.equal('resultType' in legacyTools.json.result, false);

    // Non-POST returns 405 with Allow: POST
    const getMcp = await httpCall(h.port, {
      method: 'GET',
      path: '/mcp',
      headers: { Authorization: `Bearer ${h.readToken}` }
    });
    assert.equal(getMcp.status, 405);
    assert.equal(getMcp.headers.allow, 'POST');

    const delMcp = await httpCall(h.port, {
      method: 'DELETE',
      path: '/mcp',
      headers: { Authorization: `Bearer ${h.readToken}` }
    });
    assert.equal(delMcp.status, 405);
    assert.equal(delMcp.headers.allow, 'POST');

    // Non-JSON Content-Type returns 415
    const wrongCt = await httpCall(h.port, {
      method: 'POST',
      path: '/mcp',
      headers: {
        Authorization: `Bearer ${h.readToken}`,
        'Content-Type': 'text/plain'
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"ping"}'
    });
    assert.equal(wrongCt.status, 415);
  } finally {
    await h.close();
  }
});

test('P3B-09: MCP rate buckets align with REST /v1 (upload / create / read)', async () => {
  // Upload tools
  assert.equal(toolBucket('employee_import'), 'upload');
  assert.equal(toolBucket('employee_file_write'), 'upload');

  // Create / heavy / swap / delete / reply tools
  for (const name of [
    'muse_generate',
    'muse_extend_video',
    'muse_chat',
    'employee_create',
    'employee_update',
    'employee_swap',
    'employee_set_account',
    'employee_swap_retry',
    'employee_swap_undo',
    'employee_delete',
    'employee_sync',
    'employee_restore',
    'task_create',
    'task_reply',
    'task_rerun'
  ]) {
    assert.equal(toolBucket(name), 'create', `expected create bucket for ${name}`);
  }

  // Read / list / get / cancel / small-update tools
  for (const name of [
    'muse_status',
    'muse_get_job',
    'muse_list_jobs',
    'muse_cancel_job',
    'muse_get_extend',
    'muse_delete_output',
    'employee_list',
    'employee_get',
    'employee_files',
    'employee_file_read',
    'employee_snapshots',
    'employee_swaps',
    'account_list',
    'employee_export',
    'task_cancel',
    'task_get',
    'task_wait',
    'task_list'
  ]) {
    assert.equal(toolBucket(name), 'read', `expected read bucket for ${name}`);
  }

  // Verify live McpHandler calls take() with the aligned bucket
  const taken = [];
  const mcp = new McpHandler({
    service: {
      status: () => ({ ok: true })
    },
    staff: {
      listEmployees: () => ({ employees: [] }),
      updateEmployee: () => ({ employee: { id: 'e1' } }),
      writeFile: async () => ({ file: { path: 'MEMORY.md' }, snapshot_id: 's1' }),
      createEmployee: async () => ({ employee: { id: 'e2' } })
    },
    version: '0.1.0-dev.0',
    take: (_ctx, bucket) => taken.push(bucket)
  });

  const staffCtx = { id: 'k1', name: 'Staff', scope: 'staff', via: 'key', base: 'http://127.0.0.1:1' };
  const call = (name, args) =>
    mcp.handle({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'mcp-protocol-version': '2025-11-25'
      },
      body: Buffer.from(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      ),
      ctx: staffCtx,
      base: staffCtx.base,
      signal: new AbortController().signal
    });

  await call('employee_file_write', { employee: 'analyst', path: 'MEMORY.md', text: 'hi' });
  await call('employee_create', { name: 'New Hire' });
  await call('employee_update', { employee: 'analyst', description: 'updated' });
  await call('muse_status', {});

  assert.deepEqual(taken, ['upload', 'create', 'create', 'read']);
});

test('M-57: MCP validateValue rejects __proto__ and toString prototype keys under additionalProperties:false', async () => {
  const mcp = new McpHandler({
    service: {
      status: () => ({ ok: true })
    },
    staff: null,
    version: '0.1.0-dev.0',
    take: () => undefined
  });

  const ctx = { id: 'k-proto', name: 'Read', scope: 'read', via: 'key', base: 'http://127.0.0.1:1' };
  const sendRaw = (rawJson) =>
    mcp.handle({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'mcp-protocol-version': '2025-11-25'
      },
      body: Buffer.from(rawJson, 'utf8'),
      ctx,
      base: ctx.base,
      signal: new AbortController().signal
    });

  // Raw JSON with "__proto__" creates an own property on the parsed arguments object
  const protoRes = await sendRaw(
    '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"muse_status","arguments":{"__proto__":{"polluted":true}}}}'
  );
  assert.equal(protoRes.status, 200);
  assert.equal(protoRes.json.result.isError, true);
  assert.equal(protoRes.json.result.structuredContent.error.code, 'invalid_request');
  assert.match(protoRes.json.result.structuredContent.error.detail, /Unknown argument: "__proto__"/);

  const toStringRes = await sendRaw(
    '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"muse_status","arguments":{"toString":"evil"}}}'
  );
  assert.equal(toStringRes.status, 200);
  assert.equal(toStringRes.json.result.isError, true);
  assert.equal(toStringRes.json.result.structuredContent.error.code, 'invalid_request');
  assert.match(toStringRes.json.result.structuredContent.error.detail, /Unknown argument: "toString"/);
});

test('M-58: MCP tools/call charges rate-limit bucket BEFORE scope, validation, and unknown-tool errors without double-charging', async () => {
  const fixedNow = 1_750_000_000_000;
  const taken = [];
  const limiter = new RateLimiter({
    create: { capacity: 2, perMinute: 60 },
    read: { capacity: 2, perMinute: 60 },
    upload: { capacity: 2, perMinute: 60 },
    authfail: { capacity: 10, perMinute: 20 },
    authfailGlobal: { capacity: 40, perMinute: 120 }
  });

  const mcp = new McpHandler({
    service: {
      status: () => ({ ok: true }),
      submitJob: async () => ({ jobs: [{ id: 'j1' }] })
    },
    staff: null,
    version: '0.1.0-dev.0',
    take: (ctx, bucket) => {
      taken.push(bucket);
      limiter.consumeOrThrow(ctx.id, bucket, fixedNow);
    }
  });

  const callAs = (ctx, name, args = {}) =>
    mcp.handle({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'mcp-protocol-version': '2025-11-25'
      },
      body: Buffer.from(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args }
        }),
        'utf8'
      ),
      ctx,
      base: ctx.base,
      signal: new AbortController().signal
    });

  // 1. Unknown tool errors still charge 'read' bucket and hit 429 on 3rd attempt
  const unknownCtx = { id: 'k-unk', name: 'U', scope: 'read', via: 'key', base: 'http://127.0.0.1:1' };
  const u1 = await callAs(unknownCtx, 'no_such_tool', {});
  const u2 = await callAs(unknownCtx, 'no_such_tool', {});
  const u3 = await callAs(unknownCtx, 'no_such_tool', {});
  assert.equal(u1.status, 200);
  assert.equal(u2.status, 200);
  assert.equal(u3.status, 429);
  assert.equal(u3.json.error.data.code, 'rate_limited');

  // 2. Scope refusal & validation errors charge the tool's bucket ('create') and hit 429 on 3rd attempt
  const probeCtx = { id: 'k-probe', name: 'P', scope: 'read', via: 'key', base: 'http://127.0.0.1:1' };
  const s1 = await callAs(probeCtx, 'muse_generate', {});
  const s2 = await callAs(probeCtx, 'muse_generate', { badArg: 1 });
  const s3 = await callAs(probeCtx, 'muse_generate', {});
  assert.equal(s1.status, 200);
  assert.equal(s1.json.result.structuredContent.error.code, 'insufficient_scope');
  assert.equal(s2.status, 200);
  assert.equal(s2.json.result.structuredContent.error.code, 'insufficient_scope');
  assert.equal(s3.status, 429);
  assert.equal(s3.json.error.data.code, 'rate_limited');

  // 3. Valid calls charge exactly ONCE (no double-charge: capacity=2 allows exactly 2 valid calls)
  taken.length = 0;
  const validCtx = { id: 'k-valid', name: 'V', scope: 'read', via: 'key', base: 'http://127.0.0.1:1' };
  const v1 = await callAs(validCtx, 'muse_status', {});
  const v2 = await callAs(validCtx, 'muse_status', {});
  const v3 = await callAs(validCtx, 'muse_status', {});
  assert.equal(v1.status, 200);
  assert.equal(v1.json.result.isError, false);
  assert.equal(v2.status, 200);
  assert.equal(v2.json.result.isError, false);
  assert.equal(v3.status, 429);
  assert.deepEqual(taken, ['read', 'read', 'read']);
});

test('P2-01: MCP muse_generate returns warnings when no Muse account is available', async () => {
  const h = await createMcpHarness({ accounts: [] });
  try {
    const res = await h.modernRpc(h.genToken, 'tools/call', {
      name: 'muse_generate',
      arguments: { kind: 'image', prompt: 'Queued with zero accounts via MCP' }
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.result.isError, false);
    assert.equal(res.json.result.structuredContent.jobs.length, 1);
    assert.deepEqual(res.json.result.structuredContent.warnings, [
      'No ready Muse account is currently available to execute this job.'
    ]);
  } finally {
    await h.close();
  }
});
