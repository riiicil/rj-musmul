import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import test from 'node:test';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');

const { openDatabase } = require('../../electron/dist/storage/db.js');
const { FakeHttpChannel } = require('../../electron/dist/gateway/fakeGateway.js');
const { AccountLeaseCoordinator } = require('../../electron/dist/workforce/lease.js');
const { StudioMediaStore } = require('../../electron/dist/workforce/studioMedia.js');
const { StudioStore } = require('../../electron/dist/workforce/studioStore.js');
const { StudioCoordinator } = require('../../electron/dist/workforce/studioCoordinator.js');
const { openApiDocument } = require('../../electron/dist/api/openapi.js');
const { ApiServer } = require('../../electron/dist/api/server.js');
const { ApiStore } = require('../../electron/dist/api/store.js');
const { ApiService } = require('../../electron/dist/api/service.js');
const { McpHandler } = require('../../electron/dist/api/mcp.js');
const {
  OAuthHttp,
  OAuthService,
  OAuthStore,
  createEphemeralKeyPair,
  pkceChallenge,
  splitJwt,
  verifyWithJwk
} = require('../../electron/dist/api/oauth.js');
const { TunnelHashMismatchError, TunnelManager } = require('../../electron/dist/api/tunnel.js');
const {
  API_BUCKETS,
  RateLimiter,
  SELFCHECK_HEADER,
  generateApiKey
} = require('../../electron/dist/api/types.js');

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli', 'rjmusmul.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpReq(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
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
          const text = raw.toString('utf8');
          let json = null;
          try {
            json = raw.length ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, raw, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function formEncode(obj) {
  return new URLSearchParams(obj).toString();
}

function extractContinueRedirect(html) {
  const m = /id="continue"\s+href="([^"]+)"/.exec(html);
  assert.ok(m, 'expected continue redirect link in consent completion HTML');
  return m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
}

function extractHiddenInput(html, name) {
  const re = new RegExp(`name="${name}"\\s+value="([^"]+)"`);
  const m = re.exec(html);
  assert.ok(m, `expected hidden input ${name} in HTML`);
  return m[1];
}

