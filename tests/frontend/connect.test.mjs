import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ShimDocument } from './_dom_shim.mjs';

const INDEX_HTML = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
const BODY_MATCH = INDEX_HTML.match(/<body>([\s\S]*)<\/body>/i);
const BODY_HTML = BODY_MATCH ? BODY_MATCH[1] : '';

const SAMPLE_PRESETS = [
  { preset: 'magpie', label: 'Local Magpie', defaultName: 'Magpie Local Gateway', baseUrl: 'http://127.0.0.1:3425/v1', authMode: 'none', defaultModel: '', hint: 'Zero-config local gateway.' },
  { preset: 'openrouter', label: 'OpenRouter', defaultName: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', authMode: 'bearer', defaultModel: 'google/gemini-2.5-pro', hint: 'Multi-provider router.' },
  { preset: 'gemini', label: 'Gemini OpenAI-Compat', defaultName: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', authMode: 'bearer', defaultModel: 'gemini-2.5-pro', hint: 'Google AI Studio.' },
  { preset: 'openai', label: 'OpenAI / GPT', defaultName: 'OpenAI', baseUrl: 'https://api.openai.com/v1', authMode: 'bearer', defaultModel: 'gpt-4.1', hint: 'OpenAI API.' },
  { preset: 'claude', label: 'Claude (Compat Gateway)', defaultName: 'Claude (OpenRouter)', baseUrl: 'https://openrouter.ai/api/v1', authMode: 'bearer', defaultModel: 'anthropic/claude-sonnet-4', hint: 'Via OpenRouter.' },
  { preset: 'deepseek', label: 'DeepSeek', defaultName: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', authMode: 'bearer', defaultModel: 'deepseek-chat', hint: 'DeepSeek API.' },
  { preset: 'custom', label: 'Custom Relay / Local', defaultName: 'Custom API', baseUrl: '', authMode: 'bearer', defaultModel: '', hint: 'Custom relay.' }
];

function setupConnectEnv() {
  const doc = new ShimDocument();
  doc.body.innerHTML = BODY_HTML;

  const calls = [];
  const listeners = new Map();

  const apiState = {
    enabled: false,
    port: 47821,
    access: 'local',
    tunnelMode: 'off',
    tunnelHostname: '',
    listening: false,
    localUrl: null,
    lanUrls: [],
    urls: [],
    error: null,
    suggestedPort: null,
    instanceId: 'inst-1',
    tunnel: { state: 'off', progress: null, url: null, error: null, since: null, attempt: 0, hasToken: false },
    keys: [
      { id: 'k1', name: 'Cursor Key', scope: 'generate', prefix: 'msk_abcd', createdAt: 1700000000000, lastUsedAt: 1700001000000, revokedAt: null }
    ],
    oauth: {
      clients: [
        { id: 'oc1', name: 'Claude Desktop', scope: ['read', 'generate'], createdAt: 1700000000000, lastUsedAt: 1700002000000, activeTokens: 2 }
      ],
      pending: [
        { id: 'cons1', clientName: 'MCP Inspector', redirectHost: '127.0.0.1', scopes: ['read', 'staff'], pairing: '482910', expiresAt: 1700009000000, triesLeft: 5 }
      ]
    },
    waitsInFlight: 0
  };

  const recentReqs = Array.from({ length: 30 }, (_, idx) => ({
    seq: idx + 1,
    ts: 1700000000000 + idx * 1000,
    keyName: 'Cursor Key',
    method: idx % 2 === 0 ? 'GET' : 'POST',
    route: idx % 2 === 0 ? '/v1/status' : '/mcp',
    status: idx === 2 ? 401 : 200,
    durationMs: 12 + idx,
    code: null,
    ipMasked: '127.0.0.1',
    via: 'local'
  }));

  const providers = [
    {
      id: 'p1',
      name: 'OpenRouter Main',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'google/gemini-2.5-pro',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****9999',
      lastLatencyMs: 142,
      availableModels: ['google/gemini-2.5-pro', 'openai/gpt-4.1'],
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    }
  ];

  const mcState = {
    cliInstalled: true,
    cliPath: 'C:\\Users\\test\\.local\\bin\\muse.exe',
    settingsPath: 'C:\\Users\\test\\.config\\muse\\settings.json',
    settingsExists: true,
    hasBackup: true,
    backupPath: 'C:\\Users\\test\\.config\\muse\\settings.json.rjmusmul.bak',
    activeProviderId: 'p1',
    currentBaseUrl: 'http://127.0.0.1:18421/v1',
    currentAuth: 'Bearer ****1234',
    currentModel: 'google/gemini-2.5-pro',
    usingProxy: true,
    proxy: {
      enabled: false,
      running: false,
      port: 18421,
      baseUrl: 'http://127.0.0.1:18421/v1',
      requireLocalAuth: false,
      hasLocalToken: false,
      activeProviderId: 'p1',
      activeProviderName: 'OpenRouter Main',
      activeModel: 'google/gemini-2.5-pro',
      requestsHandled: 14,
      lastError: null
    }
  };

  function buildUsageSummary(range) {
    return {
      range,
      dayCount: 2,
      hasHourlyData: range === '24h',
      hourlyFallbackUsed: false,
      museTotalTurns: 12,
      museEstimatedInputTokens: 4000,
      museEstimatedOutputTokens: 8000,
      museEstimatedTotalTokens: 12000,
      museTotalQuotaDeltaPercent: 18,
      byokTotalRequests: 5,
      byokExactRequests: 4,
      byokInputTokens: 3000,
      byokOutputTokens: 2000,
      byokTotalTokens: 5000,
      museRows: [
        { accountId: 'acc1', alias: 'Noah', turns: 12, estimatedInputTokens: 4000, estimatedOutputTokens: 8000, estimatedTotalTokens: 12000, quotaDeltaPercent: 18 }
      ],
      byokRows: [
        { key: 'muse_code::p1::google/gemini-2.5-pro', source: 'muse_code', providerId: 'p1', providerName: 'OpenRouter Main', model: 'google/gemini-2.5-pro', requests: 5, inputTokens: 3000, outputTokens: 2000, totalTokens: 5000, exactRequests: 4 }
      ],
      hourlySeries: Array.from({ length: 24 }, (_, h) => ({
        hourStartMs: 1700000000000 + h * 3600000,
        label: `${String(h).padStart(2, '0')}:00`,
        museEstimatedTokens: h === 23 ? 1200 : 200,
        byokTokens: h === 23 ? 800 : 100
      })),
      dailySeries: [
        { date: '2026-12-26', museEstimatedTokens: 5000, byokTokens: 2000, museTurns: 5, byokRequests: 2 },
        { date: '2026-12-27', museEstimatedTokens: 7000, byokTokens: 3000, museTurns: 7, byokRequests: 3 }
      ]
    };
  }

  const bridge = {
    getAppStatus: async () => ({
      version: '0.1.0-dev.0',
      platform: 'win32',
      dataDir: 'C:\\Users\\test\\AppData\\Local\\.rjmusmul',
      dbSchemaVersion: 6,
      dbMode: 'WAL',
      vault: { level: 'os', backend: 'dpapi', unreadable: 0, entryCount: 4 },
      routeLabel: 'Blocked',
      routePhase: 'off',
      activeViews: 1,
      maxViews: 8
    }),
    setOverlayOpen: async () => true,
    setRoute: async (r) => r,
    studio: {
      getSnapshot: async () => ({
        jobs: [],
        batches: [],
        chains: [],
        counts: { unfinished: 0, review: 0, failedUnseen: 0, running: 0, assets: 0 },
        diskState: 'ok',
        diskFreeBytes: 64 * 1024 ** 3,
        compat: 'ok',
        busyConversations: {},
        rev: 1
      })
    },
    api: {
      getStatus: async () => structuredClone(apiState),
      updateConfig: async (patch) => {
        calls.push(['api:updateConfig', patch]);
        Object.assign(apiState, patch);
        apiState.listening = Boolean(apiState.enabled);
        apiState.localUrl = apiState.listening ? `http://127.0.0.1:${apiState.port}` : null;
        apiState.urls = apiState.localUrl ? [apiState.localUrl] : [];
        return structuredClone(apiState);
      },
      listKeys: async () => structuredClone(apiState.keys),
      createKey: async (name, scope) => {
        calls.push(['api:createKey', name, scope]);
        const key = { id: 'k2', name, scope, prefix: 'msk_new1', createdAt: 1700005000000, lastUsedAt: null, revokedAt: null };
        apiState.keys.unshift(key);
        return { key, token: 'msk_new1_secret_token_value' };
      },
      revokeKey: async (id) => {
        calls.push(['api:revokeKey', id]);
        const found = apiState.keys.find((k) => k.id === id);
        if (found) found.revokedAt = 1700006000000;
        return structuredClone(apiState);
      },
      recentRequests: async (limit) => {
        calls.push(['api:recentRequests', limit]);
        return recentReqs.slice(0, limit || 50);
      },
      listOAuthClients: async () => structuredClone(apiState.oauth.clients),
      revokeOAuthClient: async (id) => {
        calls.push(['api:revokeOAuthClient', id]);
        apiState.oauth.clients = apiState.oauth.clients.filter((c) => c.id !== id);
        return structuredClone(apiState);
      },
      pendingConsents: async () => structuredClone(apiState.oauth.pending),
      getTunnelStatus: async () => structuredClone(apiState.tunnel),
      setTunnelToken: async (token) => {
        calls.push(['api:setTunnelToken', token.length]);
        apiState.tunnel.hasToken = true;
        return structuredClone(apiState);
      },
      clearTunnelToken: async () => {
        calls.push(['api:clearTunnelToken']);
        apiState.tunnel.hasToken = false;
        return structuredClone(apiState);
      },
      retryTunnel: async () => {
        calls.push(['api:retryTunnel']);
        return structuredClone(apiState);
      }
    },
    museCode: {
      getStatus: async () => structuredClone(mcState),
      listPresets: async () => structuredClone(SAMPLE_PRESETS),
      listProviders: async () => structuredClone(providers),
      saveProvider: async (input) => {
        calls.push(['museCode:saveProvider', input]);
        const rec = {
          id: input.id || 'p2',
          name: input.name,
          preset: input.preset || 'custom',
          baseUrl: input.baseUrl,
          model: input.model || '',
          authMode: input.authMode || 'bearer',
          hasApiKey: Boolean(input.apiKey),
          maskedApiKey: input.apiKey ? '****0000' : null,
          lastLatencyMs: null,
          availableModels: [],
          createdAt: 1700007000000,
          updatedAt: 1700007000000
        };
        const idx = providers.findIndex((p) => p.id === rec.id);
        if (idx >= 0) providers[idx] = rec;
        else providers.push(rec);
        return rec;
      },
      deleteProvider: async (id) => {
        calls.push(['museCode:deleteProvider', id]);
        const idx = providers.findIndex((p) => p.id === id);
        if (idx >= 0) providers.splice(idx, 1);
        return true;
      },
      applyProvider: async (id) => {
        calls.push(['museCode:applyProvider', id]);
        mcState.activeProviderId = id || 'official';
        return structuredClone(mcState);
      },
      restoreBackup: async () => {
        calls.push(['museCode:restoreBackup']);
        return structuredClone(mcState);
      },
      testProvider: async (input) => {
        calls.push(['museCode:testProvider', input]);
        return { ok: true, latencyMs: 88, statusCode: 200, models: ['google/gemini-2.5-pro'], message: 'Connected (88ms), loaded 1 model.' };
      },
      updateProxyConfig: async (patch) => {
        calls.push(['museCode:updateProxyConfig', patch]);
        if (patch.enabled !== undefined) {
          mcState.proxy.enabled = patch.enabled;
          mcState.proxy.running = patch.enabled;
        }
        if (patch.port !== undefined) {
          mcState.proxy.port = patch.port;
          mcState.proxy.baseUrl = `http://127.0.0.1:${patch.port}/v1`;
        }
        if (patch.requireLocalAuth !== undefined) {
          mcState.proxy.requireLocalAuth = patch.requireLocalAuth;
          mcState.proxy.hasLocalToken = patch.requireLocalAuth;
        }
        return structuredClone(mcState);
      }
    },
    usage: {
      getSummary: async (range = '7d') => {
        calls.push(['usage:getSummary', range]);
        return buildUsageSummary(range);
      },
      getLedger: async () => ({ version: 1, updatedAtMs: 1700000000000, days: [], hours: [] }),
      exportCsv: async (range) => {
        calls.push(['usage:exportCsv', range]);
        return 'category,source,name\nmuse_account,muse_web,Noah';
      },
      exportJson: async (range) => {
        calls.push(['usage:exportJson', range]);
        return JSON.stringify({ range });
      },
      reset: async (scope) => {
        calls.push(['usage:reset', scope]);
        return { ok: true };
      }
    },
    windowControls: {
      minimize: async () => {},
      maximizeOrRestore: async () => false,
      close: async () => {}
    },
    on: (ch, fn) => {
      if (!listeners.has(ch)) listeners.set(ch, new Set());
      listeners.get(ch).add(fn);
      return () => listeners.get(ch)?.delete(fn);
    }
  };

  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    rjMusmul: bridge
  };
  globalThis.rjMusmul = bridge;

  return { doc, calls, listeners, apiState, mcState };
}

test('Connect page Agent API tab: server toggle, key creation + one-time token, OAuth pairing code, tunnel controls, and docked pagination', async () => {
  const { doc, calls, listeners } = setupConnectEnv();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // Verify push channel subscriptions for Connect
  assert.ok(listeners.get('rjmm:apiChanged')?.size >= 1);
  assert.ok(listeners.get('rjmm:museCodeChanged')?.size >= 1);
  assert.ok(listeners.get('rjmm:usageChanged')?.size >= 1);

  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Connect');
  assert.ok(doc.getElementById('connectApiEnableSwitch'));
  assert.ok(doc.getElementById('connectOAuthPendingRegion').textContent.includes('482910'));
  assert.ok(doc.getElementById('connectOAuthPendingRegion').textContent.includes('MCP Inspector'));

  // Docked pagination renders for 30 requests (25 per page -> 2 pages)
  const pagHost = doc.getElementById('connectApiReqPagination');
  assert.ok(pagHost);
  assert.equal(pagHost.hidden, false);
  assert.ok(pagHost.textContent.includes('Showing 1-25 of 30'));

  // Toggle Agent API enable switch
  const enableSw = doc.getElementById('connectApiEnableSwitch');
  enableSw.checked = true;
  enableSw.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some(([fn, arg]) => fn === 'api:updateConfig' && arg?.enabled === true));
  assert.ok(doc.getElementById('connectApiStatusBadge').textContent.includes('Listening'));

  // Create API key via modal -> opens one-time token modal
  doc.getElementById('connectCreateKeyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  const keyNameInp = doc.getElementById('connectKeyNameInput');
  assert.ok(keyNameInp);
  keyNameInp.value = 'CI Agent';
  const submitBtn = doc.querySelector('.rc-modal-footer .btn--primary');
  submitBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 50));

  assert.ok(calls.some(([fn, name]) => fn === 'api:createKey' && name === 'CI Agent'));
  const tokenInp = doc.getElementById('connectCreatedTokenInput');
  assert.ok(tokenInp, 'Expected one-time token reveal modal');
  assert.equal(tokenInp.value, 'msk_new1_secret_token_value');

  // Switch tunnel mode to named -> token controls appear
  const closeDoneBtn = doc.querySelector('.connect-modal-inline-actions .btn');
  closeDoneBtn?.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));

  const tunSel = doc.getElementById('connectTunnelModeSelect');
  tunSel.value = 'named';
  tunSel.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some(([fn, arg]) => fn === 'api:updateConfig' && arg?.tunnelMode === 'named'));
  assert.ok(doc.getElementById('connectTunnelSetTokenBtn'));
});

