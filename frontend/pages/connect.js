import {
  enhanceNumberStepper,
  makeSwitchControl,
  syncStepper
} from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import {
  destroyPaginationBar,
  mountPaginationBar,
  paginateItems
} from '../components/pagination.js';
import { showToast } from '../components/toast.js';
import { setModalOverlayDelta } from '../router.js';
import {
  connectApi,
  formatIpcError,
  museCodeApi,
  usageApi
} from '../services/ipc_bridge.js';
import {
  commitSliceIfCurrent,
  getState,
  nextSliceSeq,
  setState
} from '../state.js';

const CONNECT_TABS = Object.freeze([
  { id: 'api', label: 'Agent API', icon: 'plug' },
  { id: 'proxy', label: 'Muse Code Proxy', icon: 'terminal' },
  { id: 'analytics', label: 'Usage Analytics', icon: 'barChart' }
]);

const USAGE_RANGES = Object.freeze([
  { id: '24h', label: '24h' },
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: 'all', label: 'All' }
]);

const API_SCOPE_OPTIONS = Object.freeze([
  { value: 'read', label: 'Read only (read)' },
  { value: 'generate', label: 'Generate and cancel (generate)' },
  { value: 'staff', label: 'Manage employees (staff)' }
]);

const TUNNEL_MODE_OPTIONS = Object.freeze([
  { value: 'off', label: 'Off (local / LAN only)' },
  { value: 'quick', label: 'Quick Tunnel (trycloudflare.com)' },
  { value: 'named', label: 'Named Tunnel (custom domain)' }
]);

const ACCESS_MODE_OPTIONS = Object.freeze([
  { value: 'local', label: 'Local only (127.0.0.1)' },
  { value: 'lan', label: 'LAN (private network)' }
]);

const RESET_SCOPE_OPTIONS = Object.freeze([
  { value: 'all', label: 'All usage (Muse + BYOK)' },
  { value: 'muse', label: 'Muse accounts only' },
  { value: 'byok', label: 'BYOK external providers only' }
]);

let busyAction = null;
let lastExportedPayload = null;
let lastConnectTab = null;
let lastPaneFingerprint = null;
let pendingConnectRepaint = false;
let boundFocusOutPane = null;
let focusOutHandler = null;

function unbindFocusOutGuard() {
  if (boundFocusOutPane && focusOutHandler) {
    boundFocusOutPane.removeEventListener('focusout', focusOutHandler);
  }
  boundFocusOutPane = null;
  focusOutHandler = null;
}

function resetConnectRenderCache() {
  lastConnectTab = null;
  lastPaneFingerprint = null;
  pendingConnectRepaint = false;
  unbindFocusOutGuard();
}

function isEditableControl(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = String(el.getAttribute?.('type') || el.type || 'text').toLowerCase();
    return type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit';
  }
  return false;
}

function hasActiveEditableInside(pane) {
  if (!pane || typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active || !isEditableControl(active)) return false;
  return typeof pane.contains === 'function' ? pane.contains(active) : false;
}

function armFocusOutGuard(pane) {
  if (!pane || boundFocusOutPane === pane) return;
  unbindFocusOutGuard();
  const handler = (evt) => {
    unbindFocusOutGuard();
    const related = evt?.relatedTarget;
    if (related && pane.contains?.(related) && isEditableControl(related)) {
      armFocusOutGuard(pane);
      return;
    }
    if (!pendingConnectRepaint) return;
    const flush = () => {
      if (!pendingConnectRepaint) return;
      if (getState().route !== 'connect' || getState().overlayCount > 0) return;
      const livePane = document.getElementById('connectPaneHost');
      if (!livePane) return;
      if (hasActiveEditableInside(livePane)) {
        armFocusOutGuard(livePane);
        return;
      }
      pendingConnectRepaint = false;
      patchConnectLive(getState());
    };
    if (hasActiveEditableInside(pane)) {
      queueMicrotask(flush);
    } else {
      flush();
    }
  };
  boundFocusOutPane = pane;
  focusOutHandler = handler;
  pane.addEventListener('focusout', handler);
}

function computeConnectFingerprint(tab, st) {
  if (tab === 'proxy') {
    return JSON.stringify({
      tab,
      busyAction,
      mc: st.connectMuseCodeStatus || null,
      presets: st.connectMuseCodePresets || [],
      providers: st.connectMuseCodeProviders || []
    });
  }
  if (tab === 'analytics') {
    const appStatus = st.status || {};
    return JSON.stringify({
      tab,
      busyAction,
      range: st.connectUsageRange || '7d',
      summary: st.connectUsageSummary || null,
      diskFreeBytes: st.studioSnapshot?.diskFreeBytes ?? null,
      diskState: st.studioSnapshot?.diskState || 'ok',
      dbMode: appStatus.dbMode || 'WAL',
      dbSchemaVersion: appStatus.dbSchemaVersion || 0,
      vault: appStatus.vault || null,
      activeViews: appStatus.activeViews ?? 0,
      maxViews: appStatus.maxViews ?? 8,
      sidecars: st.settingsData?.sidecars || null,
      tunnelState: st.connectApiStatus?.tunnel?.state || 'off'
    });
  }
  return JSON.stringify({
    tab: 'api',
    busyAction,
    api: st.connectApiStatus || null,
    requests: st.connectApiRequests || [],
    page: st.connectApiRequestsPage || 1,
    pageSize: st.connectApiRequestsPageSize || 25
  });
}

function overlayHook(open) {
  void setModalOverlayDelta(open ? 1 : -1);
}

function appendAll(parent, ...nodes) {
  for (const n of nodes) {
    if (n) parent.appendChild(n);
  }
  return parent;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNumber(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n)) return '0';
  return Math.round(n).toLocaleString('en-US');
}

function formatCompactTokens(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || !Number.isFinite(Number(bytes))) {
    return 'Unavailable';
  }
  const n = Math.max(0, Number(bytes));
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${Math.round(n)} B`;
}

function formatTimeShort(ts) {
  if (!ts || !Number.isFinite(Number(ts))) return 'Never';
  try {
    const d = new Date(Number(ts));
    return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  } catch {
    return 'Unknown';
  }
}

async function copyText(text, label = 'Copied to clipboard.') {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      showToast(label, 'ok');
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select?.();
    if (typeof document.execCommand === 'function') {
      document.execCommand('copy');
    }
    ta.remove();
    showToast(label, 'ok');
    return true;
  } catch {
    showToast('Unable to copy to clipboard.', 'warn');
    return false;
  }
}

function triggerTextDownload(filename, content, mimeType) {
  lastExportedPayload = { filename, content, mimeType };
  try {
    if (
      typeof Blob === 'function' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function' &&
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function'
    ) {
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click?.();
      a.remove();
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failure
        }
      }, 1000);
      return true;
    }
  } catch {
    // Fall back to clipboard in headless environments
  }
  return false;
}

export function getLastExportedUsagePayload() {
  return lastExportedPayload;
}

function createSelect(id, options, selectedValue, ariaLabel) {
  const sel = document.createElement('select');
  sel.id = id;
  sel.className = 'field-select rj-select';
  if (ariaLabel) {
    sel.setAttribute('aria-label', ariaLabel);
  }
  for (const opt of options) {
    const el = document.createElement('option');
    el.value = opt.value;
    el.textContent = opt.label;
    if (opt.value === selectedValue) {
      el.selected = true;
      el.setAttribute('selected', '');
    }
    sel.appendChild(el);
  }
  sel.value = selectedValue;
  return sel;
}

export async function refreshConnectState({
  api = true,
  museCode = true,
  usage = true,
  requests = true
} = {}) {
  const tasks = [];

  if (api) {
    const seq = nextSliceSeq('connectApiStatus');
    tasks.push(
      connectApi
        .getStatus()
        .then((status) => {
          commitSliceIfCurrent('connectApiStatus', seq, status);
        })
        .catch(() => undefined)
    );
  }

  if (requests) {
    const reqSeq = nextSliceSeq('connectApiRequests');
    tasks.push(
      connectApi
        .recentRequests(200)
        .then((list) => {
          commitSliceIfCurrent('connectApiRequests', reqSeq, Array.isArray(list) ? list : []);
        })
        .catch(() => undefined)
    );
  }

  if (museCode) {
    const seq = nextSliceSeq('connectMuseCodeStatus');
    tasks.push(
      Promise.all([
        museCodeApi.getStatus().catch(() => null),
        museCodeApi.listPresets().catch(() => []),
        museCodeApi.listProviders().catch(() => [])
      ]).then(([status, presets, providers]) => {
        commitSliceIfCurrent('connectMuseCodeStatus', seq, status, {
          connectMuseCodePresets: Array.isArray(presets) ? presets : [],
          connectMuseCodeProviders: Array.isArray(providers) ? providers : []
        });
      })
    );
  }

  if (usage) {
    const range = getState().connectUsageRange || '7d';
    const seq = nextSliceSeq('connectUsageSummary');
    tasks.push(
      usageApi
        .getSummary(range)
        .then((summary) => {
          commitSliceIfCurrent('connectUsageSummary', seq, summary);
        })
        .catch(() => undefined)
    );
  }

  await Promise.all(tasks);
}

// ------------------------------------------------------------------ Modals

function openClientSetupModal(apiStatus) {
  const baseUrl =
    apiStatus?.urls?.[0] || apiStatus?.localUrl || `http://127.0.0.1:${apiStatus?.port || 47821}`;
  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        'rj-musmul': {
          url: `${baseUrl}/mcp`,
          headers: {
            Authorization: 'Bearer msk_YOUR_API_KEY'
          }
        }
      }
    },
    null,
    2
  );
  const cliSnippet = `node cli/rjmusmul.mjs --url ${baseUrl} --token msk_YOUR_API_KEY status`;

  openFormModal({
    title: 'Client Setup Snippets',
    size: 'lg',
    hideFooter: true,
    onOpenChange: overlayHook,
    renderContent: (body, close) => {
      const intro = document.createElement('p');
      intro.className = 'field-hint';
      intro.textContent =
        'Point Claude Desktop, Cursor, or any Streamable HTTP MCP client at /mcp, or invoke REST /v1 via cli/rjmusmul.mjs.';
      body.appendChild(intro);

      const mcpLabel = document.createElement('div');
      mcpLabel.className = 'connect-snippet-head';
      const mcpTitle = document.createElement('span');
      mcpTitle.className = 'field-label';
      mcpTitle.textContent = 'MCP Client Configuration (JSON)';
      const copyMcpBtn = document.createElement('button');
      copyMcpBtn.type = 'button';
      copyMcpBtn.className = 'btn btn--sm';
      copyMcpBtn.innerHTML = `${ICONS.copy} Copy JSON`;
      copyMcpBtn.addEventListener('click', () => void copyText(mcpSnippet, 'MCP config copied.'));
      appendAll(mcpLabel, mcpTitle, copyMcpBtn);
      body.appendChild(mcpLabel);

      const mcpPre = document.createElement('pre');
      mcpPre.className = 'connect-code-block';
      mcpPre.textContent = mcpSnippet;
      body.appendChild(mcpPre);

      const cliLabel = document.createElement('div');
      cliLabel.className = 'connect-snippet-head';
      const cliTitle = document.createElement('span');
      cliTitle.className = 'field-label';
      cliTitle.textContent = 'Standalone CLI Example';
      const copyCliBtn = document.createElement('button');
      copyCliBtn.type = 'button';
      copyCliBtn.className = 'btn btn--sm';
      copyCliBtn.innerHTML = `${ICONS.copy} Copy Command`;
      copyCliBtn.addEventListener('click', () => void copyText(cliSnippet, 'CLI command copied.'));
      appendAll(cliLabel, cliTitle, copyCliBtn);
      body.appendChild(cliLabel);

      const cliPre = document.createElement('pre');
      cliPre.className = 'connect-code-block';
      cliPre.textContent = cliSnippet;
      body.appendChild(cliPre);

      const foot = document.createElement('div');
      foot.className = 'connect-modal-inline-actions';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'btn';
      closeBtn.textContent = 'Close';
      closeBtn.addEventListener('click', () => close());
      foot.appendChild(closeBtn);
      body.appendChild(foot);
    }
  });
}

