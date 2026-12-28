import { initSteppers, makeSwitchControl, syncStepper } from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import {
  formatGlobalSettingsStatus,
  isActiveGlobalProfile
} from '../components/route_status.js';
import { showToast } from '../components/toast.js';
import { rerenderCurrentRoute, setModalOverlayDelta } from '../router.js';
import {
  defaultMobileRelayStatus,
  exportEncryptedBackup,
  fetchDeckSnapshot,
  fetchSettings,
  formatIpcError,
  importEncryptedBackup,
  mobileRelayApi,
  networkApi,
  updateSettings
} from '../services/ipc_bridge.js';
import { createDebouncedSaver, registerSettingsFlusher } from '../services/settings_autosave.js';
import {
  commitSliceIfCurrent,
  getState,
  mergeSettingsOverlay,
  nextSliceSeq,
  setState
} from '../state.js';

const SETTINGS_TABS = Object.freeze([
  { id: 'network', label: 'Network & Routing', icon: 'shield' },
  { id: 'privacy', label: 'Privacy Isolation', icon: 'globe' },
  { id: 'workspace', label: 'Workspace & Hotkeys', icon: 'keyboard' },
  { id: 'backup', label: 'Backup & Diagnostics', icon: 'database' }
]);

const AUTOSAVE_TABS = new Set(['privacy', 'workspace']);
const SAVED_REVERT_MS = 2500;

let busyNetworkAction = null;
let installingXray = false;

function overlayHook(open) {
  void setModalOverlayDelta(open ? 1 : -1);
}

async function refreshSettingsAndDeck() {
  const settingsSeq = nextSliceSeq('settingsData');
  const deckSeq = nextSliceSeq('deckSnapshot');
  const [settingsData, deckSnapshot] = await Promise.all([
    fetchSettings(),
    fetchDeckSnapshot()
  ]);
  const sCommitted = commitSliceIfCurrent('settingsData', settingsSeq, settingsData);
  const dCommitted = commitSliceIfCurrent('deckSnapshot', deckSeq, deckSnapshot);
  if (!sCommitted && !dCommitted) {
    return;
  }
  const st = getState();
  if (st.overlayCount > 0 || st.route !== 'settings') {
    return;
  }
  if (!patchSettingsLiveStatus(st.status, st.deckSnapshot, st.settingsData)) {
    rerenderCurrentRoute();
  }
}

function renderSettingsSidecars(sidecarsEl, settingsData) {
  const wp = settingsData?.sidecars?.wireproxy;
  const xr = settingsData?.sidecars?.xray;
  const key = JSON.stringify({
    wpAvail: Boolean(wp?.available),
    wpSource: wp?.source || 'missing',
    xrAvail: Boolean(xr?.available),
    xrSource: xr?.source || 'on-demand',
    installingXray
  });
  if (sidecarsEl._lastKey === key && sidecarsEl.childNodes.length > 0) {
    return;
  }
  sidecarsEl._lastKey = key;
  sidecarsEl.innerHTML = '';

  const wpEl = document.createElement('span');
  wpEl.className = wp?.available ? 'rc-sidecar-meta' : 'badge badge--warn';
  wpEl.textContent = `wireproxy: ${wp?.source || 'missing'}`;
  sidecarsEl.appendChild(wpEl);

  const xrEl = document.createElement('span');
  xrEl.className = xr?.available ? 'rc-sidecar-meta' : 'badge badge--warn';
  xrEl.textContent = `xray: ${xr?.source || 'missing'}`;
  sidecarsEl.appendChild(xrEl);

  if (!xr?.available) {
    const installBtn = document.createElement('button');
    installBtn.type = 'button';
    installBtn.className = 'btn btn--sm';
    installBtn.id = 'installXrayBtn';
    installBtn.disabled = installingXray;
    installBtn.innerHTML = installingXray
      ? 'Installing Xray…'
      : `${ICONS.download} Install Xray`;
    installBtn.addEventListener('click', async () => {
      if (installingXray) {
        return;
      }
      installingXray = true;
      sidecarsEl._lastKey = null;
      renderSettingsSidecars(sidecarsEl, getState().settingsData || settingsData);
      try {
        const res = await networkApi.installXray();
        showToast(
          `Xray ${res?.version || ''} verified and installed locally.`,
          'ok'
        );
        installingXray = false;
        sidecarsEl._lastKey = null;
        await refreshSettingsAndDeck();
      } catch (err) {
        installingXray = false;
        sidecarsEl._lastKey = null;
        const latestSettings = getState().settingsData || settingsData;
        const liveSidecars = document.getElementById('settingsSidecarsRegion');
        if (liveSidecars) {
          renderSettingsSidecars(liveSidecars, latestSettings);
        }
        showToast(
          `${formatIpcError(err)} (Manual fallback: node scripts/fetch-xray.mjs)`,
          'err'
        );
      }
    });
    sidecarsEl.appendChild(installBtn);
  }
}

function renderFallbackStatusDisconnect(wrapEl, profiles, routeGlobal) {
  if (!wrapEl) {
    return;
  }
  const phase = routeGlobal?.phase || 'off';
  const isRouteActive = phase === 'connected' || phase === 'connecting';
  const matchedInList = isRouteActive && (profiles || []).some((p) => isActiveGlobalProfile(p, routeGlobal));
  const showFallback = isRouteActive && !matchedInList;
  const key = JSON.stringify({ showFallback, phase, busyNetworkAction });
  if (wrapEl._lastKey === key) {
    return;
  }
  wrapEl._lastKey = key;
  wrapEl.innerHTML = '';
  if (!showFallback) {
    return;
  }
  const discBtn = document.createElement('button');
  discBtn.type = 'button';
  discBtn.className = 'btn btn--danger-quiet btn--sm';
  discBtn.id = 'settingsStatusDisconnectBtn';
  discBtn.disabled = busyNetworkAction !== null;
  discBtn.textContent =
    busyNetworkAction === 'disconnect'
      ? 'Disconnecting…'
      : phase === 'connecting'
        ? 'Cancel'
        : 'Disconnect';
  discBtn.addEventListener('click', async () => {
    if (busyNetworkAction !== null) {
      return;
    }
    busyNetworkAction = 'disconnect';
    patchSettingsLiveStatus();
    try {
      await networkApi.disconnectGlobal();
      showToast('Global route disconnected (Blocked).', 'warn');
      await refreshSettingsAndDeck();
    } catch (err) {
      showToast(formatIpcError(err), 'err');
    } finally {
      busyNetworkAction = null;
      patchSettingsLiveStatus();
    }
  });
  wrapEl.appendChild(discBtn);
}

function renderSettingsProfiles(profList, profiles, routeGlobal) {
  const phase = routeGlobal?.phase || 'off';
  const key = JSON.stringify({
    phase,
    activeProfileId: routeGlobal?.profileId || '',
    activeLabel: routeGlobal?.label || '',
    busyNetworkAction,
    profiles: (profiles || []).map((p) => [p.id, p.label, p.kind, p.host, p.port, p.country_hint || ''])
  });
  if (profList._lastKey === key && profList.childNodes.length > 0) {
    return;
  }
  profList._lastKey = key;
  profList.innerHTML = '';
  if (!profiles || profiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'field-hint';
    empty.textContent = 'No network profiles saved. Secrets are stored strictly in the encrypted vault.';
    profList.appendChild(empty);
    return;
  }
  for (const prof of profiles) {
    const isActiveProf = isActiveGlobalProfile(prof, routeGlobal);
    const isConnectedProf = isActiveProf && phase === 'connected';
    const isConnectingProf = isActiveProf && phase === 'connecting';
    const isConnectingThis = busyNetworkAction === prof.id;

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
      discBtn.setAttribute('data-disconnect', '1');
      discBtn.disabled = busyNetworkAction !== null;
      discBtn.textContent =
        busyNetworkAction === 'disconnect'
          ? 'Disconnecting…'
          : isConnectingProf
            ? 'Cancel'
            : 'Disconnect';
      discBtn.addEventListener('click', async () => {
        if (busyNetworkAction !== null) {
          return;
        }
        busyNetworkAction = 'disconnect';
        patchSettingsLiveStatus();
        try {
          await networkApi.disconnectGlobal();
          showToast('Global route disconnected (Blocked).', 'warn');
          await refreshSettingsAndDeck();
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        } finally {
          busyNetworkAction = null;
          patchSettingsLiveStatus();
        }
      });
      actions.appendChild(discBtn);
    } else {
      const connectBtn = document.createElement('button');
      connectBtn.type = 'button';
      connectBtn.className = 'btn btn--sm';
      connectBtn.setAttribute('data-connect', '1');
      connectBtn.disabled = busyNetworkAction !== null;
      connectBtn.textContent = isConnectingThis ? 'Connecting...' : 'Connect Global';
      connectBtn.addEventListener('click', async () => {
        if (busyNetworkAction !== null) {
          return;
        }
        busyNetworkAction = prof.id;
        patchSettingsLiveStatus();
        try {
          const res = await networkApi.connectGlobal(prof.id);
          if (res?.superseded) {
            return;
          }
          showToast(
            res?.phase === 'connected'
              ? `Connected: ${prof.label}`
              : `Blocked: ${formatIpcError(res?.error, 'Failed')}`,
            res?.phase === 'connected' ? 'ok' : 'err'
          );
          await refreshSettingsAndDeck();
        } catch (err) {
          showToast(formatIpcError(err), 'err');
        } finally {
          busyNetworkAction = null;
          patchSettingsLiveStatus();
        }
      });
      actions.appendChild(connectBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn--danger-quiet btn--sm';
    delBtn.setAttribute('data-delete', '1');
    delBtn.disabled = busyNetworkAction !== null;
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => {
      openConfirmModal({
        title: 'Delete Network Profile',
        body: `Delete "${prof.label}" and its encrypted vault secret?`,
        confirmLabel: 'Delete',
        danger: true,
        onOpenChange: overlayHook,
        onConfirm: async () => {
          await networkApi.deleteProfile(prof.id);
          showToast(`Deleted ${prof.label}.`, 'warn');
          await refreshSettingsAndDeck();
        }
      });
    });
    actions.appendChild(delBtn);

    row.appendChild(info);
    row.appendChild(actions);
    profList.appendChild(row);
  }
}

