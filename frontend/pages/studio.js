import { enhanceNumberStepper, syncStepper } from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal, openInfoModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_PAGE_SIZE_OPTIONS,
  destroyPaginationBar,
  mountPaginationBar,
  paginateItems
} from '../components/pagination.js';
import { showToast } from '../components/toast.js';
import { navigateTo, setModalOverlayDelta } from '../router.js';
import { emptyStudioSnapshot, formatIpcError, studioApi } from '../services/ipc_bridge.js';
import {
  commitSliceIfCurrent,
  getState,
  nextSliceSeq,
  setState
} from '../state.js';

function requireStudioBridgeFn(name) {
  const fn = globalThis.rjMusmul?.studio?.[name];
  if (typeof fn !== 'function') {
    throw new Error('Desktop backend is unavailable.');
  }
  return fn;
}

if (typeof studioApi.deleteJob !== 'function') {
  studioApi.deleteJob = (jobId) => requireStudioBridgeFn('deleteJob')(jobId);
}
if (typeof studioApi.clearFinishedJobs !== 'function') {
  studioApi.clearFinishedJobs = () => requireStudioBridgeFn('clearFinishedJobs')();
}
if (typeof studioApi.deleteBatch !== 'function') {
  studioApi.deleteBatch = (batchId) => requireStudioBridgeFn('deleteBatch')(batchId);
}

