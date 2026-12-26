import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import { showToast } from '../components/toast.js';
import { setModalOverlayDelta, rerenderCurrentRoute } from '../router.js';
import {
  activateAccount,
  autoApproveApi,
  createAccount,
  deleteAccount,
  fetchDeckSnapshot,
  navigateAccount,
  networkApi,
  organizeApi,
  setStageInsets,
  sleepAccount,
  updateAccount,
  zoomAccount
} from '../services/ipc_bridge.js';
import { getState, setState } from '../state.js';

function overlayHook(open) {
  void setModalOverlayDelta(open ? 1 : -1);
}

function escapeText(value) {
  return String(value ?? '');
}

function radarDotClass(status) {
  if (status === 'working') {
    return 'status-dot status-dot--warn';
  }
  if (status === 'done' || status === 'idle') {
    return 'status-dot status-dot--ok';
  }
  if (status === 'stuck' || status === 'waiting-approval') {
    return 'status-dot status-dot--err';
  }
  return 'status-dot status-dot--idle';
}

function routeBadgeInfo(account, globalPhase) {
  if (account.routeMode === 'direct') {
    return { label: 'Direct', cls: account.routeOpen ? 'badge badge--warn' : 'badge badge--err' };
  }
  if (account.routeMode === 'account_proxy') {
    return {
      label: account.routeProfileLabel || 'Proxy',
      cls: account.routeOpen ? 'badge badge--ok' : 'badge badge--err'
    };
  }
  return {
    label: 'WG Global',
    cls: globalPhase === 'connected' ? 'badge badge--ok' : 'badge badge--err'
  };
}

function globalPhaseMeta(routeGlobal) {
  const phase = routeGlobal?.phase || 'off';
  if (phase === 'connected') {
    const exitText = routeGlobal?.exitIp ? `Exit ${routeGlobal.exitIp}` : 'Verified route';
    return {
      dot: 'status-dot status-dot--ok',
      title: routeGlobal?.countryHint
        ? `VPN: ${routeGlobal.countryHint} (${routeGlobal.label})`
        : `VPN: ${routeGlobal?.label || 'Connected'}`,
      meta: exitText,
      fullMeta: exitText
    };
  }
  if (phase === 'connecting') {
    return {
      dot: 'status-dot status-dot--warn',
      title: `Connecting: ${routeGlobal?.label || 'Route'}`,
      meta: 'Verifying exit IP...',
      fullMeta: 'Verifying exit IP...'
    };
  }
  const full = routeGlobal?.error || 'Fail-closed until a VPN/proxy is verified';
  const concise = routeGlobal?.error || 'Fail-closed until VPN/proxy verified';
  return {
    dot: 'status-dot status-dot--err',
    title: 'Route: Blocked',
    meta: concise,
    fullMeta: full
  };
}

function radarBadgeClass(status) {
  if (status === 'working') {
    return 'badge badge--warn';
  }
  if (status === 'stuck' || status === 'waiting-approval') {
    return 'badge badge--err';
  }
  if (status === 'done' || status === 'idle') {
    return 'badge badge--ok';
  }
  return 'badge badge--accent';
}

function accountStateBadge(account) {
  if (account.sleeping) {
    return { cls: 'badge', text: 'Sleep' };
  }
  if (!account.routeOpen) {
    return { cls: 'badge badge--err', text: 'Blocked' };
  }
  if (account.radarStatus && account.radarStatus !== 'unknown') {
    return { cls: radarBadgeClass(account.radarStatus), text: account.radarStatus };
  }
  return { cls: 'badge badge--accent', text: 'Ready' };
}

function accountDotClass(account) {
  if (account.sleeping) {
    return 'status-dot status-dot--idle';
  }
  if (!account.routeOpen) {
    return 'status-dot status-dot--err';
  }
  return radarDotClass(account.radarStatus);
}

async function refreshDeck(snapshot) {
  const next = snapshot || (await fetchDeckSnapshot());
  setState({ deckSnapshot: next });
  if (!patchDeckLive(next, getState())) {
    rerenderCurrentRoute();
  }
}

