import { makeSwitchControl } from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import {
  isActiveGlobalProfile,
  phaseBadgeClass,
  phaseBadgeLabel,
  phaseDotClass
} from '../components/route_status.js';
import { showToast } from '../components/toast.js';
import { setModalOverlayDelta, rerenderCurrentRoute } from '../router.js';
import {
  activateAccount,
  autoApproveApi,
  createAccount,
  deleteAccount,
  fetchDeckSnapshot,
  fetchSettings,
  formatIpcError,
  navigateAccount,
  networkApi,
  organizeApi,
  setStageInsets,
  sleepAccount,
  updateAccount,
  updateSettings,
  zoomAccount
} from '../services/ipc_bridge.js';
import {
  bumpSliceSeq,
  commitSliceIfCurrent,
  getState,
  nextSliceSeq,
  setState,
  subscribe
} from '../state.js';

function overlayHook(open) {
  void setModalOverlayDelta(open ? 1 : -1);
}

function escapeText(value) {
  return String(value ?? '');
}

function accountRouteMeta(account) {
  if (account.routeMode === 'direct') {
    return { text: 'Direct (no proxy)', isDirect: true };
  }
  if (account.routeMode === 'account_proxy') {
    return {
      text: account.routeProfileLabel ? `Proxy: ${account.routeProfileLabel}` : 'Account Proxy',
      isDirect: false
    };
  }
  return { text: 'Global VPN', isDirect: false };
}

function accountStatusMeta(account) {
  if (account.sleeping) {
    return { label: 'Sleeping', badgeCls: 'badge deck-account-badge', dotCls: 'status-dot status-dot--idle' };
  }
  if (!account.routeOpen) {
    return { label: 'Blocked', badgeCls: 'badge badge--err deck-account-badge', dotCls: 'status-dot status-dot--err' };
  }
  if (account.radarStatus === 'working') {
    return { label: 'Busy', badgeCls: 'badge badge--warn deck-account-badge', dotCls: 'status-dot status-dot--warn' };
  }
  if (account.radarStatus === 'waiting-approval') {
    return { label: 'Approval', badgeCls: 'badge badge--err deck-account-badge', dotCls: 'status-dot status-dot--err' };
  }
  if (account.radarStatus === 'stuck') {
    return { label: 'Stuck', badgeCls: 'badge badge--err deck-account-badge', dotCls: 'status-dot status-dot--err' };
  }
  if (account.radarStatus === 'done') {
    return { label: 'Done', badgeCls: 'badge badge--ok deck-account-badge', dotCls: 'status-dot status-dot--ok' };
  }
  if (account.radarStatus === 'idle') {
    return { label: 'Idle', badgeCls: 'badge badge--ok deck-account-badge', dotCls: 'status-dot status-dot--ok' };
  }
  return { label: 'Ready', badgeCls: 'badge badge--ok deck-account-badge', dotCls: 'status-dot status-dot--ok' };
}

let activeRowMenu = null;
let rowMenuOverlayActive = false;
let lastDeckToolbarInset = 42;
let lastScrolledActiveAccountId = null;

const AUTO_APPROVE_MODES = ['trusted', 'smart', 'all'];
const AUTO_APPROVE_MODE_OPTIONS = [
  { value: 'trusted', label: 'Trusted Only' },
  { value: 'smart', label: 'Smart (Read-Only)' },
  { value: 'all', label: 'All Non-Destructive' }
];
const AUTO_APPROVE_MODE_NOTE = 'Checkout, payment, and destructive actions are always blocked.';

function normalizeAutoApproveMode(value) {
  return AUTO_APPROVE_MODES.includes(value) ? value : 'trusted';
}

function resolveAutoApproveMode(cfg, account) {
  if (cfg?.mode && AUTO_APPROVE_MODES.includes(cfg.mode)) {
    return cfg.mode;
  }
  if (account?.autoApproveMode && AUTO_APPROVE_MODES.includes(account.autoApproveMode)) {
    return account.autoApproveMode;
  }
  if (cfg?.smart) {
    return 'smart';
  }
  return 'trusted';
}

function buildAutoApproveModeOptionsHtml(selectedMode) {
  const mode = normalizeAutoApproveMode(selectedMode);
  return AUTO_APPROVE_MODE_OPTIONS.map(
    (opt) =>
      `<option value="${opt.value}"${opt.value === mode ? ' selected' : ''}>${opt.label}</option>`
  ).join('');
}

function scrollActiveAccountIntoView(accountId) {
  if (!accountId || typeof document === 'undefined') {
    return;
  }
  const listEl = document.getElementById('deckListRegion');
  if (!listEl || typeof listEl.querySelectorAll !== 'function') {
    return;
  }
  const rowEl = Array.from(listEl.querySelectorAll('[data-account-id]')).find(
    (el) => el.getAttribute?.('data-account-id') === accountId
  );
  if (rowEl && typeof rowEl.scrollIntoView === 'function') {
    rowEl.scrollIntoView({ block: 'nearest' });
  }
}

function resolveActiveAccountLease(snap, activeAccount) {
  if (!activeAccount?.id) {
    return null;
  }
  const direct =
    snap?.activeLease && snap.activeLease.accountId === activeAccount.id
      ? snap.activeLease
      : null;
  const fromMap =
    snap?.accountLeases && typeof snap.accountLeases === 'object'
      ? snap.accountLeases[activeAccount.id] || null
      : null;
  const fromAccount =
    activeAccount.lease && typeof activeAccount.lease === 'object'
      ? activeAccount.lease
      : null;
  return direct || fromMap || fromAccount || null;
}

function formatDeckLeaseBanner(lease) {
  if (!lease) {
    return null;
  }
  const kind = lease.exclusiveKind;
  const activeJobs = Math.max(0, Number(lease.activeJobs || 0));
  const detail = lease.exclusiveLabel ? ` (${lease.exclusiveLabel})` : '';
  if (kind === 'swap') {
    return {
      tone: 'warn',
      text: `Account swap in progress${detail}: background write lease active.`
    };
  }
  if (kind === 'employee') {
    return {
      tone: 'warn',
      text: `AI Employee profile sync in progress${detail}: background write lease active.`
    };
  }
  if (activeJobs > 0) {
    return {
      tone: 'info',
      text: `${activeJobs} background job${activeJobs === 1 ? '' : 's'} running on this account.`
    };
  }
  return null;
}

function setRowMenuOverlay(active) {
  const next = Boolean(active);
  if (rowMenuOverlayActive === next) {
    return;
  }
  rowMenuOverlayActive = next;
  overlayHook(next);
}

function closeRowMenu({ restoreFocus = false, keepOverlay = false } = {}) {
  const menu = activeRowMenu;
  if (!menu) {
    if (!keepOverlay) {
      setRowMenuOverlay(false);
    }
    return;
  }
  activeRowMenu = null;
  menu.cleanup();
  menu.popoverEl.remove();
  if (menu.rowEl) {
    menu.rowEl.classList.remove('is-menu-open');
  }
  if (menu.triggerEl) {
    menu.triggerEl.setAttribute('aria-expanded', 'false');
    menu.triggerEl.removeAttribute('aria-controls');
    if (menu.savedTriggerTitle) {
      menu.triggerEl.setAttribute('title', menu.savedTriggerTitle);
    }
  }
  if (!keepOverlay) {
    setRowMenuOverlay(false);
  }
  if (restoreFocus && menu.triggerEl && menu.triggerEl.isConnected !== false) {
    menu.triggerEl.focus?.();
  }
}

function positionRowPopover(popover, trigger) {
  const rect = trigger.getBoundingClientRect?.() || {
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0
  };
  const winW = (typeof window !== 'undefined' && window.innerWidth) || 1280;
  const winH = (typeof window !== 'undefined' && window.innerHeight) || 800;
  const margin = 8;
  const gap = 6;
  const estW = 196;
  const estH = 152;

  const popRect = popover.getBoundingClientRect?.();
  const actualW = popRect && popRect.width > 0 ? popRect.width : estW;
  const actualH = popRect && popRect.height > 0 ? popRect.height : estH;

  let left = Math.round(rect.right - actualW);
  if (left < margin) {
    left = Math.round(rect.left);
  }
  if (left + actualW > winW - margin) {
    left = Math.max(margin, Math.round(winW - actualW - margin));
  }

  const spaceBelow = winH - 46 - rect.bottom;
  const spaceAbove = rect.top - 36;
  let openAbove = false;
  let top = Math.round(rect.bottom + gap);
  if (spaceBelow < actualH + gap && spaceAbove > spaceBelow) {
    openAbove = true;
    top = Math.max(margin, Math.round(rect.top - actualH - gap));
  } else if (top + actualH > winH - margin) {
    top = Math.max(margin, Math.round(winH - actualH - margin));
  }

  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
  popover.setAttribute('data-placement', openAbove ? 'top' : 'bottom');
}

function openRowMenu(triggerEl, rowEl, { focusMode = 'menu' } = {}) {
  const ctx = rowEl._accountCtx;
  if (!ctx?.account) {
    return;
  }
  if (activeRowMenu && activeRowMenu.triggerEl === triggerEl) {
    closeRowMenu({ restoreFocus: true });
    return;
  }

  // Acquire overlay guard before closing any previous row menu so overlayCount never dips to 0.
  setRowMenuOverlay(true);
  if (activeRowMenu) {
    closeRowMenu({ restoreFocus: false, keepOverlay: true });
  }

  const account = ctx.account;
  const routeMeta = accountRouteMeta(account);
  const hasUsage = account.weeklyUsedPct !== null && account.weeklyUsedPct !== undefined;

  const popover = document.createElement('div');
  popover.className = 'deck-row-popover';
  popover.id = 'deckRowPopover';
  popover.setAttribute('role', 'menu');
  popover.setAttribute('tabindex', '-1');
  popover.setAttribute('aria-label', `Actions for ${account.name}`);
  popover.setAttribute('data-account-id', account.id);

  const metaEl = document.createElement('div');
  metaEl.className = 'deck-row-popover-meta';
  metaEl.setAttribute('role', 'presentation');
  const routeSpan = document.createElement('span');
  routeSpan.className = routeMeta.isDirect
    ? 'deck-row-popover-meta-route is-direct'
    : 'deck-row-popover-meta-route';
  routeSpan.textContent = routeMeta.text;
  metaEl.appendChild(routeSpan);
  if (hasUsage) {
    const usageSpan = document.createElement('span');
    usageSpan.className = 'deck-row-popover-meta-usage tabular-nums mono';
    usageSpan.textContent = `${account.weeklyUsedPct}%`;
    metaEl.appendChild(usageSpan);
  }
  popover.appendChild(metaEl);

  const sepTop = document.createElement('div');
  sepTop.className = 'deck-row-popover-sep';
  sepTop.setAttribute('role', 'separator');
  popover.appendChild(sepTop);

  const makeMenuItem = (action, iconHtml, label, onSelect) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'deck-row-popover-item';
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute('data-menu-action', action);
    btn.innerHTML = `<span class="deck-row-popover-icon" aria-hidden="true">${iconHtml}</span><span class="deck-row-popover-label"></span>`;
    btn.querySelector('.deck-row-popover-label').textContent = label;
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      void onSelect();
    });
    return btn;
  };

  const pinItem = makeMenuItem(
    'pin',
    ICONS.pin,
    account.pinned ? 'Unpin' : 'Pin',
    async () => {
      const cur = rowEl._accountCtx?.account || account;
      closeRowMenu({ restoreFocus: true });
      try {
        const next = await updateAccount(cur.id, { pinned: !cur.pinned });
        await refreshDeck(next);
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    }
  );

  const sleepItem = makeMenuItem(
    'sleep',
    account.sleeping ? ICONS.play : ICONS.moon,
    account.sleeping ? 'Wake' : 'Sleep',
    async () => {
      const cur = rowEl._accountCtx?.account || account;
      closeRowMenu({ restoreFocus: true });
      try {
        const next = cur.sleeping
          ? await activateAccount(cur.id, { wake: true })
          : await sleepAccount(cur.id);
        await refreshDeck(next);
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    }
  );

  const sepBottom = document.createElement('div');
  sepBottom.className = 'deck-row-popover-sep';
  sepBottom.setAttribute('role', 'separator');

  const optionsItem = makeMenuItem(
    'options',
    ICONS.sliders,
    'Account Options',
    () => {
      const latestCtx = rowEl._accountCtx || ctx;
      // Open modal before closing popover so overlayCount transitions 1 -> 2 -> 1 cleanly.
      openAccountOptionsModal(latestCtx.account, latestCtx.folders, latestCtx.profiles);
      closeRowMenu({ restoreFocus: false });
    }
  );

  popover.appendChild(pinItem);
  popover.appendChild(sleepItem);
  popover.appendChild(sepBottom);
  popover.appendChild(optionsItem);

  const items = [pinItem, sleepItem, optionsItem];

  popover.style.visibility = 'hidden';
  document.body.appendChild(popover);
  positionRowPopover(popover, triggerEl);
  popover.style.visibility = '';

  const savedTriggerTitle =
    triggerEl.getAttribute('title') ||
    triggerEl.getAttribute('data-rj-saved-title') ||
    'Account actions';
  triggerEl.removeAttribute('title');
  triggerEl.removeAttribute('data-rj-saved-title');

  rowEl.classList.add('is-menu-open');
  triggerEl.setAttribute('aria-expanded', 'true');
  triggerEl.setAttribute('aria-controls', popover.id);

  const onOutsidePointer = (event) => {
    const target = event?.target;
    if (popover.contains?.(target) || triggerEl.contains?.(target)) {
      return;
    }
    if (target?.closest?.('.deck-row-menu-btn')) {
      return;
    }
    closeRowMenu({ restoreFocus: false });
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      closeRowMenu({ restoreFocus: true });
      return;
    }
    if (event.key === 'Tab') {
      closeRowMenu({ restoreFocus: false });
      return;
    }
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      event.preventDefault?.();
      event.stopPropagation?.();
      const curIdx = items.indexOf(document.activeElement);
      let nextIdx = 0;
      if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = items.length - 1;
      } else if (event.key === 'ArrowDown') {
        nextIdx = curIdx >= 0 ? (curIdx + 1) % items.length : 0;
      } else {
        nextIdx = curIdx >= 0 ? (curIdx - 1 + items.length) % items.length : items.length - 1;
      }
      items[nextIdx]?.focus?.();
    }
  };

  const onViewportChange = () => {
    closeRowMenu({ restoreFocus: false });
  };

  const listEl = typeof document.getElementById === 'function'
    ? document.getElementById('deckListRegion')
    : null;

  document.addEventListener('mousedown', onOutsidePointer, true);
  document.addEventListener('click', onOutsidePointer);
  document.addEventListener('keydown', onKeyDown, true);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onViewportChange);
  }
  listEl?.addEventListener('scroll', onViewportChange, { passive: true });

  activeRowMenu = {
    accountId: account.id,
    rowEl,
    triggerEl,
    savedTriggerTitle,
    popoverEl: popover,
    cleanup: () => {
      document.removeEventListener('mousedown', onOutsidePointer, true);
      document.removeEventListener('click', onOutsidePointer);
      document.removeEventListener('keydown', onKeyDown, true);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', onViewportChange);
      }
      listEl?.removeEventListener('scroll', onViewportChange);
    }
  };

  if (focusMode === 'first') {
    items[0]?.focus?.();
  } else if (focusMode === 'last') {
    items[items.length - 1]?.focus?.();
  } else {
    popover.focus?.();
  }
}

