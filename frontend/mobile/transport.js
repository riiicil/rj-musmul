/**
 * Mobile Companion transport layer for RJ Musmul.
 *
 * Supports:
 * - LAN / Tailscale mode: HTTP POST /rpc with Bearer token + AES-256-GCM envelope.
 * - Self-Hosted Worker mode: WebSocket with subprotocol `rjmm-relay-v1` + opaque AES-256-GCM frames.
 *
 * Security invariants:
 * - DEFAULT_RELAY_BASE_URL is empty string (zero third-party defaults).
 * - Pairing URL fragments (#t=...&k=... or #relay=...&room=...&k=...) are persisted to
 *   localStorage and immediately scrubbed via history.replaceState.
 * - Pairing URLs containing secrets are never logged.
 */

import {
  base64UrlToBytes,
  bytesToBase64Url,
  createRelayCipher,
  randomBytes
} from './aes_gcm.js';

export const STORAGE_KEY = 'rjmm_mobile_relay_conn_v1';
export const DEFAULT_RELAY_BASE_URL = '';
export const RELAY_SUBPROTOCOL = 'rjmm-relay-v1';

const ROOM_ID_RE = /^[A-Za-z0-9_-]{12,64}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const WORKER_SECRET_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,256}$/;

const IPV4_STRICT_RE = /^(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/;

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1') {
    return true;
  }
  if (!IPV4_STRICT_RE.test(h)) {
    return false;
  }
  const parts = h.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => n >= 0 && n <= 255) && parts[0] === 127;
}

function isPrivateLanOrTailscaleHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (isLoopbackHost(h)) {
    return true;
  }
  if (!IPV4_STRICT_RE.test(h)) {
    return false;
  }
  const parts = h.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  return false;
}

/**
 * Validate a LAN/Tailscale host origin URL.
 * Allows ONLY same-origin OR RFC1918 / Tailscale (100.64.0.0/10) / loopback hosts.
 * Rejects arbitrary public origins to prevent LAN Bearer token exfiltration.
 *
 * @param {string} hostUrl
 * @param {string} [sameOrigin='']
 * @returns {boolean}
 */
export function isAllowedLanHostUrl(hostUrl, sameOrigin = '') {
  const text = String(hostUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+$/i.test(text)) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return false;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    return false;
  }
  if (sameOrigin) {
    try {
      const refOrigin = new URL(sameOrigin).origin;
      if (parsed.origin === refOrigin) {
        return true;
      }
    } catch {
      // ignore invalid reference origin
    }
  }
  return isPrivateLanOrTailscaleHost(parsed.hostname);
}

/**
 * Normalize a user-supplied self-hosted Worker base URL.
 * Accepts only `https://` (or `http://127.0.0.1|localhost` for local dev),
 * strips path/query/hash, and derives `wss://` (or `ws://` for loopback dev).
 *
 * @param {string} raw
 * @returns {{ httpBase: string, wsBase: string } | null}
 */
export function normalizeRelayBaseUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  const proto = parsed.protocol.toLowerCase();
  const loopback = isLoopbackHost(parsed.hostname);

  if (proto === 'https:' || proto === 'wss:') {
    const httpBase = `https://${parsed.host}`;
    const wsBase = `wss://${parsed.host}`;
    return { httpBase, wsBase };
  }
  if ((proto === 'http:' || proto === 'ws:') && loopback) {
    const httpBase = `http://${parsed.host}`;
    const wsBase = `ws://${parsed.host}`;
    return { httpBase, wsBase };
  }
  return null;
}

function validateAesKey(keyStr) {
  if (typeof keyStr !== 'string' || !keyStr) {
    return false;
  }
  try {
    return base64UrlToBytes(keyStr).length === 32;
  } catch {
    return false;
  }
}

/**
 * Parse a pairing URL or fragment string into a validated connection config.
 *
 * Supported formats:
 * - LAN:    `http://<bindHost>:<port>/m/#t=<token>&k=<key>` (or `#t=<token>&k=<key>` with fallbackOrigin)
 * - Worker: `<workerBase>/m/#relay=<wss>&room=<room>&k=<key>[&s=<secret>]` (or `#relay=...`)
 *
 * @param {string} raw
 * @param {string} [fallbackOrigin='']
 * @returns {{ mode: 'lan', hostUrl: string, token: string, key: string } | { mode: 'worker', relayUrl: string, roomId: string, key: string, workerSecret?: string } | null}
 */
