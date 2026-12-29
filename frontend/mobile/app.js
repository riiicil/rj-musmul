/**
 * Musmul Mobile Companion PWA (zero-build vanilla ES module).
 *
 * - Consumes pairing URL fragment (#t=...&k=... or #relay=...&room=...&k=...),
 *   persists to localStorage, and scrubs the fragment with history.replaceState.
 * - Listens for hashchange to handle same-origin /m/#... navigation.
 * - Mounts shell & composer ONCE and patches only status/list/thread DOM regions
 *   in place so 3s polling never drops keyboard focus or resets scroll position.
 * - Registers sw.js ONLY when window.isSecureContext is true.
 * - Strictly English-only, zero native emoji (inline Lucide SVGs only).
 */

import {
  clearConnection,
  consumeUrlPairing,
  loadSavedConnection,
  MobileRelayClient,
  parsePairingFragment,
  saveConnection
} from './transport.js';

const LAN_POLL_INTERVAL_MS = 3000;
const NEAR_BOTTOM_PX = 72;
const ACTIVE_TAB_STORAGE_KEY = 'rjmm:mobileActiveTab';
const VALID_MOBILE_TABS = new Set(['status', 'accounts', 'chats']);

const ICONS = {
  activity: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/></svg>`,
  users: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  message: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
  reload: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>`,
  unlink: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/><line x1="8" x2="8" y1="2" y2="5"/><line x1="2" x2="5" y1="8" y2="8"/><line x1="16" x2="16" y1="19" y2="22"/><line x1="19" x2="22" y1="16" y2="16"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
  arrowLeft: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>`,
  send: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>`
};

const ROUTE_PHASE_LABELS = {
  off: 'Off',
  blocked: 'Blocked',
  connecting: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  degraded: 'Degraded',
  error: 'Error'
};

const ROUTE_MODE_LABELS = {
  global_vpn: 'Global VPN',
  account_proxy: 'Account Proxy',
  direct: 'Direct',
  blocked: 'Blocked',
  none: 'Unassigned'
};

export const CHAT_MODE_LABELS = {
  parallel: 'Parallel',
  commander: 'Commander',
  review: 'Review Pipeline',
  a2a_relay: 'A2A Relay'
};

export function loadSavedActiveTab(storage) {
  try {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store || typeof store.getItem !== 'function') {
      return 'status';
    }
    const raw = String(store.getItem(ACTIVE_TAB_STORAGE_KEY) || '').trim();
    return VALID_MOBILE_TABS.has(raw) ? raw : 'status';
  } catch {
    return 'status';
  }
}

export function saveActiveTab(tab, storage) {
  if (!VALID_MOBILE_TABS.has(tab)) {
    return;
  }
  try {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store || typeof store.setItem !== 'function') {
      return;
    }
    store.setItem(ACTIVE_TAB_STORAGE_KEY, tab);
  } catch {
    // Ignore storage quota or access restrictions.
  }
}

export function formatRoutePhaseLabel(route) {
  if (!route) {
    return '-';
  }
  const rawPhase = String(route.phase ?? '').trim().toLowerCase();
  const rawLabel = String(route.label ?? '').trim().toLowerCase();
  if (rawPhase === 'off' && rawLabel === 'blocked') {
    return 'Idle (Blocked)';
  }
  return formatEnumLabel(route.phase, ROUTE_PHASE_LABELS);
}

export function formatEnumLabel(value, labelMap) {
  const raw = String(value ?? '').trim();
  if (!raw) {
    return '-';
  }
  const key = raw.toLowerCase();
  if (labelMap && Object.prototype.hasOwnProperty.call(labelMap, key)) {
    return labelMap[key];
  }
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

export function isAuthFailureError(message) {
  if (!message) {
    return false;
  }
  return /\b401\b|revoked|unauthorized|re-pair|invalid pairing/i.test(String(message));
}

export function resolvePendingMessageText(msg, chatRunning = false) {
  if (!msg || msg.content || msg.errorMessage || msg.role === 'user') {
    return '';
  }
  const status = String(msg.status || '').toLowerCase();
  if (status === 'queued' || status === 'pending') {
    return 'Queued...';
  }
  if (status === 'running' || status === 'streaming' || status === 'thinking' || chatRunning) {
    return 'Thinking...';
  }
  return '';
}

const appState = {
  config: null,
  client: null,
  tab: 'status',
  statusData: null,
  accounts: [],
  chats: [],
  activeChatId: null,
  activeChatDetail: null,
  draftText: '',
  sending: false,
  loading: false,
  lastPingMs: null,
  pairError: '',
  transportStatus: {
    mode: null,
    connected: false,
    hostOnline: false,
    latencyMs: null,
    cryptoBackend: null,
    error: null
  },
  pollTimer: null,
  forceScrollBottom: false,
  refreshSeq: 0
};

const dom = {
  root: null,
  mountedMode: null,
  headerActions: null,
  connPill: null,
  banner: null,
  bannerText: null,
  bannerRepairBtn: null,
  pairInput: null,
  pairErrEl: null,
  main: null,
  statusSection: null,
  statusKvList: null,
  accountsSection: null,
  accountsTitle: null,
  accountsList: null,
  chatsListSection: null,
  chatsTitle: null,
  chatsList: null,
  threadSection: null,
  threadTitle: null,
  threadRunningBadge: null,
  threadEl: null,
  renderedChatId: null,
  renderedMessageCount: 0,
  composer: null,
  composerInput: null,
  composerSendBtn: null,
  navBtns: {}
};

let hashListenerBound = false;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = String(text);
  }
  return node;
}