export function patchSettingsLiveStatus(statusInput, deckSnapshotInput, settingsDataInput) {
  const profList = document.getElementById('settingsProfileList');
  if (!profList) {
    return false;
  }
  const st = getState();
  const status = statusInput || st.status || {};
  const snap = deckSnapshotInput || st.deckSnapshot || { profiles: [], routeGlobal: null };
  const settingsData = settingsDataInput || st.settingsData || {};
  const routeGlobal = snap.routeGlobal || { phase: 'off', label: 'Blocked' };
  const vault = status.vault || {};
  const formatted = formatGlobalSettingsStatus(routeGlobal);

  const globalDot = document.getElementById('settingsGlobalDot');
  if (globalDot) {
    globalDot.className = formatted.dotClass;
  }
  const globalText = document.getElementById('setGlobalStatusText');
  if (globalText) {
    globalText.textContent = formatted.text;
  }
  const fallbackWrap = document.getElementById('settingsStatusDisconnectWrap');
  if (fallbackWrap) {
    renderFallbackStatusDisconnect(fallbackWrap, snap.profiles || [], routeGlobal);
  }
  const sidecarsEl = document.getElementById('settingsSidecarsRegion');
  if (sidecarsEl) {
    renderSettingsSidecars(sidecarsEl, settingsData);
  }
  const autoConnectChk = document.getElementById('setAutoConnectRoute');
  if (autoConnectChk && !autoConnectChk._saving) {
    autoConnectChk.checked = settingsData.autoConnectRoute === true;
  }
  const soundChk = document.getElementById('setStudioSoundEnabled');
  if (soundChk && !soundChk._saving) {
    soundChk.checked = settingsData.studioSoundEnabled === true;
  }
  renderSettingsProfiles(profList, snap.profiles || [], routeGlobal);

  const diagVersion = document.getElementById('diagVersion');
  if (diagVersion) {
    diagVersion.textContent = String(status.version || '0.1.0-dev.0');
  }
  const diagPlatform = document.getElementById('diagPlatform');
  if (diagPlatform) {
    diagPlatform.textContent = String(status.platform || 'unknown');
  }
  const diagDataDir = document.getElementById('diagDataDir');
  if (diagDataDir) {
    diagDataDir.textContent = String(status.dataDir || 'unavailable');
  }
  const diagDb = document.getElementById('diagDb');
  if (diagDb) {
    diagDb.textContent = `${status.dbMode || 'offline'} / v${status.dbSchemaVersion || 0}`;
  }
  const diagVault = document.getElementById('diagVault');
  if (diagVault) {
    diagVault.textContent = `${vault.level || 'plain'} (${vault.backend || 'unknown'}, entries: ${vault.entryCount || 0})`;
  }
  return true;
}

function openImportWireguardModal() {
  openFormModal({
    title: 'Import WireGuard (.conf)',
    size: 'md',
    submitLabel: 'Save Profile',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      body.innerHTML = `
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="wgLabel">Profile Label</label>
            <input class="field-input" id="wgLabel" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. SG WireGuard" />
          </div>
          <div class="field-group">
            <label class="field-label" for="wgCountry">Country Hint</label>
            <input class="field-input" id="wgCountry" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. SG" />
          </div>
        </div>
        <div class="field-group">
          <div class="field-label-row">
            <label class="field-label" for="wgConf">WireGuard Configuration</label>
            <button type="button" class="btn btn--sm" id="wgPickFileBtn">${ICONS.file} Load .conf File</button>
          </div>
          <textarea class="field-textarea field-textarea--code" id="wgConf" autocomplete="off" spellcheck="false" placeholder="[Interface]\nPrivateKey = <key>\nAddress = 10.2.0.2/32\n[Peer]\nPublicKey = <key>\nEndpoint = 1.2.3.4:51820"></textarea>
        </div>
      `;
      const pickBtn = body.querySelector('#wgPickFileBtn');
      pickBtn.addEventListener('click', async () => {
        if (pickBtn.disabled || ctx.isClosed()) {
          return;
        }
        pickBtn.disabled = true;
        try {
          const picked = await networkApi.pickWireguardFile();
          if (ctx.isClosed() || !picked || picked.canceled) {
            return;
          }
          body.querySelector('#wgConf').value = picked.content || '';
          const labelInput = body.querySelector('#wgLabel');
          if (!labelInput.value.trim() && picked.suggestedLabel) {
            labelInput.value = picked.suggestedLabel;
          }
          showToast(`Loaded ${picked.fileName}.`, 'ok');
        } catch (err) {
          if (!ctx.isClosed()) {
            showToast(formatIpcError(err), 'err');
          }
        } finally {
          if (!ctx.isClosed()) {
            pickBtn.disabled = false;
          }
        }
      });
    },
    onSubmit: async (body) => {
      const label = body.querySelector('#wgLabel').value.trim();
      const countryHint = body.querySelector('#wgCountry').value.trim();
      const confText = body.querySelector('#wgConf').value;
      await networkApi.importWireguard({ label, countryHint, confText });
      showToast('WireGuard profile encrypted in vault.', 'ok');
      await refreshSettingsAndDeck();
    }
  });
}

function openImportXrayModal() {
  openFormModal({
    title: 'Import Xray Link (VLESS / VMess)',
    size: 'md',
    submitLabel: 'Save Profile',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      body.innerHTML = `
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="xrLabel">Profile Label (optional)</label>
            <input class="field-input" id="xrLabel" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. JP VLESS" />
          </div>
          <div class="field-group">
            <label class="field-label" for="xrCountry">Country Hint</label>
            <input class="field-input" id="xrCountry" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. JP" />
          </div>
        </div>
        <div class="field-group">
          <label class="field-label" for="xrLink">vless:// or vmess:// URI</label>
          <textarea class="field-textarea field-textarea--code" id="xrLink" autocomplete="off" spellcheck="false" placeholder="vless://user@host:443"></textarea>
        </div>
      `;
    },
    onSubmit: async (body) => {
      const label = body.querySelector('#xrLabel').value.trim();
      const countryHint = body.querySelector('#xrCountry').value.trim();
      const linkText = body.querySelector('#xrLink').value.trim();
      await networkApi.importXray({ label, countryHint, linkText });
      showToast('Xray profile encrypted in vault.', 'ok');
      await refreshSettingsAndDeck();
    }
  });
}

function openManualProxyModal() {
  openFormModal({
    title: 'Add SOCKS5 / HTTP Proxy',
    size: 'md',
    submitLabel: 'Save Proxy',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      body.innerHTML = `
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="mpLabel">Label</label>
            <input class="field-input" id="mpLabel" type="text" autocomplete="off" placeholder="e.g. Residential Proxy" />
          </div>
          <div class="field-group">
            <label class="field-label" for="mpKind">Type</label>
            <select class="field-select rj-select" id="mpKind">
              <option value="socks5">SOCKS5</option>
              <option value="http">HTTP CONNECT</option>
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="mpHost">Host</label>
            <input class="field-input" id="mpHost" type="text" autocomplete="off" spellcheck="false" placeholder="proxy.example.com" />
          </div>
          <div class="field-group">
            <label class="field-label" for="mpPort">Port</label>
            <input class="field-input" id="mpPort" type="number" data-stepper="true" min="1" max="65535" step="1" value="1080" />
          </div>
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="mpUser">Username (optional)</label>
            <input class="field-input" id="mpUser" type="text" autocomplete="off" spellcheck="false" />
          </div>
          <div class="field-group">
            <label class="field-label" for="mpPass">Password (optional)</label>
            <input class="field-input" id="mpPass" type="password" autocomplete="new-password" />
          </div>
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="mpFront">Front Proxy Chain (host:port, optional)</label>
            <input class="field-input" id="mpFront" type="text" autocomplete="off" spellcheck="false" placeholder="127.0.0.1:7890" />
          </div>
          <div class="field-group">
            <label class="field-label" for="mpCountry">Country Hint</label>
            <input class="field-input" id="mpCountry" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. US" />
          </div>
        </div>
      `;
      CustomSelect.initAll(body, { onOpenChange: overlayHook });
      initSteppers(body);
    },
    onSubmit: async (body) => {
      await networkApi.saveManualProxy({
        kind: body.querySelector('#mpKind').value,
        label: body.querySelector('#mpLabel').value.trim(),
        host: body.querySelector('#mpHost').value.trim(),
        port: Number(body.querySelector('#mpPort').value),
        username: body.querySelector('#mpUser').value || undefined,
        password: body.querySelector('#mpPass').value || undefined,
        frontProxy: body.querySelector('#mpFront').value.trim() || undefined,
        countryHint: body.querySelector('#mpCountry').value.trim() || undefined
      });
      showToast('Proxy profile saved.', 'ok');
      await refreshSettingsAndDeck();
    }
  });
}

