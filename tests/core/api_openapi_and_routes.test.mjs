import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');

const { openDatabase } = require('../../electron/dist/storage/db.js');
const { FakeHttpChannel } = require('../../electron/dist/gateway/fakeGateway.js');
const { AccountLeaseCoordinator } = require('../../electron/dist/workforce/lease.js');
const { StudioCommandError } = require('../../electron/dist/workforce/studioRules.js');
const { WorkforceCommandError } = require('../../electron/dist/workforce/employeeRules.js');
const { StudioMediaStore } = require('../../electron/dist/workforce/studioMedia.js');
const { StudioStore } = require('../../electron/dist/workforce/studioStore.js');
const {
  StudioCoordinator,
  isPathInsideDir,
  rerootLibraryAssetPath
} = require('../../electron/dist/workforce/studioCoordinator.js');
const { openApiDocument } = require('../../electron/dist/api/openapi.js');
const { API_ROUTES, ApiServer } = require('../../electron/dist/api/server.js');
const { ApiStore } = require('../../electron/dist/api/store.js');
const { ApiService, StaffApi } = require('../../electron/dist/api/service.js');
const { McpHandler } = require('../../electron/dist/api/mcp.js');
const {
  API_BUCKETS,
  API_MAX_REQUESTS_PER_SOCKET,
  API_OPEN_TASKS_PER_KEY,
  RateLimiter,
  SELFCHECK_HEADER,
  checkHost,
  generateApiKey,
  sha256Hex,
  signDownloadToken
} = require('../../electron/dist/api/types.js');

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rawRequest(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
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
    if (payload && reqHeaders['Content-Length'] === undefined && reqHeaders['content-length'] === undefined) {
      reqHeaders['Content-Length'] = String(payload.length);
    }
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: reqHeaders
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let json = null;
          try {
            json = raw.length ? JSON.parse(raw.toString('utf8')) : null;
          } catch {
            json = null;
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            raw,
            text: raw.toString('utf8'),
            json
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function createApiHarness({
  buckets = API_BUCKETS,
  now = () => Date.now(),
  failDelayMs = 0,
  staff = null,
  policyOverride = null,
  accounts = null
} = {}) {
  FakeHttpChannel.sessions.clear();
  FakeHttpChannel.workspace.clear();
  FakeHttpChannel.museFs.clear();

  const dir = makeTempDir('rjmm-api-routes-');
  const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
  const studioStore = new StudioStore(dbRes.db);
  const media = new StudioMediaStore({
    libraryDir: () => path.join(dir, 'library'),
    thumbsDir: path.join(dir, 'thumbs'),
    refsDir: path.join(dir, 'refs')
  });
  const leases = new AccountLeaseCoordinator();
  const trashedPaths = [];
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

  const studio = new StudioCoordinator({
    store: studioStore,
    media,
    leases,
    channelFor: (id) => new FakeHttpChannel(id, { ackDelayMs: 5, completeMs: 15 }),
    accounts: () => accountList,
    account: (id) => accountList.find((a) => a.id === id) ?? null,
    staffOf: () => ({ busy: true, mediaWhenStaffed: false }),
    trashItem: async (p) => {
      trashedPaths.push(p);
      fs.rmSync(p, { force: true });
    },
    emit: () => undefined,
    log: () => undefined,
    now,
    timers: false
  });

  const apiStore = new ApiStore(dbRes.db);
  const limiter = new RateLimiter(buckets);
  const signingSecret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const selfCheckToken = 'selfcheck-token-abc123';

  const subjectOf = (keyId) => {
    const k = apiStore.getKey(keyId);
    return k && k.revokedAt === null ? { scope: k.scope } : null;
  };

  const service = new ApiService({
    studio,
    store: apiStore,
    accounts: () => accountList,
    signingSecret: () => signingSecret,
    isKeyActive: (keyId) => subjectOf(keyId) !== null,
    now,
    version: '0.1.0-dev.0',
    subject: subjectOf
  });

  const mcp = new McpHandler({
    service,
    staff: null,
    version: '0.1.0-dev.0',
    take: (ctx, bucket) => limiter.consumeOrThrow(ctx.id, bucket, now())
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
      publicHosts: [],
      ...(policyOverride ? policyOverride(server.address()?.port ?? 0) : {})
    }),
    instanceId: 'inst-routes-test',
    version: '0.1.0-dev.0',
    selfCheckToken,
    dataDir: dir,
    now,
    openapi: () => openApiDocument('0.1.0-dev.0', true),
    failDelayMs
  });

  await server.listen('127.0.0.1', 0);
  const port = server.address().port;

  const issueKey = (name, scope = 'generate') => {
    const gen = generateApiKey();
    const row = apiStore.insertKey({
      id: gen.id,
      name,
      scope,
      tokenSha256: gen.tokenSha256,
      now: now()
    });
    return { row, token: gen.token };
  };

  const close = async () => {
    await server.close();
    studio.stop();
    dbRes.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    dir,
    db: dbRes.db,
    port,
    server,
    studio,
    studioStore,
    media,
    apiStore,
    limiter,
    signingSecret,
    service,
    selfCheckToken,
    trashedPaths,
    issueKey,
    close
  };
}

test('OpenAPI 3.1 document maintains 1:1 route and method parity with API_ROUTES', () => {
  const fullDoc = openApiDocument('0.1.0-dev.0', true);
  assert.equal(fullDoc.openapi, '3.1.0');

  const routeMap = new Map();
  for (const r of API_ROUTES) {
    if (r.template === '/mcp') continue;
    routeMap.set(
      r.template,
      [...r.methods].map((m) => m.toLowerCase()).sort()
    );
  }

  const openApiPaths = fullDoc.paths;
  const openApiMap = new Map();
  const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
  for (const [tmpl, ops] of Object.entries(openApiPaths)) {
    const methods = Object.keys(ops)
      .map((m) => m.toLowerCase())
      .filter((m) => HTTP_METHODS.has(m))
      .sort();
    openApiMap.set(tmpl, methods);
  }

  assert.deepEqual([...routeMap.keys()].sort(), [...openApiMap.keys()].sort());
  for (const [tmpl, methods] of routeMap.entries()) {
    assert.deepEqual(
      openApiMap.get(tmpl),
      methods,
      `HTTP methods mismatch for route ${tmpl}`
    );
  }

  const coreOnlyDoc = openApiDocument('0.1.0-dev.0', false);
  const corePaths = Object.keys(coreOnlyDoc.paths);
  assert.equal(corePaths.length, 14);
  for (const p of corePaths) {
    assert.equal(p.startsWith('/v1/employees'), false, `staff route leaked: ${p}`);
    assert.equal(p.startsWith('/v1/tasks'), false, `task route leaked: ${p}`);
    assert.notEqual(p, '/v1/accounts', 'account route leaked when staff=false');
  }
});

