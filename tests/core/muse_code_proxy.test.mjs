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
const { AsyncVault } = require('../../electron/dist/storage/vault.js');
const { UsageTracker } = require('../../electron/dist/addons/usageTracker.js');
const {
  MUSE_CODE_PRESETS,
  applyProviderAt,
  backupFilePathFor,
  maskAuthValue,
  normalizeBaseUrl,
  readStatusAt,
  restoreBackupAt,
  testProvider,
  validateHttpBaseUrl
} = require('../../electron/dist/addons/museCodeConfig.js');
const {
  MAX_PROXY_ERROR_BODY_BYTES,
  MUSE_CODE_VAULT_KEYS,
  MuseCodeController,
  MuseCodeProxyServer,
  isAllowedLoopbackHost,
  resolveUpstreamUrl
} = require('../../electron/dist/addons/museCodeProxy.js');
const {
  runBoundedStep,
  runBoundedTeardown
} = require('../../electron/dist/lifecycle/teardown.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePlainAsyncVault(dir) {
  const vault = new AsyncVault(
    path.join(dir, 'vault.json'),
    {
      available: async () => false,
      encrypt: async (v) => Buffer.from(v, 'utf8'),
      decrypt: async (b) => ({ result: b.toString('utf8') })
    },
    'test-plain'
  );
  return vault;
}

function openTestDb(dir) {
  const { db } = openDatabase(sqlite, path.join(dir, 'state.sqlite'), path.join(dir, 'backups'));
  return db;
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
    if (
      payload &&
      reqHeaders['Content-Length'] === undefined &&
      reqHeaders['content-length'] === undefined
    ) {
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
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          const text = raw.toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            raw,
            text,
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

function startMockServer(handler) {
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const bodyBuf = Buffer.concat(chunks);
        const bodyText = bodyBuf.toString('utf8');
        let bodyJson = null;
        try {
          bodyJson = bodyText ? JSON.parse(bodyText) : null;
        } catch {
          bodyJson = null;
        }
        handler(req, res, { bodyBuf, bodyText, bodyJson });
      });
    });
    server.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        close: () =>
          new Promise((resClose) => {
            for (const s of sockets) {
              try {
                s.destroy();
              } catch {
                // ignore
              }
            }
            server.close(() => resClose());
          })
      });
    });
  });
}

// ------------------------------------------------------------------ 1. museCodeConfig

