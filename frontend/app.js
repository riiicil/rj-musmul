import { CustomSelect } from './components/custom_select.js';
import { hasOpenModal } from './components/dialog_modal.js';
import { ICONS } from './components/icons.js';
import { formatHudRoute } from './components/route_status.js';
import { showToast } from './components/toast.js';
import { initTooltips } from './components/tooltip.js';
import {
  patchConnectLive,
  refreshConnectState,
  renderConnectPage
} from './pages/connect.js';
import {
  patchDeckLive,
  patchDeckRouteCard,
  openNetworkDrawerModal,
  renderDeckPage
} from './pages/deck.js';
import {
  patchGroupChatLive,
  refreshGroupChatState,
  renderGroupChatPage
} from './pages/groupchat.js';
import { patchSettingsLiveStatus, renderSettingsPage } from './pages/settings.js';
import {
  patchStudioLive,
  refreshStudioState,
  renderStudioPage
} from './pages/studio.js';
import {
  patchWorkforceLive,
  refreshWorkforceState,
  renderWorkforcePage
} from './pages/workforce.js';
import { navigateTo, registerRoute, rerenderCurrentRoute, setModalOverlayDelta } from './router.js';
import {
  activateAccount,
  bindWindowControls,
  connectApi,
  fetchAppStatus,
  fetchDeckSnapshot,
  fetchSettings,
  formatIpcError,
  studioApi,
  subscribeEvents,
  workforceApi
} from './services/ipc_bridge.js';
import { flushPendingSettingsSaves } from './services/settings_autosave.js';
import { playStudioChime } from './services/sound.js';
import {
  bumpSliceSeq,
  commitSliceIfCurrent,
  getState,
  nextSliceSeq,
  setState,
  subscribe
} from './state.js';

let boundKeyDoc = null;
let boundRoutePill = null;
let boundQueuePill = null;
let boundStoragePill = null;
let boundUnloadWin = null;
let unsubscribePush = null;
let unsubscribeOverlay = null;
let pendingLivePatch = false;
let prevOverlayCount = 0;
let pushRefreshScheduled = false;
let pushRefreshNeeds = {
  status: false,
  deckSnapshot: false,
  settingsData: false,
  workforce: false,
  studio: false,
  connectApi: false,
  connectApiRequests: false,
  connectMuseCode: false,
  connectMuseCodeProviders: false,
  connectUsage: false,
  groupChat: false
};
let refreshEpoch = 0;
const seenOAuthConsentIds = new Set();

function hydrateStaticIcons() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
    return;
  }
  for (const el of document.querySelectorAll('[data-icon]')) {
    const key = el.getAttribute('data-icon');
    if (key && ICONS[key]) {
      el.innerHTML = ICONS[key];
    }
  }
}

function deriveRouteGlobalFromStatus(status) {
  return {
    phase: status?.routePhase || 'off',
    label: status?.routeLabel || 'Blocked',
    exitIp: status?.routeExitIp ?? null,
    countryHint: status?.routeCountryHint ?? null,
    error: null
  };
}

export function shouldRefreshSettingsForReason(reason) {
  return (
    !reason ||
    reason === 'settings-updated' ||
    reason === 'sidecar-installed' ||
    reason === 'backup-imported' ||
    String(reason).startsWith('profile-')
  );
}