export function parsePairingFragment(raw, fallbackOrigin = '') {
  const text = String(raw || '').trim();
  if (!text) {
    return null;
  }

  let fragment = '';
  const trustedOrigin = String(fallbackOrigin || '').trim();
  let originFromUrl = trustedOrigin;
  const hashIdx = text.indexOf('#');
  if (hashIdx !== -1) {
    const before = text.slice(0, hashIdx).trim();
    fragment = text.slice(hashIdx + 1).trim();
    if (/^https?:\/\//i.test(before)) {
      try {
        originFromUrl = new URL(before).origin;
      } catch {
        // ignore invalid prefix
      }
    }
  } else if (text.includes('=')) {
    fragment = text;
  } else {
    return null;
  }

  if (!fragment) {
    return null;
  }

  const sp = new URLSearchParams(fragment);
  const key = (sp.get('k') || '').trim();
  if (!validateAesKey(key)) {
    return null;
  }

  const relayParam = (sp.get('relay') || '').trim();
  const room = (sp.get('room') || '').trim();
  if (relayParam || room) {
    const normalized = normalizeRelayBaseUrl(relayParam);
    if (!normalized || !ROOM_ID_RE.test(room)) {
      return null;
    }
    const rawSecret = (sp.get('s') || '').trim();
    if (rawSecret && !WORKER_SECRET_RE.test(rawSecret)) {
      return null;
    }
    const cfg = {
      mode: 'worker',
      relayUrl: normalized.wsBase,
      roomId: room,
      key
    };
    if (rawSecret) {
      cfg.workerSecret = rawSecret;
    }
    return cfg;
  }

  const token = (sp.get('t') || '').trim();
  const explicitHost = (sp.get('host') || '').trim().replace(/\/+$/, '');
  const hostCandidate = explicitHost || originFromUrl.replace(/\/+$/, '');
  if (token && TOKEN_RE.test(token) && isAllowedLanHostUrl(hostCandidate, trustedOrigin)) {
    return {
      mode: 'lan',
      hostUrl: hostCandidate,
      token,
      key
    };
  }

  return null;
}

export function scrubUrlFragment(env = {}) {
  const loc = env.location || (typeof window !== 'undefined' ? window.location : null);
  const hist = env.history || (typeof window !== 'undefined' ? window.history : null);
  if (!loc || !hist || typeof hist.replaceState !== 'function') {
    return false;
  }
  if (!loc.hash) {
    return false;
  }
  const cleanUrl = `${loc.pathname || '/'}${loc.search || ''}`;
  try {
    hist.replaceState(null, '', cleanUrl);
    return true;
  } catch {
    return false;
  }
}

export function saveConnection(cfg, env = {}) {
  const storage = env.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {
      // ignore private browsing quota errors
    }
  }
  scrubUrlFragment(env);
}

export function loadSavedConnection(env = {}) {
  const storage = env.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || !validateAesKey(obj.key)) {
      return null;
    }
    const loc = env.location || (typeof window !== 'undefined' ? window.location : null);
    const sameOriginRef = loc && loc.origin ? String(loc.origin) : '';
    if (
      obj.mode === 'lan' &&
      typeof obj.hostUrl === 'string' &&
      isAllowedLanHostUrl(obj.hostUrl, sameOriginRef) &&
      typeof obj.token === 'string' &&
      TOKEN_RE.test(obj.token)
    ) {
      return { mode: 'lan', hostUrl: obj.hostUrl, token: obj.token, key: obj.key };
    }
    if (
      obj.mode === 'worker' &&
      typeof obj.relayUrl === 'string' &&
      normalizeRelayBaseUrl(obj.relayUrl) &&
      typeof obj.roomId === 'string' &&
      ROOM_ID_RE.test(obj.roomId)
    ) {
      const rawSecret = typeof obj.workerSecret === 'string' ? obj.workerSecret.trim() : '';
      if (rawSecret && !WORKER_SECRET_RE.test(rawSecret)) {
        return null;
      }
      const cfg = {
        mode: 'worker',
        relayUrl: normalizeRelayBaseUrl(obj.relayUrl).wsBase,
        roomId: obj.roomId,
        key: obj.key
      };
      if (rawSecret) {
        cfg.workerSecret = rawSecret;
      }
      return cfg;
    }
  } catch {
    // ignore corrupt localStorage entry
  }
  return null;
}

