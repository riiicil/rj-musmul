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
  { preset: 'ollama', label: 'Ollama (Local)', defaultName: 'Ollama Local', baseUrl: 'http://127.0.0.1:11434/v1', authMode: 'none', defaultModel: '', hint: 'Local Ollama OpenAI-compatible server.' },
  { preset: 'openrouter', label: 'OpenRouter', defaultName: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', authMode: 'bearer', defaultModel: 'anthropic/claude-sonnet-5.6', hint: 'Multi-provider router.' },
  { preset: 'gemini', label: 'Gemini OpenAI-Compat', defaultName: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', authMode: 'bearer', defaultModel: 'gemini-4-neon', hint: 'Google AI Studio.' },
  { preset: 'openai', label: 'OpenAI / GPT', defaultName: 'OpenAI', baseUrl: 'https://api.openai.com/v1', authMode: 'bearer', defaultModel: 'gpt-5.4', hint: 'OpenAI API.' },
  { preset: 'claude', label: 'Claude (Compat Gateway)', defaultName: 'Claude (OpenRouter)', baseUrl: 'https://openrouter.ai/api/v1', authMode: 'bearer', defaultModel: 'anthropic/claude-sonnet-5.6', hint: 'Via OpenRouter.' },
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
      model: 'anthropic/claude-sonnet-5.6',
      authMode: 'bearer',
      hasApiKey: true,
      maskedApiKey: '****9999',
      lastLatencyMs: 142,
      availableModels: ['anthropic/claude-sonnet-5.6', 'openai/gpt-5.4'],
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
    currentModel: 'anthropic/claude-sonnet-5.6',
    usingProxy: true,
    proxy: {
      enabled: false,
      running: false,
      port: 18421,
      baseUrl: 'http://127.0.0.1:18421/v1',
      requireLocalAuth: false,
      hasLocalToken: false,
      forceProviderModel: false,
      activeProviderId: 'p1',
      activeProviderName: 'OpenRouter Main',
      activeModel: 'anthropic/claude-sonnet-5.6',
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
        { key: 'muse_code::p1::anthropic/claude-sonnet-5.6', source: 'muse_code', providerId: 'p1', providerName: 'OpenRouter Main', model: 'anthropic/claude-sonnet-5.6', requests: 5, inputTokens: 3000, outputTokens: 2000, totalTokens: 5000, exactRequests: 4 }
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

  const studioState = {
    jobs: [],
    batches: [],
    chains: [],
    counts: { unfinished: 0, review: 0, failedUnseen: 0, running: 0, assets: 0 },
    diskState: 'ok',
    diskFreeBytes: 64 * 1024 ** 3,
    compat: 'ok',
    busyConversations: {},
    rev: 1
  };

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
      getSnapshot: async () => {
        calls.push(['studio:getSnapshot']);
        return structuredClone(studioState);
      }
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
        return {
          ok: true,
          latencyMs: 88,
          statusCode: 200,
          models: [
            'anthropic/claude-sonnet-5.6',
            'openai/gpt-5.4',
            'openai/text-embedding-3-large',
            'openai/whisper-1',
            'openai/dall-e-3',
            'custom/meta-embed'
          ],
          modelMeta: {
            'anthropic/claude-sonnet-5.6': { mode: 'chat', context_length: 200000 },
            'custom/meta-embed': { mode: 'embedding' }
          },
          message: 'Connected (88ms), loaded 6 models.'
        };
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
        if (patch.forceProviderModel !== undefined) {
          mcState.proxy.forceProviderModel = Boolean(patch.forceProviderModel);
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

  return { doc, calls, listeners, apiState, mcState, studioState, providers };
}

test('Connect page Agent API tab: server toggle, OpenAPI /v1/openapi.json, key creation + one-time token, OAuth pairing code, tunnel controls, and docked pagination', async () => {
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
  // Title Case tunnel badge
  assert.equal(doc.getElementById('connectTunnelStateBadge').textContent, 'Off');

  // Docked pagination renders for 30 requests (25 per page -> 2 pages)
  const pagHost = doc.getElementById('connectApiReqPagination');
  assert.ok(pagHost);
  assert.equal(pagHost.hidden, false);
  assert.ok(pagHost.textContent.includes('Showing 1-25 of 30'));

  // Toggle Agent API enable switch -> verify OpenAPI 3.1 endpoint uses /v1/openapi.json (C36-02)
  const enableSw = doc.getElementById('connectApiEnableSwitch');
  enableSw.checked = true;
  enableSw.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some(([fn, arg]) => fn === 'api:updateConfig' && arg?.enabled === true));
  assert.ok(doc.getElementById('connectApiStatusBadge').textContent.includes('Listening'));

  const endpointCodes = doc.querySelectorAll('.connect-endpoint-url').map((el) => el.textContent);
  assert.ok(
    endpointCodes.some((url) => url.endsWith('/v1/openapi.json')),
    `Expected /v1/openapi.json endpoint, got: ${JSON.stringify(endpointCodes)}`
  );
  assert.equal(
    endpointCodes.some((url) => url.endsWith('/openapi.json') && !url.endsWith('/v1/openapi.json')),
    false,
    'Must not render broken /openapi.json endpoint'
  );

  // Zero dead badge--neutral usage in Connect API pane
  assert.equal(doc.querySelectorAll('#connectPaneHost .badge--neutral').length, 0);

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

  // Switch tunnel mode to named -> token controls appear in rc-settings-row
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

test('Connect page Muse Code Proxy tab: 8 presets (4x2 with Ollama), CLI Actions dropdown, Local Bearer Auth + Rotate Token disabled when OFF, Force active provider model, and provider save', async () => {
  const { doc, calls } = setupConnectEnv();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  setState({ connectTab: 'api', connectApiRequestsPage: 1 });
  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 20));

  doc.getElementById('connectTab_proxy').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));

  // Tab switch triggers is-tab-entering animation
  const paneHost = doc.getElementById('connectPaneHost');
  assert.ok(paneHost);

  // 8 presets (4x2 with Ollama) using dot/badge separation instead of raw '|'
  const presetBtns = doc.querySelectorAll('#connectMcPresetGrid .connect-preset-btn');
  assert.equal(presetBtns.length, 8, 'Must render all 8 Muse Code presets including Ollama');
  const ollamaBtn = doc.querySelector('[data-preset-kind="ollama"]');
  assert.ok(ollamaBtn, 'Expected Ollama (Local) preset');
  assert.equal(ollamaBtn.textContent.includes('|'), false, 'Preset card must not use raw | separator');
  assert.ok(ollamaBtn.textContent.includes('127.0.0.1:11434'));
  assert.equal(ollamaBtn.querySelector('.connect-preset-auth')?.textContent, 'No Auth');
  const orBtn = doc.querySelector('[data-preset-kind="openrouter"]');
  assert.equal(orBtn.textContent.includes('|'), false, 'Preset card must not use raw | separator');
  assert.ok(orBtn.textContent.includes('openrouter.ai'));
  assert.equal(orBtn.querySelector('.connect-preset-auth')?.textContent, 'Bearer');

  // Leaked internal ID '(R-04)' must not appear anywhere in the pane
  assert.equal(paneHost.textContent.includes('(R-04)'), false, 'Must not leak (R-04) in UI');
  assert.ok(paneHost.textContent.includes('Local Bearer Auth'));

  // Deduplicated Active Endpoint with inline Copy button (no duplicate Proxy Base URL row)
  assert.ok(doc.getElementById('connectMcActiveEndpoint'));
  assert.ok(doc.getElementById('connectMcCopyEndpointBtn'));
  assert.equal(paneHost.textContent.includes('Proxy Base URL'), false);

  // CLI Actions dropdown houses Switch to Official & Restore Backup with balanced overlay guard
  const cliActionsBtn = doc.getElementById('connectMcCliActionsBtn');
  const cliMenu = doc.getElementById('connectMcCliActionsMenu');
  assert.ok(cliActionsBtn && cliMenu);
  assert.equal(cliMenu.hidden, true);
  assert.ok(cliMenu.querySelector('#connectMcOfficialBtn'));
  assert.ok(cliMenu.querySelector('#connectMcRestoreBtn'));
  const ovBefore = getState().overlayCount;
  cliActionsBtn.dispatchEvent({ type: 'click' });
  assert.equal(cliMenu.hidden, false);
  assert.equal(getState().overlayCount, ovBefore + 1);
  cliActionsBtn.dispatchEvent({ type: 'click' });
  assert.equal(cliMenu.hidden, true);
  assert.equal(getState().overlayCount, ovBefore);

  // Rotate Token must be disabled while Local Bearer Auth is OFF
  const rotateBtnOff = doc.getElementById('connectMcProxyRotateBtn');
  assert.ok(rotateBtnOff);
  assert.equal(rotateBtnOff.disabled, true, 'Rotate Token must be disabled when auth is OFF');

  // Toggle proxy on and enable Local Bearer Auth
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

  // Rotate Token is now enabled -> clicking opens danger confirm modal before rotating (M-32)
  const rotateBtnOn = doc.getElementById('connectMcProxyRotateBtn');
  assert.equal(rotateBtnOn.disabled, false, 'Rotate Token must be enabled when auth is ON');
  rotateBtnOn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(
    calls.some(([fn, arg]) => fn === 'museCode:updateProxyConfig' && arg?.rotateToken === true),
    false,
    'Rotate Token must require confirmation before rotating'
  );
  const rotateConfirmBtn = doc.querySelector('.rc-modal [data-action="confirm"]');
  assert.ok(rotateConfirmBtn, 'Expected confirm modal for Rotate Token');
  assert.ok(rotateConfirmBtn.classList.contains('btn--danger'));
  assert.ok(doc.querySelector('.rc-modal-body').textContent.includes('active clients'));
  rotateConfirmBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(
    calls.some(([fn, arg]) => fn === 'museCode:updateProxyConfig' && arg?.rotateToken === true)
  );
  assert.ok(
    doc.getElementById('toastRegion').textContent.includes('settings.json updated'),
    'Rotate toast must report settings.json updated when using proxy'
  );

  // Force active provider model switch wired to updateProxyConfig({ forceProviderModel })
  const forceSw = doc.getElementById('connectMcProxyForceModelSwitch');
  assert.ok(forceSw, 'Expected Force active provider model switch');
  forceSw.checked = true;
  forceSw.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    calls.some(([fn, arg]) => fn === 'museCode:updateProxyConfig' && arg?.forceProviderModel === true)
  );

  // Zero dead badge--neutral usage in Connect Proxy pane
  assert.equal(doc.querySelectorAll('#connectPaneHost .badge--neutral').length, 0);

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

test('3.6 M36-01: Provider modal Fetch Models, searchable CustomSelect, Chat models only filter, and custom fallback input', async () => {
  const { doc, calls } = setupConnectEnv();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { navigateTo } = await import('../../frontend/router.js');

  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 20));

  doc.getElementById('connectTab_proxy').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 20));

  // Open OpenRouter preset modal
  doc.querySelector('[data-preset-kind="openrouter"]').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));

  const fetchBtn = doc.getElementById('mcProvFetchModelsBtn');
  const modelSel = doc.getElementById('mcProvModelSelect');
  const modelSelWrap = doc.getElementById('mcProvModelSelectWrap');
  const chatOnlyChk = doc.getElementById('mcProvChatOnlyCheck');
  const customModelChk = doc.getElementById('mcProvCustomModelCheck');
  const modelInp = doc.getElementById('mcProvModelInput');
  const fetchBadge = doc.getElementById('mcProvFetchBadge');
  const modelLbl = doc.querySelector('.connect-model-head .field-label');

  assert.ok(fetchBtn && modelSel && modelSelWrap && chatOnlyChk && customModelChk && modelInp && fetchBadge);
  assert.equal(modelSel.getAttribute('data-searchable'), 'true');
  assert.equal(chatOnlyChk.checked, true);
  // Before fetching catalog: single labeled text input, dropdown hidden
  assert.equal(modelInp.hidden, false);
  assert.equal(modelSelWrap.hidden, true);
  assert.equal(modelLbl.getAttribute('for'), 'mcProvModelInput');
  assert.equal(modelLbl.textContent, 'Default Model');

  const modelInst = CustomSelect.instances.get(modelSel);
  assert.ok(modelInst, 'Expected CustomSelect instance on #mcProvModelSelect');
  assert.equal(modelInst.overlay, true);
  assert.equal(typeof modelInst.onOpenChange, 'function');

  // Click Fetch Models -> invokes museCode.testProvider with modal fields
  fetchBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));

  assert.ok(
    calls.some(
      ([fn, arg]) =>
        fn === 'museCode:testProvider' &&
        arg?.baseUrl === 'https://openrouter.ai/api/v1' &&
        arg?.authMode === 'bearer'
    )
  );
  assert.equal(fetchBadge.hidden, false);
  assert.ok(fetchBadge.textContent.includes('6 models'));
  assert.ok(fetchBadge.textContent.includes('88ms'));
  // P2-03: After fetching catalog, only labeled dropdown is shown (no duplicate unlabeled input)
  assert.equal(customModelChk.checked, false);
  assert.equal(modelSelWrap.hidden, false);
  assert.equal(modelInp.hidden, true);
  assert.equal(modelLbl.getAttribute('for'), 'mcProvModelSelect');
  assert.equal(modelLbl.textContent, 'Default Model');

  // With 'Chat models only' checked, non-chat IDs and meta.mode='embedding' are filtered out
  const chatValues = Array.from(modelSel.options).map((o) => o.value).filter(Boolean);
  assert.deepEqual(chatValues, ['anthropic/claude-sonnet-5.6', 'openai/gpt-5.4']);
  assert.ok(modelInst.searchInput, 'Searchable CustomSelect must render filter search input');

  // Uncheck 'Chat models only' -> all 6 fetched models become selectable
  chatOnlyChk.checked = false;
  chatOnlyChk.dispatchEvent({ type: 'change' });
  const allValues = Array.from(modelSel.options).map((o) => o.value).filter(Boolean);
  assert.equal(allValues.length, 6);
  assert.ok(allValues.includes('openai/text-embedding-3-large'));
  assert.ok(allValues.includes('custom/meta-embed'));

  // Selecting from searchable CustomSelect updates underlying model input
  modelSel.value = 'openai/gpt-5.4';
  modelSel.dispatchEvent({ type: 'change' });
  assert.equal(modelInp.value, 'openai/gpt-5.4');

  // P2-03: Toggle 'Custom model ID' -> reveals labeled input and hides dropdown
  customModelChk.checked = true;
  customModelChk.dispatchEvent({ type: 'change' });
  assert.equal(modelInp.hidden, false);
  assert.equal(modelSelWrap.hidden, true);
  assert.equal(modelLbl.getAttribute('for'), 'mcProvModelInput');
  assert.equal(modelLbl.textContent, 'Custom Model ID');

  // Free-text custom model ID still allowed and saved with fetched availableModels, lastLatencyMs, and modelMeta
  modelInp.value = 'custom/my-finetuned-model';
  modelInp.dispatchEvent({ type: 'input' });
  doc.querySelector('.rc-modal-footer .btn--primary').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  const savedCall = calls.find(
    ([fn, arg]) => fn === 'museCode:saveProvider' && arg?.model === 'custom/my-finetuned-model'
  );
  assert.ok(savedCall, 'Expected saveProvider call with custom model ID');
  const savedPayload = savedCall[1];
  assert.equal(savedPayload.lastLatencyMs, 88);
  assert.equal(Array.isArray(savedPayload.availableModels), true);
  assert.equal(savedPayload.availableModels.length, 6);
  assert.equal(savedPayload.modelMeta?.['anthropic/claude-sonnet-5.6']?.mode, 'chat');
  assert.equal(savedPayload.modelMeta?.['custom/meta-embed']?.mode, 'embedding');
});

