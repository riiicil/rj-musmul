// Per-account heuristic agent-status radar (idle / working / done / stuck /
// waiting-approval / unknown) and Usage screen scanner.
//
// [UNVERIFIED] U-03: Live muse.ai Usage screen DOM selectors have not yet been
// verified against a live Muse account. The page script treats absence cautiously
// and never invents quota numbers.
//
// Ported and adapted from bahan/muse-deck/src-tauri/src/radar.rs.
// English-only, zero native emoji.

export const RADAR_SIGNAL_PREFIX = '/__rj-musmul-agent/';
export const STUCK_AFTER_SECS = 1800;
export const MAX_ADDITIONAL_MILLIONS = 1_000_000;

export type AgentStatus =
  | 'idle'
  | 'working'
  | 'done'
  | 'stuck'
  | 'waiting-approval'
  | 'unknown';

export type UsageHalf<T> =
  | { kind: 'unknown' }
  | { kind: 'present'; value: T }
  | { kind: 'absent' };

export function usageUnknown<T>(): UsageHalf<T> {
  return { kind: 'unknown' };
}

export function usagePresent<T>(value: T): UsageHalf<T> {
  return { kind: 'present', value };
}

export function usageAbsent<T>(): UsageHalf<T> {
  return { kind: 'absent' };
}

export function mergeUsageHalf<T>(half: UsageHalf<T>, prev: T | null): T | null {
  if (half.kind === 'unknown') {
    return prev;
  }
  if (half.kind === 'present') {
    return half.value;
  }
  return null;
}

export type RadarPageSignal =
  | {
      kind: 'usage';
      weeklyUsedPct: UsageHalf<number>;
      additionalMillions: UsageHalf<number>;
    }
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'working-quiet' }
  | { kind: 'waiting-approval' }
  | { kind: 'done' };

export interface AccountRadarView {
  status: AgentStatus;
  since: number | null;
}

export interface AccountUsage {
  weeklyUsedPct: number | null;
  additionalMillions: number | null;
}

const STRICT_INT_RE = /^\d+$/;

export function isRadarSignal(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).pathname.startsWith(RADAR_SIGNAL_PREFIX);
  } catch {
    return false;
  }
}

function parseUsageTokenHalf(raw: string, max: number): UsageHalf<number> | null {
  if (raw === 'x') {
    return usageUnknown();
  }
  if (raw === 'n') {
    return usageAbsent();
  }
  if (!STRICT_INT_RE.test(raw)) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    return null;
  }
  return usagePresent(value);
}

export function parseRadarSignal(rawUrl: string): RadarPageSignal | null {
  let pathname: string;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    return null;
  }
  if (!pathname.startsWith(RADAR_SIGNAL_PREFIX)) {
    return null;
  }
  const token = pathname.slice(RADAR_SIGNAL_PREFIX.length);
  if (token.startsWith('usage-')) {
    const rest = token.slice('usage-'.length);
    const splitIdx = rest.indexOf('-a');
    if (splitIdx === -1) {
      return null;
    }
    const wRaw = rest.slice(0, splitIdx);
    const aRaw = rest.slice(splitIdx + 2);
    if (!wRaw.startsWith('w')) {
      return null;
    }
    const weekly = parseUsageTokenHalf(wRaw.slice(1), 100);
    const additional = parseUsageTokenHalf(aRaw, MAX_ADDITIONAL_MILLIONS);
    if (!weekly || !additional) {
      return null;
    }
    if (
      (weekly.kind === 'unknown' && additional.kind === 'unknown') ||
      (weekly.kind === 'absent' && additional.kind === 'absent')
    ) {
      return null;
    }
    return { kind: 'usage', weeklyUsedPct: weekly, additionalMillions: additional };
  }

  switch (token) {
    case 'idle':
      return { kind: 'idle' };
    case 'working':
      return { kind: 'working' };
    case 'working-quiet':
      return { kind: 'working-quiet' };
    case 'waiting-approval':
      return { kind: 'waiting-approval' };
    case 'done':
      return { kind: 'done' };
    default:
      return null;
  }
}

export function radarHostAllowed(rawUrl: string, testHomeActive = false): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol === 'https:') {
    return host === 'muse.ai' || host.endsWith('.muse.ai');
  }
  if (testHomeActive && url.protocol === 'http:') {
    return host === '127.0.0.1' || host === 'localhost';
  }
  return false;
}

interface TrackerEntry {
  status: Exclude<AgentStatus, 'stuck' | 'unknown'> | 'unknown';
  statusSince: number;
  lastChangeAt: number;
  stuckReported: boolean;
}