function globalPhaseMeta(routeGlobal) {
  const phase = routeGlobal?.phase || 'off';
  if (phase === 'connected') {
    const exitText = routeGlobal?.exitIp ? `Exit ${routeGlobal.exitIp}` : 'Verified route';
    return {
      dot: phaseDotClass('connected'),
      title: routeGlobal?.countryHint
        ? `VPN: ${routeGlobal.countryHint} (${routeGlobal.label})`
        : `VPN: ${routeGlobal?.label || 'Connected'}`,
      meta: exitText,
      fullMeta: exitText
    };
  }
  if (phase === 'connecting') {
    return {
      dot: phaseDotClass('connecting'),
      title: `Connecting: ${routeGlobal?.label || 'Route'}`,
      meta: 'Verifying exit IP…',
      fullMeta: 'Verifying exit IP…'
    };
  }
  const full = routeGlobal?.error || 'Fail-closed until a VPN/proxy is verified';
  const concise = routeGlobal?.error || 'Fail-closed until VPN/proxy verified';
  return {
    dot: phaseDotClass('off'),
    title: 'Route: Blocked',
    meta: concise,
    fullMeta: full
  };
}

async function refreshDeck(snapshot, opts = {}) {
  let next;
  if (snapshot) {
    if (!opts.committed) {
      const seq = bumpSliceSeq('deckSnapshot');
      commitSliceIfCurrent('deckSnapshot', seq, snapshot);
    }
    next = snapshot;
  } else {
    const seq = nextSliceSeq('deckSnapshot');
    next = await fetchDeckSnapshot();
    if (!commitSliceIfCurrent('deckSnapshot', seq, next)) {
      return;
    }
  }
  const st = getState();
  if (st.overlayCount > 0 || st.route !== 'deck') {
    return;
  }
  if (!patchDeckLive(next, st)) {
    rerenderCurrentRoute();
  }
}

function syncSelectOptions(selectEl, items, formatLabel) {
  if (!selectEl) {
    return;
  }
  const prevValue = selectEl.value;
  const sig = items.map((item) => `${item.id}:${formatLabel(item)}`).join('|');
  if (selectEl._lastOptionsSig === sig) {
    return;
  }
  selectEl._lastOptionsSig = sig;
  selectEl.innerHTML = '';
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = item.id;
    opt.textContent = formatLabel(item);
    selectEl.appendChild(opt);
  }
  if (items.some((item) => item.id === prevValue)) {
    selectEl.value = prevValue;
  }
  CustomSelect.refresh(selectEl);
}

export function openNetworkDrawerModal(snapshotInput) {
  let busyAction = null;
  const initSnapForDrawer =
    getState().deckSnapshot || snapshotInput || { profiles: [], routeGlobal: null };
  const quickExpandedDefault = (initSnapForDrawer.profiles || []).length === 0;

  openFormModal({
    title: 'Network Drawer',
    variant: 'drawer',
    submitLabel: 'Save WireGuard Profile',
    hideFooter: !quickExpandedDefault,
    onOpenChange: overlayHook,
    renderContent: (body, close, ctx) => {
      const statusRegion = document.createElement('div');
      statusRegion.id = 'drawerStatusRegion';
      const drawerErrorEl = document.createElement('div');
      drawerErrorEl.className = 'field-error';
      drawerErrorEl.id = 'drawerInlineError';
      drawerErrorEl.setAttribute('role', 'alert');
      drawerErrorEl.hidden = true;
      const profilesRegion = document.createElement('div');
      profilesRegion.id = 'drawerProfilesRegion';

      const setDrawerError = (err) => {
        if (!err) {
          drawerErrorEl.hidden = true;
          drawerErrorEl.textContent = '';
          return;
        }
        drawerErrorEl.textContent = formatIpcError(err);
        drawerErrorEl.hidden = false;
      };

      const initialSnap =
        getState().deckSnapshot || snapshotInput || { profiles: [], routeGlobal: null };

      const renderLiveSections = (snapInput) => {
        if (ctx.isClosed()) {
          return;
        }
        const snap = snapInput || { profiles: [], routeGlobal: null };
        const profiles = snap.profiles || [];
        const routeGlobal = snap.routeGlobal || { phase: 'off', label: 'Blocked', error: null };
        const phase = routeGlobal.phase || 'off';
        const isRouteActive = phase === 'connected' || phase === 'connecting';
        const matchedInList =
          isRouteActive && profiles.some((p) => isActiveGlobalProfile(p, routeGlobal));

        const statusSig = JSON.stringify({
          phase,
          matchedInList,
          label: routeGlobal.label || '',
          countryHint: routeGlobal.countryHint || '',
          exitIp: routeGlobal.exitIp || '',
          error: routeGlobal.error || '',
          busyAction
        });
        if (statusRegion._lastKey !== statusSig) {
          statusRegion._lastKey = statusSig;
          statusRegion.innerHTML = '';
          const statusCard = document.createElement('div');
          statusCard.className = 'inbox-item';
          const meta = globalPhaseMeta(routeGlobal);

          const topRow = document.createElement('div');
          topRow.className = 'deck-route-top';

          const titleWrap = document.createElement('div');
          titleWrap.className = 'deck-route-title';
          const dotEl = document.createElement('span');
          dotEl.className = meta.dot;
          dotEl.setAttribute('aria-hidden', 'true');
          const titleText = document.createElement('span');
          titleText.className = 'deck-route-title-text';
          titleText.id = 'drawerGlobalTitle';
          titleText.textContent = meta.title;
          titleText.title = meta.title;
          titleWrap.appendChild(dotEl);
          titleWrap.appendChild(titleText);

          topRow.appendChild(titleWrap);

          if (!matchedInList && isRouteActive) {
            const topActions = document.createElement('div');
            topActions.className = 'deck-route-top-actions';
            const badge = document.createElement('span');
            badge.className = phaseBadgeClass(phase);
            badge.textContent = phaseBadgeLabel(phase);
            topActions.appendChild(badge);

            const discBtn = document.createElement('button');
            discBtn.type = 'button';
            discBtn.className = 'btn btn--danger-quiet btn--sm';
            discBtn.id = 'drawerDisconnectBtn';
            discBtn.disabled = busyAction !== null;
            discBtn.textContent =
              busyAction === 'disconnect'
                ? 'Disconnecting…'
                : phase === 'connecting'
                  ? 'Cancel'
                  : 'Disconnect';
            discBtn.addEventListener('click', async () => {
              if (busyAction !== null || ctx.isClosed()) {
                return;
              }
              setDrawerError(null);
              busyAction = 'disconnect';
              renderLiveSections(getState().deckSnapshot || snap);
              try {
                await networkApi.disconnectGlobal();
                if (ctx.isClosed()) {
                  return;
                }
                showToast('Global route disconnected and blocked.', 'warn');
                close();
                await refreshDeck();
              } catch (err) {
                if (!ctx.isClosed()) {
                  setDrawerError(err);
                }
              } finally {
                busyAction = null;
                if (!ctx.isClosed()) {
                  renderLiveSections(getState().deckSnapshot || snap);
                }
              }
            });
            topActions.appendChild(discBtn);
            topRow.appendChild(topActions);
          }

          const metaHint = document.createElement('div');
          metaHint.className = 'field-hint';
          metaHint.id = 'drawerGlobalMeta';
          metaHint.textContent = meta.fullMeta;

          statusCard.appendChild(topRow);
          statusCard.appendChild(metaHint);
          statusRegion.appendChild(statusCard);
        }

        const profilesSig = JSON.stringify({
          phase,
          activeProfileId: routeGlobal.profileId || '',
          activeLabel: routeGlobal.label || '',
          busyAction,
          profiles: profiles.map((p) => [p.id, p.label, p.kind, p.host, p.port, p.country_hint || ''])
        });
        if (profilesRegion._lastKey !== profilesSig) {
          profilesRegion._lastKey = profilesSig;
          profilesRegion.innerHTML = '';
          const listLabel = document.createElement('div');
          listLabel.className = 'field-label mb-sm';
          listLabel.textContent = `Saved Profiles (${profiles.length})`;
          profilesRegion.appendChild(listLabel);

          if (profiles.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'field-hint';
            empty.textContent =
              'No VPN or proxy profiles imported yet. Use Quick Import below or open Settings to add WireGuard, Xray, SSH, SOCKS5, or HTTP profiles.';
            profilesRegion.appendChild(empty);
          } else {
            const list = document.createElement('div');
            list.className = 'profile-list';
            for (const prof of profiles) {
              const isActiveProf = isActiveGlobalProfile(prof, routeGlobal);
              const isConnectedProf = isActiveProf && phase === 'connected';
              const isConnectingProf = isActiveProf && phase === 'connecting';
              const isConnectingThis = busyAction === prof.id;

              const row = document.createElement('div');
              row.className = isConnectedProf
                ? 'profile-row is-connected'
                : isConnectingProf
                  ? 'profile-row is-connecting'
                  : 'profile-row';

              const info = document.createElement('div');
              info.className = 'profile-row-info';
              const nameEl = document.createElement('div');
              nameEl.className = 'profile-row-name';
              nameEl.textContent = prof.label;
              const metaEl = document.createElement('div');
              metaEl.className = 'profile-row-meta';
              metaEl.textContent = `${prof.kind.toUpperCase()} - ${prof.host}:${prof.port}${prof.country_hint ? ` (${prof.country_hint})` : ''}`;
              info.appendChild(nameEl);
              info.appendChild(metaEl);

              const actions = document.createElement('div');
              actions.className = 'profile-row-actions';

              if (isConnectedProf || isConnectingProf) {
                const stateBadge = document.createElement('span');
                stateBadge.className = isConnectedProf ? 'badge badge--ok' : 'badge badge--warn';
                stateBadge.textContent = isConnectedProf ? 'Connected' : 'Connecting…';
                actions.appendChild(stateBadge);

                const discBtn = document.createElement('button');
                discBtn.type = 'button';
                discBtn.className = 'btn btn--danger-quiet btn--sm';
                discBtn.setAttribute('data-disconnect-profile', escapeText(prof.id));
                discBtn.disabled = busyAction !== null;
                discBtn.textContent =
                  busyAction === 'disconnect'
                    ? 'Disconnecting…'
                    : isConnectingProf
                      ? 'Cancel'
                      : 'Disconnect';
                discBtn.addEventListener('click', async () => {
                  if (busyAction !== null || ctx.isClosed()) {
                    return;
                  }
                  setDrawerError(null);
                  busyAction = 'disconnect';
                  renderLiveSections(getState().deckSnapshot || snap);
                  try {
                    await networkApi.disconnectGlobal();
                    if (ctx.isClosed()) {
                      return;
                    }
                    showToast('Global route disconnected and blocked.', 'warn');
                    close();
                    await refreshDeck();
                  } catch (err) {
                    if (!ctx.isClosed()) {
                      setDrawerError(err);
                    }
                  } finally {
                    busyAction = null;
                    if (!ctx.isClosed()) {
                      renderLiveSections(getState().deckSnapshot || snap);
                    }
                  }
                });
                actions.appendChild(discBtn);
              } else {
                const connectBtn = document.createElement('button');
                connectBtn.type = 'button';
                connectBtn.className =
                  phase === 'off' || phase === 'failed'
                    ? 'btn btn--accent-soft btn--sm'
                    : 'btn btn--sm';
                connectBtn.setAttribute('data-connect', escapeText(prof.id));
                connectBtn.disabled = busyAction !== null;
                connectBtn.textContent = isConnectingThis ? 'Connecting…' : 'Connect Global';
                connectBtn.addEventListener('click', async () => {
                  if (busyAction !== null || ctx.isClosed()) {
                    return;
                  }
                  setDrawerError(null);
                  busyAction = prof.id;
                  renderLiveSections(getState().deckSnapshot || snap);
                  try {
                    const res = await networkApi.connectGlobal(prof.id);
                    if (ctx.isClosed() || res?.superseded) {
                      return;
                    }
                    if (res?.phase === 'connected') {
                      showToast(`Connected: ${prof.label}`, 'ok');
                      close();
                      await refreshDeck();
                    } else {
                      setDrawerError(`Blocked: ${formatIpcError(res?.error, 'Verification failed')}`);
                    }
                  } catch (err) {
                    if (!ctx.isClosed()) {
                      setDrawerError(err);
                    }
                  } finally {
                    busyAction = null;
                    if (!ctx.isClosed()) {
                      renderLiveSections(getState().deckSnapshot || snap);
                    }
                  }
                });
                actions.appendChild(connectBtn);
              }

              row.appendChild(info);
              row.appendChild(actions);
              list.appendChild(row);
            }
            profilesRegion.appendChild(list);
          }
        }
      };

      body.appendChild(statusRegion);
      body.appendChild(drawerErrorEl);
      body.appendChild(profilesRegion);
      renderLiveSections(initialSnap);

      const autoConnectCard = document.createElement('div');
      autoConnectCard.className = 'drawer-autoconnect-card';
      const autoConnectRow = document.createElement('label');
      autoConnectRow.className = 'drawer-autoconnect-row rc-settings-row-clickable';
      const autoConnectCopy = document.createElement('span');
      autoConnectCopy.className = 'rc-toggle-copy';
      const autoConnectTitle = document.createElement('span');
      autoConnectTitle.className = 'rc-toggle-title';
      autoConnectTitle.textContent = 'Auto-connect last global route on launch';
      const autoConnectDesc = document.createElement('span');
      autoConnectDesc.className = 'rc-toggle-desc';
      autoConnectDesc.textContent = 'Starts Blocked until exit IP is verified. Explicit Disconnect clears the saved launch route.';
      autoConnectCopy.appendChild(autoConnectTitle);
      autoConnectCopy.appendChild(autoConnectDesc);
      const autoConnectSwitch = makeSwitchControl(
        'drawerAutoConnectRoute',
        getState().settingsData?.autoConnectRoute === true,
        { ariaLabel: 'Auto-connect last global route on launch' }
      );
      autoConnectRow.appendChild(autoConnectCopy);
      autoConnectRow.appendChild(autoConnectSwitch.wrap);
      autoConnectCard.appendChild(autoConnectRow);
      body.appendChild(autoConnectCard);

      const autoConnectChk = autoConnectSwitch.input;
      if (autoConnectChk) {
        autoConnectChk.addEventListener('change', async () => {
          const nextValue = Boolean(autoConnectChk.checked);
          autoConnectChk._saving = true;
          autoConnectChk.disabled = true;
          autoConnectSwitch.wrap.classList.add('disabled');
          try {
            const seq = nextSliceSeq('settingsData');
            const updated = await updateSettings({ autoConnectRoute: nextValue });
            commitSliceIfCurrent('settingsData', seq, updated);
            if (!ctx.isClosed() && updated && typeof updated.autoConnectRoute === 'boolean') {
              autoConnectChk.checked = updated.autoConnectRoute;
            }
          } catch (err) {
            if (!ctx.isClosed()) {
              autoConnectChk.checked = !nextValue;
              showToast(formatIpcError(err, 'Failed to update auto-connect setting.'), 'err');
            }
          } finally {
            autoConnectChk._saving = false;
            if (!ctx.isClosed()) {
              autoConnectChk.disabled = false;
              autoConnectSwitch.wrap.classList.remove('disabled');
            }
          }
        });
      }

      if (!getState().settingsData) {
        const initSettingsSeq = nextSliceSeq('settingsData');
        void fetchSettings()
          .then((loaded) => {
            if (ctx.isClosed() || !loaded) {
              return;
            }
            commitSliceIfCurrent('settingsData', initSettingsSeq, loaded);
            if (autoConnectChk && !autoConnectChk._saving) {
              autoConnectChk.checked = loaded.autoConnectRoute === true;
            }
          })
          .catch(() => {});
      }

      const quickCard = document.createElement('div');
      quickCard.className = 'drawer-quick-card mt-sm';
      quickCard.innerHTML = `
        <button type="button" class="drawer-quick-header-btn" id="drawerQuickImportToggleBtn" aria-expanded="${quickExpandedDefault ? 'true' : 'false'}" aria-controls="drawerQuickImportBody">
          <span class="drawer-quick-header-left">
            <span class="drawer-quick-chevron" aria-hidden="true">${ICONS.chevronRight}</span>
            <span>Quick Import WireGuard (.conf)</span>
          </span>
        </button>
        <div class="drawer-quick-body" id="drawerQuickImportBody"${quickExpandedDefault ? '' : ' hidden'}>
          <div class="field-row">
            <div class="field-group">
              <label class="field-label" for="drawerWgLabel">Label</label>
              <input class="field-input" id="drawerWgLabel" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. SG WireGuard" />
            </div>
            <div class="field-group">
              <label class="field-label" for="drawerWgCountry">Country Hint</label>
              <input class="field-input" id="drawerWgCountry" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. SG" />
            </div>
          </div>
          <div class="field-group">
            <div class="field-label-row">
              <label class="field-label" for="drawerWgConf">Config Body</label>
              <button type="button" class="btn btn--sm" id="drawerPickWgBtn">${ICONS.file} Load .conf File</button>
            </div>
            <textarea class="field-textarea field-textarea--code" id="drawerWgConf" autocomplete="off" spellcheck="false" placeholder="[Interface]\nPrivateKey = <key>\n[Peer]\nPublicKey = <key>\nEndpoint = host:51820"></textarea>
          </div>
          <div class="field-hint">Stored strictly inside the OS-encrypted vault.</div>
        </div>
      `;
      const toggleBtn = quickCard.querySelector('#drawerQuickImportToggleBtn');
      const quickBody = quickCard.querySelector('#drawerQuickImportBody');
      toggleBtn.addEventListener('click', () => {
        const nextHidden = !quickBody.hidden;
        quickBody.hidden = nextHidden;
        quickBody.classList.remove('is-toggled-open');
        if (!nextHidden) {
          quickBody.classList.add('is-toggled-open');
        }
        toggleBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
        ctx.setFooterVisible(!nextHidden);
      });
      const pickWgBtn = quickCard.querySelector('#drawerPickWgBtn');
      pickWgBtn.addEventListener('click', async () => {
        if (pickWgBtn.disabled || ctx.isClosed()) {
          return;
        }
        setDrawerError(null);
        pickWgBtn.disabled = true;
        try {
          const picked = await networkApi.pickWireguardFile();
          if (ctx.isClosed() || !picked || picked.canceled) {
            return;
          }
          quickCard.querySelector('#drawerWgConf').value = picked.content || '';
          const labelInput = quickCard.querySelector('#drawerWgLabel');
          if (!labelInput.value.trim() && picked.suggestedLabel) {
            labelInput.value = picked.suggestedLabel;
          }
          showToast(`Loaded ${picked.fileName}.`, 'ok');
        } catch (err) {
          if (!ctx.isClosed()) {
            setDrawerError(err);
          }
        } finally {
          if (!ctx.isClosed()) {
            pickWgBtn.disabled = false;
          }
        }
      });
      body.appendChild(quickCard);

      let lastRenderedSnap = initialSnap;
      let lastRenderedSettings = getState().settingsData;
      const unsub = subscribe((st) => {
        if (ctx.isClosed()) {
          return;
        }
        if (st.deckSnapshot !== lastRenderedSnap) {
          lastRenderedSnap = st.deckSnapshot;
          renderLiveSections(st.deckSnapshot);
        }
        if (st.settingsData !== lastRenderedSettings) {
          lastRenderedSettings = st.settingsData;
          if (autoConnectChk && !autoConnectChk._saving) {
            autoConnectChk.checked = st.settingsData?.autoConnectRoute === true;
          }
        }
      });
      ctx.onClose(unsub);
    },
    onSubmit: async (body, _close, ctx) => {
      const quickBody = body.querySelector('#drawerQuickImportBody');
      if (!quickBody || quickBody.hidden) {
        return false;
      }
      const label = body.querySelector('#drawerWgLabel').value.trim();
      const countryHint = body.querySelector('#drawerWgCountry').value.trim();
      const confText = body.querySelector('#drawerWgConf').value;
      await networkApi.importWireguard({ label, countryHint, confText });
      if (ctx.isClosed()) {
        await refreshDeck();
        return false;
      }
      showToast('WireGuard profile saved to encrypted vault.', 'ok');
      await refreshDeck();
      return true;
    }
  });
}