test('P1-01: Fetch Models shows error badge and toast (never Connected) when testProvider returns ok: false', async () => {
  const { doc } = setupConnectEnv();
  const origTest = globalThis.window.rjMusmul.museCode.testProvider;
  globalThis.window.rjMusmul.museCode.testProvider = async () => ({
    ok: false,
    statusCode: null,
    latencyMs: 0,
    modelCount: 0,
    models: [],
    message: 'API key is required for Bearer authentication.'
  });
  try {
    const { bootstrapApp } = await import('../../frontend/app.js');
    const { navigateTo } = await import('../../frontend/router.js');
    await bootstrapApp();
    navigateTo('connect');
    await new Promise((r) => setTimeout(r, 25));

    doc.getElementById('connectTab_proxy').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 25));

    doc.querySelector('[data-preset-kind="openrouter"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));

    const fetchBtn = doc.getElementById('mcProvFetchModelsBtn');
    const fetchBadge = doc.getElementById('mcProvFetchBadge');
    const modelSel = doc.getElementById('mcProvModelSelect');

    fetchBtn.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(fetchBadge.hidden, false);
    assert.equal(fetchBadge.className, 'badge badge--err');
    assert.equal(fetchBadge.textContent, 'Failed');
    assert.equal(modelSel.disabled, true);

    const toastText = doc.body.textContent;
    assert.ok(toastText.includes('API key is required for Bearer authentication.'));
    assert.equal(toastText.includes('Connected ('), false);
  } finally {
    globalThis.window.rjMusmul.museCode.testProvider = origTest;
  }
});

test('Connect page Usage Analytics tab: 7d/24h SVG trend chart, CSV/JSON export, reset modal, studioSnapshot fetch & diskState paused/warn/ok mapping (C36-03)', async () => {
  const { doc, calls, studioState } = setupConnectEnv();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { getLastExportedUsagePayload, patchConnectLive, refreshConnectState } = await import(
    '../../frontend/pages/connect.js'
  );
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  // Simulate fresh boot where studioSnapshot had not yet been populated before Connect opens
  setState({ studioSnapshot: null });
  const studioCallsBefore = calls.filter(([fn]) => fn === 'studio:getSnapshot').length;

  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 25));

  assert.ok(
    calls.filter(([fn]) => fn === 'studio:getSnapshot').length > studioCallsBefore,
    'refreshConnectState must fetch studioSnapshot so Studio Disk Free is not stuck Unavailable'
  );

  doc.getElementById('connectTab_analytics').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));

  // Verify daily SVG chart + diagnostics diskFreeBytes (64.0 GB) + Title Case Disk: OK badge
  const svg = doc.getElementById('connectUsageChartSvg');
  assert.ok(svg, 'Expected inline SVG usage trend chart');
  assert.ok(svg.querySelectorAll('rect').length >= 2);
  assert.equal(doc.getElementById('connectDiskFreeVal').textContent, '64.0 GB');
  const diskBadgeOk = doc.getElementById('connectDiskStateBadge');
  assert.equal(diskBadgeOk.textContent, 'Disk: OK');
  assert.ok(diskBadgeOk.classList.contains('badge--ok'));

  // C36-03: diskState 'warn' -> Disk: Low + badge--warn, 'paused' -> badge--err
  studioState.diskState = 'warn';
  await refreshConnectState({ api: false, museCode: false, usage: false, studio: true, requests: false });
  patchConnectLive(getState());
  const diskBadgeWarn = doc.getElementById('connectDiskStateBadge');
  assert.equal(diskBadgeWarn.textContent, 'Disk: Low');
  assert.ok(diskBadgeWarn.classList.contains('badge--warn'));

  studioState.diskState = 'paused';
  await refreshConnectState({ api: false, museCode: false, usage: false, studio: true, requests: false });
  patchConnectLive(getState());
  const diskBadgePaused = doc.getElementById('connectDiskStateBadge');
  assert.equal(diskBadgePaused.textContent, 'Disk: Paused');
  assert.ok(diskBadgePaused.classList.contains('badge--err'));

  // Zero dead badge--neutral usage in Connect Analytics pane; Title Case accuracy badge
  assert.equal(doc.querySelectorAll('#connectPaneHost .badge--neutral').length, 0);
  assert.ok(doc.getElementById('connectPaneHost').textContent.includes('Mixed'));

  // Horizontal sidecars strip with .status-dot indicators
  const sidecarsStrip = doc.getElementById('connectSidecarsStrip');
  assert.ok(sidecarsStrip);
  assert.equal(sidecarsStrip.querySelectorAll('.status-dot').length, 3);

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

