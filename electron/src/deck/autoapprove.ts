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
export const SUMMARY_CAP = 4000;
export const LOG_SUMMARY_CAP = 600;
export const SIGNAL_QUERY_CAP = 65536;
export const APPROVED_CLICK_TTL_MS = 30_000;
export const PENDING_STALE_SECS = 30 * 60;

export const AUTO_APPROVE_MODES = ['trusted', 'smart', 'all'] as const;
export type AutoApproveMode = (typeof AUTO_APPROVE_MODES)[number];

export const CATEGORIES = [
  'open-site',
  'send-email',
  'send-message',
  'post',
  'download',
  'upload',
  'connector',
  'connector-read',
  'device'
] as const;

export type AutoApproveCategory = (typeof CATEGORIES)[number];
export type TrustKind = 'site' | 'category' | 'chat';
export type MatchedBy = 'site' | 'category' | 'chat' | 'smart' | 'all';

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
  'charge',
  'charged',
  'top up',
  'total due',
  'amount due',
  'transfer funds',
  'donate',
  'donation',
  'donating',
  'withdraw',
  'withdrawal',
  'deposit',
  'send money',
  'wire transfer',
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
  'kartu debit',
  'donasi',
  'sumbangan',
  'tarik tunai',
  'setor tunai',
  'kirim uang',
  'berlangganan',
  'berbayar'
];

export const DESTRUCTIVE_KEYWORDS: readonly string[] = [
  'delete',
  'deleting',
  'erase',
  'remove permanently',
  'remove all',
  'destroy',
  'format',
  'uninstall',
  'revoke',
  'wipe',
  'drop table',
  'truncate table',
  'mkfs',
  'terminate',
  'disconnect',
  'unlink',
  'purge',
  'clear all',
  'empty trash',
  'kick',
  'ban',
  'password',
  'credential',
  'secret key',
  'api key',
  'hapus permanen',
  'menghapus',
  'hapus semua',
  'hapus akun',
  'cabut akses',
  'putuskan koneksi',
  'kata sandi',
  'kredensial',
  'kunci rahasia',
  'keluarkan',
  'blokir',
  'memblokir'
];