async function createOAuthServerHarness() {
  const dir = makeTempDir('rjmm-api-oauth-');
  const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
  const studioStore = new StudioStore(dbRes.db);
  const media = new StudioMediaStore({
    libraryDir: () => path.join(dir, 'library'),
    thumbsDir: path.join(dir, 'thumbs'),
    refsDir: path.join(dir, 'refs')
  });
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
    leases: new AccountLeaseCoordinator(),
    channelFor: (id) => new FakeHttpChannel(id, {}),
    accounts: () => accountList,
    account: (id) => accountList.find((a) => a.id === id) ?? null,
    trashItem: async () => undefined,
    emit: () => undefined,
    log: () => undefined,
    timers: false
  });

  const apiStore = new ApiStore(dbRes.db);
  const oauthStore = new OAuthStore(dbRes.db);
  const oauthService = new OAuthService({
    store: oauthStore,
    keys: createEphemeralKeyPair()
  });
  const oauthHttp = new OAuthHttp({ svc: oauthService });
  const limiter = new RateLimiter(API_BUCKETS);
  const signingSecret = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

  const subjectOf = (id) => {
    const k = apiStore.getKey(id);
    if (k && k.revokedAt === null) return { scope: k.scope };
    return oauthService.subject(id);
  };

  const service = new ApiService({
    studio,
    store: apiStore,
    accounts: () => accountList,
    signingSecret: () => signingSecret,
    isKeyActive: (id) => subjectOf(id) !== null,
    version: '0.1.0-dev.0',
    subject: subjectOf
  });

  const mcp = new McpHandler({
    service,
    staff: null,
    version: '0.1.0-dev.0',
    take: (ctx, bucket) => limiter.consumeOrThrow(ctx.id, bucket, Date.now())
  });

  let server;
  server = new ApiServer({
    service,
    staff: null,
    mcp,
    store: apiStore,
    limiter,
    oauth: oauthHttp,
    authenticate: (token, base) => {
      const k = apiStore.findKeyByToken(token);
      if (k) return { id: k.id, name: k.name, scope: k.scope, via: 'key', base };
      return oauthService.context(token, base);
    },
    policy: () => ({
      access: 'local',
      port: server.address()?.port ?? 0,
      localNames: ['127.0.0.1', 'localhost', '::1', '[::1]'],
      machineName: null,
      publicHosts: []
    }),
    instanceId: 'inst-oauth-test',
    version: '0.1.0-dev.0',
    dataDir: dir,
    openapi: () => openApiDocument('0.1.0-dev.0', true),
    failDelayMs: 0
  });

  await server.listen('127.0.0.1', 0);
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const issueKey = (name, scope = 'read') => {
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

  const close = async () => {
    await server.close();
    studio.stop();
    dbRes.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { port, baseUrl, oauthService, issueKey, close };
}

test('OAuth 2.1 end-to-end: discovery, dynamic registration, consent pairing/staff opt-in, PKCE S256 ES256 JWT, refresh rotation/reuse family revocation, client revocation', async () => {
  const h = await createOAuthServerHarness();
  try {
    // 1. Metadata & JWKS endpoints
    const prm = await httpReq(h.port, { path: '/.well-known/oauth-protected-resource' });
    assert.equal(prm.status, 200);
    assert.equal(prm.json.resource, `${h.baseUrl}/mcp`);
    assert.deepEqual(prm.json.authorization_servers, [h.baseUrl]);

    const asm = await httpReq(h.port, { path: '/.well-known/oauth-authorization-server' });
    assert.equal(asm.status, 200);
    assert.equal(asm.json.issuer, h.baseUrl);
    assert.equal(asm.json.authorization_endpoint, `${h.baseUrl}/oauth/authorize`);
    assert.equal(asm.json.token_endpoint, `${h.baseUrl}/oauth/token`);
    assert.equal(asm.json.jwks_uri, `${h.baseUrl}/oauth/jwks`);
    assert.deepEqual(asm.json.code_challenge_methods_supported, ['S256']);

    const jwksRes = await httpReq(h.port, { path: '/oauth/jwks' });
    assert.equal(jwksRes.status, 200);
    assert.equal(jwksRes.json.keys.length, 1);
    const pubJwk = jwksRes.json.keys[0];
    assert.equal(pubJwk.kty, 'EC');
    assert.equal(pubJwk.crv, 'P-256');
    assert.equal(pubJwk.alg, 'ES256');
    assert.equal('d' in pubJwk, false);

    // 2. Dynamic registration: rejects invalid redirect URIs, accepts loopback HTTP
    const badReg1 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: { client_name: 'Bad Client', redirect_uris: ['http://evil.example.com/cb'] }
    });
    assert.equal(badReg1.status, 400);
    assert.equal(badReg1.json.error, 'invalid_redirect_uri');

    const badReg2 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: { client_name: 'Bad Frag', redirect_uris: ['https://app.example.com/cb#frag'] }
    });
    assert.equal(badReg2.status, 400);
    assert.equal(badReg2.json.error, 'invalid_redirect_uri');

    const redirectUri = 'http://127.0.0.1:53123/callback';
    const reg = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: {
        client_name: 'Test MCP Client',
        redirect_uris: [redirectUri],
        scope: 'read generate staff'
      }
    });
    assert.equal(reg.status, 201);
    const clientId = reg.json.client_id;
    assert.ok(clientId);

    // 3. GET /oauth/authorize: security headers, English HTML, grant_staff checkbox unchecked by default
    const verifier1 = 'verifier_one_abcdefghijklmnopqrstuvwxyz_0123456789_ABCD';
    const challenge1 = pkceChallenge(verifier1, 'S256');
    const authQs1 = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge1,
      code_challenge_method: 'S256',
      scope: 'read generate staff',
      state: 'st-1'
    });
    const authGet1 = await httpReq(h.port, { path: `/oauth/authorize?${authQs1.toString()}` });
    assert.equal(authGet1.status, 200);
    assert.equal(authGet1.headers['referrer-policy'], 'same-origin');
    assert.equal(authGet1.headers['x-frame-options'], 'DENY');
    assert.match(String(authGet1.headers['content-security-policy']), /default-src 'none'/);
    assert.match(authGet1.text, /<html lang="en">/);
    const staffInputMatch = /<input[^>]*name="grant_staff"[^>]*>/.exec(authGet1.text);
    assert.ok(staffInputMatch, 'expected grant_staff checkbox in consent HTML');
    assert.equal(/\bchecked\b/i.test(staffInputMatch[0]), false, 'grant_staff must NOT be checked by default');

    const authId1 = extractHiddenInput(authGet1.text, 'authorization_id');
    const pending1 = h.oauthService.pendingConsents().find((c) => c.id === authId1);
    assert.ok(pending1);
    assert.match(pending1.pairing, /^\d{6}$/);

    // 4. POST /oauth/authorize rejects invalid pairing code
    const wrongPairing = pending1.pairing === '000000' ? '999999' : '000000';
    const badPost = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/authorize',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: h.baseUrl
      },
      body: formEncode({
        authorization_id: authId1,
        decision: 'approve',
        pairing: wrongPairing
      })
    });
    assert.equal(badPost.status, 400);
    assert.match(badPost.text, /Incorrect pairing code/);

    // 5. Approve WITHOUT grant_staff -> omits staff even when requested
    const approveNoStaff = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/authorize',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: h.baseUrl
      },
      body: formEncode({
        authorization_id: authId1,
        decision: 'approve',
        pairing: pending1.pairing
      })
    });
    assert.equal(approveNoStaff.status, 200);
    const cbUrl1 = new URL(extractContinueRedirect(approveNoStaff.text));
    assert.equal(cbUrl1.searchParams.get('state'), 'st-1');
    const code1 = cbUrl1.searchParams.get('code');
    assert.ok(code1);

    // 6. POST /oauth/token: wrong PKCE code_verifier rejected
    const badPkce = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        grant_type: 'authorization_code',
        code: code1,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: 'wrong_verifier_abcdefghijklmnopqrstuvwxyz_0123456789_XYZ'
      })
    });
    assert.equal(badPkce.status, 400);
    assert.equal(badPkce.json.error, 'invalid_grant');

    // Note: authorization code is single-use (consumed on attempt), so run a fresh consent for valid exchange
    const authGet2 = await httpReq(h.port, { path: `/oauth/authorize?${authQs1.toString()}` });
    const authId2 = extractHiddenInput(authGet2.text, 'authorization_id');
    const pending2 = h.oauthService.pendingConsents().find((c) => c.id === authId2);
    const approveNoStaff2 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/authorize',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        authorization_id: authId2,
        decision: 'approve',
        pairing: pending2.pairing
      })
    });
    const code2 = new URL(extractContinueRedirect(approveNoStaff2.text)).searchParams.get('code');

    const tok1 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        grant_type: 'authorization_code',
        code: code2,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier1
      })
    });
    assert.equal(tok1.status, 200);
    assert.equal(tok1.json.scope, 'read generate');
    assert.equal(tok1.json.scope.includes('staff'), false);

    // Verify ES256 JWT against /oauth/jwks public key
    const parsedJwt = splitJwt(tok1.json.access_token);
    assert.ok(parsedJwt);
    assert.equal(parsedJwt.header.alg, 'ES256');
    assert.equal(parsedJwt.header.kid, pubJwk.kid);
    assert.equal(verifyWithJwk(parsedJwt.body, parsedJwt.signature, pubJwk), true);

    // Access JWT accepted by /v1/status
    const statusWithJwt = await httpReq(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: `Bearer ${tok1.json.access_token}` }
    });
    assert.equal(statusWithJwt.status, 200);
    assert.equal(statusWithJwt.json.key.scope, 'generate');

    // 7. Refresh token rejects scope widening (read generate -> staff)
    const widenRes = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        grant_type: 'refresh_token',
        refresh_token: tok1.json.refresh_token,
        client_id: clientId,
        scope: 'read generate staff'
      })
    });
    assert.equal(widenRes.status, 400);
    assert.equal(widenRes.json.error, 'invalid_scope');

    // 8. Refresh token rotation produces new refresh token
    const tok2 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        grant_type: 'refresh_token',
        refresh_token: tok1.json.refresh_token,
        client_id: clientId
      })
    });
    assert.equal(tok2.status, 200);
    assert.notEqual(tok2.json.refresh_token, tok1.json.refresh_token);

    // Reusing the already-rotated refresh token revokes the entire token family
    const replayRes = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        grant_type: 'refresh_token',
        refresh_token: tok1.json.refresh_token,
        client_id: clientId
      })
    });
    assert.equal(replayRes.status, 400);
    assert.equal(replayRes.json.error, 'invalid_grant');

    // Rotated successor refresh token and its access JWT are now revoked too
    const afterReplayRefresh = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        grant_type: 'refresh_token',
        refresh_token: tok2.json.refresh_token,
        client_id: clientId
      })
    });
    assert.equal(afterReplayRefresh.status, 400);
    const afterReplayApi = await httpReq(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: `Bearer ${tok2.json.access_token}` }
    });
    assert.equal(afterReplayApi.status, 401);

    // 9. Approving WITH grant_staff=1 grants staff scope; revoking client invalidates access & refresh
    const authGet3 = await httpReq(h.port, { path: `/oauth/authorize?${authQs1.toString()}` });
    const authId3 = extractHiddenInput(authGet3.text, 'authorization_id');
    const pending3 = h.oauthService.pendingConsents().find((c) => c.id === authId3);
    const approveWithStaff = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/authorize',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        authorization_id: authId3,
        decision: 'approve',
        pairing: pending3.pairing,
        grant_staff: '1'
      })
    });
    const code3 = new URL(extractContinueRedirect(approveWithStaff.text)).searchParams.get('code');
    const tokStaff = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        grant_type: 'authorization_code',
        code: code3,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier1
      })
    });
    assert.equal(tokStaff.status, 200);
    assert.equal(tokStaff.json.scope, 'read generate staff');

    const statusStaff = await httpReq(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: `Bearer ${tokStaff.json.access_token}` }
    });
    assert.equal(statusStaff.status, 200);
    assert.equal(statusStaff.json.key.scope, 'staff');

    // Revoking client invalidates both access JWT and refresh token
    assert.equal(h.oauthService.revokeClient(clientId), true);
    const revokedAccess = await httpReq(h.port, {
      method: 'GET',
      path: '/v1/status',
      headers: { Authorization: `Bearer ${tokStaff.json.access_token}` }
    });
    assert.equal(revokedAccess.status, 401);

    const revokedRefresh = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formEncode({
        grant_type: 'refresh_token',
        refresh_token: tokStaff.json.refresh_token,
        client_id: clientId
      })
    });
    assert.equal(revokedRefresh.status, 400);
    assert.equal(revokedRefresh.json.error, 'invalid_grant');
  } finally {
    await h.close();
  }
});