function openCreateAccountModal(foldersInput, profilesInput) {
  openFormModal({
    title: 'Add Muse Account',
    size: 'md',
    submitLabel: 'Create Account',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      body.innerHTML = `
        <div class="field-group">
          <label class="field-label" for="accNameInput">Account Name</label>
          <input class="field-input" id="accNameInput" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. @scriptwriter" />
        </div>
        <div class="field-group">
          <label class="field-label" for="accEmailInput">Email (Optional, autofill hint)</label>
          <input class="field-input" id="accEmailInput" type="email" autocomplete="off" spellcheck="false" placeholder="you@example.com" />
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="accFolderSelect">Folder</label>
            <select class="field-select rj-select" id="accFolderSelect">
              <option value="">Ungrouped</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="accRouteModeSelect">Route Mode</label>
            <select class="field-select rj-select" id="accRouteModeSelect">
              <option value="global_vpn">Global VPN (Fail-Closed)</option>
              <option value="account_proxy">Per-Account Proxy/Tunnel</option>
              <option value="direct">Direct (Opt-In, No Proxy)</option>
            </select>
          </div>
        </div>
        <div class="field-group" id="accProfileGroup" hidden>
          <label class="field-label" for="accProfileSelect">Per-Account Profile (Optional)</label>
          <select class="field-select rj-select" id="accProfileSelect">
            <option value="">None</option>
          </select>
        </div>
      `;
      const folderSel = body.querySelector('#accFolderSelect');
      const modeSel = body.querySelector('#accRouteModeSelect');
      const profGroup = body.querySelector('#accProfileGroup');
      const profSel = body.querySelector('#accProfileSelect');
      const syncProfileVisibility = () => {
        if (profGroup) {
          profGroup.hidden = modeSel?.value !== 'account_proxy';
        }
      };
      syncProfileVisibility();
      modeSel?.addEventListener('change', syncProfileVisibility);
      CustomSelect.initAll(body, { onOpenChange: overlayHook });

      const syncLists = (snap) => {
        const folders = snap?.folders || foldersInput || [];
        const profiles = snap?.profiles || profilesInput || [];
        syncSelectOptions(
          folderSel,
          [{ id: '', name: 'Ungrouped' }, ...folders],
          (f) => f.name
        );
        syncSelectOptions(
          profSel,
          [{ id: '', label: 'None', kind: '' }, ...profiles],
          (p) => (p.id ? `${p.label} (${p.kind})` : p.label)
        );
      };
      syncLists(getState().deckSnapshot);
      let lastSnap = getState().deckSnapshot;
      const unsub = subscribe((st) => {
        if (ctx.isClosed() || st.deckSnapshot === lastSnap) {
          return;
        }
        lastSnap = st.deckSnapshot;
        syncLists(st.deckSnapshot);
      });
      ctx.onClose(unsub);
    },
    onSubmit: async (body, _close, ctx) => {
      const name = body.querySelector('#accNameInput').value.trim();
      if (!name) {
        throw new Error('Enter an account name.');
      }
      const email = body.querySelector('#accEmailInput').value.trim() || null;
      const folderId = body.querySelector('#accFolderSelect').value || null;
      const routeMode = body.querySelector('#accRouteModeSelect').value || 'global_vpn';
      const routeProfileId = body.querySelector('#accProfileSelect').value || null;
      const next = await createAccount({ name, email, folderId, routeMode, routeProfileId });
      if (ctx.isClosed()) {
        await refreshDeck(next);
        return false;
      }
      showToast(`Created account ${name}.`, 'ok');
      await refreshDeck(next);
    }
  });
}

function openAccountOptionsModal(accountInput, foldersInput, profilesInput) {
  const accountId = accountInput.id;
  const origRouteMode = accountInput.routeMode || 'global_vpn';
  const origRouteProfileId = accountInput.routeProfileId || null;
  const initStateSnap = getState().deckSnapshot;
  const initAaCfg =
    initStateSnap?.activeAccountId === accountId && initStateSnap?.autoApproveConfig
      ? initStateSnap.autoApproveConfig
      : {
          enabled: Boolean(accountInput.autoApproveEnabled),
          mode: resolveAutoApproveMode(null, accountInput),
          smart: resolveAutoApproveMode(null, accountInput) === 'smart',
          warned: Boolean(accountInput.autoApproveEnabled)
        };
  let origAaEnabled = Boolean(initAaCfg.enabled);
  let origAaMode = resolveAutoApproveMode(initAaCfg, accountInput);
  let origAaWarned = Boolean(initAaCfg.warned);
  let loadedAaCfg = initAaCfg;
  let aaTouched = false;

  openFormModal({
    title: `Account Options: ${accountInput.name}`,
    size: 'md',
    submitLabel: 'Save & Apply',
    onOpenChange: overlayHook,
    renderFooterLeft: (leftEl, close) => {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn--danger-quiet';
      delBtn.id = 'deleteAccBtn';
      delBtn.textContent = 'Delete Account';
      delBtn.addEventListener('click', () => {
        // Open confirmation before closing parent so overlayCount transitions 1 -> 2 -> 1 without flashing native view.
        openConfirmModal({
          title: 'Delete Account',
          body: `Remove "${accountInput.name}" from the Deck? Local browser cookies remain isolated in its partition.`,
          confirmLabel: 'Delete',
          danger: true,
          onOpenChange: overlayHook,
          onConfirm: async () => {
            const next = await deleteAccount(accountId);
            showToast(`Removed ${accountInput.name}.`, 'warn');
            await refreshDeck(next);
          }
        });
        close({ immediate: true });
      });
      leftEl.appendChild(delBtn);
    },
    renderContent: (body, close, ctx) => {
      body.innerHTML = `
        <div class="field-group">
          <label class="field-label" for="editAccName">Name</label>
          <input class="field-input" id="editAccName" type="text" autocomplete="off" spellcheck="false" />
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="editAccFolder">Folder</label>
            <select class="field-select rj-select" id="editAccFolder">
              <option value="">Ungrouped</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="editAccRouteMode">Route Mode</label>
            <select class="field-select rj-select" id="editAccRouteMode">
              <option value="global_vpn">Global VPN (Fail-Closed)</option>
              <option value="account_proxy">Per-Account Proxy/Tunnel</option>
              <option value="direct">Direct (Opt-In, No Proxy)</option>
            </select>
          </div>
        </div>
        <div class="field-group" id="editAccProfileGroup"${origRouteMode === 'account_proxy' ? '' : ' hidden'}>
          <label class="field-label" for="editAccProfile">Per-Account Profile</label>
          <select class="field-select rj-select" id="editAccProfile">
            <option value="">None</option>
          </select>
        </div>
        <div class="inbox-item">
          <label class="toggle-row rc-settings-row-clickable">
            <span>Auto-Approve</span>
            <span class="rj-switch"><input type="checkbox" id="editAccAutoApproveEnabled" /><span class="rj-switch-track"></span></span>
          </label>
          <div class="aa-mode-group" id="editAccAutoApproveModeGroup"${origAaEnabled ? '' : ' hidden'}>
            <label class="field-label" for="editAccAutoApproveMode">Auto-Approve Mode</label>
            <select class="field-select rj-select" id="editAccAutoApproveMode">
              ${buildAutoApproveModeOptionsHtml(origAaMode)}
            </select>
            <div class="field-hint">${AUTO_APPROVE_MODE_NOTE}</div>
            <label class="toggle-row rc-settings-row-clickable">
              <span>I understand the heuristic selector warning</span>
              <input type="checkbox" class="rj-checkbox" id="editAccAutoApproveWarned" />
            </label>
          </div>
        </div>
      `;
      body.querySelector('#editAccName').value = accountInput.name;
      const folderSel = body.querySelector('#editAccFolder');
      const modeSel = body.querySelector('#editAccRouteMode');
      const profGroup = body.querySelector('#editAccProfileGroup');
      const profSel = body.querySelector('#editAccProfile');
      const aaEnabledChk = body.querySelector('#editAccAutoApproveEnabled');
      const aaModeGroup = body.querySelector('#editAccAutoApproveModeGroup');
      const aaModeSel = body.querySelector('#editAccAutoApproveMode');
      const aaWarnedChk = body.querySelector('#editAccAutoApproveWarned');

      modeSel.value = origRouteMode;
      const syncEditProfileVisibility = () => {
        if (profGroup) {
          profGroup.hidden = modeSel.value !== 'account_proxy';
        }
      };
      syncEditProfileVisibility();
      modeSel.addEventListener('change', syncEditProfileVisibility);

      aaEnabledChk.checked = origAaEnabled;
      aaModeSel.value = origAaMode;
      aaWarnedChk.checked = origAaWarned;
      const syncAaVisibility = () => {
        if (aaModeGroup) {
          aaModeGroup.hidden = !aaEnabledChk.checked;
        }
      };
      syncAaVisibility();
      aaEnabledChk.addEventListener('change', () => {
        aaTouched = true;
        syncAaVisibility();
      });
      aaModeSel.addEventListener('change', () => {
        aaTouched = true;
      });
      aaWarnedChk.addEventListener('change', () => {
        aaTouched = true;
      });

      CustomSelect.initAll(body, { onOpenChange: overlayHook });

      if (
        (!initStateSnap || initStateSnap.activeAccountId !== accountId || !initStateSnap.autoApproveConfig) &&
        typeof globalThis.rjMusmul?.autoApprove?.getConfig === 'function'
      ) {
        void Promise.resolve(globalThis.rjMusmul.autoApprove.getConfig(accountId))
          .then((cfg) => {
            if (ctx.isClosed() || aaTouched || !cfg) {
              return;
            }
            loadedAaCfg = cfg;
            origAaEnabled = Boolean(cfg.enabled);
            origAaMode = resolveAutoApproveMode(cfg, accountInput);
            origAaWarned = Boolean(cfg.warned);
            aaEnabledChk.checked = origAaEnabled;
            aaModeSel.value = origAaMode;
            aaWarnedChk.checked = origAaWarned;
            CustomSelect.refresh(aaModeSel);
            syncAaVisibility();
          })
          .catch(() => {});
      }

      const syncLists = (snap) => {
        const folders = snap?.folders || foldersInput || [];
        const profiles = snap?.profiles || profilesInput || [];
        syncSelectOptions(
          folderSel,
          [{ id: '', name: 'Ungrouped' }, ...folders],
          (f) => f.name
        );
        syncSelectOptions(
          profSel,
          [{ id: '', label: 'None', kind: '' }, ...profiles],
          (p) => (p.id ? `${p.label} (${p.kind})` : p.label)
        );
      };
      const initSnap = getState().deckSnapshot;
      syncLists(initSnap);
      folderSel.value = accountInput.folderId || '';
      profSel.value = origRouteProfileId || '';
      CustomSelect.refresh(folderSel);
      CustomSelect.refresh(profSel);

      let lastSnap = initSnap;
      const unsub = subscribe((st) => {
        if (ctx.isClosed() || st.deckSnapshot === lastSnap) {
          return;
        }
        lastSnap = st.deckSnapshot;
        const stillExists = (st.deckSnapshot?.accounts || []).some((a) => a.id === accountId);
        if (!stillExists) {
          close({ immediate: true });
          return;
        }
        syncLists(st.deckSnapshot);
      });
      ctx.onClose(unsub);
    },
    onSubmit: async (body, _close, ctx) => {
      const name = body.querySelector('#editAccName').value.trim();
      const folderId = body.querySelector('#editAccFolder').value || null;
      const routeMode = body.querySelector('#editAccRouteMode').value;
      const routeProfileId = body.querySelector('#editAccProfile').value || null;
      if (routeMode === 'account_proxy' && !routeProfileId) {
        throw new Error('Select a per-account profile first.');
      }
      const nextAaEnabled = Boolean(body.querySelector('#editAccAutoApproveEnabled')?.checked);
      const nextAaMode = normalizeAutoApproveMode(body.querySelector('#editAccAutoApproveMode')?.value);
      const nextAaWarned = Boolean(body.querySelector('#editAccAutoApproveWarned')?.checked);
      const aaChanged =
        nextAaEnabled !== origAaEnabled ||
        (nextAaEnabled && nextAaMode !== origAaMode) ||
        nextAaWarned !== origAaWarned;
      if (aaChanged && nextAaEnabled && !nextAaWarned) {
        throw new Error('Acknowledge the heuristic selector warning before enabling auto-approve.');
      }

      const next = await updateAccount(accountId, { name, folderId, routeMode, routeProfileId });
      if (aaChanged) {
        if (typeof globalThis.rjMusmul?.autoApprove?.setEnabled === 'function') {
          await autoApproveApi.setEnabled(accountId, nextAaEnabled, nextAaWarned, nextAaMode);
        } else if (typeof globalThis.rjMusmul?.autoApprove?.saveConfig === 'function') {
          await autoApproveApi.saveConfig(accountId, {
            ...loadedAaCfg,
            enabled: nextAaEnabled,
            mode: nextAaMode,
            smart: nextAaMode === 'smart',
            warned: nextAaWarned
          });
        }
      }
      const routeChanged =
        routeMode !== origRouteMode || routeProfileId !== origRouteProfileId;
      if (routeChanged) {
        if (routeMode === 'direct') {
          const res = await networkApi.connectAccountDirect(accountId);
          if (ctx.isClosed() || res?.superseded) {
            await refreshDeck();
            return false;
          }
          showToast(`${name || accountInput.name} switched to Direct (opt-in).`, 'warn');
        } else if (routeMode === 'account_proxy') {
          const res = await networkApi.connectAccount(accountId, routeProfileId);
          if (ctx.isClosed() || res?.superseded) {
            await refreshDeck();
            return false;
          }
          showToast(
            res?.phase === 'connected'
              ? 'Account proxy connected.'
              : `Blocked: ${formatIpcError(res?.error, 'Failed')}`,
            res?.phase === 'connected' ? 'ok' : 'err'
          );
        } else {
          const res = await networkApi.useGlobalForAccount(accountId);
          if (ctx.isClosed() || res?.superseded) {
            await refreshDeck();
            return false;
          }
          showToast(`${name || accountInput.name} linked to Global VPN.`, 'ok');
        }
        await refreshDeck();
        return true;
      }
      if (aaChanged) {
        showToast('Account updated.', 'ok');
        await refreshDeck();
        return true;
      }
      if (ctx.isClosed()) {
        await refreshDeck(next);
        return false;
      }
      showToast('Account updated.', 'ok');
      await refreshDeck(next);
      return true;
    }
  });
}