test('ApiServer enforces health selfcheck omission, Host/Origin/security headers, auth, SHA-256 storage, and idempotent jobs', async () => {
  const h = await createApiHarness();
  try {
    // 1. Unauthenticated /v1/health with matching SELFCHECK_HEADER is omitted from recentRequests
    const selfHealth = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/health',
      headers: { [SELFCHECK_HEADER]: h.selfCheckToken }
    });
    assert.equal(selfHealth.status, 200);
    assert.equal(selfHealth.json.ok, true);
    assert.equal(selfHealth.json.instance_id, 'inst-routes-test');
    assert.equal(selfHealth.headers['cache-control'], 'no-store');
    assert.equal(selfHealth.headers['x-content-type-options'], 'nosniff');
    assert.equal(selfHealth.headers['referrer-policy'], 'no-referrer');
    for (const key of Object.keys(selfHealth.headers)) {
      assert.equal(key.startsWith('access-control-'), false, `unexpected CORS header: ${key}`);
    }
    assert.equal(h.apiStore.recentRequests(50).length, 0);

    // Normal unauthenticated /v1/health and /v1/openapi.json succeed and ARE logged
    const normalHealth = await rawRequest(h.port, { method: 'GET', path: '/v1/health' });
    assert.equal(normalHealth.status, 200);
    const openapiRes = await rawRequest(h.port, { method: 'GET', path: '/v1/openapi.json' });
    assert.equal(openapiRes.status, 200);
    assert.equal(openapiRes.json.openapi, '3.1.0');
    const loggedRoutes = h.apiStore.recentRequests(50).map((r) => r.route);
    assert.ok(loggedRoutes.includes('/v1/health'));
    assert.ok(loggedRoutes.includes('/v1/openapi.json'));

    // 2. Unknown Host header rejected with 421 application/problem+json
    const badHost = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/health',
      headers: { Host: 'evil.example.com:80' }
    });
    assert.equal(badHost.status, 421);
    assert.match(String(badHost.headers['content-type']), /^application\/problem\+json\b/);
    assert.equal(badHost.json.code, 'misdirected_request');
    assert.equal(badHost.json.status, 421);

    // 3. Browser Origin header rejected with 403 and zero CORS headers
    const badOrigin = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/health',
      headers: { Origin: 'https://evil.example.com' }
    });
    assert.equal(badOrigin.status, 403);
    assert.match(String(badOrigin.headers['content-type']), /^application\/problem\+json\b/);
    assert.equal(badOrigin.json.code, 'origin_forbidden');
    assert.equal(badOrigin.headers['cache-control'], 'no-store');
    assert.equal(badOrigin.headers['x-content-type-options'], 'nosniff');
    assert.equal(badOrigin.headers['referrer-policy'], 'no-referrer');
    for (const key of Object.keys(badOrigin.headers)) {
      assert.equal(key.startsWith('access-control-'), false, `unexpected CORS header on error: ${key}`);
    }

    // 4. Missing, invalid, and revoked Bearer keys rejected with 401 RFC 9457 problem+json
    const missingAuth = await rawRequest(h.port, { method: 'GET', path: '/v1/status' });
    assert.equal(missingAuth.status, 401);
    assert.match(String(missingAuth.headers['content-type']), /^application\/problem\+json\b/);
    assert.equal(missingAuth.json.code, 'invalid_api_key');
    assert.equal(missingAuth.json.status, 401);
    assert.ok(missingAuth.json.request_id);

    const invalidAuth = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: 'Bearer msk_deadbeef_invalidtokenvalue' }
    });
    assert.equal(invalidAuth.status, 401);
    assert.equal(invalidAuth.json.code, 'invalid_api_key');

    // Issue key and verify SHA-256-only storage in SQLite
    const { row: keyRow, token } = h.issueKey('Primary Key', 'generate');
    const dbRows = h.db.prepare('SELECT * FROM api_keys WHERE id = ?').all(keyRow.id);
    assert.equal(dbRows.length, 1);
    assert.equal(dbRows[0].token_sha256, sha256Hex(token));
    assert.equal(JSON.stringify(dbRows[0]).includes(token), false);

    // 5. /v1/status succeeds with valid key
    const statusRes = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.service, 'rj-musmul');
    assert.equal(statusRes.json.key.scope, 'generate');

    // 6. /v1/jobs create, list, get, Idempotency-Key replay & conflict, cancel
    const createBody = { kind: 'image', prompt: 'Studio portrait in crisp daylight' };
    const created1 = await rawRequest(h.port, {
      method: 'POST',
      path: '/v1/jobs',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-key-001'
      },
      body: createBody
    });
    assert.equal(created1.status, 202);
    assert.equal(created1.json.jobs.length, 1);
    const jobId = created1.json.jobs[0].id;
    assert.equal(created1.headers.location, `/v1/jobs/${jobId}`);

    // Idempotent replay with identical payload returns the same job and replay header
    const createdReplay = await rawRequest(h.port, {
      method: 'POST',
      path: '/v1/jobs',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-key-001'
      },
      body: createBody
    });
    assert.equal(createdReplay.status, 202);
    assert.equal(createdReplay.headers['idempotent-replayed'], 'true');
    assert.equal(createdReplay.json.jobs[0].id, jobId);

    // Idempotency conflict with different payload returns 409 or 422
    const createdConflict = await rawRequest(h.port, {
      method: 'POST',
      path: '/v1/jobs',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-key-001'
      },
      body: { kind: 'image', prompt: 'Different prompt payload with same key' }
    });
    assert.ok(createdConflict.status === 409 || createdConflict.status === 422);
    assert.equal(createdConflict.json.code, 'idempotency_conflict');

    // List and get job
    const listed = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/jobs',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(listed.status, 200);
    assert.ok(listed.json.jobs.some((j) => j.id === jobId));

    const fetched = await rawRequest(h.port, {
      method: 'GET',
      path: `/v1/jobs/${encodeURIComponent(jobId)}`,
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.id, jobId);

    // Cancel job
    const cancelled = await rawRequest(h.port, {
      method: 'POST',
      path: `/v1/jobs/${encodeURIComponent(jobId)}/cancel`,
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.status, 'cancelled');

    // Revoked key is rejected with 401
    assert.equal(h.apiStore.revokeKey(keyRow.id, Date.now()), true);
    const revokedRes = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(revokedRes.status, 401);
    assert.equal(revokedRes.json.code, 'invalid_api_key');
  } finally {
    await h.close();
  }
});

