/**
 * RJ Musmul Mobile Companion PWA (zero-build vanilla ES module).
 *
 * - Consumes pairing URL fragment (#t=...&k=... or #relay=...&room=...&k=...),
 *   persists to localStorage, and scrubs the fragment with history.replaceState.
 * - Registers sw.js ONLY when window.isSecureContext is true.
 * - Polls every 3s in LAN mode and uses persistent WebSocket in Worker mode.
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
  pollTimer: null
};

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
  render();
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
  appState.transportStatus = {
    mode: null,
    connected: false,
    hostOnline: false,
    latencyMs: null,
    cryptoBackend: null,
    error: null
  };
  render();
}

async function refreshActiveView({ silent = false } = {}) {
  if (!appState.client) {
    return;
  }
  if (!silent) {
    appState.loading = true;
    render();
  }
  try {
    if (appState.tab === 'status') {
      const [statusData, pingData] = await Promise.all([
        appState.client.rpc('status', {}),
        appState.client.rpc('ping', {})
      ]);
      appState.statusData = statusData || null;
      if (pingData && typeof pingData.ts === 'number') {
        appState.lastPingMs = appState.transportStatus.latencyMs;
      }
    } else if (appState.tab === 'accounts') {
      const res = await appState.client.rpc('accounts.list', {});
      appState.accounts = Array.isArray(res?.accounts) ? res.accounts : [];
    } else if (appState.tab === 'chats') {
      if (appState.activeChatId) {
        const detail = await appState.client.rpc('groupChat.messages', {
          chatId: appState.activeChatId,
          limit: 100
        });
        appState.activeChatDetail = detail || null;
      } else {
        const res = await appState.client.rpc('groupChat.list', {});
        appState.chats = Array.isArray(res?.chats) ? res.chats : [];
      }
    }
  } catch (err) {
    appState.transportStatus = {
      ...appState.transportStatus,
      error: err instanceof Error ? err.message : 'Request failed.'
    };
  } finally {
    appState.loading = false;
    render();
  }
}

async function sendGroupChatMessage() {
  if (!appState.client || !appState.activeChatId || appState.sending) {
    return;
  }
  const text = appState.draftText.trim();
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
  render();
  try {
    await appState.client.rpc('groupChat.send', {
      chatId: appState.activeChatId,
      text
    });
    appState.draftText = '';
    await refreshActiveView({ silent: true });
  } catch (err) {
    appState.transportStatus = {
      ...appState.transportStatus,
      error: err instanceof Error ? err.message : 'Failed to send message.'
    };
    render();
  } finally {
    appState.sending = false;
    render();
  }
}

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

function renderHeaderAndBanner() {
  const pill = document.getElementById('mConnPill');
  const banner = document.getElementById('mErrorBanner');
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
  if (banner) {
    if (appState.transportStatus.error) {
      banner.hidden = false;
      banner.textContent = appState.transportStatus.error;
    } else {
      banner.hidden = true;
      banner.textContent = '';
    }
  }
}

function renderPairingScreen(root) {
  const main = el('main', 'm-main');
  const wrap = el('div', 'm-pair-wrap');

  const card = el('section', 'm-card');
  const head = el('div', 'm-card-head');
  const title = el('h1', 'm-card-title');
  title.innerHTML = `${ICONS.lock} Pair with RJ Musmul`;
  head.appendChild(title);
  card.appendChild(head);

  card.appendChild(
    el(
      'p',
      'm-muted',
      'Scan the QR code from Desktop Settings -> Mobile Companion, or paste a pairing link below. Your AES-256-GCM key stays strictly on this device.'
    )
  );

  const textarea = el('textarea', 'm-textarea');
  textarea.id = 'mPairInput';
  textarea.placeholder = 'Paste LAN (#t=...&k=...) or Worker (#relay=...&room=...&k=...) link';
  textarea.setAttribute('autocomplete', 'off');
  textarea.setAttribute('spellcheck', 'false');
  card.appendChild(textarea);

  if (appState.pairError) {
    card.appendChild(el('div', 'm-msg-err', appState.pairError));
  }

  const actions = el('div', 'm-actions-row');
  const connectBtn = el('button', 'm-btn m-btn--primary', 'Connect');
  connectBtn.type = 'button';
  connectBtn.id = 'mPairConnectBtn';
  connectBtn.addEventListener('click', () => {
    const parsed = parsePairingFragment(textarea.value, window.location.origin);
    if (!parsed) {
      appState.pairError = 'Invalid pairing link or missing 32-byte E2EE key.';
      render();
      return;
    }
    saveConnection(parsed);
    void connectWithConfig(parsed);
  });
  actions.appendChild(connectBtn);
  card.appendChild(actions);

  wrap.appendChild(card);
  main.appendChild(wrap);
  root.appendChild(main);
}

function renderStatusTab(main) {
  const card = el('section', 'm-card');
  const head = el('div', 'm-card-head');
  const title = el('h2', 'm-card-title');
  title.innerHTML = `${ICONS.activity} Desktop Status`;
  head.appendChild(title);

  const pingBtn = el('button', 'm-btn m-btn--accent-soft', 'Ping');
  pingBtn.type = 'button';
  pingBtn.addEventListener('click', () => void refreshActiveView({ silent: false }));
  head.appendChild(pingBtn);
  card.appendChild(head);

  const s = appState.statusData;
  const route = s?.route || {};
  const list = el('div', 'm-kv-list');
  const rows = [
    ['Version', s?.version ? `v${s.version}` : appState.loading ? 'Loading...' : '-'],
    ['Accounts', s?.accountCount !== undefined ? String(s.accountCount) : '-'],
    [
      'Global Route',
      route.label
        ? `${route.label}${route.countryHint ? ` (${route.countryHint})` : ''}`
        : '-'
    ],
    ['Route Phase', route.phase || '-'],
    ['Exit IP', route.exitIp || '-'],
    ['Mode', appState.config?.mode === 'worker' ? 'Self-Hosted Worker (WS)' : 'LAN / Tailscale (HTTP)'],
    [
      'Cipher Backend',
      appState.transportStatus.cryptoBackend === 'webcrypto'
        ? 'WebCrypto AES-256-GCM'
        : 'Pure-JS AES-256-GCM'
    ]
  ];
  for (const [k, v] of rows) {
    const row = el('div', 'm-kv-row');
    row.appendChild(el('span', 'm-kv-key', k));
    row.appendChild(el('span', 'm-kv-val m-mono', v));
    list.appendChild(row);
  }
  card.appendChild(list);
  main.appendChild(card);
}

function renderAccountsTab(main) {
  const card = el('section', 'm-card');
  const head = el('div', 'm-card-head');
  const title = el('h2', 'm-card-title');
  title.innerHTML = `${ICONS.users} Accounts (${appState.accounts.length})`;
  head.appendChild(title);
  card.appendChild(head);

  if (appState.accounts.length === 0) {
    card.appendChild(
      el('div', 'm-muted', appState.loading ? 'Loading accounts...' : 'No accounts reported.')
    );
    main.appendChild(card);
    return;
  }

  const list = el('div', 'm-list');
  for (const acc of appState.accounts) {
    const row = el('div', 'm-row');
    const info = el('div', 'm-row-main');
    info.appendChild(el('div', 'm-row-title', acc.name || acc.id));
    info.appendChild(el('div', 'm-row-meta m-mono', `Route: ${acc.routeMode || 'global_vpn'}`));
    row.appendChild(info);

    const badge = el(
      'span',
      acc.sleeping
        ? 'm-badge'
        : acc.routeOpen
          ? 'm-badge m-badge--ok'
          : 'm-badge m-badge--err',
      acc.sleeping ? 'Sleeping' : acc.routeOpen ? 'Open' : 'Blocked'
    );
    row.appendChild(badge);
    list.appendChild(row);
  }
  card.appendChild(list);
  main.appendChild(card);
}

function renderChatsTab(main, root) {
  if (!appState.activeChatId) {
    const card = el('section', 'm-card');
    const head = el('div', 'm-card-head');
    const title = el('h2', 'm-card-title');
    title.innerHTML = `${ICONS.message} Group Chats (${appState.chats.length})`;
    head.appendChild(title);
    card.appendChild(head);

    if (appState.chats.length === 0) {
      card.appendChild(
        el(
          'div',
          'm-muted',
          appState.loading
            ? 'Loading group chats...'
            : 'No group chats yet. Create one in desktop RJ Musmul.'
        )
      );
      main.appendChild(card);
      return;
    }

    const list = el('div', 'm-list');
    for (const chat of appState.chats) {
      const btn = el('button', 'm-row m-row--clickable');
      btn.type = 'button';
      const info = el('div', 'm-row-main');
      info.appendChild(el('div', 'm-row-title', chat.name || chat.id));
      info.appendChild(
        el(
          'div',
          'm-row-meta',
          `${chat.mode || 'parallel'} · ${chat.memberCount ?? 0} members · ${chat.messageCount ?? 0} msgs`
        )
      );
      btn.appendChild(info);

      if (chat.running) {
        btn.appendChild(el('span', 'm-badge m-badge--warn', 'Running'));
      } else {
        btn.appendChild(el('span', 'm-badge', formatTime(chat.lastMessageAt)));
      }
      btn.addEventListener('click', () => {
        appState.activeChatId = chat.id;
        appState.activeChatDetail = null;
        void refreshActiveView({ silent: false });
      });
      list.appendChild(btn);
    }
    card.appendChild(list);
    main.appendChild(card);
    return;
  }

  // Active thread view
  const detail = appState.activeChatDetail;
  const topCard = el('section', 'm-card');
  const head = el('div', 'm-card-head');
  const backBtn = el('button', 'm-btn');
  backBtn.type = 'button';
  backBtn.innerHTML = `${ICONS.arrowLeft} Back`;
  backBtn.addEventListener('click', () => {
    appState.activeChatId = null;
    appState.activeChatDetail = null;
    void refreshActiveView({ silent: false });
  });
  head.appendChild(backBtn);
  head.appendChild(el('span', 'm-card-title', detail?.name || 'Conversation'));
  if (detail?.running) {
    head.appendChild(el('span', 'm-badge m-badge--warn', 'Running'));
  }
  topCard.appendChild(head);
  main.appendChild(topCard);

  const thread = el('div', 'm-thread');
  const messages = Array.isArray(detail?.messages) ? detail.messages : [];
  if (messages.length === 0) {
    thread.appendChild(
      el('div', 'm-muted', appState.loading ? 'Loading messages...' : 'No messages yet.')
    );
  } else {
    for (const m of messages) {
      const bubble = el('article', m.role === 'user' ? 'm-msg m-msg--user' : 'm-msg');
      const mHead = el('div', 'm-msg-head');
      mHead.appendChild(el('span', 'm-msg-sender', m.senderAlias || m.role || 'Assistant'));
      mHead.appendChild(el('span', 'm-mono', formatTime(m.createdAt)));
      bubble.appendChild(mHead);
      if (m.content) {
        bubble.appendChild(el('div', 'm-msg-body', m.content));
      }
      if (m.errorMessage) {
        bubble.appendChild(el('div', 'm-msg-err', m.errorMessage));
      }
      thread.appendChild(bubble);
    }
  }
  main.appendChild(thread);

  // Composer pinned above bottom nav
  const composer = el('div', 'm-composer');
  const input = el('textarea', 'm-composer-input');
  input.rows = 1;
  input.placeholder = 'Send a prompt to this group chat...';
  input.value = appState.draftText;
  input.disabled = appState.sending;
  input.addEventListener('input', () => {
    appState.draftText = input.value;
  });
  input.addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter' && !evt.shiftKey) {
      evt.preventDefault();
      void sendGroupChatMessage();
    }
  });
  const sendBtn = el('button', 'm-btn m-btn--primary');
  sendBtn.type = 'button';
  sendBtn.disabled = appState.sending;
  sendBtn.innerHTML = `${ICONS.send} ${appState.sending ? 'Sending...' : 'Send'}`;
  sendBtn.addEventListener('click', () => void sendGroupChatMessage());
  composer.appendChild(input);
  composer.appendChild(sendBtn);
  root._composerEl = composer;
}

function render() {
  const root = document.getElementById('app');
  if (!root) {
    return;
  }
  root.innerHTML = '';
  root._composerEl = null;

  const header = el('header', 'm-header');
  const brand = el('div', 'm-brand');
  const icon = document.createElement('img');
  icon.src = './icon.png';
  icon.alt = '';
  icon.className = 'm-brand-icon';
  brand.appendChild(icon);
  brand.appendChild(el('span', 'm-brand-title', 'Musmul'));
  header.appendChild(brand);

  if (appState.config) {
    const actions = el('div', 'm-header-actions');
    const pill = el('span', 'm-conn-pill');
    pill.id = 'mConnPill';
    actions.appendChild(pill);

    const refreshBtn = el('button', 'm-btn m-btn--icon');
    refreshBtn.type = 'button';
    refreshBtn.title = 'Refresh';
    refreshBtn.setAttribute('aria-label', 'Refresh');
    refreshBtn.innerHTML = ICONS.reload;
    refreshBtn.addEventListener('click', () => void refreshActiveView({ silent: false }));
    actions.appendChild(refreshBtn);

    const discBtn = el('button', 'm-btn m-btn--icon m-btn--danger');
    discBtn.type = 'button';
    discBtn.title = 'Disconnect';
    discBtn.setAttribute('aria-label', 'Disconnect');
    discBtn.innerHTML = ICONS.unlink;
    discBtn.addEventListener('click', disconnectCompanion);
    actions.appendChild(discBtn);
    header.appendChild(actions);
  }
  root.appendChild(header);

  const banner = el('div', 'm-banner');
  banner.id = 'mErrorBanner';
  banner.hidden = true;
  root.appendChild(banner);

  if (!appState.config) {
    renderPairingScreen(root);
    return;
  }

  const main = el('main', 'm-main');
  if (appState.tab === 'status') {
    renderStatusTab(main);
  } else if (appState.tab === 'accounts') {
    renderAccountsTab(main);
  } else {
    renderChatsTab(main, root);
  }
  root.appendChild(main);

  if (root._composerEl) {
    root.appendChild(root._composerEl);
  }

  const nav = el('nav', 'm-nav');
  nav.setAttribute('aria-label', 'Companion Navigation');
  const tabs = [
    { id: 'status', label: 'Status', icon: ICONS.activity },
    { id: 'accounts', label: 'Accounts', icon: ICONS.users },
    { id: 'chats', label: 'Group Chat', icon: ICONS.message }
  ];
  for (const t of tabs) {
    const btn = el('button', appState.tab === t.id ? 'm-nav-btn is-active' : 'm-nav-btn');
    btn.type = 'button';
    btn.innerHTML = `${t.icon}<span>${t.label}</span>`;
    btn.addEventListener('click', () => {
      if (appState.tab === t.id && !appState.activeChatId) {
        return;
      }
      appState.tab = t.id;
      if (t.id !== 'chats') {
        appState.activeChatId = null;
      }
      void refreshActiveView({ silent: false });
    });
    nav.appendChild(btn);
  }
  root.appendChild(nav);

  renderHeaderAndBanner();
}

export async function bootMobileApp() {
  registerServiceWorkerIfSecure();
  const fromUrl = consumeUrlPairing();
  const cfg = fromUrl || loadSavedConnection();
  if (cfg) {
    await connectWithConfig(cfg);
  } else {
    render();
  }
}

if (typeof document !== 'undefined' && document.getElementById('app')) {
  void bootMobileApp();
}
