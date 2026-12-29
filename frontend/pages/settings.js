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
  exportEncryptedBackup,
  fetchAppInfo,
  fetchDeckSnapshot,
  fetchSettings,
  formatIpcError,
  importEncryptedBackup,
  networkApi,
  openLogsDir,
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
  { id: 'backup', label: 'Backup & Diagnostics', icon: 'database' },
  { id: 'about', label: 'About', icon: 'info' }
]);

const AUTOSAVE_TABS = new Set(['network', 'privacy', 'workspace']);
const SAVED_REVERT_MS = 2500;

function idleAutosaveLabel(tabId) {
  return tabId === 'network' ? 'Toggles save immediately' : 'Auto-save on';
}

function formatSanitizedSystemInfo(info) {
  const version = String(info?.version || '0.1.0-dev.0');
  const platform = String(info?.platform || 'unknown');
  const arch = String(info?.osArch || '').trim();
  const osRelease = String(info?.osRelease || '').trim();
  const osLine = [platform, arch].filter(Boolean).join(' ') + (osRelease ? ` (${osRelease})` : '');
  const dbMode = String(info?.dbMode || 'offline');
  const dbSchema = info?.dbSchemaVersion ?? 0;
  return [
    `Musmul v${version}`,
    `Platform: ${osLine}`,
    `Electron: ${String(info?.electronVersion || 'unknown')}`,
    `Chromium: ${String(info?.chromeVersion || 'unknown')}`,
    `Node.js: ${String(info?.nodeVersion || 'unknown')}`,
    `SQLite: ${dbMode} / schema v${dbSchema}`,
    'Telemetry: none (offline-first)'
  ].join('\n');
}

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
  const cf = settingsData?.sidecars?.cloudflared || getState().connectApiStatus?.sidecars?.cloudflared || null;
  const key = JSON.stringify({
    wpAvail: Boolean(wp?.available),
    wpSource: wp?.source || 'missing',
    xrAvail: Boolean(xr?.available),
    xrSource: xr?.source || 'on-demand',
    cfAvail: cf ? Boolean(cf.available) : null,
    cfSource: cf ? cf.source || 'missing' : null,
    installingXray
  });
  if (sidecarsEl._lastKey === key && sidecarsEl.childNodes.length > 0) {
    return;
  }
  sidecarsEl._lastKey = key;
  sidecarsEl.innerHTML = '';

  const makeSidecarChip = (name, info) => {
    const el = document.createElement('span');
    el.className = info?.available
      ? 'badge badge--neutral rc-sidecar-meta rc-sidecar-pill settings-sidecar-pill'
      : 'badge badge--warn rc-sidecar-pill settings-sidecar-pill';
    const dot = document.createElement('span');
    dot.className = `status-dot ${info?.available ? 'status-dot--ok' : 'status-dot--warn'}`;
    dot.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span');
    txt.textContent = `${name}: ${info?.source || 'missing'}`;
    el.appendChild(dot);
    el.appendChild(txt);
    return el;
  };

  sidecarsEl.appendChild(makeSidecarChip('wireproxy', wp));
  sidecarsEl.appendChild(makeSidecarChip('xray', xr));
  if (cf) {
    sidecarsEl.appendChild(makeSidecarChip('cloudflared', cf));
  }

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
          `${formatIpcError(err)} (Check your connection and retry to install Xray locally.)`,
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
      connectBtn.textContent = isConnectingThis ? 'Connecting…' : 'Connect Global';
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
  const closeToTrayChk = document.getElementById('setCloseToTray');
  if (closeToTrayChk && !closeToTrayChk._saving) {
    closeToTrayChk.checked = settingsData.closeToTray === true;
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
  const diagLogsDir = document.getElementById('diagLogsDir');
  if (diagLogsDir) {
    diagLogsDir.textContent = String(settingsData.logsDir || status.logsDir || 'unavailable');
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
        <div class="rc-settings-grid-host-port">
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
        <div class="rc-settings-grid-label-country">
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
      CustomSelect.initAll(body, { overlay: true, onOpenChange: overlayHook });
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
        <div class="rc-settings-grid-label-country">
          <div class="field-group">
            <label class="field-label" for="sshLabel">Label</label>
            <input class="field-input" id="sshLabel" type="text" autocomplete="off" placeholder="e.g. VPS NL" />
          </div>
          <div class="field-group">
            <label class="field-label" for="sshCountry">Country Hint</label>
            <input class="field-input" id="sshCountry" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. NL" />
          </div>
        </div>
        <div class="rc-settings-grid-host-port">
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
          <textarea class="field-textarea field-textarea--code field-textarea--compact" id="sshKey" rows="5" autocomplete="off" spellcheck="false" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea>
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
    closeToTray: false,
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
    <h1 class="sr-only">Settings</h1>
    <div class="rc-settings-topbar">
      <div class="rc-settings-tabs" role="tablist" aria-label="Settings Categories">
        ${SETTINGS_TABS.map(
          (tab) => `
          <button
            type="button"
            role="tab"
            id="settingsTab_${tab.id}"
            class="rc-settings-tab-btn ${tab.id === activeTab ? 'active' : ''}"
            data-settings-tab="${tab.id}"
            aria-controls="settingsPane_${tab.id}"
            aria-selected="${tab.id === activeTab ? 'true' : 'false'}"
            tabindex="${tab.id === activeTab ? '0' : '-1'}"
          >
            ${ICONS[tab.icon]}
            <span>${tab.label}</span>
          </button>`
        ).join('')}
      </div>
      <span class="rc-autosave-indicator" id="settingsAutosaveStatus" aria-live="polite"${AUTOSAVE_TABS.has(activeTab) ? '' : ' hidden'}>${idleAutosaveLabel(activeTab)}</span>
    </div>

    <div class="rc-settings-scroll">
      <div class="rc-settings-pane ${activeTab === 'network' ? 'is-active' : ''}" id="settingsPane_network" role="tabpanel" aria-labelledby="settingsTab_network" data-settings-pane="network">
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
            <span id="setAutoConnectRouteSlot"></span>
          </label>
        </div>
      </div>

      <div class="rc-settings-pane ${activeTab === 'privacy' ? 'is-active' : ''}" id="settingsPane_privacy" role="tabpanel" aria-labelledby="settingsTab_privacy" data-settings-pane="privacy">
        <div class="rc-settings-section-head">
          <div>
            <h2 class="rc-settings-section-title">Privacy Isolation Defaults</h2>
            <p class="rc-settings-section-desc">Applied to isolated Muse partitions. Changes save automatically.</p>
          </div>
        </div>

        <div class="rc-settings-panel">
          <div class="rc-settings-grid-2">
            <div class="field-group">
              <label class="rc-toggle-title" for="isoTzMode">Timezone Mode</label>
              <select class="field-select rj-select" id="isoTzMode">
                <option value="auto">Auto (match route)</option>
                <option value="custom">Custom</option>
                <option value="system">System</option>
              </select>
              <span class="rc-toggle-desc">Match verified route exit country or override manually</span>
            </div>

            <div class="field-group">
              <label class="rc-toggle-title" for="isoCustomTz">Custom Timezone</label>
              <select class="field-select rj-select" id="isoCustomTz" data-searchable="true"></select>
              <span class="rc-toggle-desc">Enabled only when Timezone Mode is set to Custom (IANA timezone)</span>
            </div>

            <div class="field-group">
              <label class="rc-toggle-title" for="isoLangMode">Language Mode</label>
              <select class="field-select rj-select" id="isoLangMode">
                <option value="auto">Auto (match route)</option>
                <option value="custom">Custom</option>
                <option value="system">System</option>
              </select>
              <span class="rc-toggle-desc">Controls navigator language and Accept-Language alignment</span>
            </div>

            <div class="field-group">
              <label class="rc-toggle-title" for="isoCustomLang">Custom Language (BCP 47)</label>
              <input class="field-input" id="isoCustomLang" type="text" autocomplete="off" spellcheck="false" placeholder="e.g. en-SG" />
              <span class="rc-toggle-desc">Enabled only when Language Mode is set to Custom</span>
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
            <span id="isoWebrtcSlot"></span>
          </label>
        </div>
      </div>

      <div class="rc-settings-pane ${activeTab === 'workspace' ? 'is-active' : ''}" id="settingsPane_workspace" role="tabpanel" aria-labelledby="settingsTab_workspace" data-settings-pane="workspace">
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

          <label class="rc-settings-row rc-settings-row-clickable" id="setCloseToTrayRow">
            <span class="rc-toggle-copy">
              <span class="rc-toggle-title">Keep running in system tray on close</span>
              <span class="rc-toggle-desc">Hide the window to the notification area instead of quitting</span>
            </span>
            <span id="setCloseToTraySlot"></span>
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
            <span>Switch pages (Deck, Workforce, Studio, Connect, Group Chat)</span>
            <span class="keycap">Alt+1..5</span>
          </div>
          <div class="shortcut-row">
            <span>Switch Deck account (or pages when empty)</span>
            <span class="keycap">Ctrl+1..9</span>
          </div>
          <div class="shortcut-row">
            <span>Open Settings</span>
            <span class="keycap">Alt+6 / Ctrl+,</span>
          </div>
          <div class="shortcut-row">
            <span>Toggle Window Focus</span>
            <span class="keycap" id="hkActiveBadge">Ctrl+Alt+V</span>
          </div>
        </div>
      </div>

      <div class="rc-settings-pane ${activeTab === 'backup' ? 'is-active' : ''}" id="settingsPane_backup" role="tabpanel" aria-labelledby="settingsTab_backup" data-settings-pane="backup">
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
          <button type="button" class="btn btn--sm" id="backupOpenLogsBtn">${ICONS.folderOpen} Open Logs Folder</button>
        </div>

        <div class="rc-settings-panel rc-settings-diag-pad">
          <div class="kv-grid" id="settingsDiagGrid">
            <span class="kv-key">App Version</span><span class="kv-value" id="diagVersion"></span>
            <span class="kv-key">Platform</span><span class="kv-value" id="diagPlatform"></span>
            <span class="kv-key">Data Directory</span><span class="kv-value" id="diagDataDir"></span>
            <span class="kv-key">Logs Directory</span><span class="kv-value" id="diagLogsDir"></span>
            <span class="kv-key">SQLite Mode / Schema</span><span class="kv-value" id="diagDb"></span>
            <span class="kv-key">Vault Protection</span><span class="kv-value" id="diagVault"></span>
          </div>
        </div>
      </div>

      <div class="rc-settings-pane ${activeTab === 'about' ? 'is-active' : ''}" id="settingsPane_about" role="tabpanel" aria-labelledby="settingsTab_about" data-settings-pane="about">
        <div class="rc-settings-panel about-hero-card">
          <div class="about-hero-main">
            <img class="about-logo" src="assets/logo_rj.png" alt="RJ" width="40" height="40" />
            <div class="about-hero-copy">
              <div class="about-title-row">
                <h2 class="about-wordmark">Musmul</h2>
                <span class="badge badge--accent mono tabular-nums" id="aboutVersionBadge"></span>
              </div>
              <p class="about-summary">Local-first, hardened desktop workstation for isolated Meta Muse accounts, fail-closed VPN/proxy routing, and direct protocol automation.</p>
            </div>
          </div>
          <button type="button" class="btn btn--sm" id="aboutCopyInfoBtn">${ICONS.copy} Copy System Info</button>
        </div>

        <div class="rc-settings-section-head mt-sm">
          <div>
            <h2 class="rc-settings-section-title">Zero Telemetry &amp; License</h2>
            <p class="rc-settings-section-desc">Privacy guarantees and open-source licensing summary.</p>
          </div>
        </div>

        <div class="rc-settings-panel">
          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <span class="rc-toggle-title">Offline-First &amp; Zero Telemetry</span>
              <span class="rc-toggle-desc">No analytics SDKs, no crash beacons, and no background phone-home calls.</span>
            </div>
            <span class="badge badge--ok">Verified</span>
          </div>
          <div class="rc-settings-row">
            <div class="rc-toggle-copy">
              <span class="rc-toggle-title">MIT License &amp; Third-Party Licenses</span>
              <span class="rc-toggle-desc">Copyright (c) 2026 Riiicil. Third-party notices and sidecar licenses are bundled in THIRD_PARTY_LICENSES.md.</span>
            </div>
            <span class="badge badge--neutral">MIT</span>
          </div>
        </div>

        <div class="rc-settings-section-head mt-sm">
          <div>
            <h2 class="rc-settings-section-title">Runtime Stack</h2>
            <p class="rc-settings-section-desc">Live versions reported by the local desktop runtime.</p>
          </div>
        </div>

        <div class="rc-settings-panel rc-settings-diag-pad">
          <div class="kv-grid" id="aboutRuntimeGrid">
            <span class="kv-key">App Version</span><span class="kv-value mono tabular-nums" id="aboutVersion"></span>
            <span class="kv-key">Electron</span><span class="kv-value mono tabular-nums" id="aboutElectron"></span>
            <span class="kv-key">Chromium</span><span class="kv-value mono tabular-nums" id="aboutChromium"></span>
            <span class="kv-key">Node.js</span><span class="kv-value mono tabular-nums" id="aboutNode"></span>
            <span class="kv-key">SQLite Schema / Mode</span><span class="kv-value mono tabular-nums" id="aboutSqlite"></span>
            <span class="kv-key">OS Platform / Arch</span><span class="kv-value mono tabular-nums" id="aboutOs"></span>
          </div>
        </div>

        <div class="rc-settings-section-head mt-sm">
          <div>
            <h2 class="rc-settings-section-title">Local Paths</h2>
            <p class="rc-settings-section-desc">Encrypted state, SQLite storage, and daily rotating redacted logs.</p>
          </div>
        </div>

        <div class="rc-settings-panel">
          <div class="rc-settings-row about-path-row">
            <div class="rc-toggle-copy">
              <span class="rc-toggle-title">Data Directory</span>
              <span class="rc-toggle-desc mono about-path-value" id="aboutDataDir"></span>
            </div>
          </div>
          <div class="rc-settings-row about-path-row">
            <div class="rc-toggle-copy">
              <span class="rc-toggle-title">Logs Directory</span>
              <span class="rc-toggle-desc mono about-path-value" id="aboutLogsDir"></span>
            </div>
            <button type="button" class="btn btn--sm" id="aboutOpenLogsBtn">${ICONS.folderOpen} Open Logs Folder</button>
          </div>
        </div>
      </div>
    </div>
  `;

  container.appendChild(shell);

  // Hydrate Network tab (+ Add Profile menu)
  shell.querySelector('#setGlobalStatusText').textContent = formattedStatus.text;
  const autoConnectSlot = shell.querySelector('#setAutoConnectRouteSlot');
  const autoConnectSwitch = makeSwitchControl(
    'setAutoConnectRoute',
    settingsData.autoConnectRoute === true,
    { ariaLabel: 'Auto-connect last global route on launch' }
  );
  if (autoConnectSlot?.parentNode) {
    autoConnectSlot.parentNode.insertBefore(autoConnectSwitch.wrap, autoConnectSlot);
    autoConnectSlot.remove();
  }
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
        if (updated && typeof updated.autoConnectRoute === 'boolean') {
          autoConnectChk.checked = updated.autoConnectRoute;
        }
      } catch (err) {
        autoConnectChk.checked = !nextValue;
        showToast(formatIpcError(err, 'Failed to update auto-connect setting.'), 'err');
      } finally {
        autoConnectChk._saving = false;
        autoConnectChk.disabled = false;
        autoConnectSwitch.wrap.classList.remove('disabled');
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

  // Hydrate Privacy Isolation tab
  const iso = settingsData.defaultIsolation || {};
  const tzModeSel = shell.querySelector('#isoTzMode');
  const tzSel = shell.querySelector('#isoCustomTz');
  const langModeSel = shell.querySelector('#isoLangMode');
  const customLangInput = shell.querySelector('#isoCustomLang');
  const geoSel = shell.querySelector('#isoGeo');
  const webrtcSlot = shell.querySelector('#isoWebrtcSlot');
  const webrtcSwitch = makeSwitchControl(
    'isoWebrtc',
    iso.blockWebrtc !== false,
    { ariaLabel: 'Block non-proxied WebRTC UDP' }
  );
  if (webrtcSlot?.parentNode) {
    webrtcSlot.parentNode.insertBefore(webrtcSwitch.wrap, webrtcSlot);
    webrtcSlot.remove();
  }
  const webrtcChk = webrtcSwitch.input;

  for (const place of settingsData.places || []) {
    const opt = document.createElement('option');
    opt.value = place.timezone;
    opt.textContent = place.timezone;
    tzSel.appendChild(opt);
  }
  tzModeSel.value = iso.timezoneMode || 'auto';
  tzSel.value = iso.customTimezone || 'Asia/Singapore';
  langModeSel.value = iso.languageMode || 'auto';
  customLangInput.value = iso.customLanguage || 'en-SG';
  geoSel.value = iso.geolocation || 'block';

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

  const closeToTraySlot = shell.querySelector('#setCloseToTraySlot');
  const closeToTraySwitch = makeSwitchControl(
    'setCloseToTray',
    settingsData.closeToTray === true,
    { ariaLabel: 'Keep running in system tray on close' }
  );
  if (closeToTraySlot?.parentNode) {
    closeToTraySlot.parentNode.insertBefore(closeToTraySwitch.wrap, closeToTraySlot);
    closeToTraySlot.remove();
  }
  const closeToTrayChk = closeToTraySwitch.input;
  closeToTrayChk.addEventListener('change', async () => {
    const nextValue = Boolean(closeToTrayChk.checked);
    closeToTrayChk._saving = true;
    closeToTrayChk.disabled = true;
    closeToTraySwitch.wrap.classList.add('disabled');
    try {
      const seq = nextSliceSeq('settingsData');
      const updated = await updateSettings({ closeToTray: nextValue });
      commitSliceIfCurrent('settingsData', seq, updated);
      if (updated && typeof updated.closeToTray === 'boolean') {
        closeToTrayChk.checked = updated.closeToTray;
      }
    } catch (err) {
      closeToTrayChk.checked = !nextValue;
      showToast(formatIpcError(err, 'Failed to update close-to-tray setting.'), 'err');
    } finally {
      closeToTrayChk._saving = false;
      closeToTrayChk.disabled = false;
      closeToTraySwitch.wrap.classList.remove('disabled');
    }
  });

  // Hydrate Backup & Diagnostics tab
  shell.querySelector('#exportBackupBtn').addEventListener('click', () => openBackupModal('export'));
  shell.querySelector('#importBackupBtn').addEventListener('click', () => openBackupModal('import'));
  shell.querySelector('#diagVersion').textContent = String(status.version || '0.1.0-dev.0');
  shell.querySelector('#diagPlatform').textContent = String(status.platform || 'unknown');
  shell.querySelector('#diagDataDir').textContent = String(status.dataDir || 'unavailable');
  shell.querySelector('#diagLogsDir').textContent = String(settingsData.logsDir || status.logsDir || 'unavailable');
  shell.querySelector('#diagDb').textContent = `${status.dbMode || 'offline'} / v${status.dbSchemaVersion || 0}`;
  shell.querySelector('#diagVault').textContent = `${vault.level || 'plain'} (${vault.backend || 'unknown'}, entries: ${vault.entryCount || 0})`;

  const bindOpenLogsButton = (btn) => {
    if (!btn) {
      return;
    }
    btn.addEventListener('click', async () => {
      if (btn.disabled) {
        return;
      }
      btn.disabled = true;
      try {
        const res = await openLogsDir();
        if (res && res.ok === false) {
          throw new Error(res.error || 'Failed to open logs folder.');
        }
      } catch (err) {
        showToast(formatIpcError(err, 'Failed to open logs folder.'), 'err');
      } finally {
        btn.disabled = false;
      }
    });
  };
  bindOpenLogsButton(shell.querySelector('#backupOpenLogsBtn'));
  bindOpenLogsButton(shell.querySelector('#aboutOpenLogsBtn'));

  // Hydrate About tab with immediate status fallback and live fetchAppInfo()
  let latestAppInfo = {
    version: status.version || '0.1.0-dev.0',
    platform: status.platform || 'unknown',
    dataDir: status.dataDir || 'unavailable',
    logsDir: settingsData.logsDir || status.logsDir || 'unavailable',
    electronVersion: '',
    chromeVersion: '',
    nodeVersion: '',
    osArch: '',
    osRelease: '',
    dbSchemaVersion: status.dbSchemaVersion || 0,
    dbMode: status.dbMode || 'offline'
  };
  let aboutInfoRequested = false;

  const applyAboutInfo = (info) => {
    if (!info) {
      return;
    }
    latestAppInfo = { ...latestAppInfo, ...info };
    const version = String(latestAppInfo.version || '0.1.0-dev.0');
    const osText = [latestAppInfo.platform || 'unknown', latestAppInfo.osArch || '']
      .filter(Boolean)
      .join(' ') + (latestAppInfo.osRelease ? ` (${latestAppInfo.osRelease})` : '');

    shell.querySelector('#aboutVersionBadge').textContent = `v${version}`;
    shell.querySelector('#aboutVersion').textContent = version;
    shell.querySelector('#aboutElectron').textContent = latestAppInfo.electronVersion || 'unavailable';
    shell.querySelector('#aboutChromium').textContent = latestAppInfo.chromeVersion || 'unavailable';
    shell.querySelector('#aboutNode').textContent = latestAppInfo.nodeVersion || 'unavailable';
    shell.querySelector('#aboutSqlite').textContent = `${latestAppInfo.dbMode || 'offline'} / v${latestAppInfo.dbSchemaVersion ?? 0}`;
    shell.querySelector('#aboutOs').textContent = osText;
    shell.querySelector('#aboutDataDir').textContent = String(latestAppInfo.dataDir || 'unavailable');
    shell.querySelector('#aboutLogsDir').textContent = String(latestAppInfo.logsDir || 'unavailable');
  };
  applyAboutInfo(latestAppInfo);

  const loadAboutInfo = () => {
    if (aboutInfoRequested) {
      return;
    }
    aboutInfoRequested = true;
    void fetchAppInfo()
      .then((info) => {
        if (!isDisposed && info) {
          applyAboutInfo(info);
        }
      })
      .catch(() => {
        aboutInfoRequested = false;
      });
  };
  if (activeTab === 'about') {
    loadAboutInfo();
  }

  const copyInfoBtn = shell.querySelector('#aboutCopyInfoBtn');
  if (copyInfoBtn) {
    copyInfoBtn.addEventListener('click', async () => {
      const text = formatSanitizedSystemInfo(latestAppInfo);
      try {
        if (!globalThis.navigator?.clipboard?.writeText) {
          throw new Error('Clipboard API is unavailable.');
        }
        await globalThis.navigator.clipboard.writeText(text);
        showToast('System info copied to clipboard.', 'ok');
      } catch (err) {
        showToast(formatIpcError(err, 'Failed to copy system info.'), 'err');
      }
    });
  }

  // Progressive enhancement for CustomSelect and NumberStepper
  CustomSelect.initAll(shell, { overlay: true, onOpenChange: overlayHook });
  initSteppers(shell);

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
      const show = AUTOSAVE_TABS.has(tabId);
      statusEl.hidden = !show;
      if (
        show &&
        !statusEl.classList.contains('is-saving') &&
        !statusEl.classList.contains('is-saved') &&
        !statusEl.classList.contains('is-error')
      ) {
        statusEl.textContent = idleAutosaveLabel(tabId);
      }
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
    btn.addEventListener('keydown', (event) => {
      const idx = tabBtns.indexOf(btn);
      if (idx === -1) return;
      let nextIdx = -1;
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabBtns.length;
      else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabBtns.length) % tabBtns.length;
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = tabBtns.length - 1;
      if (nextIdx !== -1) {
        event.preventDefault?.();
        tabBtns[nextIdx]?.focus?.();
        tabBtns[nextIdx]?.click?.();
      }
    });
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
      if (targetTab === 'about') {
        loadAboutInfo();
      }
      for (const peer of tabBtns) {
        const active = peer.getAttribute('data-settings-tab') === targetTab;
        peer.classList.toggle('active', active);
        peer.setAttribute('aria-selected', active ? 'true' : 'false');
        peer.setAttribute('tabindex', active ? '0' : '-1');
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
      statusEl.textContent = 'Unsaved changes…';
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
          statusEl.textContent = idleAutosaveLabel(currentTab);
        }
      }, SAVED_REVERT_MS);
    } else if (stateName === 'error') {
      statusEl.classList.add('is-error');
      statusEl.textContent = 'Save failed';
      showToast(formatIpcError(err, 'Failed to save settings.'), 'err');
    } else {
      statusEl.textContent = idleAutosaveLabel(currentTab);
    }
  };

  const dirtyKeys = new Set();
  const dirtyKeyGen = new Map();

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
    return patch;
  };

  const saver = createDebouncedSaver({
    delayMs: 400,
    getPayload: buildDeltaPayload,
    saveFn: async (payload) => {
      const sentKeys = Object.keys(payload || {});
      const sentGens = new Map(sentKeys.map((k) => [k, dirtyKeyGen.get(k) || 0]));
      const seq = nextSliceSeq('settingsData');
      try {
        const updated = await updateSettings(payload);
        for (const k of sentKeys) {
          if ((dirtyKeyGen.get(k) || 0) === sentGens.get(k)) {
            dirtyKeys.delete(k);
          }
        }
        const stillDirty = saver.isDirty() || dirtyKeys.size > 0;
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
      } catch (err) {
        for (const k of sentKeys) {
          dirtyKeys.add(k);
        }
        throw err;
      }
    },
    onStateChange: setSaveIndicator
  });

  const unregisterFlusher = registerSettingsFlusher((opts) =>
    saver.flush({ ...opts, captureNow: true })
  );

  const scheduleSave = (key) => {
    if (key) {
      dirtyKeys.add(key);
      dirtyKeyGen.set(key, (dirtyKeyGen.get(key) || 0) + 1);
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
