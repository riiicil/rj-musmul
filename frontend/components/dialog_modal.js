import { formatIpcError } from '../services/ipc_bridge.js';
import { CustomSelect } from './custom_select.js';
import { ICONS } from './icons.js';
import { captureModalTrigger, installModalFocusTrap } from './modal_focus.js';

const MODAL_EXIT_FALLBACK_MS = 180;

function setButtonBusy(btn, busy, idleLabel, submittingLabel) {
  if (!btn) {
    return;
  }
  if (busy) {
    btn.disabled = true;
    btn.classList?.add('is-submitting');
    btn.setAttribute?.('aria-busy', 'true');
    btn.innerHTML = '';
    const spinner = document.createElement('span');
    spinner.className = 'rc-btn-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    spinner.innerHTML = ICONS.loader;
    const labelSpan = document.createElement('span');
    labelSpan.className = 'rc-btn-label';
    labelSpan.textContent = String(submittingLabel || idleLabel);
    btn.appendChild(spinner);
    btn.appendChild(labelSpan);
  } else {
    btn.disabled = false;
    btn.classList?.remove('is-submitting');
    btn.removeAttribute?.('aria-busy');
    btn.textContent = String(idleLabel);
  }
}

let modalSeq = 0;
let fieldErrorSeq = 0;
const modalStack = [];
const closingModals = new Set();
let boundEscDoc = null;

function syncBackgroundInert() {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') {
    return;
  }
  const hasModals = modalStack.length > 0;
  for (const id of ['appShell', 'toastRegion']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.inert = hasModals;
    if (hasModals) {
      el.setAttribute?.('inert', '');
    } else {
      el.removeAttribute?.('inert');
    }
  }
  modalStack.forEach((entry, idx) => {
    const isTop = idx === modalStack.length - 1;
    entry.backdrop.inert = !isTop;
    if (!isTop) {
      entry.backdrop.setAttribute?.('inert', '');
    } else {
      entry.backdrop.removeAttribute?.('inert');
    }
  });
}

function isTopmost(backdrop) {
  const top = modalStack[modalStack.length - 1];
  return Boolean(top && top.backdrop === backdrop);
}

export function hasOpenModal() {
  return modalStack.length > 0;
}

function onGlobalModalEscape(event) {
  if (event?.key !== 'Escape') {
    return;
  }
  if (CustomSelect.hasOpen()) {
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    CustomSelect.closeAll();
    return;
  }
  const top = modalStack[modalStack.length - 1];
  if (!top) {
    return;
  }
  event.preventDefault?.();
  event.stopImmediatePropagation?.();
  top.close();
}

function ensureEscapeListener() {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return;
  }
  if (boundEscDoc === document) {
    return;
  }
  if (boundEscDoc && typeof boundEscDoc.removeEventListener === 'function') {
    boundEscDoc.removeEventListener('keydown', onGlobalModalEscape);
  }
  boundEscDoc = document;
  document.addEventListener('keydown', onGlobalModalEscape);
}

export function closeAllModals({ immediate = true } = {}) {
  for (const entry of [...modalStack].reverse()) {
    entry.close({ immediate });
  }
  if (immediate) {
    for (const entry of [...closingModals]) {
      entry.close({ immediate: true });
    }
  }
}

function shouldAnimateExit() {
  if (typeof globalThis.getComputedStyle !== 'function') {
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(prefers-reduced-motion: reduce)')?.matches) {
      return false;
    }
  }
  return true;
}

function resolveModalSize(size, wide) {
  if (size === 'sm' || size === 'md' || size === 'lg') {
    return size;
  }
  return wide ? 'lg' : 'md';
}