export function openNetworkDrawerModal(snapshotInput) {
  const snap = snapshotInput || getState().deckSnapshot || { profiles: [], routeGlobal: null };
  const profiles = snap.profiles || [];
  const routeGlobal = snap.routeGlobal || { phase: 'off', label: 'Blocked', error: null };

  openFormModal({
    title: 'Network Route Drawer',
    size: 'lg',
    onOpenChange: overlayHook,
    renderContent: (body, close) => {
      const statusCard = document.createElement('div');
      statusCard.className = 'inbox-item';
      const meta = globalPhaseMeta(routeGlobal);
      statusCard.innerHTML = `
        <div class="deck-route-top">
          <div class="deck-route-title">
            <span class="${meta.dot}"></span>
            <span id="drawerGlobalTitle"></span>
          </div>
          <span class="badge ${routeGlobal.phase === 'connected' ? 'badge--ok' : 'badge--err'}">${escapeText(routeGlobal.phase || 'off')}</span>
        </div>
        <div class="field-hint" id="drawerGlobalMeta"></div>
      `;
      statusCard.querySelector('#drawerGlobalTitle').textContent = meta.title;
      statusCard.querySelector('#drawerGlobalMeta').textContent = meta.fullMeta;

      if (routeGlobal.phase === 'connected' || routeGlobal.phase === 'connecting') {
        const discBtn = document.createElement('button');
        discBtn.type = 'button';
        discBtn.className = 'btn btn--danger btn--sm';
        discBtn.id = 'drawerDisconnectBtn';
        discBtn.textContent = 'Disconnect (Fail-Closed Block)';
        discBtn.addEventListener('click', async () => {
          await networkApi.disconnectGlobal();
          showToast('Global route disconnected and blocked.', 'warn');
          close();
          await refreshDeck();
        });
        statusCard.appendChild(discBtn);
      }
      body.appendChild(statusCard);

      const listLabel = document.createElement('div');
      listLabel.className = 'field-label';
      listLabel.textContent = `Saved Profiles (${profiles.length})`;
      body.appendChild(listLabel);

      if (profiles.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'field-hint';
        empty.textContent =
          'No VPN or proxy profiles imported yet. Use Quick Import below or open Settings to add WireGuard, Xray, SSH, SOCKS5, or HTTP profiles.';
        body.appendChild(empty);
      } else {
        const list = document.createElement('div');
        list.className = 'profile-list';
        for (const prof of profiles) {
          const row = document.createElement('div');
          row.className = 'profile-row';
          row.innerHTML = `
            <div class="profile-row-info">
              <div class="profile-row-name"></div>
              <div class="profile-row-meta"></div>
            </div>
            <div class="profile-row-actions">
              <button type="button" class="btn btn--primary btn--sm" data-connect="${escapeText(prof.id)}">Connect Global</button>
            </div>
          `;
          row.querySelector('.profile-row-name').textContent = prof.label;
          row.querySelector('.profile-row-meta').textContent = `${prof.kind.toUpperCase()} - ${prof.host}:${prof.port}${prof.country_hint ? ` (${prof.country_hint})` : ''}`;
          row.querySelector('[data-connect]').addEventListener('click', async () => {
            try {
              const res = await networkApi.connectGlobal(prof.id);
              showToast(
                res?.phase === 'connected' ? `Connected: ${prof.label}` : `Blocked: ${res?.error || 'Verification failed'}`,
                res?.phase === 'connected' ? 'ok' : 'err'
              );
              close();
              await refreshDeck();
            } catch (err) {
              showToast(String(err?.message || err), 'err');
            }
          });
          list.appendChild(row);
        }
        body.appendChild(list);
      }

      const quickExpandedDefault = profiles.length === 0;
      const quickCard = document.createElement('div');
      quickCard.className = 'drawer-quick-card mt-sm';
      quickCard.innerHTML = `
        <div class="drawer-quick-header">
          <span class="field-label">Quick Import WireGuard (.conf)</span>
          <button type="button" class="btn btn--ghost btn--sm" id="drawerQuickImportToggleBtn" aria-expanded="${quickExpandedDefault ? 'true' : 'false'}">
            ${quickExpandedDefault ? 'Hide' : 'Show'}
          </button>
        </div>
        <div class="drawer-quick-body" id="drawerQuickImportBody"${quickExpandedDefault ? '' : ' hidden'}>
          <div class="field-row">
            <div class="field-group">
              <label class="field-label" for="drawerWgLabel">Label</label>
              <input class="field-input" id="drawerWgLabel" type="text" placeholder="SG WireGuard" />
            </div>
            <div class="field-group">
              <label class="field-label" for="drawerWgCountry">Country Hint</label>
              <input class="field-input" id="drawerWgCountry" type="text" placeholder="SG" />
            </div>
          </div>
          <div class="field-group">
            <div class="field-label-row">
              <label class="field-label" for="drawerWgConf">Config Body</label>
              <button type="button" class="btn btn--sm" id="drawerPickWgBtn">${ICONS.file} Load .conf File</button>
            </div>
            <textarea class="field-textarea" id="drawerWgConf" placeholder="[Interface]\nPrivateKey = ...\n[Peer]\nPublicKey = ...\nEndpoint = ..."></textarea>
          </div>
          <div class="drawer-quick-actions">
            <span class="field-hint">Stored strictly inside the OS-encrypted vault.</span>
            <button type="button" class="btn btn--primary btn--sm" id="drawerImportWgBtn">Save WireGuard Profile</button>
          </div>
        </div>
      `;
      const toggleBtn = quickCard.querySelector('#drawerQuickImportToggleBtn');
      const quickBody = quickCard.querySelector('#drawerQuickImportBody');
      toggleBtn.addEventListener('click', () => {
        const nextHidden = !quickBody.hidden;
        quickBody.hidden = nextHidden;
        toggleBtn.textContent = nextHidden ? 'Show' : 'Hide';
        toggleBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
      });
      quickCard.querySelector('#drawerPickWgBtn').addEventListener('click', async () => {
        try {
          const picked = await networkApi.pickWireguardFile();
          if (!picked || picked.canceled) {
            return;
          }
          quickCard.querySelector('#drawerWgConf').value = picked.content || '';
          const labelInput = quickCard.querySelector('#drawerWgLabel');
          if (!labelInput.value.trim() && picked.suggestedLabel) {
            labelInput.value = picked.suggestedLabel;
          }
          showToast(`Loaded ${picked.fileName}.`, 'ok');
        } catch (err) {
          showToast(String(err?.message || err), 'err');
        }
      });
      quickCard.querySelector('#drawerImportWgBtn').addEventListener('click', async () => {
        try {
          const label = quickCard.querySelector('#drawerWgLabel').value.trim();
          const countryHint = quickCard.querySelector('#drawerWgCountry').value.trim();
          const confText = quickCard.querySelector('#drawerWgConf').value;
          await networkApi.importWireguard({ label, countryHint, confText });
          showToast('WireGuard profile saved to encrypted vault.', 'ok');
          close();
          await refreshDeck();
        } catch (err) {
          showToast(String(err?.message || err), 'err');
        }
      });
      body.appendChild(quickCard);
    }
  });
}