const JOB_STATE_META = {
  queued: {
    label: 'Queued',
    badge: 'badge',
    dotBadge: 'status-dot-badge status-dot-badge--neutral'
  },
  held: {
    label: 'Held',
    badge: 'badge',
    dotBadge: 'status-dot-badge status-dot-badge--neutral'
  },
  waiting_account: {
    label: 'Waiting account',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  retry_wait: {
    label: 'Waiting to retry',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  cooldown: {
    label: 'Cooldown',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  preparing: {
    label: 'Preparing',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  submitting: {
    label: 'Submitting',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  submitted: {
    label: 'Generating',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  generating: {
    label: 'Generating',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  downloading: {
    label: 'Downloading',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  download_retry: {
    label: 'Retrying download',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  reconciling: {
    label: 'Reconciling',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  completed: {
    label: 'Completed',
    badge: 'badge badge--ok',
    dotBadge: 'status-dot-badge status-dot-badge--green'
  },
  failed: {
    label: 'Failed',
    badge: 'badge badge--err',
    dotBadge: 'status-dot-badge status-dot-badge--red'
  },
  needs_review: {
    label: 'Needs review',
    badge: 'badge badge--err',
    dotBadge: 'status-dot-badge status-dot-badge--red'
  },
  cancelled: {
    label: 'Cancelled',
    badge: 'badge',
    dotBadge: 'status-dot-badge status-dot-badge--neutral'
  }
};

const BATCH_STATE_META = {
  draft: {
    label: 'Draft',
    badge: 'badge',
    dotBadge: 'status-dot-badge status-dot-badge--neutral'
  },
  running: {
    label: 'Running',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  paused: {
    label: 'Paused',
    badge: 'badge badge--warn',
    dotBadge: 'status-dot-badge status-dot-badge--amber'
  },
  completed: {
    label: 'Completed',
    badge: 'badge badge--ok',
    dotBadge: 'status-dot-badge status-dot-badge--green'
  },
  failed: {
    label: 'Failed',
    badge: 'badge badge--err',
    dotBadge: 'status-dot-badge status-dot-badge--red'
  },
  cancelled: {
    label: 'Cancelled',
    badge: 'badge',
    dotBadge: 'status-dot-badge status-dot-badge--neutral'
  }
};

const CHAIN_STATE_META = {
  running: { label: 'Running', badge: 'badge badge--warn' },
  waiting: { label: 'Waiting', badge: 'badge badge--warn' },
  needs_review: { label: 'Needs review', badge: 'badge badge--err' },
  completed: { label: 'Completed', badge: 'badge badge--ok' },
  stopped: { label: 'Stopped', badge: 'badge badge--err' },
  cancelled: { label: 'Cancelled', badge: 'badge' }
};

const RUNNING_JOB_STATES = new Set([
  'preparing',
  'submitting',
  'submitted',
  'generating',
  'downloading'
]);

const ROW_BORDER_GLOW_HTML =
  '<svg class="border-glow-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">' +
  '<rect class="glow-outline glow-blur" x="0.5" y="0.5" width="99" height="99" rx="4" ry="4" pathLength="100"></rect>' +
  '<rect class="glow-outline glow-sharp" x="0.5" y="0.5" width="99" height="99" rx="4" ry="4" pathLength="100"></rect>' +
  '</svg>';

const ACTIVE_JOB_STATES = new Set([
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

const STOP_REMOTE_JOB_STATES = new Set([
  'preparing',
  'submitting',
  'submitted',
  'generating',
  'downloading',
  'reconciling'
]);

const PRIORITIZE_JOB_STATES = new Set([
  'queued',
  'held',
  'waiting_account',
  'cooldown'
]);

const COOLDOWN_JOB_STATES = new Set(['retry_wait', 'cooldown']);
const FINISHED_JOB_STATES = new Set(['completed', 'failed', 'cancelled']);
const DELETABLE_BATCH_STATES = new Set(['draft', 'completed', 'failed', 'cancelled']);

const QUEUE_FILTER_STATES = {
  active: [...ACTIVE_JOB_STATES],
  review: ['needs_review'],
  failed: ['failed'],
  completed: ['completed']
};

const SETTLED_JOB_STATES = new Set(['completed', 'cancelled']);
const LIBRARY_VIEW_STORAGE_KEY = 'rjmm:studioLibraryView';
const MAX_REF_COUNT = 50;
const MAX_REF_BYTES = 20 * 1024 * 1024;
const ALLOWED_REF_EXT = /\.(png|jpe?g|webp|mp4)$/i;
const VIDEO_REF_EXT = /\.mp4$/i;
const TEXT_PREVIEW_EXT = /\.(txt|md|csv|json)$/i;
const SEARCH_DEBOUNCE_MS = 150;
const PROMPT_TOOLTIP_MIN_LEN = 48;

let activeRoot = null;
const selectedAssetIds = new Set();
const expandedBatchIds = new Set();
const batchJobsState = new Map();
let activeStudioMenu = null;
let lastAssetAnchorIdx = -1;
let libraryViewHydrated = false;
let suppressNextCheckboxAnchor = false;
let mediaPreviewOpen = false;
let jobDetailModalOpen = false;

let queueQuerySeq = 0;
let queueSearchTimer = null;
let lastQueueSnapshotRev = -1;
let queuePage = createEmptyQueuePage();
let libraryPageMeta = createEmptyLibraryPageMeta();

function createEmptyQueuePage() {
  return {
    key: '',
    items: [],
    total: 0,
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    ready: false,
    loading: false
  };
}

function createEmptyLibraryPageMeta() {
  return {
    key: '',
    total: 0,
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    ready: false
  };
}

function readStoredLibraryView() {
  try {
    const val = globalThis.localStorage?.getItem?.(LIBRARY_VIEW_STORAGE_KEY);
    if (val === 'list' || val === 'grid') return val;
  } catch {
    // Ignore storage errors in restricted contexts
  }
  return null;
}

function writeStoredLibraryView(view) {
  try {
    globalThis.localStorage?.setItem?.(LIBRARY_VIEW_STORAGE_KEY, view);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function hydrateLibraryView() {
  if (libraryViewHydrated) return;
  libraryViewHydrated = true;
  const stored = readStoredLibraryView();
  if (stored === 'list' || stored === 'grid') {
    setState({ studioLibraryView: stored });
  }
}

function preserveScrollTop(el, fn) {
  if (!el) return fn();
  const prevTop = el.scrollTop;
  const res = fn();
  if (typeof prevTop === 'number' && el.scrollTop !== prevTop) {
    el.scrollTop = prevTop;
  }
  return res;
}

function clearPane(pane) {
  if (!pane) return;
  closeStudioRowMenu({ restoreFocus: false });
  clearQueueSearchTimer();
  const qBar = pane.querySelector('#studioQueuePagination');
  if (qBar) destroyPaginationBar(qBar);
  const lBar = pane.querySelector('#studioLibraryPagination');
  if (lBar) destroyPaginationBar(lBar);
  CustomSelect.destroyAll(pane);
  pane.innerHTML = '';
}

function closeStudioRowMenu({ restoreFocus = false } = {}) {
  const menu = activeStudioMenu;
  if (!menu) return;
  activeStudioMenu = null;
  menu.cleanup();
  menu.popoverEl.remove();
  if (menu.hostEl) {
    menu.hostEl.classList.remove('is-menu-open');
  }
  if (menu.triggerEl) {
    menu.triggerEl.setAttribute('aria-expanded', 'false');
    menu.triggerEl.removeAttribute('aria-controls');
    if (menu.savedTriggerTitle) {
      menu.triggerEl.setAttribute('title', menu.savedTriggerTitle);
    }
  }
  if (restoreFocus && menu.triggerEl && menu.triggerEl.isConnected !== false) {
    menu.triggerEl.focus?.();
  }
}

function positionStudioRowMenu(popover, trigger) {
  const rect = trigger.getBoundingClientRect?.() || {
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0
  };
  const winW = (typeof window !== 'undefined' && window.innerWidth) || 1280;
  const winH = (typeof window !== 'undefined' && window.innerHeight) || 800;
  const margin = 8;
  const gap = 6;
  const estW = 192;
  const estH = 180;

  const popRect = popover.getBoundingClientRect?.();
  const actualW = popRect && popRect.width > 0 ? popRect.width : estW;
  const actualH = popRect && popRect.height > 0 ? popRect.height : estH;

  let left = Math.round(rect.right - actualW);
  if (left < margin) {
    left = Math.round(rect.left);
  }
  if (left + actualW > winW - margin) {
    left = Math.max(margin, Math.round(winW - actualW - margin));
  }

  const spaceBelow = winH - 46 - rect.bottom;
  const spaceAbove = rect.top - 36;
  let openAbove = false;
  let top = Math.round(rect.bottom + gap);
  if (spaceBelow < actualH + gap && spaceAbove > spaceBelow) {
    openAbove = true;
    top = Math.max(margin, Math.round(rect.top - actualH - gap));
  } else if (top + actualH > winH - margin) {
    top = Math.max(margin, Math.round(winH - actualH - margin));
  }

  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
  popover.setAttribute('data-placement', openAbove ? 'top' : 'bottom');
}

function openStudioRowMenu({
  triggerEl,
  hostEl,
  ariaLabel,
  defaultTitle,
  entries,
  focusMode = 'menu'
}) {
  if (!triggerEl || !Array.isArray(entries) || entries.length === 0) return;
  if (activeStudioMenu && activeStudioMenu.triggerEl === triggerEl) {
    closeStudioRowMenu({ restoreFocus: true });
    return;
  }
  closeStudioRowMenu({ restoreFocus: false });

  const popover = document.createElement('div');
  popover.id = 'studioRowMenu';
  popover.className = 'studio-row-menu';
  popover.setAttribute('role', 'menu');
  popover.setAttribute('tabindex', '-1');
  popover.setAttribute('aria-label', ariaLabel || 'Actions');

  const menuItems = [];
  for (const entry of entries) {
    if (entry.type === 'sep') {
      const sep = document.createElement('div');
      sep.className = 'studio-row-menu-sep';
      sep.setAttribute('role', 'separator');
      popover.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = entry.danger ? 'studio-row-menu-item is-danger' : 'studio-row-menu-item';
    btn.setAttribute('role', 'menuitem');
    if (entry.action) {
      btn.setAttribute('data-menu-action', entry.action);
    }
    if (entry.icon) {
      btn.innerHTML =
        `<span class="studio-row-menu-icon" aria-hidden="true">${entry.icon}</span>` +
        '<span class="studio-row-menu-label"></span>';
      btn.querySelector('.studio-row-menu-label').textContent = entry.label;
    } else {
      btn.textContent = entry.label;
    }
    btn.addEventListener('click', (event) => {
      event.stopPropagation?.();
      closeStudioRowMenu({ restoreFocus: true });
      Promise.resolve(entry.onSelect?.()).catch((err) => showToast(formatIpcError(err), 'err'));
    });
    popover.appendChild(btn);
    menuItems.push(btn);
  }

  popover.style.visibility = 'hidden';
  document.body.appendChild(popover);
  positionStudioRowMenu(popover, triggerEl);
  popover.style.visibility = '';

  const savedTriggerTitle =
    triggerEl.getAttribute('title') ||
    triggerEl.getAttribute('data-rj-saved-title') ||
    defaultTitle ||
    'Actions';
  triggerEl.removeAttribute('title');
  triggerEl.removeAttribute('data-rj-saved-title');

  if (hostEl) {
    hostEl.classList.add('is-menu-open');
  }
  triggerEl.setAttribute('aria-expanded', 'true');
  triggerEl.setAttribute('aria-controls', popover.id);

  const onOutsidePointer = (event) => {
    const target = event?.target;
    if (popover.contains?.(target) || triggerEl.contains?.(target)) {
      return;
    }
    if (
      target?.closest?.('.studio-row-menu-btn') ||
      target?.closest?.('.studio-batch-menu-btn')
    ) {
      return;
    }
    closeStudioRowMenu({ restoreFocus: false });
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      closeStudioRowMenu({ restoreFocus: true });
      return;
    }
    if (event.key === 'Tab') {
      closeStudioRowMenu({ restoreFocus: false });
      return;
    }
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      event.preventDefault?.();
      event.stopPropagation?.();
      const curIdx = menuItems.indexOf(document.activeElement);
      let nextIdx = 0;
      if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = menuItems.length - 1;
      } else if (event.key === 'ArrowDown') {
        nextIdx = curIdx >= 0 ? (curIdx + 1) % menuItems.length : 0;
      } else {
        nextIdx = curIdx >= 0 ? (curIdx - 1 + menuItems.length) % menuItems.length : menuItems.length - 1;
      }
      menuItems[nextIdx]?.focus?.();
    }
  };

  const onScroll = (event) => {
    const target = event?.target;
    if (target && popover.contains?.(target)) {
      return;
    }
    closeStudioRowMenu({ restoreFocus: false });
  };

  const onResize = () => {
    closeStudioRowMenu({ restoreFocus: false });
  };

  document.addEventListener('mousedown', onOutsidePointer, true);
  document.addEventListener('click', onOutsidePointer);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('scroll', onScroll, true);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onResize);
  }

  activeStudioMenu = {
    hostEl,
    triggerEl,
    savedTriggerTitle,
    popoverEl: popover,
    cleanup: () => {
      document.removeEventListener('mousedown', onOutsidePointer, true);
      document.removeEventListener('click', onOutsidePointer);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('scroll', onScroll, true);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', onResize);
      }
    }
  };

  if (focusMode === 'first') {
    menuItems[0]?.focus?.();
  } else if (focusMode === 'last') {
    menuItems[menuItems.length - 1]?.focus?.();
  } else {
    popover.focus?.();
  }
}

function hasFinishedJobs(st = getState()) {
  const snap = getSnapshot(st);
  if ((snap.jobs || []).some((j) => FINISHED_JOB_STATES.has(j.state))) {
    return true;
  }
  if (queuePage.ready && (queuePage.items || []).some((j) => FINISHED_JOB_STATES.has(j.state))) {
    return true;
  }
  const c = snap.counts || {};
  return (
    Number(c.failedUnseen || 0) > 0 ||
    Number(c.completed || 0) > 0 ||
    Number(c.failed || 0) > 0 ||
    Number(c.cancelled || 0) > 0
  );
}

function normalizeStudioTab(tab) {
  if (!tab || tab === 'queue') return 'composer';
  if (tab === 'composer' || tab === 'batches' || tab === 'chains' || tab === 'library') {
    return tab;
  }
  return 'composer';
}

function syncRowBorderGlow(el, isRunning) {
  if (!el) return;
  const active = Boolean(isRunning);
  el.classList.toggle('is-running', active);
  const existing = el.querySelector('.row-border-glow');
  if (active) {
    if (!existing) {
      const glow = document.createElement('div');
      glow.className = 'row-border-glow';
      glow.setAttribute('aria-hidden', 'true');
      glow.innerHTML = ROW_BORDER_GLOW_HTML;
      el.insertBefore(glow, el.firstChild || null);
    }
  } else if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
}

function clearQueueSearchTimer() {
  if (queueSearchTimer !== null) {
    clearTimeout(queueSearchTimer);
    queueSearchTimer = null;
  }
}

function hasServerJobQuery() {
  return typeof globalThis.rjMusmul?.studio?.queryJobs === 'function';
}

function normalizePageNumber(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

function normalizePageSize(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_PAGE_SIZE;
}

function buildQueueQueryKey(filter, search, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  return `${filter || 'all'}\u001f${String(search || '').trim().toLowerCase()}\u001f${normalizePageNumber(page)}\u001f${normalizePageSize(pageSize)}`;
}

function buildLibraryQueryKey(filter, search, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  return `${filter || 'all'}\u001f${String(search || '').trim().toLowerCase()}\u001f${normalizePageNumber(page)}\u001f${normalizePageSize(pageSize)}`;
}

function buildQueueQueryParams(
  filter,
  search,
  { limit = DEFAULT_PAGE_SIZE, offset = 0 } = {}
) {
  const params = { limit, offset };
  const states = QUEUE_FILTER_STATES[filter || 'all'];
  if (states) {
    params.states = states;
  }
  const q = String(search || '').trim();
  if (q) {
    params.search = q;
  }
  return params;
}

function overlayHook(open) {
  void setModalOverlayDelta(open ? 1 : -1);
}

function getSnapshot(st = getState()) {
  return st.studioSnapshot || emptyStudioSnapshot();
}

function getAccounts() {
  return getState().deckSnapshot?.accounts || [];
}

function countReadyAccounts() {
  return getAccounts().filter((a) => a.routeOpen === true).length;
}

function accountOptionsSig() {
  return getAccounts()
    .map((a) => `${a.id}:${a.name}:${a.routeOpen ? 1 : 0}`)
    .join('\u001f');
}

function accountAliasOf(accountId) {
  if (!accountId || accountId === 'auto') return 'Auto';
  const hit = getAccounts().find((a) => a.id === accountId);
  return hit ? hit.name : accountId;
}

function formatBytes(n) {
  const val = Number(n || 0);
  if (val < 1024) return `${val} B`;
  if (val < 1024 * 1024) return `${(val / 1024).toFixed(1)} KB`;
  return `${(val / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(ms) {
  const val = Number(ms || 0);
  if (!val) return '';
  return `${(val / 1000).toFixed(1)}s`;
}

function formatRelativeTime(ts) {
  if (!ts) return '-';
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(ts)) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function isTaskTurnJob(job) {
  return (
    job?.origin === 'workforce' ||
    (typeof job?.clientRequestId === 'string' && job.clientRequestId.startsWith('staff-turn:'))
  );
}

function isClearableFinishedJob(job) {
  return (
    Boolean(job) &&
    FINISHED_JOB_STATES.has(job.state) &&
    !isTaskTurnJob(job) &&
    job.origin !== 'direct_chat' &&
    job.origin !== 'group_chat'
  );
}

function readFileAsText(file) {
  if (file && typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('File reading is unavailable in this environment.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read file.'));
    reader.readAsText(file);
  });
}

function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function readFileAsBase64(file) {
  if (file && typeof file.arrayBuffer === 'function') {
    const buf = await file.arrayBuffer();
    return uint8ToBase64(new Uint8Array(buf));
  }
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('File reading is unavailable in this environment.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function setTextIfChanged(el, text) {
  if (el && el.textContent !== text) {
    el.textContent = text;
  }
}

function makeFieldGroup(labelText, controlEl, id) {
  const group = document.createElement('div');
  group.className = 'field-group';
  const label = document.createElement('label');
  label.className = 'field-label';
  label.textContent = labelText;
  if (id) {
    label.setAttribute('for', id);
    controlEl.id = id;
  }
  group.appendChild(label);
  group.appendChild(controlEl);
  return group;
}

function populateAccountSelect(sel, { includeAuto = true, value = 'auto' } = {}) {
  sel.innerHTML = '';
  const accounts = getAccounts();
  if (includeAuto) {
    const readyCount = countReadyAccounts();
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = `Auto (${readyCount} ready)`;
    sel.appendChild(autoOpt);
  }
  for (const acc of accounts) {
    const opt = document.createElement('option');
    opt.value = acc.id;
    opt.textContent = `${acc.name}${acc.routeOpen ? '' : ' (Blocked)'}`;
    sel.appendChild(opt);
  }
  const hasValue =
    (includeAuto && value === 'auto') || accounts.some((a) => a.id === value);
  sel.value = hasValue ? value : includeAuto ? 'auto' : accounts[0]?.id || '';
  sel._accountsSig = accountOptionsSig();
}

function syncAutoAlert(scope) {
  if (!scope) return;
  const alertEl = scope.querySelector('#studioAutoAlert');
  const accSel = scope.querySelector('#studioAccountSelect');
  if (!alertEl || !accSel) return;
  const shouldShow = (accSel.value || 'auto') === 'auto' && countReadyAccounts() === 0;
  alertEl.hidden = !shouldShow;
}

function syncStudioSubmitState(scope) {
  if (!scope) return;
  const genBtn = scope.querySelector('#studioGenerateBtn');
  if (!genBtn) return;
  if (genBtn.dataset?.submitting === '1') {
    genBtn.disabled = true;
    return;
  }
  const promptEl = scope.querySelector('#studioPromptInput');
  const hasReady = countReadyAccounts() > 0;
  const hasPrompt = String(promptEl?.value || '').trim().length > 0;
  if (hasReady && hasPrompt) {
    genBtn.disabled = false;
    genBtn.removeAttribute('title');
    genBtn.removeAttribute('data-tooltip-disabled');
    return;
  }
  genBtn.disabled = true;
  genBtn.setAttribute('data-tooltip-disabled', 'true');
  if (!hasReady && !hasPrompt) {
    genBtn.title = 'Connect a ready Muse account and enter a prompt first.';
  } else if (!hasReady) {
    genBtn.title = 'Connect a ready Muse account first.';
  } else {
    genBtn.title = 'Enter a prompt to queue.';
  }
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

function filterAssetsLocal(items, filter, search) {
  const q = String(search || '').trim().toLowerCase();
  return (items || []).filter((a) => {
    if (filter === 'images' && a.kind !== 'image') return false;
    if (filter === 'videos' && a.kind !== 'video') return false;
    if (filter === 'files' && a.kind !== 'file') return false;
    if (filter === 'favorites' && !a.favorite) return false;
    if (q) {
      const prompt = String(a.prompt || '').toLowerCase();
      const fname = String(a.filename || '').toLowerCase();
      if (!prompt.includes(q) && !fname.includes(q)) return false;
    }
    return true;
  });
}

async function loadQueuePage({ page, pageSize, allowClampRetry = true } = {}) {
  if (!hasServerJobQuery()) return;
  const st = getState();
  const filter = st.studioQueueFilter || 'all';
  const search = st.studioQueueSearch || '';
  const safePage = normalizePageNumber(page ?? st.studioQueuePage ?? 1);
  const safeSize = normalizePageSize(pageSize ?? st.studioQueuePageSize ?? DEFAULT_PAGE_SIZE);
  const key = buildQueueQueryKey(filter, search, safePage, safeSize);
  const sameKey = queuePage.key === key;
  const offset = (safePage - 1) * safeSize;

  const seq = ++queueQuerySeq;
  queuePage = {
    ...queuePage,
    key,
    page: safePage,
    pageSize: safeSize,
    ready: sameKey ? queuePage.ready : false,
    loading: true
  };

  try {
    const res = await studioApi.queryJobs(
      buildQueueQueryParams(filter, search, { limit: safeSize, offset })
    );
    if (seq !== queueQuerySeq) return;
    const incoming = Array.isArray(res?.items) ? res.items : [];
    const filteredIncoming = filterJobs(incoming, filter, search);
    const hasFilter = filter !== 'all' || String(search || '').trim() !== '';
    const isUnfiltered = hasFilter && filteredIncoming.length !== incoming.length;
    const ignoredLimit = incoming.length > safeSize;

    let nextItems = incoming;
    let total = Math.max(0, Number(res?.total ?? incoming.length));
    let resolvedPage = safePage;

    if (isUnfiltered || ignoredLimit) {
      const source = isUnfiltered ? filteredIncoming : incoming;
      const paged = paginateItems(source, safePage, safeSize);
      nextItems = paged.items;
      total = paged.totalItems;
      resolvedPage = paged.page;
    } else if (total > 0) {
      const maxPage = Math.max(1, Math.ceil(total / safeSize));
      if (safePage > maxPage && allowClampRetry) {
        setState({ studioQueuePage: maxPage });
        await loadQueuePage({ page: maxPage, pageSize: safeSize, allowClampRetry: false });
        return;
      }
      resolvedPage = Math.min(safePage, maxPage);
    } else {
      resolvedPage = 1;
    }

    if (resolvedPage !== getState().studioQueuePage) {
      setState({ studioQueuePage: resolvedPage });
    }
    const finalKey = buildQueueQueryKey(filter, search, resolvedPage, safeSize);
    queuePage = {
      key: finalKey,
      items: nextItems,
      total,
      page: resolvedPage,
      pageSize: safeSize,
      ready: true,
      loading: false
    };
  } catch (err) {
    if (seq !== queueQuerySeq) return;
    queuePage = {
      ...queuePage,
      loading: false
    };
    showToast(formatIpcError(err), 'err');
  }

  if (
    activeRoot &&
    getState().route === 'studio' &&
    normalizeStudioTab(getState().studioTab) === 'composer'
  ) {
    const nextSt = getState();
    const clearBtn = activeRoot.querySelector('#studioClearFinishedBtn');
    if (clearBtn) {
      clearBtn.hidden = !hasFinishedJobs(nextSt);
    }
    renderQueueList(activeRoot.querySelector('#studioQueueList'), nextSt);
    renderQueuePagination(activeRoot.querySelector('#studioQueuePagination'), nextSt);
  }
}

export async function refreshStudioState({ includeAssets = false } = {}) {
  const snapSeq = nextSliceSeq('studioSnapshot');
  const snap = await studioApi.getSnapshot();
  commitSliceIfCurrent('studioSnapshot', snapSeq, snap || emptyStudioSnapshot());

  if (includeAssets || normalizeStudioTab(getState().studioTab) === 'library') {
    await refreshStudioAssets();
  }
  if (getState().route === 'studio' && activeRoot) {
    const prevRev = lastQueueSnapshotRev;
    patchStudioLive(getState());
    const tab = normalizeStudioTab(getState().studioTab);
    if (
      tab === 'composer' &&
      hasServerJobQuery() &&
      lastQueueSnapshotRev === prevRev
    ) {
      await loadQueuePage();
    } else if (tab === 'batches' && expandedBatchIds.size > 0) {
      const nextRev = Number(getSnapshot().rev ?? 0);
      await Promise.all([...expandedBatchIds].map((id) => loadBatchJobs(id, nextRev)));
    }
  }
}

export async function refreshStudioAssets({ page, pageSize, allowClampRetry = true } = {}) {
  const st = getState();
  const filter = st.studioLibraryFilter || 'all';
  const search = String(st.studioLibrarySearch || '').trim();
  const safePage = normalizePageNumber(page ?? st.studioLibraryPage ?? 1);
  const safeSize = normalizePageSize(pageSize ?? st.studioLibraryPageSize ?? DEFAULT_PAGE_SIZE);
  const query = {
    search: search || undefined,
    limit: safeSize,
    offset: (safePage - 1) * safeSize
  };
  if (filter === 'images') query.kind = 'image';
  else if (filter === 'videos') query.kind = 'video';
  else if (filter === 'files') query.kind = 'file';
  else if (filter === 'favorites') query.favoriteOnly = true;

  const seq = nextSliceSeq('studioAssets');
  const res = await studioApi.queryAssets(query);
  const incoming = Array.isArray(res?.items) ? res.items : [];
  const filteredIncoming = filterAssetsLocal(incoming, filter, search);
  const hasFilter = filter !== 'all' || search !== '';
  const isUnfiltered = hasFilter && filteredIncoming.length !== incoming.length;
  const ignoredLimit = incoming.length > safeSize;

  let nextItems = incoming;
  let total = Math.max(0, Number(res?.total ?? incoming.length));
  let resolvedPage = safePage;

  if (isUnfiltered || ignoredLimit) {
    const source = isUnfiltered ? filteredIncoming : incoming;
    const paged = paginateItems(source, safePage, safeSize);
    nextItems = paged.items;
    total = paged.totalItems;
    resolvedPage = paged.page;
  } else if (total > 0) {
    const maxPage = Math.max(1, Math.ceil(total / safeSize));
    if (safePage > maxPage && allowClampRetry) {
      setState({ studioLibraryPage: maxPage });
      await refreshStudioAssets({ page: maxPage, pageSize: safeSize, allowClampRetry: false });
      return;
    }
    resolvedPage = Math.min(safePage, maxPage);
  } else {
    resolvedPage = 1;
  }

  const finalKey = buildLibraryQueryKey(filter, search, resolvedPage, safeSize);
  const committed = commitSliceIfCurrent(
    'studioAssets',
    seq,
    { items: nextItems, total },
    resolvedPage !== getState().studioLibraryPage ? { studioLibraryPage: resolvedPage } : {}
  );
  if (committed) {
    libraryPageMeta = {
      key: finalKey,
      total,
      page: resolvedPage,
      pageSize: safeSize,
      ready: true
    };
  }
  if (getState().route === 'studio' && getState().studioTab === 'library' && activeRoot) {
    const nextSt = getState();
    renderLibraryGrid(activeRoot.querySelector('#studioLibraryGrid'), nextSt);
    renderLibrarySelectionBar(activeRoot.querySelector('#studioLibrarySelectionBar'), nextSt);
    renderLibraryPagination(activeRoot.querySelector('#studioLibraryPagination'), nextSt);
  }
}

function openMediaPreviewModal(asset) {
  if (!asset || !asset.id || mediaPreviewOpen) return;
  if (asset.missing) {
    showToast('Asset file is missing from disk.', 'warn');
    return;
  }
  mediaPreviewOpen = true;
  const mediaUrl = `app://rjmm/__media/asset/${encodeURIComponent(asset.id)}`;
  openFormModal({
    title: asset.filename || 'Preview',
    size: 'lg',
    onOpenChange: overlayHook,
    renderFooterLeft: (left) => {
      const openExtBtn = document.createElement('button');
      openExtBtn.type = 'button';
      openExtBtn.className = 'btn';
      openExtBtn.innerHTML = `${ICONS.externalLink}<span>Open External</span>`;
      openExtBtn.addEventListener('click', () => {
        void studioApi.openAssetFile(asset.id).catch((err) => showToast(formatIpcError(err), 'err'));
      });

      const revealBtn = document.createElement('button');
      revealBtn.type = 'button';
      revealBtn.className = 'btn';
      revealBtn.innerHTML = `${ICONS.folderOpen}<span>Reveal in Folder</span>`;
      revealBtn.addEventListener('click', () => {
        try {
          void Promise.resolve(studioApi.openAssetFolder(asset.id)).catch((err) =>
            showToast(formatIpcError(err), 'err')
          );
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        }
      });

      left.appendChild(openExtBtn);
      left.appendChild(revealBtn);
    },
    renderContent: (body, _close, ctx) => {
      ctx.onClose(() => {
        mediaPreviewOpen = false;
      });
      const stage = document.createElement('div');
      stage.className = 'studio-lightbox-stage';
      const hasDims = Number(asset.width) > 0 && Number(asset.height) > 0;
      if (hasDims && stage.style) {
        stage.style.aspectRatio = `${Number(asset.width)} / ${Number(asset.height)}`;
      }

      if (asset.kind === 'video') {
        const video = document.createElement('video');
        video.className = 'studio-lightbox-video';
        video.controls = true;
        video.src = mediaUrl;
        video.setAttribute('controls', '');
        if (hasDims) {
          video.setAttribute('width', String(Number(asset.width)));
          video.setAttribute('height', String(Number(asset.height)));
        }

        let fallbackShown = false;
        const cleanupVideo = () => {
          try {
            video.pause?.();
            video.removeAttribute?.('src');
            video.load?.();
          } catch {
            // Ignore cleanup errors in headless DOM shims
          }
        };
        const showVideoFallback = () => {
          if (fallbackShown) return;
          fallbackShown = true;
          video.removeEventListener?.('error', showVideoFallback);
          cleanupVideo();
          stage.innerHTML = '';

          const fallback = document.createElement('div');
          fallback.className = 'studio-empty-card studio-lightbox-fallback';

          const icon = document.createElement('span');
          icon.className = 'studio-empty-icon';
          icon.innerHTML = ICONS.video;

          const title = document.createElement('div');
          title.className = 'studio-empty-title';
          title.textContent = 'Built-in player cannot decode this video';

          const desc = document.createElement('div');
          desc.className = 'studio-empty-desc';
          desc.textContent =
            'The bundled Chromium player does not include the codec for this video file. Open it in your default media player instead.';

          const actions = document.createElement('div');
          actions.className = 'studio-lightbox-fallback-actions';
          actions.style.display = 'flex';
          actions.style.gap = '8px';
          actions.style.marginTop = '8px';
          actions.style.justifyContent = 'center';

          const extBtn = document.createElement('button');
          extBtn.type = 'button';
          extBtn.className = 'btn btn--primary btn--sm';
          extBtn.innerHTML = `${ICONS.externalLink}<span>Open External</span>`;
          extBtn.addEventListener('click', () => {
            void studioApi.openAssetFile(asset.id).catch((err) => showToast(formatIpcError(err), 'err'));
          });
          actions.appendChild(extBtn);

          if (typeof studioApi.openAssetFolder === 'function') {
            const folderBtn = document.createElement('button');
            folderBtn.type = 'button';
            folderBtn.className = 'btn btn--sm';
            folderBtn.innerHTML = `${ICONS.folderOpen}<span>Show in Folder</span>`;
            folderBtn.addEventListener('click', () => {
              try {
                void Promise.resolve(studioApi.openAssetFolder(asset.id)).catch((err) =>
                  showToast(formatIpcError(err), 'err')
                );
              } catch (err) {
                showToast(formatIpcError(err), 'err');
              }
            });
            actions.appendChild(folderBtn);
          }

          fallback.appendChild(icon);
          fallback.appendChild(title);
          fallback.appendChild(desc);
          fallback.appendChild(actions);
          stage.appendChild(fallback);
        };

        video.addEventListener?.('error', showVideoFallback);
        stage.appendChild(video);
        ctx.onClose(() => {
          video.removeEventListener?.('error', showVideoFallback);
          if (!fallbackShown) cleanupVideo();
        });
      } else {
        const img = document.createElement('img');
        img.className = 'studio-lightbox-img';
        img.src = mediaUrl;
        img.alt = asset.filename || asset.prompt || 'Studio preview';
        if (hasDims) {
          img.setAttribute('width', String(Number(asset.width)));
          img.setAttribute('height', String(Number(asset.height)));
        }
        stage.appendChild(img);
      }
      body.appendChild(stage);

      if (asset.prompt) {
        const caption = document.createElement('div');
        caption.className = 'studio-lightbox-caption';
        caption.textContent = asset.prompt;
        body.appendChild(caption);
      }

      const metaParts = [];
      if (asset.width && asset.height) {
        metaParts.push(`${asset.width}x${asset.height}`);
      }
      if (asset.durationMs) {
        metaParts.push(formatDuration(asset.durationMs));
      }
      if (asset.bytes !== undefined && asset.bytes !== null) {
        metaParts.push(formatBytes(asset.bytes));
      }
      if (asset.accountAlias) {
        metaParts.push(asset.accountAlias);
      }
      if (metaParts.length > 0) {
        const meta = document.createElement('div');
        meta.className = 'studio-lightbox-meta wf-item-meta tabular-nums';
        meta.textContent = metaParts.join(' · ');
        body.appendChild(meta);
      }
    }
  });
}

function openJobDetailModal(jobId) {
  if (!jobId || jobDetailModalOpen) return;
  jobDetailModalOpen = true;
  openFormModal({
    title: 'Job Details',
    size: 'lg',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      ctx.onClose(() => {
        jobDetailModalOpen = false;
      });
      body.textContent = 'Loading job details\u2026';
      void studioApi
        .getJobDetail(jobId)
        .then((detail) => {
          if (ctx.isClosed()) return;
          body.innerHTML = '';
          const job = detail.job;
          const meta = JOB_STATE_META[job.state] || JOB_STATE_META.queued;
          const head = document.createElement('div');
          head.className = 'studio-modal-head';
          const kBadge = document.createElement('span');
          kBadge.className = 'badge';
          kBadge.textContent = String(job.kind || '').toUpperCase();
          const sBadge = document.createElement('span');
          sBadge.className = meta.dotBadge;
          sBadge.textContent = meta.label;
          head.appendChild(kBadge);
          head.appendChild(sBadge);
          body.appendChild(head);

          const prompt = document.createElement('div');
          prompt.className = 'wf-turn-prompt wf-mb-10';
          prompt.textContent = job.prompt;
          body.appendChild(prompt);

          if (job.errorMessage) {
            const err = document.createElement('div');
            err.className = 'field-error wf-mb-10';
            err.textContent = `${job.errorClass ? `[${job.errorClass}] ` : ''}${job.errorMessage}`;
            body.appendChild(err);
          }

          const replyText = typeof job.resultText === 'string' ? job.resultText.trim() : '';
          if (replyText) {
            const replyTitle = document.createElement('div');
            replyTitle.className = 'wf-section-label';
            replyTitle.textContent = 'Muse Reply';
            body.appendChild(replyTitle);
            const replyBody = document.createElement('div');
            replyBody.className = 'wf-turn-answer wf-mb-10';
            replyBody.textContent = replyText;
            body.appendChild(replyBody);
          }

          const attempts = Array.isArray(detail.attempts) ? detail.attempts : [];
          const ATTEMPT_PREVIEW_CAP = 20;
          const attTitle = document.createElement('div');
          attTitle.className = 'wf-section-label';
          attTitle.textContent = `Attempts (${attempts.length})`;
          body.appendChild(attTitle);
          const attList = document.createElement('div');
          attList.className = 'wf-card-list wf-mb-10';
          const renderAttemptRows = (slice) => {
            attList.innerHTML = '';
            for (const a of slice) {
              const row = document.createElement('div');
              row.className = 'wf-item-card wf-item-card--compact';
              row.textContent = `${a.phase} · ${a.outcome || 'open'} · ${accountAliasOf(a.accountId)}${a.note ? ` · ${a.note}` : ''}`;
              attList.appendChild(row);
            }
          };
          renderAttemptRows(attempts.slice(0, ATTEMPT_PREVIEW_CAP));
          body.appendChild(attList);
          if (attempts.length > ATTEMPT_PREVIEW_CAP) {
            const moreBtn = document.createElement('button');
            moreBtn.type = 'button';
            moreBtn.className = 'btn btn--sm wf-mb-10';
            moreBtn.textContent = `Show all ${attempts.length} attempts`;
            moreBtn.addEventListener('click', () => {
              renderAttemptRows(attempts);
              moreBtn.remove();
            });
            body.appendChild(moreBtn);
          }

          const outTitle = document.createElement('div');
          outTitle.className = 'wf-section-label';
          outTitle.textContent = `Outputs (${(detail.assets || []).length})`;
          body.appendChild(outTitle);
          const outList = document.createElement('div');
          outList.className = 'wf-card-list';
          for (const asset of detail.assets || []) {
            const row = document.createElement('div');
            row.className = 'wf-item-card wf-item-card--compact studio-detail-output-row';
            const main = document.createElement('div');
            main.className = 'studio-detail-output-main';
            const isMedia = asset.kind === 'image' || asset.kind === 'video';
            if (isMedia && !asset.missing) {
              const thumb = document.createElement('img');
              thumb.className = 'studio-detail-output-thumb';
              thumb.src = `app://rjmm/__media/thumb/${encodeURIComponent(asset.id)}`;
              thumb.alt = asset.filename || 'Output preview';
              thumb.setAttribute('width', String(Number(asset.width) > 0 ? Number(asset.width) : 40));
              thumb.setAttribute('height', String(Number(asset.height) > 0 ? Number(asset.height) : 40));
              thumb.addEventListener('error', () => {
                if (thumb.parentNode) thumb.parentNode.removeChild(thumb);
              });
              main.appendChild(thumb);
            }
            const label = document.createElement('span');
            label.className = 'studio-detail-output-name';
            label.textContent = `${asset.filename || asset.path} (${formatBytes(asset.bytes)})`;
            main.appendChild(label);
            row.appendChild(main);

            if (isMedia) {
              const prevBtn = document.createElement('button');
              prevBtn.type = 'button';
              prevBtn.className = 'btn btn--sm';
              prevBtn.textContent = 'Preview';
              prevBtn.addEventListener('click', () => {
                openMediaPreviewModal({
                  ...asset,
                  prompt: asset.prompt || job.prompt || '',
                  accountAlias: asset.accountAlias || accountAliasOf(job.accountId || job.accountPref)
                });
              });
              row.appendChild(prevBtn);
            }
            outList.appendChild(row);
          }
          body.appendChild(outList);
        })
        .catch((err) => {
          if (!ctx.isClosed()) {
            body.textContent = formatIpcError(err);
          }
        });
    }
  });
}

function openChangeAccountModal(job) {
  openFormModal({
    title: 'Change Job Account',
    size: 'sm',
    submitLabel: 'Update Account',
    submittingLabel: 'Updating\u2026',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      const sel = document.createElement('select');
      sel.className = 'field-select rj-select';
      populateAccountSelect(sel, { includeAuto: true, value: job.accountPref || 'auto' });
      body.appendChild(makeFieldGroup('Target Account', sel, 'studioJobAccountSel'));
      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      const pref = body.querySelector('#studioJobAccountSel')?.value || 'auto';
      await studioApi.changeJobAccount(job.id, pref);
      showToast('Updated job account', 'ok');
      await refreshStudioState();
    }
  });
}

function openBatchBuilderModal() {
  let parsedResult = null;
  let modalBodyRef = null;
  let importedFileName = null;

  openFormModal({
    title: 'New Batch',
    size: 'lg',
    submitLabel: 'Save & Start',
    submittingLabel: 'Starting\u2026',
    onOpenChange: overlayHook,
    renderFooterLeft: (left, close) => {
      const saveDraftBtn = document.createElement('button');
      saveDraftBtn.type = 'button';
      saveDraftBtn.className = 'btn';
      saveDraftBtn.id = 'studioSaveBatchDraftBtn';
      saveDraftBtn.textContent = 'Save Draft';
      saveDraftBtn.addEventListener('click', async () => {
        if (!parsedResult || !parsedResult.rows?.length) {
          showToast('Parse and validate prompts first.', 'warn');
          return;
        }
        saveDraftBtn.disabled = true;
        try {
          const name = modalBodyRef?.querySelector('#studioBatchName')?.value?.trim() || 'Batch';
          const settings = {
            kind: modalBodyRef?.querySelector('#studioBatchKind')?.value === 'video' ? 'video' : 'image',
            mode: modalBodyRef?.querySelector('#studioBatchMode')?.value === 'reference' ? 'reference' : 'text',
            accountPref: modalBodyRef?.querySelector('#studioBatchAccount')?.value || 'auto',
            repeat: Math.max(1, Math.min(4, Number(modalBodyRef?.querySelector('#studioBatchRepeat')?.value || 1)))
          };
          await studioApi.saveBatchDraft({ name, settings, rows: parsedResult.rows });
          showToast('Saved batch draft', 'ok');
          close({ immediate: true });
          await refreshStudioState();
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        } finally {
          saveDraftBtn.disabled = false;
        }
      });
      left.appendChild(saveDraftBtn);
    },
    renderContent: (body, _close, ctx) => {
      modalBodyRef = body;

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'field-input';
      nameInput.placeholder = 'e.g. Launch Stills';
      body.appendChild(makeFieldGroup('Batch Name', nameInput, 'studioBatchName'));

      const row = document.createElement('div');
      row.className = 'field-row';
      const kindSel = document.createElement('select');
      kindSel.className = 'field-select rj-select';
      kindSel.innerHTML = '<option value="image">Image 2</option><option value="video">Video 2</option>';
      row.appendChild(makeFieldGroup('Default Kind', kindSel, 'studioBatchKind'));

      const modeSel = document.createElement('select');
      modeSel.className = 'field-select rj-select';
      modeSel.innerHTML = '<option value="text">Text</option><option value="reference">Reference</option>';
      row.appendChild(makeFieldGroup('Default Mode', modeSel, 'studioBatchMode'));
      body.appendChild(row);

      const row2 = document.createElement('div');
      row2.className = 'field-row';
      const accSel = document.createElement('select');
      accSel.className = 'field-select rj-select';
      populateAccountSelect(accSel, { includeAuto: true, value: 'auto' });
      row2.appendChild(makeFieldGroup('Account', accSel, 'studioBatchAccount'));

      const repInput = document.createElement('input');
      repInput.type = 'number';
      repInput.min = '1';
      repInput.max = '4';
      repInput.step = '1';
      repInput.value = '1';
      repInput.setAttribute('data-stepper', 'true');
      row2.appendChild(makeFieldGroup('Repeat', repInput, 'studioBatchRepeat'));
      body.appendChild(row2);
      enhanceNumberStepper(repInput);

      const promptsEl = document.createElement('textarea');
      promptsEl.className = 'field-textarea studio-textarea-fixed';
      promptsEl.placeholder = 'One prompt per line (.txt) or CSV with a "prompt" header column';
      const promptsGroup = makeFieldGroup('Prompts', promptsEl, 'studioBatchText');

      const refHintEl = document.createElement('div');
      refHintEl.id = 'studioBatchRefHint';
      refHintEl.className = 'field-hint studio-batch-ref-hint';
      refHintEl.textContent =
        'Reference mode requires CSV columns: prompt,reference (local image or MP4 file path per row)';
      refHintEl.hidden = modeSel.value !== 'reference';
      promptsGroup.appendChild(refHintEl);
      body.appendChild(promptsGroup);

      const parseBar = document.createElement('div');
      parseBar.className = 'wf-inline-actions wf-mb-10';

      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.id = 'studioBatchFileInput';
      fileInput.className = 'studio-file-input';
      fileInput.accept = '.txt,.csv,text/plain,text/csv';
      fileInput.hidden = true;
      fileInput.setAttribute('aria-label', 'Import batch prompts file');

      const importBtn = document.createElement('button');
      importBtn.type = 'button';
      importBtn.id = 'studioBatchImportBtn';
      importBtn.className = 'btn btn--sm';
      importBtn.innerHTML = `${ICONS.upload}<span>Import .txt/.csv</span>`;

      const parseBtn = document.createElement('button');
      parseBtn.type = 'button';
      parseBtn.id = 'studioParseBatchBtn';
      parseBtn.className = 'btn btn--sm';
      parseBtn.textContent = 'Parse & Validate';

      const fileHint = document.createElement('span');
      fileHint.id = 'studioBatchFileHint';
      fileHint.className = 'field-hint studio-batch-file-hint';
      fileHint.hidden = true;

      parseBar.appendChild(fileInput);
      parseBar.appendChild(importBtn);
      parseBar.appendChild(parseBtn);
      parseBar.appendChild(fileHint);
      body.appendChild(parseBar);

      const previewEl = document.createElement('div');
      previewEl.id = 'studioBatchPreview';
      previewEl.className = 'wf-preview-box';
      previewEl.hidden = true;
      body.appendChild(previewEl);

      const runParse = async (fileNameOverride) => {
        const text = promptsEl.value || '';
        const defaults = {
          kind: kindSel.value === 'video' ? 'video' : 'image',
          mode: modeSel.value === 'reference' ? 'reference' : 'text',
          repeat: Math.max(1, Math.min(4, Number(repInput.value || 1)))
        };
        const fileName = fileNameOverride !== undefined ? fileNameOverride : (importedFileName || undefined);
        parseBtn.disabled = true;
        try {
          parsedResult = await studioApi.parseBatch(text, defaults, fileName);
          if (ctx.isClosed()) return;
          previewEl.hidden = false;
          previewEl.innerHTML = '';
          const summary = document.createElement('div');
          summary.className = 'wf-preview-summary wf-preview-metrics tabular-nums';
          const buildMetricChip = (label, value, tone = '') => {
            const chip = document.createElement('span');
            chip.className = tone ? `wf-metric-chip wf-metric-chip--${tone}` : 'wf-metric-chip';
            const lbl = document.createElement('span');
            lbl.className = 'wf-metric-label';
            lbl.textContent = label;
            const val = document.createElement('span');
            val.className = 'wf-metric-val';
            val.textContent = String(value);
            chip.appendChild(lbl);
            chip.appendChild(val);
            return chip;
          };
          summary.appendChild(
            buildMetricChip('Valid', parsedResult.validCount, parsedResult.validCount > 0 ? 'ok' : '')
          );
          summary.appendChild(
            buildMetricChip('Errors', parsedResult.errorCount, parsedResult.errorCount > 0 ? 'err' : '')
          );
          summary.appendChild(buildMetricChip('Total jobs', parsedResult.totalJobs));
          previewEl.appendChild(summary);
          if (parsedResult.batchError) {
            const err = document.createElement('div');
            err.className = 'field-hint wf-text-err';
            err.textContent = parsedResult.batchError;
            previewEl.appendChild(err);
          }
          for (const r of (parsedResult.rows || []).slice(0, 6)) {
            const line = document.createElement('div');
            line.className = r.error ? 'field-hint wf-text-err' : 'field-hint';
            line.textContent = `L${r.line}: ${r.prompt.slice(0, 60)}${r.error ? ` (${r.error})` : ''}`;
            previewEl.appendChild(line);
          }
        } catch (err) {
          if (!ctx.isClosed()) {
            previewEl.hidden = false;
            previewEl.textContent = formatIpcError(err);
          }
        } finally {
          if (!ctx.isClosed()) parseBtn.disabled = false;
        }
      };

      const invalidateParsed = () => {
        parsedResult = null;
      };

      const syncBatchModeHint = () => {
        const isRef = modeSel.value === 'reference';
        refHintEl.hidden = !isRef;
        promptsEl.placeholder = isRef
          ? 'prompt,reference\nCyberpunk portrait,C:\\path\\to\\reference.png'
          : 'One prompt per line (.txt) or CSV with a "prompt" header column';
      };
      syncBatchModeHint();

      promptsEl.addEventListener('input', () => {
        invalidateParsed();
        if (!promptsEl.value.trim()) {
          importedFileName = null;
          fileHint.textContent = '';
          fileHint.hidden = true;
        }
      });
      kindSel.addEventListener('change', invalidateParsed);
      modeSel.addEventListener('change', () => {
        invalidateParsed();
        syncBatchModeHint();
      });
      repInput.addEventListener('change', invalidateParsed);

      importBtn.addEventListener('click', () => {
        fileInput.click();
      });

      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0] || null;
        if (!file) return;
        const fname = String(file.name || 'prompts.txt');
        if (!/\.(txt|csv)$/i.test(fname)) {
          showToast('Choose a .txt or .csv prompt file.', 'warn');
          fileInput.value = '';
          return;
        }
        importBtn.disabled = true;
        try {
          const text = await readFileAsText(file);
          if (ctx.isClosed()) return;
          importedFileName = fname;
          promptsEl.value = text;
          fileHint.textContent = fname;
          fileHint.hidden = false;
          if (!nameInput.value.trim()) {
            nameInput.value = fname.replace(/\.(txt|csv)$/i, '').slice(0, 80);
          }
          await runParse(fname);
        } catch (err) {
          if (!ctx.isClosed()) {
            showToast(formatIpcError(err), 'err');
          }
        } finally {
          fileInput.value = '';
          if (!ctx.isClosed()) importBtn.disabled = false;
        }
      });

      parseBtn.addEventListener('click', () => {
        void runParse();
      });

      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      if (!parsedResult) {
        const defaults = {
          kind: body.querySelector('#studioBatchKind')?.value === 'video' ? 'video' : 'image',
          mode: body.querySelector('#studioBatchMode')?.value === 'reference' ? 'reference' : 'text',
          repeat: Math.max(1, Math.min(4, Number(body.querySelector('#studioBatchRepeat')?.value || 1)))
        };
        parsedResult = await studioApi.parseBatch(
          body.querySelector('#studioBatchText')?.value || '',
          defaults,
          importedFileName || undefined
        );
      }
      if (!parsedResult || parsedResult.validCount === 0) {
        throw new Error('No valid batch rows to run.');
      }
      const name = body.querySelector('#studioBatchName')?.value?.trim() || 'Batch';
      const settings = {
        kind: body.querySelector('#studioBatchKind')?.value === 'video' ? 'video' : 'image',
        mode: body.querySelector('#studioBatchMode')?.value === 'reference' ? 'reference' : 'text',
        accountPref: body.querySelector('#studioBatchAccount')?.value || 'auto',
        repeat: Math.max(1, Math.min(4, Number(body.querySelector('#studioBatchRepeat')?.value || 1)))
      };
      const draft = await studioApi.saveBatchDraft({ name, settings, rows: parsedResult.rows });
      await studioApi.startBatch(draft.id);
      showToast(`Started batch "${draft.name}"`, 'ok');
      await refreshStudioState();
    }
  });
}

function openChainDetailModal(chainId) {
  openFormModal({
    title: 'Extend Chain Details',
    size: 'md',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      body.textContent = 'Loading chain details\u2026';
      void studioApi
        .getChainDetail(chainId)
        .then((detail) => {
          if (ctx.isClosed()) return;
          body.innerHTML = '';
          const c = detail.chain;
          const meta = CHAIN_STATE_META[c.status] || { label: String(c.status || 'Unknown'), badge: 'badge' };
          const statusTone = meta.badge.includes('badge--ok')
            ? 'ok'
            : meta.badge.includes('badge--err')
              ? 'err'
              : meta.badge.includes('badge--warn')
                ? 'warn'
                : '';
          const summary = document.createElement('div');
          summary.className = 'wf-preview-summary wf-preview-metrics wf-mb-10 tabular-nums';
          const buildMetricChip = (label, value, tone = '') => {
            const chip = document.createElement('span');
            chip.className = tone ? `wf-metric-chip wf-metric-chip--${tone}` : 'wf-metric-chip';
            const lbl = document.createElement('span');
            lbl.className = 'wf-metric-label';
            lbl.textContent = label;
            const val = document.createElement('span');
            val.className = 'wf-metric-val';
            val.textContent = String(value);
            chip.appendChild(lbl);
            chip.appendChild(val);
            return chip;
          };
          summary.appendChild(buildMetricChip('Status', meta.label, statusTone));
          summary.appendChild(buildMetricChip('Mode', c.mode === 'directive' ? 'Directive' : 'Auto'));
          summary.appendChild(buildMetricChip('Steps', `${c.stepsDone}/${c.maxSteps}`));
          summary.appendChild(buildMetricChip('Duration', formatDuration(c.lastDurationMs) || '-'));
          body.appendChild(summary);
          if (c.reason) {
            const note = document.createElement('div');
            note.className = 'field-hint wf-mb-10';
            note.textContent = c.reason;
            body.appendChild(note);
          }
          const list = document.createElement('div');
          list.className = 'wf-card-list';
          for (const step of detail.steps || []) {
            const row = document.createElement('div');
            row.className = 'wf-item-card wf-item-card--compact tabular-nums';
            row.textContent = `Step ${step.step}: ${step.state} · ${formatDuration(step.durationMs) || '-'}`;
            list.appendChild(row);
          }
          body.appendChild(list);
        })
        .catch((err) => {
          if (!ctx.isClosed()) body.textContent = formatIpcError(err);
        });
    }
  });
}

async function openExtendVideoModal(asset) {
  let eligibility = null;
  try {
    eligibility = await studioApi.getExtendEligibility(asset.id);
  } catch (err) {
    showToast(formatIpcError(err), 'err');
    return;
  }
  if (!eligibility || !eligibility.ok) {
    openInfoModal({
      title: 'Cannot Extend Video',
      body: eligibility?.reason || 'This video is not eligible for cumulative extend.',
      onOpenChange: overlayHook
    });
    return;
  }

  openFormModal({
    title: 'Extend Video',
    size: 'md',
    submitLabel: 'Start Extend Chain',
    submittingLabel: 'Starting\u2026',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      if (eligibility.waitNote) {
        const warn = document.createElement('div');
        warn.className = 'notice-banner notice-banner--warn wf-mb-10';
        warn.textContent = eligibility.waitNote;
        body.appendChild(warn);
      }

      const modeSel = document.createElement('select');
      modeSel.className = 'field-select rj-select';
      modeSel.innerHTML = '<option value="auto">Auto continuation</option><option value="directive">Directive</option>';
      body.appendChild(makeFieldGroup('Mode', modeSel, 'studioExtendMode'));

      const dirGroup = document.createElement('div');
      dirGroup.hidden = true;
      const dirInput = document.createElement('textarea');
      dirInput.className = 'field-textarea wf-textarea-sm studio-textarea-fixed';
      dirInput.placeholder = 'Describe how the next scene should continue';
      dirGroup.appendChild(makeFieldGroup('Scene Direction', dirInput, 'studioExtendDirective'));
      body.appendChild(dirGroup);

      modeSel.addEventListener('change', () => {
        dirGroup.hidden = modeSel.value !== 'directive';
      });

      const row = document.createElement('div');
      row.className = 'field-row';
      const planType = document.createElement('select');
      planType.className = 'field-select rj-select';
      planType.innerHTML = '<option value="steps">Number of steps</option><option value="target">Target duration (s)</option>';
      row.appendChild(makeFieldGroup('Stop Condition', planType, 'studioExtendPlanType'));

      const planVal = document.createElement('input');
      planVal.type = 'number';
      planVal.min = '1';
      planVal.max = '6';
      planVal.step = '1';
      planVal.value = '1';
      planVal.setAttribute('data-stepper', 'true');
      row.appendChild(makeFieldGroup('Value', planVal, 'studioExtendPlanVal'));
      body.appendChild(row);
      enhanceNumberStepper(planVal);

      planType.addEventListener('change', () => {
        if (planType.value === 'target') {
          planVal.setAttribute('min', '15');
          planVal.setAttribute('max', '60');
          planVal.setAttribute('step', '5');
          planVal.value = '20';
        } else {
          planVal.setAttribute('min', '1');
          planVal.setAttribute('max', '6');
          planVal.setAttribute('step', '1');
          planVal.value = '1';
        }
        syncStepper(planVal);
      });

      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      const mode = body.querySelector('#studioExtendMode')?.value === 'directive' ? 'directive' : 'auto';
      const directive = body.querySelector('#studioExtendDirective')?.value?.trim() || null;
      const pType = body.querySelector('#studioExtendPlanType')?.value === 'target' ? 'target' : 'steps';
      const pVal = Number(body.querySelector('#studioExtendPlanVal')?.value || 1);
      await studioApi.startExtend({
        assetId: asset.id,
        mode,
        directive: mode === 'directive' ? directive : null,
        plan: { type: pType, value: pVal }
      });
      showToast('Started video extend chain', 'ok');
      setState({ studioTab: 'chains' });
      await refreshStudioState();
    }
  });
}

function renderHeader(root, st) {
  const snap = getSnapshot(st);
  const warnings = root.querySelector('#studioWarnings');
  if (warnings) {
    const badges = [];
    if (snap.diskState === 'warn' || snap.diskState === 'paused') {
      badges.push({
        cls: snap.diskState === 'paused' ? 'badge badge--err' : 'badge badge--warn',
        text: snap.diskState === 'paused' ? 'Disk: Paused' : 'Disk: Low'
      });
    }
    if (snap.compat === 'incompatible') {
      badges.push({ cls: 'badge badge--err', text: 'Compat: Incompatible' });
    }
    if (Number(snap.counts?.review || 0) > 0) {
      badges.push({
        kind: 'review',
        cls: 'badge badge--err tabular-nums studio-topbar-review-badge',
        text: `Review: ${snap.counts.review}`
      });
    }
    const sig = badges.map((b) => `${b.cls}:${b.text}`).join('|');
    if (warnings._sig !== sig) {
      warnings._sig = sig;
      warnings.innerHTML = '';
      for (const b of badges) {
        const pill = document.createElement('span');
        pill.className = b.cls;
        if (b.kind === 'review') {
          pill.setAttribute('data-studio-warning', 'review');
        }
        pill.textContent = b.text;
        warnings.appendChild(pill);
      }
      warnings.classList.toggle(
        'has-only-review',
        badges.length > 0 && badges.every((b) => b.kind === 'review')
      );
      warnings.hidden = badges.length === 0;
    }
  }

  const tab = normalizeStudioTab(st.studioTab);
  for (const btn of root.querySelectorAll('[data-studio-tab]')) {
    const id = btn.getAttribute('data-studio-tab');
    const isActive = id === tab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    btn.setAttribute('tabindex', isActive ? '0' : '-1');
    const countSpan = btn.querySelector('[data-studio-tab-count]');
    if (countSpan) {
      if (id === 'composer') {
        const n = Number(snap.counts?.unfinished || 0);
        setTextIfChanged(countSpan, n > 0 ? String(n) : '');
        countSpan.hidden = n <= 0;
      } else if (id === 'library') {
        const n = Number(snap.counts?.assets || 0);
        setTextIfChanged(countSpan, n > 0 ? String(n) : '');
        countSpan.hidden = n <= 0;
      }
    }
  }
}

function renderComposerRefs(container, limitEl = null) {
  if (!container) return;
  const refs = getState().studioComposerRefs || [];
  if (limitEl) {
    setTextIfChanged(
      limitEl,
      refs.length > 0 ? `${refs.length} / ${MAX_REF_COUNT}` : '1 MP4 / 50 images'
    );
  }
  const sig = refs
    .map((r) => `${r.id}:${r.filename || ''}:${r.kind || ''}:${r.width || 0}x${r.height || 0}:${r.bytes || 0}`)
    .join('\u001f');
  if (container._sig === sig && container.childNodes.length > 0) {
    return;
  }
  container._sig = sig;
  container.innerHTML = '';
  if (refs.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'field-hint studio-ref-drop-hint';
    hint.textContent = 'Drop images or 1 MP4 here, or click Add Reference.';
    container.appendChild(hint);
    return;
  }
  for (const ref of refs) {
    const chip = document.createElement('div');
    chip.className = 'studio-ref-chip';
    const label = document.createElement('span');
    label.className = 'studio-ref-chip-name';
    const dims = ref.width && ref.height ? ` ${ref.width}x${ref.height}` : '';
    const fullLabel = `${ref.filename || ref.id} (${ref.kind}${dims}, ${formatBytes(ref.bytes)})`;
    label.textContent = fullLabel;
    label.title = fullLabel;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn btn--ghost btn--icon';
    rm.title = 'Remove reference';
    rm.setAttribute('aria-label', 'Remove reference');
    rm.innerHTML = ICONS.close;
    rm.addEventListener('click', () => {
      const next = (getState().studioComposerRefs || []).filter((r) => r.id !== ref.id);
      setState({ studioComposerRefs: next });
      renderComposerRefs(container, limitEl);
    });
    chip.appendChild(label);
    chip.appendChild(rm);
    container.appendChild(chip);
  }
}

function buildQueueEmptyCard() {
  const empty = document.createElement('div');
  empty.className = 'studio-empty-card';

  const icon = document.createElement('span');
  icon.className = 'studio-empty-icon';
  icon.innerHTML = ICONS.layers;

  const title = document.createElement('div');
  title.className = 'studio-empty-title';
  title.textContent = 'Queue is empty';

  const desc = document.createElement('div');
  desc.className = 'studio-empty-desc';
  desc.textContent = 'Submitted image and video jobs appear here with live status.';

  const tips = document.createElement('div');
  tips.className = 'studio-empty-tips';
  for (const tipText of [
    'Reference mode accepts up to 1 MP4 / 50 images per job',
    'Press Ctrl+Enter in the prompt box to queue immediately',
    'Open Batches to import .txt or .csv prompt lists'
  ]) {
    const tip = document.createElement('div');
    tip.className = 'studio-empty-tip';
    tip.textContent = tipText;
    tips.appendChild(tip);
  }

  empty.appendChild(icon);
  empty.appendChild(title);
  empty.appendChild(desc);
  empty.appendChild(tips);
  return empty;
}

async function attachDroppedReferences(fileList, refListEl, refLimitEl) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  const curState = getState();
  const kind = curState.studioComposerKind || 'image';
  let nextRefs = [...(curState.studioComposerRefs || [])];
  let added = 0;

  for (const file of files) {
    const name = String(file?.name || 'reference.png');
    const isVideo = file?.type === 'video/mp4' || VIDEO_REF_EXT.test(name);
    const isAllowed = ALLOWED_REF_EXT.test(name)
      || file?.type === 'image/png'
      || file?.type === 'image/jpeg'
      || file?.type === 'image/webp'
      || file?.type === 'video/mp4';

    if (!isAllowed) {
      showToast(`Unsupported reference type: ${name}`, 'warn');
      continue;
    }
    if (Number(file?.size || 0) > MAX_REF_BYTES) {
      showToast(`${name} exceeds the 20 MiB reference limit.`, 'warn');
      continue;
    }
    if (isVideo && kind !== 'video') {
      showToast('Switch to Video 2 to attach an MP4 reference.', 'warn');
      continue;
    }
    if (isVideo && nextRefs.some((r) => r.kind === 'video')) {
      showToast('At most 1 MP4 reference is allowed per job.', 'warn');
      continue;
    }
    if (nextRefs.length >= MAX_REF_COUNT) {
      showToast('Reference limit reached (1 MP4 / 50 images).', 'warn');
      break;
    }

    try {
      const b64 = await readFileAsBase64(file);
      const ref = await studioApi.addReferenceBytes(b64, name);
      if (ref && ref.id && !nextRefs.some((r) => r.id === ref.id)) {
        nextRefs = [...nextRefs, ref];
        added += 1;
      }
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    }
  }

  if (added > 0) {
    setState({ studioComposerRefs: nextRefs });
    renderComposerRefs(refListEl, refLimitEl);
    showToast(`Added ${added} reference ${added === 1 ? 'file' : 'files'}`, 'ok');
  }
}

function renderComposerPane(pane, st) {
  let grid = pane.querySelector('#studioComposerGrid');
  if (!grid) {
    clearPane(pane);
    grid = document.createElement('div');
    grid.id = 'studioComposerGrid';
    grid.className = 'studio-composer-grid';

    const left = document.createElement('div');
    left.className = 'card studio-composer-card';

    const autoAlert = document.createElement('div');
    autoAlert.id = 'studioAutoAlert';
    autoAlert.className = 'studio-inline-alert';
    autoAlert.hidden = true;
    autoAlert.setAttribute('role', 'status');
    const autoAlertIcon = document.createElement('span');
    autoAlertIcon.className = 'studio-inline-alert-icon';
    autoAlertIcon.innerHTML = ICONS.alertTriangle;
    const autoAlertText = document.createElement('span');
    autoAlertText.className = 'studio-inline-alert-text';
    autoAlertText.textContent = '0 ready accounts for Auto rotation: connect a VPN/proxy or pick an account.';
    const autoAlertBtn = document.createElement('button');
    autoAlertBtn.type = 'button';
    autoAlertBtn.id = 'studioAutoAlertDeckBtn';
    autoAlertBtn.className = 'btn btn--sm studio-inline-alert-action';
    autoAlertBtn.textContent = 'Open Deck';
    autoAlertBtn.addEventListener('click', () => {
      navigateTo('deck');
    });
    autoAlert.appendChild(autoAlertIcon);
    autoAlert.appendChild(autoAlertText);
    autoAlert.appendChild(autoAlertBtn);
    left.appendChild(autoAlert);

    const toggles = document.createElement('div');
    toggles.className = 'studio-composer-toggles';

    const kindSeg = document.createElement('div');
    kindSeg.className = 'rj-segment-group rj-segment-group--compact';
    const imgBtn = document.createElement('button');
    imgBtn.type = 'button';
    imgBtn.className = 'rj-segment-btn';
    imgBtn.setAttribute('data-studio-kind', 'image');
    imgBtn.textContent = 'Image 2';
    imgBtn.title = 'Image generation (Muse Image 2 model)';
    const vidBtn = document.createElement('button');
    vidBtn.type = 'button';
    vidBtn.className = 'rj-segment-btn';
    vidBtn.setAttribute('data-studio-kind', 'video');
    vidBtn.textContent = 'Video 2';
    vidBtn.title = 'Video generation (Muse Video 2 model)';
    kindSeg.appendChild(imgBtn);
    kindSeg.appendChild(vidBtn);

    const modeSeg = document.createElement('div');
    modeSeg.className = 'rj-segment-group rj-segment-group--compact';
    const textBtn = document.createElement('button');
    textBtn.type = 'button';
    textBtn.className = 'rj-segment-btn';
    textBtn.setAttribute('data-studio-mode', 'text');
    textBtn.textContent = 'Text';
    const refBtn = document.createElement('button');
    refBtn.type = 'button';
    refBtn.className = 'rj-segment-btn';
    refBtn.setAttribute('data-studio-mode', 'reference');
    refBtn.textContent = 'Reference';
    modeSeg.appendChild(textBtn);
    modeSeg.appendChild(refBtn);

    toggles.appendChild(kindSeg);
    toggles.appendChild(modeSeg);
    left.appendChild(toggles);

    const promptEl = document.createElement('textarea');
    promptEl.id = 'studioPromptInput';
    promptEl.className = 'field-textarea studio-prompt-input studio-textarea-fixed';
    promptEl.placeholder = 'Describe the image or video to generate';
    const promptGroup = document.createElement('div');
    promptGroup.className = 'field-group';
    const promptHeader = document.createElement('div');
    promptHeader.className = 'studio-prompt-header';
    const promptLabel = document.createElement('label');
    promptLabel.className = 'field-label';
    promptLabel.setAttribute('for', 'studioPromptInput');
    promptLabel.textContent = 'Prompt';
    const counter = document.createElement('span');
    counter.id = 'studioPromptCounter';
    counter.className = 'field-hint tabular-nums studio-counter';
    counter.textContent = '0 / 4000';
    promptHeader.appendChild(promptLabel);
    promptHeader.appendChild(counter);
    promptGroup.appendChild(promptHeader);
    promptGroup.appendChild(promptEl);
    left.appendChild(promptGroup);

    const refPanel = document.createElement('div');
    refPanel.id = 'studioRefPanel';
    refPanel.className = 'studio-ref-panel studio-ref-dropzone';
    const refHead = document.createElement('div');
    refHead.className = 'wf-pane-head';
    const refHeadMeta = document.createElement('div');
    refHeadMeta.className = 'studio-ref-head-meta';
    const refTitle = document.createElement('span');
    refTitle.className = 'field-label';
    refTitle.textContent = 'Reference Media';
    const refLimit = document.createElement('span');
    refLimit.id = 'studioRefLimit';
    refLimit.className = 'field-hint tabular-nums studio-ref-limit';
    refLimit.textContent = '1 MP4 / 50 images';
    refHeadMeta.appendChild(refTitle);
    refHeadMeta.appendChild(refLimit);

    const refList = document.createElement('div');
    refList.id = 'studioRefList';
    refList.className = 'studio-ref-list';

    const addRefBtn = document.createElement('button');
    addRefBtn.type = 'button';
    addRefBtn.id = 'studioAddRefBtn';
    addRefBtn.className = 'btn btn--sm';
    addRefBtn.innerHTML = `${ICONS.plus}<span>Add Reference</span>`;
    addRefBtn.addEventListener('click', async () => {
      try {
        const ref = await studioApi.pickReferenceFile();
        if (!ref) return;
        const cur = getState().studioComposerRefs || [];
        if (cur.length >= MAX_REF_COUNT && !cur.some((r) => r.id === ref.id)) {
          showToast('Reference limit reached (1 MP4 / 50 images).', 'warn');
          return;
        }
        if (!cur.some((r) => r.id === ref.id)) {
          setState({ studioComposerRefs: [...cur, ref] });
        }
        renderComposerRefs(refList, refLimit);
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });
    refHead.appendChild(refHeadMeta);
    refHead.appendChild(addRefBtn);
    refPanel.appendChild(refHead);
    refPanel.appendChild(refList);

    let dragDepth = 0;
    refPanel.addEventListener('dragenter', (e) => {
      e.preventDefault?.();
      dragDepth += 1;
      refPanel.classList.add('is-drag-over');
    });
    refPanel.addEventListener('dragover', (e) => {
      e.preventDefault?.();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
      refPanel.classList.add('is-drag-over');
    });
    refPanel.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        refPanel.classList.remove('is-drag-over');
      }
    });
    refPanel.addEventListener('drop', (e) => {
      e.preventDefault?.();
      dragDepth = 0;
      refPanel.classList.remove('is-drag-over');
      void attachDroppedReferences(e.dataTransfer?.files, refList, refLimit);
    });
    left.appendChild(refPanel);

    const controls = document.createElement('div');
    controls.className = 'field-row studio-account-repeat-row';
    const accSel = document.createElement('select');
    accSel.className = 'field-select rj-select';
    populateAccountSelect(accSel, { includeAuto: true, value: 'auto' });
    accSel.addEventListener('change', () => syncAutoAlert(left));
    controls.appendChild(makeFieldGroup('Account', accSel, 'studioAccountSelect'));

    const repInput = document.createElement('input');
    repInput.type = 'number';
    repInput.min = '1';
    repInput.max = '4';
    repInput.step = '1';
    repInput.value = '1';
    repInput.setAttribute('data-stepper', 'true');
    controls.appendChild(makeFieldGroup('Repeat', repInput, 'studioRepeatInput'));
    left.appendChild(controls);
    enhanceNumberStepper(repInput);

    const submitRow = document.createElement('div');
    submitRow.className = 'studio-submit-row';
    const genBtn = document.createElement('button');
    genBtn.type = 'button';
    genBtn.id = 'studioGenerateBtn';
    genBtn.className = 'btn btn--primary studio-submit-btn';
    const submitHint = document.createElement('span');
    submitHint.className = 'studio-submit-hint field-hint';
    submitHint.innerHTML = '<kbd class="keycap">Ctrl</kbd>+<kbd class="keycap">Enter</kbd> to queue';
    submitRow.appendChild(genBtn);
    submitRow.appendChild(submitHint);
    left.appendChild(submitRow);

    const syncComposerControls = () => {
      const cur = getState();
      const k = cur.studioComposerKind || 'image';
      const m = cur.studioComposerMode || 'text';
      imgBtn.classList.toggle('is-active', k === 'image');
      vidBtn.classList.toggle('is-active', k === 'video');
      textBtn.classList.toggle('is-active', m === 'text');
      refBtn.classList.toggle('is-active', m === 'reference');
      refPanel.hidden = m !== 'reference';
      genBtn.innerHTML = `${ICONS.sparkles}<span>${k === 'video' ? 'Queue Video' : 'Queue Image'}</span>`;
    };

    const submitComposer = async () => {
      if (genBtn.disabled) return;
      const cur = getState();
      const prompt = promptEl.value.trim();
      if (!prompt) {
        showToast('Enter a prompt before submitting.', 'warn');
        return;
      }
      const mode = cur.studioComposerMode || 'text';
      const kind = cur.studioComposerKind || 'image';
      const refIds = mode === 'reference' ? (cur.studioComposerRefs || []).map((r) => r.id) : [];
      if (mode === 'reference' && refIds.length === 0) {
        showToast('Add at least one reference file for reference mode.', 'warn');
        return;
      }
      genBtn.dataset.submitting = '1';
      genBtn.disabled = true;
      try {
        const ids = await studioApi.createJobs({
          kind,
          mode,
          prompt,
          referenceIds: refIds,
          accountPref: accSel.value || 'auto',
          repeat: Math.max(1, Math.min(4, Number(repInput.value || 1)))
        });
        promptEl.value = '';
        counter.textContent = '0 / 4000';
        showToast(`Queued ${ids.length} ${kind} ${ids.length === 1 ? 'job' : 'jobs'}`, 'ok');
        await refreshStudioState();
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      } finally {
        genBtn.dataset.submitting = '';
        syncStudioSubmitState(left);
      }
    };

    promptEl.addEventListener('input', () => {
      counter.textContent = `${promptEl.value.length} / 4000`;
      syncStudioSubmitState(left);
    });
    promptEl.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault?.();
        void submitComposer();
      }
    });
    imgBtn.addEventListener('click', () => {
      setState({ studioComposerKind: 'image' });
      syncComposerControls();
    });
    vidBtn.addEventListener('click', () => {
      setState({ studioComposerKind: 'video' });
      syncComposerControls();
    });
    textBtn.addEventListener('click', () => {
      setState({ studioComposerMode: 'text' });
      syncComposerControls();
    });
    refBtn.addEventListener('click', () => {
      setState({ studioComposerMode: 'reference' });
      syncComposerControls();
    });
    genBtn.addEventListener('click', () => void submitComposer());

    const right = document.createElement('div');
    right.className = 'card studio-queue-panel';

    const qHead = document.createElement('div');
    qHead.className = 'studio-queue-head';

    const qHeadTop = document.createElement('div');
    qHeadTop.className = 'studio-queue-head-top';
    const qTitle = document.createElement('h3');
    qTitle.className = 'rc-settings-section-title';
    qTitle.textContent = 'Queue';

    const qTools = document.createElement('div');
    qTools.className = 'studio-queue-head-tools wf-inline-actions';
    const qSearch = document.createElement('input');
    qSearch.type = 'text';
    qSearch.id = 'studioQueueSearch';
    qSearch.className = 'field-input studio-search-input studio-queue-search';
    qSearch.placeholder = 'Search queue';
    qSearch.setAttribute('aria-label', 'Search queue');
    qSearch.value = st.studioQueueSearch || '';
    qSearch.addEventListener('input', () => {
      setState({ studioQueueSearch: qSearch.value, studioQueuePage: 1 });
      const curSt = getState();
      renderQueueList(right.querySelector('#studioQueueList'), curSt);
      renderQueuePagination(right.querySelector('#studioQueuePagination'), curSt);
      if (hasServerJobQuery()) {
        clearQueueSearchTimer();
        queueSearchTimer = setTimeout(() => {
          queueSearchTimer = null;
          void loadQueuePage({ page: 1 });
        }, SEARCH_DEBOUNCE_MS);
      }
    });

    const clearFinishedBtn = document.createElement('button');
    clearFinishedBtn.type = 'button';
    clearFinishedBtn.id = 'studioClearFinishedBtn';
    clearFinishedBtn.className = 'btn btn--sm';
    clearFinishedBtn.textContent = 'Clear Finished';
    clearFinishedBtn.hidden = true;
    clearFinishedBtn.addEventListener('click', () => {
      closeStudioRowMenu({ restoreFocus: false });
      openConfirmModal({
        title: 'Clear finished jobs?',
        body: 'Removes completed, failed, and cancelled Studio jobs from the queue. AI Employee task answers, Direct/Group chats, and generated Library media files are kept.',
        confirmLabel: 'Clear Finished',
        danger: true,
        onOpenChange: overlayHook,
        onConfirm: async () => {
          const res = await studioApi.clearFinishedJobs();
          const deleted = Number(res?.deleted ?? 0);
          queuePage = {
            ...queuePage,
            items: queuePage.items.filter((j) => !isClearableFinishedJob(j)),
            ready: false
          };
          for (const entry of batchJobsState.values()) {
            entry.items = entry.items.filter((j) => !isClearableFinishedJob(j));
            entry.rev = -1;
          }
          await refreshStudioState();
          showToast(
            deleted > 0
              ? `Cleared ${deleted} finished ${deleted === 1 ? 'job' : 'jobs'} from queue (Library media and AI Employee answers kept).`
              : 'No finished jobs to clear.',
            deleted > 0 ? 'ok' : 'info'
          );
        }
      });
    });

    const seenBtn = document.createElement('button');
    seenBtn.type = 'button';
    seenBtn.id = 'studioMarkSeenBtn';
    seenBtn.className = 'btn btn--sm';
    seenBtn.textContent = 'Mark Failed Seen';
    seenBtn.hidden = true;
    seenBtn.addEventListener('click', async () => {
      try {
        await studioApi.markFailedSeen();
        await refreshStudioState();
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });

    qTools.appendChild(qSearch);
    qTools.appendChild(clearFinishedBtn);
    qTools.appendChild(seenBtn);
    qHeadTop.appendChild(qTitle);
    qHeadTop.appendChild(qTools);

    const pills = document.createElement('div');
    pills.className = 'studio-filter-pills';
    for (const [id, label] of [
      ['all', 'All'],
      ['active', 'Active'],
      ['review', 'Review'],
      ['failed', 'Failed'],
      ['completed', 'Completed']
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-tab';
      btn.setAttribute('data-studio-qfilter', id);
      btn.textContent = label;
      btn.addEventListener('click', () => {
        clearQueueSearchTimer();
        setState({ studioQueueFilter: id, studioQueuePage: 1 });
        for (const p of pills.querySelectorAll('[data-studio-qfilter]')) {
          const active = p.getAttribute('data-studio-qfilter') === id;
          p.classList.toggle('is-active', active);
          p.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
        const curSt = getState();
        renderQueueList(right.querySelector('#studioQueueList'), curSt);
        renderQueuePagination(right.querySelector('#studioQueuePagination'), curSt);
        if (hasServerJobQuery()) {
          void loadQueuePage({ page: 1 });
        }
      });
      pills.appendChild(btn);
    }

    qHead.appendChild(qHeadTop);
    qHead.appendChild(pills);

    const queueList = document.createElement('div');
    queueList.id = 'studioQueueList';
    queueList.className = 'studio-queue-list';

    const queuePagination = document.createElement('div');
    queuePagination.id = 'studioQueuePagination';
    queuePagination.className = 'studio-pagination-dock';
    queuePagination.hidden = true;

    right.appendChild(qHead);
    right.appendChild(queueList);
    right.appendChild(queuePagination);

    grid.appendChild(left);
    grid.appendChild(right);
    pane.appendChild(grid);
    CustomSelect.initAll(left, { onOpenChange: overlayHook, overlay: true });
    syncComposerControls();
    syncAutoAlert(left);
    syncStudioSubmitState(left);
  } else {
    const k = st.studioComposerKind || 'image';
    const m = st.studioComposerMode || 'text';
    grid.querySelector('[data-studio-kind="image"]')?.classList.toggle('is-active', k === 'image');
    grid.querySelector('[data-studio-kind="video"]')?.classList.toggle('is-active', k === 'video');
    grid.querySelector('[data-studio-mode="text"]')?.classList.toggle('is-active', m === 'text');
    grid.querySelector('[data-studio-mode="reference"]')?.classList.toggle('is-active', m === 'reference');
    const refPanel = grid.querySelector('#studioRefPanel');
    if (refPanel) refPanel.hidden = m !== 'reference';
    const genBtn = grid.querySelector('#studioGenerateBtn');
    const nextGenLabel = k === 'video' ? 'Queue Video' : 'Queue Image';
    if (genBtn && genBtn._lastLabel !== nextGenLabel) {
      genBtn._lastLabel = nextGenLabel;
      genBtn.innerHTML = `${ICONS.sparkles}<span>${nextGenLabel}</span>`;
    }
    const accSel = grid.querySelector('#studioAccountSelect');
    if (accSel && accSel._accountsSig !== accountOptionsSig()) {
      const prev = accSel.value || 'auto';
      populateAccountSelect(accSel, { includeAuto: true, value: prev });
      CustomSelect.refresh(accSel);
    }
    syncAutoAlert(grid);
    syncStudioSubmitState(grid);
  }

  renderComposerRefs(
    grid.querySelector('#studioRefList'),
    grid.querySelector('#studioRefLimit')
  );

  const snap = getSnapshot(st);
  for (const p of grid.querySelectorAll('[data-studio-qfilter]')) {
    const active = p.getAttribute('data-studio-qfilter') === (st.studioQueueFilter || 'all');
    p.classList.toggle('is-active', active);
    p.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  const searchEl = grid.querySelector('#studioQueueSearch');
  if (searchEl && typeof document !== 'undefined' && document.activeElement !== searchEl) {
    const nextVal = st.studioQueueSearch || '';
    if (searchEl.value !== nextVal) searchEl.value = nextVal;
  }
  const clearFinishedBtn = grid.querySelector('#studioClearFinishedBtn');
  if (clearFinishedBtn) {
    clearFinishedBtn.hidden = !hasFinishedJobs(st);
  }
  const seenBtn = grid.querySelector('#studioMarkSeenBtn');
  if (seenBtn) {
    seenBtn.hidden = Number(snap.counts?.failedUnseen || 0) <= 0;
  }
  renderQueueList(grid.querySelector('#studioQueueList'), st);
  renderQueuePagination(grid.querySelector('#studioQueuePagination'), st);

  const currentKey = buildQueueQueryKey(
    st.studioQueueFilter || 'all',
    st.studioQueueSearch || '',
    st.studioQueuePage ?? 1,
    st.studioQueuePageSize ?? DEFAULT_PAGE_SIZE
  );
  const nextRev = Number(snap.rev ?? 0);
  if (hasServerJobQuery() && (nextRev !== lastQueueSnapshotRev || queuePage.key !== currentKey)) {
    lastQueueSnapshotRev = nextRev;
    void loadQueuePage();
  }
}

function filterJobs(jobs, filter, search) {
  const q = String(search || '').trim().toLowerCase();
  return (jobs || []).filter((j) => {
    if (filter === 'active' && !ACTIVE_JOB_STATES.has(j.state)) return false;
    if (filter === 'review' && j.state !== 'needs_review') return false;
    if (filter === 'failed' && j.state !== 'failed') return false;
    if (filter === 'completed' && j.state !== 'completed') return false;
    if (q && !String(j.prompt || '').toLowerCase().includes(q)) return false;
    return true;
  });
}

function jobRowSig(job) {
  const firstAsset = Array.isArray(job.assets) && job.assets.length > 0 ? job.assets[0] : null;
  return [
    job.id,
    job.kind || '',
    job.state || '',
    job.accountId || '',
    job.accountPref || '',
    job.boundAccountId || '',
    job.priority ?? 0,
    job.rev ?? 0,
    job.errorClass || '',
    job.errorMessage || '',
    job.prompt || '',
    firstAsset?.id || '',
    firstAsset?.kind || '',
    isTaskTurnJob(job) ? 1 : 0
  ].join('\u001f');
}

function buildJobMenuEntries(job) {
  const entries = [];
  const firstAsset = Array.isArray(job.assets) && job.assets.length > 0 ? job.assets[0] : null;

  if (job.state === 'completed' && firstAsset) {
    entries.push({
      action: 'preview',
      icon: ICONS.eye,
      label: 'Open Preview',
      opensModal: firstAsset.kind === 'image' || firstAsset.kind === 'video',
      onSelect: () => {
        if (firstAsset.kind === 'image' || firstAsset.kind === 'video') {
          openMediaPreviewModal({
            ...firstAsset,
            prompt: firstAsset.prompt || job.prompt || '',
            accountAlias: firstAsset.accountAlias || accountAliasOf(job.accountId || job.accountPref)
          });
        } else {
          return studioApi.openAssetFile(firstAsset.id);
        }
      }
    });
  }

  entries.push({
    action: 'details',
    icon: ICONS.info,
    label: 'Details',
    opensModal: true,
    onSelect: () => openJobDetailModal(job.id)
  });

  if (job.state === 'needs_review') {
    entries.push({
      action: 'import',
      icon: ICONS.download,
      label: 'Import',
      onSelect: async () => {
        await studioApi.resolveReview(job.id, 'import');
        await refreshStudioState();
      }
    });
    if (!isTaskTurnJob(job)) {
      entries.push({
        action: 'resend',
        icon: ICONS.reload,
        label: 'Resend',
        onSelect: async () => {
          await studioApi.resolveReview(job.id, 'resend');
          await refreshStudioState();
        }
      });
    }
    entries.push({
      action: 'dismiss',
      icon: ICONS.close,
      label: 'Dismiss',
      onSelect: async () => {
        await studioApi.resolveReview(job.id, 'dismiss');
        await refreshStudioState();
      }
    });
  }

  if (PRIORITIZE_JOB_STATES.has(job.state)) {
    entries.push({
      action: 'prioritize',
      icon: ICONS.zap,
      label: 'Prioritize',
      onSelect: async () => {
        await studioApi.prioritizeJob(job.id);
        await refreshStudioState();
      }
    });
    if (!isTaskTurnJob(job) && !job.boundAccountId) {
      entries.push({
        action: 'change-account',
        icon: ICONS.swap,
        label: 'Change Account',
        opensModal: true,
        onSelect: () => openChangeAccountModal(job)
      });
    }
  }

  if (COOLDOWN_JOB_STATES.has(job.state)) {
    entries.push({
      action: 'retry-now',
      icon: ICONS.reload,
      label: 'Retry Now',
      onSelect: async () => {
        await studioApi.retryNow(job.id);
        await refreshStudioState();
      }
    });
  }

  if (
    (job.state === 'failed' || job.state === 'cancelled') &&
    job.errorClass !== 'CONTENT_REFUSED' &&
    job.errorClass !== 'REGION_UNAVAILABLE' &&
    !isTaskTurnJob(job)
  ) {
    entries.push({
      action: 'retry',
      icon: ICONS.reload,
      label: 'Retry',
      onSelect: async () => {
        await studioApi.retryJob(job.id);
        await refreshStudioState();
      }
    });
  }

  if (ACTIVE_JOB_STATES.has(job.state)) {
    const stopRemote = STOP_REMOTE_JOB_STATES.has(job.state);
    entries.push({
      action: 'cancel',
      icon: ICONS.xCircle,
      label: 'Cancel',
      onSelect: async () => {
        if (stopRemote) {
          await studioApi.cancelJob(job.id, { stopRemote: true });
        } else {
          await studioApi.cancelJob(job.id);
        }
        await refreshStudioState();
      }
    });
  }

  if (FINISHED_JOB_STATES.has(job.state) && !isTaskTurnJob(job)) {
    if (entries.length > 0) {
      entries.push({ type: 'sep' });
    }
    entries.push({
      action: 'delete',
      icon: ICONS.trash,
      label: 'Delete',
      danger: true,
      onSelect: async () => {
        await studioApi.deleteJob(job.id);
        queuePage = {
          ...queuePage,
          items: queuePage.items.filter((j) => j.id !== job.id),
          ready: false
        };
        for (const entry of batchJobsState.values()) {
          entry.items = entry.items.filter((j) => j.id !== job.id);
          entry.rev = -1;
        }
        await refreshStudioState();
        showToast('Removed job from queue (Library media kept).', 'info');
      }
    });
  }

  return entries;
}

function openJobRowMenu(triggerEl, row, { focusMode = 'menu' } = {}) {
  const job = row?._job;
  if (!job) return;
  openStudioRowMenu({
    triggerEl,
    hostEl: row,
    ariaLabel: 'Job actions',
    defaultTitle: 'Job actions',
    entries: buildJobMenuEntries(job),
    focusMode
  });
}

function createQueueRow(job) {
  const row = document.createElement('div');
  row.className = 'studio-job-row';
  row.setAttribute('data-studio-job-id', job.id);

  const main = document.createElement('div');
  main.className = 'studio-job-main';
  main.setAttribute('data-role', 'job-main');

  const metaRow = document.createElement('div');
  metaRow.className = 'studio-job-meta';
  const kBadge = document.createElement('span');
  kBadge.className = 'badge';
  kBadge.setAttribute('data-role', 'job-kind');
  const accSpan = document.createElement('span');
  accSpan.className = 'wf-item-meta';
  accSpan.setAttribute('data-role', 'job-account');
  const timeSpan = document.createElement('span');
  timeSpan.className = 'wf-item-meta tabular-nums';
  timeSpan.setAttribute('data-role', 'job-time');
  metaRow.appendChild(kBadge);
  metaRow.appendChild(accSpan);
  metaRow.appendChild(timeSpan);

  const prompt = document.createElement('div');
  prompt.className = 'studio-job-prompt';
  prompt.setAttribute('data-role', 'job-prompt');

  const err = document.createElement('div');
  err.className = 'studio-job-err field-hint wf-text-err';
  err.setAttribute('data-role', 'job-error');
  err.hidden = true;

  main.appendChild(metaRow);
  main.appendChild(prompt);
  main.appendChild(err);

  const right = document.createElement('div');
  right.className = 'studio-job-right';
  right.setAttribute('data-role', 'job-right');

  const sBadge = document.createElement('span');
  sBadge.setAttribute('data-role', 'job-status');

  const menuBtn = document.createElement('button');
  menuBtn.type = 'button';
  menuBtn.className = 'btn btn--ghost btn--icon studio-row-menu-btn';
  menuBtn.setAttribute('data-action', 'job-menu');
  menuBtn.setAttribute('aria-haspopup', 'menu');
  menuBtn.setAttribute('aria-expanded', 'false');
  menuBtn.setAttribute('aria-label', 'Job actions');
  menuBtn.title = 'Job actions';
  menuBtn.innerHTML = ICONS.chevronDown;

  menuBtn.addEventListener('click', (event) => {
    event.stopPropagation?.();
    const isKeyboardClick = event.detail === 0;
    openJobRowMenu(menuBtn, row, { focusMode: isKeyboardClick ? 'first' : 'menu' });
  });
  menuBtn.addEventListener('keydown', (event) => {
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Enter' ||
      event.key === ' '
    ) {
      event.preventDefault?.();
      event.stopPropagation?.();
      openJobRowMenu(menuBtn, row, { focusMode: event.key === 'ArrowUp' ? 'last' : 'first' });
    }
  });

  right.appendChild(sBadge);
  right.appendChild(menuBtn);

  row.appendChild(main);
  row.appendChild(right);

  patchQueueRow(row, job);
  return row;
}

function patchQueueRow(row, job) {
  row._job = job;
  const meta = JOB_STATE_META[job.state] || JOB_STATE_META.queued;
  const isRunning = RUNNING_JOB_STATES.has(job.state);
  syncRowBorderGlow(row, isRunning);
  row.classList.toggle('is-settled', SETTLED_JOB_STATES.has(job.state));

  setTextIfChanged(row.querySelector('[data-role="job-kind"]'), String(job.kind || '').toUpperCase());
  setTextIfChanged(
    row.querySelector('[data-role="job-account"]'),
    accountAliasOf(job.accountId || job.accountPref)
  );
  setTextIfChanged(row.querySelector('[data-role="job-time"]'), formatRelativeTime(job.updatedAt));

  const promptText = String(job.prompt || '');
  const promptEl = row.querySelector('[data-role="job-prompt"]');
  if (promptEl) {
    setTextIfChanged(promptEl, promptText);
    if (promptText.length > PROMPT_TOOLTIP_MIN_LEN) {
      if (promptEl.getAttribute('title') !== promptText) {
        promptEl.setAttribute('title', promptText);
      }
    } else if (promptEl.hasAttribute('title')) {
      promptEl.removeAttribute('title');
    }
  }

  const errEl = row.querySelector('[data-role="job-error"]');
  if (errEl) {
    const hasErr = Boolean(job.errorMessage);
    errEl.hidden = !hasErr;
    setTextIfChanged(errEl, job.errorMessage || '');
  }

  const statusEl = row.querySelector('[data-role="job-status"]');
  if (statusEl) {
    if (statusEl.className !== meta.dotBadge) statusEl.className = meta.dotBadge;
    setTextIfChanged(statusEl, meta.label);
  }

  const menuBtn = row.querySelector('[data-action="job-menu"]');
  if (menuBtn) {
    const isMenuOpen = activeStudioMenu?.triggerEl === menuBtn;
    row.classList.toggle('is-menu-open', isMenuOpen);
    menuBtn.setAttribute('aria-expanded', isMenuOpen ? 'true' : 'false');
    if (isMenuOpen) {
      menuBtn.removeAttribute('title');
      menuBtn.removeAttribute('data-rj-saved-title');
    } else if (!menuBtn.hasAttribute('title') && !menuBtn.hasAttribute('data-rj-saved-title')) {
      menuBtn.title = 'Job actions';
    }
  }

  row._sig = jobRowSig(job);
}

function reconcileCompactJobRows(container, jobs) {
  const existing = new Map();
  for (const child of container.children) {
    const id = child.getAttribute?.('data-studio-job-id');
    if (id) existing.set(id, child);
  }

  const nodes = [];
  for (const job of jobs) {
    const sig = jobRowSig(job);
    let row = existing.get(job.id);
    if (!row) {
      row = createQueueRow(job);
    } else if (row._sig !== sig) {
      patchQueueRow(row, job);
    } else {
      row._job = job;
      setTextIfChanged(
        row.querySelector('[data-role="job-time"]'),
        formatRelativeTime(job.updatedAt)
      );
    }
    nodes.push(row);
  }
  reconcileKeyedChildren(container, nodes);
}

function getDisplayedQueueData(st) {
  const filter = st.studioQueueFilter || 'all';
  const search = st.studioQueueSearch || '';
  const page = normalizePageNumber(st.studioQueuePage ?? 1);
  const pageSize = normalizePageSize(st.studioQueuePageSize ?? DEFAULT_PAGE_SIZE);
  const key = buildQueueQueryKey(filter, search, page, pageSize);
  if (hasServerJobQuery() && queuePage.ready && queuePage.key === key) {
    const totalItems = queuePage.total;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    return {
      items: queuePage.items,
      page: Math.min(page, totalPages),
      pageSize,
      totalItems,
      totalPages
    };
  }
  const filtered = filterJobs(getSnapshot(st).jobs, filter, search);
  return paginateItems(filtered, page, pageSize);
}

function renderQueuePagination(bar, st = getState()) {
  if (!bar) return;
  const data = getDisplayedQueueData(st);
  const sig = `${data.page}|${data.totalPages}|${data.totalItems}|${data.pageSize}`;
  if (bar._sig === sig) {
    return;
  }
  bar._sig = sig;
  mountPaginationBar(bar, {
    page: data.page,
    totalPages: data.totalPages,
    totalItems: data.totalItems,
    pageSize: data.pageSize,
    pageSizeOptions: DEFAULT_PAGE_SIZE_OPTIONS,
    onOpenChange: overlayHook,
    onPageChange: (nextPage) => {
      setState({ studioQueuePage: nextPage });
      if (hasServerJobQuery()) {
        void loadQueuePage({ page: nextPage });
      } else if (activeRoot) {
        const nextSt = getState();
        renderQueueList(activeRoot.querySelector('#studioQueueList'), nextSt);
        renderQueuePagination(activeRoot.querySelector('#studioQueuePagination'), nextSt);
      }
    },
    onPageSizeChange: (nextSize) => {
      setState({ studioQueuePageSize: nextSize, studioQueuePage: 1 });
      if (hasServerJobQuery()) {
        void loadQueuePage({ page: 1, pageSize: nextSize });
      } else if (activeRoot) {
        const nextSt = getState();
        renderQueueList(activeRoot.querySelector('#studioQueueList'), nextSt);
        renderQueuePagination(activeRoot.querySelector('#studioQueuePagination'), nextSt);
      }
    }
  });
}

function renderQueueList(container, st) {
  if (!container) return;
  const snap = getSnapshot(st);
  const filter = st.studioQueueFilter || 'all';
  const search = String(st.studioQueueSearch || '').trim();
  const { items: jobs, totalItems } = getDisplayedQueueData(st);
  preserveScrollTop(container, () => {
    if (jobs.length === 0) {
      const hasGlobalJobs =
        (snap.jobs || []).length > 0 ||
        Number(snap.counts?.unfinished || 0) > 0 ||
        (filter === 'all' && !search && totalItems > 0);
      const emptyKind = hasGlobalJobs ? 'filtered' : 'global';
      if (container._emptyKind !== emptyKind || container.childNodes.length === 0) {
        container._emptyKind = emptyKind;
        container.innerHTML = '';
        if (emptyKind === 'global') {
          container.appendChild(buildQueueEmptyCard());
        } else {
          const empty = document.createElement('div');
          empty.className = 'wf-list-empty';
          empty.textContent = 'No jobs match the current filter.';
          container.appendChild(empty);
        }
      }
      return;
    }

    if (container._emptyKind) {
      container._emptyKind = null;
      container.innerHTML = '';
    }

    reconcileCompactJobRows(container, jobs);
  });
}

function getBatchJobsEntry(batchId) {
  let entry = batchJobsState.get(batchId);
  if (!entry) {
    entry = { items: [], loading: false, loaded: false, rev: -1, seq: 0 };
    batchJobsState.set(batchId, entry);
  }
  return entry;
}

function renderBatchChildJobs(card, b) {
  const jobsEl = card?.querySelector?.('[data-role="batch-jobs"]');
  if (!jobsEl) return;
  const entry = getBatchJobsEntry(b.id);
  const fallbackItems = (getSnapshot().jobs || []).filter((j) => j.batchId === b.id);
  const items = entry.loaded ? entry.items : fallbackItems;

  if (items.length === 0) {
    const msg = entry.loading && !entry.loaded
      ? 'Loading batch jobs\u2026'
      : b.state === 'draft'
        ? 'Draft batch. Click Start to enqueue jobs.'
        : 'No jobs in this batch.';
    if (jobsEl._emptyMsg !== msg || jobsEl.childNodes.length === 0) {
      jobsEl._emptyMsg = msg;
      jobsEl.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'wf-list-empty studio-batch-jobs-empty';
      empty.textContent = msg;
      jobsEl.appendChild(empty);
    }
    return;
  }

  if (jobsEl._emptyMsg) {
    jobsEl._emptyMsg = null;
    jobsEl.innerHTML = '';
  }
  reconcileCompactJobRows(jobsEl, items);
}

async function loadBatchJobs(batchId, snapRev = Number(getSnapshot().rev ?? 0)) {
  const entry = getBatchJobsEntry(batchId);
  const seq = ++entry.seq;
  entry.loading = true;
  entry.rev = snapRev;

  let items = null;
  if (hasServerJobQuery()) {
    try {
      const res = await studioApi.queryJobs({ batchId, limit: 100, offset: 0 });
      if (seq !== entry.seq) return;
      const raw = Array.isArray(res?.items) ? res.items : [];
      items = raw.some((j) => j.batchId !== batchId)
        ? raw.filter((j) => j.batchId === batchId)
        : raw;
    } catch {
      if (seq !== entry.seq) return;
      items = (getSnapshot().jobs || []).filter((j) => j.batchId === batchId);
    }
  } else {
    items = (getSnapshot().jobs || []).filter((j) => j.batchId === batchId);
  }

  entry.items = items;
  entry.loaded = true;
  entry.loading = false;

  if (!activeRoot || normalizeStudioTab(getState().studioTab) !== 'batches') return;
  const card = activeRoot.querySelector(`[data-studio-batch-id="${batchId}"]`);
  if (card && card._batch && expandedBatchIds.has(batchId)) {
    renderBatchChildJobs(card, card._batch);
  }
}

function buildBatchPrimaryAction(acts, b) {
  acts.innerHTML = '';
  const addBtn = (label, cls, fn, iconHtml = '') => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    if (iconHtml) {
      btn.innerHTML = `${iconHtml}<span>${label}</span>`;
    } else {
      btn.textContent = label;
    }
    btn.addEventListener('click', (event) => {
      event.stopPropagation?.();
      btn.disabled = true;
      Promise.resolve(fn())
        .then(() => refreshStudioState())
        .catch((err) => showToast(formatIpcError(err), 'err'))
        .finally(() => {
          btn.disabled = false;
        });
    });
    acts.appendChild(btn);
  };

  if (b.state === 'draft') {
    addBtn('Start', 'btn btn--accent-soft btn--sm', () => studioApi.startBatch(b.id));
  } else if (b.state === 'running') {
    addBtn('Pause', 'btn btn--sm', () => studioApi.pauseBatch(b.id));
  } else if (b.state === 'paused') {
    addBtn('Resume', 'btn btn--accent-soft btn--sm', () => studioApi.resumeBatch(b.id));
  } else if (b.state === 'completed' || b.state === 'failed' || b.state === 'cancelled') {
    addBtn(
      'Export CSV',
      'btn btn--sm',
      async () => {
        const res = await studioApi.exportBatchCsv(b.id);
        if (!res?.canceled) showToast('Exported batch CSV', 'ok');
      },
      ICONS.download
    );
  }
}