// Write verbs veto the read-only 'smart' tier (download itself is allowed).
const SMART_WRITE_VERBS: readonly string[] = [
  'send', 'sending', 'post', 'posting', 'publish', 'upload', 'uploading', 'share', 'sharing',
  'create', 'creating', 'update', 'updating', 'edit', 'editing', 'reply', 'replying', 'comment',
  'commenting', 'invite', 'inviting', 'add', 'adding', 'move', 'moving', 'rename', 'renaming',
  'archive', 'archiving', 'mark', 'marking', 'star', 'follow', 'following', 'join', 'joining',
  'connect', 'connecting', 'grant', 'granting', 'authorize', 'authorizing', 'save', 'saving',
  'write', 'writing', 'compose', 'composing', 'book', 'booking', 'schedule', 'scheduling',
  'forward', 'forwarding', 'merge', 'merging', 'enable', 'enabling', 'change', 'changing',
  'cancel', 'canceling', 'cancelling', 'transfer', 'transferring', 'run', 'running', 'execute',
  'executing', 'submit', 'submitting', 'install', 'installing', 'modify', 'modifying',
  'reserve', 'reserving', 'disable', 'disabling', 'export', 'exporting', 'unsubscribe', 'unfollow',
  'kirim', 'mengirim', 'memposting', 'unggah', 'mengunggah', 'bagikan', 'buat', 'ubah',
  'balas', 'undang', 'tambah', 'pindah', 'simpan', 'tulis', 'hubungkan', 'ikuti', 'gabung',
  'jadwalkan', 'teruskan', 'aktifkan', 'batalkan', 'jalankan', 'eksekusi', 'matikan', 'ganti'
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
const VALID_MATCHED_BY = new Set<string>(['site', 'category', 'chat', 'smart', 'all']);
const VALID_MODES = new Set<string>(AUTO_APPROVE_MODES);

export interface AutoApproveConfig {
  enabled: boolean;
  mode: AutoApproveMode;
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
  rank?: number;
  cardKind?: 'pair' | 'connector' | 'browser-use' | 'review-banner';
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

export function normalizeAutoApproveMode(
  rawMode: unknown,
  legacySmart?: unknown
): AutoApproveMode {
  if (typeof rawMode === 'string' && VALID_MODES.has(rawMode)) {
    return rawMode as AutoApproveMode;
  }
  return legacySmart ? 'smart' : 'trusted';
}

export function defaultAutoApproveConfig(): AutoApproveConfig {
  return {
    enabled: false,
    mode: 'trusted',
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
  const mode: AutoApproveMode = forceOff
    ? 'trusted'
    : normalizeAutoApproveMode(raw.mode, raw.smart);
  return {
    enabled: forceOff ? false : Boolean(raw.enabled),
    mode,
    smart: mode === 'smart',
    warned: forceOff ? false : Boolean(raw.warned),
    trustedSites: sanitizeList(raw.trustedSites, sanitizeSite),
    trustedCategories: sanitizeList(raw.trustedCategories, (v) => sanitizeTrustValue('category', v)),
    trustedChats: sanitizeList(raw.trustedChats, sanitizeChat)
  };
}

const VALID_CARD_KINDS = new Set<string>(['pair', 'connector', 'browser-use', 'review-banner']);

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
  const out: CardReport = { fingerprint, site, summary };
  if (typeof raw?.rank === 'number' && Number.isInteger(raw.rank) && raw.rank >= 0 && raw.rank <= 10) {
    out.rank = raw.rank;
  }
  if (typeof raw?.cardKind === 'string' && VALID_CARD_KINDS.has(raw.cardKind)) {
    out.cardKind = raw.cardKind as CardReport['cardKind'];
  }
  return out;
}

const CONNECTOR_READ_VERBS: readonly string[] = [
  'read', 'list', 'search', 'find', 'view', 'check', 'get', 'fetch', 'show', 'look up', 'lookup',
  'baca', 'cari', 'cek', 'lihat', 'tampilkan', 'periksa'
];

export function categoryFor(text: string, namesSite: boolean): AutoApproveCategory | null {
  const lower = String(text ?? '').toLowerCase();
  for (const [category, keywords] of CATEGORY_RULES) {
    if (keywords.some((kw) => containsWord(lower, kw))) {
      if (category === 'connector') {
        const hasRead = CONNECTOR_READ_VERBS.some((kw) => containsWord(lower, kw));
        const hasWrite = SMART_WRITE_VERBS.some((kw) => containsWord(lower, kw));
        if (hasRead && !hasWrite) {
          return 'connector-read';
        }
      }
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
  // Hard safety invariant: checkout/payment and destructive cards are NEVER
  // auto-clicked in ANY mode, including 'all'.
  const checkout = isCheckoutText(card.summary);
  if (checkout || isDestructiveText(card.summary)) {
    return { kind: 'pending', checkout };
  }
  const cat = categoryFor(card.summary, card.site.length > 0);
  if (
    card.site.length > 0 &&
    config.trustedSites.includes(card.site) &&
    (cat === 'open-site' || cat === 'download' || cat === 'connector-read')
  ) {
    return { kind: 'click', matchedBy: 'site' };
  }
  if (cat && config.trustedCategories.includes(cat)) {
    return { kind: 'click', matchedBy: 'category' };
  }
  if (chatPath.length > 0 && config.trustedChats.includes(chatPath)) {
    return { kind: 'click', matchedBy: 'chat' };
  }
  const mode = normalizeAutoApproveMode(config.mode, config.smart);
  if (mode === 'smart') {
    const lower = card.summary.toLowerCase();
    const hasWriteVerb =
      SMART_WRITE_VERBS.some((v) => containsWord(lower, v)) ||
      (cat === 'download' && ['open', 'buka', 'membuka'].some((v) => containsWord(lower, v)));
    if (
      !hasWriteVerb &&
      (cat === 'open-site' || cat === 'download' || cat === 'connector-read')
    ) {
      return { kind: 'click', matchedBy: 'smart' };
    }
  }
  if (mode === 'all') {
    return { kind: 'click', matchedBy: 'all' };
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
    .slice(0, LOG_SUMMARY_CAP)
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
  if (!query || query.length > SIGNAL_QUERY_CAP) {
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
  var ALLOW_ONCE = /^(allow once|approve once|izinkan sekali|setujui sekali)\\b/;
  var ALLOW = /^(allow|approve|accept|izinkan|setujui|terima)\\b/;
  var ALLOW_ALWAYS = /^(always allow|always approve|allow always|approve always|allow for all chats|selalu izinkan|selalu setujui|izinkan selalu)\\b/;
  var ACTION_ALLOW = /^(send|post|publish|share|reply|comment|create|update|edit|add|invite|join|follow|connect|grant|authorize|read|search|check|view|list|fetch|find|open|download|delete|remove|pay|buy|checkout|confirm|proceed|yes|run|execute|upload|transfer|subscribe|order|book|schedule|use browser|use tool|kirim|posting|publikasikan|bagikan|balas|komentar|buat|ubah|tambah|undang|gabung|ikuti|hubungkan|baca|cari|cek|lihat|tampilkan|buka|unduh|periksa|hapus|bayar|beli|konfirmasi|lanjut|ya|jalankan|unggah|berlangganan|pesan)\\b/;
  var NAV_ACTION = /^(view|read|open|check|see|show|buka|lihat|baca|cek|periksa|tampilkan)\\b/;
  var DENY = /^(deny|reject|decline|cancel|not now|skip|dismiss|no|don't|do not|don't use|do not use|keep|tolak|batalkan|batal|lewati|nanti saja|tidak|jangan|pertahankan)\\b/;
  var CONTEXT = /(allow|approve|permission|use browser|browser use|access this website|visit this site|run tool|tool call|izinkan|setujui|persetujuan)/;
  var STRONG_CONTEXT = /(needs? (your )?approval|approval required|waiting for (your )?approval|permission|use browser|browser use|tool call|membutuhkan persetujuan|perlu persetujuan|menunggu persetujuan|meminta izin|izin untuk)/;
  var MARKER = '[data-testid="hatch-inline-approval-card"]';
  var REVIEW_BANNER_BTN = /^(review|review now)\\b/;
  var REVIEW_BANNER_CTX = /(needs\\s+review|requires\\s+review|task(?:s)?\\s+need(?:s)?\\s+review)/;
  var CHECKOUT = /(^|[^a-z0-9])(${checkoutAlt})([^a-z0-9]|$)/;
  var CURRENCY = /(^|[^a-z0-9])(rp|idr|usd|eur|sgd|\\$|\\u20ac|\\u00a3)\\s?[0-9]|[0-9]\\s?(ribu|juta|dollars?|dolar)([^a-z0-9]|$)/;

  var scanMemo = null;

  function visible(el) {
    if (scanMemo && scanMemo.visible.has(el)) return scanMemo.visible.get(el);
    var result = visibleNow(el);
    if (scanMemo) scanMemo.visible.set(el, result);
    return result;
  }

  function visibleNow(el) {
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
    if (scanMemo && scanMemo.label.has(el)) return scanMemo.label.get(el);
    var raw = el.innerText || el.textContent ||
      (el.getAttribute && (el.getAttribute('aria-label') ||
      el.getAttribute('title'))) || '';
    var result = raw.trim().toLowerCase().replace(/\\s+/g, ' ');
    if (scanMemo) scanMemo.label.set(el, result);
    return result;
  }

  function buttonsIn(node) {
    if (scanMemo && scanMemo.buttons.has(node)) return scanMemo.buttons.get(node);
    var result = node.querySelectorAll('button, [role="button"]');
    if (scanMemo) scanMemo.buttons.set(node, result);
    return result;
  }

  function textOf(node) {
    if (scanMemo && scanMemo.text.has(node)) return scanMemo.text.get(node);
    var result = normalize(node.innerText || node.textContent || '');
    if (scanMemo) scanMemo.text.set(node, result);
    return result;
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
    // Mask clock times only so repeated cards with different numbers stay distinct.
    var s = text.toLowerCase()
      .replace(/[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?/g, '#time')
      + '|' + location.pathname;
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

  var instanceSeq = Math.floor(Math.random() * 1000000);
  function instanceId(el) {
    try {
      if (!el.__rjMusmulAaInstance) {
        instanceSeq++;
        el.__rjMusmulAaInstance = instanceSeq;
      }
      return el.__rjMusmulAaInstance;
    } catch (e) { return 0; }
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

  function allowRank(text) {
    if (!text || text.length > 40) return -1;
    if (ALLOW_ONCE.test(text)) return 0;
    if (ALLOW_ALWAYS.test(text)) return 3;
    if (ALLOW.test(text)) return 1;
    if (/^(details?|more|learn more|detail|selengkapnya)\\b/.test(text)) return -1;
    if (/^(view|see|show|open|read|check|lihat|buka|baca|cek|periksa|tampilkan)\\s+(details?|more|detail|selengkapnya|all|semua)\\b/.test(text)) {
      return -1;
    }
    if (NAV_ACTION.test(text)) return 4;
    if (ACTION_ALLOW.test(text)) return 2;
    return -1;
  }

  function contextText(cardText, buttons) {
    var lower = cardText.toLowerCase();
    for (var i = 0; i < buttons.length; i++) {
      var lbl = label(buttons[i]);
      if (!lbl) continue;
      var at = lower.lastIndexOf(lbl);
      if (at >= 0) lower = lower.slice(0, at) + ' ' + lower.slice(at + lbl.length);
    }
    return lower;
  }

  function findCards() {
    var prevMemo = scanMemo;
    scanMemo = (typeof WeakMap === 'function') ? {
      visible: new WeakMap(), label: new WeakMap(),
      buttons: new WeakMap(), text: new WeakMap()
    } : null;
    try {
      return findCardsInner();
    } finally {
      scanMemo = prevMemo;
    }
  }

  function findCardsInner() {
    var allButtons = document.querySelectorAll('button, [role="button"]');
    var cards = [];
    // Long-transcript skip: scan the trailing 600 buttons plus up to 20 marked connector roots.
    var buttons = [];
    var seenBtn = (typeof Set === 'function') ? new Set() : null;
    function pushBtn(b) {
      if (!b) return;
      if (seenBtn) { if (seenBtn.has(b)) return; seenBtn.add(b); }
      else if (buttons.indexOf(b) >= 0) return;
      buttons.push(b);
    }
    try {
      var roots = allButtons.length > 600
        ? document.querySelectorAll(MARKER) : [];
      for (var r = 0; r < roots.length && r < 20; r++) {
        var rb = buttonsIn(roots[r]);
        for (var q = 0; q < rb.length; q++) pushBtn(rb[q]);
      }
    } catch (e) {}
    var startAt = Math.max(0, allButtons.length - 600);
    for (var c = startAt; c < allButtons.length; c++) {
      pushBtn(allButtons[c]);
    }
    var capped = seenBtn;
    var doneRoots = (typeof Set === 'function') ? new Set() : null;
    var doneRootList = [];
    function rootDone(root) {
      return doneRoots ? doneRoots.has(root) : doneRootList.indexOf(root) >= 0;
    }
    function markRootDone(root) {
      if (doneRoots) doneRoots.add(root);
      else doneRootList.push(root);
    }

    for (var i = 0; i < buttons.length; i++) {
      var allowBtn = buttons[i];
      if (!allowBtn || allowBtn.disabled) continue;
      if (allowBtn.getAttribute && allowBtn.getAttribute('aria-disabled') === 'true') continue;
      var markedRoot = allowBtn.closest ? allowBtn.closest(MARKER) : null;
      if (markedRoot && rootDone(markedRoot)) continue;
      if (!markedRoot && allowBtn.closest && allowBtn.closest('[role="log"]')) continue;
      var text = label(allowBtn);
      if (!text || text.length > 40) continue;

      // Review-banner approval card (e.g. "1 task needs review" + "Review" button).
      if (!markedRoot && REVIEW_BANNER_BTN.test(text)) {
        if (allowBtn.closest && allowBtn.closest('header, nav, footer, pre, code, [contenteditable], form')) {
          continue;
        }
        if (visible(allowBtn)) {
          var bParent = (allowBtn.parentElement && allowBtn.parentElement.parentElement) || allowBtn.parentElement;
          var bTxt = bParent ? textOf(bParent) : '';
          if (bTxt.length >= 10 && bTxt.length <= 400 && REVIEW_BANNER_CTX.test(bTxt.toLowerCase())) {
            cards.push({
              container: bParent,
              allowBtn: allowBtn,
              rank: 2,
              cardKind: 'review-banner',
              text: bTxt,
              fingerprint: fingerprint(bTxt + '|review-banner') + '-' + instanceId(bParent)
            });
            if (cards.length >= 10) break;
            continue;
          }
        }
      }

      var rank = allowRank(text);
      if (rank < 0) continue;
      if (!visible(allowBtn)) continue;

      if (markedRoot) {
        markRootDone(markedRoot);
        var rootButtons = buttonsIn(markedRoot);
        if (rootButtons.length > 32) continue;
        var bestBtn = null;
        var bestRank = 99;
        var denyBtns = [];
        for (var d = 0; d < rootButtons.length; d++) {
          var rootBtn = rootButtons[d];
          if (!rootBtn || rootBtn.disabled) continue;
          var rootLabel = label(rootBtn);
          if (!rootLabel || rootLabel.length > 40) continue;
          if (DENY.test(rootLabel) && visible(rootBtn)) {
            denyBtns.push(rootBtn);
          }
          var rootRank = allowRank(rootLabel);
          if (rootRank < 0 || rootRank >= bestRank) continue;
          if (capped && !capped.has(rootBtn)) continue;
          if (!visible(rootBtn)) continue;
          bestBtn = rootBtn;
          bestRank = rootRank;
        }
        var rootDenies = 0;
        for (var e = 0; e < denyBtns.length; e++) {
          if (denyBtns[e] !== bestBtn) rootDenies++;
        }
        if (!bestBtn || rootDenies < 1) continue;
        var rootDisabled = 0;
        for (var dd = 0; dd < rootButtons.length; dd++) {
          if (rootButtons[dd] && rootButtons[dd].disabled) rootDisabled++;
        }
        var rootText = textOf(markedRoot);
        if (rootText.length < 10 || rootText.length > ${SUMMARY_CAP}) continue;
        cards.push({
          container: markedRoot,
          allowBtn: bestBtn,
          rank: bestRank,
          cardKind: 'connector',
          text: rootText,
          fingerprint: fingerprint(rootText + '|' + rootButtons.length + '|' + rootDenies + '|' + rootDisabled) + '-' + instanceId(markedRoot)
        });
        if (cards.length >= 10) break;
        continue;
      }

      var node = allowBtn.parentElement;
      var container = null;
      var containerButtons = null;
      var denyCount = 0;
      for (var depth = 0; node && depth < 10; depth++) {
        if (node === document.body || node === document.documentElement) break;
        var inner = buttonsIn(node);
        if (inner.length > 16) break;
        var found = 0;
        for (var j = 0; j < inner.length; j++) {
          if (inner[j] === allowBtn) continue;
          var denyText = label(inner[j]);
          if (denyText && denyText.length <= 40 && DENY.test(denyText) && visible(inner[j])) found++;
        }
        if (found > 0) {
          container = node;
          containerButtons = inner;
          denyCount = found;
          break;
        }
        node = node.parentElement;
      }
      if (!container || denyCount !== 1) continue;
      var cardText = textOf(container);
      if (cardText.length < 10 || cardText.length > 1200) continue;
      var lower = contextText(cardText, containerButtons || []);
      var strong = STRONG_CONTEXT.test(lower);
      if (!strong && !CONTEXT.test(lower)) continue;
      if (rank >= 2 && rank !== 3 && !strong) continue;
      var cardKind = /(use browser|browser use)/.test(lower) ? 'browser-use' : 'pair';
      var existing = -1;
      for (var k = 0; k < cards.length; k++) {
        if (cards[k].container === container) { existing = k; break; }
      }
      var entry = {
        container: container,
        allowBtn: allowBtn,
        rank: rank,
        cardKind: cardKind,
        text: cardText,
        fingerprint: fingerprint(cardText + '|' + (containerButtons ? containerButtons.length : 0)) + '-' + instanceId(container)
      };
      if (existing >= 0) {
        if (rank < cards[existing].rank) cards[existing] = entry;
        continue;
      }
      cards.push(entry);
      if (cards.length >= 10) break;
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
  const protoCheck = allowLoopback
    ? "if (location.protocol !== 'https:' && host !== '127.0.0.1' && host !== 'localhost') return;"
    : "if (location.protocol !== 'https:') return;";
  const seed = enabledSeed ? 'true' : 'false';
  return `(function () {
  // Top frame + https only so subframes and Muse Spaces are never navigated or blanked.
  if (window.top !== window.self) return;
  var host = location.hostname.toLowerCase();
  if (!(host === 'muse.ai' || host.endsWith('.muse.ai')${loopbackCheck})) return;
  ${protoCheck}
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
  var lastScanAt = 0;
  var lastFullScanAt = 0;
  var domDirty = true;
  var scanning = false;
  var scanQueued = false;
  var scheduledTimer = null;
  var scheduledForce = false;

  try {
    new MutationObserver(function () { domDirty = true; })
      .observe(document.documentElement, {
        subtree: true, childList: true, characterData: true
      });
  } catch (e) {}

  function scan(force) {
    if (scanning) { scanQueued = true; return; }
    if (!enabled()) {
      present = {};
      lastSentAt = {};
      window.__rjMusmulAutoApproveClicked = {};
      return;
    }
    if (document.readyState !== 'complete') return;
    var now = Date.now();
    if (!force) {
      if (document.hidden && now - lastScanAt < 4000) return;
      if (!domDirty && now - lastFullScanAt < (document.hidden ? 15000 : 6000)) return;
    }
    scanning = true;
    try {
      var cards;
      try { cards = findCards(); } catch (e) { return; }
      lastScanAt = now;
      lastFullScanAt = now;
      domDirty = false;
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
          rank: card.rank,
          cardKind: card.cardKind || 'pair',
          summary: card.text.slice(0, ${SUMMARY_CAP})
        }]);
      }
      for (var fp in present) {
        if (!stillPresent[fp]) {
          queue.push(['gone', { fingerprint: fp }]);
          delete window.__rjMusmulAutoApproveClicked[fp];
          delete lastSentAt[fp];
        }
      }
      present = stillPresent;
      queue.forEach(function (item, index) {
        setTimeout(function () { send(item[0], item[1]); }, index * 350);
      });
    } finally {
      scanning = false;
      if (scanQueued) { scanQueued = false; scheduleScan(true); }
    }
  }

  function scheduleScan(force) {
    if (scheduledTimer !== null) {
      if (force) scheduledForce = true;
      return;
    }
    scheduledForce = !!force;
    var run = function () {
      scheduledTimer = null;
      var f = scheduledForce;
      scheduledForce = false;
      scan(f);
    };
    if (typeof requestIdleCallback === 'function') {
      scheduledTimer = requestIdleCallback(run, { timeout: force ? 300 : 800 });
    } else {
      scheduledTimer = setTimeout(run, force ? 0 : 50);
    }
  }

  window.__rjMusmulAutoApproveScan = function () { scheduleScan(true); };
  try {
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { domDirty = true; scheduleScan(true); }
    });
  } catch (e) {}
  setInterval(function () { scheduleScan(false); }, 1500);
  setTimeout(function () { scheduleScan(true); }, 800);
})();`;
}

export function buildAutoApproveUpdateScript(enabled: boolean, allowLoopback = false): string {
  const loopbackCheck = allowLoopback ? " || h === '127.0.0.1' || h === 'localhost'" : '';
  const value = enabled ? '1' : '0';
  const forget = enabled ? '' : 'window.__rjMusmulAutoApproveClicked = {}; ';
  return `try { var h = location.hostname.toLowerCase(); if (h === 'muse.ai' || h.endsWith('.muse.ai')${loopbackCheck}) { localStorage.setItem('__rjMusmulAutoApprove', '${value}'); ${forget}if (window.__rjMusmulAutoApproveScan) window.__rjMusmulAutoApproveScan(); } } catch (e) {}`;
}

export function buildAutoApproveClickScript(
  fingerprint: string,
  summary: string,
  allowLoopback = false
): string {
  const loopbackCheck = allowLoopback ? " || host === '127.0.0.1' || host === 'localhost'" : '';
  const protoCheck = allowLoopback
    ? "if (location.protocol !== 'https:' && host !== '127.0.0.1' && host !== 'localhost') return;"
    : "if (location.protocol !== 'https:') return;";
  const fpJson = JSON.stringify(fingerprint);
  const probeJson = JSON.stringify(Array.from(String(summary ?? '')).slice(0, 120).join(''));
  const destructiveAlt = DESTRUCTIVE_KEYWORDS.map(escapeRegexLiteral).join('|');
  return `(function () {
  if (window.top !== window.self) return;
  var host = location.hostname.toLowerCase();
  if (!(host === 'muse.ai' || host.endsWith('.muse.ai')${loopbackCheck})) return;
  ${protoCheck}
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
  mode?: string;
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
  constructor(private readonly db: SqliteDatabase) {
    this.ensureModeColumn();
  }

  private ensureModeColumn(): void {
    try {
      const cols = this.db.prepare('PRAGMA table_info(auto_approve_rules)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'mode')) {
        this.db.exec("ALTER TABLE auto_approve_rules ADD COLUMN mode TEXT NOT NULL DEFAULT 'trusted'");
        this.db.exec("UPDATE auto_approve_rules SET mode='smart' WHERE smart=1 AND mode='trusted'");
      }
    } catch {
      // Leave table untouched if running against a mock DB without PRAGMA support.
    }
  }

  getConfig(accountId: string): AutoApproveConfig {
    const row = this.db
      .prepare(
        'SELECT enabled, smart, warned, mode, trusted_sites_json, trusted_categories_json, trusted_chats_json FROM auto_approve_rules WHERE account_id=?'
      )
      .get(accountId) as RuleRow | undefined;
    if (!row) {
      return defaultAutoApproveConfig();
    }
    return sanitizeAutoApproveConfig({
      enabled: Boolean(row.enabled),
      mode: normalizeAutoApproveMode(row.mode, row.smart),
      smart: Boolean(row.smart),
      warned: Boolean(row.warned),
      trustedSites: parseStringArray(row.trusted_sites_json),
      trustedCategories: parseStringArray(row.trusted_categories_json),
      trustedChats: parseStringArray(row.trusted_chats_json)
    });
  }

  setEnabled(
    accountId: string,
    enabled: boolean,
    acknowledgedWarning: boolean,
    mode?: AutoApproveMode,
    nowSecs: number = Math.floor(Date.now() / 1000)
  ): AutoApproveConfig {
    const current = this.getConfig(accountId);
    const nextMode = mode !== undefined ? normalizeAutoApproveMode(mode, false) : current.mode;
    const nextWarned = current.warned || Boolean(acknowledgedWarning);
    if (enabled && !nextWarned) {
      throw new Error('Acknowledge the auto-approve warning before enabling it.');
    }
    return this.saveConfig(
      accountId,
      {
        ...current,
        enabled: Boolean(enabled),
        mode: nextMode,
        smart: nextMode === 'smart',
        warned: nextWarned
      },
      nowSecs
    );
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
          account_id, enabled, smart, warned, mode,
          trusted_sites_json, trusted_categories_json, trusted_chats_json, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET
          enabled=excluded.enabled,
          smart=excluded.smart,
          warned=excluded.warned,
          mode=excluded.mode,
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
        cleaned.mode,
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