function openCreateAccountModal(folders, profiles) {
  openFormModal({
    title: 'Add Muse Account',
    size: 'md',
    submitLabel: 'Create Account',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      body.innerHTML = `
        <div class="field-group">
          <label class="field-label" for="accNameInput">Account Name</label>
          <input class="field-input" id="accNameInput" type="text" placeholder="@scriptwriter" />
        </div>
        <div class="field-group">
          <label class="field-label" for="accEmailInput">Email (Optional, autofill hint)</label>
          <input class="field-input" id="accEmailInput" type="email" placeholder="you@example.com" />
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
        <div class="field-group">
          <label class="field-label" for="accProfileSelect">Per-Account Profile (Optional)</label>
          <select class="field-select rj-select" id="accProfileSelect">
            <option value="">None</option>
          </select>
        </div>
      `;
      const folderSel = body.querySelector('#accFolderSelect');
      for (const f of folders) {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = f.name;
        folderSel.appendChild(opt);
      }
      const profSel = body.querySelector('#accProfileSelect');
      for (const p of profiles) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `${p.label} (${p.kind})`;
        profSel.appendChild(opt);
      }
      CustomSelect.initAll(body, { onOpenChange: overlayHook });
    },
    onSubmit: async (body) => {
      const name = body.querySelector('#accNameInput').value.trim();
      if (!name) {
        throw new Error('Enter an account name.');
      }
      const email = body.querySelector('#accEmailInput').value.trim() || null;
      const folderId = body.querySelector('#accFolderSelect').value || null;
      const routeMode = body.querySelector('#accRouteModeSelect').value || 'global_vpn';
      const routeProfileId = body.querySelector('#accProfileSelect').value || null;
      const next = await createAccount({ name, email, folderId, routeMode, routeProfileId });
      showToast(`Created account ${name}.`, 'ok');
      await refreshDeck(next);
    }
  });
}

function openAccountOptionsModal(account, folders, profiles) {
  openFormModal({
    title: `Account Options: ${account.name}`,
    size: 'md',
    submitLabel: 'Save Changes',
    onOpenChange: overlayHook,
    renderContent: (body, close) => {
      body.innerHTML = `
        <div class="field-group">
          <label class="field-label" for="editAccName">Name</label>
          <input class="field-input" id="editAccName" type="text" />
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
        <div class="field-group">
          <label class="field-label" for="editAccProfile">Per-Account Profile</label>
          <select class="field-select rj-select" id="editAccProfile">
            <option value="">None</option>
          </select>
        </div>
        <div class="inline-actions mt-sm">
          <button type="button" class="btn btn--sm" id="applyRouteNowBtn">Apply Route Now</button>
          <button type="button" class="btn btn--danger btn--sm" id="deleteAccBtn">Delete Account</button>
        </div>
      `;
      body.querySelector('#editAccName').value = account.name;
      const folderSel = body.querySelector('#editAccFolder');
      for (const f of folders) {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = f.name;
        folderSel.appendChild(opt);
      }
      folderSel.value = account.folderId || '';

      const modeSel = body.querySelector('#editAccRouteMode');
      modeSel.value = account.routeMode || 'global_vpn';

      const profSel = body.querySelector('#editAccProfile');
      for (const p of profiles) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `${p.label} (${p.kind})`;
        profSel.appendChild(opt);
      }
      profSel.value = account.routeProfileId || '';

      CustomSelect.initAll(body, { onOpenChange: overlayHook });

      body.querySelector('#applyRouteNowBtn').addEventListener('click', async () => {
        try {
          const mode = modeSel.value;
          if (mode === 'direct') {
            await networkApi.connectAccountDirect(account.id);
            showToast(`${account.name} switched to Direct (opt-in).`, 'warn');
          } else if (mode === 'account_proxy') {
            const profileId = profSel.value;
            if (!profileId) {
              throw new Error('Select a per-account profile first.');
            }
            const res = await networkApi.connectAccount(account.id, profileId);
            showToast(
              res?.phase === 'connected' ? 'Account proxy connected.' : `Blocked: ${res?.error || 'Failed'}`,
              res?.phase === 'connected' ? 'ok' : 'err'
            );
          } else {
            await networkApi.useGlobalForAccount(account.id);
            showToast(`${account.name} linked to Global VPN.`, 'ok');
          }
          close();
          await refreshDeck();
        } catch (err) {
          showToast(String(err?.message || err), 'err');
        }
      });

      body.querySelector('#deleteAccBtn').addEventListener('click', () => {
        close({ immediate: true });
        openConfirmModal({
          title: 'Delete Account',
          body: `Remove "${account.name}" from the Deck? Local browser cookies remain isolated in its partition.`,
          confirmLabel: 'Delete',
          danger: true,
          onOpenChange: overlayHook,
          onConfirm: async () => {
            const next = await deleteAccount(account.id);
            showToast(`Removed ${account.name}.`, 'warn');
            await refreshDeck(next);
          }
        });
      });
    },
    onSubmit: async (body) => {
      const name = body.querySelector('#editAccName').value.trim();
      const folderId = body.querySelector('#editAccFolder').value || null;
      const routeMode = body.querySelector('#editAccRouteMode').value;
      const routeProfileId = body.querySelector('#editAccProfile').value || null;
      const next = await updateAccount(account.id, { name, folderId, routeMode, routeProfileId });
      showToast('Account updated.', 'ok');
      await refreshDeck(next);
    }
  });
}

