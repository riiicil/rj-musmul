/**
 * Docked pagination bar adapted from RJ_Auto_Metadata / RJ_Auto_Clipper.
 * Uses CustomSelect in viewport-fixed overlay dropup mode with an explicit
 * onOpenChange guard so native WebContentsView layers detach cleanly.
 */
import { CustomSelect } from './custom_select.js';
import { ICONS } from './icons.js';

export const DEFAULT_PAGE_SIZE = 50;
export const DEFAULT_PAGE_SIZE_OPTIONS = [25, 50, 100];

/**
 * Slice an array deterministically for a 1-based page index and page size.
 * Clamps page bounds to [1, totalPages] so filter changes never land out of range.
 */
export function paginateItems(items, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const list = Array.isArray(items) ? items : [];
  const rawSize = Number(pageSize);
  const safeSize = Number.isFinite(rawSize) && rawSize >= 1 ? Math.floor(rawSize) : DEFAULT_PAGE_SIZE;
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const rawPage = Number(page);
  const safePage = Number.isFinite(rawPage)
    ? Math.min(Math.max(1, Math.floor(rawPage)), totalPages)
    : 1;
  const startIndex = totalItems === 0 ? 0 : (safePage - 1) * safeSize;
  const endIndex = Math.min(startIndex + safeSize, totalItems);
  return {
    items: list.slice(startIndex, endIndex),
    page: safePage,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex
  };
}

/**
 * Tear down any active CustomSelect and click listeners on a pagination host element.
 */
export function destroyPaginationBar(hostEl) {
  if (!hostEl) {
    return;
  }
  if (typeof hostEl._rjmmPaginationCleanup === 'function') {
    hostEl._rjmmPaginationCleanup();
    hostEl._rjmmPaginationCleanup = null;
  }
}

/**
 * Render a docked pagination footer into `hostEl`. Auto-hides when `totalItems === 0`.
 */
