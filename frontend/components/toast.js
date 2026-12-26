import { ICONS } from './icons.js';

const MAX_TOASTS = 4;
const TOAST_DURATION_MS = 2800;
const TOAST_EXIT_FALLBACK_MS = 180;

const TONE_META = {
  ok: { cls: 'toast toast--ok', icon: 'checkCircle', title: 'Done' },
  warn: { cls: 'toast toast--warn', icon: 'alertTriangle', title: 'Notice' },
  err: { cls: 'toast toast--err', icon: 'xCircle', title: 'Error' },
  info: { cls: 'toast toast--info', icon: 'info', title: 'Info' }
};

function prefersReducedMotion() {
  if (typeof globalThis.getComputedStyle !== 'function') {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
  }
  return false;
}

function clearToastTimers(el) {
  if (el._autoTimer) {
    clearTimeout(el._autoTimer);
    el._autoTimer = null;
  }
  if (el._exitTimer) {
    clearTimeout(el._exitTimer);
    el._exitTimer = null;
  }
  if (el._onAnimEnd && typeof el.removeEventListener === 'function') {
    el.removeEventListener('animationend', el._onAnimEnd);
    el._onAnimEnd = null;
  }
}

export function dismissToast(el, { immediate = false } = {}) {
  if (!el || el._dismissed) {
    return;
  }
  clearToastTimers(el);
  const removeNow = () => {
    if (el._dismissed) {
      return;
    }
    el._dismissed = true;
    clearToastTimers(el);
    if (el.parentNode) {
      el.parentNode.removeChild(el);
    }
  };
  if (immediate || prefersReducedMotion()) {
    removeNow();
    return;
  }
  el.classList.add('is-leaving');
  el._onAnimEnd = (evt) => {
    if (!evt || evt.target === el) {
      removeNow();
    }
  };
  el.addEventListener?.('animationend', el._onAnimEnd);
  el._exitTimer = setTimeout(removeNow, TOAST_EXIT_FALLBACK_MS);
}

function scheduleAutoDismiss(el, durationMs) {
  if (el._autoTimer) {
    clearTimeout(el._autoTimer);
    el._autoTimer = null;
  }
  el._autoTimer = setTimeout(() => {
    el._autoTimer = null;
    dismissToast(el);
  }, durationMs);
}

export function showToast(message, tone = 'info', opts = {}) {
  const region = document.getElementById('toastRegion');
  if (!region) {
    return null;
  }
  const safeTone = Object.prototype.hasOwnProperty.call(TONE_META, tone) ? tone : 'info';
  const meta = TONE_META[safeTone];
  const text = String(message || '');
  const dedupKey = `${safeTone}:${text}`;
  const durationMs =
    typeof opts.durationMs === 'number' && opts.durationMs >= 0
      ? opts.durationMs
      : TOAST_DURATION_MS;

  const existingToasts = Array.from(region.children || []).filter(
    (node) => node.classList?.contains('toast') && !node.classList?.contains('is-leaving')
  );
  const duplicate = existingToasts.find((node) => node._dedupKey === dedupKey);
  if (duplicate) {
    scheduleAutoDismiss(duplicate, durationMs);
    return duplicate;
  }

  while (existingToasts.length >= MAX_TOASTS) {
    const oldest = existingToasts.shift();
    dismissToast(oldest, { immediate: true });
  }

  const el = document.createElement('div');
  el.className = meta.cls;
  el.setAttribute('role', safeTone === 'err' ? 'alert' : 'status');
  el._dedupKey = dedupKey;

  const iconEl = document.createElement('span');
  iconEl.className = 'toast-icon';
  iconEl.setAttribute('aria-hidden', 'true');
  iconEl.innerHTML = ICONS[meta.icon] || ICONS.info;

  const bodyEl = document.createElement('div');
  bodyEl.className = 'toast-body';
  const titleEl = document.createElement('div');
  titleEl.className = 'toast-title';
  titleEl.textContent = String(opts.title || meta.title);
  const msgEl = document.createElement('div');
  msgEl.className = 'toast-message';
  msgEl.textContent = text;
  bodyEl.appendChild(titleEl);
  bodyEl.appendChild(msgEl);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.innerHTML = ICONS.close;
  closeBtn.addEventListener('click', () => dismissToast(el));

  el.appendChild(iconEl);
  el.appendChild(bodyEl);
  el.appendChild(closeBtn);
  region.appendChild(el);

  scheduleAutoDismiss(el, durationMs);
  return el;
}
