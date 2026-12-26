// Shared interpreter for Muse's `vm_state` field returned by GET /api/session.
// Used uniformly by GatewayClient and session checks so both apply the exact same rules.

/** A missing state is treated as running (older responses); this is what a wake loop waits for. */
export function vmRunning(state: unknown): boolean {
  return typeof state !== 'string' || state === '' || /^(running|live|ready)$/i.test(state);
}

/**
 * Whether to attempt connecting directly before sending a wake request: running states, a missing state, or UNKNOWN.
 * Muse frequently reports `UNKNOWN` for machines that accept a WebSocket immediately; if the socket fails,
 * `connect()` still performs one wake + retry cycle.
 */
export function vmConnectFirst(state: unknown): boolean {
  return vmRunning(state) || (typeof state === 'string' && state.toUpperCase() === 'UNKNOWN');
}

/** Muse disconnected the account itself ("Muse is disconnected"); waking never brings it back. */
export function vmDisabled(state: unknown): boolean {
  return typeof state === 'string' && state.toUpperCase() === 'DISABLED';
}
