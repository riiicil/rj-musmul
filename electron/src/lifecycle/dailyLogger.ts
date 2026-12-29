// Daily rotating local file logger with strict secret redaction.
// Pure TypeScript / Node built-ins only; zero Electron imports; English-only; zero native emoji.

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_LOG_RETENTION_DAYS = 14;

const DATE_DIR_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export interface DailyLoggerOptions {
  logsDir: string;
  retentionDays?: number;
  now?: () => Date;
}

/**
 * Redacts private keys, credentials, headers, tokens, emails, and pairing secrets
 * before writing logs or exporting shareable diagnostics.
 */
export function redactSensitiveText(raw: string): string {
  let out = String(raw ?? '');
  // 1. PEM private key blocks
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED PRIVATE KEY]'
  );
  // 2. WireGuard PrivateKey / PresharedKey values (>= 8 chars, line-start or inline)
  out = out.replace(
    /\b((?:PrivateKey|PresharedKey)\s*=\s*)[A-Za-z0-9+/=_-]{8,}/gi,
    '$1[REDACTED]'
  );
  // 3. HTTP Cookie / Set-Cookie header values (before email/token rules so values never leak partially)
  out = out.replace(
    /\b((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi,
    '$1[REDACTED]'
  );
  // 4. Proxy / URL user:pass credentials (before email rule so user:pass@host stays fully masked)
  out = out.replace(
    /(:\/\/)[^/\s:@"'`)]+:[^/\s@"'`)]+@/g,
    '$1[REDACTED]@'
  );
  // 5. Email addresses: alice.smith@gmail.com -> a***@gmail.com
  out = out.replace(
    /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
    '$1***@$2'
  );
  // 6. Common API keys (sk-..., sk-proj-..., sk-or-v1-..., sk-ant-..., AIza..., ghp_..., gho_..., ghu_..., github_pat_..., xoxb-..., rjmm_...)
  out = out.replace(
    /\b(sk-(?:proj-|or-v1-|ant-)?|AIza|ghp_|gho_|ghu_|github_pat_|xox[baprs]-|rjmm_)[A-Za-z0-9_-]{10,}\b/g,
    '$1********'
  );
  // 7. AWS access keys
  out = out.replace(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '$1****************');
  // 8. Explicit Authorization: Basic and Bearer tokens
  out = out.replace(
    /\b(Authorization\s*:\s*Basic\s+)[A-Za-z0-9._~+/=-]{6,}/gi,
    '$1********'
  );
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi, '$1********');
  // 9. Standalone JWT tokens
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    'eyJ********'
  );
  // 10. Mobile Relay pairing URL fragments (#t=...&k=... or #relay=...&room=...&k=...&s=...)
  out = out.replace(
    /#(?=(?:[^#\s"'`)]*&)?(?:t|k|relay|room|s)=)[^\s"'`)]+/gi,
    '#[REDACTED]'
  );
  // 11. Standalone / query Mobile Relay secret parameters (?t=..., &t=..., &k=..., &s=..., &relay=..., &room=...; >= 4 chars)
  out = out.replace(
    /([?&](?:t|k|s|relay|room)=)[A-Za-z0-9._~+%/-]{4,}=*/gi,
    '$1[REDACTED]'
  );
  // 12. Mobile Relay Worker WebSocket subprotocol tokens (auth.<hostToken>, secret.<workerSecret>)
  out = out.replace(/\b(auth|secret)\.[A-Za-z0-9_+/-]{8,}=*/gi, '$1.[REDACTED]');
  return out;
}

/**
 * Resolves the logs directory: trimmed RJ_LOGS_DIR override if set, else <dataDir>/logs.
 */
export function resolveLogsDir(dataDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env.RJ_LOGS_DIR?.trim();
  if (override) {
    return override;
  }
  return path.join(dataDir, 'logs');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLocalDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatLocalTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function parseLocalDateKey(name: string): number | null {
  const match = DATE_DIR_RE.exec(name);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(utcMs / MS_PER_DAY);
}

function normalizeRetentionDays(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return DEFAULT_LOG_RETENTION_DAYS;
  }
  return Math.trunc(value);
}

function formatDetail(detail: unknown): string {
  if (detail instanceof Error) {
    return detail.stack || detail.message || String(detail);
  }
  if (typeof detail === 'string') {
    return detail;
  }
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

export class DailyLogger {
  readonly logsDir: string;
  private readonly retentionDays: number;
  private readonly now: () => Date;

  constructor(opts: DailyLoggerOptions) {
    this.logsDir = opts.logsDir;
    this.retentionDays = normalizeRetentionDays(opts.retentionDays);
    this.now = opts.now ?? (() => new Date());
  }

  getTodayLogPath(date?: Date): string {
    return path.join(this.logsDir, formatLocalDate(date ?? this.now()), 'app.log');
  }

  init(): void {
    try {
      fs.mkdirSync(this.logsDir, { recursive: true });
      this.pruneOldLogs();
    } catch {
      // Best-effort logger initialization must never crash the host process.
    }
  }

  log(source: string, message: string, detail?: unknown): void {
    try {
      const stamp = this.now();
      const dateStr = formatLocalDate(stamp);
      const timeStr = formatLocalTime(stamp);
      const logFile = path.join(this.logsDir, dateStr, 'app.log');
      fs.mkdirSync(path.dirname(logFile), { recursive: true });

      const safeSource =
        redactSensitiveText(String(source || 'app'))
          .replace(/\r\n|\r|\n/g, ' ')
          .trim() || 'app';
      const detailText = detail === undefined ? '' : formatDetail(detail);
      const rawBody = detailText ? `${String(message ?? '')} ${detailText}` : String(message ?? '');
      // Redact before collapsing newlines so header rules (Cookie/Set-Cookie) stop at line boundaries.
      const safeBody = redactSensitiveText(rawBody)
        .replace(/\r\n|\r|\n/g, ' ')
        .trim();

      fs.appendFileSync(logFile, `[${dateStr} ${timeStr}] [${safeSource}] ${safeBody}\n`, 'utf8');
    } catch {
      // Best-effort logging must never throw or interrupt app flows.
    }
  }

  pruneOldLogs(date?: Date): number {
    try {
      if (!fs.existsSync(this.logsDir)) {
        return 0;
      }
      const refDay = parseLocalDateKey(formatLocalDate(date ?? this.now()));
      if (refDay === null) {
        return 0;
      }
      const cutoffDay = refDay - this.retentionDays;
      const entries = fs.readdirSync(this.logsDir, { withFileTypes: true });
      let removed = 0;

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const entryDay = parseLocalDateKey(entry.name);
        if (entryDay === null || entryDay >= cutoffDay) continue;
        try {
          fs.rmSync(path.join(this.logsDir, entry.name), { recursive: true, force: true });
          removed += 1;
        } catch {
          // Skip locked or unreadable folders and continue pruning others.
        }
      }
      return removed;
    } catch {
      return 0;
    }
  }
}