export function mountPaginationBar(
  hostEl,
  {
    page = 1,
    totalPages = 1,
    totalItems = 0,
    pageSize = DEFAULT_PAGE_SIZE,
    pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
    compact = false,
    hideSinglePage = false,
    onPageChange,
    onPageSizeChange,
    onOpenChange
  } = {}
) {
  if (!hostEl) {
    return () => {};
  }
  destroyPaginationBar(hostEl);

  const count = Math.max(0, Number(totalItems) || 0);
  const safeSize = Math.max(1, Number(pageSize) || DEFAULT_PAGE_SIZE);
  const safeTotalPages = Math.max(1, Number(totalPages) || Math.ceil(count / safeSize) || 1);
  if (count === 0 || (hideSinglePage && safeTotalPages <= 1)) {
    hostEl.hidden = true;
    hostEl.setAttribute?.('hidden', '');
    hostEl.innerHTML = '';
    return () => {};
  }

  const safePage = Math.min(Math.max(1, Number(page) || 1), safeTotalPages);
  const startHuman = (safePage - 1) * safeSize + 1;
  const endHuman = Math.min(safePage * safeSize, count);

  hostEl.hidden = false;
  hostEl.removeAttribute?.('hidden');
  if (compact) {
    hostEl.innerHTML = `
      <div class="rc-ac-pagination rc-ac-pagination--compact" role="navigation" aria-label="Pagination">
        <span class="rc-ac-page-info tabular-nums">${startHuman}-${endHuman} of ${count}</span>
        <div class="rc-ac-page-controls">
          <button type="button" class="btn btn--sm btn--icon rc-ac-page-btn" data-page-action="prev" title="Previous page" aria-label="Previous page"${safePage <= 1 ? ' disabled' : ''}>
            ${ICONS.chevronLeft}
          </button>
          <span class="rc-ac-page-indicator tabular-nums">${safePage}/${safeTotalPages}</span>
          <button type="button" class="btn btn--sm btn--icon rc-ac-page-btn" data-page-action="next" title="Next page" aria-label="Next page"${safePage >= safeTotalPages ? ' disabled' : ''}>
            ${ICONS.chevronRight}
          </button>
        </div>
      </div>
    `;
  } else {
    hostEl.innerHTML = `
      <div class="rc-ac-pagination" role="navigation" aria-label="Pagination">
        <div class="rc-ac-page-meta">
          <div class="rc-ac-page-size">
            <span class="rc-ac-page-size-label">Per page</span>
            <div class="rc-ac-page-size-select" data-role="page-size-host"></div>
          </div>
          <div class="rc-ac-page-info tabular-nums">Showing <strong>${startHuman}-${endHuman}</strong> of <strong>${count}</strong></div>
        </div>
        <div class="rc-ac-page-controls">
          <button type="button" class="btn btn--sm btn--icon rc-ac-page-btn" data-page-action="first" title="First page" aria-label="First page"${safePage <= 1 ? ' disabled' : ''}>
            ${ICONS.chevronsLeft}
          </button>
          <button type="button" class="btn btn--sm btn--icon rc-ac-page-btn" data-page-action="prev" title="Previous page" aria-label="Previous page"${safePage <= 1 ? ' disabled' : ''}>
            ${ICONS.chevronLeft}
          </button>
          <span class="rc-ac-page-indicator tabular-nums">Page <strong>${safePage}</strong> of ${safeTotalPages}</span>
          <button type="button" class="btn btn--sm btn--icon rc-ac-page-btn" data-page-action="next" title="Next page" aria-label="Next page"${safePage >= safeTotalPages ? ' disabled' : ''}>
            ${ICONS.chevronRight}
          </button>
          <button type="button" class="btn btn--sm btn--icon rc-ac-page-btn" data-page-action="last" title="Last page" aria-label="Last page"${safePage >= safeTotalPages ? ' disabled' : ''}>
            ${ICONS.chevronsRight}
          </button>
        </div>
      </div>
    `;
  }

  const sizeHost = hostEl.querySelector('[data-role="page-size-host"]');
  const normalizedOptions = Array.from(
    new Set(
      (Array.isArray(pageSizeOptions) && pageSizeOptions.length > 0
        ? pageSizeOptions
        : DEFAULT_PAGE_SIZE_OPTIONS
      )
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n > 0)
    )
  ).sort((a, b) => a - b);
  if (!normalizedOptions.includes(safeSize)) {
    normalizedOptions.push(safeSize);
    normalizedOptions.sort((a, b) => a - b);
  }

  let sizeSelectEl = null;
  if (sizeHost) {
    sizeSelectEl = document.createElement('select');
    sizeSelectEl.className = 'field-select rj-select rc-ac-page-size-native';
    sizeSelectEl.setAttribute('aria-label', 'Items per page');
    for (const val of normalizedOptions) {
      const opt = document.createElement('option');
      opt.value = String(val);
      opt.textContent = String(val);
      if (val === safeSize) {
        opt.selected = true;
        opt.setAttribute('selected', '');
      }
      sizeSelectEl.appendChild(opt);
    }
    sizeSelectEl.value = String(safeSize);
    sizeSelectEl.addEventListener('change', () => {
      const parsed = Number(sizeSelectEl.value);
      if (Number.isFinite(parsed) && parsed > 0) {
        onPageSizeChange?.(parsed);
      }
    });
    sizeHost.appendChild(sizeSelectEl);
    CustomSelect.enhance(sizeSelectEl, {
      overlay: true,
      dropup: true,
      align: 'left',
      onOpenChange: typeof onOpenChange === 'function' ? onOpenChange : undefined
    });
  }

  const handleBtnClick = (e) => {
    const btn = e.target?.closest?.('[data-page-action]');
    if (!btn || btn.disabled) {
      return;
    }
    const action = btn.dataset.pageAction;
    let targetPage = safePage;
    if (action === 'first') targetPage = 1;
    else if (action === 'prev') targetPage = Math.max(1, safePage - 1);
    else if (action === 'next') targetPage = Math.min(safeTotalPages, safePage + 1);
    else if (action === 'last') targetPage = safeTotalPages;
    if (targetPage !== safePage) {
      onPageChange?.(targetPage);
    }
  };

  hostEl.addEventListener('click', handleBtnClick);

  const cleanup = () => {
    hostEl.removeEventListener('click', handleBtnClick);
    if (sizeSelectEl) {
      CustomSelect.destroy(sizeSelectEl);
      sizeSelectEl = null;
    }
  };
  hostEl._rjmmPaginationCleanup = cleanup;
  return cleanup;
}