function formatAutoApproveLogTime(ts) {
  const raw = Number(ts);
  if (!Number.isFinite(raw) || raw <= 0) {
    return '';
  }
  const ms = raw < 1e12 ? raw * 1000 : raw;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  if (sameDay) {
    return time;
  }
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

function formatAutoApproveTokenLabel(raw) {
  const s = String(raw || '').trim();
  if (!s) {
    return '';
  }
  return s
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function openDecisionInboxModal(snapshotInput) {
  const outerSnap = getState().deckSnapshot || snapshotInput || {};
  const activeId = outerSnap.activeAccountId || null;
  const activeAccount = (outerSnap.accounts || []).find((a) => a.id === activeId);
  const activeName = activeAccount?.name || 'active account';
  const activeCfg = outerSnap.autoApproveConfig || {
    enabled: false,
    smart: false,
    warned: false,
    trustedSites: [],
    trustedCategories: [],
    trustedChats: []
  };

  const origEnabled = Boolean(activeCfg.enabled);
  const origMode = resolveAutoApproveMode(activeCfg, activeAccount);
  const origWarned = Boolean(activeCfg.warned);
  let checkInboxDirty = () => false;

  openFormModal({
    title: 'Decision Inbox & Auto-Approve',
    size: 'lg',
    submitLabel: 'Save Auto-Approve Rules',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      const initSnap = getState().deckSnapshot || snapshotInput || {};

      ctx.cancelBtn.textContent = 'Close';
      const setSubmitState = (dirty) => {
        const canSave = Boolean(activeId && dirty);
        ctx.submitBtn.disabled = !canSave;
        ctx.submitBtn.classList.toggle('btn--primary', canSave);
      };
      setSubmitState(false);

      const notice = document.createElement('div');
      notice.className = activeCfg.warned ? 'field-hint inbox-notice-quiet' : 'notice-banner';
      notice.textContent =
        'Live muse.ai approval-card selectors are heuristic. Auto-approve stays strictly opt-in, off by default, and always blocks checkout, payment, and destructive keywords.';
      body.appendChild(notice);

      if (activeId) {
        const cfgCard = document.createElement('div');
        cfgCard.className = 'inbox-item';
        cfgCard.innerHTML = `
          <label class="toggle-row rc-settings-row-clickable">
            <span id="aaEnabledLabel"></span>
            <span class="rj-switch"><input type="checkbox" id="aaEnabledChk" /><span class="rj-switch-track"></span></span>
          </label>
          <div class="aa-mode-group" id="aaModeGroup"${origEnabled ? '' : ' hidden'}>
            <label class="field-label" for="aaModeSelect">Auto-Approve Mode</label>
            <select class="field-select rj-select" id="aaModeSelect">
              ${buildAutoApproveModeOptionsHtml(origMode)}
            </select>
            <div class="field-hint">${AUTO_APPROVE_MODE_NOTE}</div>
          </div>
          <label class="toggle-row rc-settings-row-clickable">
            <span>I understand the heuristic selector warning</span>
            <input type="checkbox" class="rj-checkbox" id="aaWarnedChk" />
          </label>
        `;
        cfgCard.querySelector('#aaEnabledLabel').textContent = `Enable Auto-Approve for ${activeName}`;
        const enabledChk = cfgCard.querySelector('#aaEnabledChk');
        const modeGroup = cfgCard.querySelector('#aaModeGroup');
        const modeSel = cfgCard.querySelector('#aaModeSelect');
        const warnedChk = cfgCard.querySelector('#aaWarnedChk');
        enabledChk.checked = origEnabled;
        modeSel.value = origMode;
        warnedChk.checked = origWarned;

        checkInboxDirty = () => {
          const curEnabled = Boolean(enabledChk.checked);
          const curMode = normalizeAutoApproveMode(modeSel.value);
          const curWarned = Boolean(warnedChk.checked);
          return curEnabled !== origEnabled || curMode !== origMode || curWarned !== origWarned;
        };
        const syncDirty = () => setSubmitState(checkInboxDirty());

        enabledChk.addEventListener('change', () => {
          if (modeGroup) {
            modeGroup.hidden = !enabledChk.checked;
          }
          syncDirty();
        });
        modeSel.addEventListener('change', syncDirty);
        warnedChk.addEventListener('change', syncDirty);
        CustomSelect.initAll(cfgCard, { onOpenChange: overlayHook });
        body.appendChild(cfgCard);
      }

      const trustRegion = document.createElement('div');
      trustRegion.id = 'inboxTrustRegion';
      trustRegion.className = 'inbox-trust-region';
      if (activeId) {
        body.appendChild(trustRegion);
      }

      const pendingRegion = document.createElement('div');
      pendingRegion.id = 'inboxPendingRegion';
      const logsRegion = document.createElement('div');
      logsRegion.id = 'inboxLogsRegion';
      body.appendChild(pendingRegion);
      body.appendChild(logsRegion);

      const renderLiveInbox = (snapInput) => {
        if (ctx.isClosed()) {
          return;
        }
        const snap = snapInput || {};
        const pending = snap.pendingDecisions || [];
        const logs = snap.autoApproveLogs || [];

        if (activeId) {
          const liveCfg = snap.autoApproveConfig || activeCfg || {};
          const trustItems = [
            ...(liveCfg.trustedSites || []).map((value) => ({ kind: 'site', label: 'Site', value })),
            ...(liveCfg.trustedCategories || []).map((value) => ({
              kind: 'category',
              label: 'Category',
              value
            })),
            ...(liveCfg.trustedChats || []).map((value) => ({ kind: 'chat', label: 'Chat', value }))
          ];
          const trustKey = JSON.stringify(trustItems.map((t) => [t.kind, t.value]));
          if (trustRegion._lastKey !== trustKey) {
            trustRegion._lastKey = trustKey;
            trustRegion.innerHTML = '';
            const trustLabel = document.createElement('div');
            trustLabel.className = 'field-label mb-sm';
            trustLabel.textContent = `Trusted Rules (${trustItems.length})`;
            trustRegion.appendChild(trustLabel);

            if (trustItems.length === 0) {
              const emptyTrust = document.createElement('div');
              emptyTrust.className = 'field-hint';
              emptyTrust.textContent = 'No trusted rules yet.';
              trustRegion.appendChild(emptyTrust);
            } else {
              const chips = document.createElement('div');
              chips.className = 'inbox-trust-chips';
              for (const rule of trustItems) {
                const chip = document.createElement('span');
                chip.className = 'inbox-trust-chip';
                chip.setAttribute('data-trust-kind', rule.kind);
                chip.setAttribute('data-trust-value', rule.value);

                const kindEl = document.createElement('span');
                kindEl.className = 'inbox-trust-chip-kind';
                kindEl.textContent = rule.label;

                const valEl = document.createElement('span');
                valEl.className = 'inbox-trust-chip-value';
                valEl.textContent = rule.value;

                const rmBtn = document.createElement('button');
                rmBtn.type = 'button';
                rmBtn.className = 'inbox-trust-chip-remove';
                rmBtn.setAttribute('aria-label', `Remove trusted ${rule.kind} ${rule.value}`);
                rmBtn.title = `Remove ${rule.value}`;
                rmBtn.innerHTML = ICONS.close;
                rmBtn.addEventListener('click', async () => {
                  if (rmBtn.disabled || ctx.isClosed()) {
                    return;
                  }
                  rmBtn.disabled = true;
                  try {
                    await autoApproveApi.removeTrust(activeId, rule.kind, rule.value);
                    if (!ctx.isClosed()) {
                      await refreshDeck();
                    }
                  } catch (err) {
                    if (!ctx.isClosed()) {
                      showToast(formatIpcError(err), 'err');
                    }
                  } finally {
                    if (!ctx.isClosed()) {
                      rmBtn.disabled = false;
                    }
                  }
                });

                chip.appendChild(kindEl);
                chip.appendChild(valEl);
                chip.appendChild(rmBtn);
                chips.appendChild(chip);
              }
              trustRegion.appendChild(chips);
            }
          }
        }

        const pendingKey = JSON.stringify(pending.map((i) => [i.accountId, i.fingerprint, i.site, i.category, i.summary, Boolean(i.checkout)]));
        if (pendingRegion._lastKey !== pendingKey) {
          pendingRegion._lastKey = pendingKey;
          pendingRegion.innerHTML = '';
          const pendingLabel = document.createElement('div');
          pendingLabel.className = 'field-label mb-sm';
          pendingLabel.textContent = `Pending Decisions (${pending.length})`;
          pendingRegion.appendChild(pendingLabel);

          if (pending.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'field-hint';
            empty.textContent = 'No pending approval cards waiting in the inbox.';
            pendingRegion.appendChild(empty);
          } else {
            for (const item of pending) {
              const card = document.createElement('div');
              card.className = 'inbox-item mt-sm';
              card.innerHTML = `
                <div class="deck-route-top">
                  <strong class="rc-toggle-title"></strong>
                  <span class="badge ${item.checkout ? 'badge--err' : 'badge--warn'}">${item.checkout ? 'blocked-checkout' : escapeText(item.category || 'review')}</span>
                </div>
                <div class="field-hint"></div>
                <div class="inline-actions inline-actions--tight"></div>
              `;
              card.querySelector('strong').textContent = item.site || item.accountId;
              card.querySelector('.field-hint').textContent = item.summary;
              const actionsEl = card.querySelector('.inline-actions');

              if (item.site && !item.checkout) {
                const trustBtn = document.createElement('button');
                trustBtn.type = 'button';
                trustBtn.className = 'btn btn--accent-soft btn--sm';
                trustBtn.setAttribute('data-trust-site', '1');
                trustBtn.textContent = 'Trust Site';
                trustBtn.addEventListener('click', async () => {
                  if (trustBtn.disabled || ctx.isClosed()) {
                    return;
                  }
                  trustBtn.disabled = true;
                  try {
                    await autoApproveApi.addTrust(item.accountId, 'site', item.site);
                    if (!ctx.isClosed()) {
                      showToast(`Trusted site: ${item.site}`, 'ok');
                      await refreshDeck();
                    }
                  } catch (err) {
                    if (!ctx.isClosed()) {
                      showToast(formatIpcError(err), 'err');
                    }
                  } finally {
                    if (!ctx.isClosed()) {
                      trustBtn.disabled = false;
                    }
                  }
                });
                actionsEl.appendChild(trustBtn);
              }

              const dismissBtn = document.createElement('button');
              dismissBtn.type = 'button';
              dismissBtn.className = 'btn btn--sm';
              dismissBtn.setAttribute('data-dismiss', '1');
              dismissBtn.textContent = 'Dismiss';
              dismissBtn.addEventListener('click', async () => {
                if (dismissBtn.disabled || ctx.isClosed()) {
                  return;
                }
                dismissBtn.disabled = true;
                try {
                  await autoApproveApi.dismissPending(item.accountId, item.fingerprint);
                  if (!ctx.isClosed()) {
                    await refreshDeck();
                  }
                } catch (err) {
                  if (!ctx.isClosed()) {
                    showToast(formatIpcError(err), 'err');
                  }
                } finally {
                  if (!ctx.isClosed()) {
                    dismissBtn.disabled = false;
                  }
                }
              });
              actionsEl.appendChild(dismissBtn);
              pendingRegion.appendChild(card);
            }
          }
        }

        const logsKey = JSON.stringify(
          logs.map((e) => [
            e?.ts ?? 0,
            e?.accountId ?? '',
            e?.site ?? '',
            e?.category ?? '',
            e?.chat ?? '',
            e?.summary ?? '',
            e?.matchedBy ?? ''
          ])
        );
        if (logsRegion._lastKey !== logsKey) {
          logsRegion._lastKey = logsKey;
          logsRegion.innerHTML = '';
          const logHead = document.createElement('div');
          logHead.className = 'deck-route-top mb-sm';
          const logLabel = document.createElement('div');
          logLabel.className = 'field-label';
          logLabel.textContent = `Recent Auto-Approve Log (${logs.length})`;
          logHead.appendChild(logLabel);

          if (logs.length > 0) {
            const clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.className = 'btn btn--sm';
            clearBtn.id = 'inboxClearLogsBtn';
            clearBtn.textContent = 'Clear Logs';
            clearBtn.addEventListener('click', async () => {
              if (clearBtn.disabled || ctx.isClosed()) {
                return;
              }
              clearBtn.disabled = true;
              try {
                await autoApproveApi.clearLogs();
                if (!ctx.isClosed()) {
                  await refreshDeck();
                }
              } finally {
                if (!ctx.isClosed()) {
                  clearBtn.disabled = false;
                }
              }
            });
            logHead.appendChild(clearBtn);
          }
          logsRegion.appendChild(logHead);

          if (logs.length === 0) {
            const noLog = document.createElement('div');
            noLog.className = 'field-hint';
            noLog.textContent = 'No auto-approved clicks recorded.';
            logsRegion.appendChild(noLog);
          } else {
            const accountNames = new Map(
              (snap.accounts || []).map((a) => [a.id, a.name || a.id])
            );
            const listEl = document.createElement('div');
            listEl.className = 'inbox-log-list';
            for (const entry of logs.slice().reverse()) {
              const row = document.createElement('div');
              row.className = 'inbox-log-row';

              const top = document.createElement('div');
              top.className = 'inbox-log-top';

              const accName = entry?.accountId
                ? accountNames.get(entry.accountId) || entry.accountId
                : '';
              const target = document.createElement('span');
              target.className = 'inbox-log-target';
              target.textContent =
                entry?.site || entry?.chat || accName || 'Auto-approved action';
              top.appendChild(target);

              const badges = document.createElement('div');
              badges.className = 'inbox-log-badges';
              if (entry?.matchedBy) {
                const ruleBadge = document.createElement('span');
                ruleBadge.className = 'badge badge--accent';
                ruleBadge.textContent = formatAutoApproveTokenLabel(entry.matchedBy);
                badges.appendChild(ruleBadge);
              }
              if (entry?.category) {
                const catBadge = document.createElement('span');
                catBadge.className = 'badge';
                catBadge.textContent = formatAutoApproveTokenLabel(entry.category);
                badges.appendChild(catBadge);
              }
              const timeStr = formatAutoApproveLogTime(entry?.ts);
              if (timeStr) {
                const timeEl = document.createElement('span');
                timeEl.className = 'inbox-log-time tabular-nums';
                timeEl.textContent = timeStr;
                badges.appendChild(timeEl);
              }
              top.appendChild(badges);
              row.appendChild(top);

              if (entry?.summary) {
                const sumEl = document.createElement('div');
                sumEl.className = 'inbox-log-summary';
                sumEl.textContent = entry.summary;
                row.appendChild(sumEl);
              }

              const metaParts = [];
              if (accName && accName !== target.textContent) {
                metaParts.push(accName);
              }
              if (entry?.chat && entry.chat !== target.textContent) {
                metaParts.push(entry.chat);
              }
              if (metaParts.length > 0) {
                const metaEl = document.createElement('div');
                metaEl.className = 'inbox-log-meta';
                metaEl.textContent = metaParts.join(' · ');
                row.appendChild(metaEl);
              }

              listEl.appendChild(row);
            }
            logsRegion.appendChild(listEl);
          }
        }
      };

      renderLiveInbox(initSnap);
      let lastSnap = initSnap;
      const unsub = subscribe((st) => {
        if (ctx.isClosed() || st.deckSnapshot === lastSnap) {
          return;
        }
        lastSnap = st.deckSnapshot;
        renderLiveInbox(st.deckSnapshot);
      });
      ctx.onClose(unsub);
    },
    onSubmit: async (body, _close, ctx) => {
      if (!activeId || !checkInboxDirty()) {
        return false;
      }
      const latestCfg = getState().deckSnapshot?.autoApproveConfig || activeCfg;
      const mode = normalizeAutoApproveMode(body.querySelector('#aaModeSelect')?.value);
      const nextCfg = {
        ...latestCfg,
        enabled: body.querySelector('#aaEnabledChk').checked,
        mode,
        smart: mode === 'smart',
        warned: body.querySelector('#aaWarnedChk').checked
      };
      if (nextCfg.enabled && !nextCfg.warned) {
        throw new Error('Acknowledge the heuristic selector warning before enabling auto-approve.');
      }
      await autoApproveApi.saveConfig(activeId, nextCfg);
      if (ctx.isClosed()) {
        await refreshDeck();
        return false;
      }
      showToast('Auto-approve rules saved.', 'ok');
      await refreshDeck();
      return true;
    }
  });

  if (typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active && active.id === 'inboxClearLogsBtn') {
      const modalPanel = active.closest?.('.rc-modal');
      const safeTarget =
        modalPanel?.querySelector?.('[data-action="cancel"]') ||
        modalPanel?.querySelector?.('.rc-modal-close') ||
        modalPanel;
      if (safeTarget) {
        if (safeTarget === modalPanel && !safeTarget.hasAttribute?.('tabindex')) {
          safeTarget.setAttribute?.('tabindex', '-1');
        }
        try {
          safeTarget.focus?.({ preventScroll: true });
        } catch {
          safeTarget.focus?.();
        }
      }
    }
  }
}

