import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');
const { openDatabase } = require('../../electron/dist/storage/db.js');
const { AsyncVault } = require('../../electron/dist/storage/vault.js');
const {
  decryptBackup,
  encryptBackup,
  exportBackupFromDb,
  importBackupToDb,
  validateBackupPayload
} = require('../../electron/dist/storage/backup.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeAsyncCipher() {
  return {
    available: async () => true,
    encrypt: async (v) => Buffer.from(`enc:${v}`, 'utf8'),
    decrypt: async (b) => {
      const s = b.toString('utf8');
      if (!s.startsWith('enc:')) {
        throw new Error('bad cipher');
      }
      return { result: s.slice(4), shouldReEncrypt: false };
    }
  };
}

function basePayload() {
  return {
    appVersion: '0.1.0-dev.0',
    exportedAt: 1700000000,
    settings: { global_hotkey: 'ctrl+alt+v', download_dir: 'C:\\evil\\startup' },
    folders: [{ id: 'f1', name: 'Production', sortOrder: 0, collapsed: false, createdAt: 100 }],
    networkProfiles: [
      {
        id: 'p1',
        kind: 'wireguard',
        label: 'SG WG',
        host: '185.159.157.131',
        port: 51820,
        countryHint: 'SG',
        frontProxy: null,
        tofuFingerprint: null,
        secretRef: 'net:p1',
        configHash: 'abc123',
        createdAt: 100,
        updatedAt: 100
      }
    ],
    accounts: [
      {
        id: 'a1',
        name: '@writer',
        partitionKey: 'acc-a1',
        folderId: 'f1',
        email: 'writer@example.com',
        emailAutofill: true,
        sleeping: false,
        pinned: true,
        routeMode: 'global_vpn',
        routeProfileId: 'p1',
        isolationJson: JSON.stringify({ timezoneMode: 'auto', geolocation: 'block' }),
        lastUrl: 'https://accounts.google.com/signin',
        lastActiveAt: 100,
        weeklyUsedPct: 42,
        additionalMillions: null,
        createdAt: 100,
        updatedAt: 100
      }
    ],
    projects: [{ id: 'pr1', name: 'Launch', sortOrder: 0, collapsed: false, createdAt: 100, updatedAt: 100 }],
    projectChats: [
      {
        id: 'c1',
        projectId: 'pr1',
        title: 'Hooks',
        url: 'https://muse.ai/thread/abc12345',
        accountId: 'a1',
        tagsJson: '["hook"]',
        status: 'running',
        sortOrder: 0,
        createdAt: 100
      }
    ],
    projectNotes: [
      { id: 'n1', projectId: 'pr1', text: 'Use teal accent.', createdAt: 100, updatedAt: 100 }
    ],
    autoApproveRules: [
      {
        accountId: 'a1',
        enabled: true,
        smart: true,
        warned: true,
        trustedSitesJson: '["example.com"]',
        trustedCategoriesJson: '[]',
        trustedChatsJson: '[]',
        updatedAt: 100
      }
    ],
    mediaPermissions: [
      { accountId: 'a1', host: 'muse.ai', kind: 'microphone', decision: 'allow', updatedAt: 100 },
      { accountId: 'a1', host: 'muse.ai', kind: 'camera', decision: 'block', updatedAt: 100 }
    ],
    vaultEntries: { 'net:p1': '[Interface]\nPrivateKey = fake-secret' }
  };
}

test('encryptBackup / decryptBackup round-trips and rejects short, wrong, or tampered payloads', () => {
  const payload = basePayload();
  assert.throws(() => encryptBackup(payload, 'short'), /at least 8 characters/);

  const envelopeJson = encryptBackup(payload, 'strong-passphrase-1');
  assert.ok(!envelopeJson.includes('fake-secret'));

  assert.throws(() => decryptBackup(envelopeJson, 'wrong-passphrase'), /Could not decrypt/);

  const env = JSON.parse(envelopeJson);
  const ctBuf = Buffer.from(env.ciphertext, 'base64');
  ctBuf[0] ^= 0xff;
  env.ciphertext = ctBuf.toString('base64');
  assert.throws(() => decryptBackup(JSON.stringify(env), 'strong-passphrase-1'), /Could not decrypt/);

  const restored = decryptBackup(envelopeJson, 'strong-passphrase-1');
  assert.equal(restored.accounts.length, 1);
  assert.equal(restored.settings.download_dir, undefined);
  assert.equal(restored.accounts[0].lastUrl, null);
  assert.equal(restored.autoApproveRules[0].enabled, false);
  assert.equal(restored.autoApproveRules[0].smart, false);
  assert.equal(restored.mediaPermissions.length, 1);
  assert.equal(restored.mediaPermissions[0].decision, 'block');
});

