import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sqlite = require('node:sqlite');
const { openDatabase, SCHEMA_VERSION } = require('../../electron/dist/storage/db.js');
const {
  UsageTracker,
  aggregateUsageLedger,
  alignHourStartMs,
  estimateTokens,
  formatDateKey,
  usageSummaryToCsv,
  usageSummaryToJson
} = require('../../electron/dist/addons/usageTracker.js');

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const USAGE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS usage_daily(
  date TEXT NOT NULL,
  kind TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  turns INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  exact_requests INTEGER NOT NULL DEFAULT 0,
  quota_delta_percent INTEGER NOT NULL DEFAULT 0,
  last_seen_used_percent INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(date, kind, entity_key)
);
CREATE INDEX IF NOT EXISTS idx_usage_daily_date ON usage_daily(date);
CREATE TABLE IF NOT EXISTS usage_hourly(
  hour_start_ms INTEGER NOT NULL,
  kind TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  turns INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  exact_requests INTEGER NOT NULL DEFAULT 0,
  quota_delta_percent INTEGER NOT NULL DEFAULT 0,
  last_seen_used_percent INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(hour_start_ms, kind, entity_key)
);
CREATE INDEX IF NOT EXISTS idx_usage_hourly_ts ON usage_hourly(hour_start_ms);
`;

function openUsageDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-usage-test-'));
  const dbFile = path.join(dir, 'state.sqlite');
  const backupDir = path.join(dir, 'backups');
  const { db } = openDatabase(sqlite, dbFile, backupDir);
  if (SCHEMA_VERSION < 6) {
    db.exec(USAGE_TABLES_SQL);
  }
  return {
    db,
    cleanup() {
      try {
        db.close();
      } catch {
        // Ignore close errors in cleanup.
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('estimateTokens matches CJK, Latin, mixed, and empty inputs', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('   \n\t  '), 0);
  assert.equal(estimateTokens('a'), 1);
  assert.equal(estimateTokens('hello world'), 3);
  assert.equal(estimateTokens('\u4f60\u597d\u4e16\u754c'), 3);
  // 2 CJK chars (1.5) + 4 Latin chars (1.0) = 2.5 -> ceil = 3
  assert.equal(estimateTokens('\u4f60\u597dtest'), 3);
});

test('formatDateKey and alignHourStartMs use deterministic UTC boundaries', () => {
  assert.equal(formatDateKey(0), '1970-01-01');
  assert.equal(formatDateKey(1_734_393_600 * 1000), '2024-12-17');
  assert.equal(formatDateKey(Date.UTC(2026, 4, 9, 23, 59, 59, 999)), '2026-05-09');

  const ts = Date.UTC(2026, 4, 9, 14, 37, 42, 123);
  assert.equal(alignHourStartMs(ts), Date.UTC(2026, 4, 9, 14, 0, 0, 0));
  assert.equal(alignHourStartMs(Date.UTC(2026, 4, 9, 14, 0, 0, 0)), Date.UTC(2026, 4, 9, 14, 0, 0, 0));
});

test('UsageTracker records Muse quota deltas, ignores decreases, clamps, and fires onChange', () => {
  const { db, cleanup } = openUsageDb();
  try {
    let clock = Date.UTC(2026, 4, 10, 12, 15, 0);
    let changes = 0;
    const tracker = new UsageTracker(db, {
      now: () => clock,
      onChange: () => {
        changes += 1;
      }
    });

    // Baseline reading sets last_seen_used_percent with 0 delta.
    assert.equal(tracker.recordMuseQuota('acc-1', 'Alpha', 10), true);
    assert.equal(changes, 1);

    // Identical reading is a no-op.
    assert.equal(tracker.recordMuseQuota('acc-1', 'Alpha', 10), false);
    assert.equal(changes, 1);

    // Positive increase accumulates delta in daily and hourly tables.
    assert.equal(tracker.recordMuseQuota('acc-1', 'Alpha', 28), true);
    assert.equal(changes, 2);

    // Decrease / quota reset updates last_seen_used_percent but adds 0 delta.
    assert.equal(tracker.recordMuseQuota('acc-1', 'Alpha', 5), true);
    assert.equal(changes, 3);

    // Subsequent increase counts from the new baseline (5 -> 12 = +7) and clamps > 100.
    assert.equal(tracker.recordMuseQuota('acc-1', 'Alpha Prime', 12), true);
    assert.equal(tracker.recordMuseQuota('acc-1', 'Alpha Prime', 140), true);
    assert.equal(changes, 5);

    const snap = tracker.snapshot();
    assert.equal(snap.days.length, 1);
    assert.equal(snap.hours.length, 1);

    const dailyAcc = snap.days[0].museAccounts['acc-1'];
    assert.equal(dailyAcc.alias, 'Alpha Prime');
    // Deltas: (28 - 10) + (12 - 5) + (100 - 12) = 18 + 7 + 88 = 113
    assert.equal(dailyAcc.quotaDeltaPercent, 113);
    assert.equal(dailyAcc.lastSeenUsedPercent, 100);

    const hourlyAcc = snap.hours[0].museAccounts['acc-1'];
    assert.equal(hourlyAcc.quotaDeltaPercent, 113);
    assert.equal(hourlyAcc.lastSeenUsedPercent, 100);
  } finally {
    cleanup();
  }
});

test('UsageTracker records Muse turns and BYOK exact/estimated usage across ranges', () => {
  const { db, cleanup } = openUsageDb();
  try {
    const baseDay = Date.UTC(2026, 4, 20, 15, 30, 0);
    let clock = baseDay - 35 * DAY_MS; // 35 days ago (only in 'all')
    const tracker = new UsageTracker(db, { now: () => clock });

    tracker.recordByok('muse_code', 'p-old', 'Legacy', 'old-model', {
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      exact: true
    });

    clock = baseDay - 15 * DAY_MS; // 15 days ago (in '30d' and 'all')
    tracker.recordMuseTurn('acc-1', 'Alpha', 'hello world', '\u4f60\u597d\u4e16\u754c');

    clock = baseDay - 3 * DAY_MS; // 3 days ago (in '7d', '30d', 'all')
    tracker.recordByok('group_chat', 'p-1', 'OpenRouter', '', {
      inputTokens: 40,
      outputTokens: 60,
      totalTokens: 0, // falls back to input + output = 100
      exact: false
    });

    clock = baseDay - 2 * HOUR_MS; // 2 hours ago (in '24h', 'today', '7d', '30d', 'all')
    tracker.recordMuseTurn('acc-1', 'Alpha', 'hello world', 'hello world');
    tracker.recordByok('muse_code', 'p-1', 'OpenRouter', 'gpt-5', {
      inputTokens: 120,
      outputTokens: 80,
      totalTokens: 200,
      exact: true
    });

    clock = baseDay; // current hour
    tracker.recordMuseTurn('acc-2', 'Beta', '   ', '   '); // whitespace ignored
    tracker.recordByok('muse_code', 'p-1', 'OpenRouter', 'gpt-5', {
      inputTokens: 30,
      outputTokens: 20,
      totalTokens: 50,
      exact: false
    });

    const sum24h = tracker.getSummary('24h');
    assert.equal(sum24h.hasHourlyData, true);
    assert.equal(sum24h.hourlyFallbackUsed, false);
    assert.equal(sum24h.hourlySeries.length, 24);
    assert.equal(sum24h.museTotalTurns, 1);
    assert.equal(sum24h.museEstimatedTotalTokens, 6);
    assert.equal(sum24h.byokTotalRequests, 2);
    assert.equal(sum24h.byokExactRequests, 1);
    assert.equal(sum24h.byokTotalTokens, 250);
    assert.equal(sum24h.museRows.length, 1);

    const sumToday = tracker.getSummary('today');
    assert.equal(sumToday.dayCount, 1);
    assert.equal(sumToday.byokTotalTokens, 250);

    const sum7d = tracker.getSummary('7d');
    assert.equal(sum7d.dayCount, 2);
    assert.equal(sum7d.byokTotalTokens, 350);
    // Verify default model fallback when empty string passed
    const defaultModelRow = sum7d.byokRows.find((r) => r.model === 'default');
    assert.ok(defaultModelRow);
    assert.equal(defaultModelRow.key, 'group_chat::p-1::default');
    assert.equal(defaultModelRow.totalTokens, 100);

    const sum30d = tracker.getSummary('30d');
    assert.equal(sum30d.dayCount, 3);
    assert.equal(sum30d.museTotalTurns, 2);
    assert.equal(sum30d.byokTotalTokens, 350);

    const sumAll = tracker.getSummary('all');
    assert.equal(sumAll.dayCount, 4);
    assert.equal(sumAll.byokTotalTokens, 500);
    assert.equal(sumAll.dailySeries.length, 4);
    assert.deepEqual(
      sumAll.dailySeries.map((d) => d.date),
      [...sumAll.dailySeries.map((d) => d.date)].sort()
    );
  } finally {
    cleanup();
  }
});

test('aggregateUsageLedger falls back to daily bucket for 24h when hourly data is absent', () => {
  const nowMs = Date.UTC(2026, 4, 20, 10, 0, 0);
  const ledger = {
    version: 1,
    updatedAtMs: nowMs,
    days: [
      {
        date: formatDateKey(nowMs),
        museAccounts: {
          'acc-1': {
            accountId: 'acc-1',
            alias: 'Alpha',
            turns: 2,
            estimatedInputTokens: 10,
            estimatedOutputTokens: 20,
            quotaDeltaPercent: 4,
            lastSeenUsedPercent: 14
          }
        },
        byokModels: {}
      }
    ],
    hours: []
  };

  const summary = aggregateUsageLedger(ledger, '24h', nowMs);
  assert.equal(summary.hasHourlyData, false);
  assert.equal(summary.hourlyFallbackUsed, true);
  assert.equal(summary.museTotalTurns, 2);
  assert.equal(summary.museEstimatedTotalTokens, 30);
  assert.equal(summary.hourlySeries.length, 24);
});

test('UsageTracker prunes usage_daily to 365 distinct dates and usage_hourly to 168 distinct hours', () => {
  const { db, cleanup } = openUsageDb();
  try {
    const startDay = Date.UTC(2025, 0, 1, 12, 0, 0);
    // Bulk-insert 364 historical days and 167 historical hours, then add 2 new days/hours via tracker.
    const insertDaily = db.prepare(
      `INSERT INTO usage_daily(
         date, kind, entity_key, source, provider_id, name, model,
         turns, input_tokens, output_tokens, total_tokens, exact_requests,
         quota_delta_percent, last_seen_used_percent, updated_at
       ) VALUES(?, 'muse', 'acc-1', 'muse_web', '', 'Alpha', '', 1, 5, 5, 10, 0, 0, NULL, ?)`
    );
    const insertHourly = db.prepare(
      `INSERT INTO usage_hourly(
         hour_start_ms, kind, entity_key, source, provider_id, name, model,
         turns, input_tokens, output_tokens, total_tokens, exact_requests,
         quota_delta_percent, last_seen_used_percent, updated_at
       ) VALUES(?, 'muse', 'acc-1', 'muse_web', '', 'Alpha', '', 1, 5, 5, 10, 0, 0, NULL, ?)`
    );

    db.exec('BEGIN IMMEDIATE');
    for (let i = 0; i < 366; i += 1) {
      const ts = startDay + i * DAY_MS;
      insertDaily.run(formatDateKey(ts), ts);
    }
    const baseHour = alignHourStartMs(startDay + 366 * DAY_MS);
    for (let i = 0; i < 169; i += 1) {
      const hTs = baseHour + i * HOUR_MS;
      insertHourly.run(hTs, hTs);
    }
    db.exec('COMMIT');

    const latestTs = baseHour + 170 * HOUR_MS;
    const tracker = new UsageTracker(db, { now: () => latestTs });
    tracker.recordMuseTurn('acc-1', 'Alpha', 'hello world', 'hello world');

    const snap = tracker.snapshot();
    assert.equal(snap.days.length, 365);
    assert.equal(snap.hours.length, 168);
    // Oldest dates/hours were pruned; newest remained.
    assert.equal(snap.days[snap.days.length - 1].date, formatDateKey(latestTs));
    assert.equal(snap.hours[snap.hours.length - 1].hourStartMs, alignHourStartMs(latestTs));
  } finally {
    cleanup();
  }
});

test('exportCsv escapes commas/quotes per RFC 4180 and exportJson produces valid JSON', () => {
  const { db, cleanup } = openUsageDb();
  try {
    const nowMs = Date.UTC(2026, 4, 20, 12, 0, 0);
    const tracker = new UsageTracker(db, { now: () => nowMs });

    tracker.recordMuseTurn('acc-1', 'Alpha, "Team"', 'hello world', '\u4f60\u597d\u4e16\u754c');
    tracker.recordMuseQuota('acc-1', 'Alpha, "Team"', 10);
    tracker.recordMuseQuota('acc-1', 'Alpha, "Team"', 17);
    tracker.recordByok('muse_code', 'p-1', 'Router, "Pro"', 'gpt-5', {
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      exact: true
    });
    tracker.recordByok('group_chat', 'p-2', 'MixedProv', 'claude-4', {
      inputTokens: 20,
      outputTokens: 10,
      totalTokens: 30,
      exact: true
    });
    tracker.recordByok('group_chat', 'p-2', 'MixedProv', 'claude-4', {
      inputTokens: 20,
      outputTokens: 10,
      totalTokens: 30,
      exact: false
    });

    const csv = tracker.exportCsv('30d');
    const lines = csv.split('\n');
    assert.equal(
      lines[0],
      'category,source,name,model_or_id,turns_or_requests,input_tokens,output_tokens,total_tokens,quota_delta_pct,accuracy'
    );
    assert.equal(
      lines[1],
      'muse_account,muse_web,"Alpha, ""Team""",acc-1,1,3,3,6,7,estimated'
    );
    assert.equal(
      lines[2],
      'byok_external,muse_code,"Router, ""Pro""",gpt-5,1,100,50,150,,exact'
    );
    assert.equal(
      lines[3],
      'byok_external,group_chat,MixedProv,claude-4,2,40,20,60,,mixed'
    );

    const jsonStr = tracker.exportJson('30d');
    const parsed = JSON.parse(jsonStr);
    assert.equal(parsed.range, '30d');
    assert.equal(parsed.museTotalTurns, 1);
    assert.equal(parsed.museTotalQuotaDeltaPercent, 7);
    assert.equal(parsed.byokTotalTokens, 210);
    assert.equal(usageSummaryToCsv(parsed), csv);
    assert.equal(usageSummaryToJson(parsed), jsonStr);
  } finally {
    cleanup();
  }
});

test('P3B-01: exportCsv neutralizes formula triggers (=, +, -, @, tab, CR) in Muse alias and BYOK provider/model', () => {
  const { db, cleanup } = openUsageDb();
  try {
    const nowMs = Date.UTC(2026, 4, 20, 12, 0, 0);
    const tracker = new UsageTracker(db, { now: () => nowMs });

    // Muse aliases with every formula trigger prefix (plus comma/quote combo).
    tracker.recordMuseTurn('acc-eq', '=CMD("calc",1)', 'hello world', 'hello world');
    tracker.recordMuseTurn('acc-plus', '+1+1', 'hello world', 'hello world');
    tracker.recordMuseTurn('acc-minus', '-2+3', 'hello world', 'hello world');
    tracker.recordMuseTurn('acc-at', '@SUM(A1:A2)', 'hello world', 'hello world');
    tracker.recordMuseTurn('acc-tab', '\t=1', 'hello world', 'hello world');
    tracker.recordMuseTurn('acc-cr', '\r=1', 'hello world', 'hello world');

    // BYOK provider and model names with formula triggers.
    tracker.recordByok('muse_code', 'p-formula-1', '=CMD("calc")', '+1', {
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      exact: true
    });
    tracker.recordByok('muse_code', 'p-formula-2', '-2', '@SUM(B1:B2)', {
      inputTokens: 60,
      outputTokens: 40,
      totalTokens: 100,
      exact: true
    });
    tracker.recordByok('muse_code', 'p-formula-3', '\t=1', '-2', {
      inputTokens: 20,
      outputTokens: 10,
      totalTokens: 30,
      exact: false
    });
    tracker.recordByok('muse_code', 'p-formula-4', '\r=1', '=CMD("m")', {
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      exact: false
    });

    const csv = tracker.exportCsv('30d');

    // Every formula trigger is prefixed with a single quote BEFORE RFC 4180 quoting.
    assert.ok(csv.includes('muse_account,muse_web,"\'=CMD(""calc"",1)",acc-eq,1,3,3,6,0,estimated'));
    assert.ok(csv.includes("muse_account,muse_web,'+1+1,acc-plus,1,3,3,6,0,estimated"));
    assert.ok(csv.includes("muse_account,muse_web,'-2+3,acc-minus,1,3,3,6,0,estimated"));
    assert.ok(csv.includes("muse_account,muse_web,'@SUM(A1:A2),acc-at,1,3,3,6,0,estimated"));
    assert.ok(csv.includes("muse_account,muse_web,'\t=1,acc-tab,1,3,3,6,0,estimated"));
    assert.ok(csv.includes('muse_account,muse_web,"\'\r=1",acc-cr,1,3,3,6,0,estimated'));

    assert.ok(csv.includes('byok_external,muse_code,"\'=CMD(""calc"")",\'+1,1,100,50,150,,exact'));
    assert.ok(csv.includes("byok_external,muse_code,'-2,'@SUM(B1:B2),1,60,40,100,,exact"));
    assert.ok(csv.includes("byok_external,muse_code,'\t=1,'-2,1,20,10,30,,estimated"));
    assert.ok(csv.includes('byok_external,muse_code,"\'\r=1","\'=CMD(""m"")",1,10,5,15,,estimated'));

    // Also verify usageSummaryToCsv directly for untrimmed \t=1 and \r=1 in BYOK model cells.
    const directCsv = usageSummaryToCsv({
      ...tracker.getSummary('30d'),
      museRows: [],
      byokRows: [
        {
          key: 'k1',
          source: 'muse_code',
          providerId: 'p-d',
          providerName: 'SafeProv',
          model: '\t=1',
          requests: 1,
          inputTokens: 1,
          outputTokens: 2,
          totalTokens: 3,
          exactRequests: 1
        },
        {
          key: 'k2',
          source: 'muse_code',
          providerId: 'p-d',
          providerName: 'SafeProv',
          model: '\r=1',
          requests: 1,
          inputTokens: 1,
          outputTokens: 2,
          totalTokens: 3,
          exactRequests: 1
        }
      ]
    });
    assert.ok(directCsv.includes("byok_external,muse_code,SafeProv,'\t=1,1,1,2,3,,exact"));
    assert.ok(directCsv.includes('byok_external,muse_code,SafeProv,"\'\r=1",1,1,2,3,,exact'));

    // M-56 (AP-13): Leading whitespace before formula trigger characters must also be neutralized.
    const wsCsv = usageSummaryToCsv({
      ...tracker.getSummary('30d'),
      museRows: [
        {
          accountId: 'acc-ws',
          alias: ' =1+1',
          turns: 1,
          estimatedInputTokens: 2,
          estimatedOutputTokens: 3,
          estimatedTotalTokens: 5,
          quotaDeltaPercent: 0,
          lastSeenUsedPercent: null
        }
      ],
      byokRows: [
        {
          key: 'k-ws',
          source: 'muse_code',
          providerId: 'p-ws',
          providerName: '  +2+2',
          model: '   @SUM(A1)',
          requests: 1,
          inputTokens: 1,
          outputTokens: 2,
          totalTokens: 3,
          exactRequests: 1
        }
      ]
    });
    assert.ok(wsCsv.includes("muse_account,muse_web,' =1+1,acc-ws,1,2,3,5,0,estimated"));
    assert.ok(wsCsv.includes("byok_external,muse_code,'  +2+2,'   @SUM(A1),1,1,2,3,,exact"));
  } finally {
    cleanup();
  }
});

test('UsageTracker reset clears muse, byok, or all scopes cleanly', () => {
  const { db, cleanup } = openUsageDb();
  try {
    const nowMs = Date.UTC(2026, 4, 20, 12, 0, 0);
    let changes = 0;
    const tracker = new UsageTracker(db, {
      now: () => nowMs,
      onChange: () => {
        changes += 1;
      }
    });

    const seed = () => {
      tracker.recordMuseTurn('acc-1', 'Alpha', 'hello world', 'hello world');
      tracker.recordByok('muse_code', 'p-1', 'OpenRouter', 'gpt-5', {
        inputTokens: 50,
        outputTokens: 50,
        totalTokens: 100,
        exact: true
      });
    };

    seed();
    const beforeReset = changes;
    tracker.reset('muse');
    assert.equal(changes, beforeReset + 1);
    let snap = tracker.snapshot();
    assert.equal(Object.keys(snap.days[0].museAccounts).length, 0);
    assert.equal(Object.keys(snap.days[0].byokModels).length, 1);
    assert.equal(Object.keys(snap.hours[0].museAccounts).length, 0);
    assert.equal(Object.keys(snap.hours[0].byokModels).length, 1);

    seed();
    tracker.reset('byok');
    snap = tracker.snapshot();
    assert.equal(Object.keys(snap.days[0].museAccounts).length, 1);
    assert.equal(Object.keys(snap.days[0].byokModels).length, 0);
    assert.equal(Object.keys(snap.hours[0].museAccounts).length, 1);
    assert.equal(Object.keys(snap.hours[0].byokModels).length, 0);

    seed();
    tracker.reset('all');
    snap = tracker.snapshot();
    assert.equal(snap.days.length, 0);
    assert.equal(snap.hours.length, 0);
  } finally {
    cleanup();
  }
});