function patchAccountRowElement(row, account, globalPhase, folders, profiles) {
  row._accountCtx = { account, globalPhase, folders, profiles };
  const isMenuOpen = Boolean(activeRowMenu && activeRowMenu.accountId === account.id);
  const rowClasses = ['deck-account-row'];
  if (account.active) {
    rowClasses.push('is-active');
  }
  if (account.sleeping) {
    rowClasses.push('is-sleeping');
  }
  if (isMenuOpen) {
    rowClasses.push('is-menu-open');
  }
  row.className = rowClasses.join(' ');
  row.setAttribute('data-account-id', account.id);

  const stMeta = accountStatusMeta(account);
  const routeMeta = accountRouteMeta(account);
  const showUnread = Boolean(account.hasUnreadReply && !account.active);
  const hasUsage = account.weeklyUsedPct !== null && account.weeklyUsedPct !== undefined;
  const labelParts = [account.name, stMeta.label, routeMeta.text];
  if (showUnread) {
    labelParts.push('Unread reply');
  }
  if (hasUsage) {
    labelParts.push(`${account.weeklyUsedPct}% weekly`);
  }
  if (account.active) {
    row.setAttribute('aria-current', 'true');
  } else {
    row.removeAttribute('aria-current');
  }
  row.setAttribute('aria-label', labelParts.join(' - '));
  row.removeAttribute('title');

  const dot = row.querySelector('[data-role="account-dot"]');
  if (dot) {
    dot.className = stMeta.dotCls;
  }
  const nameEl = row.querySelector('.deck-account-name');
  if (nameEl) {
    nameEl.textContent = account.name;
  }

  const unreadDot = row.querySelector('[data-role="unread-dot"]');
  if (unreadDot) {
    unreadDot.hidden = !showUnread;
  }

  const pinIcon = row.querySelector('[data-role="pin-icon"]');
  if (pinIcon) {
    pinIcon.hidden = !account.pinned;
    pinIcon.removeAttribute('title');
  }

  const stateBadge = row.querySelector('[data-role="state-badge"]');
  if (stateBadge) {
    stateBadge.className = stMeta.badgeCls;
    stateBadge.textContent = stMeta.label;
  }

  const menuBtn = row.querySelector('[data-action="menu"]');
  if (menuBtn) {
    menuBtn.setAttribute('aria-expanded', isMenuOpen ? 'true' : 'false');
    menuBtn.setAttribute('aria-label', `Actions for ${account.name}`);
    if (isMenuOpen) {
      menuBtn.removeAttribute('title');
      menuBtn.removeAttribute('data-rj-saved-title');
    } else if (!menuBtn.hasAttribute('title') && !menuBtn.hasAttribute('data-rj-saved-title')) {
      menuBtn.title = 'Account actions';
    }
  }
}

function createAccountRowElement(account, globalPhase, folders, profiles) {
  const row = document.createElement('div');
  row.setAttribute('role', 'button');
  row.setAttribute('tabindex', '0');

  const dot = document.createElement('span');
  dot.setAttribute('data-role', 'account-dot');
  dot.setAttribute('aria-hidden', 'true');

  const nameEl = document.createElement('span');
  nameEl.className = 'deck-account-name';

  const unreadDot = document.createElement('span');
  unreadDot.className = 'deck-unread-dot';
  unreadDot.setAttribute('data-role', 'unread-dot');
  unreadDot.setAttribute('aria-label', 'Unread reply');
  unreadDot.hidden = true;

  const pinIcon = document.createElement('span');
  pinIcon.className = 'deck-account-pin';
  pinIcon.setAttribute('data-role', 'pin-icon');
  pinIcon.setAttribute('aria-hidden', 'true');
  pinIcon.innerHTML = ICONS.pin;

  const stateBadge = document.createElement('span');
  stateBadge.setAttribute('data-role', 'state-badge');

  const menuBtn = document.createElement('button');
  menuBtn.type = 'button';
  menuBtn.className = 'btn btn--ghost btn--icon deck-row-menu-btn';
  menuBtn.setAttribute('data-action', 'menu');
  menuBtn.setAttribute('aria-haspopup', 'menu');
  menuBtn.setAttribute('aria-expanded', 'false');
  menuBtn.title = 'Account actions';
  menuBtn.innerHTML = ICONS.chevronDown;

  menuBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const isKeyboardClick = event.detail === 0;
    openRowMenu(menuBtn, row, { focusMode: isKeyboardClick ? 'first' : 'menu' });
  });
  menuBtn.addEventListener('keydown', (event) => {
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Enter' ||
      event.key === ' '
    ) {
      event.preventDefault?.();
      event.stopPropagation?.();
      openRowMenu(menuBtn, row, { focusMode: event.key === 'ArrowUp' ? 'last' : 'first' });
    }
  });

  row.appendChild(dot);
  row.appendChild(nameEl);
  row.appendChild(unreadDot);
  row.appendChild(pinIcon);
  row.appendChild(stateBadge);
  row.appendChild(menuBtn);

  const activateSelf = async () => {
    const seq = nextSliceSeq('deckSnapshot');
    try {
      const cur = row._accountCtx.account;
      const next = cur.sleeping
        ? await activateAccount(cur.id, { wake: false })
        : await activateAccount(cur.id);
      if (!commitSliceIfCurrent('deckSnapshot', seq, next)) {
        return;
      }
      await refreshDeck(next, { committed: true });
      if (next?.activeAccountId === cur.id) {
        lastScrolledActiveAccountId = cur.id;
        scrollActiveAccountIntoView(cur.id);
      }
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    }
  };
  row.addEventListener('click', activateSelf);
  row.addEventListener('keydown', (event) => {
    if (event.target !== row) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault?.();
      void activateSelf();
    }
  });

  patchAccountRowElement(row, account, globalPhase, folders, profiles);
  return row;
}

function openRenameFolderModal(folder) {
  if (!folder?.id) {
    return;
  }
  openFormModal({
    title: 'Rename Folder',
    size: 'sm',
    submitLabel: 'Rename',
    submittingLabel: 'Renaming…',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      body.innerHTML = `
        <div class="field-group">
          <label class="field-label" for="renameFolderInput">Folder Name</label>
          <input class="field-input" id="renameFolderInput" type="text" autocomplete="off" maxlength="80" placeholder="e.g. Production" />
        </div>
      `;
      const input = body.querySelector('#renameFolderInput');
      if (input) {
        input.value = folder.name || '';
      }
    },
    onSubmit: async (body) => {
      const name = body.querySelector('#renameFolderInput').value.trim();
      if (!name) {
        throw new Error('Write a name first.');
      }
      await organizeApi.renameFolder(folder.id, name);
      await refreshDeck();
    }
  });
  closeRowMenu({ restoreFocus: false });
}

function openRenameProjectModal(project) {
  if (!project?.id) {
    return;
  }
  openFormModal({
    title: 'Rename Project',
    size: 'sm',
    submitLabel: 'Rename',
    submittingLabel: 'Renaming…',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      body.innerHTML = `
        <div class="field-group">
          <label class="field-label" for="renameProjectInput">Project Name</label>
          <input class="field-input" id="renameProjectInput" type="text" autocomplete="off" maxlength="80" placeholder="e.g. Launch Campaign" />
        </div>
      `;
      const input = body.querySelector('#renameProjectInput');
      if (input) {
        input.value = project.name || '';
      }
    },
    onSubmit: async (body) => {
      const name = body.querySelector('#renameProjectInput').value.trim();
      if (!name) {
        throw new Error('Write a name first.');
      }
      await organizeApi.renameProject(project.id, name);
      await refreshDeck();
    }
  });
}