function mountModal({ title, size, wide = false, variant = 'dialog', onOpenChange }) {
  ensureEscapeListener();
  modalSeq += 1;
  const titleId = `rcModalTitle_${modalSeq}`;
  const isDrawer = variant === 'drawer';
  const tier = resolveModalSize(size, wide);

  const backdrop = document.createElement('div');
  backdrop.className = isDrawer
    ? 'rc-modal-backdrop rc-modal-backdrop--drawer'
    : 'rc-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', titleId);

  const panel = document.createElement('div');
  panel.className = isDrawer
    ? 'rc-modal rc-modal--drawer'
    : `rc-modal rc-modal--${tier}`;

  const headerEl = document.createElement('div');
  headerEl.className = 'rc-modal-header';

  const titleEl = document.createElement('h2');
  titleEl.className = 'rc-modal-title';
  titleEl.id = titleId;
  titleEl.textContent = String(title || 'Notice');

  const closeXBtn = document.createElement('button');
  closeXBtn.type = 'button';
  closeXBtn.className = 'rc-modal-close';
  closeXBtn.setAttribute('data-action', 'close-x');
  closeXBtn.setAttribute('aria-label', 'Close dialog');
  closeXBtn.title = 'Close';
  closeXBtn.innerHTML = ICONS.close;

  headerEl.appendChild(titleEl);
  headerEl.appendChild(closeXBtn);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'rc-modal-body';

  const actionsEl = document.createElement('div');
  actionsEl.className = 'rc-modal-footer';

  panel.appendChild(headerEl);
  panel.appendChild(bodyEl);
  panel.appendChild(actionsEl);
  backdrop.appendChild(panel);

  const restoreFocusTo = captureModalTrigger(backdrop);
  const closeCallbacks = new Set();
  let releaseFocus = () => {};
  let closed = false;
  let finalized = false;
  let openNotified = false;
  let exitTimer = null;
  let onAnimEnd = null;

  const isClosed = () => closed;
  const onClose = (fn) => {
    if (typeof fn !== 'function') {
      return () => {};
    }
    if (closed) {
      fn();
      return () => {};
    }
    closeCallbacks.add(fn);
    return () => closeCallbacks.delete(fn);
  };

  const stackEntry = {
    backdrop,
    close: (opts) => close(opts)
  };

  const notifyClose = () => {
    if (openNotified) {
      openNotified = false;
      if (typeof onOpenChange === 'function') {
        onOpenChange(false);
      }
    }
  };

  const finalizeClose = () => {
    if (finalized) {
      return;
    }
    finalized = true;
    closingModals.delete(stackEntry);
    if (exitTimer !== null) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
    if (onAnimEnd && typeof panel.removeEventListener === 'function') {
      panel.removeEventListener('animationend', onAnimEnd);
      onAnimEnd = null;
    }
    CustomSelect.destroyAll(backdrop);
    if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    releaseFocus();
    notifyClose();
  };

  const close = ({ immediate = false } = {}) => {
    if (closed) {
      if (immediate && !finalized) {
        finalizeClose();
      }
      return;
    }
    closed = true;
    const idx = modalStack.indexOf(stackEntry);
    if (idx !== -1) {
      modalStack.splice(idx, 1);
    }
    syncBackgroundInert();
    for (const cb of [...closeCallbacks]) {
      closeCallbacks.delete(cb);
      try {
        cb();
      } catch {
        // Ignore listener cleanup errors.
      }
    }
    // Close open dropdown menus immediately without tearing down custom wrappers mid-exit.
    CustomSelect.closeAll();
    // Release overlayCount immediately so post-close refreshes and WebContentsView re-attach are not delayed by the 180ms fade.
    notifyClose();
    if (!immediate && shouldAnimateExit()) {
      closingModals.add(stackEntry);
      backdrop.classList.add('is-closing');
      panel.inert = true;
      panel.setAttribute?.('inert', '');
      onAnimEnd = (evt) => {
        if (!evt || evt.target === panel) {
          finalizeClose();
        }
      };
      panel.addEventListener?.('animationend', onAnimEnd);
      exitTimer = setTimeout(finalizeClose, MODAL_EXIT_FALLBACK_MS);
      return;
    }
    finalizeClose();
  };

  closeXBtn.addEventListener('click', () => close());
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) {
      close();
    }
  });

  document.body.appendChild(backdrop);
  modalStack.push(stackEntry);
  syncBackgroundInert();
  if (typeof onOpenChange === 'function') {
    openNotified = true;
    onOpenChange(true);
  }

  const activateFocus = () => {
    releaseFocus = installModalFocusTrap(backdrop, {
      restoreFocusTo,
      isTopmost: () => isTopmost(backdrop)
    });
  };

  return {
    backdrop,
    panel,
    headerEl,
    titleEl,
    bodyEl,
    actionsEl,
    close,
    isClosed,
    onClose,
    activateFocus
  };
}