function openDecisionInboxModal(snapshot) {
  const pending = snapshot.pendingDecisions || [];
  const logs = snapshot.autoApproveLogs || [];
  const activeId = snapshot.activeAccountId;
  const activeCfg = snapshot.autoApproveConfig || {
    enabled: false,
    smart: false,
    warned: false,
    trustedSites: [],
    trustedCategories: [],
    trustedChats: []
  };

  openFormModal({
    title: 'Decision Inbox & Auto-Approve',
    size: 'lg',
    onOpenChange: overlayHook,
    renderContent: (body, close) => {
      const notice = document.createElement('div');
      notice.className = 'notice-banner';
      notice.textContent =
        'U-02 [UNVERIFIED]: Live muse.ai approval-card selectors are heuristic. Auto-approve stays strictly opt-in, off by default, and always blocks checkout, payment, and destructive keywords.';
      body.appendChild(notice);

      if (activeId) {
        const cfgCard = document.createElement('div');
        cfgCard.className = 'inbox-item';
        cfgCard.innerHTML = `
          <label class="toggle-row rc-settings-row-clickable">
            <span>Enable Auto-Approve for active account</span>
            <span class="rj-switch"><input type="checkbox" id="aaEnabledChk" /><span class="rj-switch-track"></span></span>
          </label>
          <label class="toggle-row rc-settings-row-clickable">
            <span>Low-risk Smart Mode</span>
            <span class="rj-switch"><input type="checkbox" id="aaSmartChk" /><span class="rj-switch-track"></span></span>
          </label>
          <label class="toggle-row rc-settings-row-clickable">
            <span>I understand the heuristic selector warning</span>
            <input type="checkbox" class="rj-checkbox" id="aaWarnedChk" />
          </label>
          <div class="inline-actions mt-sm">
            <button type="button" class="btn btn--primary btn--sm" id="aaSaveBtn">Save Auto-Approve Rules</button>
          </div>
        `;
        cfgCard.querySelector('#aaEnabledChk').checked = Boolean(activeCfg.enabled);
        cfgCard.querySelector('#aaSmartChk').checked = Boolean(activeCfg.smart);
        cfgCard.querySelector('#aaWarnedChk').checked = Boolean(activeCfg.warned);
        cfgCard.querySelector('#aaSaveBtn').addEventListener('click', async () => {
          try {
            const nextCfg = {
              ...activeCfg,
              enabled: cfgCard.querySelector('#aaEnabledChk').checked,
              smart: cfgCard.querySelector('#aaSmartChk').checked,
              warned: cfgCard.querySelector('#aaWarnedChk').checked
            };
            if (nextCfg.enabled && !nextCfg.warned) {
              throw new Error('Acknowledge the heuristic selector warning before enabling auto-approve.');
            }
            await autoApproveApi.saveConfig(activeId, nextCfg);
            showToast('Auto-approve rules saved.', 'ok');
            close();
            await refreshDeck();
          } catch (err) {
            showToast(String(err?.message || err), 'err');
          }
        });
        body.appendChild(cfgCard);
      }

      const pendingLabel = document.createElement('div');
      pendingLabel.className = 'field-label';
      pendingLabel.textContent = `Pending Decisions (${pending.length})`;
      body.appendChild(pendingLabel);

      if (pending.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'field-hint';
        empty.textContent = 'No pending approval cards waiting in the inbox.';
        body.appendChild(empty);
      } else {
        for (const item of pending) {
          const card = document.createElement('div');
          card.className = 'inbox-item';
          card.innerHTML = `
            <div class="deck-route-top">
              <strong class="rc-toggle-title"></strong>
              <span class="badge ${item.checkout ? 'badge--err' : 'badge--warn'}">${item.checkout ? 'blocked-checkout' : escapeText(item.category || 'review')}</span>
            </div>
            <div class="field-hint"></div>
            <div class="inline-actions inline-actions--tight">
              <button type="button" class="btn btn--sm" data-dismiss="1">Dismiss</button>
            </div>
          `;
          card.querySelector('strong').textContent = item.site || item.accountId;
          card.querySelector('.field-hint').textContent = item.summary;
          card.querySelector('[data-dismiss]').addEventListener('click', async () => {
            await autoApproveApi.dismissPending(item.accountId, item.fingerprint);
            close();
            await refreshDeck();
          });
          body.appendChild(card);
        }
      }

      const logLabel = document.createElement('div');
      logLabel.className = 'field-label';
      logLabel.textContent = `Recent Auto-Approve Log (${logs.length})`;
      body.appendChild(logLabel);

      if (logs.length === 0) {
        const noLog = document.createElement('div');
        noLog.className = 'field-hint';
        noLog.textContent = 'No auto-approved clicks recorded.';
        body.appendChild(noLog);
      } else {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'btn btn--sm';
        clearBtn.textContent = 'Clear Logs';
        clearBtn.addEventListener('click', async () => {
          await autoApproveApi.clearLogs();
          close();
          await refreshDeck();
        });
        body.appendChild(clearBtn);
      }
    }
  });
}