function openOneTimeTokenModal(created) {
  openFormModal({
    title: 'API Key Created',
    size: 'md',
    hideFooter: true,
    onOpenChange: overlayHook,
    renderContent: (body, close) => {
      const alert = document.createElement('div');
      alert.className = 'notice-banner';
      alert.textContent =
        'Copy this token now. Only its SHA-256 hash is stored in SQLite, so the secret cannot be shown again.';
      body.appendChild(alert);

      const meta = document.createElement('div');
      meta.className = 'field-hint';
      meta.textContent = `Name: ${created.key?.name || ''} | Scope: ${created.key?.scope || ''}`;
      body.appendChild(meta);

      const row = document.createElement('div');
      row.className = 'connect-token-reveal';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.id = 'connectCreatedTokenInput';
      inp.className = 'field-input mono';
      inp.readOnly = true;
      inp.value = created.token || '';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.id = 'connectCopyCreatedTokenBtn';
      copyBtn.className = 'btn btn--primary btn--sm';
      copyBtn.innerHTML = `${ICONS.copy} Copy Token`;
      copyBtn.addEventListener('click', () =>
        void copyText(created.token || '', 'API key token copied.')
      );
      appendAll(row, inp, copyBtn);
      body.appendChild(row);

      const foot = document.createElement('div');
      foot.className = 'connect-modal-inline-actions';
      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'btn';
      doneBtn.textContent = 'Done';
      doneBtn.addEventListener('click', () => close());
      foot.appendChild(doneBtn);
      body.appendChild(foot);
    }
  });
}

function openCreateApiKeyModal() {
  let nameInput = null;
  let scopeSelect = null;

  openFormModal({
    title: 'Create API Key',
    size: 'sm',
    submitLabel: 'Create Key',
    submittingLabel: 'Creating…',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      const nameRow = document.createElement('div');
      nameRow.className = 'field-group';
      const nameLbl = document.createElement('label');
      nameLbl.className = 'field-label';
      nameLbl.setAttribute('for', 'connectKeyNameInput');
      nameLbl.textContent = 'Key Name';
      nameInput = document.createElement('input');
      nameInput.id = 'connectKeyNameInput';
      nameInput.type = 'text';
      nameInput.className = 'field-input';
      nameInput.maxLength = 40;
      nameInput.placeholder = 'Cursor Local';
      appendAll(nameRow, nameLbl, nameInput);

      const scopeRow = document.createElement('div');
      scopeRow.className = 'field-group';
      const scopeLbl = document.createElement('label');
      scopeLbl.className = 'field-label';
      scopeLbl.setAttribute('for', 'connectKeyScopeSelect');
      scopeLbl.textContent = 'Scope';
      scopeSelect = createSelect('connectKeyScopeSelect', API_SCOPE_OPTIONS, 'generate', 'API key scope');
      const scopeHint = document.createElement('p');
      scopeHint.className = 'field-hint';
      scopeHint.textContent =
        'read: inspect status/library; generate: run Studio jobs; staff: manage AI employees and tasks.';
      appendAll(scopeRow, scopeLbl, scopeSelect, scopeHint);

      appendAll(body, nameRow, scopeRow);
      CustomSelect.initAll(body, { overlay: true, onOpenChange: overlayHook });
    },
    onSubmit: async (_body, close, ctx) => {
      const name = String(nameInput?.value || '').trim();
      const scope = scopeSelect?.value || 'generate';
      if (!name) {
        throw new Error('Key name is required.');
      }
      const created = await connectApi.createKey(name, scope);
      await refreshConnectState({ api: true, museCode: false, usage: false, requests: false });
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
      if (!ctx?.isClosed?.()) {
        close({ immediate: true });
        queueMicrotask(() => {
          if (getState().route === 'connect') {
            openOneTimeTokenModal(created);
          }
        });
      }
      return false;
    }
  });
}

function openTunnelTokenModal() {
  let tokenInput = null;
  openFormModal({
    title: 'Set Cloudflare Tunnel Token',
    size: 'sm',
    submitLabel: 'Save Token',
    submittingLabel: 'Saving…',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      const group = document.createElement('div');
      group.className = 'field-group';
      const lbl = document.createElement('label');
      lbl.className = 'field-label';
      lbl.setAttribute('for', 'connectTunnelTokenInput');
      lbl.textContent = 'Tunnel Token';
      tokenInput = document.createElement('input');
      tokenInput.id = 'connectTunnelTokenInput';
      tokenInput.type = 'password';
      tokenInput.className = 'field-input mono';
      tokenInput.placeholder = 'Paste Cloudflare Zero Trust token';
      const hint = document.createElement('p');
      hint.className = 'field-hint';
      hint.textContent =
        'Stored encrypted in OS Vault and passed only via environment variable to cloudflared.';
      appendAll(group, lbl, tokenInput, hint);
      body.appendChild(group);
    },
    onSubmit: async () => {
      const token = String(tokenInput?.value || '').trim();
      if (!token) {
        throw new Error('Tunnel token is required.');
      }
      const next = await connectApi.setTunnelToken(token);
      const seq = nextSliceSeq('connectApiStatus');
      commitSliceIfCurrent('connectApiStatus', seq, next);
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
      showToast('Tunnel token saved to OS Vault.', 'ok');
      return true;
    }
  });
}

function openProviderModal({ existing = null, preset = null, presets = [] } = {}) {
  const isEdit = Boolean(existing);
  const effectivePresets =
    presets.length > 0
      ? presets
      : [
          {
            preset: 'custom',
            label: 'Custom Relay / Local',
            defaultName: 'Custom API',
            baseUrl: '',
            authMode: 'bearer',
            defaultModel: '',
            hint: 'Any OpenAI-compatible relay or local gateway.'
          }
        ];

  const initialPreset = existing?.preset || preset?.preset || effectivePresets[0].preset;
  const matchedPreset =
    preset || effectivePresets.find((p) => p.preset === initialPreset) || effectivePresets[0];

  let nameInput = null;
  let presetSelect = null;
  let baseUrlInput = null;
  let authModeSelect = null;
  let apiKeyInput = null;
  let clearKeyCheckbox = null;
  let modelInput = null;
  let hintEl = null;

  openFormModal({
    title: isEdit ? `Edit Provider: ${existing.name}` : `Add Provider (${matchedPreset.label})`,
    size: 'md',
    submitLabel: isEdit ? 'Save Provider' : 'Add Provider',
    submittingLabel: 'Saving…',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      hintEl = document.createElement('p');
      hintEl.className = 'field-hint';
      hintEl.textContent = matchedPreset.hint || '';
      body.appendChild(hintEl);

      const grid = document.createElement('div');
      grid.className = 'connect-form-grid';

      const nameGroup = document.createElement('div');
      nameGroup.className = 'field-group';
      const nameLbl = document.createElement('label');
      nameLbl.className = 'field-label';
      nameLbl.setAttribute('for', 'mcProvNameInput');
      nameLbl.textContent = 'Display Name';
      nameInput = document.createElement('input');
      nameInput.id = 'mcProvNameInput';
      nameInput.type = 'text';
      nameInput.className = 'field-input';
      nameInput.value = existing?.name ?? matchedPreset.defaultName ?? '';
      nameInput.placeholder = 'OpenRouter';
      appendAll(nameGroup, nameLbl, nameInput);

      const presetGroup = document.createElement('div');
      presetGroup.className = 'field-group';
      const presetLbl = document.createElement('label');
      presetLbl.className = 'field-label';
      presetLbl.setAttribute('for', 'mcProvPresetSelect');
      presetLbl.textContent = 'Preset';
      presetSelect = createSelect(
        'mcProvPresetSelect',
        effectivePresets.map((p) => ({ value: p.preset, label: p.label })),
        initialPreset,
        'Provider preset'
      );
      appendAll(presetGroup, presetLbl, presetSelect);

      appendAll(grid, nameGroup, presetGroup);
      body.appendChild(grid);

      const urlGroup = document.createElement('div');
      urlGroup.className = 'field-group';
      const urlLbl = document.createElement('label');
      urlLbl.className = 'field-label';
      urlLbl.setAttribute('for', 'mcProvBaseUrlInput');
      urlLbl.textContent = 'OpenAI-Compatible Base URL';
      baseUrlInput = document.createElement('input');
      baseUrlInput.id = 'mcProvBaseUrlInput';
      baseUrlInput.type = 'text';
      baseUrlInput.className = 'field-input mono';
      baseUrlInput.value = existing?.baseUrl ?? matchedPreset.baseUrl ?? '';
      baseUrlInput.placeholder = 'https://openrouter.ai/api/v1';
      appendAll(urlGroup, urlLbl, baseUrlInput);
      body.appendChild(urlGroup);

      const row2 = document.createElement('div');
      row2.className = 'connect-form-grid';

      const modelGroup = document.createElement('div');
      modelGroup.className = 'field-group';
      const modelLbl = document.createElement('label');
      modelLbl.className = 'field-label';
      modelLbl.setAttribute('for', 'mcProvModelInput');
      modelLbl.textContent = 'Default Model';
      modelInput = document.createElement('input');
      modelInput.id = 'mcProvModelInput';
      modelInput.type = 'text';
      modelInput.className = 'field-input mono';
      modelInput.value = existing?.model ?? matchedPreset.defaultModel ?? '';
      modelInput.placeholder = 'google/gemini-2.5-pro';
      appendAll(modelGroup, modelLbl, modelInput);

      const authGroup = document.createElement('div');
      authGroup.className = 'field-group';
      const authLbl = document.createElement('label');
      authLbl.className = 'field-label';
      authLbl.setAttribute('for', 'mcProvAuthSelect');
      authLbl.textContent = 'Upstream Auth';
      authModeSelect = createSelect(
        'mcProvAuthSelect',
        [
          { value: 'bearer', label: 'Bearer API key' },
          { value: 'none', label: 'None (local gateway)' }
        ],
        existing?.authMode ?? matchedPreset.authMode ?? 'bearer',
        'Upstream auth mode'
      );
      appendAll(authGroup, authLbl, authModeSelect);

      appendAll(row2, modelGroup, authGroup);
      body.appendChild(row2);

      const keyGroup = document.createElement('div');
      keyGroup.className = 'field-group';
      const keyLbl = document.createElement('label');
      keyLbl.className = 'field-label';
      keyLbl.setAttribute('for', 'mcProvApiKeyInput');
      keyLbl.textContent = existing?.hasApiKey
        ? `API Key (saved: ${existing.maskedApiKey || '****'})`
        : 'API Key (stored in OS Vault)';
      apiKeyInput = document.createElement('input');
      apiKeyInput.id = 'mcProvApiKeyInput';
      apiKeyInput.type = 'password';
      apiKeyInput.className = 'field-input mono';
      apiKeyInput.placeholder = existing?.hasApiKey
        ? 'Leave blank to keep existing key'
        : 'sk-...';
      appendAll(keyGroup, keyLbl, apiKeyInput);

      if (existing?.hasApiKey) {
        const clearRow = document.createElement('label');
        clearRow.className = 'connect-inline-check';
        clearKeyCheckbox = document.createElement('input');
        clearKeyCheckbox.type = 'checkbox';
        clearKeyCheckbox.id = 'mcProvClearKeyCheck';
        clearKeyCheckbox.className = 'rj-checkbox';
        const txt = document.createElement('span');
        txt.textContent = 'Remove saved API key from vault';
        appendAll(clearRow, clearKeyCheckbox, txt);
        keyGroup.appendChild(clearRow);
      }
      body.appendChild(keyGroup);

      if (Array.isArray(existing?.availableModels) && existing.availableModels.length > 0) {
        const discoveredGroup = document.createElement('div');
        discoveredGroup.className = 'field-group';
        const dLbl = document.createElement('label');
        dLbl.className = 'field-label';
        dLbl.setAttribute('for', 'mcProvDiscoveredSelect');
        dLbl.textContent = `Discovered Models (${existing.availableModels.length})`;
        const dSel = createSelect(
          'mcProvDiscoveredSelect',
          [
            { value: '', label: 'Select a tested model to fill…' },
            ...existing.availableModels.map((m) => ({ value: m, label: m }))
          ],
          '',
          'Discovered models'
        );
        dSel.addEventListener('change', () => {
          if (dSel.value && modelInput) {
            modelInput.value = dSel.value;
          }
        });
        appendAll(discoveredGroup, dLbl, dSel);
        body.appendChild(discoveredGroup);
      }

      presetSelect.addEventListener('change', () => {
        const chosen = effectivePresets.find((p) => p.preset === presetSelect.value);
        if (!chosen) return;
        if (hintEl) hintEl.textContent = chosen.hint || '';
        if (!isEdit) {
          if (nameInput && !nameInput.dataset.userEdited) nameInput.value = chosen.defaultName || '';
          if (baseUrlInput) baseUrlInput.value = chosen.baseUrl || '';
          if (modelInput) modelInput.value = chosen.defaultModel || '';
          if (authModeSelect) {
            authModeSelect.value = chosen.authMode || 'bearer';
            CustomSelect.refresh(authModeSelect);
          }
        }
      });

      nameInput.addEventListener('input', () => {
        nameInput.dataset.userEdited = '1';
      });

      CustomSelect.initAll(body, { overlay: true, onOpenChange: overlayHook });
    },
    onSubmit: async () => {
      const payload = {
        id: existing?.id,
        name: String(nameInput?.value || '').trim(),
        preset: presetSelect?.value || 'custom',
        baseUrl: String(baseUrlInput?.value || '').trim(),
        model: String(modelInput?.value || '').trim(),
        authMode: authModeSelect?.value || 'bearer',
        apiKey: String(apiKeyInput?.value || '').trim() || undefined,
        clearApiKey: Boolean(clearKeyCheckbox?.checked)
      };
      if (!payload.name) {
        throw new Error('Provider name is required.');
      }
      if (!payload.baseUrl) {
        throw new Error('Base URL is required.');
      }
      await museCodeApi.saveProvider(payload);
      await refreshConnectState({ api: false, museCode: true, usage: false, requests: false });
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
      showToast(isEdit ? `Updated ${payload.name}.` : `Added ${payload.name}.`, 'ok');
      return true;
    }
  });
}