test('3.6 C36-01 & 3.5 P3U-01/04: Compact numeric port inputs (no stepper), uniform Apply buttons, CustomSelect.refresh preset switch, .rj-checkbox, and in-page overlayHook', async () => {
  const { doc } = setupConnectEnv();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  setState({ connectTab: 'api', connectApiRequestsPage: 1 });
  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 25));

  // C36-01: #connectApiPortInput is a compact numeric text input (NO .rj-stepper) + uniform Apply button
  const apiPortInp = doc.getElementById('connectApiPortInput');
  assert.ok(apiPortInp);
  assert.equal(apiPortInp.getAttribute('type'), 'text');
  assert.equal(apiPortInp.getAttribute('inputmode'), 'numeric');
  assert.equal(apiPortInp.getAttribute('data-stepper'), null);
  assert.ok(apiPortInp.classList.contains('connect-port-input'));
  assert.equal(apiPortInp.parentNode.classList.contains('rj-stepper'), false);
  assert.equal(doc.getElementById('connectApiPortSaveBtn').textContent, 'Apply');

  // P3U-04: in-page CustomSelect uses { overlay: true, onOpenChange: overlayHook }
  const accessSel = doc.getElementById('connectApiAccessSelect');
  const accessInst = CustomSelect.instances.get(accessSel);
  assert.ok(accessInst, 'Expected CustomSelect instance on #connectApiAccessSelect');
  assert.equal(accessInst.overlay, true);
  assert.equal(typeof accessInst.onOpenChange, 'function');
  const prevOverlay = getState().overlayCount;
  CustomSelect.open(accessSel);
  assert.equal(getState().overlayCount, prevOverlay + 1);
  assert.ok(accessInst.dropdown.classList.contains('is-viewport-overlay'));
  CustomSelect.close(accessSel);
  assert.equal(getState().overlayCount, prevOverlay);

  // Switch to Muse Code Proxy tab
  doc.getElementById('connectTab_proxy').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));

  // C36-01: #connectMcProxyPortInput is a compact numeric text input (NO .rj-stepper) + uniform Apply button
  const proxyPortInp = doc.getElementById('connectMcProxyPortInput');
  assert.ok(proxyPortInp);
  assert.equal(proxyPortInp.getAttribute('type'), 'text');
  assert.equal(proxyPortInp.getAttribute('inputmode'), 'numeric');
  assert.equal(proxyPortInp.getAttribute('data-stepper'), null);
  assert.ok(proxyPortInp.classList.contains('connect-port-input'));
  assert.equal(proxyPortInp.parentNode.classList.contains('rj-stepper'), false);
  assert.equal(doc.getElementById('connectMcProxyPortSaveBtn').textContent, 'Apply');

  // P3U-01: changing #mcProvPresetSelect calls CustomSelect.refresh without TypeError
  doc.getElementById('connectMcAddProviderBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  const presetSel = doc.getElementById('mcProvPresetSelect');
  const authSel = doc.getElementById('mcProvAuthSelect');
  assert.ok(presetSel && authSel);
  presetSel.value = 'openrouter';
  presetSel.dispatchEvent({ type: 'change' });
  assert.equal(authSel.value, 'bearer');
  presetSel.value = 'ollama';
  assert.doesNotThrow(() => {
    presetSel.dispatchEvent({ type: 'change' });
  });
  assert.equal(authSel.value, 'none');
  const authInst = CustomSelect.instances.get(authSel);
  assert.ok(authInst.triggerText.textContent.includes('None'));

  // Close Add modal and open Edit modal for p1 (hasApiKey: true) -> .rj-checkbox
  doc.querySelector('.rc-modal-close')?.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  const editBtn = doc
    .querySelectorAll('#connectMcProvidersList button')
    .find((b) => b.getAttribute('aria-label') === 'Edit OpenRouter Main');
  assert.ok(editBtn);
  editBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  const clearCheck = doc.getElementById('mcProvClearKeyCheck');
  assert.ok(clearCheck);
  assert.ok(clearCheck.classList.contains('rj-checkbox'));
  doc.querySelector('.rc-modal-close')?.dispatchEvent({ type: 'click' });
});

test('3.6 C36-04 & C36-05 + 3.5 P3U-02/05: fingerprinting no-op, armFocusOutGuard preserves adjacent Apply click, onMuseCodeChanged refreshes providers without redundant getStatus, and microtask token modal chaining', async () => {
  const { doc, calls, listeners, apiState, mcState, providers } = setupConnectEnv();
  let apiGetStatusCount = 0;
  let mcGetStatusCount = 0;
  let mcListProvidersCount = 0;
  const origApiGet = globalThis.rjMusmul.api.getStatus;
  globalThis.rjMusmul.api.getStatus = async () => {
    apiGetStatusCount += 1;
    return origApiGet();
  };
  const origMcGet = globalThis.rjMusmul.museCode.getStatus;
  globalThis.rjMusmul.museCode.getStatus = async () => {
    mcGetStatusCount += 1;
    return origMcGet();
  };
  const origMcList = globalThis.rjMusmul.museCode.listProviders;
  globalThis.rjMusmul.museCode.listProviders = async () => {
    mcListProvidersCount += 1;
    return origMcList();
  };

  const { bootstrapApp } = await import('../../frontend/app.js');
  const { patchConnectLive } = await import('../../frontend/pages/connect.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  setState({ connectTab: 'api', connectApiRequestsPage: 1 });
  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 30));

  // Fingerprint no-op: identical state does not replace DOM nodes inside #connectPaneHost
  const portBefore = doc.getElementById('connectApiPortInput');
  patchConnectLive(getState());
  assert.equal(doc.getElementById('connectApiPortInput'), portBefore);

  // Focus guard + C36-05: typing in #connectApiPortInput while apiChanged push arrives,
  // then clicking adjacent Apply button (mousedown -> focusout -> mouseup -> click) MUST NOT drop the click!
  const getCountBeforePush = apiGetStatusCount;
  const reqCountBeforePush = calls.filter(([fn]) => fn === 'api:recentRequests').length;
  const applyBtnBefore = doc.getElementById('connectApiPortSaveBtn');
  portBefore.focus();
  portBefore.value = '49123';
  const nextApi = structuredClone(apiState);
  nextApi.enabled = true;
  nextApi.listening = true;
  nextApi.port = 47821;
  nextApi.localUrl = 'http://127.0.0.1:47821';
  nextApi.urls = ['http://127.0.0.1:47821'];
  Object.assign(apiState, nextApi);
  for (const fn of listeners.get('rjmm:apiChanged') || []) {
    fn(nextApi);
  }
  await new Promise((r) => setTimeout(r, 20));

  // Zero redundant api:getStatus IPC calls on object push
  assert.equal(apiGetStatusCount, getCountBeforePush);
  assert.equal(
    calls.filter(([fn]) => fn === 'api:recentRequests').length,
    reqCountBeforePush + 1
  );
  // Focused input kept typed value
  assert.equal(doc.getElementById('connectApiPortInput'), portBefore);
  assert.equal(portBefore.value, '49123');
  assert.equal(doc.getElementById('connectApiStatusBadge').textContent, 'Stopped');

  // Simulate real browser click sequence on adjacent Apply button:
  // pointerdown/mousedown on Apply -> blur/focusout on Port input -> mouseup -> click on Apply
  applyBtnBefore.dispatchEvent({ type: 'mousedown', bubbles: true, target: applyBtnBefore });
  portBefore.blur();
  portBefore.dispatchEvent({
    type: 'focusout',
    bubbles: true,
    relatedTarget: applyBtnBefore
  });
  // DOM must NOT have been wiped yet!
  assert.equal(doc.getElementById('connectApiPortInput'), portBefore);
  assert.equal(portBefore.value, '49123');
  doc.dispatchEvent({ type: 'mouseup', bubbles: true, target: applyBtnBefore });
  applyBtnBefore.dispatchEvent({ type: 'click', bubbles: true, target: applyBtnBefore });
  await new Promise((r) => setTimeout(r, 30));

  assert.ok(
    calls.some(([fn, arg]) => fn === 'api:updateConfig' && arg?.port === 49123),
    'Adjacent Apply click must NOT be dropped by armFocusOutGuard'
  );
  assert.ok(doc.getElementById('connectApiStatusBadge').textContent.includes('Listening'));

  // Blur away without clicking any button -> focusout flushes deferred repaint cleanly
  const portAfter = doc.getElementById('connectApiPortInput');
  portAfter.focus();
  portAfter.value = '49999';
  const nextApi2 = structuredClone(apiState);
  nextApi2.enabled = false;
  nextApi2.listening = false;
  for (const fn of listeners.get('rjmm:apiChanged') || []) {
    fn(nextApi2);
  }
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(doc.getElementById('connectApiPortInput'), portAfter);
  portAfter.blur();
  portAfter.dispatchEvent({ type: 'focusout', bubbles: true });
  assert.equal(doc.getElementById('connectApiStatusBadge').textContent, 'Stopped');

  // C36-04: Proxy tab object push on rjmm:museCodeChanged updates status with 0 redundant getStatus
  // AND refreshes connectMuseCodeProviders so newly added/edited providers appear live!
  doc.getElementById('connectTab_proxy').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  const mcGetBefore = mcGetStatusCount;
  const mcProvBefore = mcListProvidersCount;
  providers.push({
    id: 'p_live',
    name: 'Live Push Provider',
    preset: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
    authMode: 'none',
    hasApiKey: false,
    maskedApiKey: null,
    lastLatencyMs: 12,
    availableModels: ['llama3.2'],
    createdAt: 1700008000000,
    updatedAt: 1700008000000
  });
  const nextMc = structuredClone(mcState);
  nextMc.proxy.running = true;
  nextMc.proxy.enabled = true;
  for (const fn of listeners.get('rjmm:museCodeChanged') || []) {
    fn(nextMc);
  }
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(mcGetStatusCount, mcGetBefore, 'Must not redundantly call museCode.getStatus');
  assert.equal(
    mcListProvidersCount,
    mcProvBefore + 1,
    'onMuseCodeChanged must refresh connectMuseCodeProviders when on Connect route'
  );
  assert.ok(doc.getElementById('connectMcProxyBadge').textContent.includes('Running'));
  assert.ok(
    doc.getElementById('connectMcProvidersList').textContent.includes('Live Push Provider'),
    'Live-refreshed provider must render in Connect Proxy tab'
  );

  // P3U-05: Create API key chains openOneTimeTokenModal via microtask and checks route
  doc.getElementById('connectTab_api').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  doc.getElementById('connectCreateKeyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 5));
  doc.getElementById('connectKeyNameInput').value = 'Microtask Key';
  doc.querySelector('.rc-modal-footer .btn--primary').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(doc.getElementById('connectCreatedTokenInput'));
  assert.equal(getState().overlayCount, 1);
  doc.querySelector('.connect-modal-inline-actions .btn')?.dispatchEvent({ type: 'click' });
  assert.equal(getState().overlayCount, 0);
});

