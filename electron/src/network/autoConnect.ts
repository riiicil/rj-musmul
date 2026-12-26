export interface AutoConnectDecisionInput {
  autoConnectEnabled: boolean;
  lastGlobalProfileId: string | null | undefined;
  headlessSmoke: boolean;
  profileExists: (profileId: string) => boolean;
}

export interface AutoConnectDecision {
  shouldConnect: boolean;
  profileId: string | null;
  reason: 'ok' | 'disabled' | 'headless_smoke' | 'missing_profile_id' | 'profile_not_found';
}

export function shouldAutoConnectGlobalRoute(input: AutoConnectDecisionInput): AutoConnectDecision {
  if (input.headlessSmoke) {
    return { shouldConnect: false, profileId: null, reason: 'headless_smoke' };
  }
  if (!input.autoConnectEnabled) {
    return { shouldConnect: false, profileId: null, reason: 'disabled' };
  }
  const profileId = String(input.lastGlobalProfileId ?? '').trim();
  if (!profileId) {
    return { shouldConnect: false, profileId: null, reason: 'missing_profile_id' };
  }
  if (!input.profileExists(profileId)) {
    return { shouldConnect: false, profileId: null, reason: 'profile_not_found' };
  }
  return { shouldConnect: true, profileId, reason: 'ok' };
}

export interface RunAutoConnectDeps<TSpec, TStatus> {
  isOrphanCleanupDone: () => boolean;
  isInitialized: () => boolean;
  getAutoConnectEnabled: () => boolean;
  getLastGlobalProfileId: () => string;
  isHeadlessSmoke: () => boolean;
  profileExists: (profileId: string) => boolean;
  resolveProfileSpec: (profileId: string) => Promise<TSpec>;
  connectGlobal: (spec: TSpec) => Promise<TStatus>;
  syncViewport: () => void;
  emitRouteGlobal: () => void;
  onError: (err: unknown, profileId: string) => void;
}

export interface RunAutoConnectResult {
  attempted: boolean;
  connected: boolean;
  profileId: string | null;
  reason:
    | AutoConnectDecision['reason']
    | 'before_orphan_cleanup'
    | 'not_initialized'
    | 'connect_error'
    | 'connected'
    | 'not_connected';
}

function isConnectedStatus(status: unknown): boolean {
  return Boolean(
    status && typeof status === 'object' && (status as { phase?: unknown }).phase === 'connected'
  );
}

export async function runAutoConnectGlobalRoute<TSpec, TStatus>(
  deps: RunAutoConnectDeps<TSpec, TStatus>
): Promise<RunAutoConnectResult> {
  if (!deps.isOrphanCleanupDone()) {
    return {
      attempted: false,
      connected: false,
      profileId: null,
      reason: 'before_orphan_cleanup'
    };
  }
  if (!deps.isInitialized()) {
    return {
      attempted: false,
      connected: false,
      profileId: null,
      reason: 'not_initialized'
    };
  }

  const decision = shouldAutoConnectGlobalRoute({
    autoConnectEnabled: deps.getAutoConnectEnabled(),
    lastGlobalProfileId: deps.getLastGlobalProfileId(),
    headlessSmoke: deps.isHeadlessSmoke(),
    profileExists: deps.profileExists
  });

  if (!decision.shouldConnect || !decision.profileId) {
    return {
      attempted: false,
      connected: false,
      profileId: null,
      reason: decision.reason
    };
  }

  const profileId = decision.profileId;
  try {
    const spec = await deps.resolveProfileSpec(profileId);
    const status = await deps.connectGlobal(spec);
    deps.syncViewport();
    deps.emitRouteGlobal();
    const connected = isConnectedStatus(status);
    return {
      attempted: true,
      connected,
      profileId,
      reason: connected ? 'connected' : 'not_connected'
    };
  } catch (err) {
    deps.onError(err, profileId);
    return {
      attempted: true,
      connected: false,
      profileId,
      reason: 'connect_error'
    };
  }
}

export interface AutoConnectSettingsStore {
  get(key: string, fallback?: string): string;
  set(key: string, value: string): void;
}

export const AUTO_CONNECT_ROUTE_KEY = 'auto_connect_route';
export const LAST_GLOBAL_PROFILE_ID_KEY = 'last_global_profile_id';

export function recordGlobalConnectResult(
  store: AutoConnectSettingsStore,
  profileId: string,
  status: { phase?: string } | null | undefined
): void {
  if (status?.phase === 'connected') {
    store.set(LAST_GLOBAL_PROFILE_ID_KEY, profileId);
  }
}

export function clearLastGlobalProfileOnDisconnect(store: AutoConnectSettingsStore): void {
  store.set(LAST_GLOBAL_PROFILE_ID_KEY, '');
}

export function clearLastGlobalProfileOnDelete(
  store: AutoConnectSettingsStore,
  deletedProfileId: string
): void {
  if (store.get(LAST_GLOBAL_PROFILE_ID_KEY, '') === deletedProfileId) {
    store.set(LAST_GLOBAL_PROFILE_ID_KEY, '');
  }
}

export function clearLastGlobalProfileOnBackupImport(store: AutoConnectSettingsStore): void {
  store.set(LAST_GLOBAL_PROFILE_ID_KEY, '');
}