function openUsageResetModal() {
  let scopeSelect = null;
  openFormModal({
    title: 'Reset Usage Analytics',
    size: 'sm',
    submitLabel: 'Reset Data',
    submittingLabel: 'Resetting…',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      if (ctx?.submitBtn) {
        ctx.submitBtn.className = 'btn btn--danger';
      }
      const warn = document.createElement('p');
      warn.className = 'field-hint';
      warn.textContent =
        'Permanently clears selected daily and hourly usage records from SQLite.';
      const group = document.createElement('div');
      group.className = 'field-group';
      const lbl = document.createElement('label');
      lbl.className = 'field-label';
      lbl.setAttribute('for', 'connectUsageResetScopeSelect');
      lbl.textContent = 'Reset Scope';
      scopeSelect = createSelect(
        'connectUsageResetScopeSelect',
        RESET_SCOPE_OPTIONS,
        'all',
        'Usage reset scope'
      );
      appendAll(group, lbl, scopeSelect);
      appendAll(body, warn, group);
      CustomSelect.initAll(body, { overlay: true, onOpenChange: overlayHook });
    },
    onSubmit: async () => {
      const scope = scopeSelect?.value || 'all';
      await usageApi.reset(scope);
      await refreshConnectState({ api: false, museCode: false, usage: true, requests: false });
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
      showToast(`Cleared usage records (${scope}).`, 'ok');
      return true;
    }
  });
}

// ------------------------------------------------------------------ Tab 1: Agent API