test('3.5 P3U-06, P3U-07, P3U-08: SVG chart math/30d ticks/B suffix/no-<title>, OAuth nav badge & off-route toast, Enter submit & busy states, table title >36, sidecar diagnostics, and request slice-seq guard', async () => {
  const { doc, calls, listeners, apiState } = setupConnectEnv();

  globalThis.rjMusmul.settings = {
    get: async () => ({
      globalHotkey: 'ctrl+alt+v',
      autoSleepMinutes: 0,
      studioSoundEnabled: false,
      defaultIsolation: {},
      places: [],
      sidecars: {
        wireproxy: { available: true, source: 'bundled' },
        xray: { available: false, source: 'missing' }
      }
    })
  };

  const longRoute = '/v1/employees/emp-1234567890/conversations/very-long-route-path';
  const shortRoute = '/v1/status';
  const customReqs = [
    { seq: 1, ts: 1700000000000, keyName: 'K1', method: 'GET', route: shortRoute, status: 200, durationMs: 5, via: 'local' },
    { seq: 2, ts: 1700000001000, keyName: 'K1', method: 'POST', route: longRoute, status: 200, durationMs: 9, via: 'local' }
  ];
  globalThis.rjMusmul.api.recentRequests = async (limit) => {
    calls.push(['api:recentRequests', limit]);
    return structuredClone(customReqs);
  };

  globalThis.rjMusmul.usage.getSummary = async (range) => {
    calls.push(['usage:getSummary', range]);
    return {
      range,
      dayCount: 30,
      hasHourlyData: false,
      hourlyFallbackUsed: range === '24h',
      museTotalTurns: 50,
      museEstimatedInputTokens: 500_000_000,
      museEstimatedOutputTokens: 1_000_000_000,
      museEstimatedTotalTokens: 1_500_000_000,
      museTotalQuotaDeltaPercent: 40,
      byokTotalRequests: 10,
      byokExactRequests: 10,
      byokInputTokens: 1000,
      byokOutputTokens: 1000,
      byokTotalTokens: 2000,
      museRows: [],
      byokRows: [
        { key: 's1', source: 'muse_code', providerId: 'p1', providerName: 'Short', model: 'gpt-5.4', requests: 2, inputTokens: 100, outputTokens: 100, totalTokens: 200, exactRequests: 2 },
        { key: 's2', source: 'muse_code', providerId: 'p2', providerName: 'OpenRouter Enterprise', model: 'anthropic/claude-sonnet-5.6-20260514', requests: 8, inputTokens: 900, outputTokens: 900, totalTokens: 1800, exactRequests: 8 }
      ],
      hourlySeries: [],
      dailySeries: Array.from({ length: 30 }, (_, idx) => ({
        date: `2026-11-${String(idx + 1).padStart(2, '0')}`,
        museEstimatedTokens: idx === 0 ? 1_500_000_000 : idx === 1 ? 1 : 50_000_000,
        byokTokens: idx === 0 ? 1 : idx === 1 ? 1 : 10_000_000,
        museTurns: 1,
        byokRequests: 1
      }))
    };
  };

  const { bootstrapApp } = await import('../../frontend/app.js');
  const { refreshConnectState } = await import('../../frontend/pages/connect.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  setState({ connectTab: 'api', connectApiRequestsPage: 1 });
  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 20));

  const navBadge = doc.getElementById('navConnectBadge');
  assert.ok(navBadge);
  assert.equal(navBadge.hidden, false);
  assert.equal(navBadge.textContent, '1');

  assert.equal(getState().route, 'deck');
  const withNewConsent = structuredClone(apiState);
  withNewConsent.oauth.pending.push({
    id: 'cons2',
    clientName: 'Cursor MCP',
    redirectHost: '127.0.0.1',
    scopes: ['read'],
    pairing: '918273',
    expiresAt: 1700010000000,
    triesLeft: 5
  });
  for (const fn of listeners.get('rjmm:apiChanged') || []) {
    fn(withNewConsent);
  }
  assert.equal(navBadge.textContent, '2');
  const toastText = doc.getElementById('toastRegion').textContent;
  assert.ok(toastText.includes('Cursor MCP'));
  assert.ok(toastText.includes('918273'));
  assert.ok(toastText.includes('(Open Connect Alt+4)'));

  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 25));

  const routeCells = doc.querySelectorAll('.connect-table td.connect-cell-truncate');
  assert.equal(routeCells.length, 2);
  assert.equal(routeCells[0].getAttribute('title'), null, 'Short route <=36 chars must not set title');
  assert.equal(routeCells[1].getAttribute('title'), longRoute, 'Long route >36 chars must set title');

  let resolvePortUpdate;
  const origUpdateCfg = globalThis.rjMusmul.api.updateConfig;
  globalThis.rjMusmul.api.updateConfig = (patch) =>
    new Promise((resolve) => {
      calls.push(['api:updateConfig', patch]);
      resolvePortUpdate = () => resolve(origUpdateCfg(patch));
    });
  const portInp = doc.getElementById('connectApiPortInput');
  const portBtn = doc.getElementById('connectApiPortSaveBtn');
  portInp.value = '48111';
  portInp.dispatchEvent({ type: 'keydown', key: 'Enter' });
  assert.equal(portBtn.disabled, true, 'Port Apply button must be disabled while in flight');
  resolvePortUpdate();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(doc.getElementById('connectApiPortSaveBtn').disabled, false);
  assert.ok(calls.some(([fn, arg]) => fn === 'api:updateConfig' && arg?.port === 48111));
  globalThis.rjMusmul.api.updateConfig = origUpdateCfg;

  const tunSel = doc.getElementById('connectTunnelModeSelect');
  tunSel.value = 'named';
  tunSel.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 20));
  const hostInp = doc.getElementById('connectTunnelHostInput');
  assert.ok(hostInp);
  hostInp.value = 'mcp.example.com';
  hostInp.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some(([fn, arg]) => fn === 'api:updateConfig' && arg?.tunnelHostname === 'mcp.example.com'));

  doc.getElementById('connectTab_proxy').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  const mcPortInp = doc.getElementById('connectMcProxyPortInput');
  mcPortInp.value = '18499';
  mcPortInp.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls.some(([fn, arg]) => fn === 'museCode:updateProxyConfig' && arg?.port === 18499));

  doc.getElementById('connectTab_analytics').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  doc.querySelector('[data-usage-range="30d"]').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));

  const svg = doc.getElementById('connectUsageChartSvg');
  assert.ok(svg);
  assert.ok(svg.textContent.includes('1.5B'), 'Expected 1.5B compact token label');
  const firstLine = svg.querySelector('line');
  assert.equal(firstLine.getAttribute('x1'), '56');

  assert.equal(svg.querySelectorAll('title').length, 30, 'Each SVG bar group must contain a valid child <title> element');
  const barGroups = svg.querySelectorAll('g.connect-chart-bar-group');
  assert.equal(barGroups.length, 30);
  for (const g of barGroups) {
    assert.ok(g.getAttribute('aria-label'));
    assert.equal(g.getAttribute('title'), null, 'SVG <g> must not use invalid title attribute');
    assert.ok(g.querySelector('title')?.textContent);
    const rects = g.querySelectorAll('rect');
    for (const r of rects) {
      const y = Number(r.getAttribute('y'));
      const h = Number(r.getAttribute('height'));
      assert.ok(y >= 13.9, `Rect top ${y} must be >= padTop (14)`);
      assert.ok(y + h <= 154.1, `Rect bottom ${y + h} must be <= padTop + plotH (154)`);
    }
    if (rects.length === 2) {
      const byokY = Number(rects[0].getAttribute('y'));
      const museY = Number(rects[1].getAttribute('y'));
      const museH = Number(rects[1].getAttribute('height'));
      assert.ok(museY + museH <= byokY + 0.11, `Stacked rects must not overlap: ${museY + museH} <= ${byokY}`);
    }
  }

  const xLabels = svg.querySelectorAll('g.connect-chart-bar-group text');
  assert.ok(xLabels.length >= 2);
  const lastX = Number(xLabels[xLabels.length - 1].getAttribute('x'));
  const prevX = Number(xLabels[xLabels.length - 2].getAttribute('x'));
  assert.ok(lastX - prevX >= 40, `Expected >=40px gap between last two 30d X labels, got ${lastX - prevX}`);

  const byokCells = doc.querySelectorAll('.connect-table td.connect-cell-stacked');
  assert.equal(byokCells.length, 2);
  assert.ok(byokCells[0].querySelector('.connect-cell-primary'));
  assert.ok(byokCells[0].querySelector('.connect-cell-sub.mono'));
  assert.equal(byokCells[0].getAttribute('title'), null);
  assert.ok(byokCells[1].getAttribute('title')?.includes('OpenRouter Enterprise'));
  assert.ok(doc.getElementById('connectPaneHost').textContent.includes('Exact'));

  assert.equal(doc.getElementById('connectDiagWireproxy').textContent, 'bundled');
  assert.equal(doc.getElementById('connectDiagXray').textContent, 'missing');
  assert.ok(doc.getElementById('connectDiagCloudflared').textContent.length > 0);

  let resolveSlow;
  let resolveFast;
  let reqCallIdx = 0;
  globalThis.rjMusmul.api.recentRequests = () => {
    reqCallIdx += 1;
    if (reqCallIdx === 1) {
      return new Promise((r) => {
        resolveSlow = () => r([{ seq: 1, route: '/stale', method: 'GET', status: 200, durationMs: 1, ts: 1 }]);
      });
    }
    return new Promise((r) => {
      resolveFast = () => r([{ seq: 2, route: '/fresh', method: 'GET', status: 200, durationMs: 1, ts: 2 }]);
    });
  };
  const slowP = refreshConnectState({ api: false, museCode: false, usage: false, studio: false, requests: true });
  const fastP = refreshConnectState({ api: false, museCode: false, usage: false, studio: false, requests: true });
  resolveFast();
  await fastP;
  assert.equal(getState().connectApiRequests[0]?.route, '/fresh');
  resolveSlow();
  await slowP;
  assert.equal(getState().connectApiRequests[0]?.route, '/fresh', 'Stale recentRequests must be rejected by slice seq');
});

