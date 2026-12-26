import { notifyOverlayOpen, notifyRoute } from './services/ipc_bridge.js';
import { getState, setState } from './state.js';

export const ALLOWED_ROUTES = ['deck', 'settings'];

const ROUTE_LABELS = {
  deck: 'Deck',
  settings: 'Settings'
};

const renderers = new Map();

export function registerRoute(name, renderFn) {
  if (ALLOWED_ROUTES.includes(name)) {
    renderers.set(name, renderFn);
  }
}

export function syncOverlayState() {
  const st = getState();
  const shouldHideDeckView = st.route !== 'deck' || st.overlayCount > 0;
  return notifyOverlayOpen(shouldHideDeckView);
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
    stage.innerHTML = '';
    renderFn(stage, st);
  }
}

export function navigateTo(route) {
  if (!ALLOWED_ROUTES.includes(route)) {
    return false;
  }
  setState({ route });

  const breadcrumb = document.getElementById('routeBreadcrumb');
  if (breadcrumb) {
    breadcrumb.textContent = ROUTE_LABELS[route] || route;
  }

  for (const btn of document.querySelectorAll('.nav-btn[data-route]')) {
    const isActive = btn.getAttribute('data-route') === route;
    btn.classList.toggle('is-active', isActive);
  }

  const stage = document.getElementById('pageStage');
  if (stage) {
    stage.classList.toggle('page-stage--deck', route === 'deck');
    const renderFn = renderers.get(route);
    if (typeof renderFn === 'function') {
      stage.innerHTML = '';
      renderFn(stage, getState());
    }
  }

  void notifyRoute(route);
  void syncOverlayState();
  return true;
}