export class RadarTracker {
  private readonly entries = new Map<string, TrackerEntry>();
  private readonly usageMap = new Map<string, AccountUsage>();
  private readonly unreadReplies = new Set<string>();

  usage(accountId: string): AccountUsage {
    const found = this.usageMap.get(accountId);
    return found ? { ...found } : { weeklyUsedPct: null, additionalMillions: null };
  }

  hasUnreadReply(accountId: string): boolean {
    return this.unreadReplies.has(accountId);
  }

  clearUnreadReply(accountId: string): boolean {
    return this.unreadReplies.delete(accountId);
  }

  apply(
    accountId: string,
    signal: RadarPageSignal,
    nowSecs: number,
    opts?: { active?: boolean }
  ): boolean {
    if (signal.kind === 'usage') {
      const prev = this.usage(accountId);
      const next: AccountUsage = {
        weeklyUsedPct: mergeUsageHalf(signal.weeklyUsedPct, prev.weeklyUsedPct),
        additionalMillions: mergeUsageHalf(signal.additionalMillions, prev.additionalMillions)
      };
      const changed =
        prev.weeklyUsedPct !== next.weeklyUsedPct ||
        prev.additionalMillions !== next.additionalMillions;
      this.usageMap.set(accountId, next);
      return changed;
    }

    const before = this.view(accountId, nowSecs);
    let entry = this.entries.get(accountId);
    if (!entry) {
      entry = {
        status: 'unknown',
        statusSince: nowSecs,
        lastChangeAt: nowSecs,
        stuckReported: false
      };
      this.entries.set(accountId, entry);
    }

    const prevStatus = entry.status;
    const next: TrackerEntry['status'] =
      signal.kind === 'working' || signal.kind === 'working-quiet' ? 'working' : signal.kind;

    let unreadChanged = false;
    if (opts?.active) {
      if (this.unreadReplies.delete(accountId)) {
        unreadChanged = true;
      }
    } else if (
      prevStatus === 'working' &&
      (next === 'done' || next === 'idle')
    ) {
      if (!this.unreadReplies.has(accountId)) {
        this.unreadReplies.add(accountId);
        unreadChanged = true;
      }
    }

    if (entry.status !== next) {
      entry.status = next;
      entry.statusSince = nowSecs;
      entry.lastChangeAt = nowSecs;
      entry.stuckReported = false;
    } else if (signal.kind !== 'working-quiet') {
      entry.lastChangeAt = nowSecs;
      entry.stuckReported = false;
    }

    const after = this.view(accountId, nowSecs);
    return unreadChanged || after.status !== before.status || after.since !== before.since;
  }

  view(accountId: string, nowSecs: number): AccountRadarView {
    const entry = this.entries.get(accountId);
    if (!entry) {
      return { status: 'unknown', since: null };
    }
    if (entry.status === 'working' && Math.max(0, nowSecs - entry.lastChangeAt) > STUCK_AFTER_SECS) {
      return { status: 'stuck', since: entry.lastChangeAt + STUCK_AFTER_SECS };
    }
    return { status: entry.status, since: entry.statusSince };
  }

  markViewed(accountId: string, nowSecs: number): boolean {
    const clearedUnread = this.unreadReplies.delete(accountId);
    const entry = this.entries.get(accountId);
    if (!entry || entry.status !== 'done') {
      return clearedUnread;
    }
    entry.status = 'idle';
    entry.statusSince = nowSecs;
    entry.lastChangeAt = nowSecs;
    return true;
  }

  forget(accountId: string): void {
    this.entries.delete(accountId);
    this.usageMap.delete(accountId);
    this.unreadReplies.delete(accountId);
  }

  clear(): void {
    this.entries.clear();
    this.usageMap.clear();
    this.unreadReplies.clear();
  }

  takeNewlyStuck(nowSecs: number): string[] {
    const newlyStuck: string[] = [];
    for (const [accountId, entry] of this.entries.entries()) {
      if (this.view(accountId, nowSecs).status === 'stuck' && !entry.stuckReported) {
        entry.stuckReported = true;
        newlyStuck.push(accountId);
      }
    }
    return newlyStuck;
  }
}

/**
 * Init script injected on account webviews (never on sign-in popups).
 * [UNVERIFIED] U-03: Usage screen DOM selectors are heuristic pending live verification.
 */
