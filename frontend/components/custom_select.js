/**
 * CustomSelect - Zero-dependency progressive enhancement for <select> elements.
 * Adapted from RJ_Curator for Raycast Dark Precision with overlay guard support
 * so dropdowns detach native WebContentsView layers cleanly.
 */
import { ICONS } from './icons.js';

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

function clearTimers(instance) {
  if (!instance || !instance._timers) return;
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
  trigger.title = activeText;
  trigger.classList.toggle(
    'is-mixed',
    Boolean(selectedOptMeta && getOptionValue(selectedOptMeta) === '__mixed__')
  );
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
   * @param {{ onOpenChange?: (open: boolean) => void }} [opts]
   */
  static enhance(selectEl, opts = {}) {
    if (!selectEl || selectEl.tagName !== 'SELECT' || !selectEl.parentNode) return null;

    if (CustomSelect.instances.has(selectEl)) {
      const existing = CustomSelect.instances.get(selectEl);
      if (typeof opts.onOpenChange === 'function') {
        existing.onOpenChange = opts.onOpenChange;
      }
      CustomSelect.refresh(selectEl);
      return existing;
    }

    selectEl.style.display = 'none';

    const wrapper = document.createElement('div');
    wrapper.className = 'rj-select-wrapper';
    if (selectEl.disabled) wrapper.classList.add('disabled');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'rj-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    syncTriggerLabel(selectEl, trigger);
    if (selectEl.disabled) trigger.disabled = true;

    const triggerText = document.createElement('span');
    triggerText.className = 'rj-select-trigger-text';

    const arrow = document.createElement('span');
    arrow.className = 'rj-select-arrow';
    arrow.innerHTML = ICONS.chevronDown;

    trigger.appendChild(triggerText);
    trigger.appendChild(arrow);
    wrapper.appendChild(trigger);

    const dropdown = document.createElement('div');
    dropdown.className = 'rj-select-dropdown';
    dropdown.setAttribute('role', 'listbox');
    wrapper.appendChild(dropdown);

    selectEl.parentNode.insertBefore(wrapper, selectEl);

    const instance = {
      selectEl,
      wrapper,
      trigger,
      triggerText,
      dropdown,
      searchInput: null,
      isOpen: false,
      overlayActive: false,
      _timers: new Set(),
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
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault?.();
        e.stopPropagation?.();
        CustomSelect.toggle(selectEl);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault?.();
        e.stopPropagation?.();
        const options = getSelectOptions(selectEl);
        if (options.length === 0) return;
        const delta = e.key === 'ArrowDown' ? 1 : -1;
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
      } else if (e.key === 'Escape' && instance.isOpen) {
        e.preventDefault?.();
        e.stopPropagation?.();
        CustomSelect.close(selectEl);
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
      searchInput.placeholder = 'Search…';
      searchInput.setAttribute('aria-label', 'Filter options');
      searchInput.setAttribute('autocomplete', 'off');
      searchInput.setAttribute('spellcheck', 'false');
      searchInput.addEventListener('click', (e) => e?.stopPropagation?.());
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault?.();
          CustomSelect.close(selectEl);
          trigger.focus?.();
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
      checkWrap.innerHTML = ICONS.check;
      optEl.appendChild(checkWrap);

      if (!optDisabled) {
        optEl.addEventListener('click', (e) => {
          e?.stopPropagation?.();
          selectEl.selectedIndex = idx;
          selectEl.value = optVal;
          updateSelectedVisual(instance, idx, options);
          dispatchDomEvent(selectEl, 'change');
          CustomSelect.close(selectEl);
          trigger.focus?.();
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
      });
    }
    instance.searchInput = searchInput;

    const selectedOptMeta = options[selectedIndex];
    const activeText = getOptionText(selectedOptMeta) || 'Select…';
    triggerText.textContent = activeText;
    trigger.title = activeText;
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

    const { trigger, dropdown } = instance;
    clearTimers(instance);
    dropdown.classList.remove('dropup', 'align-right');
    dropdown.style.maxHeight = '';

    // Measure dropup / horizontal alignment before adding .open so entrance animation never flips mid-frame.
    if (typeof window !== 'undefined' && trigger && dropdown) {
      const prevDisplay = dropdown.style.display;
      const prevVisibility = dropdown.style.visibility;
      dropdown.style.visibility = 'hidden';
      dropdown.style.display = 'block';

      const rect = trigger.getBoundingClientRect?.() || { top: 0, bottom: 0, left: 0, right: 0 };
      const viewportHeight = window.innerHeight || 590;
      const viewportWidth = window.innerWidth || 1200;
      const spaceBelow = viewportHeight - rect.bottom;
      const spaceAbove = rect.top;

      if (spaceBelow < 200 && spaceAbove > spaceBelow) {
        dropdown.classList.add('dropup');
        const maxH = Math.min(220, Math.max(100, Math.floor(spaceAbove - 16)));
        dropdown.style.maxHeight = `${maxH}px`;
      } else {
        const maxH = Math.min(220, Math.max(100, Math.floor(spaceBelow - 16)));
        dropdown.style.maxHeight = `${maxH}px`;
      }

      const ddRect = dropdown.getBoundingClientRect?.();
      const ddWidth = ddRect && ddRect.width > 0 ? ddRect.width : dropdown.offsetWidth || 0;
      if (ddWidth > 0 && rect.left + ddWidth > viewportWidth - 8 && rect.right >= ddWidth + 8) {
        dropdown.classList.add('align-right');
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

    if (instance.searchInput) {
      instance.searchInput.value = '';
      dropdown.querySelectorAll('.rj-select-option').forEach((el) => {
        el.hidden = false;
      });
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
    if (!instance.isOpen && !instance.overlayActive) return;
    instance.isOpen = false;
    instance.wrapper.classList.remove('open');
    instance.trigger.setAttribute('aria-expanded', 'false');
    if (instance.dropdown) {
      instance.dropdown.classList.remove('dropup', 'align-right');
      instance.dropdown.style.maxHeight = '';
    }
    CustomSelect._setOverlayActive(instance, false);
  }

  static closeAll(exceptSelectEl = null) {
    CustomSelect.instances.forEach((inst, sel) => {
      if (exceptSelectEl && sel === exceptSelectEl) return;
      clearTimers(inst);
      if (!inst.isOpen && !inst.overlayActive) return;
      inst.isOpen = false;
      inst.wrapper.classList.remove('open');
      inst.trigger.setAttribute('aria-expanded', 'false');
      if (inst.dropdown) {
        inst.dropdown.classList.remove('dropup', 'align-right');
        inst.dropdown.style.maxHeight = '';
      }
      CustomSelect._setOverlayActive(inst, false);
    });
  }

  /**
   * Automatically enhances all .rj-select elements in the container.
   * @param {ParentNode | Document} [container=document]
   * @param {{ onOpenChange?: (open: boolean) => void }} [opts]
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
