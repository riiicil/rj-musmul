import { enhanceNumberStepper, syncStepper } from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import {
  destroyPaginationBar,
  mountPaginationBar,
  paginateItems
} from '../components/pagination.js';
import { showToast } from '../components/toast.js';
import { setModalOverlayDelta } from '../router.js';
import {
  formatIpcError,
  groupChatApi,
  openExternalUrl,
  studioApi
} from '../services/ipc_bridge.js';
import { redactSensitiveText, renderMarkdownInto } from '../services/markdown_lite.js';
import {
  commitSliceIfCurrent,
  getState,
  nextSliceSeq,
  setState
} from '../state.js';

const GROUPCHAT_TABS = Object.freeze([
  { id: 'groups', label: 'Group Chat' },
  { id: 'direct', label: 'Direct Chat' }
]);

const WORKFLOW_MODES = Object.freeze([
  { id: 'commander', label: 'Commander' },
  { id: 'parallel', label: 'Parallel' },
  { id: 'review', label: 'Review' },
  { id: 'a2a_relay', label: 'A2A Relay' }
]);

const MODE_LABELS = Object.freeze({
  commander: 'Commander',
  parallel: 'Parallel',
  review: 'Review Pipeline',
  a2a_relay: 'A2A Relay'
});

const KIND_LABELS = Object.freeze({
  muse: 'Muse',
  openai: 'OpenAI',
  cli: 'CLI'
});

const MESSAGE_STATUS_META = Object.freeze({
  pending: { label: 'Pending', cls: 'badge' },
  running: { label: 'Running', cls: 'badge badge--warn' },
  done: { label: 'Done', cls: 'badge badge--ok' },
  error: { label: 'Error', cls: 'badge badge--err' },
  cancelled: { label: 'Cancelled', cls: 'badge' },
  interrupted: { label: 'Interrupted', cls: 'badge badge--warn' }
});

const DIRECT_JOB_STATE_META = Object.freeze({
  queued: { label: 'Queued', cls: 'badge' },
  held: { label: 'Held', cls: 'badge' },
  waiting_account: { label: 'Waiting Account', cls: 'badge badge--warn' },
  retry_wait: { label: 'Retrying', cls: 'badge badge--warn' },
  cooldown: { label: 'Cooldown', cls: 'badge badge--warn' },
  preparing: { label: 'Preparing', cls: 'badge badge--warn' },
  submitting: { label: 'Sending', cls: 'badge badge--warn' },
  submitted: { label: 'Thinking', cls: 'badge badge--warn' },
  generating: { label: 'Responding', cls: 'badge badge--warn' },
  downloading: { label: 'Finishing', cls: 'badge badge--warn' },
  download_retry: { label: 'Retrying', cls: 'badge badge--warn' },
  reconciling: { label: 'Reconciling', cls: 'badge badge--warn' },
  completed: { label: 'Completed', cls: 'badge badge--ok' },
  failed: { label: 'Failed', cls: 'badge badge--err' },
  needs_review: { label: 'Needs Review', cls: 'badge badge--err' },
  cancelled: { label: 'Cancelled', cls: 'badge' }
});

const ACTIVE_DIRECT_STATES = new Set([
  'queued',
  'held',
  'waiting_account',
  'retry_wait',
  'cooldown',
  'preparing',
  'submitting',
  'submitted',
  'generating',
  'downloading',
  'download_retry',
  'reconciling'
]);

const MAX_SHARE_MESSAGES_ALL = 24;
const MAX_SHARE_CANVAS_HEIGHT = 10000;
const MAX_GROUP_NAME_CHARS = 80;
const MAX_GROUP_MEMBERS = 24;
const MAX_MEMBER_ALIAS_CHARS = 48;
const MAX_MEMBER_ROLE_CHARS = 240;
const MAX_MODEL_OVERRIDE_CHARS = 160;
const MAX_SHARED_CONTEXT_CHARS = 6000;
const SCROLL_NEAR_BOTTOM_PX = 64;

let activeRoot = null;
let quoteMessage = null;
let sendingGroup = false;
let exportingPng = false;
let sendingDirect = false;
let groupEditorInFlight = false;
let lastDirectConvFingerprint = '';
let lastGroupMessagesFingerprint = '';
let lastGroupListFingerprint = '';
let lastDirectAccountFingerprint = '';
let directChatJobs = null;
let directJobsQuerySeq = 0;
let lastDirectJobsRev = -1;
let lastDirectConvLoadedId = null;
let lastDirectConvLoadedRev = -1;
let lastRenderedGroupId = null;
let forceGroupScrollToBottom = false;
let lastRenderedDirectConvId = null;
let forceDirectScrollToBottom = false;
let lastAnnouncedGroupKey = '';
let lastAnnouncedDirectKey = '';
const DIRECT_CHAT_QUERY_PAGE_SIZE = 500;
const DIRECT_CHAT_MAX_QUERY_PAGES = 5;

function isNearBottom(el, thresholdPx = SCROLL_NEAR_BOTTOM_PX) {
  if (!el) return true;
  const sh = Number(el.scrollHeight || 0);
  const ch = Number(el.clientHeight || 0);
  const st = Number(el.scrollTop || 0);
  if (sh <= ch) return true;
  return sh - ch - st < thresholdPx;
}

function reconcileKeyedChildren(container, nodes) {
  let cursor = 0;
  for (const node of nodes) {
    const current = container.childNodes[cursor] || null;
    if (current !== node) {
      container.insertBefore(node, current);
    }
    cursor += 1;
  }
  while (container.childNodes.length > nodes.length) {
    container.removeChild(container.childNodes[container.childNodes.length - 1]);
  }
}

function validateMemberAliases(members) {
  const seen = new Map();
  for (let idx = 0; idx < members.length; idx += 1) {
    const alias = String(members[idx]?.alias || '').trim();
    if (!alias) {
      return { idx, message: `Member #${idx + 1} requires an alias.` };
    }
    if (alias.length > MAX_MEMBER_ALIAS_CHARS) {
      return {
        idx,
        message: `Member #${idx + 1} alias must be ${MAX_MEMBER_ALIAS_CHARS} characters or fewer.`
      };
    }
    const norm = alias.toLowerCase();
    if (norm === 'all') {
      return {
        idx,
        message: 'Alias "all" is reserved. Choose a different alias.'
      };
    }
    if (seen.has(norm)) {
      return {
        idx,
        message: `Duplicate alias "${alias}". Each member must have a unique alias.`
      };
    }
    seen.set(norm, idx);
  }
  return null;
}

const overlayHook = (open) => {
  void setModalOverlayDelta(open ? 1 : -1);
};

function formatTime(ms) {
  if (!ms || !Number.isFinite(Number(ms))) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(Number(ms)));
  } catch {
    return '';
  }
}

function formatDate(ms) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    }).format(new Date(ms || Date.now()));
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function modeLabel(mode) {
  return MODE_LABELS[mode] || 'Parallel';
}

function normalizeCandidates(raw) {
  return {
    muse: Array.isArray(raw?.muse) ? raw.muse : [],
    providers: Array.isArray(raw?.providers) ? raw.providers : [],
    clis: Array.isArray(raw?.clis) ? raw.clis : []
  };
}

function evaluateMemberReadiness(member, candidates) {
  const c = normalizeCandidates(candidates);
  if (member.kind === 'muse') {
    const found = c.muse.find((m) => m.accountId === member.accountId);
    if (!found) {
      return { ready: false, reason: 'Account not found' };
    }
    return { ready: Boolean(found.ready), reason: found.reason || null };
  }
  if (member.kind === 'openai') {
    const found = c.providers.find((p) => p.providerId === member.providerId);
    return found
      ? { ready: true, reason: null }
      : { ready: false, reason: 'Provider not found' };
  }
  if (member.kind === 'cli') {
    const found = c.clis.find((cli) => cli.id === member.cliId);
    if (!found) {
      return { ready: false, reason: 'CLI not allowed' };
    }
    return { ready: Boolean(found.available), reason: found.available ? null : 'CLI not found on PATH' };
  }
  return { ready: false, reason: 'Unknown member kind' };
}

function summarizeGroupReadiness(group, candidates) {
  const members = Array.isArray(group?.members) ? group.members : [];
  let ready = 0;
  for (const m of members) {
    if (evaluateMemberReadiness(m, candidates).ready) {
      ready += 1;
    }
  }
  return { ready, total: members.length };
}

function getDirectMuseAccounts(st) {
  const cands = normalizeCandidates(st.groupChatCandidates);
  if (cands.muse.length > 0) {
    return cands.muse.map((m) => ({
      id: m.accountId,
      name: m.name || m.accountId,
      ready: Boolean(m.ready),
      reason: m.reason || null
    }));
  }
  const deckAccounts = Array.isArray(st.deckSnapshot?.accounts) ? st.deckSnapshot.accounts : [];
  return deckAccounts.map((acc) => ({
    id: acc.id,
    name: acc.alias || acc.name || acc.id,
    ready: Boolean(acc.routeOpen && !acc.sleeping),
    reason: !acc.routeOpen ? 'Route blocked' : acc.sleeping ? 'Sleeping' : null
  }));
}

function isAsciiAlnum(ch) {
  return Boolean(ch && /^[a-z0-9]$/i.test(ch));
}

function startsWithIgnoreCase(haystack, needle) {
  if (!needle || haystack.length < needle.length) return null;
  if (haystack.slice(0, needle.length).toLowerCase() === needle.toLowerCase()) {
    return needle.length;
  }
  return null;
}

function extractExplicitMentions(text, members) {
  const src = String(text || '');
  const sorted = (Array.isArray(members) ? members : [])
    .map((m) => ({
      id: String(m?.id || '').trim(),
      alias: String(m?.alias || '').trim()
    }))
    .filter((m) => m.id && m.alias)
    .sort((a, b) => b.alias.length - a.alias.length);

  const out = [];
  let idx = 0;
  while (idx < src.length) {
    const ch = src[idx];
    if (ch !== '@' && ch !== '\uff20') {
      idx += 1;
      continue;
    }
    const prev = idx > 0 ? src[idx - 1] : undefined;
    if (isAsciiAlnum(prev)) {
      idx += 1;
      continue;
    }
    const after = src.slice(idx + 1);
    if (startsWithIgnoreCase(after, 'all') !== null && !isAsciiAlnum(after[3])) {
      return [];
    }
    let matched = false;
    for (const item of sorted) {
      const mLen = startsWithIgnoreCase(after, item.alias);
      if (mLen !== null) {
        const lastChar = item.alias[item.alias.length - 1];
        const nextChar = after[mLen];
        if (isAsciiAlnum(lastChar) && isAsciiAlnum(nextChar)) {
          continue;
        }
        if (!out.includes(item.id)) {
          out.push(item.id);
        }
        idx += 1 + mLen;
        matched = true;
        break;
      }
    }
    if (!matched) {
      idx += 1;
    }
  }
  return out;
}

// ------------------------------------------------------------------ 2x Retina Share Card PNG

function workflowModeLabel(mode) {
  const found = WORKFLOW_MODES.find((w) => w.id === mode);
  return found ? found.label : modeLabel(mode);
}

const STAGE_LABELS = Object.freeze({
  commander: 'Commander',
  parallel: 'Parallel',
  review: 'Review',
  handoff: 'Handoff',
  synthesis: 'Synthesis',
  draft: 'Draft',
  critique: 'Critique',
  a2a_relay: 'A2A Relay',
  relay: 'Relay',
  final: 'Final'
});

function formatBadgeTitleCase(value, fallback = '') {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  const key = raw.toLowerCase();
  if (STAGE_LABELS[key]) return STAGE_LABELS[key];
  if (MODE_LABELS[key]) return MODE_LABELS[key];
  return raw
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((part) => (part.toLowerCase() === 'a2a' ? 'A2A' : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()))
    .join(' ');
}

function ellipsizeLine(str) {
  const chars = Array.from(String(str || ''));
  return (chars.length > 1 ? chars.slice(0, -1).join('') : str) + '\u2026';
}