export function buildRadarInitScript(allowLoopback = false): string {
  const hostGate = allowLoopback
    ? "(host === 'muse.ai' || host.endsWith('.muse.ai') || host === '127.0.0.1' || host === 'localhost')"
    : "(host === 'muse.ai' || host.endsWith('.muse.ai'))";
  const protoCheck = allowLoopback
    ? "if (location.protocol !== 'https:' && host !== '127.0.0.1' && host !== 'localhost') return;"
    : "if (location.protocol !== 'https:') return;";

  return `(function () {
  // Top frame + https only so subframes and Muse Spaces are never navigated.
  if (window.top !== window.self) return;
  var host = location.hostname.toLowerCase();
  ${protoCheck}
  if (!${hostGate}) return;
  if (window.__rjMusmulAgentRadar) return;
  window.__rjMusmulAgentRadar = true;

  var APPROVE = /^(approve|allow|accept|setujui|izinkan|terima)\\b/;
  var DENY = /^(deny|reject|decline|tolak|batalkan)\\b/;
  var STOP = /^(stop|stop generating|berhenti|hentikan)\\b/;
  var APPROVAL_PHRASE = /(waiting for (your )?approval|needs? your approval|approval required|menunggu persetujuan|perlu persetujuan|membutuhkan persetujuan)/;
  var BUSY_PHRASE = /^(thinking|working|generating|berpikir|bekerja)\\b/;

  var lastSent = null;
  var wasBusy = false;
  var pendingWorking = 0;
  var pendingNone = 0;
  var lastMutation = Date.now();
  var lastScanAt = 0;
  var lastHeartbeat = 0;
  var mutationAtHeartbeat = 0;

  var usageTimer = null;
  try {
    new MutationObserver(function (records) {
      lastMutation = Date.now();
      if (usageTimer !== null || typeof setTimeout !== 'function') return;
      for (var r = 0; r < records.length && r < 20; r++) {
        var nodes = records[r].addedNodes || [];
        for (var n = 0; n < nodes.length && n < 10; n++) {
          var added = nodes[n].textContent || '';
          if (added.length > 20000) added = added.slice(0, 20000);
          if (/(weekly|mingguan|additional tokens|token tambahan|never expires)/i.test(added)) {
            usageTimer = setTimeout(function () {
              usageTimer = null;
              try { scanUsage(true); } catch (e) {}
            }, 300);
            return;
          }
        }
      }
    }).observe(document.documentElement, {
      subtree: true, childList: true, characterData: true
    });
  } catch (e) {}

  function visible(el) {
    if (!el || !el.getClientRects || !el.getClientRects().length) return false;
    var style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' &&
      Number(style.opacity) !== 0;
  }

  function label(el) {
    var raw = (el.getAttribute && (el.getAttribute('aria-label') ||
      el.getAttribute('title'))) || el.innerText || el.textContent || '';
    return raw.trim().toLowerCase().replace(/\\s+/g, ' ');
  }

  function classify() {
    var approve = false, deny = false, stop = false;
    var buttons = document.querySelectorAll('button, [role="button"]');
    for (var i = 0; i < buttons.length && i < 400; i++) {
      var text = label(buttons[i]);
      if (!text || text.length > 40) continue;
      var isApprove = APPROVE.test(text);
      var isDeny = DENY.test(text);
      var isStop = STOP.test(text);
      if (!isApprove && !isDeny && !isStop) continue;
      if (!visible(buttons[i])) continue;
      if (isApprove) approve = true;
      if (isDeny) deny = true;
      if (isStop) stop = true;
      if (approve && deny) return 'waiting-approval';
    }
    if (approve && deny) return 'waiting-approval';
    var dialogs = document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [role="alert"]');
    for (var d = 0; d < dialogs.length && d < 20; d++) {
      if (!visible(dialogs[d])) continue;
      var body = (dialogs[d].innerText || '').slice(0, 2000).toLowerCase();
      if (APPROVAL_PHRASE.test(body)) return 'waiting-approval';
    }
    if (stop) return 'working';
    var busy = document.querySelectorAll(
      '[aria-busy="true"], [role="progressbar"], [data-streaming="true"], ' +
      '[class*="typing-indicator"], [class*="streaming-indicator"]');
    for (var b = 0; b < busy.length && b < 50; b++) {
      if (visible(busy[b])) return 'working';
    }
    var statuses = document.querySelectorAll('[role="status"]');
    for (var s = 0; s < statuses.length && s < 20; s++) {
      if (visible(statuses[s]) && BUSY_PHRASE.test(label(statuses[s]))) {
        return 'working';
      }
    }
    return null;
  }

  function send(token) {
    if (token === lastSent) return;
    lastSent = token;
    if (token === 'working') {
      lastHeartbeat = Date.now();
      mutationAtHeartbeat = lastMutation;
    }
    location.assign('${RADAR_SIGNAL_PREFIX}' + token);
  }

  var lastUsage = null;
  var lastUsageSentAt = 0;
  var seenWeekly = null;
  var seenAdditional = null;
  var absentSince = [null, null];

  function parseAmount(raw, unit) {
    var clean = /^\\d{1,3}([.,]\\d{3})+$/.test(raw)
      ? raw.replace(/[.,]/g, '')
      : raw.replace(',', '.');
    var u = (unit || '').toLowerCase();
    var mult = (u === 'b' || u === 'miliar') ? 1000
      : (u === 'm' || u === 'juta') ? 1
      : (u === 'k' || u === 'ribu') ? 0.001 : 0.000001;
    var value = Math.floor(parseFloat(clean) * mult);
    return value >= 0 && value <= 1000000 ? value : null;
  }

  function parseUsage(text, bounded) {
    if (!text) return [null, null, false, false];
    var screenShape =
      /(weekly limit resets|never expires|batas mingguan|tidak pernah kedaluwarsa)/i.test(text) ||
      (/(weekly|mingguan)/i.test(text) &&
        /(additional tokens|token tambahan|referral bonus|bonus referral)/i.test(text) &&
        /(resets|diatur ulang|expires|kedaluwarsa)/i.test(text));
    if (!screenShape) return [null, null, false, false];
    var weekly = null, additional = null;
    var addLabel = text.search(
      /(additional tokens|token tambahan|referral(?: bonus)?|bonus (?:tokens|token|referral))/i);
    var weekAt = text.search(/(weekly|mingguan)/i);
    if (weekAt >= 0) {
      var wEnd = addLabel > weekAt ? addLabel : text.length;
      var slice = text.slice(Math.max(0, weekAt - 80), Math.min(wEnd, weekAt + 240));
      var used = slice.match(/(\\d{1,3}(?:[.,]\\d+)?)\\s*%\\s*(used|terpakai|digunakan)/i) ||
        slice.match(/(?:used|terpakai|menggunakan)[\\s\\S]{0,30}?(\\d{1,3}(?:[.,]\\d+)?)\\s*%/i);
      var left = slice.match(/(\\d{1,3}(?:[.,]\\d+)?)\\s*%\\s*(left|remaining|tersisa|sisa)/i) ||
        slice.match(/(?:sisa|tersisa)[\\s\\S]{0,20}?(\\d{1,3}(?:[.,]\\d+)?)\\s*%/i);
      var pct = used ? parseFloat(used[1].replace(',', '.'))
        : left ? 100 - parseFloat(left[1].replace(',', '.')) : null;
      if (pct !== null && pct >= 0 && pct <= 100) {
        weekly = Math.ceil(pct);
      }
    }
    if (addLabel >= 0) {
      var aSlice = text.slice(addLabel, addLabel + 240);
      var am = aSlice.match(
        /([\\d][\\d.,]*)\\s*(miliar|juta|ribu|[BMK])\\s*(?:tokens?|token)?\\s*(?:left|remaining|tersisa)?/i) ||
        aSlice.match(/([\\d][\\d.,]*)\\s*(?:tokens?|token)\\s*(left|remaining|tersisa)/i) ||
        aSlice.match(/(?:sisa|tersisa|left|remaining)[\\s\\S]{0,20}?([\\d][\\d.,]*)\\s*(miliar|juta|ribu|[BMK])?\\s*(?:tokens?|token)/i);
      if (am && !/^\\d{1,3}%/.test(aSlice.slice(am.index))) {
        additional = parseAmount(am[1], /^(miliar|juta|ribu|[BMK])$/i.test(am[2] || '') ? am[2] : '');
      }
    }
    if (additional === null) {
      var bm = text.match(
        /([\\d][\\d.,]*)\\s*(miliar|juta|ribu|[BMK])\\s*(?:additional|referral|bonus|tambahan)?\\s*(?:tokens?|token)\\s*(left|remaining|tersisa)/i) ||
        text.match(/(?:sisa|tersisa)\\s*([\\d][\\d.,]*)\\s*(miliar|juta|ribu|[BMK])?\\s*(?:tokens?|token)/i);
      if (bm) additional = parseAmount(bm[1], bm[2] || '');
    }
    return [weekly, additional,
      !!(bounded && weekly === null && weekAt < 0 && additional !== null),
      !!(bounded && additional === null && addLabel < 0 && weekly !== null &&
        !/(additional|tambahan|referral|bonus)/i.test(text))];
  }

  function usageDialogCandidates() {
    var out = [];
    var dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
    for (var d = 0; d < dialogs.length && d < 20; d++) {
      var dt = dialogs[d].innerText || '';
      if (dt) out.push([dt.slice(0, 20000), dt.length <= 20000]);
    }
    return out;
  }

  function usageBodyCandidate() {
    var text = (document.body && document.body.innerText) || '';
    if (!text) return null;
    return text.length > 40000
      ? [text.slice(0, 20000) + '\\n' + text.slice(-20000), false]
      : [text, true];
  }

  var lastUsageScanAt = 0;
  function scanUsage(force) {
    var gateNow = Date.now();
    if (!force && gateNow - lastUsageScanAt < 10000) return false;
    lastUsageScanAt = gateNow;
    var best = [null, null];
    var absent = [false, false];
    var candidates = usageDialogCandidates();
    var bodyTried = false;
    for (var c = 0; c < candidates.length; c++) {
      var parsed = parseUsage(candidates[c][0], candidates[c][1]);
      if (parsed[0] !== null && parsed[1] !== null) {
        best = [parsed[0], parsed[1]];
        absent = [false, false];
        break;
      }
      if (best[0] === null && parsed[0] !== null) best[0] = parsed[0];
      if (best[1] === null && parsed[1] !== null) best[1] = parsed[1];
      if (parsed[2]) absent[0] = true;
      if (parsed[3]) absent[1] = true;
      if (c === candidates.length - 1 && !bodyTried &&
          (best[0] === null || best[1] === null)) {
        bodyTried = true;
        var bodyCandidate = usageBodyCandidate();
        if (bodyCandidate) candidates.push(bodyCandidate);
      }
    }
    if (candidates.length === 0) {
      var onlyBody = usageBodyCandidate();
      if (onlyBody) {
        var bodyParsed = parseUsage(onlyBody[0], onlyBody[1]);
        best = [bodyParsed[0], bodyParsed[1]];
        absent = [bodyParsed[2], bodyParsed[3]];
      }
    }
    if (best[0] === null && best[1] === null) {
      lastUsage = null;
      absentSince = [null, null];
      return false;
    }
    var now = Date.now();
    for (var i = 0; i < 2; i++) {
      if (best[i] !== null) {
        absent[i] = false;
        absentSince[i] = null;
      } else if (absent[i]) {
        if (absentSince[i] === null) absentSince[i] = now;
        if (now - absentSince[i] < 2000) absent[i] = false;
      } else {
        absentSince[i] = null;
      }
    }
    if (best[0] !== null) seenWeekly = best[0];
    else if (absent[0]) seenWeekly = 'none';
    if (best[1] !== null) seenAdditional = best[1];
    else if (absent[1]) seenAdditional = 'none';
    var token = 'usage-w' +
      (seenWeekly === null ? 'x' : seenWeekly === 'none' ? 'n' : seenWeekly) +
      '-a' +
      (seenAdditional === null ? 'x' : seenAdditional === 'none' ? 'n' : seenAdditional);
    if (token === lastUsage && now - lastUsageSentAt < 30000) return false;
    lastUsage = token;
    lastUsageSentAt = now;
    location.assign('${RADAR_SIGNAL_PREFIX}' + token);
    return true;
  }

  function scan() {
    if (document.readyState !== 'complete') return;
    var scanNow = Date.now();
    var minScanGap = document.hidden ? 15000 : 0;
    if (scanNow - lastScanAt < minScanGap) return;
    lastScanAt = scanNow;
    try { if (scanUsage()) return; } catch (e) {}
    var raw = null;
    try { raw = classify(); } catch (e) { return; }
    if (raw === 'waiting-approval') {
      pendingWorking = 0; pendingNone = 0; wasBusy = true;
      send('waiting-approval');
      return;
    }
    if (raw === 'working') {
      pendingNone = 0;
      pendingWorking += 1;
      if (pendingWorking >= 2) {
        wasBusy = true;
        send('working');
        var now = Date.now();
        if (now - lastHeartbeat >= 60000) {
          lastHeartbeat = now;
          var changed = lastMutation > mutationAtHeartbeat;
          mutationAtHeartbeat = lastMutation;
          location.assign('${RADAR_SIGNAL_PREFIX}' + (changed ? 'working' : 'working-quiet'));
        }
      }
      return;
    }
    pendingWorking = 0;
    if (wasBusy) {
      pendingNone += 1;
      if (pendingNone >= 2) {
        wasBusy = false;
        pendingNone = 0;
        send('done');
      }
      return;
    }
    if (lastSent === null) send('idle');
    else if (lastSent !== 'done' && lastSent !== 'idle') send('idle');
  }

  setInterval(scan, 2000);
})();`;
}
