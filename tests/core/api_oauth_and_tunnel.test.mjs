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
const { ApiController } = require('../../electron/dist/api/controller.js');
const {
  OAUTH_BODY_MAX,
  OAUTH_CLIENT_IDLE_S,
  OAUTH_CLIENT_MAX,
  OAuthHttp,
  OAuthService,
  OAuthStore,
  b64url,
  createEphemeralKeyPair,
  pkceChallenge,
  signAccessToken,
  splitJwt,
  verifyWithJwk
} = require('../../electron/dist/api/oauth.js');
const {
  TUNNEL_HOST_RE,
  TUNNEL_MSG,
  TunnelHashMismatchError,
  TunnelManager,
  downloadVerified
} = require('../../electron/dist/api/tunnel.js');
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

async function createOAuthServerHarness({ buckets = API_BUCKETS, now = () => Date.now() } = {}) {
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
    keys: createEphemeralKeyPair(),
    now
  });
  const oauthHttp = new OAuthHttp({ svc: oauthService });
  const limiter = new RateLimiter(buckets);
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
    take: (ctx, bucket) => limiter.consumeOrThrow(ctx.id, bucket, now())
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
    now,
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
    assert.match(authGet1.text, /RJ Musmul Connect/);
    assert.equal(authGet1.text.includes('RJ Musmul Settings'), false);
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

test('P3B-03: /oauth/register is IP rate-limited (429) and revoke() rejects forged/unsigned JWTs and raw jti strings', async () => {
  const fixedNow = 1_750_000_000_000;
  const h = await createOAuthServerHarness({
    buckets: {
      create: { capacity: 2, perMinute: 60 },
      read: { capacity: 2, perMinute: 60 },
      upload: { capacity: 2, perMinute: 60 }
    },
    now: () => fixedNow
  });
  try {
    // 1. /oauth/register hits 429 on 3rd POST from same IP (create bucket capacity=2)
    const regBody = {
      client_name: 'Rate Limit Client',
      redirect_uris: ['http://127.0.0.1:53200/cb'],
      scope: 'read'
    };
    const r1 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: regBody
    });
    const r2 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: regBody
    });
    const r3 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: regBody
    });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.equal(r3.status, 429);
    assert.equal(r3.json.code, 'rate_limited');
    assert.ok(Number(r3.headers['retry-after']) >= 1);

    // GET /oauth/jwks uses read bucket independently (2 ok, 3rd -> 429)
    const j1 = await httpReq(h.port, { path: '/oauth/jwks' });
    const j2 = await httpReq(h.port, { path: '/oauth/jwks' });
    const j3 = await httpReq(h.port, { path: '/oauth/jwks' });
    assert.equal(j1.status, 200);
    assert.equal(j2.status, 200);
    assert.equal(j3.status, 429);

    // 2. OAuthService.revoke() must NOT accept forged JWTs, bad-sig JWTs, alg:none JWTs, or raw jti strings
    const clientId = r1.json.client_id;
    const redirectUri = 'http://127.0.0.1:53200/cb';
    const verifier = 'revoke_verifier_abcdefghijklmnopqrstuvwxyz_0123456789_ABCD';
    const challenge = pkceChallenge(verifier, 'S256');
    const { consent } = h.oauthService.authorize(
      new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'read'
      })
    );
    const approved = h.oauthService.decideConsent(consent.id, 'approve', consent.pairing, false);
    const tokens = h.oauthService.exchangeCode(
      {
        code: approved.code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier
      },
      h.baseUrl
    );
    const parsed = splitJwt(tokens.access_token);
    assert.ok(parsed);
    const realJti = parsed.payload.jti;

    // 2a. Raw unverified jti string does NOT revoke the token
    h.oauthService.revoke(realJti);
    assert.ok(h.oauthService.verifyAccessToken(tokens.access_token, h.baseUrl, fixedNow));

    // 2b. Forged JWT signed by a different ES256 keypair with victim's jti does NOT revoke
    const attackerKeys = createEphemeralKeyPair();
    const forgedJwt = signAccessToken(attackerKeys, parsed.payload);
    h.oauthService.revoke(forgedJwt);
    assert.ok(h.oauthService.verifyAccessToken(tokens.access_token, h.baseUrl, fixedNow));

    // 2c. Tampered signature JWT does NOT revoke
    const parts = tokens.access_token.split('.');
    const badSigJwt = `${parts[0]}.${parts[1]}.${'A'.repeat(parts[2].length)}`;
    h.oauthService.revoke(badSigJwt);
    assert.ok(h.oauthService.verifyAccessToken(tokens.access_token, h.baseUrl, fixedNow));

    // 2d. alg:none JWT does NOT revoke
    const algNoneJwt = `${b64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${parts[1]}.sig`;
    h.oauthService.revoke(algNoneJwt);
    assert.ok(h.oauthService.verifyAccessToken(tokens.access_token, h.baseUrl, fixedNow));

    // 2e. Genuine ES256-signed access JWT DOES revoke the token (even after access exp)
    h.oauthService.revoke(tokens.access_token);
    assert.equal(h.oauthService.verifyAccessToken(tokens.access_token, h.baseUrl, fixedNow), null);
  } finally {
    await h.close();
  }
});

