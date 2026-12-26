// Per-account opt-in auto-approve for muse.ai approval cards and Decision Inbox.
//
// [UNVERIFIED] U-02: Live muse.ai approval-card DOM selectors are heuristic and have
// not yet been verified against live Muse approval DOM. Auto-approve is strictly
// off by default, requires explicit first-enable warning acknowledgement, and never
// clicks checkout/payment or destructive cards even when trusted or in smart mode.
//
// Ported and adapted from bahan/muse-deck/src-tauri/src/autoapprove.rs and lib.rs.
// English-only, zero native emoji.

import type { SqliteDatabase } from '../storage/db';
import { radarHostAllowed } from './radar';

export const APPROVE_SIGNAL_PREFIX = '/__rj-musmul-approve/';
export const TRUST_CAP = 100;
export const LOG_CAP = 200;
export const PENDING_CAP = 20;
export const SUMMARY_CAP = 240;
export const APPROVED_CLICK_TTL_MS = 30_000;
export const PENDING_STALE_SECS = 30 * 60;

export const CATEGORIES = [
  'open-site',
  'send-email',
  'send-message',
  'post',
  'download',
  'upload',
  'connector',
  'device'
] as const;

export type AutoApproveCategory = (typeof CATEGORIES)[number];
export type TrustKind = 'site' | 'category' | 'chat';
export type MatchedBy = 'site' | 'category' | 'chat' | 'smart';

const CATEGORY_RULES: readonly (readonly [AutoApproveCategory, readonly string[]])[] = [
  ['send-email', ['email', 'e-mail', 'surel', 'gmail', 'outlook']],
  [
    'send-message',
    [
      'send a message',
      'send message',
      'kirim pesan',
      'mengirim pesan',
      'whatsapp',
      'telegram',
      'sms',
      'direct message',
      'pesan langsung'
    ]
  ],
  ['post', ['post', 'publish', 'posting', 'publikasikan', 'unggah postingan', 'memposting']],
  ['upload', ['upload', 'unggah', 'mengunggah', 'attach', 'lampirkan', 'lampiran']],
  ['connector', ['connector', 'konektor', 'integration', 'integrasi', 'mcp', 'plugin']],
  ['device', ['device', 'perangkat', 'phone', 'ponsel', 'telepon genggam']],
  ['download', ['download', 'unduh', 'mengunduh', 'save the file', 'simpan file', 'simpan berkas']],
  [
    'open-site',
    ['open', 'visit', 'browse', 'buka', 'membuka', 'kunjungi', 'website', 'situs', 'web page', 'halaman web']
  ]
];

export const CHECKOUT_KEYWORDS: readonly string[] = [
  // English
  'checkout',
  'buy',
  'buying',
  'purchase',
  'purchasing',
  'pay',
  'paying',
  'payment',
  'paid',
  'order',
  'ordering',
  'price',
  'pricing',
  'cart',
  'billing',
  'invoice',
  'refund',
  'subscribe',
  'subscription',
  'credit card',
  'debit card',
  'bank transfer',
  'total due',
  'amount due',
  // Indonesian
  'beli',
  'membeli',
  'pembelian',
  'bayar',
  'membayar',
  'pembayaran',
  'harga',
  'keranjang',
  'tagihan',
  'langganan',
  'pesan sekarang',
  'kasir',
  'transaksi',
  'transfer uang',
  'transfer dana',
  'kartu kredit',
  'kartu debit'
];

export const DESTRUCTIVE_KEYWORDS: readonly string[] = [
  'delete',
  'erase',
  'remove permanently',
  'destroy',
  'format',
  'uninstall',
  'revoke',
  'wipe',
  'drop table',
  'terminate',
  'password',
  'credential',
  'secret key',
  'api key',
  'hapus permanen',
  'menghapus',
  'hapus semua',
  'cabut akses',
  'kata sandi',
  'kredensial',
  'kunci rahasia'
];

const FILE_EXT_TLDS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'pdf',
  'txt',
  'md',
  'zip',
  'mp4',
  'mp3',
  'json',
  'html'
]);