test('ApiServer rate limiter returns 429 with Retry-After header when bucket is exhausted', async () => {
  const fixedNow = 1_750_000_000_000;
  const h = await createApiHarness({
    buckets: {
      create: { capacity: 2, perMinute: 60 },
      read: { capacity: 2, perMinute: 60 },
      upload: { capacity: 2, perMinute: 60 }
    },
    now: () => fixedNow
  });
  try {
    const { token } = h.issueKey('Limited Key', 'read');
    const r1 = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: `Bearer ${token}` }
    });
    const r2 = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: `Bearer ${token}` }
    });
    const r3 = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
    assert.equal(r3.json.code, 'rate_limited');
    const retryAfter = Number(r3.headers['retry-after']);
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1);
  } finally {
    await h.close();
  }
});

test('ApiServer serves signed /v1/assets/{id}/content (GET, HEAD, Range, revocation) and enforces DELETE /v1/assets/{id} guards', async () => {
  const h = await createApiHarness();
  try {
    const { row: key1 } = h.issueKey('Download Key', 'generate');
    const { row: key2, token: token2 } = h.issueKey('Delete Key', 'generate');
    const now = Date.now();

    const makeOwnedAsset = async ({ apiKeyId, jobState, seedByte, kind = 'image' }) => {
      const job = h.studioStore.insertJob({
        batchId: null,
        kind,
        mode: 'text',
        prompt: `Asset job ${seedByte}`,
        referenceIds: [],
        accountPref: 'auto',
        priority: 1,
        state: jobState,
        clientRequestId: null,
        apiKeyId,
        now
      });
      const bytes = Buffer.concat([PNG_1PX, Buffer.alloc(32, seedByte)]);
      const relDir = path.join(h.dir, 'library', '2026-12');
      fs.mkdirSync(relDir, { recursive: true });
      const filePath = path.join(relDir, `asset-${job.id}.png`);
      fs.writeFileSync(filePath, bytes);
      const asset = h.studioStore.insertAsset({
        jobId: job.id,
        batchId: null,
        kind,
        path: filePath,
        mime: 'image/png',
        width: 1,
        height: 1,
        durationMs: null,
        bytes: bytes.length,
        sha256: sha256Hex(bytes),
        filename: `asset-${job.id}.png`,
        accountAlias: 'Alpha',
        prompt: `Asset job ${seedByte}`,
        createdAt: now
      });
      return { job, asset, bytes, filePath };
    };

    // Signed URL test with key1
    const dl = await makeOwnedAsset({ apiKeyId: key1.id, jobState: 'completed', seedByte: 0x41 });
    const signed = h.service.assetDownloadLink(`http://127.0.0.1:${h.port}`, dl.asset.id, key1.id);
    const signedUrl = new URL(signed.url);
    const signedPath = `${signedUrl.pathname}${signedUrl.search}`;

    const getRes = await rawRequest(h.port, { method: 'GET', path: signedPath });
    assert.equal(getRes.status, 200);
    assert.deepEqual(getRes.raw, dl.bytes);
    assert.equal(getRes.headers['accept-ranges'], 'bytes');
    assert.ok(getRes.headers.etag);

    const headRes = await rawRequest(h.port, { method: 'HEAD', path: signedPath });
    assert.equal(headRes.status, 200);
    assert.equal(Number(headRes.headers['content-length']), dl.bytes.length);
    assert.equal(headRes.raw.length, 0);

    const rangeRes = await rawRequest(h.port, {
      method: 'GET',
      path: signedPath,
      headers: { Range: 'bytes=0-7' }
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers['content-range'], `bytes 0-7/${dl.bytes.length}`);
    assert.deepEqual(rangeRes.raw, dl.bytes.subarray(0, 8));

    // Revoking issuing key invalidates the signed download URL
    h.apiStore.revokeKey(key1.id, Date.now());
    const revokedDl = await rawRequest(h.port, { method: 'GET', path: signedPath });
    assert.ok(revokedDl.status === 403 || revokedDl.status === 401);

    // DELETE /v1/assets/{id} guards using key2
    const unfinished = await makeOwnedAsset({ apiKeyId: key2.id, jobState: 'queued', seedByte: 0x42 });
    const delUnfinished = await rawRequest(h.port, {
      method: 'DELETE',
      path: `/v1/assets/${encodeURIComponent(unfinished.asset.id)}`,
      headers: { Authorization: `Bearer ${token2}` }
    });
    assert.equal(delUnfinished.status, 409);
    assert.equal(delUnfinished.json.code, 'job_not_finished');

    // Asset used by an open extend chain must be refused with 409 asset_in_use
    const inChain = await makeOwnedAsset({
      apiKeyId: key2.id,
      jobState: 'completed',
      seedByte: 0x43,
      kind: 'video'
    });
    h.studioStore.insertChain({
      accountId: 'acc-1',
      rootAssetId: inChain.asset.id,
      mode: 'auto',
      directive: null,
      plan: { type: 'steps', value: 2 },
      maxSteps: 2,
      priority: 1,
      apiKeyId: key2.id,
      clientRequestId: 'chain-req-1',
      now
    });
    const delInUse = await rawRequest(h.port, {
      method: 'DELETE',
      path: `/v1/assets/${encodeURIComponent(inChain.asset.id)}`,
      headers: { Authorization: `Bearer ${token2}` }
    });
    assert.equal(delInUse.status, 409);
    assert.equal(delInUse.json.code, 'asset_in_use');

    // Terminal owned job asset not in use is delegated to trash
    const deletable = await makeOwnedAsset({ apiKeyId: key2.id, jobState: 'completed', seedByte: 0x44 });
    const delOk = await rawRequest(h.port, {
      method: 'DELETE',
      path: `/v1/assets/${encodeURIComponent(deletable.asset.id)}`,
      headers: { Authorization: `Bearer ${token2}` }
    });
    assert.equal(delOk.status, 200);
    assert.equal(delOk.json.asset_id, deletable.asset.id);
    assert.equal(delOk.json.trashed, true);
    assert.equal(delOk.json.already_trashed, false);
    assert.ok(h.trashedPaths.includes(deletable.filePath));
  } finally {
    await h.close();
  }
});

test('F-01: isPathInsideDir, rerootLibraryAssetPath, and StudioCoordinator asset path portability', async () => {
  // Unit assertions for isPathInsideDir
  assert.equal(isPathInsideDir('c:\\data\\library\\a.webp', 'C:\\data', 'win32'), true);
  assert.equal(isPathInsideDir('C:\\data2\\a.webp', 'C:\\data', 'win32'), false);
  assert.equal(isPathInsideDir('C:\\data\\..\\other\\a.webp', 'C:\\data', 'win32'), false);
  assert.equal(isPathInsideDir('D:\\data\\library\\a.webp', 'C:\\data', 'win32'), false);

  // Unit assertions for rerootLibraryAssetPath
  const activeLib = path.join(os.tmpdir(), 'rjmm-active-data', 'library');
  assert.equal(
    rerootLibraryAssetPath('D:\\old-machine\\profile\\library\\2026-12\\a.webp', activeLib),
    path.join(activeLib, '2026-12', 'a.webp')
  );
  assert.equal(
    rerootLibraryAssetPath('/old/home/data/library/2026-12/clip.mp4', activeLib),
    path.join(activeLib, '2026-12', 'clip.mp4')
  );
  assert.equal(rerootLibraryAssetPath('D:\\old\\library\\..\\secret.txt', activeLib), null);
  assert.equal(rerootLibraryAssetPath('..\\outside\\a.webp', activeLib), null);
  assert.equal(rerootLibraryAssetPath('library/../../escape.png', activeLib), null);

  // Integration with StudioCoordinator.getAssetFilePath, getAssetThumbPath, and rescanLibrary
  const dir = makeTempDir('rjmm-f01-');
  const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
  try {
    const studioStore = new StudioStore(dbRes.db);
    const media = new StudioMediaStore({
      libraryDir: () => path.join(dir, 'library'),
      thumbsDir: path.join(dir, 'thumbs'),
      refsDir: path.join(dir, 'refs')
    });
    const studio = new StudioCoordinator({
      store: studioStore,
      media,
      leases: new AccountLeaseCoordinator(),
      channelFor: (id) => new FakeHttpChannel(id, {}),
      accounts: () => [],
      account: () => null,
      trashItem: async () => undefined,
      emit: () => undefined,
      log: () => undefined,
      timers: false
    });

    try {
      const now = Date.now();
      const job = studioStore.insertJob({
        batchId: null,
        kind: 'image',
        mode: 'text',
        prompt: 'Relocated asset',
        referenceIds: [],
        accountPref: 'auto',
        priority: 1,
        state: 'completed',
        clientRequestId: null,
        now
      });

      const activeFile = path.join(dir, 'library', '2026-12', 'relocated.png');
      fs.mkdirSync(path.dirname(activeFile), { recursive: true });
      fs.writeFileSync(activeFile, PNG_1PX);

      const oldStoredPath = path.join(dir, 'old-data-dir', 'library', '2026-12', 'relocated.png');
      const asset = studioStore.insertAsset({
        jobId: job.id,
        batchId: null,
        kind: 'image',
        path: oldStoredPath,
        mime: 'image/png',
        width: 1,
        height: 1,
        durationMs: null,
        bytes: PNG_1PX.length,
        sha256: sha256Hex(PNG_1PX),
        filename: 'relocated.png',
        accountAlias: 'Alpha',
        prompt: 'Relocated asset',
        createdAt: now
      });

      assert.equal(studio.getAssetFilePath(asset.id), activeFile);

      const thumbPath = await studio.getAssetThumbPath(asset.id);
      assert.ok(thumbPath && fs.existsSync(thumbPath));
      assert.equal(isPathInsideDir(thumbPath, dir), true);

      const scan = await studio.rescanLibrary();
      assert.ok(scan.restored >= 1);
      const persisted = studioStore.getAsset(asset.id);
      assert.equal(persisted.path, activeFile);
      assert.equal(persisted.missing, false);
    } finally {
      studio.stop();
    }
  } finally {
    dbRes.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-02: StudioCoordinator.saveBatchDraft validates payload shape with StudioCommandError(validation)', () => {
  const dir = makeTempDir('rjmm-f02-');
  const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
  try {
    const studio = new StudioCoordinator({
      store: new StudioStore(dbRes.db),
      media: new StudioMediaStore({
        libraryDir: () => path.join(dir, 'library'),
        thumbsDir: path.join(dir, 'thumbs'),
        refsDir: path.join(dir, 'refs')
      }),
      leases: new AccountLeaseCoordinator(),
      channelFor: (id) => new FakeHttpChannel(id, {}),
      accounts: () => [],
      account: () => null,
      trashItem: async () => undefined,
      emit: () => undefined,
      log: () => undefined,
      timers: false
    });

    try {
      const malformedPayloads = [
        null,
        undefined,
        'not-an-object',
        [],
        { rows: [] },
        { settings: null, rows: [] },
        { settings: 'bad', rows: [] },
        { settings: [], rows: [] },
        { settings: {}, rows: null },
        { settings: {}, rows: 'not-an-array' },
        { settings: {}, rows: {}, name: 'Bad rows' },
        { settings: {}, rows: [], name: 42 }
      ];

      for (const payload of malformedPayloads) {
        assert.throws(
          () => studio.saveBatchDraft(payload),
          (err) => err instanceof StudioCommandError && err.code === 'validation'
        );
      }
    } finally {
      studio.stop();
    }
  } finally {
    dbRes.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P3B-04: invalid ?sig= incurs failDelayMs and IP rate limit; export ?sig= rate-limits verified subject BEFORE building ZIP', async () => {
  const fixedNow = 1_750_000_000_000;
  let zipBuildCount = 0;
  const fakeEmployees = {
    resolve: (ref) => (ref === 'em_test1' ? { id: 'em_test1', handle: 'test', name: 'Test' } : null),
    exportZip: async () => {
      zipBuildCount += 1;
      return { fileName: 'test.zip', bytes: Buffer.from('PK\x03\x04fakezip'), files: 1, ageMs: 0 };
    }
  };

  let staffRef = null;
  const h = await createApiHarness({
    buckets: {
      create: { capacity: 5, perMinute: 60 },
      read: { capacity: 2, perMinute: 60 },
      upload: { capacity: 5, perMinute: 60 }
    },
    now: () => fixedNow,
    failDelayMs: 50,
    staff: {
      exportZip: (...args) => staffRef.exportZip(...args)
    }
  });
  try {
    staffRef = new StaffApi({
      employees: fakeEmployees,
      tasks: {},
      studio: h.studio,
      accounts: () => [],
      signingSecret: () => h.signingSecret,
      isKeyActive: (keyId) => {
        const k = h.apiStore.getKey(keyId);
        return Boolean(k && k.revokedAt === null);
      },
      now: () => fixedNow,
      subject: (keyId) => {
        const k = h.apiStore.getKey(keyId);
        return k && k.revokedAt === null ? { scope: k.scope } : null;
      }
    });

    // 1. Invalid ?sig= on /v1/assets/{id}/content incurs failDelayMs (50ms) and IP rate limit
    const t0 = Date.now();
    const badAsset1 = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/assets/as_nonexistent/content?sig=invalid.signature'
    });
    const elapsed1 = Date.now() - t0;
    assert.equal(badAsset1.status, 403);
    assert.equal(badAsset1.json.code, 'download_expired');
    assert.ok(elapsed1 >= 35, `expected failDelayMs >= 35ms, got ${elapsed1}ms`);

    // Second invalid ?sig= on export route consumes the 2nd IP sig token and incurs failDelayMs
    const t1 = Date.now();
    const badExport = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/employees/em_test1/export?sig=invalid.signature'
    });
    const elapsed2 = Date.now() - t1;
    assert.equal(badExport.status, 403);
    assert.equal(badExport.json.code, 'download_expired');
    assert.ok(elapsed2 >= 35, `expected failDelayMs >= 35ms, got ${elapsed2}ms`);
    assert.equal(zipBuildCount, 0);

    // Third ?sig= from same IP hits IP rate limit (429) immediately
    const limitedIp = await rawRequest(h.port, {
      method: 'GET',
      path: '/v1/employees/em_test1/export?sig=invalid.signature'
    });
    assert.equal(limitedIp.status, 429);
    assert.equal(limitedIp.json.code, 'rate_limited');
    assert.equal(zipBuildCount, 0);

    // 2. Valid ?sig= on export: exhaust verified key's read bucket first, then reset IP bucket;
    //    subject rate limit MUST reject with 429 BEFORE building ZIP bytes (zipBuildCount stays 0)
    const { row: staffKey } = h.issueKey('Staff Export Key', 'staff');
    const validSig = signDownloadToken(h.signingSecret, {
      kind: 'export',
      targetId: 'em_test1',
      keyId: staffKey.id,
      snapshotId: null,
      exp: Math.floor(fixedNow / 1000) + 600
    });

    // Clear IP bucket so IP check passes, but exhaust staffKey's read bucket (capacity=2)
    h.limiter.forget('sig:127.0.0.1');
    h.limiter.forget('sig:::ffff:127.0.0.1');
    h.limiter.take(staffKey.id, 'read', fixedNow);
    h.limiter.take(staffKey.id, 'read', fixedNow);

    const limitedSubject = await rawRequest(h.port, {
      method: 'GET',
      path: `/v1/employees/em_test1/export?sig=${encodeURIComponent(validSig)}`
    });
    assert.equal(limitedSubject.status, 429);
    assert.equal(limitedSubject.json.code, 'rate_limited');
    assert.equal(zipBuildCount, 0, 'ZIP must NOT be built when verified subject is rate-limited');

    // Once subject bucket is cleared, valid signed export succeeds and builds ZIP once
    h.limiter.forget(staffKey.id);
    const okExport = await rawRequest(h.port, {
      method: 'GET',
      path: `/v1/employees/em_test1/export?sig=${encodeURIComponent(validSig)}`
    });
    assert.equal(okExport.status, 200);
    assert.equal(zipBuildCount, 1);
  } finally {
    await h.close();
  }
});

