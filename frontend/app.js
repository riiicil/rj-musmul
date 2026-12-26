import { CustomSelect } from './components/custom_select.js';
import { ICONS } from './components/icons.js';
import { phaseDotClass } from './components/route_status.js';
import { showToast } from './components/toast.js';
import { openNetworkDrawerModal, patchDeckLive, renderDeckPage } from './pages/deck.js';
import { patchSettingsLiveStatus, renderSettingsPage } from './pages/settings.js';
import { navigateTo, registerRoute, rerenderCurrentRoute, setModalOverlayDelta } from './router.js';
import {
  activateAccount,
  bindWindowControls,
  fetchAppStatus,
  fetchDeckSnapshot,
  fetchSettings,
  subscribeEvents
} from './services/ipc_bridge.js';
import { flushPendingSettingsSaves } from './services/settings_autosave.js';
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
let boundUnloadWin = null;
let unsubscribePush = null;
let unsubscribeOverlay = null;
let pendingLivePatch = false;
let prevOverlayCount = 0;
let pushRefreshScheduled = false;
let pushRefreshNeeds = { status: false, deckSnapshot: false, settingsData: false };
let refreshEpoch = 0;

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

function hudRouteMeta(status) {
  const phase = status?.routePhase || 'off';
  if (phase === 'connected') {
    return { dot: phaseDotClass('connected'), label: status?.routeLabel || 'Connected' };
  }
  if (phase === 'connecting') {
    return { dot: phaseDotClass('connecting'), label: status?.routeLabel || 'Connecting…' };
  }
  return { dot: phaseDotClass('off'), label: status?.routeLabel || 'Blocked' };
}

export function updateHud(status) {
  const versionTag = document.getElementById('appVersionTag');
  if (versionTag && status?.version) {
    versionTag.textContent = `v${status.version}`;
  }
  const routeText = document.getElementById('hudRouteText');
  const routeDot = document.getElementById('hudRouteDot');
  const meta = hudRouteMeta(status);
  if (routeText) {
    routeText.textContent = `Route: ${meta.label}`;
  }
  if (routeDot) {
    routeDot.className = meta.dot;
  }
  const viewsText = document.getElementById('hudViewsText');
  if (viewsText) {
    viewsText.textContent = `Views: ${status?.activeViews ?? 0}/${status?.maxViews ?? 8}`;
  }
  const storageText = document.getElementById('hudStorageText');
  const storageDot = document.getElementById('hudStorageDot');
  if (storageText && storageDot) {
    const ok = status?.dbMode === 'WAL';
    storageText.textContent = ok ? 'Store: Ready' : 'Store: Offline';
    storageDot.className = `status-dot ${ok ? 'status-dot--ok' : 'status-dot--warn'}`;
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
    routePill.setAttribute('title', 'Open Network Route Drawer');
    routePill.addEventListener('click', () => {
      openNetworkDrawerModal(getState().deckSnapshot);
    });
  }

  if (boundKeyDoc !== document) {
    boundKeyDoc = document;
    document.addEventListener('keydown', (event) => {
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
              showToast(String(err?.message || err), 'err');
            });
          return;
        }
        if (event.key === '1') {
          event.preventDefault();
          navigateTo('deck');
        } else if (event.key === '2') {
          event.preventDefault();
          navigateTo('settings');
        }
      }
    });
  }
}

export function applyLiveRoutePatch() {
  const st = getState();
  if (st.overlayCount > 0) {
    pendingLivePatch = true;
    return;
  }
  pendingLivePatch = false;
  if (st.route === 'deck') {
    if (!patchDeckLive(st.deckSnapshot, st)) {
      rerenderCurrentRoute();
    }
    return;
  }
  if (st.route === 'settings') {
    if (!patchSettingsLiveStatus(st.status, st.deckSnapshot, st.settingsData)) {
      rerenderCurrentRoute();
    }
  }
}

function schedulePushRefresh({ status = false, deckSnapshot = false, settingsData = false }) {
  pushRefreshNeeds.status = pushRefreshNeeds.status || status;
  pushRefreshNeeds.deckSnapshot = pushRefreshNeeds.deckSnapshot || deckSnapshot;
  pushRefreshNeeds.settingsData = pushRefreshNeeds.settingsData || settingsData;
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
    pushRefreshNeeds = { status: false, deckSnapshot: false, settingsData: false };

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
  pushRefreshNeeds = { status: false, deckSnapshot: false, settingsData: false };
  pendingLivePatch = false;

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
  unsubscribeOverlay = subscribe((st) => {
    const nextOverlay = st.overlayCount;
    if (
      nextOverlay > 0 &&
      (st.deckSnapshot !== prevDeckSnap ||
        st.status !== prevStatusSnap ||
        st.settingsData !== prevSettingsSnap)
    ) {
      pendingLivePatch = true;
    }
    prevDeckSnap = st.deckSnapshot;
    prevStatusSnap = st.status;
    prevSettingsSnap = st.settingsData;
    if (prevOverlayCount > 0 && nextOverlay === 0 && pendingLivePatch) {
      pendingLivePatch = false;
      prevOverlayCount = nextOverlay;
      applyLiveRoutePatch();
      return;
    }
    prevOverlayCount = nextOverlay;
  });

  hydrateStaticIcons();
  registerRoute('deck', renderDeckPage);
  registerRoute('settings', renderSettingsPage);
  bindWindowControls();
  bindNavigation();

  const statusSeq = nextSliceSeq('status');
  const deckSeq = nextSliceSeq('deckSnapshot');
  const settingsSeq = nextSliceSeq('settingsData');
  const [status, deckSnapshot, settingsData] = await Promise.all([
    fetchAppStatus(),
    fetchDeckSnapshot(),
    fetchSettings()
  ]);
  commitSliceIfCurrent('status', statusSeq, status);
  commitSliceIfCurrent('deckSnapshot', deckSeq, deckSnapshot);
  commitSliceIfCurrent('settingsData', settingsSeq, settingsData);
  updateHud(getState().status);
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
            ? `${hud.countryHint || hud.globalLabel || 'VPN'} (Connected)`
            : hud?.globalPhase === 'connecting'
              ? 'Connecting…'
              : 'Blocked'
      };
      const seq = bumpSliceSeq('status');
      commitSliceIfCurrent('status', seq, nextStatus);
      updateHud(nextStatus);
      schedulePushRefresh({ deckSnapshot: true });
    },
    onDeckChanged: () => {
      schedulePushRefresh({ status: true, deckSnapshot: true, settingsData: true });
    }
  });
}

if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
  void bootstrapApp();
}