test('P3B-03: POST /oauth/authorize uses direct consent ID lookup so >5 pending consents cannot evict an active consent', async () => {
  const h = await createOAuthServerHarness();
  try {
    const redirectUri = 'http://127.0.0.1:53205/cb';
    const reg = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: {
        client_name: 'Sixth Consent Client',
        redirect_uris: [redirectUri],
        scope: 'read'
      }
    });
    assert.equal(reg.status, 201);
    const clientId = reg.json.client_id;
    const verifier = 'six_consent_verifier_abcdefghijklmnopqrstuvwxyz_0123456789';
    const challenge = pkceChallenge(verifier, 'S256');
    const authQs = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'read',
      state: 'st-oldest'
    });

    // Open 6 pending consents so the 1st falls outside pendingConsents()'s LIMIT 5
    const ids = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await httpReq(h.port, { path: `/oauth/authorize?${authQs.toString()}` });
      assert.equal(res.status, 200);
      ids.push(extractHiddenInput(res.text, 'authorization_id'));
    }
    const oldestId = ids[0];
    assert.equal(
      h.oauthService.pendingConsents().some((c) => c.id === oldestId),
      false,
      'oldest consent should be outside the UI LIMIT 5 list'
    );
    const oldest = h.oauthService.getPendingConsent(oldestId);
    assert.ok(oldest);
    assert.equal(oldest.clientName, 'Sixth Consent Client');

    // Wrong pairing code on the 1st consent must re-render the retry consent form, not "Authorization unavailable"
    const wrongPairing = oldest.pairing === '000000' ? '999999' : '000000';
    const retryRes = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/authorize',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: h.baseUrl
      },
      body: formEncode({
        authorization_id: oldestId,
        decision: 'approve',
        pairing: wrongPairing
      })
    });
    assert.equal(retryRes.status, 400);
    assert.match(retryRes.text, /Incorrect pairing code/);
    assert.equal(retryRes.text.includes('Authorization unavailable'), false);

    // Approving the 1st consent must preserve its real clientName and issue a valid redirect code
    const approveRes = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/authorize',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: h.baseUrl
      },
      body: formEncode({
        authorization_id: oldestId,
        decision: 'approve',
        pairing: oldest.pairing
      })
    });
    assert.equal(approveRes.status, 200);
    assert.match(approveRes.text, /Connected Sixth Consent Client/);
    const cbUrl = new URL(extractContinueRedirect(approveRes.text));
    assert.ok(cbUrl.searchParams.get('code'));
  } finally {
    await h.close();
  }
});