const FINGERPRINT_RE = /^[A-Za-z0-9-]{1,32}$/;
const CONTROL_CHAR_GLOBAL_RE = /[\x00-\x1f\x7f-\x9f]/g;
const CHAT_FORBIDDEN_RE = /[\x00-\x1f\x7f-\x9f\s?#]/;
const CURRENCY_MARKERS = ['rp', 'idr', 'usd', 'eur', 'sgd', '$', '\u20ac', '\u00a3'] as const;
const CURRENCY_UNITS = ['ribu', 'juta', 'dollar', 'dollars', 'dolar'] as const;
const VALID_MATCHED_BY = new Set<string>(['site', 'category', 'chat', 'smart']);

export interface AutoApproveConfig {
  enabled: boolean;
  smart: boolean;
  warned: boolean;
  trustedSites: string[];
  trustedCategories: string[];
  trustedChats: string[];
}

export interface CardReport {
  fingerprint: string;
  site: string;
  summary: string;
}

export type AutoApproveDecision =
  | { kind: 'click'; matchedBy: MatchedBy }
  | { kind: 'pending'; checkout: boolean }
  | { kind: 'ignore' };

export interface PendingCard {
  accountId: string;
  fingerprint: string;
  site: string;
  category: AutoApproveCategory | null;
  chat: string;
  summary: string;
  checkout: boolean;
  firstSeen: number;
}

export interface AutoApproveLogEntry {
  ts: number;
  accountId: string;
  site: string;
  category: AutoApproveCategory | null;
  chat: string;
  summary: string;
  matchedBy: MatchedBy | '';
}

export type AutoApproveSignal =
  | { kind: 'card'; card: CardReport }
  | { kind: 'clicked'; fingerprint: string }
  | { kind: 'click-missed'; fingerprint: string }
  | { kind: 'gone'; fingerprint: string };

export function defaultAutoApproveConfig(): AutoApproveConfig {
  return {
    enabled: false,
    smart: false,
    warned: false,
    trustedSites: [],
    trustedCategories: [],
    trustedChats: []
  };
}

function isAsciiAlphaNum(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function containsWord(lower: string, needle: string): boolean {
  let from = 0;
  while (from <= lower.length) {
    const pos = lower.indexOf(needle, from);
    if (pos === -1) {
      return false;
    }
    const end = pos + needle.length;
    const beforeOk = pos === 0 || !isAsciiAlphaNum(lower.charCodeAt(pos - 1));
    const afterOk = end >= lower.length || !isAsciiAlphaNum(lower.charCodeAt(end));
    if (beforeOk && afterOk) {
      return true;
    }
    from = pos + 1;
  }
  return false;
}

export function sanitizeSite(raw: string): string | null {
  const host = String(raw ?? '').trim().replace(/\.+$/, '').toLowerCase();
  if (!host || host.length > 253 || !host.includes('.')) {
    return null;
  }
  if (host === 'muse.ai' || host.endsWith('.muse.ai')) {
    return null;
  }
  const labels = host.split('.');
  if (labels.length < 2) {
    return null;
  }
  for (const label of labels) {
    if (
      !label ||
      label.length > 63 ||
      label.startsWith('-') ||
      label.endsWith('-') ||
      !/^[a-z0-9-]+$/.test(label)
    ) {
      return null;
    }
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || !/^[a-z]+$/.test(tld) || FILE_EXT_TLDS.has(tld)) {
    return null;
  }
  return host;
}

export function sanitizeChat(raw: string): string | null {
  const chatPath = String(raw ?? '').trim();
  if (chatPath.length < 2 || chatPath.length > 200 || !chatPath.startsWith('/')) {
    return null;
  }
  if (CHAT_FORBIDDEN_RE.test(chatPath)) {
    return null;
  }
  return chatPath;
}

export function sanitizeTrustValue(kind: TrustKind, raw: string): string | null {
  if (kind === 'site') {
    return sanitizeSite(raw);
  }
  if (kind === 'category') {
    const value = String(raw ?? '').trim().toLowerCase();
    return (CATEGORIES as readonly string[]).includes(value) ? value : null;
  }
  if (kind === 'chat') {
    return sanitizeChat(raw);
  }
  return null;
}

function sanitizeList(raw: readonly string[] | undefined, clean: (v: string) => string | null): string[] {
  const out: string[] = [];
  for (const entry of raw ?? []) {
    const cleaned = clean(entry);
    if (cleaned && !out.includes(cleaned)) {
      out.push(cleaned);
    }
    if (out.length >= TRUST_CAP) {
      break;
    }
  }
  return out;
}

export function sanitizeAutoApproveConfig(
  raw?: Partial<AutoApproveConfig> | null,
  forceOff = false
): AutoApproveConfig {
  const base = defaultAutoApproveConfig();
  if (!raw || typeof raw !== 'object') {
    return base;
  }
  return {
    enabled: forceOff ? false : Boolean(raw.enabled),
    smart: forceOff ? false : Boolean(raw.smart),
    warned: forceOff ? false : Boolean(raw.warned),
    trustedSites: sanitizeList(raw.trustedSites, sanitizeSite),
    trustedCategories: sanitizeList(raw.trustedCategories, (v) => sanitizeTrustValue('category', v)),
    trustedChats: sanitizeList(raw.trustedChats, sanitizeChat)
  };
}

export function sanitizeCardReport(raw: Partial<CardReport>): CardReport | null {
  const fingerprint = String(raw?.fingerprint ?? '');
  if (!FINGERPRINT_RE.test(fingerprint)) {
    return null;
  }
  const normalized = String(raw?.summary ?? '')
    .replace(CONTROL_CHAR_GLOBAL_RE, ' ')
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0)
    .join(' ');
  const summary = Array.from(normalized).slice(0, SUMMARY_CAP).join('');
  if (!summary) {
    return null;
  }
  const cleanedSite = sanitizeSite(String(raw?.site ?? ''));
  const site = cleanedSite && summary.toLowerCase().includes(cleanedSite) ? cleanedSite : '';
  return { fingerprint, site, summary };
}

export function categoryFor(text: string, namesSite: boolean): AutoApproveCategory | null {
  const lower = String(text ?? '').toLowerCase();
  for (const [category, keywords] of CATEGORY_RULES) {
    if (keywords.some((kw) => containsWord(lower, kw))) {
      return category;
    }
  }
  return namesSite ? 'open-site' : null;
}

function hasCurrencyAmount(lower: string): boolean {
  for (const marker of CURRENCY_MARKERS) {
    let from = 0;
    while (from <= lower.length) {
      const pos = lower.indexOf(marker, from);
      if (pos === -1) {
        break;
      }
      const beforeOk = pos === 0 || !isAsciiAlphaNum(lower.charCodeAt(pos - 1));
      const rest = lower.slice(pos + marker.length).trimStart();
      if (beforeOk && rest.length > 0 && rest.charCodeAt(0) >= 48 && rest.charCodeAt(0) <= 57) {
        return true;
      }
      from = pos + marker.length;
    }
  }
  for (const unit of CURRENCY_UNITS) {
    let from = 0;
    while (from <= lower.length) {
      const pos = lower.indexOf(unit, from);
      if (pos === -1) {
        break;
      }
      const before = lower.slice(0, pos).trimEnd();
      const lastCode = before.length > 0 ? before.charCodeAt(before.length - 1) : 0;
      if (lastCode >= 48 && lastCode <= 57 && containsWord(lower, unit)) {
        return true;
      }
      from = pos + unit.length;
    }
  }
  return false;
}

export function isCheckoutText(text: string): boolean {
  const lower = String(text ?? '')
    .toLowerCase()
    .replace(/in order to/g, ' ')
    .replace(/pay attention/g, ' ');
  if (CHECKOUT_KEYWORDS.some((kw) => containsWord(lower, kw))) {
    return true;
  }
  return hasCurrencyAmount(lower);
}

export function isDestructiveText(text: string): boolean {
  const lower = String(text ?? '').toLowerCase();
  return DESTRUCTIVE_KEYWORDS.some((kw) => containsWord(lower, kw));
}

export function decideAutoApprove(
  config: AutoApproveConfig,
  gatesOpen: boolean,
  card: CardReport,
  chatPath: string
): AutoApproveDecision {
  if (!config.enabled || !gatesOpen) {
    return { kind: 'ignore' };
  }
  const checkout = isCheckoutText(card.summary);
  if (checkout || isDestructiveText(card.summary)) {
    return { kind: 'pending', checkout };
  }
  const cat = categoryFor(card.summary, card.site.length > 0);
  if (
    card.site.length > 0 &&
    config.trustedSites.includes(card.site) &&
    (cat === 'open-site' || cat === 'download')
  ) {
    return { kind: 'click', matchedBy: 'site' };
  }
  if (cat && config.trustedCategories.includes(cat)) {
    return { kind: 'click', matchedBy: 'category' };
  }
  if (chatPath.length > 0 && config.trustedChats.includes(chatPath)) {
    return { kind: 'click', matchedBy: 'chat' };
  }
  if (config.smart && (cat === 'open-site' || cat === 'download')) {
    return { kind: 'click', matchedBy: 'smart' };
  }
  return { kind: 'pending', checkout: false };
}

export function sanitizeLogEntry(raw: Partial<AutoApproveLogEntry>): AutoApproveLogEntry | null {
  const accountId = String(raw?.accountId ?? '');
  if (!accountId || accountId.length > 128) {
    return null;
  }
  const site = sanitizeSite(String(raw?.site ?? '')) ?? '';
  const category =
    typeof raw?.category === 'string' && (CATEGORIES as readonly string[]).includes(raw.category)
      ? (raw.category as AutoApproveCategory)
      : null;
  const chat = sanitizeChat(String(raw?.chat ?? '')) ?? '';
  const summary = Array.from(String(raw?.summary ?? '').replace(CONTROL_CHAR_GLOBAL_RE, ' '))
    .slice(0, SUMMARY_CAP)
    .join('');
  const matchedBy =
    typeof raw?.matchedBy === 'string' && VALID_MATCHED_BY.has(raw.matchedBy)
      ? (raw.matchedBy as MatchedBy)
      : '';
  const ts = typeof raw?.ts === 'number' && Number.isFinite(raw.ts) && raw.ts >= 0 ? Math.trunc(raw.ts) : 0;
  return { ts, accountId, site, category, chat, summary, matchedBy };
}

export function pushAutoApproveLog(log: AutoApproveLogEntry[], entry: AutoApproveLogEntry): void {
  log.push(entry);
  if (log.length > LOG_CAP) {
    log.splice(0, log.length - LOG_CAP);
  }
}

export function sanitizeAutoApproveLog(raw: readonly Partial<AutoApproveLogEntry>[]): AutoApproveLogEntry[] {
  const out: AutoApproveLogEntry[] = [];
  for (const item of raw) {
    const cleaned = sanitizeLogEntry(item);
    if (cleaned) {
      out.push(cleaned);
    }
  }
  if (out.length > LOG_CAP) {
    return out.slice(out.length - LOG_CAP);
  }
  return out;
}

export function isApproveSignal(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).pathname.startsWith(APPROVE_SIGNAL_PREFIX);
  } catch {
    return false;
  }
}