test('P3B-08: non-loopback peer spoofing public/domain Host + CF-Connecting-IP/X-Forwarded-For gets 421', async () => {
  const { EventEmitter } = await import('node:events');
  const h = await createApiHarness({
    policyOverride: () => ({
      access: 'lan',
      publicHosts: ['tunnel.example.test']
    })
  });
  try {
    const invokeSynthetic = ({ remoteAddress, method = 'GET', url = '/v1/health', headers = {} }) =>
      new Promise((resolve) => {
        const req = new EventEmitter();
        req.method = method;
        req.url = url;
        req.headers = headers;
        req.socket = { remoteAddress, destroyed: false };
        req.resume = () => undefined;
        req.pause = () => undefined;

        const res = new EventEmitter();
        const resHeaders = {};
        const chunks = [];
        res.statusCode = 200;
        res.headersSent = false;
        res.writableEnded = false;
        res.writableFinished = false;
        res.destroyed = false;
        res.socket = req.socket;
        res.setHeader = (k, v) => {
          resHeaders[String(k).toLowerCase()] = v;
        };
        res.writeHead = (status, hdrs = {}) => {
          res.statusCode = status;
          for (const [k, v] of Object.entries(hdrs)) {
            resHeaders[String(k).toLowerCase()] = v;
          }
          res.headersSent = true;
        };
        res.end = (data) => {
          if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
          res.writableEnded = true;
          res.writableFinished = true;
          res.emit('finish');
          const raw = Buffer.concat(chunks);
          let json = null;
          try {
            json = raw.length ? JSON.parse(raw.toString('utf8')) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: resHeaders, json });
        };
        res.destroy = () => {
          res.destroyed = true;
          res.emit('close');
        };

        h.server.server.emit('request', req, res);
      });

    // Non-loopback LAN peer sending public tunnel Host + CF-Connecting-IP -> 421
    const spoofPublic = await invokeSynthetic({
      remoteAddress: '192.168.1.50',
      headers: {
        host: 'tunnel.example.test',
        'cf-connecting-ip': '203.0.113.9'
      }
    });
    assert.equal(spoofPublic.status, 421);
    assert.equal(spoofPublic.json.code, 'misdirected_request');

    // Non-loopback LAN peer sending domain Host + X-Forwarded-For -> 421
    const spoofDomain = await invokeSynthetic({
      remoteAddress: '192.168.1.50',
      headers: {
        host: 'domain.example.test',
        'x-forwarded-for': '203.0.113.10'
      }
    });
    assert.equal(spoofDomain.status, 421);
    assert.equal(spoofDomain.json.code, 'misdirected_request');

    // Loopback peer sending public tunnel Host + CF-Connecting-IP -> 200 and via='tunnel'
    const okTunnel = await invokeSynthetic({
      remoteAddress: '127.0.0.1',
      headers: {
        host: 'tunnel.example.test',
        'cf-connecting-ip': '203.0.113.9'
      }
    });
    assert.equal(okTunnel.status, 200);
    assert.equal(okTunnel.json.ok, true);
    const logged = h.apiStore.recentRequests(10);
    assert.equal(logged[0].via, 'tunnel');
  } finally {
    await h.close();
  }
});