export function updateHud(status) {
  const versionTag = document.getElementById('appVersionTag');
  if (versionTag && status?.version) {
    versionTag.textContent = `v${status.version}`;
  }
  const routePill = document.getElementById('hudRoutePill');
  const routeText = document.getElementById('hudRouteText');
  const routeDot = document.getElementById('hudRouteDot');
  const route = formatHudRoute(status);
  if (routeText) {
    routeText.textContent = route.text;
  }
  if (routeDot) {
    routeDot.className = route.dotClass;
  }
  if (routePill) {
    routePill.setAttribute('title', route.tooltip);
  }
  const viewsPill = document.getElementById('hudViewsPill');
  const viewsText = document.getElementById('hudViewsText');
  if (viewsText) {
    const active = Number(status?.activeViews ?? 0);
    const max = Number(status?.maxViews ?? 8);
    viewsText.textContent = `Awake: ${active}/${max}`;
    if (viewsPill) {
      if (active <= 0) {
        viewsPill.hidden = true;
        viewsPill.setAttribute('hidden', '');
      } else {
        viewsPill.hidden = false;
        viewsPill.removeAttribute('hidden');
      }
    }
    let viewsTip =
      'Simultaneously awake Muse views (total accounts unlimited; inactive unpinned views auto-sleep to save memory; pinned accounts stay awake).';
    if (active > max) {
      viewsTip += ' Pinned accounts currently exceed the default awake cap.';
    }
    const detachedBlocked = Number(status?.detachedBlockedViews || 0);
    if (detachedBlocked > 0) {
      viewsTip += ` Includes ${detachedBlocked} detached blocked view(s) awaiting route resume.`;
    }
    (viewsPill || viewsText).setAttribute('title', viewsTip);
  }
  const storagePill = document.getElementById('hudStoragePill');
  const storageText = document.getElementById('hudStorageText');
  const storageDot = document.getElementById('hudStorageDot');
  const healthy =
    status?.dbMode === 'WAL' &&
    status?.vault?.level === 'os' &&
    Number(status?.vault?.unreadable || 0) === 0;
  if (healthy) {
    if (storagePill) {
      storagePill.hidden = true;
      storagePill.setAttribute('hidden', '');
    }
  } else {
    if (storagePill) {
      storagePill.hidden = false;
      storagePill.removeAttribute('hidden');
      storagePill.setAttribute(
        'title',
        'Storage or vault degraded - Click to open Backup & Diagnostics'
      );
    }
    if (storageText && storageDot) {
      if (status?.dbMode !== 'WAL') {
        storageText.textContent = 'Storage: Offline';
        storageDot.className = 'status-dot status-dot--err';
      } else if (Number(status?.vault?.unreadable || 0) > 0) {
        storageText.textContent = `Vault: ${status.vault.unreadable} unreadable`;
        storageDot.className = 'status-dot status-dot--err';
      } else {
        storageText.textContent = 'Vault: Plaintext';
        storageDot.className = 'status-dot status-dot--warn';
      }
    }
  }
}

export function updateHudQueue(studioSnapshot) {
  const queuePill = document.getElementById('hudQueuePill');
  const queueText = document.getElementById('hudQueueText');
  const queueDot = document.getElementById('hudQueueDot');
  if (!queuePill) {
    return;
  }
  const counts = studioSnapshot?.counts;
  const running = Number(counts?.running || 0);
  const unfinished = Number(counts?.unfinished || 0);
  const review = Number(counts?.review || 0);
  if (running === 0 && unfinished === 0 && review === 0) {
    queuePill.hidden = true;
    queuePill.setAttribute('hidden', '');
    return;
  }
  queuePill.hidden = false;
  queuePill.removeAttribute('hidden');
  if (review > 0) {
    if (queueText) queueText.textContent = `Queue: ${review} review`;
    if (queueDot) queueDot.className = 'status-dot status-dot--err';
    queuePill.setAttribute('title', `Studio queue needs review (${review}) - Click to open`);
  } else if (running > 0) {
    if (queueText) queueText.textContent = `Queue: ${running} running`;
    if (queueDot) queueDot.className = 'status-dot status-dot--warn';
    queuePill.setAttribute(
      'title',
      `Studio running ${running} job(s), ${unfinished} unfinished - Click to open Queue`
    );
  } else {
    if (queueText) queueText.textContent = `Queue: ${unfinished} queued`;
    if (queueDot) queueDot.className = 'status-dot status-dot--warn';
    queuePill.setAttribute('title', `Studio has ${unfinished} queued job(s) - Click to open Queue`);
  }
}

export function updateConnectNavBadge(apiStatus) {
  const badge = document.getElementById('navConnectBadge');
  const btn = document.getElementById('navConnectBtn');
  const pendingCount = Array.isArray(apiStatus?.oauth?.pending)
    ? apiStatus.oauth.pending.length
    : 0;
  if (badge) {
    if (pendingCount > 0) {
      badge.textContent = pendingCount > 9 ? '9+' : String(pendingCount);
      badge.hidden = false;
      badge.removeAttribute('hidden');
    } else {
      badge.textContent = '';
      badge.hidden = true;
      badge.setAttribute('hidden', '');
    }
  }
  if (btn) {
    const label =
      pendingCount > 0
        ? `Connect (Alt+4) - ${pendingCount} pending OAuth request${pendingCount === 1 ? '' : 's'}`
        : 'Connect (Alt+4)';
    btn.setAttribute('data-tooltip', label);
    btn.setAttribute('aria-label', label);
  }
}