function reconcileAccountsTab(listEl, snap, state) {
  const query = String(state.deckSearch || '').trim().toLowerCase();
  const filter = state.deckFilter || 'all';
  const globalPhase = snap.routeGlobal?.phase || 'off';
  const folders = snap.folders || [];
  const profiles = snap.profiles || [];

  const filtered = (snap.accounts || []).filter((acc) => {
    if (
      query &&
      !acc.name.toLowerCase().includes(query) &&
      !(acc.email || '').toLowerCase().includes(query)
    ) {
      return false;
    }
    if (filter === 'active') {
      return !acc.sleeping;
    }
    if (filter === 'sleeping') {
      return acc.sleeping;
    }
    if (filter === 'pinned') {
      return acc.pinned;
    }
    return true;
  });

  if (activeRowMenu && !filtered.some((acc) => acc.id === activeRowMenu.accountId)) {
    closeRowMenu({ restoreFocus: false });
  }

  if (listEl._renderedTab !== 'accounts') {
    listEl.innerHTML = '';
    listEl._renderedTab = 'accounts';
  }

  const existingEmpty = listEl.querySelector('[data-empty="accounts"]');
  const showEmptyFolders = !query && filter === 'all' && folders.length > 0;
  if (filtered.length === 0 && !showEmptyFolders) {
    listEl.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'field-hint list-empty';
    empty.setAttribute('data-empty', 'accounts');
    empty.textContent = (snap.accounts || []).length === 0
      ? 'No accounts yet. Click Add Account to create a private Muse browser session.'
      : 'No accounts match your current search or filter.';
    listEl.appendChild(empty);
    return;
  }
  if (existingEmpty) {
    existingEmpty.remove();
  }

  const existingFolders = new Map();
  for (const el of Array.from(listEl.children)) {
    const fid = el.getAttribute?.('data-folder-id');
    if (fid) existingFolders.set(fid, el);
  }
  const existingRows = new Map();
  for (const el of listEl.querySelectorAll('[data-account-id]')) {
    const aid = el.getAttribute?.('data-account-id');
    if (aid) existingRows.set(aid, el);
  }

  const getOrCreateRow = (acc) => {
    const prev = existingRows.get(acc.id);
    if (prev) {
      patchAccountRowElement(prev, acc, globalPhase, folders, profiles);
      return prev;
    }
    return createAccountRowElement(acc, globalPhase, folders, profiles);
  };

  const keptNodes = [];
  for (const folder of folders) {
    const children = filtered.filter((acc) => acc.folderId === folder.id);
    if (children.length === 0 && query) {
      continue;
    }
    let block = existingFolders.get(folder.id);
    if (!block) {
      block = document.createElement('div');
      block.className = 'deck-folder';
      block.setAttribute('data-folder-id', folder.id);

      const header = document.createElement('div');
      header.className = 'deck-folder-header';

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'deck-folder-toggle';
      toggle.setAttribute('data-role', 'folder-toggle');
      toggle.innerHTML = `<span class="deck-folder-chevron" aria-hidden="true">${ICONS.chevronRight}</span> ${ICONS.folder} <span class="deck-folder-name"></span>`;
      toggle.addEventListener('click', async () => {
        const cur = block._folderCtx;
        await organizeApi.setFolderCollapsed(cur.id, !cur.collapsed);
        await refreshDeck();
      });

      const rightBtns = document.createElement('div');
      rightBtns.className = 'deck-account-actions';

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'btn btn--ghost btn--icon';
      renameBtn.setAttribute('data-action', 'rename-folder');
      renameBtn.title = 'Rename folder';
      renameBtn.setAttribute('aria-label', 'Rename folder');
      renameBtn.innerHTML = ICONS.edit;
      renameBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        openRenameFolderModal(block._folderCtx);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn--ghost btn--icon';
      delBtn.title = 'Delete folder (accounts ungroup)';
      delBtn.setAttribute('aria-label', 'Delete folder');
      delBtn.innerHTML = ICONS.trash;
      delBtn.addEventListener('click', () => {
        const cur = block._folderCtx;
        openConfirmModal({
          title: 'Delete Folder',
          body: `Delete folder "${cur.name}"? Accounts inside will be ungrouped, not deleted.`,
          confirmLabel: 'Delete',
          danger: true,
          onOpenChange: overlayHook,
          onConfirm: async () => {
            await organizeApi.deleteFolder(cur.id);
            await refreshDeck();
          }
        });
      });

      rightBtns.appendChild(renameBtn);
      rightBtns.appendChild(delBtn);
      header.appendChild(toggle);
      header.appendChild(rightBtns);
      block.appendChild(header);

      const itemsWrap = document.createElement('div');
      itemsWrap.className = 'deck-folder-items';
      itemsWrap.setAttribute('data-role', 'folder-items');
      block.appendChild(itemsWrap);
    }

    block._folderCtx = folder;
    const toggle = block.querySelector('[data-role="folder-toggle"]');
    toggle.setAttribute('aria-expanded', folder.collapsed ? 'false' : 'true');
    toggle.querySelector('.deck-folder-name').textContent = `${folder.name} (${children.length})`;

    const itemsWrap = block.querySelector('[data-role="folder-items"]');
    itemsWrap.hidden = Boolean(folder.collapsed);
    if (!folder.collapsed) {
      for (const acc of children) {
        itemsWrap.appendChild(getOrCreateRow(acc));
      }
      const allowedChildIds = new Set(children.map((c) => c.id));
      for (const childEl of Array.from(itemsWrap.children)) {
        if (!allowedChildIds.has(childEl.getAttribute?.('data-account-id'))) {
          childEl.remove();
        }
      }
    }
    keptNodes.push(block);
  }

  const ungrouped = filtered.filter(
    (acc) => !acc.folderId || !folders.some((f) => f.id === acc.folderId)
  );
  if (folders.length > 0 && ungrouped.length > 0) {
    let divider = listEl.querySelector('[data-role="ungrouped-divider"]');
    if (!divider) {
      divider = document.createElement('div');
      divider.className = 'deck-section-divider';
      divider.setAttribute('data-role', 'ungrouped-divider');
      divider.textContent = 'Ungrouped';
    }
    keptNodes.push(divider);
  }
  for (const acc of ungrouped) {
    keptNodes.push(getOrCreateRow(acc));
  }

  const keptSet = new Set(keptNodes);
  for (const child of Array.from(listEl.children)) {
    if (!keptSet.has(child)) {
      child.remove();
    }
  }
  for (const node of keptNodes) {
    listEl.appendChild(node);
  }
}

function reconcileProjectsTab(listEl, snap, state) {
  const query = String(state?.deckSearch || '').trim().toLowerCase();
  const projects = snap.projects || [];
  const accounts = snap.accounts || [];

  const filteredProjects = query
    ? projects
        .map((proj) => {
          const projMatches = String(proj.name || '').toLowerCase().includes(query);
          if (projMatches) {
            return proj;
          }
          const matchedChats = (proj.chats || []).filter((c) =>
            String(c.title || '').toLowerCase().includes(query)
          );
          const matchedNotes = (proj.decisions || []).filter((d) =>
            String(d.text || '').toLowerCase().includes(query)
          );
          if (matchedChats.length === 0 && matchedNotes.length === 0) {
            return null;
          }
          return { ...proj, chats: matchedChats, decisions: matchedNotes };
        })
        .filter(Boolean)
    : projects;

  if (listEl._renderedTab !== 'projects') {
    listEl.innerHTML = '';
    listEl._renderedTab = 'projects';
  }

  const existingEmpty = listEl.querySelector('[data-empty="projects"]');
  let banner = listEl.querySelector('[data-role="side-chat-banner"]');
  if (snap.sideChatActive) {
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'notice-banner';
      banner.setAttribute('data-role', 'side-chat-banner');
      banner.innerHTML = '<div>Tracking new side chat (/thread/new)…</div>';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn--sm mt-sm';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', async () => {
        await organizeApi.cancelNewSideChat();
        await refreshDeck();
      });
      banner.appendChild(cancelBtn);
    }
  } else if (banner) {
    banner.remove();
    banner = null;
  }

  if (filteredProjects.length === 0) {
    for (const child of Array.from(listEl.children)) {
      if (child !== banner && child !== existingEmpty) {
        child.remove();
      }
    }
    if (banner) {
      listEl.appendChild(banner);
    }
    if (!existingEmpty) {
      const empty = document.createElement('div');
      empty.className = 'field-hint list-empty';
      empty.setAttribute('data-empty', 'projects');
      listEl.appendChild(empty);
    }
    const targetEmpty = listEl.querySelector('[data-empty="projects"]');
    if (targetEmpty) {
      targetEmpty.textContent = projects.length === 0
        ? 'No projects yet. Group saved side chats and decision notes by project.'
        : 'No projects or notes match your current search.';
    }
    return;
  }
  if (existingEmpty) {
    existingEmpty.remove();
  }

  const existingProjects = new Map();
  for (const el of Array.from(listEl.children)) {
    const pid = el.getAttribute?.('data-project-id');
    if (pid) existingProjects.set(pid, el);
  }

  const keptNodes = [];
  if (banner) keptNodes.push(banner);

  for (const proj of filteredProjects) {
    let block = existingProjects.get(proj.id);
    if (!block) {
      block = document.createElement('div');
      block.className = 'deck-folder';
      block.setAttribute('data-project-id', proj.id);

      const header = document.createElement('div');
      header.className = 'deck-folder-header';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'deck-folder-toggle';
      toggle.setAttribute('data-role', 'project-toggle');
      toggle.innerHTML = `<span class="deck-folder-chevron" aria-hidden="true">${ICONS.chevronRight}</span> <span class="deck-folder-name"></span>`;
      toggle.addEventListener('click', async () => {
        const cur = block._projectCtx;
        await organizeApi.setProjectCollapsed(cur.id, !cur.collapsed);
        await refreshDeck();
      });

      const rightBtns = document.createElement('div');
      rightBtns.className = 'deck-account-actions';

      const addChatBtn = document.createElement('button');
      addChatBtn.type = 'button';
      addChatBtn.className = 'btn btn--ghost btn--icon';
      addChatBtn.title = 'Save or track side chat';
      addChatBtn.setAttribute('aria-label', 'Save or track side chat');
      addChatBtn.innerHTML = ICONS.plus;
      addChatBtn.addEventListener('click', () => {
        const cur = block._projectCtx;
        const curAccounts = block._accountsCtx || [];
        openFormModal({
          title: `Add Side Chat to ${cur.name}`,
          size: 'sm',
          submitLabel: 'Save Chat',
          onOpenChange: overlayHook,
          renderContent: (body) => {
            body.innerHTML = `
              <div class="field-group">
                <label class="field-label" for="scTitle">Title</label>
                <input class="field-input" id="scTitle" type="text" autocomplete="off" placeholder="e.g. Hook brainstorm" />
              </div>
              <div class="field-group">
                <label class="field-label" for="scUrl">https://muse.ai URL (optional if tracking new)</label>
                <input class="field-input" id="scUrl" type="url" autocomplete="off" spellcheck="false" placeholder="https://muse.ai/thread/id" />
              </div>
              <div class="field-group">
                <label class="field-label" for="scAcc">Account</label>
                <select class="field-select rj-select" id="scAcc"></select>
              </div>
            `;
            const sel = body.querySelector('#scAcc');
            for (const a of curAccounts) {
              const opt = document.createElement('option');
              opt.value = a.id;
              opt.textContent = a.name;
              sel.appendChild(opt);
            }
            CustomSelect.initAll(body, { onOpenChange: overlayHook });
          },
          onSubmit: async (body) => {
            const title = body.querySelector('#scTitle').value.trim();
            const url = body.querySelector('#scUrl').value.trim();
            const accountId = body.querySelector('#scAcc').value || '';
            if (url) {
              await organizeApi.saveChat({ projectId: cur.id, title, url, accountId });
            } else {
              await organizeApi.startNewSideChat({ projectId: cur.id, title, accountId });
            }
            await refreshDeck();
          }
        });
      });

      const addNoteBtn = document.createElement('button');
      addNoteBtn.type = 'button';
      addNoteBtn.className = 'btn btn--ghost btn--icon';
      addNoteBtn.title = 'Add decision note';
      addNoteBtn.setAttribute('aria-label', 'Add decision note');
      addNoteBtn.innerHTML = ICONS.message;
      addNoteBtn.addEventListener('click', () => {
        const cur = block._projectCtx;
        openFormModal({
          title: `New Decision Note (${cur.name})`,
          size: 'sm',
          submitLabel: 'Add Note',
          onOpenChange: overlayHook,
          renderContent: (body) => {
            body.innerHTML = `
              <div class="field-group">
                <label class="field-label" for="noteText">Decision</label>
                <textarea class="field-textarea" id="noteText" placeholder="Record the agreed decision"></textarea>
              </div>
            `;
          },
          onSubmit: async (body) => {
            const text = body.querySelector('#noteText').value;
            await organizeApi.addDecision(cur.id, text);
            await refreshDeck();
          }
        });
      });

      const renameProjBtn = document.createElement('button');
      renameProjBtn.type = 'button';
      renameProjBtn.className = 'btn btn--ghost btn--icon';
      renameProjBtn.setAttribute('data-action', 'rename-project');
      renameProjBtn.title = 'Rename project';
      renameProjBtn.setAttribute('aria-label', 'Rename project');
      renameProjBtn.innerHTML = ICONS.edit;
      renameProjBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        openRenameProjectModal(block._projectCtx);
      });

      const delProjBtn = document.createElement('button');
      delProjBtn.type = 'button';
      delProjBtn.className = 'btn btn--ghost btn--icon';
      delProjBtn.title = 'Delete project';
      delProjBtn.setAttribute('aria-label', 'Delete project');
      delProjBtn.innerHTML = ICONS.trash;
      delProjBtn.addEventListener('click', () => {
        const cur = block._projectCtx;
        openConfirmModal({
          title: 'Delete Project',
          body: `Delete project "${cur.name}" and its saved chats and notes?`,
          confirmLabel: 'Delete',
          danger: true,
          onOpenChange: overlayHook,
          onConfirm: async () => {
            await organizeApi.deleteProject(cur.id);
            await refreshDeck();
          }
        });
      });

      rightBtns.appendChild(addChatBtn);
      rightBtns.appendChild(addNoteBtn);
      rightBtns.appendChild(renameProjBtn);
      rightBtns.appendChild(delProjBtn);
      header.appendChild(toggle);
      header.appendChild(rightBtns);
      block.appendChild(header);

      const itemsWrap = document.createElement('div');
      itemsWrap.className = 'deck-folder-items';
      itemsWrap.setAttribute('data-role', 'project-items');
      block.appendChild(itemsWrap);
    }

    block._projectCtx = proj;
    block._accountsCtx = accounts;
    const toggle = block.querySelector('[data-role="project-toggle"]');
    toggle.setAttribute('aria-expanded', proj.collapsed ? 'false' : 'true');
    toggle.querySelector('.deck-folder-name').textContent = `${proj.name} (${(proj.chats || []).length})`;

    const itemsWrap = block.querySelector('[data-role="project-items"]');
    itemsWrap.hidden = Boolean(proj.collapsed);
    const itemsKey = JSON.stringify({
      chats: (proj.chats || []).map((c) => [c.id, c.title, c.url, c.accountId || '']),
      decisions: (proj.decisions || []).map((d) => [d.id, d.text])
    });
    if (itemsWrap._lastItemsKey !== itemsKey) {
      itemsWrap._lastItemsKey = itemsKey;
      itemsWrap.innerHTML = '';
      for (const chat of proj.chats || []) {
        const chatRow = document.createElement('div');
        chatRow.className = 'deck-chat-row';
        chatRow.setAttribute('role', 'button');
        chatRow.setAttribute('tabindex', '0');
        const titleSpan = document.createElement('span');
        titleSpan.className = 'truncate';
        titleSpan.textContent = chat.title;
        chatRow.appendChild(titleSpan);
        const delChat = document.createElement('button');
        delChat.type = 'button';
        delChat.className = 'btn btn--ghost btn--icon';
        delChat.title = 'Delete saved chat';
        delChat.setAttribute('aria-label', 'Delete saved chat');
        delChat.innerHTML = ICONS.trash;
        delChat.addEventListener('click', async (event) => {
          event.stopPropagation();
          await organizeApi.deleteChat(chat.id);
          await refreshDeck();
        });
        chatRow.appendChild(delChat);
        const openChat = async () => {
          const targetId = chat.accountId || snap.activeAccountId || accounts[0]?.id;
          if (!targetId) {
            showToast('No account available to open saved chat.', 'err');
            return;
          }
          try {
            await activateAccount(targetId);
            await navigateAccount(targetId, 'url', chat.url);
            await refreshDeck();
          } catch (err) {
            showToast(formatIpcError(err, 'Failed to open saved chat.'), 'err');
          }
        };
        chatRow.addEventListener('click', openChat);
        chatRow.addEventListener('keydown', (event) => {
          if (event.target !== chatRow) {
            return;
          }
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault?.();
            void openChat();
          }
        });
        itemsWrap.appendChild(chatRow);
      }

      for (const note of proj.decisions || []) {
        const noteRow = document.createElement('div');
        noteRow.className = 'deck-note-row';
        const content = document.createElement('div');
        content.className = 'deck-note-content';
        const tag = document.createElement('span');
        tag.className = 'deck-note-tag';
        tag.innerHTML = `${ICONS.fileText}<span>Note</span>`;
        const text = document.createElement('span');
        text.className = 'deck-note-text';
        text.textContent = note.text;
        content.appendChild(tag);
        content.appendChild(text);
        const delNote = document.createElement('button');
        delNote.type = 'button';
        delNote.className = 'btn btn--ghost btn--icon';
        delNote.title = 'Delete decision note';
        delNote.setAttribute('aria-label', 'Delete decision note');
        delNote.innerHTML = ICONS.trash;
        delNote.addEventListener('click', async () => {
          await organizeApi.deleteDecision(note.id);
          await refreshDeck();
        });
        noteRow.appendChild(content);
        noteRow.appendChild(delNote);
        itemsWrap.appendChild(noteRow);
      }
    }

    keptNodes.push(block);
  }

  const keptSet = new Set(keptNodes);
  for (const child of Array.from(listEl.children)) {
    if (!keptSet.has(child)) {
      child.remove();
    }
  }
  for (const node of keptNodes) {
    listEl.appendChild(node);
  }
}