export function clearConnection(env = {}) {
  const storage = env.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (storage && typeof storage.removeItem === 'function') {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  scrubUrlFragment(env);
}

/**
 * Consume pairing credentials from the current URL fragment, persist them to
 * localStorage, and scrub the URL fragment via history.replaceState.
 */
export function consumeUrlPairing(env = {}) {
  const loc = env.location || (typeof window !== 'undefined' ? window.location : null);
  if (!loc || !loc.hash || loc.hash.length < 2) {
    return null;
  }
  const href = loc.href || `${loc.origin || ''}${loc.pathname || ''}${loc.search || ''}${loc.hash}`;
  const parsed = parsePairingFragment(href, loc.origin || '');
  if (parsed) {
    saveConnection(parsed, env);
    return parsed;
  }
  // Scrub fragments that appear to carry secret parameters even if malformed
  if (/(?:^|[#&])(t|k|relay|room|s)=/i.test(loc.hash)) {
    scrubUrlFragment(env);
  }
  return null;
}

function makeRequestId() {
  return `req_${Date.now().toString(36)}_${bytesToBase64Url(randomBytes(6))}`;
}

function makeNonce() {
  return bytesToBase64Url(randomBytes(16));
}

export class MobileRelayClient {
  constructor(config, options = {}) {
    this.config = config;
    this.onStatusChange = typeof options.onStatusChange === 'function' ? options.onStatusChange : () => {};
    this.forcePureJs = Boolean(options.forcePureJs);
    this.fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.WebSocketImpl = options.WebSocketImpl || (typeof WebSocket === 'function' ? WebSocket : null);

    this.cipher = null;
    this.ws = null;
    this.pending = new Map();
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.lastRxAt = 0;
    this.destroyed = false;
    this.onWakeBound = null;

    this.status = {
      mode: config.mode,
      connected: false,
      hostOnline: false,
      latencyMs: null,
      cryptoBackend: null,
      error: null
    };
  }

  emitStatus(patch) {
    this.status = { ...this.status, ...patch };
    this.onStatusChange(this.status);
  }

  async ensureCipher() {
    if (!this.cipher) {
      this.cipher = await createRelayCipher(this.config.key, { forcePureJs: this.forcePureJs });
      this.emitStatus({ cryptoBackend: this.cipher.backend });
    }
    return this.cipher;
  }

  async connect() {
    await this.ensureCipher();
    if (this.config.mode === 'lan') {
      this.emitStatus({ connected: true, hostOnline: true, error: null });
      return;
    }
    this.attachWakeListeners();
    this.openWebSocket();
  }

  attachWakeListeners() {
    if (this.onWakeBound || typeof window === 'undefined') {
      return;
    }
    this.onWakeBound = () => {
      if (this.destroyed || this.config.mode !== 'worker') {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      const stale = this.lastRxAt > 0 && Date.now() - this.lastRxAt > 20000;
      if (!this.ws || this.ws.readyState !== 1 || stale) {
        this.forceReconnect();
      } else {
        try {
          this.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        } catch {
          this.forceReconnect();
        }
      }
    };
    window.addEventListener('online', this.onWakeBound);
    window.addEventListener('focus', this.onWakeBound);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onWakeBound);
    }
  }

  forceReconnect() {
    if (this.destroyed || this.config.mode !== 'worker') {
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    const old = this.ws;
    this.ws = null;
    if (old) {
      old.onclose = null;
      old.onerror = null;
      old.onmessage = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
    this.openWebSocket();
  }

  openWebSocket() {
    if (this.destroyed || this.config.mode !== 'worker') {
      return;
    }
    if (!this.WebSocketImpl) {
      this.emitStatus({ connected: false, hostOnline: false, error: 'WebSocket unavailable.' });
      return;
    }
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
      return;
    }

    const wsUrl = `${this.config.relayUrl}/ws?room=${encodeURIComponent(this.config.roomId)}&role=client`;
    const protocols = [RELAY_SUBPROTOCOL];
    const workerSecret =
      typeof this.config.workerSecret === 'string' ? this.config.workerSecret.trim() : '';
    if (workerSecret && WORKER_SECRET_RE.test(workerSecret)) {
      protocols.push(`secret.${workerSecret}`);
    }
    try {
      const ws = new this.WebSocketImpl(wsUrl, protocols);
      this.ws = ws;
      this.lastRxAt = Date.now();

      ws.onopen = () => {
        if (this.ws !== ws) {
          return;
        }
        this.lastRxAt = Date.now();
        this.emitStatus({ connected: true, error: null });
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
        }
        this.pingTimer = setInterval(() => {
          if (this.ws !== ws || ws.readyState !== 1) {
            return;
          }
          if (Date.now() - this.lastRxAt > 35000) {
            this.forceReconnect();
            return;
          }
          try {
            ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          } catch {
            this.forceReconnect();
          }
        }, 15000);
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws) {
          return;
        }
        this.lastRxAt = Date.now();
        void this.handleWsMessage(String(ev.data || ''));
      };

      ws.onerror = () => {
        if (this.ws !== ws) {
          return;
        }
        this.emitStatus({ error: 'Relay connection error. Retrying...' });
      };

      ws.onclose = () => {
        if (this.ws !== ws) {
          return;
        }
        this.ws = null;
        this.emitStatus({ connected: false, hostOnline: false });
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (!this.destroyed) {
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
          }
          this.reconnectTimer = setTimeout(() => this.openWebSocket(), 2500);
        }
      };
    } catch (err) {
      this.emitStatus({
        connected: false,
        hostOnline: false,
        error: err instanceof Error ? err.message : 'Unable to open WebSocket.'
      });
    }
  }

  async handleWsMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') {
      return;
    }

    if (msg.type === 'presence' || msg.type === 'pong') {
      const hostOnline = Boolean(msg.hostOnline);
      this.emitStatus({
        connected: true,
        hostOnline,
        error: hostOnline ? null : 'Desktop Musmul host is offline.'
      });
      return;
    }

    if (msg.type === 'error') {
      const errText =
        msg.message === 'host_offline'
          ? 'Desktop Musmul host is offline.'
          : String(msg.message || 'Relay returned an error.');
      if (msg.message === 'host_offline') {
        this.emitStatus({ hostOnline: false, error: errText });
        for (const [reqId, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          this.pending.delete(reqId);
          entry.reject(new Error(errText));
        }
      } else {
        this.emitStatus({ error: errText });
      }
      return;
    }

    // Raw opaque E2EE envelope: { v: 1, iv, ct }
    if (msg.v === 1 && typeof msg.iv === 'string' && typeof msg.ct === 'string' && this.cipher) {
      try {
        const resp = await this.cipher.decryptJson(msg);
        if (!resp || typeof resp !== 'object' || typeof resp.id !== 'string') {
          return;
        }
        const entry = this.pending.get(resp.id);
        if (!entry) {
          return;
        }
        clearTimeout(entry.timer);
        this.pending.delete(resp.id);
        if (resp.ok) {
          entry.resolve(resp.result);
        } else {
          entry.reject(new Error(String(resp.error || 'Desktop RPC failed.')));
        }
      } catch {
        // Ignore frames encrypted for other paired devices or invalid frames
      }
    }
  }

  async rpc(method, params = {}, timeoutMs = 20000) {
    const cipher = await this.ensureCipher();
    const id = makeRequestId();
    const started = Date.now();
    const payload = {
      id,
      ts: started,
      nonce: makeNonce(),
      method,
      params
    };
    const envelope = await cipher.encryptJson(payload);

    if (this.config.mode === 'lan') {
      if (!this.fetchImpl) {
        throw new Error('Fetch API unavailable.');
      }
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = setTimeout(() => ctrl?.abort(), timeoutMs);
      try {
        const res = await this.fetchImpl(`${this.config.hostUrl}/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.token}`
          },
          body: JSON.stringify(envelope),
          signal: ctrl?.signal
        });
        clearTimeout(timer);

        if (res.status === 401) {
          const msg = 'Pairing token revoked or invalid. Re-pair from desktop.';
          this.emitStatus({ connected: false, hostOnline: false, error: msg });
          throw new Error(msg);
        }
        if (res.status === 429) {
          throw new Error('Rate limited by desktop host. Please wait.');
        }
        if (res.status === 413) {
          throw new Error('Request payload exceeds 64 KiB limit.');
        }
        if (res.status === 421) {
          throw new Error('Host header rejected by desktop listener.');
        }

        const data = await res.json().catch(() => null);
        if (!res.ok) {
          const errCode = data && typeof data.error === 'string' ? data.error : `HTTP ${res.status}`;
          throw new Error(`Desktop error: ${errCode}`);
        }

        const resp = await cipher.decryptJson(data);
        if (!resp || resp.id !== id) {
          throw new Error('Mismatched encrypted response ID.');
        }
        const latencyMs = Math.max(1, Date.now() - started);
        this.emitStatus({ connected: true, hostOnline: true, latencyMs, error: null });
        if (!resp.ok) {
          throw new Error(String(resp.error || 'Desktop RPC failed.'));
        }
        return resp.result;
      } catch (err) {
        clearTimeout(timer);
        const msg =
          err && err.name === 'AbortError'
            ? 'Request timed out. Verify LAN or Tailscale connectivity.'
            : err instanceof Error
              ? err.message
              : 'Failed to reach desktop host.';
        this.emitStatus({ connected: false, hostOnline: false, error: msg });
        throw new Error(msg);
      }
    }

    // Worker WebSocket mode
    if (!this.ws || this.ws.readyState !== 1) {
      this.openWebSocket();
      throw new Error('Connecting to relay worker. Retry shortly.');
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Remote response timed out. Confirm desktop host is online.'));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (result) => {
          this.emitStatus({
            connected: true,
            hostOnline: true,
            latencyMs: Math.max(1, Date.now() - started),
            error: null
          });
          resolve(result);
        },
        reject,
        timer
      });

      try {
        this.ws.send(JSON.stringify(envelope));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error('Failed to send relay frame.'));
      }
    });
  }

  destroy() {
    this.destroyed = true;
    if (this.onWakeBound && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onWakeBound);
      window.removeEventListener('focus', this.onWakeBound);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this.onWakeBound);
      }
      this.onWakeBound = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Connection closed.'));
    }
    this.pending.clear();
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
  }
}
