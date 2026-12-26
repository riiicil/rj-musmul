/**
 * Zero-dependency Raycast-styled Number Stepper control adapted from RJ_Curator.
 */
import { ICONS } from './icons.js';

const stepperInstances = new WeakMap();

function dispatchDomEvent(el, type) {
  if (!el || typeof el.dispatchEvent !== 'function') return;
  const evt = typeof Event === 'function'
    ? new Event(type, { bubbles: true })
    : { type, bubbles: true, target: el, currentTarget: el };
  el.dispatchEvent(evt);
}

/**
 * Clamp a numeric value cleanly within [min, max] while rounding decimals to step precision.
 * @param {number | string} val
 * @param {number} [min=-Infinity]
 * @param {number} [max=Infinity]
 * @param {number} [step=1]
 */
export function clampStepValue(val, min = -Infinity, max = Infinity, step = 1) {
  const safeMin = Number.isFinite(Number(min)) ? Number(min) : -Infinity;
  const safeMax = Number.isFinite(Number(max)) ? Number(max) : Infinity;
  const safeStep = Number(step) > 0 ? Number(step) : 1;
  let n = Number(val);
  if (!Number.isFinite(n)) {
    n = Number.isFinite(safeMin) ? safeMin : 0;
  }
  n = Math.max(safeMin, Math.min(safeMax, n));
  if (Number.isInteger(safeStep)) {
    return Math.round(n);
  }
  const decimals = String(safeStep).split('.')[1]?.length || 2;
  return Number(n.toFixed(decimals));
}

/**
 * Enhance an `<input type="number" data-stepper="true">` into a Raycast stepper control.
 * @param {HTMLInputElement} inputEl
 */
export function enhanceNumberStepper(inputEl) {
  if (!inputEl || inputEl.tagName !== 'INPUT') return null;
  if (stepperInstances.has(inputEl)) {
    syncStepper(inputEl);
    return stepperInstances.get(inputEl);
  }
  if (inputEl.parentNode?.classList?.contains('rj-stepper')) {
    const existing = {
      inputEl,
      wrapper: inputEl.parentNode,
      decBtn: inputEl.parentNode.querySelector('[data-step="-1"]'),
      incBtn: inputEl.parentNode.querySelector('[data-step="1"]')
    };
    stepperInstances.set(inputEl, existing);
    syncStepper(inputEl);
    return existing;
  }

  const wrapper = document.createElement('div');
  wrapper.className = 'rj-stepper';
  if (inputEl.getAttribute?.('data-stepper-size') === 'compact') {
    wrapper.classList.add('is-compact');
  }
  if (inputEl.disabled) wrapper.classList.add('disabled');

  const decBtn = document.createElement('button');
  decBtn.type = 'button';
  decBtn.className = 'rj-stepper-btn';
  decBtn.setAttribute('data-step', '-1');
  decBtn.title = 'Decrease';
  decBtn.setAttribute('aria-label', 'Decrease value');
  decBtn.innerHTML = ICONS.minus;

  const incBtn = document.createElement('button');
  incBtn.type = 'button';
  incBtn.className = 'rj-stepper-btn';
  incBtn.setAttribute('data-step', '1');
  incBtn.title = 'Increase';
  incBtn.setAttribute('aria-label', 'Increase value');
  incBtn.innerHTML = ICONS.plus;

  inputEl.classList?.remove('field-input');
  inputEl.classList?.add('rj-stepper-input');

  const parent = inputEl.parentNode;
  if (parent) {
    parent.insertBefore(wrapper, inputEl);
  }
  wrapper.appendChild(decBtn);
  wrapper.appendChild(inputEl);
  wrapper.appendChild(incBtn);

  function readBounds() {
    const rawMin = inputEl.getAttribute?.('min');
    const rawMax = inputEl.getAttribute?.('max');
    const rawStep = inputEl.getAttribute?.('step');
    const isOptional = inputEl.getAttribute?.('data-stepper-optional') === 'true';
    return {
      min: rawMin != null && rawMin !== '' ? Number(rawMin) : -Infinity,
      max: rawMax != null && rawMax !== '' ? Number(rawMax) : Infinity,
      step: rawStep != null && rawStep !== '' && Number(rawStep) > 0 ? Number(rawStep) : 1,
      isOptional
    };
  }

  function applyDelta(dir) {
    if (inputEl.disabled) return;
    const { min, max, step } = readBounds();
    const rawStr = String(inputEl.value ?? '').trim();
    const hasVal = rawStr !== '' && Number.isFinite(Number(rawStr));
    const baseVal = hasVal ? Number(rawStr) : (Number.isFinite(min) ? min : 0);
    const next = clampStepValue(hasVal ? baseVal + dir * step : baseVal, min, max, step);
    inputEl.value = String(next);
    syncStepper(inputEl);
    dispatchDomEvent(inputEl, 'input');
    dispatchDomEvent(inputEl, 'change');
  }

  decBtn.addEventListener('click', (e) => {
    e?.stopPropagation?.();
    applyDelta(-1);
  });
  incBtn.addEventListener('click', (e) => {
    e?.stopPropagation?.();
    applyDelta(1);
  });

  inputEl.addEventListener('change', () => {
    const { min, max, step, isOptional } = readBounds();
    const rawStr = String(inputEl.value ?? '').trim();
    if (isOptional && rawStr === '') {
      syncStepper(inputEl);
      return;
    }
    const clamped = clampStepValue(rawStr, min, max, step);
    if (String(clamped) !== String(inputEl.value)) {
      inputEl.value = String(clamped);
    }
    syncStepper(inputEl);
  });

  const instance = { inputEl, wrapper, decBtn, incBtn };
  stepperInstances.set(inputEl, instance);
  syncStepper(inputEl);
  return instance;
}