function percentDecodeStrict(raw: string): string | null {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x25) {
      const hex = raw.slice(i + 1, i + 3);
      if (hex.length !== 2 || !/^[0-9A-Fa-f]{2}$/.test(hex)) {
        return null;
      }
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else if (code < 0x80) {
      bytes.push(code);
    } else {
      const encoded = Buffer.from(raw[i], 'utf8');
      for (const b of encoded) {
        bytes.push(b);
      }
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

export function parseApproveSignal(rawUrl: string): AutoApproveSignal | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!url.pathname.startsWith(APPROVE_SIGNAL_PREFIX)) {
    return null;
  }
  const kind = url.pathname.slice(APPROVE_SIGNAL_PREFIX.length);
  if (kind !== 'card' && kind !== 'clicked' && kind !== 'click-missed' && kind !== 'gone') {
    return null;
  }
  const query = url.search.startsWith('?') ? url.search.slice(1) : '';
  if (!query || query.length > 4096) {
    return null;
  }
  const encoded = query
    .split('&')
    .find((pair) => pair.startsWith('d='))
    ?.slice(2);
  if (!encoded) {
    return null;
  }
  const decoded = percentDecodeStrict(encoded);
  if (decoded === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  if (kind === 'card') {
    const card = sanitizeCardReport(parsed as Partial<CardReport>);
    return card ? { kind: 'card', card } : null;
  }
  const fp = (parsed as { fingerprint?: unknown }).fingerprint;
  if (typeof fp !== 'string' || !FINGERPRINT_RE.test(fp)) {
    return null;
  }
  return { kind, fingerprint: fp };
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPageCore(): string {
  const checkoutAlt = CHECKOUT_KEYWORDS.map(escapeRegexLiteral).join('|');
  return `
  var ALLOW = /^(allow|approve|accept|always allow|allow once|izinkan|setujui|terima|selalu izinkan)\\b/;
  var DENY = /^(deny|reject|decline|tolak|batalkan)\\b/;
  var CONTEXT = /(allow|approve|permission|izinkan|setujui|persetujuan)/;
  var CHECKOUT = /(^|[^a-z0-9])(${checkoutAlt})([^a-z0-9]|$)/;
  var CURRENCY = /(^|[^a-z0-9])(rp|idr|usd|eur|sgd|\\$|\\u20ac|\\u00a3)\\s?[0-9]|[0-9]\\s?(ribu|juta|dollars?|dolar)([^a-z0-9]|$)/;

  function visible(el) {
    if (!el || el.disabled) return false;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return false;
    if (!el.getClientRects || !el.getClientRects().length) return false;
    var rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    var style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' &&
      Number(style.opacity) !== 0;
  }

  function label(el) {
    var raw = (el.getAttribute && (el.getAttribute('aria-label') ||
      el.getAttribute('title'))) || el.innerText || el.textContent || '';
    return raw.trim().toLowerCase().replace(/\\s+/g, ' ');
  }

  function normalize(text) {
    return (text || '').replace(/\\s+/g, ' ').trim();
  }

  function isCheckout(text) {
    var lower = (' ' + text.toLowerCase() + ' ')
      .replace(/in order to/g, ' ')
      .replace(/pay attention/g, ' ');
    return CHECKOUT.test(lower) || CURRENCY.test(lower);
  }

  function fingerprint(text) {
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    var s = text.toLowerCase() + '|' + location.pathname;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    }
    function hex(n) {
      var out = (n >>> 0).toString(16);
      while (out.length < 8) out = '0' + out;
      return out;
    }
    return hex(h1) + hex(h2);
  }

  function siteIn(text) {
    var lower = text.toLowerCase();
    var re = /([a-z0-9-]+(?:\\.[a-z0-9-]+)+)/g;
    var match;
    while ((match = re.exec(lower)) !== null) {
      var host = match[1].replace(/\\.+$/, '');
      var labels = host.split('.');
      var tld = labels[labels.length - 1];
      if (labels.length < 2 || tld.length < 2) continue;
      if (!/^[a-z]+$/.test(tld)) continue;
      if (host === 'muse.ai' || host.endsWith('.muse.ai')) continue;
      if (/^(png|jpg|jpeg|gif|webp|svg|pdf|txt|md|zip|mp4|mp3|json|html)$/.test(tld)) continue;
      var bad = false;
      for (var i = 0; i < labels.length; i++) {
        if (!labels[i] || labels[i].charAt(0) === '-' ||
            labels[i].charAt(labels[i].length - 1) === '-') bad = true;
      }
      if (!bad) return host;
    }
    return '';
  }

  function findCards() {
    var buttons = document.querySelectorAll('button, [role="button"]');
    var cards = [];
    var seenContainers = [];
    for (var i = 0; i < buttons.length && i < 600; i++) {
      var allowBtn = buttons[i];
      if (!visible(allowBtn)) continue;
      var text = label(allowBtn);
      if (!text || text.length > 40 || !ALLOW.test(text)) continue;
      if (allowBtn.closest && allowBtn.closest('[role="log"]')) continue;
      var node = allowBtn.parentElement;
      var container = null;
      var denyBtn = null;
      for (var depth = 0; node && depth < 10; depth++) {
        if (node === document.body || node === document.documentElement) break;
        var inner = node.querySelectorAll('button, [role="button"]');
        if (inner.length > 8) break;
        var found = null;
        for (var j = 0; j < inner.length; j++) {
          if (inner[j] === allowBtn || !visible(inner[j])) continue;
          var denyText = label(inner[j]);
          if (denyText && denyText.length <= 40 && DENY.test(denyText)) {
            found = inner[j];
            break;
          }
        }
        if (found) {
          container = node;
          denyBtn = found;
          break;
        }
        node = node.parentElement;
      }
      if (!container || !denyBtn) continue;
      if (seenContainers.indexOf(container) >= 0) continue;
      if (container.closest && container.closest('[role="log"]')) continue;
      var cardText = normalize(container.innerText || container.textContent || '');
      if (cardText.length < 10 || cardText.length > 4000) continue;
      if (!CONTEXT.test(cardText.toLowerCase())) continue;
      seenContainers.push(container);
      cards.push({
        container: container,
        allowBtn: allowBtn,
        text: cardText,
        fingerprint: fingerprint(cardText)
      });
      if (cards.length >= 5) break;
    }
    return cards;
  }
`;
}

/**
 * Init script injected on account webviews (never on sign-in popups).
 * [UNVERIFIED] U-02: Live muse.ai approval-card DOM selectors are heuristic pending live verification.
 */
export function buildAutoApproveInitScript(enabledSeed: boolean, allowLoopback = false): string {
  const loopbackCheck = allowLoopback ? " || host === '127.0.0.1' || host === 'localhost'" : '';
  const seed = enabledSeed ? 'true' : 'false';
  return `(function () {
  var host = location.hostname.toLowerCase();
  if (!(host === 'muse.ai' || host.endsWith('.muse.ai')${loopbackCheck})) return;
  var seed = ${seed};
  try {
    if (localStorage.getItem('__rjMusmulAutoApprove') === null) {
      localStorage.setItem('__rjMusmulAutoApprove', seed ? '1' : '0');
    }
  } catch (e) {}
  if (window.__rjMusmulAutoApproveInstalled) return;
  window.__rjMusmulAutoApproveInstalled = true;
  window.__rjMusmulAutoApproveClicked = window.__rjMusmulAutoApproveClicked || {};
${buildPageCore()}
  function enabled() {
    try {
      return localStorage.getItem('__rjMusmulAutoApprove') === '1';
    } catch (e) {
      return false;
    }
  }

  function send(kind, payload) {
    try {
      location.assign('${APPROVE_SIGNAL_PREFIX}' + kind + '?d=' +
        encodeURIComponent(JSON.stringify(payload)));
    } catch (e) {}
  }

  var lastSentAt = {};
  var present = {};

  function scan() {
    if (!enabled()) {
      present = {};
      return;
    }
    if (document.readyState !== 'complete') return;
    var cards;
    try { cards = findCards(); } catch (e) { return; }
    var now = Date.now();
    var stillPresent = {};
    var queue = [];
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      stillPresent[card.fingerprint] = true;
      if (window.__rjMusmulAutoApproveClicked[card.fingerprint]) continue;
      var last = lastSentAt[card.fingerprint] || 0;
      if (now - last < 20000) continue;
      lastSentAt[card.fingerprint] = now;
      queue.push(['card', {
        fingerprint: card.fingerprint,
        site: siteIn(card.text),
        summary: card.text.slice(0, ${SUMMARY_CAP})
      }]);
    }
    for (var fp in present) {
      if (!stillPresent[fp]) queue.push(['gone', { fingerprint: fp }]);
    }
    present = stillPresent;
    queue.forEach(function (item, index) {
      setTimeout(function () { send(item[0], item[1]); }, index * 350);
    });
  }

  window.__rjMusmulAutoApproveScan = scan;
  setInterval(scan, 1500);
  setTimeout(scan, 800);
})();`;
}

export function buildAutoApproveUpdateScript(enabled: boolean, allowLoopback = false): string {
  const loopbackCheck = allowLoopback ? " || h === '127.0.0.1' || h === 'localhost'" : '';
  const value = enabled ? '1' : '0';
  return `try { var h = location.hostname.toLowerCase(); if (h === 'muse.ai' || h.endsWith('.muse.ai')${loopbackCheck}) { localStorage.setItem('__rjMusmulAutoApprove', '${value}'); if (window.__rjMusmulAutoApproveScan) window.__rjMusmulAutoApproveScan(); } } catch (e) {}`;
}

export function buildAutoApproveClickScript(
  fingerprint: string,
  summary: string,
  allowLoopback = false
): string {
  const loopbackCheck = allowLoopback ? " || host === '127.0.0.1' || host === 'localhost'" : '';
  const fpJson = JSON.stringify(fingerprint);
  const probeJson = JSON.stringify(Array.from(String(summary ?? '')).slice(0, 120).join(''));
  const destructiveAlt = DESTRUCTIVE_KEYWORDS.map(escapeRegexLiteral).join('|');
  return `(function () {
  var host = location.hostname.toLowerCase();
  if (!(host === 'muse.ai' || host.endsWith('.muse.ai')${loopbackCheck})) return;
  window.__rjMusmulAutoApproveClicked = window.__rjMusmulAutoApproveClicked || {};
${buildPageCore()}
  function send(kind, payload) {
    try {
      location.assign('${APPROVE_SIGNAL_PREFIX}' + kind + '?d=' +
        encodeURIComponent(JSON.stringify(payload)));
    } catch (e) {}
  }
  var DESTRUCTIVE = /(^|[^a-z0-9])(${destructiveAlt})([^a-z0-9]|$)/;
  function isDestructive(text) { return DESTRUCTIVE.test(text.toLowerCase()); }
  var target = ${fpJson};
  var probe = ${probeJson};
  if (window.__rjMusmulAutoApproveClicked[target]) return;
  var cards;
  try { cards = findCards(); } catch (e) { return; }
  for (var i = 0; i < cards.length; i++) {
    var card = cards[i];
    if (card.fingerprint !== target) continue;
    if (probe && card.text.indexOf(probe) < 0) break;
    if (isCheckout(card.text)) break;
    if (isDestructive(card.text)) break;
    window.__rjMusmulAutoApproveClicked[target] = true;
    card.allowBtn.click();
    send('clicked', { fingerprint: target });
    return;
  }
  send('click-missed', { fingerprint: target });
})();`;
}

interface ApprovedClick {
  card: PendingCard;
  matchedBy: MatchedBy;
  expiresAtMs: number;
}

export type InboxSignalResult =
  | { action: 'noop' }
  | { action: 'click'; card: PendingCard; matchedBy: MatchedBy; script: string }
  | { action: 'pending-changed'; card?: PendingCard }
  | { action: 'logged'; entry: AutoApproveLogEntry }
  | { action: 'missed'; fingerprint: string };

export class DecisionInbox {
  private pending: PendingCard[] = [];
  private readonly approvedInFlight = new Map<string, ApprovedClick>();
  private readonly clickedSession = new Set<string>();
  private log: AutoApproveLogEntry[] = [];

  private keyFor(accountId: string, fingerprint: string): string {
    return `${accountId}\0${fingerprint}`;
  }

  handleSignal(opts: {
    accountId: string;
    signal: AutoApproveSignal;
    config: AutoApproveConfig;
    gatesOpen: boolean;
    currentUrl: string | null;
    allowLoopback?: boolean;
    nowSecs?: number;
    nowMs?: number;
  }): InboxSignalResult {
    const allowLoopback = Boolean(opts.allowLoopback);
    const nowMs = opts.nowMs ?? Date.now();
    const nowSecs = opts.nowSecs ?? Math.floor(nowMs / 1000);
    const { accountId, signal, config, gatesOpen } = opts;

    if (signal.kind === 'card') {
      if (!gatesOpen || !config.enabled) {
        return { action: 'noop' };
      }
      const key = this.keyFor(accountId, signal.card.fingerprint);
      if (this.clickedSession.has(key) || this.approvedInFlight.has(key)) {
        return { action: 'noop' };
      }

      let chat = '';
      if (opts.currentUrl && radarHostAllowed(opts.currentUrl, allowLoopback)) {
        try {
          chat = sanitizeChat(new URL(opts.currentUrl).pathname) ?? '';
        } catch {
          chat = '';
        }
      }

      const card: PendingCard = {
        accountId,
        fingerprint: signal.card.fingerprint,
        site: signal.card.site,
        category: categoryFor(signal.card.summary, signal.card.site.length > 0),
        chat,
        summary: signal.card.summary,
        checkout: isCheckoutText(signal.card.summary),
        firstSeen: nowSecs
      };

      const decision = decideAutoApprove(config, true, signal.card, chat);
      if (decision.kind === 'click') {
        this.approvedInFlight.set(key, {
          card,
          matchedBy: decision.matchedBy,
          expiresAtMs: nowMs + APPROVED_CLICK_TTL_MS
        });
        this.pending = this.pending.filter(
          (p) => !(p.accountId === accountId && p.fingerprint === card.fingerprint)
        );
        return {
          action: 'click',
          card,
          matchedBy: decision.matchedBy,
          script: buildAutoApproveClickScript(card.fingerprint, card.summary, allowLoopback)
        };
      }

      if (decision.kind === 'pending') {
        const cutoff = Math.max(0, nowSecs - PENDING_STALE_SECS);
        this.pending = this.pending.filter((p) => p.firstSeen >= cutoff);
        const existing = this.pending.find(
          (p) => p.accountId === accountId && p.fingerprint === card.fingerprint
        );
        if (existing) {
          existing.site = card.site;
          existing.category = card.category;
          existing.chat = card.chat;
          existing.summary = card.summary;
          existing.checkout = card.checkout;
        } else {
          const mineCount = this.pending.filter((p) => p.accountId === accountId).length;
          if (mineCount < PENDING_CAP) {
            this.pending.push(card);
          }
        }
        return { action: 'pending-changed', card };
      }

      return { action: 'noop' };
    }

    if (signal.kind === 'clicked') {
      const key = this.keyFor(accountId, signal.fingerprint);
      const approved = this.approvedInFlight.get(key);
      this.approvedInFlight.delete(key);
      if (!approved || nowMs >= approved.expiresAtMs) {
        return { action: 'noop' };
      }
      this.clickedSession.add(key);
      const entry: AutoApproveLogEntry = {
        ts: nowSecs,
        accountId,
        site: approved.card.site,
        category: approved.card.category,
        chat: approved.card.chat,
        summary: approved.card.summary,
        matchedBy: approved.matchedBy
      };
      pushAutoApproveLog(this.log, entry);
      return { action: 'logged', entry };
    }

    if (signal.kind === 'click-missed') {
      const key = this.keyFor(accountId, signal.fingerprint);
      this.approvedInFlight.delete(key);
      return { action: 'missed', fingerprint: signal.fingerprint };
    }

    const before = this.pending.length;
    this.pending = this.pending.filter(
      (p) => !(p.accountId === accountId && p.fingerprint === signal.fingerprint)
    );
    return this.pending.length !== before ? { action: 'pending-changed' } : { action: 'noop' };
  }

  reevaluatePending(
    accountId: string,
    config: AutoApproveConfig,
    gatesOpen: boolean,
    allowLoopback = false,
    nowMs: number = Date.now()
  ): Array<{ card: PendingCard; matchedBy: MatchedBy; script: string }> {
    if (!gatesOpen || !config.enabled) {
      return [];
    }
    const promoted: Array<{ card: PendingCard; matchedBy: MatchedBy }> = [];
    this.pending = this.pending.filter((card) => {
      if (card.accountId !== accountId) {
        return true;
      }
      const report: CardReport = {
        fingerprint: card.fingerprint,
        site: card.site,
        summary: card.summary
      };
      const decision = decideAutoApprove(config, true, report, card.chat);
      if (decision.kind === 'click') {
        promoted.push({ card, matchedBy: decision.matchedBy });
        return false;
      }
      return true;
    });

    const out: Array<{ card: PendingCard; matchedBy: MatchedBy; script: string }> = [];
    for (const { card, matchedBy } of promoted) {
      const key = this.keyFor(accountId, card.fingerprint);
      if (this.clickedSession.has(key) || this.approvedInFlight.has(key)) {
        continue;
      }
      this.approvedInFlight.set(key, {
        card,
        matchedBy,
        expiresAtMs: nowMs + APPROVED_CLICK_TTL_MS
      });
      out.push({
        card,
        matchedBy,
        script: buildAutoApproveClickScript(card.fingerprint, card.summary, allowLoopback)
      });
    }
    return out;
  }

  dismissPending(accountId: string, fingerprint: string): boolean {
    const before = this.pending.length;
    this.pending = this.pending.filter(
      (p) => !(p.accountId === accountId && p.fingerprint === fingerprint)
    );
    return this.pending.length !== before;
  }

  forgetAccount(accountId: string): void {
    const prefix = `${accountId}\0`;
    this.pending = this.pending.filter((p) => p.accountId !== accountId);
    for (const key of Array.from(this.approvedInFlight.keys())) {
      if (key.startsWith(prefix)) {
        this.approvedInFlight.delete(key);
      }
    }
    for (const key of Array.from(this.clickedSession.values())) {
      if (key.startsWith(prefix)) {
        this.clickedSession.delete(key);
      }
    }
  }

  listPending(accountId?: string): PendingCard[] {
    const filtered = accountId
      ? this.pending.filter((p) => p.accountId === accountId)
      : this.pending;
    return filtered.map((p) => ({ ...p }));
  }

  getLog(): AutoApproveLogEntry[] {
    return this.log.map((e) => ({ ...e }));
  }

  setLog(entries: readonly Partial<AutoApproveLogEntry>[]): void {
    this.log = sanitizeAutoApproveLog(entries);
  }

  clearLog(): void {
    this.log = [];
  }
}

interface RuleRow {
  enabled: number;
  smart: number;
  warned: number;
  trusted_sites_json: string;
  trusted_categories_json: string;
  trusted_chats_json: string;
}

interface LogRow {
  ts: number;
  account_id: string;
  site: string;
  category: string | null;
  chat: string;
  summary: string;
  matched_by: string;
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export class AutoApproveStore {
  constructor(private readonly db: SqliteDatabase) {}

  getConfig(accountId: string): AutoApproveConfig {
    const row = this.db
      .prepare(
        'SELECT enabled, smart, warned, trusted_sites_json, trusted_categories_json, trusted_chats_json FROM auto_approve_rules WHERE account_id=?'
      )
      .get(accountId) as RuleRow | undefined;
    if (!row) {
      return defaultAutoApproveConfig();
    }
    return sanitizeAutoApproveConfig({
      enabled: Boolean(row.enabled),
      smart: Boolean(row.smart),
      warned: Boolean(row.warned),
      trustedSites: parseStringArray(row.trusted_sites_json),
      trustedCategories: parseStringArray(row.trusted_categories_json),
      trustedChats: parseStringArray(row.trusted_chats_json)
    });
  }

  saveConfig(
    accountId: string,
    config: AutoApproveConfig,
    nowSecs: number = Math.floor(Date.now() / 1000)
  ): AutoApproveConfig {
    const cleaned = sanitizeAutoApproveConfig(config);
    if (cleaned.enabled && !cleaned.warned) {
      throw new Error('Acknowledge the auto-approve warning before enabling it.');
    }
    this.db
      .prepare(
        `INSERT INTO auto_approve_rules(
          account_id, enabled, smart, warned,
          trusted_sites_json, trusted_categories_json, trusted_chats_json, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET
          enabled=excluded.enabled,
          smart=excluded.smart,
          warned=excluded.warned,
          trusted_sites_json=excluded.trusted_sites_json,
          trusted_categories_json=excluded.trusted_categories_json,
          trusted_chats_json=excluded.trusted_chats_json,
          updated_at=excluded.updated_at`
      )
      .run(
        accountId,
        cleaned.enabled ? 1 : 0,
        cleaned.smart ? 1 : 0,
        cleaned.warned ? 1 : 0,
        JSON.stringify(cleaned.trustedSites),
        JSON.stringify(cleaned.trustedCategories),
        JSON.stringify(cleaned.trustedChats),
        Math.trunc(nowSecs)
      );
    return cleaned;
  }

  addTrust(
    accountId: string,
    kind: TrustKind,
    rawValue: string,
    nowSecs: number = Math.floor(Date.now() / 1000)
  ): AutoApproveConfig {
    const cleaned = sanitizeTrustValue(kind, rawValue);
    if (!cleaned) {
      throw new Error('That trust value is not valid.');
    }
    const cfg = this.getConfig(accountId);
    const list =
      kind === 'site'
        ? cfg.trustedSites
        : kind === 'category'
          ? cfg.trustedCategories
          : cfg.trustedChats;
    if (!list.includes(cleaned)) {
      if (list.length >= TRUST_CAP) {
        throw new Error('That trust list is full. Remove an entry first.');
      }
      list.push(cleaned);
    }
    return this.saveConfig(accountId, cfg, nowSecs);
  }

  removeTrust(
    accountId: string,
    kind: TrustKind,
    rawValue: string,
    nowSecs: number = Math.floor(Date.now() / 1000)
  ): AutoApproveConfig {
    const cleaned = sanitizeTrustValue(kind, rawValue) ?? String(rawValue ?? '').trim();
    const cfg = this.getConfig(accountId);
    if (kind === 'site') {
      cfg.trustedSites = cfg.trustedSites.filter((x) => x !== cleaned);
    } else if (kind === 'category') {
      cfg.trustedCategories = cfg.trustedCategories.filter((x) => x !== cleaned);
    } else {
      cfg.trustedChats = cfg.trustedChats.filter((x) => x !== cleaned);
    }
    return this.saveConfig(accountId, cfg, nowSecs);
  }

  listLogs(limit: number = LOG_CAP): AutoApproveLogEntry[] {
    const safeLimit = Math.min(LOG_CAP, Math.max(0, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        'SELECT ts, account_id, site, category, chat, summary, matched_by FROM auto_approve_logs ORDER BY id DESC LIMIT ?'
      )
      .all(safeLimit) as LogRow[];
    rows.reverse();
    return sanitizeAutoApproveLog(
      rows.map((row) => ({
        ts: Number(row.ts),
        accountId: row.account_id,
        site: row.site,
        category: row.category as AutoApproveCategory | null,
        chat: row.chat,
        summary: row.summary,
        matchedBy: row.matched_by as MatchedBy | ''
      }))
    );
  }

  appendLog(entry: AutoApproveLogEntry): void {
    const cleaned = sanitizeLogEntry(entry);
    if (!cleaned) {
      return;
    }
    this.db
      .prepare(
        'INSERT INTO auto_approve_logs(ts, account_id, site, category, chat, summary, matched_by) VALUES(?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        cleaned.ts,
        cleaned.accountId,
        cleaned.site,
        cleaned.category,
        cleaned.chat,
        cleaned.summary,
        cleaned.matchedBy
      );
    this.db
      .prepare(
        'DELETE FROM auto_approve_logs WHERE id NOT IN (SELECT id FROM auto_approve_logs ORDER BY id DESC LIMIT ?)'
      )
      .run(LOG_CAP);
  }

  clearLogs(): void {
    this.db.prepare('DELETE FROM auto_approve_logs').run();
  }
}
