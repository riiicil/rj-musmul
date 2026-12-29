import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  DEFAULT_LOG_RETENTION_DAYS,
  DailyLogger,
  redactSensitiveText,
  resolveLogsDir
} = require('../../electron/dist/lifecycle/dailyLogger.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('resolveLogsDir honors trimmed RJ_LOGS_DIR override and falls back to <dataDir>/logs', () => {
  const dataDir = path.join('C:', 'data', 'rjmusmul');
  assert.equal(resolveLogsDir(dataDir, {}), path.join(dataDir, 'logs'));
  assert.equal(resolveLogsDir(dataDir, { RJ_LOGS_DIR: '   ' }), path.join(dataDir, 'logs'));
  assert.equal(
    resolveLogsDir(dataDir, { RJ_LOGS_DIR: '  D:\\custom-logs  ' }),
    'D:\\custom-logs'
  );
});

test('DailyLogger formats single-line local entries and redacts Cookie, Set-Cookie, proxy creds, Bearer, WG keys, and PEM blocks', () => {
  const dir = makeTempDir('rjmm-log-');
  try {
    const fixedNow = new Date(2026, 11, 29, 9, 5, 7); // 2026-12-29 09:05:07 local
    const logger = new DailyLogger({ logsDir: dir, now: () => fixedNow });
    logger.init();

    const expectedPath = path.join(dir, '2026-12-29', 'app.log');
    assert.equal(logger.getTodayLogPath(), expectedPath);

    logger.log(
      'network',
      'Proxy request failed\nCookie: c_user=123; xs=supersecretcookie\nSet-Cookie: sid=xyz999; HttpOnly; Path=/\nProxy: http://alice:myS3cretPass@proxy.example.com:8080\nAuth: Bearer eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCJ9.payload\nPrivateKey = c2VjcmV0X3dpcmVndWFyZF9wcml2YXRlX2tleQ==\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAsecret\n-----END RSA PRIVATE KEY-----\nHost: muse.ai',
      { note: 'socks5://bob:pw123@10.0.0.2:1080', mail: 'carol@example.com' }
    );

    const content = fs.readFileSync(expectedPath, 'utf8');
    const lines = content.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, 'log entry must be strictly single-line');
    assert.ok(lines[0].startsWith('[2026-12-29 09:05:07] [network] '));
    assert.ok(lines[0].includes('Cookie: [REDACTED]'));
    assert.ok(lines[0].includes('Set-Cookie: [REDACTED]'));
    assert.ok(lines[0].includes('http://[REDACTED]@proxy.example.com:8080'));
    assert.ok(lines[0].includes('socks5://[REDACTED]@10.0.0.2:1080'));
    assert.ok(lines[0].includes('Bearer ********'));
    assert.ok(lines[0].includes('PrivateKey = [REDACTED]'));
    assert.ok(lines[0].includes('[REDACTED PRIVATE KEY]'));
    assert.ok(lines[0].includes('Host: muse.ai'));
    assert.ok(lines[0].includes('c***@example.com'));

    assert.equal(content.includes('supersecretcookie'), false);
    assert.equal(content.includes('xyz999'), false);
    assert.equal(content.includes('myS3cretPass'), false);
    assert.equal(content.includes('alice:'), false);
    assert.equal(content.includes('pw123'), false);
    assert.equal(content.includes('bob:'), false);
    assert.equal(content.includes('eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCJ9'), false);
    assert.equal(content.includes('c2VjcmV0X3dpcmVndWFyZF9wcml2YXRlX2tleQ=='), false);
    assert.equal(content.includes('MIIEowIBAAKCAQEAsecret'), false);
    assert.equal(content.includes('carol@example.com'), false);

    // Direct redactor check for newline boundary preservation
    const multi = redactSensitiveText('Set-Cookie: a=1; b=2\nX-Test: visible');
    assert.equal(multi, 'Set-Cookie: [REDACTED]\nX-Test: visible');

    // Circular detail objects never throw
    const circular = {};
    circular.self = circular;
    assert.doesNotThrow(() => logger.log('app', 'circular test', circular));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DailyLogger.pruneOldLogs removes only YYYY-MM-DD directories strictly older than retentionDays (default 14)', () => {
  const dir = makeTempDir('rjmm-log-prune-');
  try {
    assert.equal(DEFAULT_LOG_RETENTION_DAYS, 14);
    const today = new Date(2026, 11, 29, 12, 0, 0);
    const namesToCreate = [
      '2026-12-13', // 16 days ago -> prune
      '2026-12-14', // 15 days ago -> prune
      '2026-12-15', // 14 days ago -> keep (not strictly older)
      '2026-12-29', // today -> keep
      '2026-99-99', // invalid calendar date -> ignore
      'notes'       // non-date dir -> ignore
    ];
    for (const name of namesToCreate) {
      fs.mkdirSync(path.join(dir, name), { recursive: true });
      fs.writeFileSync(path.join(dir, name, 'app.log'), 'entry\n', 'utf8');
    }
    // File named like an old date directory -> ignore
    fs.writeFileSync(path.join(dir, '2026-01-01'), 'not a dir', 'utf8');

    const logger = new DailyLogger({ logsDir: dir, now: () => today });
    const removed = logger.pruneOldLogs();
    assert.equal(removed, 2);

    const remaining = fs.readdirSync(dir).sort();
    assert.deepEqual(remaining, [
      '2026-01-01',
      '2026-12-15',
      '2026-12-29',
      '2026-99-99',
      'notes'
    ]);

    // Missing directory is a safe no-op
    const missingLogger = new DailyLogger({ logsDir: path.join(dir, 'does-not-exist') });
    assert.equal(missingLogger.pruneOldLogs(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