function buildBatchMenuEntries(b) {
  const entries = [];
  const failedCount = Number(b.counts?.failed || 0);

  if (failedCount > 0) {
    entries.push({
      action: 'retry-failed',
      icon: ICONS.reload,
      label: 'Retry Failed',
      onSelect: async () => {
        await studioApi.retryBatchFailed(b.id);
        await refreshStudioState();
      }
    });
  }

  if (b.state === 'running' || b.state === 'paused') {
    entries.push({
      action: 'cancel-remaining',
      icon: ICONS.xCircle,
      label: 'Cancel Remaining',
      onSelect: async () => {
        await studioApi.cancelBatchRemaining(b.id);
        await refreshStudioState();
      }
    });
  }

  if (b.state !== 'draft') {
    entries.push({
      action: 'export-csv',
      icon: ICONS.download,
      label: 'Export CSV',
      onSelect: async () => {
        const res = await studioApi.exportBatchCsv(b.id);
        if (!res?.canceled) showToast('Exported batch CSV', 'ok');
      }
    });
  }

  if (DELETABLE_BATCH_STATES.has(b.state)) {
    if (entries.length > 0) {
      entries.push({ type: 'sep' });
    }
    entries.push({
      action: 'delete-batch',
      icon: ICONS.trash,
      label: 'Delete Batch',
      danger: true,
      opensModal: true,
      onSelect: () => {
        openConfirmModal({
          title: 'Delete batch?',
          body: `Delete batch "${b.name}" and its job records from the queue? Generated media files in Library are kept.`,
          confirmLabel: 'Delete Batch',
          danger: true,
          onOpenChange: overlayHook,
          onConfirm: async () => {
            const hasDeleteBatch = typeof globalThis.rjMusmul?.studio?.deleteBatch === 'function';
            if (b.state === 'draft' && !hasDeleteBatch) {
              await studioApi.deleteBatchDraft(b.id);
            } else {
              await studioApi.deleteBatch(b.id);
            }
            expandedBatchIds.delete(b.id);
            batchJobsState.delete(b.id);
            await refreshStudioState();
            showToast('Deleted batch (Library media kept).', 'info');
          }
        });
      }
    });
  }

  return entries;
}

