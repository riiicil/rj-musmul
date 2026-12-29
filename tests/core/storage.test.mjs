import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');
const {
  CorruptStoreError,
  MIGRATIONS,
  MigrationError,
  SCHEMA_VERSION,
  dailyBackup,
  deleteAccountRecords,
  latestGoodBackup,
  normalizeParseBatchDefaults,
  openDatabase,
  optionalNullableString,
  optionalString,
  readSchemaVersion,
  recoverDatabaseFromLatestBackup,
  requireNonEmptyString,
  requireOneOf,
  requirePlainObject,
  requireString,
  restoreFromBackup
} = require('../../electron/dist/storage/db.js');
const { AsyncVault, SecretUnreadableError, Vault } = require('../../electron/dist/storage/vault.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('openDatabase initializes WAL schema and quick_check cleanly', () => {
  const dir = makeTempDir('rjmm-db-');
  try {
    const dbFile = path.join(dir, 'store.sqlite3');
    const backupDir = path.join(dir, 'backups');
    const res = openDatabase(sqlite, dbFile, backupDir);
    try {
      assert.equal(readSchemaVersion(res.db), SCHEMA_VERSION);
      const mode = res.db.prepare('PRAGMA journal_mode').get();
      assert.equal(String(Object.values(mode)[0]).toLowerCase(), 'wal');
      const tables = res.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name);
      assert.ok(tables.includes('accounts'));
      assert.ok(tables.includes('folders'));
      assert.ok(tables.includes('network_profiles'));
      assert.ok(tables.includes('projects'));
      assert.ok(tables.includes('project_chats'));
      assert.ok(tables.includes('project_notes'));
      assert.ok(tables.includes('auto_approve_rules'));
      assert.ok(tables.includes('auto_approve_logs'));
      assert.ok(tables.includes('media_permissions'));
      assert.ok(tables.includes('employees'));
      assert.ok(tables.includes('employee_files'));
      assert.ok(tables.includes('employee_snapshots'));
      assert.ok(tables.includes('employee_swaps'));
      assert.ok(tables.includes('employee_tasks'));
      assert.ok(tables.includes('employee_task_turns'));
      assert.ok(tables.includes('employee_task_events'));
      assert.ok(tables.includes('batches'));
      assert.ok(tables.includes('jobs'));
      assert.ok(tables.includes('attempts'));
      assert.ok(tables.includes('refs'));
      assert.ok(tables.includes('remote_sources'));
      assert.ok(tables.includes('assets'));
      assert.ok(tables.includes('extend_chains'));
      assert.ok(tables.includes('muse_conversations'));
      assert.ok(tables.includes('api_keys'));
      assert.ok(tables.includes('api_requests'));
      assert.ok(tables.includes('api_replies'));
      assert.ok(tables.includes('oauth_clients'));
      assert.ok(tables.includes('oauth_codes'));
      assert.ok(tables.includes('oauth_tokens'));
      assert.ok(tables.includes('oauth_consents'));
      assert.ok(tables.includes('muse_code_providers'));
      assert.ok(tables.includes('usage_daily'));
      assert.ok(tables.includes('usage_hourly'));
      assert.ok(tables.includes('group_chats'));
      assert.ok(tables.includes('group_chat_members'));
      assert.ok(tables.includes('group_chat_messages'));
      assert.ok(tables.includes('relay_pairings'));
      const indexes = res.db
        .prepare("SELECT name FROM sqlite_master WHERE type='index'")
        .all()
        .map((r) => r.name);
      assert.ok(indexes.includes('idx_usage_daily_date'));
      assert.ok(indexes.includes('idx_usage_hourly_ts'));
      assert.ok(indexes.includes('idx_group_chat_members_group'));
      assert.ok(indexes.includes('idx_group_chat_messages_group_seq'));
      assert.ok(indexes.includes('idx_group_chat_messages_status'));
      assert.ok(indexes.includes('idx_relay_pairings_mode_active'));
      assert.ok(indexes.includes('idx_jobs_origin'));
      assert.equal(SCHEMA_VERSION, 9);
    } finally {
      res.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('openDatabase rolls back failed migration and restores pre-upgrade backup', () => {
  const dir = makeTempDir('rjmm-mig-');
  try {
    const dbFile = path.join(dir, 'store.sqlite3');
    const backupDir = path.join(dir, 'backups');
    const init = openDatabase(sqlite, dbFile, backupDir);
    init.db
      .prepare('INSERT INTO settings(key, value) VALUES(?, ?)')
      .run('theme', 'dark');
    init.db.close();

    assert.throws(
      () =>
        openDatabase(sqlite, dbFile, backupDir, {
          targetVersion: SCHEMA_VERSION + 1,
          migrations: {
            ...MIGRATIONS,
            [SCHEMA_VERSION + 1]: 'INVALID SQL STATEMENT;'
          }
        }),
      (err) => err instanceof MigrationError && Boolean(err.restoredFrom)
    );

    const reopened = openDatabase(sqlite, dbFile, backupDir);
    try {
      assert.equal(readSchemaVersion(reopened.db), SCHEMA_VERSION);
      const row = reopened.db
        .prepare("SELECT value FROM settings WHERE key='theme'")
        .get();
      assert.equal(row.value, 'dark');
    } finally {
      reopened.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('openDatabase upgrades v1 and v3 databases to v8 with pre-upgrade backup', () => {
  const dir = makeTempDir('rjmm-v1v4-');
  try {
    const dbFile = path.join(dir, 'store.sqlite3');
    const backupDir = path.join(dir, 'backups');
    const v1 = openDatabase(sqlite, dbFile, backupDir, { targetVersion: 1 });
    v1.db
      .prepare('INSERT INTO folders(id, name, sort_order, collapsed, created_at) VALUES(?, ?, ?, ?, ?)')
      .run('f1', 'Production', 0, 0, 100);
    v1.db
      .prepare(
        'INSERT INTO accounts(id, name, partition_key, folder_id, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)'
      )
      .run('a1', 'Main', 'acc-a1', 'f1', 100, 100);
    v1.db.close();

    const upgraded = openDatabase(sqlite, dbFile, backupDir);
    try {
      assert.equal(upgraded.migratedFrom, 1);
      assert.ok(upgraded.backupPath && fs.existsSync(upgraded.backupPath));
      assert.equal(readSchemaVersion(upgraded.db), SCHEMA_VERSION);
      const acc = upgraded.db.prepare('SELECT id, folder_id FROM accounts WHERE id=?').get('a1');
      assert.equal(acc.folder_id, 'f1');
      const tables = upgraded.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name);
      for (const name of [
        'projects',
        'project_chats',
        'project_notes',
        'auto_approve_rules',
        'auto_approve_logs',
        'media_permissions',
        'employees',
        'employee_files',
        'employee_snapshots',
        'employee_swaps',
        'employee_tasks',
        'employee_task_turns',
        'employee_task_events',
        'batches',
        'jobs',
        'attempts',
        'refs',
        'remote_sources',
        'assets',
        'extend_chains',
        'muse_conversations',
        'api_keys',
        'api_requests',
        'api_replies',
        'oauth_clients',
        'oauth_codes',
        'oauth_tokens',
        'oauth_consents',
        'muse_code_providers',
        'usage_daily',
        'usage_hourly',
        'group_chats',
        'group_chat_members',
        'group_chat_messages',
        'relay_pairings'
      ]) {
        assert.ok(tables.includes(name), `missing ${name}`);
      }
    } finally {
      upgraded.db.close();
    }

    const dbFileV3 = path.join(dir, 'store-v3.sqlite3');
    const v3 = openDatabase(sqlite, dbFileV3, backupDir, { targetVersion: 3 });
    v3.db
      .prepare(
        'INSERT INTO employees(id, name, name_key, handle, created_at, updated_at, rev) VALUES(?, ?, ?, ?, ?, ?, ?)'
      )
      .run('em_1', 'Writer', 'writer', 'writer', 100, 100, 1);
    v3.db.close();

    const upgradedV3 = openDatabase(sqlite, dbFileV3, backupDir);
    try {
      assert.equal(upgradedV3.migratedFrom, 3);
      assert.ok(upgradedV3.backupPath && fs.existsSync(upgradedV3.backupPath));
      assert.equal(readSchemaVersion(upgradedV3.db), SCHEMA_VERSION);
      const emp = upgradedV3.db.prepare('SELECT id, name FROM employees WHERE id=?').get('em_1');
      assert.equal(emp.name, 'Writer');
      const v3Tables = upgradedV3.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name);
      for (const name of [
        'batches',
        'jobs',
        'assets',
        'extend_chains',
        'muse_conversations',
        'api_keys',
        'api_requests',
        'api_replies',
        'oauth_clients',
        'oauth_codes',
        'oauth_tokens',
        'oauth_consents',
        'muse_code_providers',
        'usage_daily',
        'usage_hourly',
        'group_chats',
        'group_chat_members',
        'group_chat_messages',
        'relay_pairings'
      ]) {
        assert.ok(v3Tables.includes(name), `missing ${name}`);
      }
    } finally {
      upgradedV3.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dailyBackup prunes old snapshots and restoreFromBackup recovers corrupt db', () => {
  const dir = makeTempDir('rjmm-bak-');
  try {
    const dbFile = path.join(dir, 'store.sqlite3');
    const backupDir = path.join(dir, 'backups');
    const res = openDatabase(sqlite, dbFile, backupDir);
    for (let i = 1; i <= 9; i += 1) {
      dailyBackup(res.db, backupDir, Date.UTC(2026, 11, i));
    }
    res.db.close();

    const dailyFiles = fs
      .readdirSync(backupDir)
      .filter((f) => /^daily-\d{8}\.sqlite$/.test(f))
      .sort();
    assert.equal(dailyFiles.length, 7);

    fs.writeFileSync(dbFile, 'not a sqlite database', 'utf8');
    assert.throws(() => openDatabase(sqlite, dbFile, backupDir), CorruptStoreError);

    const good = latestGoodBackup(sqlite, backupDir);
    assert.ok(good);
    const kept = restoreFromBackup(dbFile, good.path, 123456);
    assert.ok(fs.existsSync(kept));

    const recovered = openDatabase(sqlite, dbFile, backupDir);
    try {
      assert.equal(readSchemaVersion(recovered.db), SCHEMA_VERSION);
    } finally {
      recovered.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Vault encrypts, falls back loudly when plain, upgrades plain, and rejects unreadable entries', () => {
  const dir = makeTempDir('rjmm-vault-');
  try {
    const file = path.join(dir, 'vault.json');

    const plainCipher = {
      available: () => false,
      encrypt: (v) => Buffer.from(v),
      decrypt: (b) => b.toString('utf8')
    };
    const vPlain = new Vault(file, plainCipher, 'dpapi');
    vPlain.set('wg:sg', '[Interface]\nPrivateKey = test');
    assert.equal(vPlain.status().level, 'plain');
    assert.equal(vPlain.get('wg:sg'), '[Interface]\nPrivateKey = test');

    const osCipher = {
      available: () => true,
      encrypt: (v) => Buffer.from(`enc:${v}`, 'utf8'),
      decrypt: (b) => {
        const s = b.toString('utf8');
        if (!s.startsWith('enc:')) {
          throw new Error('bad key');
        }
        return s.slice(4);
      }
    };
    const vOs = new Vault(file, osCipher, 'dpapi');
    assert.equal(vOs.protectPlain(), 1);
    assert.equal(vOs.status().level, 'os');
    assert.equal(vOs.get('wg:sg'), '[Interface]\nPrivateKey = test');

    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(raw.includes('dpapi:'));
    assert.ok(!raw.includes('PrivateKey'));

    const brokenCipher = {
      available: () => true,
      encrypt: () => Buffer.alloc(0),
      decrypt: () => {
        throw new Error('wrong user');
      }
    };
    const vBroken = new Vault(file, brokenCipher, 'dpapi');
    assert.throws(() => vBroken.get('wg:sg'), SecretUnreadableError);
    assert.equal(vBroken.status().unreadable, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AsyncVault supports async init, shouldReEncrypt rotation, protectPlain, exportAll, replaceAll, and unreadable errors', async () => {
  const dir = makeTempDir('rjmm-avault-');
  try {
    const file = path.join(dir, 'vault.json');

    const plainCipher = {
      available: async () => false,
      encrypt: async (v) => Buffer.from(v),
      decrypt: async (b) => ({ result: b.toString('utf8') })
    };
    const vPlain = new AsyncVault(file, plainCipher, 'dpapi');
    await vPlain.init();
    await vPlain.set('net:1', 'secret-one');
    assert.equal(vPlain.status().level, 'plain');
    assert.equal(await vPlain.get('net:1'), 'secret-one');

    let reencrypted = 0;
    const asyncCipher = {
      available: async () => true,
      encrypt: async (v) => {
        reencrypted += 1;
        return Buffer.from(`v2:${v}`, 'utf8');
      },
      decrypt: async (b) => {
        const s = b.toString('utf8');
        if (s.startsWith('v2:')) {
          return { result: s.slice(3), shouldReEncrypt: true };
        }
        throw new Error('corrupt');
      }
    };
    const vOs = new AsyncVault(file, asyncCipher, 'dpapi');
    await vOs.init();
    assert.equal(await vOs.protectPlain(), 1);
    assert.equal(vOs.status().level, 'os');
    assert.equal(await vOs.get('net:1'), 'secret-one');
    assert.ok(reencrypted >= 2);

    const exported = await vOs.exportAll();
    assert.deepEqual(exported.entries, { 'net:1': 'secret-one' });
    assert.deepEqual(exported.unreadableRefs, []);

    await vOs.replaceAll({ 'net:2': 'secret-two' });
    assert.deepEqual(vOs.keys(), ['net:2']);
    assert.equal(await vOs.get('net:2'), 'secret-two');

    const broken = new AsyncVault(
      file,
      {
        available: async () => true,
        encrypt: async () => Buffer.alloc(0),
        decrypt: async () => {
          throw new Error('wrong key');
        }
      },
      'dpapi'
    );
    await broken.init();
    await assert.rejects(() => broken.get('net:2'), SecretUnreadableError);
    assert.equal(broken.status().unreadable, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2.0c: AsyncVault serializes concurrent set, delete, and protectPlain mutations without lost writes', async () => {
  const dir = makeTempDir('rjmm-avault-mutex-');
  try {
    const file = path.join(dir, 'vault.json');
    fs.writeFileSync(
      file,
      JSON.stringify({ 'legacy:1': 'plain:' + Buffer.from('legacy-secret').toString('base64') }),
      'utf8'
    );

    const delays = new Map([
      ['k1', 40],
      ['k2', 5],
      ['k3', 20]
    ]);
    const cipher = {
      available: async () => true,
      encrypt: async (v) => {
        const ms = delays.get(v) ?? 10;
        await new Promise((r) => setTimeout(r, ms));
        return Buffer.from(`enc:${v}`, 'utf8');
      },
      decrypt: async (b) => {
        const s = b.toString('utf8');
        return { result: s.slice(4), shouldReEncrypt: false };
      }
    };

    const vault = new AsyncVault(file, cipher, 'dpapi');
    await vault.init();
    const pSet1 = vault.set('net:1', 'k1');
    const pSet2 = vault.set('net:2', 'k2');
    const pProtect = vault.protectPlain();
    const pDel = vault.delete('net:1');
    const pSet3 = vault.set('net:3', 'k3');
    await Promise.all([pSet1, pSet2, pProtect, pDel, pSet3]);

    assert.equal(await vault.get('net:1'), null);
    assert.equal(await vault.get('net:2'), 'k2');
    assert.equal(await vault.get('net:3'), 'k3');
    assert.equal(await vault.get('legacy:1'), 'legacy-secret');

    const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal('net:1' in disk, false);
    assert.ok(disk['net:2'].startsWith('dpapi:'));
    assert.ok(disk['net:3'].startsWith('dpapi:'));
    assert.ok(disk['legacy:1'].startsWith('dpapi:'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3.7 K37-03: deleteAccountRecords clears dangling project_chats.account_id atomically', () => {
  const dir = makeTempDir('rjmm-k3703-');
  try {
    const res = openDatabase(sqlite, path.join(dir, 'store.sqlite3'), path.join(dir, 'b'));
    try {
      res.db
        .prepare(
          'INSERT INTO accounts(id, name, partition_key, created_at, updated_at) VALUES(?, ?, ?, 10, 10)'
        )
        .run('a1', '@one', 'acc-a1');
      res.db
        .prepare(
          'INSERT INTO accounts(id, name, partition_key, created_at, updated_at) VALUES(?, ?, ?, 10, 10)'
        )
        .run('a2', '@two', 'acc-a2');
      res.db
        .prepare(
          'INSERT INTO projects(id, name, sort_order, collapsed, created_at, updated_at) VALUES(?, ?, 0, 0, 10, 10)'
        )
        .run('p1', 'Launch');
      res.db
        .prepare(
          'INSERT INTO project_chats(id, project_id, title, url, account_id, created_at) VALUES(?, ?, ?, ?, ?, 10)'
        )
        .run('c1', 'p1', 'Chat One', 'https://muse.ai/c/1', 'a1');
      res.db
        .prepare(
          'INSERT INTO project_chats(id, project_id, title, url, account_id, created_at) VALUES(?, ?, ?, ?, ?, 10)'
        )
        .run('c2', 'p1', 'Chat Two', 'https://muse.ai/c/2', 'a2');

      deleteAccountRecords(res.db, 'a1');

      assert.equal(res.db.prepare('SELECT id FROM accounts WHERE id=?').get('a1'), undefined);
      assert.ok(res.db.prepare('SELECT id FROM accounts WHERE id=?').get('a2'));
      assert.equal(
        res.db.prepare('SELECT account_id FROM project_chats WHERE id=?').get('c1').account_id,
        ''
      );
      assert.equal(
        res.db.prepare('SELECT account_id FROM project_chats WHERE id=?').get('c2').account_id,
        'a2'
      );
    } finally {
      res.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3.7 K37-08: IPC input validators reject malformed types with readable errors', () => {
  assert.deepEqual(requirePlainObject({ a: 1 }, 'Input'), { a: 1 });
  assert.throws(() => requirePlainObject(null, 'Input'), /Input must be an object/);
  assert.throws(() => requirePlainObject([], 'Input'), /Input must be an object/);

  assert.equal(requireString('hello', 'Text'), 'hello');
  assert.throws(() => requireString(42, 'Text'), /Text must be a string/);

  assert.equal(requireNonEmptyString('  acc-1  ', 'Account ID'), 'acc-1');
  assert.throws(() => requireNonEmptyString('   ', 'Account ID'), /Account ID is required/);
  assert.throws(() => requireNonEmptyString({ id: 'a1' }, 'Account ID'), /Account ID is required/);

  assert.equal(optionalString(undefined, 'Name'), undefined);
  assert.equal(optionalString('ok', 'Name'), 'ok');
  assert.throws(() => optionalString(123, 'Name'), /Name must be a string/);

  assert.equal(optionalNullableString(undefined, 'Folder ID'), undefined);
  assert.equal(optionalNullableString(null, 'Folder ID'), null);
  assert.equal(optionalNullableString('f1', 'Folder ID'), 'f1');
  assert.throws(() => optionalNullableString(99, 'Folder ID'), /Folder ID must be a string or null/);

  assert.equal(requireOneOf('import', ['import', 'resend', 'dismiss'], 'Resolution'), 'import');
  assert.throws(() => requireOneOf('invalid', ['import', 'resend', 'dismiss'], 'Resolution'), /Resolution must be one of/);

  assert.deepEqual(normalizeParseBatchDefaults(undefined), { kind: 'image', mode: 'text', repeat: 1 });
  assert.deepEqual(normalizeParseBatchDefaults({ kind: 'video', mode: 'reference', repeat: 99 }), {
    kind: 'video',
    mode: 'reference',
    repeat: 20
  });
  assert.throws(() => normalizeParseBatchDefaults('bad'), /Batch defaults must be an object/);
  assert.throws(() => normalizeParseBatchDefaults({ kind: 'audio' }), /Batch default kind/);
  assert.throws(() => normalizeParseBatchDefaults({ mode: 'magic' }), /Batch default mode/);
  assert.throws(() => normalizeParseBatchDefaults({ repeat: '2' }), /Batch default repeat/);
});

test('4.3 P4B-01 & P4B-08: v8->v9 migration backfills jobs.origin and deleteAccountRecords prunes group_chat_members', () => {
  const dir = makeTempDir('rjmm-v8v9-');
  try {
    const dbFile = path.join(dir, 'store.sqlite3');
    const backupDir = path.join(dir, 'backups');
    const v8 = openDatabase(sqlite, dbFile, backupDir, { targetVersion: 8 });
    const insert = v8.db.prepare(
      `INSERT INTO jobs(
        id, kind, mode, prompt, account_pref, state, client_request_id, api_key_id,
        created_at, updated_at, rev
      ) VALUES(?, ?, 'text', ?, 'auto', 'completed', ?, ?, 100, 100, 1)`
    );
    insert.run('j_gc_id', 'chat', 'Regular prompt', 'gc_run1_msg1', null);
    insert.run('j_gc_prompt', 'chat', 'Your role in this group chat: Reviewer', 'req_other', null);
    insert.run('j_wf', 'chat', 'Employee turn prompt', 'staff-turn:t1:1', null);
    insert.run('j_dc', 'chat', 'Direct chat prompt', 'chat_abc123', null);
    insert.run('j_dc_legacy', 'chat', 'Legacy direct prompt', 'custom_req', null);
    insert.run('j_api_chat', 'chat', 'API chat prompt', 'api_req_1', 'key_1');
    insert.run('j_media', 'image', 'Draw a cat', 'img_1', null);
    v8.db
      .prepare("INSERT INTO accounts(id, name, partition_key, created_at, updated_at) VALUES('acc-del', 'Del', 'acc-del', 1, 1)")
      .run();
    v8.db
      .prepare("INSERT INTO accounts(id, name, partition_key, created_at, updated_at) VALUES('acc-keep', 'Keep', 'acc-keep', 1, 1)")
      .run();
    v8.db
      .prepare("INSERT INTO group_chats(id, name, mode, created_at, updated_at) VALUES('g1', 'Room', 'parallel', 1, 1)")
      .run();
    v8.db
      .prepare("INSERT INTO group_chat_members(id, group_id, sort_order, kind, alias, account_id, created_at, updated_at) VALUES('m1', 'g1', 0, 'muse', 'Del', 'acc-del', 1, 1)")
      .run();
    v8.db
      .prepare("INSERT INTO group_chat_members(id, group_id, sort_order, kind, alias, account_id, created_at, updated_at) VALUES('m2', 'g1', 1, 'muse', 'Keep', 'acc-keep', 1, 1)")
      .run();
    v8.db.close();

    const v9 = openDatabase(sqlite, dbFile, backupDir);
    try {
      assert.equal(v9.migratedFrom, 8);
      assert.equal(readSchemaVersion(v9.db), 9);
      const originOf = (id) => v9.db.prepare('SELECT origin FROM jobs WHERE id=?').get(id).origin;
      assert.equal(originOf('j_gc_id'), 'group_chat');
      assert.equal(originOf('j_gc_prompt'), 'group_chat');
      assert.equal(originOf('j_wf'), 'workforce');
      assert.equal(originOf('j_dc'), 'direct_chat');
      assert.equal(originOf('j_dc_legacy'), 'direct_chat');
      assert.equal(originOf('j_api_chat'), 'studio');
      assert.equal(originOf('j_media'), 'studio');

      deleteAccountRecords(v9.db, 'acc-del');
      const remaining = v9.db.prepare('SELECT id, account_id FROM group_chat_members ORDER BY sort_order').all();
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0].id, 'm2');
      assert.equal(remaining[0].account_id, 'acc-keep');
    } finally {
      v9.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5.1 R2:L-12 & M-72: AsyncVault.probeHealth verifies cipher, detects corruption, retries encryption, and never leaks secrets', async () => {
  const dir = makeTempDir('rjmm-vault-probe-');
  try {
    const vaultFile = path.join(dir, 'vault.json');
    let osAvailable = false;
    const cipher = {
      available: async () => osAvailable,
      encrypt: async (v) => Buffer.from(`enc:${v}`, 'utf8'),
      decrypt: async (b) => {
        const s = b.toString('utf8');
        if (!s.startsWith('enc:')) throw new Error('bad cipher blob');
        return { result: s.slice(4) };
      }
    };
    const vault = new AsyncVault(vaultFile, cipher, 'mock-os');
    await vault.init();
    await vault.set('api:super-secret-ref', 'sk-live-do-not-leak-12345');

    const plainReport = await vault.probeHealth();
    assert.equal(plainReport.ok, true);
    assert.equal(plainReport.level, 'plain');
    assert.equal(plainReport.plainCount, 1);
    assert.equal(plainReport.encryptedCount, 0);
    assert.equal(plainReport.unreadableRefs, 0);
    assert.equal(plainReport.canWrite, true);
    assert.equal(JSON.stringify(plainReport).includes('sk-live-do-not-leak-12345'), false);
    assert.equal(JSON.stringify(plainReport).includes('api:super-secret-ref'), false);

    // Upgrade plain entry once OS encryption becomes available.
    osAvailable = true;
    const upgradedReport = await vault.probeHealth({ retryEncryptPlain: true });
    assert.equal(upgradedReport.ok, true);
    assert.equal(upgradedReport.level, 'os');
    assert.equal(upgradedReport.upgradedCount, 1);
    assert.equal(upgradedReport.encryptedCount, 1);
    assert.equal(upgradedReport.plainCount, 0);
    assert.equal(upgradedReport.cipherRoundTripOk, true);
    assert.equal(await vault.get('api:super-secret-ref'), 'sk-live-do-not-leak-12345');

    // Corrupt entry and unknown format are detected without throwing or leaking keys/values.
    fs.writeFileSync(
      vaultFile,
      JSON.stringify({
        'broken:ref': 'dpapi:' + Buffer.from('garbage', 'utf8').toString('base64'),
        'unknown:ref': 'legacy:abc'
      }),
      'utf8'
    );
    const badVault = new AsyncVault(vaultFile, cipher, 'mock-os');
    await badVault.init();
    const badReport = await badVault.probeHealth();
    assert.equal(badReport.ok, false);
    assert.equal(badReport.unreadableRefs, 1);
    assert.equal(badReport.unknownFormatRefs, 1);
    assert.equal(JSON.stringify(badReport).includes('broken:ref'), false);
    assert.equal(JSON.stringify(badReport).includes('unknown:ref'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5.1 M-70: recoverDatabaseFromLatestBackup dry-runs and restores latest valid backup while preserving corrupt DB', () => {
  const dir = makeTempDir('rjmm-recover-');
  try {
    const dbFile = path.join(dir, 'store.sqlite3');
    const backupDir = path.join(dir, 'backups');

    assert.deepEqual(
      recoverDatabaseFromLatestBackup(sqlite, dbFile, backupDir, { dryRun: true }),
      { available: false, restored: false }
    );

    const init = openDatabase(sqlite, dbFile, backupDir);
    init.db.prepare('INSERT INTO settings(key, value) VALUES(?, ?)').run('marker', 'saved');
    const backupPath = dailyBackup(init.db, backupDir);
    init.db.close();

    fs.writeFileSync(dbFile, 'corrupted bytes', 'utf8');
    const dry = recoverDatabaseFromLatestBackup(sqlite, dbFile, backupDir, { dryRun: true });
    assert.equal(dry.available, true);
    assert.equal(dry.restored, false);
    assert.equal(dry.backupPath, backupPath);

    const res = recoverDatabaseFromLatestBackup(sqlite, dbFile, backupDir, { now: 123456 });
    assert.equal(res.available, true);
    assert.equal(res.restored, true);
    assert.equal(fs.readFileSync(res.keptPath, 'utf8'), 'corrupted bytes');

    const reopened = openDatabase(sqlite, dbFile, backupDir);
    try {
      const row = reopened.db.prepare("SELECT value FROM settings WHERE key='marker'").get();
      assert.equal(row.value, 'saved');
    } finally {
      reopened.db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