function createFakeChild(pid = 42424) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {
    if (child.exitCode === null) {
      child.exitCode = 0;
      child.stdout.end();
      child.stderr.end();
      queueMicrotask(() => child.emit('exit', 0, null));
    }
    return true;
  };
  return child;
}

async function waitForState(mgr, targetState, timeoutMs = 3_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const st = mgr.getStatus();
    if (st.state === targetState) return st;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for TunnelManager state=${targetState}; current=${mgr.getStatus().state}`);
}

test('TunnelManager rejects and deletes corrupted binary without spawning; spawns valid binary with TUNNEL_TOKEN in env only', async () => {
  const binDir = makeTempDir('rjmm-tunnel-');
  try {
    const validBytes = Buffer.from('fake-cloudflared-binary-payload-v1', 'utf8');
    const validSha = createHash('sha256').update(validBytes).digest('hex');
    const binary = {
      url: 'https://example.invalid/cloudflared.exe',
      sha256: validSha,
      bytes: validBytes.length,
      file: 'cloudflared-test.exe'
    };
    const exePath = path.join(binDir, binary.file);

    // 1. Corrupted binary is rejected and deleted WITHOUT spawning
    fs.writeFileSync(exePath, Buffer.from('corrupted-tampered-bytes', 'utf8'));
    let spawnCount = 0;
    const corruptMgr = new TunnelManager({
      binDir,
      binary,
      instanceId: 'inst-tunnel-1',
      spawn: () => {
        spawnCount += 1;
        return createFakeChild();
      },
      fetch: async () => new Response('{}', { status: 200 }),
      kill: () => undefined
    });

    await assert.rejects(() => corruptMgr.ensureBinary(), TunnelHashMismatchError);
    assert.equal(fs.existsSync(exePath), false, 'corrupted binary must be deleted');
    assert.equal(spawnCount, 0);

    // Also verify start() path with corrupted file reaches error without spawning
    fs.writeFileSync(exePath, Buffer.from('corrupted-again', 'utf8'));
    corruptMgr.start({ mode: 'quick', originPort: 47821 });
    const errStatus = await waitForState(corruptMgr, 'error');
    assert.match(errStatus.error, /SHA-256/i);
    assert.equal(fs.existsSync(exePath), false);
    assert.equal(spawnCount, 0);
    await corruptMgr.stop();

    // 2. Valid binary: named tunnel passes TUNNEL_TOKEN strictly in env, never argv
    fs.writeFileSync(exePath, validBytes);
    const secretToken = 'eyJ_super_secret_named_tunnel_token_987654';
    const spawnCalls = [];
    const killedPids = [];
    const fetchedHeaders = [];

    const namedMgr = new TunnelManager({
      binDir,
      binary,
      instanceId: 'inst-tunnel-1',
      selfCheckToken: 'self-probe-secret',
      probeIntervalMs: 10,
      healthIntervalMs: 60_000,
      onlineTimeoutMs: 3_000,
      spawn: (exe, args, opts) => {
        const child = createFakeChild(51515);
        spawnCalls.push({ exe, args, opts, child });
        return child;
      },
      kill: (pid) => {
        killedPids.push(pid);
      },
      fetch: async (url, init) => {
        fetchedHeaders.push({ url: String(url), headers: init?.headers ?? {} });
        if (String(url) === 'https://api.example.test/v1/health') {
          return new Response(JSON.stringify({ ok: true, instance_id: 'inst-tunnel-1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response('not found', { status: 404 });
      }
    });

    namedMgr.start({
      mode: 'named',
      originPort: 47821,
      hostname: 'api.example.test',
      token: secretToken
    });
    const onlineNamed = await waitForState(namedMgr, 'online');
    assert.equal(onlineNamed.url, 'https://api.example.test');
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].opts.env.TUNNEL_TOKEN, secretToken);
    assert.equal(spawnCalls[0].opts.env.GOMEMLIMIT, '32MiB');
    assert.equal(spawnCalls[0].opts.env.GOGC, '50');
    assert.equal(
      spawnCalls[0].args.some((a) => String(a).includes(secretToken)),
      false,
      'TUNNEL_TOKEN must never appear in argv'
    );
    assert.equal(
      fetchedHeaders.some((r) => r.headers[SELFCHECK_HEADER] === 'self-probe-secret'),
      true
    );

    await namedMgr.stop();
    assert.equal(namedMgr.getStatus().state, 'off');
    assert.ok(killedPids.includes(51515));

    // 3. Valid binary: quick tunnel parses trycloudflare.com URL from stderr and verifies online
    const quickCalls = [];
    const quickMgr = new TunnelManager({
      binDir,
      binary,
      instanceId: 'inst-tunnel-1',
      selfCheckToken: 'self-probe-secret',
      probeIntervalMs: 10,
      healthIntervalMs: 60_000,
      onlineTimeoutMs: 3_000,
      spawn: (exe, args, opts) => {
        const child = createFakeChild(61616);
        quickCalls.push({ exe, args, opts, child });
        setTimeout(() => {
          child.stderr.write('2026-12-27 INF |  https://quiet-river-99.trycloudflare.com  |\n');
        }, 10);
        return child;
      },
      kill: () => undefined,
      fetch: async (url) => {
        if (String(url) === 'https://quiet-river-99.trycloudflare.com/v1/health') {
          return new Response(JSON.stringify({ ok: true, instance_id: 'inst-tunnel-1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response('{}', { status: 404 });
      }
    });

    quickMgr.start({ mode: 'quick', originPort: 47821 });
    const onlineQuick = await waitForState(quickMgr, 'online');
    assert.equal(onlineQuick.url, 'https://quiet-river-99.trycloudflare.com');
    assert.deepEqual(quickMgr.publicHosts(), ['quiet-river-99.trycloudflare.com']);
    assert.equal(quickCalls[0].opts.env.TUNNEL_TOKEN, undefined);
    await quickMgr.stop();
    assert.equal(quickMgr.getStatus().state, 'off');
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('cli/rjmusmul.mjs supports --help, --json health, and --token status against live ApiServer', async () => {
  // 1. --help exits 0 with usage text
  const helpRes = await execFileAsync(process.execPath, [CLI_PATH, '--help']);
  assert.match(helpRes.stdout, /RJ Musmul CLI/);
  assert.match(helpRes.stdout, /health/);
  assert.match(helpRes.stdout, /status/);

  // 2. Live loopback ApiServer health and status
  const h = await createOAuthServerHarness();
  try {
    const token = h.issueKey('CLI Test Key', 'read');

    const healthRes = await execFileAsync(process.execPath, [
      CLI_PATH,
      '--url',
      h.baseUrl,
      '--json',
      'health'
    ]);
    const healthJson = JSON.parse(healthRes.stdout);
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.instance_id, 'inst-oauth-test');

    const statusRes = await execFileAsync(process.execPath, [
      CLI_PATH,
      '--url',
      h.baseUrl,
      '--token',
      token,
      '--json',
      'status'
    ]);
    const statusJson = JSON.parse(statusRes.stdout);
    assert.equal(statusJson.service, 'rj-musmul');
    assert.equal(statusJson.key.scope, 'read');
  } finally {
    await h.close();
  }
});
