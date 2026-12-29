/**
 * CustomSelect - Zero-dependency progressive enhancement for <select> elements.
 * Supports Raycast Dark Precision styling, viewport-fixed overlay portals inside
 * modals/docks, keyboard highlight navigation, search for >=25 options, and
 * balanced overlay guard callbacks to detach native WebContentsView layers.
 */
import { ICONS } from './icons.js';

const AUTO_OVERLAY_SELECTOR = '.rc-modal, .rc-modal-body, .studio-composer-card, .studio-pagination-dock, .rc-ac-pagination, .rc-settings-scroll';
const VIEWPORT_MARGIN = 8;
const MAX_DROPDOWN_HEIGHT = 220;
const MIN_DROPDOWN_HEIGHT = 96;

let nextInstanceUid = 1;

function dispatchDomEvent(el, type) {
  if (!el || typeof el.dispatchEvent !== 'function') return;
  const evt = typeof Event === 'function'
    ? new Event(type, { bubbles: true })
    : { type, bubbles: true, target: el, currentTarget: el };
  el.dispatchEvent(evt);
}

function getSelectOptions(selectEl) {
  if (!selectEl) return [];
  if (selectEl.options && selectEl.options.length !== undefined) {
    return Array.from(selectEl.options);
  }
  if (typeof selectEl.querySelectorAll === 'function') {
    return Array.from(selectEl.querySelectorAll('option'));
  }
  return [];
}

function getSelectedIndex(selectEl, options) {
  if (
    typeof selectEl.selectedIndex === 'number' &&
    selectEl.selectedIndex >= 0 &&
    selectEl.selectedIndex < options.length
  ) {
    return selectEl.selectedIndex;
  }
  const val = String(selectEl.value ?? '');
  const idx = options.findIndex(
    (o) => String(o.value ?? o.getAttribute?.('value') ?? '') === val
  );
  return idx >= 0 ? idx : 0;
}

function getOptionText(opt) {
  if (!opt) return '';
  return String(opt.text ?? opt.textContent ?? '');
}

function getOptionValue(opt) {
  if (!opt) return '';
  if (opt.value !== undefined && opt.value !== null && opt.value !== '') {
    return String(opt.value);
  }
  const attr = opt.getAttribute?.('value');
  return attr !== null && attr !== undefined ? String(attr) : getOptionText(opt);
}

function hasNonZeroRect(rect) {
  if (!rect || typeof rect !== 'object') return false;
  return (
    Number(rect.width) > 0 ||
    Number(rect.height) > 0 ||
    Number(rect.bottom) > Number(rect.top) ||
    Number(rect.right) > Number(rect.left)
  );
}

function shouldUseViewportOverlay(instance) {
  if (instance.overlay === true) return true;
  if (instance.selectEl?.closest?.(AUTO_OVERLAY_SELECTOR)) return true;
  if (instance.wrapper?.closest?.(AUTO_OVERLAY_SELECTOR)) return true;
  return false;
}

function clearTimers(instance) {
  if (!instance) return;
  if (instance._typeaheadTimer) {
    clearTimeout(instance._typeaheadTimer);
    instance._typeaheadTimer = null;
  }
  instance._typeahead = '';
  if (!instance._timers) return;
  for (const id of instance._timers) {
    clearTimeout(id);
  }
  instance._timers.clear();
}

function scheduleTimer(instance, fn, ms = 0) {
  if (!instance) return;
  if (!instance._timers) {
    instance._timers = new Set();
  }
  const id = setTimeout(() => {
    instance._timers.delete(id);
    fn();
  }, ms);
  instance._timers.add(id);
}

function getVisibleOptionEls(instance) {
  if (!instance?.dropdown?.querySelectorAll) return [];
  return Array.from(instance.dropdown.querySelectorAll('.rj-select-option')).filter(
    (el) => !el.hidden && !el.classList?.contains('disabled')
  );
}

