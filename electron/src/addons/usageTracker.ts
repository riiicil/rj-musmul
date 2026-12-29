// SQLite-backed usage analytics ledger and aggregation helpers for Muse accounts
// and BYOK external API providers. Pure TypeScript / Node 22+, zero Electron imports.

import { runInTransaction, type SqliteDatabase } from '../storage/db';

export type UsageRange = '24h' | 'today' | '7d' | '30d' | 'all';

export type ByokUsageSource = 'muse_code' | 'group_chat' | (string & {});

export interface ExternalApiUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  exact: boolean;
}

export interface MuseAccountDayUsage {
  accountId: string;
  alias: string;
  turns: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  quotaDeltaPercent: number;
  lastSeenUsedPercent: number | null;
}

export interface ByokModelDayUsage {
  source: ByokUsageSource;
  providerId: string;
  providerName: string;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  exactRequests: number;
}

export interface UsageDayBucket {
  date: string;
  museAccounts: Record<string, MuseAccountDayUsage>;
  byokModels: Record<string, ByokModelDayUsage>;
}

export interface UsageHourBucket {
  hourStartMs: number;
  museAccounts: Record<string, MuseAccountDayUsage>;
  byokModels: Record<string, ByokModelDayUsage>;
}

export interface UsageLedger {
  version: number;
  updatedAtMs: number;
  days: UsageDayBucket[];
  hours: UsageHourBucket[];
}

export interface AggregatedMuseUsageRow {
  accountId: string;
  alias: string;
  turns: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedTotalTokens: number;
  quotaDeltaPercent: number;
}

export interface AggregatedByokUsageRow {
  key: string;
  source: ByokUsageSource;
  providerId: string;
  providerName: string;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  exactRequests: number;
}

export interface HourlyUsagePoint {
  hourStartMs: number;
  label: string;
  museInputTokens: number;
  museOutputTokens: number;
  museEstimatedTokens: number;
  museTurns: number;
  museQuotaDeltaPercent: number;
  byokInputTokens: number;
  byokOutputTokens: number;
  byokTokens: number;
  byokRequests: number;
  totalTokens: number;
}

export interface DailyUsagePoint {
  date: string;
  museEstimatedTokens: number;
  byokTokens: number;
  museTurns: number;
  byokRequests: number;
}

export interface UsageSummary {
  range: UsageRange;
  dayCount: number;
  hasHourlyData: boolean;
  hourlyFallbackUsed: boolean;
  museTotalTurns: number;
  museEstimatedInputTokens: number;
  museEstimatedOutputTokens: number;
  museEstimatedTotalTokens: number;
  museTotalQuotaDeltaPercent: number;
  byokTotalRequests: number;
  byokExactRequests: number;
  byokInputTokens: number;
  byokOutputTokens: number;
  byokTotalTokens: number;
  museRows: AggregatedMuseUsageRow[];
  byokRows: AggregatedByokUsageRow[];
  hourlySeries: HourlyUsagePoint[];
  dailySeries: DailyUsagePoint[];
}

