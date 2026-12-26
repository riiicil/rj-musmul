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
  MigrationError,
  dailyBackup,
  latestGoodBackup,
  openDatabase,
  readSchemaVersion,
  restoreFromBackup
} = require('../../electron/dist/storage/db.js');
const { SecretUnreadableError, Vault } = require('../../electron/dist/storage/vault.js');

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
      assert.equal(readSchemaVersion(res.db), 1);
      const mode = res.db.prepare('PRAGMA journal_mode').get();
      assert.equal(String(Object.values(mode)[0]).toLowerCase(), 'wal');
      const tables = res.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name);
      assert.ok(tables.includes('accounts'));
      assert.ok(tables.includes('folders'));
      assert.ok(tables.includes('network_profiles'));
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
          targetVersion: 2,
          migrations: {
            2: 'INVALID SQL STATEMENT;'
          }
        }),
      (err) => err instanceof MigrationError && Boolean(err.restoredFrom)
    );

    const reopened = openDatabase(sqlite, dbFile, backupDir);
    try {
      assert.equal(readSchemaVersion(reopened.db), 1);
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
      assert.equal(readSchemaVersion(recovered.db), 1);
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