export function openInfoModal({ title, body, size = 'sm', variant = 'dialog', onOpenChange }) {
  const modal = mountModal({ title, size, variant, onOpenChange });
  modal.bodyEl.textContent = String(body || '');
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn--primary';
  closeBtn.setAttribute('data-action', 'close');
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', () => modal.close());
  modal.actionsEl.appendChild(closeBtn);
  modal.activateFocus();
  return modal.close;
}

export function openConfirmModal({
  title,
  body,
  size = 'sm',
  variant = 'dialog',
  confirmLabel = 'Confirm',
  submittingLabel,
  danger = false,
  onConfirm,
  onOpenChange
}) {
  const modal = mountModal({ title, size, variant, onOpenChange });
  modal.bodyEl.textContent = String(body || '');

  const errorEl = document.createElement('div');
  errorEl.className = 'field-error';
  errorEl.setAttribute('role', 'alert');
  errorEl.hidden = true;
  modal.bodyEl.appendChild(errorEl);

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn';
  cancelBtn.setAttribute('data-action', 'cancel');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => modal.close());

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = danger ? 'btn btn--danger' : 'btn btn--primary';
  confirmBtn.setAttribute('data-action', 'confirm');
  confirmBtn.textContent = confirmLabel;
  let confirming = false;
  confirmBtn.addEventListener('click', async () => {
    if (confirming || modal.isClosed()) {
      return;
    }
    confirming = true;
    errorEl.hidden = true;
    errorEl.textContent = '';
    setButtonBusy(confirmBtn, true, confirmLabel, submittingLabel);
    try {
      await onConfirm?.();
      if (!modal.isClosed()) {
        modal.close();
      }
    } catch (err) {
      if (!modal.isClosed()) {
        errorEl.textContent = formatIpcError(err);
        errorEl.hidden = false;
      }
    } finally {
      confirming = false;
      if (!modal.isClosed()) {
        setButtonBusy(confirmBtn, false, confirmLabel);
      }
    }
  });

  modal.actionsEl.appendChild(cancelBtn);
  modal.actionsEl.appendChild(confirmBtn);
  modal.activateFocus();
  return modal.close;
}

