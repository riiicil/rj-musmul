import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ShimDocument } from './_dom_shim.mjs';

import {
  base64UrlToBytes,
  bytesToBase64Url,
  createRelayCipher,
  decryptAesGcmPure,
  encryptAesGcmPure,
  RELAY_AAD_BYTES,
  RELAY_AAD_TEXT
} from '../../frontend/mobile/aes_gcm.js';
import {
  consumeUrlPairing,
  DEFAULT_RELAY_BASE_URL,
  loadSavedConnection,
  MobileRelayClient,
  normalizeRelayBaseUrl,
  parsePairingFragment
} from '../../frontend/mobile/transport.js';
import workerDefault, {
  MAX_CLIENTS_PER_ROOM,
  MAX_FRAME_BYTES,
  RATE_MAX_FRAMES,
  RELAY_SUBPROTOCOL,
  RelayRoom
} from '../../relay-worker/src/worker.js';

function nodeEncryptAes256Gcm(keyBytes, ivBytes, plainBytes, aadBytes = RELAY_AAD_BYTES) {
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBytes, ivBytes);
  cipher.setAAD(aadBytes);
  const ct = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
  const tag = cipher.getAuthTag();
  return new Uint8Array(Buffer.concat([ct, tag]));
}

function nodeDecryptAes256Gcm(keyBytes, ivBytes, ctAndTagBytes, aadBytes = RELAY_AAD_BYTES) {
  const ct = ctAndTagBytes.subarray(0, ctAndTagBytes.length - 16);
  const tag = ctAndTagBytes.subarray(ctAndTagBytes.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBytes, ivBytes);
  decipher.setAAD(aadBytes);
  decipher.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([decipher.update(ct), decipher.final()]));
}

test('Pure-JS AES-256-GCM interoperates bit-for-bit with Node node:crypto across vectors and tamper checks', async () => {
  const key = new Uint8Array(crypto.randomBytes(32));
  const vectors = [
    new Uint8Array(0),
    new Uint8Array([0x42]),
    new TextEncoder().encode('15-byte-payload'),
    new TextEncoder().encode('16-byte-payload!'),
    new TextEncoder().encode('17-byte-payload!!'),
    new TextEncoder().encode(
      JSON.stringify({
        id: 'req_1',
        ts: 1735390000000,
        nonce: 'abc123456789',
        method: 'groupChat.send',
        params: { chatId: 'grp-1', text: 'Hello world - UTF8 café 日本語' }
      })
    ),
    new Uint8Array(crypto.randomBytes(4099))
  ];

  for (const plain of vectors) {
    const iv = new Uint8Array(crypto.randomBytes(12));

    // Pure-JS encrypt -> Node decrypt & exact byte match with Node encrypt
    const jsCtTag = encryptAesGcmPure(key, iv, plain, RELAY_AAD_BYTES);
    const nodeCtTag = nodeEncryptAes256Gcm(key, iv, plain, RELAY_AAD_BYTES);
    assert.deepEqual(jsCtTag, nodeCtTag, 'Pure-JS ciphertext+tag must match Node node:crypto');
    const nodeDec = nodeDecryptAes256Gcm(key, iv, jsCtTag, RELAY_AAD_BYTES);
    assert.deepEqual(nodeDec, plain);

    // Node encrypt -> Pure-JS decrypt
    const jsDec = decryptAesGcmPure(key, iv, nodeCtTag, RELAY_AAD_BYTES);
    assert.deepEqual(jsDec, plain);
  }

  // Tamper checks (AAD mismatch, ciphertext flip, tag flip, IV flip, wrong key)
  const iv = new Uint8Array(crypto.randomBytes(12));
  const plain = new TextEncoder().encode('{"id":"tamper","ok":true}');
  const ctTag = encryptAesGcmPure(key, iv, plain, RELAY_AAD_BYTES);

  assert.throws(
    () => decryptAesGcmPure(key, iv, ctTag, new TextEncoder().encode('wrong-aad')),
    /authentication failed/i
  );

  const flippedCt = new Uint8Array(ctTag);
  flippedCt[0] ^= 0x01;
  assert.throws(() => decryptAesGcmPure(key, iv, flippedCt, RELAY_AAD_BYTES), /authentication failed/i);

  const flippedTag = new Uint8Array(ctTag);
  flippedTag[flippedTag.length - 1] ^= 0x80;
  assert.throws(() => decryptAesGcmPure(key, iv, flippedTag, RELAY_AAD_BYTES), /authentication failed/i);

  const flippedIv = new Uint8Array(iv);
  flippedIv[0] ^= 0x04;
  assert.throws(() => decryptAesGcmPure(key, flippedIv, ctTag, RELAY_AAD_BYTES), /authentication failed/i);

  const wrongKey = new Uint8Array(key);
  wrongKey[31] ^= 0x01;
  assert.throws(() => decryptAesGcmPure(wrongKey, iv, ctTag, RELAY_AAD_BYTES), /authentication failed/i);

  // Envelope-level interop between forcePureJs and WebCrypto (and Node)
  const keyB64 = bytesToBase64Url(key);
  const pureCipher = await createRelayCipher(keyB64, { forcePureJs: true });
  const webCipher = await createRelayCipher(keyB64, { forcePureJs: false });
  assert.equal(pureCipher.backend, 'pure-js');

  const reqObj = { id: 'r1', ts: Date.now(), nonce: 'nonce_123456', method: 'ping', params: {} };
  const envFromPure = await pureCipher.encryptJson(reqObj);
  assert.equal(envFromPure.v, 1);
  assert.equal(base64UrlToBytes(envFromPure.iv).length, 12);
  assert.deepEqual(await webCipher.decryptJson(envFromPure), reqObj);

  const envFromWeb = await webCipher.encryptJson({ id: 'r1', ok: true, result: { pong: true } });
  assert.deepEqual(await pureCipher.decryptJson(envFromWeb), {
    id: 'r1',
    ok: true,
    result: { pong: true }
  });
  // Verify Node decrypts Web/Pure envelope directly with AAD = "rjmm-relay-v1"
  const rawNodePlain = nodeDecryptAes256Gcm(
    key,
    base64UrlToBytes(envFromPure.iv),
    base64UrlToBytes(envFromPure.ct),
    new TextEncoder().encode(RELAY_AAD_TEXT)
  );
  assert.deepEqual(JSON.parse(new TextDecoder().decode(rawNodePlain)), reqObj);
});