function registerServiceWorkerIfSecure() {
  if (
    typeof window !== 'undefined' &&
    window.isSecureContext === true &&
    typeof navigator !== 'undefined' &&
    navigator.serviceWorker &&
    typeof navigator.serviceWorker.register === 'function'
  ) {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  }
}

function formatTime(ts) {
  if (!ts) {
    return '-';
  }
  try {
    const d = new Date(Number(ts));
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '-';
  }
}

function stopPolling() {
  if (appState.pollTimer) {
    clearInterval(appState.pollTimer);
    appState.pollTimer = null;
  }
}

function startPollingIfNeeded() {
  stopPolling();
  if (!appState.config || !appState.client) {
    return;
  }
  if (appState.config.mode === 'lan') {
    appState.pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void refreshActiveView({ silent: true });
    }, LAN_POLL_INTERVAL_MS);
  } else if (appState.config.mode === 'worker') {
    appState.pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (appState.transportStatus.hostOnline && appState.tab === 'chats' && appState.activeChatId) {
        void refreshActiveView({ silent: true });
      }
    }, LAN_POLL_INTERVAL_MS);
  }
}

function createHeader(showActions) {
  const header = el('header', 'm-header');
  const brand = el('div', 'm-brand');
  const icon = document.createElement('img');
  icon.src = './icon.png';
  icon.alt = '';
  icon.setAttribute('width', '24');
  icon.setAttribute('height', '24');
  icon.className = 'm-brand-icon';
  brand.appendChild(icon);
  brand.appendChild(el('h1', 'm-brand-title', 'Musmul'));
  header.appendChild(brand);

  if (showActions) {
    const actions = el('div', 'm-header-actions');
    const pill = el('span', 'm-conn-pill');
    pill.id = 'mConnPill';
    actions.appendChild(pill);

    const refreshBtn = el('button', 'm-btn m-btn--icon');
    refreshBtn.type = 'button';
    refreshBtn.id = 'mRefreshBtn';
    refreshBtn.title = 'Refresh';
    refreshBtn.setAttribute('aria-label', 'Refresh');
    refreshBtn.innerHTML = ICONS.reload;
    refreshBtn.addEventListener('click', () => void refreshActiveView({ silent: false }));
    actions.appendChild(refreshBtn);

    const discBtn = el('button', 'm-btn m-btn--icon m-btn--danger m-btn--disconnect');
    discBtn.type = 'button';
    discBtn.id = 'mDisconnectBtn';
    discBtn.title = 'Disconnect & forget pairing';
    discBtn.setAttribute('aria-label', 'Disconnect & forget pairing');
    discBtn.innerHTML = ICONS.unlink;
    discBtn.addEventListener('click', disconnectCompanion);
    actions.appendChild(discBtn);
    header.appendChild(actions);

    dom.headerActions = actions;
    dom.connPill = pill;
  } else {
    dom.headerActions = null;
    dom.connPill = null;
  }

  return header;
}

function createErrorBanner() {
  const banner = el('div', 'm-banner');
  banner.id = 'mErrorBanner';
  banner.setAttribute('role', 'alert');
  banner.setAttribute('aria-live', 'assertive');
  banner.hidden = true;

  const text = el('span', 'm-banner-text');
  text.id = 'mErrorBannerText';
  banner.appendChild(text);

  const repairBtn = el('button', 'm-banner-btn', 'Re-pair');
  repairBtn.type = 'button';
  repairBtn.id = 'mRepairBtn';
  repairBtn.hidden = true;
  repairBtn.addEventListener('click', disconnectCompanion);
  banner.appendChild(repairBtn);

  dom.banner = banner;
  dom.bannerText = text;
  dom.bannerRepairBtn = repairBtn;
  return banner;
}

function mountPairingShell(root) {
  root.innerHTML = '';
  root.appendChild(createHeader(false));
  root.appendChild(createErrorBanner());

  const main = el('main', 'm-main');
  const wrap = el('div', 'm-pair-wrap');
  const card = el('section', 'm-card');

  const head = el('div', 'm-card-head');
  const title = el('h2', 'm-card-title');
  title.innerHTML = `${ICONS.lock} Pair with Musmul`;
  head.appendChild(title);
  card.appendChild(head);

  card.appendChild(
    el(
      'p',
      'm-muted',
      'Scan the QR code from Desktop Connect -> Mobile Relay, or paste a pairing link below. Your AES-256-GCM key stays strictly on this device.'
    )
  );

  const label = el('label', 'm-field-label', 'Pairing Link');
  label.setAttribute('for', 'mPairInput');
  card.appendChild(label);

  const textarea = el('textarea', 'm-textarea');
  textarea.id = 'mPairInput';
  textarea.placeholder = 'Paste LAN (#t=...&k=...) or Worker (#relay=...&room=...&k=...) link';
  textarea.setAttribute('autocomplete', 'off');
  textarea.setAttribute('spellcheck', 'false');
  card.appendChild(textarea);

  const errEl = el('div', 'm-msg-err');
  errEl.id = 'mPairError';
  errEl.setAttribute('role', 'alert');
  errEl.hidden = true;
  card.appendChild(errEl);

  const actions = el('div', 'm-actions-row');
  const connectBtn = el('button', 'm-btn m-btn--primary', 'Connect');
  connectBtn.type = 'button';
  connectBtn.id = 'mPairConnectBtn';
  connectBtn.addEventListener('click', () => {
    const parsed = parsePairingFragment(textarea.value, window.location.origin);
    if (!parsed) {
      appState.pairError = 'Invalid pairing link or missing 32-byte E2EE key.';
      patchView();
      return;
    }
    appState.pairError = '';
    saveConnection(parsed);
    void connectWithConfig(parsed);
  });
  actions.appendChild(connectBtn);
  card.appendChild(actions);

  wrap.appendChild(card);
  main.appendChild(wrap);
  root.appendChild(main);

  dom.root = root;
  dom.mountedMode = 'pairing';
  dom.main = main;
  dom.pairInput = textarea;
  dom.pairErrEl = errEl;
  dom.composer = null;
  dom.composerInput = null;
  dom.composerSendBtn = null;
  dom.renderedChatId = null;
  dom.renderedMessageCount = 0;
}