export function openFormModal({
  title,
  size,
  wide = false,
  variant = 'dialog',
  submitLabel = 'Save',
  submittingLabel,
  hideFooter = false,
  renderFooterLeft,
  renderContent,
  onSubmit,
  onOpenChange
}) {
  const modal = mountModal({ title, size, wide, variant, onOpenChange });
  modal.actionsEl.hidden = Boolean(hideFooter);

  let currentSubmitLabel = String(submitLabel || 'Save');
  let currentSubmittingLabel = submittingLabel ? String(submittingLabel) : '';
  let submitting = false;

  const errorEl = document.createElement('div');
  errorEl.className = 'field-error rc-modal-error-banner';
  errorEl.setAttribute('role', 'alert');
  errorEl.hidden = true;
  errorEl.setAttribute('hidden', '');

  const fieldErrors = new Map();

  const clearFieldError = (el) => {
    if (!el) return;
    const rec = fieldErrors.get(el);
    el.removeAttribute?.('aria-invalid');
    if (rec) {
      const curDesc = String(el.getAttribute?.('aria-describedby') || '')
        .split(/\s+/)
        .filter((tok) => tok && tok !== rec.errId);
      if (curDesc.length > 0) {
        el.setAttribute?.('aria-describedby', curDesc.join(' '));
      } else {
        el.removeAttribute?.('aria-describedby');
      }
      if (rec.errEl) {
        rec.errEl.textContent = '';
        rec.errEl.hidden = true;
        rec.errEl.setAttribute?.('hidden', '');
      }
      fieldErrors.delete(el);
    }
  };

  const clearFieldErrors = () => {
    for (const el of Array.from(fieldErrors.keys())) {
      clearFieldError(el);
    }
  };

  const setFieldError = (el, msg) => {
    const text = String(msg || '').trim();
    if (!el) {
      if (!text) {
        errorEl.textContent = '';
        errorEl.hidden = true;
        errorEl.setAttribute('hidden', '');
      } else {
        errorEl.textContent = text;
        errorEl.hidden = false;
        errorEl.removeAttribute('hidden');
        try {
          errorEl.scrollIntoView?.({ block: 'nearest' });
        } catch {
          // Ignore scroll errors in mock DOM
        }
      }
      return;
    }
    if (!text) {
      clearFieldError(el);
      return;
    }
    let rec = fieldErrors.get(el);
    if (!rec) {
      fieldErrorSeq += 1;
      const errId = `rcFieldErr_${fieldErrorSeq}`;
      const errNode = document.createElement('div');
      errNode.className = 'field-error rc-inline-field-error';
      errNode.id = errId;
      errNode.setAttribute('role', 'alert');
      const group = el.closest?.('.field-group');
      if (group && typeof group.appendChild === 'function') {
        group.appendChild(errNode);
      } else if (el.parentNode && typeof el.parentNode.insertBefore === 'function') {
        el.parentNode.insertBefore(errNode, el.nextSibling || null);
      } else {
        modal.bodyEl.appendChild(errNode);
      }
      rec = { errId, errEl: errNode };
      fieldErrors.set(el, rec);
    }
    el.setAttribute?.('aria-invalid', 'true');
    const existingTokens = String(el.getAttribute?.('aria-describedby') || '')
      .split(/\s+/)
      .filter(Boolean);
    if (!existingTokens.includes(rec.errId)) {
      existingTokens.push(rec.errId);
      el.setAttribute?.('aria-describedby', existingTokens.join(' '));
    }
    rec.errEl.textContent = text;
    rec.errEl.hidden = false;
    rec.errEl.removeAttribute?.('hidden');
    try {
      el.scrollIntoView?.({ block: 'nearest' });
    } catch {
      // Ignore scroll errors in mock DOM
    }
    try {
      el.focus?.({ preventScroll: false });
    } catch {
      el.focus?.();
    }
  };

  const focusFirstInvalid = () => {
    const firstInvalid = modal.bodyEl.querySelector?.('[aria-invalid="true"]');
    if (firstInvalid) {
      try {
        firstInvalid.scrollIntoView?.({ block: 'nearest' });
      } catch {
        // Ignore scroll errors in mock DOM
      }
      try {
        firstInvalid.focus?.({ preventScroll: false });
      } catch {
        firstInvalid.focus?.();
      }
    }
  };

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn';
  cancelBtn.setAttribute('data-action', 'cancel');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => modal.close());

  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'btn btn--primary';
  submitBtn.setAttribute('data-action', 'submit');
  submitBtn.textContent = currentSubmitLabel;

  const setTitle = (nextTitle) => {
    if (modal.titleEl) {
      modal.titleEl.textContent = String(nextTitle || 'Notice');
    }
  };
  const setFooterVisible = (visible) => {
    modal.actionsEl.hidden = !visible;
  };
  const setSubmitVisible = (visible) => {
    submitBtn.hidden = !visible;
  };
  const setSubmitLabel = (label) => {
    currentSubmitLabel = String(label || 'Save');
    if (!submitting) {
      submitBtn.textContent = currentSubmitLabel;
    }
  };
  const setSubmittingLabel = (label) => {
    currentSubmittingLabel = label ? String(label) : '';
  };

  const ctx = {
    isClosed: modal.isClosed,
    onClose: modal.onClose,
    actionsEl: modal.actionsEl,
    submitBtn,
    cancelBtn,
    setTitle,
    setFooterVisible,
    setSubmitVisible,
    setSubmitLabel,
    setSubmittingLabel,
    setFieldError,
    clearFieldError,
    clearFieldErrors
  };

  if (typeof renderContent === 'function') {
    try {
      renderContent(modal.bodyEl, modal.close, ctx);
    } catch (err) {
      modal.close({ immediate: true });
      throw err;
    }
  }
  modal.panel.insertBefore(errorEl, modal.actionsEl);

  const runSubmit = async () => {
    if (submitting || modal.isClosed() || typeof onSubmit !== 'function') {
      return;
    }
    submitting = true;
    errorEl.hidden = true;
    errorEl.setAttribute('hidden', '');
    errorEl.textContent = '';
    setButtonBusy(submitBtn, true, currentSubmitLabel, currentSubmittingLabel);
    try {
      const ok = await onSubmit(modal.bodyEl, modal.close, ctx);
      if (!modal.isClosed() && ok !== false) {
        modal.close();
      } else if (!modal.isClosed() && ok === false) {
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        if (!active || active.getAttribute?.('aria-invalid') !== 'true') {
          focusFirstInvalid();
        }
      }
    } catch (err) {
      if (!modal.isClosed()) {
        errorEl.textContent = formatIpcError(err);
        errorEl.hidden = false;
        errorEl.removeAttribute('hidden');
        try {
          errorEl.scrollIntoView?.({ block: 'nearest' });
        } catch {
          // Ignore scroll errors in mock DOM
        }
        focusFirstInvalid();
      }
    } finally {
      submitting = false;
      if (!modal.isClosed()) {
        setButtonBusy(submitBtn, false, currentSubmitLabel);
      }
    }
  };

  submitBtn.addEventListener('click', () => {
    void runSubmit();
  });

  modal.bodyEl.addEventListener('keydown', (event) => {
    if (
      event?.isComposing ||
      event?.keyCode === 229 ||
      event?.key !== 'Enter' ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.defaultPrevented
    ) {
      return;
    }
    if (CustomSelect.hasOpen()) {
      return;
    }
    const target = event.target;
    const tag = String(target?.tagName || '').toUpperCase();
    if (tag !== 'INPUT') {
      return;
    }
    const inputType = String(target.getAttribute?.('type') || target.type || 'text').toLowerCase();
    if (inputType === 'button' || inputType === 'checkbox' || inputType === 'radio' || inputType === 'submit' || inputType === 'file') {
      return;
    }
    if (typeof onSubmit === 'function' && !modal.actionsEl.hidden && !submitBtn.hidden && !submitBtn.disabled && !modal.isClosed()) {
      event.preventDefault?.();
      void runSubmit();
    }
  });

  let footerTarget = modal.actionsEl;
  if (typeof renderFooterLeft === 'function') {
    modal.actionsEl.classList.add('rc-modal-footer--split');
    const leftEl = document.createElement('div');
    leftEl.className = 'rc-modal-footer-left';
    const rightEl = document.createElement('div');
    rightEl.className = 'rc-modal-footer-right';
    try {
      renderFooterLeft(leftEl, modal.close, ctx);
    } catch (err) {
      modal.close({ immediate: true });
      throw err;
    }
    modal.actionsEl.appendChild(leftEl);
    modal.actionsEl.appendChild(rightEl);
    footerTarget = rightEl;
  }

  if (typeof onSubmit === 'function') {
    footerTarget.appendChild(cancelBtn);
    footerTarget.appendChild(submitBtn);
  } else {
    cancelBtn.textContent = 'Close';
    footerTarget.appendChild(cancelBtn);
  }
  modal.activateFocus();
  return modal.close;
}