test('P3B-09: exchangeCode requires client_id and redirect_uri', async () => {
  const h = await createOAuthServerHarness();
  try {
    const redirectUri = 'http://127.0.0.1:53201/cb';
    const reg = h.oauthService.register({
      client_name: 'Strict Exchange Client',
      redirect_uris: [redirectUri],
      scope: 'read'
    });
    const verifier = 'strict_verifier_abcdefghijklmnopqrstuvwxyz_0123456789_ABCD';
    const challenge = pkceChallenge(verifier, 'S256');
    const { consent } = h.oauthService.authorize(
      new URLSearchParams({
        response_type: 'code',
        client_id: reg.client_id,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'read'
      })
    );
    const approved = h.oauthService.decideConsent(consent.id, 'approve', consent.pairing, false);

    // Missing client_id
    assert.throws(
      () =>
        h.oauthService.exchangeCode(
          { code: approved.code, redirect_uri: redirectUri, code_verifier: verifier },
          h.baseUrl
        ),
      (err) => err.code === 'invalid_request'
    );

    // Missing redirect_uri
    assert.throws(
      () =>
        h.oauthService.exchangeCode(
          { code: approved.code, client_id: reg.client_id, code_verifier: verifier },
          h.baseUrl
        ),
      (err) => err.code === 'invalid_request'
    );

    // Blank client_id / redirect_uri
    assert.throws(
      () =>
        h.oauthService.exchangeCode(
          { code: approved.code, client_id: '   ', redirect_uri: redirectUri, code_verifier: verifier },
          h.baseUrl
        ),
      (err) => err.code === 'invalid_request'
    );

    // Valid call with both client_id and redirect_uri succeeds
    const tok = h.oauthService.exchangeCode(
      {
        code: approved.code,
        client_id: reg.client_id,
        redirect_uri: redirectUri,
        code_verifier: verifier
      },
      h.baseUrl
    );
    assert.ok(tok.access_token);
  } finally {
    await h.close();
  }
});