function setHighlight(instance, nextVisibleIdx, { scroll = true } = {}) {
  const allOptions = instance?.dropdown?.querySelectorAll
    ? Array.from(instance.dropdown.querySelectorAll('.rj-select-option'))
    : [];
  for (const el of allOptions) {
    el.classList?.remove('is-highlighted');
  }
  const visible = getVisibleOptionEls(instance);
  const focusTarget = instance.searchInput || instance.trigger;
  if (visible.length === 0 || nextVisibleIdx < 0 || nextVisibleIdx >= visible.length) {
    instance.highlightIndex = -1;
    focusTarget?.removeAttribute?.('aria-activedescendant');
    return null;
  }
  const target = visible[nextVisibleIdx];
  instance.highlightIndex = nextVisibleIdx;
  target.classList?.add('is-highlighted');
  if (target.id) {
    focusTarget?.setAttribute?.('aria-activedescendant', target.id);
  }
  if (scroll && typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ block: 'nearest' });
  }
  return target;
}

function moveHighlight(instance, delta) {
  const visible = getVisibleOptionEls(instance);
  if (visible.length === 0) {
    setHighlight(instance, -1, { scroll: false });
    return;
  }
  let nextIdx;
  if (instance.highlightIndex < 0 || instance.highlightIndex >= visible.length) {
    nextIdx = delta >= 0 ? 0 : visible.length - 1;
  } else {
    nextIdx = (instance.highlightIndex + delta + visible.length) % visible.length;
  }
  setHighlight(instance, nextIdx, { scroll: true });
}

function clearDropdownInlineStyles(instance) {
  const { dropdown, wrapper } = instance;
  if (dropdown) {
    dropdown.classList?.remove('dropup', 'align-right', 'is-viewport-overlay');
    if (dropdown.style) {
      dropdown.style.top = '';
      dropdown.style.bottom = '';
      dropdown.style.left = '';
      dropdown.style.right = '';
      dropdown.style.width = '';
      dropdown.style.minWidth = '';
      dropdown.style.maxWidth = '';
      dropdown.style.maxHeight = '';
    }
  }
  wrapper?.classList?.remove('is-viewport-overlay');
}

function bindOpenListeners(instance) {
  unbindOpenListeners(instance);
  const onScroll = (evt) => {
    if (!instance.isOpen) return;
    const target = evt?.target;
    if (target && (target === instance.dropdown || instance.dropdown?.contains?.(target))) {
      return;
    }
    CustomSelect.close(instance.selectEl);
  };
  const onResize = () => {
    if (!instance.isOpen) return;
    CustomSelect.close(instance.selectEl);
  };
  instance._onScroll = onScroll;
  instance._onResize = onResize;
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('scroll', onScroll, true);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onResize);
  }
}

function unbindOpenListeners(instance) {
  if (instance._onScroll) {
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('scroll', instance._onScroll, true);
    }
    instance._onScroll = null;
  }
  if (instance._onResize) {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', instance._onResize);
    }
    instance._onResize = null;
  }
}

function syncTriggerLabel(selectEl, trigger) {
  const explicitLabel = selectEl.getAttribute?.('aria-label');
  if (explicitLabel) {
    trigger.setAttribute('aria-label', explicitLabel);
    return;
  }
  if (selectEl.id && typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    const labelEl = document.querySelector(`label[for="${selectEl.id}"]`);
    if (labelEl?.textContent?.trim()) {
      trigger.setAttribute('aria-label', labelEl.textContent.trim());
    }
  }
}

function updateSelectedVisual(instance, selectedIdx, options) {
  const { dropdown, triggerText, trigger } = instance;
  const optionNodes = dropdown.querySelectorAll('.rj-select-option');
  optionNodes.forEach((node) => {
    const idx = Number(node.dataset?.index);
    const isSel = idx === selectedIdx;
    node.classList.toggle('selected', isSel);
    node.setAttribute('aria-selected', isSel ? 'true' : 'false');
  });
  const selectedOptMeta = options[selectedIdx];
  const activeText = getOptionText(selectedOptMeta) || 'Select…';
  triggerText.textContent = activeText;
  trigger.classList.toggle(
    'is-mixed',
    Boolean(selectedOptMeta && getOptionValue(selectedOptMeta) === '__mixed__')
  );
}

