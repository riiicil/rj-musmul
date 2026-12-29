import { makeSwitchControl } from '../components/custom_controls.js';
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
  defaultMobileRelayStatus,
  formatIpcError,
  mobileRelayApi,
  museCodeApi,
  studioApi,
  usageApi
} from '../services/ipc_bridge.js';
import {
  commitSliceIfCurrent,
  getState,
  loadUiPref,
  nextSliceSeq,
  saveUiPref,
  setState
} from '../state.js';

const CONNECT_TABS = Object.freeze([
  { id: 'api', label: 'Agent API', icon: 'plug' },
  { id: 'proxy', label: 'Muse Code Proxy', icon: 'terminal' },
  { id: 'analytics', label: 'Usage Analytics', icon: 'barChart' },
  { id: 'relay', label: 'Mobile Relay', icon: 'link' }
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

const NON_CHAT_MODEL_RE =
  /(?:^|[/._:-])(embed|embeddings?|text-embedding|whisper|tts|dall-?e|imagen|gpt-image|image-?gen|stable-diffusion|sdxl|midjourney|flux|moderat(?:ion|e)|rerank(?:er)?|transcrib(?:e|er)|speech|sora|veo|musicgen)(?:$|[/._:-]|\d)/i;

let busyAction = null;
let lastExportedPayload = null;
let lastConnectTab = null;
let lastPaneFingerprint = null;
let pendingConnectRepaint = false;
let boundFocusOutPane = null;
let focusOutHandler = null;
let pointerDownHandler = null;
let pointerUpHandler = null;
let pointerDownInPane = false;
let deferredFlushTimer = null;
let activeCliMenuCleanup = null;
let activeRelayController = null;

function cleanupCliMenu() {
  if (typeof activeCliMenuCleanup === 'function') {
    const fn = activeCliMenuCleanup;
    activeCliMenuCleanup = null;
    fn();
  }
}

function cleanupRelayPane() {
  if (activeRelayController) {
    const ctrl = activeRelayController;
    activeRelayController = null;
    ctrl.dispose?.();
  }
}

function clearDeferredFlushTimer() {
  if (deferredFlushTimer !== null) {
    clearTimeout(deferredFlushTimer);
    deferredFlushTimer = null;
  }
}

function unbindFocusOutGuard() {
  clearDeferredFlushTimer();
  pointerDownInPane = false;
  if (boundFocusOutPane) {
    if (focusOutHandler) {
      boundFocusOutPane.removeEventListener('focusout', focusOutHandler);
    }
    if (pointerDownHandler) {
      boundFocusOutPane.removeEventListener('pointerdown', pointerDownHandler);
      boundFocusOutPane.removeEventListener('mousedown', pointerDownHandler);
    }
    if (pointerUpHandler && typeof document !== 'undefined') {
      document.removeEventListener('pointerup', pointerUpHandler);
      document.removeEventListener('mouseup', pointerUpHandler);
    }
  }
  boundFocusOutPane = null;
  focusOutHandler = null;
  pointerDownHandler = null;
  pointerUpHandler = null;
}

function resetConnectRenderCache() {
  cleanupCliMenu();
  cleanupRelayPane();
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

function isInteractivePaneControl(el) {
  if (!el || el.nodeType !== 1) return false;
  if (typeof el.closest === 'function') {
    return Boolean(
      el.closest(
        'button, [role="button"], a, label, .rj-select-trigger, .rj-switch, input[type="checkbox"], input[type="radio"]'
      )
    );
  }
  const tag = String(el.tagName || '').toUpperCase();
  return tag === 'BUTTON' || tag === 'A' || tag === 'LABEL';
}

function hasActiveEditableInside(pane) {
  if (!pane || typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active || !isEditableControl(active)) return false;
  return typeof pane.contains === 'function' ? pane.contains(active) : false;
}

function flushDeferredConnectRepaint() {
  clearDeferredFlushTimer();
  if (!pendingConnectRepaint) return;
  if (busyAction !== null) return;
  if (getState().route !== 'connect' || getState().overlayCount > 0) return;
  const livePane = document.getElementById('connectPaneHost');
  if (!livePane) return;
  if (hasActiveEditableInside(livePane)) {
    armFocusOutGuard(livePane);
    return;
  }
  pendingConnectRepaint = false;
  unbindFocusOutGuard();
  patchConnectLive(getState());
}

function armFocusOutGuard(pane) {
  if (!pane || boundFocusOutPane === pane) return;
  unbindFocusOutGuard();

  const onPointerDown = (evt) => {
    const target = evt?.target;
    if (target && pane.contains?.(target) && isInteractivePaneControl(target)) {
      pointerDownInPane = true;
      clearDeferredFlushTimer();
      deferredFlushTimer = setTimeout(() => {
        pointerDownInPane = false;
        flushDeferredConnectRepaint();
      }, 350);
    }
  };

  const onPointerUp = () => {
    if (!pointerDownInPane) return;
    pointerDownInPane = false;
    if (!pendingConnectRepaint) {
      clearDeferredFlushTimer();
      return;
    }
    clearDeferredFlushTimer();
    deferredFlushTimer = setTimeout(() => {
      flushDeferredConnectRepaint();
    }, 20);
  };

  const onFocusOut = (evt) => {
    const related = evt?.relatedTarget;
    if (related && pane.contains?.(related)) {
      if (isEditableControl(related) || isInteractivePaneControl(related)) {
        return;
      }
    }
    if (pointerDownInPane) {
      return;
    }
    if (!pendingConnectRepaint) {
      unbindFocusOutGuard();
      return;
    }
    if (hasActiveEditableInside(pane)) {
      queueMicrotask(flushDeferredConnectRepaint);
    } else {
      flushDeferredConnectRepaint();
    }
  };

  boundFocusOutPane = pane;
  focusOutHandler = onFocusOut;
  pointerDownHandler = onPointerDown;
  pointerUpHandler = onPointerUp;
  pane.addEventListener('focusout', onFocusOut);
  pane.addEventListener('pointerdown', onPointerDown);
  pane.addEventListener('mousedown', onPointerDown);
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('mouseup', onPointerUp);
  }
}

function computeConnectFingerprint(tab, st) {
  if (tab === 'relay') {
    return 'relay';
  }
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

const PRESET_DISPLAY_NAMES = Object.freeze({
  openrouter: 'OpenRouter',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  groq: 'Groq',
  ollama: 'Ollama',
  gemini: 'Gemini',
  claude: 'Claude',
  anthropic: 'Anthropic',
  lmstudio: 'LM Studio',
  together: 'Together AI',
  mistral: 'Mistral',
  custom: 'Custom'
});

function formatTitleCase(value, fallback = 'Off') {
  const str = String(value ?? '').trim();
  if (!str) return fallback;
  const known = PRESET_DISPLAY_NAMES[str.toLowerCase()];
  if (known) return known;
  return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

function formatTunnelBadge(tunnel) {
  const state = String(tunnel?.state || 'off').toLowerCase();
  if (state === 'online') return { cls: 'badge--ok', text: 'Online' };
  if (state === 'error') return { cls: 'badge--err', text: 'Error' };
  if (state === 'downloading') {
    const pct =
      typeof tunnel?.progress === 'number' ? ` ${Math.round(tunnel.progress * 100)}%` : '';
    return { cls: 'badge--warn', text: `Downloading${pct}` };
  }
  if (state === 'starting' || state === 'retrying') {
    return { cls: 'badge--warn', text: formatTitleCase(state) };
  }
  return { cls: '', text: 'Off' };
}

function formatDiskBadge(diskState) {
  const norm = String(diskState || 'ok').toLowerCase();
  if (norm === 'paused' || norm === 'critical') {
    return { cls: 'badge--err', text: 'Disk: Paused' };
  }
  if (norm === 'warn' || norm === 'low') {
    return { cls: 'badge--warn', text: 'Disk: Low' };
  }
  return { cls: 'badge--ok', text: 'Disk: OK' };
}

function parsePresetSubtitle(preset) {
  const authLabel = preset?.authMode === 'none' ? 'No Auth' : 'Bearer';
  const rawUrl = String(preset?.baseUrl || '').trim();
  if (!rawUrl) {
    return { host: 'Custom URL', authLabel };
  }
  try {
    const parsed = new URL(rawUrl);
    return { host: parsed.host, authLabel };
  } catch {
    return { host: rawUrl, authLabel };
  }
}

function formatPresetSubtitle(preset) {
  const { host, authLabel } = parsePresetSubtitle(preset);
  return `${host} \u00b7 ${authLabel}`;
}

function normalizeModelMetaMap(rawMeta) {
  const map = new Map();
  if (!rawMeta || typeof rawMeta !== 'object') return map;
  if (Array.isArray(rawMeta)) {
    for (const item of rawMeta) {
      if (item && typeof item === 'object' && typeof item.id === 'string' && item.id) {
        map.set(item.id, item);
      }
    }
    return map;
  }
  for (const [k, v] of Object.entries(rawMeta)) {
    if (k && v && typeof v === 'object') {
      map.set(k, v);
    }
  }
  return map;
}

export function isChatModelId(modelId, meta = null) {
  const id = String(modelId || '').trim();
  if (!id) return false;
  if (meta && typeof meta.mode === 'string' && meta.mode.trim()) {
    const mode = meta.mode.trim().toLowerCase();
    if (mode === 'chat' || mode === 'responses') return true;
    if (/^(embed|image|audio|tts|stt|transcri|speech|moderat|rerank|video)/.test(mode)) {
      return false;
    }
  }
  return !NON_CHAT_MODEL_RE.test(id);
}

function makeEmptyState(text) {
  const el = document.createElement('p');
  el.className = 'connect-empty-state';
  el.textContent = text;
  return el;
}

function makePortInput(id, value, disabled) {
  const input = document.createElement('input');
  input.id = id;
  input.type = 'text';
  input.setAttribute('type', 'text');
  input.setAttribute('inputmode', 'numeric');
  input.setAttribute('pattern', '[0-9]*');
  input.setAttribute('maxlength', '5');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('spellcheck', 'false');
  input.className = 'field-input mono connect-port-input';
  input.value = String(value);
  input.disabled = Boolean(disabled);
  return input;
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
  museCodeProviders = false,
  usage = true,
  studio = usage,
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
    const provSeq = nextSliceSeq('connectMuseCodeProviders');
    tasks.push(
      Promise.all([
        museCodeApi.getStatus().catch(() => null),
        museCodeApi.listPresets().catch(() => []),
        museCodeApi.listProviders().catch(() => [])
      ]).then(([status, presets, providers]) => {
        const provList = Array.isArray(providers) ? providers : [];
        commitSliceIfCurrent('connectMuseCodeProviders', provSeq, provList);
        commitSliceIfCurrent('connectMuseCodeStatus', seq, status, {
          connectMuseCodePresets: Array.isArray(presets) ? presets : []
        });
      })
    );
  } else if (museCodeProviders) {
    const provSeq = nextSliceSeq('connectMuseCodeProviders');
    tasks.push(
      museCodeApi
        .listProviders()
        .then((providers) => {
          commitSliceIfCurrent(
            'connectMuseCodeProviders',
            provSeq,
            Array.isArray(providers) ? providers : []
          );
        })
        .catch(() => undefined)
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

  if (studio) {
    const studioSeq = nextSliceSeq('studioSnapshot');
    tasks.push(
      studioApi
        .getSnapshot()
        .then((snap) => {
          if (snap) {
            commitSliceIfCurrent('studioSnapshot', studioSeq, snap);
          }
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
      scopeSelect = createSelect(
        'connectKeyScopeSelect',
        API_SCOPE_OPTIONS,
        'generate',
        'API key scope'
      );
      appendAll(scopeRow, scopeLbl, scopeSelect);

      const scopeHint = document.createElement('p');
      scopeHint.className = 'field-hint';
      scopeHint.textContent =
        'read: inspect status/library; generate: run Studio jobs; staff: manage AI employees and tasks.';

      appendAll(body, nameRow, scopeRow, scopeHint);
      CustomSelect.initAll(body, { overlay: true, onOpenChange: overlayHook });
    },
    onSubmit: async (_body, close, ctx) => {
      const name = String(nameInput?.value || '').trim();
      const scope = scopeSelect?.value || 'generate';
      if (!name) {
        throw new Error('Key name is required.');
      }
      const created = await connectApi.createKey(name, scope);
      await refreshConnectState({
        api: true,
        museCode: false,
        usage: false,
        studio: false,
        requests: false
      });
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
  let modelSelect = null;
  let modelSelectWrap = null;
  let modelLbl = null;
  let chatOnlyCheck = null;
  let chatOnlyLabel = null;
  let customModelCheck = null;
  let modelFilterRow = null;
  let modelCountHint = null;
  let fetchBtn = null;
  let fetchBadge = null;
  let modelInput = null;

  let fetchedModels = Array.isArray(existing?.availableModels)
    ? [...existing.availableModels]
    : [];
  let modelMetaMap = normalizeModelMetaMap(existing?.modelMeta);
  const initialModelId = String(existing?.model ?? matchedPreset.defaultModel ?? '').trim();
  let useCustomModel =
    fetchedModels.length > 0 &&
    initialModelId !== '' &&
    !fetchedModels.includes(initialModelId);
  let hasFetchedModels = false;
  let fetchedLatencyMs = null;
  let fetchedBaseUrl = '';
  let fetchingModels = false;

  openFormModal({
    title: isEdit ? `Edit Provider: ${existing.name}` : `Add Provider (${matchedPreset.label})`,
    size: 'md',
    submitLabel: isEdit ? 'Save Provider' : 'Add Provider',
    submittingLabel: 'Saving…',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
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

      const authKeyGrid = document.createElement('div');
      authKeyGrid.className = 'connect-form-grid';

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

      const keyGroup = document.createElement('div');
      keyGroup.className = 'field-group';
      const keyLbl = document.createElement('label');
      keyLbl.className = 'field-label';
      keyLbl.setAttribute('for', 'mcProvApiKeyInput');
      keyLbl.textContent = existing?.hasApiKey
        ? `API Key (saved: ${existing.maskedApiKey || '****'})`
        : 'API Key (OS Vault)';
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

      appendAll(authKeyGrid, authGroup, keyGroup);
      body.appendChild(authKeyGrid);

      const syncAuthKeyVisibility = () => {
        const isNone = authModeSelect.value === 'none';
        keyGroup.hidden = isNone;
        if (isNone) {
          authKeyGrid.classList.remove('connect-form-grid');
        } else {
          authKeyGrid.classList.add('connect-form-grid');
        }
      };
      syncAuthKeyVisibility();
      authModeSelect.addEventListener('change', syncAuthKeyVisibility);

      // --- Unified Model Picker + Live Fetch Models + Custom Model Toggle
      const modelGroup = document.createElement('div');
      modelGroup.className = 'field-group';

      const modelHead = document.createElement('div');
      modelHead.className = 'connect-model-head';
      modelLbl = document.createElement('label');
      modelLbl.className = 'field-label';
      modelLbl.setAttribute('for', 'mcProvModelInput');
      modelLbl.textContent = 'Default Model';

      const modelHeadActions = document.createElement('div');
      modelHeadActions.className = 'connect-model-head-actions';
      fetchBadge = document.createElement('span');
      fetchBadge.id = 'mcProvFetchBadge';
      fetchBadge.className = 'badge';
      if (fetchedModels.length > 0) {
        fetchBadge.textContent =
          existing?.lastLatencyMs !== null && existing?.lastLatencyMs !== undefined
            ? `${fetchedModels.length} models | ${existing.lastLatencyMs}ms`
            : `${fetchedModels.length} cached`;
      } else {
        fetchBadge.hidden = true;
      }

      fetchBtn = document.createElement('button');
      fetchBtn.type = 'button';
      fetchBtn.id = 'mcProvFetchModelsBtn';
      fetchBtn.className = 'btn btn--sm btn--accent-soft';
      fetchBtn.innerHTML = `${ICONS.reload} Fetch Models`;

      appendAll(modelHeadActions, fetchBadge, fetchBtn);
      appendAll(modelHead, modelLbl, modelHeadActions);
      modelGroup.appendChild(modelHead);

      const pickerStack = document.createElement('div');
      pickerStack.className = 'connect-model-picker-stack';

      modelSelectWrap = document.createElement('div');
      modelSelectWrap.id = 'mcProvModelSelectWrap';
      modelSelect = createSelect(
        'mcProvModelSelect',
        [{ value: '', label: 'Click Fetch Models to load catalog…' }],
        '',
        'Fetched provider models'
      );
      modelSelect.setAttribute('data-searchable', 'true');
      modelSelectWrap.appendChild(modelSelect);
      pickerStack.appendChild(modelSelectWrap);

      modelInput = document.createElement('input');
      modelInput.id = 'mcProvModelInput';
      modelInput.type = 'text';
      modelInput.className = 'field-input mono';
      modelInput.value = existing?.model ?? matchedPreset.defaultModel ?? '';
      modelInput.placeholder = 'anthropic/claude-sonnet-5.6 or custom model ID';
      pickerStack.appendChild(modelInput);

      modelFilterRow = document.createElement('div');
      modelFilterRow.className = 'connect-model-filter-row';
      const filterToggles = document.createElement('div');
      filterToggles.className = 'connect-model-head-actions';

      chatOnlyLabel = document.createElement('label');
      chatOnlyLabel.className = 'connect-inline-check';
      chatOnlyCheck = document.createElement('input');
      chatOnlyCheck.type = 'checkbox';
      chatOnlyCheck.id = 'mcProvChatOnlyCheck';
      chatOnlyCheck.className = 'rj-checkbox';
      chatOnlyCheck.checked = !(
        fetchedModels.length > 0 &&
        !useCustomModel &&
        initialModelId !== '' &&
        !isChatModelId(initialModelId, modelMetaMap.get(initialModelId))
      );
      const chatOnlyTxt = document.createElement('span');
      chatOnlyTxt.textContent = 'Chat models only';
      appendAll(chatOnlyLabel, chatOnlyCheck, chatOnlyTxt);

      const customModelLabel = document.createElement('label');
      customModelLabel.className = 'connect-inline-check';
      customModelCheck = document.createElement('input');
      customModelCheck.type = 'checkbox';
      customModelCheck.id = 'mcProvCustomModelCheck';
      customModelCheck.className = 'rj-checkbox';
      customModelCheck.checked = useCustomModel;
      const customModelTxt = document.createElement('span');
      customModelTxt.textContent = 'Custom model ID';
      appendAll(customModelLabel, customModelCheck, customModelTxt);

      appendAll(filterToggles, chatOnlyLabel, customModelLabel);

      modelCountHint = document.createElement('span');
      modelCountHint.id = 'mcProvModelCountHint';
      modelCountHint.className = 'field-hint';
      appendAll(modelFilterRow, filterToggles, modelCountHint);
      pickerStack.appendChild(modelFilterRow);

      modelGroup.appendChild(pickerStack);
      body.appendChild(modelGroup);

      const rebuildModelPicker = ({ refreshCustomSelect = true } = {}) => {
        const hasCatalog = fetchedModels.length > 0;
        const showCustomInput = !hasCatalog || useCustomModel;
        const chatOnly = Boolean(chatOnlyCheck?.checked);
        const filtered = chatOnly
          ? fetchedModels.filter((m) => isChatModelId(m, modelMetaMap.get(m)))
          : fetchedModels;

        if (customModelCheck) {
          customModelCheck.checked = useCustomModel;
        }
        if (modelLbl) {
          modelLbl.setAttribute('for', showCustomInput ? 'mcProvModelInput' : 'mcProvModelSelect');
          modelLbl.textContent = hasCatalog && useCustomModel ? 'Custom Model ID' : 'Default Model';
        }
        if (modelSelectWrap) {
          modelSelectWrap.hidden = showCustomInput;
        }
        if (modelInput) {
          modelInput.hidden = !showCustomInput;
        }
        if (chatOnlyLabel) {
          chatOnlyLabel.hidden = showCustomInput;
        }
        if (modelFilterRow) {
          modelFilterRow.hidden = !hasCatalog;
        }

        modelSelect.innerHTML = '';
        if (!hasCatalog) {
          const emptyOpt = document.createElement('option');
          emptyOpt.value = '';
          emptyOpt.textContent = 'Click Fetch Models to load catalog…';
          emptyOpt.selected = true;
          emptyOpt.setAttribute('selected', '');
          modelSelect.appendChild(emptyOpt);
          modelSelect.value = '';
          modelSelect.disabled = true;
          if (modelCountHint) {
            modelCountHint.textContent = '';
          }
        } else {
          modelSelect.disabled = false;
          const currentTyped = String(modelInput?.value || '').trim();
          const hasMatch = currentTyped !== '' && filtered.includes(currentTyped);
          const placeholderOpt = document.createElement('option');
          placeholderOpt.value = '';
          placeholderOpt.textContent =
            filtered.length > 0
              ? `Pick from ${filtered.length} models…`
              : 'No chat models matched (uncheck filter)';
          if (!hasMatch) {
            placeholderOpt.selected = true;
            placeholderOpt.setAttribute('selected', '');
          }
          modelSelect.appendChild(placeholderOpt);

          for (const m of filtered) {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = m;
            if (hasMatch && m === currentTyped) {
              opt.selected = true;
              opt.setAttribute('selected', '');
            }
            modelSelect.appendChild(opt);
          }
          modelSelect.value = hasMatch ? currentTyped : '';
          if (modelCountHint) {
            modelCountHint.textContent = showCustomInput
              ? 'Using custom model ID.'
              : chatOnly
                ? `Showing ${filtered.length} of ${fetchedModels.length} models`
                : `Showing all ${fetchedModels.length} models`;
          }
        }

        if (refreshCustomSelect) {
          CustomSelect.refresh(modelSelect);
        }
      };

      rebuildModelPicker({ refreshCustomSelect: false });

      modelSelect.addEventListener('change', () => {
        if (modelInput) {
          modelInput.value = modelSelect.value;
        }
      });

      chatOnlyCheck.addEventListener('change', () => {
        rebuildModelPicker({ refreshCustomSelect: true });
      });

      customModelCheck.addEventListener('change', () => {
        useCustomModel = Boolean(customModelCheck.checked);
        rebuildModelPicker({ refreshCustomSelect: true });
        if (useCustomModel) {
          modelInput?.focus?.();
        }
      });

      modelInput.addEventListener('input', () => {
        if (fetchedModels.length === 0) return;
        const typed = String(modelInput.value || '').trim();
        const opts = Array.from(modelSelect.options || []);
        const match = opts.find((o) => o.value === typed);
        const nextVal = match ? typed : '';
        if (modelSelect.value !== nextVal) {
          modelSelect.value = nextVal;
          CustomSelect.refresh(modelSelect);
        }
      });

      fetchBtn.addEventListener('click', async () => {
        if (fetchingModels) return;
        const baseUrl = String(baseUrlInput?.value || '').trim();
        if (!baseUrl) {
          showToast('Enter a Base URL before fetching models.', 'warn');
          return;
        }
        fetchingModels = true;
        fetchBtn.disabled = true;
        fetchBtn.innerHTML = `${ICONS.loader} Fetching…`;
        try {
          const res = await museCodeApi.testProvider({
            providerId: !clearKeyCheckbox?.checked ? existing?.id : undefined,
            baseUrl,
            authMode: authModeSelect?.value || 'bearer',
            apiKey: String(apiKeyInput?.value || '').trim() || undefined
          });
          if (ctx?.isClosed?.()) return;
          if (res?.ok) {
            hasFetchedModels = true;
            fetchedBaseUrl = baseUrl.replace(/\/+$/, '');
            fetchedLatencyMs =
              typeof res.latencyMs === 'number' && Number.isFinite(res.latencyMs)
                ? Math.max(0, Math.round(res.latencyMs))
                : null;
            fetchedModels = Array.isArray(res.models) ? res.models : [];
            modelMetaMap = normalizeModelMetaMap(res.modelMeta);
            const currentTyped = String(modelInput?.value || '').trim();
            useCustomModel =
              fetchedModels.length > 0 &&
              currentTyped !== '' &&
              !fetchedModels.includes(currentTyped);
            if (
              fetchedModels.length > 0 &&
              !useCustomModel &&
              currentTyped !== '' &&
              !isChatModelId(currentTyped, modelMetaMap.get(currentTyped)) &&
              chatOnlyCheck
            ) {
              chatOnlyCheck.checked = false;
            }
            fetchBadge.hidden = false;
            fetchBadge.className = 'badge badge--ok';
            const latPart = fetchedLatencyMs !== null ? ` | ${fetchedLatencyMs}ms` : '';
            fetchBadge.textContent = `${fetchedModels.length} models${latPart}`;
            rebuildModelPicker({ refreshCustomSelect: true });
            showToast(
              res.message || `Loaded ${fetchedModels.length} models.`,
              'ok'
            );
          } else {
            fetchBadge.hidden = false;
            fetchBadge.className = 'badge badge--err';
            fetchBadge.textContent = res?.statusCode ? `HTTP ${res.statusCode}` : 'Failed';
            showToast(res?.message || 'Failed to fetch models.', 'err');
          }
        } catch (err) {
          if (!ctx?.isClosed?.()) {
            fetchBadge.hidden = false;
            fetchBadge.className = 'badge badge--err';
            fetchBadge.textContent = 'Failed';
            showToast(formatIpcError(err), 'err');
          }
        } finally {
          fetchingModels = false;
          if (!ctx?.isClosed?.()) {
            fetchBtn.disabled = false;
            fetchBtn.innerHTML = `${ICONS.reload} Fetch Models`;
          }
        }
      });

      presetSelect.addEventListener('change', () => {
        const chosen = effectivePresets.find((p) => p.preset === presetSelect.value);
        if (!chosen) return;
        if (!isEdit) {
          ctx.setTitle?.(`Add Provider (${chosen.label})`);
          if (nameInput && !nameInput.dataset.userEdited) nameInput.value = chosen.defaultName || '';
          if (baseUrlInput) baseUrlInput.value = chosen.baseUrl || '';
          if (modelInput) modelInput.value = chosen.defaultModel || '';
          if (authModeSelect) {
            authModeSelect.value = chosen.authMode || 'bearer';
            CustomSelect.refresh(authModeSelect);
            syncAuthKeyVisibility();
          }
          hasFetchedModels = false;
          fetchedLatencyMs = null;
          fetchedBaseUrl = '';
          fetchedModels = [];
          modelMetaMap = new Map();
          useCustomModel = false;
          if (chatOnlyCheck) {
            chatOnlyCheck.checked = true;
          }
          if (fetchBadge) {
            fetchBadge.hidden = true;
            fetchBadge.textContent = '';
          }
          rebuildModelPicker({ refreshCustomSelect: true });
        }
      });

      nameInput.addEventListener('input', () => {
        nameInput.dataset.userEdited = '1';
      });

      CustomSelect.initAll(body, { overlay: true, onOpenChange: overlayHook });
    },
    onSubmit: async () => {
      const effectiveModel =
        fetchedModels.length > 0 && !useCustomModel
          ? String(modelSelect?.value || '').trim()
          : String(modelInput?.value || '').trim();
      const payload = {
        id: existing?.id,
        name: String(nameInput?.value || '').trim(),
        preset: presetSelect?.value || 'custom',
        baseUrl: String(baseUrlInput?.value || '').trim(),
        model: effectiveModel,
        authMode: authModeSelect?.value || 'bearer',
        apiKey: String(apiKeyInput?.value || '').trim() || undefined,
        clearApiKey: Boolean(clearKeyCheckbox?.checked)
      };
      if (hasFetchedModels && fetchedBaseUrl === payload.baseUrl.replace(/\/+$/, '')) {
        payload.availableModels = [...fetchedModels];
        if (fetchedLatencyMs !== null) {
          payload.lastLatencyMs = fetchedLatencyMs;
        }
        if (modelMetaMap.size > 0) {
          payload.modelMeta = Object.fromEntries(modelMetaMap.entries());
        }
      }
      if (!payload.name) {
        throw new Error('Provider name is required.');
      }
      if (!payload.baseUrl) {
        throw new Error('Base URL is required.');
      }
      await museCodeApi.saveProvider(payload);
      await refreshConnectState({
        api: false,
        museCode: true,
        usage: false,
        studio: false,
        requests: false
      });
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
      await refreshConnectState({
        api: false,
        museCode: false,
        usage: true,
        studio: false,
        requests: false
      });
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
  cleanupCliMenu();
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
      : 'badge';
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
  enableText.textContent = api.enabled ? 'Active' : 'Off';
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

  const srvRows = document.createElement('div');
  srvRows.className = 'connect-rows';

  const portRow = document.createElement('div');
  portRow.className = 'rc-settings-row';
  const portCopy = document.createElement('div');
  portCopy.className = 'rc-toggle-copy';
  const portTitle = document.createElement('label');
  portTitle.className = 'rc-toggle-title';
  portTitle.setAttribute('for', 'connectApiPortInput');
  portTitle.textContent = 'Port';
  const portDesc = document.createElement('span');
  portDesc.className = 'rc-toggle-desc';
  portDesc.textContent = 'TCP listening port for REST /v1 and MCP (1024-65535).';
  appendAll(portCopy, portTitle, portDesc);

  const portInline = document.createElement('div');
  portInline.className = 'connect-inline-field connect-row-controls';
  const portInput = makePortInput(
    'connectApiPortInput',
    api.port || 47821,
    busyAction === 'apiPort'
  );
  const portSaveBtn = document.createElement('button');
  portSaveBtn.type = 'button';
  portSaveBtn.id = 'connectApiPortSaveBtn';
  portSaveBtn.className = 'btn btn--sm';
  portSaveBtn.disabled = busyAction === 'apiPort';
  portSaveBtn.textContent = 'Apply';
  const portErrRow = document.createElement('div');
  portErrRow.className = 'rc-settings-row rc-settings-row-stack';
  portErrRow.hidden = true;
  const portErrEl = document.createElement('div');
  portErrEl.className = 'field-error';
  portErrEl.id = 'connectApiPortError';
  portErrEl.setAttribute('role', 'alert');
  portErrEl.hidden = true;
  portErrRow.appendChild(portErrEl);
  portInput.setAttribute('aria-describedby', 'connectApiPortError');

  const submitApiPort = async ({ fromEnter = false } = {}) => {
    if (busyAction === 'apiPort') return;
    const raw = String(portInput.value || '').trim();
    const portVal = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(portVal) || portVal < 1024 || portVal > 65535) {
      portInput.setAttribute('aria-invalid', 'true');
      portErrEl.textContent = 'Port must be an integer between 1024 and 65535.';
      portErrEl.hidden = false;
      portErrRow.hidden = false;
      return;
    }
    portInput.removeAttribute('aria-invalid');
    portErrEl.textContent = '';
    portErrEl.hidden = true;
    portErrRow.hidden = true;
    busyAction = 'apiPort';
    portSaveBtn.disabled = true;
    portInput.disabled = true;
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
      pendingConnectRepaint = false;
      unbindFocusOutGuard();
      if (getState().overlayCount === 0) {
        patchConnectLive(getState(), { ignoreFocus: fromEnter });
      }
    }
  };
  portInput.addEventListener('input', () => {
    if (portInput.getAttribute('aria-invalid') === 'true') {
      const raw = String(portInput.value || '').trim();
      const portVal = /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (Number.isInteger(portVal) && portVal >= 1024 && portVal <= 65535) {
        portInput.removeAttribute('aria-invalid');
        portErrEl.textContent = '';
        portErrEl.hidden = true;
        portErrRow.hidden = true;
      }
    }
  });
  portSaveBtn.addEventListener('click', () => void submitApiPort());
  portInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault?.();
      void submitApiPort({ fromEnter: true });
    }
  });
  appendAll(portInline, portInput, portSaveBtn);
  appendAll(portRow, portCopy, portInline);

  const accessRow = document.createElement('div');
  accessRow.className = 'rc-settings-row';
  const accessCopy = document.createElement('div');
  accessCopy.className = 'rc-toggle-copy';
  const accessTitle = document.createElement('label');
  accessTitle.className = 'rc-toggle-title';
  accessTitle.setAttribute('for', 'connectApiAccessSelect');
  accessTitle.textContent = 'Bind Scope';
  const accessDesc = document.createElement('span');
  accessDesc.className = 'rc-toggle-desc';
  accessDesc.textContent = 'Restrict to local loopback or expose on private LAN interfaces.';
  appendAll(accessCopy, accessTitle, accessDesc);

  const accessCtrl = document.createElement('div');
  accessCtrl.className = 'connect-control-240';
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
  accessCtrl.appendChild(accessSel);
  appendAll(accessRow, accessCopy, accessCtrl);

  appendAll(srvRows, portRow, portErrRow, accessRow);
  srvCard.appendChild(srvRows);

  const primaryBase = api.urls?.[0] || api.localUrl;
  if (api.listening && primaryBase) {
    const endpointsWrap = document.createElement('div');
    endpointsWrap.className = 'connect-endpoints';
    const endpoints = [
      { label: 'REST /v1', url: `${primaryBase}/v1` },
      { label: 'MCP (33 tools)', url: `${primaryBase}/mcp` },
      { label: 'OpenAPI 3.1', url: `${primaryBase}/v1/openapi.json` }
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
    keysList.appendChild(
      makeEmptyState('No API keys created yet. Create a scoped key for MCP or REST clients.')
    );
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
            : 'badge';
      scopeBadge.textContent = formatTitleCase(k.scope, 'Read');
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
    pendingRegion.appendChild(
      makeEmptyState(
        'No pending OAuth consent requests. External clients show a 6-digit pairing code here during sign-in.'
      )
    );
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
    clientsList.appendChild(makeEmptyState('No authorized OAuth clients.'));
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
        b.className = sc === 'staff' ? 'badge badge--warn' : 'badge';
        b.textContent = formatTitleCase(sc, 'Read');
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

  // --- Card 3: Cloudflare Tunnel (rc-settings-row rhythm)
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
  const tunBadgeMeta = formatTunnelBadge(tunnel);
  const tunBadge = document.createElement('span');
  tunBadge.id = 'connectTunnelStateBadge';
  tunBadge.className = tunBadgeMeta.cls ? `badge ${tunBadgeMeta.cls}` : 'badge';
  tunBadge.textContent = tunBadgeMeta.text;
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

  const tunRows = document.createElement('div');
  tunRows.className = 'connect-rows';

  const modeRow = document.createElement('div');
  modeRow.className = 'rc-settings-row';
  const modeCopy = document.createElement('div');
  modeCopy.className = 'rc-toggle-copy';
  const modeTitle = document.createElement('label');
  modeTitle.className = 'rc-toggle-title';
  modeTitle.setAttribute('for', 'connectTunnelModeSelect');
  modeTitle.textContent = 'Tunnel Mode';
  const modeDesc = document.createElement('span');
  modeDesc.className = 'rc-toggle-desc';
  modeDesc.textContent = 'Expose Agent API remotely via on-demand verified cloudflared binary.';
  appendAll(modeCopy, modeTitle, modeDesc);

  const modeCtrl = document.createElement('div');
  modeCtrl.className = 'connect-control-240';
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
  modeCtrl.appendChild(modeSel);
  appendAll(modeRow, modeCopy, modeCtrl);
  tunRows.appendChild(modeRow);

  if (api.tunnelMode === 'named') {
    const hostRow = document.createElement('div');
    hostRow.className = 'rc-settings-row';
    const hostCopy = document.createElement('div');
    hostCopy.className = 'rc-toggle-copy';
    const hostTitle = document.createElement('label');
    hostTitle.className = 'rc-toggle-title';
    hostTitle.setAttribute('for', 'connectTunnelHostInput');
    hostTitle.textContent = 'Public Hostname';
    const hostDesc = document.createElement('span');
    hostDesc.className = 'rc-toggle-desc';
    hostDesc.textContent = 'Custom Zero Trust domain routed to this local API instance.';
    appendAll(hostCopy, hostTitle, hostDesc);

    const hostInline = document.createElement('div');
    hostInline.className = 'connect-inline-field connect-row-controls';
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
    hostSaveBtn.textContent = 'Apply';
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
        pendingConnectRepaint = false;
        unbindFocusOutGuard();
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
    appendAll(hostRow, hostCopy, hostInline);
    tunRows.appendChild(hostRow);

    const tokenRow = document.createElement('div');
    tokenRow.className = 'rc-settings-row';
    const tokenCopy = document.createElement('div');
    tokenCopy.className = 'rc-toggle-copy';
    const tokenTitle = document.createElement('span');
    tokenTitle.className = 'rc-toggle-title';
    tokenTitle.textContent = 'Tunnel Token';
    const tokenDesc = document.createElement('span');
    tokenDesc.className = 'rc-toggle-desc';
    tokenDesc.textContent = tunnel.hasToken
      ? 'Named tunnel token is stored encrypted in OS Vault.'
      : 'No named tunnel token saved yet.';
    appendAll(tokenCopy, tokenTitle, tokenDesc);

    const tokBtns = document.createElement('div');
    tokBtns.className = 'connect-row-controls';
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
      clearTokBtn.addEventListener('click', () => {
        if (busyAction === 'tunnelClearToken') return;
        openConfirmModal({
          title: 'Clear Tunnel Token?',
          body: 'This removes the saved named-tunnel token from OS Vault. The named tunnel will stop and remain unavailable until a new token is set.',
          confirmLabel: 'Clear Token',
          submittingLabel: 'Clearing\u2026',
          danger: true,
          onOpenChange: overlayHook,
          onConfirm: async () => {
            if (busyAction === 'tunnelClearToken') return;
            busyAction = 'tunnelClearToken';
            clearTokBtn.disabled = true;
            try {
              const next = await connectApi.clearTunnelToken();
              const seq = nextSliceSeq('connectApiStatus');
              commitSliceIfCurrent('connectApiStatus', seq, next);
              showToast('Tunnel token cleared.', 'ok');
            } finally {
              busyAction = null;
              clearTokBtn.disabled = false;
              if (getState().overlayCount === 0) {
                patchConnectLive(getState());
              }
            }
          }
        });
      });
      tokBtns.appendChild(clearTokBtn);
    }
    appendAll(tokenRow, tokenCopy, tokBtns);
    tunRows.appendChild(tokenRow);
  }
  tunCard.appendChild(tunRows);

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
      await refreshConnectState({
        api: true,
        museCode: false,
        usage: false,
        studio: false,
        requests: true
      });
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
    tableWrap.appendChild(makeEmptyState('No API requests logged yet.'));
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
  cleanupCliMenu();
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
      forceProviderModel: false,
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
    forceProviderModel: false,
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
      : 'badge';
  statusBadge.textContent = proxy.running ? `Running :${proxy.port}` : 'Stopped';
  appendAll(titleWrap, title, statusBadge);

  const headActions = document.createElement('div');
  headActions.className = 'connect-card-actions';

  // Compact CLI Actions dropdown menu with balanced setModalOverlayDelta overlay guard
  const cliMenuWrap = document.createElement('div');
  cliMenuWrap.id = 'connectMcCliActionsWrap';
  cliMenuWrap.className = 'rj-action-menu-wrap';

  const cliMenuBtn = document.createElement('button');
  cliMenuBtn.type = 'button';
  cliMenuBtn.id = 'connectMcCliActionsBtn';
  cliMenuBtn.className = 'btn btn--sm';
  cliMenuBtn.setAttribute('aria-haspopup', 'menu');
  cliMenuBtn.setAttribute('aria-expanded', 'false');
  cliMenuBtn.setAttribute('aria-controls', 'connectMcCliActionsMenu');
  cliMenuBtn.innerHTML = `CLI Actions ${ICONS.chevronDown}`;

  const cliMenu = document.createElement('div');
  cliMenu.id = 'connectMcCliActionsMenu';
  cliMenu.className = 'rj-action-menu connect-cli-menu';
  cliMenu.setAttribute('role', 'menu');
  cliMenu.setAttribute('aria-label', 'Muse Code CLI actions');
  cliMenu.hidden = true;

  const officialBtn = document.createElement('button');
  officialBtn.type = 'button';
  officialBtn.id = 'connectMcOfficialBtn';
  officialBtn.className = 'rj-action-menu-item';
  officialBtn.setAttribute('role', 'menuitem');
  officialBtn.disabled = busyAction === 'mcOfficial';
  officialBtn.innerHTML = `${ICONS.reload} Switch to Official`;

  const restoreBtn = document.createElement('button');
  restoreBtn.type = 'button';
  restoreBtn.id = 'connectMcRestoreBtn';
  restoreBtn.className = 'rj-action-menu-item';
  restoreBtn.setAttribute('role', 'menuitem');
  restoreBtn.disabled = !mc.hasBackup;
  restoreBtn.innerHTML = `${ICONS.history} Restore Backup`;

  appendAll(cliMenu, officialBtn, restoreBtn);
  appendAll(cliMenuWrap, cliMenuBtn, cliMenu);

  const cliMenuItems = [officialBtn, restoreBtn];
  let cliMenuOpen = false;
  const setCliMenuOpen = (nextOpen) => {
    const open = Boolean(nextOpen);
    if (cliMenuOpen === open) return;
    cliMenuOpen = open;
    cliMenu.hidden = !open;
    cliMenuWrap.classList.toggle('is-open', open);
    cliMenuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    void setModalOverlayDelta(open ? 1 : -1);
  };

  const focusEnabledCliItem = (startIdx, dir = 1) => {
    const enabled = cliMenuItems.filter((el) => el && !el.disabled);
    if (enabled.length === 0) return;
    if (startIdx === 'first') {
      enabled[0].focus?.();
      return;
    }
    if (startIdx === 'last') {
      enabled[enabled.length - 1].focus?.();
      return;
    }
    const cur = enabled.indexOf(document.activeElement);
    const next = cur === -1 ? 0 : (cur + dir + enabled.length) % enabled.length;
    enabled[next].focus?.();
  };

  cliMenuBtn.addEventListener('click', (event) => {
    event?.stopPropagation?.();
    setCliMenuOpen(!cliMenuOpen);
  });

  cliMenuBtn.addEventListener('keydown', (event) => {
    if (event?.key === 'ArrowDown') {
      event.preventDefault?.();
      setCliMenuOpen(true);
      focusEnabledCliItem('first');
    } else if (event?.key === 'ArrowUp') {
      event.preventDefault?.();
      setCliMenuOpen(true);
      focusEnabledCliItem('last');
    }
  });

  cliMenu.addEventListener('keydown', (event) => {
    if (event?.key === 'ArrowDown') {
      event.preventDefault?.();
      focusEnabledCliItem(0, 1);
    } else if (event?.key === 'ArrowUp') {
      event.preventDefault?.();
      focusEnabledCliItem(0, -1);
    } else if (event?.key === 'Home') {
      event.preventDefault?.();
      focusEnabledCliItem('first');
    } else if (event?.key === 'End') {
      event.preventDefault?.();
      focusEnabledCliItem('last');
    } else if (event?.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      setCliMenuOpen(false);
      cliMenuBtn.focus?.();
    }
  });

  const onDocClickCliMenu = (event) => {
    if (!cliMenuOpen) return;
    if (!cliMenuWrap.contains?.(event?.target)) {
      setCliMenuOpen(false);
    }
  };
  const onDocKeyCliMenu = (event) => {
    if (event?.key === 'Escape' && cliMenuOpen) {
      event.preventDefault?.();
      setCliMenuOpen(false);
      cliMenuBtn.focus?.();
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('click', onDocClickCliMenu);
    document.addEventListener('keydown', onDocKeyCliMenu);
  }
  activeCliMenuCleanup = () => {
    setCliMenuOpen(false);
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', onDocClickCliMenu);
      document.removeEventListener('keydown', onDocKeyCliMenu);
    }
  };

  officialBtn.addEventListener('click', async () => {
    setCliMenuOpen(false);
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

  restoreBtn.addEventListener('click', () => {
    setCliMenuOpen(false);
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

  headActions.appendChild(cliMenuWrap);

  const proxySwitchLabel = document.createElement('label');
  proxySwitchLabel.className = 'connect-switch-label';
  const proxySwitchText = document.createElement('span');
  proxySwitchText.textContent = proxy.enabled ? 'Active' : 'Off';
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
  metaStrip.className = 'connect-diag-strip connect-diag-strip--3';
  const cliItem = document.createElement('div');
  cliItem.className = 'connect-diag-item';
  cliItem.innerHTML = `<span class="connect-diag-label">Muse CLI</span><span class="connect-diag-val mono">${escapeHtml(
    mc.cliInstalled ? mc.cliPath || 'Installed' : 'Not detected'
  )}</span>`;
  const modelItem = document.createElement('div');
  modelItem.className = 'connect-diag-item';
  const modelSourceHint = !mc.cliInstalled
    ? '<span class="connect-diag-sub" title="Read from ~/.config/muse/settings.json">~/.config/muse/settings.json</span>'
    : '';
  modelItem.innerHTML = `<span class="connect-diag-label">Active Model</span><span class="connect-diag-val mono">${escapeHtml(
    mc.currentModel || 'Default'
  )}</span>${modelSourceHint}`;
  const reqsItem = document.createElement('div');
  reqsItem.className = 'connect-diag-item';
  reqsItem.innerHTML = `<span class="connect-diag-label">Proxy Requests</span><span class="connect-diag-val mono tabular-nums">${formatNumber(
    proxy.requestsHandled || 0
  )}</span>`;
  appendAll(metaStrip, cliItem, modelItem, reqsItem);
  proxyCard.appendChild(metaStrip);

  // Deduplicated endpoint row with inline Copy icon button (muted when proxy is stopped)
  const proxyActive = Boolean(proxy.running || proxy.enabled);
  const activeEndpoint =
    mc.currentBaseUrl || (proxy.enabled ? proxy.baseUrl : null) || 'Official Muse';
  const endpointRow = document.createElement('div');
  endpointRow.className = proxyActive ? 'connect-endpoint-row' : 'connect-endpoint-row is-stopped';
  const epLbl = document.createElement('span');
  epLbl.className = 'connect-endpoint-label';
  epLbl.textContent = proxyActive ? 'Active Endpoint' : 'Configured Endpoint';
  const epCode = document.createElement('code');
  epCode.id = 'connectMcActiveEndpoint';
  epCode.className = 'connect-endpoint-url mono';
  epCode.textContent = activeEndpoint;
  const copyEpBtn = document.createElement('button');
  copyEpBtn.type = 'button';
  copyEpBtn.id = 'connectMcCopyEndpointBtn';
  copyEpBtn.className = 'btn btn--sm btn--icon';
  const copyLabel = proxyActive ? 'Copy Active Endpoint' : 'Copy Configured Endpoint';
  copyEpBtn.setAttribute('title', copyLabel);
  copyEpBtn.setAttribute('aria-label', copyLabel);
  copyEpBtn.innerHTML = ICONS.copy;
  copyEpBtn.disabled = !/^https?:\/\//i.test(activeEndpoint);
  copyEpBtn.addEventListener('click', () =>
    void copyText(activeEndpoint, proxyActive ? 'Active endpoint copied.' : 'Configured endpoint copied.')
  );
  appendAll(endpointRow, epLbl, epCode, copyEpBtn);
  proxyCard.appendChild(endpointRow);

  // Horizontal rc-settings-row controls: Loopback Port, Local Bearer Auth, Force active provider model
  const proxyRows = document.createElement('div');
  proxyRows.className = 'connect-rows';

  // Row 1: Loopback Port
  const portRow = document.createElement('div');
  portRow.className = 'rc-settings-row';
  const portCopy = document.createElement('div');
  portCopy.className = 'rc-toggle-copy';
  const portTitle = document.createElement('label');
  portTitle.className = 'rc-toggle-title';
  portTitle.setAttribute('for', 'connectMcProxyPortInput');
  portTitle.textContent = 'Loopback Port';
  const portDesc = document.createElement('span');
  portDesc.className = 'rc-toggle-desc';
  portDesc.textContent = 'Local 127.0.0.1 OpenAI-compatible proxy listener (1024-65535).';
  appendAll(portCopy, portTitle, portDesc);

  const portInline = document.createElement('div');
  portInline.className = 'connect-inline-field connect-row-controls';
  const portInput = makePortInput(
    'connectMcProxyPortInput',
    proxy.port || 18421,
    busyAction === 'mcProxyPort'
  );
  const portSaveBtn = document.createElement('button');
  portSaveBtn.type = 'button';
  portSaveBtn.id = 'connectMcProxyPortSaveBtn';
  portSaveBtn.className = 'btn btn--sm';
  portSaveBtn.disabled = busyAction === 'mcProxyPort';
  portSaveBtn.textContent = 'Apply';
  const proxyPortErrRow = document.createElement('div');
  proxyPortErrRow.className = 'rc-settings-row rc-settings-row-stack';
  proxyPortErrRow.hidden = true;
  const proxyPortErrEl = document.createElement('div');
  proxyPortErrEl.className = 'field-error';
  proxyPortErrEl.id = 'connectMcProxyPortError';
  proxyPortErrEl.setAttribute('role', 'alert');
  proxyPortErrEl.hidden = true;
  proxyPortErrRow.appendChild(proxyPortErrEl);
  portInput.setAttribute('aria-describedby', 'connectMcProxyPortError');

  const submitMcProxyPort = async ({ fromEnter = false } = {}) => {
    if (busyAction === 'mcProxyPort') return;
    const raw = String(portInput.value || '').trim();
    const portVal = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(portVal) || portVal < 1024 || portVal > 65535) {
      portInput.setAttribute('aria-invalid', 'true');
      proxyPortErrEl.textContent = 'Proxy port must be an integer between 1024 and 65535.';
      proxyPortErrEl.hidden = false;
      proxyPortErrRow.hidden = false;
      return;
    }
    portInput.removeAttribute('aria-invalid');
    proxyPortErrEl.textContent = '';
    proxyPortErrEl.hidden = true;
    proxyPortErrRow.hidden = true;
    busyAction = 'mcProxyPort';
    portSaveBtn.disabled = true;
    portInput.disabled = true;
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
      pendingConnectRepaint = false;
      unbindFocusOutGuard();
      if (getState().overlayCount === 0) {
        patchConnectLive(getState(), { ignoreFocus: fromEnter });
      }
    }
  };
  portInput.addEventListener('input', () => {
    if (portInput.getAttribute('aria-invalid') === 'true') {
      const raw = String(portInput.value || '').trim();
      const portVal = /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (Number.isInteger(portVal) && portVal >= 1024 && portVal <= 65535) {
        portInput.removeAttribute('aria-invalid');
        proxyPortErrEl.textContent = '';
        proxyPortErrEl.hidden = true;
        proxyPortErrRow.hidden = true;
      }
    }
  });
  portSaveBtn.addEventListener('click', () => void submitMcProxyPort());
  portInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault?.();
      void submitMcProxyPort({ fromEnter: true });
    }
  });
  appendAll(portInline, portInput, portSaveBtn);
  appendAll(portRow, portCopy, portInline);

  // Row 2: Local Bearer Auth
  const authRow = document.createElement('div');
  authRow.className = 'rc-settings-row';
  const authCopy = document.createElement('div');
  authCopy.className = 'rc-toggle-copy';
  const authTitle = document.createElement('span');
  authTitle.className = 'rc-toggle-title';
  authTitle.textContent = 'Local Bearer Auth';
  const authDesc = document.createElement('span');
  authDesc.className = 'rc-toggle-desc';
  authDesc.textContent = proxy.requireLocalAuth
    ? 'Token active in OS Vault (never forwarded upstream).'
    : 'Require a local bearer token before forwarding requests upstream.';
  appendAll(authCopy, authTitle, authDesc);

  const authControls = document.createElement('div');
  authControls.className = 'connect-row-controls';
  const authSwitchLabel = document.createElement('label');
  authSwitchLabel.className = 'connect-switch-label';
  const authStateText = document.createElement('span');
  authStateText.textContent = proxy.requireLocalAuth ? 'Active' : 'Off';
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
  appendAll(authSwitchLabel, authStateText, authSwitch.wrap);

  const rotateBtn = document.createElement('button');
  rotateBtn.type = 'button';
  rotateBtn.id = 'connectMcProxyRotateBtn';
  rotateBtn.className = 'btn btn--sm';
  rotateBtn.disabled = !proxy.requireLocalAuth || busyAction === 'mcProxyRotate';
  if (!proxy.requireLocalAuth) {
    rotateBtn.setAttribute('title', 'Enable Local Bearer Auth to rotate token');
  }
  rotateBtn.textContent = 'Rotate Token';
  rotateBtn.addEventListener('click', () => {
    if (!proxy.requireLocalAuth || busyAction === 'mcProxyRotate') return;
    openConfirmModal({
      title: 'Rotate Local Proxy Token?',
      body: 'Rotating the local bearer token immediately invalidates the current token for active clients. When proxy mode is enabled, Muse Code settings.json is updated with the new token.',
      confirmLabel: 'Rotate Token',
      submittingLabel: 'Rotating…',
      danger: true,
      onOpenChange: overlayHook,
      onConfirm: async () => {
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
          showToast(
            next?.usingProxy
              ? 'Local proxy bearer token rotated and Muse Code settings.json updated.'
              : 'Local proxy bearer token rotated in OS Vault.',
            'ok'
          );
        } finally {
          busyAction = null;
          rotateBtn.disabled = !Boolean(getState().connectMuseCodeStatus?.proxy?.requireLocalAuth);
          if (getState().overlayCount === 0) {
            patchConnectLive(getState());
          }
        }
      }
    });
  });
  appendAll(authControls, rotateBtn, authSwitchLabel);
  appendAll(authRow, authCopy, authControls);

  // Row 3: Force active provider model (M36-01)
  const forceRow = document.createElement('div');
  forceRow.className = 'rc-settings-row';
  const forceCopy = document.createElement('div');
  forceCopy.className = 'rc-toggle-copy';
  const forceTitle = document.createElement('span');
  forceTitle.className = 'rc-toggle-title';
  forceTitle.textContent = 'Force active provider model';
  const forceDesc = document.createElement('span');
  forceDesc.className = 'rc-toggle-desc';
  forceDesc.textContent =
    'Rewrite incoming client model IDs to the active provider default model before dispatch.';
  appendAll(forceCopy, forceTitle, forceDesc);

  const forceControls = document.createElement('div');
  forceControls.className = 'connect-row-controls';
  const forceSwitchLabel = document.createElement('label');
  forceSwitchLabel.className = 'connect-switch-label';
  const forceStateText = document.createElement('span');
  forceStateText.textContent = proxy.forceProviderModel ? 'Active' : 'Off';
  const forceSwitch = makeSwitchControl(
    'connectMcProxyForceModelSwitch',
    Boolean(proxy.forceProviderModel),
    { ariaLabel: 'Force active provider model' }
  );
  forceSwitch.input.disabled = busyAction === 'mcProxyForceModel';
  forceSwitch.input.addEventListener('change', async () => {
    if (busyAction === 'mcProxyForceModel') return;
    busyAction = 'mcProxyForceModel';
    forceSwitch.input.disabled = true;
    try {
      const next = await museCodeApi.updateProxyConfig({
        forceProviderModel: Boolean(forceSwitch.input.checked)
      });
      const seq = nextSliceSeq('connectMuseCodeStatus');
      commitSliceIfCurrent('connectMuseCodeStatus', seq, next);
      showToast(
        forceSwitch.input.checked
          ? 'Proxy will force the active provider default model.'
          : 'Proxy will preserve client-requested model IDs.',
        'ok'
      );
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyAction = null;
      forceSwitch.input.disabled = false;
      if (getState().overlayCount === 0) {
        patchConnectLive(getState());
      }
    }
  });
  appendAll(forceSwitchLabel, forceStateText, forceSwitch.wrap);
  forceControls.appendChild(forceSwitchLabel);
  appendAll(forceRow, forceCopy, forceControls);

  appendAll(proxyRows, portRow, proxyPortErrRow, authRow, forceRow);
  proxyCard.appendChild(proxyRows);

  paneEl.appendChild(proxyCard);

  // --- Card 2: Symmetrical 4x2 Quick Presets Strip (8 presets)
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
    if (preset?.baseUrl) {
      btn.title = `${preset.label} (${preset.baseUrl})`;
    }
    const subParts = parsePresetSubtitle(preset);
    const hint = document.createElement('span');
    hint.className = 'connect-preset-hint';
    const hostSpan = document.createElement('span');
    hostSpan.className = 'connect-preset-host mono';
    hostSpan.textContent = subParts.host;
    const sepSpan = document.createElement('span');
    sepSpan.className = 'connect-preset-sep';
    sepSpan.setAttribute('aria-hidden', 'true');
    sepSpan.textContent = '\u00b7';
    const authSpan = document.createElement('span');
    authSpan.className = 'connect-preset-auth';
    authSpan.textContent = subParts.authLabel;
    appendAll(hint, hostSpan, sepSpan, authSpan);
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
    provList.appendChild(
      makeEmptyState(
        'No custom providers saved yet. Pick a preset above to configure an OpenAI-compatible upstream.'
      )
    );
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
      presetBadge.className = 'badge';
      presetBadge.textContent = formatTitleCase(p.preset, 'Custom');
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
          ? 'Auth: No Auth'
          : p.hasApiKey
            ? `Key: ${p.maskedApiKey || '****'}`
            : 'Key: Not set';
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
          showToast(
            res?.message || (res?.ok ? 'Connected.' : 'Test failed.'),
            res?.ok ? 'ok' : 'err'
          );
          await refreshConnectState({
            api: false,
            museCode: true,
            usage: false,
            studio: false,
            requests: false
          });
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
            await refreshConnectState({
              api: false,
              museCode: true,
              usage: false,
              studio: false,
              requests: false
            });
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
  const useHourly =
    range === '24h' && summary?.hasHourlyData && Array.isArray(summary?.hourlySeries);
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
      <g class="connect-chart-bar-group" aria-label="${escapeHtml(tip)}">
        <title>${escapeHtml(tip)}</title>
        ${byokDrawH > 0 ? `<rect x="${x.toFixed(1)}" y="${byokY.toFixed(1)}" width="${barW.toFixed(1)}" height="${byokDrawH.toFixed(1)}" rx="2" fill="var(--accent-blue)" />` : ''}
        ${museDrawH > 0 ? `<rect x="${x.toFixed(1)}" y="${museY.toFixed(1)}" width="${barW.toFixed(1)}" height="${museDrawH.toFixed(1)}" rx="2" fill="var(--accent-bright)" />` : ''}
        ${labelEl}
      </g>
    `;
  });

  return `<svg id="connectUsageChartSvg" class="connect-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Token usage trend chart">${gridLines.join('')}${bars.join('')}</svg>`;
}

function renderAnalyticsPane(paneEl, st) {
  cleanupCliMenu();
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
      await refreshConnectState({
        api: false,
        museCode: false,
        usage: true,
        studio: false,
        requests: false
      });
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

  const resetWrap = document.createElement('span');
  resetWrap.className = 'connect-usage-reset-wrap';
  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.id = 'connectUsageResetBtn';
  resetBtn.className = 'btn btn--sm btn--danger-quiet';
  resetBtn.textContent = 'Reset';
  resetBtn.addEventListener('click', () => openUsageResetModal());
  resetWrap.appendChild(resetBtn);

  appendAll(actions, csvBtn, jsonBtn, resetWrap);
  appendAll(toolbar, segGroup, actions);
  paneEl.appendChild(toolbar);

  // --- KPI Cards (4-up)
  const museTotalTurns = Number(summary.museTotalTurns || 0);
  const museQuotaDelta = Number(summary.museTotalQuotaDeltaPercent || 0);
  const byokTotalReqs = Number(summary.byokTotalRequests || 0);
  const exactPct =
    byokTotalReqs > 0
      ? Math.round((summary.byokExactRequests / byokTotalReqs) * 100)
      : 0;
  const kpiGrid = document.createElement('div');
  kpiGrid.className = 'connect-kpi-grid';
  const kpis = [
    {
      label: 'Muse Turns',
      value: formatNumber(museTotalTurns),
      sub: museTotalTurns > 0 || museQuotaDelta > 0
        ? `Quota delta: +${formatNumber(museQuotaDelta)}%`
        : '-'
    },
    {
      label: 'Muse Est. Tokens',
      value: formatCompactTokens(summary.museEstimatedTotalTokens),
      sub: `In ${formatCompactTokens(summary.museEstimatedInputTokens)} / Out ${formatCompactTokens(summary.museEstimatedOutputTokens)}`
    },
    {
      label: 'BYOK Requests',
      value: formatNumber(byokTotalReqs),
      sub: byokTotalReqs > 0 ? `${exactPct}% exact provider usage` : '-'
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
    chartWrap.appendChild(makeEmptyState('No token usage recorded for this range yet.'));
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
  museCard.innerHTML =
    '<div class="connect-card-head"><h3 class="connect-card-title">Muse Accounts</h3></div>';
  const museWrap = document.createElement('div');
  museWrap.className = 'connect-table-wrap';
  if (!Array.isArray(summary.museRows) || summary.museRows.length === 0) {
    museWrap.appendChild(makeEmptyState('No Muse account usage in this range.'));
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
  byokCard.innerHTML =
    '<div class="connect-card-head"><h3 class="connect-card-title">BYOK Providers &amp; Models</h3></div>';
  const byokWrap = document.createElement('div');
  byokWrap.className = 'connect-table-wrap';
  if (!Array.isArray(summary.byokRows) || summary.byokRows.length === 0) {
    byokWrap.appendChild(makeEmptyState('No BYOK proxy usage in this range.'));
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
          ? { label: 'Exact', cls: 'badge badge--ok' }
          : row.exactRequests > 0
            ? { label: 'Mixed', cls: 'badge badge--warn' }
            : { label: 'Estimated', cls: 'badge' };
      const displayLabel = `${row.providerName || ''} ${row.model || ''}`.trim();
      const cellTitle =
        displayLabel.length > 36
          ? ` title="${escapeHtml(`${row.providerName} (${row.model})`)}"`
          : '';
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="connect-cell-stacked"${cellTitle}>
          <span class="connect-cell-primary">${escapeHtml(row.providerName)}</span>
          <span class="connect-cell-sub mono">${escapeHtml(row.model)}</span>
        </td>
        <td class="mono tabular-nums">${formatNumber(row.requests)}</td>
        <td class="mono tabular-nums">${formatNumber(row.totalTokens)}</td>
        <td><span class="${acc.cls}">${acc.label}</span></td>
      `;
      tb.appendChild(tr);
    }
    byokWrap.appendChild(tbl);
  }
  byokCard.appendChild(byokWrap);

  appendAll(tablesGrid, museCard, byokCard);
  paneEl.appendChild(tablesGrid);

  // --- Storage & Diagnostics Card (Blueprint 12.3 diskFree telemetry + horizontal .status-dot sidecars strip)
  const diagCard = document.createElement('section');
  diagCard.id = 'connectDiagnosticsCard';
  diagCard.className = 'connect-card';
  const diskFree = st.studioSnapshot?.diskFreeBytes ?? null;
  const diskState = st.studioSnapshot?.diskState || 'ok';
  const diskBadgeMeta = formatDiskBadge(diskState);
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
  const wpDot = wpInfo
    ? wpInfo.available
      ? 'status-dot--ok'
      : 'status-dot--warn'
    : 'status-dot--idle';

  const xrVal = xrInfo ? (xrInfo.available ? xrInfo.source || 'ready' : 'missing') : 'unknown';
  const xrDot = xrInfo
    ? xrInfo.available
      ? 'status-dot--ok'
      : 'status-dot--warn'
    : 'status-dot--idle';

  const cfVal =
    tunnelState && tunnelState !== 'off'
      ? tunnelState
      : cfInfo
        ? cfInfo.available
          ? cfInfo.source || 'ready'
          : 'on-demand'
        : 'on-demand (off)';
  const cfDot =
    tunnelState === 'online'
      ? 'status-dot--ok'
      : tunnelState === 'error'
        ? 'status-dot--err'
        : tunnelState && tunnelState !== 'off'
          ? 'status-dot--warn'
          : cfInfo?.available
            ? 'status-dot--ok'
            : 'status-dot--idle';

  const wpMissing = Boolean(wpInfo && !wpInfo.available);
  const xrMissing = Boolean(xrInfo && !xrInfo.available);
  diagCard.innerHTML = `
    <div class="connect-card-head">
      <div class="connect-card-title-wrap">
        <h3 class="connect-card-title">Storage &amp; System Diagnostics</h3>
        <span class="badge ${diskBadgeMeta.cls}" id="connectDiskStateBadge">${escapeHtml(diskBadgeMeta.text)}</span>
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
    <div class="connect-sidecars-strip" id="connectSidecarsStrip">
      <span class="${wpMissing ? 'badge badge--warn rc-sidecar-pill' : 'connect-sidecar-item'}">
        <span class="status-dot ${wpDot}" aria-hidden="true"></span>
        <span class="connect-sidecar-name">wireproxy</span>
        <span class="connect-sidecar-val" id="connectDiagWireproxy">${escapeHtml(wpVal)}</span>
      </span>
      <span class="${xrMissing ? 'badge badge--warn rc-sidecar-pill' : 'connect-sidecar-item'}">
        <span class="status-dot ${xrDot}" aria-hidden="true"></span>
        <span class="connect-sidecar-name">xray</span>
        <span class="connect-sidecar-val" id="connectDiagXray">${escapeHtml(xrVal)}</span>
      </span>
      <span class="connect-sidecar-item">
        <span class="status-dot ${cfDot}" aria-hidden="true"></span>
        <span class="connect-sidecar-name">cloudflared</span>
        <span class="connect-sidecar-val" id="connectDiagCloudflared">${escapeHtml(cfVal)}</span>
      </span>
    </div>
  `;
  paneEl.appendChild(diagCard);
}

// ------------------------------------------------------------------ Mobile Relay Tab

function svgToBase64DataUrl(svgText) {
  const raw = String(svgText || '');
  if (typeof TextEncoder === 'function' && typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(raw);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]);
    }
    return `data:image/svg+xml;base64,${btoa(bin)}`;
  }
  if (typeof Buffer !== 'undefined') {
    return `data:image/svg+xml;base64,${Buffer.from(raw, 'utf8').toString('base64')}`;
  }
  return `data:image/svg+xml;base64,${btoa(raw)}`;
}