test('Connect page Muse Code Proxy tab: 7 presets, proxy toggle + local bearer auth (R-04), provider test/apply/save', async () => {
  const { doc, calls } = setupConnectEnv();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');

  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 20));

  doc.getElementById('connectTab_proxy').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));

  const presetBtns = doc.querySelectorAll('#connectMcPresetGrid .connect-preset-btn');
  assert.equal(presetBtns.length, 7, 'Must render all 7 Muse Code presets');

  // Toggle proxy on and require local bearer auth (R-04)
  const proxySw = doc.getElementById('connectMcProxyEnableSwitch');
  proxySw.checked = true;
  proxySw.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some(([fn, arg]) => fn === 'museCode:updateProxyConfig' && arg?.enabled === true));

  const authSw = doc.getElementById('connectMcProxyAuthSwitch');
  authSw.checked = true;
  authSw.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    calls.some(([fn, arg]) => fn === 'museCode:updateProxyConfig' && arg?.requireLocalAuth === true)
  );

  // Test existing provider
  const testBtn = doc.querySelector('[data-test-provider-id="p1"]');
  assert.ok(testBtn);
  testBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(calls.some(([fn, arg]) => fn === 'museCode:testProvider' && arg?.providerId === 'p1'));

  // Click DeepSeek preset -> opens pre-filled provider modal -> save
  const dsPreset = doc.querySelector('[data-preset-kind="deepseek"]');
  dsPreset.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(doc.getElementById('mcProvBaseUrlInput').value, 'https://api.deepseek.com/v1');
  const saveBtn = doc.querySelector('.rc-modal-footer .btn--primary');
  saveBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(calls.some(([fn, arg]) => fn === 'museCode:saveProvider' && arg?.preset === 'deepseek'));
});