function openBatchRowMenu(triggerEl, card, { focusMode = 'menu' } = {}) {
  const b = card?._batch;
  if (!b) return;
  openStudioRowMenu({
    triggerEl,
    hostEl: card,
    ariaLabel: 'Batch actions',
    defaultTitle: 'Batch actions',
    entries: buildBatchMenuEntries(b),
    focusMode
  });
}

function toggleBatchExpanded(card) {
  const b = card?._batch;
  if (!b) return;
  const isNowExpanded = !expandedBatchIds.has(b.id);
  if (isNowExpanded) {
    expandedBatchIds.add(b.id);
  } else {
    expandedBatchIds.delete(b.id);
    if (activeStudioMenu && card.contains?.(activeStudioMenu.triggerEl)) {
      closeStudioRowMenu({ restoreFocus: false });
    }
  }
  const snapRev = Number(getSnapshot().rev ?? 0);
  patchBatchCard(card, b, snapRev);
  if (isNowExpanded) {
    renderBatchChildJobs(card, b);
    void loadBatchJobs(b.id, snapRev);
  }
}

function createBatchCard(b, snapRev) {
  const card = document.createElement('div');
  card.className = 'studio-batch-card';
  card.setAttribute('data-studio-batch-id', b.id);

  const head = document.createElement('div');
  head.className = 'studio-batch-head';
  head.setAttribute('data-role', 'batch-head');

  const main = document.createElement('div');
  main.className = 'studio-batch-main';

  const chevronBtn = document.createElement('button');
  chevronBtn.type = 'button';
  chevronBtn.className = 'btn btn--ghost btn--icon studio-batch-chevron-btn';
  chevronBtn.setAttribute('data-action', 'batch-toggle');
  chevronBtn.setAttribute('aria-expanded', 'false');
  chevronBtn.setAttribute('aria-label', 'Toggle batch jobs');
  chevronBtn.innerHTML = ICONS.chevronRight;
  chevronBtn.addEventListener('click', (event) => {
    event.stopPropagation?.();
    toggleBatchExpanded(card);
  });

  const textWrap = document.createElement('div');
  textWrap.className = 'studio-batch-text';
  const name = document.createElement('span');
  name.className = 'wf-item-title';
  name.setAttribute('data-role', 'batch-name');
  const metaLine = document.createElement('div');
  metaLine.className = 'wf-item-meta tabular-nums';
  metaLine.setAttribute('data-role', 'batch-meta');
  textWrap.appendChild(name);
  textWrap.appendChild(metaLine);

  main.appendChild(chevronBtn);
  main.appendChild(textWrap);

  const right = document.createElement('div');
  right.className = 'studio-batch-right';
  const badge = document.createElement('span');
  badge.setAttribute('data-role', 'batch-badge');
  const acts = document.createElement('div');
  acts.className = 'wf-inline-actions studio-batch-actions';
  acts.setAttribute('data-role', 'batch-actions');

  const menuBtn = document.createElement('button');
  menuBtn.type = 'button';
  menuBtn.className = 'btn btn--ghost btn--icon studio-batch-menu-btn';
  menuBtn.setAttribute('data-action', 'batch-menu');
  menuBtn.setAttribute('aria-haspopup', 'menu');
  menuBtn.setAttribute('aria-expanded', 'false');
  menuBtn.setAttribute('aria-label', 'Batch actions');
  menuBtn.title = 'Batch actions';
  menuBtn.innerHTML = ICONS.chevronDown;

  menuBtn.addEventListener('click', (event) => {
    event.stopPropagation?.();
    const isKeyboardClick = event.detail === 0;
    openBatchRowMenu(menuBtn, card, { focusMode: isKeyboardClick ? 'first' : 'menu' });
  });
  menuBtn.addEventListener('keydown', (event) => {
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Enter' ||
      event.key === ' '
    ) {
      event.preventDefault?.();
      event.stopPropagation?.();
      openBatchRowMenu(menuBtn, card, { focusMode: event.key === 'ArrowUp' ? 'last' : 'first' });
    }
  });

  right.appendChild(badge);
  right.appendChild(acts);
  right.appendChild(menuBtn);

  head.appendChild(main);
  head.appendChild(right);
  head.addEventListener('click', (event) => {
    const target = event?.target;
    if (target && (target.tagName === 'BUTTON' || target.closest?.('button'))) {
      return;
    }
    toggleBatchExpanded(card);
  });

  const body = document.createElement('div');
  body.className = 'studio-batch-body';
  body.setAttribute('data-role', 'batch-body');
  body.hidden = true;

  const jobsWrap = document.createElement('div');
  jobsWrap.className = 'studio-batch-jobs';
  jobsWrap.setAttribute('data-role', 'batch-jobs');
  body.appendChild(jobsWrap);

  card.appendChild(head);
  card.appendChild(body);

  patchBatchCard(card, b, snapRev);
  return card;
}