function formatRelayTimestamp(ts) {
  if (!ts) {
    return 'Never';
  }
  try {
    return new Date(Number(ts)).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return String(ts);
  }
}

function validateMobileRelayPort(rawValue) {
  const raw = String(rawValue ?? '').trim();
  if (!/^\d+$/.test(raw)) {
    return {
      valid: false,
      port: null,
      error: 'LAN port must be a whole number between 1024 and 65535.'
    };
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) {
    return {
      valid: false,
      port: null,
      error: 'LAN port must be a whole number between 1024 and 65535.'
    };
  }
  return { valid: true, port: n, error: '' };
}

function isLoopbackRelayTarget(url, bindHost) {
  const host = String(bindHost || '').trim().toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]') {
    return true;
  }
  try {
    const parsed = new URL(String(url || ''));
    const h = parsed.hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

function openMobilePairModal({ relayStatus, onPaired }) {
  let pairResult = null;
  const lanReady = Boolean(relayStatus?.lanRunning);
  const workerReady = Boolean(relayStatus?.workerConfigured && relayStatus?.enabled);
  const defaultMode = lanReady ? 'lan' : workerReady ? 'worker' : 'lan';

  openFormModal({
    title: 'Pair Mobile Device',
    size: 'md',
    submitLabel: 'Generate QR',
    submittingLabel: 'Generating…',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      ctx.onClose?.(() => {
        pairResult = null;
        const qrImg = body.querySelector('#mobileRelayQrImg');
        if (qrImg) {
          qrImg.removeAttribute?.('src');
        }
      });
      body.innerHTML = `
        <div class="notice-banner" id="mobilePairLoopbackWarning" role="alert" hidden>
          Loopback only (this machine): 127.0.0.1 cannot be reached by phones on Wi-Fi. Pick a LAN or Tailscale interface in LAN Listener to pair from a phone.
        </div>
        <div class="mobile-relay-pair-form" id="mobilePairFormStep">
          <div class="field-hint">
            Generates an E2EE AES-256-GCM pairing QR code. Keys stay in your local vault and the URL fragment.
          </div>
          <div class="field-row">
            <div class="field-group">
              <label class="field-label" for="mobilePairLabelInput">Device Label</label>
              <input class="field-input" id="mobilePairLabelInput" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. Pixel 9" />
            </div>
            <div class="field-group">
              <label class="field-label" for="mobilePairModeSelect">Connection Mode</label>
              <select class="field-select rj-select" id="mobilePairModeSelect">
                <option value="lan"${lanReady ? '' : ' disabled'}>LAN / Tailscale${lanReady ? '' : ' (start relay first)'}</option>
                <option value="worker"${workerReady ? '' : ' disabled'}>Self-Hosted Worker${workerReady ? '' : ' (configure URL first)'}</option>
              </select>
            </div>
          </div>
        </div>
        <div class="mobile-relay-qr-stage" id="mobilePairQrStage" hidden>
          <div class="mobile-relay-qr-frame">
            <img class="mobile-relay-qr-img" id="mobileRelayQrImg" alt="Mobile companion pairing QR code" width="220" height="220" />
          </div>
          <div class="mobile-relay-qr-meta" id="mobilePairQrMeta"></div>
          <div class="mobile-relay-qr-actions">
            <button type="button" class="btn btn--accent-soft btn--sm" id="mobileRelayCopyLinkBtn">${ICONS.copy} Copy Link</button>
          </div>
          <div class="field-hint" id="mobilePairQrHint">
            Scan this code on your phone or open the copied link. Keep the link private; the fragment contains your E2EE key and is never sent to any server.
          </div>
        </div>
      `;
      const modeSel = body.querySelector('#mobilePairModeSelect');
      const loopbackWarn = body.querySelector('#mobilePairLoopbackWarning');
      const syncLoopbackWarning = () => {
        if (!loopbackWarn) {
          return;
        }
        const selectedMode = modeSel?.value === 'worker' ? 'worker' : 'lan';
        const isLoopback = isLoopbackRelayTarget(relayStatus?.lanUrl, relayStatus?.bindHost);
        loopbackWarn.hidden = !(selectedMode === 'lan' && isLoopback);
      };
      if (modeSel) {
        modeSel.value = defaultMode;
        modeSel.addEventListener('change', syncLoopbackWarning);
      }
      syncLoopbackWarning();
      CustomSelect.initAll(body, { overlay: true, onOpenChange: overlayHook });
      const copyBtn = body.querySelector('#mobileRelayCopyLinkBtn');
      copyBtn.addEventListener('click', async () => {
        if (!pairResult?.url || ctx.isClosed()) {
          return;
        }
        await copyText(pairResult.url, 'Pairing link copied to clipboard.');
      });
    },
    onSubmit: async (body, _close, ctx) => {
      const label = body.querySelector('#mobilePairLabelInput').value.trim() || 'Mobile Device';
      const mode = body.querySelector('#mobilePairModeSelect').value === 'worker' ? 'worker' : 'lan';
      if (mode === 'lan' && !lanReady) {
        throw new Error('Start the Mobile Companion Relay before creating a LAN pairing.');
      }
      if (mode === 'worker' && !workerReady) {
        throw new Error('Enable the relay and configure a self-hosted HTTPS Worker URL first.');
      }
      const res = await mobileRelayApi.pair({ label, mode });
      if (!res || !res.svg || !res.url) {
        throw new Error('Desktop backend did not return a pairing QR code.');
      }
      pairResult = res;
      const formStep = body.querySelector('#mobilePairFormStep');
      const qrStage = body.querySelector('#mobilePairQrStage');
      const qrImg = body.querySelector('#mobileRelayQrImg');
      const qrMeta = body.querySelector('#mobilePairQrMeta');
      const loopbackWarn = body.querySelector('#mobilePairLoopbackWarning');
      const qrHint = body.querySelector('#mobilePairQrHint');
      const isLoopback =
        res.mode !== 'worker' && isLoopbackRelayTarget(res.url, relayStatus?.bindHost);
      if (formStep) {
        formStep.hidden = true;
      }
      if (qrStage) {
        qrStage.hidden = false;
      }
      if (qrImg) {
        qrImg.setAttribute('src', svgToBase64DataUrl(res.svg));
      }
      if (qrMeta) {
        const modeText = res.mode === 'worker' ? 'Self-Hosted Worker' : 'LAN / Tailscale';
        qrMeta.textContent = `${res.label || label} - ${modeText}`;
      }
      if (loopbackWarn) {
        loopbackWarn.hidden = !isLoopback;
      }
      if (qrHint) {
        qrHint.textContent = isLoopback
          ? 'Open the copied link on this machine for local testing. Keep the link private; the fragment contains your E2EE key.'
          : 'Scan this code on your phone or open the copied link. Keep the link private; the fragment contains your E2EE key and is never sent to any server.';
      }
      ctx.setSubmitVisible(false);
      ctx.cancelBtn.textContent = 'Done';
      if (typeof onPaired === 'function') {
        await onPaired(res);
      }
      return false;
    }
  });
}