function openSshProfileModal() {
  openFormModal({
    title: 'Add SSH SOCKS Tunnel',
    size: 'md',
    submitLabel: 'Save SSH Profile',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      body.innerHTML = `
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="sshLabel">Label</label>
            <input class="field-input" id="sshLabel" type="text" autocomplete="off" placeholder="e.g. VPS NL" />
          </div>
          <div class="field-group">
            <label class="field-label" for="sshCountry">Country Hint</label>
            <input class="field-input" id="sshCountry" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. NL" />
          </div>
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="sshHost">Host</label>
            <input class="field-input" id="sshHost" type="text" autocomplete="off" spellcheck="false" placeholder="vps.example.com" />
          </div>
          <div class="field-group">
            <label class="field-label" for="sshPort">Port</label>
            <input class="field-input" id="sshPort" type="number" data-stepper="true" min="1" max="65535" step="1" value="22" />
          </div>
        </div>
        <div class="field-group">
          <label class="field-label" for="sshUser">Username</label>
          <input class="field-input" id="sshUser" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. tunnel" />
        </div>
        <div class="field-group">
          <label class="field-label" for="sshKnownHosts">Pinned known_hosts Entry</label>
          <input class="field-input" id="sshKnownHosts" type="text" autocomplete="off" spellcheck="false" placeholder="vps.example.com ssh-ed25519 <pubkey>" />
        </div>
        <div class="field-group">
          <div class="field-label-row">
            <label class="field-label" for="sshKey">Private Key PEM (optional if ssh-agent used)</label>
            <button type="button" class="btn btn--sm" id="sshPickKeyBtn">${ICONS.file} Load Key File</button>
          </div>
          <textarea class="field-textarea field-textarea--code" id="sshKey" autocomplete="off" spellcheck="false" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea>
        </div>
      `;
      initSteppers(body);
      const pickKeyBtn = body.querySelector('#sshPickKeyBtn');
      pickKeyBtn.addEventListener('click', async () => {
        if (pickKeyBtn.disabled || ctx.isClosed()) {
          return;
        }
        pickKeyBtn.disabled = true;
        try {
          const picked = await networkApi.pickSshKeyFile();
          if (ctx.isClosed() || !picked || picked.canceled) {
            return;
          }
          body.querySelector('#sshKey').value = picked.content || '';
          showToast(`Loaded ${picked.fileName}.`, 'ok');
        } catch (err) {
          if (!ctx.isClosed()) {
            showToast(formatIpcError(err), 'err');
          }
        } finally {
          if (!ctx.isClosed()) {
            pickKeyBtn.disabled = false;
          }
        }
      });
    },
    onSubmit: async (body) => {
      await networkApi.saveSshProfile({
        label: body.querySelector('#sshLabel').value.trim(),
        host: body.querySelector('#sshHost').value.trim(),
        port: Number(body.querySelector('#sshPort').value || 22),
        username: body.querySelector('#sshUser').value.trim(),
        knownHostsEntry: body.querySelector('#sshKnownHosts').value.trim(),
        privateKeyPem: body.querySelector('#sshKey').value.trim() || undefined,
        countryHint: body.querySelector('#sshCountry').value.trim() || undefined
      });
      showToast('SSH profile encrypted in vault.', 'ok');
      await refreshSettingsAndDeck();
    }
  });
}

function svgToBase64DataUrl(svgText) {
  const raw = String(svgText || '');
  if (typeof TextEncoder === 'function' && typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(raw);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]);
    }
    return `data:image/svg+xml;base64,${btoa(bin)}`;
  }
  if (typeof Buffer !== 'undefined') {
    return `data:image/svg+xml;base64,${Buffer.from(raw, 'utf8').toString('base64')}`;
  }
  return `data:image/svg+xml;base64,${btoa(raw)}`;
}

function formatRelayTimestamp(ts) {
  if (!ts) {
    return 'Never';
  }
  try {
    return new Date(Number(ts)).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return String(ts);
  }
}

function openMobilePairModal({ relayStatus, onPaired }) {
  let pairResult = null;
  const workerReady = Boolean(relayStatus?.workerConfigured);

  openFormModal({
    title: 'Pair Mobile Device',
    size: 'md',
    submitLabel: 'Generate QR',
    submittingLabel: 'Generating...',
    onOpenChange: overlayHook,
    renderContent: (body, _close, ctx) => {
      body.innerHTML = `
        <div id="mobilePairFormStep">
          <div class="field-hint">
            Generates an end-to-end encrypted AES-256-GCM pairing QR code. Keys live strictly in your local vault and the QR URL fragment.
          </div>
          <div class="field-row">
            <div class="field-group">
              <label class="field-label" for="mobilePairLabelInput">Device Label</label>
              <input class="field-input" id="mobilePairLabelInput" type="text" autocomplete="off" spellcheck="false" value="My Phone" placeholder="e.g. Pixel 9" />
            </div>
            <div class="field-group">
              <label class="field-label" for="mobilePairModeSelect">Connection Mode</label>
              <select class="field-select rj-select" id="mobilePairModeSelect">
                <option value="lan">LAN / Tailscale</option>
                <option value="worker"${workerReady ? '' : ' disabled'}>Self-Hosted Worker${workerReady ? '' : ' (configure URL first)'}</option>
              </select>
            </div>
          </div>
        </div>
        <div class="mobile-relay-qr-stage" id="mobilePairQrStage" hidden>
          <div class="mobile-relay-qr-frame">
            <img class="mobile-relay-qr-img" id="mobileRelayQrImg" alt="Mobile companion pairing QR code" width="220" height="220" />
          </div>
          <div class="mobile-relay-qr-meta" id="mobilePairQrMeta"></div>
          <div class="mobile-relay-qr-actions">
            <button type="button" class="btn btn--accent-soft btn--sm" id="mobileRelayCopyLinkBtn">${ICONS.copy} Copy Link</button>
          </div>
          <div class="field-hint">
            Scan this code on your phone or open the copied link. Keep the link private; the fragment contains your E2EE key and is never sent to any server.
          </div>
        </div>
      `;
      CustomSelect.initAll(body, { onOpenChange: overlayHook });
      const copyBtn = body.querySelector('#mobileRelayCopyLinkBtn');
      copyBtn.addEventListener('click', async () => {
        if (!pairResult?.url || ctx.isClosed()) {
          return;
        }
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(pairResult.url);
            showToast('Pairing link copied to clipboard.', 'ok');
          } else {
            showToast('Clipboard unavailable.', 'warn');
          }
        } catch {
          showToast('Failed to copy pairing link.', 'err');
        }
      });
    },
    onSubmit: async (body, _close, ctx) => {
      const label = body.querySelector('#mobilePairLabelInput').value.trim() || 'Mobile Device';
      const mode = body.querySelector('#mobilePairModeSelect').value === 'worker' ? 'worker' : 'lan';
      if (mode === 'worker' && !workerReady) {
        throw new Error('Configure a self-hosted HTTPS Worker URL first.');
      }
      const res = await mobileRelayApi.pair({ label, mode });
      if (!res || !res.svg || !res.url) {
        throw new Error('Desktop backend did not return a pairing QR code.');
      }
      pairResult = res;
      const formStep = body.querySelector('#mobilePairFormStep');
      const qrStage = body.querySelector('#mobilePairQrStage');
      const qrImg = body.querySelector('#mobileRelayQrImg');
      const qrMeta = body.querySelector('#mobilePairQrMeta');
      if (formStep) {
        formStep.hidden = true;
      }
      if (qrStage) {
        qrStage.hidden = false;
      }
      if (qrImg) {
        qrImg.setAttribute('src', svgToBase64DataUrl(res.svg));
      }
      if (qrMeta) {
        const modeText = res.mode === 'worker' ? 'Self-Hosted Worker' : 'LAN / Tailscale';
        qrMeta.textContent = `${res.label || label} - ${modeText}`;
      }
      ctx.setSubmitVisible(false);
      ctx.cancelBtn.textContent = 'Done';
      if (typeof onPaired === 'function') {
        await onPaired(res);
      }
      return false;
    }
  });
}

function openBackupModal(mode) {
  const isExport = mode === 'export';
  openFormModal({
    title: isExport ? 'Export Encrypted Backup' : 'Import Encrypted Backup',
    size: 'sm',
    submitLabel: isExport ? 'Export Backup' : 'Import Backup',
    onOpenChange: overlayHook,
    renderContent: (body) => {
      body.innerHTML = `
        <div class="field-hint">
          ${
            isExport
              ? 'Encrypts account metadata, folders, projects, network profiles, and vault secrets using scrypt + AES-256-GCM. Browser sign-in cookies are never included.'
              : 'Decrypts and replaces local metadata and profile secrets. Active views sleep, routes disconnect, auto-approve resets to OFF, and only media block rules import.'
          }
        </div>
        <div class="field-group">
          <label class="field-label" for="backupPassInput">Backup Password (minimum 8 characters)</label>
          <input class="field-input" id="backupPassInput" type="password" autocomplete="new-password" placeholder="Enter passphrase" />
        </div>
      `;
    },
    onSubmit: async (body) => {
      const password = body.querySelector('#backupPassInput').value;
      if (password.length < 8) {
        throw new Error('Password must be at least 8 characters.');
      }
      const res = isExport
        ? await exportEncryptedBackup({ password })
        : await importEncryptedBackup({ password });
      if (res?.canceled) {
        return true;
      }
      showToast(
        isExport
          ? `Backup exported (${res?.counts?.accounts ?? 0} accounts).`
          : `Backup imported (${res?.counts?.accounts ?? 0} accounts).`,
        'ok'
      );
      await refreshSettingsAndDeck();
      return true;
    }
  });
}