function computeDeckListRenderKey(snap, st) {
  return JSON.stringify({
    tab: st.deckSidebarTab || 'accounts',
    filter: st.deckFilter || 'all',
    search: String(st.deckSearch || '').trim().toLowerCase(),
    phase: snap.routeGlobal?.phase || 'off',
    sideChatActive: Boolean(snap.sideChatActive),
    folders: (snap.folders || []).map((f) => [f.id, f.name, Boolean(f.collapsed)]),
    accounts: (snap.accounts || []).map((a) => [
      a.id,
      a.name,
      a.email || '',
      a.folderId || '',
      Boolean(a.sleeping),
      Boolean(a.pinned),
      Boolean(a.active),
      Boolean(a.routeOpen),
      a.routeMode,
      a.routeProfileLabel || '',
      a.radarStatus || '',
      a.weeklyUsedPct ?? null,
      Boolean(a.hasUnreadReply)
    ]),
    projects:
      st.deckSidebarTab === 'projects'
        ? (snap.projects || []).map((p) => [
            p.id,
            p.name,
            Boolean(p.collapsed),
            (p.chats || []).map((c) => [c.id, c.title, c.url, c.accountId || '']),
            (p.decisions || []).map((d) => [d.id, d.text])
          ])
        : []
  });
}

function renderDeckListRegion(listEl, snap, st) {
  if (st.deckSidebarTab === 'projects') {
    closeRowMenu({ restoreFocus: false });
  }
  const renderKey = computeDeckListRenderKey(snap, st);
  if (listEl._lastRenderKey === renderKey && listEl.childNodes.length > 0) {
    return;
  }
  listEl._lastRenderKey = renderKey;
  const prevScrollTop = listEl.scrollTop || 0;
  if (st.deckSidebarTab === 'projects') {
    reconcileProjectsTab(listEl, snap, st);
  } else {
    reconcileAccountsTab(listEl, snap, st);
  }
  listEl.scrollTop = prevScrollTop;
}

function renderDeckSidebarFooter(footer, isProjectsTab, snap) {
  const mode = isProjectsTab ? 'projects' : 'accounts';
  if (footer._renderedMode === mode) {
    return;
  }
  footer._renderedMode = mode;
  footer.innerHTML = '';
  if (isProjectsTab) {
    const addProjBtn = document.createElement('button');
    addProjBtn.type = 'button';
    addProjBtn.className = 'btn btn--sm btn--accent-soft flex-1';
    addProjBtn.id = 'deckAddProjectBtn';
    addProjBtn.innerHTML = `${ICONS.plus} Project`;
    addProjBtn.addEventListener('click', () => {
      openFormModal({
        title: 'Create Project',
        size: 'sm',
        submitLabel: 'Create Project',
        onOpenChange: overlayHook,
        renderContent: (body) => {
          body.innerHTML = `
            <div class="field-group">
              <label class="field-label" for="projNameInput">Project Name</label>
              <input class="field-input" id="projNameInput" type="text" autocomplete="off" placeholder="e.g. Launch Campaign" />
            </div>
          `;
        },
        onSubmit: async (body) => {
          const name = body.querySelector('#projNameInput').value.trim();
          await organizeApi.createProject(name);
          await refreshDeck();
        }
      });
    });
    footer.appendChild(addProjBtn);
  } else {
    const addFolderBtn = document.createElement('button');
    addFolderBtn.type = 'button';
    addFolderBtn.className = 'btn btn--sm';
    addFolderBtn.id = 'deckAddFolderBtn';
    addFolderBtn.innerHTML = `${ICONS.folder} Folder`;
    addFolderBtn.addEventListener('click', () => {
      openFormModal({
        title: 'Create Folder',
        size: 'sm',
        submitLabel: 'Create Folder',
        onOpenChange: overlayHook,
        renderContent: (body) => {
          body.innerHTML = `
            <div class="field-group">
              <label class="field-label" for="folderNameInput">Folder Name</label>
              <input class="field-input" id="folderNameInput" type="text" autocomplete="off" placeholder="e.g. Production" />
            </div>
          `;
        },
        onSubmit: async (body) => {
          const name = body.querySelector('#folderNameInput').value.trim();
          await organizeApi.createFolder(name);
          await refreshDeck();
        }
      });
    });

    const addAccBtn = document.createElement('button');
    addAccBtn.type = 'button';
    addAccBtn.className = 'btn btn--sm btn--accent-soft flex-1';
    addAccBtn.id = 'deckAddAccountBtn';
    addAccBtn.innerHTML = `${ICONS.plus} Add Account`;
    addAccBtn.addEventListener('click', () => {
      const latestSnap = getState().deckSnapshot || snap;
      openCreateAccountModal(latestSnap.folders || [], latestSnap.profiles || []);
    });

    footer.appendChild(addFolderBtn);
    footer.appendChild(addAccBtn);
  }
}