test('URL fragment parsing, normalizeRelayBaseUrl, history.replaceState scrubbing, and zero third-party defaults', async () => {
  assert.equal(DEFAULT_RELAY_BASE_URL, '');

  // Ensure forbidden third-party string appears nowhere in mobile PWA, worker, or settings files
  const filesToScan = [
    'frontend/mobile/index.html',
    'frontend/mobile/app.js',
    'frontend/mobile/transport.js',
    'frontend/mobile/aes_gcm.js',
    'frontend/mobile/styles.css',
    'frontend/mobile/manifest.webmanifest',
    'frontend/mobile/sw.js',
    'relay-worker/src/worker.js',
    'relay-worker/wrangler.toml',
    'relay-worker/README.md',
    'frontend/pages/settings.js',
    'frontend/services/ipc_bridge.js'
  ];
  const forbiddenThirdPartyHost = ['muse', 'switcher', '.org'].join('');
  for (const rel of filesToScan) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.equal(
      content.toLowerCase().includes(forbiddenThirdPartyHost),
      false,
      `Found forbidden URL in ${rel}`
    );
  }

  // normalizeRelayBaseUrl rules
  assert.deepEqual(normalizeRelayBaseUrl('https://my-relay.workers.dev/m/path?foo=1#bar'), {
    httpBase: 'https://my-relay.workers.dev',
    wsBase: 'wss://my-relay.workers.dev'
  });
  assert.deepEqual(normalizeRelayBaseUrl('http://127.0.0.1:8787/test'), {
    httpBase: 'http://127.0.0.1:8787',
    wsBase: 'ws://127.0.0.1:8787'
  });
  assert.deepEqual(normalizeRelayBaseUrl('http://localhost:8787/'), {
    httpBase: 'http://localhost:8787',
    wsBase: 'ws://localhost:8787'
  });
  assert.equal(normalizeRelayBaseUrl('http://example.com'), null);
  assert.equal(normalizeRelayBaseUrl('https://user:pass@example.com'), null);
  assert.equal(normalizeRelayBaseUrl('javascript:alert(1)'), null);

  const key = bytesToBase64Url(new Uint8Array(crypto.randomBytes(32)));
  const token = bytesToBase64Url(new Uint8Array(crypto.randomBytes(32)));
  const room = bytesToBase64Url(new Uint8Array(crypto.randomBytes(18))); // 24 base64url chars

  // LAN fragment parse + localStorage persist + history.replaceState scrub
  const storageMap = new Map();
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };
  const replacedUrls = [];
  const lanLoc = {
    origin: 'http://192.168.1.44:18422',
    pathname: '/m/',
    search: '',
    hash: `#t=${token}&k=${key}`,
    href: `http://192.168.1.44:18422/m/#t=${token}&k=${key}`
  };
  const hist = {
    replaceState: (_state, _title, url) => {
      replacedUrls.push(url);
      lanLoc.hash = '';
    }
  };

  const lanCfg = consumeUrlPairing({ location: lanLoc, history: hist, storage });
  assert.deepEqual(lanCfg, {
    mode: 'lan',
    hostUrl: 'http://192.168.1.44:18422',
    token,
    key
  });
  assert.deepEqual(replacedUrls, ['/m/']);
  assert.deepEqual(loadSavedConnection({ storage }), lanCfg);

  // Worker fragment parse + history.replaceState scrub
  const workerReplaced = [];
  const workerLoc = {
    origin: 'https://relay.example.workers.dev',
    pathname: '/m/',
    search: '',
    hash: `#relay=${encodeURIComponent('wss://relay.example.workers.dev')}&room=${room}&k=${key}`,
    href: `https://relay.example.workers.dev/m/#relay=${encodeURIComponent('wss://relay.example.workers.dev')}&room=${room}&k=${key}`
  };
  const workerHist = {
    replaceState: (_s, _t, url) => {
      workerReplaced.push(url);
      workerLoc.hash = '';
    }
  };
  const workerCfg = consumeUrlPairing({ location: workerLoc, history: workerHist, storage });
  assert.deepEqual(workerCfg, {
    mode: 'worker',
    relayUrl: 'wss://relay.example.workers.dev',
    roomId: room,
    key
  });
  assert.deepEqual(workerReplaced, ['/m/']);
  assert.deepEqual(loadSavedConnection({ storage }), workerCfg);

  // Malformed key rejected
  assert.equal(parsePairingFragment(`http://127.0.0.1:18422/m/#t=${token}&k=short`), null);

  // M-07: Full pasted-URL regression — explicitHost MUST be validated against trusted fallbackOrigin,
  // never against the untrusted pasted URL prefix (originFromUrl).
  assert.equal(
    parsePairingFragment(
      `https://evil.example/m/#t=${token}&k=${key}&host=https://evil.example`,
      'http://192.168.1.44:18422'
    ),
    null,
    'Cross-origin pasted URL with matching &host= must be rejected'
  );
  assert.equal(
    parsePairingFragment(
      `https://evil.example/m/#t=${token}&k=${key}`,
      'http://192.168.1.44:18422'
    ),
    null,
    'Cross-origin pasted URL without &host= must be rejected'
  );
  assert.equal(
    parsePairingFragment(`https://evil.example/m/#t=${token}&k=${key}`, ''),
    null,
    'Public pasted URL with empty fallbackOrigin must be rejected'
  );
  assert.deepEqual(
    parsePairingFragment(
      `https://host.tailnet.ts.net/m/#t=${token}&k=${key}&host=https://host.tailnet.ts.net`,
      'https://host.tailnet.ts.net'
    ),
    {
      mode: 'lan',
      hostUrl: 'https://host.tailnet.ts.net',
      token,
      key
    }
  );
  assert.deepEqual(
    parsePairingFragment(
      `http://192.168.1.44:18422/m/#t=${token}&k=${key}&host=http://192.168.1.44:18422`,
      'http://127.0.0.1:18422'
    ),
    {
      mode: 'lan',
      hostUrl: 'http://192.168.1.44:18422',
      token,
      key
    }
  );

  // M-23: Optional Worker relay secret (`s`) parsing, persistence, and WebSocket subprotocol wiring
  const workerSecret = 'relay_secret-ABC123_xyz';
  const workerSecretReplaced = [];
  const workerSecretLoc = {
    origin: 'https://relay.example.workers.dev',
    pathname: '/m/',
    search: '',
    hash: `#relay=${encodeURIComponent('wss://relay.example.workers.dev')}&room=${room}&k=${key}&s=${encodeURIComponent(workerSecret)}`,
    href: `https://relay.example.workers.dev/m/#relay=${encodeURIComponent('wss://relay.example.workers.dev')}&room=${room}&k=${key}&s=${encodeURIComponent(workerSecret)}`
  };
  const workerSecretHist = {
    replaceState: (_s, _t, url) => {
      workerSecretReplaced.push(url);
      workerSecretLoc.hash = '';
    }
  };
  const workerSecretCfg = consumeUrlPairing({
    location: workerSecretLoc,
    history: workerSecretHist,
    storage
  });
  assert.deepEqual(workerSecretCfg, {
    mode: 'worker',
    relayUrl: 'wss://relay.example.workers.dev',
    roomId: room,
    key,
    workerSecret
  });
  assert.deepEqual(workerSecretReplaced, ['/m/']);
  assert.deepEqual(loadSavedConnection({ storage }), workerSecretCfg);

  // Reject secret containing invalid RFC 6455 subprotocol token chars (comma, whitespace, separator)
  assert.equal(
    parsePairingFragment(
      `#relay=${encodeURIComponent('wss://relay.example.workers.dev')}&room=${room}&k=${key}&s=${encodeURIComponent('bad,auth.injected')}`
    ),
    null
  );
  assert.equal(
    parsePairingFragment(
      `#relay=${encodeURIComponent('wss://relay.example.workers.dev')}&room=${room}&k=${key}&s=${encodeURIComponent('bad secret')}`
    ),
    null
  );
  assert.equal(
    parsePairingFragment(
      `#relay=${encodeURIComponent('wss://relay.example.workers.dev')}&room=${room}&k=${key}&s=${encodeURIComponent('bad=secret')}`
    ),
    null
  );

  // Verify WebSocket subprotocols with and without workerSecret + M-60 offline message wording
  const wsCalls = [];
  class FakeWebSocket {
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.readyState = 1;
      wsCalls.push({ url, protocols, instance: this });
    }
    send() {}
    close() {
      this.readyState = 3;
    }
  }

  const statusesWithSecret = [];
  const wsClientWithSecret = new MobileRelayClient(workerSecretCfg, {
    forcePureJs: true,
    WebSocketImpl: FakeWebSocket,
    onStatusChange: (s) => statusesWithSecret.push({ ...s })
  });
  await wsClientWithSecret.connect();
  assert.deepEqual(wsCalls[0].protocols, ['rjmm-relay-v1', `secret.${workerSecret}`]);

  // M-60: Verify offline messaging says "Desktop Musmul host is offline." (no "RJ Musmul")
  await wsClientWithSecret.handleWsMessage(JSON.stringify({ type: 'presence', hostOnline: false }));
  assert.equal(
    statusesWithSecret[statusesWithSecret.length - 1].error,
    'Desktop Musmul host is offline.'
  );
  await wsClientWithSecret.handleWsMessage(
    JSON.stringify({ type: 'error', message: 'host_offline' })
  );
  assert.equal(
    statusesWithSecret[statusesWithSecret.length - 1].error,
    'Desktop Musmul host is offline.'
  );
  wsClientWithSecret.destroy();

  const wsClientNoSecret = new MobileRelayClient(workerCfg, {
    forcePureJs: true,
    WebSocketImpl: FakeWebSocket
  });
  await wsClientNoSecret.connect();
  assert.deepEqual(wsCalls[1].protocols, ['rjmm-relay-v1']);
  wsClientNoSecret.destroy();

  const transportSrc = fs.readFileSync(path.resolve('frontend/mobile/transport.js'), 'utf8');
  assert.equal(transportSrc.includes('Desktop RJ Musmul host is offline.'), false);

  // LAN MobileRelayClient E2EE RPC round-trip with pure-JS AES-GCM against Node crypto host
  const rawKey = base64UrlToBytes(key);
  let capturedAuth = '';
  let capturedReq = null;
  const mockFetch = async (url, init) => {
    assert.equal(url, 'http://192.168.1.44:18422/rpc');
    capturedAuth = init.headers.Authorization;
    const reqEnv = JSON.parse(init.body);
    assert.equal(reqEnv.v, 1);
    const plainBytes = nodeDecryptAes256Gcm(
      rawKey,
      base64UrlToBytes(reqEnv.iv),
      base64UrlToBytes(reqEnv.ct),
      RELAY_AAD_BYTES
    );
    capturedReq = JSON.parse(new TextDecoder().decode(plainBytes));
    const resPlain = new TextEncoder().encode(
      JSON.stringify({ id: capturedReq.id, ok: true, result: { pong: true, version: '0.1.0-dev.0' } })
    );
    const resIv = new Uint8Array(crypto.randomBytes(12));
    const resCtTag = nodeEncryptAes256Gcm(rawKey, resIv, resPlain, RELAY_AAD_BYTES);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        v: 1,
        iv: bytesToBase64Url(resIv),
        ct: bytesToBase64Url(resCtTag)
      })
    };
  };

  const client = new MobileRelayClient(lanCfg, { forcePureJs: true, fetchImpl: mockFetch });
  await client.connect();
  const res = await client.rpc('ping', {});
  assert.equal(capturedAuth, `Bearer ${token}`);
  assert.equal(capturedReq.method, 'ping');
  assert.ok(typeof capturedReq.nonce === 'string' && capturedReq.nonce.length >= 16);
  assert.ok(Math.abs(Date.now() - capturedReq.ts) < 5000);
  assert.deepEqual(res, { pong: true, version: '0.1.0-dev.0' });
  client.destroy();
});

