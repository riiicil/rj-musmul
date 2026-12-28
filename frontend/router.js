import { CustomSelect } from './components/custom_select.js';
import { closeAllModals } from './components/dialog_modal.js';
import { notifyOverlayOpen, notifyRoute } from './services/ipc_bridge.js';
import { flushPendingSettingsSaves } from './services/settings_autosave.js';
import { getState, setState } from './state.js';

export const ALLOWED_ROUTES = ['deck', 'workforce', 'studio', 'connect', 'groupchat', 'settings'];

const ROUTE_LABELS = {
  deck: 'Deck',
  workforce: 'Workforce',
  studio: 'Studio',
  connect: 'Connect',
  groupchat: 'Group Chat',
  settings: 'Settings'
};

const renderers = new Map();
let currentCleanup = null;
let overlaySeq = 0;

function runCleanup() {
  if (typeof currentCleanup === 'function') {
    const fn = currentCleanup;
    currentCleanup = null;
    try {
      fn();
    } catch {
      // Ignore teardown errors during route transitions
    }
  }
}

export function registerRoute(name, renderFn) {
  if (ALLOWED_ROUTES.includes(name)) {
    renderers.set(name, renderFn);
  }
}

export function syncOverlayState() {
  const st = getState();
  const shouldHideDeckView = st.route !== 'deck' || st.overlayCount > 0;
  overlaySeq += 1;
  return notifyOverlayOpen(shouldHideDeckView, overlaySeq);
}

export function setModalOverlayDelta(delta) {
  const next = Math.max(0, getState().overlayCount + delta);
  setState({ overlayCount: next });
  return syncOverlayState();
}

export function rerenderCurrentRoute() {
  const st = getState();
  const stage = document.getElementById('pageStage');
  const renderFn = renderers.get(st.route);
  if (stage && typeof renderFn === 'function') {
    CustomSelect.destroyAll(stage);
    runCleanup();
    stage.innerHTML = '';
    const cleanup = renderFn(stage, st);
    currentCleanup = typeof cleanup === 'function' ? cleanup : null;
  }
}

export function navigateTo(route) {
  if (!ALLOWED_ROUTES.includes(route)) {
    return false;
  }
  const prevRoute = getState().route;
  if (prevRoute === 'settings' && route !== 'settings') {
    void flushPendingSettingsSaves({ captureNow: true });
  }
  if (prevRoute !== route) {
    closeAllModals({ immediate: true });
  }
  CustomSelect.closeAll();
  setState({ route });

  const breadcrumb = document.getElementById('routeBreadcrumb');
  if (breadcrumb) {
    breadcrumb.textContent = ROUTE_LABELS[route] || route;
  }

  for (const btn of document.querySelectorAll('.nav-btn[data-route]')) {
    const isActive = btn.getAttribute('data-route') === route;
    btn.classList.toggle('is-active', isActive);
    if (isActive) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  }

  const stage = document.getElementById('pageStage');
  if (stage) {
    CustomSelect.destroyAll(stage);
    runCleanup();
    stage.classList.toggle('page-stage--deck', route === 'deck');
    stage.classList.toggle('page-stage--workforce', route === 'workforce');
    stage.classList.toggle('page-stage--studio', route === 'studio');
    stage.classList.toggle('page-stage--connect', route === 'connect');
    stage.classList.toggle('page-stage--groupchat', route === 'groupchat');
    stage.classList.toggle('page-stage--settings', route === 'settings');
    const renderFn = renderers.get(route);
    if (typeof renderFn === 'function') {
      stage.innerHTML = '';
      const cleanup = renderFn(stage, getState());
      currentCleanup = typeof cleanup === 'function' ? cleanup : null;
    }
  }

  void notifyRoute(route);
  void syncOverlayState();
  return true;
}