export interface UsageTrackerOptions {
  now?: () => number;
  onChange?: () => void;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MAX_DAILY_RETENTION_DAYS = 365;
const MAX_HOURLY_RETENTION_HOURS = 168;
const LEDGER_VERSION = 1;

type Row = Record<string, unknown>;

function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

/**
 * Lightweight BPE-approximate token estimator for mixed CJK and Latin text.
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  let cjk = 0;
  let other = 0;
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0;
    if (isCjkCodePoint(code)) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.max(1, Math.ceil(cjk * 0.75 + other * 0.25));
}

/**
 * Formats an epoch millisecond timestamp as a UTC YYYY-MM-DD date key.
 */
export function formatDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Aligns an epoch millisecond timestamp down to the start of its UTC hour.
 */
export function alignHourStartMs(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

function formatUtcHourLabel(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16);
}

function cutoffDateKey(range: UsageRange, nowMs: number): string | null {
  if (range === 'all') {
    return null;
  }
  if (range === 'today' || range === '24h') {
    return formatDateKey(nowMs);
  }
  const lookbackDays = range === '7d' ? 6 : 29;
  return formatDateKey(nowMs - lookbackDays * DAY_MS);
}

function buildRolling24hSeries(
  hours: readonly UsageHourBucket[] | undefined,
  nowMs: number
): { series: HourlyUsagePoint[]; activeBuckets: UsageHourBucket[] } {
  const currentHourStart = alignHourStartMs(nowMs);
  const windowStart = currentHourStart - 23 * HOUR_MS;
  const byHour = new Map<number, UsageHourBucket>();
  const activeBuckets: UsageHourBucket[] = [];

  for (const bucket of hours ?? []) {
    if (!Number.isFinite(bucket.hourStartMs)) {
      continue;
    }
    const aligned = alignHourStartMs(bucket.hourStartMs);
    if (aligned < windowStart || aligned > currentHourStart) {
      continue;
    }
    activeBuckets.push({
      hourStartMs: aligned,
      museAccounts: bucket.museAccounts ?? {},
      byokModels: bucket.byokModels ?? {}
    });

    const existing = byHour.get(aligned);
    if (!existing) {
      const museCopy: Record<string, MuseAccountDayUsage> = {};
      for (const [accId, rec] of Object.entries(bucket.museAccounts ?? {})) {
        museCopy[accId] = { ...rec };
      }
      const byokCopy: Record<string, ByokModelDayUsage> = {};
      for (const [key, rec] of Object.entries(bucket.byokModels ?? {})) {
        byokCopy[key] = { ...rec };
      }
      byHour.set(aligned, {
        hourStartMs: aligned,
        museAccounts: museCopy,
        byokModels: byokCopy
      });
    } else {
      for (const [accId, rec] of Object.entries(bucket.museAccounts ?? {})) {
        const prev = existing.museAccounts[accId];
        if (prev) {
          existing.museAccounts[accId] = {
            ...prev,
            alias: rec.alias || prev.alias,
            turns: (prev.turns || 0) + (rec.turns || 0),
            estimatedInputTokens: (prev.estimatedInputTokens || 0) + (rec.estimatedInputTokens || 0),
            estimatedOutputTokens:
              (prev.estimatedOutputTokens || 0) + (rec.estimatedOutputTokens || 0),
            quotaDeltaPercent: (prev.quotaDeltaPercent || 0) + (rec.quotaDeltaPercent || 0),
            lastSeenUsedPercent: rec.lastSeenUsedPercent ?? prev.lastSeenUsedPercent
          };
        } else {
          existing.museAccounts[accId] = { ...rec };
        }
      }
      for (const [key, rec] of Object.entries(bucket.byokModels ?? {})) {
        const prev = existing.byokModels[key];
        if (prev) {
          existing.byokModels[key] = {
            ...prev,
            providerName: rec.providerName || prev.providerName,
            requests: (prev.requests || 0) + (rec.requests || 0),
            inputTokens: (prev.inputTokens || 0) + (rec.inputTokens || 0),
            outputTokens: (prev.outputTokens || 0) + (rec.outputTokens || 0),
            totalTokens: (prev.totalTokens || 0) + (rec.totalTokens || 0),
            exactRequests: (prev.exactRequests || 0) + (rec.exactRequests || 0)
          };
        } else {
          existing.byokModels[key] = { ...rec };
        }
      }
    }
  }

  const series: HourlyUsagePoint[] = [];
  for (let i = 0; i < 24; i += 1) {
    const hStart = windowStart + i * HOUR_MS;
    const bucket = byHour.get(hStart);
    let museIn = 0;
    let museOut = 0;
    let museTurns = 0;
    let museQuotaDelta = 0;
    let byokIn = 0;
    let byokOut = 0;
    let byokTot = 0;
    let byokReqs = 0;

    if (bucket) {
      for (const rec of Object.values(bucket.museAccounts)) {
        museIn += Math.max(0, rec.estimatedInputTokens || 0);
        museOut += Math.max(0, rec.estimatedOutputTokens || 0);
        museTurns += Math.max(0, rec.turns || 0);
        museQuotaDelta += Math.max(0, rec.quotaDeltaPercent || 0);
      }
      for (const rec of Object.values(bucket.byokModels)) {
        const inp = Math.max(0, rec.inputTokens || 0);
        const out = Math.max(0, rec.outputTokens || 0);
        byokIn += inp;
        byokOut += out;
        byokTot += Math.max(inp + out, rec.totalTokens || 0);
        byokReqs += Math.max(0, rec.requests || 0);
      }
    }

    const museEst = museIn + museOut;
    series.push({
      hourStartMs: hStart,
      label: formatUtcHourLabel(hStart),
      museInputTokens: museIn,
      museOutputTokens: museOut,
      museEstimatedTokens: museEst,
      museTurns,
      museQuotaDeltaPercent: museQuotaDelta,
      byokInputTokens: byokIn,
      byokOutputTokens: byokOut,
      byokTokens: byokTot,
      byokRequests: byokReqs,
      totalTokens: museEst + byokTot
    });
  }

  return { series, activeBuckets };
}

export function aggregateUsageLedger(
  ledger: UsageLedger,
  range: UsageRange,
  nowMs: number = Date.now()
): UsageSummary {
  const is24h = range === '24h';
  const { series: hourlySeries, activeBuckets: activeHourBuckets } = buildRolling24hSeries(
    ledger?.hours,
    nowMs
  );
  const hasHourlyData = activeHourBuckets.length > 0;

  const cutoff = cutoffDateKey(range, nowMs);
  const days: UsageDayBucket[] = (ledger?.days ?? [])
    .filter((d) => !cutoff || d.date >= cutoff)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  const useHourlySource = is24h && hasHourlyData;
  const hourlyFallbackUsed = is24h && !hasHourlyData && days.length > 0;

  const museMap = new Map<string, AggregatedMuseUsageRow>();
  const byokMap = new Map<string, AggregatedByokUsageRow>();
  const dailySeries: DailyUsagePoint[] = [];

  let museTotalTurns = 0;
  let museEstimatedInputTokens = 0;
  let museEstimatedOutputTokens = 0;
  let museTotalQuotaDeltaPercent = 0;
  let byokTotalRequests = 0;
  let byokExactRequests = 0;
  let byokInputTokens = 0;
  let byokOutputTokens = 0;
  let byokTotalTokens = 0;

  const consumeAccountsAndModels = (
    museAccounts: Record<string, MuseAccountDayUsage> | undefined,
    byokModels: Record<string, ByokModelDayUsage> | undefined
  ) => {
    let bucketMuseEst = 0;
    let bucketMuseTurns = 0;
    let bucketByokTok = 0;
    let bucketByokReq = 0;

    for (const [accId, rec] of Object.entries(museAccounts ?? {})) {
      const inp = Math.max(0, rec.estimatedInputTokens || 0);
      const out = Math.max(0, rec.estimatedOutputTokens || 0);
      const turns = Math.max(0, rec.turns || 0);
      const qDelta = Math.max(0, rec.quotaDeltaPercent || 0);

      bucketMuseEst += inp + out;
      bucketMuseTurns += turns;
      museTotalTurns += turns;
      museEstimatedInputTokens += inp;
      museEstimatedOutputTokens += out;
      museTotalQuotaDeltaPercent += qDelta;

      const existing = museMap.get(accId);
      if (existing) {
        existing.alias = rec.alias || existing.alias;
        existing.turns += turns;
        existing.estimatedInputTokens += inp;
        existing.estimatedOutputTokens += out;
        existing.estimatedTotalTokens += inp + out;
        existing.quotaDeltaPercent += qDelta;
      } else {
        museMap.set(accId, {
          accountId: accId,
          alias: rec.alias || accId,
          turns,
          estimatedInputTokens: inp,
          estimatedOutputTokens: out,
          estimatedTotalTokens: inp + out,
          quotaDeltaPercent: qDelta
        });
      }
    }

    for (const [key, rec] of Object.entries(byokModels ?? {})) {
      const reqs = Math.max(0, rec.requests || 0);
      const exactReqs = Math.max(0, rec.exactRequests || 0);
      const inp = Math.max(0, rec.inputTokens || 0);
      const out = Math.max(0, rec.outputTokens || 0);
      const tot = Math.max(inp + out, rec.totalTokens || 0);

      bucketByokTok += tot;
      bucketByokReq += reqs;
      byokTotalRequests += reqs;
      byokExactRequests += exactReqs;
      byokInputTokens += inp;
      byokOutputTokens += out;
      byokTotalTokens += tot;

      const existing = byokMap.get(key);
      if (existing) {
        existing.providerName = rec.providerName || existing.providerName;
        existing.requests += reqs;
        existing.exactRequests += exactReqs;
        existing.inputTokens += inp;
        existing.outputTokens += out;
        existing.totalTokens += tot;
      } else {
        byokMap.set(key, {
          key,
          source: rec.source,
          providerId: rec.providerId,
          providerName: rec.providerName || rec.providerId,
          model: rec.model || 'default',
          requests: reqs,
          inputTokens: inp,
          outputTokens: out,
          totalTokens: tot,
          exactRequests: exactReqs
        });
      }
    }

    return { bucketMuseEst, bucketMuseTurns, bucketByokTok, bucketByokReq };
  };

  if (useHourlySource) {
    for (const hb of activeHourBuckets) {
      consumeAccountsAndModels(hb.museAccounts, hb.byokModels);
    }
    for (const day of days) {
      let dayMuseEst = 0;
      let dayMuseTurns = 0;
      let dayByokTok = 0;
      let dayByokReq = 0;
      for (const rec of Object.values(day.museAccounts ?? {})) {
        dayMuseEst +=
          Math.max(0, rec.estimatedInputTokens || 0) + Math.max(0, rec.estimatedOutputTokens || 0);
        dayMuseTurns += Math.max(0, rec.turns || 0);
      }
      for (const rec of Object.values(day.byokModels ?? {})) {
        dayByokTok += Math.max(
          Math.max(0, rec.inputTokens || 0) + Math.max(0, rec.outputTokens || 0),
          rec.totalTokens || 0
        );
        dayByokReq += Math.max(0, rec.requests || 0);
      }
      dailySeries.push({
        date: day.date,
        museEstimatedTokens: dayMuseEst,
        byokTokens: dayByokTok,
        museTurns: dayMuseTurns,
        byokRequests: dayByokReq
      });
    }
  } else {
    for (const day of days) {
      const { bucketMuseEst, bucketMuseTurns, bucketByokTok, bucketByokReq } =
        consumeAccountsAndModels(day.museAccounts, day.byokModels);
      dailySeries.push({
        date: day.date,
        museEstimatedTokens: bucketMuseEst,
        byokTokens: bucketByokTok,
        museTurns: bucketMuseTurns,
        byokRequests: bucketByokReq
      });
    }
  }

  const museRows = Array.from(museMap.values()).sort(
    (a, b) =>
      b.estimatedTotalTokens - a.estimatedTotalTokens ||
      b.quotaDeltaPercent - a.quotaDeltaPercent ||
      b.turns - a.turns ||
      a.accountId.localeCompare(b.accountId)
  );
  const byokRows = Array.from(byokMap.values()).sort(
    (a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests || a.key.localeCompare(b.key)
  );

  return {
    range,
    dayCount: days.length,
    hasHourlyData,
    hourlyFallbackUsed,
    museTotalTurns,
    museEstimatedInputTokens,
    museEstimatedOutputTokens,
    museEstimatedTotalTokens: museEstimatedInputTokens + museEstimatedOutputTokens,
    museTotalQuotaDeltaPercent,
    byokTotalRequests,
    byokExactRequests,
    byokInputTokens,
    byokOutputTokens,
    byokTotalTokens,
    museRows,
    byokRows,
    hourlySeries,
    dailySeries
  };
}

function escapeCsvCell(value: string | number): string {
  let s = String(value);
  if (typeof value !== 'number' && /^\s*[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function usageSummaryToCsv(summary: UsageSummary): string {
  const lines: string[] = [
    'category,source,name,model_or_id,turns_or_requests,input_tokens,output_tokens,total_tokens,quota_delta_pct,accuracy'
  ];

  for (const m of summary.museRows) {
    lines.push(
      [
        'muse_account',
        'muse_web',
        m.alias,
        m.accountId,
        m.turns,
        m.estimatedInputTokens,
        m.estimatedOutputTokens,
        m.estimatedTotalTokens,
        m.quotaDeltaPercent,
        'estimated'
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  for (const b of summary.byokRows) {
    const accuracy =
      b.requests > 0 && b.exactRequests === b.requests
        ? 'exact'
        : b.exactRequests > 0
          ? 'mixed'
          : 'estimated';
    lines.push(
      [
        'byok_external',
        b.source,
        b.providerName,
        b.model,
        b.requests,
        b.inputTokens,
        b.outputTokens,
        b.totalTokens,
        '',
        accuracy
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return lines.join('\n');
}

export function usageSummaryToJson(summary: UsageSummary): string {
  return JSON.stringify(summary, null, 2);
}

function sanitizeNonNegInt(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.round(value));
}

function mapMuseRow(row: Row): MuseAccountDayUsage {
  const accountId = String(row.entity_key);
  const name = String(row.name ?? '');
  return {
    accountId,
    alias: name || accountId,
    turns: Number(row.turns ?? 0),
    estimatedInputTokens: Number(row.input_tokens ?? 0),
    estimatedOutputTokens: Number(row.output_tokens ?? 0),
    quotaDeltaPercent: Number(row.quota_delta_percent ?? 0),
    lastSeenUsedPercent:
      row.last_seen_used_percent === null || row.last_seen_used_percent === undefined
        ? null
        : Number(row.last_seen_used_percent)
  };
}

function mapByokRow(row: Row): ByokModelDayUsage {
  const providerId = String(row.provider_id ?? '');
  const name = String(row.name ?? '');
  const model = String(row.model ?? '');
  return {
    source: String(row.source ?? ''),
    providerId,
    providerName: name || providerId,
    model: model || 'default',
    requests: Number(row.turns ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    totalTokens: Number(row.total_tokens ?? 0),
    exactRequests: Number(row.exact_requests ?? 0)
  };
}

export class UsageTracker {
  private readonly now: () => number;
  private readonly onChange?: () => void;

  constructor(
    private readonly db: SqliteDatabase,
    opts: UsageTrackerOptions = {}
  ) {
    this.now = opts.now ?? Date.now;
    this.onChange = opts.onChange;
  }

  private pruneRetention(): void {
    this.db
      .prepare(
        `DELETE FROM usage_daily
         WHERE date NOT IN (
           SELECT DISTINCT date FROM usage_daily ORDER BY date DESC LIMIT ?
         )`
      )
      .run(MAX_DAILY_RETENTION_DAYS);

    this.db
      .prepare(
        `DELETE FROM usage_hourly
         WHERE hour_start_ms NOT IN (
           SELECT DISTINCT hour_start_ms FROM usage_hourly ORDER BY hour_start_ms DESC LIMIT ?
         )`
      )
      .run(MAX_HOURLY_RETENTION_HOURS);
  }

  recordMuseQuota(accountId: string, alias: string, usedPercent: number): boolean {
    if (!accountId || !Number.isFinite(usedPercent)) {
      return false;
    }
    const clamped = Math.max(0, Math.min(100, Math.round(usedPercent)));
    const nowMs = this.now();
    const dateKey = formatDateKey(nowMs);
    const hourStart = alignHourStartMs(nowMs);

    const changed = runInTransaction(this.db, () => {
      const existing = this.db
        .prepare(
          `SELECT name, last_seen_used_percent
           FROM usage_daily
           WHERE date = ? AND kind = 'muse' AND entity_key = ?`
        )
        .get(dateKey, accountId) as
        | { name?: string; last_seen_used_percent?: number | null }
        | undefined;

      const prev =
        existing &&
        existing.last_seen_used_percent !== null &&
        existing.last_seen_used_percent !== undefined
          ? Number(existing.last_seen_used_percent)
          : null;

      let quotaDelta = 0;
      let didChange = false;

      if (prev !== null) {
        if (clamped > prev) {
          quotaDelta = clamped - prev;
          didChange = true;
        }
        if (clamped !== prev) {
          didChange = true;
        }
      } else {
        didChange = true;
      }

      if (!didChange) {
        return false;
      }

      const storedName = alias || existing?.name || '';
      this.db
        .prepare(
          `INSERT INTO usage_daily(
             date, kind, entity_key, source, provider_id, name, model,
             turns, input_tokens, output_tokens, total_tokens, exact_requests,
             quota_delta_percent, last_seen_used_percent, updated_at
           )
           VALUES(?, 'muse', ?, 'muse_web', '', ?, '', 0, 0, 0, 0, 0, ?, ?, ?)
           ON CONFLICT(date, kind, entity_key) DO UPDATE SET
             name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE usage_daily.name END,
             quota_delta_percent = usage_daily.quota_delta_percent + excluded.quota_delta_percent,
             last_seen_used_percent = excluded.last_seen_used_percent,
             updated_at = excluded.updated_at`
        )
        .run(dateKey, accountId, storedName, quotaDelta, clamped, nowMs);

      if (quotaDelta > 0) {
        this.db
          .prepare(
            `INSERT INTO usage_hourly(
               hour_start_ms, kind, entity_key, source, provider_id, name, model,
               turns, input_tokens, output_tokens, total_tokens, exact_requests,
               quota_delta_percent, last_seen_used_percent, updated_at
             )
             VALUES(?, 'muse', ?, 'muse_web', '', ?, '', 0, 0, 0, 0, 0, ?, ?, ?)
             ON CONFLICT(hour_start_ms, kind, entity_key) DO UPDATE SET
               name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE usage_hourly.name END,
               quota_delta_percent = usage_hourly.quota_delta_percent + excluded.quota_delta_percent,
               last_seen_used_percent = excluded.last_seen_used_percent,
               updated_at = excluded.updated_at`
          )
          .run(hourStart, accountId, storedName, quotaDelta, clamped, nowMs);
      }

      this.pruneRetention();
      return true;
    });

    if (changed) {
      this.onChange?.();
    }
    return changed;
  }

  recordMuseTurn(accountId: string, alias: string, inputText: string, outputText: string): void {
    if (!accountId) {
      return;
    }
    const inTok = estimateTokens(inputText);
    const outTok = estimateTokens(outputText);
    if (inTok === 0 && outTok === 0) {
      return;
    }

    const totalTok = inTok + outTok;
    const nowMs = this.now();
    const dateKey = formatDateKey(nowMs);
    const hourStart = alignHourStartMs(nowMs);

    runInTransaction(this.db, () => {
      const existingDaily = this.db
        .prepare(
          `SELECT last_seen_used_percent
           FROM usage_daily
           WHERE date = ? AND kind = 'muse' AND entity_key = ?`
        )
        .get(dateKey, accountId) as { last_seen_used_percent?: number | null } | undefined;

      const lastSeen =
        existingDaily &&
        existingDaily.last_seen_used_percent !== null &&
        existingDaily.last_seen_used_percent !== undefined
          ? Number(existingDaily.last_seen_used_percent)
          : null;

      this.db
        .prepare(
          `INSERT INTO usage_daily(
             date, kind, entity_key, source, provider_id, name, model,
             turns, input_tokens, output_tokens, total_tokens, exact_requests,
             quota_delta_percent, last_seen_used_percent, updated_at
           )
           VALUES(?, 'muse', ?, 'muse_web', '', ?, '', 1, ?, ?, ?, 0, 0, ?, ?)
           ON CONFLICT(date, kind, entity_key) DO UPDATE SET
             name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE usage_daily.name END,
             turns = usage_daily.turns + 1,
             input_tokens = usage_daily.input_tokens + excluded.input_tokens,
             output_tokens = usage_daily.output_tokens + excluded.output_tokens,
             total_tokens = usage_daily.total_tokens + excluded.total_tokens,
             updated_at = excluded.updated_at`
        )
        .run(dateKey, accountId, alias, inTok, outTok, totalTok, lastSeen, nowMs);

      this.db
        .prepare(
          `INSERT INTO usage_hourly(
             hour_start_ms, kind, entity_key, source, provider_id, name, model,
             turns, input_tokens, output_tokens, total_tokens, exact_requests,
             quota_delta_percent, last_seen_used_percent, updated_at
           )
           VALUES(?, 'muse', ?, 'muse_web', '', ?, '', 1, ?, ?, ?, 0, 0, ?, ?)
           ON CONFLICT(hour_start_ms, kind, entity_key) DO UPDATE SET
             name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE usage_hourly.name END,
             turns = usage_hourly.turns + 1,
             input_tokens = usage_hourly.input_tokens + excluded.input_tokens,
             output_tokens = usage_hourly.output_tokens + excluded.output_tokens,
             total_tokens = usage_hourly.total_tokens + excluded.total_tokens,
             last_seen_used_percent = COALESCE(usage_hourly.last_seen_used_percent, excluded.last_seen_used_percent),
             updated_at = excluded.updated_at`
        )
        .run(hourStart, accountId, alias, inTok, outTok, totalTok, lastSeen, nowMs);

      this.pruneRetention();
    });

    this.onChange?.();
  }

  recordByok(
    source: string,
    providerId: string,
    providerName: string,
    model: string,
    usage: ExternalApiUsage
  ): void {
    const cleanModel = model.trim() || 'default';
    const entityKey = `${source}::${providerId}::${cleanModel}`;
    const inTok = sanitizeNonNegInt(usage.inputTokens);
    const outTok = sanitizeNonNegInt(usage.outputTokens);
    const totTok = Math.max(sanitizeNonNegInt(usage.totalTokens), inTok + outTok);
    const exactInc = usage.exact ? 1 : 0;
    const displayName = providerName || providerId;
    const nowMs = this.now();
    const dateKey = formatDateKey(nowMs);
    const hourStart = alignHourStartMs(nowMs);

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO usage_daily(
             date, kind, entity_key, source, provider_id, name, model,
             turns, input_tokens, output_tokens, total_tokens, exact_requests,
             quota_delta_percent, last_seen_used_percent, updated_at
           )
           VALUES(?, 'byok', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 0, NULL, ?)
           ON CONFLICT(date, kind, entity_key) DO UPDATE SET
             name = CASE WHEN ? <> '' THEN ? ELSE usage_daily.name END,
             turns = usage_daily.turns + 1,
             input_tokens = usage_daily.input_tokens + excluded.input_tokens,
             output_tokens = usage_daily.output_tokens + excluded.output_tokens,
             total_tokens = usage_daily.total_tokens + excluded.total_tokens,
             exact_requests = usage_daily.exact_requests + excluded.exact_requests,
             updated_at = excluded.updated_at`
        )
        .run(
          dateKey,
          entityKey,
          source,
          providerId,
          displayName,
          cleanModel,
          inTok,
          outTok,
          totTok,
          exactInc,
          nowMs,
          providerName,
          providerName
        );

      this.db
        .prepare(
          `INSERT INTO usage_hourly(
             hour_start_ms, kind, entity_key, source, provider_id, name, model,
             turns, input_tokens, output_tokens, total_tokens, exact_requests,
             quota_delta_percent, last_seen_used_percent, updated_at
           )
           VALUES(?, 'byok', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 0, NULL, ?)
           ON CONFLICT(hour_start_ms, kind, entity_key) DO UPDATE SET
             name = CASE WHEN ? <> '' THEN ? ELSE usage_hourly.name END,
             turns = usage_hourly.turns + 1,
             input_tokens = usage_hourly.input_tokens + excluded.input_tokens,
             output_tokens = usage_hourly.output_tokens + excluded.output_tokens,
             total_tokens = usage_hourly.total_tokens + excluded.total_tokens,
             exact_requests = usage_hourly.exact_requests + excluded.exact_requests,
             updated_at = excluded.updated_at`
        )
        .run(
          hourStart,
          entityKey,
          source,
          providerId,
          displayName,
          cleanModel,
          inTok,
          outTok,
          totTok,
          exactInc,
          nowMs,
          providerName,
          providerName
        );

      this.pruneRetention();
    });

    this.onChange?.();
  }

  snapshot(): UsageLedger {
    const dailyRows = this.db
      .prepare('SELECT * FROM usage_daily ORDER BY date ASC, kind ASC, entity_key ASC')
      .all() as Row[];
    const hourlyRows = this.db
      .prepare('SELECT * FROM usage_hourly ORDER BY hour_start_ms ASC, kind ASC, entity_key ASC')
      .all() as Row[];

    let updatedAtMs = 0;
    const dayMap = new Map<string, UsageDayBucket>();
    for (const row of dailyRows) {
      const date = String(row.date);
      const updated = Number(row.updated_at ?? 0);
      if (updated > updatedAtMs) {
        updatedAtMs = updated;
      }
      let bucket = dayMap.get(date);
      if (!bucket) {
        bucket = { date, museAccounts: {}, byokModels: {} };
        dayMap.set(date, bucket);
      }
      const kind = String(row.kind);
      const entityKey = String(row.entity_key);
      if (kind === 'muse') {
        bucket.museAccounts[entityKey] = mapMuseRow(row);
      } else if (kind === 'byok') {
        bucket.byokModels[entityKey] = mapByokRow(row);
      }
    }

    const hourMap = new Map<number, UsageHourBucket>();
    for (const row of hourlyRows) {
      const hourStartMs = Number(row.hour_start_ms);
      const updated = Number(row.updated_at ?? 0);
      if (updated > updatedAtMs) {
        updatedAtMs = updated;
      }
      let bucket = hourMap.get(hourStartMs);
      if (!bucket) {
        bucket = { hourStartMs, museAccounts: {}, byokModels: {} };
        hourMap.set(hourStartMs, bucket);
      }
      const kind = String(row.kind);
      const entityKey = String(row.entity_key);
      if (kind === 'muse') {
        bucket.museAccounts[entityKey] = mapMuseRow(row);
      } else if (kind === 'byok') {
        bucket.byokModels[entityKey] = mapByokRow(row);
      }
    }

    return {
      version: LEDGER_VERSION,
      updatedAtMs,
      days: Array.from(dayMap.values()),
      hours: Array.from(hourMap.values())
    };
  }

  getSummary(range: UsageRange = '7d'): UsageSummary {
    return aggregateUsageLedger(this.snapshot(), range, this.now());
  }

  exportCsv(range: UsageRange = '30d'): string {
    return usageSummaryToCsv(this.getSummary(range));
  }

  exportJson(range: UsageRange = '30d'): string {
    return usageSummaryToJson(this.getSummary(range));
  }

  reset(scope: 'all' | 'muse' | 'byok' = 'all'): void {
    runInTransaction(this.db, () => {
      if (scope === 'muse') {
        this.db.prepare("DELETE FROM usage_daily WHERE kind = 'muse'").run();
        this.db.prepare("DELETE FROM usage_hourly WHERE kind = 'muse'").run();
      } else if (scope === 'byok') {
        this.db.prepare("DELETE FROM usage_daily WHERE kind = 'byok'").run();
        this.db.prepare("DELETE FROM usage_hourly WHERE kind = 'byok'").run();
      } else {
        this.db.prepare('DELETE FROM usage_daily').run();
        this.db.prepare('DELETE FROM usage_hourly').run();
      }
    });
    this.onChange?.();
  }
}
