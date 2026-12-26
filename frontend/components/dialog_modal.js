import { CustomSelect } from './custom_select.js';
import { ICONS } from './icons.js';
import { captureModalTrigger, installModalFocusTrap } from './modal_focus.js';

let modalSeq = 0;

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
  let releaseFocus = () => {};
  let closed = false;

  const finalizeClose = () => {
    if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    releaseFocus();
    if (typeof onOpenChange === 'function') {
      onOpenChange(false);
    }
  };

  const close = ({ immediate = false } = {}) => {
    if (closed) {
      return;
    }
    closed = true;
    CustomSelect.destroyAll(backdrop);
    if (typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', onKeyDown);
    }
    if (!immediate && shouldAnimateExit()) {
      backdrop.classList.add('is-closing');
      setTimeout(finalizeClose, 120);
      return;
    }
    finalizeClose();
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      if (CustomSelect.hasOpen()) {
        event.preventDefault?.();
        CustomSelect.closeAll();
        return;
      }
      event.preventDefault?.();
      close();
    }
  };

  closeXBtn.addEventListener('click', () => close());
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) {
      close();
    }
  });

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', onKeyDown);
  }

  document.body.appendChild(backdrop);
  if (typeof onOpenChange === 'function') {
    onOpenChange(true);
  }

  const activateFocus = () => {
    releaseFocus = installModalFocusTrap(backdrop, { restoreFocusTo });
  };

  return { backdrop, panel, headerEl, bodyEl, actionsEl, close, activateFocus };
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
  confirmBtn.addEventListener('click', async () => {
    try {
      await onConfirm?.();
      modal.close();
    } catch (err) {
      const errEl = document.createElement('div');
      errEl.className = 'field-error';
      errEl.textContent = String(err?.message || err);
      modal.bodyEl.appendChild(errEl);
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

  if (typeof renderContent === 'function') {
    renderContent(modal.bodyEl, modal.close);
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

  submitBtn.addEventListener('click', async () => {
    errorEl.hidden = true;
    errorEl.textContent = '';
    try {
      const ok = await onSubmit?.(modal.bodyEl, modal.close);
      if (ok !== false) {
        modal.close();
      }
    } catch (err) {
      errorEl.textContent = String(err?.message || err);
      errorEl.hidden = false;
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