function commitOptionSelection(instance, optEl) {
  if (!optEl || optEl.classList?.contains('disabled')) return;
  const { selectEl, trigger } = instance;
  const options = getSelectOptions(selectEl);
  const idx = Number(optEl.dataset?.index);
  const optVal = optEl.dataset?.value ?? '';
  selectEl.selectedIndex = idx;
  selectEl.value = optVal;
  updateSelectedVisual(instance, idx, options);
  dispatchDomEvent(selectEl, 'change');
  CustomSelect.close(selectEl);
  trigger.focus?.();
}

export class CustomSelect {
  static instances = new Map();
  static defaultOverlayGuard = null;

  static setDefaultOverlayGuard(fn) {
    CustomSelect.defaultOverlayGuard = typeof fn === 'function' ? fn : null;
  }

  static hasOpen() {
    for (const inst of CustomSelect.instances.values()) {
      if (inst.isOpen) return true;
    }
    return false;
  }

  static _setOverlayActive(instance, nextActive) {
    const active = Boolean(nextActive);
    if (instance.overlayActive === active) return;
    instance.overlayActive = active;
    const guard = instance.onOpenChange || CustomSelect.defaultOverlayGuard;
    if (typeof guard === 'function') {
      guard(active);
    }
  }

  /**
   * Enhances a native <select> with a custom Raycast dropdown menu.
   * @param {HTMLSelectElement} selectEl
   * @param {{
   *   onOpenChange?: (open: boolean) => void,
   *   overlay?: boolean,
   *   dropup?: boolean,
   *   align?: 'left' | 'right' | 'auto'
   * }} [opts]
   */
  static enhance(selectEl, opts = {}) {
    if (!selectEl || selectEl.tagName !== 'SELECT' || !selectEl.parentNode) return null;

    if (CustomSelect.instances.has(selectEl)) {
      const existing = CustomSelect.instances.get(selectEl);
      if (typeof opts.onOpenChange === 'function') {
        existing.onOpenChange = opts.onOpenChange;
      }
      if (typeof opts.overlay === 'boolean') {
        existing.overlay = opts.overlay;
      }
      if (typeof opts.dropup === 'boolean') {
        existing.dropup = opts.dropup;
      }
      if (typeof opts.align === 'string') {
        existing.align = opts.align;
      }
      CustomSelect.refresh(selectEl);
      return existing;
    }

    selectEl.style.display = 'none';

    const uid = nextInstanceUid++;
    const wrapper = document.createElement('div');
    wrapper.className = 'rj-select-wrapper';
    if (selectEl.disabled) wrapper.classList.add('disabled');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.id = `rj-select-trigger-${uid}`;
    trigger.className = 'rj-select-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', `rj-select-listbox-${uid}`);
    syncTriggerLabel(selectEl, trigger);
    if (selectEl.disabled) trigger.disabled = true;

    const triggerText = document.createElement('span');
    triggerText.className = 'rj-select-trigger-text';

    const arrow = document.createElement('span');
    arrow.className = 'rj-select-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.innerHTML = ICONS.chevronDown;

    trigger.appendChild(triggerText);
    trigger.appendChild(arrow);
    wrapper.appendChild(trigger);

    const dropdown = document.createElement('div');
    dropdown.id = `rj-select-listbox-${uid}`;
    dropdown.className = 'rj-select-dropdown';
    dropdown.setAttribute('role', 'listbox');
    wrapper.appendChild(dropdown);

    selectEl.parentNode.insertBefore(wrapper, selectEl);

    const instance = {
      uid,
      selectEl,
      wrapper,
      trigger,
      triggerText,
      dropdown,
      searchInput: null,
      isOpen: false,
      highlightIndex: -1,
      overlayActive: false,
      overlay: Boolean(opts.overlay),
      dropup: Boolean(opts.dropup),
      align: typeof opts.align === 'string' ? opts.align : 'auto',
      _timers: new Set(),
      _typeahead: '',
      _typeaheadTimer: null,
      _onScroll: null,
      _onResize: null,
      onOpenChange: typeof opts.onOpenChange === 'function' ? opts.onOpenChange : null
    };