function wrapCanvasText(ctx, text, maxWidth, maxLines) {
  const out = [];
  const paragraphs = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  for (const para of paragraphs) {
    if (!para.trim()) {
      if (out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      continue;
    }
    let cur = '';
    for (const ch of para) {
      const candidate = cur + ch;
      if (ctx.measureText(candidate).width > maxWidth && cur.length > 0) {
        out.push(cur);
        cur = ch;
        if (out.length >= maxLines) {
          out[out.length - 1] = ellipsizeLine(out[out.length - 1]);
          return out;
        }
      } else {
        cur = candidate;
      }
    }
    if (cur) {
      out.push(cur);
    }
    if (out.length >= maxLines) {
      out[out.length - 1] = ellipsizeLine(out[out.length - 1]);
      return out;
    }
  }
  return out;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function computeShareCardFit(cardHeights, opts) {
  const { maxHeight, pad, headerH, footerH, gap, topNoticeH, bottomNoticeH } = opts;
  const baseH = pad + headerH + topNoticeH + footerH + pad;
  const fullContentH = cardHeights.reduce((acc, h) => acc + h + gap, 0);
  if (baseH + fullContentH <= maxHeight) {
    return {
      renderedCount: cardHeights.length,
      omittedOverflowCount: 0,
      totalHeight: baseH + fullContentH,
      hasBottomNotice: false
    };
  }
  const budgetForCards = Math.max(0, maxHeight - baseH - bottomNoticeH);
  let used = 0;
  let rendered = 0;
  for (const h of cardHeights) {
    if (used + h + gap > budgetForCards) break;
    used += h + gap;
    rendered += 1;
  }
  const omittedOverflowCount = Math.max(0, cardHeights.length - rendered);
  return {
    renderedCount: rendered,
    omittedOverflowCount,
    totalHeight: Math.min(maxHeight, baseH + used + bottomNoticeH),
    hasBottomNotice: omittedOverflowCount > 0
  };
}

/**
 * Prepare redacted English share card items from a GroupChatDetail record.
 * @param {object} group
 * @param {{ scope?: 'all'|'latest_round', redact?: boolean }} [opts]
 */
export function buildShareCardModel(group, opts = {}) {
  const scope = opts.scope === 'latest_round' ? 'latest_round' : 'all';
  const redact = opts.redact !== false;
  const clean = (s) => (redact ? redactSensitiveText(s) : String(s || ''));
  const allMsgs = (Array.isArray(group?.messages) ? group.messages : []).filter(
    (m) => String(m.content || '').trim() || String(m.errorMessage || '').trim()
  );

  let selected = allMsgs;
  let omittedEarlierCount = 0;
  if (scope === 'all') {
    selected = allMsgs.slice(-MAX_SHARE_MESSAGES_ALL);
    omittedEarlierCount = Math.max(0, allMsgs.length - selected.length);
  } else {
    let lastUserIdx = -1;
    for (let i = allMsgs.length - 1; i >= 0; i -= 1) {
      if (allMsgs[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    selected = lastUserIdx < 0 ? allMsgs.slice(-8) : allMsgs.slice(lastUserIdx);
  }

  const byId = new Map(allMsgs.map((m) => [m.id, m]));
  const items = selected.map((msg) => {
    const senderRaw = msg.role === 'user' ? 'You' : msg.senderAlias || 'Assistant';
    const quoted = msg.quoteMessageId ? byId.get(msg.quoteMessageId) : null;
    const quoteText = quoted
      ? clean(
          `Replying to ${quoted.role === 'user' ? 'You' : quoted.senderAlias || 'Assistant'}: ${String(quoted.content || '').replace(/\s+/g, ' ').slice(0, 120)}`
        )
      : '';
    const bodyText = clean(msg.content || msg.errorMessage || '');
    const stageBadge = [
      msg.stage ? formatBadgeTitleCase(msg.stage) : '',
      Number(msg.hop) > 0 ? `Hop ${Number(msg.hop)}` : ''
    ]
      .filter(Boolean)
      .join(' | ');
    return {
      msg,
      isUser: msg.role === 'user',
      senderLabel: clean(senderRaw),
      stageBadge,
      quoteText,
      bodyText
    };
  });

  return {
    title: clean(group?.name || 'Group Chat'),
    modeLabel: modeLabel(group?.mode),
    memberCount: Array.isArray(group?.members) ? group.members.length : 0,
    totalEligibleCount: allMsgs.length,
    omittedEarlierCount,
    items
  };
}

/**
 * Render a crisp 2x Retina English PNG share card with sensitive text redacted.
 * @param {object} group
 * @param {{ scope?: 'all'|'latest_round', redact?: boolean }} [opts]
 */
export function renderGroupShareCardPng(group, opts = {}) {
  const model = buildShareCardModel(group, opts);
  if (model.items.length === 0) {
    throw new Error('No messages available to export.');
  }

  const W = 760;
  const DPR = 2;
  const PAD = 32;
  const CARD_W = W - PAD * 2;
  const INNER_W = CARD_W - 44;

  const pal = {
    bg: '#07080a',
    cardBg: '#0d0d0d',
    userBg: '#0d1f1e',
    userBorder: '#14b8a6',
    border: '#242728',
    text: '#f4f4f6',
    body: '#cdcdcd',
    sub: '#9c9c9d',
    accent: '#2dd4bf',
    badgeBg: 'rgba(7, 145, 131, 0.16)',
    quoteBg: '#121212',
    warnBg: '#231c0d',
    warnBorder: '#8a6614',
    warnText: '#ffc533'
  };

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = W;
  measureCanvas.height = 100;
  const mctx = measureCanvas.getContext?.('2d');
  if (!mctx) {
    throw new Error('Canvas 2D context is unavailable in this environment.');
  }

  const bodyFont = "400 14px 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  const boldFont = "600 13.5px 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  const smallFont = "500 12px 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

  const layoutItems = model.items.map((it) => {
    mctx.font = smallFont;
    const quoteLines = it.quoteText ? wrapCanvasText(mctx, it.quoteText, INNER_W - 22, 2) : [];
    mctx.font = bodyFont;
    const bodyLines = wrapCanvasText(mctx, it.bodyText, INNER_W, 42);
    let cardH = 22 + 24;
    if (quoteLines.length > 0) cardH += quoteLines.length * 18 + 18;
    if (bodyLines.length > 0) cardH += bodyLines.length * 22 + 8;
    cardH += 18;
    return { ...it, quoteLines, bodyLines, cardH };
  });

  const HEADER_H = 94;
  const FOOTER_H = 52;
  const GAP = 14;
  const NOTICE_CARD_H = 40;
  const TOP_NOTICE_H = model.omittedEarlierCount > 0 ? NOTICE_CARD_H + GAP : 0;
  const BOTTOM_NOTICE_H = NOTICE_CARD_H + GAP;

  const fit = computeShareCardFit(
    layoutItems.map((it) => it.cardH),
    {
      maxHeight: MAX_SHARE_CANVAS_HEIGHT,
      pad: PAD,
      headerH: HEADER_H,
      footerH: FOOTER_H,
      gap: GAP,
      topNoticeH: TOP_NOTICE_H,
      bottomNoticeH: BOTTOM_NOTICE_H
    }
  );
  const totalH = fit.totalHeight;
  const effDpr = totalH > 5800 ? 1 : DPR;

  const canvas = document.createElement('canvas');
  canvas.width = W * effDpr;
  canvas.height = totalH * effDpr;
  const ctx = canvas.getContext?.('2d');
  if (!ctx) {
    throw new Error('Failed to initialize export canvas.');
  }
  ctx.scale(effDpr, effDpr);

  // Background
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, W, totalH);

  // Header card
  let y = PAD;
  drawRoundedRect(ctx, PAD, y, CARD_W, HEADER_H - 12, 12);
  ctx.fillStyle = pal.cardBg;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = pal.accent;
  drawRoundedRect(ctx, PAD + 22, y + 22, 10, 10, 3);
  ctx.fill();

  ctx.font = "600 19px 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  ctx.fillStyle = pal.text;
  ctx.fillText(model.title.slice(0, 42), PAD + 40, y + 32);

  const countLabel =
    model.omittedEarlierCount > 0 || fit.omittedOverflowCount > 0
      ? `Showing ${fit.renderedCount}/${model.totalEligibleCount} messages`
      : `${fit.renderedCount} messages`;
  const metaLine = `${model.modeLabel} | ${model.memberCount} members | ${countLabel} | ${formatDate(Date.now())}`;
  ctx.font = smallFont;
  ctx.fillStyle = pal.sub;
  ctx.fillText(metaLine, PAD + 22, y + 58);

  const badgeText = 'Musmul';
  ctx.font = "600 11.5px 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  const bw = ctx.measureText(badgeText).width + 20;
  drawRoundedRect(ctx, PAD + CARD_W - bw - 20, y + 20, bw, 24, 999);
  ctx.fillStyle = pal.badgeBg;
  ctx.fill();
  ctx.fillStyle = pal.accent;
  ctx.fillText(badgeText, PAD + CARD_W - bw - 10, y + 36);

  y += HEADER_H;

  const drawNoticeBanner = (text) => {
    drawRoundedRect(ctx, PAD, y, CARD_W, NOTICE_CARD_H, 10);
    ctx.fillStyle = pal.warnBg;
    ctx.fill();
    ctx.strokeStyle = pal.warnBorder;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.font = smallFont;
    ctx.fillStyle = pal.warnText;
    ctx.fillText(text, PAD + 16, y + 24);
    y += NOTICE_CARD_H + GAP;
  };

  if (model.omittedEarlierCount > 0) {
    drawNoticeBanner(
      `Omitted ${model.omittedEarlierCount} earlier message(s) (showing latest ${model.items.length} of ${model.totalEligibleCount}).`
    );
  }

  for (const it of layoutItems.slice(0, fit.renderedCount)) {
    drawRoundedRect(ctx, PAD, y, CARD_W, it.cardH, 12);
    ctx.fillStyle = it.isUser ? pal.userBg : pal.cardBg;
    ctx.fill();
    ctx.strokeStyle = it.isUser ? pal.userBorder : pal.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    let cy = y + 28;
    ctx.font = boldFont;
    ctx.fillStyle = it.isUser ? pal.accent : pal.text;
    ctx.fillText(it.senderLabel, PAD + 22, cy);

    if (it.stageBadge) {
      const nameW = ctx.measureText(it.senderLabel).width;
      ctx.font = "600 11px 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      const sw = ctx.measureText(it.stageBadge).width + 14;
      drawRoundedRect(ctx, PAD + 22 + nameW + 10, cy - 12, sw, 19, 999);
      ctx.fillStyle = pal.badgeBg;
      ctx.fill();
      ctx.fillStyle = pal.accent;
      ctx.fillText(it.stageBadge, PAD + 22 + nameW + 17, cy + 1);
    }

    cy += 18;

    if (it.quoteLines.length > 0) {
      const qh = it.quoteLines.length * 18 + 10;
      drawRoundedRect(ctx, PAD + 22, cy - 4, INNER_W, qh, 8);
      ctx.fillStyle = pal.quoteBg;
      ctx.fill();
      ctx.fillStyle = pal.accent;
      ctx.fillRect(PAD + 22, cy - 4, 3, qh);
      ctx.font = smallFont;
      ctx.fillStyle = pal.sub;
      let qy = cy + 12;
      for (const ql of it.quoteLines) {
        ctx.fillText(ql, PAD + 34, qy);
        qy += 18;
      }
      cy += qh + 10;
    }

    ctx.font = bodyFont;
    ctx.fillStyle = pal.body;
    for (const ln of it.bodyLines) {
      if (ln) {
        ctx.fillText(ln, PAD + 22, cy + 10);
      }
      cy += 22;
    }

    y += it.cardH + GAP;
  }

  if (fit.hasBottomNotice && fit.omittedOverflowCount > 0) {
    drawNoticeBanner(
      `Height cap reached (10,000px); ${fit.omittedOverflowCount} remaining message(s) omitted.`
    );
  }

  const footY = totalH - PAD - 10;
  ctx.font = smallFont;
  ctx.fillStyle = pal.sub;
  ctx.fillText('Generated by Musmul | Group Chat Studio (Sensitive data redacted)', PAD + 6, footY);

  const dataUrl = canvas.toDataURL('image/png');
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('Failed to encode PNG image.');
  }
  return {
    dataUrl,
    renderedCount: fit.renderedCount,
    omittedEarlierCount: model.omittedEarlierCount,
    omittedOverflowCount: fit.omittedOverflowCount,
    truncated: model.omittedEarlierCount > 0 || fit.omittedOverflowCount > 0
  };
}

// ------------------------------------------------------------------ State Refresh

export async function refreshGroupChatState({
  includeTemplates = false,
  includeCandidates = false,
  groupId = undefined
} = {}) {
  const st = getState();
  const tasks = [];

  const groupsSeq = nextSliceSeq('groupChatGroups');
  tasks.push(
    groupChatApi
      .list()
      .then((list) => {
        const items = Array.isArray(list) ? list : [];
        const curSelected = groupId !== undefined ? groupId : getState().groupChatSelectedId;
        const stillExists = curSelected && items.some((g) => g.id === curSelected);
        const nextSelected = stillExists ? curSelected : items[0]?.id || null;
        commitSliceIfCurrent('groupChatGroups', groupsSeq, items, {
          groupChatSelectedId: nextSelected
        });
        return nextSelected;
      })
      .catch(() => getState().groupChatSelectedId)
  );

  if (includeTemplates || !Array.isArray(st.groupChatTemplates) || st.groupChatTemplates.length === 0) {
    tasks.push(
      groupChatApi
        .templates()
        .then((templates) => {
          if (Array.isArray(templates)) {
            setState({ groupChatTemplates: templates });
          }
        })
        .catch(() => undefined)
    );
  }

  if (includeCandidates) {
    const candSeq = nextSliceSeq('groupChatCandidates');
    tasks.push(
      groupChatApi
        .listCandidates()
        .then((cands) => {
          commitSliceIfCurrent('groupChatCandidates', candSeq, normalizeCandidates(cands));
        })
        .catch(() => undefined)
    );
  }

  const [resolvedSelectedId] = await Promise.all(tasks);
  const targetGroupId = resolvedSelectedId || getState().groupChatSelectedId;
  if (targetGroupId) {
    const detailSeq = nextSliceSeq('groupChatDetail');
    try {
      const detail = await groupChatApi.get(targetGroupId);
      commitSliceIfCurrent('groupChatDetail', detailSeq, detail || null);
    } catch {
      // Keep prior detail on transient error
    }
  } else {
    const detailSeq = nextSliceSeq('groupChatDetail');
    commitSliceIfCurrent('groupChatDetail', detailSeq, null);
  }
}

function hasServerDirectJobQuery() {
  return typeof globalThis.rjMusmul?.studio?.queryJobs === 'function';
}

function isDirectChatJob(job) {
  if (!job || job.kind !== 'chat') return false;
  if (typeof job.origin === 'string' && job.origin) {
    return job.origin === 'direct_chat';
  }
  const reqId = String(job.clientRequestId || '');
  if (reqId.startsWith('gc_') || reqId.startsWith('staff-turn:')) {
    return false;
  }
  if (String(job.prompt || '').startsWith('Your role in this group chat:')) {
    return false;
  }
  return true;
}

async function refreshDirectJobs() {
  if (!hasServerDirectJobQuery()) {
    return null;
  }
  const seq = ++directJobsQuerySeq;
  const targetRev = Number(getState().studioSnapshot?.rev ?? -1);
  try {
    const collected = [];
    let offset = 0;
    for (let page = 0; page < DIRECT_CHAT_MAX_QUERY_PAGES; page += 1) {
      const res = await studioApi.queryJobs({
        kind: 'chat',
        origin: 'direct_chat',
        limit: DIRECT_CHAT_QUERY_PAGE_SIZE,
        offset
      });
      if (seq !== directJobsQuerySeq) return directChatJobs;
      const items = Array.isArray(res?.items) ? res.items : [];
      collected.push(...items.filter(isDirectChatJob));
      const total = Number(res?.total ?? collected.length);
      if (items.length < DIRECT_CHAT_QUERY_PAGE_SIZE || offset + items.length >= total) {
        break;
      }
      offset += items.length;
    }
    if (seq !== directJobsQuerySeq) return directChatJobs;
    directChatJobs = collected;
    lastDirectJobsRev = targetRev;
    return collected;
  } catch {
    return directChatJobs;
  }
}

async function refreshDirectConversation(conversationId) {
  if (!conversationId) {
    lastDirectConvLoadedId = null;
    lastDirectConvLoadedRev = -1;
    const seq = nextSliceSeq('directChatConversation');
    commitSliceIfCurrent('directChatConversation', seq, null);
    return null;
  }
  const targetRev = Number(getState().studioSnapshot?.rev ?? -1);
  const seq = nextSliceSeq('directChatConversation');
  try {
    const view = await studioApi.conversationView(conversationId);
    lastDirectConvLoadedId = conversationId;
    lastDirectConvLoadedRev = targetRev;
    commitSliceIfCurrent('directChatConversation', seq, view || null);
    return view || null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ Create / Edit Group Modal

function candidateOptionKey(kind, targetId) {
  return `${kind}:${targetId}`;
}

function buildCandidateOptions(candidates) {
  const c = normalizeCandidates(candidates);
  const options = [];
  for (const m of c.muse) {
    const status = m.ready ? 'Ready' : m.reason || 'Unavailable';
    options.push({
      key: candidateOptionKey('muse', m.accountId),
      kind: 'muse',
      accountId: m.accountId,
      defaultAlias: m.name || m.accountId,
      label: `[Muse] ${m.name || m.accountId} (${status})`,
      ready: Boolean(m.ready),
      reason: m.reason || null
    });
  }
  for (const p of c.providers) {
    options.push({
      key: candidateOptionKey('openai', p.providerId),
      kind: 'openai',
      providerId: p.providerId,
      modelOverride: '',
      defaultAlias: p.name || p.providerId,
      label: `[OpenAI] ${p.name || p.providerId}${p.model ? ` (${p.model})` : ''}`,
      ready: true,
      reason: null
    });
  }
  for (const cli of c.clis) {
    const status = cli.available ? 'Available' : 'Not found';
    options.push({
      key: candidateOptionKey('cli', cli.id),
      kind: 'cli',
      cliId: cli.id,
      defaultAlias: cli.label || cli.id,
      label: `[CLI] ${cli.label || cli.id} (${status})`,
      ready: Boolean(cli.available),
      reason: cli.available ? null : 'Not found on PATH'
    });
  }
  return options;
}

export async function openGroupEditorModal(existingGroup = null, { _lockHeld = false } = {}) {
  if (!_lockHeld && groupEditorInFlight) {
    return;
  }
  groupEditorInFlight = true;
  const isEdit = Boolean(existingGroup?.id);
  let templates = getState().groupChatTemplates || [];
  let candidates = getState().groupChatCandidates || { muse: [], providers: [], clis: [] };

  try {
    const [tplRes, candRes] = await Promise.all([
      templates.length > 0 ? Promise.resolve(templates) : groupChatApi.templates().catch(() => []),
      groupChatApi.listCandidates().catch(() => candidates)
    ]);
    if (Array.isArray(tplRes) && tplRes.length > 0) {
      templates = tplRes;
      setState({ groupChatTemplates: templates });
    }
    candidates = normalizeCandidates(candRes);
    const candSeq = nextSliceSeq('groupChatCandidates');
    commitSliceIfCurrent('groupChatCandidates', candSeq, candidates);
  } catch {
    // Use cached data
  }

  let selectedTemplateId = existingGroup?.templateId || null;
  let currentMode = existingGroup?.mode || 'commander';
  let maxRelayHops = Number(existingGroup?.maxRelayHops || 3);
  let showTemplatesInEdit = !isEdit;
  const candidateOptions = buildCandidateOptions(candidates);

  const existingGroupsList = Array.isArray(getState().groupChatGroups)
    ? getState().groupChatGroups
    : [];
  const hasDuplicateName = (rawName) => {
    const norm = String(rawName || '').trim().toLowerCase();
    if (!norm) return false;
    return existingGroupsList.some(
      (g) => g.id !== existingGroup?.id && String(g.name || '').trim().toLowerCase() === norm
    );
  };

  /** @type {Array<{ id?: string, kind: string, alias: string, role: string, accountId?: string, providerId?: string, modelOverride?: string, cliId?: string }>} */
  let members = isEdit && Array.isArray(existingGroup.members)
    ? existingGroup.members.map((m) => ({
        id: m.id,
        kind: m.kind,
        alias: m.alias || '',
        role: m.role || '',
        accountId: m.accountId || undefined,
        providerId: m.providerId || undefined,
        modelOverride: String(m.modelOverride || '').slice(0, MAX_MODEL_OVERRIDE_CHARS),
        cliId: m.cliId || undefined
      }))
    : [];

  let setModalError = () => {};
  let clearModalErrors = () => {};

  try {
    openFormModal({
      title: isEdit ? `Edit Group: ${existingGroup.name}` : 'New Group Chat',
      size: 'lg',
      submitLabel: isEdit ? 'Save Changes' : 'Create Group',
      submittingLabel: isEdit ? 'Saving\u2026' : 'Creating\u2026',
      onOpenChange: overlayHook,
      renderContent: (body, _close, ctx) => {
        ctx.onClose(() => {
          groupEditorInFlight = false;
        });
        body.innerHTML = `
        <div class="gc-modal-stack">
          <div class="field-error" id="gcModalServerError" role="alert" hidden></div>

          <div class="gc-modal-section" id="gcModalTemplatesSection">
            <div class="gc-modal-members-head">
              <div class="field-label">Scenario Templates</div>
              ${isEdit ? '<button type="button" class="btn btn--sm btn--ghost" id="gcModalToggleTemplatesBtn">Apply Template</button>' : ''}
            </div>
            <div class="gc-template-grid" id="gcTemplateGrid"${showTemplatesInEdit ? '' : ' hidden'}></div>
          </div>

          <div class="gc-modal-top-row">
            <div class="field-group gc-modal-name-field">
              <label class="field-label" for="gcModalName">Group Name</label>
              <input class="field-input" id="gcModalName" type="text" maxlength="${MAX_GROUP_NAME_CHARS}" autocomplete="off" aria-describedby="gcModalNameError gcModalNameDupWarn" placeholder="e.g. Code Review Squad" />
            </div>
            <div class="field-group gc-modal-mode-field">
              <span class="field-label" id="gcModalModeLabel">Workflow Mode</span>
              <div class="rj-segment-group" id="gcModalModeGroup" role="radiogroup" aria-labelledby="gcModalModeLabel"></div>
            </div>
            <div class="field-group gc-modal-hops-field" id="gcModalHopsGroup" hidden>
              <label class="field-label" for="gcModalMaxHops">Max Hops</label>
              <input class="field-input tabular-nums" id="gcModalMaxHops" type="number" data-stepper="true" min="1" max="6" step="1" value="${maxRelayHops}" />
            </div>
          </div>
          <div class="gc-modal-name-status">
            <div class="field-error" id="gcModalNameError" role="alert" hidden></div>
            <div class="gc-modal-name-dup" id="gcModalNameDupWarn" role="status" hidden></div>
          </div>

          <div class="field-group">
            <label class="field-label" for="gcModalSharedContext">Shared Context (optional)</label>
            <textarea class="field-textarea gc-textarea-fixed" id="gcModalSharedContext" rows="2" maxlength="${MAX_SHARED_CONTEXT_CHARS}" placeholder="Shared rules, constraints, or output format for all members"></textarea>
          </div>

          <div class="gc-modal-section">
            <div class="gc-modal-members-head">
              <label class="field-label" for="gcModalCandidateSelect">Ordered Members</label>
              <span class="gc-hint-text">Index #1 acts as Commander in Commander, Review, and A2A Relay modes.</span>
            </div>
            <div class="gc-member-add-row">
              <div class="gc-member-select-wrap">
                <select class="field-select rj-select" id="gcModalCandidateSelect" data-searchable="true" aria-label="Choose candidate member"></select>
              </div>
              <button type="button" class="btn btn--sm" id="gcModalAddMemberBtn">${ICONS.plus} Add Member</button>
              <button type="button" class="btn btn--sm" id="gcModalAddAllReadyBtn">Add All Ready</button>
              <button type="button" class="btn btn--sm" id="gcModalClearMembersBtn">Clear</button>
            </div>
            <div class="gc-member-cap-hint" id="gcModalMemberCapHint" role="status" hidden></div>
            <div class="field-error" id="gcModalMembersError" role="alert" hidden></div>
            <div class="gc-modal-member-list" id="gcModalMembersList"></div>
          </div>
        </div>
      `;

        const serverErrorEl = body.querySelector('#gcModalServerError');
        const nameInput = body.querySelector('#gcModalName');
        const nameErrorEl = body.querySelector('#gcModalNameError');
        const nameDupWarnEl = body.querySelector('#gcModalNameDupWarn');
        const sharedInput = body.querySelector('#gcModalSharedContext');
        const modeGroup = body.querySelector('#gcModalModeGroup');
        const hopsGroup = body.querySelector('#gcModalHopsGroup');
        const hopsInput = body.querySelector('#gcModalMaxHops');
        const tplSection = body.querySelector('#gcModalTemplatesSection');
        const toggleTplBtn = body.querySelector('#gcModalToggleTemplatesBtn');
        const tplGrid = body.querySelector('#gcTemplateGrid');
        const candSelect = body.querySelector('#gcModalCandidateSelect');
        const addMemberBtn = body.querySelector('#gcModalAddMemberBtn');
        const addAllReadyBtn = body.querySelector('#gcModalAddAllReadyBtn');
        const clearMembersBtn = body.querySelector('#gcModalClearMembersBtn');
        const memberCapHintEl = body.querySelector('#gcModalMemberCapHint');
        const membersErrorEl = body.querySelector('#gcModalMembersError');
        const membersListEl = body.querySelector('#gcModalMembersList');

        const memberTargetKey = (mem) => {
          if (mem.kind === 'muse') return candidateOptionKey('muse', mem.accountId || '');
          if (mem.kind === 'openai') return candidateOptionKey('openai', mem.providerId || '');
          if (mem.kind === 'cli') return candidateOptionKey('cli', mem.cliId || '');
          return '';
        };

        const syncSubmitState = () => {
          const submitBtn = ctx.submitBtn;
          if (!submitBtn) return;
          const missingName = !String(nameInput?.value || '').trim();
          const missingMembers = members.length === 0;
          const disabled = missingName || missingMembers;
          submitBtn.disabled = disabled;
          if (disabled) {
            submitBtn.setAttribute('data-tooltip-disabled', 'true');
            if (missingName && missingMembers) {
              submitBtn.title = 'Add at least one member and enter a group name';
            } else if (missingName) {
              submitBtn.title = 'Enter a group name';
            } else {
              submitBtn.title = 'Add at least one member';
            }
          } else {
            submitBtn.removeAttribute('data-tooltip-disabled');
            submitBtn.title = '';
          }
        };

        const clearMembersError = () => {
          if (membersErrorEl) {
            membersErrorEl.textContent = '';
            membersErrorEl.hidden = true;
            membersErrorEl.setAttribute('hidden', '');
          }
          for (const inp of membersListEl?.querySelectorAll('[aria-invalid]') || []) {
            inp.removeAttribute('aria-invalid');
          }
        };

        const syncMemberLimitUi = () => {
          const atCap = members.length >= MAX_GROUP_MEMBERS;
          addMemberBtn.disabled = candidateOptions.length === 0 || atCap;
          if (addAllReadyBtn) {
            const existingKeys = new Set(members.map(memberTargetKey));
            const remainingReady = candidateOptions.filter(
              (opt) => opt.ready && !existingKeys.has(opt.key)
            ).length;
            addAllReadyBtn.disabled = atCap || remainingReady === 0;
          }
          if (clearMembersBtn) {
            clearMembersBtn.disabled = members.length === 0;
          }
          if (memberCapHintEl) {
            memberCapHintEl.hidden = !atCap;
            if (atCap) {
              memberCapHintEl.removeAttribute('hidden');
              memberCapHintEl.textContent = `Maximum of ${MAX_GROUP_MEMBERS} members reached.`;
            } else {
              memberCapHintEl.setAttribute('hidden', '');
              memberCapHintEl.textContent = '';
            }
          }
          syncSubmitState();
        };

        clearModalErrors = () => {
          for (const el of [serverErrorEl, nameErrorEl, membersErrorEl]) {
            if (!el) continue;
            el.textContent = '';
            el.hidden = true;
            el.setAttribute('hidden', '');
          }
          for (const el of body.querySelectorAll('[aria-invalid]') || []) {
            el.removeAttribute('aria-invalid');
          }
        };

        setModalError = (target, message, focusTarget = null) => {
          clearModalErrors();
          const el =
            target === 'name'
              ? nameErrorEl
              : target === 'members'
                ? membersErrorEl
                : serverErrorEl;
          if (el) {
            el.textContent = String(message || '');
            el.hidden = false;
            el.removeAttribute('hidden');
            try {
              el.scrollIntoView?.({ block: 'nearest' });
            } catch {
              // Ignore scroll errors in mock DOM
            }
          }
          if (focusTarget) {
            const tag = String(focusTarget.tagName || '').toUpperCase();
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
              focusTarget.setAttribute?.('aria-invalid', 'true');
            }
            try {
              focusTarget.focus?.({ preventScroll: false });
            } catch {
              focusTarget.focus?.();
            }
          }
        };

        const validateLiveAliases = () => {
          const err = validateMemberAliases(members);
          if (!err) {
            clearMembersError();
            return;
          }
          if (membersErrorEl) {
            membersErrorEl.textContent = err.message;
            membersErrorEl.hidden = false;
            membersErrorEl.removeAttribute('hidden');
          }
          for (const inp of membersListEl?.querySelectorAll('[data-member-field="alias"]') || []) {
            inp.removeAttribute('aria-invalid');
          }
          const badInput = membersListEl?.querySelector(
            `[data-member-idx="${err.idx}"] [data-member-field="alias"]`
          );
          badInput?.setAttribute('aria-invalid', 'true');
        };

        const syncDupWarning = () => {
          if (!nameDupWarnEl) return;
          const dup = hasDuplicateName(nameInput.value);
          nameDupWarnEl.hidden = !dup;
          if (dup) {
            nameDupWarnEl.removeAttribute('hidden');
            nameDupWarnEl.textContent = 'Another group already uses this name.';
          } else {
            nameDupWarnEl.setAttribute('hidden', '');
            nameDupWarnEl.textContent = '';
          }
        };

        nameInput.value = existingGroup?.name || '';
        sharedInput.value = existingGroup?.sharedContext || '';
        syncDupWarning();
        syncSubmitState();
        nameInput.addEventListener('input', () => {
          if (nameInput.getAttribute('aria-invalid') === 'true' && nameInput.value.trim()) {
            nameInput.removeAttribute('aria-invalid');
            nameErrorEl.hidden = true;
            nameErrorEl.setAttribute('hidden', '');
            nameErrorEl.textContent = '';
          }
          syncDupWarning();
          syncSubmitState();
        });

        const syncModeUi = () => {
          for (const btn of modeGroup.querySelectorAll('.rj-segment-btn')) {
            const active = btn.dataset.mode === currentMode;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-checked', active ? 'true' : 'false');
            btn.tabIndex = active ? 0 : -1;
          }
          const isRelay = currentMode === 'a2a_relay';
          hopsGroup.hidden = !isRelay;
          if (isRelay) {
            hopsGroup.removeAttribute('hidden');
          } else {
            hopsGroup.setAttribute('hidden', '');
          }
          renderSelectedMembers();
        };

        const modeBtns = [];
        WORKFLOW_MODES.forEach((m, mIdx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `rj-segment-btn${currentMode === m.id ? ' is-active' : ''}`;
          btn.dataset.mode = m.id;
          btn.setAttribute('role', 'radio');
          btn.setAttribute('aria-checked', currentMode === m.id ? 'true' : 'false');
          btn.tabIndex = currentMode === m.id ? 0 : -1;
          btn.textContent = m.label;
          btn.addEventListener('click', () => {
            currentMode = m.id;
            syncModeUi();
          });
          btn.addEventListener('keydown', (evt) => {
            if (
              evt.key === 'ArrowRight' ||
              evt.key === 'ArrowDown' ||
              evt.key === 'ArrowLeft' ||
              evt.key === 'ArrowUp'
            ) {
              evt.preventDefault();
              const dir = evt.key === 'ArrowRight' || evt.key === 'ArrowDown' ? 1 : -1;
              const nextIdx = (mIdx + dir + WORKFLOW_MODES.length) % WORKFLOW_MODES.length;
              currentMode = WORKFLOW_MODES[nextIdx].id;
              syncModeUi();
              modeBtns[nextIdx]?.focus?.();
            }
          });
          modeBtns.push(btn);
          modeGroup.appendChild(btn);
        });

        enhanceNumberStepper(hopsInput);
        hopsInput.value = String(Math.max(1, Math.min(6, maxRelayHops)));
        syncStepper(hopsInput);
        hopsInput.addEventListener('change', () => {
          const v = Number(hopsInput.value);
          if (Number.isFinite(v) && v >= 1 && v <= 6) {
            maxRelayHops = Math.floor(v);
          }
        });

        if (toggleTplBtn) {
          toggleTplBtn.addEventListener('click', () => {
            showTemplatesInEdit = !showTemplatesInEdit;
            tplGrid.hidden = !showTemplatesInEdit;
            if (showTemplatesInEdit) {
              tplGrid.removeAttribute('hidden');
              toggleTplBtn.textContent = 'Hide Templates';
            } else {
              tplGrid.setAttribute('hidden', '');
              toggleTplBtn.textContent = 'Apply Template';
            }
          });
        }

        const applyTemplateSelection = (tpl) => {
          selectedTemplateId = tpl.id;
          if (!isEdit && (!nameInput.value.trim() || templates.some((t) => t.name === nameInput.value.trim()))) {
            nameInput.value = tpl.name || '';
            syncDupWarning();
            syncSubmitState();
          }
          if (tpl.mode && WORKFLOW_MODES.some((w) => w.id === tpl.mode)) {
            currentMode = tpl.mode;
          }
          sharedInput.value = tpl.sharedContext || '';
          if (Array.isArray(tpl.roles) && tpl.roles.length > 0 && members.length > 0) {
            members = members.map((mem, idx) => ({
              ...mem,
              role: tpl.roles[idx] || tpl.roles[tpl.roles.length - 1] || mem.role
            }));
          }
          renderTemplates();
          syncModeUi();
        };

        const renderTemplates = () => {
          tplGrid.innerHTML = '';
          if (!Array.isArray(templates) || templates.length === 0) {
            tplSection.hidden = true;
            return;
          }
          tplSection.hidden = false;
          tplGrid.hidden = !showTemplatesInEdit;
          if (showTemplatesInEdit) tplGrid.removeAttribute('hidden');
          else tplGrid.setAttribute('hidden', '');
          for (const tpl of templates) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = `gc-template-card${selectedTemplateId === tpl.id ? ' is-selected' : ''}`;
            chip.dataset.templateId = tpl.id;
            chip.title = tpl.description || '';
            const nameSpan = document.createElement('span');
            nameSpan.className = 'gc-template-name';
            nameSpan.textContent = tpl.name || tpl.id;
            const badgeSpan = document.createElement('span');
            badgeSpan.className = 'badge';
            badgeSpan.textContent = workflowModeLabel(tpl.mode);
            chip.appendChild(nameSpan);
            chip.appendChild(badgeSpan);
            chip.addEventListener('click', () => {
              const hasCustomState =
                isEdit &&
                (members.some((m) => String(m.role || '').trim()) ||
                  Boolean(String(sharedInput.value || '').trim()));
              if (hasCustomState) {
                openConfirmModal({
                  title: 'Apply Scenario Template?',
                  body: `Applying "${tpl.name || tpl.id}" will overwrite existing member roles and shared context in this group.`,
                  confirmLabel: 'Apply Template',
                  onOpenChange: overlayHook,
                  onConfirm: () => {
                    applyTemplateSelection(tpl);
                  }
                });
                return;
              }
              applyTemplateSelection(tpl);
            });
            tplGrid.appendChild(chip);
          }
        };

        const renderSelectedMembers = (restoreFocus = null) => {
          const prevScrollTop = Number(membersListEl.scrollTop || 0);
          membersListEl.innerHTML = '';
          syncMemberLimitUi();
          if (members.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'gc-empty-inline';
            empty.textContent = 'No members selected yet. Add at least one Muse account, OpenAI provider, or CLI.';
            membersListEl.appendChild(empty);
            return;
          }
          const usesCommander = currentMode !== 'parallel';
          members.forEach((mem, idx) => {
            const readiness = evaluateMemberReadiness(mem, candidates);
            const row = document.createElement('div');
            row.className = 'gc-modal-member-row';
            row.dataset.memberIdx = String(idx);

            const orderBadge = document.createElement('span');
            orderBadge.className = idx === 0 && usesCommander ? 'badge badge--accent' : 'badge';
            orderBadge.textContent = idx === 0 && usesCommander ? '#1 Commander' : `#${idx + 1}`;

            const kindBadge = document.createElement('span');
            kindBadge.className = 'badge';
            kindBadge.textContent = KIND_LABELS[mem.kind] || mem.kind;

            const readyDot = document.createElement('span');
            readyDot.className = `status-dot ${readiness.ready ? 'status-dot--ok' : 'status-dot--err'}`;
            readyDot.setAttribute('aria-hidden', 'true');

            const topBar = document.createElement('div');
            topBar.className = 'gc-modal-member-top';

            const metaLeft = document.createElement('div');
            metaLeft.className = 'gc-modal-member-badges';
            metaLeft.appendChild(readyDot);
            metaLeft.appendChild(orderBadge);
            metaLeft.appendChild(kindBadge);
            if (!readiness.ready && readiness.reason) {
              const warnSpan = document.createElement('span');
              warnSpan.className = 'gc-member-warn';
              warnSpan.textContent = readiness.reason;
              metaLeft.appendChild(warnSpan);
            }

            const actions = document.createElement('div');
            actions.className = 'gc-modal-member-actions';

            const promoteBtn = document.createElement('button');
            promoteBtn.type = 'button';
            promoteBtn.className = 'btn btn--sm btn--ghost';
            promoteBtn.dataset.memberAction = 'promote';
            promoteBtn.disabled = idx === 0;
            promoteBtn.innerHTML = `${ICONS.crown} <span>Commander</span>`;
            promoteBtn.addEventListener('click', () => {
              if (idx <= 0) return;
              const [item] = members.splice(idx, 1);
              members.unshift(item);
              renderSelectedMembers({ idx: 0, action: 'down' });
            });

            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.className = 'btn btn--sm btn--icon btn--ghost';
            upBtn.dataset.memberAction = 'up';
            upBtn.disabled = idx === 0;
            upBtn.setAttribute('aria-label', 'Move member up');
            upBtn.title = 'Move up';
            upBtn.innerHTML = ICONS.arrowUp;
            upBtn.addEventListener('click', () => {
              if (idx <= 0) return;
              const tmp = members[idx - 1];
              members[idx - 1] = members[idx];
              members[idx] = tmp;
              renderSelectedMembers({ idx: idx - 1, action: idx - 1 === 0 ? 'down' : 'up' });
            });

            const downBtn = document.createElement('button');
            downBtn.type = 'button';
            downBtn.className = 'btn btn--sm btn--icon btn--ghost';
            downBtn.dataset.memberAction = 'down';
            downBtn.disabled = idx === members.length - 1;
            downBtn.setAttribute('aria-label', 'Move member down');
            downBtn.title = 'Move down';
            downBtn.innerHTML = ICONS.arrowDown;
            downBtn.addEventListener('click', () => {
              if (idx >= members.length - 1) return;
              const tmp = members[idx + 1];
              members[idx + 1] = members[idx];
              members[idx] = tmp;
              renderSelectedMembers({
                idx: idx + 1,
                action: idx + 1 === members.length - 1 ? 'up' : 'down'
              });
            });

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'btn btn--sm btn--icon btn--ghost';
            removeBtn.dataset.memberAction = 'remove';
            removeBtn.setAttribute('aria-label', 'Remove member');
            removeBtn.title = 'Remove';
            removeBtn.innerHTML = ICONS.trash;
            removeBtn.addEventListener('click', () => {
              members.splice(idx, 1);
              renderSelectedMembers(
                members.length > 0
                  ? { idx: Math.min(idx, members.length - 1), action: 'remove' }
                  : null
              );
              if (members.length > 0 && !membersErrorEl?.hidden) {
                validateLiveAliases();
              } else {
                clearMembersError();
              }
            });

            actions.appendChild(promoteBtn);
            actions.appendChild(upBtn);
            actions.appendChild(downBtn);
            actions.appendChild(removeBtn);

            topBar.appendChild(metaLeft);
            topBar.appendChild(actions);

            const fields = document.createElement('div');
            fields.className = `gc-modal-member-fields${mem.kind === 'openai' ? ' gc-modal-member-fields--openai' : ''}`;

            const aliasInp = document.createElement('input');
            aliasInp.type = 'text';
            aliasInp.className = 'field-input field-input--sm';
            aliasInp.maxLength = MAX_MEMBER_ALIAS_CHARS;
            aliasInp.setAttribute('maxlength', String(MAX_MEMBER_ALIAS_CHARS));
            aliasInp.dataset.memberField = 'alias';
            aliasInp.setAttribute('aria-label', `Member ${idx + 1} alias`);
            aliasInp.setAttribute('aria-describedby', 'gcModalMembersError');
            aliasInp.placeholder = 'Alias (e.g. Architect)';
            aliasInp.value = String(mem.alias || '').slice(0, MAX_MEMBER_ALIAS_CHARS);
            aliasInp.addEventListener('input', () => {
              mem.alias = aliasInp.value;
              validateLiveAliases();
            });

            const roleInp = document.createElement('input');
            roleInp.type = 'text';
            roleInp.className = 'field-input field-input--sm';
            roleInp.maxLength = MAX_MEMBER_ROLE_CHARS;
            roleInp.setAttribute('maxlength', String(MAX_MEMBER_ROLE_CHARS));
            roleInp.dataset.memberField = 'role';
            roleInp.setAttribute('aria-label', `Member ${idx + 1} role`);
            roleInp.placeholder = 'Role / instructions';
            roleInp.value = String(mem.role || '').slice(0, MAX_MEMBER_ROLE_CHARS);
            roleInp.addEventListener('input', () => {
              mem.role = roleInp.value;
            });

            fields.appendChild(aliasInp);
            fields.appendChild(roleInp);

            if (mem.kind === 'openai') {
              const modelWrap = document.createElement('div');
              modelWrap.className = 'gc-model-field-wrap';
              const modelInp = document.createElement('input');
              modelInp.type = 'text';
              modelInp.className = 'field-input field-input--sm';
              modelInp.maxLength = MAX_MODEL_OVERRIDE_CHARS;
              modelInp.setAttribute('maxlength', String(MAX_MODEL_OVERRIDE_CHARS));
              modelInp.dataset.memberField = 'modelOverride';
              modelInp.setAttribute('aria-label', `Member ${idx + 1} model override`);
              modelInp.setAttribute('aria-describedby', 'gcModalMembersError');
              modelInp.placeholder = 'Model override (optional)';
              modelInp.value = String(mem.modelOverride || '').slice(0, MAX_MODEL_OVERRIDE_CHARS);
              const modelCounter = document.createElement('span');
              modelCounter.className = 'gc-model-counter tabular-nums';
              modelCounter.dataset.memberCounter = 'modelOverride';
              modelCounter.textContent = `${modelInp.value.length}/${MAX_MODEL_OVERRIDE_CHARS}`;
              modelInp.addEventListener('input', () => {
                mem.modelOverride = modelInp.value;
                modelCounter.textContent = `${modelInp.value.length}/${MAX_MODEL_OVERRIDE_CHARS}`;
                if (
                  modelInp.getAttribute('aria-invalid') === 'true' &&
                  modelInp.value.length <= MAX_MODEL_OVERRIDE_CHARS
                ) {
                  modelInp.removeAttribute('aria-invalid');
                  clearMembersError();
                }
              });
              modelWrap.appendChild(modelInp);
              modelWrap.appendChild(modelCounter);
              fields.appendChild(modelWrap);
            }

            row.appendChild(topBar);
            row.appendChild(fields);
            membersListEl.appendChild(row);
          });

          if (prevScrollTop > 0) {
            membersListEl.scrollTop = prevScrollTop;
          }
          if (restoreFocus && membersListEl) {
            const targetRow = membersListEl.querySelector(`[data-member-idx="${restoreFocus.idx}"]`);
            const targetBtn =
              targetRow?.querySelector(`[data-member-action="${restoreFocus.action}"]`) ||
              targetRow?.querySelector('[data-member-action="remove"]');
            if (targetBtn && !targetBtn.disabled) {
              try {
                targetBtn.focus?.({ preventScroll: true });
              } catch {
                targetBtn.focus?.();
              }
            }
          }
        };

        // Populate candidate select
        if (candidateOptions.length === 0) {
          const opt = document.createElement('option');
          opt.value = '';
          opt.textContent = 'No Muse accounts, providers, or CLIs available';
          candSelect.appendChild(opt);
          candSelect.disabled = true;
          addMemberBtn.disabled = true;
        } else {
          for (const optDef of candidateOptions) {
            const opt = document.createElement('option');
            opt.value = optDef.key;
            opt.textContent = optDef.label;
            candSelect.appendChild(opt);
          }
        }

        CustomSelect.enhance(candSelect, {
          overlay: true,
          searchable: true,
          onOpenChange: overlayHook
        });

        const appendCandidateMember = (chosen) => {
          if (!chosen || members.length >= MAX_GROUP_MEMBERS) {
            return false;
          }
          const tpl = templates.find((t) => t.id === selectedTemplateId);
          const defaultRole =
            tpl && Array.isArray(tpl.roles) && tpl.roles.length > 0
              ? String(tpl.roles[members.length] || tpl.roles[tpl.roles.length - 1] || '').slice(
                  0,
                  MAX_MEMBER_ROLE_CHARS
                )
              : '';
          // Ensure unique alias (case-insensitive) and never reserved "all"
          const usedLower = new Set(members.map((m) => String(m.alias || '').trim().toLowerCase()));
          const baseAlias =
            String(chosen.defaultAlias || 'Member').trim().toLowerCase() === 'all'
              ? 'Member'
              : String(chosen.defaultAlias || 'Member').trim();
          let rawAlias = baseAlias;
          let suffix = 2;
          while (usedLower.has(rawAlias.toLowerCase())) {
            rawAlias = `${baseAlias} ${suffix}`;
            suffix += 1;
          }
          const alias = rawAlias.slice(0, MAX_MEMBER_ALIAS_CHARS);
          members.push({
            kind: chosen.kind,
            alias,
            role: defaultRole,
            accountId: chosen.accountId,
            providerId: chosen.providerId,
            modelOverride: String(chosen.modelOverride || '').slice(0, MAX_MODEL_OVERRIDE_CHARS),
            cliId: chosen.cliId
          });
          return true;
        };

        addMemberBtn.addEventListener('click', () => {
          if (members.length >= MAX_GROUP_MEMBERS) {
            syncMemberLimitUi();
            return;
          }
          const key = candSelect.value;
          const chosen = candidateOptions.find((c) => c.key === key);
          if (!appendCandidateMember(chosen)) {
            return;
          }
          clearMembersError();
          renderSelectedMembers();
        });

        addAllReadyBtn?.addEventListener('click', () => {
          const existingKeys = new Set(members.map(memberTargetKey));
          let added = 0;
          for (const opt of candidateOptions) {
            if (members.length >= MAX_GROUP_MEMBERS) break;
            if (!opt.ready || existingKeys.has(opt.key)) continue;
            if (appendCandidateMember(opt)) {
              existingKeys.add(opt.key);
              added += 1;
            }
          }
          if (added > 0) {
            clearMembersError();
            renderSelectedMembers();
          } else {
            syncMemberLimitUi();
          }
        });

        clearMembersBtn?.addEventListener('click', () => {
          if (members.length === 0) return;
          members = [];
          clearMembersError();
          renderSelectedMembers();
        });

        renderTemplates();
        syncModeUi();
      },
      onSubmit: async (body) => {
        clearModalErrors();
        const nameInput = body.querySelector('#gcModalName');
        const name = String(nameInput?.value || '').trim();
        if (!name) {
          setModalError('name', 'Group name is required.', nameInput);
          return false;
        }
        if (name.length > MAX_GROUP_NAME_CHARS) {
          setModalError(
            'name',
            `Group name must be ${MAX_GROUP_NAME_CHARS} characters or fewer.`,
            nameInput
          );
          return false;
        }
        if (members.length === 0) {
          setModalError(
            'members',
            'Add at least one member to the group.',
            body.querySelector('#gcModalAddMemberBtn')
          );
          return false;
        }
        if (members.length > MAX_GROUP_MEMBERS) {
          setModalError(
            'members',
            `A group can have at most ${MAX_GROUP_MEMBERS} members.`,
            null
          );
          return false;
        }
        const aliasErr = validateMemberAliases(members);
        if (aliasErr) {
          const aliasInput = body.querySelector(
            `[data-member-idx="${aliasErr.idx}"] [data-member-field="alias"]`
          );
          setModalError('members', aliasErr.message, aliasInput);
          return false;
        }

        const cleanedMembers = [];
        for (let idx = 0; idx < members.length; idx += 1) {
          const m = members[idx];
          const alias = String(m.alias || '').trim();
          const entry = {
            kind: m.kind,
            alias,
            role: String(m.role || '').trim().slice(0, MAX_MEMBER_ROLE_CHARS)
          };
          if (m.id) entry.id = m.id;
          if (m.kind === 'muse') entry.accountId = m.accountId;
          if (m.kind === 'openai') {
            entry.providerId = m.providerId;
            const trimmedOverride = String(m.modelOverride || '').trim();
            if (trimmedOverride.length > MAX_MODEL_OVERRIDE_CHARS) {
              const modelInput = body.querySelector(
                `[data-member-idx="${idx}"] [data-member-field="modelOverride"]`
              );
              setModalError(
                'members',
                `Member #${idx + 1} model override must be ${MAX_MODEL_OVERRIDE_CHARS} characters or fewer.`,
                modelInput
              );
              return false;
            }
            if (trimmedOverride) {
              entry.modelOverride = trimmedOverride;
            }
          }
          if (m.kind === 'cli') entry.cliId = m.cliId;
          cleanedMembers.push(entry);
        }

        const sharedContext = String(body.querySelector('#gcModalSharedContext')?.value || '')
          .trim()
          .slice(0, MAX_SHARED_CONTEXT_CHARS);
        const rawHops = Number(body.querySelector('#gcModalMaxHops')?.value || maxRelayHops || 3);
        const safeHops = Math.max(1, Math.min(6, Math.floor(Number.isFinite(rawHops) ? rawHops : 3)));

        const payload = {
          name,
          mode: currentMode,
          members: cleanedMembers,
          templateId: selectedTemplateId || null,
          sharedContext,
          maxRelayHops: safeHops
        };

        let saved;
        try {
          saved = isEdit
            ? await groupChatApi.update(existingGroup.id, payload)
            : await groupChatApi.create(payload);
        } catch (err) {
          setModalError('server', formatIpcError(err, 'Failed to save group.'));
          return false;
        }

        showToast(isEdit ? 'Group updated.' : 'Group created.', 'ok');
        if (saved?.id) {
          const detailSeq = nextSliceSeq('groupChatDetail');
          commitSliceIfCurrent('groupChatDetail', detailSeq, saved, {
            groupChatSelectedId: saved.id
          });
        }
        await refreshGroupChatState({ groupId: saved?.id || existingGroup?.id });
        patchGroupChatLive(getState());
      }
    });
  } catch (err) {
    groupEditorInFlight = false;
    throw err;
  }
}

function openDeleteGroupModal(group) {
  if (!group?.id) return;
  openConfirmModal({
    title: 'Delete Group Chat',
    body: `Delete "${group.name}" and its local transcript history? Linked Muse accounts and providers are not affected.`,
    confirmLabel: 'Delete Group',
    submittingLabel: 'Deleting\u2026',
    danger: true,
    onOpenChange: overlayHook,
    onConfirm: async () => {
      await groupChatApi.delete(group.id);
      if (quoteMessage?.groupId === group.id) {
        quoteMessage = null;
      }
      showToast(`Deleted "${group.name}".`, 'ok');
      const nextSelected = getState().groupChatSelectedId === group.id ? null : getState().groupChatSelectedId;
      await refreshGroupChatState({ groupId: nextSelected });
      patchGroupChatLive(getState());
    }
  });
}

// ------------------------------------------------------------------ Group Chat Tab Rendering

function renderGroupSidebar(root, st) {
  const listEl = root.querySelector('#gcGroupList');
  const pagHost = root.querySelector('#gcGroupPagination');
  if (!listEl) return;

  const query = String(st.groupChatSearch || '').trim().toLowerCase();
  const allGroups = Array.isArray(st.groupChatGroups) ? st.groupChatGroups : [];
  const filtered = query
    ? allGroups.filter(
        (g) =>
          String(g.name || '').toLowerCase().includes(query) ||
          String(g.mode || '').toLowerCase().includes(query)
      )
    : allGroups;

  const pageSize = Number(st.groupChatPageSize || 25);
  const paged = paginateItems(filtered, st.groupChatPage || 1, pageSize);
  const selectedId = st.groupChatSelectedId;

  const fp = JSON.stringify({
    selectedId,
    page: paged.page,
    pageSize: paged.pageSize,
    total: paged.totalItems,
    items: paged.items.map((g) => [g.id, g.name, g.mode, g.members?.length || 0, g.messageCount || 0, g.running])
  });
  if (fp === lastGroupListFingerprint) {
    return;
  }
  lastGroupListFingerprint = fp;

  listEl.innerHTML = '';
  if (paged.items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'gc-empty-card';
    const title = document.createElement('div');
    title.className = 'gc-empty-title';
    title.textContent = allGroups.length === 0 ? 'No group chats yet' : 'No matching groups';
    const desc = document.createElement('p');
    desc.className = 'gc-empty-desc';
    desc.textContent =
      allGroups.length === 0
        ? 'No rooms configured yet. Use New Group to get started.'
        : 'Try clearing the search query or create a new group.';
    empty.appendChild(title);
    empty.appendChild(desc);
    listEl.appendChild(empty);
  } else {
    for (const g of paged.items) {
      const isSelected = g.id === selectedId;
      const row = document.createElement('div');
      row.className = `gc-group-row${isSelected ? ' is-active' : ''}`;
      row.dataset.groupId = g.id;

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'gc-group-select';
      selectBtn.setAttribute('aria-current', isSelected ? 'true' : 'false');

      const head = document.createElement('span');
      head.className = 'gc-group-row-head';
      if (g.running) {
        const dot = document.createElement('span');
        dot.className = 'status-dot status-dot--warn';
        dot.setAttribute('aria-hidden', 'true');
        head.appendChild(dot);
      }
      const nameSpan = document.createElement('span');
      nameSpan.className = 'gc-group-name';
      nameSpan.textContent = g.name || 'Untitled Group';
      head.appendChild(nameSpan);

      const meta = document.createElement('span');
      meta.className = 'gc-group-meta tabular-nums';
      const modeSpan = document.createElement('span');
      modeSpan.className = 'badge';
      modeSpan.textContent = modeLabel(g.mode);
      const countSpan = document.createElement('span');
      countSpan.className = 'gc-group-counts';
      const memCount = Array.isArray(g.members) ? g.members.length : 0;
      const msgCount = Number(g.messageCount || 0);
      countSpan.textContent = `${memCount} member${memCount === 1 ? '' : 's'} \u00b7 ${msgCount} ${msgCount === 1 ? 'msg' : 'msgs'}`;
      meta.appendChild(modeSpan);
      meta.appendChild(countSpan);

      selectBtn.appendChild(head);
      selectBtn.appendChild(meta);
      selectBtn.addEventListener('click', async () => {
        if (getState().groupChatSelectedId === g.id && getState().groupChatDetail?.id === g.id) {
          return;
        }
        quoteMessage = null;
        forceGroupScrollToBottom = true;
        setState({ groupChatSelectedId: g.id });
        const detailSeq = nextSliceSeq('groupChatDetail');
        try {
          const detail = await groupChatApi.get(g.id);
          commitSliceIfCurrent('groupChatDetail', detailSeq, detail || null);
        } catch (err) {
          showToast(formatIpcError(err, 'Failed to load group transcript.'), 'err');
        }
        patchGroupChatLive(getState());
      });

      row.appendChild(selectBtn);

      if (!isSelected) {
        const actions = document.createElement('div');
        actions.className = 'gc-group-row-actions';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn--sm btn--icon btn--ghost';
        editBtn.dataset.groupAction = 'edit';
        editBtn.setAttribute('aria-label', `Edit ${g.name}`);
        editBtn.title = 'Edit group';
        editBtn.innerHTML = ICONS.edit;
        editBtn.addEventListener('click', async (evt) => {
          evt?.stopPropagation?.();
          if (groupEditorInFlight) {
            return;
          }
          groupEditorInFlight = true;
          let detail = getState().groupChatDetail?.id === g.id ? getState().groupChatDetail : null;
          if (!detail) {
            try {
              detail = await groupChatApi.get(g.id);
            } catch (err) {
              groupEditorInFlight = false;
              showToast(formatIpcError(err, 'Failed to load group details.'), 'err');
              return;
            }
          }
          if (!detail?.id) {
            groupEditorInFlight = false;
            showToast('Failed to load group details.', 'err');
            return;
          }
          void openGroupEditorModal(detail, { _lockHeld: true });
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn--sm btn--icon btn--ghost btn--danger-quiet';
        delBtn.dataset.groupAction = 'delete';
        delBtn.setAttribute('aria-label', `Delete ${g.name}`);
        delBtn.title = 'Delete group';
        delBtn.innerHTML = ICONS.trash;
        delBtn.addEventListener('click', (evt) => {
          evt?.stopPropagation?.();
          openDeleteGroupModal(g);
        });

        actions.appendChild(editBtn);
        actions.appendChild(delBtn);
        row.appendChild(actions);
      }
      listEl.appendChild(row);
    }
  }

  if (pagHost) {
    if (paged.totalPages > 1) {
      mountPaginationBar(pagHost, {
        page: paged.page,
        totalPages: paged.totalPages,
        totalItems: paged.totalItems,
        pageSize: paged.pageSize,
        compact: true,
        hideSinglePage: true,
        onOpenChange: overlayHook,
        onPageChange: (nextPage) => {
          setState({ groupChatPage: nextPage });
          lastGroupListFingerprint = '';
          renderGroupSidebar(root, getState());
        },
        onPageSizeChange: (nextSize) => {
          setState({ groupChatPageSize: nextSize, groupChatPage: 1 });
          lastGroupListFingerprint = '';
          renderGroupSidebar(root, getState());
        }
      });
    } else {
      destroyPaginationBar(pagHost);
      pagHost.hidden = true;
      pagHost.setAttribute('hidden', '');
      pagHost.innerHTML = '';
    }
  }
}

function syncQuoteChip(root) {
  const chip = root.querySelector('#gcQuoteChip');
  const textEl = root.querySelector('#gcQuoteChipText');
  if (!chip || !textEl) return;
  if (!quoteMessage) {
    chip.hidden = true;
    chip.setAttribute('hidden', '');
    textEl.textContent = '';
    return;
  }
  chip.hidden = false;
  chip.removeAttribute('hidden');
  textEl.textContent = `Replying to ${quoteMessage.senderAlias}: ${quoteMessage.snippet}`;
}

function renderGroupStage(root, st) {
  const stageEmpty = root.querySelector('#gcStageEmpty');
  const stageActive = root.querySelector('#gcStageActive');
  if (!stageEmpty || !stageActive) return;

  const detail = st.groupChatDetail;
  if (!detail || !detail.id) {
    stageEmpty.hidden = false;
    stageEmpty.removeAttribute('hidden');
    stageActive.hidden = true;
    stageActive.setAttribute('hidden', '');
    lastGroupMessagesFingerprint = '';
    return;
  }

  stageEmpty.hidden = true;
  stageEmpty.setAttribute('hidden', '');
  stageActive.hidden = false;
  stageActive.removeAttribute('hidden');

  const titleEl = root.querySelector('#gcStageTitle');
  const modeBadge = root.querySelector('#gcStageModeBadge');
  const readyDot = root.querySelector('#gcStageReadyDot');
  const readyText = root.querySelector('#gcStageReadyText');
  const runningBadge = root.querySelector('#gcStageRunningBadge');
  const alertEl = root.querySelector('#gcReadinessAlert');
  const exportBtn = root.querySelector('#gcExportPngBtn');
  const cancelBtn = root.querySelector('#gcCancelBtn');
  const sendBtn = root.querySelector('#gcSendBtn');
  const mentionBar = root.querySelector('#gcMentionBar');
  const messagesEl = root.querySelector('#gcMessagesList');
  const reasonEl = root.querySelector('#gcComposerReason');
  const liveAnnouncer = root.querySelector('#gcLiveAnnouncer');

  const readiness = summarizeGroupReadiness(detail, st.groupChatCandidates);
  const hasReadyMember = readiness.ready > 0;
  if (titleEl) titleEl.textContent = detail.name || 'Untitled Group';
  if (modeBadge) modeBadge.textContent = modeLabel(detail.mode);
  if (readyDot) {
    readyDot.className = `status-dot ${hasReadyMember ? 'status-dot--ok' : 'status-dot--err'}`;
  }
  if (readyText) {
    readyText.textContent = `${readiness.ready}/${readiness.total} ready`;
  }
  if (runningBadge) {
    const showRunning = Boolean(detail.running && hasReadyMember);
    runningBadge.hidden = !showRunning;
    if (showRunning) runningBadge.removeAttribute('hidden');
    else runningBadge.setAttribute('hidden', '');
  }
  if (alertEl) {
    const showWarn = readiness.total > 0 && !hasReadyMember;
    alertEl.hidden = !showWarn;
    if (showWarn) {
      alertEl.removeAttribute('hidden');
      alertEl.textContent =
        'No ready members in this group. Connect the VPN/proxy for Muse accounts, configure an OpenAI provider, or verify CLI availability.';
    } else {
      alertEl.setAttribute('hidden', '');
    }
  }

  if (reasonEl) {
    const showReason = readiness.total > 0 && !hasReadyMember;
    reasonEl.hidden = !showReason;
    if (showReason) {
      reasonEl.removeAttribute('hidden');
      reasonEl.textContent = 'Connect at least 1 ready member before sending.';
    } else {
      reasonEl.setAttribute('hidden', '');
      reasonEl.textContent = '';
    }
  }

  if (cancelBtn) {
    cancelBtn.hidden = !detail.running;
    if (detail.running) cancelBtn.removeAttribute('hidden');
    else cancelBtn.setAttribute('hidden', '');
  }
  if (sendBtn) {
    const gcVal = String(root.querySelector('#gcComposerInput')?.value || '').trim();
    sendBtn.disabled = Boolean(detail.running || sendingGroup || !hasReadyMember || !gcVal);
    if (!hasReadyMember) {
      sendBtn.title = 'No ready members available in this group.';
    } else {
      sendBtn.title = '';
    }
  }
  if (exportBtn) {
    const hasMsgs = Array.isArray(detail.messages) && detail.messages.length > 0;
    exportBtn.disabled = Boolean(exportingPng || !hasMsgs);
  }

  // @mention helper pills (hidden when <= 1 member or in commander/review mode)
  const members = Array.isArray(detail.members) ? detail.members : [];
  if (mentionBar) {
    const mode = String(detail.mode || 'parallel').toLowerCase();
    const showMentions = members.length > 1 && mode !== 'commander' && mode !== 'review';
    mentionBar.hidden = !showMentions;
    if (showMentions) mentionBar.removeAttribute('hidden');
    else mentionBar.setAttribute('hidden', '');
    const curKeys = members.map((m) => m.alias).join('|');
    if (mentionBar.dataset.membersKey !== curKeys) {
      mentionBar.dataset.membersKey = curKeys;
      mentionBar.innerHTML = '';
      if (showMentions) {
        const label = document.createElement('span');
        label.className = 'gc-mention-label';
        label.textContent = 'Mention:';
        mentionBar.appendChild(label);
        for (const mem of members) {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = 'gc-mention-pill';
          pill.dataset.mentionAlias = mem.alias;
          pill.textContent = `@${mem.alias}`;
          pill.addEventListener('click', () => {
            const inp = root.querySelector('#gcComposerInput');
            if (!inp) return;
            const cur = inp.value || '';
            const prefix = cur && !cur.endsWith(' ') ? `${cur} ` : cur;
            inp.value = `${prefix}@${mem.alias} `;
            const curDetail = getState().groupChatDetail;
            const curReady = summarizeGroupReadiness(curDetail, getState().groupChatCandidates).ready > 0;
            if (sendBtn) {
              sendBtn.disabled = Boolean(curDetail?.running || sendingGroup || !curReady || !inp.value.trim());
            }
            inp.focus();
          });
          mentionBar.appendChild(pill);
        }
      }
    }
  }

  syncQuoteChip(root);

  // Transcript messages (keyed patching + near-bottom scroll preservation)
  const msgs = Array.isArray(detail.messages) ? detail.messages : [];
  const msgFp = JSON.stringify({
    groupId: detail.id,
    memberCount: members.length,
    msgs: msgs.map((m) => [m.id, m.seq, m.status, m.content?.length || 0, m.errorMessage || '', m.updatedAt || 0])
  });
  if (msgFp === lastGroupMessagesFingerprint) {
    return;
  }
  lastGroupMessagesFingerprint = msgFp;

  if (!messagesEl) return;

  const switchedGroup = detail.id !== lastRenderedGroupId;
  const shouldScroll = forceGroupScrollToBottom || switchedGroup || isNearBottom(messagesEl);
  lastRenderedGroupId = detail.id;
  forceGroupScrollToBottom = false;

  if (msgs.length === 0) {
    messagesEl.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'gc-empty-card gc-empty-card--stage';
    const h = document.createElement('div');
    h.className = 'gc-empty-title';
    h.textContent = 'Ready for your prompt';
    const p = document.createElement('p');
    p.className = 'gc-empty-desc';
    p.textContent =
      members.length > 1
        ? `Mode: ${modeLabel(detail.mode)}. Type a message below or @mention a specific member.`
        : `Mode: ${modeLabel(detail.mode)}. Type a message below to start the conversation.`;
    empty.appendChild(h);
    empty.appendChild(p);
    messagesEl.appendChild(empty);
    return;
  }

  const existingById = new Map();
  for (const child of Array.from(messagesEl.childNodes)) {
    const id = child?.dataset?.messageId;
    if (id) {
      existingById.set(id, child);
    }
  }

  const msgById = new Map(msgs.map((m) => [m.id, m]));
  const nextNodes = [];

  for (const m of msgs) {
    const quoted = m.quoteMessageId && msgById.has(m.quoteMessageId) ? msgById.get(m.quoteMessageId) : null;
    const nodeSig = JSON.stringify([
      m.role || 'assistant',
      m.senderAlias || '',
      m.senderKind || '',
      m.stage || '',
      Number(m.hop) || 0,
      m.status || '',
      m.content || '',
      m.errorMessage || '',
      m.createdAt || 0,
      quoted ? `${quoted.role}:${quoted.senderAlias || ''}:${String(quoted.content || '').slice(0, 140)}` : ''
    ]);

    let card = existingById.get(m.id);
    if (card && card._msgSig === nodeSig) {
      nextNodes.push(card);
      continue;
    }

    if (!card) {
      card = document.createElement('article');
      card.dataset.messageId = m.id;
    } else {
      card.innerHTML = '';
    }
    card.className = `gc-msg-card gc-msg-card--${m.role || 'assistant'}`;
    card._msgSig = nodeSig;

    const head = document.createElement('div');
    head.className = 'gc-msg-head';

    const left = document.createElement('div');
    left.className = 'gc-msg-meta';

    const sender = document.createElement('span');
    sender.className = 'gc-msg-sender';
    sender.textContent = m.role === 'user' ? 'You' : m.senderAlias || 'Assistant';
    left.appendChild(sender);

    if (m.role !== 'user' && m.senderKind) {
      const kindChip = document.createElement('span');
      kindChip.className = 'badge';
      kindChip.textContent = KIND_LABELS[m.senderKind] || formatBadgeTitleCase(m.senderKind);
      left.appendChild(kindChip);
    }

    if (m.stage) {
      const stagePill = document.createElement('span');
      stagePill.className = 'badge badge--info';
      stagePill.textContent = formatBadgeTitleCase(m.stage);
      left.appendChild(stagePill);
    }

    if (Number(m.hop) > 0) {
      const hopPill = document.createElement('span');
      hopPill.className = 'badge tabular-nums';
      hopPill.textContent = `Hop ${Number(m.hop)}`;
      left.appendChild(hopPill);
    }

    if (m.status && m.status !== 'done') {
      const sm = MESSAGE_STATUS_META[m.status] || { label: formatBadgeTitleCase(m.status), cls: 'badge' };
      const stPill = document.createElement('span');
      stPill.className = sm.cls;
      stPill.textContent = sm.label;
      left.appendChild(stPill);
    }

    const right = document.createElement('div');
    right.className = 'gc-msg-actions';

    const timeStr = formatTime(m.createdAt);
    if (timeStr) {
      const timeEl = document.createElement('span');
      timeEl.className = 'gc-msg-time tabular-nums';
      timeEl.textContent = timeStr;
      right.appendChild(timeEl);
    }

    const quoteBtn = document.createElement('button');
    quoteBtn.type = 'button';
    quoteBtn.className = 'btn btn--sm btn--icon btn--ghost gc-quote-btn';
    quoteBtn.dataset.quoteId = m.id;
    quoteBtn.setAttribute('aria-label', `Quote reply to ${sender.textContent}`);
    quoteBtn.title = 'Quote reply';
    quoteBtn.innerHTML = ICONS.quote;
    quoteBtn.addEventListener('click', () => {
      quoteMessage = {
        id: m.id,
        groupId: detail.id,
        senderAlias: sender.textContent,
        snippet: String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 120)
      };
      syncQuoteChip(root);
      root.querySelector('#gcComposerInput')?.focus();
    });
    right.appendChild(quoteBtn);

    head.appendChild(left);
    head.appendChild(right);
    card.appendChild(head);

    if (quoted) {
      const qBlock = document.createElement('div');
      qBlock.className = 'gc-msg-quote';
      const qAuthor = quoted.role === 'user' ? 'You' : quoted.senderAlias || 'Assistant';
      const qSnippet = String(quoted.content || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      qBlock.textContent = `Replying to ${qAuthor}: ${qSnippet}`;
      card.appendChild(qBlock);
    }

    const bodyEl = document.createElement('div');
    bodyEl.className = 'gc-msg-body';
    if (m.content) {
      renderMarkdownInto(bodyEl, m.content, {
        dark: true,
        onOpenLink: (href) => void openExternalUrl(href)
      });
    } else if (m.status === 'running' || m.status === 'pending') {
      const pending = document.createElement('span');
      pending.className = 'gc-msg-pending';
      pending.textContent = m.status === 'running' ? 'Generating response\u2026' : 'Queued\u2026';
      bodyEl.appendChild(pending);
    }
    card.appendChild(bodyEl);

    if (m.errorMessage) {
      const errEl = document.createElement('div');
      errEl.className = 'gc-msg-error';
      errEl.textContent = m.errorMessage;
      card.appendChild(errEl);
    }

    nextNodes.push(card);
  }

  reconcileKeyedChildren(messagesEl, nextNodes);

  if (liveAnnouncer && msgs.length > 0) {
    const newest = msgs[msgs.length - 1];
    const announceKey = `${detail.id}:${newest.id}:${newest.status || ''}:${newest.content?.length || 0}`;
    if (announceKey !== lastAnnouncedGroupKey) {
      lastAnnouncedGroupKey = announceKey;
      const author = newest.role === 'user' ? 'You' : newest.senderAlias || 'Assistant';
      const statusText = newest.status && newest.status !== 'done' ? ` (${newest.status})` : '';
      const snippet = String(newest.content || newest.errorMessage || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      liveAnnouncer.textContent = snippet ? `${author}${statusText}: ${snippet}` : `${author}${statusText}`;
    }
  }

  if (shouldScroll) {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
}

// ------------------------------------------------------------------ Direct Chat Tab Rendering

function buildDirectConversations(st) {
  const sourceJobs = Array.isArray(directChatJobs)
    ? directChatJobs
    : Array.isArray(st.studioSnapshot?.jobs)
      ? st.studioSnapshot.jobs
      : [];
  const chatJobs = sourceJobs.filter(isDirectChatJob);
  const map = new Map();
  for (const job of chatJobs) {
    const key = job.conversationId || `job:${job.id}`;
    const existing = map.get(key);
    const ts = Number(job.updatedAt || job.createdAt || 0);
    if (!existing) {
      map.set(key, {
        key,
        conversationId: job.conversationId || null,
        jobIds: new Set(job.id ? [job.id] : []),
        latestJob: job,
        title: String(job.prompt || 'Direct Chat').replace(/\s+/g, ' ').trim().slice(0, 64),
        accountId: job.accountId || job.boundAccountId || null,
        turnCount: 1,
        updatedAt: ts
      });
    } else {
      if (job.id) {
        existing.jobIds.add(job.id);
      }
      existing.turnCount += 1;
      if (ts >= existing.updatedAt) {
        existing.latestJob = job;
        existing.updatedAt = ts;
        if (job.accountId) existing.accountId = job.accountId;
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

function resolveDirectLockedAccountId(st, conversations = buildDirectConversations(st)) {
  const selId = st.directChatConversationId;
  if (!selId) return null;
  if (!String(selId).startsWith('job:') && st.directChatConversation?.conversationId === selId) {
    if (st.directChatConversation.accountId) {
      return st.directChatConversation.accountId;
    }
  }
  const matched = conversations.find((c) => c.conversationId === selId || c.key === selId);
  if (matched) {
    return (
      matched.accountId ||
      matched.latestJob?.accountId ||
      matched.latestJob?.boundAccountId ||
      null
    );
  }
  return null;
}

function isDirectSendReady(st, conversations = buildDirectConversations(st)) {
  const accounts = getDirectMuseAccounts(st);
  const readyCount = accounts.filter((a) => a.ready).length;
  if (readyCount === 0) {
    return {
      ready: false,
      reason:
        accounts.length === 0
          ? 'Add a Muse account in Deck before sending.'
          : 'No ready Muse accounts available.'
    };
  }
  const lockedAccountId = resolveDirectLockedAccountId(st, conversations);
  const targetPref = lockedAccountId || st.directChatAccountPref || 'auto';
  if (targetPref && targetPref !== 'auto') {
    const acc = accounts.find((a) => a.id === targetPref);
    if (acc && !acc.ready) {
      return {
        ready: false,
        reason: `${acc.name} is ${acc.reason || 'unavailable'}.`
      };
    }
  }
  return { ready: true, reason: '' };
}

function renderDirectAccountSelect(root, st) {
  const selectEl = root.querySelector('#dcAccountSelect');
  const alertEl = root.querySelector('#dcReadinessAlert');
  if (!selectEl) return;

  const accounts = getDirectMuseAccounts(st);
  const readyCount = accounts.filter((a) => a.ready).length;
  const curPref = st.directChatAccountPref || 'auto';
  const selConvId = st.directChatConversationId || null;
  const lockedAccountId = resolveDirectLockedAccountId(st);
  const isLocked = Boolean(selConvId);
  const shouldDisable = isLocked || readyCount === 0;

  if (alertEl) {
    const showWarn = readyCount === 0;
    alertEl.hidden = !showWarn;
    if (showWarn) {
      alertEl.removeAttribute('hidden');
      alertEl.textContent =
        accounts.length === 0
          ? 'No Muse accounts configured. Add an account in Deck first.'
          : '0 ready Muse accounts. Connect the VPN/proxy or wake an account in Deck.';
    } else {
      alertEl.setAttribute('hidden', '');
    }
  }

  const fp = JSON.stringify({
    curPref,
    readyCount,
    isLocked,
    lockedAccountId,
    accounts: accounts.map((a) => [a.id, a.name, a.ready, a.reason])
  });
  if (fp === lastDirectAccountFingerprint) {
    return;
  }
  lastDirectAccountFingerprint = fp;

  selectEl.innerHTML = '';
  const autoOpt = document.createElement('option');
  autoOpt.value = 'auto';
  autoOpt.textContent = `Auto (${readyCount} ready)`;
  selectEl.appendChild(autoOpt);

  for (const acc of accounts) {
    const opt = document.createElement('option');
    opt.value = acc.id;
    opt.textContent = acc.ready
      ? `${acc.name} (Ready)`
      : `${acc.name} (${acc.reason || 'Unavailable'})`;
    selectEl.appendChild(opt);
  }

  const desiredVal = lockedAccountId || curPref;
  const validPref = desiredVal === 'auto' || accounts.some((a) => a.id === desiredVal);
  selectEl.value = validPref ? desiredVal : 'auto';
  selectEl.disabled = shouldDisable;
  if (isLocked) {
    selectEl.title = 'Account is locked for this conversation. Start a new chat to switch.';
  } else if (readyCount === 0) {
    selectEl.title = 'No ready Muse accounts available.';
  } else {
    selectEl.title = '';
  }
  CustomSelect.refresh(selectEl);
}

function renderDirectAttachments(root, st) {
  const listEl = root.querySelector('#dcAttachList');
  if (!listEl) return;
  const atts = Array.isArray(st.directChatAttachments) ? st.directChatAttachments : [];
  listEl.innerHTML = '';
  if (atts.length === 0) {
    listEl.hidden = true;
    listEl.setAttribute('hidden', '');
    return;
  }
  listEl.hidden = false;
  listEl.removeAttribute('hidden');
  for (const att of atts) {
    const chip = document.createElement('span');
    chip.className = 'gc-attach-chip';
    chip.dataset.attachId = att.id;

    const icon = document.createElement('span');
    icon.className = 'gc-attach-icon';
    icon.innerHTML = ICONS.fileText;

    const name = document.createElement('span');
    name.className = 'gc-attach-name';
    name.textContent = att.filename || att.id;

    const size = document.createElement('span');
    size.className = 'gc-attach-size tabular-nums';
    size.textContent = formatBytes(att.bytes);

    const remBtn = document.createElement('button');
    remBtn.type = 'button';
    remBtn.className = 'gc-attach-remove';
    remBtn.dataset.removeAttach = att.id;
    remBtn.setAttribute('aria-label', `Remove ${att.filename || 'attachment'}`);
    remBtn.title = 'Remove attachment';
    remBtn.innerHTML = ICONS.close;
    remBtn.addEventListener('click', () => {
      const next = (getState().directChatAttachments || []).filter((a) => a.id !== att.id);
      setState({ directChatAttachments: next });
      renderDirectAttachments(root, getState());
    });

    chip.appendChild(icon);
    chip.appendChild(name);
    chip.appendChild(size);
    chip.appendChild(remBtn);
    listEl.appendChild(chip);
  }
}

function renderDirectPane(root, st) {
  renderDirectAccountSelect(root, st);
  renderDirectAttachments(root, st);

  const convListEl = root.querySelector('#dcConvList');
  const titleEl = root.querySelector('#dcStageTitle');
  const accountBadge = root.querySelector('#dcStageAccountBadge');
  const busyBadge = root.querySelector('#dcStageBusyBadge');
  const messagesEl = root.querySelector('#dcMessagesList');
  const sendBtn = root.querySelector('#dcSendBtn');
  const reasonEl = root.querySelector('#dcComposerReason');
  const liveAnnouncer = root.querySelector('#dcLiveAnnouncer');
  if (!convListEl || !messagesEl) return;

  const conversations = buildDirectConversations(st);
  const directSendState = isDirectSendReady(st, conversations);
  let selectedConvId = st.directChatConversationId;
  let promotedConvId = null;
  if (selectedConvId && String(selectedConvId).startsWith('job:')) {
    const pendingJobId = String(selectedConvId).slice(4);
    const matched = conversations.find((c) => c.jobIds && c.jobIds.has(pendingJobId));
    if (matched?.conversationId) {
      selectedConvId = matched.conversationId;
      promotedConvId = matched.conversationId;
    }
  }
  if (promotedConvId) {
    setState({ directChatConversationId: promotedConvId });
    lastDirectConvLoadedId = null;
    lastDirectConvLoadedRev = -1;
    void refreshDirectConversation(promotedConvId).then(() => {
      if (activeRoot === root && root.isConnected) {
        lastDirectConvFingerprint = '';
        renderDirectPane(root, getState());
      }
    });
  }
  const activeConvView =
    selectedConvId && st.directChatConversation?.conversationId === selectedConvId
      ? st.directChatConversation
      : null;

  const accounts = getDirectMuseAccounts(st);
  const accNameById = new Map(accounts.map((a) => [a.id, a.name]));

  const fp = JSON.stringify({
    selectedConvId,
    sendingDirect,
    directReady: directSendState.ready,
    directReason: directSendState.reason,
    convs: conversations.map((c) => [c.key, c.turnCount, c.latestJob?.state, c.updatedAt]),
    activeView: activeConvView
      ? {
          id: activeConvView.conversationId,
          busy: activeConvView.busy,
          turns: (activeConvView.turns || []).map((t) => [
            t.job?.id,
            t.job?.state,
            t.job?.resultText?.length || 0,
            t.job?.errorMessage || '',
            t.assets?.length || 0
          ])
        }
      : null
  });
  if (fp === lastDirectConvFingerprint) {
    return;
  }
  lastDirectConvFingerprint = fp;

  // Sidebar conversation list
  convListEl.innerHTML = '';
  if (conversations.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'gc-empty-inline';
    empty.textContent = 'No direct chats yet. Send a message to start a gateway conversation.';
    convListEl.appendChild(empty);
  } else {
    for (const conv of conversations) {
      const isSelected = Boolean(
        selectedConvId && (conv.conversationId === selectedConvId || conv.key === selectedConvId)
      );
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `gc-conv-row${isSelected ? ' is-active' : ''}`;
      btn.dataset.conversationId = conv.conversationId || conv.key;

      const top = document.createElement('span');
      top.className = 'gc-conv-title';
      top.textContent = conv.title || 'Direct Chat';

      const meta = document.createElement('span');
      meta.className = 'gc-conv-meta tabular-nums';
      const stMeta = DIRECT_JOB_STATE_META[conv.latestJob?.state] || {
        label: conv.latestJob?.state || 'Queued',
        cls: 'badge'
      };
      if (conv.latestJob?.state && conv.latestJob.state !== 'completed') {
        const badge = document.createElement('span');
        badge.className = stMeta.cls;
        badge.textContent = stMeta.label;
        meta.appendChild(badge);
      }
      const info = document.createElement('span');
      info.className = 'gc-group-counts';
      const alias = conv.accountId ? accNameById.get(conv.accountId) || conv.accountId : 'Auto';
      info.textContent = `${alias}, ${conv.turnCount} turn${conv.turnCount === 1 ? '' : 's'}`;
      meta.appendChild(info);

      btn.appendChild(top);
      btn.appendChild(meta);
      btn.addEventListener('click', async () => {
        const targetId = conv.conversationId || conv.key;
        forceDirectScrollToBottom = true;
        lastDirectConvLoadedId = null;
        lastDirectConvLoadedRev = -1;
        setState({ directChatConversationId: targetId });
        if (conv.conversationId) {
          await refreshDirectConversation(conv.conversationId);
        } else {
          const seq = nextSliceSeq('directChatConversation');
          commitSliceIfCurrent('directChatConversation', seq, null);
        }
        lastDirectConvFingerprint = '';
        renderDirectPane(root, getState());
      });
      convListEl.appendChild(btn);
    }
  }

  // Stage header
  const selectedEntry = conversations.find(
    (c) => selectedConvId && (c.conversationId === selectedConvId || c.key === selectedConvId)
  );
  if (titleEl) {
    titleEl.textContent = selectedEntry ? selectedEntry.title : 'New Direct Chat';
  }
  if (accountBadge) {
    const alias =
      activeConvView?.accountAlias ||
      (selectedEntry?.accountId ? accNameById.get(selectedEntry.accountId) || selectedEntry.accountId : null);
    if (alias) {
      accountBadge.hidden = false;
      accountBadge.removeAttribute('hidden');
      accountBadge.textContent = alias;
    } else {
      accountBadge.hidden = true;
      accountBadge.setAttribute('hidden', '');
    }
  }
  if (busyBadge) {
    const isBusy = Boolean(
      activeConvView?.busy || (selectedEntry && ACTIVE_DIRECT_STATES.has(selectedEntry.latestJob?.state))
    );
    busyBadge.hidden = !isBusy;
    if (isBusy) busyBadge.removeAttribute('hidden');
    else busyBadge.setAttribute('hidden', '');
  }
  if (reasonEl) {
    reasonEl.hidden = directSendState.ready;
    if (!directSendState.ready) {
      reasonEl.removeAttribute('hidden');
      reasonEl.textContent = directSendState.reason;
    } else {
      reasonEl.setAttribute('hidden', '');
      reasonEl.textContent = '';
    }
  }
  if (sendBtn) {
    const dcVal = String(root.querySelector('#dcComposerInput')?.value || '').trim();
    sendBtn.disabled = Boolean(
      sendingDirect || activeConvView?.busy || !directSendState.ready || !dcVal
    );
    sendBtn.title = directSendState.ready ? '' : directSendState.reason;
  }

  // Turns transcript (keyed patching + near-bottom scroll preservation)
  const turns = activeConvView?.turns
    ? activeConvView.turns
    : selectedEntry?.latestJob
      ? [{ job: selectedEntry.latestJob, assets: [] }]
      : [];

  const switchedConv = (selectedConvId || null) !== lastRenderedDirectConvId;
  const shouldScroll = forceDirectScrollToBottom || switchedConv || isNearBottom(messagesEl);
  lastRenderedDirectConvId = selectedConvId || null;
  forceDirectScrollToBottom = false;

  if (turns.length === 0) {
    messagesEl.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'gc-empty-card gc-empty-card--stage';
    const h = document.createElement('div');
    h.className = 'gc-empty-title';
    h.textContent = 'Start a Direct Chat';
    const p = document.createElement('p');
    p.className = 'gc-empty-desc';
    p.textContent = 'Send a message to one Muse account with optional file attachments.';
    empty.appendChild(h);
    empty.appendChild(p);
    messagesEl.appendChild(empty);
    return;
  }

  const existingByKey = new Map();
  for (const child of Array.from(messagesEl.childNodes)) {
    const k = child?.dataset?.turnKey;
    if (k) {
      existingByKey.set(k, child);
    }
  }
  const nextNodes = [];

  for (const turn of turns) {
    const job = turn.job;
    if (!job) continue;

    // User turn card
    const uKey = `u:${job.id}`;
    const uSig = JSON.stringify([job.prompt || '', job.createdAt || 0]);
    let userCard = existingByKey.get(uKey);
    if (!userCard || userCard._turnSig !== uSig) {
      if (!userCard) {
        userCard = document.createElement('article');
        userCard.dataset.turnKey = uKey;
      } else {
        userCard.innerHTML = '';
      }
      userCard.className = 'gc-msg-card gc-msg-card--user';
      userCard._turnSig = uSig;

      const uHead = document.createElement('div');
      uHead.className = 'gc-msg-head';
      const uLeft = document.createElement('div');
      uLeft.className = 'gc-msg-meta';
      const uSender = document.createElement('span');
      uSender.className = 'gc-msg-sender';
      uSender.textContent = 'You';
      uLeft.appendChild(uSender);
      const uTime = document.createElement('span');
      uTime.className = 'gc-msg-time tabular-nums';
      uTime.textContent = formatTime(job.createdAt);
      uHead.appendChild(uLeft);
      uHead.appendChild(uTime);
      const uBody = document.createElement('div');
      uBody.className = 'gc-msg-body';
      renderMarkdownInto(uBody, job.prompt || '', {
        dark: true,
        onOpenLink: (href) => void openExternalUrl(href)
      });
      userCard.appendChild(uHead);
      userCard.appendChild(uBody);
    }
    nextNodes.push(userCard);

    // Assistant reply card
    const aKey = `a:${job.id}`;
    const senderLabel =
      activeConvView?.accountAlias ||
      (job.accountId ? accNameById.get(job.accountId) || job.accountId : 'Muse');
    const turnAssets = Array.isArray(turn.assets) ? turn.assets : [];
    const aSig = JSON.stringify([
      senderLabel,
      job.state || '',
      job.resultText || '',
      job.errorMessage || '',
      turnAssets.map((a) => [a.id, a.filename || ''])
    ]);
    let aiCard = existingByKey.get(aKey);
    if (!aiCard || aiCard._turnSig !== aSig) {
      if (!aiCard) {
        aiCard = document.createElement('article');
        aiCard.dataset.turnKey = aKey;
        aiCard.dataset.jobId = job.id;
      } else {
        aiCard.innerHTML = '';
      }
      aiCard.className = 'gc-msg-card gc-msg-card--assistant';
      aiCard._turnSig = aSig;

      const aHead = document.createElement('div');
      aHead.className = 'gc-msg-head';
      const aLeft = document.createElement('div');
      aLeft.className = 'gc-msg-meta';
      const aSender = document.createElement('span');
      aSender.className = 'gc-msg-sender';
      aSender.textContent = senderLabel;
      aLeft.appendChild(aSender);

      const stMeta = DIRECT_JOB_STATE_META[job.state] || { label: formatBadgeTitleCase(job.state || 'Queued'), cls: 'badge' };
      if (job.state && job.state !== 'completed') {
        const stBadge = document.createElement('span');
        stBadge.className = stMeta.cls;
        stBadge.textContent = stMeta.label;
        aLeft.appendChild(stBadge);
      }

      const aRight = document.createElement('div');
      aRight.className = 'gc-msg-actions';
      if (ACTIVE_DIRECT_STATES.has(job.state)) {
        const cancelJobBtn = document.createElement('button');
        cancelJobBtn.type = 'button';
        cancelJobBtn.className = 'btn btn--danger-quiet btn--sm';
        cancelJobBtn.textContent = 'Cancel';
        cancelJobBtn.addEventListener('click', async () => {
          try {
            await studioApi.cancelJob(job.id, { stopRemote: true });
            showToast('Chat turn cancelled.', 'info');
            lastDirectConvLoadedId = null;
            lastDirectConvLoadedRev = -1;
            const [snap] = await Promise.all([
              studioApi.getSnapshot().catch(() => null),
              refreshDirectJobs()
            ]);
            if (snap) {
              const seq = nextSliceSeq('studioSnapshot');
              commitSliceIfCurrent('studioSnapshot', seq, snap);
            }
            if (selectedConvId && !String(selectedConvId).startsWith('job:')) {
              await refreshDirectConversation(selectedConvId);
            }
            lastDirectConvFingerprint = '';
            renderDirectPane(root, getState());
          } catch (err) {
            showToast(formatIpcError(err, 'Failed to cancel chat turn.'), 'err');
          }
        });
        aRight.appendChild(cancelJobBtn);
      } else if (job.state === 'failed') {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'btn btn--sm btn--ghost';
        retryBtn.textContent = 'Retry';
        retryBtn.addEventListener('click', async () => {
          try {
            await studioApi.retryJob(job.id);
            showToast('Retrying chat turn\u2026', 'info');
            lastDirectConvLoadedId = null;
            lastDirectConvLoadedRev = -1;
            const [snap] = await Promise.all([
              studioApi.getSnapshot().catch(() => null),
              refreshDirectJobs()
            ]);
            if (snap) {
              const seq = nextSliceSeq('studioSnapshot');
              commitSliceIfCurrent('studioSnapshot', seq, snap);
            }
            if (selectedConvId && !String(selectedConvId).startsWith('job:')) {
              await refreshDirectConversation(selectedConvId);
            }
            lastDirectConvFingerprint = '';
            renderDirectPane(root, getState());
          } catch (err) {
            showToast(formatIpcError(err, 'Failed to retry chat turn.'), 'err');
          }
        });
        aRight.appendChild(retryBtn);
      }

      aHead.appendChild(aLeft);
      aHead.appendChild(aRight);
      aiCard.appendChild(aHead);

      const aBody = document.createElement('div');
      aBody.className = 'gc-msg-body';
      if (job.resultText) {
        renderMarkdownInto(aBody, job.resultText, {
          dark: true,
          onOpenLink: (href) => void openExternalUrl(href)
        });
      } else if (ACTIVE_DIRECT_STATES.has(job.state)) {
        const pending = document.createElement('span');
        pending.className = 'gc-msg-pending';
        pending.textContent = `${stMeta.label}\u2026`;
        aBody.appendChild(pending);
      } else if (!job.errorMessage) {
        const emptyText = document.createElement('span');
        emptyText.className = 'gc-msg-pending';
        emptyText.textContent = 'No text response returned.';
        aBody.appendChild(emptyText);
      }
      aiCard.appendChild(aBody);

      if (job.errorMessage) {
        const errEl = document.createElement('div');
        errEl.className = 'gc-msg-error';
        errEl.textContent = job.errorMessage;
        aiCard.appendChild(errEl);
      }

      if (turnAssets.length > 0) {
        const assetBar = document.createElement('div');
        assetBar.className = 'gc-turn-assets';
        for (const asset of turnAssets) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'btn btn--sm btn--ghost';
          chip.innerHTML = `${ICONS.fileText} <span></span>`;
          chip.querySelector('span').textContent = asset.filename || asset.id;
          chip.addEventListener('click', () => {
            void studioApi.openAssetFile(asset.id).catch((err) => {
              showToast(formatIpcError(err, 'Unable to open file.'), 'err');
            });
          });
          assetBar.appendChild(chip);
        }
        aiCard.appendChild(assetBar);
      }
    }
    nextNodes.push(aiCard);
  }

  reconcileKeyedChildren(messagesEl, nextNodes);

  if (liveAnnouncer && turns.length > 0) {
    const lastTurn = turns[turns.length - 1]?.job;
    if (lastTurn) {
      const dKey = `${selectedConvId || ''}:${lastTurn.id}:${lastTurn.state || ''}:${lastTurn.resultText?.length || 0}`;
      if (dKey !== lastAnnouncedDirectKey) {
        lastAnnouncedDirectKey = dKey;
        const snippet = String(lastTurn.resultText || lastTurn.errorMessage || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        const stateText = DIRECT_JOB_STATE_META[lastTurn.state]?.label || lastTurn.state || '';
        liveAnnouncer.textContent = snippet ? `Muse (${stateText}): ${snippet}` : `Muse: ${stateText}`;
      }
    }
  }

  if (shouldScroll) {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
}

// ------------------------------------------------------------------ Page Entry & Live Patch

export function patchGroupChatLive(st = getState()) {
  if (!activeRoot || !activeRoot.isConnected) {
    return false;
  }
  const activeTab = st.groupChatTab === 'direct' ? 'direct' : 'groups';

  for (const tabBtn of activeRoot.querySelectorAll('[data-gc-tab]')) {
    const isActive = tabBtn.dataset.gcTab === activeTab;
    tabBtn.classList.toggle('active', isActive);
    tabBtn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    tabBtn.tabIndex = isActive ? 0 : -1;
  }
  for (const pane of activeRoot.querySelectorAll('[data-gc-pane]')) {
    const isActive = pane.dataset.gcPane === activeTab;
    pane.classList.toggle('is-active', isActive);
    pane.hidden = !isActive;
    if (isActive) pane.removeAttribute('hidden');
    else pane.setAttribute('hidden', '');
  }

  if (activeTab === 'groups') {
    renderGroupSidebar(activeRoot, st);
    renderGroupStage(activeRoot, st);
  } else {
    renderDirectPane(activeRoot, st);
    const snapRev = Number(st.studioSnapshot?.rev ?? -1);
    if (hasServerDirectJobQuery() && (directChatJobs === null || snapRev !== lastDirectJobsRev)) {
      void refreshDirectJobs().then(() => {
        if (activeRoot && activeRoot.isConnected && getState().groupChatTab === 'direct') {
          lastDirectConvFingerprint = '';
          renderDirectPane(activeRoot, getState());
        }
      });
    }
    const convId = st.directChatConversationId;
    if (
      convId &&
      !String(convId).startsWith('job:') &&
      (convId !== lastDirectConvLoadedId || snapRev !== lastDirectConvLoadedRev)
    ) {
      lastDirectConvLoadedId = convId;
      lastDirectConvLoadedRev = snapRev;
      void refreshDirectConversation(convId).then(() => {
        if (activeRoot && activeRoot.isConnected && getState().groupChatTab === 'direct') {
          renderDirectPane(activeRoot, getState());
        }
      });
    }
  }
  return true;
}

export function renderGroupChatPage(container, initialState = getState()) {
  lastGroupListFingerprint = '';
  lastGroupMessagesFingerprint = '';
  lastDirectConvFingerprint = '';
  lastDirectAccountFingerprint = '';
  directChatJobs = null;
  lastDirectJobsRev = -1;
  lastDirectConvLoadedId = null;
  lastDirectConvLoadedRev = -1;
  lastRenderedGroupId = null;
  forceGroupScrollToBottom = true;
  lastRenderedDirectConvId = null;
  forceDirectScrollToBottom = true;
  lastAnnouncedGroupKey = '';
  lastAnnouncedDirectKey = '';
  groupEditorInFlight = false;

  const activeTab = initialState.groupChatTab === 'direct' ? 'direct' : 'groups';

  const shell = document.createElement('div');
  shell.className = 'gc-shell';
  shell.innerHTML = `
    <h1 class="sr-only">Group Chat</h1>
    <div class="rc-settings-topbar gc-topbar">
      <div class="rc-settings-tabs" role="tablist" aria-label="Chat workspace">
        ${GROUPCHAT_TABS.map(
          (t) => `
            <button
              type="button"
              id="gcTab_${t.id}"
              class="rc-settings-tab-btn${activeTab === t.id ? ' active' : ''}"
              role="tab"
              aria-controls="gcPane_${t.id}"
              aria-selected="${activeTab === t.id ? 'true' : 'false'}"
              tabindex="${activeTab === t.id ? '0' : '-1'}"
              data-gc-tab="${t.id}"
            >
              ${t.id === 'groups' ? ICONS.group : ICONS.message}
              <span>${t.label}</span>
            </button>
          `
        ).join('')}
      </div>
    </div>

    <div class="gc-body">
      <section class="gc-pane${activeTab === 'groups' ? ' is-active' : ''}" id="gcPane_groups" role="tabpanel" aria-labelledby="gcTab_groups" data-gc-pane="groups"${activeTab === 'groups' ? '' : ' hidden'}>
        <div class="gc-split">
          <aside class="gc-sidebar" aria-label="Group chats">
            <div class="gc-sidebar-head">
              <div class="gc-search-wrap">
                <span class="gc-search-icon" aria-hidden="true">${ICONS.search}</span>
                <input
                  type="text"
                  class="field-input gc-search-input"
                  id="gcGroupSearch"
                  autocomplete="off"
                  placeholder="Search groups"
                  aria-label="Search groups"
                />
              </div>
              <button type="button" class="btn btn--accent-soft btn--sm" id="gcNewGroupBtn">
                ${ICONS.plus} New Group
              </button>
            </div>
            <div class="gc-group-list" id="gcGroupList"></div>
            <div class="gc-pagination-dock" id="gcGroupPagination" hidden></div>
          </aside>

          <div class="gc-stage">
            <div class="gc-stage-empty" id="gcStageEmpty">
              <div class="gc-empty-card gc-empty-card--stage">
                <div class="gc-empty-title">Multi-Account Group Chat</div>
                <p class="gc-empty-desc">Select a group on the left or create a new room to orchestrate Muse accounts, OpenAI providers, and local CLIs.</p>
                <button type="button" class="btn btn--primary btn--sm" id="gcStageNewGroupBtn">${ICONS.plus} New Group</button>
              </div>
            </div>

            <div class="gc-stage-active" id="gcStageActive" hidden>
              <header class="gc-stage-header">
                <div class="gc-stage-title-wrap">
                  <h2 class="gc-stage-title" id="gcStageTitle"></h2>
                  <span class="badge" id="gcStageModeBadge"></span>
                  <span class="gc-readiness-pill tabular-nums" id="gcStageReadiness">
                    <span class="status-dot status-dot--ok" id="gcStageReadyDot" aria-hidden="true"></span>
                    <span id="gcStageReadyText"></span>
                  </span>
                  <span class="badge badge--warn" id="gcStageRunningBadge" hidden>Running</span>
                </div>
                <div class="gc-stage-actions">
                  <button type="button" class="btn btn--sm" id="gcExportPngBtn">${ICONS.image} Export PNG</button>
                  <button type="button" class="btn btn--sm" id="gcEditGroupBtn">${ICONS.edit} Edit</button>
                  <button type="button" class="btn btn--sm btn--danger-quiet" id="gcDeleteGroupBtn">${ICONS.trash} Delete</button>
                </div>
              </header>

              <div class="studio-inline-alert gc-alert" id="gcReadinessAlert" role="alert" hidden></div>

              <div class="gc-messages" id="gcMessagesList"></div>
              <div class="sr-only" id="gcLiveAnnouncer" aria-live="polite" aria-atomic="true"></div>

              <div class="gc-composer">
                <div class="gc-quote-chip" id="gcQuoteChip" hidden>
                  <span class="gc-quote-chip-icon" aria-hidden="true">${ICONS.quote}</span>
                  <span class="gc-quote-chip-text" id="gcQuoteChipText"></span>
                  <button type="button" class="gc-quote-clear" id="gcQuoteClearBtn" aria-label="Clear quote" title="Clear quote">${ICONS.close}</button>
                </div>
                <div class="gc-mention-bar" id="gcMentionBar"></div>
                <textarea
                  class="field-textarea gc-composer-input"
                  id="gcComposerInput"
                  rows="3"
                  placeholder="Ask the group"
                  aria-label="Group message"
                ></textarea>
                <div class="gc-composer-footer">
                  <div class="gc-composer-left">
                    <span class="gc-hint-text">Ctrl+Enter to send</span>
                    <span class="gc-composer-reason" id="gcComposerReason" role="status" hidden></span>
                  </div>
                  <div class="gc-composer-actions">
                    <button type="button" class="btn btn--danger-quiet btn--sm" id="gcCancelBtn" hidden>${ICONS.stop} Cancel</button>
                    <button type="button" class="btn btn--primary btn--sm" id="gcSendBtn" disabled>${ICONS.send} Send</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="gc-pane${activeTab === 'direct' ? ' is-active' : ''}" id="gcPane_direct" role="tabpanel" aria-labelledby="gcTab_direct" data-gc-pane="direct"${activeTab === 'direct' ? '' : ' hidden'}>
        <div class="gc-split">
          <aside class="gc-sidebar" aria-label="Direct conversations">
            <div class="gc-sidebar-head gc-sidebar-head--direct">
              <button type="button" class="btn btn--accent-soft btn--sm gc-full-btn" id="dcNewChatBtn">
                ${ICONS.plus} New Direct Chat
              </button>
              <div class="field-group gc-direct-account-field">
                <label class="field-label" for="dcAccountSelect">Account</label>
                <select class="field-select rj-select" id="dcAccountSelect"></select>
              </div>
              <div class="studio-inline-alert gc-alert gc-alert--compact" id="dcReadinessAlert" role="alert" hidden></div>
            </div>
            <div class="gc-group-list" id="dcConvList"></div>
          </aside>

          <div class="gc-stage">
            <header class="gc-stage-header">
              <div class="gc-stage-title-wrap">
                <h2 class="gc-stage-title" id="dcStageTitle">New Direct Chat</h2>
                <span class="badge" id="dcStageAccountBadge" hidden></span>
                <span class="badge badge--warn" id="dcStageBusyBadge" hidden>Active</span>
              </div>
              <div class="gc-stage-actions">
                <button type="button" class="btn btn--sm btn--icon" id="dcRefreshBtn" aria-label="Refresh conversation" title="Refresh conversation">${ICONS.reload}</button>
              </div>
            </header>

            <div class="gc-messages" id="dcMessagesList"></div>
            <div class="sr-only" id="dcLiveAnnouncer" aria-live="polite" aria-atomic="true"></div>

            <div class="gc-composer">
              <div class="gc-attach-list" id="dcAttachList" hidden></div>
              <textarea
                class="field-textarea gc-composer-input"
                id="dcComposerInput"
                rows="3"
                placeholder="Send a direct message to Muse"
                aria-label="Direct chat message"
              ></textarea>
              <div class="gc-composer-footer">
                <div class="gc-composer-left">
                  <button type="button" class="btn btn--sm" id="dcAttachBtn">${ICONS.paperclip} Attach File</button>
                  <span class="gc-hint-text">PDF, CSV, MD, JSON, TXT (Ctrl+Enter to send)</span>
                  <span class="gc-composer-reason" id="dcComposerReason" role="status" hidden></span>
                </div>
                <div class="gc-composer-actions">
                  <button type="button" class="btn btn--primary btn--sm" id="dcSendBtn" disabled>${ICONS.send} Send</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  `;

  container.appendChild(shell);
  activeRoot = shell;

  // Tab switching + roving keyboard arrows
  const tabBtns = Array.from(shell.querySelectorAll('[data-gc-tab]'));
  const switchTab = (nextTab) => {
    const normalized = nextTab === 'direct' ? 'direct' : 'groups';
    if (getState().groupChatTab === normalized) return;
    setState({ groupChatTab: normalized });
    const pane = shell.querySelector(`[data-gc-pane="${normalized}"]`);
    if (pane) {
      pane.classList.remove('is-tab-entering');
      pane.classList.add('is-tab-entering');
      setTimeout(() => pane.classList.remove('is-tab-entering'), 220);
    }
    lastDirectConvFingerprint = '';
    lastGroupListFingerprint = '';
    lastGroupMessagesFingerprint = '';
    patchGroupChatLive(getState());
  };

  tabBtns.forEach((btn, idx) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.gcTab));
    btn.addEventListener('keydown', (evt) => {
      let nextIdx = -1;
      if (evt.key === 'ArrowRight') nextIdx = (idx + 1) % tabBtns.length;
      else if (evt.key === 'ArrowLeft') nextIdx = (idx - 1 + tabBtns.length) % tabBtns.length;
      else if (evt.key === 'Home') nextIdx = 0;
      else if (evt.key === 'End') nextIdx = tabBtns.length - 1;
      if (nextIdx !== -1) {
        evt.preventDefault();
        const target = tabBtns[nextIdx];
        target?.focus();
        switchTab(target?.dataset.gcTab);
      }
    });
  });

  // Group Chat controls
  const searchInput = shell.querySelector('#gcGroupSearch');
  if (searchInput) {
    searchInput.value = initialState.groupChatSearch || '';
    searchInput.addEventListener('input', () => {
      setState({ groupChatSearch: searchInput.value, groupChatPage: 1 });
      lastGroupListFingerprint = '';
      renderGroupSidebar(shell, getState());
    });
  }

  shell.querySelector('#gcNewGroupBtn')?.addEventListener('click', () => void openGroupEditorModal(null));
  shell.querySelector('#gcStageNewGroupBtn')?.addEventListener('click', () => void openGroupEditorModal(null));
  shell.querySelector('#gcEditGroupBtn')?.addEventListener('click', () => {
    const detail = getState().groupChatDetail;
    if (detail) void openGroupEditorModal(detail);
  });
  shell.querySelector('#gcDeleteGroupBtn')?.addEventListener('click', () => {
    const detail = getState().groupChatDetail;
    if (detail) openDeleteGroupModal(detail);
  });

  shell.querySelector('#gcQuoteClearBtn')?.addEventListener('click', () => {
    quoteMessage = null;
    syncQuoteChip(shell);
  });

  // Export PNG (2x Retina Canvas share card with redactSensitiveText)
  const exportBtn = shell.querySelector('#gcExportPngBtn');
  exportBtn?.addEventListener('click', async () => {
    const detail = getState().groupChatDetail;
    if (!detail || exportingPng) return;
    exportingPng = true;
    exportBtn.disabled = true;
    try {
      const rendered = renderGroupShareCardPng(detail, { scope: 'all', redact: true });
      const res = await groupChatApi.savePng({ groupId: detail.id, dataUrl: rendered.dataUrl });
      if (res && !res.canceled) {
        const suffix = rendered.truncated ? ' (long transcript truncated to height cap)' : '';
        showToast(`Exported PNG share card${suffix}.`, 'ok');
      }
    } catch (err) {
      showToast(formatIpcError(err, 'Failed to export PNG share card.'), 'err');
    } finally {
      exportingPng = false;
      renderGroupStage(shell, getState());
    }
  });

  // Send & Cancel Group Chat message
  const gcComposer = shell.querySelector('#gcComposerInput');
  const sendGroupMessage = async () => {
    const stNow = getState();
    const detail = stNow.groupChatDetail;
    if (!detail?.id || detail.running || sendingGroup) return;
    const readiness = summarizeGroupReadiness(detail, stNow.groupChatCandidates);
    if (readiness.ready <= 0) {
      showToast('No ready members in this group. Connect a VPN/proxy, configure an OpenAI provider, or verify CLI availability.', 'warn');
      return;
    }
    const text = String(gcComposer?.value || '').trim();
    if (!text) return;
    sendingGroup = true;
    forceGroupScrollToBottom = true;
    renderGroupStage(shell, getState());
    try {
      const mentions = extractExplicitMentions(text, detail.members);
      const quoteId = quoteMessage?.groupId === detail.id ? quoteMessage.id : null;
      await groupChatApi.send({
        groupId: detail.id,
        text,
        mentions: mentions.length > 0 ? mentions : undefined,
        quoteMessageId: quoteId
      });
      if (gcComposer) gcComposer.value = '';
      quoteMessage = null;
      syncQuoteChip(shell);
      await refreshGroupChatState({ groupId: detail.id });
      patchGroupChatLive(getState());
    } catch (err) {
      showToast(formatIpcError(err, 'Failed to send group message.'), 'err');
    } finally {
      sendingGroup = false;
      if (activeRoot === shell && shell.isConnected) {
        renderGroupStage(shell, getState());
      }
    }
  };

  shell.querySelector('#gcSendBtn')?.addEventListener('click', () => void sendGroupMessage());
  gcComposer?.addEventListener('input', () => {
    const stNow = getState();
    const detail = stNow.groupChatDetail;
    const hasReady = summarizeGroupReadiness(detail, stNow.groupChatCandidates).ready > 0;
    const btn = shell.querySelector('#gcSendBtn');
    if (btn) {
      btn.disabled = Boolean(
        detail?.running || sendingGroup || !hasReady || !String(gcComposer.value || '').trim()
      );
    }
  });
  gcComposer?.addEventListener('keydown', (evt) => {
    if (evt.isComposing || evt.keyCode === 229) return;
    if ((evt.ctrlKey || evt.metaKey) && evt.key === 'Enter') {
      evt.preventDefault();
      void sendGroupMessage();
    }
  });

  shell.querySelector('#gcCancelBtn')?.addEventListener('click', async () => {
    const detail = getState().groupChatDetail;
    if (!detail?.id) return;
    try {
      await groupChatApi.cancel(detail.id);
      showToast('Cancelled active group run.', 'info');
      await refreshGroupChatState({ groupId: detail.id });
      patchGroupChatLive(getState());
    } catch (err) {
      showToast(formatIpcError(err, 'Failed to cancel run.'), 'err');
    }
  });

  // Direct Chat controls
  const dcAccountSelect = shell.querySelector('#dcAccountSelect');
  if (dcAccountSelect) {
    CustomSelect.enhance(dcAccountSelect, {
      overlay: true,
      onOpenChange: overlayHook
    });
    dcAccountSelect.addEventListener('change', () => {
      setState({ directChatAccountPref: dcAccountSelect.value || 'auto' });
      lastDirectConvFingerprint = '';
      renderDirectPane(shell, getState());
    });
  }

  shell.querySelector('#dcNewChatBtn')?.addEventListener('click', () => {
    forceDirectScrollToBottom = true;
    lastDirectConvLoadedId = null;
    lastDirectConvLoadedRev = -1;
    setState({ directChatConversationId: null, directChatConversation: null });
    lastDirectAccountFingerprint = '';
    lastDirectConvFingerprint = '';
    renderDirectPane(shell, getState());
    shell.querySelector('#dcComposerInput')?.focus();
  });

  shell.querySelector('#dcRefreshBtn')?.addEventListener('click', async () => {
    try {
      lastDirectConvLoadedId = null;
      lastDirectConvLoadedRev = -1;
      const [snap] = await Promise.all([
        studioApi.getSnapshot(),
        refreshDirectJobs()
      ]);
      const seq = nextSliceSeq('studioSnapshot');
      commitSliceIfCurrent('studioSnapshot', seq, snap);
      const convId = getState().directChatConversationId;
      if (convId && !String(convId).startsWith('job:')) {
        await refreshDirectConversation(convId);
      }
      lastDirectConvFingerprint = '';
      renderDirectPane(shell, getState());
    } catch (err) {
      showToast(formatIpcError(err, 'Failed to refresh conversation.'), 'err');
    }
  });

  shell.querySelector('#dcAttachBtn')?.addEventListener('click', async () => {
    try {
      const picked = await studioApi.pickChatAttachment();
      if (!picked || !picked.id) return;
      const cur = Array.isArray(getState().directChatAttachments)
        ? getState().directChatAttachments
        : [];
      if (cur.some((a) => a.id === picked.id)) return;
      setState({ directChatAttachments: [...cur, picked] });
      renderDirectAttachments(shell, getState());
    } catch (err) {
      showToast(formatIpcError(err, 'Failed to attach file.'), 'err');
    }
  });

  const dcComposer = shell.querySelector('#dcComposerInput');
  const sendDirectMessage = async () => {
    if (sendingDirect) return;
    const cur = getState();
    const conversations = buildDirectConversations(cur);
    const sendState = isDirectSendReady(cur, conversations);
    if (!sendState.ready) {
      showToast(sendState.reason || 'No ready Muse accounts available.', 'warn');
      return;
    }
    const prompt = String(dcComposer?.value || '').trim();
    if (!prompt) return;
    sendingDirect = true;
    forceDirectScrollToBottom = true;
    renderDirectPane(shell, getState());
    try {
      const atts = Array.isArray(cur.directChatAttachments) ? cur.directChatAttachments : [];
      let convId =
        cur.directChatConversationId && !String(cur.directChatConversationId).startsWith('job:')
          ? cur.directChatConversationId
          : null;
      let pendingJobAccountId = null;
      if (!convId && cur.directChatConversationId && String(cur.directChatConversationId).startsWith('job:')) {
        const pendingJobId = String(cur.directChatConversationId).slice(4);
        const matched = conversations.find(
          (c) => c.key === cur.directChatConversationId || (c.jobIds && c.jobIds.has(pendingJobId))
        );
        if (matched?.conversationId) {
          convId = matched.conversationId;
        }
        pendingJobAccountId =
          matched?.accountId ||
          matched?.latestJob?.accountId ||
          matched?.latestJob?.boundAccountId ||
          null;
      }
      const existingConvEntry = convId
        ? conversations.find((c) => c.conversationId === convId)
        : null;
      const existingAccountId =
        (cur.directChatConversation?.conversationId === convId
          ? cur.directChatConversation.accountId
          : null) ||
        existingConvEntry?.accountId ||
        pendingJobAccountId ||
        null;
      const accountPref =
        convId || pendingJobAccountId
          ? existingAccountId || 'auto'
          : cur.directChatAccountPref || 'auto';

      const created = await studioApi.createChatJob({
        prompt,
        referenceIds: atts.map((a) => a.id),
        accountPref,
        conversationId: convId
      });
      const createdJob =
        created && typeof created === 'object' ? created.job || created : null;
      const jobId =
        typeof created === 'string'
          ? created
          : typeof createdJob?.id === 'string'
            ? createdJob.id
            : null;
      const createdConvId =
        typeof createdJob?.conversationId === 'string' && createdJob.conversationId
          ? createdJob.conversationId
          : null;
      const nextConvId = convId || createdConvId || (jobId ? `job:${jobId}` : null);
      if (dcComposer) dcComposer.value = '';
      lastDirectConvLoadedId = null;
      lastDirectConvLoadedRev = -1;
      setState({
        directChatAttachments: [],
        directChatConversationId: nextConvId
      });
      const [snap] = await Promise.all([
        studioApi.getSnapshot().catch(() => null),
        refreshDirectJobs()
      ]);
      if (snap) {
        const seq = nextSliceSeq('studioSnapshot');
        commitSliceIfCurrent('studioSnapshot', seq, snap);
      }
      const refreshId = convId || createdConvId;
      if (refreshId) {
        await refreshDirectConversation(refreshId);
      }
      lastDirectAccountFingerprint = '';
      lastDirectConvFingerprint = '';
      renderDirectPane(shell, getState());
    } catch (err) {
      showToast(formatIpcError(err, 'Failed to send direct chat message.'), 'err');
    } finally {
      sendingDirect = false;
      if (activeRoot === shell && shell.isConnected) {
        lastDirectConvFingerprint = '';
        renderDirectPane(shell, getState());
      }
    }
  };

  shell.querySelector('#dcSendBtn')?.addEventListener('click', () => void sendDirectMessage());
  dcComposer?.addEventListener('input', () => {
    const stNow = getState();
    const btn = shell.querySelector('#dcSendBtn');
    const busy = Boolean(stNow.directChatConversation?.busy);
    const ready = isDirectSendReady(stNow).ready;
    if (btn) {
      btn.disabled = Boolean(
        sendingDirect || busy || !ready || !String(dcComposer.value || '').trim()
      );
    }
  });
  dcComposer?.addEventListener('keydown', (evt) => {
    if (evt.isComposing || evt.keyCode === 229) return;
    if ((evt.ctrlKey || evt.metaKey) && evt.key === 'Enter') {
      evt.preventDefault();
      void sendDirectMessage();
    }
  });

  // Initial synchronous hydrate + background IPC refresh
  patchGroupChatLive(initialState);
  void Promise.all([
    refreshGroupChatState({ includeTemplates: true, includeCandidates: true }),
    studioApi
      .getSnapshot()
      .then((snap) => {
        if (snap) {
          const seq = nextSliceSeq('studioSnapshot');
          commitSliceIfCurrent('studioSnapshot', seq, snap);
        }
      })
      .catch(() => undefined)
  ]).then(() => {
    if (activeRoot === shell && shell.isConnected) {
      lastGroupListFingerprint = '';
      lastDirectAccountFingerprint = '';
      lastDirectConvFingerprint = '';
      patchGroupChatLive(getState());
    }
  });

  return () => {
    destroyPaginationBar(shell.querySelector('#gcGroupPagination'));
    CustomSelect.destroyAll(shell);
    directChatJobs = null;
    lastDirectJobsRev = -1;
    lastDirectConvLoadedId = null;
    lastDirectConvLoadedRev = -1;
    groupEditorInFlight = false;
    if (activeRoot === shell) {
      activeRoot = null;
    }
  };
}
