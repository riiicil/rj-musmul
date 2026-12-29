/**
 * RJ Musmul E2EE Mobile Companion Relay (Cloudflare Worker + Durable Objects)
 *
 * Security model:
 * - Zero plaintext visibility: desktop host and mobile clients encrypt every RPC
 *   payload locally using AES-256-GCM (AAD: "rjmm-relay-v1") with the 32-byte key
 *   shared out-of-band via QR URL fragment (#relay=...&room=...&k=...).
 * - Host authenticates via WebSocket subprotocol `['rjmm-relay-v1', 'auth.<hostToken>']`
 *   (never query string). First host registration persists SHA-256(hostToken) in
 *   Durable Object storage; subsequent host connections compare hashes in constant time.
 * - Zero wildcard CORS headers.
 */

export const RELAY_SUBPROTOCOL = 'rjmm-relay-v1';
export const MAX_FRAME_BYTES = 64 * 1024;
export const MAX_CLIENTS_PER_ROOM = 16;
export const RATE_WINDOW_MS = 10_000;
export const RATE_MAX_FRAMES = 180;

const ROOM_ID_RE = /^[A-Za-z0-9_-]{12,64}$/;
const HOST_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'";

const SECURITY_HEADERS = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY'
};

function buildCsp(url) {
  if (!url) {
    return CONTENT_SECURITY_POLICY;
  }
  const wsProto = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsOrigin = `${wsProto}//${url.host}`;
  return `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' ${wsOrigin}; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'`;
}

function isAllowedWsOrigin(request, url) {
  const rawOrigin = request.headers.get('Origin');
  if (!rawOrigin || !rawOrigin.trim()) {
    // Allow non-browser / Electron WebSocket clients that omit Origin.
    return true;
  }
  try {
    return new URL(rawOrigin.trim()).origin === url.origin;
  } catch {
    return false;
  }
}

