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
  ALLOWED_PWA_FILES,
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
  WS_DECRYPT_COOLDOWN_MS,
  WS_DECRYPT_FAIL_LIMIT,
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
      assert.equal(SCHEMA_VERSION, 9);
      assert.equal(upgraded.migratedFrom, 7);
      assert.equal(readSchemaVersion(upgraded.db), 9);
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
    assert.ok(MOBILE_PWA_CSP.includes("font-src 'self'"));
    assert.ok(MOBILE_PWA_CSP.includes("form-action 'none'"));
    assert.ok(MOBILE_PWA_CSP.includes("object-src 'none'"));
    assert.equal(idx.headers['x-content-type-options'], 'nosniff');
    assert.equal(idx.headers['referrer-policy'], 'no-referrer');
    assert.equal(idx.headers['access-control-allow-origin'], undefined);

    // M-99: ALLOWED_PWA_FILES blocks non-allowlisted files even if present inside mobileDir
    assert.ok(ALLOWED_PWA_FILES.has('index.html'));
    assert.ok(ALLOWED_PWA_FILES.has('fonts/inter-var.woff2'));
    assert.equal(ALLOWED_PWA_FILES.has('internal-debug.txt'), false);
    fs.writeFileSync(path.join(h.mobileDir, 'internal-debug.txt'), 'SHOULD-NOT-SERVE', 'utf8');
    const blockedStatic = await rawHttpRequest({
      port,
      reqPath: '/m/internal-debug.txt',
      host: goodHost
    });
    assert.equal(blockedStatic.status, 404);
    assert.equal(blockedStatic.body.includes('SHOULD-NOT-SERVE'), false);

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

// ------------------------------------------------------------------ 8. Phase 4.3 hardening tests

test('P4B-02: invalid bind host preserves lanError after stopLanServer', async () => {
  const h = await createTestHarness({
    networkInterfaces: () => ({
      WAN: [
        {
          address: '8.8.8.8',
          family: 'IPv4',
          internal: false,
          netmask: '255.255.255.0',
          mac: '',
          cidr: null
        }
      ]
    })
  });
  try {
    // Bypass configure validation by writing an invalid bind host via mocked listInterfaces override.
    // Force listInterfaces() to return a disallowed public IPv4 to trigger the guard inside applyRunningState.
    h.service.listInterfaces = () => [
      { address: '8.8.8.8', name: 'WAN', kind: 'lan', label: '8.8.8.8 (WAN)' }
    ];
    const st = await h.service.configure({ enabled: true, bindHost: '' });
    assert.equal(st.lanRunning, false);
    assert.ok(
      typeof st.lanError === 'string' && st.lanError.includes('not an allowed'),
      `expected preserved lanError, got: ${st.lanError}`
    );
  } finally {
    await h.cleanup();
  }
});

