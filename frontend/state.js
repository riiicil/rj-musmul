const state = {
  route: 'deck',
  overlayCount: 0,
  status: null,
  deckSnapshot: null,
  deckFilter: 'all',
  deckSearch: '',
  deckSidebarTab: 'accounts',
  settingsData: null,
  settingsDirty: false,
  settingsTab: 'network'
};

const listeners = new Set();

export function getState() {
  return state;
}

export function setState(patch) {
  Object.assign(state, patch);
  for (const listener of listeners) {
    listener(state);
  }
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
