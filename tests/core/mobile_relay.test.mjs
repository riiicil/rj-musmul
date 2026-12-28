import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');
const { openDatabase, readSchemaVersion, SCHEMA_VERSION } = require('../../electron/dist/storage/db.js');
const { AsyncVault } = require('../../electron/dist/storage/vault.js');
const { encodeQr, qrToSvg } = require('../../electron/dist/addons/qrCode.js');
const {
  AUTH_FAIL_DELAY_MS,
  DEFAULT_RELAY_BASE_URL,
  DEFAULT_RELAY_PORT,
  MAX_BODY_BYTES,
  MOBILE_PWA_CSP,
  MOBILE_RELAY_VAULT_KEYS,
  MobileRelayError,
  MobileRelayService,
  NonceLru,
  PAIRING_RATE_LIMIT_MAX,
  RELAY_AAD,
  RELAY_SUBPROTOCOL,
  RELAY_WORKER_SERVICE,
  decryptEnvelope,
  encryptEnvelope,
  generateRandomBase64Url,
  isAllowedBindHost,
  listBindableInterfaces,
  normalizeRelayBaseUrl,
  sha256Hex,
  timingSafeEqualHex
} = require('../../electron/dist/addons/mobileRelay.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeAsyncCipher() {
  return {
    available: async () => true,
    encrypt: async (v) => Buffer.from(`enc:${v}`, 'utf8'),
    decrypt: async (b) => {
      const s = b.toString('utf8');
      if (!s.startsWith('enc:')) throw new Error('bad cipher');
      return { result: s.slice(4), shouldReEncrypt: false };
    }
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function rawHttpRequest({ port, method = 'GET', reqPath = '/', host, headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: {
          ...(host !== undefined ? { Host: host } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function createMockRpcHandlers() {
  const sent = [];
  return {
    sent,
    handlers: {
      ping: () => ({ pong: true, ts: 1700000000000, version: '0.1.0-dev.0' }),
      status: () => ({
        version: '0.1.0-dev.0',
        accountCount: 2,
        route: { phase: 'connected', label: 'SG', exitIp: '203.0.113.5', countryHint: 'SG' }
      }),
      listAccounts: () => ({
        accounts: [
          { id: 'acc-1', name: 'Alpha', routeMode: 'global_vpn', routeOpen: true, sleeping: false },
          { id: 'acc-2', name: 'Beta', routeMode: 'account_proxy', routeOpen: false, sleeping: true }
        ]
      }),
      listGroupChats: () => ({
        chats: [
          {
            id: 'gc-1',
            name: 'Launch Review',
            mode: 'commander',
            memberCount: 3,
            messageCount: 12,
            running: false,
            lastMessageAt: 1700000000000
          }
        ]
      }),
      getGroupChatMessages: (chatId, limit) => ({
        chatId,
        name: 'Launch Review',
        mode: 'commander',
        running: false,
        messages: Array.from({ length: Math.min(limit, 5) }, (_, i) => ({
          id: `m-${i + 1}`,
          seq: i + 1,
          role: 'assistant',
          senderAlias: 'Arch',
          senderKind: 'muse',
          content: `Message ${i + 1} (limit=${limit})`,
          status: 'done',
          errorMessage: null,
          createdAt: 1700000000000 + i
        }))
      }),
      sendGroupChatMessage: (chatId, text) => {
        sent.push({ chatId, text });
        return { chatId, runId: 'run-1', userMessageId: 'msg-u1' };
      }
    }
  };
}

async function createTestHarness(opts = {}) {
  const dir = makeTempDir('rjmm-relay-');
  const mobileDir = path.join(dir, 'mobile');
  fs.mkdirSync(path.join(mobileDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(mobileDir, 'index.html'), '<!doctype html><h1>Musmul Mobile</h1>', 'utf8');
  fs.writeFileSync(path.join(mobileDir, 'app.js'), 'export const ok = true;\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'TOP-SECRET-OUTSIDE-MOBILE', 'utf8');

  const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'backups'));
  const vault = new AsyncVault(path.join(dir, 'vault.json'), makeAsyncCipher(), 'dpapi');
  await vault.init();
  const mockRpc = createMockRpcHandlers();

  const service = new MobileRelayService({
    db: dbRes.db,
    vault,
    mobileDir,
    rpc: mockRpc.handlers,
    ...opts
  });

  return {
    dir,
    mobileDir,
    db: dbRes.db,
    vault,
    mockRpc,
    service,
    async cleanup() {
      await service.shutdown();
      try {
        dbRes.db.close();
      } catch {
        // Ignore.
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

// ------------------------------------------------------------------ 1. Schema v8 migration

test('schema v8 migration upgrades v7 DB cleanly and enforces relay_pairings mode check', () => {
  const dir = makeTempDir('rjmm-v7-v8-');
  try {
    const dbFile = path.join(dir, 'store.sqlite3');
    const backupDir = path.join(dir, 'backups');
    const v7 = openDatabase(sqlite, dbFile, backupDir, { targetVersion: 7 });
    assert.equal(readSchemaVersion(v7.db), 7);
    v7.db.prepare("INSERT INTO settings(key, value) VALUES('keep_me', 'yes')").run();
    v7.db.close();

    const upgraded = openDatabase(sqlite, dbFile, backupDir);
    try {
      assert.equal(SCHEMA_VERSION, 8);
      assert.equal(upgraded.migratedFrom, 7);
      assert.equal(readSchemaVersion(upgraded.db), 8);
      assert.equal(
        upgraded.db.prepare("SELECT value FROM settings WHERE key='keep_me'").get().value,
        'yes'
      );

      upgraded.db
        .prepare(
          "INSERT INTO relay_pairings(id, label, mode, token_hash, created_at) VALUES('p1', 'Phone', 'lan', 'abc', 100)"
        )
        .run();
      assert.throws(() => {
        upgraded.db
          .prepare(
            "INSERT INTO relay_pairings(id, label, mode, token_hash, created_at) VALUES('p2', 'Bad', 'invalid', 'abc', 100)"
          )
          .run();
      });
    } finally {
      upgraded.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ 2. E2EE envelope crypto

test('E2EE AES-256-GCM envelope round-trip, tamper detection, wrong key, and AAD mismatch failure', () => {
  const key = generateRandomBase64Url(32);
  const otherKey = generateRandomBase64Url(32);
  const payload = { id: 'req-1', ts: Date.now(), nonce: 'nonce-12345678', method: 'ping', params: {} };

  const env = encryptEnvelope(payload, key);
  assert.equal(env.v, 1);
  assert.equal(Buffer.from(env.iv, 'base64url').length, 12);
  assert.deepEqual(decryptEnvelope(env, key), payload);

  // Wrong key fails
  assert.throws(() => decryptEnvelope(env, otherKey), MobileRelayError);

  // Ciphertext tamper fails
  const ctBuf = Buffer.from(env.ct, 'base64url');
  ctBuf[0] ^= 0x01;
  assert.throws(
    () => decryptEnvelope({ ...env, ct: ctBuf.toString('base64url') }, key),
    MobileRelayError
  );

  // Auth tag tamper fails
  const tagTamper = Buffer.from(env.ct, 'base64url');
  tagTamper[tagTamper.length - 1] ^= 0x80;
  assert.throws(
    () => decryptEnvelope({ ...env, ct: tagTamper.toString('base64url') }, key),
    MobileRelayError
  );

  // AAD mismatch fails (encrypt with wrong AAD, attempt decrypt with RELAY_AAD)
  const keyBuf = Buffer.from(key, 'base64url');
  const ivBuf = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, ivBuf);
  cipher.setAAD(Buffer.from('wrong-aad-v1', 'utf8'));
  const badCt = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')),
    cipher.final(),
    cipher.getAuthTag()
  ]);
  assert.notEqual(RELAY_AAD, 'wrong-aad-v1');
  assert.throws(
    () => decryptEnvelope({ v: 1, iv: ivBuf.toString('base64url'), ct: badCt.toString('base64url') }, key),
    MobileRelayError
  );
});

// ------------------------------------------------------------------ 3. Defaults, URL normalization & banned string scan

test('off by default, empty DEFAULT_RELAY_BASE_URL, strict URL normalization, and forbidden third-party URL absent from repo', () => {
  assert.equal(DEFAULT_RELAY_BASE_URL, '');
  assert.equal(DEFAULT_RELAY_PORT, 18422);

  assert.deepEqual(normalizeRelayBaseUrl('https://relay.example.com/some/path?x=1#frag'), {
    httpBase: 'https://relay.example.com',
    wsBase: 'wss://relay.example.com'
  });
  assert.deepEqual(normalizeRelayBaseUrl('http://127.0.0.1:8787/ws'), {
    httpBase: 'http://127.0.0.1:8787',
    wsBase: 'ws://127.0.0.1:8787'
  });
  assert.deepEqual(normalizeRelayBaseUrl('http://localhost:8787/m/'), {
    httpBase: 'http://localhost:8787',
    wsBase: 'ws://localhost:8787'
  });

  // Reject non-https remote, ws/wss, credentials, empty, wildcard
  assert.equal(normalizeRelayBaseUrl(''), null);
  assert.equal(normalizeRelayBaseUrl('http://relay.example.com'), null);
  assert.equal(normalizeRelayBaseUrl('wss://relay.example.com'), null);
  assert.equal(normalizeRelayBaseUrl('https://user:pass@relay.example.com'), null);
  assert.equal(normalizeRelayBaseUrl('javascript:alert(1)'), null);

  // Bind host validation refuses 0.0.0.0, public IPs, link-local
  assert.equal(isAllowedBindHost('0.0.0.0'), false);
  assert.equal(isAllowedBindHost('8.8.8.8'), false);
  assert.equal(isAllowedBindHost('169.254.1.2'), false);
  assert.equal(isAllowedBindHost('100.128.0.1'), false);
  assert.equal(isAllowedBindHost('127.0.0.1'), true);
  assert.equal(isAllowedBindHost('10.0.0.5'), true);
  assert.equal(isAllowedBindHost('172.16.0.9'), true);
  assert.equal(isAllowedBindHost('192.168.1.42'), true);
  assert.equal(isAllowedBindHost('100.64.0.12'), true);

  const ifaces = listBindableInterfaces({
    'Wi-Fi': [{ address: '192.168.1.20', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '', cidr: null }],
    Tailscale: [{ address: '100.100.5.4', family: 'IPv4', internal: false, netmask: '255.192.0.0', mac: '', cidr: null }],
    WAN: [{ address: '203.0.113.8', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '', cidr: null }]
  });
  assert.deepEqual(
    ifaces.map((i) => i.address),
    ['192.168.1.20', '100.100.5.4', '127.0.0.1']
  );

  // Ensure forbidden donor third-party host is absent across repository (excluding bahan/, scratch/, git, build outputs)
  const forbidden = ['muse', 'switcher', '.org'].join('');
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
  const skipDirs = new Set(['.git', 'bahan', 'scratch', 'node_modules', 'dist', 'releases', 'tools', 'runtime']);
  const hits = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'dist' && path.basename(dir) === 'electron') continue;
        walk(full);
      } else if (/\.(ts|js|mjs|cjs|json|html|css|toml|md|ps1)$/i.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8');
        if (text.toLowerCase().includes(forbidden)) {
          hits.push(path.relative(repoRoot, full));
        }
      }
    }
  }
  walk(repoRoot);
  assert.deepEqual(hits, [], `Unexpected forbidden domain found in: ${hits.join(', ')}`);
});

// ------------------------------------------------------------------ 4. QR code matrix & SVG sanitization

test('QR encoder produces valid matrix sizes, finder patterns, and sanitized SVG', () => {
  const mSmall = encodeQr('hello');
  assert.equal(mSmall.length, 21); // Version 1: 17 + 4*1

  // Verify 7x7 finder patterns at top-left, top-right, bottom-left
  const checkFinder = (m, topR, topC) => {
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 7; c += 1) {
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const expected = isBorder || isInner;
        assert.equal(m[topR + r][topC + c], expected, `finder mismatch at (${topR + r},${topC + c})`);
      }
    }
  };
  checkFinder(mSmall, 0, 0);
  checkFinder(mSmall, 0, mSmall.length - 7);
  checkFinder(mSmall, mSmall.length - 7, 0);
  // Always-dark module at (size - 8, 8)
  assert.equal(mSmall[mSmall.length - 8][8], true);

  // Typical pair URL (version 5..7 range) and larger payload (>= version 7 with version info bits)
  const pairUrl = 'http://192.168.1.42:18422/m/#t=' + 'A'.repeat(43) + '&k=' + 'B'.repeat(43);
  const mUrl = encodeQr(pairUrl);
  assert.ok(mUrl.length >= 37 && (mUrl.length - 17) % 4 === 0);
  checkFinder(mUrl, 0, 0);
  checkFinder(mUrl, 0, mUrl.length - 7);
  checkFinder(mUrl, mUrl.length - 7, 0);

  const mLong = encodeQr('X'.repeat(220));
  assert.ok(mLong.length >= 45 && (mLong.length - 17) % 4 === 0); // >= v7
  checkFinder(mLong, 0, 0);

  // SVG contains ONLY <svg>, <rect>, <path> and sanitizes color inputs
  const svg = qrToSvg(mUrl, {
    margin: 4,
    darkColor: '" onload="alert(1)',
    lightColor: 'javascript:bad'
  });
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.endsWith('</svg>'));
  assert.equal(svg.includes('onload'), false);
  assert.equal(svg.includes('javascript:'), false);
  assert.equal(svg.includes('<script'), false);
  const tags = Array.from(svg.matchAll(/<\/?([a-zA-Z0-9:-]+)/g)).map((m) => m[1].toLowerCase());
  for (const tag of tags) {
    assert.ok(['svg', 'rect', 'path'].includes(tag), `disallowed SVG tag: ${tag}`);
  }
});

// ------------------------------------------------------------------ 5. LAN server security & RPCs

test('LAN server enforces off-by-default, refuses 0.0.0.0, strict Host 421, no-CORS, OPTIONS 405, static CSP & traversal 404', async () => {
  const h = await createTestHarness({ authFailDelayMs: 5 });
  try {
    // Off by default
    await h.service.init();
    const st0 = h.service.getStatus();
    assert.equal(st0.enabled, false);
    assert.equal(st0.lanRunning, false);
    assert.equal(st0.workerConfigured, false);

    // Refuses 0.0.0.0
    await assert.rejects(() => h.service.configure({ bindHost: '0.0.0.0' }), MobileRelayError);

    const port = await getFreePort();
    const st1 = await h.service.configure({ enabled: true, bindHost: '127.0.0.1', port });
    assert.equal(st1.lanRunning, true);
    assert.equal(st1.lanUrl, `http://127.0.0.1:${port}/m/`);

    const goodHost = `127.0.0.1:${port}`;

    // Host header spoofing -> 421
    const badHostRes = await rawHttpRequest({ port, reqPath: '/m/', host: `evil.example:${port}` });
    assert.equal(badHostRes.status, 421);
    assert.equal(badHostRes.headers['access-control-allow-origin'], undefined);

    // OPTIONS -> 405 and zero CORS headers
    const optRes = await rawHttpRequest({
      port,
      method: 'OPTIONS',
      reqPath: '/rpc',
      host: goodHost,
      headers: { Origin: 'https://evil.example' }
    });
    assert.equal(optRes.status, 405);
    for (const k of Object.keys(optRes.headers)) {
      assert.equal(k.startsWith('access-control-'), false, `unexpected CORS header ${k}`);
    }

    // GET /m -> 302 /m/
    const redir = await rawHttpRequest({ port, reqPath: '/m', host: goodHost });
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.location, '/m/');

    // GET /m/ -> index.html with strict CSP and no-store
    const idx = await rawHttpRequest({ port, reqPath: '/m/', host: goodHost });
    assert.equal(idx.status, 200);
    assert.ok(idx.body.includes('Musmul Mobile'));
    assert.equal(idx.headers['cache-control'], 'no-store');
    assert.equal(idx.headers['content-security-policy'], MOBILE_PWA_CSP);
    assert.equal(idx.headers['x-content-type-options'], 'nosniff');
    assert.equal(idx.headers['referrer-policy'], 'no-referrer');
    assert.equal(idx.headers['access-control-allow-origin'], undefined);

    // Path traversal attempts -> 404
    for (const badPath of [
      '/m/../secret.txt',
      '/m/%2e%2e/secret.txt',
      '/m/..%5csecret.txt',
      '/m/assets/../../secret.txt'
    ]) {
      const trav = await rawHttpRequest({ port, reqPath: badPath, host: goodHost });
      assert.equal(trav.status, 404, `expected 404 for ${badPath}, got ${trav.status}`);
      assert.equal(trav.body.includes('TOP-SECRET'), false);
    }
  } finally {
    await h.cleanup();
  }
});

test('LAN POST /rpc verifies SHA-256 token + timingSafeEqual, E2EE RPCs, replay/skew rejection, body cap, and revocation', async () => {
  let fakeNow = 1_700_000_000_000;
  const h = await createTestHarness({
    now: () => fakeNow,
    authFailDelayMs: 5
  });
  try {
    const port = await getFreePort();
    await h.service.configure({ enabled: true, bindHost: '127.0.0.1', port });
    const goodHost = `127.0.0.1:${port}`;

    const paired = await h.service.pair({ label: 'Pixel 9', mode: 'lan' });
    assert.ok(paired.url.startsWith(`http://127.0.0.1:${port}/m/#t=`));
    assert.ok(paired.svg.startsWith('<svg '));

    const frag = new URLSearchParams(paired.url.split('#')[1]);
    const token = frag.get('t');
    const key = frag.get('k');
    assert.ok(token && key);

    // Verify SQLite stores ONLY SHA-256 hex hash (never plaintext token or AES key)
    const dbRow = h.db.prepare('SELECT token_hash, last_seen_at FROM relay_pairings WHERE id=?').get(paired.pairingId);
    assert.equal(dbRow.token_hash, sha256Hex(token));
    assert.equal(timingSafeEqualHex(dbRow.token_hash, sha256Hex(token)), true);
    assert.equal(dbRow.token_hash.includes(token), false);
    assert.equal(await h.vault.get(`${MOBILE_RELAY_VAULT_KEYS.keyPrefix}${paired.pairingId}`), key);

    const callRpc = async (method, params = {}, overrides = {}) => {
      const reqObj = {
        id: overrides.id ?? `id-${crypto.randomUUID()}`,
        ts: overrides.ts ?? fakeNow,
        nonce: overrides.nonce ?? generateRandomBase64Url(12),
        method,
        params
      };
      const env = encryptEnvelope(reqObj, overrides.key ?? key);
      const res = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/rpc',
        host: goodHost,
        headers: {
          Authorization: `Bearer ${overrides.token ?? token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(env)
      });
      return { res, parsed: JSON.parse(res.body) };
    };

    // Valid ping + updates last_seen_at
    const pingCall = await callRpc('ping');
    assert.equal(pingCall.res.status, 200);
    const pingDec = decryptEnvelope(pingCall.parsed, key);
    assert.equal(pingDec.ok, true);
    assert.equal(pingDec.result.pong, true);
    const afterRow = h.db.prepare('SELECT last_seen_at FROM relay_pairings WHERE id=?').get(paired.pairingId);
    assert.equal(afterRow.last_seen_at, fakeNow);

    // All remaining RPC methods
    const statusDec = decryptEnvelope((await callRpc('status')).parsed, key);
    assert.equal(statusDec.result.accountCount, 2);
    assert.equal(statusDec.result.route.label, 'SG');

    const accDec = decryptEnvelope((await callRpc('accounts.list')).parsed, key);
    assert.equal(accDec.result.accounts.length, 2);
    assert.equal(accDec.result.accounts[0].name, 'Alpha');

    const gcListDec = decryptEnvelope((await callRpc('groupChat.list')).parsed, key);
    assert.equal(gcListDec.result.chats[0].id, 'gc-1');

    // groupChat.messages clamps limit <= 100
    const gcMsgDec = decryptEnvelope((await callRpc('groupChat.messages', { chatId: 'gc-1', limit: 250 })).parsed, key);
    assert.ok(gcMsgDec.result.messages[0].content.includes('limit=100'));

    // groupChat.send enforces text <= 8000
    const sendOk = decryptEnvelope((await callRpc('groupChat.send', { chatId: 'gc-1', text: 'Hello squad' })).parsed, key);
    assert.equal(sendOk.ok, true);
    assert.equal(sendOk.result.runId, 'run-1');
    const sendTooLong = decryptEnvelope((await callRpc('groupChat.send', { chatId: 'gc-1', text: 'x'.repeat(8001) })).parsed, key);
    assert.equal(sendTooLong.ok, false);
    assert.equal(sendTooLong.error, 'text_too_long');

    // Unknown method -> unknown_method
    const unk = decryptEnvelope((await callRpc('shell.exec', { cmd: 'whoami' })).parsed, key);
    assert.equal(unk.ok, false);
    assert.equal(unk.error, 'unknown_method');

    // Clock skew > 120s rejected
    const skewed = await callRpc('ping', {}, { ts: fakeNow - 121_000 });
    assert.equal(skewed.res.status, 400);
    assert.equal(skewed.parsed.error, 'clock_skew');

    // Replay nonce rejected
    const fixedNonce = 'replay-nonce-12345';
    const first = await callRpc('ping', {}, { nonce: fixedNonce });
    assert.equal(first.res.status, 200);
    const replay = await callRpc('ping', {}, { nonce: fixedNonce });
    assert.equal(replay.res.status, 400);
    assert.equal(replay.parsed.error, 'replay_detected');

    // Oversized body (> 64 KiB) -> 413
    const hugeRes = await rawHttpRequest({
      port,
      method: 'POST',
      reqPath: '/rpc',
      host: goodHost,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: 'A'.repeat(MAX_BODY_BYTES + 64)
    });
    assert.equal(hugeRes.status, 413);

    // Revoke deletes vault key and invalidates bearer token
    await h.service.revoke(paired.pairingId);
    assert.equal(await h.vault.get(`${MOBILE_RELAY_VAULT_KEYS.keyPrefix}${paired.pairingId}`), null);
    const afterRevoke = await callRpc('ping');
    assert.equal(afterRevoke.res.status, 401);
  } finally {
    await h.cleanup();
  }
});

test('LAN POST /rpc enforces AUTH_FAIL_DELAY_MS (300ms), 10/60s IP auth-failure 429, and 60/60s per-pairing 429', async () => {
  // Part A: verify real 300ms auth fail delay on default service
  const hDelay = await createTestHarness();
  try {
    const port = await getFreePort();
    await hDelay.service.configure({ enabled: true, bindHost: '127.0.0.1', port });
    const t0 = Date.now();
    const res = await rawHttpRequest({
      port,
      method: 'POST',
      reqPath: '/rpc',
      host: `127.0.0.1:${port}`,
      headers: { Authorization: 'Bearer invalid-token-value-123456' },
      body: '{}'
    });
    const elapsed = Date.now() - t0;
    assert.equal(res.status, 401);
    assert.equal(AUTH_FAIL_DELAY_MS, 300);
    assert.ok(elapsed >= 250, `expected >= 250ms auth failure delay, got ${elapsed}ms`);
  } finally {
    await hDelay.cleanup();
  }

  // Part B: verify 10/60s IP auth fail 429 and 60/60s per-pairing 429
  const hRate = await createTestHarness({ authFailDelayMs: 1 });
  try {
    const port = await getFreePort();
    await hRate.service.configure({ enabled: true, bindHost: '127.0.0.1', port });
    const goodHost = `127.0.0.1:${port}`;
    const paired = await hRate.service.pair({ label: 'Tablet', mode: 'lan' });
    const frag = new URLSearchParams(paired.url.split('#')[1]);
    const token = frag.get('t');
    const key = frag.get('k');

    // 60 valid requests succeed; 61st returns 429
    for (let i = 0; i < PAIRING_RATE_LIMIT_MAX; i += 1) {
      const env = encryptEnvelope(
        { id: `r-${i}`, ts: Date.now(), nonce: `nonce-rate-${i}-abcdef`, method: 'ping', params: {} },
        key
      );
      const r = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/rpc',
        host: goodHost,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(env)
      });
      assert.equal(r.status, 200, `request ${i} should succeed`);
    }
    const env61 = encryptEnvelope(
      { id: 'r-61', ts: Date.now(), nonce: 'nonce-rate-61-abcdef', method: 'ping', params: {} },
      key
    );
    const r61 = await rawHttpRequest({
      port,
      method: 'POST',
      reqPath: '/rpc',
      host: goodHost,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(env61)
    });
    assert.equal(r61.status, 429);

    // 10 auth failures -> 401, 11th -> 429
    for (let i = 0; i < 10; i += 1) {
      const bad = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/rpc',
        host: goodHost,
        headers: { Authorization: 'Bearer wrong-token-0123456789' },
        body: '{}'
      });
      assert.equal(bad.status, 401);
    }
    const bad11 = await rawHttpRequest({
      port,
      method: 'POST',
      reqPath: '/rpc',
      host: goodHost,
      headers: { Authorization: 'Bearer wrong-token-0123456789' },
      body: '{}'
    });
    assert.equal(bad11.status, 429);
  } finally {
    await hRate.cleanup();
  }
});

// ------------------------------------------------------------------ 6. Bounded NonceLru

test('NonceLru rejects duplicate nonces and stays bounded', () => {
  const lru = new NonceLru(3, 60_000);
  assert.equal(lru.checkAndRecord('n1', 1000), true);
  assert.equal(lru.checkAndRecord('n1', 1005), false);
  assert.equal(lru.checkAndRecord('n2', 1010), true);
  assert.equal(lru.checkAndRecord('n3', 1020), true);
  assert.equal(lru.checkAndRecord('n4', 1030), true); // evicts oldest n1
  assert.equal(lru.checkAndRecord('n1', 1040), true);
});

// ------------------------------------------------------------------ 7. Worker mode real WS mock server

function buildWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    throw new Error('frame too big for test helper');
  }
  return Buffer.concat([header, payload]);
}

function parseClientWsFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.length) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      break;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buffer.length) break;
    let payload = buffer.subarray(pos + maskLen, pos + maskLen + len);
    if (masked) {
      const mask = buffer.subarray(pos, pos + 4);
      const unmasked = Buffer.alloc(len);
      for (let i = 0; i < len; i += 1) {
        unmasked[i] = payload[i] ^ mask[i % 4];
      }
      payload = unmasked;
    }
    if (opcode === 0x01) {
      messages.push(payload.toString('utf8'));
    }
    offset = pos + maskLen + len;
  }
  return { messages, remaining: buffer.subarray(offset) };
}

test('Worker mode authenticates via Sec-WebSocket-Protocol subprotocol (no query token), tests /health, and round-trips E2EE frames', async () => {
  const receivedUpgrades = [];
  const hostOutboundFrames = [];
  let hostSocket = null;
  let storedHostHash = null;

  const mockServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: RELAY_WORKER_SERVICE, version: 1 }));
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  mockServer.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const protoHeader = String(req.headers['sec-websocket-protocol'] || '');
    const protos = protoHeader.split(',').map((s) => s.trim());
    receivedUpgrades.push({
      pathname: url.pathname,
      room: url.searchParams.get('room'),
      role: url.searchParams.get('role'),
      hasTokenInQuery: url.searchParams.has('token'),
      protos
    });

    const authProto = protos.find((p) => p.startsWith('auth.'));
    assert.ok(authProto, 'host must send auth.<token> subprotocol');
    assert.ok(protos.includes(RELAY_SUBPROTOCOL), 'host must send rjmm-relay-v1 subprotocol');
    const hostToken = authProto.slice('auth.'.length);
    const hash = sha256Hex(hostToken);
    if (!storedHostHash) {
      storedHostHash = hash;
    } else {
      assert.equal(timingSafeEqualHex(hash, storedHostHash), true);
    }

    const wsKey = String(req.headers['sec-websocket-key'] || '');
    const accept = crypto
      .createHash('sha1')
      .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        `Sec-WebSocket-Protocol: ${RELAY_SUBPROTOCOL}`,
        '',
        ''
      ].join('\r\n')
    );

    hostSocket = socket;
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = parseClientWsFrames(buf);
      buf = parsed.remaining;
      for (const msg of parsed.messages) {
        hostOutboundFrames.push(msg);
      }
    });

    socket.write(buildWsTextFrame(JSON.stringify({ type: 'presence', hostOnline: true, clients: 1 })));
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;
  const workerUrl = `http://127.0.0.1:${mockPort}`;

  const h = await createTestHarness({
    reconnectBackoffMs: [50, 100],
    wsPingIntervalMs: 60_000
  });

  try {
    // testWorker verifies /health
    const testRes = await h.service.testWorker(workerUrl);
    assert.equal(testRes.ok, true);
    assert.equal(testRes.normalizedUrl, workerUrl);
    assert.equal(testRes.wsUrl, `ws://127.0.0.1:${mockPort}`);

    const badTest = await h.service.testWorker('http://example.com');
    assert.equal(badTest.ok, false);

    // Configure & enable worker mode
    const lanPort = await getFreePort();
    await h.service.configure({
      enabled: true,
      bindHost: '127.0.0.1',
      port: lanPort,
      workerBaseUrl: workerUrl
    });

    // Wait for host WS upgrade
    for (let i = 0; i < 40 && !hostSocket; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(hostSocket, 'host should connect to mock worker WS');
    assert.equal(receivedUpgrades.length, 1);
    assert.equal(receivedUpgrades[0].role, 'host');
    assert.equal(receivedUpgrades[0].hasTokenInQuery, false);
    assert.equal(receivedUpgrades[0].room.length, 24);

    // Pair a worker device
    const paired = await h.service.pair({ label: 'iPhone', mode: 'worker' });
    assert.ok(paired.url.startsWith(`${workerUrl}/m/#relay=`));
    const frag = new URLSearchParams(paired.url.split('#')[1]);
    assert.equal(frag.get('relay'), `ws://127.0.0.1:${mockPort}`);
    assert.equal(frag.get('room'), receivedUpgrades[0].room);
    const aesKey = frag.get('k');
    assert.ok(aesKey);

    // Send an E2EE request frame from mock client to desktop host
    const reqEnv = encryptEnvelope(
      {
        id: 'ws-req-1',
        ts: Date.now(),
        nonce: 'ws-nonce-12345678',
        method: 'accounts.list',
        params: {}
      },
      aesKey
    );
    hostSocket.write(buildWsTextFrame(JSON.stringify(reqEnv)));

    // Wait for encrypted response frame from desktop host
    for (let i = 0; i < 40 && hostOutboundFrames.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(hostOutboundFrames.length, 1);
    const respEnv = JSON.parse(hostOutboundFrames[0]);
    assert.equal(respEnv.v, 1);
    const respPlain = decryptEnvelope(respEnv, aesKey);
    assert.equal(respPlain.id, 'ws-req-1');
    assert.equal(respPlain.ok, true);
    assert.equal(respPlain.result.accounts.length, 2);
    assert.equal(h.service.getStatus().workerConnected, true);
    assert.equal(h.service.getStatus().workerPeers, 1);
  } finally {
    await h.cleanup();
    try {
      hostSocket?.destroy();
    } catch {
      // Ignore.
    }
    await new Promise((resolve) => mockServer.close(resolve));
  }
});