function renderApiPane(paneEl, st) {
  CustomSelect.destroyAll(paneEl);
  const oldPag = paneEl.querySelector('#connectApiReqPagination');
  if (oldPag) destroyPaginationBar(oldPag);
  paneEl.innerHTML = '';

  const api = st.connectApiStatus || {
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
    tunnel: { state: 'off', progress: null, url: null, error: null, hasToken: false, attempt: 0 },
    keys: [],
    oauth: { clients: [], pending: [] },
    waitsInFlight: 0
  };

  // --- Card 1: Local Server & Endpoints
  const srvCard = document.createElement('section');
  srvCard.className = 'connect-card';

  const srvHead = document.createElement('div');
  srvHead.className = 'connect-card-head';
  const srvTitleWrap = document.createElement('div');
  srvTitleWrap.className = 'connect-card-title-wrap';
  const srvTitle = document.createElement('h3');
  srvTitle.className = 'connect-card-title';
  srvTitle.textContent = 'Local Agent API & MCP Server';
  const srvBadge = document.createElement('span');
  srvBadge.id = 'connectApiStatusBadge';
  srvBadge.className = api.error
    ? 'badge badge--err'
    : api.listening
      ? 'badge badge--ok'
      : 'badge badge--neutral';
  srvBadge.textContent = api.error
    ? 'Bind Error'
    : api.listening
      ? `Listening :${api.port}`
      : 'Stopped';
  appendAll(srvTitleWrap, srvTitle, srvBadge);

  const srvHeadActions = document.createElement('div');
  srvHeadActions.className = 'connect-card-actions';
  const setupBtn = document.createElement('button');
  setupBtn.type = 'button';
  setupBtn.id = 'connectClientSetupBtn';
  setupBtn.className = 'btn btn--sm';
  setupBtn.innerHTML = `${ICONS.fileText} Client Setup`;
  setupBtn.addEventListener('click', () => openClientSetupModal(api));

  const enableLabel = document.createElement('label');
  enableLabel.className = 'connect-switch-label';
  const enableText = document.createElement('span');
  enableText.textContent = api.enabled ? 'Enabled' : 'Disabled';
  const enableSwitch = makeSwitchControl('connectApiEnableSwitch', Boolean(api.enabled), {
    ariaLabel: 'Enable Agent API Server'
  });
  enableSwitch.input.disabled = busyAction === 'apiConfig';
  enableSwitch.input.addEventListener('change', async () => {
    if (busyAction === 'apiConfig') return;
    busyAction = 'apiConfig';
    enableSwitch.input.disabled = true;
    try {
      const next = await connectApi.updateConfig({ enabled: Boolean(enableSwitch.input.checked) });
      const seq = nextSliceSeq('connectApiStatus');
      commitSliceIfCurrent('connectApiStatus', seq, next);
      showToast(
        next?.listening ? `Agent API listening on port ${next.port}.` : 'Agent API stopped.',
        next?.error ? 'err' : 'ok'
      );
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      enableSwitch.input.disabled = false;
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
    }
  });
  appendAll(enableLabel, enableText, enableSwitch.wrap);
  appendAll(srvHeadActions, setupBtn, enableLabel);
  appendAll(srvHead, srvTitleWrap, srvHeadActions);
  srvCard.appendChild(srvHead);

  if (api.error) {
    const errBox = document.createElement('div');
    errBox.className = 'studio-inline-alert';
    const errText = document.createElement('span');
    errText.textContent = api.error;
    errBox.appendChild(errText);
    if (api.suggestedPort) {
      const fixBtn = document.createElement('button');
      fixBtn.type = 'button';
      fixBtn.id = 'connectApiSuggestedPortBtn';
      fixBtn.className = 'btn btn--sm btn--accent-soft';
      fixBtn.disabled = busyAction === 'apiConfig';
      fixBtn.textContent = `Use Port ${api.suggestedPort}`;
      fixBtn.addEventListener('click', async () => {
        if (busyAction === 'apiConfig') return;
        busyAction = 'apiConfig';
        fixBtn.disabled = true;
        try {
          const next = await connectApi.updateConfig({ port: api.suggestedPort, enabled: true });
          const seq = nextSliceSeq('connectApiStatus');
          commitSliceIfCurrent('connectApiStatus', seq, next);
          showToast(`Switched Agent API to port ${api.suggestedPort}.`, 'ok');
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        } finally {
          busyAction = null;
          fixBtn.disabled = false;
          if (getState().overlayCount === 0) {
            patchConnectLive(getState());
          }
        }
      });
      errBox.appendChild(fixBtn);
    }
    srvCard.appendChild(errBox);
  }

  const controlsRow = document.createElement('div');
  controlsRow.className = 'connect-controls-row';

  const portGroup = document.createElement('div');
  portGroup.className = 'field-group';
  const portLbl = document.createElement('label');
  portLbl.className = 'field-label';
  portLbl.setAttribute('for', 'connectApiPortInput');
  portLbl.textContent = 'Port (1024-65535)';
  const portInline = document.createElement('div');
  portInline.className = 'connect-inline-field';
  const portInput = document.createElement('input');
  portInput.id = 'connectApiPortInput';
  portInput.type = 'number';
  portInput.setAttribute('min', '1024');
  portInput.setAttribute('max', '65535');
  portInput.setAttribute('step', '1');
  portInput.setAttribute('data-stepper', 'true');
  portInput.setAttribute('data-stepper-size', 'compact');
  portInput.className = 'field-input mono';
  portInput.value = String(api.port || 47821);
  portInput.disabled = busyAction === 'apiPort';
  const portSaveBtn = document.createElement('button');
  portSaveBtn.type = 'button';
  portSaveBtn.id = 'connectApiPortSaveBtn';
  portSaveBtn.className = 'btn btn--sm';
  portSaveBtn.disabled = busyAction === 'apiPort';
  portSaveBtn.textContent = 'Apply';
  const submitApiPort = async ({ fromEnter = false } = {}) => {
    if (busyAction === 'apiPort') return;
    const portVal = Number(portInput.value);
    if (!Number.isInteger(portVal) || portVal < 1024 || portVal > 65535) {
      showToast('Port must be an integer between 1024 and 65535.', 'err');
      return;
    }
    busyAction = 'apiPort';
    portSaveBtn.disabled = true;
    portInput.disabled = true;
    syncStepper(portInput);
    try {
      const next = await connectApi.updateConfig({ port: portVal });
      const seq = nextSliceSeq('connectApiStatus');
      commitSliceIfCurrent('connectApiStatus', seq, next);
      showToast(`Agent API port set to ${portVal}.`, next?.error ? 'warn' : 'ok');
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      portSaveBtn.disabled = false;
      portInput.disabled = false;
      syncStepper(portInput);
      if (getState().overlayCount === 0) {
        patchConnectLive(getState(), { ignoreFocus: fromEnter });
      }
    }
  };
  portSaveBtn.addEventListener('click', () => void submitApiPort());
  portInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault?.();
      void submitApiPort({ fromEnter: true });
    }
  });
  appendAll(portInline, portInput, portSaveBtn);
  enhanceNumberStepper(portInput);
  appendAll(portGroup, portLbl, portInline);

  const accessGroup = document.createElement('div');
  accessGroup.className = 'field-group';
  const accessLbl = document.createElement('label');
  accessLbl.className = 'field-label';
  accessLbl.setAttribute('for', 'connectApiAccessSelect');
  accessLbl.textContent = 'Bind Scope';
  const accessSel = createSelect(
    'connectApiAccessSelect',
    ACCESS_MODE_OPTIONS,
    api.access || 'local',
    'Agent API bind scope'
  );
  accessSel.disabled = busyAction === 'apiAccess';
  accessSel.addEventListener('change', async () => {
    if (busyAction === 'apiAccess') return;
    busyAction = 'apiAccess';
    accessSel.disabled = true;
    CustomSelect.refresh(accessSel);
    try {
      const next = await connectApi.updateConfig({ access: accessSel.value });
      const seq = nextSliceSeq('connectApiStatus');
      commitSliceIfCurrent('connectApiStatus', seq, next);
      showToast(`Agent API access mode updated to ${accessSel.value}.`, 'ok');
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      accessSel.disabled = false;
      CustomSelect.refresh(accessSel);
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
    }
  });
  appendAll(accessGroup, accessLbl, accessSel);

  appendAll(controlsRow, portGroup, accessGroup);
  srvCard.appendChild(controlsRow);

  const primaryBase = api.urls?.[0] || api.localUrl;
  if (api.listening && primaryBase) {
    const endpointsWrap = document.createElement('div');
    endpointsWrap.className = 'connect-endpoints';
    const endpoints = [
      { label: 'REST /v1', url: `${primaryBase}/v1` },
      { label: 'MCP (33 tools)', url: `${primaryBase}/mcp` },
      { label: 'OpenAPI 3.1', url: `${primaryBase}/openapi.json` }
    ];
    for (const ep of endpoints) {
      const row = document.createElement('div');
      row.className = 'connect-endpoint-row';
      const lbl = document.createElement('span');
      lbl.className = 'connect-endpoint-label';
      lbl.textContent = ep.label;
      const code = document.createElement('code');
      code.className = 'connect-endpoint-url mono';
      code.textContent = ep.url;
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn--sm btn--icon';
      copyBtn.setAttribute('title', `Copy ${ep.label} URL`);
      copyBtn.setAttribute('aria-label', `Copy ${ep.label} URL`);
      copyBtn.innerHTML = ICONS.copy;
      copyBtn.addEventListener('click', () => void copyText(ep.url, `${ep.label} URL copied.`));
      appendAll(row, lbl, code, copyBtn);
      endpointsWrap.appendChild(row);
    }
    srvCard.appendChild(endpointsWrap);
  }
  paneEl.appendChild(srvCard);

  // --- Two-column middle row: API Keys + OAuth 2.1
  const midGrid = document.createElement('div');
  midGrid.className = 'connect-grid-2';

  // API Keys Card
  const keysCard = document.createElement('section');
  keysCard.className = 'connect-card';
  const keysHead = document.createElement('div');
  keysHead.className = 'connect-card-head';
  const keysTitle = document.createElement('h3');
  keysTitle.className = 'connect-card-title';
  keysTitle.textContent = `API Keys (${(api.keys || []).filter((k) => !k.revokedAt).length} active)`;
  const createKeyBtn = document.createElement('button');
  createKeyBtn.type = 'button';
  createKeyBtn.id = 'connectCreateKeyBtn';
  createKeyBtn.className = 'btn btn--sm btn--accent-soft';
  createKeyBtn.innerHTML = `${ICONS.plus} Create Key`;
  createKeyBtn.addEventListener('click', () => openCreateApiKeyModal());
  appendAll(keysHead, keysTitle, createKeyBtn);
  keysCard.appendChild(keysHead);

  const keysList = document.createElement('div');
  keysList.className = 'connect-list';
  const keys = Array.isArray(api.keys) ? api.keys : [];
  if (keys.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'field-hint';
    empty.textContent = 'No API keys created yet. Create a scoped key for MCP or REST clients.';
    keysList.appendChild(empty);
  } else {
    for (const k of keys) {
      const row = document.createElement('div');
      row.className = `connect-list-row${k.revokedAt ? ' is-revoked' : ''}`;
      row.dataset.keyId = k.id;
      const info = document.createElement('div');
      info.className = 'connect-list-info';
      const top = document.createElement('div');
      top.className = 'connect-list-title';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = k.name;
      const scopeBadge = document.createElement('span');
      scopeBadge.className =
        k.scope === 'staff'
          ? 'badge badge--warn'
          : k.scope === 'generate'
            ? 'badge badge--ok'
            : 'badge badge--neutral';
      scopeBadge.textContent = k.scope;
      appendAll(top, nameSpan, scopeBadge);
      if (k.revokedAt) {
        const revBadge = document.createElement('span');
        revBadge.className = 'badge badge--err';
        revBadge.textContent = 'Revoked';
        top.appendChild(revBadge);
      }
      const sub = document.createElement('div');
      sub.className = 'connect-list-meta mono';
      sub.textContent = `${k.prefix} • Last used: ${formatTimeShort(k.lastUsedAt)}`;
      appendAll(info, top, sub);
      row.appendChild(info);

      if (!k.revokedAt) {
        const revBtn = document.createElement('button');
        revBtn.type = 'button';
        revBtn.className = 'btn btn--sm btn--danger-quiet';
        revBtn.dataset.revokeKeyId = k.id;
        revBtn.textContent = 'Revoke';
        revBtn.addEventListener('click', () => {
          openConfirmModal({
            title: 'Revoke API Key',
            body: `Revoke "${k.name}" (${k.prefix})? Requests using this key will fail immediately.`,
            confirmLabel: 'Revoke Key',
            danger: true,
            onOpenChange: overlayHook,
            onConfirm: async () => {
              const next = await connectApi.revokeKey(k.id);
              const seq = nextSliceSeq('connectApiStatus');
              commitSliceIfCurrent('connectApiStatus', seq, next);
              if (getState().overlayCount === 0) {
                patchConnectLive(getState());
              }
              showToast(`Revoked key "${k.name}".`, 'ok');
              return true;
            }
          });
        });
        row.appendChild(revBtn);
      }
      keysList.appendChild(row);
    }
  }
  keysCard.appendChild(keysList);

  // OAuth 2.1 & Pairing Card
  const oauthCard = document.createElement('section');
  oauthCard.className = 'connect-card';
  const oauthHead = document.createElement('div');
  oauthHead.className = 'connect-card-head';
  const oauthTitle = document.createElement('h3');
  oauthTitle.className = 'connect-card-title';
  oauthTitle.textContent = 'OAuth 2.1 & 6-Digit Pairing';
  oauthHead.appendChild(oauthTitle);
  oauthCard.appendChild(oauthHead);

  const pendingRegion = document.createElement('div');
  pendingRegion.id = 'connectOAuthPendingRegion';
  pendingRegion.className = 'connect-list';
  const pendingConsents = Array.isArray(api.oauth?.pending) ? api.oauth.pending : [];
  if (pendingConsents.length === 0) {
    const quiet = document.createElement('p');
    quiet.className = 'field-hint';
    quiet.textContent =
      'No pending OAuth consent requests. External OAuth 2.1 clients will display a 6-digit pairing code here during sign-in.';
    pendingRegion.appendChild(quiet);
  } else {
    for (const consent of pendingConsents) {
      const pCard = document.createElement('div');
      pCard.className = 'connect-pairing-card';
      pCard.dataset.consentId = consent.id;
      const pHead = document.createElement('div');
      pHead.className = 'connect-list-title';
      const cName = document.createElement('strong');
      cName.textContent = consent.clientName || 'External Client';
      const cHost = document.createElement('span');
      cHost.className = 'connect-list-meta mono';
      cHost.textContent = consent.redirectHost || '';
      appendAll(pHead, cName, cHost);

      const codeRow = document.createElement('div');
      codeRow.className = 'connect-pairing-row';
      const codeEl = document.createElement('code');
      codeEl.className = 'connect-pairing-code mono';
      codeEl.textContent = consent.pairing || '------';
      const copyCodeBtn = document.createElement('button');
      copyCodeBtn.type = 'button';
      copyCodeBtn.className = 'btn btn--sm btn--accent-soft';
      copyCodeBtn.innerHTML = `${ICONS.copy} Copy Code`;
      copyCodeBtn.addEventListener('click', () =>
        void copyText(consent.pairing || '', 'Pairing code copied.')
      );
      appendAll(codeRow, codeEl, copyCodeBtn);

      const meta = document.createElement('div');
      meta.className = 'connect-list-meta';
      const scopesStr = Array.isArray(consent.scopes) ? consent.scopes.join(', ') : '';
      meta.textContent = `Scopes: ${scopesStr || 'read'} • Tries left: ${consent.triesLeft ?? 5} • Expires: ${formatTimeShort(consent.expiresAt)}`;

      appendAll(pCard, pHead, codeRow, meta);
      pendingRegion.appendChild(pCard);
    }
  }
  oauthCard.appendChild(pendingRegion);

  const clientsSub = document.createElement('div');
  clientsSub.className = 'connect-subhead';
  clientsSub.textContent = `Authorized Clients (${(api.oauth?.clients || []).length})`;
  oauthCard.appendChild(clientsSub);

  const clientsList = document.createElement('div');
  clientsList.className = 'connect-list';
  const clients = Array.isArray(api.oauth?.clients) ? api.oauth.clients : [];
  if (clients.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'field-hint';
    empty.textContent = 'No authorized OAuth clients.';
    clientsList.appendChild(empty);
  } else {
    for (const cl of clients) {
      const row = document.createElement('div');
      row.className = 'connect-list-row';
      row.dataset.oauthClientId = cl.id;
      const info = document.createElement('div');
      info.className = 'connect-list-info';
      const top = document.createElement('div');
      top.className = 'connect-list-title';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = cl.name || cl.id;
      top.appendChild(nameSpan);
      for (const sc of cl.scope || []) {
        const b = document.createElement('span');
        b.className = sc === 'staff' ? 'badge badge--warn' : 'badge badge--neutral';
        b.textContent = sc;
        top.appendChild(b);
      }
      const sub = document.createElement('div');
      sub.className = 'connect-list-meta mono';
      sub.textContent = `Active tokens: ${cl.activeTokens ?? 0} • Last used: ${formatTimeShort(cl.lastUsedAt)}`;
      appendAll(info, top, sub);

      const revBtn = document.createElement('button');
      revBtn.type = 'button';
      revBtn.className = 'btn btn--sm btn--danger-quiet';
      revBtn.dataset.revokeOAuthId = cl.id;
      revBtn.textContent = 'Revoke';
      revBtn.addEventListener('click', () => {
        openConfirmModal({
          title: 'Revoke OAuth Client',
          body: `Revoke "${cl.name}" and invalidate all ${cl.activeTokens ?? 0} active refresh tokens?`,
          confirmLabel: 'Revoke Client',
          danger: true,
          onOpenChange: overlayHook,
          onConfirm: async () => {
            const next = await connectApi.revokeOAuthClient(cl.id);
            const seq = nextSliceSeq('connectApiStatus');
            commitSliceIfCurrent('connectApiStatus', seq, next);
            if (getState().overlayCount === 0) {
              patchConnectLive(getState());
            }
            showToast(`Revoked OAuth client "${cl.name}".`, 'ok');
            return true;
          }
        });
      });
      appendAll(row, info, revBtn);
      clientsList.appendChild(row);
    }
  }
  oauthCard.appendChild(clientsList);

  appendAll(midGrid, keysCard, oauthCard);
  paneEl.appendChild(midGrid);

  // --- Card 3: Cloudflare Tunnel
  const tunnel = api.tunnel || {
    state: 'off',
    progress: null,
    url: null,
    error: null,
    hasToken: false,
    attempt: 0
  };
  const tunCard = document.createElement('section');
  tunCard.className = 'connect-card';
  const tunHead = document.createElement('div');
  tunHead.className = 'connect-card-head';
  const tunTitleWrap = document.createElement('div');
  tunTitleWrap.className = 'connect-card-title-wrap';
  const tunTitle = document.createElement('h3');
  tunTitle.className = 'connect-card-title';
  tunTitle.textContent = 'Cloudflare Tunnel (cloudflared)';
  const tunBadge = document.createElement('span');
  tunBadge.id = 'connectTunnelStateBadge';
  tunBadge.className =
    tunnel.state === 'online'
      ? 'badge badge--ok'
      : tunnel.state === 'error'
        ? 'badge badge--err'
        : tunnel.state === 'off'
          ? 'badge badge--neutral'
          : 'badge badge--warn';
  tunBadge.textContent =
    tunnel.state === 'downloading' && typeof tunnel.progress === 'number'
      ? `Downloading ${Math.round(tunnel.progress * 100)}%`
      : tunnel.state || 'off';
  appendAll(tunTitleWrap, tunTitle, tunBadge);

  const tunActions = document.createElement('div');
  tunActions.className = 'connect-card-actions';
  if (tunnel.state === 'error' || tunnel.state === 'retrying') {
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.id = 'connectTunnelRetryBtn';
    retryBtn.className = 'btn btn--sm';
    retryBtn.disabled = busyAction === 'tunnelRetry';
    retryBtn.innerHTML = `${ICONS.reload} Retry`;
    retryBtn.addEventListener('click', async () => {
      if (busyAction === 'tunnelRetry') return;
      busyAction = 'tunnelRetry';
      retryBtn.disabled = true;
      try {
        const next = await connectApi.retryTunnel();
        const seq = nextSliceSeq('connectApiStatus');
        commitSliceIfCurrent('connectApiStatus', seq, next);
        showToast('Retrying Cloudflare tunnel…', 'info');
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      } finally {
        busyAction = null;
        retryBtn.disabled = false;
        if (getState().overlayCount === 0) {
          patchConnectLive(getState());
        }
      }
    });
    tunActions.appendChild(retryBtn);
  }
  appendAll(tunHead, tunTitleWrap, tunActions);
  tunCard.appendChild(tunHead);

  const tunControls = document.createElement('div');
  tunControls.className = 'connect-controls-row';
  const modeGroup = document.createElement('div');
  modeGroup.className = 'field-group';
  const modeLbl = document.createElement('label');
  modeLbl.className = 'field-label';
  modeLbl.setAttribute('for', 'connectTunnelModeSelect');
  modeLbl.textContent = 'Tunnel Mode';
  const modeSel = createSelect(
    'connectTunnelModeSelect',
    TUNNEL_MODE_OPTIONS,
    api.tunnelMode || 'off',
    'Cloudflare tunnel mode'
  );
  modeSel.disabled = busyAction === 'tunnelMode';
  modeSel.addEventListener('change', async () => {
    if (busyAction === 'tunnelMode') return;
    busyAction = 'tunnelMode';
    modeSel.disabled = true;
    CustomSelect.refresh(modeSel);
    try {
      const next = await connectApi.updateConfig({ tunnelMode: modeSel.value });
      const seq = nextSliceSeq('connectApiStatus');
      commitSliceIfCurrent('connectApiStatus', seq, next);
      showToast(`Tunnel mode set to ${modeSel.value}.`, 'ok');
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      modeSel.disabled = false;
      CustomSelect.refresh(modeSel);
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
    }
  });
  appendAll(modeGroup, modeLbl, modeSel);
  tunControls.appendChild(modeGroup);

  if (api.tunnelMode === 'named') {
    const hostGroup = document.createElement('div');
    hostGroup.className = 'field-group';
    const hostLbl = document.createElement('label');
    hostLbl.className = 'field-label';
    hostLbl.setAttribute('for', 'connectTunnelHostInput');
    hostLbl.textContent = 'Public Hostname';
    const hostInline = document.createElement('div');
    hostInline.className = 'connect-inline-field';
    const hostInput = document.createElement('input');
    hostInput.id = 'connectTunnelHostInput';
    hostInput.type = 'text';
    hostInput.className = 'field-input mono';
    hostInput.placeholder = 'api.example.com';
    hostInput.value = api.tunnelHostname || '';
    hostInput.disabled = busyAction === 'tunnelHost';
    const hostSaveBtn = document.createElement('button');
    hostSaveBtn.type = 'button';
    hostSaveBtn.id = 'connectTunnelHostSaveBtn';
    hostSaveBtn.className = 'btn btn--sm';
    hostSaveBtn.disabled = busyAction === 'tunnelHost';
    hostSaveBtn.textContent = 'Save';
    const submitTunnelHost = async ({ fromEnter = false } = {}) => {
      if (busyAction === 'tunnelHost') return;
      busyAction = 'tunnelHost';
      hostSaveBtn.disabled = true;
      hostInput.disabled = true;
      try {
        const next = await connectApi.updateConfig({ tunnelHostname: hostInput.value.trim() });
        const seq = nextSliceSeq('connectApiStatus');
        commitSliceIfCurrent('connectApiStatus', seq, next);
        showToast('Tunnel hostname saved.', 'ok');
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      } finally {
        busyAction = null;
        hostSaveBtn.disabled = false;
        hostInput.disabled = false;
        if (getState().overlayCount === 0) {
          patchConnectLive(getState(), { ignoreFocus: fromEnter });
        }
      }
    };
    hostSaveBtn.addEventListener('click', () => void submitTunnelHost());
    hostInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault?.();
        void submitTunnelHost({ fromEnter: true });
      }
    });
    appendAll(hostInline, hostInput, hostSaveBtn);
    appendAll(hostGroup, hostLbl, hostInline);
    tunControls.appendChild(hostGroup);
  }
  tunCard.appendChild(tunControls);

  if (api.tunnelMode === 'named') {
    const tokenRow = document.createElement('div');
    tokenRow.className = 'connect-token-bar';
    const tokenMeta = document.createElement('span');
    tokenMeta.className = 'field-hint';
    tokenMeta.textContent = tunnel.hasToken
      ? 'Named tunnel token is stored in OS Vault.'
      : 'No named tunnel token saved yet.';
    const tokBtns = document.createElement('div');
    tokBtns.className = 'connect-card-actions';
    const setTokBtn = document.createElement('button');
    setTokBtn.type = 'button';
    setTokBtn.id = 'connectTunnelSetTokenBtn';
    setTokBtn.className = 'btn btn--sm btn--accent-soft';
    setTokBtn.textContent = tunnel.hasToken ? 'Replace Token' : 'Set Token';
    setTokBtn.addEventListener('click', () => openTunnelTokenModal());
    tokBtns.appendChild(setTokBtn);

    if (tunnel.hasToken) {
      const clearTokBtn = document.createElement('button');
      clearTokBtn.type = 'button';
      clearTokBtn.id = 'connectTunnelClearTokenBtn';
      clearTokBtn.className = 'btn btn--sm btn--danger-quiet';
      clearTokBtn.disabled = busyAction === 'tunnelClearToken';
      clearTokBtn.textContent = 'Clear Token';
      clearTokBtn.addEventListener('click', async () => {
        if (busyAction === 'tunnelClearToken') return;
        busyAction = 'tunnelClearToken';
        clearTokBtn.disabled = true;
        try {
          const next = await connectApi.clearTunnelToken();
          const seq = nextSliceSeq('connectApiStatus');
          commitSliceIfCurrent('connectApiStatus', seq, next);
          showToast('Tunnel token cleared.', 'ok');
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        } finally {
          busyAction = null;
          clearTokBtn.disabled = false;
          if (getState().overlayCount === 0) {
            patchConnectLive(getState());
          }
        }
      });
      tokBtns.appendChild(clearTokBtn);
    }
    appendAll(tokenRow, tokenMeta, tokBtns);
    tunCard.appendChild(tokenRow);
  }

  if (tunnel.url) {
    const urlRow = document.createElement('div');
    urlRow.className = 'connect-endpoint-row';
    const lbl = document.createElement('span');
    lbl.className = 'connect-endpoint-label';
    lbl.textContent = 'Public URL';
    const code = document.createElement('code');
    code.className = 'connect-endpoint-url mono';
    code.textContent = tunnel.url;
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn--sm btn--icon';
    copyBtn.setAttribute('title', 'Copy Tunnel URL');
    copyBtn.setAttribute('aria-label', 'Copy Tunnel URL');
    copyBtn.innerHTML = ICONS.copy;
    copyBtn.addEventListener('click', () => void copyText(tunnel.url, 'Tunnel URL copied.'));
    appendAll(urlRow, lbl, code, copyBtn);
    tunCard.appendChild(urlRow);
  }

  if (tunnel.error) {
    const tErr = document.createElement('div');
    tErr.className = 'studio-inline-alert';
    tErr.textContent = tunnel.error;
    tunCard.appendChild(tErr);
  }
  paneEl.appendChild(tunCard);

  // --- Card 4: Recent API Requests (with docked pagination)
  const reqCard = document.createElement('section');
  reqCard.className = 'connect-card connect-card--table';
  const reqHead = document.createElement('div');
  reqHead.className = 'connect-card-head';
  const reqTitle = document.createElement('h3');
  reqTitle.className = 'connect-card-title';
  const allReqs = Array.isArray(st.connectApiRequests) ? st.connectApiRequests : [];
  reqTitle.textContent = `Recent API Requests (${allReqs.length})`;
  const reqRefreshBtn = document.createElement('button');
  reqRefreshBtn.type = 'button';
  reqRefreshBtn.id = 'connectApiReqRefreshBtn';
  reqRefreshBtn.className = 'btn btn--sm';
  reqRefreshBtn.disabled = busyAction === 'apiReqRefresh';
  reqRefreshBtn.innerHTML = `${ICONS.reload} Refresh`;
  reqRefreshBtn.addEventListener('click', async () => {
    if (busyAction === 'apiReqRefresh') return;
    busyAction = 'apiReqRefresh';
    reqRefreshBtn.disabled = true;
    try {
      await refreshConnectState({ api: true, museCode: false, usage: false, requests: true });
    } finally {
      busyAction = null;
      reqRefreshBtn.disabled = false;
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
    }
  });
  appendAll(reqHead, reqTitle, reqRefreshBtn);
  reqCard.appendChild(reqHead);

  const paged = paginateItems(
    allReqs,
    st.connectApiRequestsPage || 1,
    st.connectApiRequestsPageSize || 25
  );
  const tableWrap = document.createElement('div');
  tableWrap.className = 'connect-table-wrap';
  if (paged.items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'field-hint';
    empty.textContent = 'No API requests logged yet.';
    tableWrap.appendChild(empty);
  } else {
    const tbl = document.createElement('table');
    tbl.className = 'connect-table';
    tbl.innerHTML = `
      <thead>
        <tr>
          <th>Method</th>
          <th>Route</th>
          <th>Status</th>
          <th>Duration</th>
          <th>Via</th>
          <th>Key</th>
          <th>Time</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = tbl.querySelector('tbody');
    for (const r of paged.items) {
      const tr = document.createElement('tr');
      const statusTone =
        r.status >= 200 && r.status < 300
          ? 'badge--ok'
          : r.status >= 400
            ? 'badge--err'
            : 'badge--warn';
      const routeText = String(r.route ?? '');
      const routeTitle = routeText.length > 36 ? ` title="${escapeHtml(routeText)}"` : '';
      tr.innerHTML = `
        <td class="mono">${escapeHtml(r.method)}</td>
        <td class="mono connect-cell-truncate"${routeTitle}>${escapeHtml(routeText)}</td>
        <td><span class="badge ${statusTone} tabular-nums">${escapeHtml(r.status)}</span></td>
        <td class="mono tabular-nums">${escapeHtml(r.durationMs)} ms</td>
        <td class="mono">${escapeHtml(r.via || 'local')}</td>
        <td>${escapeHtml(r.keyName || '-')}</td>
        <td class="mono">${escapeHtml(formatTimeShort(r.ts))}</td>
      `;
      tbody.appendChild(tr);
    }
    tableWrap.appendChild(tbl);
  }
  reqCard.appendChild(tableWrap);

  const pagHost = document.createElement('div');
  pagHost.id = 'connectApiReqPagination';
  pagHost.className = 'connect-pagination-dock';
  reqCard.appendChild(pagHost);
  paneEl.appendChild(reqCard);

  mountPaginationBar(pagHost, {
    page: paged.page,
    totalPages: paged.totalPages,
    totalItems: paged.totalItems,
    pageSize: paged.pageSize,
    pageSizeOptions: [25, 50, 100],
    onOpenChange: overlayHook,
    onPageChange: (nextPage) => {
      setState({ connectApiRequestsPage: nextPage });
      patchConnectLive(getState());
    },
    onPageSizeChange: (nextSize) => {
      setState({ connectApiRequestsPageSize: nextSize, connectApiRequestsPage: 1 });
      patchConnectLive(getState());
    }
  });

  CustomSelect.initAll(paneEl, { overlay: true, onOpenChange: overlayHook });
}

// ------------------------------------------------------------------ Tab 2: Muse Code Proxy

function renderProxyPane(paneEl, st) {
  CustomSelect.destroyAll(paneEl);
  paneEl.innerHTML = '';

  const mc = st.connectMuseCodeStatus || {
    cliInstalled: false,
    cliPath: null,
    settingsPath: '',
    settingsExists: false,
    hasBackup: false,
    backupPath: '',
    activeProviderId: 'official',
    currentBaseUrl: null,
    currentAuth: null,
    currentModel: null,
    usingProxy: false,
    proxy: {
      enabled: false,
      running: false,
      port: 18421,
      baseUrl: 'http://127.0.0.1:18421/v1',
      requireLocalAuth: false,
      hasLocalToken: false,
      activeProviderId: null,
      activeProviderName: null,
      activeModel: null,
      requestsHandled: 0,
      lastError: null
    }
  };
  const proxy = mc.proxy || {
    enabled: false,
    running: false,
    port: 18421,
    baseUrl: 'http://127.0.0.1:18421/v1',
    requireLocalAuth: false,
    hasLocalToken: false,
    requestsHandled: 0,
    lastError: null
  };
  const presets = Array.isArray(st.connectMuseCodePresets) ? st.connectMuseCodePresets : [];
  const providers = Array.isArray(st.connectMuseCodeProviders) ? st.connectMuseCodeProviders : [];

  // --- Card 1: CLI & Hot-Switch Proxy Controls
  const proxyCard = document.createElement('section');
  proxyCard.className = 'connect-card';

  const head = document.createElement('div');
  head.className = 'connect-card-head';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'connect-card-title-wrap';
  const title = document.createElement('h3');
  title.className = 'connect-card-title';
  title.textContent = 'Muse Code Hot-Switch Proxy';
  const statusBadge = document.createElement('span');
  statusBadge.id = 'connectMcProxyBadge';
  statusBadge.className = proxy.running
    ? 'badge badge--ok'
    : proxy.lastError
      ? 'badge badge--err'
      : 'badge badge--neutral';
  statusBadge.textContent = proxy.running ? `Running :${proxy.port}` : 'Stopped';
  appendAll(titleWrap, title, statusBadge);

  const headActions = document.createElement('div');
  headActions.className = 'connect-card-actions';

  const officialBtn = document.createElement('button');
  officialBtn.type = 'button';
  officialBtn.id = 'connectMcOfficialBtn';
  officialBtn.className = 'btn btn--sm';
  officialBtn.disabled = busyAction === 'mcOfficial';
  officialBtn.textContent = 'Switch to Official';
  officialBtn.addEventListener('click', async () => {
    if (busyAction === 'mcOfficial') return;
    busyAction = 'mcOfficial';
    officialBtn.disabled = true;
    try {
      const next = await museCodeApi.applyProvider(null);
      const seq = nextSliceSeq('connectMuseCodeStatus');
      commitSliceIfCurrent('connectMuseCodeStatus', seq, next);
      showToast('Reverted Muse Code CLI to Official Muse endpoint.', 'ok');
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      officialBtn.disabled = false;
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
    }
  });
  headActions.appendChild(officialBtn);

  const restoreBtn = document.createElement('button');
  restoreBtn.type = 'button';
  restoreBtn.id = 'connectMcRestoreBtn';
  restoreBtn.className = 'btn btn--sm';
  restoreBtn.disabled = !mc.hasBackup;
  restoreBtn.textContent = 'Restore Backup';
  restoreBtn.addEventListener('click', () => {
    openConfirmModal({
      title: 'Restore Muse Code Backup',
      body: `Restore settings.json from ${mc.backupPath || 'settings.json.rjmusmul.bak'}?`,
      confirmLabel: 'Restore',
      onOpenChange: overlayHook,
      onConfirm: async () => {
        const next = await museCodeApi.restoreBackup();
        const seq = nextSliceSeq('connectMuseCodeStatus');
        commitSliceIfCurrent('connectMuseCodeStatus', seq, next);
        if (getState().overlayCount === 0) {
          patchConnectLive(getState());
        }
        showToast('Restored Muse Code settings backup.', 'ok');
        return true;
      }
    });
  });
  headActions.appendChild(restoreBtn);

  const proxySwitchLabel = document.createElement('label');
  proxySwitchLabel.className = 'connect-switch-label';
  const proxySwitchText = document.createElement('span');
  proxySwitchText.textContent = proxy.enabled ? 'Proxy On' : 'Proxy Off';
  const proxySwitch = makeSwitchControl('connectMcProxyEnableSwitch', Boolean(proxy.enabled), {
    ariaLabel: 'Enable Muse Code local hot-switch proxy'
  });
  proxySwitch.input.disabled = busyAction === 'mcProxyToggle';
  proxySwitch.input.addEventListener('change', async () => {
    if (busyAction === 'mcProxyToggle') return;
    busyAction = 'mcProxyToggle';
    proxySwitch.input.disabled = true;
    try {
      const next = await museCodeApi.updateProxyConfig({
        enabled: Boolean(proxySwitch.input.checked)
      });
      const seq = nextSliceSeq('connectMuseCodeStatus');
      commitSliceIfCurrent('connectMuseCodeStatus', seq, next);
      showToast(
        next?.proxy?.running
          ? `Muse Code proxy running on ${next.proxy.baseUrl}.`
          : 'Muse Code proxy stopped.',
        'ok'
      );
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      proxySwitch.input.disabled = false;
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
    }
  });
  appendAll(proxySwitchLabel, proxySwitchText, proxySwitch.wrap);
  headActions.appendChild(proxySwitchLabel);

  appendAll(head, titleWrap, headActions);
  proxyCard.appendChild(head);

  if (proxy.lastError) {
    const errBox = document.createElement('div');
    errBox.className = 'studio-inline-alert';
    errBox.textContent = proxy.lastError;
    proxyCard.appendChild(errBox);
  }

  const metaStrip = document.createElement('div');
  metaStrip.className = 'connect-diag-strip';
  const cliItem = document.createElement('div');
  cliItem.className = 'connect-diag-item';
  cliItem.innerHTML = `<span class="connect-diag-label">Muse CLI</span><span class="connect-diag-val mono">${escapeHtml(
    mc.cliInstalled ? mc.cliPath || 'Installed' : 'Not detected'
  )}</span>`;
  const activeItem = document.createElement('div');
  activeItem.className = 'connect-diag-item';
  activeItem.innerHTML = `<span class="connect-diag-label">Active Endpoint</span><span class="connect-diag-val mono">${escapeHtml(
    mc.currentBaseUrl || 'Official Muse'
  )}</span>`;
  const modelItem = document.createElement('div');
  modelItem.className = 'connect-diag-item';
  modelItem.innerHTML = `<span class="connect-diag-label">Active Model</span><span class="connect-diag-val mono">${escapeHtml(
    mc.currentModel || 'Default'
  )}</span>`;
  const reqsItem = document.createElement('div');
  reqsItem.className = 'connect-diag-item';
  reqsItem.innerHTML = `<span class="connect-diag-label">Proxy Requests</span><span class="connect-diag-val mono tabular-nums">${formatNumber(
    proxy.requestsHandled || 0
  )}</span>`;
  appendAll(metaStrip, cliItem, activeItem, modelItem, reqsItem);
  proxyCard.appendChild(metaStrip);

  const proxyControls = document.createElement('div');
  proxyControls.className = 'connect-controls-row';

  const portGroup = document.createElement('div');
  portGroup.className = 'field-group';
  const portLbl = document.createElement('label');
  portLbl.className = 'field-label';
  portLbl.setAttribute('for', 'connectMcProxyPortInput');
  portLbl.textContent = 'Loopback Port (127.0.0.1)';
  const portInline = document.createElement('div');
  portInline.className = 'connect-inline-field';
  const portInput = document.createElement('input');
  portInput.id = 'connectMcProxyPortInput';
  portInput.type = 'number';
  portInput.setAttribute('min', '1024');
  portInput.setAttribute('max', '65535');
  portInput.setAttribute('step', '1');
  portInput.setAttribute('data-stepper', 'true');
  portInput.setAttribute('data-stepper-size', 'compact');
  portInput.className = 'field-input mono';
  portInput.value = String(proxy.port || 18421);
  portInput.disabled = busyAction === 'mcProxyPort';
  const portSaveBtn = document.createElement('button');
  portSaveBtn.type = 'button';
  portSaveBtn.id = 'connectMcProxyPortSaveBtn';
  portSaveBtn.className = 'btn btn--sm';
  portSaveBtn.disabled = busyAction === 'mcProxyPort';
  portSaveBtn.textContent = 'Save Port';
  const submitMcProxyPort = async ({ fromEnter = false } = {}) => {
    if (busyAction === 'mcProxyPort') return;
    const portVal = Number(portInput.value);
    if (!Number.isInteger(portVal) || portVal < 1024 || portVal > 65535) {
      showToast('Proxy port must be an integer between 1024 and 65535.', 'err');
      return;
    }
    busyAction = 'mcProxyPort';
    portSaveBtn.disabled = true;
    portInput.disabled = true;
    syncStepper(portInput);
    try {
      const next = await museCodeApi.updateProxyConfig({ port: portVal });
      const seq = nextSliceSeq('connectMuseCodeStatus');
      commitSliceIfCurrent('connectMuseCodeStatus', seq, next);
      showToast(`Muse Code proxy port set to ${portVal}.`, 'ok');
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      portSaveBtn.disabled = false;
      portInput.disabled = false;
      syncStepper(portInput);
      if (getState().overlayCount === 0) {
        patchConnectLive(getState(), { ignoreFocus: fromEnter });
      }
    }
  };
  portSaveBtn.addEventListener('click', () => void submitMcProxyPort());
  portInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault?.();
      void submitMcProxyPort({ fromEnter: true });
    }
  });
  appendAll(portInline, portInput, portSaveBtn);
  enhanceNumberStepper(portInput);
  appendAll(portGroup, portLbl, portInline);

  const authGroup = document.createElement('div');
  authGroup.className = 'field-group';
  const authLbl = document.createElement('span');
  authLbl.className = 'field-label';
  authLbl.textContent = 'Local Bearer Auth (R-04)';
  const authRow = document.createElement('div');
  authRow.className = 'connect-inline-field';
  const authSwitch = makeSwitchControl(
    'connectMcProxyAuthSwitch',
    Boolean(proxy.requireLocalAuth),
    { ariaLabel: 'Require local bearer token for Muse Code proxy' }
  );
  authSwitch.input.disabled = busyAction === 'mcProxyAuth';
  authSwitch.input.addEventListener('change', async () => {
    if (busyAction === 'mcProxyAuth') return;
    busyAction = 'mcProxyAuth';
    authSwitch.input.disabled = true;
    try {
      const next = await museCodeApi.updateProxyConfig({
        requireLocalAuth: Boolean(authSwitch.input.checked)
      });
      const seq = nextSliceSeq('connectMuseCodeStatus');
      commitSliceIfCurrent('connectMuseCodeStatus', seq, next);
      showToast(
        authSwitch.input.checked
          ? 'Local bearer auth enabled for Muse Code proxy.'
          : 'Local bearer auth disabled.',
        'ok'
      );
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      authSwitch.input.disabled = false;
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
    }
  });
  const authTxt = document.createElement('span');
  authTxt.className = 'field-hint';
  authTxt.textContent = proxy.requireLocalAuth
    ? 'Token active in vault (never forwarded upstream)'
    : 'Optional local bearer protection';
  const rotateBtn = document.createElement('button');
  rotateBtn.type = 'button';
  rotateBtn.id = 'connectMcProxyRotateBtn';
  rotateBtn.className = 'btn btn--sm';
  rotateBtn.disabled = busyAction === 'mcProxyRotate';
  rotateBtn.textContent = 'Rotate Token';
  rotateBtn.addEventListener('click', async () => {
    if (busyAction === 'mcProxyRotate') return;
    busyAction = 'mcProxyRotate';
    rotateBtn.disabled = true;
    try {
      const next = await museCodeApi.updateProxyConfig({
        requireLocalAuth: true,
        rotateToken: true
      });
      const seq = nextSliceSeq('connectMuseCodeStatus');
      commitSliceIfCurrent('connectMuseCodeStatus', seq, next);
      showToast('Rotated local proxy bearer token. Re-apply active provider to update settings.json.', 'ok');
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      rotateBtn.disabled = false;
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
    }
  });
  appendAll(authRow, authSwitch.wrap, authTxt, rotateBtn);
  appendAll(authGroup, authLbl, authRow);

  appendAll(proxyControls, portGroup, authGroup);
  proxyCard.appendChild(proxyControls);

  const proxyUrlRow = document.createElement('div');
  proxyUrlRow.className = 'connect-endpoint-row';
  const urlLbl = document.createElement('span');
  urlLbl.className = 'connect-endpoint-label';
  urlLbl.textContent = 'Proxy Base URL';
  const urlCode = document.createElement('code');
  urlCode.className = 'connect-endpoint-url mono';
  urlCode.textContent = proxy.baseUrl || `http://127.0.0.1:${proxy.port || 18421}/v1`;
  const copyUrlBtn = document.createElement('button');
  copyUrlBtn.type = 'button';
  copyUrlBtn.className = 'btn btn--sm btn--icon';
  copyUrlBtn.setAttribute('title', 'Copy Proxy URL');
  copyUrlBtn.setAttribute('aria-label', 'Copy Proxy URL');
  copyUrlBtn.innerHTML = ICONS.copy;
  copyUrlBtn.addEventListener('click', () =>
    void copyText(urlCode.textContent, 'Proxy base URL copied.')
  );
  appendAll(proxyUrlRow, urlLbl, urlCode, copyUrlBtn);
  proxyCard.appendChild(proxyUrlRow);

  paneEl.appendChild(proxyCard);

  // --- Card 2: 7 Quick Presets Strip
  const presetCard = document.createElement('section');
  presetCard.className = 'connect-card';
  const presetHead = document.createElement('div');
  presetHead.className = 'connect-card-head';
  const presetTitle = document.createElement('h3');
  presetTitle.className = 'connect-card-title';
  presetTitle.textContent = `Quick Presets (${presets.length})`;
  presetHead.appendChild(presetTitle);
  presetCard.appendChild(presetHead);

  const presetGrid = document.createElement('div');
  presetGrid.id = 'connectMcPresetGrid';
  presetGrid.className = 'connect-preset-grid';
  for (const preset of presets) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'connect-preset-btn';
    btn.dataset.presetKind = preset.preset;
    const lbl = document.createElement('span');
    lbl.className = 'connect-preset-label';
    lbl.textContent = preset.label;
    const hint = document.createElement('span');
    hint.className = 'connect-preset-hint';
    hint.textContent = preset.defaultModel || preset.baseUrl || preset.hint;
    appendAll(btn, lbl, hint);
    btn.addEventListener('click', () => openProviderModal({ preset, presets }));
    presetGrid.appendChild(btn);
  }
  presetCard.appendChild(presetGrid);
  paneEl.appendChild(presetCard);

  // --- Card 3: Saved Providers
  const provCard = document.createElement('section');
  provCard.className = 'connect-card';
  const provHead = document.createElement('div');
  provHead.className = 'connect-card-head';
  const provTitle = document.createElement('h3');
  provTitle.className = 'connect-card-title';
  provTitle.textContent = `Saved Providers (${providers.length})`;
  const addProvBtn = document.createElement('button');
  addProvBtn.type = 'button';
  addProvBtn.id = 'connectMcAddProviderBtn';
  addProvBtn.className = 'btn btn--sm btn--accent-soft';
  addProvBtn.innerHTML = `${ICONS.plus} Add Provider`;
  addProvBtn.addEventListener('click', () => openProviderModal({ presets }));
  appendAll(provHead, provTitle, addProvBtn);
  provCard.appendChild(provHead);

  const provList = document.createElement('div');
  provList.id = 'connectMcProvidersList';
  provList.className = 'connect-list';
  if (providers.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'field-hint';
    empty.textContent =
      'No custom providers saved yet. Pick a preset above to configure an OpenAI-compatible upstream.';
    provList.appendChild(empty);
  } else {
    for (const p of providers) {
      const isActive = mc.activeProviderId === p.id;
      const row = document.createElement('div');
      row.className = `connect-list-row${isActive ? ' is-active' : ''}`;
      row.dataset.providerId = p.id;

      const info = document.createElement('div');
      info.className = 'connect-list-info';
      const top = document.createElement('div');
      top.className = 'connect-list-title';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = p.name;
      const presetBadge = document.createElement('span');
      presetBadge.className = 'badge badge--neutral';
      presetBadge.textContent = p.preset;
      appendAll(top, nameSpan, presetBadge);
      if (isActive) {
        const activeBadge = document.createElement('span');
        activeBadge.className = 'badge badge--ok';
        activeBadge.textContent = mc.usingProxy ? 'Active (Proxy)' : 'Active';
        top.appendChild(activeBadge);
      }
      const sub = document.createElement('div');
      sub.className = 'connect-list-meta mono';
      const keyDesc =
        p.authMode === 'none'
          ? 'Auth: none'
          : p.hasApiKey
            ? `Key: ${p.maskedApiKey || '****'}`
            : 'Key: not set';
      const latDesc = p.lastLatencyMs !== null ? ` • ${p.lastLatencyMs}ms` : '';
      sub.textContent = `${p.baseUrl} • ${p.model || 'default'} • ${keyDesc}${latDesc}`;
      appendAll(info, top, sub);

      const acts = document.createElement('div');
      acts.className = 'connect-card-actions';

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = isActive ? 'btn btn--sm' : 'btn btn--sm btn--accent-soft';
      applyBtn.dataset.applyProviderId = p.id;
      applyBtn.disabled = busyAction === `applyProvider:${p.id}`;
      applyBtn.textContent = isActive ? 'Re-Apply' : 'Apply';
      applyBtn.addEventListener('click', async () => {
        if (busyAction === `applyProvider:${p.id}`) return;
        busyAction = `applyProvider:${p.id}`;
        applyBtn.disabled = true;
        try {
          const next = await museCodeApi.applyProvider(p.id);
          const seq = nextSliceSeq('connectMuseCodeStatus');
          commitSliceIfCurrent('connectMuseCodeStatus', seq, next);
          showToast(`Applied ${p.name} to Muse Code CLI.`, 'ok');
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        } finally {
          busyAction = null;
          applyBtn.disabled = false;
          if (getState().overlayCount === 0) {
            patchConnectLive(getState());
          }
        }
      });

      const testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'btn btn--sm';
      testBtn.dataset.testProviderId = p.id;
      testBtn.disabled = busyAction === `testProvider:${p.id}`;
      testBtn.textContent = 'Test';
      testBtn.addEventListener('click', async () => {
        if (busyAction === `testProvider:${p.id}`) return;
        busyAction = `testProvider:${p.id}`;
        testBtn.disabled = true;
        try {
          const res = await museCodeApi.testProvider({ providerId: p.id });
          showToast(res?.message || (res?.ok ? 'Connected.' : 'Test failed.'), res?.ok ? 'ok' : 'err');
          await refreshConnectState({ api: false, museCode: true, usage: false, requests: false });
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        } finally {
          busyAction = null;
          testBtn.disabled = false;
          if (getState().overlayCount === 0) {
            patchConnectLive(getState());
          }
        }
      });

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn--sm btn--icon';
      editBtn.setAttribute('title', 'Edit Provider');
      editBtn.setAttribute('aria-label', `Edit ${p.name}`);
      editBtn.innerHTML = ICONS.edit;
      editBtn.addEventListener('click', () => openProviderModal({ existing: p, presets }));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn--sm btn--icon btn--danger-quiet';
      delBtn.setAttribute('title', 'Delete Provider');
      delBtn.setAttribute('aria-label', `Delete ${p.name}`);
      delBtn.innerHTML = ICONS.trash;
      delBtn.addEventListener('click', () => {
        openConfirmModal({
          title: 'Delete Provider',
          body: `Delete "${p.name}" and remove its saved API key from OS Vault?`,
          confirmLabel: 'Delete',
          danger: true,
          onOpenChange: overlayHook,
          onConfirm: async () => {
            await museCodeApi.deleteProvider(p.id);
            await refreshConnectState({ api: false, museCode: true, usage: false, requests: false });
            if (getState().overlayCount === 0) {
              patchConnectLive(getState());
            }
            showToast(`Deleted provider "${p.name}".`, 'ok');
            return true;
          }
        });
      });

      appendAll(acts, applyBtn, testBtn, editBtn, delBtn);
      appendAll(row, info, acts);
      provList.appendChild(row);
    }
  }
  provCard.appendChild(provList);
  paneEl.appendChild(provCard);

  CustomSelect.initAll(paneEl, { overlay: true, onOpenChange: overlayHook });
}