function mountAppShell(root) {
  root.innerHTML = '';
  root.appendChild(createHeader(true));
  root.appendChild(createErrorBanner());

  const main = el('main', 'm-main');
  main.id = 'mMain';

  // Status section (header Refresh button covers ping + refresh; no duplicate Ping button)
  const statusSection = el('section', 'm-section');
  statusSection.id = 'mStatusSection';
  const statusCard = el('div', 'm-card');
  const statusHead = el('div', 'm-card-head');
  const statusTitle = el('h2', 'm-card-title');
  statusTitle.innerHTML = `${ICONS.activity} Desktop Status`;
  statusHead.appendChild(statusTitle);
  statusCard.appendChild(statusHead);
  const statusKvList = el('div', 'm-kv-list');
  statusKvList.id = 'mStatusKvList';
  statusCard.appendChild(statusKvList);
  statusSection.appendChild(statusCard);
  main.appendChild(statusSection);

  // Accounts section
  const accountsSection = el('section', 'm-section');
  accountsSection.id = 'mAccountsSection';
  const accCard = el('div', 'm-card');
  const accHead = el('div', 'm-card-head');
  const accTitle = el('h2', 'm-card-title');
  const accTitleText = el('span', '', 'Accounts (0)');
  accTitle.innerHTML = `${ICONS.users} `;
  accTitle.appendChild(accTitleText);
  accHead.appendChild(accTitle);
  accCard.appendChild(accHead);
  const accountsList = el('div', 'm-list');
  accountsList.id = 'mAccountsList';
  accCard.appendChild(accountsList);
  accountsSection.appendChild(accCard);
  main.appendChild(accountsSection);

  // Group Chat list section
  const chatsListSection = el('section', 'm-section');
  chatsListSection.id = 'mChatsListSection';
  const chatsCard = el('div', 'm-card');
  const chatsHead = el('div', 'm-card-head');
  const chatsTitle = el('h2', 'm-card-title');
  const chatsTitleText = el('span', '', 'Group Chats (0)');
  chatsTitle.innerHTML = `${ICONS.message} `;
  chatsTitle.appendChild(chatsTitleText);
  chatsHead.appendChild(chatsTitle);
  chatsCard.appendChild(chatsHead);
  const chatsList = el('div', 'm-list');
  chatsList.id = 'mChatsList';
  chatsCard.appendChild(chatsList);
  chatsListSection.appendChild(chatsCard);
  main.appendChild(chatsListSection);

  // Active Group Chat thread section
  const threadSection = el('section', 'm-section m-section--thread');
  threadSection.id = 'mThreadSection';
  const topCard = el('div', 'm-card');
  const topHead = el('div', 'm-card-head');
  const backBtn = el('button', 'm-btn');
  backBtn.type = 'button';
  backBtn.id = 'mThreadBackBtn';
  backBtn.innerHTML = `${ICONS.arrowLeft} Back`;
  backBtn.addEventListener('click', () => {
    appState.activeChatId = null;
    appState.activeChatDetail = null;
    appState.forceScrollBottom = false;
    appState.refreshSeq += 1;
    patchView();
    void refreshActiveView({ silent: false });
  });
  topHead.appendChild(backBtn);
  const threadTitle = el('h2', 'm-card-title m-thread-title', 'Conversation');
  threadTitle.id = 'mThreadTitle';
  topHead.appendChild(threadTitle);
  const threadRunningBadge = el('span', 'm-badge m-badge--warn', 'Running');
  threadRunningBadge.id = 'mThreadRunningBadge';
  threadRunningBadge.hidden = true;
  topHead.appendChild(threadRunningBadge);
  topCard.appendChild(topHead);
  threadSection.appendChild(topCard);

  const threadEl = el('div', 'm-thread');
  threadEl.setAttribute('role', 'log');
  threadEl.setAttribute('aria-live', 'polite');
  threadEl.setAttribute('aria-relevant', 'additions text');
  threadEl.id = 'mThreadMessages';
  threadSection.appendChild(threadEl);
  main.appendChild(threadSection);

  root.appendChild(main);

  // Persistent composer mounted once outside the scroll container
  const composer = el('div', 'm-composer');
  composer.id = 'mComposer';
  composer.hidden = true;

  const composerLabel = el('label', 'm-sr-only', 'Message');
  composerLabel.setAttribute('for', 'mComposerInput');
  composer.appendChild(composerLabel);

  const composerInput = el('textarea', 'm-composer-input');
  composerInput.id = 'mComposerInput';
  composerInput.rows = 1;
  composerInput.placeholder = 'Send a prompt to this group chat...';
  composerInput.value = appState.draftText;
  composerInput.addEventListener('input', () => {
    appState.draftText = composerInput.value;
  });
  composerInput.addEventListener('keydown', (evt) => {
    if (evt.isComposing || evt.keyCode === 229) {
      return;
    }
    if (evt.key === 'Enter' && !evt.shiftKey) {
      evt.preventDefault();
      void sendGroupChatMessage();
    }
  });

  const composerSendBtn = el('button', 'm-btn m-btn--primary');
  composerSendBtn.type = 'button';
  composerSendBtn.id = 'mComposerSendBtn';
  composerSendBtn.innerHTML = `${ICONS.send} <span>Send</span>`;
  composerSendBtn.addEventListener('click', () => void sendGroupChatMessage());

  composer.appendChild(composerInput);
  composer.appendChild(composerSendBtn);
  root.appendChild(composer);

  // Persistent bottom navigation
  const nav = el('nav', 'm-nav');
  nav.setAttribute('aria-label', 'Companion Navigation');
  const tabs = [
    { id: 'status', label: 'Status', icon: ICONS.activity },
    { id: 'accounts', label: 'Accounts', icon: ICONS.users },
    { id: 'chats', label: 'Group Chat', icon: ICONS.message }
  ];
  const navBtns = {};
  for (const t of tabs) {
    const btn = el('button', 'm-nav-btn');
    btn.type = 'button';
    btn.setAttribute('data-nav-tab', t.id);
    btn.innerHTML = `${t.icon}<span>${t.label}</span>`;
    btn.addEventListener('click', () => {
      if (appState.tab === t.id && !appState.activeChatId) {
        return;
      }
      appState.tab = t.id;
      saveActiveTab(t.id);
      if (t.id !== 'chats') {
        appState.activeChatId = null;
        appState.activeChatDetail = null;
      }
      appState.refreshSeq += 1;
      patchView();
      void refreshActiveView({ silent: false });
    });
    nav.appendChild(btn);
    navBtns[t.id] = btn;
  }
  root.appendChild(nav);

  dom.root = root;
  dom.mountedMode = 'app';
  dom.main = main;
  dom.statusSection = statusSection;
  dom.statusKvList = statusKvList;
  dom.accountsSection = accountsSection;
  dom.accountsTitle = accTitleText;
  dom.accountsList = accountsList;
  dom.chatsListSection = chatsListSection;
  dom.chatsTitle = chatsTitleText;
  dom.chatsList = chatsList;
  dom.threadSection = threadSection;
  dom.threadTitle = threadTitle;
  dom.threadRunningBadge = threadRunningBadge;
  dom.threadEl = threadEl;
  dom.renderedChatId = null;
  dom.renderedMessageCount = 0;
  dom.composer = composer;
  dom.composerInput = composerInput;
  dom.composerSendBtn = composerSendBtn;
  dom.navBtns = navBtns;
}