function renderDeckViewport(viewport, snap) {
  const accounts = snap.accounts || [];
  const hasAccounts = accounts.length > 0;
  const activeAccount = accounts.find((a) => a.id === snap.activeAccountId) || null;
  const activeLease = resolveActiveAccountLease(snap, activeAccount);
  const leaseBanner = formatDeckLeaseBanner(activeLease);
  const nextToolbarInset = leaseBanner ? 74 : 42;
  if (nextToolbarInset !== lastDeckToolbarInset) {
    lastDeckToolbarInset = nextToolbarInset;
    void setStageInsets({ sidebarWidth: 260, toolbarHeight: nextToolbarInset });
  }
  const vpKey = activeAccount
    ? JSON.stringify([
        activeAccount.id,
        activeAccount.name,
        Boolean(activeAccount.sleeping),
        Boolean(activeAccount.routeOpen),
        activeAccount.loadError?.errorDescription || '',
        leaseBanner?.tone || '',
        leaseBanner?.text || ''
      ])
    : hasAccounts
      ? 'unselected'
      : 'empty';
  if (viewport._lastRenderKey === vpKey && viewport.childNodes.length > 0) {
    return;
  }
  viewport._lastRenderKey = vpKey;
  viewport.innerHTML = '';

  if (leaseBanner) {
    const banner = document.createElement('div');
    banner.id = 'deckLeaseBanner';
    banner.className = `deck-lease-banner deck-lease-banner--${leaseBanner.tone}`;
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    const dot = document.createElement('span');
    dot.className =
      leaseBanner.tone === 'warn'
        ? 'status-dot status-dot--warn'
        : 'status-dot status-dot--ok';
    dot.setAttribute('aria-hidden', 'true');
    const textEl = document.createElement('span');
    textEl.className = 'deck-lease-banner-text';
    textEl.textContent = leaseBanner.text;
    banner.appendChild(dot);
    banner.appendChild(textEl);
    viewport.appendChild(banner);
  }

  const card = document.createElement('section');
  card.className = 'card empty-state';

  if (!activeAccount && !hasAccounts) {
    card.innerHTML = `
      <div class="vp-card-head vp-card-head--accent">
        ${ICONS.deck}
        <strong>Isolated Multi-Account Deck</strong>
      </div>
      <p class="vp-card-copy">
        Add your first Muse account to launch its own private browser session with built-in
        VPN protection, privacy controls, and downloads.
      </p>
      <div class="vp-card-actions">
        <button type="button" class="btn btn--primary" id="vpAddAccountBtn">Add Account</button>
        <button type="button" class="btn" id="vpOpenNetworkBtn">Open Network Drawer</button>
      </div>
    `;
    card.querySelector('#vpAddAccountBtn').addEventListener('click', () => {
      const latest = getState().deckSnapshot || snap;
      openCreateAccountModal(latest.folders || [], latest.profiles || []);
    });
    card.querySelector('#vpOpenNetworkBtn').addEventListener('click', () => {
      openNetworkDrawerModal(getState().deckSnapshot || snap);
    });
  } else if (!activeAccount) {
    card.innerHTML = `
      <div class="vp-card-head vp-card-head--accent">
        ${ICONS.deck}
        <strong>Select an account</strong>
      </div>
      <p class="vp-card-copy">
        Choose an account from the sidebar to open its private browser session, or manage
        your VPN and proxy routes.
      </p>
      <div class="vp-card-actions">
        <button type="button" class="btn btn--accent-soft" id="vpAddAccountBtn">Add Account</button>
        <button type="button" class="btn" id="vpOpenNetworkBtn">Open Network Drawer</button>
      </div>
    `;
    card.querySelector('#vpAddAccountBtn').addEventListener('click', () => {
      const latest = getState().deckSnapshot || snap;
      openCreateAccountModal(latest.folders || [], latest.profiles || []);
    });
    card.querySelector('#vpOpenNetworkBtn').addEventListener('click', () => {
      openNetworkDrawerModal(getState().deckSnapshot || snap);
    });
  } else if (activeAccount.sleeping) {
    card.innerHTML = `
      <div class="vp-card-head">
        ${ICONS.moon}
        <strong id="vpSleepTitle"></strong>
      </div>
      <p class="vp-card-copy">
        This account partition is hibernated to conserve memory.
      </p>
      <div class="vp-card-actions">
        <button type="button" class="btn btn--primary" id="vpWakeBtn">Wake Account</button>
      </div>
    `;
    card.querySelector('#vpSleepTitle').textContent = `${activeAccount.name} is sleeping`;
    card.querySelector('#vpWakeBtn').addEventListener('click', async () => {
      try {
        const next = await activateAccount(activeAccount.id, { wake: true });
        await refreshDeck(next);
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });
  } else if (!activeAccount.routeOpen) {
    card.innerHTML = `
      <div class="vp-card-head vp-card-head--err">
        ${ICONS.shield}
        <strong>Route Blocked (Fail-Closed)</strong>
      </div>
      <p class="vp-card-copy">
        Traffic for this account is blocked at a local dead-end so your real IP cannot leak.
        Connect a verified VPN or proxy profile, or explicitly opt into Direct mode.
      </p>
      <div class="vp-card-actions">
        <button type="button" class="btn btn--primary" id="vpConnectRouteBtn">Open Network Drawer</button>
        <button type="button" class="btn btn--danger-quiet" id="vpOptInDirectBtn">Opt-In Direct</button>
      </div>
    `;
    card.querySelector('#vpConnectRouteBtn').addEventListener('click', () => {
      openNetworkDrawerModal(getState().deckSnapshot || snap);
    });
    card.querySelector('#vpOptInDirectBtn').addEventListener('click', () => {
      openConfirmModal({
        title: 'Opt-In Direct Connection',
        body: `Allow "${activeAccount.name}" to bypass VPN/proxy and connect directly with your real IP?`,
        confirmLabel: 'Use Direct',
        danger: true,
        onOpenChange: overlayHook,
        onConfirm: async () => {
          await networkApi.connectAccountDirect(activeAccount.id);
          showToast(`${activeAccount.name} switched to Direct mode.`, 'warn');
          await refreshDeck();
        }
      });
    });
  } else if (activeAccount.loadError) {
    card.innerHTML = `
      <div class="vp-card-head vp-card-head--err">
        ${ICONS.shield}
        <strong>Failed to load Muse</strong>
      </div>
      <p class="vp-card-copy" id="vpLoadErrorDetail"></p>
      <div class="vp-card-actions">
        <button type="button" class="btn btn--primary" id="vpRetryLoadBtn">Retry Load</button>
        <button type="button" class="btn" id="vpOpenNetworkBtn">Open Network Drawer</button>
      </div>
    `;
    card.querySelector('#vpLoadErrorDetail').textContent =
      activeAccount.loadError.errorDescription || 'The page could not be loaded over the active route.';
    card.querySelector('#vpRetryLoadBtn').addEventListener('click', async () => {
      try {
        await navigateAccount(activeAccount.id, 'reload');
      } catch (err) {
        showToast(formatIpcError(err), 'err');
      }
    });
    card.querySelector('#vpOpenNetworkBtn').addEventListener('click', () => {
      openNetworkDrawerModal(getState().deckSnapshot || snap);
    });
  } else {
    card.innerHTML = `
      <div class="vp-card-head vp-card-head--ok">
        ${ICONS.globe}
        <strong id="vpReadyTitle"></strong>
      </div>
      <p class="vp-card-copy">
        Verified route active. This isolated Muse session displays here and pauses
        automatically whenever a modal, drawer, or another page opens.
      </p>
    `;
    card.querySelector('#vpReadyTitle').textContent = `${activeAccount.name} active`;
  }

  viewport.appendChild(card);
}

function updateDeckToolbarState(snap) {
  const activeAccount = (snap.accounts || []).find((a) => a.id === snap.activeAccountId) || null;
  const zoomPct = Math.round(((activeAccount?.zoomFactor ?? 1.0) || 1.0) * 100);
  const pendingCount = (snap.pendingDecisions || []).length;
  const viewActive = Boolean(activeAccount && !activeAccount.sleeping && activeAccount.routeOpen);

  const urlBar = document.getElementById('tbUrlBar');
  if (urlBar) {
    urlBar.textContent = snap.navigation?.url || activeAccount?.lastUrl || 'https://muse.ai/';
  }
  const backBtn = document.getElementById('tbBackBtn');
  if (backBtn) {
    backBtn.disabled = !viewActive || !snap.navigation?.canGoBack;
  }
  const fwdBtn = document.getElementById('tbForwardBtn');
  if (fwdBtn) {
    fwdBtn.disabled = !viewActive || !snap.navigation?.canGoForward;
  }
  const reloadBtn = document.getElementById('tbReloadBtn');
  if (reloadBtn) {
    reloadBtn.disabled = !viewActive;
  }
  const zoomOutBtn = document.getElementById('tbZoomOutBtn');
  if (zoomOutBtn) {
    zoomOutBtn.disabled = !viewActive || Boolean(activeAccount?.loadError);
  }
  const zoomResetBtn = document.getElementById('tbZoomResetBtn');
  if (zoomResetBtn) {
    zoomResetBtn.disabled = !viewActive || Boolean(activeAccount?.loadError);
    zoomResetBtn.textContent = `${zoomPct}%`;
  }
  const zoomInBtn = document.getElementById('tbZoomInBtn');
  if (zoomInBtn) {
    zoomInBtn.disabled = !viewActive || Boolean(activeAccount?.loadError);
  }
  const inboxBtn = document.getElementById('tbInboxBtn');
  if (inboxBtn) {
    if (inboxBtn._lastCount !== pendingCount) {
      inboxBtn._lastCount = pendingCount;
      renderInboxButton(inboxBtn, pendingCount);
    }
  }
}

function renderInboxButton(btn, pendingCount) {
  const count = Number(pendingCount) || 0;
  btn.className = count > 0 ? 'deck-inbox-btn has-pending' : 'deck-inbox-btn';
  const label = count > 0 ? `Decision Inbox (${count} pending)` : 'Decision Inbox';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.innerHTML =
    count > 0
      ? `${ICONS.inbox}<span class="deck-inbox-badge">${count}</span>`
      : ICONS.inbox;
}

export function patchDeckRouteCard(routeGlobal) {
  const dotEl = document.getElementById('deckRouteDot');
  const titleEl = document.getElementById('deckRouteTitle');
  const metaEl = document.getElementById('deckRouteMeta');
  if (!dotEl && !titleEl) {
    return false;
  }
  const routeMeta = globalPhaseMeta(routeGlobal);
  if (dotEl) {
    dotEl.className = routeMeta.dot;
  }
  if (titleEl) {
    titleEl.textContent = routeMeta.title;
    titleEl.title = routeMeta.title;
  }
  if (metaEl) {
    metaEl.textContent = routeMeta.meta;
    metaEl.title = routeMeta.fullMeta;
  }
  return true;
}

export function patchDeckLive(snapInput, stateInput) {
  const layout = document.getElementById('deckLayout');
  if (!layout) {
    return false;
  }
  const st = stateInput || getState();
  const snap = snapInput || st.deckSnapshot || {
    accounts: [],
    activeAccountId: null,
    navigation: null,
    folders: [],
    projects: [],
    pendingDecisions: [],
    autoApproveLogs: [],
    routeGlobal: { phase: 'off', label: 'Blocked', error: null },
    profiles: []
  };

  patchDeckRouteCard(snap.routeGlobal);

  const listEl = document.getElementById('deckListRegion');
  if (listEl) {
    renderDeckListRegion(listEl, snap, st);
  }

  const nextActiveId = snap.activeAccountId || null;
  if (nextActiveId && nextActiveId !== lastScrolledActiveAccountId) {
    lastScrolledActiveAccountId = nextActiveId;
    scrollActiveAccountIntoView(nextActiveId);
  } else if (!nextActiveId) {
    lastScrolledActiveAccountId = null;
  }

  updateDeckToolbarState(snap);

  const viewport = document.getElementById('deckViewport');
  if (viewport) {
    renderDeckViewport(viewport, snap);
  }
  return true;
}

export function renderDeckPage(container, stateInput) {
  const st = stateInput || getState();
  const snap = st.deckSnapshot || {
    accounts: [],
    activeAccountId: null,
    navigation: null,
    folders: [],
    projects: [],
    pendingDecisions: [],
    autoApproveLogs: [],
    routeGlobal: { phase: 'off', label: 'Blocked', error: null },
    profiles: []
  };

  lastDeckToolbarInset = 42;
  lastScrolledActiveAccountId = snap.activeAccountId || null;
  void setStageInsets({ sidebarWidth: 260, toolbarHeight: 42 });

  const layout = document.createElement('div');
  layout.className = 'deck-layout';
  layout.id = 'deckLayout';

  // Left sidebar (260px)
  const sidebar = document.createElement('aside');
  sidebar.className = 'deck-sidebar';
  const deckHeading = document.createElement('h1');
  deckHeading.className = 'sr-only';
  deckHeading.textContent = 'Deck';
  sidebar.appendChild(deckHeading);

  const routeMeta = globalPhaseMeta(snap.routeGlobal);
  const routeCard = document.createElement('div');
  routeCard.className = 'deck-route-card';
  routeCard.innerHTML = `
    <div class="deck-route-top">
      <div class="deck-route-title">
        <span class="${routeMeta.dot}" id="deckRouteDot" aria-hidden="true"></span>
        <span class="deck-route-title-text" id="deckRouteTitle"></span>
      </div>
      <button type="button" class="btn btn--sm" id="deckOpenNetworkBtn">Network</button>
    </div>
    <div class="deck-route-meta" id="deckRouteMeta"></div>
  `;
  const routeTitleNode = routeCard.querySelector('#deckRouteTitle');
  routeTitleNode.textContent = routeMeta.title;
  routeTitleNode.title = routeMeta.title;
  const metaNode = routeCard.querySelector('#deckRouteMeta');
  metaNode.textContent = routeMeta.meta;
  metaNode.title = routeMeta.fullMeta;
  routeCard.querySelector('#deckOpenNetworkBtn').addEventListener('click', () => {
    openNetworkDrawerModal(getState().deckSnapshot || snap);
  });
  sidebar.appendChild(routeCard);

  const isProjectsTab = st.deckSidebarTab === 'projects';
  const searchPlaceholder = isProjectsTab ? 'Search projects & notes' : 'Search accounts';
  const searchAriaLabel = isProjectsTab ? 'Search projects and notes' : 'Search accounts';
  const controls = document.createElement('div');
  controls.className = 'deck-controls';
  controls.innerHTML = `
    <div class="deck-search-wrap">
      <span class="deck-search-icon" aria-hidden="true">${ICONS.search}</span>
      <input type="text" class="field-input deck-search-input" id="deckSearchInput" aria-label="${searchAriaLabel}" autocomplete="off" spellcheck="false" placeholder="${searchPlaceholder}" />
    </div>
    <div class="deck-tabs">
      <div class="rj-segment-group" role="tablist" aria-label="Deck view">
        <button type="button" role="tab" class="rj-segment-btn ${!isProjectsTab ? 'active is-active' : ''}" id="deckTabAccounts" aria-controls="deckListRegion" aria-selected="${!isProjectsTab ? 'true' : 'false'}" tabindex="${!isProjectsTab ? '0' : '-1'}">Accounts</button>
        <button type="button" role="tab" class="rj-segment-btn ${isProjectsTab ? 'active is-active' : ''}" id="deckTabProjects" aria-controls="deckListRegion" aria-selected="${isProjectsTab ? 'true' : 'false'}" tabindex="${isProjectsTab ? '0' : '-1'}">Projects</button>
      </div>
    </div>
    <div class="deck-filter-row" id="deckFilterRow">
      <button type="button" class="pill-tab ${st.deckFilter === 'all' ? 'is-active' : ''}" data-filter="all" aria-pressed="${st.deckFilter === 'all' ? 'true' : 'false'}">All</button>
      <button type="button" class="pill-tab ${st.deckFilter === 'active' ? 'is-active' : ''}" data-filter="active" aria-pressed="${st.deckFilter === 'active' ? 'true' : 'false'}">On</button>
      <button type="button" class="pill-tab ${st.deckFilter === 'sleeping' ? 'is-active' : ''}" data-filter="sleeping" aria-pressed="${st.deckFilter === 'sleeping' ? 'true' : 'false'}">Sleep</button>
      <button type="button" class="pill-tab ${st.deckFilter === 'pinned' ? 'is-active' : ''}" data-filter="pinned" aria-pressed="${st.deckFilter === 'pinned' ? 'true' : 'false'}">Pin</button>
    </div>
  `;
  const searchInput = controls.querySelector('#deckSearchInput');
  searchInput.value = st.deckSearch || '';
  searchInput.addEventListener('input', () => {
    setState({ deckSearch: searchInput.value });
    const listRegion = document.getElementById('deckListRegion');
    const latest = getState();
    if (listRegion) {
      renderDeckListRegion(listRegion, latest.deckSnapshot || snap, latest);
    }
  });

  const accTabBtn = controls.querySelector('#deckTabAccounts');
  const projTabBtn = controls.querySelector('#deckTabProjects');
  const filterRow = controls.querySelector('#deckFilterRow');
  const listEl = document.createElement('div');
  listEl.className = 'deck-list';
  listEl.id = 'deckListRegion';
  const footer = document.createElement('div');
  footer.className = 'deck-sidebar-footer';

  const switchDeckTab = (nextTab) => {
    const current = getState();
    if ((current.deckSidebarTab || 'accounts') === nextTab) {
      return;
    }
    closeRowMenu({ restoreFocus: false });
    const nextIsProjects = nextTab === 'projects';
    setState({ deckSidebarTab: nextTab });
    accTabBtn.classList.toggle('active', !nextIsProjects);
    accTabBtn.classList.toggle('is-active', !nextIsProjects);
    accTabBtn.setAttribute('aria-selected', nextIsProjects ? 'false' : 'true');
    accTabBtn.setAttribute('tabindex', nextIsProjects ? '-1' : '0');
    projTabBtn.classList.toggle('active', nextIsProjects);
    projTabBtn.classList.toggle('is-active', nextIsProjects);
    projTabBtn.setAttribute('aria-selected', nextIsProjects ? 'true' : 'false');
    projTabBtn.setAttribute('tabindex', nextIsProjects ? '0' : '-1');
    filterRow.hidden = nextIsProjects;
    searchInput.placeholder = nextIsProjects ? 'Search projects & notes' : 'Search accounts';
    searchInput.setAttribute(
      'aria-label',
      nextIsProjects ? 'Search projects and notes' : 'Search accounts'
    );
    const latest = getState();
    renderDeckListRegion(listEl, latest.deckSnapshot || snap, latest);
    renderDeckSidebarFooter(footer, nextIsProjects, latest.deckSnapshot || snap);
  };

  accTabBtn.addEventListener('click', () => switchDeckTab('accounts'));
  projTabBtn.addEventListener('click', () => switchDeckTab('projects'));
  const deckTabButtons = [accTabBtn, projTabBtn];
  deckTabButtons.forEach((tBtn, idx) => {
    tBtn.addEventListener('keydown', (event) => {
      let nextIdx = -1;
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % deckTabButtons.length;
      else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + deckTabButtons.length) % deckTabButtons.length;
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = deckTabButtons.length - 1;
      if (nextIdx !== -1) {
        event.preventDefault?.();
        deckTabButtons[nextIdx]?.focus?.();
        switchDeckTab(nextIdx === 0 ? 'accounts' : 'projects');
      }
    });
  });

  for (const btn of controls.querySelectorAll('[data-filter]')) {
    btn.addEventListener('click', () => {
      const nextFilter = btn.getAttribute('data-filter') || 'all';
      setState({ deckFilter: nextFilter });
      for (const peer of controls.querySelectorAll('[data-filter]')) {
        const active = peer.getAttribute('data-filter') === nextFilter;
        peer.classList.toggle('is-active', active);
        peer.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      const latest = getState();
      renderDeckListRegion(listEl, latest.deckSnapshot || snap, latest);
    });
  }
  if (isProjectsTab) {
    filterRow.hidden = true;
  }
  sidebar.appendChild(controls);

  renderDeckListRegion(listEl, snap, st);
  sidebar.appendChild(listEl);

  renderDeckSidebarFooter(footer, isProjectsTab, snap);
  sidebar.appendChild(footer);

  // Right stage column (42px toolbar + WebContentsView viewport underlay)
  const mainCol = document.createElement('div');
  mainCol.className = 'deck-main';

  const activeAccount = (snap.accounts || []).find((a) => a.id === snap.activeAccountId) || null;
  const zoomPct = Math.round(((activeAccount?.zoomFactor ?? 1.0) || 1.0) * 100);
  const pendingCount = (snap.pendingDecisions || []).length;
  const viewActive = Boolean(activeAccount && !activeAccount.sleeping && activeAccount.routeOpen);

  const toolbar = document.createElement('div');
  toolbar.className = 'deck-toolbar';
  toolbar.innerHTML = `
    <button type="button" class="btn btn--ghost btn--icon" id="tbBackBtn" title="Back" aria-label="Go back">${ICONS.arrowLeft}</button>
    <button type="button" class="btn btn--ghost btn--icon" id="tbForwardBtn" title="Forward" aria-label="Go forward">${ICONS.arrowRight}</button>
    <button type="button" class="btn btn--ghost btn--icon" id="tbReloadBtn" title="Reload" aria-label="Reload page">${ICONS.reload}</button>
    <div class="deck-url-bar" id="tbUrlBar"></div>
    <div class="deck-zoom-bar" role="group" aria-label="Page zoom">
      <button type="button" class="deck-zoom-btn" id="tbZoomOutBtn" title="Zoom out" aria-label="Zoom out">${ICONS.minus}</button>
      <button type="button" class="deck-zoom-btn deck-zoom-btn--reset" id="tbZoomResetBtn" title="Reset zoom">${zoomPct}%</button>
      <button type="button" class="deck-zoom-btn" id="tbZoomInBtn" title="Zoom in" aria-label="Zoom in">${ICONS.plus}</button>
    </div>
    <button type="button" class="deck-inbox-btn" id="tbInboxBtn"></button>
  `;
  const initInboxBtn = toolbar.querySelector('#tbInboxBtn');
  initInboxBtn._lastCount = pendingCount;
  renderInboxButton(initInboxBtn, pendingCount);
  toolbar.querySelector('#tbUrlBar').textContent =
    snap.navigation?.url || activeAccount?.lastUrl || 'https://muse.ai/';

  toolbar.querySelector('#tbBackBtn').disabled = !viewActive || !snap.navigation?.canGoBack;
  toolbar.querySelector('#tbForwardBtn').disabled = !viewActive || !snap.navigation?.canGoForward;
  toolbar.querySelector('#tbReloadBtn').disabled = !viewActive;
  toolbar.querySelector('#tbZoomOutBtn').disabled = !viewActive || Boolean(activeAccount?.loadError);
  toolbar.querySelector('#tbZoomResetBtn').disabled = !viewActive || Boolean(activeAccount?.loadError);
  toolbar.querySelector('#tbZoomInBtn').disabled = !viewActive || Boolean(activeAccount?.loadError);

  toolbar.querySelector('#tbBackBtn').addEventListener('click', () => {
    const curSnap = getState().deckSnapshot || snap;
    if (curSnap.activeAccountId) {
      void navigateAccount(curSnap.activeAccountId, 'back');
    }
  });
  toolbar.querySelector('#tbForwardBtn').addEventListener('click', () => {
    const curSnap = getState().deckSnapshot || snap;
    if (curSnap.activeAccountId) {
      void navigateAccount(curSnap.activeAccountId, 'forward');
    }
  });
  toolbar.querySelector('#tbReloadBtn').addEventListener('click', () => {
    const curSnap = getState().deckSnapshot || snap;
    if (curSnap.activeAccountId) {
      void navigateAccount(curSnap.activeAccountId, 'reload');
    }
  });
  toolbar.querySelector('#tbZoomOutBtn').addEventListener('click', async () => {
    const curSnap = getState().deckSnapshot || snap;
    if (curSnap.activeAccountId) {
      await zoomAccount(curSnap.activeAccountId, 'out');
      await refreshDeck();
    }
  });
  toolbar.querySelector('#tbZoomResetBtn').addEventListener('click', async () => {
    const curSnap = getState().deckSnapshot || snap;
    if (curSnap.activeAccountId) {
      await zoomAccount(curSnap.activeAccountId, 'reset');
      await refreshDeck();
    }
  });
  toolbar.querySelector('#tbZoomInBtn').addEventListener('click', async () => {
    const curSnap = getState().deckSnapshot || snap;
    if (curSnap.activeAccountId) {
      await zoomAccount(curSnap.activeAccountId, 'in');
      await refreshDeck();
    }
  });
  toolbar.querySelector('#tbInboxBtn').addEventListener('click', () => {
    openDecisionInboxModal(getState().deckSnapshot || snap);
  });
  mainCol.appendChild(toolbar);

  const viewport = document.createElement('div');
  viewport.className = 'deck-viewport';
  viewport.id = 'deckViewport';
  renderDeckViewport(viewport, snap);
  mainCol.appendChild(viewport);

  layout.appendChild(sidebar);
  layout.appendChild(mainCol);
  container.appendChild(layout);

  return () => {
    closeRowMenu({ restoreFocus: false });
  };
}