function patchBatchCard(card, b, snapRev = Number(getSnapshot().rev ?? 0)) {
  card._batch = b;
  const meta = BATCH_STATE_META[b.state] || BATCH_STATE_META.draft;
  const c = b.counts || { total: 0, completed: 0, failed: 0, needsReview: 0 };
  const actsSig = `${b.state}`;
  const isExpanded = expandedBatchIds.has(b.id);

  syncRowBorderGlow(card, b.state === 'running');
  card.classList.toggle('is-expanded', isExpanded);
  setTextIfChanged(card.querySelector('[data-role="batch-name"]'), b.name);
  const badgeEl = card.querySelector('[data-role="batch-badge"]');
  if (badgeEl) {
    if (badgeEl.className !== meta.dotBadge) badgeEl.className = meta.dotBadge;
    setTextIfChanged(badgeEl, meta.label);
  }
  if (card._actionsSig !== actsSig) {
    card._actionsSig = actsSig;
    buildBatchPrimaryAction(card.querySelector('[data-role="batch-actions"]'), b);
  }
  setTextIfChanged(
    card.querySelector('[data-role="batch-meta"]'),
    `${c.completed}/${c.total} completed · Failed: ${c.failed} · Review: ${c.needsReview}`
  );

  const chevronBtn = card.querySelector('[data-action="batch-toggle"]');
  if (chevronBtn) {
    chevronBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
  }
  const bodyEl = card.querySelector('[data-role="batch-body"]');
  if (bodyEl) {
    bodyEl.hidden = !isExpanded;
  }

  const menuBtn = card.querySelector('[data-action="batch-menu"]');
  if (menuBtn) {
    const isMenuOpen = activeStudioMenu?.triggerEl === menuBtn;
    card.classList.toggle('is-menu-open', isMenuOpen);
    menuBtn.setAttribute('aria-expanded', isMenuOpen ? 'true' : 'false');
    if (isMenuOpen) {
      menuBtn.removeAttribute('title');
      menuBtn.removeAttribute('data-rj-saved-title');
    } else if (!menuBtn.hasAttribute('title') && !menuBtn.hasAttribute('data-rj-saved-title')) {
      menuBtn.title = 'Batch actions';
    }
  }

  if (isExpanded) {
    renderBatchChildJobs(card, b);
    const entry = getBatchJobsEntry(b.id);
    if (!entry.loading && (!entry.loaded || entry.rev !== snapRev)) {
      void loadBatchJobs(b.id, snapRev);
    }
  }
}