/**
 * Synchronize stepper button disabled states with current input bounds.
 * @param {HTMLInputElement | null | undefined} inputEl
 */
export function syncStepper(inputEl) {
  if (!inputEl) return;
  const inst = stepperInstances.get(inputEl);
  if (!inst) return;
  const { wrapper, decBtn, incBtn } = inst;
  const isDisabled = Boolean(inputEl.disabled);
  wrapper.classList.toggle('disabled', isDisabled);
  const rawMin = inputEl.getAttribute?.('min');
  const rawMax = inputEl.getAttribute?.('max');
  const rawStr = String(inputEl.value ?? '').trim();
  const hasVal = rawStr !== '' && Number.isFinite(Number(rawStr));
  const cur = Number(rawStr);
  if (decBtn) {
    decBtn.disabled = isDisabled || (hasVal && rawMin != null && rawMin !== '' && cur <= Number(rawMin));
  }
  if (incBtn) {
    incBtn.disabled = isDisabled || (hasVal && rawMax != null && rawMax !== '' && cur >= Number(rawMax));
  }
}

/**
 * Create a Raycast-styled `.rj-switch` toggle wrapping a native checkbox input.
 * Uses `<span class="rj-switch">` so it matches `components.css` and nests cleanly
 * inside `<label class="rc-settings-row">` without invalid nested `<label>` tags.
 *
 * Markup:
 * `<span class="rj-switch"><input type="checkbox" id="{id}" /><span class="rj-switch-track" aria-hidden="true"></span></span>`
 *
 * @param {string} [id='']
 * @param {boolean} [checked=false]
 * @param {{ ariaLabel?: string, disabled?: boolean, className?: string, onChange?: (checked: boolean, event: Event) => void }} [opts={}]
 * @returns {{ wrap: HTMLSpanElement, input: HTMLInputElement, track: HTMLSpanElement }}
 */
export function makeSwitchControl(id = '', checked = false, opts = {}) {
  const { ariaLabel, disabled = false, className, onChange } = opts || {};
  const wrap = document.createElement('span');
  wrap.className = className ? `rj-switch ${className}` : 'rj-switch';
  if (disabled) {
    wrap.classList.add('disabled');
  }

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('type', 'checkbox');
  if (id) {
    input.id = String(id);
  }
  input.checked = Boolean(checked);
  input.disabled = Boolean(disabled);
  if (ariaLabel) {
    input.setAttribute('aria-label', String(ariaLabel));
  }
  if (typeof onChange === 'function') {
    input.addEventListener('change', (event) => {
      onChange(Boolean(input.checked), event);
    });
  }

  const track = document.createElement('span');
  track.className = 'rj-switch-track';
  track.setAttribute('aria-hidden', 'true');
  track.addEventListener('click', (event) => {
    if (input.disabled) {
      return;
    }
    if (typeof wrap.closest === 'function' && wrap.closest('label')) {
      return;
    }
    event?.preventDefault?.();
    input.click();
  });

  wrap.appendChild(input);
  wrap.appendChild(track);
  return { wrap, input, track };
}

/**
 * Initialize all unenhanced `[data-stepper="true"]` inputs inside container.
 * @param {ParentNode | Document} [container=document]
 */
export function initSteppers(container = typeof document !== 'undefined' ? document : null) {
  if (!container || typeof container.querySelectorAll !== 'function') return;
  for (const inp of Array.from(container.querySelectorAll('input[data-stepper="true"]'))) {
    enhanceNumberStepper(inp);
  }
}