// ------------------------------------------------------------------ Tab 3: Usage Analytics

function buildUsageTrendSvg(summary, range) {
  const useHourly = range === '24h' && summary?.hasHourlyData && Array.isArray(summary?.hourlySeries);
  let points = [];
  if (useHourly) {
    points = summary.hourlySeries.map((h) => ({
      label: h.label || '',
      muse: Math.max(0, Number(h.museEstimatedTokens || 0)),
      byok: Math.max(0, Number(h.byokTokens || 0))
    }));
  } else {
    const rawDaily = Array.isArray(summary?.dailySeries) ? summary.dailySeries : [];
    const maxDays = range === '30d' || range === 'all' ? 30 : 14;
    const sliced = rawDaily.slice(-maxDays);
    points = sliced.map((d) => ({
      label: String(d.date || '').slice(5),
      muse: Math.max(0, Number(d.museEstimatedTokens || 0)),
      byok: Math.max(0, Number(d.byokTokens || 0))
    }));
  }

  const maxTotal = points.reduce((acc, p) => Math.max(acc, p.muse + p.byok), 0);
  if (points.length === 0 || maxTotal === 0) {
    return null;
  }

  const width = 680;
  const height = 180;
  const padLeft = 56;
  const padRight = 16;
  const padTop = 14;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slotW = plotW / points.length;
  const barW = Math.max(6, Math.min(28, slotW * 0.62));
  const tickStep = points.length > 16 ? 4 : points.length > 8 ? 2 : 1;
  const lastIdx = points.length - 1;
  const minLastGap = tickStep > 1 ? Math.max(2, Math.ceil(tickStep * 0.75)) : 1;

  const gridLines = [0, 0.5, 1].map((frac) => {
    const y = padTop + plotH * (1 - frac);
    const val = Math.round(maxTotal * frac);
    return `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.08)" stroke-width="1" /><text x="${padLeft - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="#9c9c9d" font-size="10" font-family="var(--font-mono)">${escapeHtml(formatCompactTokens(val))}</text>`;
  });

  const bars = points.map((p, idx) => {
    const total = p.muse + p.byok;
    const cx = padLeft + idx * slotW + slotW / 2;
    const x = cx - barW / 2;
    const museH = total > 0 ? (p.muse / maxTotal) * plotH : 0;
    const byokH = total > 0 ? (p.byok / maxTotal) * plotH : 0;
    let byokDrawH = byokH > 0 ? Math.max(2, byokH) : 0;
    let museDrawH = museH > 0 ? Math.max(2, museH) : 0;
    if (byokDrawH + museDrawH > plotH) {
      const overflow = byokDrawH + museDrawH - plotH;
      if (museDrawH >= byokDrawH) {
        museDrawH = Math.max(byokDrawH > 0 ? 2 : 0, museDrawH - overflow);
      } else {
        byokDrawH = Math.max(museDrawH > 0 ? 2 : 0, byokDrawH - overflow);
      }
      if (byokDrawH + museDrawH > plotH) {
        museDrawH = Math.max(0, plotH - byokDrawH);
      }
    }
    const byokY = padTop + plotH - byokDrawH;
    const museY = Math.max(padTop, byokY - museDrawH);
    const tip = `${p.label}: Muse ${formatNumber(p.muse)} est. tokens, BYOK ${formatNumber(p.byok)} tokens`;

    const showLabel = idx === lastIdx || (idx % tickStep === 0 && lastIdx - idx >= minLastGap);
    const labelEl = showLabel
      ? `<text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="#9c9c9d" font-size="10" font-family="var(--font-mono)">${escapeHtml(p.label)}</text>`
      : '';

    return `
      <g class="connect-chart-bar-group" aria-label="${escapeHtml(tip)}" title="${escapeHtml(tip)}">
        ${byokDrawH > 0 ? `<rect x="${x.toFixed(1)}" y="${byokY.toFixed(1)}" width="${barW.toFixed(1)}" height="${byokDrawH.toFixed(1)}" rx="2" fill="#57c1ff" />` : ''}
        ${museDrawH > 0 ? `<rect x="${x.toFixed(1)}" y="${museY.toFixed(1)}" width="${barW.toFixed(1)}" height="${museDrawH.toFixed(1)}" rx="2" fill="#14b8a6" />` : ''}
        ${labelEl}
      </g>
    `;
  });

  return `<svg id="connectUsageChartSvg" class="connect-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Token usage trend chart">${gridLines.join('')}${bars.join('')}</svg>`;
}