test('P3B-09: readBody sets Connection: close on 413 when body exceeds max but stays under drainCap', async () => {
  const h = await createApiHarness();
  try {
    const { token } = h.issueKey('Oversize Key', 'generate');
    // API_JSON_MAX_BYTES is 64 KiB, drainCap is 128 KiB; send 70 KiB to /v1/assets/a1/extend
    const payload = JSON.stringify({ directive: 'x'.repeat(70 * 1024), mode: 'directive' });
    const res = await rawRequest(h.port, {
      method: 'POST',
      path: '/v1/assets/a1/extend',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: payload
    });
    assert.equal(res.status, 413);
    assert.equal(res.json.code, 'body_too_large');
    assert.equal(String(res.headers.connection ?? '').toLowerCase(), 'close');
  } finally {
    await h.close();
  }
});

test('M-20: per-IP authfail bucket checked before sleep, global failed-auth cap, maxRequestsPerSocket, Connection: close, and pipelining cutoff', async () => {
  const fixedNow = 1_750_000_000_000;
  const h = await createApiHarness({
    buckets: {
      ...API_BUCKETS,
      authfail: { capacity: 3, perMinute: 3 },
      authfailGlobal: { capacity: 5, perMinute: 5 }
    },
    now: () => fixedNow,
    failDelayMs: 60
  });
  try {
    // 1. server.maxRequestsPerSocket is enforced (default 100)
    assert.equal(h.server.server.maxRequestsPerSocket, API_MAX_REQUESTS_PER_SOCKET);
    assert.equal(API_MAX_REQUESTS_PER_SOCKET, 100);

    // 2. Concurrent bad-token burst from single IP: first 3 get 401 + Connection: close, remaining get immediate 429 BEFORE failDelayMs
    const burst = await Promise.all(
      Array.from({ length: 6 }, () =>
        rawRequest(h.port, {
          path: '/v1/status',
          headers: { Authorization: 'Bearer msk_invalid_token_value_1234567890' }
        })
      )
    );
    const statuses = burst.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [401, 401, 401, 429, 429, 429]);
    for (const r of burst) {
      assert.equal(String(r.headers.connection ?? '').toLowerCase(), 'close');
    }

    // Subsequent throttled request must return 429 immediately (< failDelayMs) without sleeping
    const t0 = Date.now();
    const fastLimited = await rawRequest(h.port, {
      path: '/v1/status',
      headers: { Authorization: 'Bearer msk_invalid_token_value_1234567890' }
    });
    const elapsed = Date.now() - t0;
    assert.equal(fastLimited.status, 429);
    assert.equal(fastLimited.json.code, 'rate_limited');
    assert.equal(String(fastLimited.headers.connection ?? '').toLowerCase(), 'close');
    assert.ok(elapsed < 45, `throttled auth-fail must not sleep failDelayMs (took ${elapsed}ms)`);

    // 3. Global failed-auth cap stops failures across distinct IPs (already used 3 of 5 global tokens)
    const { EventEmitter } = await import('node:events');
    const hGlobal = await createApiHarness({
      buckets: {
        ...API_BUCKETS,
        authfail: { capacity: 10, perMinute: 10 },
        authfailGlobal: { capacity: 2, perMinute: 2 }
      },
      now: () => fixedNow,
      failDelayMs: 60,
      policyOverride: () => ({
        access: 'local',
        port: 47821,
        localNames: ['127.0.0.1'],
        machineName: null,
        publicHosts: ['tunnel.example.test']
      })
    });
    try {
      const sendFromCfIp = (cfIp) =>
        new Promise((resolve) => {
          const req = new EventEmitter();
          req.method = 'GET';
          req.url = '/v1/status';
          req.headers = {
            host: 'tunnel.example.test',
            'cf-connecting-ip': cfIp,
            authorization: 'Bearer msk_bad_token_global_cap'
          };
          req.socket = { remoteAddress: '127.0.0.1', destroyed: false };
          req.resume = () => undefined;
          req.pause = () => undefined;

          const headers = {};
          const chunks = [];
          const res = new EventEmitter();
          res.statusCode = 200;
          res.headersSent = false;
          res.writableEnded = false;
          res.writableFinished = false;
          res.destroyed = false;
          res.socket = { destroyed: false };
          res.setHeader = (k, v) => {
            headers[String(k).toLowerCase()] = v;
          };
          res.writeHead = (status, extra) => {
            res.statusCode = status;
            if (extra) {
              for (const [k, v] of Object.entries(extra)) {
                headers[String(k).toLowerCase()] = v;
              }
            }
            res.headersSent = true;
          };
          res.end = (chunk) => {
            if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            res.headersSent = true;
            res.writableEnded = true;
            res.writableFinished = true;
            res.emit('finish');
            resolve({ status: res.statusCode, headers });
          };
          res.destroy = () => {
            res.destroyed = true;
            res.emit('close');
          };

          hGlobal.server.server.emit('request', req, res);
        });

      const g1 = await sendFromCfIp('198.51.100.1');
      const g2 = await sendFromCfIp('198.51.100.2');
      const gStart = Date.now();
      const g3 = await sendFromCfIp('198.51.100.3');
      const gElapsed = Date.now() - gStart;
      assert.equal(g1.status, 401);
      assert.equal(g2.status, 401);
      assert.equal(g3.status, 429);
      assert.equal(String(g3.headers.connection ?? '').toLowerCase(), 'close');
      assert.ok(gElapsed < 45, `global auth-fail 429 must not sleep (took ${gElapsed}ms)`);
    } finally {
      await hGlobal.close();
    }

    // 4. Pipelining 12 bad requests on one raw TCP socket closes after the first 401 response
    const hPipe = await createApiHarness({
      buckets: {
        ...API_BUCKETS,
        authfail: { capacity: 10, perMinute: 10 },
        authfailGlobal: { capacity: 40, perMinute: 40 }
      },
      now: () => fixedNow,
      failDelayMs: 5
    });
    try {
      const rawResponses = await new Promise((resolve, reject) => {
        const sock = net.createConnection({ host: '127.0.0.1', port: hPipe.port }, () => {
          const single =
            `GET /v1/status HTTP/1.1\r\nHost: 127.0.0.1:${hPipe.port}\r\n` +
            `Authorization: Bearer msk_pipelined_bad\r\nConnection: keep-alive\r\n\r\n`;
          sock.write(single.repeat(12));
        });
        const chunks = [];
        sock.on('data', (c) => chunks.push(c));
        sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        sock.on('error', reject);
      });
      const statusMatches = rawResponses.match(/HTTP\/1\.1\s+(\d{3})/g) ?? [];
      assert.equal(
        statusMatches.length,
        1,
        `expected Connection: close to stop pipelining after 1 response, got ${statusMatches.length}`
      );
      assert.match(rawResponses, /HTTP\/1\.1 401/);
      assert.match(rawResponses, /connection:\s*close/i);
    } finally {
      await hPipe.close();
    }
  } finally {
    await h.close();
  }
});

