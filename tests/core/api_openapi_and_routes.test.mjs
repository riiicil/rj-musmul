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
const { StudioCommandError } = require('../../electron/dist/workforce/studioRules.js');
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
const { ApiService } = require('../../electron/dist/api/service.js');
const { McpHandler } = require('../../electron/dist/api/mcp.js');
const {
  API_BUCKETS,
  RateLimiter,
  SELFCHECK_HEADER,
  generateApiKey,
  sha256Hex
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

async function createApiHarness({ buckets = API_BUCKETS, now = () => Date.now() } = {}) {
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
  const accountList = [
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
    staff: null,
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
    instanceId: 'inst-routes-test',
    version: '0.1.0-dev.0',
    selfCheckToken,
    dataDir: dir,
    now,
    openapi: () => openApiDocument('0.1.0-dev.0', true),
    failDelayMs: 0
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