async function verifyRelaySecret(request, env) {
  const configured = typeof env?.RELAY_SECRET === 'string' ? env.RELAY_SECRET : '';
  if (!configured) {
    return true;
  }
  const headerSecret = (request.headers.get('X-Relay-Secret') || '').trim();
  const protocols = parseSubprotocols(request.headers.get('Sec-WebSocket-Protocol'));
  const protoEntry = protocols.find((p) => p.startsWith('secret.'));
  const protoSecret = protoEntry ? protoEntry.slice('secret.'.length).trim() : '';
  const candidate = headerSecret || protoSecret;
  if (!candidate) {
    return false;
  }
  const [candHash, expectedHash] = await Promise.all([
    sha256Hex(candidate),
    sha256Hex(configured)
  ]);
  return constantTimeEqual(candHash, expectedHash);
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function sha256Hex(str) {
  const bytes = textEncoder.encode(String(str));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseSubprotocols(headerValue) {
  if (!headerValue) {
    return [];
  }
  return String(headerValue)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const ALLOWED_PWA_FILES = new Set([
  '/index.html',
  '/app.js',
  '/transport.js',
  '/aes_gcm.js',
  '/styles.css',
  '/manifest.webmanifest',
  '/sw.js',
  '/icon.png',
  '/fonts/inter-var.woff2',
  '/fonts/jetbrains-mono-var.woff2'
]);

function hasUnsafePath(rawUrl, pathname) {
  const rawStr = String(rawUrl || '');
  if (/(?:%2e%2e|%2f|%5c|\.\.|\\|\0)/i.test(rawStr)) {
    return true;
  }
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return true;
  }
  const segments = decoded.split('/');
  return segments.some((seg) => seg === '..');
}

function withSecurityHeaders(response, url) {
  const headers = new Headers(response.headers);
  headers.delete('Access-Control-Allow-Origin');
  headers.set('Content-Security-Policy', buildCsp(url));
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (k === 'Content-Security-Policy') {
      continue;
    }
    if (!headers.has(k)) {
      headers.set(k, v);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function serveStaticPwa(request, env, url) {
  if (!env?.ASSETS || typeof env.ASSETS.fetch !== 'function') {
    return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: SECURITY_HEADERS });
  }
  if (hasUnsafePath(request.url, url.pathname)) {
    return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS });
  }

  if (url.pathname === '/m') {
    return new Response(null, {
      status: 302,
      headers: { Location: '/m/', ...SECURITY_HEADERS }
    });
  }

  const assetUrl = new URL(url.toString());
  if (url.pathname === '/m/' || url.pathname === '/') {
    assetUrl.pathname = '/index.html';
  } else if (url.pathname.startsWith('/m/')) {
    assetUrl.pathname = url.pathname.slice(2);
  }

  if (!ALLOWED_PWA_FILES.has(assetUrl.pathname)) {
    return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS });
  }

  const assetReq = new Request(assetUrl.toString(), {
    method: request.method,
    headers: request.headers
  });
  const res = await env.ASSETS.fetch(assetReq);
  return withSecurityHeaders(res, url);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405, headers: SECURITY_HEADERS });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          service: 'rj-musmul-relay',
          version: 1,
          protocol: RELAY_SUBPROTOCOL
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...SECURITY_HEADERS
          }
        }
      );
    }

    if (url.pathname === '/ws') {
      const room = (url.searchParams.get('room') || '').trim();
      const role = (url.searchParams.get('role') || 'client').trim();
      if (!ROOM_ID_RE.test(room)) {
        return new Response('Invalid room id', { status: 400, headers: SECURITY_HEADERS });
      }
      if (role !== 'host' && role !== 'client') {
        return new Response('Invalid role', { status: 400, headers: SECURITY_HEADERS });
      }
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade', {
          status: 426,
          headers: SECURITY_HEADERS
        });
      }
      if (!isAllowedWsOrigin(request, url)) {
        return new Response('Forbidden: cross-origin WebSocket rejected', {
          status: 403,
          headers: SECURITY_HEADERS
        });
      }
      if (!(await verifyRelaySecret(request, env))) {
        return new Response('Forbidden: invalid relay secret', {
          status: 403,
          headers: SECURITY_HEADERS
        });
      }
      const id = env.RELAY_ROOM.idFromName(room);
      const stub = env.RELAY_ROOM.get(id);
      return stub.fetch(request);
    }

    return serveStaticPwa(request, env, url);
  }
};

export class RelayRoom {
  constructor(state) {
    this.state = state;
    this.rateCounters = new WeakMap();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'client';
    const protocols = parseSubprotocols(request.headers.get('Sec-WebSocket-Protocol'));
    let responseProtocol = null;

    if (role === 'host') {
      // Host token MUST arrive via subprotocol `auth.<token>` (never query string).
      const authProto = protocols.find((p) => p.startsWith('auth.'));
      const token = authProto ? authProto.slice('auth.'.length).trim() : '';
      if (!HOST_TOKEN_RE.test(token)) {
        return new Response('Forbidden: valid host auth subprotocol required', {
          status: 403,
          headers: SECURITY_HEADERS
        });
      }

      const tokenHash = await sha256Hex(token);
      const storedHash = await this.state.storage.get('hostTokenHash');
      if (storedHash) {
        if (!constantTimeEqual(tokenHash, storedHash)) {
          return new Response('Forbidden: invalid host token', {
            status: 403,
            headers: SECURITY_HEADERS
          });
        }
      } else {
        await this.state.storage.put('hostTokenHash', tokenHash);
      }

      responseProtocol = RELAY_SUBPROTOCOL;
    } else {
      const existingClients = this.state.getWebSockets('client');
      if (existingClients.length >= MAX_CLIENTS_PER_ROOM) {
        return new Response('Too many client connections in room', {
          status: 429,
          headers: SECURITY_HEADERS
        });
      }
      if (protocols.includes(RELAY_SUBPROTOCOL)) {
        responseProtocol = RELAY_SUBPROTOCOL;
      }
    }

    const pair = new WebSocketPair();
    const [clientSide, serverSide] = Object.values(pair);

    if (role === 'host') {
      for (const oldHost of this.state.getWebSockets('host')) {
        try {
          oldHost.close(1000, 'replaced_by_new_host');
        } catch {
          // ignore
        }
      }
    }

    this.state.acceptWebSocket(serverSide, [role]);

    const hosts = this.state.getWebSockets('host');
    const clients = this.state.getWebSockets('client');

    this.safeSend(serverSide, {
      type: 'presence',
      hostOnline: hosts.length > 0,
      clients: clients.length
    });

    if (role === 'host') {
      for (const c of clients) {
        this.safeSend(c, { type: 'presence', hostOnline: true, clients: clients.length });
      }
    } else {
      for (const h of hosts) {
        this.safeSend(h, { type: 'presence', hostOnline: true, clients: clients.length });
      }
    }

    const upgradeHeaders = responseProtocol
      ? { 'Sec-WebSocket-Protocol': responseProtocol }
      : undefined;
    return new Response(null, { status: 101, webSocket: clientSide, headers: upgradeHeaders });
  }