test('Connect page Usage Analytics tab: 7d/24h SVG trend chart, CSV/JSON export, reset modal, and diskFree diagnostics', async () => {
  const { doc, calls } = setupConnectEnv();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { getLastExportedUsagePayload } = await import('../../frontend/pages/connect.js');
  const { navigateTo } = await import('../../frontend/router.js');

  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 20));

  doc.getElementById('connectTab_analytics').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));

  // Verify daily SVG chart + diagnostics diskFreeBytes (64.0 GB)
  const svg = doc.getElementById('connectUsageChartSvg');
  assert.ok(svg, 'Expected inline SVG usage trend chart');
  assert.ok(svg.querySelectorAll('rect').length >= 2);
  assert.equal(doc.getElementById('connectDiskFreeVal').textContent, '64.0 GB');

  // Switch to 24h rolling hourly view
  const btn24h = doc.querySelector('[data-usage-range="24h"]');
  btn24h.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(calls.some(([fn, arg]) => fn === 'usage:getSummary' && arg === '24h'));
  const svg24 = doc.getElementById('connectUsageChartSvg');
  assert.ok(svg24 && svg24.querySelectorAll('rect').length >= 24);

  // Export CSV and JSON
  doc.getElementById('connectUsageCsvBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(calls.some(([fn]) => fn === 'usage:exportCsv'));
  assert.ok(getLastExportedUsagePayload()?.filename?.endsWith('.csv'));

  doc.getElementById('connectUsageJsonBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(calls.some(([fn]) => fn === 'usage:exportJson'));
  assert.ok(getLastExportedUsagePayload()?.filename?.endsWith('.json'));

  // Reset modal with scope selection
  doc.getElementById('connectUsageResetBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  const scopeSel = doc.getElementById('connectUsageResetScopeSelect');
  scopeSel.value = 'byok';
  const resetSubmit = doc.querySelector('.rc-modal-footer .btn--danger');
  resetSubmit.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(calls.some(([fn, arg]) => fn === 'usage:reset' && arg === 'byok'));
});