test('P2-01: POST /v1/jobs (202) includes warnings when zero Muse accounts exist', async () => {
  const h = await createApiHarness({ accounts: [] });
  try {
    const { token } = h.issueKey('ZeroAcc', 'generate');
    const res = await rawRequest(h.port, {
      method: 'POST',
      path: '/v1/jobs',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: { kind: 'image', prompt: 'Queued with zero accounts' }
    });
    assert.equal(res.status, 202);
    assert.equal(res.json.jobs.length, 1);
    assert.deepEqual(res.json.warnings, [
      'No ready Muse account is currently available to execute this job.'
    ]);
  } finally {
    await h.close();
  }
});

test('M-19: unauthenticated /v1/health and /v1/openapi.json are rate-limited, noisy logs sampled, and ApiStore prunes by count window', async () => {
  const fixedNow = 1_750_000_000_000;
  const h = await createApiHarness({
    buckets: {
      ...API_BUCKETS,
      publicRead: { capacity: 3, perMinute: 3 }
    },
    now: () => fixedNow
  });
  try {
    // 1. publicRead limits /v1/health and /v1/openapi.json (3 ok, 4th -> 429)
    const r1 = await rawRequest(h.port, { path: '/v1/health' });
    const r2 = await rawRequest(h.port, { path: '/v1/openapi.json' });
    const r3 = await rawRequest(h.port, { path: '/v1/health' });
    const r4 = await rawRequest(h.port, { path: '/v1/openapi.json' });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(r4.status, 429);
    assert.equal(r4.json.code, 'rate_limited');

    // Valid SELFCHECK_HEADER bypasses rate limit AND logging
    const selfRes = await rawRequest(h.port, {
      path: '/v1/health',
      headers: { [SELFCHECK_HEADER]: h.selfCheckToken }
    });
    assert.equal(selfRes.status, 200);

    // 2. Sampling: 25x 421 responses log only 2 rows (index 0 and index 20)
    const before421 = h.apiStore.recentRequests(100).filter((r) => r.status === 421).length;
    for (let i = 0; i < 25; i += 1) {
      const bad = await rawRequest(h.port, {
        path: '/v1/health',
        headers: { Host: 'evil.example.test' }
      });
      assert.equal(bad.status, 421);
    }
    const after421 = h.apiStore.recentRequests(100).filter((r) => r.status === 421).length;
    assert.equal(after421 - before421, 2);

    // 3. ApiStore count-window pruning caps rows without external timer
    const boundedStore = new ApiStore(h.db, { maxLogRows: 5, logPruneInterval: 3 });
    h.db.exec('DELETE FROM api_requests');
    for (let i = 0; i < 9; i += 1) {
      boundedStore.insertRequest({
        ts: fixedNow + i,
        keyId: null,
        method: 'GET',
        route: `/v1/test-${i}`,
        status: 200,
        durationMs: 1,
        code: null,
        ipMasked: '127.0.***.*1',
        via: 'local'
      });
    }
    assert.equal(boundedStore.countRequests(), 5);
  } finally {
    await h.close();
  }
});