// ------------------------------------------------------------------ Cloudflare Worker & RelayRoom DO tests

function makeFakeWebSocketPair() {
  const sentByClient = [];
  const sentByServer = [];
  const clientSide = {
    closed: false,
    closeCode: null,
    closeReason: null,
    sent: sentByClient,
    send: (data) => sentByClient.push(data),
    close: (code, reason) => {
      clientSide.closed = true;
      clientSide.closeCode = code;
      clientSide.closeReason = reason;
    }
  };
  const serverSide = {
    closed: false,
    closeCode: null,
    closeReason: null,
    sent: sentByServer,
    send: (data) => sentByServer.push(data),
    close: (code, reason) => {
      serverSide.closed = true;
      serverSide.closeCode = code;
      serverSide.closeReason = reason;
    }
  };
  return { 0: clientSide, 1: serverSide };
}

function makeMockDurableState() {
  const storageMap = new Map();
  const sockets = [];
  const tagMap = new Map();
  return {
    storageMap,
    storage: {
      get: async (k) => storageMap.get(k),
      put: async (k, v) => {
        storageMap.set(k, v);
      }
    },
    acceptWebSocket: (ws, tags) => {
      sockets.push(ws);
      tagMap.set(ws, tags);
    },
    getWebSockets: (tag) => {
      return sockets.filter((ws) => !ws.closed && (!tag || (tagMap.get(ws) || []).includes(tag)));
    },
    getTags: (ws) => tagMap.get(ws) || []
  };
}

