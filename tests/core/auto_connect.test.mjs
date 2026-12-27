import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  AUTO_CONNECT_ROUTE_KEY,
  LAST_GLOBAL_PROFILE_ID_KEY,
  clearLastGlobalProfileOnBackupImport,
  clearLastGlobalProfileOnDelete,
  clearLastGlobalProfileOnDisconnect,
  recordGlobalConnectResult,
  runAutoConnectGlobalRoute,
  shouldAutoConnectGlobalRoute
} = require('../../electron/dist/network/autoConnect.js');

function createMemoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get(key, fallback = '') {
      return map.has(key) ? map.get(key) : fallback;
    },
    set(key, value) {
      map.set(key, String(value));
    },
    dump() {
      return Object.fromEntries(map.entries());
    }
  };
}

test('shouldAutoConnectGlobalRoute stays fail-closed unless opted in with an existing profile', () => {
  assert.deepEqual(
    shouldAutoConnectGlobalRoute({
      autoConnectEnabled: false,
      lastGlobalProfileId: 'prof-1',
      headlessSmoke: false,
      profileExists: () => true
    }),
    { shouldConnect: false, profileId: null, reason: 'disabled' }
  );

  assert.deepEqual(
    shouldAutoConnectGlobalRoute({
      autoConnectEnabled: true,
      lastGlobalProfileId: 'prof-1',
      headlessSmoke: true,
      profileExists: () => true
    }),
    { shouldConnect: false, profileId: null, reason: 'headless_smoke' }
  );

  assert.deepEqual(
    shouldAutoConnectGlobalRoute({
      autoConnectEnabled: true,
      lastGlobalProfileId: '   ',
      headlessSmoke: false,
      profileExists: () => true
    }),
    { shouldConnect: false, profileId: null, reason: 'missing_profile_id' }
  );

  assert.deepEqual(
    shouldAutoConnectGlobalRoute({
      autoConnectEnabled: true,
      lastGlobalProfileId: 'prof-missing',
      headlessSmoke: false,
      profileExists: () => false
    }),
    { shouldConnect: false, profileId: null, reason: 'profile_not_found' }
  );

  assert.deepEqual(
    shouldAutoConnectGlobalRoute({
      autoConnectEnabled: true,
      lastGlobalProfileId: 'prof-1',
      headlessSmoke: false,
      profileExists: (id) => id === 'prof-1'
    }),
    { shouldConnect: true, profileId: 'prof-1', reason: 'ok' }
  );
});

test('runAutoConnectGlobalRoute enforces orphan cleanup and initialization ordering', async () => {
  let connectCalls = 0;
  const baseDeps = {
    isOrphanCleanupDone: () => false,
    isInitialized: () => true,
    getAutoConnectEnabled: () => true,
    getLastGlobalProfileId: () => 'prof-1',
    isHeadlessSmoke: () => false,
    profileExists: () => true,
    resolveProfileSpec: async (id) => ({ id }),
    connectGlobal: async () => {
      connectCalls += 1;
      return { phase: 'connected' };
    },
    syncViewport: () => {},
    emitRouteGlobal: () => {},
    onError: () => {}
  };

  const beforeCleanup = await runAutoConnectGlobalRoute(baseDeps);
  assert.deepEqual(beforeCleanup, {
    attempted: false,
    connected: false,
    profileId: null,
    reason: 'before_orphan_cleanup'
  });
  assert.equal(connectCalls, 0);

  const beforeInit = await runAutoConnectGlobalRoute({
    ...baseDeps,
    isOrphanCleanupDone: () => true,
    isInitialized: () => false
  });
  assert.deepEqual(beforeInit, {
    attempted: false,
    connected: false,
    profileId: null,
    reason: 'not_initialized'
  });
  assert.equal(connectCalls, 0);
});

test('runAutoConnectGlobalRoute connects, syncs viewport, emits route-global, and swallows errors cleanly', async () => {
  const events = [];
  const res = await runAutoConnectGlobalRoute({
    isOrphanCleanupDone: () => true,
    isInitialized: () => true,
    getAutoConnectEnabled: () => true,
    getLastGlobalProfileId: () => 'prof-1',
    isHeadlessSmoke: () => false,
    profileExists: (id) => id === 'prof-1',
    resolveProfileSpec: async (id) => {
      events.push(`resolve:${id}`);
      return { profileId: id };
    },
    connectGlobal: async (spec) => {
      events.push(`connect:${spec.profileId}`);
      return { phase: 'connected' };
    },
    syncViewport: () => events.push('sync'),
    emitRouteGlobal: () => events.push('emit'),
    onError: () => events.push('error')
  });

  assert.deepEqual(res, {
    attempted: true,
    connected: true,
    profileId: 'prof-1',
    reason: 'connected'
  });
  assert.deepEqual(events, ['resolve:prof-1', 'connect:prof-1', 'sync', 'emit']);

  const failedErrors = [];
  const errRes = await runAutoConnectGlobalRoute({
    isOrphanCleanupDone: () => true,
    isInitialized: () => true,
    getAutoConnectEnabled: () => true,
    getLastGlobalProfileId: () => 'prof-1',
    isHeadlessSmoke: () => false,
    profileExists: () => true,
    resolveProfileSpec: async () => ({ profileId: 'prof-1' }),
    connectGlobal: async () => {
      throw new Error('handshake timeout');
    },
    syncViewport: () => {
      throw new Error('should not sync on throw');
    },
    emitRouteGlobal: () => {
      throw new Error('should not emit on throw');
    },
    onError: (err, id) => failedErrors.push({ message: err.message, id })
  });

  assert.deepEqual(errRes, {
    attempted: true,
    connected: false,
    profileId: 'prof-1',
    reason: 'connect_error'
  });
  assert.deepEqual(failedErrors, [{ message: 'handshake timeout', id: 'prof-1' }]);
});

test('last global profile id updates only on connected and clears on disconnect, matching delete, and backup import', () => {
  const store = createMemoryStore({ [AUTO_CONNECT_ROUTE_KEY]: '1' });

  recordGlobalConnectResult(store, 'prof-1', { phase: 'failed' });
  assert.equal(store.get(LAST_GLOBAL_PROFILE_ID_KEY, ''), '');

  recordGlobalConnectResult(store, 'prof-1', { phase: 'connected' });
  assert.equal(store.get(LAST_GLOBAL_PROFILE_ID_KEY, ''), 'prof-1');

  clearLastGlobalProfileOnDelete(store, 'prof-other');
  assert.equal(store.get(LAST_GLOBAL_PROFILE_ID_KEY, ''), 'prof-1');

  clearLastGlobalProfileOnDelete(store, 'prof-1');
  assert.equal(store.get(LAST_GLOBAL_PROFILE_ID_KEY, ''), '');

  recordGlobalConnectResult(store, 'prof-2', { phase: 'connected' });
  clearLastGlobalProfileOnDisconnect(store);
  assert.equal(store.get(LAST_GLOBAL_PROFILE_ID_KEY, ''), '');

  recordGlobalConnectResult(store, 'prof-3', { phase: 'connected' });
  clearLastGlobalProfileOnBackupImport(store);
  assert.equal(store.get(LAST_GLOBAL_PROFILE_ID_KEY, ''), '');
});