export function renderSettingsPage(container, stateInput) {
  const st = stateInput || getState();
  const status = st?.status || {};
  const vault = status.vault || {};
  const baseSettingsData = st?.settingsData || {
    globalHotkey: status.globalHotkey || 'ctrl+alt+v',
    autoSleepMinutes: 0,
    autoConnectRoute: false,
    studioSoundEnabled: false,
    lastGlobalProfileId: null,
    defaultIsolation: {
      timezoneMode: 'auto',
      customTimezone: 'Asia/Singapore',
      languageMode: 'auto',
      customLanguage: 'en-SG',
      geolocation: 'block',
      blockWebrtc: true
    },
    places: [
      { timezone: 'Asia/Singapore', language: 'en-SG' },
      { timezone: 'Asia/Tokyo', language: 'ja-JP' },
      { timezone: 'UTC', language: 'en-US' }
    ],
    sidecars: {
      wireproxy: { available: false, source: 'missing' },
      xray: { available: false, source: 'missing' }
    }
  };
  const settingsData = mergeSettingsOverlay(baseSettingsData, st?.settingsPendingPatch);
  const snap = st?.deckSnapshot || { profiles: [], routeGlobal: null };
  const profiles = snap.profiles || [];
  const routeGlobal = snap.routeGlobal || { phase: 'off', label: 'Blocked' };
  const activeTab = SETTINGS_TABS.some((t) => t.id === st.settingsTab) ? st.settingsTab : 'network';
  const formattedStatus = formatGlobalSettingsStatus(routeGlobal);

  setState({ settingsDirty: Boolean(st?.settingsPendingPatch) });

  const shell = document.createElement('section');
  shell.className = 'rc-settings-shell';
  shell.setAttribute('data-view', 'settings');
  shell.innerHTML = `
    <div class="rc-settings-topbar">
      <div class="rc-settings-tabs" role="tablist" aria-label="Settings Categories">
        ${SETTINGS_TABS.map(
          (tab) => `
          <button
            type="button"
            role="tab"
            class="rc-settings-tab-btn ${tab.id === activeTab ? 'active' : ''}"
            data-settings-tab="${tab.id}"
            aria-selected="${tab.id === activeTab ? 'true' : 'false'}"
          >
            ${ICONS[tab.icon]}
            <span>${tab.label}</span>
          </button>`
        ).join('')}
      </div>
      <span class="rc-autosave-indicator" id="settingsAutosaveStatus" aria-live="polite"${AUTOSAVE_TABS.has(activeTab) ? '' : ' hidden'}>Auto-save on</span>
    </div>

    <div class="rc-settings-scroll">
      <div class="rc-settings-pane ${activeTab === 'network' ? 'is-active' : ''}" role="tabpanel" data-settings-pane="network">
        <div class="rc-settings-section-head">
          <div>
            <h2 class="rc-settings-section-title">Network Profiles &amp; Hybrid Routing</h2>
            <p class="rc-settings-section-desc">Fail-closed routing profiles stored strictly in the OS-encrypted vault.</p>
          </div>
          <div class="rj-action-menu-wrap" id="setAddProfileWrap">
            <button type="button" class="btn btn--accent-soft btn--sm" id="setAddProfileBtn" aria-haspopup="menu" aria-expanded="false" aria-controls="setAddProfileMenu">${ICONS.plus} Add Profile ${ICONS.chevronDown}</button>
            <div class="rj-action-menu" id="setAddProfileMenu" role="menu" aria-label="Add network profile" hidden>
              <button type="button" role="menuitem" class="rj-action-menu-item" id="setImportWgBtn">${ICONS.shield} Import WireGuard (.conf)</button>
              <button type="button" role="menuitem" class="rj-action-menu-item" id="setImportXrBtn">${ICONS.globe} Import Xray (VLESS / VMess)</button>
              <button type="button" role="menuitem" class="rj-action-menu-item" id="setAddProxyBtn">${ICONS.sliders} Add SOCKS5 / HTTP Proxy</button>
              <button type="button" role="menuitem" class="rj-action-menu-item" id="setAddSshBtn">${ICONS.lock} Add SSH SOCKS Tunnel</button>
            </div>
          </div>
        </div>

        <div class="rc-settings-panel">
          <div class="rc-settings-row">
            <div class="rc-settings-status-row">
              <span class="${formattedStatus.dotClass}" id="settingsGlobalDot" aria-hidden="true"></span>
              <span class="truncate" id="setGlobalStatusText"></span>
            </div>
            <div class="inline-actions inline-actions--tight inline-actions--nowrap">
              <div class="rc-settings-sidecars" id="settingsSidecarsRegion"></div>
              <div id="settingsStatusDisconnectWrap"></div>
            </div>
          </div>
          <div class="rc-settings-row rc-settings-row-stack">
            <div class="profile-list" id="settingsProfileList"></div>
          </div>
          <label class="rc-settings-row rc-settings-row-clickable">
            <span class="rc-toggle-copy">
              <span class="rc-toggle-title">Auto-connect last global route on launch</span>
              <span class="rc-toggle-desc">Opt-in startup reconnect after orphan sidecar cleanup. App always starts Blocked.</span>
            </span>
            <span class="rj-switch"><input type="checkbox" id="setAutoConnectRoute" /><span class="rj-switch-track"></span></span>
          </label>
        </div>

        <div class="rc-settings-section-head mt-sm">
          <div>
            <h2 class="rc-settings-section-title">Mobile Companion</h2>
            <p class="rc-settings-section-desc">End-to-end encrypted companion PWA over LAN/Tailscale or your own Cloudflare Worker. Off by default.</p>
          </div>
          <div class="inline-actions inline-actions--tight inline-actions--nowrap">
            <span class="badge" id="mobileRelayStatusBadge">Off</span>
            <button type="button" class="btn btn--accent-soft btn--sm" id="mobileRelayPairBtn">${ICONS.link} Pair Device</button>
          </div>
        </div>

        <div class="rc-settings-panel" id="mobileRelayCard">
          <label class="rc-settings-row rc-settings-row-clickable" id="mobileRelayEnableRow">
            <span class="rc-toggle-copy">
              <span class="rc-toggle-title">Enable Mobile Companion Relay</span>
              <span class="rc-toggle-desc" id="mobileRelayStatusDesc">Disabled. No listener or worker socket runs until enabled.</span>
            </span>
            <span id="mobileRelayEnableSlot"></span>
          </label>

          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="mobileRelayInterfaceSelect">Bind Interface</label>
              <span class="rc-toggle-desc">Single network interface only (wildcard 0.0.0.0 is blocked)</span>
            </div>
            <div class="rc-settings-control-220">
              <select class="field-select rj-select" id="mobileRelayInterfaceSelect">
                <option value="127.0.0.1">127.0.0.1 (Loopback)</option>
              </select>
            </div>
          </div>

          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="mobileRelayPortInput">LAN Port</label>
              <span class="rc-toggle-desc">Default 18422. Serves PWA on /m/ and E2EE RPC on /rpc</span>
            </div>
            <div class="rc-settings-control-180">
              <input class="field-input tabular-nums" id="mobileRelayPortInput" type="number" data-stepper="true" min="1024" max="65535" step="1" value="18422" />
            </div>
          </div>

          <div class="rc-settings-row rc-settings-row-stack">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="mobileRelayWorkerUrlInput">Self-Hosted Worker URL (Optional)</label>
              <span class="rc-toggle-desc">HTTPS Cloudflare Worker URL from relay-worker/ for off-LAN access. Leave blank for LAN-only.</span>
            </div>
            <div class="mobile-relay-worker-row">
              <input class="field-input" id="mobileRelayWorkerUrlInput" type="text" autocomplete="off" spellcheck="false" placeholder="https://your-relay.workers.dev" />
              <button type="button" class="btn btn--sm" id="mobileRelayTestWorkerBtn">${ICONS.activity} Test</button>
              <button type="button" class="btn btn--sm" id="mobileRelaySaveWorkerBtn">${ICONS.check} Apply</button>
            </div>
            <div class="field-hint" id="mobileRelayWorkerHint" hidden></div>
          </div>

          <div class="rc-settings-row rc-settings-row-stack">
            <div class="mobile-relay-pairings-head">
              <span class="rc-toggle-title">Paired Devices</span>
              <span class="rc-toggle-desc" id="mobileRelayPairingsMeta">0 active</span>
            </div>
            <div class="profile-list" id="mobileRelayPairingsList"></div>
          </div>
        </div>
      </div>

      <div class="rc-settings-pane ${activeTab === 'privacy' ? 'is-active' : ''}" role="tabpanel" data-settings-pane="privacy">
        <div class="rc-settings-section-head">
          <div>
            <h2 class="rc-settings-section-title">Privacy Isolation Defaults</h2>
            <p class="rc-settings-section-desc">Applied to isolated Muse partitions. Changes auto-save automatically.</p>
          </div>
        </div>

        <div class="rc-settings-panel">
          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="isoTzMode">Timezone Mode</label>
              <span class="rc-toggle-desc">Match verified route exit country or override manually</span>
            </div>
            <div class="rc-settings-control-220">
              <select class="field-select rj-select" id="isoTzMode">
                <option value="auto">Auto (match route)</option>
                <option value="custom">Custom</option>
                <option value="system">System</option>
              </select>
            </div>
          </div>

          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="isoCustomTz">Custom Timezone</label>
              <span class="rc-toggle-desc">Enabled only when Timezone Mode is set to Custom</span>
            </div>
            <div class="rc-settings-control-220">
              <select class="field-select rj-select" id="isoCustomTz" data-searchable="true"></select>
            </div>
          </div>

          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="isoLangMode">Language Mode</label>
              <span class="rc-toggle-desc">Controls navigator language and Accept-Language alignment</span>
            </div>
            <div class="rc-settings-control-220">
              <select class="field-select rj-select" id="isoLangMode">
                <option value="auto">Auto (match route)</option>
                <option value="custom">Custom</option>
                <option value="system">System</option>
              </select>
            </div>
          </div>

          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="isoCustomLang">Custom Language (BCP 47)</label>
              <span class="rc-toggle-desc">Enabled only when Language Mode is set to Custom</span>
            </div>
            <div class="rc-settings-control-220">
              <input class="field-input" id="isoCustomLang" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. en-SG" />
            </div>
          </div>

          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="isoGeo">Geolocation</label>
              <span class="rc-toggle-desc">Block browser geolocation or spoof VPN city coordinates</span>
            </div>
            <div class="rc-settings-control-220">
              <select class="field-select rj-select" id="isoGeo">
                <option value="block">Block (Recommended)</option>
                <option value="fake">Spoof VPN city coordinates</option>
                <option value="system">Allow system</option>
              </select>
            </div>
          </div>

          <label class="rc-settings-row rc-settings-row-clickable">
            <span class="rc-toggle-copy">
              <span class="rc-toggle-title">Block non-proxied WebRTC UDP</span>
              <span class="rc-toggle-desc">Prevents STUN/TURN local and public IP leaks across partitions</span>
            </span>
            <span class="rj-switch"><input type="checkbox" id="isoWebrtc" /><span class="rj-switch-track"></span></span>
          </label>
        </div>
      </div>

      <div class="rc-settings-pane ${activeTab === 'workspace' ? 'is-active' : ''}" role="tabpanel" data-settings-pane="workspace">
        <div class="rc-settings-section-head">
          <div>
            <h2 class="rc-settings-section-title">Workspace &amp; Hotkeys</h2>
            <p class="rc-settings-section-desc">Global focus shortcut and idle partition hibernation policy.</p>
          </div>
        </div>

        <div class="rc-settings-panel">
          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="setHotkeySelect">Global Window Toggle Hotkey</label>
              <span class="rc-toggle-desc">Bring Musmul to the front or minimize from anywhere</span>
            </div>
            <div class="rc-settings-control-180">
              <select class="field-select rj-select" id="setHotkeySelect">
                <option value="ctrl+alt+v">Ctrl+Alt+V</option>
                <option value="ctrl+shift+v">Ctrl+Shift+V</option>
                <option value="alt+v">Alt+V</option>
                <option value="off">Off</option>
              </select>
            </div>
          </div>

          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <label class="rc-toggle-title" for="setAutoSleepInput">Idle Auto-Sleep (minutes)</label>
              <span class="rc-toggle-desc">Set to 0 to disable automatic view hibernation (max 240 min)</span>
            </div>
            <div class="rc-settings-control-180">
              <input class="field-input tabular-nums" id="setAutoSleepInput" type="number" data-stepper="true" min="0" max="240" step="5" />
            </div>
          </div>

          <label class="rc-settings-row rc-settings-row-clickable" id="setStudioSoundRow">
            <span class="rc-toggle-copy">
              <span class="rc-toggle-title">Studio completion sound</span>
              <span class="rc-toggle-desc">Play a subtle offline chime when Studio jobs finish or need review</span>
            </span>
            <span id="setStudioSoundSlot"></span>
          </label>
        </div>

        <div class="rc-settings-section-head mt-sm">
          <div>
            <h2 class="rc-settings-section-title">Keyboard Shortcuts</h2>
            <p class="rc-settings-section-desc">Built-in quick navigation bindings.</p>
          </div>
        </div>

        <div class="rc-settings-panel rc-settings-shortcuts-pad">
          <div class="shortcut-row">
            <span>Switch pages (Deck, Workforce, Studio, Connect, Settings, Group Chat)</span>
            <span class="keycap">Alt+1..6</span>
          </div>
          <div class="shortcut-row">
            <span>Switch Deck account (or Deck/Settings when empty)</span>
            <span class="keycap">Ctrl+1..9</span>
          </div>
          <div class="shortcut-row">
            <span>Open Settings</span>
            <span class="keycap">Ctrl+,</span>
          </div>
          <div class="shortcut-row">
            <span>Toggle Window Focus</span>
            <span class="keycap" id="hkActiveBadge">Ctrl+Alt+V</span>
          </div>
        </div>
      </div>

      <div class="rc-settings-pane ${activeTab === 'backup' ? 'is-active' : ''}" role="tabpanel" data-settings-pane="backup">
        <div class="rc-settings-section-head">
          <div>
            <h2 class="rc-settings-section-title">Encrypted Backup</h2>
            <p class="rc-settings-section-desc">Uses scrypt + AES-256-GCM. Browser cookies remain strictly local.</p>
          </div>
        </div>

        <div class="rc-settings-panel">
          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <span class="rc-toggle-title">Portable Metadata &amp; Vault Archive</span>
              <span class="rc-toggle-desc">On import, auto-approve resets to OFF and media grants retain only block rules.</span>
            </div>
            <div class="inline-actions inline-actions--tight inline-actions--nowrap">
              <button type="button" class="btn btn--accent-soft btn--sm" id="exportBackupBtn">${ICONS.download} Export Backup</button>
              <button type="button" class="btn btn--sm" id="importBackupBtn">${ICONS.upload} Import Backup</button>
            </div>
          </div>
        </div>

        <div class="rc-settings-section-head mt-sm">
          <div>
            <h2 class="rc-settings-section-title">Local Storage &amp; Vault Diagnostics</h2>
            <p class="rc-settings-section-desc">Live runtime metadata for troubleshooting and audits.</p>
          </div>
        </div>

        <div class="rc-settings-panel rc-settings-diag-pad">
          <div class="kv-grid" id="settingsDiagGrid">
            <span class="kv-key">App Version</span><span class="kv-value" id="diagVersion"></span>
            <span class="kv-key">Platform</span><span class="kv-value" id="diagPlatform"></span>
            <span class="kv-key">Data Directory</span><span class="kv-value" id="diagDataDir"></span>
            <span class="kv-key">SQLite Mode / Schema</span><span class="kv-value" id="diagDb"></span>
            <span class="kv-key">Vault Protection</span><span class="kv-value" id="diagVault"></span>
          </div>
        </div>
      </div>
    </div>
  `;

  container.appendChild(shell);

  // Hydrate Network tab (+ Add Profile menu)
  shell.querySelector('#setGlobalStatusText').textContent = formattedStatus.text;
  const autoConnectChk = shell.querySelector('#setAutoConnectRoute');
  if (autoConnectChk) {
    autoConnectChk.checked = settingsData.autoConnectRoute === true;
    autoConnectChk.addEventListener('change', async () => {
      const nextValue = Boolean(autoConnectChk.checked);
      autoConnectChk._saving = true;
      autoConnectChk.disabled = true;
      try {
        const seq = nextSliceSeq('settingsData');
        const updated = await updateSettings({ autoConnectRoute: nextValue });
        commitSliceIfCurrent('settingsData', seq, updated);
        if (updated && typeof updated.autoConnectRoute === 'boolean') {
          autoConnectChk.checked = updated.autoConnectRoute;
        }
      } catch (err) {
        autoConnectChk.checked = !nextValue;
        showToast(formatIpcError(err, 'Failed to update auto-connect setting.'), 'err');
      } finally {
        autoConnectChk._saving = false;
        autoConnectChk.disabled = false;
      }
    });
  }
  const addMenuWrap = shell.querySelector('#setAddProfileWrap');
  const addMenuBtn = shell.querySelector('#setAddProfileBtn');
  const addMenu = shell.querySelector('#setAddProfileMenu');
  const addMenuItems = Array.from(addMenu.querySelectorAll('[role="menuitem"]'));
  const closeAddMenu = () => {
    addMenu.hidden = true;
    addMenuWrap.classList.remove('is-open');
    addMenuBtn.setAttribute('aria-expanded', 'false');
  };
  const openAddMenu = () => {
    addMenu.hidden = false;
    addMenuWrap.classList.add('is-open');
    addMenuBtn.setAttribute('aria-expanded', 'true');
  };
  addMenuBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (addMenu.hidden) {
      openAddMenu();
    } else {
      closeAddMenu();
    }
  });
  addMenuBtn.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      openAddMenu();
      addMenuItems[0]?.focus();
    }
  });
  addMenu.addEventListener('keydown', (event) => {
    const idx = addMenuItems.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      addMenuItems[(idx + 1) % addMenuItems.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      addMenuItems[(idx - 1 + addMenuItems.length) % addMenuItems.length]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAddMenu();
      addMenuBtn.focus();
    }
  });
  const onDocClickMenu = (event) => {
    if (addMenu.hidden) {
      return;
    }
    if (!addMenuWrap.contains?.(event.target)) {
      closeAddMenu();
    }
  };
  const onDocKeyMenu = (event) => {
    if (event.key === 'Escape' && !addMenu.hidden) {
      closeAddMenu();
      addMenuBtn.focus();
    }
  };
  document.addEventListener('click', onDocClickMenu);
  document.addEventListener('keydown', onDocKeyMenu);

  const wireMenuAction = (selector, handler) => {
    shell.querySelector(selector).addEventListener('click', () => {
      closeAddMenu();
      handler();
    });
  };
  wireMenuAction('#setImportWgBtn', openImportWireguardModal);
  wireMenuAction('#setImportXrBtn', openImportXrayModal);
  wireMenuAction('#setAddProxyBtn', openManualProxyModal);
  wireMenuAction('#setAddSshBtn', openSshProfileModal);
  renderSettingsSidecars(shell.querySelector('#settingsSidecarsRegion'), settingsData);
  renderSettingsProfiles(shell.querySelector('#settingsProfileList'), profiles, routeGlobal);
  renderFallbackStatusDisconnect(
    shell.querySelector('#settingsStatusDisconnectWrap'),
    profiles,
    routeGlobal
  );

  // Hydrate Mobile Companion card (inside Network & Routing tab)
  let mobileRelayState = defaultMobileRelayStatus();
  let mobileRelayInterfaces = [];
  let mobileRelayPairings = [];
  let mobileRelayBusy = false;

  const relayStatusBadge = shell.querySelector('#mobileRelayStatusBadge');
  const relayStatusDesc = shell.querySelector('#mobileRelayStatusDesc');
  const relayPairBtn = shell.querySelector('#mobileRelayPairBtn');
  const relayIfaceSel = shell.querySelector('#mobileRelayInterfaceSelect');
  const relayPortInput = shell.querySelector('#mobileRelayPortInput');
  const relayWorkerInput = shell.querySelector('#mobileRelayWorkerUrlInput');
  const relayTestBtn = shell.querySelector('#mobileRelayTestWorkerBtn');
  const relaySaveWorkerBtn = shell.querySelector('#mobileRelaySaveWorkerBtn');
  const relayWorkerHint = shell.querySelector('#mobileRelayWorkerHint');
  const relayPairingsMeta = shell.querySelector('#mobileRelayPairingsMeta');
  const relayPairingsList = shell.querySelector('#mobileRelayPairingsList');

  const relayEnableSlot = shell.querySelector('#mobileRelayEnableSlot');
  const relayEnableSwitch = makeSwitchControl('mobileRelayEnabled', false, {
    ariaLabel: 'Enable Mobile Companion Relay'
  });
  if (relayEnableSlot?.parentNode) {
    relayEnableSlot.parentNode.insertBefore(relayEnableSwitch.wrap, relayEnableSlot);
    relayEnableSlot.remove();
  }
  const relayEnableChk = relayEnableSwitch.input;

  const renderMobileRelayInterfaces = (ifaces, selectedAddr) => {
    if (!relayIfaceSel) return;
    const list =
      Array.isArray(ifaces) && ifaces.length > 0
        ? ifaces
        : [{ address: '127.0.0.1', name: 'Loopback', kind: 'loopback', label: '127.0.0.1 (Loopback)' }];
    const hasSelected = list.some((i) => i.address === selectedAddr);
    const finalList =
      selectedAddr && !hasSelected
        ? [{ address: selectedAddr, name: 'Saved', kind: 'lan', label: selectedAddr }, ...list]
        : list;
    relayIfaceSel.innerHTML = '';
    for (const item of finalList) {
      const opt = document.createElement('option');
      opt.value = item.address;
      opt.textContent = item.label || `${item.address} (${item.name || item.kind || 'LAN'})`;
      relayIfaceSel.appendChild(opt);
    }
    relayIfaceSel.value = selectedAddr || finalList[0].address;
    CustomSelect.refresh(relayIfaceSel);
  };

  const renderMobileRelayPairings = (pairings) => {
    if (!relayPairingsList) return;
    const rows = Array.isArray(pairings) ? pairings : [];
    const activeCount = rows.filter((p) => !p.revokedAt).length;
    if (relayPairingsMeta) {
      relayPairingsMeta.textContent = `${activeCount} active`;
    }
    relayPairingsList.innerHTML = '';
    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'field-hint';
      empty.textContent = 'No paired devices yet. Enable the relay and click Pair Device to generate a QR code.';
      relayPairingsList.appendChild(empty);
      return;
    }
    for (const p of rows) {
      const isRevoked = Boolean(p.revokedAt);
      const row = document.createElement('div');
      row.className = isRevoked ? 'profile-row mobile-relay-pairing-revoked' : 'profile-row';
      row.setAttribute('data-pairing-id', p.id);

      const info = document.createElement('div');
      info.className = 'profile-row-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'profile-row-name';
      nameEl.textContent = p.label || p.id;
      const metaEl = document.createElement('div');
      metaEl.className = 'profile-row-meta';
      const modeLabel = p.mode === 'worker' ? 'WORKER' : 'LAN';
      const seenLabel = isRevoked
        ? `Revoked ${formatRelayTimestamp(p.revokedAt)}`
        : p.lastSeenAt
          ? `Last seen ${formatRelayTimestamp(p.lastSeenAt)}`
          : 'Never used';
      metaEl.textContent = `${modeLabel} - Created ${formatRelayTimestamp(p.createdAt)} - ${seenLabel}`;
      info.appendChild(nameEl);
      info.appendChild(metaEl);

      const actions = document.createElement('div');
      actions.className = 'profile-row-actions';
      const modeBadge = document.createElement('span');
      modeBadge.className = isRevoked ? 'badge' : p.mode === 'worker' ? 'badge badge--ok' : 'badge';
      modeBadge.textContent = isRevoked ? 'Revoked' : p.mode === 'worker' ? 'Worker' : 'LAN';
      actions.appendChild(modeBadge);

      if (!isRevoked) {
        const revBtn = document.createElement('button');
        revBtn.type = 'button';
        revBtn.className = 'btn btn--danger-quiet btn--sm';
        revBtn.setAttribute('data-revoke-pairing', p.id);
        revBtn.textContent = 'Revoke';
        revBtn.addEventListener('click', async () => {
          revBtn.disabled = true;
          try {
            await mobileRelayApi.revoke({ pairingId: p.id });
            showToast(`Revoked pairing "${p.label || p.id}".`, 'warn');
            await refreshMobileRelay();
          } catch (err) {
            revBtn.disabled = false;
            showToast(formatIpcError(err, 'Failed to revoke pairing.'), 'err');
          }
        });
        actions.appendChild(revBtn);
      }

      row.appendChild(info);
      row.appendChild(actions);
      relayPairingsList.appendChild(row);
    }
  };

  const applyMobileRelayStatus = (nextStatus, { syncInputs = true } = {}) => {
    mobileRelayState = { ...defaultMobileRelayStatus(), ...(nextStatus || {}) };
    if (relayEnableChk && !relayEnableChk._saving) {
      relayEnableChk.checked = Boolean(mobileRelayState.enabled);
    }
    if (relayStatusBadge) {
      if (mobileRelayState.lanError || mobileRelayState.workerError) {
        relayStatusBadge.className = 'badge badge--err';
        relayStatusBadge.textContent = 'Error';
      } else if (mobileRelayState.lanRunning && mobileRelayState.workerConnected) {
        relayStatusBadge.className = 'badge badge--ok';
        relayStatusBadge.textContent = `LAN + Worker (${mobileRelayState.workerPeers || 0})`;
      } else if (mobileRelayState.lanRunning) {
        relayStatusBadge.className = 'badge badge--ok';
        relayStatusBadge.textContent = 'LAN Listening';
      } else if (mobileRelayState.workerConnected) {
        relayStatusBadge.className = 'badge badge--ok';
        relayStatusBadge.textContent = `Worker (${mobileRelayState.workerPeers || 0})`;
      } else if (mobileRelayState.enabled) {
        relayStatusBadge.className = 'badge badge--warn';
        relayStatusBadge.textContent = 'Starting...';
      } else {
        relayStatusBadge.className = 'badge';
        relayStatusBadge.textContent = 'Off';
      }
    }
    if (relayStatusDesc) {
      if (mobileRelayState.lanError) {
        relayStatusDesc.textContent = `LAN error: ${mobileRelayState.lanError}`;
      } else if (mobileRelayState.workerError) {
        relayStatusDesc.textContent = `Worker error: ${mobileRelayState.workerError}`;
      } else if (mobileRelayState.lanRunning) {
        const extra = mobileRelayState.workerConfigured
          ? mobileRelayState.workerConnected
            ? ' | Worker connected'
            : ' | Worker connecting...'
          : '';
        relayStatusDesc.textContent = `Listening on ${mobileRelayState.lanUrl || `${mobileRelayState.bindHost}:${mobileRelayState.port}`}${extra}`;
      } else {
        relayStatusDesc.textContent =
          'Disabled. No listener or worker socket runs until enabled.';
      }
    }
    if (syncInputs) {
      if (relayIfaceSel) {
        renderMobileRelayInterfaces(mobileRelayInterfaces, mobileRelayState.bindHost);
      }
      if (relayPortInput && document.activeElement !== relayPortInput) {
        relayPortInput.value = String(mobileRelayState.port || 18422);
        syncStepper(relayPortInput);
      }
      if (relayWorkerInput && document.activeElement !== relayWorkerInput) {
        relayWorkerInput.value = String(mobileRelayState.workerBaseUrl || '');
      }
    }
  };

  const refreshMobileRelay = async () => {
    try {
      const [stRelay, ifaces, pairings] = await Promise.all([
        mobileRelayApi.status(),
        mobileRelayApi.interfaces(),
        mobileRelayApi.listPairings()
      ]);
      if (isDisposed) return;
      mobileRelayInterfaces = Array.isArray(ifaces) ? ifaces : [];
      mobileRelayPairings = Array.isArray(pairings) ? pairings : [];
      applyMobileRelayStatus(stRelay, { syncInputs: true });
      renderMobileRelayPairings(mobileRelayPairings);
    } catch {
      // Keep safe defaults when desktop backend is unavailable in tests
    }
  };

  const readMobileRelayConfigDraft = () => ({
    bindHost: relayIfaceSel?.value || mobileRelayState.bindHost || '127.0.0.1',
    port: Math.max(1024, Math.min(65535, Math.trunc(Number(relayPortInput?.value) || 18422))),
    workerBaseUrl: String(relayWorkerInput?.value || '').trim()
  });

  const saveMobileRelayConfig = async (patch, successMessage) => {
    if (mobileRelayBusy) return;
    mobileRelayBusy = true;
    try {
      const updated = await mobileRelayApi.configure(patch);
      applyMobileRelayStatus(updated, { syncInputs: true });
      if (successMessage) {
        showToast(successMessage, 'ok');
      }
    } catch (err) {
      showToast(formatIpcError(err, 'Failed to update Mobile Companion settings.'), 'err');
      await refreshMobileRelay();
    } finally {
      mobileRelayBusy = false;
    }
  };

  relayEnableChk.addEventListener('change', async () => {
    const wantEnabled = Boolean(relayEnableChk.checked);
    relayEnableChk._saving = true;
    relayEnableChk.disabled = true;
    relayEnableSwitch.wrap.classList.add('disabled');
    try {
      const draft = readMobileRelayConfigDraft();
      let updated;
      if (wantEnabled) {
        await mobileRelayApi.configure({ ...draft, enabled: true });
        updated = await mobileRelayApi.start();
        if (updated?.lanError) {
          showToast(`Mobile Companion error: ${updated.lanError}`, 'err');
        } else {
          showToast('Mobile Companion relay started.', 'ok');
        }
      } else {
        updated = await mobileRelayApi.stop();
        showToast('Mobile Companion relay stopped.', 'warn');
      }
      applyMobileRelayStatus(updated, { syncInputs: true });
    } catch (err) {
      relayEnableChk.checked = !wantEnabled;
      showToast(formatIpcError(err, 'Failed to toggle Mobile Companion relay.'), 'err');
    } finally {
      relayEnableChk._saving = false;
      relayEnableChk.disabled = false;
      relayEnableSwitch.wrap.classList.remove('disabled');
    }
  });

  relayIfaceSel?.addEventListener('change', () => {
    void saveMobileRelayConfig({ bindHost: relayIfaceSel.value }, 'Bind interface updated.');
  });

  relayPortInput?.addEventListener('change', () => {
    syncStepper(relayPortInput);
    const port = Math.max(1024, Math.min(65535, Math.trunc(Number(relayPortInput.value) || 18422)));
    relayPortInput.value = String(port);
    void saveMobileRelayConfig({ port }, `Mobile Companion port set to ${port}.`);
  });

  relaySaveWorkerBtn?.addEventListener('click', () => {
    const url = String(relayWorkerInput?.value || '').trim();
    void saveMobileRelayConfig(
      { workerBaseUrl: url },
      url ? 'Worker URL saved.' : 'Worker URL cleared (LAN-only).'
    );
  });

  relayTestBtn?.addEventListener('click', async () => {
    const url = String(relayWorkerInput?.value || '').trim();
    if (!url) {
      showToast('Enter an HTTPS Worker URL before testing.', 'warn');
      return;
    }
    relayTestBtn.disabled = true;
    if (relayWorkerHint) {
      relayWorkerHint.hidden = false;
      relayWorkerHint.textContent = 'Testing worker /health endpoint...';
    }
    try {
      const res = await mobileRelayApi.testWorker({ url });
      if (res?.ok) {
        const msg = `Worker healthy (${res.latencyMs ?? 0} ms) - ${res.normalizedUrl || url}`;
        if (relayWorkerHint) {
          relayWorkerHint.textContent = msg;
        }
        showToast(msg, 'ok');
      } else {
        const msg = res?.detail || 'Worker health check failed.';
        if (relayWorkerHint) {
          relayWorkerHint.textContent = msg;
        }
        showToast(msg, 'err');
      }
    } catch (err) {
      const msg = formatIpcError(err, 'Worker health check failed.');
      if (relayWorkerHint) {
        relayWorkerHint.textContent = msg;
      }
      showToast(msg, 'err');
    } finally {
      relayTestBtn.disabled = false;
    }
  });

  relayPairBtn?.addEventListener('click', () => {
    openMobilePairModal({
      relayStatus: mobileRelayState,
      onPaired: async () => {
        await refreshMobileRelay();
      }
    });
  });

  const unsubMobileRelay = mobileRelayApi.onChanged((payload) => {
    if (isDisposed) return;
    if (payload && typeof payload === 'object' && 'enabled' in payload) {
      applyMobileRelayStatus(payload, { syncInputs: false });
      void mobileRelayApi
        .listPairings()
        .then((list) => {
          if (!isDisposed) {
            mobileRelayPairings = Array.isArray(list) ? list : [];
            renderMobileRelayPairings(mobileRelayPairings);
          }
        })
        .catch(() => undefined);
    } else {
      void refreshMobileRelay();
    }
  });

  // Hydrate Privacy Isolation tab
  const iso = settingsData.defaultIsolation || {};
  const tzModeSel = shell.querySelector('#isoTzMode');
  const tzSel = shell.querySelector('#isoCustomTz');
  const langModeSel = shell.querySelector('#isoLangMode');
  const customLangInput = shell.querySelector('#isoCustomLang');
  const geoSel = shell.querySelector('#isoGeo');
  const webrtcChk = shell.querySelector('#isoWebrtc');

  for (const place of settingsData.places || []) {
    const opt = document.createElement('option');
    opt.value = place.timezone;
    opt.textContent = `${place.timezone} (${place.language})`;
    tzSel.appendChild(opt);
  }
  tzModeSel.value = iso.timezoneMode || 'auto';
  tzSel.value = iso.customTimezone || 'Asia/Singapore';
  langModeSel.value = iso.languageMode || 'auto';
  customLangInput.value = iso.customLanguage || 'en-SG';
  geoSel.value = iso.geolocation || 'block';
  webrtcChk.checked = iso.blockWebrtc !== false;

  // Hydrate Workspace & Hotkeys tab
  const formatHotkeyLabel = (raw) => {
    const value = String(raw || '').trim();
    if (!value || value.toLowerCase() === 'off') {
      return 'Off';
    }
    return value
      .split('+')
      .map((part) => {
        const p = part.trim();
        if (!p) return '';
        return p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1).toLowerCase();
      })
      .filter(Boolean)
      .join('+');
  };
  const hkSel = shell.querySelector('#setHotkeySelect');
  const sleepInput = shell.querySelector('#setAutoSleepInput');
  const hkBadge = shell.querySelector('#hkActiveBadge');
  hkSel.value = settingsData.globalHotkey || 'ctrl+alt+v';
  sleepInput.value = String(settingsData.autoSleepMinutes || 0);
  hkBadge.textContent = formatHotkeyLabel(hkSel.value);

  const soundSlot = shell.querySelector('#setStudioSoundSlot');
  const soundSwitch = makeSwitchControl(
    'setStudioSoundEnabled',
    settingsData.studioSoundEnabled === true,
    { ariaLabel: 'Studio completion sound' }
  );
  if (soundSlot?.parentNode) {
    soundSlot.parentNode.insertBefore(soundSwitch.wrap, soundSlot);
    soundSlot.remove();
  }
  const soundChk = soundSwitch.input;
  soundChk.addEventListener('change', async () => {
    const nextValue = Boolean(soundChk.checked);
    soundChk._saving = true;
    soundChk.disabled = true;
    soundSwitch.wrap.classList.add('disabled');
    try {
      const seq = nextSliceSeq('settingsData');
      const updated = await updateSettings({ studioSoundEnabled: nextValue });
      commitSliceIfCurrent('settingsData', seq, updated);
      if (updated && typeof updated.studioSoundEnabled === 'boolean') {
        soundChk.checked = updated.studioSoundEnabled;
      }
    } catch (err) {
      soundChk.checked = !nextValue;
      showToast(formatIpcError(err, 'Failed to update Studio sound setting.'), 'err');
    } finally {
      soundChk._saving = false;
      soundChk.disabled = false;
      soundSwitch.wrap.classList.remove('disabled');
    }
  });

  // Hydrate Backup & Diagnostics tab
  shell.querySelector('#exportBackupBtn').addEventListener('click', () => openBackupModal('export'));
  shell.querySelector('#importBackupBtn').addEventListener('click', () => openBackupModal('import'));
  shell.querySelector('#diagVersion').textContent = String(status.version || '0.1.0-dev.0');
  shell.querySelector('#diagPlatform').textContent = String(status.platform || 'unknown');
  shell.querySelector('#diagDataDir').textContent = String(status.dataDir || 'unavailable');
  shell.querySelector('#diagDb').textContent = `${status.dbMode || 'offline'} / v${status.dbSchemaVersion || 0}`;
  shell.querySelector('#diagVault').textContent = `${vault.level || 'plain'} (${vault.backend || 'unknown'}, entries: ${vault.entryCount || 0})`;

  // Progressive enhancement for CustomSelect and NumberStepper
  CustomSelect.initAll(shell, { onOpenChange: overlayHook });
  initSteppers(shell);
  void refreshMobileRelay();

  let prevTzDisabled = null;
  const syncIsolationFieldStates = () => {
    const tzDisabled = tzModeSel.value !== 'custom';
    tzSel.disabled = tzDisabled;
    if (prevTzDisabled !== tzDisabled) {
      prevTzDisabled = tzDisabled;
      CustomSelect.refresh(tzSel);
    }
    customLangInput.disabled = langModeSel.value !== 'custom';
  };
  syncIsolationFieldStates();

  // Debounced auto-save status indicator scoped to auto-save tabs with revert timer
  const statusEl = shell.querySelector('#settingsAutosaveStatus');
  let isDisposed = false;
  let savedRevertTimer = null;

  const clearSavedRevertTimer = () => {
    if (savedRevertTimer !== null) {
      clearTimeout(savedRevertTimer);
      savedRevertTimer = null;
    }
  };

  const syncAutosaveVisibility = (tabId) => {
    if (statusEl) {
      statusEl.hidden = !AUTOSAVE_TABS.has(tabId);
    }
  };

  // Tab switching (animates pane only on explicit user switch, never double-fading on route mount)
  const tabBtns = Array.from(shell.querySelectorAll('[data-settings-tab]'));
  const panes = Array.from(shell.querySelectorAll('[data-settings-pane]'));
  let currentTab = activeTab;
  const tabAnimTimers = new Map();
  const clearTabAnim = (pane) => {
    const prevTimer = tabAnimTimers.get(pane);
    if (prevTimer !== undefined) {
      clearTimeout(prevTimer);
      tabAnimTimers.delete(pane);
    }
    if (pane._tabAnimEnd && typeof pane.removeEventListener === 'function') {
      pane.removeEventListener('animationend', pane._tabAnimEnd);
      pane._tabAnimEnd = null;
    }
    pane.classList.remove('is-tab-entering');
  };
  const prefersReducedMotion = () =>
    Boolean(
      typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)')?.matches
    );
  for (const btn of tabBtns) {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-settings-tab') || 'network';
      if (targetTab === currentTab) {
        return;
      }
      currentTab = targetTab;
      closeAddMenu();
      CustomSelect.closeAll();
      setState({ settingsTab: targetTab });
      syncAutosaveVisibility(targetTab);
      for (const peer of tabBtns) {
        const active = peer.getAttribute('data-settings-tab') === targetTab;
        peer.classList.toggle('active', active);
        peer.setAttribute('aria-selected', active ? 'true' : 'false');
      }
      const skipAnim = prefersReducedMotion();
      for (const pane of panes) {
        const isTarget = pane.getAttribute('data-settings-pane') === targetTab;
        clearTabAnim(pane);
        pane.classList.toggle('is-active', isTarget);
        if (isTarget && !skipAnim) {
          pane.classList.add('is-tab-entering');
          const onEnd = () => clearTabAnim(pane);
          pane._tabAnimEnd = onEnd;
          pane.addEventListener?.('animationend', onEnd);
          tabAnimTimers.set(pane, setTimeout(onEnd, 200));
        }
      }
    });
  }

  const setSaveIndicator = (stateName, err) => {
    if (isDisposed || !statusEl) return;
    clearSavedRevertTimer();
    statusEl.classList.remove('is-saving', 'is-saved', 'is-error');
    if (stateName === 'pending') {
      statusEl.textContent = 'Unsaved changes...';
    } else if (stateName === 'saving') {
      statusEl.classList.add('is-saving');
      statusEl.textContent = 'Saving…';
    } else if (stateName === 'saved') {
      statusEl.classList.add('is-saved');
      statusEl.textContent = 'Saved';
      savedRevertTimer = setTimeout(() => {
        savedRevertTimer = null;
        if (!isDisposed && statusEl && statusEl.classList.contains('is-saved')) {
          statusEl.classList.remove('is-saved');
          statusEl.textContent = 'Auto-save on';
        }
      }, SAVED_REVERT_MS);
    } else if (stateName === 'error') {
      statusEl.classList.add('is-error');
      statusEl.textContent = 'Save failed';
      showToast(formatIpcError(err, 'Failed to save settings.'), 'err');
    } else {
      statusEl.textContent = 'Auto-save on';
    }
  };

  const dirtyKeys = new Set();

  const buildDeltaPayload = () => {
    const full = {
      globalHotkey: hkSel.value,
      autoSleepMinutes: Math.max(0, Math.min(240, Math.trunc(Number(sleepInput.value) || 0))),
      defaultIsolation: {
        timezoneMode: tzModeSel.value,
        customTimezone: tzSel.value,
        languageMode: langModeSel.value,
        customLanguage: customLangInput.value.trim(),
        geolocation: geoSel.value,
        blockWebrtc: webrtcChk.checked
      }
    };
    if (dirtyKeys.size === 0) {
      return full;
    }
    const patch = {};
    for (const key of dirtyKeys) {
      patch[key] = full[key];
    }
    dirtyKeys.clear();
    return patch;
  };

  const saver = createDebouncedSaver({
    delayMs: 400,
    getPayload: buildDeltaPayload,
    saveFn: async (payload) => {
      const seq = nextSliceSeq('settingsData');
      const updated = await updateSettings(payload);
      const stillDirty = saver.isDirty();
      const extraPatch = {
        settingsPendingPatch: stillDirty ? getState().settingsPendingPatch : null
      };
      if (!stillDirty && !isDisposed) {
        extraPatch.settingsDirty = false;
      }
      commitSliceIfCurrent('settingsData', seq, updated, extraPatch);
      if (!isDisposed && hkBadge) {
        hkBadge.textContent = formatHotkeyLabel(updated?.globalHotkey || 'off');
      }
      return updated;
    },
    onStateChange: setSaveIndicator
  });

  const unregisterFlusher = registerSettingsFlusher((opts) =>
    saver.flush({ ...opts, captureNow: true })
  );

  const scheduleSave = (key) => {
    if (key) {
      dirtyKeys.add(key);
    }
    syncIsolationFieldStates();
    syncStepper(sleepInput);
    const liveDelta = {};
    if (dirtyKeys.has('globalHotkey')) {
      liveDelta.globalHotkey = hkSel.value;
    }
    if (dirtyKeys.has('autoSleepMinutes')) {
      liveDelta.autoSleepMinutes = Math.max(
        0,
        Math.min(240, Math.trunc(Number(sleepInput.value) || 0))
      );
    }
    if (dirtyKeys.has('defaultIsolation')) {
      liveDelta.defaultIsolation = {
        timezoneMode: tzModeSel.value,
        customTimezone: tzSel.value,
        languageMode: langModeSel.value,
        customLanguage: customLangInput.value.trim(),
        geolocation: geoSel.value,
        blockWebrtc: webrtcChk.checked
      };
    }
    const nextPending = mergeSettingsOverlay(getState().settingsPendingPatch, liveDelta);
    setState({ settingsDirty: true, settingsPendingPatch: nextPending });
    saver.schedule();
  };

  for (const el of [tzModeSel, tzSel, langModeSel, customLangInput, geoSel, webrtcChk]) {
    el.addEventListener('change', () => scheduleSave('defaultIsolation'));
  }
  customLangInput.addEventListener('input', () => scheduleSave('defaultIsolation'));
  hkSel.addEventListener('change', () => scheduleSave('globalHotkey'));
  sleepInput.addEventListener('change', () => scheduleSave('autoSleepMinutes'));
  sleepInput.addEventListener('input', () => scheduleSave('autoSleepMinutes'));

  return () => {
    isDisposed = true;
    clearSavedRevertTimer();
    if (typeof unsubMobileRelay === 'function') {
      unsubMobileRelay();
    }
    document.removeEventListener('click', onDocClickMenu);
    document.removeEventListener('keydown', onDocKeyMenu);
    for (const pane of panes) {
      clearTabAnim(pane);
    }
    unregisterFlusher();
    if (saver.isDirty()) {
      void saver.flush({ captureNow: true });
    }
    CustomSelect.destroyAll(shell);
  };
}
