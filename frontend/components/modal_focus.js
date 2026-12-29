function isElementVisible(el, stopAt) {
  let cur = el;
  while (cur && cur !== stopAt) {
    if (cur.hidden || cur.hasAttribute?.('hidden')) {
      return false;
    }
    if (
      typeof globalThis.getComputedStyle === 'function' &&
      typeof globalThis.Element === 'function' &&
      cur instanceof globalThis.Element
    ) {
      const style = globalThis.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
    }
    cur = cur.parentNode;
  }
  return true;
}

/**
 * Collect keyboard-focusable visible controls inside a modal root without relying on `:not(...)` selectors.
 */
export function getModalFocusableElements(modalRoot) {
  if (!modalRoot || typeof modalRoot.querySelectorAll !== 'function') {
    return [];
  }
  const candidates = modalRoot.querySelectorAll('button, input, textarea, select, a, [tabindex]');
  return Array.from(candidates).filter((el) => {
    if (!el || el.disabled || el.hasAttribute?.('disabled')) {
      return false;
    }
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' && String(el.getAttribute?.('type') || '').toLowerCase() === 'hidden') {
      return false;
    }
    if (tag === 'A' && !el.hasAttribute?.('href')) {
      return false;
    }
    const rawTabIndex = el.getAttribute?.('tabindex');
    if (rawTabIndex !== null && rawTabIndex !== undefined && rawTabIndex !== '') {
      const parsed = Number(rawTabIndex);
      if (!Number.isNaN(parsed) && parsed < 0) {
        return false;
      }
    }
    return isElementVisible(el, modalRoot);
  });
}

/**
 * Capture the currently focused trigger element outside modalRoot prior to rendering a modal.
 */
export function captureModalTrigger(modalRoot) {
  if (typeof document === 'undefined') {
    return null;
  }
  const active = document.activeElement;
  if (!active || active === document.body) {
    return null;
  }
  if (modalRoot && typeof modalRoot.contains === 'function' && modalRoot.contains(active)) {
    return null;
  }
  return active;
}

function pickInitialFocusElement(modalRoot, focusables) {
  const bodyEl = modalRoot.querySelector?.('.rc-modal-body');
  if (bodyEl && typeof bodyEl.querySelectorAll === 'function') {
    const bodyControls = Array.from(
      bodyEl.querySelectorAll('input, textarea, select, .rj-select-trigger')
    ).filter((el) => focusables.includes(el));
    if (bodyControls.length > 0) {
      return bodyControls[0];
    }
    const bodyFocusable = focusables.find(
      (el) =>
        el.closest?.('.rc-modal-body') &&
        !el.classList?.contains('rc-modal-close')
    );
    if (bodyFocusable) {
      return bodyFocusable;
    }
  }
  const preferredActions = ['submit', 'confirm', 'close', 'cancel'];
  for (const action of preferredActions) {
    const match = focusables.find(
      (el) => el.getAttribute?.('data-action') === action
    );
    if (match) {
      return match;
    }
  }
  return focusables[0] || null;
}

/**
 * Focus the first modal form control (or primary action), trap Tab / Shift+Tab within modalRoot, and return a restore callback.
 */
export function installModalFocusTrap(modalRoot, { restoreFocusTo = null, isTopmost = null } = {}) {
  if (!modalRoot || typeof document === 'undefined') {
    return () => {};
  }

  const focusables = getModalFocusableElements(modalRoot);
  const initialTarget = pickInitialFocusElement(modalRoot, focusables);
  if (initialTarget) {
    try {
      initialTarget.focus?.({ preventScroll: true });
    } catch {
      initialTarget.focus?.();
    }
  } else {
    const dialogEl = modalRoot.querySelector?.('.rc-modal');
    if (dialogEl) {
      if (!dialogEl.hasAttribute?.('tabindex')) {
        dialogEl.setAttribute?.('tabindex', '-1');
      }
      try {
        dialogEl.focus?.({ preventScroll: true });
      } catch {
        dialogEl.focus?.();
      }
    }
  }

  const onKeyDown = (evt) => {
    if (
      evt.key !== 'Tab' ||
      evt.defaultPrevented ||
      !modalRoot ||
      modalRoot.hidden ||
      modalRoot.classList?.contains('is-closing') ||
      (typeof isTopmost === 'function' && !isTopmost())
    ) {
      return;
    }
    const current = getModalFocusableElements(modalRoot);
    if (current.length === 0) {
      evt.preventDefault?.();
      modalRoot.querySelector?.('.rc-modal')?.focus?.();
      return;
    }
    const first = current[0];
    const last = current[current.length - 1];
    const active = document.activeElement;
    const isInside = Boolean(active && modalRoot.contains?.(active) && current.includes(active));

    if (evt.shiftKey) {
      if (!isInside || active === first) {
        evt.preventDefault?.();
        last.focus?.();
      }
    } else if (!isInside || active === last) {
      evt.preventDefault?.();
      first.focus?.();
    }
  };

  document.addEventListener('keydown', onKeyDown);

  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    document.removeEventListener('keydown', onKeyDown);
    if (
      restoreFocusTo &&
      typeof restoreFocusTo.focus === 'function' &&
      restoreFocusTo.isConnected &&
      !restoreFocusTo.disabled &&
      isElementVisible(restoreFocusTo, document.body || null)
    ) {
      restoreFocusTo.focus();
    }
  };
}