function ensureShellMounted() {
  const root = document.getElementById('app');
  if (!root) {
    return false;
  }
  const desiredMode = appState.config ? 'app' : 'pairing';
  if (dom.root !== root || dom.mountedMode !== desiredMode) {
    if (desiredMode === 'app') {
      mountAppShell(root);
    } else {
      mountPairingShell(root);
    }
  }
  return true;
}

function renderHeaderAndBanner() {
  const pill = dom.connPill;
  if (pill && appState.config) {
    pill.innerHTML = '';
    const dot = el(
      'span',
      appState.transportStatus.connected && appState.transportStatus.hostOnline
        ? 'm-dot m-dot--ok'
        : appState.transportStatus.connected
          ? 'm-dot m-dot--warn'
          : 'm-dot m-dot--err'
    );
    const modeLabel = appState.config.mode === 'worker' ? 'Worker' : 'LAN';
    const stateLabel =
      appState.transportStatus.connected && appState.transportStatus.hostOnline
        ? appState.transportStatus.latencyMs
          ? `${modeLabel} ${appState.transportStatus.latencyMs}ms`
          : `${modeLabel} Online`
        : appState.transportStatus.connected
          ? `${modeLabel} Host Offline`
          : `${modeLabel} Offline`;
    pill.appendChild(dot);
    pill.appendChild(el('span', '', stateLabel));
  }

  const banner = dom.banner;
  if (banner && dom.bannerText && dom.bannerRepairBtn) {
    const errText = appState.transportStatus.error || '';
    if (errText) {
      banner.hidden = false;
      dom.bannerText.textContent = errText;
      dom.bannerRepairBtn.hidden = !isAuthFailureError(errText);
    } else {
      banner.hidden = true;
      dom.bannerText.textContent = '';
      dom.bannerRepairBtn.hidden = true;
    }
  }
}

function patchStatusSection() {
  if (!dom.statusKvList) {
    return;
  }
  const s = appState.statusData;
  const route = s?.route || {};
  const rows = [
    ['Version', s?.version ? `v${s.version}` : appState.loading ? 'Loading...' : '-'],
    ['Accounts', s?.accountCount !== undefined ? String(s.accountCount) : '-'],
    [
      'Global Route',
      route.label
        ? `${route.label}${route.countryHint ? ` (${route.countryHint})` : ''}`
        : '-'
    ],
    ['Route Phase', formatRoutePhaseLabel(route)],
    ['Exit IP', route.exitIp || '-'],
    ['Mode', appState.config?.mode === 'worker' ? 'Self-Hosted Worker (WS)' : 'LAN / Tailscale (HTTP)'],
    [
      'Cipher Backend',
      appState.transportStatus.cryptoBackend === 'webcrypto'
        ? 'WebCrypto AES-256-GCM'
        : 'Pure-JS AES-256-GCM'
    ]
  ];

  const list = dom.statusKvList;
  const existingRows = list.children;
  if (existingRows.length !== rows.length) {
    list.innerHTML = '';
    for (const [k, v] of rows) {
      const row = el('div', 'm-kv-row');
      row.appendChild(el('span', 'm-kv-key', k));
      row.appendChild(el('span', 'm-kv-val m-mono', v));
      list.appendChild(row);
    }
    return;
  }

  for (let i = 0; i < rows.length; i += 1) {
    const [k, v] = rows[i];
    const row = existingRows[i];
    const cells = row.children;
    if (cells[0] && cells[0].textContent !== k) {
      cells[0].textContent = k;
    }
    if (cells[1] && cells[1].textContent !== v) {
      cells[1].textContent = v;
    }
  }
}