test('Cloudflare Worker RelayRoom enforces SHA-256 host auth, subprotocol echo, 64 KiB cap, 16-client limit, 180/10s rate limit, and zero wildcard CORS', async () => {
  const prevWsPair = globalThis.WebSocketPair;
  const prevResponse = globalThis.Response;

  // Node's undici Response rejects status 101; wrap Response in test to allow 101 WebSocket upgrades like Cloudflare Workers
  class WorkerResponse {
    constructor(body, init = {}) {
      this.body = body;
      this.status = init.status ?? 200;
      this.statusText = init.statusText ?? '';
      this.headers = new Headers(init.headers || {});
      this.webSocket = init.webSocket ?? null;
    }
    async text() {
      return this.body == null ? '' : String(this.body);
    }
    async json() {
      return JSON.parse(await this.text());
    }
  }

  globalThis.WebSocketPair = function WebSocketPair() {
    return makeFakeWebSocketPair();
  };
  globalThis.Response = WorkerResponse;

  try {
    // 1. /health returns 200 JSON with zero wildcard CORS
    const healthRes = await workerDefault.fetch(new Request('https://relay.example.workers.dev/health'), {});
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('Access-Control-Allow-Origin'), null);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, 'rj-musmul-relay');

    // 2. /m/ and /m/app.js route cleanly to env.ASSETS without wildcard CORS; path traversal returns 404
    const assetFetches = [];
    const envWithAssets = {
      ASSETS: {
        fetch: async (req) => {
          assetFetches.push(new URL(req.url).pathname);
          return new WorkerResponse('ok', {
            status: 200,
            headers: { 'Access-Control-Allow-Origin': '*' }
          });
        }
      }
    };
    const pwaIndexRes = await workerDefault.fetch(
      new Request('https://relay.example.workers.dev/m/'),
      envWithAssets
    );
    assert.equal(pwaIndexRes.status, 200);
    assert.equal(pwaIndexRes.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(assetFetches[0], '/index.html');

    const pwaJsRes = await workerDefault.fetch(
      new Request('https://relay.example.workers.dev/m/app.js'),
      envWithAssets
    );
    assert.equal(pwaJsRes.status, 200);
    assert.equal(assetFetches[1], '/app.js');

    const traversalRes = await workerDefault.fetch(
      new Request('https://relay.example.workers.dev/m/%2e%2e/secret.txt'),
      envWithAssets
    );
    assert.equal(traversalRes.status, 404);

    // 3. RelayRoom host authentication via Sec-WebSocket-Protocol (rejects query-string ?token=)
    const state = makeMockDurableState();
    const room = new RelayRoom(state);
    const hostToken = 'HostToken_0123456789ABCDEF_secret';

    const queryTokenRes = await room.fetch(
      new Request(`https://relay.example.workers.dev/ws?room=room_12345678901234567890&role=host&token=${hostToken}`, {
        headers: { Upgrade: 'websocket' }
      })
    );
    assert.equal(queryTokenRes.status, 403);
    assert.equal(queryTokenRes.headers.get('Access-Control-Allow-Origin'), null);

    // First host registration succeeds, stores SHA-256 hash (not raw token), echoes rjmm-relay-v1
    const host1Res = await room.fetch(
      new Request('https://relay.example.workers.dev/ws?room=room_12345678901234567890&role=host', {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, auth.${hostToken}`
        }
      })
    );
    assert.equal(host1Res.status, 101);
    assert.equal(host1Res.headers.get('Sec-WebSocket-Protocol'), RELAY_SUBPROTOCOL);
    const expectedHash = crypto.createHash('sha256').update(hostToken).digest('hex');
    assert.equal(state.storageMap.get('hostTokenHash'), expectedHash);
    assert.notEqual(state.storageMap.get('hostTokenHash'), hostToken);

    // Wrong host token is rejected 403
    const badHostRes = await room.fetch(
      new Request('https://relay.example.workers.dev/ws?room=room_12345678901234567890&role=host', {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, auth.WrongToken_0123456789ABCDEF`
        }
      })
    );
    assert.equal(badHostRes.status, 403);

    // Valid host reconnect replaces old host socket
    const firstHostWs = state.getWebSockets('host')[0];
    const host2Res = await room.fetch(
      new Request('https://relay.example.workers.dev/ws?room=room_12345678901234567890&role=host', {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, auth.${hostToken}`
        }
      })
    );
    assert.equal(host2Res.status, 101);
    assert.equal(firstHostWs.closed, true);
    const activeHostWs = state.getWebSockets('host')[0];

    // 4. Client cap: allow 16 clients, reject 17th with 429
    for (let i = 0; i < MAX_CLIENTS_PER_ROOM; i += 1) {
      const cRes = await room.fetch(
        new Request('https://relay.example.workers.dev/ws?room=room_12345678901234567890&role=client', {
          headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': RELAY_SUBPROTOCOL }
        })
      );
      assert.equal(cRes.status, 101);
      assert.equal(cRes.headers.get('Sec-WebSocket-Protocol'), RELAY_SUBPROTOCOL);
    }
    const overflowRes = await room.fetch(
      new Request('https://relay.example.workers.dev/ws?room=room_12345678901234567890&role=client', {
        headers: { Upgrade: 'websocket' }
      })
    );
    assert.equal(overflowRes.status, 429);
    assert.equal(overflowRes.headers.get('Access-Control-Allow-Origin'), null);

    // 5. Opaque E2EE frame forwarding + 64 KiB frame cap
    const clientWs = state.getWebSockets('client')[0];
    const hostSentBefore = activeHostWs.sent.length;
    const opaqueFrame = JSON.stringify({ v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'BBBBBBBBBBBBBBBBBBBBBB' });
    await room.webSocketMessage(clientWs, opaqueFrame);
    assert.equal(activeHostWs.sent.length, hostSentBefore + 1);
    assert.equal(activeHostWs.sent[activeHostWs.sent.length - 1], opaqueFrame);

    const oversized = 'x'.repeat(MAX_FRAME_BYTES + 1);
    const hostBeforeBig = activeHostWs.sent.length;
    await room.webSocketMessage(clientWs, oversized);
    assert.equal(activeHostWs.sent.length, hostBeforeBig);
    assert.equal(JSON.parse(clientWs.sent[clientWs.sent.length - 1]).message, 'frame_too_large');

    // 6. Rate limit: 180 frames / 10s allowed, 181st rejected with rate_limited
    const rateClientWs = state.getWebSockets('client')[1];
    const pingFrame = JSON.stringify({ type: 'ping' });
    for (let i = 0; i < RATE_MAX_FRAMES; i += 1) {
      await room.webSocketMessage(rateClientWs, pingFrame);
    }
    assert.equal(JSON.parse(rateClientWs.sent[rateClientWs.sent.length - 1]).type, 'pong');
    await room.webSocketMessage(rateClientWs, pingFrame);
    assert.equal(JSON.parse(rateClientWs.sent[rateClientWs.sent.length - 1]).message, 'rate_limited');
  } finally {
    globalThis.WebSocketPair = prevWsPair;
    globalThis.Response = prevResponse;
  }
});

// ------------------------------------------------------------------ Phase 4.4 Mobile Companion PWA tests

test('P4M-01, P4M-02, P4M-06: Mobile PWA mounts shell/composer once, handles hashchange, renders pending states, a11y, fonts, manifest, and 401 Re-pair', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevLocalStorage = globalThis.localStorage;
  const prevTimers = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval
  };

  // Static checks: manifest matches icon.png (256x256), offline fonts, sw precache, index.html noscript, favicon removed
  const mobileDir = path.resolve('frontend/mobile');
  const iconBuf = fs.readFileSync(path.join(mobileDir, 'icon.png'));
  const iconW = iconBuf.readUInt32BE(16);
  const iconH = iconBuf.readUInt32BE(20);
  const manifest = JSON.parse(fs.readFileSync(path.join(mobileDir, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, 'Musmul Companion');
  assert.equal(manifest.short_name, 'Musmul');
  assert.equal(manifest.icons[0].sizes, `${iconW}x${iconH}`);

  assert.equal(fs.existsSync(path.join(mobileDir, 'favicon.ico')), false);
  assert.equal(fs.existsSync(path.join(mobileDir, 'fonts', 'inter-var.woff2')), true);
  assert.equal(fs.existsSync(path.join(mobileDir, 'fonts', 'jetbrains-mono-var.woff2')), true);

  const indexHtml = fs.readFileSync(path.join(mobileDir, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('<noscript>'));
  assert.equal(indexHtml.includes('favicon.ico'), false);

  const stylesCss = fs.readFileSync(path.join(mobileDir, 'styles.css'), 'utf8');
  assert.ok(stylesCss.includes("font-family: 'Inter'"));
  assert.ok(stylesCss.includes("url('./fonts/inter-var.woff2')"));
  assert.ok(stylesCss.includes("font-family: 'JetBrains Mono'"));
  assert.ok(stylesCss.includes("url('./fonts/jetbrains-mono-var.woff2')"));
  assert.ok(stylesCss.includes('0 0 0 3px rgba(7, 145, 131, 0.22)'));
  assert.match(stylesCss, /\.m-btn\s*\{[^}]*min-height:\s*44px/);
  assert.match(stylesCss, /\.m-btn--icon\s*\{[^}]*min-width:\s*44px/);
  assert.match(stylesCss, /\.m-composer-input\s*\{[^}]*min-height:\s*44px/);
  // M-36: [hidden] and .m-badge[hidden] hide idle Running badge; .m-thread-title truncates cleanly
  assert.match(stylesCss, /\[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
  assert.match(stylesCss, /\.m-badge\[hidden\]\s*\{[^}]*display:\s*none/);
  assert.match(
    stylesCss,
    /\.m-thread-title\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap/
  );

  const swJs = fs.readFileSync(path.join(mobileDir, 'sw.js'), 'utf8');
  assert.ok(swJs.includes('./fonts/inter-var.woff2'));
  assert.ok(swJs.includes('./fonts/jetbrains-mono-var.woff2'));

  // Worker allows serving bundled fonts
  const fontFetches = [];
  const envFonts = {
    ASSETS: {
      fetch: async (req) => {
        fontFetches.push(new URL(req.url).pathname);
        return new Response('woff2', { status: 200 });
      }
    }
  };
  const interRes = await workerDefault.fetch(
    new Request('https://relay.example.workers.dev/m/fonts/inter-var.woff2'),
    envFonts
  );
  assert.equal(interRes.status, 200);
  const jbRes = await workerDefault.fetch(
    new Request('https://relay.example.workers.dev/m/fonts/jetbrains-mono-var.woff2'),
    envFonts
  );
  assert.equal(jbRes.status, 200);
  assert.deepEqual(fontFetches, ['/fonts/inter-var.woff2', '/fonts/jetbrains-mono-var.woff2']);

  // Live DOM-shim test for P4M-01, P4M-02, and P4M-06
  const doc = new ShimDocument();
  doc.body.innerHTML = `<div id="app"></div>`;

  const storageMap = new Map();
  const fakeStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };

  const intervals = [];
  const winListeners = new Map();
  const replacedUrls = [];
  const key = bytesToBase64Url(new Uint8Array(crypto.randomBytes(32)));
  const rawKey = base64UrlToBytes(key);
  const token = bytesToBase64Url(new Uint8Array(crypto.randomBytes(32)));
  const locationObj = {
    origin: 'http://192.168.1.44:18422',
    pathname: '/m/',
    search: '',
    hash: '',
    get href() {
      return `${this.origin}${this.pathname}${this.search}${this.hash}`;
    }
  };

  let fail401 = false;
  let msgList = [
    {
      id: 'm1',
      seq: 1,
      role: 'user',
      senderAlias: 'You',
      content: 'Review launch plan',
      status: 'done',
      errorMessage: null,
      createdAt: 1735390000000
    },
    {
      id: 'm2',
      seq: 2,
      role: 'assistant',
      senderAlias: 'Arch',
      content: '',
      status: 'queued',
      errorMessage: null,
      createdAt: 1735390001000
    },
    {
      id: 'm3',
      seq: 3,
      role: 'assistant',
      senderAlias: 'Ops',
      content: '',
      status: 'running',
      errorMessage: null,
      createdAt: 1735390002000
    }
  ];

  const fakeFetch = async (_url, init) => {
    if (fail401) {
      return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) };
    }
    const reqEnv = JSON.parse(init.body);
    const plainBytes = nodeDecryptAes256Gcm(
      rawKey,
      base64UrlToBytes(reqEnv.iv),
      base64UrlToBytes(reqEnv.ct),
      RELAY_AAD_BYTES
    );
    const req = JSON.parse(new TextDecoder().decode(plainBytes));
    let result = {};
    if (req.method === 'ping') {
      result = { pong: true, ts: Date.now(), version: '0.1.0-dev.0' };
    } else if (req.method === 'status') {
      result = {
        version: '0.1.0-dev.0',
        accountCount: 2,
        route: { phase: 'off', label: 'Blocked', exitIp: null, countryHint: null }
      };
    } else if (req.method === 'accounts.list') {
      result = {
        accounts: [
          { id: 'a1', name: 'Alpha', routeMode: 'global_vpn', routeOpen: true, sleeping: false },
          { id: 'a2', name: 'Beta', routeMode: 'account_proxy', routeOpen: false, sleeping: false }
        ]
      };
    } else if (req.method === 'groupChat.list') {
      result = {
        chats: [
          {
            id: 'gc-1',
            name: 'Ops Room',
            mode: 'a2a_relay',
            memberCount: 2,
            messageCount: msgList.length,
            running: true,
            lastMessageAt: 1735390002000
          }
        ]
      };
    } else if (req.method === 'groupChat.messages') {
      result = {
        chatId: 'gc-1',
        name: 'Ops Room',
        mode: 'a2a_relay',
        running: true,
        messages: msgList
      };
    }
    const resPlain = new TextEncoder().encode(JSON.stringify({ id: req.id, ok: true, result }));
    const resIv = new Uint8Array(crypto.randomBytes(12));
    const resCtTag = nodeEncryptAes256Gcm(rawKey, resIv, resPlain, RELAY_AAD_BYTES);
    return {
      ok: true,
      status: 200,
      json: async () => ({ v: 1, iv: bytesToBase64Url(resIv), ct: bytesToBase64Url(resCtTag) })
    };
  };

  globalThis.document = doc;
  globalThis.localStorage = fakeStorage;
  globalThis.fetch = fakeFetch;
  globalThis.setInterval = (fn) => {
    intervals.push(fn);
    return intervals.length;
  };
  globalThis.clearInterval = () => {};
  globalThis.window = {
    isSecureContext: false,
    location: locationObj,
    history: {
      replaceState: (_s, _t, url) => {
        replacedUrls.push(url);
        locationObj.hash = '';
      }
    },
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => winListeners.get(type)?.delete(fn)
  };

  try {
    const appMod = await import('../../frontend/mobile/app.js');

    // Pure helpers
    assert.equal(appMod.formatEnumLabel('off', { off: 'Off' }), 'Off');
    assert.equal(appMod.formatEnumLabel('global_vpn', { global_vpn: 'Global VPN' }), 'Global VPN');
    assert.equal(appMod.formatEnumLabel('a2a_relay', { a2a_relay: 'A2A Relay' }), 'A2A Relay');
    assert.equal(appMod.isAuthFailureError('Pairing token revoked or invalid. Re-pair from desktop.'), true);
    assert.equal(appMod.resolvePendingMessageText({ role: 'assistant', status: 'queued', content: '' }), 'Queued...');
    assert.equal(appMod.resolvePendingMessageText({ role: 'assistant', status: 'running', content: '' }), 'Thinking...');

    // Initial boot shows pairing screen with single h1, label, width/height, Musmul branding
    await appMod.bootMobileApp();
    assert.equal(doc.querySelectorAll('h1').length, 1);
    assert.ok(doc.body.textContent.includes('Pair with Musmul'));
    assert.equal(doc.body.textContent.includes('RJ Musmul'), false);
    assert.ok(doc.querySelector('label[for="mPairInput"]'));
    const brandImg = doc.querySelector('.m-brand-icon');
    assert.equal(brandImg.getAttribute('width'), '24');
    assert.equal(brandImg.getAttribute('height'), '24');

    // P4M-02: same-origin hashchange pairs & scrubs location.hash
    locationObj.hash = `#t=${token}&k=${key}`;
    for (const fn of winListeners.get('hashchange') || []) {
      fn({});
    }
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(locationObj.hash, '');
    assert.equal(replacedUrls[replacedUrls.length - 1], '/m/');

    // Status tab: clarified Blocked/Off phase ("Idle (Blocked)"), no duplicate Ping button, aria-current="page"
    assert.equal(doc.querySelectorAll('h1').length, 1);
    assert.equal(doc.querySelector('[data-nav-tab="status"]').getAttribute('aria-current'), 'page');
    assert.equal(doc.body.textContent.includes('Ping'), false);
    assert.ok(doc.getElementById('mStatusKvList').textContent.includes('Idle (Blocked)'));

    // Accounts tab: human labels ("Global VPN", "Account Proxy")
    doc.querySelector('[data-nav-tab="accounts"]').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(doc.getElementById('mAccountsList').textContent.includes('Global VPN'));
    assert.ok(doc.getElementById('mAccountsList').textContent.includes('Account Proxy'));
    assert.equal(doc.getElementById('mAccountsList').textContent.includes('global_vpn'), false);

    // Group Chat list -> human label "A2A Relay" -> open thread
    doc.querySelector('[data-nav-tab="chats"]').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(doc.getElementById('mChatsList').textContent.includes('A2A Relay'));
    doc.querySelector('.m-row--clickable').click();
    await new Promise((r) => setTimeout(r, 30));

    // Pending assistant bubbles render Queued... / Thinking...
    const threadText = doc.getElementById('mThreadMessages').textContent;
    assert.ok(threadText.includes('Queued...'));
    assert.ok(threadText.includes('Thinking...'));

    // P4M-01: polling preserves composer DOM identity, focus, draft text, and scrollTop
    const composerBefore = doc.getElementById('mComposerInput');
    assert.ok(doc.querySelector('label[for="mComposerInput"]'));
    composerBefore.focus();
    composerBefore.value = 'Draft mid-typing';
    composerBefore.dispatchEvent({ type: 'input' });
    const mainEl = doc.getElementById('mMain');
    mainEl.scrollHeight = 900;
    mainEl.clientHeight = 300;
    mainEl.scrollTop = 140;

    msgList = [
      ...msgList.slice(0, 2),
      { ...msgList[2], content: 'Ops update arrived', status: 'done' },
      {
        id: 'm4',
        seq: 4,
        role: 'assistant',
        senderAlias: 'Arch',
        content: 'Follow-up ready',
        status: 'done',
        errorMessage: null,
        createdAt: 1735390003000
      }
    ];
    // Run the registered polling callback
    intervals[intervals.length - 1]();
    await new Promise((r) => setTimeout(r, 35));

    const composerAfter = doc.getElementById('mComposerInput');
    assert.equal(composerAfter, composerBefore, 'Polling must NOT recreate composer input');
    assert.equal(doc.activeElement, composerBefore, 'Polling must preserve composer focus');
    assert.equal(composerAfter.value, 'Draft mid-typing', 'Polling must preserve draft text');
    assert.equal(mainEl.scrollTop, 140, 'Polling must preserve user scrollTop when scrolled up');
    assert.ok(doc.getElementById('mThreadMessages').textContent.includes('Follow-up ready'));
    assert.ok(doc.getElementById('mThreadMessages').textContent.includes('Ops update arrived'));

    // P4M-06: 401 reveals Re-pair CTA in role="alert" banner and clicking returns to pairing screen
    fail401 = true;
    intervals[intervals.length - 1]();
    await new Promise((r) => setTimeout(r, 35));
    const banner = doc.getElementById('mErrorBanner');
    assert.equal(banner.getAttribute('role'), 'alert');
    assert.equal(banner.hidden, false);
    const repairBtn = doc.getElementById('mRepairBtn');
    assert.equal(repairBtn.hidden, false);
    repairBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(doc.getElementById('mPairInput'));
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
    globalThis.localStorage = prevLocalStorage;
    globalThis.setInterval = prevTimers.setInterval;
    globalThis.clearInterval = prevTimers.clearInterval;
  }
});

test('M-36, M-37, M-41: Idle thread hides Running badge, list rows patch in place, slow Chat A never overwrites Chat B, and IME guard blocks composing Enter', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevLocalStorage = globalThis.localStorage;
  const prevTimers = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval
  };

  const doc = new ShimDocument();
  doc.body.innerHTML = `<div id="app"></div>`;

  const storageMap = new Map();
  const fakeStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };

  const intervals = [];
  const key = bytesToBase64Url(new Uint8Array(crypto.randomBytes(32)));
  const rawKey = base64UrlToBytes(key);
  const token = bytesToBase64Url(new Uint8Array(crypto.randomBytes(32)));
  const locationObj = {
    origin: 'http://192.168.1.44:18422',
    pathname: '/m/',
    search: '',
    hash: `#t=${token}&k=${key}`,
    get href() {
      return `${this.origin}${this.pathname}${this.search}${this.hash}`;
    }
  };

  let accountsData = [
    { id: 'acc-1', name: 'Alpha', routeMode: 'global_vpn', routeOpen: true, sleeping: false },
    { id: 'acc-2', name: 'Beta', routeMode: 'account_proxy', routeOpen: false, sleeping: false }
  ];
  let chatsData = [
    {
      id: 'chat-a',
      name: 'Chat A With A Very Long Title That Must Truncate Cleanly On Mobile',
      mode: 'parallel',
      memberCount: 2,
      messageCount: 1,
      running: false,
      lastMessageAt: 1735390001000
    },
    {
      id: 'chat-b',
      name: 'Chat B Idle Empty Room',
      mode: 'sequential',
      memberCount: 1,
      messageCount: 0,
      running: false,
      lastMessageAt: 1735390002000
    }
  ];

  let releaseSlowChatA = null;
  let holdChatA = false;
  const sentMessages = [];

  const encryptResp = (id, result) => {
    const resPlain = new TextEncoder().encode(JSON.stringify({ id, ok: true, result }));
    const resIv = new Uint8Array(crypto.randomBytes(12));
    const resCtTag = nodeEncryptAes256Gcm(rawKey, resIv, resPlain, RELAY_AAD_BYTES);
    return {
      ok: true,
      status: 200,
      json: async () => ({ v: 1, iv: bytesToBase64Url(resIv), ct: bytesToBase64Url(resCtTag) })
    };
  };

  const fakeFetch = async (_url, init) => {
    const reqEnv = JSON.parse(init.body);
    const plainBytes = nodeDecryptAes256Gcm(
      rawKey,
      base64UrlToBytes(reqEnv.iv),
      base64UrlToBytes(reqEnv.ct),
      RELAY_AAD_BYTES
    );
    const req = JSON.parse(new TextDecoder().decode(plainBytes));
    if (req.method === 'ping') {
      return encryptResp(req.id, { pong: true, ts: Date.now(), version: '0.1.0-dev.0' });
    }
    if (req.method === 'status') {
      return encryptResp(req.id, {
        version: '0.1.0-dev.0',
        accountCount: accountsData.length,
        route: { phase: 'connected', label: 'JP-01', exitIp: '10.0.0.1', countryHint: 'JP' }
      });
    }
    if (req.method === 'accounts.list') {
      return encryptResp(req.id, { accounts: accountsData });
    }
    if (req.method === 'groupChat.list') {
      return encryptResp(req.id, { chats: chatsData });
    }
    if (req.method === 'groupChat.messages') {
      if (req.params?.chatId === 'chat-a') {
        if (holdChatA) {
          await new Promise((resolve) => {
            releaseSlowChatA = resolve;
          });
        }
        return encryptResp(req.id, {
          chatId: 'chat-a',
          name: 'Chat A Slow Stale Response',
          mode: 'parallel',
          running: true,
          messages: [
            {
              id: 'ma-1',
              seq: 1,
              role: 'assistant',
              senderAlias: 'StaleBot',
              content: 'Stale Chat A payload',
              status: 'done',
              errorMessage: null,
              createdAt: 1735390001000
            }
          ]
        });
      }
      return encryptResp(req.id, {
        chatId: 'chat-b',
        name: 'Chat B Idle Empty Room',
        mode: 'sequential',
        running: false,
        messages: []
      });
    }
    if (req.method === 'groupChat.send') {
      sentMessages.push({ chatId: req.params?.chatId, text: req.params?.text });
      return encryptResp(req.id, { ok: true });
    }
    return encryptResp(req.id, {});
  };

  globalThis.document = doc;
  globalThis.localStorage = fakeStorage;
  globalThis.fetch = fakeFetch;
  globalThis.setInterval = (fn) => {
    intervals.push(fn);
    return intervals.length;
  };
  globalThis.clearInterval = () => {};
  globalThis.window = {
    isSecureContext: false,
    location: locationObj,
    history: {
      replaceState: () => {
        locationObj.hash = '';
      }
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  try {
    const appMod = await import('../../frontend/mobile/app.js');
    await appMod.bootMobileApp();
    await new Promise((r) => setTimeout(r, 30));

    // M-37 (Accounts list): polling patches rows in place by ID instead of wiping innerHTML
    doc.querySelector('[data-nav-tab="accounts"]').click();
    await new Promise((r) => setTimeout(r, 30));
    const accRowBefore = doc.querySelector('[data-account-id="acc-1"]');
    assert.ok(accRowBefore);
    assert.ok(accRowBefore.textContent.includes('Open'));

    accountsData = [
      { id: 'acc-1', name: 'Alpha Updated', routeMode: 'global_vpn', routeOpen: false, sleeping: true },
      { id: 'acc-2', name: 'Beta', routeMode: 'account_proxy', routeOpen: true, sleeping: false }
    ];
    intervals[intervals.length - 1]();
    await new Promise((r) => setTimeout(r, 30));

    const accRowAfter = doc.querySelector('[data-account-id="acc-1"]');
    assert.equal(accRowAfter, accRowBefore, 'Accounts polling must reuse existing row DOM node');
    assert.ok(accRowAfter.textContent.includes('Alpha Updated'));
    assert.ok(accRowAfter.textContent.includes('Sleeping'));

    // M-37 (Chats list): polling patches buttons in place and preserves focus
    doc.querySelector('[data-nav-tab="chats"]').click();
    await new Promise((r) => setTimeout(r, 30));
    const chatABtnBefore = doc.querySelector('[data-chat-id="chat-a"]');
    const chatBBtnBefore = doc.querySelector('[data-chat-id="chat-b"]');
    assert.ok(chatABtnBefore && chatBBtnBefore);
    chatBBtnBefore.focus();

    chatsData = [
      { ...chatsData[0], messageCount: 5, running: true },
      { ...chatsData[1], messageCount: 0, running: false }
    ];
    intervals[intervals.length - 1]();
    await new Promise((r) => setTimeout(r, 30));

    const chatABtnAfter = doc.querySelector('[data-chat-id="chat-a"]');
    const chatBBtnAfter = doc.querySelector('[data-chat-id="chat-b"]');
    assert.equal(chatABtnAfter, chatABtnBefore, 'Chats polling must reuse existing button DOM node');
    assert.equal(chatBBtnAfter, chatBBtnBefore, 'Chats polling must reuse second button DOM node');
    assert.equal(doc.activeElement, chatBBtnBefore, 'Chats polling must preserve focused chat row');
    assert.ok(chatABtnAfter.textContent.includes('5 msgs'));
    assert.ok(chatABtnAfter.textContent.includes('Running'));

    // M-37 (Stale response guard) + M-36 (Idle 0-message thread hides Running badge + .m-thread-title)
    holdChatA = true;
    chatABtnAfter.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(typeof releaseSlowChatA === 'function', 'Chat A request should be in flight');

    // Navigate back and open Chat B before Chat A resolves
    doc.getElementById('mThreadBackBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    doc.querySelector('[data-chat-id="chat-b"]').click();
    await new Promise((r) => setTimeout(r, 30));

    const threadTitle = doc.getElementById('mThreadTitle');
    const runningBadge = doc.getElementById('mThreadRunningBadge');
    assert.equal(threadTitle.classList.contains('m-thread-title'), true);
    assert.equal(threadTitle.textContent, 'Chat B Idle Empty Room');
    assert.equal(runningBadge.hidden, true, 'Idle 0-message thread must keep Running badge hidden');
    assert.ok(doc.getElementById('mThreadMessages').textContent.includes('No messages yet.'));

    // Now resolve the slow Chat A response -> MUST be dropped and NOT overwrite Chat B
    releaseSlowChatA();
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(threadTitle.textContent, 'Chat B Idle Empty Room');
    assert.equal(runningBadge.hidden, true);
    assert.equal(doc.getElementById('mThreadMessages').textContent.includes('Stale Chat A payload'), false);

    // M-41: IME composing Enter / keyCode 229 must NOT submit composer; normal Enter MUST submit
    const composerInput = doc.getElementById('mComposerInput');
    composerInput.value = 'Composing Japanese text';
    composerInput.dispatchEvent({ type: 'input' });

    let preventedComposing = false;
    composerInput.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      isComposing: true,
      preventDefault: () => {
        preventedComposing = true;
      }
    });
    let prevented229 = false;
    composerInput.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      keyCode: 229,
      preventDefault: () => {
        prevented229 = true;
      }
    });
    let preventedCtrlComposing = false;
    composerInput.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      ctrlKey: true,
      isComposing: true,
      preventDefault: () => {
        preventedCtrlComposing = true;
      }
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(preventedComposing, false);
    assert.equal(prevented229, false);
    assert.equal(preventedCtrlComposing, false);
    assert.equal(sentMessages.length, 0, 'IME composing Enter must not send message');

    // Normal Enter sends
    let preventedNormal = false;
    composerInput.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      isComposing: false,
      keyCode: 13,
      preventDefault: () => {
        preventedNormal = true;
      }
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(preventedNormal, true);
    assert.deepEqual(sentMessages, [{ chatId: 'chat-b', text: 'Composing Japanese text' }]);

    // Clean disconnect so module state returns to idle
    doc.getElementById('mDisconnectBtn').click();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
    globalThis.localStorage = prevLocalStorage;
    globalThis.setInterval = prevTimers.setInterval;
    globalThis.clearInterval = prevTimers.clearInterval;
  }
});

