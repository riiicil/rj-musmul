/**
 * Shared auto-save coordinator for debounced single-flight persistence and window-close flushing.
 */

const activeFlushers = new Set();

/**
 * Registers an active route's pending-save flusher so app close/unload can wait for it.
 * @param {(options?: { keepalive?: boolean, captureNow?: boolean }) => Promise<void> | void} flusherFn
 * @returns {() => void} Unregister callback
 */
export function registerSettingsFlusher(flusherFn) {
  if (typeof flusherFn !== 'function') return () => {};
  activeFlushers.add(flusherFn);
  return () => {
    activeFlushers.delete(flusherFn);
  };
}

/**
 * Flushes all registered pending savers cleanly before unload or close.
 * @param {{ keepalive?: boolean, captureNow?: boolean }} [options]
 */
export async function flushPendingSettingsSaves(options = {}) {
  const flushers = Array.from(activeFlushers);
  if (flushers.length === 0) return;
  await Promise.allSettled(
    flushers.map((fn) => Promise.resolve().then(() => fn(options)))
  );
}

/**
 * Creates a debounced, single-flight auto-saver that coalesces rapid edits cleanly.
 * @param {{
 *   delayMs?: number,
 *   getPayload: () => Record<string, any> | null | undefined,
 *   saveFn: (payload: Record<string, any>, options?: { keepalive?: boolean }) => Promise<any>,
 *   onStateChange?: (status: 'pending' | 'saving' | 'saved' | 'error', error?: any) => void
 * }} config
 */
export function createDebouncedSaver({
  delayMs = 400,
  getPayload,
  saveFn,
  onStateChange,
  onSaveSuccess,
  onSaveError
} = {}) {
  let timerId = null;
  let dirty = false;
  let inFlight = null;
  let capturedPayload;
  let hasCapturedPayload = false;
  let pendingKeepalive = false;
  let cancelled = false;

  function clearTimer() {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  }

  async function runSaveLoop() {
    while ((dirty || hasCapturedPayload) && !cancelled) {
      clearTimer();
      let payload;
      if (hasCapturedPayload) {
        payload = capturedPayload;
        hasCapturedPayload = false;
        capturedPayload = undefined;
      } else {
        dirty = false;
        payload = typeof getPayload === 'function' ? getPayload() : null;
      }

      const useKeepalive = pendingKeepalive;
      pendingKeepalive = false;

      if (!payload || typeof payload !== 'object') {
        continue;
      }

      onStateChange?.('saving');
      try {
        const result = await saveFn(payload, { keepalive: useKeepalive });
        onSaveSuccess?.(payload, result);
        if (!dirty && !hasCapturedPayload && !cancelled) {
          onStateChange?.('saved');
        }
      } catch (err) {
        onSaveError?.(err, payload);
        if (!dirty && !hasCapturedPayload && !cancelled) {
          onStateChange?.('error', err);
        }
      }
    }
  }

  function flush({ keepalive = false, captureNow = false } = {}) {
    clearTimer();
    if (cancelled) return Promise.resolve();
    if (keepalive) {
      pendingKeepalive = true;
    }

    if (captureNow && dirty) {
      capturedPayload = typeof getPayload === 'function' ? getPayload() : null;
      hasCapturedPayload = true;
      dirty = false;
    }

    if (!dirty && !hasCapturedPayload) {
      return inFlight || Promise.resolve();
    }

    if (!inFlight) {
      inFlight = (async () => {
        try {
          await runSaveLoop();
        } finally {
          inFlight = null;
        }
      })();
    }

    return inFlight;
  }

  function schedule(delayOverride = delayMs) {
    if (cancelled) return;
    dirty = true;
    hasCapturedPayload = false;
    capturedPayload = undefined;
    clearTimer();
    onStateChange?.('pending');

    const waitMs = Math.max(0, Number(delayOverride ?? delayMs) || 0);
    if (waitMs === 0) {
      void flush();
      return;
    }

    timerId = setTimeout(() => {
      timerId = null;
      void flush();
    }, waitMs);
  }

  function cancel() {
    cancelled = true;
    clearTimer();
    dirty = false;
    hasCapturedPayload = false;
    capturedPayload = undefined;
    pendingKeepalive = false;
  }

  return {
    schedule,
    flush,
    cancel,
    isDirty: () => Boolean(dirty || hasCapturedPayload || timerId !== null),
    isInFlight: () => Boolean(inFlight)
  };
}