function renderAnalyticsPane(paneEl, st) {
  CustomSelect.destroyAll(paneEl);
  paneEl.innerHTML = '';

  const range = st.connectUsageRange || '7d';
  const summary = st.connectUsageSummary || {
    range,
    dayCount: 0,
    hasHourlyData: false,
    hourlyFallbackUsed: false,
    museTotalTurns: 0,
    museEstimatedInputTokens: 0,
    museEstimatedOutputTokens: 0,
    museEstimatedTotalTokens: 0,
    museTotalQuotaDeltaPercent: 0,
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

  // --- Range & Export Bar (flex-shrink: 0)
  const toolbar = document.createElement('div');
  toolbar.className = 'connect-analytics-bar';

  const segGroup = document.createElement('div');
  segGroup.className = 'rj-segment-group rj-segment-group--compact';
  segGroup.setAttribute('role', 'group');
  segGroup.setAttribute('aria-label', 'Usage range');
  for (const r of USAGE_RANGES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `rj-segment-btn${range === r.id ? ' is-active' : ''}`;
    btn.dataset.usageRange = r.id;
    btn.textContent = r.label;
    btn.addEventListener('click', async () => {
      setState({ connectUsageRange: r.id });
      await refreshConnectState({ api: false, museCode: false, usage: true, requests: false });
      patchConnectLive(getState());
    });
    segGroup.appendChild(btn);
  }

  const actions = document.createElement('div');
  actions.className = 'connect-card-actions';

  const csvBtn = document.createElement('button');
  csvBtn.type = 'button';
  csvBtn.id = 'connectUsageCsvBtn';
  csvBtn.className = 'btn btn--sm';
  csvBtn.disabled = busyAction === 'exportCsv';
  csvBtn.innerHTML = `${ICONS.download} Export CSV`;
  csvBtn.addEventListener('click', async () => {
    if (busyAction === 'exportCsv') return;
    busyAction = 'exportCsv';
    csvBtn.disabled = true;
    try {
      const csv = await usageApi.exportCsv(getState().connectUsageRange || '7d');
      const ok = triggerTextDownload(
        `rj-musmul-usage-${getState().connectUsageRange || '7d'}.csv`,
        csv,
        'text/csv;charset=utf-8'
      );
      showToast(ok ? 'Usage CSV exported.' : 'Usage CSV prepared.', 'ok');
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      csvBtn.disabled = false;
    }
  });

  const jsonBtn = document.createElement('button');
  jsonBtn.type = 'button';
  jsonBtn.id = 'connectUsageJsonBtn';
  jsonBtn.className = 'btn btn--sm';
  jsonBtn.disabled = busyAction === 'exportJson';
  jsonBtn.innerHTML = `${ICONS.download} Export JSON`;
  jsonBtn.addEventListener('click', async () => {
    if (busyAction === 'exportJson') return;
    busyAction = 'exportJson';
    jsonBtn.disabled = true;
    try {
      const json = await usageApi.exportJson(getState().connectUsageRange || '7d');
      const ok = triggerTextDownload(
        `rj-musmul-usage-${getState().connectUsageRange || '7d'}.json`,
        json,
        'application/json;charset=utf-8'
      );
      showToast(ok ? 'Usage JSON exported.' : 'Usage JSON prepared.', 'ok');
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      jsonBtn.disabled = false;
    }
  });

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.id = 'connectUsageResetBtn';
  resetBtn.className = 'btn btn--sm btn--danger-quiet';
  resetBtn.textContent = 'Reset';
  resetBtn.addEventListener('click', () => openUsageResetModal());

  appendAll(actions, csvBtn, jsonBtn, resetBtn);
  appendAll(toolbar, segGroup, actions);
  paneEl.appendChild(toolbar);

  // --- KPI Cards (4-up)
  const exactPct =
    summary.byokTotalRequests > 0
      ? Math.round((summary.byokExactRequests / summary.byokTotalRequests) * 100)
      : 0;
  const kpiGrid = document.createElement('div');
  kpiGrid.className = 'connect-kpi-grid';
  const kpis = [
    {
      label: 'Muse Turns',
      value: formatNumber(summary.museTotalTurns),
      sub: `Quota delta: +${formatNumber(summary.museTotalQuotaDeltaPercent)}%`
    },
    {
      label: 'Muse Est. Tokens',
      value: formatCompactTokens(summary.museEstimatedTotalTokens),
      sub: `In ${formatCompactTokens(summary.museEstimatedInputTokens)} / Out ${formatCompactTokens(summary.museEstimatedOutputTokens)}`
    },
    {
      label: 'BYOK Requests',
      value: formatNumber(summary.byokTotalRequests),
      sub: `${exactPct}% exact provider usage`
    },
    {
      label: 'BYOK Total Tokens',
      value: formatCompactTokens(summary.byokTotalTokens),
      sub: `In ${formatCompactTokens(summary.byokInputTokens)} / Out ${formatCompactTokens(summary.byokOutputTokens)}`
    }
  ];
  for (const k of kpis) {
    const card = document.createElement('div');
    card.className = 'connect-kpi-card';
    card.innerHTML = `
      <span class="connect-kpi-label">${escapeHtml(k.label)}</span>
      <span class="connect-kpi-value tabular-nums">${escapeHtml(k.value)}</span>
      <span class="connect-kpi-sub mono">${escapeHtml(k.sub)}</span>
    `;
    kpiGrid.appendChild(card);
  }
  paneEl.appendChild(kpiGrid);

  // --- SVG Usage Trend Chart
  const chartCard = document.createElement('section');
  chartCard.className = 'connect-card';
  const chartHead = document.createElement('div');
  chartHead.className = 'connect-card-head';
  const chartTitle = document.createElement('h3');
  chartTitle.className = 'connect-card-title';
  chartTitle.textContent =
    range === '24h' && summary.hasHourlyData
      ? 'Rolling 24-Hour Token Trend (UTC)'
      : 'Token Usage Trend';
  const legend = document.createElement('div');
  legend.className = 'connect-chart-legend';
  legend.innerHTML = `
    <span class="connect-legend-item"><span class="connect-legend-swatch connect-legend-swatch--muse"></span>Muse Est.</span>
    <span class="connect-legend-item"><span class="connect-legend-swatch connect-legend-swatch--byok"></span>BYOK</span>
  `;
  appendAll(chartHead, chartTitle, legend);
  chartCard.appendChild(chartHead);

  const chartWrap = document.createElement('div');
  chartWrap.className = 'connect-chart-wrap';
  const svgMarkup = buildUsageTrendSvg(summary, range);
  if (svgMarkup) {
    chartWrap.innerHTML = svgMarkup;
  } else {
    const empty = document.createElement('p');
    empty.className = 'field-hint';
    empty.textContent = 'No token usage recorded for this range yet.';
    chartWrap.appendChild(empty);
  }
  chartCard.appendChild(chartWrap);
  if (range === '24h' && summary.hourlyFallbackUsed && !summary.hasHourlyData) {
    const fbNote = document.createElement('p');
    fbNote.id = 'connectHourlyFallbackNote';
    fbNote.className = 'field-hint';
    fbNote.textContent = 'Hourly buckets unavailable for this window; displaying daily totals.';
    chartCard.appendChild(fbNote);
  }
  paneEl.appendChild(chartCard);

  // --- Breakdown Tables (Muse + BYOK)
  const tablesGrid = document.createElement('div');
  tablesGrid.className = 'connect-grid-2';

  const museCard = document.createElement('section');
  museCard.className = 'connect-card connect-card--table';
  museCard.innerHTML = '<div class="connect-card-head"><h3 class="connect-card-title">Muse Accounts</h3></div>';
  const museWrap = document.createElement('div');
  museWrap.className = 'connect-table-wrap';
  if (!Array.isArray(summary.museRows) || summary.museRows.length === 0) {
    museWrap.innerHTML = '<p class="field-hint">No Muse account usage in this range.</p>';
  } else {
    const tbl = document.createElement('table');
    tbl.className = 'connect-table';
    tbl.innerHTML = `
      <thead><tr><th>Account</th><th>Turns</th><th>Total Est.</th><th>Quota +</th></tr></thead>
      <tbody></tbody>
    `;
    const tb = tbl.querySelector('tbody');
    for (const row of summary.museRows) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${escapeHtml(row.alias || row.accountId)}</td>
        <td class="mono tabular-nums">${formatNumber(row.turns)}</td>
        <td class="mono tabular-nums">${formatNumber(row.estimatedTotalTokens)}</td>
        <td class="mono tabular-nums">+${formatNumber(row.quotaDeltaPercent)}%</td>
      `;
      tb.appendChild(tr);
    }
    museWrap.appendChild(tbl);
  }
  museCard.appendChild(museWrap);

  const byokCard = document.createElement('section');
  byokCard.className = 'connect-card connect-card--table';
  byokCard.innerHTML = '<div class="connect-card-head"><h3 class="connect-card-title">BYOK Providers &amp; Models</h3></div>';
  const byokWrap = document.createElement('div');
  byokWrap.className = 'connect-table-wrap';
  if (!Array.isArray(summary.byokRows) || summary.byokRows.length === 0) {
    byokWrap.innerHTML = '<p class="field-hint">No BYOK proxy usage in this range.</p>';
  } else {
    const tbl = document.createElement('table');
    tbl.className = 'connect-table';
    tbl.innerHTML = `
      <thead><tr><th>Provider / Model</th><th>Reqs</th><th>Total</th><th>Accuracy</th></tr></thead>
      <tbody></tbody>
    `;
    const tb = tbl.querySelector('tbody');
    for (const row of summary.byokRows) {
      const acc =
        row.requests > 0 && row.exactRequests === row.requests
          ? { label: 'exact', cls: 'badge--ok' }
          : row.exactRequests > 0
            ? { label: 'mixed', cls: 'badge--warn' }
            : { label: 'estimated', cls: 'badge--neutral' };
      const displayLabel = `${row.providerName || ''} ${row.model || ''}`.trim();
      const cellTitle =
        displayLabel.length > 36
          ? ` title="${escapeHtml(`${row.providerName} (${row.model})`)}"`
          : '';
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="connect-cell-truncate"${cellTitle}>
          <span>${escapeHtml(row.providerName)}</span>
          <span class="connect-list-meta mono"> ${escapeHtml(row.model)}</span>
        </td>
        <td class="mono tabular-nums">${formatNumber(row.requests)}</td>
        <td class="mono tabular-nums">${formatNumber(row.totalTokens)}</td>
        <td><span class="badge ${acc.cls}">${acc.label}</span></td>
      `;
      tb.appendChild(tr);
    }
    byokWrap.appendChild(tbl);
  }
  byokCard.appendChild(byokWrap);

  appendAll(tablesGrid, museCard, byokCard);
  paneEl.appendChild(tablesGrid);

  // --- Storage & Diagnostics Card (Blueprint 12.3 diskFree telemetry)
  const diagCard = document.createElement('section');
  diagCard.id = 'connectDiagnosticsCard';
  diagCard.className = 'connect-card';
  const diskFree = st.studioSnapshot?.diskFreeBytes ?? null;
  const diskState = st.studioSnapshot?.diskState || 'ok';
  const diskBadgeCls =
    diskState === 'critical'
      ? 'badge--err'
      : diskState === 'low'
        ? 'badge--warn'
        : 'badge--ok';
  const appStatus = st.status || {};
  const vaultLevel =
    appStatus.vault?.level === 'os'
      ? `OS (${appStatus.vault?.backend || 'dpapi'})`
      : 'Plaintext';
  const sidecars = st.settingsData?.sidecars || {};
  const wpInfo = sidecars.wireproxy;
  const xrInfo = sidecars.xray;
  const cfInfo = sidecars.cloudflared;
  const tunnelState = st.connectApiStatus?.tunnel?.state || 'off';
  const wpVal = wpInfo ? (wpInfo.available ? wpInfo.source || 'ready' : 'missing') : 'unknown';
  const xrVal = xrInfo ? (xrInfo.available ? xrInfo.source || 'ready' : 'missing') : 'unknown';
  const cfVal =
    tunnelState && tunnelState !== 'off'
      ? tunnelState
      : cfInfo
        ? cfInfo.available
          ? cfInfo.source || 'ready'
          : 'on-demand'
        : 'on-demand (off)';

  diagCard.innerHTML = `
    <div class="connect-card-head">
      <div class="connect-card-title-wrap">
        <h3 class="connect-card-title">Storage &amp; System Diagnostics</h3>
        <span class="badge ${diskBadgeCls}" id="connectDiskStateBadge">Disk: ${escapeHtml(diskState)}</span>
      </div>
    </div>
    <div class="connect-diag-strip">
      <div class="connect-diag-item">
        <span class="connect-diag-label">Studio Disk Free</span>
        <span class="connect-diag-val mono tabular-nums" id="connectDiskFreeVal">${escapeHtml(formatBytes(diskFree))}</span>
      </div>
      <div class="connect-diag-item">
        <span class="connect-diag-label">SQLite Store</span>
        <span class="connect-diag-val mono">${escapeHtml(`${appStatus.dbMode || 'WAL'} / v${appStatus.dbSchemaVersion || 0}`)}</span>
      </div>
      <div class="connect-diag-item">
        <span class="connect-diag-label">Secret Vault</span>
        <span class="connect-diag-val mono">${escapeHtml(vaultLevel)}</span>
      </div>
      <div class="connect-diag-item">
        <span class="connect-diag-label">Awake Views</span>
        <span class="connect-diag-val mono tabular-nums">${escapeHtml(`${appStatus.activeViews ?? 0}/${appStatus.maxViews ?? 8}`)}</span>
      </div>
    </div>
    <div class="connect-diag-strip connect-diag-strip--3">
      <div class="connect-diag-item">
        <span class="connect-diag-label">Sidecar: wireproxy</span>
        <span class="connect-diag-val mono" id="connectDiagWireproxy">${escapeHtml(wpVal)}</span>
      </div>
      <div class="connect-diag-item">
        <span class="connect-diag-label">Sidecar: xray</span>
        <span class="connect-diag-val mono" id="connectDiagXray">${escapeHtml(xrVal)}</span>
      </div>
      <div class="connect-diag-item">
        <span class="connect-diag-label">Sidecar: cloudflared</span>
        <span class="connect-diag-val mono" id="connectDiagCloudflared">${escapeHtml(cfVal)}</span>
      </div>
    </div>
  `;
  paneEl.appendChild(diagCard);
}

