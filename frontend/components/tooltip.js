/**
 * Global Raycast Dark Precision floating tooltip portal (.rc-tooltip).
 *
 * Automatically upgrades native `[title]` attributes on hover/focus (suppressing
 * the OS/Electron native tooltip while preserving `title` in static DOM/tests).
 * Skips elements carrying `[data-tooltip]` (such as left-rail CSS tooltips).
 */

let activeController = null;

function isSuppressedTooltipTarget(el) {
  if (!el) {
    return true;
  }
  if (el.hasAttribute?.('data-tooltip')) {
    return true;
  }
  if (el.classList?.contains('rj-select-trigger') && el.getAttribute?.('aria-expanded') === 'true') {
    return true;
  }
  return false;
}

function findTooltipTarget(node) {
  if (!node || typeof node.closest !== 'function') {
    return null;
  }
  const el = node.closest('[title], [data-rj-saved-title]');
  if (!el || isSuppressedTooltipTarget(el)) {
    return null;
  }
  return el;
}

function readAndStashTooltipText(el) {
  const existingTitle = el.getAttribute('title');
  if (existingTitle && existingTitle.trim()) {
    el.setAttribute('data-rj-saved-title', existingTitle);
    el.removeAttribute('title');
    return existingTitle.trim();
  }
  const stashed = el.getAttribute('data-rj-saved-title');
  return stashed && stashed.trim() ? stashed.trim() : '';
}

function restoreStashedTitle(el) {
  if (!el || typeof el.getAttribute !== 'function') {
    return;
  }
  const saved = el.getAttribute('data-rj-saved-title');
  if (saved !== null) {
    if (!el.hasAttribute('title')) {
      el.setAttribute('title', saved);
    }
    el.removeAttribute('data-rj-saved-title');
  }
}

function positionTooltip(targetEl, tipEl) {
  if (typeof targetEl?.getBoundingClientRect !== 'function') {
    return;
  }
  const rect = targetEl.getBoundingClientRect();
  const vw = Number(globalThis.window?.innerWidth) || 1280;
  const vh = Number(globalThis.window?.innerHeight) || 800;
  const margin = 8;
  const gap = 7;

  const tipW = tipEl.offsetWidth || 120;
  const tipH = tipEl.offsetHeight || 26;
  const preferred = String(targetEl.getAttribute?.('data-tooltip-placement') || 'top').toLowerCase();

  let placement = preferred;
  let top = 0;
  let left = 0;

  if (preferred === 'right') {
    left = rect.right + gap;
    top = rect.top + (rect.height - tipH) / 2;
    if (left + tipW > vw - margin) {
      placement = 'left';
      left = rect.left - tipW - gap;
    }
  } else if (preferred === 'left') {
    left = rect.left - tipW - gap;
    top = rect.top + (rect.height - tipH) / 2;
    if (left < margin) {
      placement = 'right';
      left = rect.right + gap;
    }
  } else if (preferred === 'bottom') {
    top = rect.bottom + gap;
    left = rect.left + (rect.width - tipW) / 2;
    if (top + tipH > vh - margin && rect.top - tipH - gap >= margin) {
      placement = 'top';
      top = rect.top - tipH - gap;
    }
  } else {
    placement = 'top';
    top = rect.top - tipH - gap;
    left = rect.left + (rect.width - tipW) / 2;
    if (top < margin && rect.bottom + tipH + gap <= vh - margin) {
      placement = 'bottom';
      top = rect.bottom + gap;
    }
  }

  left = Math.max(margin, Math.min(left, vw - tipW - margin));
  top = Math.max(margin, Math.min(top, vh - tipH - margin));

  tipEl.dataset.placement = placement;
  tipEl.style.left = `${Math.round(left)}px`;
  tipEl.style.top = `${Math.round(top)}px`;
}

/**
 * Initialize the global floating tooltip portal (idempotent per document).
 * @param {{ delayMs?: number }} [opts]
 */