function renderBatchesPane(pane, st) {
  const snap = getSnapshot(st);
  const batches = snap.batches || [];
  let wrap = pane.querySelector('#studioBatchesPane');
  if (!wrap) {
    clearPane(pane);
    wrap = document.createElement('div');
    wrap.id = 'studioBatchesPane';
    wrap.className = 'studio-section';

    const head = document.createElement('div');
    head.className = 'wf-pane-head';
    const title = document.createElement('h3');
    title.id = 'studioBatchesTitle';
    title.className = 'rc-settings-section-title';
    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.id = 'studioNewBatchBtn';
    newBtn.className = 'btn btn--accent-soft btn--sm';
    newBtn.innerHTML = `${ICONS.plus}<span>New Batch</span>`;
    newBtn.addEventListener('click', openBatchBuilderModal);
    head.appendChild(title);
    head.appendChild(newBtn);

    const list = document.createElement('div');
    list.id = 'studioBatchList';
    list.className = 'wf-card-list';
    wrap.appendChild(head);
    wrap.appendChild(list);
    pane.appendChild(wrap);
  }

  setTextIfChanged(wrap.querySelector('#studioBatchesTitle'), `Batches (${batches.length})`);
  const list = wrap.querySelector('#studioBatchList');
  if (!list) return;

  if (batches.length === 0) {
    if (list._empty !== true || list.childNodes.length === 0) {
      list._empty = true;
      list.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'wf-list-empty';
      empty.textContent = 'No batches yet. Create a batch from text or CSV prompts.';
      list.appendChild(empty);
    }
    return;
  }

  if (list._empty) {
    list._empty = false;
    list.innerHTML = '';
  }

  const existing = new Map();
  for (const child of list.children) {
    const id = child.getAttribute?.('data-studio-batch-id');
    if (id) existing.set(id, child);
  }

  const snapRev = Number(snap.rev ?? 0);
  const nodes = [];
  for (const b of batches) {
    let card = existing.get(b.id);
    if (!card) {
      card = createBatchCard(b, snapRev);
    } else {
      patchBatchCard(card, b, snapRev);
    }
    nodes.push(card);
  }
  reconcileKeyedChildren(list, nodes);
}

