import { renderDeckPage } from './pages/deck.js';
import { renderSettingsPage } from './pages/settings.js';
import { navigateTo, registerRoute } from './router.js';
import { bindWindowControls, fetchAppStatus } from './services/ipc_bridge.js';
import { setState } from './state.js';

function updateHud(status) {
  const versionTag = document.getElementById('appVersionTag');
  if (versionTag && status?.version) {
    versionTag.textContent = `v${status.version}`;
  }
  const routeText = document.getElementById('hudRouteText');
  if (routeText) {
    routeText.textContent = `Route: ${status?.routeLabel || 'Direct'}`;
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

  document.addEventListener('keydown', (event) => {
    if (!event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    if (event.key === '1') {
      event.preventDefault();
      navigateTo('deck');
    } else if (event.key === '2') {
      event.preventDefault();
      navigateTo('settings');
    }
  });
}

export async function bootstrapApp() {
  registerRoute('deck', renderDeckPage);
  registerRoute('settings', renderSettingsPage);
  bindWindowControls();
  bindNavigation();

  const status = await fetchAppStatus();
  setState({ status });
  updateHud(status);
  navigateTo('deck');
}

if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
  void bootstrapApp();
}