function createAccountRow(accId) {
  const row = el('div', 'm-row');
  row.setAttribute('data-account-id', accId);
  const info = el('div', 'm-row-main');
  info.appendChild(el('div', 'm-row-title'));
  info.appendChild(el('div', 'm-row-meta'));
  row.appendChild(info);
  row.appendChild(el('span', 'm-badge'));
  return row;
}

function updateAccountRow(row, acc) {
  const info = row.children[0];
  const titleEl = info?.children[0];
  const metaEl = info?.children[1];
  const badgeEl = row.children[1];

  const nextTitle = acc.name || acc.id || '';
  if (titleEl && titleEl.textContent !== nextTitle) {
    titleEl.textContent = nextTitle;
  }
  const nextMeta = `Route: ${formatEnumLabel(acc.routeMode || 'global_vpn', ROUTE_MODE_LABELS)}`;
  if (metaEl && metaEl.textContent !== nextMeta) {
    metaEl.textContent = nextMeta;
  }
  const nextBadgeClass = acc.sleeping
    ? 'm-badge'
    : acc.routeOpen
      ? 'm-badge m-badge--ok'
      : 'm-badge m-badge--err';
  const nextBadgeText = acc.sleeping ? 'Sleeping' : acc.routeOpen ? 'Open' : 'Blocked';
  if (badgeEl) {
    if (badgeEl.className !== nextBadgeClass) {
      badgeEl.className = nextBadgeClass;
    }
    if (badgeEl.textContent !== nextBadgeText) {
      badgeEl.textContent = nextBadgeText;
    }
  }
}

function patchAccountsSection() {
  if (!dom.accountsList || !dom.accountsTitle) {
    return;
  }
  dom.accountsTitle.textContent = `Accounts (${appState.accounts.length})`;
  const list = dom.accountsList;

  if (appState.accounts.length === 0) {
    const emptyText = appState.loading ? 'Loading accounts...' : 'No accounts reported.';
    let emptyEl = null;
    for (const child of Array.from(list.children)) {
      if (!emptyEl && child.classList.contains('m-list-empty')) {
        emptyEl = child;
      } else {
        child.remove();
      }
    }
    if (!emptyEl) {
      emptyEl = el('div', 'm-muted m-list-empty', emptyText);
      list.appendChild(emptyEl);
    } else if (emptyEl.textContent !== emptyText) {
      emptyEl.textContent = emptyText;
    }
    return;
  }

  const existingById = new Map();
  for (const child of Array.from(list.children)) {
    const key = child.getAttribute('data-account-id');
    if (key && !existingById.has(key)) {
      existingById.set(key, child);
    } else {
      child.remove();
    }
  }

  const desiredKeys = appState.accounts.map((acc, i) =>
    acc && acc.id != null ? String(acc.id) : `acc-idx-${i}`
  );
  const desiredSet = new Set(desiredKeys);
  for (const [key, node] of existingById.entries()) {
    if (!desiredSet.has(key)) {
      node.remove();
      existingById.delete(key);
    }
  }

  for (let i = 0; i < appState.accounts.length; i += 1) {
    const acc = appState.accounts[i];
    const key = desiredKeys[i];
    let row = existingById.get(key);
    if (!row) {
      row = createAccountRow(key);
      existingById.set(key, row);
    }
    updateAccountRow(row, acc);
    const currentAtIdx = list.children[i] || null;
    if (currentAtIdx !== row) {
      list.insertBefore(row, currentAtIdx);
    }
  }
}

function createChatRow(chatId) {
  const btn = el('button', 'm-row m-row--clickable');
  btn.type = 'button';
  btn.setAttribute('data-chat-id', chatId);
  const info = el('div', 'm-row-main');
  info.appendChild(el('div', 'm-row-title'));
  const meta = el('div', 'm-row-meta m-chat-meta');
  meta.appendChild(el('span', 'm-chat-meta-mode'));
  meta.appendChild(el('span', 'm-chat-meta-item'));
  meta.appendChild(el('span', 'm-chat-meta-item'));
  info.appendChild(meta);
  btn.appendChild(info);
  btn.appendChild(el('span', 'm-badge'));
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('data-chat-id');
    if (!targetId) {
      return;
    }
    appState.activeChatId = targetId;
    appState.activeChatDetail = null;
    appState.forceScrollBottom = true;
    appState.refreshSeq += 1;
    patchView();
    void refreshActiveView({ silent: false });
  });
  return btn;
}

