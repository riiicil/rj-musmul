function getBridge() {
  return typeof globalThis !== 'undefined' ? globalThis.rjMusmul || null : null;
}

export async function fetchAppStatus() {
  const bridge = getBridge();
  if (!bridge || typeof bridge.getAppStatus !== 'function') {
    return {
      version: '0.1.0-dev.0',
      platform: 'browser',
      dataDir: 'unavailable',
      dbSchemaVersion: 0,
      dbMode: 'offline',
      vault: { level: 'plain', backend: 'unavailable', unreadable: 0, entryCount: 0 },
      routeLabel: 'Direct',
      activeViews: 0,
      maxViews: 8
    };
  }
  return bridge.getAppStatus();
}

export async function notifyOverlayOpen(open) {
  const bridge = getBridge();
  if (bridge && typeof bridge.setOverlayOpen === 'function') {
    return bridge.setOverlayOpen(Boolean(open));
  }
  return Boolean(open);
}

export function bindWindowControls() {
  const bridge = getBridge();
  if (!bridge || !bridge.windowControls) {
    return;
  }
  const minBtn = document.getElementById('winMinimizeBtn');
  const maxBtn = document.getElementById('winMaximizeBtn');
  const closeBtn = document.getElementById('winCloseBtn');
  minBtn?.addEventListener('click', () => void bridge.windowControls.minimize());
  maxBtn?.addEventListener('click', () => void bridge.windowControls.maximizeOrRestore());
  closeBtn?.addEventListener('click', () => void bridge.windowControls.close());
}