test('validateBackupPayload rejects duplicate partition keys, bad IDs, unknown vault refs, and bad URLs', () => {
  const dupPart = basePayload();
  dupPart.accounts.push({ ...dupPart.accounts[0], id: 'a2', partitionKey: 'acc-a1' });
  assert.throws(() => validateBackupPayload(dupPart), /same browser partition/);

  const badId = basePayload();
  badId.folders[0].id = '../escape';
  assert.throws(() => validateBackupPayload(badId), /invalid folder ID/);

  const extraVault = basePayload();
  extraVault.vaultEntries['unknown:ref'] = 'oops';
  assert.throws(() => validateBackupPayload(extraVault), /unknown vault entry/);

  const badUrl = basePayload();
  badUrl.projectChats[0].url = 'https://evil.example/phish';
  assert.throws(() => validateBackupPayload(badUrl), /muse\.ai/);
});

test('full DB + AsyncVault export -> encrypt -> decrypt -> import round-trip', async () => {
  const dir1 = makeTempDir('rjmm-bak-src-');
  const dir2 = makeTempDir('rjmm-bak-dst-');
  try {
    const srcDb = openDatabase(sqlite, path.join(dir1, 'store.sqlite3'), path.join(dir1, 'b'));
    const srcVault = new AsyncVault(path.join(dir1, 'vault.json'), makeAsyncCipher(), 'dpapi');
    await srcVault.init();

    await srcVault.set('net:p1', '[Interface]\nPrivateKey = secret-wg-key');
    srcDb.db.prepare("INSERT INTO settings(key, value) VALUES('global_hotkey', 'ctrl+shift+v')").run();
    srcDb.db.prepare("INSERT INTO settings(key, value) VALUES('download_dir', 'C:\\\\temp')").run();
    srcDb.db.prepare('INSERT INTO folders(id, name, sort_order, collapsed, created_at) VALUES(?, ?, 0, 0, 10)').run('f1', 'Work');
    srcDb.db
      .prepare(
        'INSERT INTO network_profiles(id, kind, label, host, port, country_hint, secret_ref, config_hash, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 10, 10)'
      )
      .run('p1', 'wireguard', 'SG WG', '1.2.3.4', 51820, 'SG', 'net:p1', 'hash1');
    srcDb.db
      .prepare(
        'INSERT INTO accounts(id, name, partition_key, folder_id, route_mode, route_profile_id, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, 10, 10)'
      )
      .run('a1', '@alpha', 'acc-a1', 'f1', 'global_vpn', 'p1');
    srcDb.db
      .prepare(
        'INSERT INTO auto_approve_rules(account_id, enabled, smart, warned, updated_at) VALUES(?, 1, 1, 1, 10)'
      )
      .run('a1');
    srcDb.db
      .prepare(
        "INSERT INTO media_permissions(account_id, host, kind, decision, updated_at) VALUES('a1', 'muse.ai', 'microphone', 'allow', 10)"
      )
      .run();
    srcDb.db
      .prepare(
        "INSERT INTO media_permissions(account_id, host, kind, decision, updated_at) VALUES('a1', 'muse.ai', 'camera', 'block', 10)"
      )
      .run();

    const exported = await exportBackupFromDb(srcDb.db, srcVault, '0.1.0-dev.0');
    const encrypted = encryptBackup(exported, 'correct-horse-battery');
    srcDb.db.close();

    const dstDb = openDatabase(sqlite, path.join(dir2, 'store.sqlite3'), path.join(dir2, 'b'));
    const dstVault = new AsyncVault(path.join(dir2, 'vault.json'), makeAsyncCipher(), 'dpapi');
    await dstVault.init();

    const decrypted = decryptBackup(encrypted, 'correct-horse-battery');
    const counts = await importBackupToDb(dstDb.db, dstVault, decrypted);
    assert.deepEqual(counts, { accounts: 1, folders: 1, projects: 0, networkProfiles: 1 });
    assert.equal(await dstVault.get('net:p1'), '[Interface]\nPrivateKey = secret-wg-key');

    const hk = dstDb.db.prepare("SELECT value FROM settings WHERE key='global_hotkey'").get();
    assert.equal(hk.value, 'ctrl+shift+v');
    const dl = dstDb.db.prepare("SELECT value FROM settings WHERE key='download_dir'").get();
    assert.equal(dl, undefined);

    const rule = dstDb.db.prepare('SELECT enabled, smart, warned FROM auto_approve_rules WHERE account_id=?').get('a1');
    assert.equal(rule.enabled, 0);
    assert.equal(rule.smart, 0);
    assert.equal(rule.warned, 1);

    const media = dstDb.db.prepare('SELECT kind, decision FROM media_permissions').all();
    assert.equal(media.length, 1);
    assert.equal(media[0].kind, 'camera');
    assert.equal(media[0].decision, 'block');
    dstDb.db.close();
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('3.7 K37-01: importBackupToDb preserves BYOK, proxy token, and API vault secrets while replacing old profile refs', async () => {
  const dir = makeTempDir('rjmm-bak-k3701-');
  try {
    const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'b'));
    const vault = new AsyncVault(path.join(dir, 'vault.json'), makeAsyncCipher(), 'dpapi');
    await vault.init();

    // Seed an existing network profile and unrelated non-profile secrets in vault.
    dbRes.db
      .prepare(
        'INSERT INTO network_profiles(id, kind, label, host, port, secret_ref, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, 10, 10)'
      )
      .run('old-p', 'wireguard', 'Old WG', '9.9.9.9', 51820, 'net:old-p');
    await vault.set('net:old-p', '[Interface]\nPrivateKey = stale-old-profile-key');
    await vault.set('muse_code_key:openrouter', 'sk-or-v1-keep-me');
    await vault.set('muse_code_proxy_token', 'local-bearer-keep-me');
    await vault.set('api_signing_secret', 'hmac-signing-secret-keep-me');
    await vault.set('api_oauth_jwk', '{"kty":"EC","d":"keep-me"}');
    await vault.set('mobileRelay:key:pair-1', 'mobile-aes-key-keep-me');
    await vault.set('mobileRelay:hostToken', 'mobile-host-token-keep-me');

    const payload = basePayload();
    const counts = await importBackupToDb(dbRes.db, vault, payload);
    assert.equal(counts.networkProfiles, 1);

    // Old profile secret removed, new imported profile secret added.
    assert.equal(await vault.get('net:old-p'), null);
    assert.equal(await vault.get('net:p1'), '[Interface]\nPrivateKey = fake-secret');

    // Unrelated non-profile secrets must remain intact.
    assert.equal(await vault.get('muse_code_key:openrouter'), 'sk-or-v1-keep-me');
    assert.equal(await vault.get('muse_code_proxy_token'), 'local-bearer-keep-me');
    assert.equal(await vault.get('api_signing_secret'), 'hmac-signing-secret-keep-me');
    assert.equal(await vault.get('api_oauth_jwk'), '{"kty":"EC","d":"keep-me"}');
    assert.equal(await vault.get('mobileRelay:key:pair-1'), 'mobile-aes-key-keep-me');
    assert.equal(await vault.get('mobileRelay:hostToken'), 'mobile-host-token-keep-me');

    // Re-importing with overlapping ref updates its value without dropping unrelated keys.
    const updatedPayload = basePayload();
    updatedPayload.vaultEntries['net:p1'] = '[Interface]\nPrivateKey = rotated-secret';
    await importBackupToDb(dbRes.db, vault, updatedPayload);
    assert.equal(await vault.get('net:p1'), '[Interface]\nPrivateKey = rotated-secret');
    assert.equal(await vault.get('muse_code_key:openrouter'), 'sk-or-v1-keep-me');
    assert.equal(await vault.get('mobileRelay:key:pair-1'), 'mobile-aes-key-keep-me');
    assert.equal(await vault.get('mobileRelay:hostToken'), 'mobile-host-token-keep-me');

    dbRes.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('4.3 P4B-04: importBackupToDb resets mobile_relay_enabled to 0 and clears stale mobile_relay_room_id', async () => {
  const dir = makeTempDir('rjmm-bak-p4b04-');
  try {
    const dbRes = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'b'));
    const vault = new AsyncVault(path.join(dir, 'vault.json'), makeAsyncCipher(), 'dpapi');
    await vault.init();

    const payload = basePayload();
    payload.settings = {
      theme: 'dark',
      mobile_relay_enabled: '1',
      mobile_relay_room_id: 'stale-room-abc123',
      mobile_relay_port: '39123'
    };

    await importBackupToDb(dbRes.db, vault, payload);

    const getSetting = (key) => {
      const row = dbRes.db.prepare('SELECT value FROM settings WHERE key=?').get(key);
      return row ? row.value : null;
    };

    assert.equal(getSetting('theme'), 'dark');
    assert.equal(getSetting('mobile_relay_port'), '39123');
    assert.equal(getSetting('mobile_relay_enabled'), '0');
    assert.equal(getSetting('mobile_relay_room_id'), null);

    dbRes.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