function updateChatRow(btn, chat) {
  const info = btn.children[0];
  const titleEl = info?.children[0];
  const metaEl = info?.children[1];
  const badgeEl = btn.children[1];

  const nextTitle = chat.name || chat.id || '';
  if (titleEl && titleEl.textContent !== nextTitle) {
    titleEl.textContent = nextTitle;
  }
  const modeLabel = formatEnumLabel(chat.mode || 'parallel', CHAT_MODE_LABELS);
  const memberCount = Number(chat.memberCount ?? 0);
  const messageCount = Number(chat.messageCount ?? 0);
  const memberLabel = `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`;
  const msgLabel = `${messageCount} ${messageCount === 1 ? 'msg' : 'msgs'}`;
  if (metaEl && metaEl.children.length === 3) {
    if (metaEl.children[0].textContent !== modeLabel) {
      metaEl.children[0].textContent = modeLabel;
    }
    if (metaEl.children[1].textContent !== memberLabel) {
      metaEl.children[1].textContent = memberLabel;
    }
    if (metaEl.children[2].textContent !== msgLabel) {
      metaEl.children[2].textContent = msgLabel;
    }
  }
  const timeLabel = chat.lastMessageAt ? formatTime(chat.lastMessageAt) : '';
  const validTime = timeLabel && timeLabel !== '-' ? timeLabel : '';
  const nextBadgeClass = chat.running ? 'm-badge m-badge--warn' : 'm-badge';
  const nextBadgeText = chat.running ? 'Running' : validTime;
  if (badgeEl) {
    if (badgeEl.className !== nextBadgeClass) {
      badgeEl.className = nextBadgeClass;
    }
    if (badgeEl.textContent !== nextBadgeText) {
      badgeEl.textContent = nextBadgeText;
    }
    badgeEl.hidden = !nextBadgeText;
  }
}

function patchChatsListSection() {
  if (!dom.chatsList || !dom.chatsTitle) {
    return;
  }
  dom.chatsTitle.textContent = `Group Chats (${appState.chats.length})`;
  const list = dom.chatsList;

  if (appState.chats.length === 0) {
    const emptyText = appState.loading
      ? 'Loading group chats...'
      : 'No group chats yet. Create one in desktop Musmul.';
    let emptyEl = null;
    for (const child of Array.from(list.children)) {
      if (!emptyEl && child.classList.contains('m-list-empty')) {
        emptyEl = child;
      } else {
        child.remove();
      }
    }
    if (!emptyEl) {
      emptyEl = el('div', 'm-muted m-list-empty', emptyText);
      list.appendChild(emptyEl);
    } else if (emptyEl.textContent !== emptyText) {
      emptyEl.textContent = emptyText;
    }
    return;
  }

  const existingById = new Map();
  for (const child of Array.from(list.children)) {
    const key = child.getAttribute('data-chat-id');
    if (key && !existingById.has(key)) {
      existingById.set(key, child);
    } else {
      child.remove();
    }
  }

  const desiredKeys = appState.chats.map((chat, i) =>
    chat && chat.id != null ? String(chat.id) : `chat-idx-${i}`
  );
  const desiredSet = new Set(desiredKeys);
  for (const [key, node] of existingById.entries()) {
    if (!desiredSet.has(key)) {
      node.remove();
      existingById.delete(key);
    }
  }

  for (let i = 0; i < appState.chats.length; i += 1) {
    const chat = appState.chats[i];
    const key = desiredKeys[i];
    let btn = existingById.get(key);
    if (!btn) {
      btn = createChatRow(key);
      existingById.set(key, btn);
    }
    updateChatRow(btn, chat);
    const currentAtIdx = list.children[i] || null;
    if (currentAtIdx !== btn) {
      list.insertBefore(btn, currentAtIdx);
    }
  }
}

function updateMessageBubble(bubble, msg, chatRunning) {
  const wantClass = msg.role === 'user' ? 'm-msg m-msg--user' : 'm-msg';
  if (bubble.className !== wantClass) {
    bubble.className = wantClass;
  }

  let head = bubble.querySelector('.m-msg-head');
  if (!head) {
    head = el('div', 'm-msg-head');
    head.appendChild(el('span', 'm-msg-sender'));
    head.appendChild(el('span', 'm-mono'));
    bubble.appendChild(head);
  }
  const senderText = msg.senderAlias || msg.role || 'Assistant';
  if (head.children[0].textContent !== senderText) {
    head.children[0].textContent = senderText;
  }
  const timeText = formatTime(msg.createdAt);
  if (head.children[1].textContent !== timeText) {
    head.children[1].textContent = timeText;
  }

  let body = bubble.querySelector('.m-msg-body');
  const pendingText = resolvePendingMessageText(msg, chatRunning);
  const status = String(msg.status || '').toLowerCase();
  const displayErr =
    msg.errorMessage ||
    (!msg.content && msg.role !== 'user' && (status === 'failed' || status === 'error')
      ? 'No response received.'
      : '');

  if (msg.content) {
    if (!body) {
      body = el('div', 'm-msg-body');
      bubble.appendChild(body);
    }
    body.className = 'm-msg-body';
    if (body.textContent !== msg.content) {
      body.textContent = msg.content;
    }
  } else if (pendingText) {
    if (!body) {
      body = el('div', 'm-msg-body m-msg-pending');
      bubble.appendChild(body);
    }
    body.className = 'm-msg-body m-msg-pending';
    if (body.textContent !== pendingText) {
      body.textContent = pendingText;
    }
  } else if (body) {
    body.remove();
  }

  let errEl = bubble.querySelector('.m-msg-err');
  if (displayErr) {
    if (!errEl) {
      errEl = el('div', 'm-msg-err');
      errEl.setAttribute('role', 'alert');
      bubble.appendChild(errEl);
    }
    if (errEl.textContent !== displayErr) {
      errEl.textContent = displayErr;
    }
  } else if (errEl) {
    errEl.remove();
  }
}

