import { CustomSelect } from './custom_select.js';
import { ICONS } from './icons.js';
import { captureModalTrigger, installModalFocusTrap } from './modal_focus.js';

let modalSeq = 0;
const modalStack = [];
let boundEscDoc = null;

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

function mountModal({ title, size, wide = false, onOpenChange }) {
  ensureEscapeListener();
  modalSeq += 1;
  const titleId = `rcModalTitle_${modalSeq}`;
  const tier = resolveModalSize(size, wide);

  const backdrop = document.createElement('div');
  backdrop.className = 'rc-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', titleId);

  const panel = document.createElement('div');
  panel.className = `rc-modal rc-modal--${tier}`;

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
  let openNotified = false;
  let exitTimer = null;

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
    if (exitTimer !== null) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
    if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    releaseFocus();
    notifyClose();
  };

  const close = ({ immediate = false } = {}) => {
    if (closed) {
      if (immediate && exitTimer !== null) {
        finalizeClose();
      }
      return;
    }
    closed = true;
    const idx = modalStack.indexOf(stackEntry);
    if (idx !== -1) {
      modalStack.splice(idx, 1);
    }
    for (const cb of [...closeCallbacks]) {
      closeCallbacks.delete(cb);
      try {
        cb();
      } catch {
        // Ignore listener cleanup errors.
      }
    }
    CustomSelect.destroyAll(backdrop);
    if (!immediate && shouldAnimateExit()) {
      backdrop.classList.add('is-closing');
      exitTimer = setTimeout(finalizeClose, 120);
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
  if (typeof onOpenChange === 'function') {
    openNotified = true;
    onOpenChange(true);
  }

  const activateFocus = () => {
    releaseFocus = installModalFocusTrap(backdrop, { restoreFocusTo });
  };

  return {
    backdrop,
    panel,
    headerEl,
    bodyEl,
    actionsEl,
    close,
    isClosed,
    onClose,
    activateFocus
  };
}

export function openInfoModal({ title, body, size = 'sm', onOpenChange }) {
  const modal = mountModal({ title, size, onOpenChange });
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
  confirmLabel = 'Confirm',
  danger = false,
  onConfirm,
  onOpenChange
}) {
  const modal = mountModal({ title, size, onOpenChange });
  modal.bodyEl.textContent = String(body || '');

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
    confirmBtn.disabled = true;
    try {
      await onConfirm?.();
      if (!modal.isClosed()) {
        modal.close();
      }
    } catch (err) {
      if (!modal.isClosed()) {
        const errEl = document.createElement('div');
        errEl.className = 'field-error';
        errEl.textContent = String(err?.message || err);
        modal.bodyEl.appendChild(errEl);
      }
    } finally {
      confirming = false;
      if (!modal.isClosed()) {
        confirmBtn.disabled = false;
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
  submitLabel = 'Save',
  renderContent,
  onSubmit,
  onOpenChange
}) {
  const modal = mountModal({ title, size, wide, onOpenChange });
  const errorEl = document.createElement('div');
  errorEl.className = 'field-error';
  errorEl.hidden = true;

  const ctx = {
    isClosed: modal.isClosed,
    onClose: modal.onClose
  };

  if (typeof renderContent === 'function') {
    try {
      renderContent(modal.bodyEl, modal.close, ctx);
    } catch (err) {
      modal.close({ immediate: true });
      throw err;
    }
  }
  modal.bodyEl.appendChild(errorEl);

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
  submitBtn.textContent = submitLabel;

  let submitting = false;
  submitBtn.addEventListener('click', async () => {
    if (submitting || modal.isClosed()) {
      return;
    }
    submitting = true;
    submitBtn.disabled = true;
    errorEl.hidden = true;
    errorEl.textContent = '';
    try {
      const ok = await onSubmit?.(modal.bodyEl, modal.close, ctx);
      if (!modal.isClosed() && ok !== false) {
        modal.close();
      }
    } catch (err) {
      if (!modal.isClosed()) {
        errorEl.textContent = String(err?.message || err);
        errorEl.hidden = false;
      }
    } finally {
      submitting = false;
      if (!modal.isClosed()) {
        submitBtn.disabled = false;
      }
    }
  });

  if (typeof onSubmit === 'function') {
    modal.actionsEl.appendChild(cancelBtn);
    modal.actionsEl.appendChild(submitBtn);
  } else {
    cancelBtn.textContent = 'Close';
    modal.actionsEl.appendChild(cancelBtn);
  }
  modal.activateFocus();
  return modal.close;
}