function renderRelayPane(paneEl) {
  cleanupRelayPane();
  paneEl.innerHTML = '';

  let isDisposed = false;
  let mobileRelayState = defaultMobileRelayStatus();
  let mobileRelayInterfaces = [];
  let mobileRelayPairings = [];
  let mobileRelayLoading = true;
  const WORKER_OPEN_STORAGE_KEY = 'rjmm:connectWorkerOpen';
  let workerDraftDirty = false;
  let workerTempExpanded = false;
  let workerOpenPref = loadUiPref(WORKER_OPEN_STORAGE_KEY, null, (raw) =>
    raw === '1' || raw === '0' ? raw : null
  );
  let relayOpQueue = Promise.resolve();

  const enqueueRelayOp = (fn) => {
    const next = relayOpQueue.then(fn, fn);
    relayOpQueue = next.catch(() => undefined);
    return next;
  };

  // --- Main Mobile Relay Card
  const card = document.createElement('section');
  card.className = 'connect-card';
  card.id = 'mobileRelayCard';

  const head = document.createElement('div');
  head.className = 'connect-card-head';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'connect-card-title-wrap';
  const title = document.createElement('h3');
  title.className = 'connect-card-title';
  title.textContent = 'Mobile Companion Relay';
  const statusBadge = document.createElement('span');
  statusBadge.className = 'badge';
  statusBadge.id = 'mobileRelayStatusBadge';
  statusBadge.textContent = 'Loading…';
  appendAll(titleWrap, title, statusBadge);

  const headActions = document.createElement('div');
  headActions.className = 'connect-card-actions';
  const pairBtn = document.createElement('button');
  pairBtn.type = 'button';
  pairBtn.className = 'btn btn--accent-soft btn--sm';
  pairBtn.id = 'mobileRelayPairBtn';
  pairBtn.disabled = true;
  pairBtn.innerHTML = `${ICONS.link} Pair Device`;

  const enableLabel = document.createElement('label');
  enableLabel.className = 'connect-switch-label';
  const enableText = document.createElement('span');
  enableText.id = 'mobileRelayEnableText';
  enableText.textContent = 'Off';
  const enableSwitch = makeSwitchControl('mobileRelayEnabled', false, {
    ariaLabel: 'Enable Mobile Companion Relay',
    disabled: true
  });
  const enableChk = enableSwitch.input;
  appendAll(enableLabel, enableText, enableSwitch.wrap);
  appendAll(headActions, pairBtn, enableLabel);
  appendAll(head, titleWrap, headActions);
  card.appendChild(head);

  const statusDesc = document.createElement('p');
  statusDesc.className = 'field-hint';
  statusDesc.id = 'mobileRelayStatusDesc';
  statusDesc.textContent = 'Loading Mobile Companion status\u2026';
  card.appendChild(statusDesc);

  const rows = document.createElement('div');
  rows.className = 'connect-rows';

  // --- Combined LAN Listener row (280px Bind Interface + 112px/32px numeric LAN Port, no stepper)
  const listenerRow = document.createElement('div');
  listenerRow.className = 'rc-settings-row';
  const listenerCopy = document.createElement('div');
  listenerCopy.className = 'rc-toggle-copy';
  const listenerTitle = document.createElement('label');
  listenerTitle.className = 'rc-toggle-title';
  listenerTitle.setAttribute('for', 'mobileRelayInterfaceSelect');
  listenerTitle.textContent = 'LAN Listener';
  const listenerDesc = document.createElement('span');
  listenerDesc.className = 'rc-toggle-desc';
  listenerDesc.textContent = 'Serves /m/ and E2EE /rpc on a single interface.';
  appendAll(listenerCopy, listenerTitle, listenerDesc);

  const listenerControls = document.createElement('div');
  listenerControls.className = 'mobile-relay-listener-controls';

  const ifaceWrap = document.createElement('div');
  ifaceWrap.className = 'mobile-relay-control-280';
  const ifaceSel = createSelect(
    'mobileRelayInterfaceSelect',
    [{ value: '127.0.0.1', label: '127.0.0.1 (Loopback - Local only)' }],
    '127.0.0.1',
    'Bind interface'
  );
  ifaceSel.disabled = true;
  ifaceWrap.appendChild(ifaceSel);

  const portInput = makePortInput('mobileRelayPortInput', 18422, true);
  portInput.setAttribute('aria-label', 'LAN port');
  portInput.setAttribute('aria-describedby', 'mobileRelayPortError');

  const portApplyBtn = document.createElement('button');
  portApplyBtn.type = 'button';
  portApplyBtn.id = 'mobileRelayPortApplyBtn';
  portApplyBtn.className = 'btn btn--sm';
  portApplyBtn.disabled = true;
  portApplyBtn.textContent = 'Apply';

  appendAll(listenerControls, ifaceWrap, portInput, portApplyBtn);
  appendAll(listenerRow, listenerCopy, listenerControls);

  const portErrRow = document.createElement('div');
  portErrRow.className = 'rc-settings-row rc-settings-row-stack';
  portErrRow.id = 'mobileRelayPortErrorRow';
  portErrRow.hidden = true;
  const portErrEl = document.createElement('div');
  portErrEl.className = 'field-error';
  portErrEl.id = 'mobileRelayPortError';
  portErrEl.setAttribute('role', 'alert');
  portErrEl.hidden = true;
  portErrRow.appendChild(portErrEl);

  // --- Collapsible Worker URL row (collapsed when off / unconfigured)
  const workerRow = document.createElement('div');
  workerRow.className = 'rc-settings-row rc-settings-row-stack';

  const workerHead = document.createElement('div');
  workerHead.className = 'mobile-relay-worker-toggle-row';
  const workerToggleBtn = document.createElement('button');
  workerToggleBtn.type = 'button';
  workerToggleBtn.className = 'mobile-relay-worker-toggle';
  workerToggleBtn.id = 'mobileRelayWorkerToggleBtn';
  workerToggleBtn.disabled = true;
  workerToggleBtn.setAttribute('aria-expanded', 'false');
  workerToggleBtn.setAttribute('aria-controls', 'mobileRelayWorkerPanel');
  const workerChevron = document.createElement('span');
  workerChevron.className = 'mobile-relay-worker-chevron';
  workerChevron.innerHTML = ICONS.chevronDown;
  const workerToggleText = document.createElement('span');
  workerToggleText.textContent = 'Self-Hosted Worker (Off-LAN)';
  appendAll(workerToggleBtn, workerChevron, workerToggleText);

  const workerMetaBadge = document.createElement('span');
  workerMetaBadge.className = 'badge';
  workerMetaBadge.id = 'mobileRelayWorkerStateBadge';
  workerMetaBadge.textContent = 'Optional';
  appendAll(workerHead, workerToggleBtn, workerMetaBadge);

  const workerPanel = document.createElement('div');
  workerPanel.className = 'mobile-relay-worker-panel';
  workerPanel.id = 'mobileRelayWorkerPanel';
  workerPanel.hidden = true;

  const workerDesc = document.createElement('span');
  workerDesc.className = 'rc-toggle-desc';
  workerDesc.textContent = 'Optional Cloudflare Worker URL for off-LAN access.';

  const workerInputRow = document.createElement('div');
  workerInputRow.className = 'mobile-relay-worker-row';
  const workerInput = document.createElement('input');
  workerInput.className = 'field-input';
  workerInput.id = 'mobileRelayWorkerUrlInput';
  workerInput.type = 'text';
  workerInput.autocomplete = 'off';
  workerInput.spellcheck = false;
  workerInput.placeholder = 'https://your-relay.workers.dev';
  workerInput.disabled = true;
  workerInput.setAttribute('aria-label', 'Self-Hosted Worker URL');
  workerInput.setAttribute('aria-describedby', 'mobileRelayWorkerHint');

  const workerActions = document.createElement('div');
  workerActions.className = 'mobile-relay-worker-actions';

  const testBtn = document.createElement('button');
  testBtn.type = 'button';
  testBtn.className = 'btn btn--sm';
  testBtn.id = 'mobileRelayTestWorkerBtn';
  testBtn.disabled = true;
  testBtn.textContent = 'Test';

  const saveWorkerBtn = document.createElement('button');
  saveWorkerBtn.type = 'button';
  saveWorkerBtn.className = 'btn btn--sm';
  saveWorkerBtn.id = 'mobileRelaySaveWorkerBtn';
  saveWorkerBtn.disabled = true;
  saveWorkerBtn.textContent = 'Apply';

  appendAll(workerActions, testBtn, saveWorkerBtn);
  appendAll(workerInputRow, workerInput, workerActions);

  const WORKER_SECRET_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,256}$/;

  const workerHint = document.createElement('div');
  workerHint.className = 'field-hint';
  workerHint.id = 'mobileRelayWorkerHint';
  workerHint.hidden = true;

  const secretHead = document.createElement('div');
  secretHead.className = 'mobile-relay-secret-head';
  const secretLabel = document.createElement('label');
  secretLabel.className = 'rc-toggle-desc';
  secretLabel.setAttribute('for', 'mobileRelayWorkerSecretInput');
  secretLabel.textContent = 'Relay Secret (optional RELAY_SECRET for Worker /ws)';
  const secretStatusBadge = document.createElement('span');
  secretStatusBadge.className = 'badge';
  secretStatusBadge.id = 'mobileRelayWorkerSecretBadge';
  secretStatusBadge.textContent = 'Not set';
  appendAll(secretHead, secretLabel, secretStatusBadge);

  const secretRow = document.createElement('div');
  secretRow.className = 'mobile-relay-worker-row';
  const secretInput = document.createElement('input');
  secretInput.className = 'field-input';
  secretInput.id = 'mobileRelayWorkerSecretInput';
  secretInput.type = 'password';
  secretInput.autocomplete = 'new-password';
  secretInput.spellcheck = false;
  secretInput.maxLength = 256;
  secretInput.setAttribute('maxlength', '256');
  secretInput.placeholder = 'Optional RELAY_SECRET token';
  secretInput.disabled = true;
  secretInput.setAttribute('aria-label', 'Relay Secret');
  secretInput.setAttribute('aria-describedby', 'mobileRelayWorkerSecretHint');

  const secretActions = document.createElement('div');
  secretActions.className = 'mobile-relay-worker-actions';

  const applySecretBtn = document.createElement('button');
  applySecretBtn.type = 'button';
  applySecretBtn.className = 'btn btn--sm';
  applySecretBtn.id = 'mobileRelayApplySecretBtn';
  applySecretBtn.disabled = true;
  applySecretBtn.textContent = 'Apply';

  const clearSecretBtn = document.createElement('button');
  clearSecretBtn.type = 'button';
  clearSecretBtn.className = 'btn btn--sm btn--danger-quiet';
  clearSecretBtn.id = 'mobileRelayClearSecretBtn';
  clearSecretBtn.disabled = true;
  clearSecretBtn.textContent = 'Clear';

  appendAll(secretActions, applySecretBtn, clearSecretBtn);
  appendAll(secretRow, secretInput, secretActions);

  const secretHint = document.createElement('div');
  secretHint.className = 'field-hint';
  secretHint.id = 'mobileRelayWorkerSecretHint';
  secretHint.hidden = true;

  appendAll(workerPanel, workerDesc, workerInputRow, workerHint, secretHead, secretRow, secretHint);
  appendAll(workerRow, workerHead, workerPanel);

  appendAll(rows, listenerRow, portErrRow, workerRow);
  card.appendChild(rows);
  paneEl.appendChild(card);

  // --- Paired Devices Card
  const pairCard = document.createElement('section');
  pairCard.className = 'connect-card';
  const pairHead = document.createElement('div');
  pairHead.className = 'connect-card-head mobile-relay-pairings-head';
  const pairTitle = document.createElement('h3');
  pairTitle.className = 'connect-card-title';
  pairTitle.textContent = 'Paired Devices';
  const pairingsMeta = document.createElement('span');
  pairingsMeta.className = 'rc-toggle-desc';
  pairingsMeta.id = 'mobileRelayPairingsMeta';
  pairingsMeta.textContent = 'Loading…';
  appendAll(pairHead, pairTitle, pairingsMeta);

  const pairingsList = document.createElement('div');
  pairingsList.className = 'profile-list';
  pairingsList.id = 'mobileRelayPairingsList';
  const loadingMsg = document.createElement('div');
  loadingMsg.className = 'field-hint';
  loadingMsg.textContent = 'Loading paired devices\u2026';
  pairingsList.appendChild(loadingMsg);

  appendAll(pairCard, pairHead, pairingsList);
  paneEl.appendChild(pairCard);

  CustomSelect.initAll(card, { overlay: true, onOpenChange: overlayHook });

  const setPortError = (message) => {
    if (message) {
      portInput.setAttribute('aria-invalid', 'true');
      portErrEl.textContent = message;
      portErrEl.hidden = false;
      portErrRow.hidden = false;
    } else {
      portInput.removeAttribute('aria-invalid');
      portErrEl.textContent = '';
      portErrEl.hidden = true;
      portErrRow.hidden = true;
    }
  };

  const setWorkerHint = (kind, message) => {
    if (!message) {
      workerHint.hidden = true;
      workerHint.textContent = '';
      workerHint.className = 'field-hint';
      workerHint.removeAttribute('role');
      return;
    }
    workerHint.hidden = false;
    workerHint.textContent = message;
    if (kind === 'error') {
      workerHint.className = 'field-error';
      workerHint.setAttribute('role', 'alert');
      workerInput.setAttribute('aria-invalid', 'true');
    } else if (kind === 'ok') {
      workerHint.className = 'field-hint mobile-relay-worker-ok';
      workerHint.removeAttribute('role');
      workerInput.removeAttribute('aria-invalid');
    } else {
      workerHint.className = 'field-hint';
      workerHint.removeAttribute('role');
      workerInput.removeAttribute('aria-invalid');
    }
  };

  const setSecretHint = (kind, message) => {
    if (!message) {
      secretHint.hidden = true;
      secretHint.textContent = '';
      secretHint.className = 'field-hint';
      secretHint.removeAttribute('role');
      secretInput.removeAttribute('aria-invalid');
      return;
    }
    secretHint.hidden = false;
    secretHint.textContent = message;
    if (kind === 'error') {
      secretHint.className = 'field-error';
      secretHint.setAttribute('role', 'alert');
      secretInput.setAttribute('aria-invalid', 'true');
    } else if (kind === 'ok') {
      secretHint.className = 'field-hint mobile-relay-worker-ok';
      secretHint.removeAttribute('role');
      secretInput.removeAttribute('aria-invalid');
    } else {
      secretHint.className = 'field-hint';
      secretHint.removeAttribute('role');
      secretInput.removeAttribute('aria-invalid');
    }
  };

  const syncWorkerCollapse = () => {
    const hasConfigured =
      Boolean(mobileRelayState.workerConfigured) ||
      Boolean(mobileRelayState.workerSecretConfigured);
    const shouldExpand =
      workerTempExpanded ||
      Boolean(mobileRelayState.workerError) ||
      workerDraftDirty ||
      (workerOpenPref === '1'
        ? true
        : workerOpenPref === '0'
          ? false
          : hasConfigured);
    workerPanel.hidden = !shouldExpand;
    workerToggleBtn.setAttribute('aria-expanded', shouldExpand ? 'true' : 'false');
    if (mobileRelayState.workerError) {
      workerMetaBadge.className = 'badge badge--err';
      workerMetaBadge.textContent = 'Error';
    } else if (mobileRelayState.workerConnected) {
      workerMetaBadge.className = 'badge badge--ok';
      workerMetaBadge.textContent = 'Connected';
    } else if (mobileRelayState.workerConfigured) {
      workerMetaBadge.className = 'badge badge--ok';
      workerMetaBadge.textContent = 'Configured';
    } else {
      workerMetaBadge.className = 'badge';
      workerMetaBadge.textContent = 'Optional';
    }
    const hasSecret = Boolean(mobileRelayState.workerSecretConfigured);
    secretStatusBadge.className = hasSecret ? 'badge badge--ok' : 'badge';
    secretStatusBadge.textContent = hasSecret ? 'Configured' : 'Not set';
    secretInput.placeholder = hasSecret
      ? 'Stored in OS Vault (enter to replace)'
      : 'Optional RELAY_SECRET token';
  };

  const syncControlDisabledState = () => {
    const locked = mobileRelayLoading;
    enableChk.disabled = locked || Boolean(enableChk._saving);
    enableSwitch.wrap.classList.toggle('disabled', enableChk.disabled);
    ifaceSel.disabled = locked;
    CustomSelect.refresh(ifaceSel);
    portInput.disabled = locked;
    portApplyBtn.disabled = locked;
    workerToggleBtn.disabled = locked;
    workerInput.disabled = locked;
    testBtn.disabled = locked || Boolean(testBtn._busy);
    saveWorkerBtn.disabled = locked;
    secretInput.disabled = locked;
    applySecretBtn.disabled = locked;
    clearSecretBtn.disabled = locked || !Boolean(mobileRelayState.workerSecretConfigured);

    const canPair =
      !locked &&
      Boolean(
        mobileRelayState.enabled &&
          (mobileRelayState.lanRunning ||
            mobileRelayState.workerConfigured ||
            mobileRelayState.workerConnected)
      );
    pairBtn.disabled = !canPair;
    if (locked) {
      pairBtn.setAttribute('title', 'Loading Mobile Relay status\u2026');
    } else if (!canPair) {
      pairBtn.setAttribute('title', 'Enable Mobile Companion Relay to pair a device.');
    } else {
      pairBtn.removeAttribute('title');
    }
  };

  const renderMobileRelayInterfaces = (ifaces, selectedAddr) => {
    const list =
      Array.isArray(ifaces) && ifaces.length > 0
        ? ifaces
        : [
            {
              address: '127.0.0.1',
              name: 'Loopback',
              kind: 'loopback',
              label: '127.0.0.1 (Loopback - Local only)'
            }
          ];
    const hasSelected = list.some((i) => i.address === selectedAddr);
    const finalList =
      selectedAddr && !hasSelected
        ? [{ address: selectedAddr, name: 'Saved', kind: 'lan', label: selectedAddr }, ...list]
        : list;
    ifaceSel.innerHTML = '';
    for (const item of finalList) {
      const opt = document.createElement('option');
      opt.value = item.address;
      opt.textContent = item.label || `${item.address} (${item.name || item.kind || 'LAN'})`;
      ifaceSel.appendChild(opt);
    }
    ifaceSel.value = selectedAddr || finalList[0].address;
    CustomSelect.refresh(ifaceSel);
  };

  const renderMobileRelayPairings = (pairings) => {
    if (mobileRelayLoading) {
      pairingsMeta.textContent = 'Loading…';
      return;
    }
    const rowsList = Array.isArray(pairings) ? pairings : [];
    const activeCount = rowsList.filter((p) => !p.revokedAt).length;
    pairingsMeta.textContent = `${activeCount} active`;
    pairingsList.innerHTML = '';
    if (rowsList.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'field-hint';
      empty.textContent = 'No paired devices yet.';
      pairingsList.appendChild(empty);
      return;
    }
    for (const p of rowsList) {
      const isRevoked = Boolean(p.revokedAt);
      const row = document.createElement('div');
      row.className = isRevoked ? 'profile-row mobile-relay-pairing-revoked' : 'profile-row';
      row.setAttribute('data-pairing-id', p.id);

      const info = document.createElement('div');
      info.className = 'profile-row-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'profile-row-name';
      nameEl.textContent = p.label || p.id;
      const metaEl = document.createElement('div');
      metaEl.className = 'profile-row-meta';
      const seenLabel = isRevoked
        ? `Revoked ${formatRelayTimestamp(p.revokedAt)}`
        : p.lastSeenAt
          ? `Last seen ${formatRelayTimestamp(p.lastSeenAt)}`
          : 'Never used';
      metaEl.textContent = `Created ${formatRelayTimestamp(p.createdAt)} - ${seenLabel}`;
      appendAll(info, nameEl, metaEl);

      const actions = document.createElement('div');
      actions.className = 'profile-row-actions';
      const modeBadge = document.createElement('span');
      modeBadge.className = isRevoked ? 'badge' : p.mode === 'worker' ? 'badge badge--ok' : 'badge';
      modeBadge.textContent = isRevoked ? 'Revoked' : p.mode === 'worker' ? 'Worker' : 'LAN';
      actions.appendChild(modeBadge);

      if (!isRevoked) {
        const revBtn = document.createElement('button');
        revBtn.type = 'button';
        revBtn.className = 'btn btn--danger-quiet btn--sm';
        revBtn.setAttribute('data-revoke-pairing', p.id);
        revBtn.textContent = 'Revoke';
        revBtn.addEventListener('click', () => {
          const isWorkerPairing = p.mode === 'worker';
          const deviceName = p.label || p.id;
          openConfirmModal({
            title: 'Revoke Paired Device',
            body: isWorkerPairing
              ? `Revoke "${deviceName}"? This disconnects the device immediately. The Worker room ID and host token rotate only when revoking the last active Worker device.`
              : `Revoke "${deviceName}"? This device will lose access immediately and must be re-paired to reconnect.`,
            confirmLabel: 'Revoke',
            danger: true,
            onOpenChange: overlayHook,
            onConfirm: async () => {
              const res = await enqueueRelayOp(() =>
                mobileRelayApi.revoke({ pairingId: p.id })
              );
              showToast(
                res?.roomRotated
                  ? `Revoked "${deviceName}". Last active Worker device removed; Worker room rotated.`
                  : `Revoked pairing "${deviceName}".`,
                'warn'
              );
              await refreshMobileRelay();
            }
          });
        });
        actions.appendChild(revBtn);
      }

      appendAll(row, info, actions);
      pairingsList.appendChild(row);
    }
  };

  const applyMobileRelayStatus = (nextStatus, { syncInputs = true } = {}) => {
    mobileRelayState = { ...defaultMobileRelayStatus(), ...(nextStatus || {}) };
    if (!enableChk._saving) {
      enableChk.checked = Boolean(mobileRelayState.enabled);
    }
    enableText.textContent = mobileRelayState.enabled ? 'Active' : 'Off';

    if (mobileRelayState.lanError || mobileRelayState.workerError) {
      statusBadge.className = 'badge badge--err';
      statusBadge.textContent = 'Error';
    } else if (mobileRelayState.lanRunning && mobileRelayState.workerConnected) {
      statusBadge.className = 'badge badge--ok';
      statusBadge.textContent = `LAN + Worker (${mobileRelayState.workerPeers || 0})`;
    } else if (mobileRelayState.lanRunning) {
      statusBadge.className = 'badge badge--ok';
      statusBadge.textContent = 'LAN Listening';
    } else if (mobileRelayState.workerConnected) {
      statusBadge.className = 'badge badge--ok';
      statusBadge.textContent = `Worker (${mobileRelayState.workerPeers || 0})`;
    } else if (mobileRelayState.enabled) {
      statusBadge.className = 'badge badge--warn';
      statusBadge.textContent = 'Starting…';
    } else {
      statusBadge.className = 'badge';
      statusBadge.textContent = 'Stopped';
    }

    if (mobileRelayState.lanError) {
      statusDesc.textContent = `LAN error: ${mobileRelayState.lanError}`;
    } else if (mobileRelayState.workerError) {
      statusDesc.textContent = `Worker error: ${mobileRelayState.workerError}`;
    } else if (mobileRelayState.lanRunning) {
      const extra = mobileRelayState.workerConfigured
        ? mobileRelayState.workerConnected
          ? ' | Worker connected'
          : ' | Worker connecting…'
        : '';
      statusDesc.textContent = `Listening on ${mobileRelayState.lanUrl || `${mobileRelayState.bindHost}:${mobileRelayState.port}`}${extra}`;
    } else if (mobileRelayState.enabled) {
      statusDesc.textContent = 'Starting relay\u2026';
    } else {
      statusDesc.textContent = 'Relay stopped. Enable to accept paired devices.';
    }

    if (syncInputs) {
      renderMobileRelayInterfaces(mobileRelayInterfaces, mobileRelayState.bindHost);
      if (document.activeElement !== portInput) {
        portInput.value = String(mobileRelayState.port || 18422);
        setPortError('');
      }
      if (document.activeElement !== workerInput && !workerDraftDirty) {
        workerInput.value = String(mobileRelayState.workerBaseUrl || '');
      }
    }

    syncWorkerCollapse();
    syncControlDisabledState();
  };

  const refreshMobileRelay = async () => {
    try {
      const [stRelay, ifaces, pairings] = await Promise.all([
        mobileRelayApi.status(),
        mobileRelayApi.interfaces(),
        mobileRelayApi.listPairings()
      ]);
      if (isDisposed) return;
      mobileRelayLoading = false;
      mobileRelayInterfaces = Array.isArray(ifaces) ? ifaces : [];
      mobileRelayPairings = Array.isArray(pairings) ? pairings : [];
      applyMobileRelayStatus(stRelay, { syncInputs: true });
      renderMobileRelayPairings(mobileRelayPairings);
    } catch {
      if (isDisposed) return;
      mobileRelayLoading = false;
      applyMobileRelayStatus(mobileRelayState, { syncInputs: true });
      renderMobileRelayPairings(mobileRelayPairings);
    }
  };

  const saveMobileRelayConfig = (
    patch,
    successMessage,
    { isWorker = false, isWorkerSecret = false } = {}
  ) =>
    enqueueRelayOp(async () => {
      try {
        const updated = await mobileRelayApi.configure(patch);
        if (isDisposed) return;
        if (isWorker) {
          workerDraftDirty = false;
          workerInput.removeAttribute('aria-invalid');
          if (patch.workerBaseUrl) {
            setWorkerHint('ok', successMessage || 'Worker URL saved.');
          } else {
            setWorkerHint('', '');
          }
        }
        if (isWorkerSecret) {
          secretInput.value = '';
          if (patch.workerSecret) {
            setSecretHint('ok', successMessage || 'Relay secret saved.');
          } else {
            setSecretHint('', '');
          }
        }
        applyMobileRelayStatus(updated, { syncInputs: true });
        if (successMessage) {
          showToast(successMessage, 'ok');
        }
      } catch (err) {
        if (isDisposed) return;
        const msg = formatIpcError(err, 'Failed to update Mobile Companion settings.');
        if (isWorker) {
          workerDraftDirty = true;
          workerTempExpanded = true;
          setWorkerHint('error', msg);
          syncWorkerCollapse();
        }
        if (isWorkerSecret) {
          workerTempExpanded = true;
          setSecretHint('error', msg);
          syncWorkerCollapse();
        }
        showToast(msg, 'err');
      }
    });

  const submitPort = () => {
    const check = validateMobileRelayPort(portInput.value);
    if (!check.valid) {
      setPortError(check.error);
      return;
    }
    setPortError('');
    portInput.value = String(check.port);
    void saveMobileRelayConfig(
      { port: check.port },
      `Mobile Companion port set to ${check.port}.`
    );
  };

  enableChk.addEventListener('change', () => {
    const wantEnabled = Boolean(enableChk.checked);
    if (wantEnabled) {
      if (workerDraftDirty) {
        enableChk.checked = false;
        workerTempExpanded = true;
        setWorkerHint('error', 'Apply or clear Worker URL before enabling.');
        syncWorkerCollapse();
        showToast('Apply or clear Worker URL before enabling.', 'warn');
        return;
      }
      const check = validateMobileRelayPort(portInput.value);
      if (!check.valid) {
        enableChk.checked = false;
        setPortError(check.error);
        return;
      }
      setPortError('');
    }
    enableChk._saving = true;
    syncControlDisabledState();
    void enqueueRelayOp(async () => {
      try {
        let updated;
        if (wantEnabled) {
          if (workerDraftDirty) {
            enableChk.checked = false;
            workerTempExpanded = true;
            setWorkerHint('error', 'Apply or clear Worker URL before enabling.');
            syncWorkerCollapse();
            showToast('Apply or clear Worker URL before enabling.', 'warn');
            return;
          }
          const check = validateMobileRelayPort(portInput.value);
          if (!check.valid) {
            enableChk.checked = false;
            setPortError(check.error);
            return;
          }
          const bindHost = ifaceSel.value || mobileRelayState.bindHost || '127.0.0.1';
          await mobileRelayApi.configure({ bindHost, port: check.port, enabled: true });
          updated = await mobileRelayApi.start();
          if (updated?.lanError) {
            showToast(`Mobile Companion error: ${updated.lanError}`, 'err');
          } else {
            showToast('Mobile Companion relay started.', 'ok');
          }
        } else {
          updated = await mobileRelayApi.stop();
          showToast('Mobile Companion relay stopped.', 'warn');
        }
        if (!isDisposed) {
          applyMobileRelayStatus(updated, { syncInputs: true });
        }
      } catch (err) {
        if (!isDisposed) {
          enableChk.checked = !wantEnabled;
          showToast(formatIpcError(err, 'Failed to toggle Mobile Companion relay.'), 'err');
        }
      } finally {
        enableChk._saving = false;
        if (!isDisposed) {
          syncControlDisabledState();
        }
      }
    });
  });

  ifaceSel.addEventListener('change', () => {
    void saveMobileRelayConfig({ bindHost: ifaceSel.value }, 'Bind interface updated.');
  });

  portInput.addEventListener('input', () => {
    if (portInput.getAttribute('aria-invalid') === 'true') {
      const check = validateMobileRelayPort(portInput.value);
      if (check.valid) {
        setPortError('');
      }
    }
  });

  portInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault?.();
      submitPort();
    }
  });

  portApplyBtn.addEventListener('click', () => {
    submitPort();
  });

  workerToggleBtn.addEventListener('click', () => {
    const currentlyHidden = workerPanel.hidden;
    workerTempExpanded = false;
    workerOpenPref = currentlyHidden ? '1' : '0';
    saveUiPref(WORKER_OPEN_STORAGE_KEY, workerOpenPref);
    workerPanel.hidden = !currentlyHidden;
    workerToggleBtn.setAttribute('aria-expanded', currentlyHidden ? 'true' : 'false');
  });

  workerInput.addEventListener('input', () => {
    const draft = String(workerInput.value || '').trim();
    workerDraftDirty = draft !== String(mobileRelayState.workerBaseUrl || '').trim();
    workerInput.removeAttribute('aria-invalid');
    if (!workerHint.hidden) {
      setWorkerHint('', '');
    }
  });

  saveWorkerBtn.addEventListener('click', () => {
    const url = String(workerInput.value || '').trim();
    if (url) {
      let validationError = '';
      if (/\s/.test(url)) {
        validationError = 'Worker URL must not contain whitespace.';
      } else {
        try {
          const parsed = new URL(url);
          if (parsed.protocol !== 'https:') {
            validationError = 'Worker URL must use HTTPS.';
          } else if (parsed.username || parsed.password || parsed.hash) {
            validationError = 'Worker URL must not include credentials or fragments.';
          }
        } catch {
          validationError = 'Enter a valid HTTPS Worker URL.';
        }
      }
      if (validationError) {
        workerDraftDirty = true;
        workerTempExpanded = true;
        setWorkerHint('error', validationError);
        syncWorkerCollapse();
        return;
      }
    }
    void saveMobileRelayConfig(
      { workerBaseUrl: url },
      url ? 'Worker URL saved.' : 'Worker URL cleared (LAN-only).',
      { isWorker: true }
    );
  });

  const submitWorkerSecret = () => {
    const rawSecret = String(secretInput.value || '').trim();
    if (!rawSecret) {
      setSecretHint('error', 'Enter a relay secret to apply, or click Clear to remove it.');
      return;
    }
    if (!WORKER_SECRET_TOKEN_RE.test(rawSecret)) {
      setSecretHint(
        'error',
        'Relay secret must be 1-256 valid WebSocket token characters (no spaces or commas).'
      );
      return;
    }
    setSecretHint('', '');
    void saveMobileRelayConfig(
      { workerSecret: rawSecret },
      'Relay secret saved in OS Vault.',
      { isWorkerSecret: true }
    );
  };

  secretInput.addEventListener('input', () => {
    if (!secretHint.hidden) {
      setSecretHint('', '');
    }
  });

  secretInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault?.();
      submitWorkerSecret();
    }
  });

  applySecretBtn.addEventListener('click', () => {
    submitWorkerSecret();
  });

  clearSecretBtn.addEventListener('click', () => {
    if (clearSecretBtn.disabled) return;
    setSecretHint('', '');
    void saveMobileRelayConfig(
      { workerSecret: '' },
      'Relay secret cleared from OS Vault.',
      { isWorkerSecret: true }
    );
  });

  testBtn.addEventListener('click', async () => {
    const url = String(workerInput.value || '').trim();
    if (!url) {
      setWorkerHint('error', 'Enter an HTTPS Worker URL before testing.');
      showToast('Enter an HTTPS Worker URL before testing.', 'warn');
      return;
    }
    testBtn._busy = true;
    syncControlDisabledState();
    setWorkerHint('', 'Testing worker /health endpoint\u2026');
    try {
      const res = await mobileRelayApi.testWorker({ url });
      if (isDisposed) return;
      if (res?.ok) {
        const msg = `Worker healthy (${res.latencyMs ?? 0} ms) - ${res.normalizedUrl || url}`;
        setWorkerHint('ok', msg);
        showToast(msg, 'ok');
      } else {
        const msg = res?.detail || 'Worker health check failed.';
        setWorkerHint('error', msg);
        showToast(msg, 'err');
      }
    } catch (err) {
      if (isDisposed) return;
      const msg = formatIpcError(err, 'Worker health check failed.');
      setWorkerHint('error', msg);
      showToast(msg, 'err');
    } finally {
      testBtn._busy = false;
      if (!isDisposed) {
        syncControlDisabledState();
      }
    }
  });

  pairBtn.addEventListener('click', () => {
    if (pairBtn.disabled) return;
    openMobilePairModal({
      relayStatus: mobileRelayState,
      onPaired: async () => {
        await refreshMobileRelay();
      }
    });
  });

  const unsubMobileRelay = mobileRelayApi.onChanged((payload) => {
    if (isDisposed) return;
    if (payload && typeof payload === 'object' && 'enabled' in payload) {
      mobileRelayLoading = false;
      applyMobileRelayStatus(payload, { syncInputs: false });
      void mobileRelayApi
        .listPairings()
        .then((list) => {
          if (!isDisposed) {
            mobileRelayPairings = Array.isArray(list) ? list : [];
            renderMobileRelayPairings(mobileRelayPairings);
          }
        })
        .catch(() => undefined);
    } else {
      void refreshMobileRelay();
    }
  });

  activeRelayController = {
    host: paneEl,
    dispose: () => {
      isDisposed = true;
      if (typeof unsubMobileRelay === 'function') {
        unsubMobileRelay();
      }
      CustomSelect.destroyAll(paneEl);
    }
  };

  void refreshMobileRelay();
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
    btn.setAttribute('tabindex', isActive ? '0' : '-1');
  }
  pane.setAttribute('aria-labelledby', `connectTab_${tab}`);
  if (tab === 'relay') {
    if (!force && activeRelayController && activeRelayController.host === pane) {
      return true;
    }
    pendingConnectRepaint = false;
    unbindFocusOutGuard();
    lastConnectTab = tab;
    lastPaneFingerprint = 'relay';
    renderRelayPane(pane);
    return true;
  }
  cleanupRelayPane();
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
  const connectHeading = document.createElement('h1');
  connectHeading.className = 'sr-only';
  connectHeading.textContent = 'Connect';
  shell.appendChild(connectHeading);

  const topbar = document.createElement('div');
  topbar.className = 'connect-topbar';
  const tabsWrap = document.createElement('div');
  tabsWrap.className = 'rc-settings-tabs';
  tabsWrap.setAttribute('role', 'tablist');
  tabsWrap.setAttribute('aria-label', 'Connect sections');

  let tabAnimTimer = null;
  let tabAnimEndHandler = null;

  const clearTabAnim = (paneEl) => {
    if (tabAnimTimer !== null) {
      clearTimeout(tabAnimTimer);
      tabAnimTimer = null;
    }
    if (paneEl && tabAnimEndHandler && typeof paneEl.removeEventListener === 'function') {
      paneEl.removeEventListener('animationend', tabAnimEndHandler);
    }
    tabAnimEndHandler = null;
    paneEl?.classList?.remove('is-tab-entering');
  };

  const prefersReducedMotion = () =>
    Boolean(
      typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)')?.matches
    );

  const triggerTabEnterAnim = (paneEl) => {
    if (!paneEl) return;
    clearTabAnim(paneEl);
    if (prefersReducedMotion()) return;
    paneEl.classList.add('is-tab-entering');
    const onEnd = () => clearTabAnim(paneEl);
    tabAnimEndHandler = onEnd;
    paneEl.addEventListener?.('animationend', onEnd);
    tabAnimTimer = setTimeout(onEnd, 200);
  };

  const body = document.createElement('div');
  body.className = 'connect-body';
  const pane = document.createElement('div');
  pane.id = 'connectPaneHost';
  pane.className = 'connect-pane';
  pane.setAttribute('role', 'tabpanel');
  pane.setAttribute('aria-labelledby', `connectTab_${activeTab}`);
  body.appendChild(pane);

  const connectTabButtons = [];
  for (const tab of CONNECT_TABS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = `connectTab_${tab.id}`;
    btn.className = `rc-settings-tab-btn${tab.id === activeTab ? ' active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('data-connect-tab', tab.id);
    btn.setAttribute('aria-controls', 'connectPaneHost');
    btn.setAttribute('aria-selected', tab.id === activeTab ? 'true' : 'false');
    btn.setAttribute('tabindex', tab.id === activeTab ? '0' : '-1');
    btn.innerHTML = `${ICONS[tab.icon] || ''}<span>${tab.label}</span>`;
    btn.addEventListener('keydown', (event) => {
      const idx = connectTabButtons.indexOf(btn);
      if (idx === -1) return;
      let nextIdx = -1;
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % connectTabButtons.length;
      else if (event.key === 'ArrowLeft')
        nextIdx = (idx - 1 + connectTabButtons.length) % connectTabButtons.length;
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = connectTabButtons.length - 1;
      if (nextIdx !== -1) {
        event.preventDefault?.();
        connectTabButtons[nextIdx]?.focus?.();
        connectTabButtons[nextIdx]?.click?.();
      }
    });
    btn.addEventListener('click', () => {
      if (getState().connectTab === tab.id) return;
      cleanupCliMenu();
      CustomSelect.closeAll();
      pendingConnectRepaint = false;
      unbindFocusOutGuard();
      setState({ connectTab: tab.id });
      patchConnectLive(getState());
      triggerTabEnterAnim(pane);
      if (tab.id !== 'relay') {
        void refreshConnectState({
          api: tab.id === 'api',
          museCode: tab.id === 'proxy',
          usage: tab.id === 'analytics',
          studio: tab.id === 'analytics',
          requests: tab.id === 'api'
        }).then(() => {
          if (getState().route === 'connect' && getState().overlayCount === 0) {
            patchConnectLive(getState());
          }
        });
      }
    });
    connectTabButtons.push(btn);
    tabsWrap.appendChild(btn);
  }
  topbar.appendChild(tabsWrap);

  appendAll(shell, topbar, body);
  container.appendChild(shell);

  patchConnectLive(getState());

  let disposed = false;
  void refreshConnectState({
    api: true,
    museCode: true,
    usage: true,
    studio: true,
    requests: activeTab === 'api'
  }).then(() => {
    if (!disposed && getState().route === 'connect' && getState().overlayCount === 0) {
      patchConnectLive(getState());
    }
  });

  return () => {
    disposed = true;
    clearTabAnim(pane);
    resetConnectRenderCache();
    const pag = container.querySelector('#connectApiReqPagination');
    if (pag) destroyPaginationBar(pag);
    CustomSelect.destroyAll(container);
  };
}