function patchThreadSection() {
  if (!dom.threadEl || !dom.threadTitle || !dom.threadRunningBadge || !dom.main) {
    return;
  }
  const detail = appState.activeChatDetail;
  const chatRunning = Boolean(detail?.running);
  const titleText = detail?.name || 'Conversation';
  if (dom.threadTitle.textContent !== titleText) {
    dom.threadTitle.textContent = titleText;
  }
  dom.threadRunningBadge.hidden = !chatRunning;

  const thread = dom.threadEl;
  const messages = Array.isArray(detail?.messages) ? detail.messages : [];
  const main = dom.main;
  const chatChanged = dom.renderedChatId !== appState.activeChatId;
  const prevCount = chatChanged ? 0 : dom.renderedMessageCount;
  const clientH = Number(main.clientHeight) || 0;
  const wasNearBottom =
    clientH > 0 && main.scrollHeight - main.scrollTop - clientH <= NEAR_BOTTOM_PX;

  if (chatChanged) {
    thread.innerHTML = '';
    dom.renderedChatId = appState.activeChatId;
    dom.renderedMessageCount = 0;
  }

  if (messages.length === 0) {
    const emptyText = appState.loading ? 'Loading messages...' : 'No messages yet.';
    const existingEmpty = thread.querySelector('.m-thread-empty');
    if (existingEmpty && thread.children.length === 1) {
      if (existingEmpty.textContent !== emptyText) {
        existingEmpty.textContent = emptyText;
      }
    } else {
      thread.innerHTML = '';
      const emptyEl = el('div', 'm-muted m-thread-empty', emptyText);
      thread.appendChild(emptyEl);
    }
    dom.renderedMessageCount = 0;
    return;
  }

  const existingEmpty = thread.querySelector('.m-thread-empty');
  if (existingEmpty) {
    existingEmpty.remove();
  }

  const existingById = new Map();
  for (const child of Array.from(thread.children)) {
    const key = child.getAttribute('data-msg-id');
    if (key) {
      existingById.set(key, child);
    }
  }

  const nextIds = new Set();
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const key = msg.id ? String(msg.id) : `seq-${msg.seq ?? i}`;
    nextIds.add(key);
    let bubble = existingById.get(key);
    if (!bubble) {
      bubble = el('article', 'm-msg');
      bubble.setAttribute('data-msg-id', key);
      thread.appendChild(bubble);
    }
    updateMessageBubble(bubble, msg, chatRunning);
  }

  for (const [key, node] of existingById.entries()) {
    if (!nextIds.has(key)) {
      node.remove();
    }
  }

  dom.renderedMessageCount = messages.length;

  const shouldScroll =
    appState.forceScrollBottom || (wasNearBottom && messages.length > prevCount);
  if (shouldScroll) {
    main.scrollTop = main.scrollHeight;
  }
  appState.forceScrollBottom = false;
}

function patchComposer() {
  if (!dom.composer || !dom.composerInput || !dom.composerSendBtn) {
    return;
  }
  const showComposer = appState.tab === 'chats' && Boolean(appState.activeChatId);
  dom.composer.hidden = !showComposer;
  const chatRunning = Boolean(
    appState.activeChatDetail?.activeRunId || appState.activeChatDetail?.running
  );
  const blocked = Boolean(appState.sending || chatRunning);
  dom.composerInput.disabled = blocked;
  dom.composerSendBtn.disabled = blocked;
  const labelSpan = dom.composerSendBtn.querySelector('span');
  const nextLabel = appState.sending ? 'Sending...' : chatRunning ? 'Running...' : 'Send';
  if (labelSpan && labelSpan.textContent !== nextLabel) {
    labelSpan.textContent = nextLabel;
  }
}

function patchNav() {
  for (const [id, btn] of Object.entries(dom.navBtns)) {
    const active = appState.tab === id;
    btn.classList.toggle('is-active', active);
    if (active) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  }
}

function patchView() {
  if (!ensureShellMounted()) {
    return;
  }
  renderHeaderAndBanner();

  if (!appState.config) {
    if (dom.pairErrEl) {
      if (appState.pairError) {
        dom.pairErrEl.hidden = false;
        dom.pairErrEl.textContent = appState.pairError;
      } else {
        dom.pairErrEl.hidden = true;
        dom.pairErrEl.textContent = '';
      }
    }
    return;
  }

  const inChats = appState.tab === 'chats';
  const inThread = inChats && Boolean(appState.activeChatId);

  if (dom.statusSection) {
    dom.statusSection.hidden = appState.tab !== 'status';
  }
  if (dom.accountsSection) {
    dom.accountsSection.hidden = appState.tab !== 'accounts';
  }
  if (dom.chatsListSection) {
    dom.chatsListSection.hidden = !inChats || inThread;
  }
  if (dom.threadSection) {
    dom.threadSection.hidden = !inThread;
  }

  if (appState.tab === 'status') {
    patchStatusSection();
  } else if (appState.tab === 'accounts') {
    patchAccountsSection();
  } else if (inThread) {
    patchThreadSection();
  } else {
    patchChatsListSection();
  }

  patchComposer();
  patchNav();
}