    CustomSelect.instances.set(selectEl, instance);
    CustomSelect._buildOptions(instance);

    trigger.addEventListener('click', (e) => {
      e?.stopPropagation?.();
      if (selectEl.disabled) return;
      CustomSelect.toggle(selectEl);
    });

    trigger.addEventListener('keydown', (e) => {
      if (selectEl.disabled) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault?.();
        e.stopPropagation?.();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        if (instance.isOpen) {
          moveHighlight(instance, delta);
          return;
        }
        const options = getSelectOptions(selectEl);
        if (options.length === 0) return;
        const startIdx = getSelectedIndex(selectEl, options);
        let nextIdx = startIdx;
        for (let step = 1; step <= options.length; step += 1) {
          const candidate = (startIdx + delta * step + options.length) % options.length;
          if (!options[candidate].disabled && !options[candidate].hasAttribute?.('disabled')) {
            nextIdx = candidate;
            break;
          }
        }
        if (nextIdx !== startIdx) {
          selectEl.selectedIndex = nextIdx;
          selectEl.value = getOptionValue(options[nextIdx]);
          dispatchDomEvent(selectEl, 'change');
          updateSelectedVisual(instance, nextIdx, options);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault?.();
        e.stopPropagation?.();
        if (instance.isOpen) {
          const visible = getVisibleOptionEls(instance);
          if (visible.length > 0) {
            const idx = instance.highlightIndex >= 0 && instance.highlightIndex < visible.length
              ? instance.highlightIndex
              : 0;
            commitOptionSelection(instance, visible[idx]);
          } else {
            CustomSelect.close(selectEl);
          }
        } else {
          CustomSelect.open(selectEl);
        }
      } else if (e.key === ' ') {
        e.preventDefault?.();
        e.stopPropagation?.();
        CustomSelect.toggle(selectEl);
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault?.();
        e.stopPropagation?.();
        const isHome = e.key === 'Home';
        if (instance.isOpen) {
          const visible = getVisibleOptionEls(instance);
          setHighlight(instance, visible.length > 0 ? (isHome ? 0 : visible.length - 1) : -1, { scroll: true });
        } else {
          const options = getSelectOptions(selectEl);
          const enabledIdx = [];
          options.forEach((o, idx) => {
            if (!o.disabled && !o.hasAttribute?.('disabled')) enabledIdx.push(idx);
          });
          if (enabledIdx.length > 0) {
            const targetIdx = isHome ? enabledIdx[0] : enabledIdx[enabledIdx.length - 1];
            selectEl.selectedIndex = targetIdx;
            selectEl.value = getOptionValue(options[targetIdx]);
            dispatchDomEvent(selectEl, 'change');
            updateSelectedVisual(instance, targetIdx, options);
          }
        }
      } else if (e.key === 'Tab' && instance.isOpen) {
        CustomSelect.close(selectEl);
      } else if (e.key === 'Escape' && instance.isOpen) {
        e.preventDefault?.();
        e.stopPropagation?.();
        CustomSelect.close(selectEl);
      } else if (
        typeof e.key === 'string' &&
        e.key.length === 1 &&
        e.key !== ' ' &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        if (instance._typeaheadTimer) {
          clearTimeout(instance._typeaheadTimer);
        }
        instance._typeahead = `${instance._typeahead || ''}${e.key.toLowerCase()}`;
        instance._typeaheadTimer = setTimeout(() => {
          instance._typeahead = '';
          instance._typeaheadTimer = null;
        }, 500);
        const query = instance._typeahead;
        if (instance.isOpen) {
          const visible = getVisibleOptionEls(instance);
          const matchIdx = visible.findIndex((el) =>
            String(el.textContent || '').trim().toLowerCase().startsWith(query)
          );
          if (matchIdx >= 0) {
            setHighlight(instance, matchIdx, { scroll: true });
          }
        } else {
          const options = getSelectOptions(selectEl);
          const matchIdx = options.findIndex(
            (o) =>
              !o.disabled &&
              !o.hasAttribute?.('disabled') &&
              getOptionText(o).trim().toLowerCase().startsWith(query)
          );
          if (matchIdx >= 0) {
            selectEl.selectedIndex = matchIdx;
            selectEl.value = getOptionValue(options[matchIdx]);
            dispatchDomEvent(selectEl, 'change');
            updateSelectedVisual(instance, matchIdx, options);
          }
        }
      }
    });