test('M-80: checkHost matches machineName strictly and rejects suffix-spoofed domains', () => {
  const policy = {
    port: 47821,
    local: ['127.0.0.1', 'localhost'],
    public: ['tunnel.example.test'],
    machineName: 'DESKTOP-ABC'
  };
  assert.deepEqual(checkHost('desktop-abc:47821', policy), { ok: true, via: 'local' });
  assert.deepEqual(checkHost('desktop-abc.local:47821', policy), { ok: true, via: 'local' });
  assert.deepEqual(checkHost('desktop-abc.evil.com:47821', policy), { ok: false });
  assert.deepEqual(checkHost('desktop-abc.local.evil.com:47821', policy), { ok: false });
});

test('M-82: ApiStore enforces TTL and size cap pruning on api_replies idempotency cache', async () => {
  const h = await createApiHarness();
  try {
    const store = new ApiStore(h.db, {
      maxReplies: 3,
      replyPruneInterval: 2,
      replyTtlMs: 1_000
    });
    const t0 = 1_750_000_000_000;
    store.saveReply('k1', '{"id":"1"}', t0);
    assert.equal(store.getReply('k1', t0 + 500), '{"id":"1"}');
    assert.equal(store.getReply('k1', t0 + 1_500), null);
    assert.equal(store.countReplies(), 0);
    // Reset prune counter before testing the exact 2-insert count-window cycle across 6 saves.
    store.pruneReplies(t0 + 1_500);

    for (let i = 0; i < 6; i += 1) {
      store.saveReply(`r-${i}`, `{"i":${i}}`, t0 + 2_000 + i);
    }
    assert.equal(store.countReplies(), 3);
    assert.equal(store.getReply('r-0', t0 + 2_010), null);
    assert.equal(store.getReply('r-2', t0 + 2_010), null);
    assert.equal(store.getReply('r-5', t0 + 2_010), '{"i":5}');
  } finally {
    await h.close();
  }
});