// ------------------------------------------------------------------ Page Shell

export function patchConnectLive(st = getState(), { force = false, ignoreFocus = false } = {}) {
  const pane = document.getElementById('connectPaneHost');
  if (!pane) {
    return false;
  }
  const tab = st.connectTab || 'api';
  for (const btn of document.querySelectorAll('.connect-topbar [data-connect-tab]')) {
    const isActive = btn.getAttribute('data-connect-tab') === tab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  }
  const fp = computeConnectFingerprint(tab, st);
  if (!force && tab === lastConnectTab && fp === lastPaneFingerprint && pane.childNodes.length > 0) {
    return true;
  }
  if (!ignoreFocus && tab === lastConnectTab && hasActiveEditableInside(pane)) {
    pendingConnectRepaint = true;
    armFocusOutGuard(pane);
    return true;
  }
  pendingConnectRepaint = false;
  unbindFocusOutGuard();
  lastConnectTab = tab;
  lastPaneFingerprint = fp;
  if (tab === 'proxy') {
    renderProxyPane(pane, st);
  } else if (tab === 'analytics') {
    renderAnalyticsPane(pane, st);
  } else {
    renderApiPane(pane, st);
  }
  return true;
}

export function renderConnectPage(container, initialState = getState()) {
  resetConnectRenderCache();
  const activeTab = CONNECT_TABS.some((t) => t.id === initialState.connectTab)
    ? initialState.connectTab
    : 'api';
  if (initialState.connectTab !== activeTab) {
    setState({ connectTab: activeTab });
  }

  const shell = document.createElement('div');
  shell.className = 'connect-shell';

  const topbar = document.createElement('div');
  topbar.className = 'connect-topbar';
  const tabsWrap = document.createElement('div');
  tabsWrap.className = 'rc-settings-tabs';
  tabsWrap.setAttribute('role', 'tablist');
  tabsWrap.setAttribute('aria-label', 'Connect sections');

  for (const tab of CONNECT_TABS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = `connectTab_${tab.id}`;
    btn.className = `rc-settings-tab-btn${tab.id === activeTab ? ' active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('data-connect-tab', tab.id);
    btn.setAttribute('aria-selected', tab.id === activeTab ? 'true' : 'false');
    btn.innerHTML = `${ICONS[tab.icon] || ''}<span>${tab.label}</span>`;
    btn.addEventListener('click', () => {
      if (getState().connectTab === tab.id) return;
      pendingConnectRepaint = false;
      unbindFocusOutGuard();
      setState({ connectTab: tab.id });
      patchConnectLive(getState());
      void refreshConnectState({
        api: tab.id === 'api',
        museCode: tab.id === 'proxy',
        usage: tab.id === 'analytics',
        requests: tab.id === 'api'
      }).then(() => {
        if (getState().route === 'connect' && getState().overlayCount === 0) {
          patchConnectLive(getState());
        }
      });
    });
    tabsWrap.appendChild(btn);
  }
  topbar.appendChild(tabsWrap);

  const body = document.createElement('div');
  body.className = 'connect-body';
  const pane = document.createElement('div');
  pane.id = 'connectPaneHost';
  pane.className = 'connect-pane';
  body.appendChild(pane);

  appendAll(shell, topbar, body);
  container.appendChild(shell);

  patchConnectLive(getState());

  let disposed = false;
  void refreshConnectState({
    api: true,
    museCode: true,
    usage: true,
    requests: activeTab === 'api'
  }).then(() => {
    if (!disposed && getState().route === 'connect' && getState().overlayCount === 0) {
      patchConnectLive(getState());
    }
  });

  return () => {
    disposed = true;
    resetConnectRenderCache();
    const pag = container.querySelector('#connectApiReqPagination');
    if (pag) destroyPaginationBar(pag);
    CustomSelect.destroyAll(container);
  };
}