export function initTooltips({ delayMs = 240 } = {}) {
  if (typeof document === 'undefined' || !document.body) {
    return { dispose() {}, hide() {} };
  }

  if (activeController && activeController.doc === document && activeController.tipEl?.isConnected) {
    return activeController;
  }

  if (activeController) {
    activeController.dispose();
  }

  let tipEl = document.getElementById('rcTooltip');
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.id = 'rcTooltip';
    tipEl.className = 'rc-tooltip';
    tipEl.setAttribute('role', 'tooltip');
    tipEl.setAttribute('aria-hidden', 'true');
    document.body.appendChild(tipEl);
  }

  const docRef = document;
  let currentTarget = null;
  let showTimer = null;
  let lastHiddenAt = 0;

  const clearTimer = () => {
    if (showTimer !== null) {
      clearTimeout(showTimer);
      showTimer = null;
    }
  };

  const hide = ({ restoreTarget = true } = {}) => {
    clearTimer();
    const wasVisible = tipEl.classList.contains('is-visible');
    tipEl.classList.remove('is-visible');
    tipEl.setAttribute('aria-hidden', 'true');
    if (wasVisible) {
      lastHiddenAt = Date.now();
    }
    if (restoreTarget && currentTarget) {
      restoreStashedTitle(currentTarget);
      currentTarget = null;
    }
  };

  const showNow = (targetEl, text) => {
    if (!targetEl || !text || targetEl.isConnected === false || isSuppressedTooltipTarget(targetEl)) {
      hide();
      return;
    }
    tipEl.textContent = text;
    positionTooltip(targetEl, tipEl);
    tipEl.classList.add('is-visible');
    tipEl.setAttribute('aria-hidden', 'false');
  };

  const scheduleFor = (targetEl, { immediate = false } = {}) => {
    if (!targetEl || targetEl.isConnected === false || isSuppressedTooltipTarget(targetEl)) {
      hide();
      return;
    }
    if (currentTarget && currentTarget !== targetEl) {
      restoreStashedTitle(currentTarget);
    }
    const text = readAndStashTooltipText(targetEl);
    if (!text) {
      hide();
      return;
    }
    currentTarget = targetEl;
    clearTimer();

    const recentlyOpen = tipEl.classList.contains('is-visible') || Date.now() - lastHiddenAt < 180;
    const waitMs = immediate ? 0 : recentlyOpen ? 40 : delayMs;
    if (waitMs <= 0) {
      showNow(targetEl, text);
    } else {
      showTimer = setTimeout(() => {
        showTimer = null;
        if (currentTarget === targetEl) {
          showNow(targetEl, text);
        }
      }, waitMs);
    }
  };

  const onMouseOver = (evt) => {
    const targetEl = findTooltipTarget(evt.target);
    if (!targetEl || targetEl === currentTarget) {
      return;
    }
    scheduleFor(targetEl);
  };

  const onMouseOut = (evt) => {
    if (!currentTarget) {
      return;
    }
    const related = evt.relatedTarget;
    if (related && typeof currentTarget.contains === 'function' && currentTarget.contains(related)) {
      return;
    }
    hide();
  };

  const onFocusIn = (evt) => {
    const targetEl = findTooltipTarget(evt.target);
    if (!targetEl) {
      return;
    }
    scheduleFor(targetEl, { immediate: false });
  };

  const onFocusOut = (evt) => {
    if (!currentTarget) {
      return;
    }
    const related = evt.relatedTarget;
    if (related && typeof currentTarget.contains === 'function' && currentTarget.contains(related)) {
      return;
    }
    hide();
  };

  const onImmediateDismiss = () => {
    hide();
  };

  const onKeyDown = (evt) => {
    if (evt.key === 'Escape' || evt.key === 'Enter' || evt.key === ' ') {
      hide();
    }
  };

  docRef.addEventListener('mouseover', onMouseOver, true);
  docRef.addEventListener('mouseout', onMouseOut, true);
  docRef.addEventListener('focusin', onFocusIn, true);
  docRef.addEventListener('focusout', onFocusOut, true);
  docRef.addEventListener('mousedown', onImmediateDismiss, true);
  docRef.addEventListener('keydown', onKeyDown, true);
  docRef.addEventListener('scroll', onImmediateDismiss, true);
  globalThis.window?.addEventListener?.('resize', onImmediateDismiss);
  globalThis.window?.addEventListener?.('blur', onImmediateDismiss);

  const controller = {
    doc: docRef,
    tipEl,
    hide,
    showFor(el) {
      scheduleFor(el, { immediate: true });
    },
    dispose() {
      hide();
      docRef.removeEventListener('mouseover', onMouseOver, true);
      docRef.removeEventListener('mouseout', onMouseOut, true);
      docRef.removeEventListener('focusin', onFocusIn, true);
      docRef.removeEventListener('focusout', onFocusOut, true);
      docRef.removeEventListener('mousedown', onImmediateDismiss, true);
      docRef.removeEventListener('keydown', onKeyDown, true);
      docRef.removeEventListener('scroll', onImmediateDismiss, true);
      globalThis.window?.removeEventListener?.('resize', onImmediateDismiss);
      globalThis.window?.removeEventListener?.('blur', onImmediateDismiss);
      tipEl?.remove?.();
      if (activeController === controller) {
        activeController = null;
      }
    }
  };

  activeController = controller;
  return controller;
}