async function connectWithConfig(cfg) {
  if (appState.client) {
    appState.client.destroy();
    appState.client = null;
  }
  appState.config = cfg;
  appState.pairError = '';
  appState.statusData = null;
  appState.accounts = [];
  appState.chats = [];
  appState.activeChatId = null;
  appState.activeChatDetail = null;
  appState.loading = false;
  appState.forceScrollBottom = false;
  appState.refreshSeq += 1;

  const client = new MobileRelayClient(cfg, {
    onStatusChange: (nextStatus) => {
      const becameOnline = !appState.transportStatus.hostOnline && nextStatus.hostOnline;
      appState.transportStatus = nextStatus;
      renderHeaderAndBanner();
      if (becameOnline) {
        void refreshActiveView({ silent: true });
      }
    }
  });
  appState.client = client;
  patchView();
  await client.connect();
  startPollingIfNeeded();
  await refreshActiveView({ silent: false });
}

function disconnectCompanion() {
  stopPolling();
  if (appState.client) {
    appState.client.destroy();
    appState.client = null;
  }
  clearConnection();
  appState.config = null;
  appState.statusData = null;
  appState.accounts = [];
  appState.chats = [];
  appState.activeChatId = null;
  appState.activeChatDetail = null;
  appState.draftText = '';
  appState.pairError = '';
  appState.loading = false;
  appState.forceScrollBottom = false;
  appState.refreshSeq += 1;
  appState.transportStatus = {
    mode: null,
    connected: false,
    hostOnline: false,
    latencyMs: null,
    cryptoBackend: null,
    error: null
  };
  patchView();
}

async function refreshActiveView({ silent = false } = {}) {
  const client = appState.client;
  if (!client) {
    return;
  }
  const seq = (appState.refreshSeq += 1);
  const reqTab = appState.tab;
  const reqChatId = appState.activeChatId;
  const isStale = () =>
    seq !== appState.refreshSeq ||
    client !== appState.client ||
    reqTab !== appState.tab ||
    reqChatId !== appState.activeChatId;

  if (!silent) {
    appState.loading = true;
    patchView();
  }
  try {
    if (reqTab === 'status') {
      const [statusData, pingData] = await Promise.all([
        client.rpc('status', {}),
        client.rpc('ping', {})
      ]);
      if (isStale()) {
        return;
      }
      appState.statusData = statusData || null;
      if (pingData && typeof pingData.ts === 'number') {
        appState.lastPingMs = appState.transportStatus.latencyMs;
      }
    } else if (reqTab === 'accounts') {
      const res = await client.rpc('accounts.list', {});
      if (isStale()) {
        return;
      }
      appState.accounts = Array.isArray(res?.accounts) ? res.accounts : [];
    } else if (reqTab === 'chats') {
      if (reqChatId) {
        const detail = await client.rpc('groupChat.messages', {
          chatId: reqChatId,
          limit: 100
        });
        if (isStale() || (detail && detail.chatId && detail.chatId !== reqChatId)) {
          return;
        }
        appState.activeChatDetail = detail || null;
      } else {
        const res = await client.rpc('groupChat.list', {});
        if (isStale()) {
          return;
        }
        appState.chats = Array.isArray(res?.chats) ? res.chats : [];
      }
    }
  } catch (err) {
    if (isStale()) {
      return;
    }
    appState.transportStatus = {
      ...appState.transportStatus,
      error: err instanceof Error ? err.message : 'Request failed.'
    };
  } finally {
    if (!isStale()) {
      appState.loading = false;
      patchView();
    }
  }
}

async function sendGroupChatMessage() {
  if (!appState.client || !appState.activeChatId || appState.sending) {
    return;
  }
  const text = (dom.composerInput ? dom.composerInput.value : appState.draftText).trim();
  if (!text) {
    return;
  }
  if (text.length > 8000) {
    appState.transportStatus = {
      ...appState.transportStatus,
      error: 'Message exceeds 8000 character limit.'
    };
    renderHeaderAndBanner();
    return;
  }
  appState.sending = true;
  patchComposer();
  try {
    await appState.client.rpc('groupChat.send', {
      chatId: appState.activeChatId,
      text
    });
    appState.draftText = '';
    if (dom.composerInput) {
      dom.composerInput.value = '';
    }
    appState.forceScrollBottom = true;
    await refreshActiveView({ silent: true });
  } catch (err) {
    appState.transportStatus = {
      ...appState.transportStatus,
      error: err instanceof Error ? err.message : 'Failed to send message.'
    };
    renderHeaderAndBanner();
  } finally {
    appState.sending = false;
    patchComposer();
  }
}

export async function handleHashChange() {
  const loc = typeof window !== 'undefined' ? window.location : null;
  if (!loc || !loc.hash || loc.hash.length < 2) {
    return null;
  }
  const rawHash = loc.hash;
  const parsed = consumeUrlPairing();
  if (parsed) {
    await connectWithConfig(parsed);
    return parsed;
  }
  if (/(?:^|[#&])(t|k|relay|room|s)=/i.test(rawHash)) {
    const msg = 'Invalid pairing link or missing 32-byte E2EE key.';
    if (appState.config) {
      appState.transportStatus = { ...appState.transportStatus, error: msg };
    } else {
      appState.pairError = msg;
    }
    patchView();
  }
  return null;
}

export async function bootMobileApp() {
  registerServiceWorkerIfSecure();
  if (!hashListenerBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    hashListenerBound = true;
    window.addEventListener('hashchange', () => {
      void handleHashChange();
    });
  }
  appState.tab = loadSavedActiveTab();
  const fromUrl = consumeUrlPairing();
  const cfg = fromUrl || loadSavedConnection();
  if (cfg) {
    await connectWithConfig(cfg);
  } else {
    patchView();
  }
}

if (typeof document !== 'undefined' && document.getElementById('app')) {
  void bootMobileApp();
}