function buildChainActions(acts, c) {
  acts.innerHTML = '';
  const detBtn = document.createElement('button');
  detBtn.type = 'button';
  detBtn.className = 'btn btn--sm';
  detBtn.textContent = 'Details';
  detBtn.addEventListener('click', () => openChainDetailModal(c.id));
  acts.appendChild(detBtn);
  if (['running', 'waiting', 'needs_review'].includes(c.status)) {
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn--danger-quiet btn--sm';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', async () => {
      try {
        await studioApi.cancelChain(c.id);
        await refreshStudioState();
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });
    acts.appendChild(cancelBtn);
  }
  if (['stopped', 'cancelled', 'needs_review'].includes(c.status)) {
    const contBtn = document.createElement('button');
    contBtn.type = 'button';
    contBtn.className = 'btn btn--accent-soft btn--sm';
    contBtn.textContent = 'Continue';
    contBtn.addEventListener('click', async () => {
      try {
        await studioApi.continueChain(c.id);
        await refreshStudioState();
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });
    acts.appendChild(contBtn);
  }
}

function createChainCard(c) {
  const card = document.createElement('div');
  card.className = 'studio-chain-card';
  card.setAttribute('data-studio-chain-id', c.id);

  const top = document.createElement('div');
  top.className = 'studio-job-top';
  const left = document.createElement('div');
  left.className = 'wf-inline-actions';
  const badge = document.createElement('span');
  badge.setAttribute('data-role', 'chain-badge');
  const modeBadge = document.createElement('span');
  modeBadge.className = 'badge';
  modeBadge.setAttribute('data-role', 'chain-mode');
  const steps = document.createElement('span');
  steps.className = 'wf-item-meta tabular-nums';
  steps.setAttribute('data-role', 'chain-steps');
  left.appendChild(badge);
  left.appendChild(modeBadge);
  left.appendChild(steps);

  const acts = document.createElement('div');
  acts.className = 'wf-inline-actions';
  acts.setAttribute('data-role', 'chain-actions');
  top.appendChild(left);
  top.appendChild(acts);
  card.appendChild(top);

  const dir = document.createElement('div');
  dir.className = 'studio-job-prompt';
  dir.setAttribute('data-role', 'chain-directive');
  dir.hidden = true;
  card.appendChild(dir);

  const reason = document.createElement('div');
  reason.className = 'field-hint';
  reason.setAttribute('data-role', 'chain-reason');
  reason.hidden = true;
  card.appendChild(reason);

  patchChainCard(card, c);
  return card;
}

function patchChainCard(card, c) {
  const meta = CHAIN_STATE_META[c.status] || CHAIN_STATE_META.running;
  const badgeEl = card.querySelector('[data-role="chain-badge"]');
  if (badgeEl) {
    if (badgeEl.className !== meta.badge) badgeEl.className = meta.badge;
    setTextIfChanged(badgeEl, meta.label);
  }
  setTextIfChanged(
    card.querySelector('[data-role="chain-mode"]'),
    c.mode === 'directive' ? 'Directive' : 'Auto'
  );
  const totalSteps = c.plan?.value || c.maxSteps;
  const targetText = c.plan?.type === 'target'
    ? `Target ${c.plan.value}s`
    : `${c.stepsDone}/${totalSteps} ${Number(totalSteps) === 1 ? 'step' : 'steps'}`;
  setTextIfChanged(
    card.querySelector('[data-role="chain-steps"]'),
    `${targetText}${c.lastDurationMs ? ` · ${formatDuration(c.lastDurationMs)}` : ''}`
  );
  if (card._actionsSig !== c.status) {
    card._actionsSig = c.status;
    buildChainActions(card.querySelector('[data-role="chain-actions"]'), c);
  }
  const dirEl = card.querySelector('[data-role="chain-directive"]');
  if (dirEl) {
    dirEl.hidden = !c.directive;
    setTextIfChanged(dirEl, c.directive || '');
  }
  const reasonEl = card.querySelector('[data-role="chain-reason"]');
  if (reasonEl) {
    reasonEl.hidden = !c.reason;
    setTextIfChanged(reasonEl, c.reason || '');
  }
}

function renderChainsPane(pane, st) {
  const snap = getSnapshot(st);
  const chains = snap.chains || [];
  let wrap = pane.querySelector('#studioChainsPane');
  if (!wrap) {
    clearPane(pane);
    wrap = document.createElement('div');
    wrap.id = 'studioChainsPane';
    wrap.className = 'studio-section';

    const head = document.createElement('div');
    head.className = 'wf-pane-head';
    const title = document.createElement('h3');
    title.id = 'studioChainsTitle';
    title.className = 'rc-settings-section-title';
    head.appendChild(title);

    const list = document.createElement('div');
    list.id = 'studioChainList';
    list.className = 'wf-card-list';
    wrap.appendChild(head);
    wrap.appendChild(list);
    pane.appendChild(wrap);
  }

  setTextIfChanged(
    wrap.querySelector('#studioChainsTitle'),
    `Video Extend Chains (${chains.length})`
  );
  const list = wrap.querySelector('#studioChainList');
  if (!list) return;

  if (chains.length === 0) {
    if (list._empty !== true || list.childNodes.length === 0) {
      list._empty = true;
      list.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'wf-list-empty';
      empty.textContent = 'No video extend chains yet. Start one from a video in Library.';
      list.appendChild(empty);
    }
    return;
  }

  if (list._empty) {
    list._empty = false;
    list.innerHTML = '';
  }

  const existing = new Map();
  for (const child of list.children) {
    const id = child.getAttribute?.('data-studio-chain-id');
    if (id) existing.set(id, child);
  }

  const nodes = [];
  for (const c of chains) {
    let card = existing.get(c.id);
    if (!card) {
      card = createChainCard(c);
    } else {
      patchChainCard(card, c);
    }
    nodes.push(card);
  }
  reconcileKeyedChildren(list, nodes);
}

function getDisplayedLibraryData(st) {
  const rawItems = st.studioAssets?.items || [];
  const page = normalizePageNumber(st.studioLibraryPage ?? 1);
  const pageSize = normalizePageSize(st.studioLibraryPageSize ?? DEFAULT_PAGE_SIZE);
  const filter = st.studioLibraryFilter || 'all';
  const search = String(st.studioLibrarySearch || '').trim();
  const key = buildLibraryQueryKey(filter, search, page, pageSize);

  if (rawItems.length > pageSize) {
    return paginateItems(rawItems, page, pageSize);
  }
  const totalItems =
    libraryPageMeta.ready && libraryPageMeta.key === key
      ? libraryPageMeta.total
      : Math.max(rawItems.length, Number(st.studioAssets?.total ?? rawItems.length));
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  return {
    items: rawItems,
    page: Math.min(page, totalPages),
    pageSize,
    totalItems,
    totalPages
  };
}

function syncLibrarySelectionVisuals(grid) {
  if (grid) {
    grid.classList.toggle('has-selection', selectedAssetIds.size > 0);
  }
}

function syncVisibleAssetCheckboxes(grid) {
  if (!grid) return;
  for (const child of grid.children) {
    const id = child.getAttribute?.('data-studio-asset-id');
    const check = child.querySelector?.('.studio-asset-check');
    if (id && check) {
      check.checked = selectedAssetIds.has(id);
    }
  }
  syncLibrarySelectionVisuals(grid);
}

function renderLibrarySelectionBar(bar, st) {
  if (!bar) return;
  const items = getDisplayedLibraryData(st).items;
  for (const id of [...selectedAssetIds]) {
    if (!items.some((a) => a.id === id)) selectedAssetIds.delete(id);
  }
  syncLibrarySelectionVisuals(activeRoot?.querySelector('#studioLibraryGrid'));
  if (selectedAssetIds.size === 0) {
    bar.hidden = true;
    bar._count = 0;
    return;
  }
  bar.hidden = false;
  if (bar._count === selectedAssetIds.size && bar.childNodes.length > 0) {
    return;
  }
  bar._count = selectedAssetIds.size;
  bar.innerHTML = '';
  const count = document.createElement('span');
  count.className = 'field-hint tabular-nums';
  count.textContent = `${selectedAssetIds.size} selected`;
  const batchBtn = document.createElement('button');
  batchBtn.type = 'button';
  batchBtn.className = 'btn btn--accent-soft btn--sm';
  batchBtn.textContent = 'Create Video Batch';
  batchBtn.addEventListener('click', async () => {
    const imgIds = [...selectedAssetIds].filter(
      (id) => (getState().studioAssets?.items || []).find((a) => a.id === id)?.kind === 'image'
    );
    if (imgIds.length === 0) {
      showToast('Select at least one image asset.', 'warn');
      return;
    }
    try {
      await studioApi.batchFromAssets(imgIds);
      selectedAssetIds.clear();
      lastAssetAnchorIdx = -1;
      setState({ studioTab: 'batches' });
      showToast('Created video batch draft', 'ok');
      await refreshStudioState();
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    }
  });
  const trashBtn = document.createElement('button');
  trashBtn.type = 'button';
  trashBtn.className = 'btn btn--danger-quiet btn--sm';
  trashBtn.textContent = 'Move to Trash';
  trashBtn.addEventListener('click', () => {
    const ids = [...selectedAssetIds];
    openConfirmModal({
      title: 'Move to Trash',
      body: `Move ${ids.length} selected ${ids.length === 1 ? 'asset' : 'assets'} to OS Trash?`,
      confirmLabel: 'Move to Trash',
      danger: true,
      onOpenChange: overlayHook,
      onConfirm: async () => {
        const res = await studioApi.trashAssets(ids);
        selectedAssetIds.clear();
        lastAssetAnchorIdx = -1;
        showToast(`Trashed ${res.trashed} ${res.trashed === 1 ? 'asset' : 'assets'}`, 'info');
        await refreshStudioState({ includeAssets: true });
      }
    });
  });
  bar.appendChild(count);
  bar.appendChild(batchBtn);
  bar.appendChild(trashBtn);
}

function renderLibraryPagination(bar, st = getState()) {
  if (!bar) return;
  const data = getDisplayedLibraryData(st);
  const sig = `${data.page}|${data.totalPages}|${data.totalItems}|${data.pageSize}`;
  if (bar._sig === sig) {
    return;
  }
  bar._sig = sig;
  mountPaginationBar(bar, {
    page: data.page,
    totalPages: data.totalPages,
    totalItems: data.totalItems,
    pageSize: data.pageSize,
    pageSizeOptions: DEFAULT_PAGE_SIZE_OPTIONS,
    onOpenChange: overlayHook,
    onPageChange: (nextPage) => {
      selectedAssetIds.clear();
      lastAssetAnchorIdx = -1;
      setState({ studioLibraryPage: nextPage });
      void refreshStudioAssets({ page: nextPage });
    },
    onPageSizeChange: (nextSize) => {
      selectedAssetIds.clear();
      lastAssetAnchorIdx = -1;
      setState({ studioLibraryPageSize: nextSize, studioLibraryPage: 1 });
      void refreshStudioAssets({ page: 1, pageSize: nextSize });
    }
  });
}

function assetThumbSig(asset) {
  return `${asset.id}|${asset.kind}|${asset.missing ? 1 : 0}`;
}

function assetCardSig(asset) {
  return [
    asset.id,
    asset.kind,
    asset.missing ? 1 : 0,
    asset.favorite ? 1 : 0,
    asset.bytes ?? 0,
    asset.width ?? 0,
    asset.height ?? 0,
    asset.durationMs ?? 0,
    asset.filename || '',
    asset.prompt || '',
    asset.accountAlias || '',
    asset.rev ?? 0,
    asset.hasMuseSource ? 1 : 0
  ].join('\u001f');
}

function buildAssetCard(asset) {
  const card = document.createElement('div');
  card.className = 'studio-asset-card';
  card.setAttribute('data-studio-asset-id', asset.id);

  const thumbWrap = document.createElement('div');
  thumbWrap.className = 'studio-asset-thumb';
  const isPreviewable = (asset.kind === 'image' || asset.kind === 'video') && !asset.missing;
  thumbWrap.classList.toggle('is-previewable', isPreviewable);
  if (isPreviewable) {
    thumbWrap.setAttribute('role', 'button');
    thumbWrap.setAttribute('tabindex', '0');
    thumbWrap.setAttribute('aria-label', `Preview ${asset.filename || asset.prompt || asset.kind}`);
  }
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'rj-checkbox studio-asset-check';
  check.checked = selectedAssetIds.has(asset.id);
  check.setAttribute('aria-label', `Select ${asset.filename || asset.id}`);
  check.addEventListener('click', (e) => {
    e?.stopPropagation?.();
    const items = getDisplayedLibraryData(getState()).items;
    const idx = items.findIndex((a) => a.id === asset.id);
    if (e?.shiftKey && lastAssetAnchorIdx >= 0 && lastAssetAnchorIdx < items.length && idx >= 0) {
      const targetChecked = check.checked || !selectedAssetIds.has(asset.id);
      const start = Math.min(lastAssetAnchorIdx, idx);
      const end = Math.max(lastAssetAnchorIdx, idx);
      for (let i = start; i <= end; i += 1) {
        if (targetChecked) selectedAssetIds.add(items[i].id);
        else selectedAssetIds.delete(items[i].id);
      }
      check.checked = targetChecked;
      suppressNextCheckboxAnchor = true;
      queueMicrotask(() => {
        suppressNextCheckboxAnchor = false;
      });
      syncVisibleAssetCheckboxes(activeRoot?.querySelector('#studioLibraryGrid'));
      renderLibrarySelectionBar(activeRoot?.querySelector('#studioLibrarySelectionBar'), getState());
      return;
    }
    if (idx >= 0) {
      lastAssetAnchorIdx = idx;
    }
  });
  check.addEventListener('change', () => {
    const items = getDisplayedLibraryData(getState()).items;
    const idx = items.findIndex((a) => a.id === asset.id);
    if (check.checked) selectedAssetIds.add(asset.id);
    else selectedAssetIds.delete(asset.id);
    if (!suppressNextCheckboxAnchor && idx >= 0) {
      lastAssetAnchorIdx = idx;
    }
    syncLibrarySelectionVisuals(activeRoot?.querySelector('#studioLibraryGrid'));
    renderLibrarySelectionBar(activeRoot?.querySelector('#studioLibrarySelectionBar'), getState());
  });
  thumbWrap.addEventListener('click', (e) => {
    const target = e?.target;
    if (
      target === check ||
      target?.classList?.contains('studio-asset-check') ||
      target?.closest?.('.studio-asset-check')
    ) {
      return;
    }
    const curAsset = card._asset || asset;
    if ((curAsset.kind === 'image' || curAsset.kind === 'video') && !curAsset.missing) {
      openMediaPreviewModal(curAsset);
    }
  });
  thumbWrap.addEventListener('keydown', (e) => {
    if (e?.key !== 'Enter' && e?.key !== ' ') {
      return;
    }
    const target = e?.target;
    if (
      target === check ||
      target?.classList?.contains('studio-asset-check') ||
      target?.closest?.('.studio-asset-check')
    ) {
      return;
    }
    const curAsset = card._asset || asset;
    if ((curAsset.kind === 'image' || curAsset.kind === 'video') && !curAsset.missing) {
      e.preventDefault?.();
      openMediaPreviewModal(curAsset);
    }
  });
  thumbWrap.appendChild(check);

  if (asset.kind !== 'file' && !asset.missing) {
    const img = document.createElement('img');
    img.className = 'studio-asset-img';
    img.src = `app://rjmm/__media/thumb/${encodeURIComponent(asset.id)}`;
    img.loading = 'lazy';
    img.alt = asset.filename || asset.prompt || 'Studio asset';
    img.setAttribute('width', String(Number(asset.width) > 0 ? Number(asset.width) : 320));
    img.setAttribute('height', String(Number(asset.height) > 0 ? Number(asset.height) : 180));
    img.addEventListener('error', () => {
      if (img.parentNode) img.parentNode.removeChild(img);
      const ph = document.createElement('span');
      ph.className = 'studio-asset-placeholder';
      ph.innerHTML = asset.kind === 'video' ? ICONS.video : ICONS.image;
      thumbWrap.appendChild(ph);
    });
    thumbWrap.appendChild(img);
  } else {
    const ph = document.createElement('span');
    ph.className = 'studio-asset-placeholder';
    ph.innerHTML =
      asset.kind === 'video'
        ? ICONS.video
        : asset.kind === 'image'
          ? ICONS.image
          : ICONS.fileText;
    thumbWrap.appendChild(ph);
  }

  const badges = document.createElement('div');
  badges.className = 'studio-asset-badges';
  badges.setAttribute('data-role', 'asset-badges');
  thumbWrap.appendChild(badges);
  card.appendChild(thumbWrap);

  const body = document.createElement('div');
  body.className = 'studio-asset-body';
  const prompt = document.createElement('div');
  prompt.className = 'studio-asset-prompt';
  prompt.setAttribute('data-role', 'asset-prompt');
  const meta = document.createElement('div');
  meta.className = 'wf-item-meta tabular-nums';
  meta.setAttribute('data-role', 'asset-meta');
  const acts = document.createElement('div');
  acts.className = 'studio-asset-actions';
  acts.setAttribute('data-role', 'asset-actions');

  body.appendChild(prompt);
  body.appendChild(meta);
  body.appendChild(acts);
  card.appendChild(body);

  card._thumbSig = assetThumbSig(asset);
  patchAssetCard(card, asset);
  return card;
}

function patchAssetCard(card, asset) {
  const sig = assetCardSig(asset);
  const check = card.querySelector('.studio-asset-check');
  if (check) {
    check.checked = selectedAssetIds.has(asset.id);
  }
  if (card._sig === sig) {
    return;
  }
  card._sig = sig;
  card._asset = asset;

  const badges = card.querySelector('[data-role="asset-badges"]');
  if (badges) {
    badges.innerHTML = '';
    const kBadge = document.createElement('span');
    kBadge.className = 'badge';
    kBadge.textContent = asset.kind.toUpperCase();
    badges.appendChild(kBadge);
    if (asset.durationMs) {
      const dBadge = document.createElement('span');
      dBadge.className = 'badge tabular-nums';
      dBadge.textContent = formatDuration(asset.durationMs);
      badges.appendChild(dBadge);
    }
    if (asset.missing) {
      const mBadge = document.createElement('span');
      mBadge.className = 'badge badge--err';
      mBadge.textContent = 'Missing';
      badges.appendChild(mBadge);
    }
  }

  setTextIfChanged(
    card.querySelector('[data-role="asset-prompt"]'),
    asset.prompt || asset.filename || ''
  );
  const dims = asset.width && asset.height ? `${asset.width}x${asset.height} · ` : '';
  setTextIfChanged(
    card.querySelector('[data-role="asset-meta"]'),
    `${dims}${formatBytes(asset.bytes)}${asset.accountAlias ? ` · ${asset.accountAlias}` : ''}`
  );

  const acts = card.querySelector('[data-role="asset-actions"]');
  if (!acts) return;
  acts.innerHTML = '';

  const primaryActs = document.createElement('div');
  primaryActs.className = 'studio-asset-actions-primary';
  const iconActs = document.createElement('div');
  iconActs.className = 'studio-asset-actions-icons';

  const favBtn = document.createElement('button');
  favBtn.type = 'button';
  favBtn.className = asset.favorite
    ? 'btn btn--icon studio-asset-icon-btn is-active'
    : 'btn btn--icon studio-asset-icon-btn';
  favBtn.title = asset.favorite ? 'Unfavorite' : 'Favorite';
  favBtn.setAttribute('aria-label', asset.favorite ? 'Unfavorite' : 'Favorite');
  favBtn.innerHTML = ICONS.star;
  favBtn.addEventListener('click', async () => {
    try {
      await studioApi.favoriteAsset(asset.id, !asset.favorite);
      await refreshStudioAssets();
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    }
  });
  iconActs.appendChild(favBtn);

  if (asset.kind === 'image' || asset.kind === 'video') {
    const refBtn = document.createElement('button');
    refBtn.type = 'button';
    refBtn.className = 'btn btn--sm';
    refBtn.textContent = 'Ref';
    refBtn.title = 'Use as reference';
    refBtn.setAttribute('aria-label', 'Use as reference');
    refBtn.addEventListener('click', async () => {
      try {
        const ref = await studioApi.referenceFromAsset(asset.id);
        const cur = getState().studioComposerRefs || [];
        const next = cur.some((r) => r.id === ref.id) ? cur : [...cur, ref];
        setState({
          studioComposerRefs: next,
          studioComposerMode: 'reference',
          studioTab: 'composer'
        });
        showToast('Added asset as reference', 'ok');
        if (activeRoot) patchStudioLive(getState());
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });
    primaryActs.appendChild(refBtn);
  }
  if (asset.kind === 'video') {
    const extBtn = document.createElement('button');
    extBtn.type = 'button';
    extBtn.className = 'btn btn--sm';
    extBtn.textContent = 'Extend';
    extBtn.addEventListener('click', () => void openExtendVideoModal(asset));
    primaryActs.appendChild(extBtn);
  }
  if (asset.kind === 'file' && TEXT_PREVIEW_EXT.test(asset.filename || asset.path || '')) {
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'btn btn--sm';
    prevBtn.textContent = 'Preview';
    prevBtn.addEventListener('click', async () => {
      try {
        const res = await studioApi.readChatText(asset.id);
        openInfoModal({
          title: res.filename || 'File Preview',
          body: res.text,
          size: 'lg',
          onOpenChange: overlayHook
        });
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });
    primaryActs.appendChild(prevBtn);
  }

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'btn btn--icon studio-asset-icon-btn';
  openBtn.title = 'Open File';
  openBtn.setAttribute('aria-label', 'Open File');
  openBtn.innerHTML = ICONS.externalLink;
  openBtn.addEventListener('click', () => {
    void studioApi.openAssetFile(asset.id).catch((err) => showToast(formatIpcError(err), 'err'));
  });
  const revBtn = document.createElement('button');
  revBtn.type = 'button';
  revBtn.className = 'btn btn--icon studio-asset-icon-btn';
  revBtn.title = 'Reveal in Folder';
  revBtn.setAttribute('aria-label', 'Reveal in Folder');
  revBtn.innerHTML = ICONS.folderOpen;
  revBtn.addEventListener('click', () => {
    try {
      void Promise.resolve(studioApi.openAssetFolder(asset.id)).catch((err) =>
        showToast(formatIpcError(err), 'err')
      );
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    }
  });
  const trashBtn = document.createElement('button');
  trashBtn.type = 'button';
  trashBtn.className = 'btn btn--icon studio-asset-icon-btn';
  trashBtn.title = 'Move to Trash';
  trashBtn.setAttribute('aria-label', 'Move to Trash');
  trashBtn.innerHTML = ICONS.trash;
  trashBtn.addEventListener('click', () => {
    openConfirmModal({
      title: 'Move to Trash',
      body: `Move "${asset.filename || asset.id}" to OS Trash?`,
      confirmLabel: 'Move to Trash',
      danger: true,
      onOpenChange: overlayHook,
      onConfirm: async () => {
        await studioApi.trashAssets([asset.id]);
        showToast('Moved to Trash', 'info');
        await refreshStudioState({ includeAssets: true });
      }
    });
  });

  iconActs.appendChild(openBtn);
  iconActs.appendChild(revBtn);
  iconActs.appendChild(trashBtn);
  if (primaryActs.childNodes.length > 0) {
    acts.appendChild(primaryActs);
  }
  acts.appendChild(iconActs);
}

function renderLibraryGrid(grid, st) {
  if (!grid) return;
  const view = st.studioLibraryView === 'list' ? 'list' : 'grid';
  grid.classList.toggle('is-list-view', view === 'list');
  syncLibrarySelectionVisuals(grid);
  const items = getDisplayedLibraryData(st).items;
  preserveScrollTop(grid, () => {
    if (items.length === 0) {
      if (grid._empty !== true || grid.childNodes.length === 0) {
        grid._empty = true;
        grid.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'wf-list-empty studio-grid-empty';
        empty.textContent = 'No assets in library yet.';
        grid.appendChild(empty);
      }
      return;
    }

    if (grid._empty) {
      grid._empty = false;
      grid.innerHTML = '';
    }

    const existing = new Map();
    for (const child of grid.children) {
      const id = child.getAttribute?.('data-studio-asset-id');
      if (id) existing.set(id, child);
    }

    const nodes = [];
    for (const asset of items) {
      let card = existing.get(asset.id);
      if (!card || card._thumbSig !== assetThumbSig(asset)) {
        card = buildAssetCard(asset);
      } else {
        patchAssetCard(card, asset);
      }
      nodes.push(card);
    }
    reconcileKeyedChildren(grid, nodes);
  });
}

function renderLibraryPane(pane, st) {
  let wrap = pane.querySelector('#studioLibraryPane');
  if (!wrap) {
    clearPane(pane);
    wrap = document.createElement('div');
    wrap.id = 'studioLibraryPane';
    wrap.className = 'studio-section studio-section--docked';

    const bar = document.createElement('div');
    bar.className = 'studio-filter-bar';
    const pills = document.createElement('div');
    pills.className = 'studio-filter-pills';
    for (const [id, label] of [
      ['all', 'All'],
      ['images', 'Images'],
      ['videos', 'Videos'],
      ['files', 'Files'],
      ['favorites', 'Favorites']
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-tab';
      btn.setAttribute('data-studio-lfilter', id);
      btn.textContent = label;
      btn.addEventListener('click', () => {
        selectedAssetIds.clear();
        lastAssetAnchorIdx = -1;
        setState({ studioLibraryFilter: id, studioLibraryPage: 1 });
        for (const p of pills.querySelectorAll('[data-studio-lfilter]')) {
          const active = p.getAttribute('data-studio-lfilter') === id;
          p.classList.toggle('is-active', active);
          p.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
        void refreshStudioAssets({ page: 1 });
      });
      pills.appendChild(btn);
    }

    const right = document.createElement('div');
    right.className = 'wf-inline-actions';
    const search = document.createElement('input');
    search.type = 'text';
    search.id = 'studioLibrarySearch';
    search.className = 'field-input studio-search-input';
    search.placeholder = 'Search library';
    search.setAttribute('aria-label', 'Search library');
    search.value = st.studioLibrarySearch || '';
    search.addEventListener('input', () => {
      selectedAssetIds.clear();
      lastAssetAnchorIdx = -1;
      setState({ studioLibrarySearch: search.value, studioLibraryPage: 1 });
      void refreshStudioAssets({ page: 1 });
    });

    const viewToggle = document.createElement('div');
    viewToggle.className = 'studio-view-toggle rj-segment-group rj-segment-group--compact';
    viewToggle.setAttribute('role', 'group');
    viewToggle.setAttribute('aria-label', 'Library view mode');
    for (const [mode, label, icon] of [
      ['grid', 'Grid view', ICONS.grid],
      ['list', 'List view', ICONS.list]
    ]) {
      const vb = document.createElement('button');
      vb.type = 'button';
      vb.className = 'rj-segment-btn studio-view-toggle-btn';
      vb.setAttribute('data-studio-lview', mode);
      vb.setAttribute('aria-label', label);
      vb.title = label;
      vb.setAttribute('aria-pressed', 'false');
      vb.innerHTML = icon;
      vb.addEventListener('click', () => {
        if (getState().studioLibraryView === mode) return;
        setState({ studioLibraryView: mode });
        writeStoredLibraryView(mode);
        for (const el of viewToggle.querySelectorAll('[data-studio-lview]')) {
          const active = el.getAttribute('data-studio-lview') === mode;
          el.classList.toggle('is-active', active);
          el.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
        const g = wrap.querySelector('#studioLibraryGrid');
        if (g) g.classList.toggle('is-list-view', mode === 'list');
      });
      viewToggle.appendChild(vb);
    }

    const rescanBtn = document.createElement('button');
    rescanBtn.type = 'button';
    rescanBtn.id = 'studioRescanBtn';
    rescanBtn.className = 'btn btn--sm';
    rescanBtn.innerHTML = `${ICONS.reload}<span>Rescan</span>`;
    rescanBtn.addEventListener('click', async () => {
      rescanBtn.disabled = true;
      try {
        const res = await studioApi.rescanLibrary();
        showToast(
          `Rescan done (missing: ${res.missing}, restored: ${res.restored}, thumbs: ${res.thumbs})`,
          'ok'
        );
        await refreshStudioAssets();
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      } finally {
        rescanBtn.disabled = false;
      }
    });
    right.appendChild(search);
    right.appendChild(viewToggle);
    right.appendChild(rescanBtn);
    bar.appendChild(pills);
    bar.appendChild(right);

    const selBar = document.createElement('div');
    selBar.id = 'studioLibrarySelectionBar';
    selBar.className = 'studio-selection-bar';
    selBar.hidden = true;

    const grid = document.createElement('div');
    grid.id = 'studioLibraryGrid';
    grid.className = 'studio-library-grid';

    const pagination = document.createElement('div');
    pagination.id = 'studioLibraryPagination';
    pagination.className = 'studio-pagination-dock';
    pagination.hidden = true;

    wrap.appendChild(bar);
    wrap.appendChild(selBar);
    wrap.appendChild(grid);
    wrap.appendChild(pagination);
    pane.appendChild(wrap);
  }

  for (const p of wrap.querySelectorAll('[data-studio-lfilter]')) {
    const active = p.getAttribute('data-studio-lfilter') === (st.studioLibraryFilter || 'all');
    p.classList.toggle('is-active', active);
    p.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  const viewMode = st.studioLibraryView === 'list' ? 'list' : 'grid';
  for (const vb of wrap.querySelectorAll('[data-studio-lview]')) {
    const active = vb.getAttribute('data-studio-lview') === viewMode;
    vb.classList.toggle('is-active', active);
    vb.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  const searchEl = wrap.querySelector('#studioLibrarySearch');
  if (searchEl && typeof document !== 'undefined' && document.activeElement !== searchEl) {
    const nextVal = st.studioLibrarySearch || '';
    if (searchEl.value !== nextVal) searchEl.value = nextVal;
  }
  renderLibrarySelectionBar(wrap.querySelector('#studioLibrarySelectionBar'), st);
  renderLibraryGrid(wrap.querySelector('#studioLibraryGrid'), st);
  renderLibraryPagination(wrap.querySelector('#studioLibraryPagination'), st);
}

export function patchStudioLive(state = getState()) {
  if (!activeRoot) return false;
  const tab = normalizeStudioTab(state.studioTab);
  const effectiveState = state.studioTab === tab ? state : { ...state, studioTab: tab };
  if (getState().studioTab === 'queue') {
    setState({ studioTab: 'composer' });
  }
  renderHeader(activeRoot, effectiveState);
  const body = activeRoot.querySelector('#studioBody');
  if (!body) return false;
  body.setAttribute('aria-labelledby', `studioTab_${tab}`);
  body.classList.toggle('studio-body--composer', tab === 'composer');
  body.classList.toggle('studio-body--docked', tab === 'library');
  if (tab === 'composer') renderComposerPane(body, effectiveState);
  else if (tab === 'batches') renderBatchesPane(body, effectiveState);
  else if (tab === 'chains') renderChainsPane(body, effectiveState);
  else if (tab === 'library') renderLibraryPane(body, effectiveState);
  return true;
}

export function renderStudioPage(container, state = getState()) {
  closeStudioRowMenu({ restoreFocus: false });
  selectedAssetIds.clear();
  expandedBatchIds.clear();
  batchJobsState.clear();
  lastAssetAnchorIdx = -1;
  clearQueueSearchTimer();
  lastQueueSnapshotRev = -1;
  queuePage = createEmptyQueuePage();
  libraryPageMeta = createEmptyLibraryPageMeta();
  hydrateLibraryView();
  if (getState().studioTab === 'queue') {
    setState({ studioTab: 'composer' });
  }
  const initialState = getState();

  const shell = document.createElement('div');
  shell.className = 'studio-shell';
  const studioHeading = document.createElement('h1');
  studioHeading.className = 'sr-only';
  studioHeading.textContent = 'Studio';
  shell.appendChild(studioHeading);

  const topbar = document.createElement('div');
  topbar.className = 'studio-topbar';

  const tabBar = document.createElement('div');
  tabBar.className = 'rc-settings-tabs';
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', 'Studio sections');
  const studioTabBtns = [];
  for (const [id, label, hasCount] of [
    ['composer', 'Composer', true],
    ['batches', 'Batches', false],
    ['chains', 'Chains', false],
    ['library', 'Library', true]
  ]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = `studioTab_${id}`;
    btn.className = 'rc-settings-tab-btn';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('data-studio-tab', id);
    btn.setAttribute('aria-controls', 'studioBody');
    const span = document.createElement('span');
    span.textContent = label;
    btn.appendChild(span);
    if (hasCount) {
      const cnt = document.createElement('span');
      cnt.className = 'studio-tab-count tabular-nums';
      cnt.setAttribute('data-studio-tab-count', id);
      cnt.hidden = true;
      btn.appendChild(cnt);
    }
    btn.addEventListener('keydown', (event) => {
      const idx = studioTabBtns.indexOf(btn);
      if (idx === -1) return;
      let nextIdx = -1;
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % studioTabBtns.length;
      else if (event.key === 'ArrowLeft')
        nextIdx = (idx - 1 + studioTabBtns.length) % studioTabBtns.length;
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = studioTabBtns.length - 1;
      if (nextIdx !== -1) {
        event.preventDefault?.();
        studioTabBtns[nextIdx]?.focus?.();
        studioTabBtns[nextIdx]?.click?.();
      }
    });
    btn.addEventListener('click', () => {
      if (normalizeStudioTab(getState().studioTab) === id) return;
      closeStudioRowMenu({ restoreFocus: false });
      CustomSelect.closeAll();
      setState({ studioTab: id });
      if (activeRoot) patchStudioLive(getState());
      if (id === 'library') {
        void refreshStudioAssets();
      }
    });
    studioTabBtns.push(btn);
    tabBar.appendChild(btn);
  }

  const warnings = document.createElement('div');
  warnings.id = 'studioWarnings';
  warnings.className = 'studio-topbar-warnings wf-inline-actions';
  warnings.hidden = true;

  topbar.appendChild(tabBar);
  topbar.appendChild(warnings);

  const body = document.createElement('div');
  body.id = 'studioBody';
  body.className = 'studio-body';
  body.setAttribute('role', 'tabpanel');
  body.setAttribute('aria-labelledby', `studioTab_${normalizeStudioTab(initialState.studioTab)}`);

  shell.appendChild(topbar);
  shell.appendChild(body);
  container.appendChild(shell);

  activeRoot = shell;
  patchStudioLive(initialState);
  void refreshStudioState({ includeAssets: initialState.studioTab === 'library' });

  return () => {
    closeStudioRowMenu({ restoreFocus: false });
    clearQueueSearchTimer();
    const qBar = shell.querySelector('#studioQueuePagination');
    if (qBar) destroyPaginationBar(qBar);
    const lBar = shell.querySelector('#studioLibraryPagination');
    if (lBar) destroyPaginationBar(lBar);
    CustomSelect.destroyAll(shell);
    if (activeRoot === shell) {
      activeRoot = null;
    }
    selectedAssetIds.clear();
    expandedBatchIds.clear();
    batchJobsState.clear();
    lastAssetAnchorIdx = -1;
  };
}