test('M-86: CF-Connecting-IP validated with net.isIP(), dead domain branch removed, and RateLimiter caps buckets', async () => {
  const fixedNow = 1_750_000_000_000;
  // 1. RateLimiter cap fails closed without evicting active buckets
  const capped = new RateLimiter(API_BUCKETS, 2);
  assert.equal(capped.take('a', 'read', fixedNow).ok, true);
  assert.equal(capped.take('b', 'read', fixedNow).ok, true);
  assert.equal(capped.size, 2);
  const refused = capped.take('c', 'read', fixedNow);
  assert.equal(refused.ok, false);
  assert.equal(capped.size, 2);
  // After refill, sweep frees slots and 'c' succeeds
  assert.equal(capped.take('c', 'read', fixedNow + 60_000).ok, true);

  // 2. Server ignores invalid CF-Connecting-IP and rejects dead domain Host even from loopback
  const { EventEmitter } = await import('node:events');
  const h = await createApiHarness({
    buckets: {
      ...API_BUCKETS,
      publicRead: { capacity: 1, perMinute: 1 }
    },
    now: () => fixedNow,
    policyOverride: () => ({
      access: 'local',
      publicHosts: ['tunnel.example.test']
    })
  });
  try {
    const invoke = (headers) =>
      new Promise((resolve) => {
        const req = new EventEmitter();
        req.method = 'GET';
        req.url = '/v1/health';
        req.headers = headers;
        req.socket = { remoteAddress: '127.0.0.1', destroyed: false };
        req.resume = () => undefined;
        req.pause = () => undefined;
        const res = new EventEmitter();
        const resHeaders = {};
        const chunks = [];
        res.statusCode = 200;
        res.headersSent = false;
        res.writableEnded = false;
        res.writableFinished = false;
        res.destroyed = false;
        res.socket = req.socket;
        res.setHeader = (k, v) => { resHeaders[String(k).toLowerCase()] = v; };
        res.writeHead = (s, hdrs = {}) => {
          res.statusCode = s;
          for (const [k, v] of Object.entries(hdrs)) resHeaders[String(k).toLowerCase()] = v;
          res.headersSent = true;
        };
        res.end = (d) => {
          if (d) chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(String(d)));
          res.writableEnded = true;
          res.writableFinished = true;
          res.emit('finish');
          resolve({ status: res.statusCode, headers: resHeaders });
        };
        res.destroy = () => { res.destroyed = true; res.emit('close'); };
        h.server.server.emit('request', req, res);
      });

    // Dead domain host rejected even from loopback
    const domainRes = await invoke({ host: 'domain.example.test', 'x-forwarded-for': '203.0.113.10' });
    assert.equal(domainRes.status, 421);

    // Invalid CF-Connecting-IP falls back to loopback bucket (1st ok, 2nd distinct garbage IP hits same loopback 429)
    const badCf1 = await invoke({ host: 'tunnel.example.test', 'cf-connecting-ip': 'not-an-ip;1' });
    const badCf2 = await invoke({ host: 'tunnel.example.test', 'cf-connecting-ip': '999.999.999.999' });
    assert.equal(badCf1.status, 200);
    assert.equal(badCf2.status, 429);

    // Valid IPv4-mapped IPv6 CF-Connecting-IP normalizes to same IPv4 bucket
    const mapped1 = await invoke({ host: 'tunnel.example.test', 'cf-connecting-ip': '::ffff:203.0.113.9' });
    const mapped2 = await invoke({ host: 'tunnel.example.test', 'cf-connecting-ip': '203.0.113.9' });
    assert.equal(mapped1.status, 200);
    assert.equal(mapped2.status, 429);
  } finally {
    await h.close();
  }
});

test('M-87: OpenAPI documents ?wait= on the 4 POST routes and application/octet-stream on /v1/references', () => {
  const doc = openApiDocument('0.1.0', true);
  for (const [route, expectedMax] of [
    ['/v1/jobs', 50],
    ['/v1/assets/{id}/extend', 50],
    ['/v1/conversations/{id}/extend', 50],
    ['/v1/tasks', 120]
  ]) {
    const params = doc.paths[route].post.parameters ?? [];
    const waitParam = params.find((p) => p.name === 'wait' && p.in === 'query');
    assert.ok(waitParam, `missing ?wait= param on POST ${route}`);
    assert.equal(waitParam.schema.maximum, expectedMax);
  }
  assert.ok(doc.paths['/v1/references'].post.requestBody.content['application/octet-stream']);
});

test('M-88: StaffApi.createTask passes maxOpen atomically to tasks.assignOnce and maps queue_full to 429', async () => {
  const h = await createApiHarness();
  try {
    let seenMaxOpen = null;
    let cancelCalls = 0;
    let removeCalls = 0;
    const staff = new StaffApi({
      employees: {},
      tasks: {
        assignOnce: (input) => {
          seenMaxOpen = input.maxOpen;
          throw new WorkforceCommandError('Key already has 400 open tasks.', 'queue_full');
        },
        cancel: () => { cancelCalls += 1; },
        remove: () => { removeCalls += 1; }
      },
      studio: h.studio,
      accounts: () => [],
      signingSecret: () => h.signingSecret,
      isKeyActive: () => true,
      subject: () => ({ scope: 'generate' })
    });
    const ctx = { id: 'k-m88', name: 'M88', scope: 'generate', via: 'key', base: 'http://127.0.0.1:1' };
    await assert.rejects(
      () => staff.createTask(ctx, { employee: 'analyst', prompt: 'work' }),
      (err) => err.status === 429 && err.code === 'queue_full' && err.retryAfter === 60
    );
    assert.equal(seenMaxOpen, API_OPEN_TASKS_PER_KEY);
    assert.equal(cancelCalls, 0);
    assert.equal(removeCalls, 0);
  } finally {
    await h.close();
  }
});

test('M-90: empty ?sig= returns 403 download_expired immediately without auth-fail delay', async () => {
  let staffRef = null;
  const h = await createApiHarness({
    failDelayMs: 80,
    staff: {
      exportZip: (...args) => staffRef.exportZip(...args)
    }
  });
  try {
    staffRef = new StaffApi({
      employees: { resolve: () => null },
      tasks: {},
      studio: h.studio,
      accounts: () => [],
      signingSecret: () => h.signingSecret,
      isKeyActive: () => false,
      subject: () => null
    });

    const t0 = Date.now();
    const assetRes = await rawRequest(h.port, { path: '/v1/assets/as_1/content?sig=' });
    const elapsedAsset = Date.now() - t0;
    assert.equal(assetRes.status, 403);
    assert.equal(assetRes.json.code, 'download_expired');
    assert.ok(elapsedAsset < 50, `empty ?sig= must not incur failDelayMs (took ${elapsedAsset}ms)`);

    const t1 = Date.now();
    const exportRes = await rawRequest(h.port, { path: '/v1/employees/em_1/export?sig=' });
    const elapsedExport = Date.now() - t1;
    assert.equal(exportRes.status, 403);
    assert.equal(exportRes.json.code, 'download_expired');
    assert.ok(elapsedExport < 50, `empty export ?sig= must not incur failDelayMs (took ${elapsedExport}ms)`);
  } finally {
    await h.close();
  }
});
