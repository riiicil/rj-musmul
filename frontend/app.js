import { CustomSelect } from './components/custom_select.js';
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
import { getState, setState } from './state.js';

let keyHandlerBound = false;
let hudRouteClickBound = false;
let unloadBound = false;
let unsubscribePush = null;

function hudRouteMeta(status) {
  const phase = status?.routePhase || 'off';
  if (phase === 'connected') {
    return { dot: 'status-dot status-dot--ok', label: status?.routeLabel || 'Connected' };
  }
  if (phase === 'connecting') {
    return { dot: 'status-dot status-dot--warn', label: status?.routeLabel || 'Connecting...' };
  }
  return { dot: 'status-dot status-dot--err', label: status?.routeLabel || 'Blocked' };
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
  if (routePill && !hudRouteClickBound) {
    hudRouteClickBound = true;
    routePill.classList.add('status-pill--interactive');
    routePill.setAttribute('title', 'Open Network Route Drawer');
    routePill.addEventListener('click', () => {
      openNetworkDrawerModal(getState().deckSnapshot);
    });
  }

  if (!keyHandlerBound) {
    keyHandlerBound = true;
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
          navigateTo('deck');
          void activateAccount(accounts[index].id).then((next) => {
            setState({ deckSnapshot: next });
            rerenderCurrentRoute();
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

function applyLiveRoutePatch() {
  const st = getState();
  if (st.overlayCount > 0) {
    return;
  }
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

export async function bootstrapApp() {
  CustomSelect.setDefaultOverlayGuard((open) => {
    void setModalOverlayDelta(open ? 1 : -1);
  });
  if (!unloadBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    unloadBound = true;
    window.addEventListener('beforeunload', () => {
      void flushPendingSettingsSaves({ keepalive: true, captureNow: true });
    });
  }
  registerRoute('deck', renderDeckPage);
  registerRoute('settings', renderSettingsPage);
  bindWindowControls();
  bindNavigation();

  const [status, deckSnapshot, settingsData] = await Promise.all([
    fetchAppStatus(),
    fetchDeckSnapshot(),
    fetchSettings()
  ]);
  setState({ status, deckSnapshot, settingsData });
  updateHud(status);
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
              ? 'Connecting...'
              : 'Blocked'
      };
      setState({ status: nextStatus });
      updateHud(nextStatus);
      void fetchDeckSnapshot().then((nextSnap) => {
        setState({ deckSnapshot: nextSnap });
        applyLiveRoutePatch();
      });
    },
    onDeckChanged: () => {
      void Promise.all([fetchAppStatus(), fetchDeckSnapshot(), fetchSettings()]).then(
        ([nextStatus, nextSnap, nextSettings]) => {
          setState({ status: nextStatus, deckSnapshot: nextSnap, settingsData: nextSettings });
          updateHud(nextStatus);
          applyLiveRoutePatch();
        }
      );
    }
  });
}

if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
  void bootstrapApp();
}