// ------------------------------------------------------------------ Desktop Connect Mobile Relay UI tests

test('Connect Mobile Relay tab renders off-by-default controls, CustomSelect, Pair QR modal with overlay guard, and confirmed Revoke', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevBridge = globalThis.rjMusmul;

  const doc = new ShimDocument();
  doc.body.innerHTML = `<div id="appViewRoot"></div><div id="modalRoot" hidden></div><div id="toastContainer"></div>`;

  const calls = {
    overlay: [],
    configure: [],
    start: 0,
    stop: 0,
    pair: [],
    revoke: [],
    testWorker: []
  };

  let relayStatus = {
    enabled: false,
    bindHost: '',
    port: 18422,
    workerBaseUrl: '',
    roomId: 'room_12345678901234567890',
    lanRunning: false,
    lanUrl: null,
    lanError: null,
    workerConfigured: false,
    workerConnected: false,
    workerPeers: 0,
    workerError: null,
    activePairingCount: 1
  };
  let pairings = [
    {
      id: 'pair-1',
      label: 'Existing Pixel',
      mode: 'lan',
      createdAt: 1735390000000,
      lastSeenAt: 1735390100000,
      revokedAt: null
    }
  ];
  const interfaces = [
    { address: '192.168.1.50', name: 'Wi-Fi', kind: 'lan', label: '192.168.1.50 (Wi-Fi)' },
    { address: '100.88.1.2', name: 'Tailscale', kind: 'tailscale', label: '100.88.1.2 (Tailscale)' },
    { address: '127.0.0.1', name: 'Loopback', kind: 'loopback', label: '127.0.0.1 (Loopback)' }
  ];
  const sampleSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#fff"/></svg>';
  const listeners = new Map();

  const bridge = {
    setOverlayOpen: async (open) => {
      calls.overlay.push(Boolean(open));
      return Boolean(open);
    },
    setRoute: async (r) => r,
    connect: {
      getState: async () => ({
        enabled: false,
        port: 47821,
        access: 'local',
        tunnelMode: 'off',
        tunnelHostname: '',
        listening: false,
        localUrl: null,
        lanUrls: [],
        urls: [],
        error: null,
        suggestedPort: null,
        instanceId: 'inst-1',
        tunnel: { state: 'off', progress: null, url: null, error: null, since: null, attempt: 0, hasToken: false },
        keys: [],
        oauth: { clients: [], pending: [] },
        waitsInFlight: 0
      }),
      recentRequests: async () => []
    },
    museCode: {
      getStatus: async () => ({
        cliInstalled: false,
        cliPath: null,
        settingsPath: '',
        settingsExists: false,
        hasBackup: false,
        backupPath: '',
        activeProviderId: null,
        currentBaseUrl: '',
        currentAuth: '',
        currentModel: '',
        usingProxy: false,
        proxy: {
          enabled: false,
          running: false,
          port: 18421,
          baseUrl: 'http://127.0.0.1:18421/v1',
          requireLocalAuth: false,
          hasLocalToken: false,
          forceProviderModel: false,
          activeProviderId: null,
          activeProviderName: null,
          activeModel: '',
          requestsHandled: 0,
          lastError: null
        }
      }),
      listProviders: async () => [],
      listPresets: async () => []
    },
    usage: {
      getSummary: async () => ({ range: '7d', totals: {} }),
      getDaily: async () => [],
      getModels: async () => []
    },
    studio: {
      getSnapshot: async () => ({ jobs: [], profiles: [] })
    },
    mobileRelay: {
      status: async () => ({ ...relayStatus }),
      interfaces: async () => [...interfaces],
      configure: async (patch) => {
        calls.configure.push(patch);
        relayStatus = {
          ...relayStatus,
          ...patch,
          workerConfigured: Boolean(
            (patch.workerBaseUrl !== undefined ? patch.workerBaseUrl : relayStatus.workerBaseUrl)
          )
        };
        return { ...relayStatus };
      },
      start: async () => {
        calls.start += 1;
        relayStatus = {
          ...relayStatus,
          enabled: true,
          lanRunning: true,
          lanUrl: `http://${relayStatus.bindHost}:${relayStatus.port}/m/`
        };
        return { ...relayStatus };
      },
      stop: async () => {
        calls.stop += 1;
        relayStatus = { ...relayStatus, enabled: false, lanRunning: false, lanUrl: null };
        return { ...relayStatus };
      },
      pair: async (input) => {
        calls.pair.push(input);
        const created = {
          pairingId: 'pair-2',
          label: input.label,
          mode: input.mode,
          url: `http://${relayStatus.bindHost}:${relayStatus.port}/m/#t=testtoken1234567890&k=testkey`,
          svg: sampleSvg,
          createdAt: Date.now()
        };
        pairings = [
          {
            id: created.pairingId,
            label: created.label,
            mode: created.mode,
            createdAt: created.createdAt,
            lastSeenAt: null,
            revokedAt: null
          },
          ...pairings
        ];
        return created;
      },
      listPairings: async () => pairings.map((p) => ({ ...p })),
      revoke: async ({ pairingId }) => {
        calls.revoke.push(pairingId);
        pairings = pairings.map((p) =>
          p.id === pairingId ? { ...p, revokedAt: Date.now() } : p
        );
        return { ok: true, pairingId, roomRotated: false };
      },
      testWorker: async ({ url }) => {
        calls.testWorker.push(url);
        return {
          ok: true,
          normalizedUrl: 'https://my-relay.workers.dev',
          wsUrl: 'wss://my-relay.workers.dev',
          latencyMs: 42,
          detail: 'OK'
        };
      },
      onChanged: (cb) => {
        listeners.set('mobileRelay', cb);
        return () => listeners.delete('mobileRelay');
      }
    },
    on: (ch, cb) => {
      listeners.set(ch, cb);
      return () => listeners.delete(ch);
    }
  };

  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    rjMusmul: bridge
  };
  globalThis.rjMusmul = bridge;

  try {
    const { getState, setState } = await import('../../frontend/state.js');
    const { renderConnectPage } = await import('../../frontend/pages/connect.js');

    setState({
      route: 'connect',
      connectTab: 'relay',
      overlayCount: 0,
      status: { version: '0.1.0-dev.0', platform: 'win32', dbMode: 'WAL', dbSchemaVersion: 9, vault: { level: 'os', backend: 'dpapi', entryCount: 1 } }
    });

    const root = doc.getElementById('appViewRoot');
    const cleanup = renderConnectPage(root);
    await new Promise((r) => setTimeout(r, 30));

    // Tab present & active; off by default, Pair gated disabled when OFF, Worker panel collapsed
    assert.ok(doc.getElementById('connectTab_relay'));
    const enableChk = doc.getElementById('mobileRelayEnabled');
    assert.equal(enableChk.checked, false);
    assert.equal(doc.getElementById('mobileRelayPairBtn').disabled, true);
    assert.equal(doc.getElementById('mobileRelayStatusBadge').textContent, 'Stopped');
    assert.equal(doc.getElementById('mobileRelayEnableText').textContent, 'Off');
    assert.equal(doc.getElementById('mobileRelayPortInput').value, '18422');
    assert.equal(doc.getElementById('mobileRelayWorkerPanel').hidden, true);
    assert.equal(doc.getElementById('mobileRelayWorkerUrlInput').value, '');
    const ifaceSel = doc.getElementById('mobileRelayInterfaceSelect');
    assert.equal(ifaceSel.options.length, 3);
    assert.equal(ifaceSel.value, '192.168.1.50');
    assert.ok(doc.getElementById('mobileRelayPairingsList').textContent.includes('Existing Pixel'));

    // Toggle ON -> configure with top-ranked LAN interface + start -> Pair button enabled
    enableChk.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls.start, 1);
    assert.equal(calls.configure[0].bindHost, '192.168.1.50');
    assert.equal(doc.getElementById('mobileRelayStatusBadge').textContent, 'LAN Listening');
    assert.equal(doc.getElementById('mobileRelayEnableText').textContent, 'Active');
    assert.equal(doc.getElementById('mobileRelayPairBtn').disabled, false);

    // Change interface via CustomSelect -> configure({ bindHost })
    ifaceSel.value = '100.88.1.2';
    ifaceSel.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(calls.configure.some((c) => c.bindHost === '100.88.1.2'));

    // Expand Worker panel & Test Worker URL
    doc.getElementById('mobileRelayWorkerToggleBtn').click();
    assert.equal(doc.getElementById('mobileRelayWorkerPanel').hidden, false);
    doc.getElementById('mobileRelayWorkerUrlInput').value = 'https://my-relay.workers.dev';
    doc.getElementById('mobileRelayTestWorkerBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(calls.testWorker, ['https://my-relay.workers.dev']);
    assert.ok(doc.getElementById('mobileRelayWorkerHint').textContent.includes('42 ms'));

    // Open Pair modal -> overlay guard increments overlayCount & notifies setOverlayOpen -> submit -> renders <img src="data:image/svg+xml;base64,..."> -> close -> overlayCount returns to 0
    const overlayBefore = calls.overlay.length;
    doc.getElementById('mobileRelayPairBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(getState().overlayCount, 1);
    assert.equal(calls.overlay[overlayBefore], true);
    assert.equal(doc.getElementById('mobilePairLabelInput').value, '');
    assert.equal(doc.getElementById('mobileRelayQrImg').getAttribute('src'), null);

    doc.getElementById('mobilePairLabelInput').value = 'Work iPhone';
    doc.querySelector('[data-action="submit"]').click();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(calls.pair.length, 1);
    assert.deepEqual(calls.pair[0], { label: 'Work iPhone', mode: 'lan' });
    const qrImg = doc.getElementById('mobileRelayQrImg');
    assert.ok(qrImg);
    const src = qrImg.getAttribute('src') || '';
    assert.ok(src.startsWith('data:image/svg+xml;base64,'));
    const decodedSvg = Buffer.from(src.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
    assert.equal(decodedSvg, sampleSvg);
    assert.ok(doc.getElementById('mobileRelayCopyLinkBtn'));

    doc.querySelector('[data-action="cancel"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(getState().overlayCount, 0);
    assert.ok(calls.overlay.length > overlayBefore + 1);

    // Pairings list updated with Work iPhone; click Revoke on pair-1 -> confirm modal -> confirm
    assert.ok(doc.getElementById('mobileRelayPairingsList').textContent.includes('Work iPhone'));
    const revokeBtn = doc.querySelector('[data-revoke-pairing="pair-1"]');
    assert.ok(revokeBtn);
    revokeBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls.revoke.length, 0, 'Revoke must require confirmation');
    const confirmBtn = doc.querySelector('[data-action="confirm"]');
    assert.ok(confirmBtn, 'Revoke must open confirm modal');
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(calls.revoke, ['pair-1']);
    assert.equal(doc.querySelector('[data-revoke-pairing="pair-1"]'), null);
    assert.ok(doc.querySelector('[data-pairing-id="pair-1"]').textContent.includes('Revoked'));

    // Toggle OFF -> stop
    enableChk.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(calls.stop, 1);
    assert.equal(doc.getElementById('mobileRelayStatusBadge').textContent, 'Stopped');
    assert.equal(doc.getElementById('mobileRelayEnableText').textContent, 'Off');

    cleanup();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.rjMusmul = prevBridge;
  }
});