test('P3B-09: Tunnel downloadVerified enforces max-bytes cap and failed() clears hostname on error', async () => {
  const binDir = makeTempDir('rjmm-tunnel-p3b09-');
  try {
    const dest1 = path.join(binDir, 'cap-header.bin');
    // 1. Content-Length exceeding maxBytes aborts and leaves no .part file
    let headerAborted = false;
    await assert.rejects(
      () =>
        downloadVerified({
          url: 'https://example.invalid/huge',
          dest: dest1,
          sha256: '0'.repeat(64),
          expectedBytes: 1024,
          timeoutMs: 5_000,
          fetchFn: async (_url, init) => {
            init?.signal?.addEventListener('abort', () => {
              headerAborted = true;
            });
            return new Response('tiny', {
              status: 200,
              headers: { 'content-length': String(200 * 1024 * 1024) }
            });
          },
          cancelled: () => false,
          onProgress: () => undefined
        }),
      /maximum allowed size/i
    );
    assert.equal(headerAborted, true);
    assert.equal(fs.existsSync(`${dest1}.part`), false);
    assert.equal(fs.existsSync(dest1), false);

    // 2. Streamed bytes exceeding maxBytes aborts, cancels stream, and deletes .part
    const dest2 = path.join(binDir, 'cap-stream.bin');
    let streamAborted = false;
    await assert.rejects(
      () =>
        downloadVerified({
          url: 'https://example.invalid/stream-huge',
          dest: dest2,
          sha256: '0'.repeat(64),
          expectedBytes: 1024,
          maxBytes: 4096,
          timeoutMs: 5_000,
          fetchFn: async (_url, init) => {
            init?.signal?.addEventListener('abort', () => {
              streamAborted = true;
            });
            let sent = 0;
            const stream = new ReadableStream({
              pull(controller) {
                sent += 1;
                if (sent > 10) {
                  controller.close();
                  return;
                }
                controller.enqueue(new Uint8Array(1024));
              }
            });
            return new Response(stream, { status: 200 });
          },
          cancelled: () => false,
          onProgress: () => undefined
        }),
      /maximum allowed size/i
    );
    assert.equal(streamAborted, true);
    assert.equal(fs.existsSync(`${dest2}.part`), false);
    assert.equal(fs.existsSync(dest2), false);

    // 3. TunnelManager.failed() transitioning to 'error' clears stale hostname from publicHosts()
    const validBytes = Buffer.from('fake-cloudflared-p3b09', 'utf8');
    const validSha = createHash('sha256').update(validBytes).digest('hex');
    const binary = {
      url: 'https://example.invalid/cloudflared.exe',
      sha256: validSha,
      bytes: validBytes.length,
      file: 'cloudflared-p3b09.exe'
    };
    fs.writeFileSync(path.join(binDir, binary.file), validBytes);

    const mgr = new TunnelManager({
      binDir,
      binary,
      instanceId: 'inst-err-clear',
      delaysS: [],
      probeIntervalMs: 10,
      onlineTimeoutMs: 500,
      spawn: () => {
        const child = createFakeChild(71717);
        setTimeout(() => {
          child.emit('exit', 1, null);
        }, 15);
        return child;
      },
      kill: () => undefined,
      fetch: async () => new Response('{}', { status: 503 })
    });

    mgr.start({
      mode: 'named',
      originPort: 47821,
      hostname: 'stale.example.test',
      token: 'tok-abc'
    });
    const st = await waitForState(mgr, 'error');
    assert.equal(st.state, 'error');
    assert.deepEqual(mgr.publicHosts(), [], 'stale hostname must be cleared on error state');
    await mgr.stop();
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('P3B-09: CLI --wait 120 chunks every HTTP ?wait= request to <= 50s in generate, chat, and job commands', async () => {
  const { runCli } = await import('../../cli/rjmusmul.mjs');

  const runWithMock = async (argv, responses) => {
    let clockMs = 1_000_000;
    const calls = [];
    let idx = 0;
    let outText = '';
    let errText = '';
    const code = await runCli(argv, {
      stdout: { write: (s) => { outText += s; } },
      stderr: { write: (s) => { errText += s; } },
      env: {},
      now: () => clockMs,
      fetch: async (url, init) => {
        const u = new URL(url);
        const waitParam = u.searchParams.get('wait');
        const waitNum = waitParam === null ? null : Number(waitParam);
        calls.push({ method: init?.method ?? 'GET', path: u.pathname, wait: waitNum });
        if (waitNum !== null) {
          assert.ok(waitNum <= 50, `HTTP ?wait=${waitNum} exceeded 50s cap on ${u.pathname}`);
          clockMs += waitNum * 1000;
        }
        const payload = responses[Math.min(idx, responses.length - 1)];
        idx += 1;
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });
    return { code, calls, outText, errText };
  };

  // 1. generate --wait 120 -> 50, 50, 20
  const gen = await runWithMock(
    ['--url', 'http://127.0.0.1:47821', '--token', 'k', '--json', 'generate', '--kind', 'image', '--prompt', 'sunset', '--wait', '120'],
    [
      { jobs: [{ id: 'job_1', status: 'running', kind: 'image' }] },
      { id: 'job_1', status: 'running', kind: 'image' },
      { id: 'job_1', status: 'succeeded', kind: 'image' }
    ]
  );
  assert.equal(gen.code, 0, gen.errText);
  assert.deepEqual(
    gen.calls.map((c) => [c.method, c.path, c.wait]),
    [
      ['POST', '/v1/jobs', 50],
      ['GET', '/v1/jobs/job_1', 50],
      ['GET', '/v1/jobs/job_1', 20]
    ]
  );
  assert.equal(JSON.parse(gen.outText).jobs[0].status, 'succeeded');

  // 2. chat --wait 120 -> 50, 50, 20
  const chat = await runWithMock(
    ['--url', 'http://127.0.0.1:47821', '--token', 'k', '--json', 'chat', '--prompt', 'hello', '--wait', '120'],
    [
      { jobs: [{ id: 'chat_1', status: 'queued', kind: 'chat' }] },
      { id: 'chat_1', status: 'running', kind: 'chat' },
      { id: 'chat_1', status: 'succeeded', kind: 'chat', result: { text: 'world' } }
    ]
  );
  assert.equal(chat.code, 0, chat.errText);
  assert.deepEqual(
    chat.calls.map((c) => [c.method, c.path, c.wait]),
    [
      ['POST', '/v1/jobs', 50],
      ['GET', '/v1/jobs/chat_1', 50],
      ['GET', '/v1/jobs/chat_1', 20]
    ]
  );

  // 3. job --wait 120 -> 50, 50, 20
  const job = await runWithMock(
    ['--url', 'http://127.0.0.1:47821', '--token', 'k', '--json', 'job', 'job_2', '--wait', '120'],
    [
      { id: 'job_2', status: 'running', kind: 'video' },
      { id: 'job_2', status: 'running', kind: 'video' },
      { id: 'job_2', status: 'succeeded', kind: 'video' }
    ]
  );
  assert.equal(job.code, 0, job.errText);
  assert.deepEqual(
    job.calls.map((c) => [c.method, c.path, c.wait]),
    [
      ['GET', '/v1/jobs/job_2', 50],
      ['GET', '/v1/jobs/job_2', 50],
      ['GET', '/v1/jobs/job_2', 20]
    ]
  );
  assert.equal(JSON.parse(job.outText).status, 'succeeded');
});

test('C36-08: OAuth client-cap error message directs users to Connect instead of Settings', async () => {
  const fixedNow = 1_750_000_000_000;
  const h = await createOAuthServerHarness({ now: () => fixedNow });
  try {
    for (let i = 0; i < OAUTH_CLIENT_MAX; i += 1) {
      h.oauthService.register({
        client_name: `Cap Client ${i}`,
        redirect_uris: [`http://127.0.0.1:${53300 + i}/cb`],
        scope: 'read'
      });
    }
    assert.throws(
      () =>
        h.oauthService.register({
          client_name: 'Cap Client Overflow',
          redirect_uris: ['http://127.0.0.1:53999/cb'],
          scope: 'read'
        }),
      (err) =>
        err.code === 'invalid_client_metadata' &&
        /Revoke an unused client in Connect\./.test(err.message) &&
        !err.message.includes('Settings')
    );
  } finally {
    await h.close();
  }
});

test('M-17: TunnelManager probe enforces redirect: error on health fetch', async () => {
  const binDir = makeTempDir('rjmm-tunnel-m17-');
  try {
    const validBytes = Buffer.from('fake-cloudflared-m17', 'utf8');
    const validSha = createHash('sha256').update(validBytes).digest('hex');
    const binary = {
      url: 'https://example.invalid/cloudflared.exe',
      sha256: validSha,
      bytes: validBytes.length,
      file: 'cloudflared-m17.exe'
    };
    fs.writeFileSync(path.join(binDir, binary.file), validBytes);

    const probeFetchInits = [];
    const mgr = new TunnelManager({
      binDir,
      binary,
      instanceId: 'inst-m17-1',
      selfCheckToken: 'self-probe-m17',
      probeIntervalMs: 10,
      healthIntervalMs: 60_000,
      onlineTimeoutMs: 3_000,
      spawn: () => createFakeChild(62626),
      fetch: async (url, init) => {
        probeFetchInits.push({ url: String(url), redirect: init?.redirect ?? null });
        return new Response(JSON.stringify({ ok: true, instance_id: 'inst-m17-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      },
      kill: () => undefined
    });

    await mgr.start({
      mode: 'named',
      localPort: 47821,
      token: 'fake-named-token-1234',
      hostname: 'api.example.test'
    });
    await waitForState(mgr, 'online');
    await mgr.stop();

    assert.ok(probeFetchInits.length >= 1);
    assert.equal(probeFetchInits[0].url, 'https://api.example.test/v1/health');
    assert.equal(probeFetchInits[0].redirect, 'error');
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('M-59: GET /oauth/authorize charges the tighter create bucket rather than read', async () => {
  const fixedNow = 1_750_000_000_000;
  const h = await createOAuthServerHarness({
    buckets: {
      create: { capacity: 2, perMinute: 60 },
      read: { capacity: 20, perMinute: 240 },
      upload: { capacity: 5, perMinute: 60 },
      authfail: { capacity: 10, perMinute: 20 },
      authfailGlobal: { capacity: 40, perMinute: 120 }
    },
    now: () => fixedNow
  });
  try {
    // Register client directly via service (does not touch HTTP IP bucket)
    const reg = h.oauthService.register({
      client_name: 'Consent Rate Test',
      redirect_uris: ['http://127.0.0.1:53400/cb'],
      scope: 'read'
    });
    const challenge = createHash('sha256')
      .update('verifier_m59_0123456789abcdefghijklmnopqrstuvwxyz')
      .digest('base64url');
    const authPath =
      `/oauth/authorize?client_id=${encodeURIComponent(reg.client_id)}` +
      `&response_type=code&redirect_uri=${encodeURIComponent('http://127.0.0.1:53400/cb')}` +
      `&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=read`;

    // create capacity=2 -> 2 GET /oauth/authorize calls succeed, 3rd hits 429
    const a1 = await httpReq(h.port, { method: 'GET', path: authPath });
    const a2 = await httpReq(h.port, { method: 'GET', path: authPath });
    const a3 = await httpReq(h.port, { method: 'GET', path: authPath });
    assert.equal(a1.status, 200);
    assert.equal(a2.status, 200);
    assert.equal(a3.status, 429);
    assert.equal(a3.json.code, 'rate_limited');

    // read bucket is still untouched -> GET /oauth/jwks succeeds
    const jwks = await httpReq(h.port, { method: 'GET', path: '/oauth/jwks' });
    assert.equal(jwks.status, 200);
  } finally {
    await h.close();
  }
});

test('M-81: /oauth/register has tighter oauthRegister limit, listClients surfaces pending clients, and prune expires unused registrations', async () => {
  let clock = 1_750_000_000_000;
  const h = await createOAuthServerHarness({
    buckets: {
      ...API_BUCKETS,
      oauthRegister: { capacity: 2, perMinute: 2 },
      oauthRegisterGlobal: { capacity: 10, perMinute: 10 }
    },
    now: () => clock
  });
  try {
    const regBody = (i) => ({
      client_name: `Pending Client ${i}`,
      redirect_uris: [`http://127.0.0.1:${53500 + i}/cb`],
      scope: 'read generate'
    });
    const r1 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: regBody(1)
    });
    const r2 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: regBody(2)
    });
    const r3 = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: regBody(3)
    });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.equal(r3.status, 429);

    // Pending clients (0 active tokens) are surfaced by listClients()
    const listed = h.oauthService.listClients(clock);
    const pending1 = listed.find((c) => c.id === r1.json.client_id);
    assert.ok(pending1);
    assert.equal(pending1.activeTokens, 0);
    assert.equal(pending1.pending, true);
    assert.deepEqual(pending1.scope, ['read', 'generate']);

    // Keep client 2 active with a live token so prune must spare it
    const verifier = 'm81_verifier_abcdefghijklmnopqrstuvwxyz_0123456789_ABCD';
    const { consent } = h.oauthService.authorize(
      new URLSearchParams({
        response_type: 'code',
        client_id: r2.json.client_id,
        redirect_uri: 'http://127.0.0.1:53502/cb',
        code_challenge: pkceChallenge(verifier, 'S256'),
        code_challenge_method: 'S256',
        scope: 'read'
      })
    );
    const approved = h.oauthService.decideConsent(consent.id, 'approve', consent.pairing, false);
    h.oauthService.exchangeCode(
      {
        code: approved.code,
        client_id: r2.json.client_id,
        redirect_uri: 'http://127.0.0.1:53502/cb',
        code_verifier: verifier
      },
      h.baseUrl
    );

    // Advance clock past OAUTH_CLIENT_IDLE_S and prune
    clock += (OAUTH_CLIENT_IDLE_S + 30) * 1000;
    const removed = h.oauthService.prune(clock);
    assert.ok(removed >= 1);

    const after = h.oauthService.listClients(clock);
    assert.equal(after.some((c) => c.id === r1.json.client_id), false);
    const kept2 = after.find((c) => c.id === r2.json.client_id);
    assert.ok(kept2);
    assert.equal(kept2.activeTokens, 1);
    assert.equal(kept2.pending, false);
  } finally {
    await h.close();
  }
});

test('M-83: OAuth enforces registered client scope and grant_types subset during authorize and token flows', async () => {
  const fixedNow = 1_750_000_000_000;
  const h = await createOAuthServerHarness({ now: () => fixedNow });
  try {
    const verifier = 'm83_verifier_abcdefghijklmnopqrstuvwxyz_0123456789_ABCD';
    const challenge = pkceChallenge(verifier, 'S256');
    const redirectUri = 'http://127.0.0.1:53600/cb';

    // Unknown scope rejected at registration
    assert.throws(
      () =>
        h.oauthService.register({
          client_name: 'Bad Scope Client',
          redirect_uris: [redirectUri],
          scope: 'read admin'
        }),
      (err) => err.code === 'invalid_client_metadata'
    );

    // Client registered with read only cannot request generate/staff at authorize
    const readClient = h.oauthService.register({
      client_name: 'Read Only Client',
      redirect_uris: [redirectUri],
      scope: 'read',
      grant_types: ['authorization_code']
    });
    assert.throws(
      () =>
        h.oauthService.authorize(
          new URLSearchParams({
            response_type: 'code',
            client_id: readClient.client_id,
            redirect_uri: redirectUri,
            code_challenge: challenge,
            code_challenge_method: 'S256',
            scope: 'read generate'
          })
        ),
      (err) => err.code === 'invalid_scope'
    );

    // Valid authorize + exchange succeeds; refresh fails because refresh_token grant was not registered
    const { consent } = h.oauthService.authorize(
      new URLSearchParams({
        response_type: 'code',
        client_id: readClient.client_id,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'read'
      })
    );
    const approved = h.oauthService.decideConsent(consent.id, 'approve', consent.pairing, false);
    const tok = h.oauthService.exchangeCode(
      {
        code: approved.code,
        client_id: readClient.client_id,
        redirect_uri: redirectUri,
        code_verifier: verifier
      },
      h.baseUrl
    );
    assert.throws(
      () => h.oauthService.refreshToken({ refresh_token: tok.refresh_token }, h.baseUrl),
      (err) => err.code === 'unauthorized_client'
    );

    // Client registered without authorization_code cannot call authorize
    const refreshOnly = h.oauthService.register({
      client_name: 'Refresh Only Client',
      redirect_uris: [redirectUri],
      scope: 'read',
      grant_types: ['refresh_token']
    });
    assert.throws(
      () =>
        h.oauthService.authorize(
          new URLSearchParams({
            response_type: 'code',
            client_id: refreshOnly.client_id,
            redirect_uri: redirectUri,
            code_challenge: challenge,
            code_challenge_method: 'S256',
            scope: 'read'
          })
        ),
      (err) => err.code === 'unauthorized_client'
    );
  } finally {
    await h.close();
  }
});

test('M-85: oversized OAuth request bodies return 413 instead of 500 server_error', async () => {
  const h = await createOAuthServerHarness();
  try {
    const oversizedJson = JSON.stringify({
      client_name: 'Big',
      redirect_uris: ['http://127.0.0.1:53610/cb'],
      extra: 'a'.repeat(OAUTH_BODY_MAX + 1024)
    });
    const regRes = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/register',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedJson
    });
    assert.equal(regRes.status, 413);
    assert.equal(regRes.json.error, 'invalid_request');

    const oversizedForm = `grant_type=refresh_token&refresh_token=${'b'.repeat(OAUTH_BODY_MAX + 1024)}`;
    const tokRes = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: oversizedForm
    });
    assert.equal(tokRes.status, 413);
    assert.equal(tokRes.json.error, 'invalid_request');

    const authRes = await httpReq(h.port, {
      method: 'POST',
      path: '/oauth/authorize',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: h.baseUrl },
      body: oversizedForm
    });
    assert.equal(authRes.status, 413);
    assert.match(authRes.text, /Request too large/);
  } finally {
    await h.close();
  }
});

