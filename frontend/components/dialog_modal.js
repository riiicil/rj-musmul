function mountModal({ title, wide = false, onOpenChange }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');

  const panel = document.createElement('div');
  panel.className = wide ? 'modal-panel modal-panel--wide' : 'modal-panel';

  const titleEl = document.createElement('div');
  titleEl.className = 'modal-title';
  titleEl.textContent = String(title || 'Notice');

  const bodyEl = document.createElement('div');
  bodyEl.className = 'modal-body';

  const actionsEl = document.createElement('div');
  actionsEl.className = 'modal-actions';

  panel.appendChild(titleEl);
  panel.appendChild(bodyEl);
  panel.appendChild(actionsEl);
  backdrop.appendChild(panel);

  let closed = false;
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      close();
    }
  };

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    if (typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', onKeyDown);
    }
    if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    if (typeof onOpenChange === 'function') {
      onOpenChange(false);
    }
  };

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

  return { backdrop, panel, bodyEl, actionsEl, close };
}

export function openInfoModal({ title, body, onOpenChange }) {
  const modal = mountModal({ title, onOpenChange });
  modal.bodyEl.textContent = String(body || '');
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn--primary';
  closeBtn.setAttribute('data-action', 'close');
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', modal.close);
  modal.actionsEl.appendChild(closeBtn);
  return modal.close;
}

export function openConfirmModal({
  title,
  body,
  confirmLabel = 'Confirm',
  danger = false,
  onConfirm,
  onOpenChange
}) {
  const modal = mountModal({ title, onOpenChange });
  modal.bodyEl.textContent = String(body || '');

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn';
  cancelBtn.setAttribute('data-action', 'cancel');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', modal.close);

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
  return modal.close;
}

export function openFormModal({
  title,
  wide = false,
  submitLabel = 'Save',
  renderContent,
  onSubmit,
  onOpenChange
}) {
  const modal = mountModal({ title, wide, onOpenChange });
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
  cancelBtn.addEventListener('click', modal.close);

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
  return modal.close;
}