    return instance;
  }

  /**
   * Rebuilds option items inside the custom dropdown.
   * @private
   */
  static _buildOptions(instance) {
    const { selectEl, dropdown, triggerText, trigger } = instance;
    dropdown.innerHTML = '';

    const options = getSelectOptions(selectEl);
    const selectedIndex = getSelectedIndex(selectEl, options);
    const isSearchable =
      selectEl.getAttribute?.('data-searchable') === 'true' || options.length >= 25;

    let searchInput = null;
    if (isSearchable) {
      const searchBox = document.createElement('div');
      searchBox.className = 'rj-select-search-wrap';
      searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.className = 'rj-select-search';
      searchInput.placeholder = 'Filter options';
      searchInput.setAttribute('aria-label', 'Filter options');
      searchInput.setAttribute('autocomplete', 'off');
      searchInput.setAttribute('spellcheck', 'false');
      searchInput.addEventListener('click', (e) => e?.stopPropagation?.());
      searchInput.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault?.();
          e.stopPropagation?.();
          moveHighlight(instance, e.key === 'ArrowDown' ? 1 : -1);
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault?.();
          e.stopPropagation?.();
          const visible = getVisibleOptionEls(instance);
          if (visible.length > 0) {
            const idx = instance.highlightIndex >= 0 && instance.highlightIndex < visible.length
              ? instance.highlightIndex
              : 0;
            commitOptionSelection(instance, visible[idx]);
          }
          return;
        }
        if (e.key === 'Tab') {
          CustomSelect.close(selectEl);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault?.();
          e.stopPropagation?.();
          CustomSelect.close(selectEl);
          trigger.focus?.();
          return;
        }
        e.stopPropagation?.();
      });
      searchBox.appendChild(searchInput);
      dropdown.appendChild(searchBox);
    }

    const optionEls = [];
    options.forEach((opt, idx) => {
      const optVal = getOptionValue(opt);
      const optText = getOptionText(opt);
      const optDisabled = Boolean(opt.disabled || opt.hasAttribute?.('disabled'));
      if (optVal === '__mixed__' && optDisabled) {
        return;
      }
      const optEl = document.createElement('div');
      optEl.id = `rj-opt-${instance.uid}-${idx}`;
      optEl.className = 'rj-select-option';
      optEl.setAttribute('role', 'option');
      optEl.setAttribute('aria-selected', idx === selectedIndex ? 'true' : 'false');
      optEl.title = optText;
      optEl.dataset.value = optVal;
      optEl.dataset.index = String(idx);
      if (idx === selectedIndex) optEl.classList.add('selected');
      if (optDisabled) optEl.classList.add('disabled');

      const label = document.createElement('span');
      label.className = 'rj-select-option-label';
      label.textContent = optText;
      optEl.appendChild(label);

      const checkWrap = document.createElement('span');
      checkWrap.className = 'rj-select-check';
      checkWrap.setAttribute('aria-hidden', 'true');
      checkWrap.innerHTML = ICONS.check;
      optEl.appendChild(checkWrap);

      if (!optDisabled) {
        optEl.addEventListener('mouseenter', () => {
          const visible = getVisibleOptionEls(instance);
          const vIdx = visible.indexOf(optEl);
          if (vIdx >= 0) {
            setHighlight(instance, vIdx, { scroll: false });
          }
        });
        optEl.addEventListener('click', (e) => {
          e?.stopPropagation?.();
          commitOptionSelection(instance, optEl);
        });
      }

      optionEls.push({ optEl, haystack: `${optText} ${optVal}`.toLowerCase() });
      dropdown.appendChild(optEl);
    });

    if (searchInput) {
      searchInput.addEventListener('input', () => {
        const q = String(searchInput.value || '').trim().toLowerCase();
        for (const item of optionEls) {
          const visible = !q || item.haystack.includes(q);
          item.optEl.hidden = !visible;
        }
        const visible = getVisibleOptionEls(instance);
        setHighlight(instance, visible.length > 0 ? 0 : -1, { scroll: false });
      });
    }
    instance.searchInput = searchInput;
    instance.highlightIndex = -1;

    const selectedOptMeta = options[selectedIndex];
    const activeText = getOptionText(selectedOptMeta) || 'Select…';
    triggerText.textContent = activeText;
    trigger.classList.toggle(
      'is-mixed',
      Boolean(selectedOptMeta && getOptionValue(selectedOptMeta) === '__mixed__')
    );
  }

  /**
   * Synchronizes custom dropdown state with the native <select>.
   * @param {HTMLSelectElement} selectEl
   */
  static refresh(selectEl) {
    const instance = CustomSelect.instances.get(selectEl);
    if (!instance) return;

    syncTriggerLabel(selectEl, instance.trigger);
    const isDisabled = Boolean(selectEl.disabled);
    instance.wrapper.classList.toggle('disabled', isDisabled);
    instance.trigger.disabled = isDisabled;
    if (isDisabled) {
      CustomSelect.close(selectEl);
    }

    CustomSelect._buildOptions(instance);
  }

  static toggle(selectEl) {
    const instance = CustomSelect.instances.get(selectEl);
    if (!instance) return;
    if (instance.isOpen) {
      CustomSelect.close(selectEl);
    } else {
      CustomSelect.open(selectEl);
    }
  }

  static open(selectEl) {
    const instance = CustomSelect.instances.get(selectEl);
    if (!instance || selectEl.disabled || instance.isOpen) return;

    const { trigger, dropdown, wrapper } = instance;
    clearTimers(instance);
    clearDropdownInlineStyles(instance);

    const isOverlay = shouldUseViewportOverlay(instance);
    if (isOverlay) {
      dropdown.classList.add('is-viewport-overlay');
      wrapper.classList.add('is-viewport-overlay');
    }

    // Measure dropup / viewport clamping before adding .open so entrance animation never flips mid-frame.
    if (typeof window !== 'undefined' && trigger && dropdown) {
      const prevDisplay = dropdown.style.display;
      const prevVisibility = dropdown.style.visibility;
      dropdown.style.visibility = 'hidden';
      dropdown.style.display = 'block';

      const rect = trigger.getBoundingClientRect?.();
      if (hasNonZeroRect(rect)) {
        const viewportHeight = Number(window.innerHeight) || 590;
        const viewportWidth = Number(window.innerWidth) || 1200;
        const spaceBelow = isOverlay
          ? Math.max(0, viewportHeight - VIEWPORT_MARGIN - Number(rect.bottom) - 4)
          : Math.max(0, viewportHeight - Number(rect.bottom));
        const spaceAbove = isOverlay
          ? Math.max(0, Number(rect.top) - VIEWPORT_MARGIN - 4)
          : Math.max(0, Number(rect.top));

        const shouldDropup = instance.dropup
          ? spaceAbove >= MIN_DROPDOWN_HEIGHT || spaceAbove >= spaceBelow
          : spaceBelow < 200 && spaceAbove > spaceBelow;
        const available = shouldDropup ? spaceAbove : spaceBelow;
        const maxH = Math.min(MAX_DROPDOWN_HEIGHT, Math.max(MIN_DROPDOWN_HEIGHT, Math.floor(available - 12)));

        dropdown.classList.toggle('dropup', shouldDropup);
        dropdown.style.maxHeight = `${maxH}px`;

        const ddRect = dropdown.getBoundingClientRect?.();
        const ddWidth = ddRect && Number(ddRect.width) > 0
          ? Number(ddRect.width)
          : Number(dropdown.offsetWidth) || 0;
        const triggerWidth = Number(rect.width) || 0;
        const triggerRight = Number.isFinite(Number(rect.right)) && Number(rect.right) > Number(rect.left)
          ? Number(rect.right)
          : Number(rect.left) + triggerWidth;
        const isCompactTrigger = triggerWidth > 0 && triggerWidth < 120;
        const maxViewportWidth = Math.max(80, viewportWidth - VIEWPORT_MARGIN * 2);

        let shouldAlignRight = instance.align === 'right';
        if (isOverlay && isCompactTrigger) {
          const compactMaxW = Math.min(maxViewportWidth, Math.max(triggerWidth, 320));
          const compactDesiredW = Math.min(compactMaxW, Math.max(triggerWidth, ddWidth));
          shouldAlignRight =
            shouldAlignRight ||
            (instance.align !== 'left' &&
              compactDesiredW > 0 &&
              Number(rect.left) + compactDesiredW > viewportWidth - VIEWPORT_MARGIN &&
              triggerRight >= compactDesiredW + VIEWPORT_MARGIN);
        }

        dropdown.classList.toggle('align-right', shouldAlignRight);

        if (isOverlay) {
          const maxW = isCompactTrigger
            ? Math.min(maxViewportWidth, Math.max(triggerWidth, 320))
            : (triggerWidth > 0
              ? Math.min(maxViewportWidth, triggerWidth)
              : Math.min(maxViewportWidth, 320));
          const desiredWidth = isCompactTrigger
            ? Math.min(maxW, Math.ceil(Math.max(triggerWidth, ddWidth)))
            : (triggerWidth > 0 ? maxW : Math.min(maxW, ddWidth));
          const rawLeft = shouldAlignRight
            ? triggerRight - desiredWidth
            : Number(rect.left);
          const clampedLeft = Math.max(
            VIEWPORT_MARGIN,
            Math.min(rawLeft, Math.max(VIEWPORT_MARGIN, viewportWidth - desiredWidth - VIEWPORT_MARGIN))
          );

          dropdown.style.left = isCompactTrigger
            ? `${Math.round(clampedLeft)}px`
            : `${Math.round(clampedLeft * 100) / 100}px`;
          dropdown.style.right = 'auto';
          if (isCompactTrigger) {
            dropdown.style.width = `${Math.round(desiredWidth)}px`;
            dropdown.style.minWidth = `${Math.round(triggerWidth)}px`;
            dropdown.style.maxWidth = `${Math.round(maxW)}px`;
          } else if (desiredWidth > 0) {
            const exactW = `${Math.round(desiredWidth * 100) / 100}px`;
            dropdown.style.width = exactW;
            dropdown.style.minWidth = exactW;
            dropdown.style.maxWidth = exactW;
          }

          if (shouldDropup) {
            const clampedBottom = Math.max(
              VIEWPORT_MARGIN,
              Math.min(
                viewportHeight - Number(rect.top) + 4,
                Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN)
              )
            );
            dropdown.style.top = '';
            dropdown.style.bottom = `${Math.round(clampedBottom)}px`;
          } else {
            const clampedTop = Math.max(
              VIEWPORT_MARGIN,
              Math.min(
                Number(rect.bottom) + 4,
                Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN)
              )
            );
            dropdown.style.bottom = '';
            dropdown.style.top = `${Math.round(clampedTop)}px`;
          }
        }
      } else {
        if (instance.dropup) {
          dropdown.classList.add('dropup');
        }
        if (instance.align === 'right') {
          dropdown.classList.add('align-right');
        }
      }

      dropdown.style.display = prevDisplay || '';
      dropdown.style.visibility = prevVisibility || '';
    }

    // Activate incoming select's overlay guard before closing peers so overlayCount never dips to 0.
    instance.isOpen = true;
    CustomSelect._setOverlayActive(instance, true);
    CustomSelect.closeAll(selectEl);
    instance.wrapper.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
    bindOpenListeners(instance);

    if (instance.searchInput) {
      instance.searchInput.value = '';
      dropdown.querySelectorAll('.rj-select-option').forEach((el) => {
        el.hidden = false;
      });
    }

    const visible = getVisibleOptionEls(instance);
    const selectedVisibleIdx = visible.findIndex((el) => el.classList?.contains('selected'));
    setHighlight(instance, selectedVisibleIdx >= 0 ? selectedVisibleIdx : visible.length > 0 ? 0 : -1, {
      scroll: false
    });

    if (instance.searchInput) {
      scheduleTimer(instance, () => {
        if (instance.isOpen) {
          instance.searchInput?.focus?.();
        }
      }, 0);
    }

    const selectedOpt = dropdown.querySelector('.rj-select-option.selected');
    if (selectedOpt) {
      scheduleTimer(instance, () => {
        if (instance.isOpen && typeof selectedOpt.offsetTop === 'number') {
          dropdown.scrollTop = Math.max(
            0,
            selectedOpt.offsetTop - (dropdown.offsetTop || 0) - (instance.searchInput ? 40 : 0)
          );
        }
      }, 0);
    }
  }

  static close(selectEl) {
    const instance = CustomSelect.instances.get(selectEl);
    if (!instance) return;
    clearTimers(instance);
    unbindOpenListeners(instance);
    if (!instance.isOpen && !instance.overlayActive) {
      clearDropdownInlineStyles(instance);
      setHighlight(instance, -1, { scroll: false });
      return;
    }
    instance.isOpen = false;
    instance.wrapper.classList.remove('open');
    instance.trigger.setAttribute('aria-expanded', 'false');
    clearDropdownInlineStyles(instance);
    setHighlight(instance, -1, { scroll: false });
    CustomSelect._setOverlayActive(instance, false);
  }

  static closeAll(exceptSelectEl = null) {
    CustomSelect.instances.forEach((inst, sel) => {
      if (exceptSelectEl && sel === exceptSelectEl) return;
      clearTimers(inst);
      unbindOpenListeners(inst);
      if (!inst.isOpen && !inst.overlayActive) {
        clearDropdownInlineStyles(inst);
        setHighlight(inst, -1, { scroll: false });
        return;
      }
      inst.isOpen = false;
      inst.wrapper.classList.remove('open');
      inst.trigger.setAttribute('aria-expanded', 'false');
      clearDropdownInlineStyles(inst);
      setHighlight(inst, -1, { scroll: false });
      CustomSelect._setOverlayActive(inst, false);
    });
  }

  /**
   * Automatically enhances all .rj-select elements in the container.
   * @param {ParentNode | Document} [container=document]
   * @param {{
   *   onOpenChange?: (open: boolean) => void,
   *   overlay?: boolean,
   *   dropup?: boolean,
   *   align?: 'left' | 'right' | 'auto'
   * }} [opts]
   */
  static initAll(container = document, opts = {}) {
    if (!container || typeof container.querySelectorAll !== 'function') return;
    container.querySelectorAll('.rj-select').forEach((sel) => {
      CustomSelect.enhance(sel, opts);
    });
  }

  /**
   * Destroy a single CustomSelect wrapper and restore the original <select>.
   * @param {HTMLSelectElement} selectEl
   */
  static destroy(selectEl) {
    const instance = CustomSelect.instances.get(selectEl);
    if (!instance) return;
    CustomSelect.close(selectEl);
    if (instance.wrapper && instance.wrapper.parentNode) {
      instance.wrapper.parentNode.removeChild(instance.wrapper);
    }
    if (selectEl && selectEl.style) {
      selectEl.style.display = '';
    }
    CustomSelect.instances.delete(selectEl);
  }

  /**
   * Destroy all CustomSelect instances inside container and prune detached orphans.
   * @param {Document | HTMLElement} [container=document]
   */
  static destroyAll(container = document) {
    if (container && typeof container.querySelectorAll === 'function') {
      container.querySelectorAll('select').forEach((sel) => {
        CustomSelect.destroy(sel);
      });
    }
    if (typeof document !== 'undefined' && typeof document.contains === 'function') {
      for (const [sel, inst] of Array.from(CustomSelect.instances.entries())) {
        if (!document.contains(sel) && !document.contains(inst.wrapper)) {
          CustomSelect.destroy(sel);
        }
      }
    }
  }
}

let docClickBound = false;
if (typeof document !== 'undefined' && !docClickBound) {
  docClickBound = true;
  document.addEventListener('click', () => {
    CustomSelect.closeAll();
  });
}