test('P4B-03: wrangler.toml run_worker_first includes "/", worker.js enforces CSP, WS Origin, and optional RELAY_SECRET, transport.js restricts #host=', async () => {
  const repoRoot = path.resolve(
    path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
    '..',
    '..'
  );
  const wranglerToml = fs.readFileSync(path.join(repoRoot, 'relay-worker', 'wrangler.toml'), 'utf8');
  assert.match(wranglerToml, /run_worker_first\s*=\s*\[[^\]]*"\/"[^\]]*\]/);

  const workerMod = await import('../../relay-worker/src/worker.js');
  const workerDefault = workerMod.default;
  const transportMod = await import('../../frontend/mobile/transport.js');

  const prevWsPair = globalThis.WebSocketPair;
  const prevResponse = globalThis.Response;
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
  const makePair = () => {
    const mk = () => ({ closed: false, sent: [], send(d) { this.sent.push(d); }, close() { this.closed = true; } });
    return { 0: mk(), 1: mk() };
  };
  globalThis.WebSocketPair = function WebSocketPair() { return makePair(); };
  globalThis.Response = WorkerResponse;

  try {
    const envAssets = {
      ASSETS: {
        fetch: async () => new WorkerResponse('<!doctype html>', { status: 200 })
      },
      RELAY_ROOM: {
        idFromName: (n) => n,
        get: () => ({
          fetch: async () => new WorkerResponse(null, { status: 101, headers: { 'Sec-WebSocket-Protocol': RELAY_SUBPROTOCOL } })
        })
      }
    };

    // Root "/" and "/m/" emit strict CSP with no unsafe-inline and exact same-origin wss connect-src
    const rootRes = await workerDefault.fetch(new Request('https://relay.example.workers.dev/'), envAssets);
    assert.equal(rootRes.status, 200);
    const csp = rootRes.headers.get('Content-Security-Policy') || '';
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(csp.includes("font-src 'self'"));
    assert.ok(csp.includes("connect-src 'self' wss://relay.example.workers.dev"));
    assert.ok(csp.includes("base-uri 'none'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.equal(csp.includes('unsafe-inline'), false);

    // /health also includes CSP
    const healthRes = await workerDefault.fetch(new Request('https://relay.example.workers.dev/health'), envAssets);
    assert.ok((healthRes.headers.get('Content-Security-Policy') || '').includes("default-src 'self'"));

    // /ws Origin validation: missing allowed, same-origin allowed, mismatched 403
    const wsUrl = 'https://relay.example.workers.dev/ws?room=room_12345678901234567890&role=client';
    const noOrigin = await workerDefault.fetch(new Request(wsUrl, { headers: { Upgrade: 'websocket' } }), envAssets);
    assert.equal(noOrigin.status, 101);
    const sameOrigin = await workerDefault.fetch(
      new Request(wsUrl, { headers: { Upgrade: 'websocket', Origin: 'https://relay.example.workers.dev' } }),
      envAssets
    );
    assert.equal(sameOrigin.status, 101);
    const badOrigin = await workerDefault.fetch(
      new Request(wsUrl, { headers: { Upgrade: 'websocket', Origin: 'https://evil.example' } }),
      envAssets
    );
    assert.equal(badOrigin.status, 403);
    assert.ok((badOrigin.headers.get('Content-Security-Policy') || '').includes("default-src 'self'"));

    // Optional RELAY_SECRET gate
    const envSecret = { ...envAssets, RELAY_SECRET: 'super_secret_gate_value_99' };
    const noSecret = await workerDefault.fetch(new Request(wsUrl, { headers: { Upgrade: 'websocket' } }), envSecret);
    assert.equal(noSecret.status, 403);
    const wrongSecret = await workerDefault.fetch(
      new Request(wsUrl, { headers: { Upgrade: 'websocket', 'X-Relay-Secret': 'wrong' } }),
      envSecret
    );
    assert.equal(wrongSecret.status, 403);
    const headerSecretOk = await workerDefault.fetch(
      new Request(wsUrl, { headers: { Upgrade: 'websocket', 'X-Relay-Secret': 'super_secret_gate_value_99' } }),
      envSecret
    );
    assert.equal(headerSecretOk.status, 101);
    const protoSecretOk = await workerDefault.fetch(
      new Request(wsUrl, {
        headers: {
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, secret.super_secret_gate_value_99`
        }
      }),
      envSecret
    );
    assert.equal(protoSecretOk.status, 101);
    assert.equal(protoSecretOk.headers.get('Sec-WebSocket-Protocol'), RELAY_SUBPROTOCOL);
  } finally {
    globalThis.WebSocketPair = prevWsPair;
    globalThis.Response = prevResponse;
  }

  // transport.js #host= allowlist
  const key = generateRandomBase64Url(32);
  const token = generateRandomBase64Url(32);
  assert.equal(transportMod.isAllowedLanHostUrl('http://10.0.0.5:18422'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('http://172.16.4.2:18422'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('http://172.31.255.1:18422'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('http://192.168.1.44:18422'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('http://100.64.0.12:18422'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('http://100.127.255.254:18422'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('http://127.0.0.2:18422'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('http://localhost:18422'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('http://[::1]:18422'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('https://same.example:8443', 'https://same.example:8443'), true);
  assert.equal(transportMod.isAllowedLanHostUrl('https://evil.example'), false);
  assert.equal(transportMod.isAllowedLanHostUrl('http://169.254.1.1:18422'), false);
  assert.equal(transportMod.isAllowedLanHostUrl('http://172.32.0.1:18422'), false);
  assert.equal(transportMod.isAllowedLanHostUrl('http://100.128.0.1:18422'), false);
  assert.equal(transportMod.isAllowedLanHostUrl('http://0.0.0.0:18422'), false);
  assert.equal(transportMod.isAllowedLanHostUrl('http://user:pass@192.168.1.1:18422'), false);

  assert.equal(
    transportMod.parsePairingFragment(
      `http://192.168.1.44:18422/m/#t=${token}&k=${key}&host=${encodeURIComponent('https://evil.example')}`
    ),
    null
  );
  assert.deepEqual(
    transportMod.parsePairingFragment(
      `http://192.168.1.44:18422/m/#t=${token}&k=${key}&host=${encodeURIComponent('http://100.64.5.6:18422')}`
    ),
    { mode: 'lan', hostUrl: 'http://100.64.5.6:18422', token, key }
  );
  const badStorage = {
    getItem: () =>
      JSON.stringify({ mode: 'lan', hostUrl: 'https://evil.example', token, key })
  };
  assert.equal(transportMod.loadSavedConnection({ storage: badStorage }), null);
});

test('P4B-05: testWorker enforces redirect error and 64 KiB response cap', async () => {
  const seenOpts = [];
  let mode = 'ok';
  let cancelled = false;
  const fakeFetch = async (_url, opts) => {
    seenOpts.push(opts);
    if (mode === 'ok') {
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify({ ok: true, service: RELAY_WORKER_SERVICE })
      };
    }
    if (mode === 'header_big') {
      return {
        status: 200,
        headers: new Headers({ 'content-length': String(MAX_BODY_BYTES + 1) }),
        body: {
          cancel: async () => { cancelled = true; }
        }
      };
    }
    if (mode === 'stream_big') {
      let sent = false;
      const reader = {
        async read() {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: new Uint8Array(MAX_BODY_BYTES + 10) };
        },
        async cancel() {
          cancelled = true;
        },
        releaseLock() {}
      };
      return {
        status: 200,
        headers: new Headers(),
        body: { getReader: () => reader }
      };
    }
    throw new Error('redirected');
  };

  const h = await createTestHarness({ fetchImpl: fakeFetch });
  try {
    const okRes = await h.service.testWorker('https://relay.example.com');
    assert.equal(okRes.ok, true);
    assert.equal(seenOpts[0].redirect, 'error');

    mode = 'header_big';
    cancelled = false;
    const hdrRes = await h.service.testWorker('https://relay.example.com');
    assert.equal(hdrRes.ok, false);
    assert.ok(hdrRes.detail.includes('64 KiB'));
    assert.equal(cancelled, true);

    mode = 'stream_big';
    cancelled = false;
    const strmRes = await h.service.testWorker('https://relay.example.com');
    assert.equal(strmRes.ok, false);
    assert.ok(strmRes.detail.includes('64 KiB'));
    assert.equal(cancelled, true);
  } finally {
    await h.cleanup();
  }
});

test('P4B-06: opQueue serialization, disposed guard, Worker key cache, decrypt failure throttle, and room rotation on revoke', async () => {
  let fakeNow = 1_700_000_000_000;
  const wsCalls = [];
  const fakeSockets = [];
  const makeFakeWs = (url, protos) => {
    const listeners = new Map();
    const sock = {
      url,
      protos,
      readyState: 1,
      sent: [],
      closed: false,
      send(data) { this.sent.push(data); },
      close() { this.closed = true; this.readyState = 3; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      emit(type, ev) {
        for (const fn of listeners.get(type) || []) fn(ev);
      }
    };
    wsCalls.push({ url, protos });
    fakeSockets.push(sock);
    return sock;
  };

  const h = await createTestHarness({
    now: () => fakeNow,
    webSocketFactory: makeFakeWs,
    wsPingIntervalMs: 60_000
  });

  try {
    const port = await getFreePort();
    // Concurrent configure calls serialize cleanly via opQueue
    await Promise.all([
      h.service.configure({ bindHost: '127.0.0.1', port }),
      h.service.configure({ workerBaseUrl: 'https://relay.example.workers.dev', enabled: true })
    ]);
    await new Promise((r) => setTimeout(r, 15));

    const paired1 = await h.service.pair({ label: 'Phone A', mode: 'worker' });
    const frag1 = new URLSearchParams(paired1.url.split('#')[1]);
    const room1 = frag1.get('room');
    const key1 = frag1.get('k');
    const hostToken1 = await h.vault.get(MOBILE_RELAY_VAULT_KEYS.hostToken);
    assert.ok(room1 && key1 && hostToken1);

    const sock1 = fakeSockets[fakeSockets.length - 1];
    sock1.emit('open', {});

    // Wrap vault.get to count reads during steady-state Worker frames
    let vaultGetCalls = 0;
    const origGet = h.vault.get.bind(h.vault);
    h.vault.get = async (k) => {
      if (k.startsWith(MOBILE_RELAY_VAULT_KEYS.keyPrefix)) {
        vaultGetCalls += 1;
      }
      return origGet(k);
    };

    for (let i = 0; i < 3; i += 1) {
      const env = encryptEnvelope(
        { id: `cache-${i}`, ts: fakeNow, nonce: `cache-nonce-${i}-abcdef`, method: 'ping', params: {} },
        key1
      );
      sock1.emit('message', { data: JSON.stringify(env) });
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(sock1.sent.length, 3);
    assert.equal(vaultGetCalls, 0, 'Worker key should already be cached in memory after pair()');

    // Consecutive decrypt failures trigger cooldown drop
    const wrongKey = generateRandomBase64Url(32);
    for (let i = 0; i < WS_DECRYPT_FAIL_LIMIT; i += 1) {
      const badEnv = encryptEnvelope(
        { id: `bad-${i}`, ts: fakeNow, nonce: `bad-nonce-${i}-abcdef`, method: 'ping', params: {} },
        wrongKey
      );
      sock1.emit('message', { data: JSON.stringify(badEnv) });
      await new Promise((r) => setTimeout(r, 5));
    }
    // During cooldown, even a valid frame is dropped
    const validDuringCooldown = encryptEnvelope(
      { id: 'drop-me', ts: fakeNow, nonce: 'drop-nonce-123456', method: 'ping', params: {} },
      key1
    );
    sock1.emit('message', { data: JSON.stringify(validDuringCooldown) });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sock1.sent.length, 3, 'Frame during decrypt cooldown must be dropped');

    // After cooldown window expires, valid frame succeeds again and resets counter
    fakeNow += WS_DECRYPT_COOLDOWN_MS + 1;
    const validAfterCooldown = encryptEnvelope(
      { id: 'after-cd', ts: fakeNow, nonce: 'after-cd-nonce-1234', method: 'ping', params: {} },
      key1
    );
    sock1.emit('message', { data: JSON.stringify(validAfterCooldown) });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sock1.sent.length, 4);

    // Revoking a LAN pairing does NOT rotate roomId
    const lanPair = await h.service.pair({ label: 'LAN Tab', mode: 'lan' });
    const lanRevoke = await h.service.revoke(lanPair.pairingId);
    assert.equal(lanRevoke.roomRotated, false);
    assert.equal(h.service.getStatus().roomId, room1);

    // Revoking a Worker pairing rotates roomId & hostToken and reconnects WS to new room
    const workerRevoke = await h.service.revoke(paired1.pairingId);
    assert.equal(workerRevoke.roomRotated, true);
    const room2 = h.service.getStatus().roomId;
    const hostToken2 = await h.vault.get(MOBILE_RELAY_VAULT_KEYS.hostToken);
    assert.notEqual(room2, room1);
    assert.notEqual(hostToken2, hostToken1);
    assert.equal(sock1.closed, true);
    await new Promise((r) => setTimeout(r, 15));
    const latestWsUrl = wsCalls[wsCalls.length - 1].url;
    assert.ok(latestWsUrl.includes(`room=${encodeURIComponent(room2)}`));

    // dispose() marks service disposed and rejects subsequent lifecycle calls
    await h.service.dispose();
    await assert.rejects(() => h.service.start(), (err) => err instanceof MobileRelayError && err.code === 'disposed');
    await assert.rejects(() => h.service.configure({ port: 18423 }), (err) => err instanceof MobileRelayError && err.code === 'disposed');
    await h.service.dispose(); // idempotent
  } finally {
    await h.cleanup();
  }
});

test('M-23 & M-52: optional RELAY_SECRET works end-to-end across MobileRelayService host, worker.js, and PWA transport.js', async () => {
  const repoRoot = path.resolve(
    path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
    '..',
    '..'
  );
  // M-52: verify relay-worker/README.md points to Connect -> Mobile Relay
  const readmeText = fs.readFileSync(path.join(repoRoot, 'relay-worker', 'README.md'), 'utf8');
  assert.ok(readmeText.includes('RJ Musmul -> Connect -> Mobile Relay'));
  assert.equal(readmeText.includes('Settings -> Network & Routing -> Mobile Companion'), false);

  const workerMod = await import('../../relay-worker/src/worker.js');
  const workerDefault = workerMod.default;
  const { RelayRoom } = workerMod;
  const transportMod = await import('../../frontend/mobile/transport.js');

  const prevWsPair = globalThis.WebSocketPair;
  const prevResponse = globalThis.Response;

  class MockResponse {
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
  }

  // Paired in-memory WebSocket bridge connecting clientSide <-> serverSide inside RelayRoom.
  function createBridgedPair(roomRef) {
    const mkSide = () => ({
      readyState: 1,
      protocol: '',
      listeners: new Map(),
      peer: null,
      isServer: false,
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(fn);
      },
      emit(type, ev) {
        for (const fn of this.listeners.get(type) || []) fn(ev);
      },
      send(data) {
        if (this.isServer) {
          queueMicrotask(() => this.peer.emit('message', { data }));
        } else {
          queueMicrotask(() => {
            void roomRef.current.webSocketMessage(this.peer, data);
          });
        }
      },
      close(code = 1000, reason = '') {
        this.readyState = 3;
        if (this.isServer) {
          queueMicrotask(() => this.peer.emit('close', { code, reason }));
        } else {
          queueMicrotask(() => {
            void roomRef.current.webSocketClose(this.peer);
          });
        }
      }
    });
    const clientSide = mkSide();
    const serverSide = mkSide();
    serverSide.isServer = true;
    clientSide.peer = serverSide;
    serverSide.peer = clientSide;
    return { 0: clientSide, 1: serverSide };
  }

  const doStorage = new Map();
  const acceptedSockets = [];
  const roomRef = { current: null };
  const fakeDoState = {
    storage: {
      get: async (k) => doStorage.get(k),
      put: async (k, v) => {
        doStorage.set(k, v);
      }
    },
    acceptWebSocket(ws, tags) {
      acceptedSockets.push({ ws, tags });
    },
    getWebSockets(tag) {
      return acceptedSockets
        .filter((e) => e.ws.readyState === 1 && (!tag || e.tags.includes(tag)))
        .map((e) => e.ws);
    },
    getTags(ws) {
      const entry = acceptedSockets.find((e) => e.ws === ws);
      return entry ? entry.tags : [];
    }
  };
  roomRef.current = new RelayRoom(fakeDoState);

  const RELAY_SECRET = 'relay_gate_secret_42';
  const workerEnv = {
    RELAY_SECRET,
    RELAY_ROOM: {
      idFromName: (n) => n,
      get: () => roomRef.current
    }
  };

  globalThis.WebSocketPair = function WebSocketPair() {
    return createBridgedPair(roomRef);
  };
  globalThis.Response = MockResponse;

  const observedHostProtos = [];
  const hostWsFactory = (wsUrl, protocols) => {
    observedHostProtos.push([...protocols]);
    const httpUrl = wsUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
    const listeners = new Map();
    const wrapper = {
      readyState: 0,
      protocol: '',
      inner: null,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      send(data) {
        this.inner?.send(data);
      },
      close(code, reason) {
        this.readyState = 3;
        this.inner?.close(code, reason);
      }
    };
    const emit = (type, ev) => {
      for (const fn of listeners.get(type) || []) fn(ev);
    };
    void workerDefault
      .fetch(
        new Request(httpUrl, {
          headers: {
            Upgrade: 'websocket',
            'Sec-WebSocket-Protocol': protocols.join(', ')
          }
        }),
        workerEnv
      )
      .then((res) => {
        if (res.status !== 101 || !res.webSocket) {
          wrapper.readyState = 3;
          emit('error', { status: res.status });
          emit('close', { code: 1006 });
          return;
        }
        wrapper.inner = res.webSocket;
        wrapper.protocol = res.headers.get('Sec-WebSocket-Protocol') || '';
        wrapper.readyState = 1;
        res.webSocket.addEventListener('message', (ev) => emit('message', ev));
        res.webSocket.addEventListener('close', (ev) => {
          wrapper.readyState = 3;
          emit('close', ev);
        });
        emit('open', {});
      });
    return wrapper;
  };

  const h = await createTestHarness({
    webSocketFactory: hostWsFactory,
    wsPingIntervalMs: 60_000,
    reconnectBackoffMs: [50, 100]
  });

  try {
    // Reject invalid secret containing whitespace or comma
    await assert.rejects(
      () => h.service.configure({ workerSecret: 'bad secret,value' }),
      (err) => err instanceof MobileRelayError
    );

    const port = await getFreePort();
    const st = await h.service.configure({
      enabled: true,
      bindHost: '127.0.0.1',
      port,
      workerBaseUrl: 'https://relay.example.workers.dev',
      workerSecret: RELAY_SECRET
    });
    assert.equal(st.workerSecretConfigured, true);
    assert.equal(await h.vault.get(MOBILE_RELAY_VAULT_KEYS.workerSecret), RELAY_SECRET);

    // Ensure secret is NEVER stored in SQLite settings table
    const allSettings = h.db.prepare('SELECT key, value FROM settings').all();
    assert.equal(
      JSON.stringify(allSettings).includes(RELAY_SECRET),
      false,
      'workerSecret must never be stored in SQLite'
    );

    // Wait for host WS handshake through worker.js with matching RELAY_SECRET
    for (let i = 0; i < 40 && !h.service.getStatus().workerConnected; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(h.service.getStatus().workerConnected, true);
    assert.ok(observedHostProtos.length >= 1);
    assert.ok(observedHostProtos[0].includes(`secret.${RELAY_SECRET}`));

    // Pair a Worker device -> fragment includes &s=<secret>
    const paired = await h.service.pair({ label: 'Secret Phone', mode: 'worker' });
    assert.ok(paired.url.includes(`&s=${encodeURIComponent(RELAY_SECRET)}`));

    // Verify PWA transport parses &s= cleanly
    const parsedCfg = transportMod.parsePairingFragment(
      paired.url,
      'https://relay.example.workers.dev'
    );
    assert.ok(parsedCfg);
    assert.equal(parsedCfg.mode, 'worker');
    assert.equal(parsedCfg.workerSecret, RELAY_SECRET);

    const roomWsUrl = `https://relay.example.workers.dev/ws?room=${encodeURIComponent(parsedCfg.roomId)}&role=client`;

    // Missing secret -> 403 from worker.js
    const noSecretRes = await workerDefault.fetch(
      new Request(roomWsUrl, {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://relay.example.workers.dev',
          'Sec-WebSocket-Protocol': RELAY_SUBPROTOCOL
        }
      }),
      workerEnv
    );
    assert.equal(noSecretRes.status, 403);

    // Wrong secret -> 403 from worker.js
    const wrongSecretRes = await workerDefault.fetch(
      new Request(roomWsUrl, {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://relay.example.workers.dev',
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, secret.wrong_secret_99`
        }
      }),
      workerEnv
    );
    assert.equal(wrongSecretRes.status, 403);

    // Matching secret via client subprotocol -> 101 and full E2EE RPC round-trip
    const clientUpgrade = await workerDefault.fetch(
      new Request(roomWsUrl, {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://relay.example.workers.dev',
          'Sec-WebSocket-Protocol': `${RELAY_SUBPROTOCOL}, secret.${parsedCfg.workerSecret}`
        }
      }),
      workerEnv
    );
    assert.equal(clientUpgrade.status, 101);
    assert.equal(clientUpgrade.headers.get('Sec-WebSocket-Protocol'), RELAY_SUBPROTOCOL);

    const clientFrames = [];
    clientUpgrade.webSocket.addEventListener('message', (ev) => clientFrames.push(String(ev.data)));
    const reqEnv = encryptEnvelope(
      { id: 'sec-e2e-1', ts: Date.now(), nonce: 'sec-nonce-12345678', method: 'ping', params: {} },
      parsedCfg.key
    );
    clientUpgrade.webSocket.send(JSON.stringify(reqEnv));

    for (let i = 0; i < 40; i += 1) {
      const encReply = clientFrames
        .map((s) => {
          try {
            return JSON.parse(s);
          } catch {
            return null;
          }
        })
        .find((m) => m && m.v === 1 && m.iv && m.ct);
      if (encReply) {
        const plain = decryptEnvelope(encReply, parsedCfg.key);
        assert.equal(plain.id, 'sec-e2e-1');
        assert.equal(plain.ok, true);
        assert.equal(plain.result.pong, true);
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(
      clientFrames.some((s) => s.includes('"v":1')),
      'expected encrypted E2EE reply routed through RELAY_SECRET-gated Worker'
    );

    // Clearing workerSecret via empty string removes from vault and omits &s= on new pairings
    const cleared = await h.service.configure({ workerSecret: '' });
    assert.equal(cleared.workerSecretConfigured, false);
    assert.equal(await h.vault.get(MOBILE_RELAY_VAULT_KEYS.workerSecret), null);
    const pairedNoSecret = await h.service.pair({ label: 'Open Phone', mode: 'worker' });
    assert.equal(pairedNoSecret.url.includes('&s='), false);
  } finally {
    await h.cleanup();
    globalThis.WebSocketPair = prevWsPair;
    globalThis.Response = prevResponse;
  }
});

test('M-63: revoking a Worker pairing preserves room/hostToken while other active Worker pairings remain, and rotates only on last revoke', async () => {
  const fakeNow = 1_700_000_000_000;
  const fakeSockets = [];
  const makeFakeWs = (url, protos) => {
    const listeners = new Map();
    const sock = {
      url,
      protos,
      readyState: 1,
      sent: [],
      closed: false,
      send(data) {
        this.sent.push(data);
      },
      close() {
        this.closed = true;
        this.readyState = 3;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      emit(type, ev) {
        for (const fn of listeners.get(type) || []) fn(ev);
      }
    };
    fakeSockets.push(sock);
    return sock;
  };

  const h = await createTestHarness({
    now: () => fakeNow,
    webSocketFactory: makeFakeWs,
    wsPingIntervalMs: 60_000
  });

  try {
    const port = await getFreePort();
    await h.service.configure({
      enabled: true,
      bindHost: '127.0.0.1',
      port,
      workerBaseUrl: 'https://relay.example.workers.dev'
    });
    await new Promise((r) => setTimeout(r, 15));

    const phoneA = await h.service.pair({ label: 'Phone A', mode: 'worker' });
    const phoneB = await h.service.pair({ label: 'Phone B', mode: 'worker' });
    const keyA = new URLSearchParams(phoneA.url.split('#')[1]).get('k');
    const keyB = new URLSearchParams(phoneB.url.split('#')[1]).get('k');
    const roomInitial = h.service.getStatus().roomId;
    const hostTokenInitial = await h.vault.get(MOBILE_RELAY_VAULT_KEYS.hostToken);
    const sockInitial = fakeSockets[fakeSockets.length - 1];
    sockInitial.emit('open', {});

    // Revoke Phone A while Phone B is still active -> NO room rotation, WS stays open!
    const revokeA = await h.service.revoke(phoneA.pairingId);
    assert.equal(revokeA.ok, true);
    assert.equal(revokeA.roomRotated, false);
    assert.equal(h.service.getStatus().roomId, roomInitial);
    assert.equal(await h.vault.get(MOBILE_RELAY_VAULT_KEYS.hostToken), hostTokenInitial);
    assert.equal(await h.vault.get(`${MOBILE_RELAY_VAULT_KEYS.keyPrefix}${phoneA.pairingId}`), null);
    assert.equal(sockInitial.closed, false);

    // Phone A's revoked key is rejected; Phone B's active key continues to work seamlessly
    sockInitial.emit('message', {
      data: JSON.stringify(
        encryptEnvelope(
          { id: 'revoked-a', ts: fakeNow, nonce: 'nonce-a-12345678', method: 'ping', params: {} },
          keyA
        )
      )
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sockInitial.sent.length, 0, 'revoked pairing key must not decrypt');

    sockInitial.emit('message', {
      data: JSON.stringify(
        encryptEnvelope(
          { id: 'active-b', ts: fakeNow, nonce: 'nonce-b-12345678', method: 'ping', params: {} },
          keyB
        )
      )
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sockInitial.sent.length, 1, 'remaining active Worker pairing must still work');
    const replyB = decryptEnvelope(JSON.parse(sockInitial.sent[0]), keyB);
    assert.equal(replyB.id, 'active-b');
    assert.equal(replyB.ok, true);

    // Revoke Phone B (LAST active Worker pairing) -> rotates roomId & hostToken and reconnects WS!
    const revokeB = await h.service.revoke(phoneB.pairingId);
    assert.equal(revokeB.ok, true);
    assert.equal(revokeB.roomRotated, true);
    assert.notEqual(h.service.getStatus().roomId, roomInitial);
    assert.notEqual(await h.vault.get(MOBILE_RELAY_VAULT_KEYS.hostToken), hostTokenInitial);
    assert.equal(sockInitial.closed, true);
  } finally {
    await h.cleanup();
  }
});