function renderAccountRow(account, globalPhase, folders, profiles) {
  const row = document.createElement('div');
  const rowClasses = ['deck-account-row'];
  if (account.active) {
    rowClasses.push('is-active');
  }
  if (account.sleeping) {
    rowClasses.push('is-sleeping');
  }
  row.className = rowClasses.join(' ');
  row.setAttribute('data-account-id', account.id);

  const top = document.createElement('div');
  top.className = 'deck-account-top';
  const nameWrap = document.createElement('div');
  nameWrap.className = 'deck-account-name-wrap';
  const dot = document.createElement('span');
  dot.className = accountDotClass(account);
  const nameEl = document.createElement('span');
  nameEl.className = 'deck-account-name';
  nameEl.textContent = account.name;
  nameWrap.appendChild(dot);
  nameWrap.appendChild(nameEl);
  top.appendChild(nameWrap);

  if (account.weeklyUsedPct !== null && account.weeklyUsedPct !== undefined) {
    const usage = document.createElement('span');
    usage.className = 'badge tabular-nums';
    usage.textContent = `${account.weeklyUsedPct}%`;
    top.appendChild(usage);
  }

  const bottom = document.createElement('div');
  bottom.className = 'deck-account-bottom';
  const badges = document.createElement('div');
  badges.className = 'deck-account-badges';
  const rInfo = routeBadgeInfo(account, globalPhase);
  const routeBadge = document.createElement('span');
  routeBadge.className = rInfo.cls;
  routeBadge.textContent = rInfo.label;
  badges.appendChild(routeBadge);

  const stMeta = accountStateBadge(account);
  const stateBadge = document.createElement('span');
  stateBadge.className = stMeta.cls;
  stateBadge.setAttribute('data-role', 'state-badge');
  stateBadge.textContent = stMeta.text;
  badges.appendChild(stateBadge);

  const actions = document.createElement('div');
  actions.className = 'deck-account-actions';

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = account.pinned ? 'btn btn--ghost btn--icon is-active' : 'btn btn--ghost btn--icon';
  pinBtn.setAttribute('data-action', 'pin');
  pinBtn.setAttribute('aria-pressed', account.pinned ? 'true' : 'false');
  pinBtn.setAttribute('aria-label', account.pinned ? 'Unpin account' : 'Pin account');
  pinBtn.title = account.pinned ? 'Unpin' : 'Pin';
  pinBtn.innerHTML = ICONS.pin;
  pinBtn.addEventListener('click', async (event) => {
    event.stopPropagation();
    const next = await updateAccount(account.id, { pinned: !account.pinned });
    await refreshDeck(next);
  });

  const sleepBtn = document.createElement('button');
  sleepBtn.type = 'button';
  sleepBtn.className = account.sleeping ? 'btn btn--ghost btn--icon is-active' : 'btn btn--ghost btn--icon';
  sleepBtn.setAttribute('data-action', 'sleep');
  sleepBtn.setAttribute('aria-pressed', account.sleeping ? 'true' : 'false');
  sleepBtn.setAttribute('aria-label', account.sleeping ? 'Wake account' : 'Sleep account');
  sleepBtn.title = account.sleeping ? 'Wake' : 'Sleep';
  sleepBtn.innerHTML = account.sleeping ? ICONS.play : ICONS.moon;
  sleepBtn.addEventListener('click', async (event) => {
    event.stopPropagation();
    const next = account.sleeping
      ? await activateAccount(account.id)
      : await sleepAccount(account.id);
    await refreshDeck(next);
  });

  const optBtn = document.createElement('button');
  optBtn.type = 'button';
  optBtn.className = 'btn btn--ghost btn--icon';
  optBtn.title = 'Account options & route';
  optBtn.innerHTML = ICONS.sliders;
  optBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    openAccountOptionsModal(account, folders, profiles);
  });

  actions.appendChild(pinBtn);
  actions.appendChild(sleepBtn);
  actions.appendChild(optBtn);

  bottom.appendChild(badges);
  bottom.appendChild(actions);

  row.appendChild(top);
  row.appendChild(bottom);

  row.addEventListener('click', async () => {
    try {
      const next = await activateAccount(account.id);
      await refreshDeck(next);
    } catch (err) {
      showToast(String(err?.message || err), 'err');
    }
  });

  return row;
}