test('Phase 4.4 P4M-03/04/05/06: Connect Mobile Relay tab loading state, LAN Listener, collapsible Worker, inline validation, serialized saves, loopback QR warning, confirm revoke with Worker rotation, and AA CSS', async () => {
  const { doc } = setupConnectEnv();
  const calls = {
    configure: [],
    start: 0,
    stop: 0,
    pair: [],
    revoke: [],
    testWorker: []
  };

  let resolveInitialStatus;
  let initialStatusPending = true;
  let relayState = {
    enabled: false,
    bindHost: '127.0.0.1',
    port: 18422,
    workerBaseUrl: '',
    roomId: 'room_12345678901234567890',
    lanRunning: false,
    lanUrl: null,
    lanError: null,
    workerConfigured: false,
    workerConnected: false,
    workerPeers: 0,
    workerError: null,
    activePairingCount: 2
  };
  let pairings = [
    {
      id: 'p-lan',
      label: 'Desk Pixel',
      mode: 'lan',
      createdAt: 1735390000000,
      lastSeenAt: 1735390100000,
      revokedAt: null
    },
    {
      id: 'p-wrk',
      label: 'Travel iPhone',
      mode: 'worker',
      createdAt: 1735390200000,
      lastSeenAt: null,
      revokedAt: null
    }
  ];
  const interfaces = [
    { address: '127.0.0.1', name: 'lo', kind: 'loopback', label: '127.0.0.1 (Loopback - Local only)' },
    { address: '192.168.1.50', name: 'Wi-Fi', kind: 'lan', label: '192.168.1.50 (Wi-Fi - LAN)' }
  ];
  const sampleSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#fff"/></svg>';
  let releaseSlowSave;
  let saveCount = 0;

  globalThis.rjMusmul.mobileRelay = {
    status: () => {
      if (initialStatusPending) {
        initialStatusPending = false;
        return new Promise((r) => {
          resolveInitialStatus = () => r({ ...relayState });
        });
      }
      return Promise.resolve({ ...relayState });
    },
    interfaces: async () => [...interfaces],
    listPairings: async () => pairings.map((p) => ({ ...p })),
    configure: async (patch) => {
      calls.configure.push(patch);
      saveCount += 1;
      if (patch.workerBaseUrl === 'http://insecure.example.com') {
        throw new Error('Worker URL must use HTTPS.');
      }
      if (patch.port === 19001 && releaseSlowSave === undefined) {
        await new Promise((r) => {
          releaseSlowSave = r;
        });
      }
      relayState = {
        ...relayState,
        ...patch,
        workerConfigured: Boolean(
          patch.workerBaseUrl !== undefined ? patch.workerBaseUrl : relayState.workerBaseUrl
        )
      };
      return { ...relayState };
    },
    start: async () => {
      calls.start += 1;
      relayState = {
        ...relayState,
        enabled: true,
        lanRunning: true,
        lanUrl: `http://${relayState.bindHost}:${relayState.port}/m/`
      };
      return { ...relayState };
    },
    stop: async () => {
      calls.stop += 1;
      relayState = { ...relayState, enabled: false, lanRunning: false, lanUrl: null };
      return { ...relayState };
    },
    pair: async ({ label, mode }) => {
      calls.pair.push({ label, mode });
      const url =
        mode === 'worker'
          ? 'https://my-relay.workers.dev/m/#relay=wss%3A%2F%2Fmy-relay.workers.dev&room=room_12345678901234567890&k=testkey'
          : `http://${relayState.bindHost}:${relayState.port}/m/#t=testtoken1234567890&k=testkey`;
      return { pairingId: 'p-new', label, mode, url, svg: sampleSvg, createdAt: Date.now() };
    },
    revoke: async ({ pairingId }) => {
      calls.revoke.push(pairingId);
      const target = pairings.find((p) => p.id === pairingId);
      pairings = pairings.map((p) => (p.id === pairingId ? { ...p, revokedAt: Date.now() } : p));
      return { ok: true, pairingId, roomRotated: target?.mode === 'worker' };
    },
    testWorker: async ({ url }) => {
      calls.testWorker.push(url);
      if (url.includes('good')) {
        return { ok: true, normalizedUrl: url, latencyMs: 31, detail: 'OK' };
      }
      return { ok: false, detail: 'Health check failed (HTTP 502).' };
    },
    onChanged: () => () => {}
  };

  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');

  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 15));

  // P4M-05: 4 Connect tabs in order
  const tabLabels = doc
    .querySelectorAll('.connect-topbar [data-connect-tab] span')
    .map((el) => el.textContent);
  assert.deepEqual(tabLabels, ['Agent API', 'Muse Code Proxy', 'Usage Analytics', 'Mobile Relay']);

  // Click Mobile Relay tab -> explicit Loading state while status() is pending
  doc.getElementById('connectTab_relay').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(doc.getElementById('mobileRelayStatusBadge').textContent, 'Loading…');
  assert.equal(doc.getElementById('mobileRelayEnabled').disabled, true);
  assert.equal(doc.getElementById('mobileRelayPairBtn').disabled, true);
  assert.ok(doc.getElementById('mobileRelayPairingsList').textContent.includes('Loading paired devices'));

  // Resolve initial load
  resolveInitialStatus();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(doc.getElementById('mobileRelayStatusBadge').textContent, 'Stopped');
  assert.equal(doc.getElementById('mobileRelayEnabled').disabled, false);
  // P4M-03: Pair Device button gated disabled when Relay is OFF
  assert.equal(doc.getElementById('mobileRelayPairBtn').disabled, true);
  // P4M-05: compact numeric port (no stepper) + collapsed Worker panel when off/unconfigured
  const portInp = doc.getElementById('mobileRelayPortInput');
  assert.equal(portInp.getAttribute('type'), 'text');
  assert.equal(portInp.getAttribute('data-stepper'), null);
  assert.ok(portInp.classList.contains('connect-port-input'));
  assert.equal(doc.getElementById('mobileRelayWorkerPanel').hidden, true);
  assert.equal(doc.getElementById('mobileRelayWorkerToggleBtn').getAttribute('aria-expanded'), 'false');
  // P4M-03: pairing rows trim duplicate "LAN - " prefix
  const lanMeta = doc.querySelector('[data-pairing-id="p-lan"] .profile-row-meta').textContent;
  assert.equal(lanMeta.startsWith('LAN - '), false, `Unexpected duplicate LAN prefix: ${lanMeta}`);
  assert.ok(lanMeta.startsWith('Created '));

  // P4M-04: invalid LAN port shows inline .field-error + aria-invalid without clamping or calling configure
  const cfgBeforeInvalidPort = calls.configure.length;
  portInp.value = '80';
  doc.getElementById('mobileRelayPortApplyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.configure.length, cfgBeforeInvalidPort);
  assert.equal(portInp.getAttribute('aria-invalid'), 'true');
  const portErr = doc.getElementById('mobileRelayPortError');
  assert.equal(portErr.hidden, false);
  assert.ok(portErr.classList.contains('field-error'));
  // Restore valid port
  portInp.value = '18422';
  portInp.dispatchEvent({ type: 'input' });
  assert.equal(portInp.getAttribute('aria-invalid'), null);
  assert.equal(portErr.hidden, true);

  // P4M-04: expand Worker panel, healthy Test -> invalid URL Apply preserves draft, clears stale green hint, uses .field-error
  doc.getElementById('mobileRelayWorkerToggleBtn').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('mobileRelayWorkerPanel').hidden, false);
  const workerInp = doc.getElementById('mobileRelayWorkerUrlInput');
  const workerHint = doc.getElementById('mobileRelayWorkerHint');
  workerInp.value = 'https://good-relay.workers.dev';
  workerInp.dispatchEvent({ type: 'input' });
  doc.getElementById('mobileRelayTestWorkerBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(workerHint.textContent.includes('31 ms'));
  assert.ok(workerHint.classList.contains('mobile-relay-worker-ok'));

  // Test error uses .field-error
  workerInp.value = 'https://bad-relay.workers.dev';
  workerInp.dispatchEvent({ type: 'input' });
  doc.getElementById('mobileRelayTestWorkerBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(workerHint.classList.contains('field-error'));
  assert.equal(workerHint.getAttribute('role'), 'alert');

  // Re-run good Test, then change to insecure URL without firing input -> Apply must clear stale green hint & preserve draft
  workerInp.value = 'https://good-relay.workers.dev';
  doc.getElementById('mobileRelayTestWorkerBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 20));
  workerInp.value = 'http://insecure.example.com';
  doc.getElementById('mobileRelaySaveWorkerBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(workerInp.value, 'http://insecure.example.com', 'Invalid Apply must preserve draft');
  assert.equal(workerInp.getAttribute('aria-invalid'), 'true');
  assert.ok(workerHint.classList.contains('field-error'));
  assert.equal(workerHint.classList.contains('mobile-relay-worker-ok'), false);
  assert.ok(workerHint.textContent.includes('HTTPS'));

  // M-34: Enable toggle blocks start when unapplied workerDraftDirty URL exists
  const enableChk = doc.getElementById('mobileRelayEnabled');
  const cfgBeforeBlockedEnable = calls.configure.length;
  enableChk.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.start, 0, 'Enable must be blocked while Worker URL draft is unapplied');
  assert.equal(calls.configure.length, cfgBeforeBlockedEnable);
  assert.equal(enableChk.checked, false);
  assert.ok(workerHint.textContent.includes('Apply or clear Worker URL before enabling.'));

  // Clear the unapplied draft -> Enable toggle now succeeds (LAN-only)
  workerInp.value = '';
  workerInp.dispatchEvent({ type: 'input' });
  enableChk.click();
  await new Promise((r) => setTimeout(r, 25));
  const enableCfg = calls.configure[calls.configure.length - 1];
  assert.equal('workerBaseUrl' in enableCfg, false, 'Enable toggle must not save un-applied draft Worker URL');
  assert.equal(calls.start, 1);
  assert.equal(doc.getElementById('mobileRelayStatusBadge').textContent, 'LAN Listening');
  assert.equal(doc.getElementById('mobileRelayPairBtn').disabled, false);

  // P4M-04: Rapid port saves serialize instead of dropping while busy
  const beforeRapid = calls.configure.length;
  portInp.value = '19001';
  doc.getElementById('mobileRelayPortApplyBtn').dispatchEvent({ type: 'click' });
  portInp.value = '19002';
  doc.getElementById('mobileRelayPortApplyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.configure.length, beforeRapid + 1, 'Second save should queue behind first');
  releaseSlowSave();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.configure.length, beforeRapid + 2, 'Queued second save must not be dropped');
  assert.equal(calls.configure[calls.configure.length - 1].port, 19002);

  // P4M-03 & P1-08: Pair modal clears default label, defers QR img src, and shows loopback warning BEFORE clicking Generate QR
  doc.getElementById('mobileRelayPairBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  const labelInp = doc.getElementById('mobilePairLabelInput');
  assert.equal(labelInp.value, '', 'Device label should not pre-fill My Phone');
  assert.equal(labelInp.getAttribute('placeholder'), 'e.g. Pixel 9');
  const loopWarnBefore = doc.getElementById('mobilePairLoopbackWarning');
  assert.ok(loopWarnBefore, 'Expected #mobilePairLoopbackWarning before Generate QR');
  assert.equal(loopWarnBefore.hidden, false, 'Loopback warning must be visible BEFORE clicking Generate QR');
  assert.ok(loopWarnBefore.textContent.includes('Loopback only (this machine)'));
  assert.ok(loopWarnBefore.textContent.includes('127.0.0.1'));
  assert.ok(loopWarnBefore.textContent.includes('LAN Listener'));
  const qrImgBefore = doc.getElementById('mobileRelayQrImg');
  assert.equal(qrImgBefore.getAttribute('src'), null, 'QR img must not have empty src before SVG ready');
  doc.querySelector('[data-action="submit"]').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(doc.getElementById('mobileRelayQrImg').getAttribute('src').startsWith('data:image/svg+xml;base64,'));
  const loopWarn = doc.getElementById('mobilePairLoopbackWarning');
  assert.equal(loopWarn.hidden, false);
  assert.ok(loopWarn.textContent.includes('Loopback only (this machine)'));
  assert.equal(doc.getElementById('mobilePairQrHint').textContent.includes('Scan this code on your phone'), false);
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));

  // M-63: Revoke Worker pairing opens confirm modal noting rotation happens only on last active Worker device
  doc.querySelector('[data-revoke-pairing="p-wrk"]').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.revoke.length, 0, 'Revoke must require confirm modal');
  const modalBodyText = doc.querySelector('.rc-modal-body').textContent;
  assert.ok(modalBodyText.includes('Worker room ID'));
  assert.ok(modalBodyText.includes('last active Worker device'));
  doc.querySelector('[data-action="confirm"]').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(calls.revoke, ['p-wrk']);
  assert.ok(doc.getElementById('toastRegion').textContent.includes('Worker room rotated'));

  // P4M-03 & P4M-06 CSS checks: #mobilePairFormStep gap: 12px and .mobile-relay-pairing-revoked no opacity: 0.62
  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  assert.match(pagesCss, /#mobilePairFormStep[\s\S]*?gap:\s*12px;/);
  const revokedRule = pagesCss.match(/\.mobile-relay-pairing-revoked\s*\{[^}]*\}/);
  assert.ok(revokedRule, 'Expected .mobile-relay-pairing-revoked rule');
  assert.equal(revokedRule[0].includes('opacity:'), false, 'Revoked row must not lower container opacity');
});