test('museCodeConfig: presets, atomic apply, one-time backup, proxy auth, status, restore, testProvider', async () => {
  const presetKinds = MUSE_CODE_PRESETS.map((p) => p.preset);
  assert.deepEqual(presetKinds, [
    'magpie',
    'openrouter',
    'gemini',
    'openai',
    'claude',
    'deepseek',
    'custom'
  ]);
  assert.equal(normalizeBaseUrl(' https://openrouter.ai/api/v1/// '), 'https://openrouter.ai/api/v1');
  assert.equal(validateHttpBaseUrl('http://127.0.0.1:3425/v1/'), 'http://127.0.0.1:3425/v1');
  assert.throws(() => validateHttpBaseUrl('ftp://example.com/v1'));
  assert.equal(maskAuthValue('Bearer sk-or-secret-123456'), 'Bearer ****3456');
  assert.equal(maskAuthValue('Bearer sk-123'), 'Bearer ****');
  assert.equal(maskAuthValue('none'), 'none');

  const dir = makeTempDir('rjmm-mc-cfg-');
  try {
    const settingsPath = path.join(dir, 'settings.json');
    const origContent = JSON.stringify({
      schema_version: 1,
      mcp_servers: { demo: { url: 'http://127.0.0.1:9000' } },
      theme: 'dark'
    });
    fs.writeFileSync(settingsPath, origContent, 'utf8');

    const providerSecret = {
      id: 'p1',
      name: 'OpenRouter',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1/',
      model: 'google/gemini-2.5-pro',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****3456',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: 'sk-or-super-secret-upstream-123456'
    };

    // Apply via proxy with local bearer token: upstream key MUST NOT leak to disk.
    applyProviderAt(settingsPath, providerSecret, {
      baseUrl: 'http://127.0.0.1:18421/v1/',
      localBearerToken: 'local-proxy-token-abcd9876'
    });

    const backupPath = backupFilePathFor(settingsPath);
    assert.ok(backupPath.endsWith('settings.json.rjmusmul.bak'));
    assert.equal(fs.readFileSync(backupPath, 'utf8'), origContent);

    const rawAfterProxy = fs.readFileSync(settingsPath, 'utf8');
    assert.ok(!rawAfterProxy.includes('sk-or-super-secret-upstream-123456'));
    const writtenProxy = JSON.parse(rawAfterProxy);
    assert.equal(writtenProxy.schema_version, 1);
    assert.equal(writtenProxy.theme, 'dark');
    assert.equal(writtenProxy.mcp_servers.demo.url, 'http://127.0.0.1:9000');
    assert.equal(writtenProxy.endpoint_transport.base_url, 'http://127.0.0.1:18421/v1');
    assert.equal(writtenProxy.endpoint_transport.auth, 'Bearer local-proxy-token-abcd9876');
    assert.equal(writtenProxy.model, 'google/gemini-2.5-pro');

    const proxyStatus = {
      enabled: true,
      running: true,
      port: 18421,
      baseUrl: 'http://127.0.0.1:18421/v1',
      requireLocalAuth: true,
      hasLocalToken: true,
      activeProviderId: 'p1',
      activeProviderName: 'OpenRouter',
      activeModel: 'google/gemini-2.5-pro',
      requestsHandled: 0,
      lastError: null
    };
    const stProxy = readStatusAt(settingsPath, [providerSecret], 'p1', proxyStatus);
    assert.equal(stProxy.usingProxy, true);
    assert.equal(stProxy.activeProviderId, 'p1');
    assert.equal(stProxy.currentAuth, 'Bearer ****9876');
    assert.equal(stProxy.hasBackup, true);

    // Apply direct mode: backup file MUST remain the original untouched file.
    applyProviderAt(settingsPath, providerSecret, null);
    assert.equal(fs.readFileSync(backupPath, 'utf8'), origContent);
    const stDirect = readStatusAt(settingsPath, [providerSecret], 'p1', proxyStatus);
    assert.equal(stDirect.usingProxy, false);
    assert.equal(stDirect.activeProviderId, 'p1');
    assert.equal(stDirect.currentBaseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(stDirect.currentAuth, 'Bearer ****3456');

    // Switch back to official Meta Muse.
    applyProviderAt(settingsPath, null, null);
    const stOfficial = readStatusAt(settingsPath, [providerSecret], null, proxyStatus);
    assert.equal(stOfficial.activeProviderId, 'official');
    assert.equal(stOfficial.currentBaseUrl, null);
    assert.equal(stOfficial.currentModel, null);
    const officialJson = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(officialJson.theme, 'dark');
    assert.equal(officialJson.endpoint_transport, undefined);

    // Restore backup.
    restoreBackupAt(settingsPath);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), origContent);

    // testProvider with mocked /models endpoint.
    let seenUrl = '';
    let seenAuth = '';
    const testOk = await testProvider('https://mock.local/v1/', 'sk-mock-1234', 'bearer', {
      fetchImpl: async (url, init) => {
        seenUrl = String(url);
        seenAuth = String(init.headers.Authorization || '');
        return new Response(
          JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-a' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    });
    assert.equal(seenUrl, 'https://mock.local/v1/models');
    assert.equal(seenAuth, 'Bearer sk-mock-1234');
    assert.equal(testOk.ok, true);
    assert.equal(testOk.statusCode, 200);
    assert.deepEqual(testOk.models, ['model-a', 'model-b']);

    const testBadUrl = await testProvider('javascript:alert(1)', '', 'none');
    assert.equal(testBadUrl.ok, false);
    assert.equal(testBadUrl.statusCode, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 2. MuseCodeProxyServer

test('MuseCodeProxyServer: security guards, local auth, 503, hot-switch, stream_options retry, SSE & non-SSE usage', async () => {
  const dir = makeTempDir('rjmm-mc-proxy-');
  const db = openTestDb(dir);
  const usage = new UsageTracker(db);
  const proxy = new MuseCodeProxyServer(usage);

  const upstream1Requests = [];
  const upstream1 = await startMockServer((req, res, { bodyJson }) => {
    upstream1Requests.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization || null,
      body: bodyJson
    });

    if (req.url === '/v1/chat/completions' && bodyJson?.stream === true) {
      if (bodyJson.stream_options) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { message: 'Unsupported parameter: stream_options is not supported by this provider' }
          })
        );
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.write(
        'data: {"id":"cmpl-1","model":"provider1-stream-model","choices":[{"delta":{"content":"Hello "}}]}\n\n'
      );
      res.write(
        'data: {"id":"cmpl-1","model":"provider1-stream-model","choices":[{"delta":{"content":"world from SSE!"}}]}\n\n'
      );
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'cmpl-2',
          model: 'provider1-chat-model',
          choices: [{ message: { role: 'assistant', content: 'Non-streaming ok' } }],
          usage: {
            prompt_tokens: 42,
            completion_tokens: 18,
            total_tokens: 60
          }
        })
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const upstream2Requests = [];
  const upstream2 = await startMockServer((req, res, { bodyJson }) => {
    upstream2Requests.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization || null,
      body: bodyJson
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'cmpl-3',
        model: 'provider2-hot-model',
        choices: [{ message: { role: 'assistant', content: 'Switched!' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      })
    );
  });

  try {
    assert.equal(proxy.status().running, false);
    const port = await proxy.start(0);
    assert.ok(port > 0);
    assert.equal(proxy.status().running, true);

    // Origin header -> 403 and ZERO CORS headers.
    const originRes = await rawRequest(port, {
      path: '/v1/health',
      headers: { Origin: 'https://evil.example' }
    });
    assert.equal(originRes.status, 403);
    assert.equal(originRes.headers['access-control-allow-origin'], undefined);
    assert.equal(originRes.headers['access-control-allow-headers'], undefined);

    // Non-loopback Host header -> 403.
    const badHostRes = await rawRequest(port, {
      path: '/v1/health',
      headers: { Host: 'evil.example:18421' }
    });
    assert.equal(badHostRes.status, 403);

    // Enable optional local bearer auth.
    const localToken = 'rjmm-local-secret-token-xyz987';
    proxy.setLocalBearerToken(localToken);

    // Health routes bypass local bearer auth.
    const health1 = await rawRequest(port, { path: '/health' });
    assert.equal(health1.status, 200);
    assert.deepEqual(health1.json, { ok: true, service: 'rj-musmul-muse-code-proxy' });
    const health2 = await rawRequest(port, { path: '/v1/health' });
    assert.equal(health2.status, 200);

    // Missing or wrong local token -> 401.
    const noAuth = await rawRequest(port, { method: 'POST', path: '/v1/chat/completions', body: {} });
    assert.equal(noAuth.status, 401);
    const wrongAuth = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { Authorization: 'Bearer wrong-token' },
      body: {}
    });
    assert.equal(wrongAuth.status, 401);

    // Valid local token with no active provider -> 503.
    const noProv = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { Authorization: `Bearer ${localToken}`, 'Content-Type': 'application/json' },
      body: { messages: [{ role: 'user', content: 'hi' }] }
    });
    assert.equal(noProv.status, 503);

    // Set active provider 1.
    const provider1 = {
      id: 'prov-1',
      name: 'Mock Provider One',
      preset: 'custom',
      baseUrl: upstream1.baseUrl,
      model: 'provider1-default',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****key1',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: 'upstream-secret-key1'
    };
    proxy.setActiveProvider(provider1);

    // 413 guard on oversized Content-Length (> 16 MiB).
    const tooLarge = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: {
        Authorization: `Bearer ${localToken}`,
        'Content-Type': 'application/json',
        'Content-Length': String(17 * 1024 * 1024)
      }
    });
    assert.equal(tooLarge.status, 413);

    // Non-streaming /v1/chat/completions -> forwards upstream key (NEVER local token) & records exact usage.
    const nonStreamRes = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { Authorization: `Bearer ${localToken}`, 'Content-Type': 'application/json' },
      body: { messages: [{ role: 'user', content: 'Hello non-stream' }] }
    });
    assert.equal(nonStreamRes.status, 200);
    assert.equal(nonStreamRes.json.choices[0].message.content, 'Non-streaming ok');
    assert.equal(upstream1Requests.length, 1);
    assert.equal(upstream1Requests[0].auth, 'Bearer upstream-secret-key1');
    assert.notEqual(upstream1Requests[0].auth, `Bearer ${localToken}`);
    assert.equal(upstream1Requests[0].body.model, 'provider1-default');

    // Streaming /v1/chat/completions -> injects stream_options, gets 400 mentioning stream_options,
    // automatically retries once without stream_options, streams SSE chunks, records estimated usage.
    const streamRes = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { Authorization: `Bearer ${localToken}`, 'Content-Type': 'application/json' },
      body: {
        model: 'provider1-stream-model',
        stream: true,
        messages: [{ role: 'user', content: 'Stream me a greeting please' }]
      }
    });
    assert.equal(streamRes.status, 200);
    assert.ok(String(streamRes.headers['content-type']).includes('text/event-stream'));
    assert.ok(streamRes.text.includes('Hello '));
    assert.ok(streamRes.text.includes('world from SSE!'));
    assert.equal(upstream1Requests.length, 3);
    assert.deepEqual(upstream1Requests[1].body.stream_options, { include_usage: true });
    assert.equal(upstream1Requests[2].body.stream_options, undefined);
    assert.equal(upstream1Requests[2].auth, 'Bearer upstream-secret-key1');

    // Hot-switch to provider 2 with zero proxy restart.
    const provider2 = {
      id: 'prov-2',
      name: 'Mock Provider Two',
      preset: 'custom',
      baseUrl: upstream2.baseUrl,
      model: 'provider2-hot-model',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****key2',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 2,
      updatedAt: 2,
      apiKey: 'upstream-secret-key2'
    };
    proxy.setActiveProvider(provider2);

    const hotRes = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { Authorization: `Bearer ${localToken}`, 'Content-Type': 'application/json' },
      body: { messages: [{ role: 'user', content: 'Hot switch test' }] }
    });
    assert.equal(hotRes.status, 200);
    assert.equal(hotRes.json.choices[0].message.content, 'Switched!');
    assert.equal(upstream2Requests.length, 1);
    assert.equal(upstream2Requests[0].auth, 'Bearer upstream-secret-key2');

    // Verify UsageTracker recorded exact + estimated BYOK entries across both providers.
    const summary = usage.getSummary('7d');
    const byok1Exact = summary.byokRows.find(
      (r) => r.providerId === 'prov-1' && r.model === 'provider1-chat-model'
    );
    const byok1Stream = summary.byokRows.find(
      (r) => r.providerId === 'prov-1' && r.model === 'provider1-stream-model'
    );
    const byok2Exact = summary.byokRows.find(
      (r) => r.providerId === 'prov-2' && r.model === 'provider2-hot-model'
    );
    assert.ok(byok1Exact);
    assert.equal(byok1Exact.inputTokens, 42);
    assert.equal(byok1Exact.outputTokens, 18);
    assert.equal(byok1Exact.totalTokens, 60);
    assert.equal(byok1Exact.exactRequests, 1);

    assert.ok(byok1Stream);
    assert.ok(byok1Stream.totalTokens > 0);
    assert.equal(byok1Stream.exactRequests, 0);

    assert.ok(byok2Exact);
    assert.equal(byok2Exact.totalTokens, 15);
    assert.equal(proxy.status().requestsHandled, 3);
  } finally {
    await proxy.stop();
    await upstream1.close();
    await upstream2.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 3. MuseCodeController

test('MuseCodeController: off by default, vault-only secrets, proxy + local auth, settings injection, clean stop', async () => {
  const dir = makeTempDir('rjmm-mc-ctrl-');
  const db = openTestDb(dir);
  const vault = makePlainAsyncVault(dir);
  await vault.init();
  const usage = new UsageTracker(db);
  const settingsPath = path.join(dir, 'muse', 'settings.json');
  const statusEvents = [];

  const ctrl = new MuseCodeController({
    db,
    vault,
    usage,
    settingsPath,
    onChange: (st) => statusEvents.push(st)
  });

  try {
    // Off by default on boot.
    await ctrl.init();
    const bootStatus = ctrl.getStatus();
    assert.equal(bootStatus.proxy.enabled, false);
    assert.equal(bootStatus.proxy.running, false);
    assert.equal(ctrl.listPresets().length, 7);

    // Save provider: API key stored in AsyncVault, NEVER in SQLite or public return object.
    const saved = await ctrl.saveProvider({
      name: 'OpenRouter Main',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1/',
      model: 'google/gemini-2.5-pro',
      authMode: 'bearer',
      apiKey: 'sk-or-never-in-sqlite-9999'
    });
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.maskedApiKey, '****9999');
    assert.equal('apiKey' in saved, false);

    // Confirm SQLite row contains zero secret text.
    const rawRow = db.prepare('SELECT * FROM muse_code_providers WHERE id=?').get(saved.id);
    assert.ok(rawRow);
    assert.ok(!JSON.stringify(rawRow).includes('sk-or-never-in-sqlite-9999'));
    assert.equal(
      await vault.get(`${MUSE_CODE_VAULT_KEYS.keyPrefix}${saved.id}`),
      'sk-or-never-in-sqlite-9999'
    );

    // Enable proxy on ephemeral port with local bearer token auth.
    const enabledStatus = await ctrl.updateProxyConfig({
      enabled: true,
      port: 0,
      requireLocalAuth: true
    });
    assert.equal(enabledStatus.proxy.running, true);
    assert.equal(enabledStatus.proxy.requireLocalAuth, true);
    assert.equal(enabledStatus.proxy.hasLocalToken, true);
    assert.ok(enabledStatus.proxy.port > 0);

    const localToken = await vault.get(MUSE_CODE_VAULT_KEYS.proxyToken);
    assert.ok(localToken && localToken.length >= 32);
    // Raw token must never appear in getStatus().
    assert.ok(!JSON.stringify(enabledStatus).includes(localToken));

    // Apply provider: writes proxy base URL + local bearer token to settings.json, NOT upstream key.
    const appliedStatus = await ctrl.applyProvider(saved.id);
    assert.equal(appliedStatus.usingProxy, true);
    assert.equal(appliedStatus.activeProviderId, saved.id);
    const diskText = fs.readFileSync(settingsPath, 'utf8');
    assert.ok(!diskText.includes('sk-or-never-in-sqlite-9999'));
    const diskJson = JSON.parse(diskText);
    assert.equal(diskJson.endpoint_transport.base_url, enabledStatus.proxy.baseUrl);
    assert.equal(diskJson.endpoint_transport.auth, `Bearer ${localToken}`);

    // listProviders never leaks raw apiKey.
    const listed = await ctrl.listProviders();
    assert.equal(listed.length, 1);
    assert.equal('apiKey' in listed[0], false);
    assert.equal(listed[0].maskedApiKey, '****9999');

    // Rotate local bearer token without leaking it.
    await ctrl.updateProxyConfig({ rotateToken: true });
    const rotatedToken = await vault.get(MUSE_CODE_VAULT_KEYS.proxyToken);
    assert.ok(rotatedToken && rotatedToken !== localToken);

    // Delete provider clears vault secret and active provider.
    const deleted = await ctrl.deleteProvider(saved.id);
    assert.equal(deleted, true);
    assert.equal(await vault.get(`${MUSE_CODE_VAULT_KEYS.keyPrefix}${saved.id}`), null);
    assert.equal(ctrl.proxy.status().activeProviderId, null);
    assert.equal((await ctrl.listProviders()).length, 0);

    // Clean stop.
    await ctrl.stop();
    assert.equal(ctrl.proxy.status().running, false);
    assert.ok(statusEvents.length >= 2);

    // Boot resilience: EADDRINUSE during init() must not throw or abort app startup.
    const blocker = await startMockServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    try {
      db.prepare(
        "INSERT INTO settings(key, value) VALUES('muse_code_proxy_enabled', '1') ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).run();
      db.prepare(
        "INSERT INTO settings(key, value) VALUES('muse_code_proxy_port', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).run(String(blocker.port));

      const ctrl2 = new MuseCodeController({ db, vault, usage, settingsPath });
      await ctrl2.init();
      const failedBoot = ctrl2.getStatus();
      assert.equal(failedBoot.proxy.running, false);
      assert.ok(failedBoot.proxy.lastError && failedBoot.proxy.lastError.includes('Failed to bind'));
      await ctrl2.stop();
    } finally {
      await blocker.close();
    }
  } finally {
    await ctrl.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 4. F-03 Bounded Shutdown Teardown

test('F-03 teardown: runBoundedStep & runBoundedTeardown enforce timeout bound and run later steps', async () => {
  const order = [];

  const fastRes = await runBoundedStep('fast-sync', () => {
    order.push('fast-sync');
  }, 100);
  assert.equal(fastRes.ok, true);
  assert.equal(fastRes.timedOut, false);

  let hangHandle = null;
  const startedAt = Date.now();
  let results;
  try {
    results = await runBoundedTeardown(
      [
        {
          name: 'step-ok',
          timeoutMs: 100,
          run: async () => {
            order.push('step-ok');
          }
        },
        {
          name: 'step-hang',
          timeoutMs: 50,
          run: () =>
            new Promise((resolve) => {
              order.push('step-hang-started');
              // Simulates a real hung I/O handle (60s) that far exceeds the 50ms bound.
              hangHandle = setTimeout(resolve, 60_000);
            })
        },
        {
          name: 'step-throw',
          timeoutMs: 100,
          run: async () => {
            order.push('step-throw');
            throw new Error('simulated cleanup failure');
          }
        },
        {
          name: 'step-final',
          timeoutMs: 100,
          run: async () => {
            order.push('step-final');
          }
        }
      ],
      200
    );
  } finally {
    if (hangHandle) clearTimeout(hangHandle);
  }
  const elapsed = Date.now() - startedAt;

  assert.equal(results.length, 4);
  assert.equal(results[0].ok, true);
  assert.equal(results[0].timedOut, false);

  assert.equal(results[1].name, 'step-hang');
  assert.equal(results[1].ok, false);
  assert.equal(results[1].timedOut, true);
  assert.ok(results[1].durationMs >= 35);
  assert.ok(results[1].error && results[1].error.includes('timed out'));

  assert.equal(results[2].name, 'step-throw');
  assert.equal(results[2].ok, false);
  assert.equal(results[2].timedOut, false);
  assert.equal(results[2].error, 'simulated cleanup failure');

  assert.equal(results[3].name, 'step-final');
  assert.equal(results[3].ok, true);
  assert.equal(results[3].timedOut, false);

  assert.deepEqual(order, ['fast-sync', 'step-ok', 'step-hang-started', 'step-throw', 'step-final']);
  assert.ok(elapsed < 1000, `Expected bounded teardown to complete quickly, took ${elapsed}ms`);
});

// ------------------------------------------------------------------ 5. P3B-05 Host & Path Traversal Guards

test('P3B-05: isAllowedLoopbackHost and resolveUpstreamUrl reject empty Host, mismatched port, and path traversal', async () => {
  // Unit checks for isAllowedLoopbackHost
  assert.equal(isAllowedLoopbackHost(undefined, 18421), false);
  assert.equal(isAllowedLoopbackHost('', 18421), false);
  assert.equal(isAllowedLoopbackHost('   ', 18421), false);
  assert.equal(isAllowedLoopbackHost('127.0.0.1', 18421), false);
  assert.equal(isAllowedLoopbackHost('127.0.0.1:9999', 18421), false);
  assert.equal(isAllowedLoopbackHost('localhost:9999', 18421), false);
  assert.equal(isAllowedLoopbackHost('[::1]:9999', 18421), false);
  assert.equal(isAllowedLoopbackHost('127.0.0.1:18421', 18421), true);
  assert.equal(isAllowedLoopbackHost('localhost:18421', 18421), true);
  assert.equal(isAllowedLoopbackHost('[::1]:18421', 18421), true);
  assert.equal(isAllowedLoopbackHost('evil.example:18421', 18421), false);

  // Unit checks for resolveUpstreamUrl
  assert.equal(
    resolveUpstreamUrl('https://api.example.com/v1', '/v1/chat/completions'),
    'https://api.example.com/v1/chat/completions'
  );
  assert.equal(
    resolveUpstreamUrl('https://api.example.com/api/v1/', '/v1/models?limit=5'),
    'https://api.example.com/api/v1/models?limit=5'
  );
  assert.equal(resolveUpstreamUrl('https://api.example.com/v1', '/v1/../../admin'), null);
  assert.equal(resolveUpstreamUrl('https://api.example.com/v1', '/v1/%2e%2e/secret'), null);
  assert.equal(resolveUpstreamUrl('https://api.example.com/v1', '/v1/%2E%2E%2Fsecret'), null);
  assert.equal(resolveUpstreamUrl('https://api.example.com/v1', '/v1/..\\admin'), null);
  assert.equal(resolveUpstreamUrl('https://api.example.com/v1', '/v1/%5csecret'), null);
  assert.equal(resolveUpstreamUrl('https://api.example.com/v1', '/v1//admin'), null);
  assert.equal(resolveUpstreamUrl('https://api.example.com/v1', '/v1/https://evil.example/x'), null);

  // Live proxy integration checks
  const dir = makeTempDir('rjmm-mc-p3b05-');
  const db = openTestDb(dir);
  const usage = new UsageTracker(db);
  let upstreamHits = 0;
  const proxy = new MuseCodeProxyServer(usage, {
    fetchImpl: async () => {
      upstreamHits += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
  });
  try {
    const port = await proxy.start(0);
    proxy.setActiveProvider({
      id: 'p-sec',
      name: 'SecTest',
      preset: 'custom',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-5',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****1234',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: 'sk-vault-secret-1234'
    });

    // Empty Host header (sent over raw TCP so Node http.request does not auto-fill Host) -> 403
    const emptyHostStatus = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
        sock.write('GET /v1/health HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n');
      });
      const chunks = [];
      sock.on('data', (c) => chunks.push(c));
      sock.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const m = /^HTTP\/1\.\d\s+(\d{3})/.exec(text);
        resolve(m ? Number(m[1]) : 0);
      });
      sock.on('error', reject);
    });
    assert.equal(emptyHostStatus, 403);

    // Missing Host header (HTTP/1.0 without Host) -> 403
    const missingHostStatus = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
        sock.write('GET /v1/health HTTP/1.0\r\nConnection: close\r\n\r\n');
      });
      const chunks = [];
      sock.on('data', (c) => chunks.push(c));
      sock.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const m = /^HTTP\/1\.\d\s+(\d{3})/.exec(text);
        resolve(m ? Number(m[1]) : 0);
      });
      sock.on('error', reject);
    });
    assert.equal(missingHostStatus, 403);

    // Mismatched port Host -> 403
    const mismatchPortRes = await rawRequest(port, {
      path: '/v1/health',
      headers: { Host: '127.0.0.1:9999' }
    });
    assert.equal(mismatchPortRes.status, 403);

    // Traversal paths -> 400 and NEVER reach upstream
    const trav1 = await rawRequest(port, {
      method: 'GET',
      path: '/v1/../../admin'
    });
    assert.equal(trav1.status, 400);

    const trav2 = await rawRequest(port, {
      method: 'GET',
      path: '/v1/%2e%2e/secret'
    });
    assert.equal(trav2.status, 400);

    assert.equal(upstreamHits, 0);
  } finally {
    await proxy.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 6. P3B-06 400 Retry Model Preservation & Bounded Error Body

test('P3B-06: 400 retry preserves injected provider.model without stream_options and caps 400 error read', async () => {
  const dir = makeTempDir('rjmm-mc-p3b06-');
  const db = openTestDb(dir);
  const usage = new UsageTracker(db);
  const capturedBodies = [];
  let mode = 'retry-model';

  const proxy = new MuseCodeProxyServer(usage, {
    fetchImpl: async (_url, init) => {
      const text = init.body ? Buffer.from(init.body).toString('utf8') : '';
      const json = text ? JSON.parse(text) : null;
      capturedBodies.push(json);

      if (mode === 'retry-model') {
        if (json?.stream_options) {
          return new Response(
            JSON.stringify({ error: { message: 'stream_options is unsupported' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          'data: {"id":"c1","choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }

      // Oversized 400 error body (> 256 KiB) not mentioning stream_options
      const bigChunk = Buffer.alloc(64 * 1024, 'x');
      let chunksLeft = 10; // 640 KiB total
      const stream = new ReadableStream({
        pull(controller) {
          if (chunksLeft > 0) {
            chunksLeft -= 1;
            controller.enqueue(new Uint8Array(bigChunk));
          } else {
            controller.close();
          }
        }
      });
      return new Response(stream, {
        status: 400,
        headers: { 'Content-Type': 'text/plain' }
      });
    }
  });

  try {
    const port = await proxy.start(0);
    proxy.setActiveProvider({
      id: 'p-retry',
      name: 'RetryTest',
      preset: 'custom',
      baseUrl: 'https://api.example.com/v1',
      model: 'injected-provider-model',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****1234',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: 'sk-test-1234'
    });

    // Omit model in request so proxy injects provider.model AND stream_options.
    const res1 = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: { stream: true, messages: [{ role: 'user', content: 'hi' }] }
    });
    assert.equal(res1.status, 200);
    assert.equal(capturedBodies.length, 2);
    assert.equal(capturedBodies[0].model, 'injected-provider-model');
    assert.deepEqual(capturedBodies[0].stream_options, { include_usage: true });
    // Retry MUST keep injected provider.model while omitting stream_options.
    assert.equal(capturedBodies[1].model, 'injected-provider-model');
    assert.equal(capturedBodies[1].stream_options, undefined);

    // Oversized 400 body is byte-capped at MAX_PROXY_ERROR_BODY_BYTES (256 KiB).
    mode = 'oversized-400';
    const res2 = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: { stream: true, messages: [{ role: 'user', content: 'hi' }] }
    });
    assert.equal(res2.status, 400);
    assert.equal(res2.raw.length, MAX_PROXY_ERROR_BODY_BYTES);
  } finally {
    await proxy.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 7. P3B-02 SSE Client Abort & Stalled SSE Timeout

test('P3B-02: mid-SSE client disconnect aborts upstream signal and stalled SSE times out cleanly', async () => {
  const dir = makeTempDir('rjmm-mc-p3b02-');
  const db = openTestDb(dir);
  const usage = new UsageTracker(db);

  let abortResolve = null;
  let upstreamAbortedPromise = new Promise((r) => {
    abortResolve = r;
  });
  let upstreamSignalAborted = false;
  let streamCancelled = false;

  const proxy = new MuseCodeProxyServer(usage, {
    upstreamTimeoutMs: 180,
    fetchImpl: async (_url, init) => {
      const signal = init.signal;
      if (signal) {
        signal.addEventListener('abort', () => {
          upstreamSignalAborted = true;
          abortResolve?.();
        });
      }
      let sentFirst = false;
      const stream = new ReadableStream({
        pull(controller) {
          if (!sentFirst) {
            sentFirst = true;
            controller.enqueue(
              new TextEncoder().encode(
                'data: {"id":"sse-1","choices":[{"delta":{"content":"chunk1"}}]}\n\n'
              )
            );
            return;
          }
          // Stall indefinitely until cancelled/aborted.
          return new Promise(() => {});
        },
        cancel() {
          streamCancelled = true;
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    }
  });

  try {
    const port = await proxy.start(0);
    proxy.setActiveProvider({
      id: 'p-sse',
      name: 'SseTest',
      preset: 'custom',
      baseUrl: 'https://api.example.com/v1',
      model: 'sse-model',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****1234',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: 'sk-sse-1234'
    });

    // (a) Mid-SSE client disconnect immediately aborts upstream AbortSignal and cancels reader.
    await new Promise((resolve, reject) => {
      const payload = Buffer.from(
        JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'abort me' }] }),
        'utf8'
      );
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/v1/chat/completions',
          headers: {
            Host: `127.0.0.1:${port}`,
            'Content-Type': 'application/json',
            'Content-Length': String(payload.length)
          }
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.once('data', (chunk) => {
            assert.ok(chunk.toString('utf8').includes('chunk1'));
            req.destroy();
            resolve();
          });
        }
      );
      req.on('error', () => {
        // Expected after req.destroy().
      });
      req.write(payload);
      req.end();
    });

    await Promise.race([
      upstreamAbortedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Upstream signal did not abort')), 1000))
    ]);
    assert.equal(upstreamSignalAborted, true);
    assert.equal(streamCancelled, true);

    // (b) Stalled SSE stream times out cleanly after upstreamTimeoutMs (~180ms).
    upstreamSignalAborted = false;
    streamCancelled = false;
    upstreamAbortedPromise = new Promise((r) => {
      abortResolve = r;
    });

    const startedAt = Date.now();
    await new Promise((resolve) => {
      const payload = Buffer.from(
        JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'stall me' }] }),
        'utf8'
      );
      let gotFirstChunk = false;
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/v1/chat/completions',
          headers: {
            Host: `127.0.0.1:${port}`,
            'Content-Type': 'application/json',
            'Content-Length': String(payload.length)
          }
        },
        (res) => {
          res.on('data', (c) => {
            if (c.toString('utf8').includes('chunk1')) gotFirstChunk = true;
          });
          res.on('close', () => {
            assert.equal(gotFirstChunk, true);
            resolve();
          });
          res.on('error', () => resolve());
        }
      );
      req.on('error', () => resolve());
      req.write(payload);
      req.end();
    });

    const elapsed = Date.now() - startedAt;
    await Promise.race([
      upstreamAbortedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Stalled SSE did not abort upstream')), 1000))
    ]);
    assert.equal(upstreamSignalAborted, true);
    assert.equal(streamCancelled, true);
    assert.ok(elapsed < 1500, `Expected stalled SSE to time out quickly, took ${elapsed}ms`);
    assert.ok(proxy.status().lastError && proxy.status().lastError.includes('Upstream stream interrupted'));
  } finally {
    await proxy.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 8. P3B-07 Settings Sync on updateProxyConfig & testProvider BaseUrl Override Guard

test('P3B-07: updateProxyConfig re-applies settings.json and testProvider refuses vault key on overridden baseUrl', async () => {
  const dir = makeTempDir('rjmm-mc-p3b07-');
  const db = openTestDb(dir);
  const vault = makePlainAsyncVault(dir);
  await vault.init();
  const usage = new UsageTracker(db);
  const settingsPath = path.join(dir, 'muse', 'settings.json');
  const seenFetches = [];

  const ctrl = new MuseCodeController({
    db,
    vault,
    usage,
    settingsPath,
    fetchImpl: async (url, init) => {
      seenFetches.push({
        url: String(url),
        auth: init?.headers?.Authorization ?? null
      });
      return new Response(JSON.stringify({ data: [{ id: 'm1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });

  try {
    await ctrl.init();
    const saved = await ctrl.saveProvider({
      name: 'OpenRouter Guard',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1/',
      model: 'openai/gpt-5',
      authMode: 'bearer',
      apiKey: 'sk-vault-secret-do-not-leak'
    });

    // Enable proxy + auth, then apply provider.
    const st1 = await ctrl.updateProxyConfig({ enabled: true, port: 0, requireLocalAuth: true });
    await ctrl.applyProvider(saved.id);
    const token1 = await vault.get(MUSE_CODE_VAULT_KEYS.proxyToken);
    let disk = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(disk.endpoint_transport.base_url, st1.proxy.baseUrl);
    assert.equal(disk.endpoint_transport.auth, `Bearer ${token1}`);

    // Rotate local bearer token -> settings.json MUST be re-applied with the new token.
    await ctrl.updateProxyConfig({ rotateToken: true });
    const token2 = await vault.get(MUSE_CODE_VAULT_KEYS.proxyToken);
    assert.notEqual(token2, token1);
    disk = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(disk.endpoint_transport.auth, `Bearer ${token2}`);

    // Disable local auth -> settings.json MUST update auth to 'none'.
    await ctrl.updateProxyConfig({ requireLocalAuth: false });
    disk = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(disk.endpoint_transport.auth, 'none');

    // Disable proxy -> settings.json MUST switch to direct provider config.
    await ctrl.updateProxyConfig({ enabled: false });
    disk = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(disk.endpoint_transport.base_url, 'https://openrouter.ai/api/v1');
    assert.equal(disk.endpoint_transport.auth, 'Bearer sk-vault-secret-do-not-leak');

    // Re-enable proxy on a new ephemeral port -> settings.json MUST switch back to proxy URL.
    const st2 = await ctrl.updateProxyConfig({ enabled: true, port: 0, requireLocalAuth: true });
    const token3 = await vault.get(MUSE_CODE_VAULT_KEYS.proxyToken);
    disk = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(disk.endpoint_transport.base_url, st2.proxy.baseUrl);
    assert.equal(disk.endpoint_transport.auth, `Bearer ${token3}`);

    // testProvider with same normalized baseUrl reuses vaulted apiKey.
    await ctrl.testProvider({
      providerId: saved.id,
      baseUrl: 'https://openrouter.ai/api/v1///'
    });
    assert.equal(seenFetches[0].url, 'https://openrouter.ai/api/v1/models');
    assert.equal(seenFetches[0].auth, 'Bearer sk-vault-secret-do-not-leak');

    // testProvider with overridden baseUrl MUST NOT reuse vaulted apiKey.
    await ctrl.testProvider({
      providerId: saved.id,
      baseUrl: 'https://evil.example/v1'
    });
    assert.equal(seenFetches[1].url, 'https://evil.example/v1/models');
    assert.equal(seenFetches[1].auth, null);

    // testProvider with overridden baseUrl AND explicit input.apiKey uses only the explicit key.
    await ctrl.testProvider({
      providerId: saved.id,
      baseUrl: 'https://other.example/v1',
      apiKey: 'sk-explicit-only'
    });
    assert.equal(seenFetches[2].url, 'https://other.example/v1/models');
    assert.equal(seenFetches[2].auth, 'Bearer sk-explicit-only');
  } finally {
    await ctrl.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