test('M-92: downloadVerified uses manual HTTPS-only redirects and blocks HTTP downgrades and redirect loops', async () => {
  const binDir = makeTempDir('rjmm-tunnel-m92-');
  try {
    const payload = Buffer.from('verified-after-https-redirect', 'utf8');
    const sha = createHash('sha256').update(payload).digest('hex');

    // 1. Initial non-HTTPS URL refused without fetching
    let called = false;
    await assert.rejects(
      () =>
        downloadVerified({
          url: 'http://example.invalid/bin',
          dest: path.join(binDir, 'non-https.bin'),
          sha256: sha,
          expectedBytes: payload.length,
          timeoutMs: 5_000,
          fetchFn: async () => {
            called = true;
            return new Response(payload, { status: 200 });
          },
          cancelled: () => false,
          onProgress: () => undefined
        }),
      /non-HTTPS/i
    );
    assert.equal(called, false);

    // 2. HTTPS 302 -> HTTPS 200 succeeds with redirect: 'manual'
    const calls = [];
    const destOk = path.join(binDir, 'ok.bin');
    const got = await downloadVerified({
      url: 'https://github.example.test/release/bin',
      dest: destOk,
      sha256: sha,
      expectedBytes: payload.length,
      timeoutMs: 5_000,
      fetchFn: async (url, init) => {
        calls.push({ url: String(url), redirect: init?.redirect });
        if (calls.length === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://cdn.example.test/bin' }
          });
        }
        return new Response(payload, { status: 200 });
      },
      cancelled: () => false,
      onProgress: () => undefined
    });
    assert.equal(got, payload.length);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].redirect, 'manual');
    assert.equal(calls[1].redirect, 'manual');
    assert.deepEqual(fs.readFileSync(destOk), payload);

    // 3. HTTPS 302 -> HTTP downgrade rejected
    await assert.rejects(
      () =>
        downloadVerified({
          url: 'https://github.example.test/release/bin',
          dest: path.join(binDir, 'downgrade.bin'),
          sha256: sha,
          expectedBytes: payload.length,
          timeoutMs: 5_000,
          fetchFn: async () =>
            new Response(null, {
              status: 302,
              headers: { location: 'http://cdn.example.test/bin' }
            }),
          cancelled: () => false,
          onProgress: () => undefined
        }),
      /non-HTTPS/i
    );

    // 4. Redirect loop (> 5 hops) rejected
    let hops = 0;
    await assert.rejects(
      () =>
        downloadVerified({
          url: 'https://github.example.test/loop',
          dest: path.join(binDir, 'loop.bin'),
          sha256: sha,
          expectedBytes: payload.length,
          timeoutMs: 5_000,
          fetchFn: async () => {
            hops += 1;
            return new Response(null, {
              status: 302,
              headers: { location: `https://github.example.test/loop-${hops}` }
            });
          },
          cancelled: () => false,
          onProgress: () => undefined
        }),
      /Too many redirects/i
    );
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('M-93: TunnelManager and ApiController validate tunnel hostnames with TUNNEL_HOST_RE', async () => {
  const dir = makeTempDir('rjmm-tunnel-m93-');
  const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
  try {
    assert.equal(TUNNEL_HOST_RE.test('api.example.com'), true);
    assert.equal(TUNNEL_HOST_RE.test('bad host!'), false);
    assert.equal(TUNNEL_HOST_RE.test('https://api.example.com'), false);

    const validBytes = Buffer.from('fake-cloudflared-m93', 'utf8');
    const binary = {
      url: 'https://example.invalid/cloudflared.exe',
      sha256: createHash('sha256').update(validBytes).digest('hex'),
      bytes: validBytes.length,
      file: 'cloudflared-m93.exe'
    };
    fs.writeFileSync(path.join(dir, binary.file), validBytes);

    let spawnCount = 0;
    const mgr = new TunnelManager({
      binDir: dir,
      binary,
      instanceId: 'inst-m93',
      spawn: () => {
        spawnCount += 1;
        return createFakeChild(63636);
      },
      kill: () => undefined
    });

    mgr.start({
      mode: 'named',
      originPort: 47821,
      hostname: 'bad host!/evil',
      token: 'fake-token-1234567890'
    });
    const st = await waitForState(mgr, 'error');
    assert.equal(st.error, TUNNEL_MSG.badHostname);
    assert.deepEqual(mgr.publicHosts(), []);
    assert.equal(spawnCount, 0);
    await mgr.stop();

    // Tampered api_tunnel_hostname in SQLite settings is sanitized to '' by readConfig()
    dbRes.db
      .prepare("INSERT INTO settings(key, value) VALUES('api_tunnel_hostname', 'bad host!/evil')")
      .run();
    const ctrl = new ApiController({
      db: dbRes.db,
      studio: { store: {}, stop: () => undefined },
      vault: {
        get: () => null,
        set: () => undefined,
        delete: () => undefined
      },
      accounts: () => [],
      version: '0.1.0',
      toolsDir: dir
    });
    assert.equal(ctrl.getStatus().tunnelHostname, '');
    await ctrl.stop();
  } finally {
    dbRes.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