test('Phase 4.5 P4U-02/03/04: Connect inline port errors, compact Add Provider modal (hides API key when none), tablist arrow nav, and CSS polish invariants', async () => {
  const { doc } = setupConnectEnv();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  setState({ connectTab: 'api', connectApiRequestsPage: 1 });
  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 20));

  // Inline port error on Agent API
  const apiPortInp = doc.getElementById('connectApiPortInput');
  apiPortInp.value = '99';
  doc.getElementById('connectApiPortSaveBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(apiPortInp.getAttribute('aria-invalid'), 'true');
  assert.equal(doc.getElementById('connectApiPortError').hidden, false);

  // Tablist keyboard navigation: ArrowRight moves from api -> proxy
  const apiTab = doc.getElementById('connectTab_api');
  apiTab.dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(getState().connectTab, 'proxy');

  // Inline port error on Muse Code Proxy
  const proxyPortInp = doc.getElementById('connectMcProxyPortInput');
  proxyPortInp.value = '70000';
  doc.getElementById('connectMcProxyPortSaveBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(proxyPortInp.getAttribute('aria-invalid'), 'true');
  assert.equal(doc.getElementById('connectMcProxyPortError').hidden, false);

  // Compact Add Provider modal hides API key when authMode is 'none'
  doc.getElementById('connectMcAddProviderBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  const authSel = doc.getElementById('mcProvAuthSelect');
  const keyInp = doc.getElementById('mcProvApiKeyInput');
  assert.equal(keyInp.parentNode.hidden, true, 'API Key field should be hidden when default preset is no-auth magpie');
  authSel.value = 'bearer';
  authSel.dispatchEvent({ type: 'change' });
  assert.equal(keyInp.parentNode.hidden, false);
  doc.querySelector('.rc-modal-close')?.dispatchEvent({ type: 'click' });

  // CSS invariants: .badge--info exists, .field-textarea defaults to var(--font-sans), .toast-region lifted to 108px, .gc-stage-title cap lifted, section 15.4 preserved
  const compCss = fs.readFileSync(path.resolve('frontend/styles/components.css'), 'utf8');
  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  assert.match(compCss, /\.badge--info\s*\{/);
  assert.match(compCss, /\.field-textarea\s*\{[^}]*font-family:\s*var\(--font-sans\)/);
  assert.match(compCss, /\.field-textarea--mono\s*\{/);
  assert.match(compCss, /\.toast-region\s*\{[^}]*bottom:\s*108px;/);
  assert.match(pagesCss, /\.gc-stage-title\s*\{[^}]*max-width:\s*none;/);
  assert.match(pagesCss, /\.studio-row-menu\s*\{[^}]*z-index:\s*310;/);
  assert.match(pagesCss, /\.studio-job-row\.is-running/);
  assert.match(pagesCss, /\.studio-account-repeat-row\s*\{[^}]*minmax\(0,\s*1fr\)\s+110px;/);
});

test('Phase 4.6 M-23/M-32/M-33/M-34/M-35/M-63: Relay Secret Apply/Clear, Clear Token confirm modal, portInput no duplicate change IPC', async () => {
  const { doc, calls } = setupConnectEnv();
  // Enable named tunnel with token so Clear Token button renders
  let tunnelHasToken = true;
  const origGetStatus = globalThis.rjMusmul.api.getStatus;
  globalThis.rjMusmul.api.getStatus = async () => {
    const base = await origGetStatus();
    return {
      ...base,
      tunnelMode: 'named',
      tunnel: {
        ...(base.tunnel || {}),
        mode: 'named',
        hasToken: tunnelHasToken,
        state: 'stopped'
      }
    };
  };
  globalThis.rjMusmul.api.clearTunnelToken = async () => {
    calls.push(['api:clearTunnelToken']);
    tunnelHasToken = false;
    return globalThis.rjMusmul.api.getStatus();
  };

  let relayStatus = {
    enabled: false,
    bindHost: '127.0.0.1',
    port: 18422,
    lanRunning: false,
    lanUrl: null,
    lanError: null,
    workerBaseUrl: 'https://relay.example.workers.dev',
    workerConfigured: true,
    workerSecretConfigured: false,
    workerConnected: false,
    workerPeers: 0,
    workerError: null,
    activePairings: 0,
    revokedPairings: 0
  };
  const relayConfigCalls = [];
  globalThis.rjMusmul.mobileRelay = {
    status: async () => ({ ...relayStatus }),
    interfaces: async () => [{ address: '127.0.0.1', name: 'Loopback', kind: 'loopback', label: '127.0.0.1' }],
    listPairings: async () => [],
    configure: async (patch) => {
      relayConfigCalls.push({ ...patch });
      if (patch.port !== undefined) relayStatus.port = patch.port;
      if (patch.workerSecret !== undefined) {
        relayStatus.workerSecretConfigured = Boolean(patch.workerSecret);
      }
      return { ...relayStatus };
    },
    start: async () => ({ ...relayStatus, enabled: true, lanRunning: true }),
    stop: async () => ({ ...relayStatus, enabled: false, lanRunning: false }),
    testWorker: async () => ({ ok: true, latencyMs: 12 }),
    pair: async () => ({}),
    revoke: async () => ({ ok: true, roomRotated: false }),
    onChanged: () => () => {}
  };

  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { setState } = await import('../../frontend/state.js');

  setState({ connectTab: 'api', connectApiRequestsPage: 1 });
  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 25));

  // M-33: Clear Token requires danger confirm modal
  const clearTokBtn = doc.getElementById('connectTunnelClearTokenBtn');
  assert.ok(clearTokBtn, 'Expected Clear Token button when named tunnel has token');
  clearTokBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.some(([fn]) => fn === 'api:clearTunnelToken'), false, 'Clear Token must require confirmation');
  const clearBody = doc.querySelector('.rc-modal-body').textContent;
  assert.ok(clearBody.includes('named tunnel'));
  const clearConfirm = doc.querySelector('.rc-modal [data-action="confirm"]');
  assert.ok(clearConfirm.classList.contains('btn--danger'));
  clearConfirm.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(calls.filter(([fn]) => fn === 'api:clearTunnelToken').length, 1);

  // Switch to Mobile Relay tab
  doc.getElementById('connectTab_relay').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 30));

  // M-35: portInput change event does NOT fire duplicate configure; only Enter / Apply does
  const portInp = doc.getElementById('mobileRelayPortInput');
  portInp.value = '18555';
  portInp.dispatchEvent({ type: 'change' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(relayConfigCalls.length, 0, 'Blur/change on portInput must not fire duplicate configure');
  doc.getElementById('mobileRelayPortApplyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(relayConfigCalls.length, 1);
  assert.equal(relayConfigCalls[0].port, 18555);

  // M-23: Relay Secret password input + Apply / Clear wired to configure({ workerSecret })
  const secretInp = doc.getElementById('mobileRelayWorkerSecretInput');
  const secretBadge = doc.getElementById('mobileRelayWorkerSecretBadge');
  const applySecretBtn = doc.getElementById('mobileRelayApplySecretBtn');
  const clearSecretBtn = doc.getElementById('mobileRelayClearSecretBtn');
  assert.equal(secretInp.type, 'password');
  assert.equal(secretBadge.textContent, 'Not set');
  assert.equal(clearSecretBtn.disabled, true);

  // Invalid whitespace secret rejected inline
  secretInp.value = 'bad secret';
  applySecretBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(doc.getElementById('mobileRelayWorkerSecretHint').hidden, false);
  assert.equal(relayConfigCalls.length, 1);

  // Valid secret saved -> status badge updates & Clear enables
  secretInp.value = 'TopSecret_Token-99';
  applySecretBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(relayConfigCalls[relayConfigCalls.length - 1].workerSecret, 'TopSecret_Token-99');
  assert.equal(secretBadge.textContent, 'Configured');
  assert.equal(clearSecretBtn.disabled, false);
  assert.equal(secretInp.value, '');

  // Clear secret sends empty string
  clearSecretBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(relayConfigCalls[relayConfigCalls.length - 1].workerSecret, '');
  assert.equal(secretBadge.textContent, 'Not set');
  assert.equal(clearSecretBtn.disabled, true);
});

test('Batch 2 P2-06, P2-03 & P1-08: Create API Key stacks vertically, Edit Provider preserves custom model ID, and Pair warning tracks mode/host', async () => {
  const { doc, providers } = setupConnectEnv();
  providers.push({
    id: 'p-custom',
    name: 'Custom Model Provider',
    preset: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'vendor/custom-model-v1',
    authMode: 'bearer',
    hasApiKey: true,
    maskedApiKey: '****1111',
    lastLatencyMs: 95,
    availableModels: ['anthropic/claude-sonnet-5.6', 'openai/gpt-5.4'],
    createdAt: 1700000000000,
    updatedAt: 1700000000000
  });

  const relayStatus = {
    enabled: true,
    bindHost: '127.0.0.1',
    port: 18422,
    lanRunning: true,
    lanUrl: 'http://127.0.0.1:18422/m/',
    lanError: null,
    workerBaseUrl: 'https://relay.example.workers.dev',
    workerConfigured: true,
    workerSecretConfigured: true,
    workerConnected: true,
    workerPeers: 0,
    workerError: null,
    activePairings: 0,
    revokedPairings: 0
  };
  globalThis.rjMusmul.mobileRelay = {
    status: async () => ({ ...relayStatus }),
    interfaces: async () => [
      { address: '127.0.0.1', name: 'Loopback', kind: 'loopback', label: '127.0.0.1' },
      { address: '192.168.1.40', name: 'Wi-Fi', kind: 'lan', label: '192.168.1.40' }
    ],
    listPairings: async () => [],
    configure: async (p) => ({ ...relayStatus, ...p }),
    start: async () => ({ ...relayStatus }),
    stop: async () => ({ ...relayStatus }),
    testWorker: async () => ({ ok: true, latencyMs: 12 }),
    pair: async () => ({}),
    revoke: async () => ({ ok: true, roomRotated: false }),
    onChanged: () => () => {}
  };

  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { setState } = await import('../../frontend/state.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');

  setState({ connectTab: 'api', connectApiRequestsPage: 1 });
  await bootstrapApp();
  navigateTo('connect');
  await new Promise((r) => setTimeout(r, 25));

  // P2-06: Create API Key stacks Key Name and Scope vertically (no .field-row 2-col split)
  doc.getElementById('connectCreateKeyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  const modalBody = doc.querySelector('.rc-modal-body');
  assert.equal(modalBody.querySelector('.field-row'), null, 'Create API Key must stack vertically without .field-row');
  const keyNameGroup = doc.getElementById('connectKeyNameInput').parentNode;
  const scopeSelectEl = doc.getElementById('connectKeyScopeSelect');
  assert.equal(keyNameGroup.className, 'field-group');
  assert.ok(scopeSelectEl.closest('.field-group'));
  assert.equal(keyNameGroup.parentNode, modalBody);
  assert.equal(scopeSelectEl.closest('.field-group').parentNode, modalBody);
  closeAllModals({ immediate: true });

  // P2-03: Edit Provider with cached catalog + existing custom model starts in Custom Model ID mode
  doc.getElementById('connectTab_proxy').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  const editCustomBtn = doc
    .querySelectorAll('button')
    .find((b) => b.getAttribute('aria-label') === 'Edit Custom Model Provider');
  assert.ok(editCustomBtn);
  editCustomBtn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(doc.getElementById('mcProvCustomModelCheck').checked, true);
  assert.equal(doc.getElementById('mcProvModelInput').hidden, false);
  assert.equal(doc.getElementById('mcProvModelInput').value, 'vendor/custom-model-v1');
  assert.equal(doc.getElementById('mcProvModelSelectWrap').hidden, true);
  assert.equal(doc.querySelector('.connect-model-head .field-label').textContent, 'Custom Model ID');
  assert.equal(doc.querySelector('.connect-model-filter-row').hidden, false);
  closeAllModals({ immediate: true });

  // P2-03: Preset switch in Add Provider resets catalog & hides filter row
  doc.getElementById('connectMcAddProviderBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  doc.getElementById('mcProvFetchModelsBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(doc.getElementById('mcProvModelSelectWrap').hidden, false);
  assert.equal(doc.getElementById('mcProvModelInput').hidden, true);
  assert.equal(doc.querySelector('.connect-model-filter-row').hidden, false);
  const presetSel = doc.getElementById('mcProvPresetSelect');
  presetSel.value = 'deepseek';
  presetSel.dispatchEvent({ type: 'change' });
  assert.equal(doc.getElementById('mcProvModelSelectWrap').hidden, true);
  assert.equal(doc.getElementById('mcProvModelInput').hidden, false);
  assert.equal(doc.querySelector('.connect-model-filter-row').hidden, true);
  assert.equal(doc.querySelector('.connect-model-head .field-label').textContent, 'Default Model');
  closeAllModals({ immediate: true });

  // P1-08: Pair modal shows loopback warning on LAN mode before Generate QR, hides on Worker mode
  doc.getElementById('connectTab_relay').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 30));
  doc.getElementById('mobileRelayPairBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  const modeSel = doc.getElementById('mobilePairModeSelect');
  const warn = doc.getElementById('mobilePairLoopbackWarning');
  assert.equal(modeSel.value, 'lan');
  assert.equal(warn.hidden, false);
  modeSel.value = 'worker';
  modeSel.dispatchEvent({ type: 'change' });
  assert.equal(warn.hidden, true, 'Loopback warning must hide when Self-Hosted Worker mode is selected');
  modeSel.value = 'lan';
  modeSel.dispatchEvent({ type: 'change' });
  assert.equal(warn.hidden, false);
  closeAllModals({ immediate: true });

  // Non-loopback LAN bind hides warning before Generate QR
  relayStatus.bindHost = '192.168.1.40';
  relayStatus.lanUrl = 'http://192.168.1.40:18422/m/';
  doc.getElementById('connectTab_api').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  doc.getElementById('connectTab_relay').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 30));
  doc.getElementById('mobileRelayPairBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(doc.getElementById('mobilePairLoopbackWarning').hidden, true);
  closeAllModals({ immediate: true });
});

test('Batch 3 P2-07/P2-11/P2-12/P3-03: worker collapse persistence, stopped endpoint label, empty usage dash, OpenRouter casing, and Active Model hint', async () => {
  const prevStorage = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };

  try {
    const { doc } = setupConnectEnv();
    const origMcStatus = globalThis.rjMusmul.museCode.getStatus;
    const origUsageSummary = globalThis.rjMusmul.usage.getSummary;
    globalThis.rjMusmul.museCode.getStatus = async () => {
      const base = await origMcStatus();
      return {
        ...base,
        cliInstalled: false,
        cliPath: null,
        configPath: '/home/u/.config/muse/settings.json',
        currentModel: 'anthropic/claude-sonnet-5.6',
        currentBaseUrl: 'https://openrouter.ai/api/v1',
        proxy: {
          ...base.proxy,
          enabled: false,
          running: false
        }
      };
    };
    globalThis.rjMusmul.usage.getSummary = async () => {
      const base = await origUsageSummary();
      return {
        ...base,
        museTotalTurns: 0,
        museTotalQuotaDeltaPercent: 0,
        museEstimatedInputTokens: 0,
        museEstimatedOutputTokens: 0,
        museEstimatedTotalTokens: 0,
        byokTotalRequests: 0,
        byokExactRequests: 0,
        byokInputTokens: 0,
        byokOutputTokens: 0,
        byokTotalTokens: 0,
        museRows: [],
        byokRows: [],
        hourlySeries: [],
        dailySeries: []
      };
    };

    const relayStatus = {
      enabled: false,
      bindHost: '127.0.0.1',
      port: 18422,
      lanRunning: false,
      lanUrl: null,
      lanError: null,
      workerBaseUrl: 'https://relay.example.workers.dev',
      workerConfigured: true,
      workerSecretConfigured: true,
      workerConnected: false,
      workerPeers: 0,
      workerError: null,
      activePairings: 0,
      revokedPairings: 0
    };
    globalThis.rjMusmul.mobileRelay = {
      status: async () => ({ ...relayStatus }),
      interfaces: async () => [{ address: '127.0.0.1', name: 'Loopback', kind: 'loopback', label: '127.0.0.1' }],
      listPairings: async () => [],
      configure: async () => ({ ...relayStatus }),
      start: async () => ({ ...relayStatus, enabled: true }),
      stop: async () => ({ ...relayStatus, enabled: false }),
      testWorker: async () => ({ ok: true, latencyMs: 12 }),
      pair: async () => ({}),
      revoke: async () => ({ ok: true, roomRotated: false }),
      onChanged: () => () => {}
    };

    const { bootstrapApp } = await import('../../frontend/app.js');
    const { navigateTo } = await import('../../frontend/router.js');
    const { setState } = await import('../../frontend/state.js');

    setState({ connectTab: 'proxy' });
    await bootstrapApp();
    navigateTo('connect');
    await new Promise((r) => setTimeout(r, 30));

    // P2-11: stopped proxy shows muted Configured Endpoint
    const epRow = doc.querySelector('.connect-endpoint-row');
    assert.ok(epRow.classList.contains('is-stopped'));
    assert.equal(epRow.querySelector('.connect-endpoint-label').textContent, 'Configured Endpoint');

    // P2-12: OpenRouter preset badge casing + Active Model source hint when CLI not detected
    assert.ok(doc.body.textContent.includes('OpenRouter'));
    assert.equal(doc.body.textContent.includes('Openrouter'), false);
    assert.ok(doc.querySelector('.connect-diag-sub').textContent.includes('~/.config/muse/settings.json'));

    // P2-11: Usage Analytics clean dash when counts are 0 + separated Reset button
    doc.getElementById('connectTab_analytics').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 30));
    const kpiSubs = doc.querySelectorAll('.connect-kpi-sub').map((el) => el.textContent);
    assert.equal(kpiSubs[0], '-');
    assert.equal(kpiSubs[2], '-');
    assert.ok(doc.querySelector('.connect-usage-reset-wrap #connectUsageResetBtn'));

    // P2-07: User manually collapses configured Worker accordion -> persisted across live tab re-enter
    doc.getElementById('connectTab_relay').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(doc.getElementById('mobileRelayWorkerPanel').hidden, false);
    doc.getElementById('mobileRelayWorkerToggleBtn').dispatchEvent({ type: 'click' });
    assert.equal(store.get('rjmm:connectWorkerOpen'), '0');
    assert.equal(doc.getElementById('mobileRelayWorkerPanel').hidden, true);

    // Re-enter Relay tab -> stays collapsed despite workerConfigured: true
    doc.getElementById('connectTab_api').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));
    doc.getElementById('connectTab_relay').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(doc.getElementById('mobileRelayWorkerPanel').hidden, true);

    // A6: Mobile Relay stopped badge is 'Stopped' and toggle uses 'Active'/'Off'
    assert.equal(doc.getElementById('mobileRelayStatusBadge').textContent, 'Stopped');
    assert.equal(doc.getElementById('mobileRelayEnableText').textContent, 'Off');
    assert.equal(doc.getElementById('mobileRelayStatusDesc').textContent.includes('Off'), false);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('Phase 5.1 Tier A/B Connect: sr-only h1, dynamic Add Provider title on preset switch, CLI menu arrow nav, QR cleanup, and Worker URL validation', async () => {
  const { doc } = setupConnectEnv();
  const { setState } = await import('../../frontend/state.js');
  const { renderConnectPage } = await import('../../frontend/pages/connect.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');

  setState({ connectTab: 'proxy' });
  const stage = doc.getElementById('pageStage');
  const cleanup = renderConnectPage(stage);
  await new Promise((r) => setTimeout(r, 20));

  const h1 = stage.querySelector('h1.sr-only');
  assert.ok(h1 && h1.textContent === 'Connect');
  assert.equal(doc.getElementById('connectTab_proxy').getAttribute('aria-controls'), 'connectPaneHost');
  assert.equal(doc.getElementById('connectPaneHost').getAttribute('aria-labelledby'), 'connectTab_proxy');

  // Dynamic Add Provider title on preset switch
  doc.getElementById('connectMcAddProviderBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  const titleEl = doc.querySelector('.rc-modal-title');
  assert.ok(titleEl.textContent.startsWith('Add Provider ('));
  const presetSel = doc.getElementById('mcProvPresetSelect');
  presetSel.value = 'ollama';
  presetSel.dispatchEvent({ type: 'change' });
  assert.equal(titleEl.textContent, 'Add Provider (Ollama (Local))');
  closeAllModals({ immediate: true });

  // CLI Actions menu roving ArrowDown/Escape
  const cliBtn = doc.getElementById('connectMcCliActionsBtn');
  cliBtn.dispatchEvent({ type: 'keydown', key: 'ArrowDown', preventDefault() {} });
  assert.equal(cliBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, doc.getElementById('connectMcOfficialBtn'));
  doc.getElementById('connectMcCliActionsMenu').dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    preventDefault() {},
    stopPropagation() {}
  });
  assert.equal(cliBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, cliBtn);

  // Worker URL client-side validation rejects non-HTTPS before IPC
  doc.getElementById('connectTab_relay').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 20));
  const workerInp = doc.getElementById('mobileRelayWorkerUrlInput');
  workerInp.value = 'http://insecure.example.com';
  workerInp.dispatchEvent({ type: 'input' });
  doc.getElementById('mobileRelaySaveWorkerBtn').dispatchEvent({ type: 'click' });
  assert.ok(doc.getElementById('mobileRelayWorkerHint').textContent.includes('HTTPS'));

  cleanup?.();
});