function bindNavigation() {
  for (const btn of document.querySelectorAll('.nav-btn[data-route]')) {
    btn.addEventListener('click', () => {
      const route = btn.getAttribute('data-route');
      if (route) {
        navigateTo(route);
      }
    });
  }

  const routePill = document.getElementById('hudRoutePill');
  if (routePill && boundRoutePill !== routePill) {
    boundRoutePill = routePill;
    routePill.classList.add('status-pill--interactive');
    routePill.setAttribute('title', 'Open Network Drawer');
    routePill.addEventListener('click', () => {
      openNetworkDrawerModal(getState().deckSnapshot);
    });
  }

  const queuePill = document.getElementById('hudQueuePill');
  if (queuePill && boundQueuePill !== queuePill) {
    boundQueuePill = queuePill;
    queuePill.addEventListener('click', () => {
      const counts = getState().studioSnapshot?.counts;
      const review = Number(counts?.review || 0);
      const running = Number(counts?.running || 0);
      setState({
        studioTab: 'composer',
        studioQueueFilter: review > 0 ? 'review' : running > 0 ? 'active' : 'all',
        studioQueuePage: 1
      });
      if (getState().route === 'studio') {
        patchStudioLive(getState());
      } else {
        navigateTo('studio');
      }
    });
  }

  const storagePill = document.getElementById('hudStoragePill');
  if (storagePill && boundStoragePill !== storagePill) {
    boundStoragePill = storagePill;
    storagePill.addEventListener('click', () => {
      setState({ settingsTab: 'backup' });
      if (getState().route === 'settings') {
        rerenderCurrentRoute();
      } else {
        navigateTo('settings');
      }
    });
  }

  if (boundKeyDoc !== document) {
    boundKeyDoc = document;
    document.addEventListener('keydown', (event) => {
      if (getState().overlayCount > 0 || hasOpenModal()) {
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
        if (event.key === '1') {
          event.preventDefault();
          navigateTo('deck');
        } else if (event.key === '2') {
          event.preventDefault();
          navigateTo('workforce');
        } else if (event.key === '3') {
          event.preventDefault();
          navigateTo('studio');
        } else if (event.key === '4') {
          event.preventDefault();
          navigateTo('connect');
        } else if (event.key === '5') {
          event.preventDefault();
          navigateTo('groupchat');
        } else if (event.key === '6') {
          event.preventDefault();
          navigateTo('settings');
        }
        return;
      }
      if (!event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      if (event.key === ',') {
        event.preventDefault();
        navigateTo('settings');
        return;
      }
      if (/^[1-9]$/.test(event.key)) {
        const index = Number(event.key) - 1;
        const accounts = getState().deckSnapshot?.accounts || [];
        if (accounts.length > 0 && accounts[index]) {
          event.preventDefault();
          if (getState().route !== 'deck') {
            navigateTo('deck');
          }
          const seq = nextSliceSeq('deckSnapshot');
          const targetAccount = accounts[index];
          const activateCall = targetAccount.sleeping
            ? activateAccount(targetAccount.id, { wake: false })
            : activateAccount(targetAccount.id);
          void activateCall
            .then((next) => {
              if (commitSliceIfCurrent('deckSnapshot', seq, next) && getState().route === 'deck') {
                applyLiveRoutePatch();
              }
            })
            .catch((err) => {
              showToast(formatIpcError(err), 'err');
            });
          return;
        }
        if (event.key === '1') {
          event.preventDefault();
          navigateTo('deck');
        } else if (event.key === '2') {
          event.preventDefault();
          navigateTo('workforce');
        } else if (event.key === '3') {
          event.preventDefault();
          navigateTo('studio');
        } else if (event.key === '4') {
          event.preventDefault();
          navigateTo('connect');
        } else if (event.key === '5') {
          event.preventDefault();
          navigateTo('groupchat');
        } else if (event.key === '6') {
          event.preventDefault();
          navigateTo('settings');
        }
      }
    });
  }
}

export function applyLiveRoutePatch() {
  const st = getState();
  updateHudQueue(st.studioSnapshot);
  updateConnectNavBadge(st.connectApiStatus);
  if (st.overlayCount > 0) {
    pendingLivePatch = true;
    if (st.route === 'deck') {
      patchDeckRouteCard(st.deckSnapshot?.routeGlobal || deriveRouteGlobalFromStatus(st.status));
    }
    return;
  }
  pendingLivePatch = false;
  if (st.route === 'deck') {
    if (!patchDeckLive(st.deckSnapshot, st)) {
      rerenderCurrentRoute();
    }
    return;
  }
  if (st.route === 'workforce') {
    patchWorkforceLive(st);
    return;
  }
  if (st.route === 'studio') {
    patchStudioLive(st);
    return;
  }
  if (st.route === 'connect') {
    patchConnectLive(st);
    return;
  }
  if (st.route === 'groupchat') {
    patchGroupChatLive(st);
    return;
  }
  if (st.route === 'settings') {
    if (!patchSettingsLiveStatus(st.status, st.deckSnapshot, st.settingsData)) {
      rerenderCurrentRoute();
    }
  }
}

function schedulePushRefresh({
  status = false,
  deckSnapshot = false,
  settingsData = false,
  workforce = false,
  studio = false,
  connectApi = false,
  connectApiRequests = false,
  connectMuseCode = false,
  connectMuseCodeProviders = false,
  connectUsage = false,
  groupChat = false
}) {
  pushRefreshNeeds.status = pushRefreshNeeds.status || status;
  pushRefreshNeeds.deckSnapshot = pushRefreshNeeds.deckSnapshot || deckSnapshot;
  pushRefreshNeeds.settingsData = pushRefreshNeeds.settingsData || settingsData;
  pushRefreshNeeds.workforce = pushRefreshNeeds.workforce || workforce;
  pushRefreshNeeds.studio = pushRefreshNeeds.studio || studio;
  pushRefreshNeeds.connectApi = pushRefreshNeeds.connectApi || connectApi;
  pushRefreshNeeds.connectApiRequests = pushRefreshNeeds.connectApiRequests || connectApiRequests;
  pushRefreshNeeds.connectMuseCode = pushRefreshNeeds.connectMuseCode || connectMuseCode;
  pushRefreshNeeds.connectMuseCodeProviders =
    pushRefreshNeeds.connectMuseCodeProviders || connectMuseCodeProviders;
  pushRefreshNeeds.connectUsage = pushRefreshNeeds.connectUsage || connectUsage;
  pushRefreshNeeds.groupChat = pushRefreshNeeds.groupChat || groupChat;
  if (pushRefreshScheduled) {
    return;
  }
  pushRefreshScheduled = true;
  const epoch = refreshEpoch;
  Promise.resolve().then(() => {
    pushRefreshScheduled = false;
    if (epoch !== refreshEpoch) {
      return;
    }
    const needs = { ...pushRefreshNeeds };
    pushRefreshNeeds = {
      status: false,
      deckSnapshot: false,
      settingsData: false,
      workforce: false,
      studio: false,
      connectApi: false,
      connectApiRequests: false,
      connectMuseCode: false,
      connectMuseCodeProviders: false,
      connectUsage: false,
      groupChat: false
    };

    const tasks = [];
    if (needs.status) {
      const seq = nextSliceSeq('status');
      tasks.push(
        fetchAppStatus()
          .then((nextStatus) => {
            if (epoch === refreshEpoch && commitSliceIfCurrent('status', seq, nextStatus)) {
              updateHud(nextStatus);
            }
          })
          .catch(() => undefined)
      );
    }
    if (needs.deckSnapshot) {
      const seq = nextSliceSeq('deckSnapshot');
      tasks.push(
        fetchDeckSnapshot()
          .then((nextSnap) => {
            if (epoch === refreshEpoch) {
              commitSliceIfCurrent('deckSnapshot', seq, nextSnap);
            }
          })
          .catch(() => undefined)
      );
    }
    if (needs.settingsData) {
      const seq = nextSliceSeq('settingsData');
      tasks.push(
        fetchSettings()
          .then((nextSettings) => {
            if (epoch === refreshEpoch) {
              commitSliceIfCurrent('settingsData', seq, nextSettings);
            }
          })
          .catch(() => undefined)
      );
    }
    if (needs.workforce) {
      tasks.push(
        refreshWorkforceState({ includeTasks: getState().route === 'workforce' }).catch(
          () => undefined
        )
      );
    }
    if (needs.studio) {
      tasks.push(
        refreshStudioState({
          includeAssets: getState().route === 'studio' && getState().studioTab === 'library'
        })
          .then(() => {
            if (epoch === refreshEpoch) {
              updateHudQueue(getState().studioSnapshot);
            }
          })
          .catch(() => undefined)
      );
    }
    if (
      needs.connectApi ||
      needs.connectApiRequests ||
      needs.connectMuseCode ||
      needs.connectMuseCodeProviders ||
      needs.connectUsage
    ) {
      tasks.push(
        refreshConnectState({
          api: needs.connectApi,
          museCode: needs.connectMuseCode,
          museCodeProviders: needs.connectMuseCodeProviders && !needs.connectMuseCode,
          usage: needs.connectUsage,
          studio: needs.connectUsage,
          requests:
            needs.connectApiRequests ||
            (needs.connectApi && getState().route === 'connect' && getState().connectTab === 'api')
        })
          .then(() => {
            if (epoch === refreshEpoch && needs.connectApi) {
              updateConnectNavBadge(getState().connectApiStatus);
            }
          })
          .catch(() => undefined)
      );
    }
    if (needs.groupChat) {
      tasks.push(
        refreshGroupChatState({
          includeCandidates: getState().route === 'groupchat'
        }).catch(() => undefined)
      );
    }
    void Promise.all(tasks).then(() => {
      if (epoch === refreshEpoch) {
        applyLiveRoutePatch();
      }
    });
  });
}

export async function bootstrapApp() {
  refreshEpoch += 1;
  pushRefreshScheduled = false;
  pushRefreshNeeds = {
    status: false,
    deckSnapshot: false,
    settingsData: false,
    workforce: false,
    studio: false,
    connectApi: false,
    connectApiRequests: false,
    connectMuseCode: false,
    connectMuseCodeProviders: false,
    connectUsage: false,
    groupChat: false
  };
  pendingLivePatch = false;
  seenOAuthConsentIds.clear();

  CustomSelect.setDefaultOverlayGuard((open) => {
    void setModalOverlayDelta(open ? 1 : -1);
  });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && boundUnloadWin !== window) {
    boundUnloadWin = window;
    window.addEventListener('beforeunload', () => {
      void flushPendingSettingsSaves({ keepalive: true, captureNow: true });
    });
  }
  if (typeof unsubscribeOverlay === 'function') {
    unsubscribeOverlay();
  }
  prevOverlayCount = getState().overlayCount;
  let prevDeckSnap = getState().deckSnapshot;
  let prevStatusSnap = getState().status;
  let prevSettingsSnap = getState().settingsData;
  let prevWfEmps = getState().workforceEmployees;
  let prevStudioSnap = getState().studioSnapshot;
  let prevApiStatus = getState().connectApiStatus;
  let prevApiReqs = getState().connectApiRequests;
  let prevMcStatus = getState().connectMuseCodeStatus;
  let prevMcProviders = getState().connectMuseCodeProviders;
  let prevUsageSummary = getState().connectUsageSummary;
  let prevGcGroups = getState().groupChatGroups;
  let prevGcDetail = getState().groupChatDetail;
  let prevDirectConv = getState().directChatConversation;
  unsubscribeOverlay = subscribe((st) => {
    const nextOverlay = st.overlayCount;
    if (st.connectApiStatus !== prevApiStatus) {
      updateConnectNavBadge(st.connectApiStatus);
    }
    if (
      nextOverlay > 0 &&
      (st.deckSnapshot !== prevDeckSnap ||
        st.status !== prevStatusSnap ||
        st.settingsData !== prevSettingsSnap ||
        st.workforceEmployees !== prevWfEmps ||
        st.studioSnapshot !== prevStudioSnap ||
        st.connectApiStatus !== prevApiStatus ||
        st.connectApiRequests !== prevApiReqs ||
        st.connectMuseCodeStatus !== prevMcStatus ||
        st.connectMuseCodeProviders !== prevMcProviders ||
        st.connectUsageSummary !== prevUsageSummary ||
        st.groupChatGroups !== prevGcGroups ||
        st.groupChatDetail !== prevGcDetail ||
        st.directChatConversation !== prevDirectConv)
    ) {
      pendingLivePatch = true;
    }
    prevDeckSnap = st.deckSnapshot;
    prevStatusSnap = st.status;
    prevSettingsSnap = st.settingsData;
    prevWfEmps = st.workforceEmployees;
    prevStudioSnap = st.studioSnapshot;
    prevApiStatus = st.connectApiStatus;
    prevApiReqs = st.connectApiRequests;
    prevMcStatus = st.connectMuseCodeStatus;
    prevMcProviders = st.connectMuseCodeProviders;
    prevUsageSummary = st.connectUsageSummary;
    prevGcGroups = st.groupChatGroups;
    prevGcDetail = st.groupChatDetail;
    prevDirectConv = st.directChatConversation;
    if (prevOverlayCount > 0 && nextOverlay === 0 && pendingLivePatch) {
      pendingLivePatch = false;
      prevOverlayCount = nextOverlay;
      applyLiveRoutePatch();
      return;
    }
    prevOverlayCount = nextOverlay;
  });

  hydrateStaticIcons();
  initTooltips();
  registerRoute('deck', renderDeckPage);
  registerRoute('workforce', renderWorkforcePage);
  registerRoute('studio', renderStudioPage);
  registerRoute('connect', renderConnectPage);
  registerRoute('groupchat', renderGroupChatPage);
  registerRoute('settings', renderSettingsPage);
  bindWindowControls();
  bindNavigation();

  const statusSeq = nextSliceSeq('status');
  const deckSeq = nextSliceSeq('deckSnapshot');
  const settingsSeq = nextSliceSeq('settingsData');
  const wfSeq = nextSliceSeq('workforceEmployees');
  const studioSeq = nextSliceSeq('studioSnapshot');
  const apiSeq = nextSliceSeq('connectApiStatus');
  const [status, deckSnapshot, settingsData, wfEmps, studioSnap, apiStatus] = await Promise.all([
    fetchAppStatus(),
    fetchDeckSnapshot(),
    fetchSettings(),
    workforceApi.listEmployees().catch(() => []),
    studioApi.getSnapshot().catch(() => null),
    connectApi.getStatus().catch(() => null)
  ]);
  commitSliceIfCurrent('status', statusSeq, status);
  commitSliceIfCurrent('deckSnapshot', deckSeq, deckSnapshot);
  commitSliceIfCurrent('settingsData', settingsSeq, settingsData);
  commitSliceIfCurrent('workforceEmployees', wfSeq, Array.isArray(wfEmps) ? wfEmps : []);
  if (studioSnap) {
    commitSliceIfCurrent('studioSnapshot', studioSeq, studioSnap);
  }
  if (apiStatus && typeof apiStatus === 'object') {
    commitSliceIfCurrent('connectApiStatus', apiSeq, apiStatus);
    const initialPending = Array.isArray(apiStatus.oauth?.pending) ? apiStatus.oauth.pending : [];
    for (const consent of initialPending) {
      if (consent?.id) {
        seenOAuthConsentIds.add(consent.id);
      }
    }
  }
  updateHud(getState().status);
  updateHudQueue(getState().studioSnapshot);
  updateConnectNavBadge(getState().connectApiStatus);
  navigateTo('deck');

  if (typeof unsubscribePush === 'function') {
    unsubscribePush();
  }
  unsubscribePush = subscribeEvents({
    onRouteStatus: (payload) => {
      const hud = payload?.hud;
      const curStatus = getState().status || {};
      const nextStatus = {
        ...curStatus,
        routePhase: hud?.globalPhase ?? curStatus.routePhase,
        routeExitIp: hud?.exitIp ?? null,
        routeCountryHint: hud?.countryHint ?? null,
        routeLabel:
          hud?.globalPhase === 'connected'
            ? hud.countryHint || hud.globalLabel || 'VPN'
            : hud?.globalPhase === 'connecting'
              ? 'Connecting…'
              : 'Blocked'
      };
      const seq = bumpSliceSeq('status');
      commitSliceIfCurrent('status', seq, nextStatus);
      updateHud(nextStatus);
      if (getState().route === 'deck') {
        patchDeckRouteCard(payload?.global || deriveRouteGlobalFromStatus(nextStatus));
      }
      schedulePushRefresh({
        deckSnapshot: true,
        groupChat: getState().route === 'groupchat'
      });
    },
    onDeckChanged: (payload) => {
      const reason = typeof payload === 'string' ? payload : payload?.reason || '';
      const needsStatus = reason !== 'url-change' && reason !== 'radar';
      const needsSettings = shouldRefreshSettingsForReason(reason);
      schedulePushRefresh({
        status: needsStatus,
        deckSnapshot: true,
        settingsData: needsSettings,
        groupChat: getState().route === 'groupchat'
      });
    },
    onWorkforceChanged: (payload) => {
      if (payload?.type === 'notify' && payload?.payload?.title) {
        const body = payload.payload.body ? `: ${payload.payload.body}` : '';
        showToast(`${payload.payload.title}${body}`, 'info');
      }
      schedulePushRefresh({ workforce: true });
    },
    onStudioChanged: (payload) => {
      if (payload?.type === 'notify') {
        if (getState().settingsData?.studioSoundEnabled === true) {
          playStudioChime(payload?.payload?.kind === 'review' ? 'err' : 'ok');
        }
        if (payload?.payload?.title) {
          const body = payload.payload.body ? `: ${payload.payload.body}` : '';
          const tone = payload.payload.kind === 'review' ? 'warn' : 'ok';
          showToast(`${payload.payload.title}${body}`, tone);
        }
      }
      schedulePushRefresh({ studio: true });
    },
    onApiChanged: (payload) => {
      if (payload && typeof payload === 'object') {
        updateConnectNavBadge(payload);
        const pending = Array.isArray(payload.oauth?.pending) ? payload.oauth.pending : [];
        const isOffRoute = getState().route !== 'connect';
        for (const consent of pending) {
          if (consent?.id && !seenOAuthConsentIds.has(consent.id)) {
            seenOAuthConsentIds.add(consent.id);
            const client = consent.clientName || 'Client';
            const code = consent.pairing || '------';
            if (isOffRoute) {
              showToast(
                `OAuth pairing request from ${client} - Code: ${code} (Open Connect Alt+4)`,
                'warn',
                { durationMs: 8000 }
              );
            } else {
              showToast(
                `OAuth pairing request from ${client} (Code: ${code})`,
                'info'
              );
            }
          }
        }
        const seq = bumpSliceSeq('connectApiStatus');
        commitSliceIfCurrent('connectApiStatus', seq, payload);
        if (getState().route === 'connect') {
          applyLiveRoutePatch();
          if (getState().connectTab === 'api') {
            schedulePushRefresh({ connectApiRequests: true });
          }
        }
      } else {
        schedulePushRefresh({ connectApi: true });
      }
    },
    onMuseCodeChanged: (payload) => {
      if (payload && typeof payload === 'object') {
        const seq = bumpSliceSeq('connectMuseCodeStatus');
        commitSliceIfCurrent('connectMuseCodeStatus', seq, payload);
        if (getState().route === 'connect') {
          applyLiveRoutePatch();
          schedulePushRefresh({ connectMuseCodeProviders: true });
        } else if (getState().route === 'groupchat') {
          schedulePushRefresh({ groupChat: true });
        }
      } else if (getState().route === 'connect') {
        schedulePushRefresh({ connectMuseCode: true });
      } else if (getState().route === 'groupchat') {
        schedulePushRefresh({ groupChat: true });
      }
    },
    onUsageChanged: () => {
      if (getState().route === 'connect') {
        schedulePushRefresh({ connectUsage: true });
      }
    },
    onGroupChatChanged: () => {
      schedulePushRefresh({ groupChat: true });
    }
  });
}

if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
  void bootstrapApp();
}