function renderAccountsTab(listEl, snap, state) {
  const query = String(state.deckSearch || '').trim().toLowerCase();
  const filter = state.deckFilter || 'all';
  const globalPhase = snap.routeGlobal?.phase || 'off';
  const folders = snap.folders || [];
  const profiles = snap.profiles || [];

  const filtered = (snap.accounts || []).filter((acc) => {
    if (query && !acc.name.toLowerCase().includes(query) && !(acc.email || '').toLowerCase().includes(query)) {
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

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'field-hint list-empty';
    empty.textContent = (snap.accounts || []).length === 0
      ? 'No accounts yet. Click + Account to create an isolated Muse partition.'
      : 'No accounts match your current search or filter.';
    listEl.appendChild(empty);
    return;
  }

  for (const folder of folders) {
    const children = filtered.filter((acc) => acc.folderId === folder.id);
    if (children.length === 0 && query) {
      continue;
    }
    const block = document.createElement('div');
    block.className = 'deck-folder';

    const header = document.createElement('div');
    header.className = 'deck-folder-header';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'deck-folder-toggle';
    toggle.setAttribute('aria-expanded', folder.collapsed ? 'false' : 'true');
    toggle.innerHTML = `<span class="deck-folder-chevron">${folder.collapsed ? ICONS.chevronRight : ICONS.chevronDown}</span> ${ICONS.folder} <span class="deck-folder-name"></span>`;
    toggle.querySelector('.deck-folder-name').textContent = `${folder.name} (${children.length})`;
    toggle.addEventListener('click', async () => {
      await organizeApi.setFolderCollapsed(folder.id, !folder.collapsed);
      await refreshDeck();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn--ghost btn--icon';
    delBtn.title = 'Delete folder (accounts ungroup)';
    delBtn.innerHTML = ICONS.trash;
    delBtn.addEventListener('click', () => {
      openConfirmModal({
        title: 'Delete Folder',
        body: `Delete folder "${folder.name}"? Accounts inside will be ungrouped, not deleted.`,
        confirmLabel: 'Delete',
        danger: true,
        onOpenChange: overlayHook,
        onConfirm: async () => {
          await organizeApi.deleteFolder(folder.id);
          await refreshDeck();
        }
      });
    });

    header.appendChild(toggle);
    header.appendChild(delBtn);
    block.appendChild(header);

    if (!folder.collapsed) {
      const itemsWrap = document.createElement('div');
      itemsWrap.className = 'deck-folder-items';
      for (const acc of children) {
        itemsWrap.appendChild(renderAccountRow(acc, globalPhase, folders, profiles));
      }
      block.appendChild(itemsWrap);
    }
    listEl.appendChild(block);
  }

  const ungrouped = filtered.filter((acc) => !acc.folderId || !folders.some((f) => f.id === acc.folderId));
  for (const acc of ungrouped) {
    listEl.appendChild(renderAccountRow(acc, globalPhase, folders, profiles));
  }
}

function renderProjectsTab(listEl, snap) {
  const projects = snap.projects || [];
  const accounts = snap.accounts || [];

  if (snap.sideChatActive) {
    const banner = document.createElement('div');
    banner.className = 'notice-banner';
    banner.innerHTML = '<div>Tracking new side chat (/thread/new)...</div>';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn--sm mt-sm';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', async () => {
      await organizeApi.cancelNewSideChat();
      await refreshDeck();
    });
    banner.appendChild(cancelBtn);
    listEl.appendChild(banner);
  }

  if (projects.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'field-hint list-empty';
    empty.textContent = 'No projects yet. Group saved side chats and decision notes by project.';
    listEl.appendChild(empty);
    return;
  }

  for (const proj of projects) {
    const block = document.createElement('div');
    block.className = 'deck-folder';

    const header = document.createElement('div');
    header.className = 'deck-folder-header';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'deck-folder-toggle';
    toggle.setAttribute('aria-expanded', proj.collapsed ? 'false' : 'true');
    toggle.innerHTML = `<span class="deck-folder-chevron">${proj.collapsed ? ICONS.chevronRight : ICONS.chevronDown}</span> <span class="deck-folder-name"></span>`;
    toggle.querySelector('.deck-folder-name').textContent = `${proj.name} (${(proj.chats || []).length})`;
    toggle.addEventListener('click', async () => {
      await organizeApi.setProjectCollapsed(proj.id, !proj.collapsed);
      await refreshDeck();
    });

    const rightBtns = document.createElement('div');
    rightBtns.className = 'deck-account-actions';

    const addChatBtn = document.createElement('button');
    addChatBtn.type = 'button';
    addChatBtn.className = 'btn btn--ghost btn--icon';
    addChatBtn.title = 'Save or track side chat';
    addChatBtn.innerHTML = ICONS.plus;
    addChatBtn.addEventListener('click', () => {
      openFormModal({
        title: `Add Side Chat to ${proj.name}`,
        size: 'sm',
        submitLabel: 'Save Chat',
        onOpenChange: overlayHook,
        renderContent: (body) => {
          body.innerHTML = `
            <div class="field-group">
              <label class="field-label" for="scTitle">Title</label>
              <input class="field-input" id="scTitle" type="text" placeholder="Hook brainstorm" />
            </div>
            <div class="field-group">
              <label class="field-label" for="scUrl">https://muse.ai URL (optional if tracking new)</label>
              <input class="field-input" id="scUrl" type="text" placeholder="https://muse.ai/thread/..." />
            </div>
            <div class="field-group">
              <label class="field-label" for="scAcc">Account</label>
              <select class="field-select rj-select" id="scAcc"></select>
            </div>
          `;
          const sel = body.querySelector('#scAcc');
          for (const a of accounts) {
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
            await organizeApi.saveChat({ projectId: proj.id, title, url, accountId });
          } else {
            await organizeApi.startNewSideChat({ projectId: proj.id, title, accountId });
          }
          await refreshDeck();
        }
      });
    });

    const addNoteBtn = document.createElement('button');
    addNoteBtn.type = 'button';
    addNoteBtn.className = 'btn btn--ghost btn--icon';
    addNoteBtn.title = 'Add decision note';
    addNoteBtn.innerHTML = ICONS.message;
    addNoteBtn.addEventListener('click', () => {
      openFormModal({
        title: `New Decision Note (${proj.name})`,
        size: 'sm',
        submitLabel: 'Add Note',
        onOpenChange: overlayHook,
        renderContent: (body) => {
          body.innerHTML = `
            <div class="field-group">
              <label class="field-label" for="noteText">Decision</label>
              <textarea class="field-textarea" id="noteText" placeholder="Record the agreed decision..."></textarea>
            </div>
          `;
        },
        onSubmit: async (body) => {
          const text = body.querySelector('#noteText').value;
          await organizeApi.addDecision(proj.id, text);
          await refreshDeck();
        }
      });
    });

    const delProjBtn = document.createElement('button');
    delProjBtn.type = 'button';
    delProjBtn.className = 'btn btn--ghost btn--icon';
    delProjBtn.title = 'Delete project';
    delProjBtn.innerHTML = ICONS.trash;
    delProjBtn.addEventListener('click', () => {
      openConfirmModal({
        title: 'Delete Project',
        body: `Delete project "${proj.name}" and its saved chats and notes?`,
        confirmLabel: 'Delete',
        danger: true,
        onOpenChange: overlayHook,
        onConfirm: async () => {
          await organizeApi.deleteProject(proj.id);
          await refreshDeck();
        }
      });
    });

    rightBtns.appendChild(addChatBtn);
    rightBtns.appendChild(addNoteBtn);
    rightBtns.appendChild(delProjBtn);
    header.appendChild(toggle);
    header.appendChild(rightBtns);
    block.appendChild(header);

    if (!proj.collapsed) {
      const itemsWrap = document.createElement('div');
      itemsWrap.className = 'deck-folder-items';
      for (const chat of proj.chats || []) {
        const chatRow = document.createElement('div');
        chatRow.className = 'deck-chat-row';
        const titleSpan = document.createElement('span');
        titleSpan.className = 'truncate';
        titleSpan.textContent = chat.title;
        chatRow.appendChild(titleSpan);
        const delChat = document.createElement('button');
        delChat.type = 'button';
        delChat.className = 'btn btn--ghost btn--icon';
        delChat.innerHTML = ICONS.trash;
        delChat.addEventListener('click', async (event) => {
          event.stopPropagation();
          await organizeApi.deleteChat(chat.id);
          await refreshDeck();
        });
        chatRow.appendChild(delChat);
        chatRow.addEventListener('click', async () => {
          const targetId = chat.accountId || snap.activeAccountId || accounts[0]?.id;
          if (!targetId) {
            return;
          }
          await activateAccount(targetId);
          await navigateAccount(targetId, 'url', chat.url);
          await refreshDeck();
        });
        itemsWrap.appendChild(chatRow);
      }

      for (const note of proj.decisions || []) {
        const noteRow = document.createElement('div');
        noteRow.className = 'deck-note-row';
        const text = document.createElement('span');
        text.textContent = note.text;
        const delNote = document.createElement('button');
        delNote.type = 'button';
        delNote.className = 'btn btn--ghost btn--icon';
        delNote.innerHTML = ICONS.trash;
        delNote.addEventListener('click', async () => {
          await organizeApi.deleteDecision(note.id);
          await refreshDeck();
        });
        noteRow.appendChild(text);
        noteRow.appendChild(delNote);
        itemsWrap.appendChild(noteRow);
      }
      block.appendChild(itemsWrap);
    }

    listEl.appendChild(block);
  }
}

function renderDeckListRegion(listEl, snap, st) {
  const prevScrollTop = listEl.scrollTop || 0;
  listEl.innerHTML = '';
  if (st.deckSidebarTab === 'projects') {
    renderProjectsTab(listEl, snap);
  } else {
    renderAccountsTab(listEl, snap, st);
  }
  listEl.scrollTop = prevScrollTop;
}

function renderDeckViewport(viewport, snap) {
  viewport.innerHTML = '';
  const activeAccount = (snap.accounts || []).find((a) => a.id === snap.activeAccountId) || null;
  const card = document.createElement('section');
  card.className = 'card empty-state';

  if (!activeAccount) {
    card.innerHTML = `
      <div class="vp-card-head vp-card-head--accent">
        ${ICONS.deck}
        <strong>Isolated Multi-Account Deck</strong>
      </div>
      <p class="vp-card-copy">
        Add your first Muse account to create an isolated browser partition with fail-closed
        routing, privacy spoofing, smart downloads, and heuristic agent radar.
      </p>
      <div class="vp-card-actions">
        <button type="button" class="btn btn--primary" id="vpAddAccountBtn">Add Account</button>
        <button type="button" class="btn" id="vpOpenNetworkBtn">Open Network Drawer</button>
      </div>
    `;
    card.querySelector('#vpAddAccountBtn').addEventListener('click', () => {
      openCreateAccountModal(snap.folders || [], snap.profiles || []);
    });
    card.querySelector('#vpOpenNetworkBtn').addEventListener('click', () => {
      openNetworkDrawerModal(snap);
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
      const next = await activateAccount(activeAccount.id);
      await refreshDeck(next);
    });
  } else if (!activeAccount.routeOpen) {
    card.innerHTML = `
      <div class="vp-card-head vp-card-head--err">
        ${ICONS.shield}
        <strong>Route Blocked (Fail-Closed)</strong>
      </div>
      <p class="vp-card-copy">
        Traffic for this account is pinned to 127.0.0.1:9 so your real IP cannot leak.
        Connect a verified VPN or proxy profile, or explicitly opt into Direct mode.
      </p>
      <div class="vp-card-actions">
        <button type="button" class="btn btn--primary" id="vpConnectRouteBtn">Open Network Drawer</button>
        <button type="button" class="btn btn--danger" id="vpOptInDirectBtn">Opt-In Direct</button>
      </div>
    `;
    card.querySelector('#vpConnectRouteBtn').addEventListener('click', () => {
      openNetworkDrawerModal(snap);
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
      await navigateAccount(activeAccount.id, 'reload');
    });
    card.querySelector('#vpOpenNetworkBtn').addEventListener('click', () => {
      openNetworkDrawerModal(snap);
    });
  } else {
    card.innerHTML = `
      <div class="vp-card-head vp-card-head--ok">
        ${ICONS.globe}
        <strong id="vpReadyTitle"></strong>
      </div>
      <p class="vp-card-copy">
        Verified route active. Native WebContentsView overlays this region and automatically
        detaches whenever any modal, drawer, or non-Deck route opens.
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
    inboxBtn.innerHTML = `${ICONS.inbox} Inbox: ${pendingCount}`;
  }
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

  const routeMeta = globalPhaseMeta(snap.routeGlobal);
  const dotEl = document.getElementById('deckRouteDot');
  if (dotEl) {
    dotEl.className = routeMeta.dot;
  }
  const titleEl = document.getElementById('deckRouteTitle');
  if (titleEl) {
    titleEl.textContent = routeMeta.title;
  }
  const metaEl = document.getElementById('deckRouteMeta');
  if (metaEl) {
    metaEl.textContent = routeMeta.meta;
    metaEl.title = routeMeta.fullMeta;
  }

  const listEl = document.getElementById('deckListRegion');
  if (listEl) {
    renderDeckListRegion(listEl, snap, st);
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

  void setStageInsets({ sidebarWidth: 260, toolbarHeight: 42 });

  const layout = document.createElement('div');
  layout.className = 'deck-layout';
  layout.id = 'deckLayout';

  // Left sidebar (260px)
  const sidebar = document.createElement('aside');
  sidebar.className = 'deck-sidebar';

  const routeMeta = globalPhaseMeta(snap.routeGlobal);
  const routeCard = document.createElement('div');
  routeCard.className = 'deck-route-card';
  routeCard.innerHTML = `
    <div class="deck-route-top">
      <div class="deck-route-title">
        <span class="${routeMeta.dot}" id="deckRouteDot"></span>
        <span id="deckRouteTitle"></span>
      </div>
      <button type="button" class="btn btn--sm" id="deckOpenNetworkBtn">Network</button>
    </div>
    <div class="deck-route-meta" id="deckRouteMeta"></div>
  `;
  routeCard.querySelector('#deckRouteTitle').textContent = routeMeta.title;
  const metaNode = routeCard.querySelector('#deckRouteMeta');
  metaNode.textContent = routeMeta.meta;
  metaNode.title = routeMeta.fullMeta;
  routeCard.querySelector('#deckOpenNetworkBtn').addEventListener('click', () => {
    openNetworkDrawerModal(getState().deckSnapshot || snap);
  });
  sidebar.appendChild(routeCard);

  const isProjectsTab = st.deckSidebarTab === 'projects';
  const controls = document.createElement('div');
  controls.className = 'deck-controls';
  controls.innerHTML = `
    <div class="deck-search-wrap">
      <span class="deck-search-icon">${ICONS.search}</span>
      <input type="text" class="field-input deck-search-input" id="deckSearchInput" placeholder="Search accounts..." />
    </div>
    <div class="deck-tabs">
      <div class="rj-segment-group" role="tablist" aria-label="Deck view">
        <button type="button" role="tab" class="rj-segment-btn ${!isProjectsTab ? 'active is-active' : ''}" id="deckTabAccounts" aria-selected="${!isProjectsTab ? 'true' : 'false'}">Accounts</button>
        <button type="button" role="tab" class="rj-segment-btn ${isProjectsTab ? 'active is-active' : ''}" id="deckTabProjects" aria-selected="${isProjectsTab ? 'true' : 'false'}">Projects</button>
      </div>
    </div>
    <div class="deck-filter-row" id="deckFilterRow">
      <button type="button" class="pill-tab ${st.deckFilter === 'all' ? 'is-active' : ''}" data-filter="all">All</button>
      <button type="button" class="pill-tab ${st.deckFilter === 'active' ? 'is-active' : ''}" data-filter="active">On</button>
      <button type="button" class="pill-tab ${st.deckFilter === 'sleeping' ? 'is-active' : ''}" data-filter="sleeping">Sleep</button>
      <button type="button" class="pill-tab ${st.deckFilter === 'pinned' ? 'is-active' : ''}" data-filter="pinned">Pin</button>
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
  controls.querySelector('#deckTabAccounts').addEventListener('click', () => {
    setState({ deckSidebarTab: 'accounts' });
    rerenderCurrentRoute();
  });
  controls.querySelector('#deckTabProjects').addEventListener('click', () => {
    setState({ deckSidebarTab: 'projects' });
    rerenderCurrentRoute();
  });
  for (const btn of controls.querySelectorAll('[data-filter]')) {
    btn.addEventListener('click', () => {
      const nextFilter = btn.getAttribute('data-filter') || 'all';
      setState({ deckFilter: nextFilter });
      for (const peer of controls.querySelectorAll('[data-filter]')) {
        peer.classList.toggle('is-active', peer.getAttribute('data-filter') === nextFilter);
      }
      const listRegion = document.getElementById('deckListRegion');
      const latest = getState();
      if (listRegion) {
        renderDeckListRegion(listRegion, latest.deckSnapshot || snap, latest);
      }
    });
  }
  if (isProjectsTab) {
    controls.querySelector('#deckFilterRow').hidden = true;
  }
  sidebar.appendChild(controls);

  const listEl = document.createElement('div');
  listEl.className = 'deck-list';
  listEl.id = 'deckListRegion';
  renderDeckListRegion(listEl, snap, st);
  sidebar.appendChild(listEl);

  const footer = document.createElement('div');
  footer.className = 'deck-sidebar-footer';
  if (isProjectsTab) {
    const addProjBtn = document.createElement('button');
    addProjBtn.type = 'button';
    addProjBtn.className = 'btn btn--sm btn--primary flex-1';
    addProjBtn.id = 'deckAddProjectBtn';
    addProjBtn.innerHTML = `${ICONS.plus} Project`;
    addProjBtn.addEventListener('click', () => {
      openFormModal({
        title: 'Create Project',
        size: 'sm',
        submitLabel: 'Create',
        onOpenChange: overlayHook,
        renderContent: (body) => {
          body.innerHTML = `
            <div class="field-group">
              <label class="field-label" for="projNameInput">Project Name</label>
              <input class="field-input" id="projNameInput" type="text" placeholder="Launch Campaign" />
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
        submitLabel: 'Create',
        onOpenChange: overlayHook,
        renderContent: (body) => {
          body.innerHTML = `
            <div class="field-group">
              <label class="field-label" for="folderNameInput">Folder Name</label>
              <input class="field-input" id="folderNameInput" type="text" placeholder="Production" />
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
    addAccBtn.className = 'btn btn--sm btn--primary flex-1';
    addAccBtn.id = 'deckAddAccountBtn';
    addAccBtn.innerHTML = `${ICONS.plus} Account`;
    addAccBtn.addEventListener('click', () => {
      const latestSnap = getState().deckSnapshot || snap;
      openCreateAccountModal(latestSnap.folders || [], latestSnap.profiles || []);
    });

    footer.appendChild(addFolderBtn);
    footer.appendChild(addAccBtn);
  }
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
    <button type="button" class="btn btn--ghost btn--icon" id="tbBackBtn" title="Back">${ICONS.arrowLeft}</button>
    <button type="button" class="btn btn--ghost btn--icon" id="tbForwardBtn" title="Forward">${ICONS.arrowRight}</button>
    <button type="button" class="btn btn--ghost btn--icon" id="tbReloadBtn" title="Reload">${ICONS.reload}</button>
    <div class="deck-url-bar" id="tbUrlBar"></div>
    <div class="deck-zoom-bar" role="group" aria-label="Page zoom">
      <button type="button" class="deck-zoom-btn" id="tbZoomOutBtn" title="Zoom out" aria-label="Zoom out">${ICONS.minus}</button>
      <button type="button" class="deck-zoom-btn deck-zoom-btn--reset" id="tbZoomResetBtn" title="Reset zoom">${zoomPct}%</button>
      <button type="button" class="deck-zoom-btn" id="tbZoomInBtn" title="Zoom in" aria-label="Zoom in">${ICONS.plus}</button>
    </div>
    <button type="button" class="btn btn--sm" id="tbInboxBtn">${ICONS.inbox} Inbox: ${pendingCount}</button>
  `;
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
}