test('Sub-Phase 5.4 A6/B6/B9/B11/A13: Connect standardized labels, Rotate Token order, preset badges, worker action symmetry, and stacked BYOK cells', async () => {
  const { doc, apiState } = setupConnectEnv();
  apiState.tunnelMode = 'named';
  globalThis.rjMusmul.mobileRelay = {
    status: async () => ({
      enabled: false,
      bindHost: '127.0.0.1',
      port: 18422,
      lanRunning: false,
      lanUrl: null,
      lanError: null,
      workerBaseUrl: '',
      workerConfigured: false,
      workerSecretConfigured: false,
      workerConnected: false,
      workerError: null,
      workerPeers: 0
    }),
    interfaces: async () => [{ address: '127.0.0.1', name: 'Loopback', kind: 'loopback', label: '127.0.0.1' }],
    listPairings: async () => []
  };
  const { setState } = await import('../../frontend/state.js');
  const { renderConnectPage } = await import('../../frontend/pages/connect.js');

  setState({ connectTab: 'api' });
  const stage = doc.getElementById('pageStage');
  const cleanup = renderConnectPage(stage);
  await new Promise((r) => setTimeout(r, 25));

  // A6: Tunnel Hostname commit verb unified to Apply
  assert.equal(doc.getElementById('connectTunnelHostSaveBtn').textContent, 'Apply');

  // B6: Rotate Token placed BEFORE Local Bearer Auth switch so right-edge switches align
  doc.getElementById('connectTab_proxy').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 20));
  const rotateBtn = doc.getElementById('connectMcProxyRotateBtn');
  const authSwitchWrap = doc.getElementById('connectMcProxyAuthSwitch').parentNode;
  const authControls = rotateBtn.parentNode;
  const kids = Array.from(authControls.children || authControls.childNodes);
  assert.ok(kids.indexOf(rotateBtn) >= 0 && kids.indexOf(rotateBtn) < kids.indexOf(authSwitchWrap.parentNode));

  // A6/B9: Mobile Relay plain Test/Apply buttons + matching .mobile-relay-worker-actions wrappers
  doc.getElementById('connectTab_relay').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(doc.getElementById('mobileRelayEnableText').textContent, 'Off');
  assert.equal(doc.getElementById('mobileRelayStatusBadge').textContent, 'Stopped');
  const testWorkerBtn = doc.getElementById('mobileRelayTestWorkerBtn');
  const saveWorkerBtn = doc.getElementById('mobileRelaySaveWorkerBtn');
  assert.equal(testWorkerBtn.querySelector('svg'), null);
  assert.equal(testWorkerBtn.textContent.trim(), 'Test');
  assert.equal(saveWorkerBtn.querySelector('svg'), null);
  assert.equal(saveWorkerBtn.textContent.trim(), 'Apply');
  assert.equal(doc.querySelectorAll('.mobile-relay-worker-row .mobile-relay-worker-actions').length, 2);

  // CSS invariants: B6 responsive preset grid + B9 equal trailing actions + B11 stacked table cell
  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  assert.ok(pagesCss.includes('@media (max-width: 1000px)'));
  assert.ok(/\.mobile-relay-worker-actions\s*\{[\s\S]*?min-width:\s*132px;/.test(pagesCss));
  assert.ok(pagesCss.includes('.connect-cell-stacked'));

  cleanup?.();
});