  async webSocketMessage(ws, message) {
    let raw = '';
    let byteLen = 0;
    if (typeof message === 'string') {
      raw = message;
      byteLen = textEncoder.encode(message).byteLength;
    } else if (message instanceof ArrayBuffer) {
      byteLen = message.byteLength;
      if (byteLen <= MAX_FRAME_BYTES) {
        raw = textDecoder.decode(new Uint8Array(message));
      }
    } else if (ArrayBuffer.isView(message)) {
      byteLen = message.byteLength;
      if (byteLen <= MAX_FRAME_BYTES) {
        raw = textDecoder.decode(message);
      }
    } else {
      return;
    }

    if (byteLen > MAX_FRAME_BYTES) {
      this.safeSend(ws, { type: 'error', message: 'frame_too_large' });
      return;
    }

    const now = Date.now();
    let bucket = this.rateCounters.get(ws);
    if (!bucket || now - bucket.start >= RATE_WINDOW_MS) {
      bucket = { start: now, count: 0 };
      this.rateCounters.set(ws, bucket);
    }
    bucket.count += 1;
    if (bucket.count > RATE_MAX_FRAMES) {
      this.safeSend(ws, { type: 'error', message: 'rate_limited' });
      return;
    }

    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    const tags = this.state.getTags(ws);
    const role = tags.includes('host') ? 'host' : 'client';
    const hosts = this.state.getWebSockets('host');
    const clients = this.state.getWebSockets('client');

    if (parsed && parsed.type === 'ping') {
      this.safeSend(ws, {
        type: 'pong',
        hostOnline: hosts.length > 0,
        clients: clients.length,
        ts: Date.now()
      });
      return;
    }

    // Route opaque E2EE envelopes between desktop host and mobile clients
    if (role === 'client') {
      if (hosts.length === 0) {
        this.safeSend(ws, {
          type: 'error',
          id: parsed && typeof parsed.id === 'string' ? parsed.id : null,
          message: 'host_offline'
        });
        return;
      }
      for (const h of hosts) {
        try {
          h.send(raw);
        } catch {
          // ignore closed socket
        }
      }
    } else {
      for (const c of clients) {
        try {
          c.send(raw);
        } catch {
          // ignore closed socket
        }
      }
    }
  }

  async webSocketClose(ws) {
    this.broadcastPresence(ws);
  }

  async webSocketError(ws) {
    this.broadcastPresence(ws);
  }

  broadcastPresence(closingWs) {
    const hosts = this.state.getWebSockets('host').filter((s) => s !== closingWs);
    const clients = this.state.getWebSockets('client').filter((s) => s !== closingWs);
    const payload = {
      type: 'presence',
      hostOnline: hosts.length > 0,
      clients: clients.length
    };
    for (const h of hosts) {
      this.safeSend(h, payload);
    }
    for (const c of clients) {
      this.safeSend(c, payload);
    }
  }

  safeSend(ws, obj) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {
      // ignore closed socket
    }
  }
}
