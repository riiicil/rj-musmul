// Muse direct gateway protocol constants and signal classification.
// Single place to adjust hosts, paths, node ID, timeouts, and error classification regexes.

/** Lightweight same-origin page hosting the gateway client bundle (no Muse UI or app scripts). */
export const GW_PAGE_URL = 'https://muse.ai/robots.txt';
/** Expected origin for all requests issued from the gateway page. */
export const GW_ORIGIN = new URL(GW_PAGE_URL).origin;
/** Gateway host whose proxy resolution must never be DIRECT when routing through VPN/proxy. */
export const GW_PROXY_CHECK_URL = 'https://hatch.metaaivm.com/';
/** Stable node ID sent with each chat turn. */
export const GW_NODE_ID = 'rj-musmul';
/** History fetch limit per conversation read. */
export const GW_HISTORY_LIMIT = 200;
/** Number of recent sessions read when checking terminal turn status. */
export const GW_SESSION_LIST_LIMIT = 50;
/** Timeout for a history or session-list JSON call. */
export const GW_JSON_TIMEOUT_MS = 30_000;
/** Timeout for one connect() cycle (wake wait + socket + handshake + retry). */
export const GW_CONNECT_TIMEOUT_MS = 240_000;
/** Overall timeout for downloading a single file over the tunnel. */
export const GW_FETCH_TIMEOUT_MS = 5 * 60_000;
/** Concurrent streamed downloads per gateway page. */
export const GW_FETCH_PARALLEL = 2;
/** Timeout while waiting for a download's HTTP response head. */
export const GW_FILE_HEAD_TIMEOUT_MS = 60_000;
/** Per-chunk wait while pulling streamed file bytes. */
export const GW_FILE_PIECE_WAIT_MS = 20_000;
/** Polling cadence between main and the gateway page while turns are active. */
export const GW_POLL_MS = 1_000;
/** History fallback interval while waiting for completion events. */
export const GW_HISTORY_FALLBACK_MS = 20_000;

export type GatewaySignal = 'anomaly' | 'checkpoint' | 'needs_login' | 'quota' | 'daemon_startup';

const ANOMALY =
  /unusual (activity|traffic|behaviou?r)|suspicious|temporarily (blocked|restricted|locked|limited|suspended)|account (has been |is |was )?(restricted|locked|suspended|disabled|banned)|automated (behaviou?r|requests|activity|queries)|we(?:'|\u2019)ve (restricted|limited|blocked)/i;
const CHECKPOINT = /checkpoint|muse is disconnected|verify (your|that it(?:'|\u2019)?s you)|confirm (your|it(?:'|\u2019)s) (identity|you)|security check/i;
const DAEMON_STARTUP = /daemon startup|not available until daemon/i;
const LOGIN = /log ?in again|sign ?in again|session (has )?expired|not (logged|signed) in|unauthori[sz]ed|authentication required/i;
const QUOTA = /rate.?limit|too many requests|usage limit|limit (has been )?reached|out of (credits|quota)|quota exceeded/i;

/**
 * Maps a Muse HTTP status or error payload into a lifecycle signal.
 * Anomaly and checkpoint text patterns take precedence over status codes.
 */
export function classifyGatewaySignal(status: number | null, code: string | null, message: string | null): GatewaySignal | null {
  const text = `${code ?? ''} ${message ?? ''}`;
  if (ANOMALY.test(text)) return 'anomaly';
  if (CHECKPOINT.test(text)) return 'checkpoint';
  if (DAEMON_STARTUP.test(text)) return 'daemon_startup';
  if (status === 429 || QUOTA.test(text)) return 'quota';
  if (status === 401 || status === 403 || LOGIN.test(text)) return 'needs_login';
  return null;
}

/** Returns true when Chromium proxy resolution contains DIRECT or an empty entry (unproxied egress). */
export function isDirect(resolved: string): boolean {
  return resolved
    .split(';')
    .map((s) => s.trim().toUpperCase())
    .some((s) => s === 'DIRECT' || s === '');
}
