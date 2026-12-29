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
  MUSE_CODE_MAX_MODELS,
  MUSE_CODE_MAX_MODEL_META_KEYS,
  MUSE_CODE_PRESETS,
  MUSE_CODE_TEST_MAX_BODY_BYTES,
  applyProviderAt,
  backupFilePathFor,
  hasBaseUrlOriginChanged,
  maskAuthValue,
  normalizeBaseUrl,
  parseModelMetaCache,
  readStatusAt,
  restoreBackupAt,
  testProvider,
  validateHttpBaseUrl
} = require('../../electron/dist/addons/museCodeConfig.js');
const {
  MAX_PROXY_ERROR_BODY_BYTES,
  MAX_SSE_TOTAL_BYTES,
  MAX_SSE_TOTAL_DURATION_MS,
  MUSE_CODE_SETTING_KEYS,
  MUSE_CODE_VAULT_KEYS,
  MuseCodeController,
  MuseCodeProxyServer,
  detectRejectedParams,
  isAllowedLoopbackHost,
  resolveUpstreamUrl,
  sanitizeChatPayload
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
    'ollama',
    'custom'
  ]);
  const presetById = Object.fromEntries(MUSE_CODE_PRESETS.map((p) => [p.preset, p]));
  assert.equal(presetById.openrouter.defaultModel, 'anthropic/claude-sonnet-5.6');
  assert.equal(presetById.gemini.defaultModel, 'gemini-4-neon');
  assert.equal(presetById.openai.defaultModel, 'gpt-5.4');
  assert.equal(presetById.claude.defaultModel, 'anthropic/claude-sonnet-5.6');
  assert.equal(presetById.deepseek.defaultModel, 'deepseek-chat');
  assert.equal(presetById.ollama.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(presetById.ollama.authMode, 'none');
  assert.equal(presetById.ollama.defaultModel, '');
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
    assert.equal(bootStatus.proxy.forceProviderModel, false);
    assert.equal(ctrl.listPresets().length, 8);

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

    // testProvider with overridden baseUrl MUST NOT reuse vaulted apiKey and MUST fail fast for bearer auth.
    const refusedOverride = await ctrl.testProvider({
      providerId: saved.id,
      baseUrl: 'https://evil.example/v1'
    });
    assert.equal(refusedOverride.ok, false);
    assert.equal(refusedOverride.statusCode, null);
    assert.equal(refusedOverride.latencyMs, 0);
    assert.equal(refusedOverride.modelCount, 0);
    assert.deepEqual(refusedOverride.models, []);
    assert.match(refusedOverride.message, /API key is required/i);
    assert.equal(seenFetches.length, 1, 'must fail fast without contacting overridden host');

    // testProvider with overridden baseUrl AND explicit input.apiKey uses only the explicit key.
    await ctrl.testProvider({
      providerId: saved.id,
      baseUrl: 'https://other.example/v1',
      apiKey: 'sk-explicit-only'
    });
    assert.equal(seenFetches[1].url, 'https://other.example/v1/models');
    assert.equal(seenFetches[1].auth, 'Bearer sk-explicit-only');
  } finally {
    await ctrl.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 9. M36-01 2000-Model Cap, Gemini Strip, modelMeta

test('M36-01: testProvider & saveProvider support 2000-model cap, Gemini models/ strip, and modelMeta parsing', async () => {
  assert.equal(MUSE_CODE_MAX_MODELS, 2000);

  // 1. 2500 models -> capped at 2000 (preserving models well past the old 200 cap)
  const manyModels = [];
  for (let i = 0; i < 2497; i += 1) {
    manyModels.push({ id: `m-${String(i).padStart(4, '0')}` });
  }
  manyModels.push(
    {
      id: 'openai/gpt-5.4',
      supported_parameters: ['max_completion_tokens', 'reasoning_effort'],
      context_length: 256000,
      mode: 'chat'
    },
    { id: 'qwen/qwen-3-coder', context_length: 131072, mode: 'chat' },
    { id: 'z-ai/glm-5', supported_parameters: ['max_tokens', 'temperature'], mode: 'chat' }
  );

  const bigRes = await testProvider('https://openrouter.ai/api/v1', 'sk-or-test', 'bearer', {
    fetchImpl: async () =>
      new Response(JSON.stringify({ data: manyModels }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
  });
  assert.equal(bigRes.ok, true);
  assert.equal(bigRes.models.length, 2000);
  // Sorted alphabetically: 'm-0000'..'m-1999' occupy 2000 slots; test with 500 models including tail vendors
  const tailModels = [];
  for (let i = 0; i < 450; i += 1) {
    tailModels.push({ id: `a-vendor/model-${String(i).padStart(3, '0')}` });
  }
  tailModels.push(
    {
      id: 'openai/gpt-5.4',
      supported_parameters: ['max_completion_tokens', 'reasoning_effort'],
      context_length: 256000,
      mode: 'chat'
    },
    { id: 'qwen/qwen-3-coder', context_length: 131072, mode: 'chat' },
    { id: 'x-ai/grok-4', mode: 'chat' },
    { id: 'z-ai/glm-5', supported_parameters: ['max_tokens', 'temperature'], mode: 'chat' }
  );
  const tailRes = await testProvider('https://openrouter.ai/api/v1', 'sk-or-test', 'bearer', {
    fetchImpl: async () =>
      new Response(JSON.stringify({ data: tailModels }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
  });
  assert.equal(tailRes.ok, true);
  assert.equal(tailRes.models.length, 454);
  assert.ok(tailRes.models.includes('openai/gpt-5.4'));
  assert.ok(tailRes.models.includes('qwen/qwen-3-coder'));
  assert.ok(tailRes.models.includes('x-ai/grok-4'));
  assert.ok(tailRes.models.includes('z-ai/glm-5'));
  assert.deepEqual(tailRes.modelMeta['openai/gpt-5.4'], {
    supported_parameters: ['max_completion_tokens', 'reasoning_effort'],
    context_length: 256000,
    mode: 'chat'
  });
  assert.deepEqual(tailRes.modelMeta['z-ai/glm-5'], {
    supported_parameters: ['max_tokens', 'temperature'],
    mode: 'chat'
  });

  // 2. Gemini OpenAI-compat strips leading 'models/' prefix
  const gemRes = await testProvider(
    'https://generativelanguage.googleapis.com/v1beta/openai',
    'sk-gem-test',
    'bearer',
    {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: 'models/gemini-4-neon', input_token_limit: 1048576 },
              { id: 'models/text-embedding-004', mode: 'embedding' },
              { id: 'gemini-2.5-flash' }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    }
  );
  assert.equal(gemRes.ok, true);
  assert.deepEqual(gemRes.models, ['gemini-2.5-flash', 'gemini-4-neon', 'text-embedding-004']);
  assert.equal(gemRes.modelMeta['gemini-4-neon'].context_length, 1048576);
  assert.equal(gemRes.modelMeta['text-embedding-004'].mode, 'embedding');

  // 3. saveProvider preserves up to 2000 availableModels (and caps > 2000)
  const dir = makeTempDir('rjmm-mc-m3601-');
  const db = openTestDb(dir);
  const vault = makePlainAsyncVault(dir);
  await vault.init();
  const usage = new UsageTracker(db);
  const ctrl = new MuseCodeController({
    db,
    vault,
    usage,
    settingsPath: path.join(dir, 'settings.json')
  });
  try {
    await ctrl.init();
    const list2100 = Array.from({ length: 2100 }, (_, i) => `model-${i}`);
    const saved = await ctrl.saveProvider({
      name: 'Large Catalog',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-5.4',
      lastLatencyMs: 88,
      availableModels: list2100,
      modelMeta: {
        'openai/gpt-5.4': {
          supported_parameters: ['max_completion_tokens', 'reasoning_effort'],
          context_length: 256000,
          mode: 'chat'
        }
      }
    });
    assert.equal(saved.availableModels.length, 2000);
    assert.equal(saved.availableModels[1999], 'model-1999');
    assert.equal(saved.lastLatencyMs, 88);
    assert.deepEqual(ctrl.proxy.getModelMeta(saved.id, 'openai/gpt-5.4'), {
      supported_parameters: ['max_completion_tokens', 'reasoning_effort'],
      context_length: 256000,
      mode: 'chat'
    });
  } finally {
    await ctrl.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 10. M36-02 3-Layer sanitizeChatPayload (Unit)

test('M36-02: sanitizeChatPayload applies L1 metadata, L2 provider/model heuristics, and forceProviderModel', () => {
  // L1: metadata-driven strip & max_tokens -> max_completion_tokens remap
  const l1Forward = sanitizeChatPayload(
    {
      model: 'custom/reasoning-x',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.7,
      top_p: 0.9,
      stop: ['END'],
      seed: 42,
      presence_penalty: 0.1,
      frequency_penalty: 0.2,
      reasoning: { effort: 'high' },
      reasoning_effort: 'high',
      verbosity: 'low',
      max_tokens: 1024
    },
    {
      baseUrl: 'https://openrouter.ai/api/v1',
      supportedParameters: ['max_completion_tokens', 'reasoning_effort']
    }
  );
  assert.equal(l1Forward.changed, true);
  assert.equal(l1Forward.payload.max_tokens, undefined);
  assert.equal(l1Forward.payload.max_completion_tokens, 1024);
  assert.equal(l1Forward.payload.reasoning_effort, 'high');
  assert.equal(l1Forward.payload.temperature, undefined);
  assert.equal(l1Forward.payload.top_p, undefined);
  assert.equal(l1Forward.payload.stop, undefined);
  assert.equal(l1Forward.payload.seed, undefined);
  assert.equal(l1Forward.payload.presence_penalty, undefined);
  assert.equal(l1Forward.payload.frequency_penalty, undefined);
  assert.equal(l1Forward.payload.reasoning, undefined);
  assert.equal(l1Forward.payload.verbosity, undefined);

  // L1: reverse remap max_completion_tokens -> max_tokens
  const l1Reverse = sanitizeChatPayload(
    { model: 'custom/chat', max_completion_tokens: 512, temperature: 0.5 },
    {
      baseUrl: 'https://openrouter.ai/api/v1',
      supportedParameters: ['max_tokens', 'temperature']
    }
  );
  assert.equal(l1Reverse.payload.max_completion_tokens, undefined);
  assert.equal(l1Reverse.payload.max_tokens, 512);
  assert.equal(l1Reverse.payload.temperature, 0.5);

  // L2: OpenAI reasoning/frontier models (o1, o3, o4, gpt-5, gpt-6, with or without prefix)
  for (const modelId of ['o1', 'o3-mini', 'openai/o3', 'o4-mini', 'gpt-5.4', 'openai/gpt-6']) {
    const res = sanitizeChatPayload(
      {
        model: modelId,
        max_tokens: 2048,
        temperature: 0.6,
        top_p: 0.9,
        presence_penalty: 0.1,
        frequency_penalty: 0.1,
        stop: ['###']
      },
      { baseUrl: 'https://api.openai.com/v1', preset: 'openai' }
    );
    assert.equal(res.payload.max_tokens, undefined, `${modelId} should remap max_tokens`);
    assert.equal(res.payload.max_completion_tokens, 2048, `${modelId} should set max_completion_tokens`);
    assert.equal(res.payload.temperature, undefined);
    assert.equal(res.payload.top_p, undefined);
    assert.equal(res.payload.presence_penalty, undefined);
    assert.equal(res.payload.frequency_penalty, undefined);
    assert.equal(res.payload.stop, undefined);
  }

  // L2: Gemini OpenAI-compat remaps max_completion_tokens -> max_tokens and strips penalties + OpenRouter keys
  const gemOut = sanitizeChatPayload(
    {
      model: 'gemini-4-neon',
      max_completion_tokens: 4096,
      presence_penalty: 0.5,
      frequency_penalty: 0.5,
      provider: { order: ['Google'] },
      transforms: ['middle-out'],
      route: 'fallback',
      models: ['gemini-4-neon'],
      temperature: 0.4
    },
    { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', preset: 'gemini' }
  );
  assert.equal(gemOut.payload.max_completion_tokens, undefined);
  assert.equal(gemOut.payload.max_tokens, 4096);
  assert.equal(gemOut.payload.temperature, 0.4);
  assert.equal(gemOut.payload.presence_penalty, undefined);
  assert.equal(gemOut.payload.frequency_penalty, undefined);
  assert.equal(gemOut.payload.provider, undefined);
  assert.equal(gemOut.payload.transforms, undefined);
  assert.equal(gemOut.payload.route, undefined);
  assert.equal(gemOut.payload.models, undefined);

  // L2: Anthropic / Claude strips seed/penalties and deletes top_p when both temperature and top_p are set
  const claudeBoth = sanitizeChatPayload(
    {
      model: 'anthropic/claude-sonnet-5.6',
      temperature: 0.3,
      top_p: 0.8,
      seed: 123,
      presence_penalty: 0.2,
      frequency_penalty: 0.2,
      transforms: ['middle-out']
    },
    { baseUrl: 'https://openrouter.ai/api/v1', preset: 'openrouter' }
  );
  assert.equal(claudeBoth.payload.temperature, 0.3);
  assert.equal(claudeBoth.payload.top_p, undefined);
  assert.equal(claudeBoth.payload.seed, undefined);
  assert.equal(claudeBoth.payload.presence_penalty, undefined);
  assert.equal(claudeBoth.payload.frequency_penalty, undefined);
  // OpenRouter host keeps OpenRouter extension keys!
  assert.deepEqual(claudeBoth.payload.transforms, ['middle-out']);

  // Claude keeps top_p when temperature is NOT set
  const claudeTopPOnly = sanitizeChatPayload(
    { model: 'claude-sonnet-5.6', top_p: 0.85 },
    { baseUrl: 'https://relay.example.com/v1', preset: 'custom' }
  );
  assert.equal(claudeTopPOnly.payload.top_p, 0.85);

  // L2: Non-OpenRouter hosts strip OpenRouter extension keys (transforms, route, object provider)
  const nonOr = sanitizeChatPayload(
    {
      model: 'deepseek-chat',
      transforms: ['middle-out'],
      route: 'fallback',
      provider: { allow_fallbacks: false }
    },
    { baseUrl: 'https://api.deepseek.com/v1', preset: 'deepseek' }
  );
  assert.equal(nonOr.payload.transforms, undefined);
  assert.equal(nonOr.payload.route, undefined);
  assert.equal(nonOr.payload.provider, undefined);

  // forceProviderModel rewrites incoming model
  const forced = sanitizeChatPayload(
    { model: 'client-requested-model', messages: [] },
    { forceProviderModel: true, providerModel: 'active-provider-model' }
  );
  assert.equal(forced.payload.model, 'active-provider-model');
  assert.equal(forced.resolvedModel, 'active-provider-model');
  assert.equal(forced.changed, true);

  // detectRejectedParams only matches params actually present in sentPayload
  const detected = detectRejectedParams(
    JSON.stringify({
      error: {
        message: "Unsupported parameter: 'max_tokens' is not supported. Use 'max_completion_tokens' instead."
      }
    }),
    { model: 'x', max_tokens: 100 }
  );
  assert.deepEqual(detected, ['max_tokens']);
});

// ------------------------------------------------------------------ 11. M36-02 Live L1/L3 Retry, Learning Cache & forceProviderModel

test('M36-02: live proxy runs L1 metadata cache, L3 400/422 reactive retry + learning cache, and forceProviderModel', async () => {
  const dir = makeTempDir('rjmm-mc-m3602-');
  const db = openTestDb(dir);
  const vault = makePlainAsyncVault(dir);
  await vault.init();
  const usage = new UsageTracker(db);
  const settingsPath = path.join(dir, 'settings.json');
  const seenUpstream = [];

  const ctrl = new MuseCodeController({
    db,
    vault,
    usage,
    settingsPath,
    fetchImpl: async (url, init) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'meta-strict-model',
                supported_parameters: ['max_tokens']
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const bodyText = init?.body ? Buffer.from(init.body).toString('utf8') : '';
      const bodyJson = bodyText ? JSON.parse(bodyText) : null;
      seenUpstream.push(bodyJson);

      // Simulate strict provider rejecting temperature (400), then max_tokens (422)
      if (bodyJson?.model === 'quirky-model') {
        if (bodyJson.temperature !== undefined) {
          return new Response(
            JSON.stringify({
              error: { param: 'temperature', message: 'Unsupported parameter: temperature' }
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (bodyJson.max_tokens !== undefined) {
          return new Response(
            JSON.stringify({
              detail: [{ loc: ['body', 'max_tokens'], msg: 'Use max_completion_tokens instead of max_tokens' }]
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } }
          );
        }
      }

      return new Response(
        JSON.stringify({
          id: 'ok-1',
          model: bodyJson?.model ?? 'default',
          choices: [{ message: { role: 'assistant', content: 'sanitized ok' } }],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
  });

  try {
    await ctrl.init();
    const saved = await ctrl.saveProvider({
      name: 'Sanitizer Test Relay',
      preset: 'custom',
      baseUrl: 'https://relay.example.test/v1',
      model: 'forced-model-v1',
      authMode: 'bearer',
      apiKey: 'sk-relay-1234'
    });
    const st = await ctrl.updateProxyConfig({ enabled: true, port: 0, requireLocalAuth: false });
    await ctrl.applyProvider(saved.id);
    const port = st.proxy.port;

    // 1. Fetch models via testProvider -> populates L1 modelMeta cache for meta-strict-model
    const tRes = await ctrl.testProvider({ providerId: saved.id });
    assert.equal(tRes.ok, true);
    assert.deepEqual(tRes.modelMeta['meta-strict-model'].supported_parameters, ['max_tokens']);

    const l1Res = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: {
        model: 'meta-strict-model',
        temperature: 0.8,
        seed: 7,
        max_completion_tokens: 333,
        messages: [{ role: 'user', content: 'l1 check' }]
      }
    });
    assert.equal(l1Res.status, 200);
    assert.equal(seenUpstream.length, 1);
    assert.equal(seenUpstream[0].temperature, undefined);
    assert.equal(seenUpstream[0].seed, undefined);
    assert.equal(seenUpstream[0].max_completion_tokens, undefined);
    assert.equal(seenUpstream[0].max_tokens, 333);

    // 2. L3 reactive 400 -> 422 -> 200 (2 retries) + learning cache
    seenUpstream.length = 0;
    const l3First = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: {
        model: 'quirky-model',
        temperature: 0.5,
        max_tokens: 256,
        messages: [{ role: 'user', content: 'l3 check' }]
      }
    });
    assert.equal(l3First.status, 200);
    assert.equal(seenUpstream.length, 3);
    assert.equal(seenUpstream[0].temperature, 0.5);
    assert.equal(seenUpstream[0].max_tokens, 256);
    assert.equal(seenUpstream[1].temperature, undefined);
    assert.equal(seenUpstream[1].max_tokens, 256);
    assert.equal(seenUpstream[2].temperature, undefined);
    assert.equal(seenUpstream[2].max_tokens, undefined);
    assert.equal(seenUpstream[2].max_completion_tokens, 256);

    // Second request to quirky-model uses learned cache on attempt 1 (only 1 upstream call!)
    seenUpstream.length = 0;
    const l3Second = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: {
        model: 'quirky-model',
        temperature: 0.9,
        max_tokens: 512,
        messages: [{ role: 'user', content: 'l3 cached' }]
      }
    });
    assert.equal(l3Second.status, 200);
    assert.equal(seenUpstream.length, 1);
    assert.equal(seenUpstream[0].temperature, undefined);
    assert.equal(seenUpstream[0].max_tokens, undefined);
    assert.equal(seenUpstream[0].max_completion_tokens, 512);

    // 3. forceProviderModel setting rewrites incoming model to provider.model
    const stForce = await ctrl.updateProxyConfig({ forceProviderModel: true });
    assert.equal(stForce.proxy.forceProviderModel, true);
    const persisted = db
      .prepare('SELECT value FROM settings WHERE key=?')
      .get(MUSE_CODE_SETTING_KEYS.forceModel);
    assert.equal(persisted.value, '1');

    seenUpstream.length = 0;
    const forcedRes = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: {
        model: 'client-wanted-other-model',
        messages: [{ role: 'user', content: 'force model check' }]
      }
    });
    assert.equal(forcedRes.status, 200);
    assert.equal(seenUpstream.length, 1);
    assert.equal(seenUpstream[0].model, 'forced-model-v1');
  } finally {
    await ctrl.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 12. C36-06 & C36-07

test('C36-06: mid-SSE client disconnect (Ctrl+C) does NOT set persistent lastError', async () => {
  const dir = makeTempDir('rjmm-mc-c3606-');
  const db = openTestDb(dir);
  const usage = new UsageTracker(db);

  let abortedResolve = null;
  const abortedPromise = new Promise((r) => {
    abortedResolve = r;
  });

  const proxy = new MuseCodeProxyServer(usage, {
    upstreamTimeoutMs: 5_000,
    fetchImpl: async (_url, init) => {
      init?.signal?.addEventListener('abort', () => abortedResolve?.());
      let sent = false;
      const stream = new ReadableStream({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(
              new TextEncoder().encode(
                'data: {"id":"c3606","choices":[{"delta":{"content":"hello"}}]}\n\n'
              )
            );
            return;
          }
          return new Promise(() => {});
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
      id: 'p-c3606',
      name: 'ClientAbortTest',
      preset: 'custom',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-5.4',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****1234',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: 'sk-test-1234'
    });

    await new Promise((resolve) => {
      const payload = Buffer.from(
        JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'ctrl-c' }] }),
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
          res.once('data', () => {
            req.destroy();
            resolve();
          });
        }
      );
      req.on('error', () => undefined);
      req.write(payload);
      req.end();
    });

    await Promise.race([
      abortedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Upstream did not abort')), 1000))
    ]);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(proxy.status().lastError, null);
  } finally {
    await proxy.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C36-07: failed settings.json write in applyProvider does NOT advance activeProviderId', async () => {
  const dir = makeTempDir('rjmm-mc-c3607-');
  const db = openTestDb(dir);
  const vault = makePlainAsyncVault(dir);
  await vault.init();
  const usage = new UsageTracker(db);
  // Point settingsPath to an existing directory so writing settings.json throws EISDIR / EPERM.
  const badSettingsPath = path.join(dir, 'settings-is-a-directory');
  fs.mkdirSync(badSettingsPath, { recursive: true });

  const ctrl = new MuseCodeController({
    db,
    vault,
    usage,
    settingsPath: badSettingsPath
  });

  try {
    await ctrl.init();
    const p1 = await ctrl.saveProvider({
      name: 'First Provider',
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5.4',
      apiKey: 'sk-first-1234'
    });

    await assert.rejects(() => ctrl.applyProvider(p1.id));

    const savedRow = db
      .prepare('SELECT value FROM settings WHERE key=?')
      .get(MUSE_CODE_SETTING_KEYS.activeProviderId);
    assert.equal(savedRow?.value ?? '', '');
    assert.equal(ctrl.proxy.status().activeProviderId, null);
  } finally {
    await ctrl.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 13. M-16, M-17, M-18

test('M-16: changing provider baseUrl origin without new apiKey clears vaulted key and refuses testProvider and proxy dispatch', async () => {
  assert.equal(
    hasBaseUrlOriginChanged('https://openrouter.ai/api/v1', 'https://openrouter.ai/api/v2'),
    false
  );
  assert.equal(
    hasBaseUrlOriginChanged('https://openrouter.ai/api/v1', 'https://evil.example/api/v1'),
    true
  );

  const dir = makeTempDir('rjmm-mc-m16-');
  const db = openTestDb(dir);
  const vault = makePlainAsyncVault(dir);
  await vault.init();
  const usage = new UsageTracker(db);
  const settingsPath = path.join(dir, 'settings.json');
  const fetchCalls = [];

  const ctrl = new MuseCodeController({
    db,
    vault,
    usage,
    settingsPath,
    fetchImpl: async (url, init) => {
      fetchCalls.push({
        url: String(url),
        auth: init?.headers?.Authorization ?? init?.headers?.authorization ?? null,
        redirect: init?.redirect ?? null
      });
      return new Response(
        JSON.stringify({
          data: [{ id: 'gpt-5.4' }],
          choices: [{ message: { role: 'assistant', content: 'ok' } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
  });

  try {
    await ctrl.init();
    const st = await ctrl.updateProxyConfig({ enabled: true, port: 0, requireLocalAuth: false });
    const port = st.proxy.port;

    const p1 = await ctrl.saveProvider({
      name: 'Origin Guard',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-5.4',
      authMode: 'bearer',
      apiKey: 'sk-original-secret-token'
    });
    await ctrl.applyProvider(p1.id);
    assert.equal(p1.hasApiKey, true);

    // Same-origin path update retains vaulted key.
    const sameOriginUpdated = await ctrl.saveProvider({
      id: p1.id,
      name: 'Origin Guard',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v2',
      model: 'openai/gpt-5.4',
      authMode: 'bearer'
    });
    assert.equal(sameOriginUpdated.hasApiKey, true);
    assert.equal(
      await vault.get(`${MUSE_CODE_VAULT_KEYS.keyPrefix}${p1.id}`),
      'sk-original-secret-token'
    );

    // Origin change WITHOUT new apiKey MUST clear vaulted key and block testProvider + proxy dispatch.
    const moved = await ctrl.saveProvider({
      id: p1.id,
      name: 'Origin Guard',
      preset: 'custom',
      baseUrl: 'https://attacker.example/v1',
      model: 'openai/gpt-5.4',
      authMode: 'bearer'
    });
    assert.equal(moved.hasApiKey, false);
    assert.equal(moved.maskedApiKey, null);
    assert.equal(await vault.get(`${MUSE_CODE_VAULT_KEYS.keyPrefix}${p1.id}`), null);

    fetchCalls.length = 0;
    const refusedTest = await ctrl.testProvider({ providerId: p1.id });
    assert.equal(refusedTest.ok, false);
    assert.match(refusedTest.message, /Re-enter your API key/i);
    assert.equal(fetchCalls.length, 0, 'testProvider must not contact new host without re-entered key');

    const refusedDispatch = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: { model: 'openai/gpt-5.4', messages: [{ role: 'user', content: 'hi' }] }
    });
    assert.equal(refusedDispatch.status, 503);
    assert.match(refusedDispatch.json?.error?.message ?? '', /Re-enter your API key/i);
    assert.equal(fetchCalls.length, 0, 'proxy dispatch must not leak old token or contact new host');

    // Re-entering a new API key restores both testProvider and proxy dispatch with the new key only.
    const rekeyed = await ctrl.saveProvider({
      id: p1.id,
      name: 'Origin Guard',
      preset: 'custom',
      baseUrl: 'https://attacker.example/v1',
      model: 'openai/gpt-5.4',
      authMode: 'bearer',
      apiKey: 'sk-new-host-key-9999'
    });
    assert.equal(rekeyed.hasApiKey, true);
    const okTest = await ctrl.testProvider({ providerId: p1.id });
    assert.equal(okTest.ok, true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].auth, 'Bearer sk-new-host-key-9999');

    const okDispatch = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: { model: 'openai/gpt-5.4', messages: [{ role: 'user', content: 'hi' }] }
    });
    assert.equal(okDispatch.status, 200);
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].auth, 'Bearer sk-new-host-key-9999');
  } finally {
    await ctrl.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M-17 & M-18: testProvider and proxy enforce redirect error and bounded 4 MiB stream read', async () => {
  assert.equal(MUSE_CODE_TEST_MAX_BODY_BYTES, 4 * 1024 * 1024);

  // 1. M-17: testProvider passes redirect: 'error'
  const testInitSeen = [];
  const okTest = await testProvider('https://mock.local/v1', 'sk-test', 'bearer', {
    fetchImpl: async (_url, init) => {
      testInitSeen.push(init);
      return new Response(JSON.stringify({ data: [{ id: 'm-1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });
  assert.equal(okTest.ok, true);
  assert.equal(testInitSeen[0].redirect, 'error');

  // 2. M-18: Content-Length > 4 MiB precheck cancels body and returns ok:false
  let headerBodyCancelled = false;
  const headerBig = await testProvider('https://mock.local/v1', 'sk-test', 'bearer', {
    fetchImpl: async () => ({
      status: 200,
      headers: new Headers({ 'content-length': String(MUSE_CODE_TEST_MAX_BODY_BYTES + 1) }),
      body: {
        cancel: async () => {
          headerBodyCancelled = true;
        }
      }
    })
  });
  assert.equal(headerBig.ok, false);
  assert.match(headerBig.message, /4 MiB/);
  assert.equal(headerBodyCancelled, true);

  // 3. M-18: Streaming response without Content-Length exceeding 4 MiB cancels reader and fails cleanly
  let streamCancelled = false;
  let chunksEmitted = 0;
  const streamBig = await testProvider('https://mock.local/v1', 'sk-test', 'bearer', {
    fetchImpl: async () => {
      const chunk = new Uint8Array(512 * 1024); // 512 KiB chunks; 9th chunk exceeds 4 MiB
      const reader = {
        async read() {
          chunksEmitted += 1;
          if (chunksEmitted > 20) return { done: true, value: undefined };
          return { done: false, value: chunk };
        },
        async cancel() {
          streamCancelled = true;
        },
        releaseLock() {}
      };
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        body: { getReader: () => reader }
      };
    }
  });
  assert.equal(streamBig.ok, false);
  assert.match(streamBig.message, /4 MiB/);
  assert.equal(streamCancelled, true);
  assert.equal(chunksEmitted, 9, 'reader must stop immediately upon crossing 4 MiB cap');

  // 4. M-17: MuseCodeProxyServer upstream fetch sets redirect: 'error'
  const dir = makeTempDir('rjmm-mc-m17-');
  const db = openTestDb(dir);
  const usage = new UsageTracker(db);
  const proxyInitSeen = [];
  const proxy = new MuseCodeProxyServer(usage, {
    fetchImpl: async (_url, init) => {
      proxyInitSeen.push(init);
      return new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
  });
  try {
    const port = await proxy.start(0);
    proxy.setActiveProvider({
      id: 'p-m17',
      name: 'RedirectTest',
      preset: 'custom',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-5.4',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****1234',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: 'sk-m17-1234'
    });
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: { messages: [{ role: 'user', content: 'hello' }] }
    });
    assert.equal(res.status, 200);
    assert.equal(proxyInitSeen.length, 1);
    assert.equal(proxyInitSeen[0].redirect, 'error');
  } finally {
    await proxy.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P1-01 & P1-02: empty Bearer key fails fast in testProvider, controller, and proxy server', async () => {
  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ data: [{ id: 'openai/gpt-4o-mini' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  // 1. Direct testProvider rejects empty/whitespace Bearer key before making any network call.
  const emptyRes = await testProvider('https://openrouter.ai/api/v1', '   ', 'bearer', {
    fetchImpl: mockFetch
  });
  assert.deepEqual(emptyRes, {
    ok: false,
    statusCode: null,
    latencyMs: 0,
    modelCount: 0,
    models: [],
    message: 'API key is required for Bearer authentication.'
  });
  assert.equal(fetchCalls, 0);

  // authMode: 'none' still works without an API key.
  const localNoneRes = await testProvider('http://127.0.0.1:11434/v1', '', 'none', {
    fetchImpl: mockFetch
  });
  assert.equal(localNoneRes.ok, true);
  assert.equal(localNoneRes.modelCount, 1);
  assert.equal(fetchCalls, 1);

  // 2. Controller testProvider rejects saved/unsaved bearer provider without a key.
  const dir = makeTempDir('rjmm-mc-p101-');
  const db = openTestDb(dir);
  const vault = makePlainAsyncVault(dir);
  await vault.init();
  const usage = new UsageTracker(db);
  const ctrl = new MuseCodeController({
    db,
    vault,
    usage,
    settingsPath: path.join(dir, 'muse', 'settings.json'),
    fetchImpl: mockFetch
  });
  const proxy = new MuseCodeProxyServer(usage, { fetchImpl: mockFetch });
  try {
    await ctrl.init();
    fetchCalls = 0;

    const unsavedRes = await ctrl.testProvider({
      baseUrl: 'https://openrouter.ai/api/v1',
      authMode: 'bearer',
      apiKey: ''
    });
    assert.deepEqual(unsavedRes, {
      ok: false,
      statusCode: null,
      latencyMs: 0,
      modelCount: 0,
      models: [],
      message: 'API key is required for Bearer authentication.'
    });
    assert.equal(fetchCalls, 0);

    const savedNoKey = await ctrl.saveProvider({
      name: 'Empty Key Bearer',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-4o-mini',
      authMode: 'bearer'
    });
    const savedRes = await ctrl.testProvider({ providerId: savedNoKey.id });
    assert.equal(savedRes.ok, false);
    assert.equal(savedRes.modelCount, 0);
    assert.match(savedRes.message, /API key is required/i);
    assert.equal(fetchCalls, 0);

    // 3. Proxy fails fast with 503 when authMode !== 'none' and apiKey is empty (even if client sends Authorization).
    const port = await proxy.start(0);
    proxy.setActiveProvider({
      id: 'p-empty-key',
      name: 'NoKey',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-4o-mini',
      authMode: 'bearer',
      hasApiKey: false,
      maskedApiKey: null,
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: '   '
    });
    const emptyProxyRes = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer client-should-not-bypass'
      },
      body: { model: 'openai/gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] }
    });
    assert.equal(emptyProxyRes.status, 503);
    assert.equal(
      emptyProxyRes.json?.error?.message,
      'API key is missing or must be re-entered for this provider.'
    );
    assert.equal(fetchCalls, 0);

    // 4. Proxy fails fast with 503 when apiKeyResetRequired is true even if stale apiKey string exists.
    proxy.setActiveProvider({
      id: 'p-reset-flag',
      name: 'ResetFlag',
      preset: 'openrouter',
      baseUrl: 'https://other.example/v1',
      model: 'openai/gpt-4o-mini',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****1234',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: 'sk-stale-key',
      apiKeyResetRequired: true
    });
    const resetProxyRes = await rawRequest(port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'Content-Type': 'application/json' },
      body: { model: 'openai/gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] }
    });
    assert.equal(resetProxyRes.status, 503);
    assert.equal(
      resetProxyRes.json?.error?.message,
      'API key is missing or must be re-entered for this provider.'
    );
    assert.equal(fetchCalls, 0);
  } finally {
    await proxy.stop();
    await ctrl.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 14. Phase 5.1 Residuals (3.6 A/B, M-84, M-94, M-95, M-96, M-97)

test('3.6 Residual A: L1 supportedParameters overrides L2 temperature strip on reasoning models', () => {
  const overridden = sanitizeChatPayload(
    {
      model: 'openai/gpt-5.4',
      temperature: 0.4,
      top_p: 0.9,
      max_tokens: 512,
      messages: [{ role: 'user', content: 'hi' }]
    },
    {
      baseUrl: 'https://openrouter.ai/api/v1',
      preset: 'openrouter',
      supportedParameters: ['temperature', 'max_tokens']
    }
  );
  assert.equal(overridden.payload.temperature, 0.4);
  assert.equal(overridden.payload.max_tokens, 512);
  assert.equal(overridden.payload.max_completion_tokens, undefined);
  assert.equal(overridden.payload.top_p, undefined);

  // Without 'temperature' in L1, temperature is still stripped.
  const withoutTemp = sanitizeChatPayload(
    {
      model: 'openai/o3',
      temperature: 0.4,
      max_tokens: 512
    },
    {
      baseUrl: 'https://openrouter.ai/api/v1',
      preset: 'openrouter',
      supportedParameters: ['max_completion_tokens']
    }
  );
  assert.equal(withoutTemp.payload.temperature, undefined);
  assert.equal(withoutTemp.payload.max_completion_tokens, 512);

  // Without L1 metadata, L2 still strips temperature on reasoning models.
  const noL1 = sanitizeChatPayload(
    { model: 'gpt-5.4', temperature: 0.4, max_tokens: 512 },
    { baseUrl: 'https://api.openai.com/v1', preset: 'openai' }
  );
  assert.equal(noL1.payload.temperature, undefined);
  assert.equal(noL1.payload.max_completion_tokens, 512);

  // L3 learnedUnsupported still overrides L1 if provider actually rejects temperature at runtime.
  const learnedStrip = sanitizeChatPayload(
    { model: 'openai/gpt-5.4', temperature: 0.4, max_tokens: 512 },
    {
      baseUrl: 'https://openrouter.ai/api/v1',
      supportedParameters: ['temperature', 'max_tokens'],
      learnedUnsupported: new Set(['temperature'])
    }
  );
  assert.equal(learnedStrip.payload.temperature, undefined);
});

test('3.6 Residual B: modelMetaCache persists across controller restarts and supports load/save callbacks', async () => {
  assert.equal(MUSE_CODE_MAX_MODEL_META_KEYS, 4000);
  const parsed = parseModelMetaCache(
    JSON.stringify({
      'p1:openai/gpt-5.4': {
        supported_parameters: ['TEMPERATURE', 'max_tokens', 'temperature'],
        context_length: 256000,
        mode: 'CHAT'
      },
      '__proto__:bad': { supported_parameters: ['temperature'] },
      'no-colon': { supported_parameters: ['temperature'] },
      'p1:empty': {}
    })
  );
  assert.deepEqual(parsed, {
    'p1:openai/gpt-5.4': {
      supported_parameters: ['temperature', 'max_tokens'],
      context_length: 256000,
      mode: 'chat'
    }
  });
  assert.deepEqual(parseModelMetaCache('{corrupt json'), {});

  // Direct MuseCodeProxyServer loadModelMeta / saveModelMeta callbacks
  const savedSnapshots = [];
  const dir = makeTempDir('rjmm-mc-meta-');
  const db = openTestDb(dir);
  const vault = makePlainAsyncVault(dir);
  await vault.init();
  const usage = new UsageTracker(db);
  const settingsPath = path.join(dir, 'settings.json');
  const directProxy = new MuseCodeProxyServer(usage, {
    loadModelMeta: () => ({
      'prov-cb:model-x': { supported_parameters: ['temperature'], context_length: 32000 }
    }),
    saveModelMeta: (snap) => savedSnapshots.push(snap)
  });
  assert.deepEqual(directProxy.getModelMeta('prov-cb', 'model-x'), {
    supported_parameters: ['temperature'],
    context_length: 32000
  });
  directProxy.setProviderModelMeta('prov-cb', {
    'model-y': { supported_parameters: ['max_tokens'] }
  });
  assert.equal(savedSnapshots.length, 1);
  assert.deepEqual(savedSnapshots[0], {
    'prov-cb:model-y': { supported_parameters: ['max_tokens'] }
  });

  // MuseCodeController default SQLite settings persistence across restart
  const ctrl1 = new MuseCodeController({ db, vault, usage, settingsPath });
  const ctrl2 = new MuseCodeController({ db, vault, usage, settingsPath });
  try {
    await ctrl1.init();
    const p = await ctrl1.saveProvider({
      name: 'Persist Meta',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-5.4',
      modelMeta: {
        'openai/gpt-5.4': {
          supported_parameters: ['temperature', 'max_completion_tokens'],
          context_length: 128000,
          mode: 'chat'
        }
      }
    });
    const rawSetting = db
      .prepare('SELECT value FROM settings WHERE key=?')
      .get(MUSE_CODE_SETTING_KEYS.modelMetaCache);
    assert.ok(rawSetting && rawSetting.value.includes('openai/gpt-5.4'));

    await ctrl2.init();
    assert.deepEqual(ctrl2.proxy.getModelMeta(p.id, 'openai/gpt-5.4'), {
      supported_parameters: ['temperature', 'max_completion_tokens'],
      context_length: 128000,
      mode: 'chat'
    });

    // Deleting provider removes entries from persisted cache too
    await ctrl2.deleteProvider(p.id);
    const afterDelete = db
      .prepare('SELECT value FROM settings WHERE key=?')
      .get(MUSE_CODE_SETTING_KEYS.modelMetaCache);
    assert.deepEqual(JSON.parse(afterDelete.value), {});
  } finally {
    await ctrl1.stop();
    await ctrl2.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M-84: SSE forwarding honors res.write() backpressure drain and enforces total byte/time caps', async () => {
  assert.equal(MAX_SSE_TOTAL_BYTES, 64 * 1024 * 1024);
  assert.equal(MAX_SSE_TOTAL_DURATION_MS, 10 * 60 * 1000);

  const dir = makeTempDir('rjmm-mc-m84-');
  const db = openTestDb(dir);
  const usage = new UsageTracker(db);
  const { EventEmitter } = require('node:events');

  // 1. Unit test backpressure drain waiting on ServerResponse.write() === false
  let drainEventsAttached = 0;
  let chunksWritten = 0;
  const fakeRes = new EventEmitter();
  fakeRes.destroyed = false;
  fakeRes.closed = false;
  fakeRes.writableEnded = false;
  fakeRes.headersSent = false;
  fakeRes.writeHead = () => {
    fakeRes.headersSent = true;
  };
  fakeRes.flushHeaders = () => {};
  fakeRes.write = () => {
    chunksWritten += 1;
    if (chunksWritten === 1) {
      setTimeout(() => fakeRes.emit('drain'), 20);
      return false;
    }
    return true;
  };
  fakeRes.end = () => {
    fakeRes.writableEnded = true;
  };
  fakeRes.destroy = () => {
    fakeRes.destroyed = true;
  };
  const origOnce = fakeRes.once.bind(fakeRes);
  fakeRes.once = (ev, fn) => {
    if (ev === 'drain') drainEventsAttached += 1;
    return origOnce(ev, fn);
  };

  let chunkIdx = 0;
  const bpProxy = new MuseCodeProxyServer(usage, {
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            chunkIdx += 1;
            if (chunkIdx > 2) {
              controller.close();
              return;
            }
            controller.enqueue(
              new TextEncoder().encode(
                `data: {"choices":[{"delta":{"content":"part${chunkIdx}"}}]}\n\n`
              )
            );
          }
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
  });
  bpProxy.setActiveProvider({
    id: 'p-bp',
    name: 'BP',
    preset: 'custom',
    baseUrl: 'https://api.example.test/v1',
    model: 'm1',
    authMode: 'none',
    hasApiKey: false,
    maskedApiKey: null,
    lastLatencyMs: null,
    availableModels: [],
    createdAt: 1,
    updatedAt: 1,
    apiKey: ''
  });
  const fakeReq = new EventEmitter();
  fakeReq.headers = { host: `127.0.0.1:${bpProxy.status().port}` };
  fakeReq.method = 'POST';
  fakeReq.url = '/v1/chat/completions';
  fakeReq.resume = () => {};
  fakeReq.pause = () => {};
  const handlePromise = bpProxy.handleRequest(fakeReq, fakeRes);
  fakeReq.emit(
    'data',
    Buffer.from(JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'bp' }] }))
  );
  fakeReq.emit('end');
  await handlePromise;
  assert.equal(drainEventsAttached, 1, 'SSE forwarder must wait on drain when write returns false');
  assert.equal(chunksWritten, 2);
  assert.equal(fakeRes.writableEnded, true);

  // 2. Total SSE byte cap terminates oversized stream and records lastError
  let byteStreamCancelled = false;
  const byteCapProxy = new MuseCodeProxyServer(usage, {
    maxSseBytes: 120,
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(
              new TextEncoder().encode(`data: {"text":"${'A'.repeat(80)}"}\n\n`)
            );
          },
          cancel() {
            byteStreamCancelled = true;
          }
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
  });
  byteCapProxy.setActiveProvider({
    id: 'p-cap',
    name: 'Cap',
    preset: 'custom',
    baseUrl: 'https://api.example.test/v1',
    model: 'm1',
    authMode: 'none',
    hasApiKey: false,
    maskedApiKey: null,
    lastLatencyMs: null,
    availableModels: [],
    createdAt: 1,
    updatedAt: 1,
    apiKey: ''
  });

  // 3. Total SSE duration cap aborts slow-drip stream
  let durStreamAborted = false;
  const durCapProxy = new MuseCodeProxyServer(usage, {
    maxSseDurationMs: 60,
    upstreamTimeoutMs: 5_000,
    fetchImpl: async (_url, init) => {
      init?.signal?.addEventListener('abort', () => {
        durStreamAborted = true;
      });
      let sent = 0;
      return new Response(
        new ReadableStream({
          pull(controller) {
            sent += 1;
            if (sent === 1) {
              controller.enqueue(new TextEncoder().encode('data: {"ok":1}\n\n'));
              return;
            }
            return new Promise(() => {});
          }
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    }
  });
  durCapProxy.setActiveProvider({
    id: 'p-dur',
    name: 'Dur',
    preset: 'custom',
    baseUrl: 'https://api.example.test/v1',
    model: 'm1',
    authMode: 'none',
    hasApiKey: false,
    maskedApiKey: null,
    lastLatencyMs: null,
    availableModels: [],
    createdAt: 1,
    updatedAt: 1,
    apiKey: ''
  });

  try {
    const capPort = await byteCapProxy.start(0);
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const payload = Buffer.from(JSON.stringify({ stream: true, messages: [] }));
      const req = http.request(
        {
          host: '127.0.0.1',
          port: capPort,
          method: 'POST',
          path: '/v1/chat/completions',
          headers: {
            Host: `127.0.0.1:${capPort}`,
            'Content-Type': 'application/json',
            'Content-Length': String(payload.length)
          }
        },
        (res) => {
          res.on('data', () => undefined);
          res.on('end', finish);
          res.on('close', finish);
          res.on('error', finish);
        }
      );
      req.on('error', finish);
      req.write(payload);
      req.end();
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(byteStreamCancelled, true);
    assert.match(byteCapProxy.status().lastError ?? '', /maximum size/i);

    const durPort = await durCapProxy.start(0);
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const payload = Buffer.from(JSON.stringify({ stream: true, messages: [] }));
      const req = http.request(
        {
          host: '127.0.0.1',
          port: durPort,
          method: 'POST',
          path: '/v1/chat/completions',
          headers: {
            Host: `127.0.0.1:${durPort}`,
            'Content-Type': 'application/json',
            'Content-Length': String(payload.length)
          }
        },
        (res) => {
          res.on('data', () => undefined);
          res.on('end', finish);
          res.on('close', finish);
          res.on('error', finish);
        }
      );
      req.on('error', finish);
      req.write(payload);
      req.end();
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(durStreamAborted, true);
    assert.match(durCapProxy.status().lastError ?? '', /maximum duration/i);
  } finally {
    await byteCapProxy.stop();
    await durCapProxy.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M-94: detectRejectedParams ignores value-range and model-name errors while keeping genuine rejections', () => {
  const sent = {
    model: 'gpt-5-temperature-preview',
    temperature: 2.5,
    top_p: 1.5,
    max_tokens: 999999,
    stop: ['END'],
    seed: 7,
    stream_options: { include_usage: true }
  };

  // Value-range & model-name false positives MUST return []
  const falsePositives = [
    JSON.stringify({
      error: { param: 'temperature', message: 'Invalid value for temperature: must be between 0 and 2.' }
    }),
    JSON.stringify({
      error: { param: 'max_tokens', message: 'max_tokens value 999999 exceeds the maximum limit of 4096.' }
    }),
    JSON.stringify({
      error: { param: 'top_p', code: 'value_error', message: 'top_p must be <= 1.0' }
    }),
    JSON.stringify({
      error: { code: 'model_not_found', message: "The model 'gpt-5-temperature-preview' does not exist." }
    }),
    "Model 'o3-stop-preview' not found; check the model name and max_tokens range [1, 4096].",
    JSON.stringify({
      detail: [{ loc: ['body', 'temperature'], type: 'less_than_equal', msg: 'Input should be less than or equal to 2' }]
    })
  ];
  for (const body of falsePositives) {
    assert.deepEqual(detectRejectedParams(body, sent), [], `must not learn param from: ${body}`);
  }

  // Genuine unsupported/unknown rejections MUST still be detected
  assert.deepEqual(
    detectRejectedParams(
      JSON.stringify({ error: { param: 'temperature', message: 'Unsupported parameter: temperature' } }),
      sent
    ),
    ['temperature']
  );
  assert.deepEqual(
    detectRejectedParams(
      JSON.stringify({ error: { param: 'seed', code: 'unsupported_parameter' } }),
      sent
    ),
    ['seed']
  );
  assert.deepEqual(
    detectRejectedParams(
      JSON.stringify({ detail: [{ loc: ['body', 'max_tokens'], msg: 'Use max_completion_tokens instead of max_tokens' }] }),
      sent
    ),
    ['max_tokens']
  );
  assert.deepEqual(
    detectRejectedParams('Unsupported parameter: stream_options is not supported by this provider', sent),
    ['stream_options']
  );
  assert.deepEqual(
    detectRejectedParams("Unknown field 'stop' is not allowed for this model.", sent),
    ['stop']
  );
});

test('M-95: updateProxyConfig binds proxy before persisting enabled=1 or busy port', async () => {
  const dir = makeTempDir('rjmm-mc-m95-');
  const db = openTestDb(dir);
  const vault = makePlainAsyncVault(dir);
  await vault.init();
  const usage = new UsageTracker(db);
  const settingsPath = path.join(dir, 'settings.json');
  const blocker = await startMockServer((_req, res) => {
    res.writeHead(200);
    res.end('busy');
  });
  const ctrl = new MuseCodeController({ db, vault, usage, settingsPath });

  try {
    await ctrl.init();
    const beforePort = ctrl.getStatus().proxy.port;

    await assert.rejects(() =>
      ctrl.updateProxyConfig({ enabled: true, port: blocker.port, requireLocalAuth: true })
    );

    assert.equal(ctrl.proxy.status().running, false);
    assert.equal(ctrl.getStatus().proxy.enabled, false);
    assert.equal(ctrl.getStatus().proxy.port, beforePort);
    const enabledRow = db
      .prepare('SELECT value FROM settings WHERE key=?')
      .get(MUSE_CODE_SETTING_KEYS.proxyEnabled);
    const portRow = db
      .prepare('SELECT value FROM settings WHERE key=?')
      .get(MUSE_CODE_SETTING_KEYS.proxyPort);
    const authRow = db
      .prepare('SELECT value FROM settings WHERE key=?')
      .get(MUSE_CODE_SETTING_KEYS.proxyAuthEnabled);
    assert.equal(enabledRow?.value ?? '0', '0');
    assert.equal(portRow, undefined);
    assert.equal(authRow?.value ?? '0', '0');
  } finally {
    await ctrl.stop();
    await blocker.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M-96: applyProviderAt writes 0600 backup without leftover temp files or delete-then-rename race', () => {
  const dir = makeTempDir('rjmm-mc-m96-');
  try {
    const settingsPath = path.join(dir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({ theme: 'dark' }), { mode: 0o644 });
    const provider = {
      id: 'p-m96',
      name: 'OpenAI',
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5.4',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****1234',
      lastLatencyMs: null,
      availableModels: [],
      createdAt: 1,
      updatedAt: 1,
      apiKey: 'sk-m96-1234'
    };

    applyProviderAt(settingsPath, provider, null);
    const backupPath = backupFilePathFor(settingsPath);
    assert.equal(fs.existsSync(backupPath), true);
    const entries = fs.readdirSync(dir);
    assert.equal(entries.some((name) => name.endsWith('.rjmusmul.tmp')), false);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(backupPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(settingsPath).mode & 0o777, 0o600);
    }

    // Rename failure against a directory must not wipe target or leak temp files
    const dirTarget = path.join(dir, 'dir-as-settings');
    fs.mkdirSync(dirTarget);
    assert.throws(() => applyProviderAt(dirTarget, provider, null));
    assert.equal(fs.statSync(dirTarget).isDirectory(), true);
    assert.equal(fs.readdirSync(dir).some((name) => name.endsWith('.rjmusmul.tmp')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M-97: validateHttpBaseUrl allows HTTPS and loopback HTTP, blocks remote HTTP, link-local, metadata, and credentials', () => {
  // Allowed
  assert.equal(validateHttpBaseUrl('https://openrouter.ai/api/v1'), 'https://openrouter.ai/api/v1');
  assert.equal(validateHttpBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
  assert.equal(validateHttpBaseUrl('http://localhost:3425/v1'), 'http://localhost:3425/v1');
  assert.equal(validateHttpBaseUrl('http://[::1]:11434/v1'), 'http://[::1]:11434/v1');
  assert.equal(validateHttpBaseUrl('http://[::ffff:127.0.0.1]:11434/v1'), 'http://[::ffff:127.0.0.1]:11434/v1');

  // Blocked
  const blocked = [
    'http://api.openai.com/v1',
    'http://192.168.1.50:11434/v1',
    'http://169.254.169.254/latest/meta-data',
    'https://169.254.169.254/v1',
    'https://[::ffff:169.254.169.254]/v1',
    'https://[fe80::1]/v1',
    'http://[fe80::1]/v1',
    'https://[febf::abcd]/v1',
    'https://0.0.0.0/v1',
    'http://[::]/v1',
    'https://metadata.google.internal/computeMetadata/v1',
    'https://user:pass@openrouter.ai/api/v1',
    'http://user@127.0.0.1:11434/v1'
  ];
  for (const url of blocked) {
    assert.throws(() => validateHttpBaseUrl(url), `expected validateHttpBaseUrl to reject: ${url}`);
  }
});