test('Batch 3 Mobile PWA: active tab persistence, CHAT_MODE_LABELS parity, and P3-07 polish', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevLocalStorage = globalThis.localStorage;
  const prevTimers = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval
  };

  const doc = new ShimDocument();
  doc.body.innerHTML = `<div id="app"></div>`;

  const storageMap = new Map();
  const fakeStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };

  const key = bytesToBase64Url(new Uint8Array(crypto.randomBytes(32)));
  const rawKey = base64UrlToBytes(key);
  const token = bytesToBase64Url(new Uint8Array(crypto.randomBytes(32)));
  const locationObj = {
    origin: 'http://192.168.1.44:18422',
    pathname: '/m/',
    search: '',
    hash: `#t=${token}&k=${key}`,
    get href() {
      return `${this.origin}${this.pathname}${this.search}${this.hash}`;
    }
  };

  const encryptResp = (id, result) => {
    const resPlain = new TextEncoder().encode(JSON.stringify({ id, ok: true, result }));
    const resIv = new Uint8Array(crypto.randomBytes(12));
    const resCtTag = nodeEncryptAes256Gcm(rawKey, resIv, resPlain, RELAY_AAD_BYTES);
    return {
      ok: true,
      status: 200,
      json: async () => ({ v: 1, iv: bytesToBase64Url(resIv), ct: bytesToBase64Url(resCtTag) })
    };
  };

  const fakeFetch = async (_url, init) => {
    const reqEnv = JSON.parse(init.body);
    const plainBytes = nodeDecryptAes256Gcm(
      rawKey,
      base64UrlToBytes(reqEnv.iv),
      base64UrlToBytes(reqEnv.ct),
      RELAY_AAD_BYTES
    );
    const req = JSON.parse(new TextDecoder().decode(plainBytes));
    if (req.method === 'ping') {
      return encryptResp(req.id, { pong: true, ts: Date.now(), version: '0.1.0-dev.0' });
    }
    if (req.method === 'status') {
      return encryptResp(req.id, {
        version: '0.1.0-dev.0',
        accountCount: 1,
        route: { phase: 'off', label: 'Blocked', exitIp: null, countryHint: null }
      });
    }
    if (req.method === 'accounts.list') {
      return encryptResp(req.id, {
        accounts: [{ id: 'a1', name: 'Solo', routeMode: 'global_vpn', routeOpen: false, sleeping: false }]
      });
    }
    if (req.method === 'groupChat.list') {
      return encryptResp(req.id, {
        chats: [
          {
            id: 'gc-idle',
            name: 'Review Room',
            mode: 'review',
            memberCount: 1,
            messageCount: 1,
            running: false,
            lastMessageAt: null
          },
          {
            id: 'gc-plural',
            name: 'Command Room',
            mode: 'commander',
            memberCount: 3,
            messageCount: 4,
            running: false,
            lastMessageAt: 1735390005000
          }
        ]
      });
    }
    return encryptResp(req.id, {});
  };

  globalThis.document = doc;
  globalThis.localStorage = fakeStorage;
  globalThis.fetch = fakeFetch;
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  globalThis.window = {
    isSecureContext: false,
    location: locationObj,
    history: {
      replaceState: () => {
        locationObj.hash = '';
      }
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  try {
    const appMod = await import('../../frontend/mobile/app.js');

    // P2-13: exact CHAT_MODE_LABELS parity with Desktop/Backend (no dead sequential/debate keys)
    assert.deepEqual(appMod.CHAT_MODE_LABELS, {
      parallel: 'Parallel',
      commander: 'Commander',
      review: 'Review Pipeline',
      a2a_relay: 'A2A Relay'
    });
    assert.equal('sequential' in appMod.CHAT_MODE_LABELS, false);
    assert.equal('debate' in appMod.CHAT_MODE_LABELS, false);

    // P3-07: formatRoutePhaseLabel clarifies off+blocked without falsely flagging connected/off-other
    assert.equal(appMod.formatRoutePhaseLabel({ phase: 'off', label: 'Blocked' }), 'Idle (Blocked)');
    assert.equal(appMod.formatRoutePhaseLabel({ phase: 'off', label: 'JP-01' }), 'Off');
    assert.equal(appMod.formatRoutePhaseLabel({ phase: 'connected', label: 'JP-01' }), 'Connected');
    assert.equal(appMod.formatRoutePhaseLabel(null), '-');

    // Active tab persistence helpers handle invalid values & throwing storage safely
    assert.equal(appMod.loadSavedActiveTab(fakeStorage), 'status');
    appMod.saveActiveTab('accounts', fakeStorage);
    assert.equal(fakeStorage.getItem('rjmm:mobileActiveTab'), 'accounts');
    assert.equal(appMod.loadSavedActiveTab(fakeStorage), 'accounts');
    appMod.saveActiveTab('bogus', fakeStorage);
    assert.equal(appMod.loadSavedActiveTab(fakeStorage), 'accounts');
    fakeStorage.setItem('rjmm:mobileActiveTab', 'invalid');
    assert.equal(appMod.loadSavedActiveTab(fakeStorage), 'status');
    const throwingStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      }
    };
    assert.equal(appMod.loadSavedActiveTab(throwingStorage), 'status');
    assert.doesNotThrow(() => appMod.saveActiveTab('chats', throwingStorage));

    // Persist 'chats' and verify reload (bootMobileApp) opens Group Chat tab directly
    appMod.saveActiveTab('chats', fakeStorage);
    await appMod.bootMobileApp();
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(doc.querySelector('[data-nav-tab="chats"]').getAttribute('aria-current'), 'page');
    assert.equal(doc.getElementById('mChatsListSection').hidden, false);
    assert.equal(doc.getElementById('mStatusSection').hidden, true);

    // P3-07: disconnect button aria-label/title + spacing class
    const discBtn = doc.getElementById('mDisconnectBtn');
    assert.equal(discBtn.getAttribute('aria-label'), 'Disconnect & forget pairing');
    assert.equal(discBtn.title, 'Disconnect & forget pairing');
    assert.equal(discBtn.classList.contains('m-btn--disconnect'), true);
    const stylesCss = fs.readFileSync(path.resolve('frontend/mobile/styles.css'), 'utf8');
    assert.match(stylesCss, /\.m-btn--disconnect\s*\{[^}]*margin-left:\s*6px/);
    assert.match(stylesCss, /\.m-chat-meta\s*\{[^}]*display:\s*flex/);

    // P3-07 + P2-13: separated spans, singular/plural, Review Pipeline label, hidden idle bare '-' badge
    const idleRow = doc.querySelector('[data-chat-id="gc-idle"]');
    assert.ok(idleRow);
    const idleMeta = idleRow.querySelector('.m-chat-meta');
    assert.equal(idleMeta.children.length, 3);
    assert.equal(idleMeta.children[0].textContent, 'Review Pipeline');
    assert.equal(idleMeta.children[1].textContent, '1 member');
    assert.equal(idleMeta.children[2].textContent, '1 msg');
    assert.equal(idleRow.textContent.includes('|'), false);
    const idleBadge = idleRow.querySelector('.m-badge');
    assert.equal(idleBadge.hidden, true);
    assert.equal(idleBadge.textContent, '');

    const pluralRow = doc.querySelector('[data-chat-id="gc-plural"]');
    assert.ok(pluralRow);
    const pluralMeta = pluralRow.querySelector('.m-chat-meta');
    assert.equal(pluralMeta.children[0].textContent, 'Commander');
    assert.equal(pluralMeta.children[1].textContent, '3 members');
    assert.equal(pluralMeta.children[2].textContent, '4 msgs');
    assert.equal(pluralRow.querySelector('.m-badge').hidden, false);

    // Switching tabs persists to localStorage
    doc.querySelector('[data-nav-tab="accounts"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(fakeStorage.getItem('rjmm:mobileActiveTab'), 'accounts');

    // Clean disconnect
    discBtn.click();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
    globalThis.localStorage = prevLocalStorage;
    globalThis.setInterval = prevTimers.setInterval;
    globalThis.clearInterval = prevTimers.clearInterval;
  }
});
