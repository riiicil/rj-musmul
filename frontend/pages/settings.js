import { initSteppers, syncStepper } from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { openConfirmModal, openFormModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import { showToast } from '../components/toast.js';
import { rerenderCurrentRoute, setModalOverlayDelta } from '../router.js';
import {
  exportEncryptedBackup,
  fetchDeckSnapshot,
  fetchSettings,
  importEncryptedBackup,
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

let busyNetworkAction = null;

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
  sidecarsEl.innerHTML = '';
  const wp = settingsData?.sidecars?.wireproxy;
  const xr = settingsData?.sidecars?.xray;

  const wpBadge = document.createElement('span');
  wpBadge.className = `badge ${wp?.available ? 'badge--ok' : 'badge--warn'}`;
  wpBadge.textContent = `wireproxy: ${wp?.source || 'missing'}`;
  sidecarsEl.appendChild(wpBadge);

  const xrBadge = document.createElement('span');
  xrBadge.className = `badge ${xr?.available ? 'badge--ok' : ''}`;
  xrBadge.textContent = `xray: ${xr?.source || 'on-demand'}`;
  sidecarsEl.appendChild(xrBadge);

  if (!xr?.available) {
    const installBtn = document.createElement('button');
    installBtn.type = 'button';
    installBtn.className = 'btn btn--sm';
    installBtn.id = 'installXrayBtn';
    installBtn.innerHTML = `${ICONS.download} Install Xray`;
    installBtn.addEventListener('click', async () => {
      installBtn.disabled = true;
      installBtn.textContent = 'Installing Xray...';
      try {
        const res = await networkApi.installXray();
        showToast(
          `Xray ${res?.version || ''} verified and installed locally.`,
          'ok'
        );
        await refreshSettingsAndDeck();
      } catch (err) {
        installBtn.disabled = false;
        installBtn.innerHTML = `${ICONS.download} Install Xray`;
        showToast(
          `${String(err?.message || err)} (Manual fallback: node scripts/fetch-xray.mjs)`,
          'err'
        );
      }
    });
    sidecarsEl.appendChild(installBtn);
  }
}

function renderSettingsProfiles(profList, profiles) {
  profList.innerHTML = '';
  if (!profiles || profiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'field-hint';
    empty.textContent = 'No network profiles saved. Secrets are stored strictly in the encrypted vault.';
    profList.appendChild(empty);
    return;
  }
  for (const prof of profiles) {
    const row = document.createElement('div');
    row.className = 'profile-row';
    const isConnectingThis = busyNetworkAction === prof.id;
    row.innerHTML = `
      <div class="profile-row-info">
        <div class="profile-row-name"></div>
        <div class="profile-row-meta"></div>
      </div>
      <div class="profile-row-actions">
        <button type="button" class="btn btn--primary btn--sm" data-connect="1">${isConnectingThis ? 'Connecting...' : 'Connect Global'}</button>
        <button type="button" class="btn btn--danger btn--sm" data-delete="1">Delete</button>
      </div>
    `;
    row.querySelector('.profile-row-name').textContent = prof.label;
    row.querySelector('.profile-row-meta').textContent = `${prof.kind.toUpperCase()} - ${prof.host}:${prof.port}${prof.country_hint ? ` (${prof.country_hint})` : ''}`;
    const connectBtn = row.querySelector('[data-connect]');
    connectBtn.disabled = busyNetworkAction !== null;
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
          res?.phase === 'connected' ? `Connected: ${prof.label}` : `Blocked: ${res?.error || 'Failed'}`,
          res?.phase === 'connected' ? 'ok' : 'err'
        );
        await refreshSettingsAndDeck();
      } catch (err) {
        showToast(String(err?.message || err), 'err');
      } finally {
        busyNetworkAction = null;
        patchSettingsLiveStatus();
      }
    });
    row.querySelector('[data-delete]').addEventListener('click', () => {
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
    profList.appendChild(row);
  }
}

function renderGlobalDisconnectButton(wrap, routeGlobal) {
  wrap.innerHTML = '';
  if (routeGlobal?.phase === 'connected' || routeGlobal?.phase === 'connecting') {
    const discBtn = document.createElement('button');
    discBtn.type = 'button';
    discBtn.className = 'btn btn--danger btn--sm mt-md';
    discBtn.id = 'settingsDisconnectGlobalBtn';
    discBtn.disabled = busyNetworkAction !== null;
    discBtn.textContent =
      busyNetworkAction === 'disconnect' ? 'Disconnecting...' : 'Disconnect Global Route';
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
        showToast(String(err?.message || err), 'err');
      } finally {
        busyNetworkAction = null;
        patchSettingsLiveStatus();
      }
    });
    wrap.appendChild(discBtn);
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

  const globalDot = document.getElementById('settingsGlobalDot');
  if (globalDot) {
    globalDot.className = `status-dot ${routeGlobal.phase === 'connected' ? 'status-dot--ok' : 'status-dot--err'}`;
  }
  const globalText = document.getElementById('setGlobalStatusText');
  if (globalText) {
    globalText.textContent =
      routeGlobal.phase === 'connected'
        ? `Global VPN Connected: ${routeGlobal.label}${routeGlobal.exitIp ? ` (${routeGlobal.exitIp})` : ''}`
        : 'Global Route: Blocked (Fail-Closed)';
  }
  const sidecarsEl = document.getElementById('settingsSidecarsRegion');
  if (sidecarsEl) {
    renderSettingsSidecars(sidecarsEl, settingsData);
  }
  renderSettingsProfiles(profList, snap.profiles || []);
  const discWrap = document.getElementById('settingsGlobalDisconnectWrap');
  if (discWrap) {
    renderGlobalDisconnectButton(discWrap, routeGlobal);
  }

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
            <input class="field-input" id="wgLabel" type="text" placeholder="SG WireGuard" />
          </div>
          <div class="field-group">
            <label class="field-label" for="wgCountry">Country Hint</label>
            <input class="field-input" id="wgCountry" type="text" placeholder="SG" />
          </div>
        </div>
        <div class="field-group">
          <div class="field-label-row">
            <label class="field-label" for="wgConf">WireGuard Configuration</label>
            <button type="button" class="btn btn--sm" id="wgPickFileBtn">${ICONS.file} Load .conf File</button>
          </div>
          <textarea class="field-textarea" id="wgConf" placeholder="[Interface]\nPrivateKey = ...\nAddress = 10.2.0.2/32\n[Peer]\nPublicKey = ...\nEndpoint = 1.2.3.4:51820"></textarea>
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
            showToast(String(err?.message || err), 'err');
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
            <input class="field-input" id="xrLabel" type="text" placeholder="JP VLESS" />
          </div>
          <div class="field-group">
            <label class="field-label" for="xrCountry">Country Hint</label>
            <input class="field-input" id="xrCountry" type="text" placeholder="JP" />
          </div>
        </div>
        <div class="field-group">
          <label class="field-label" for="xrLink">vless:// or vmess:// URI</label>
          <textarea class="field-textarea" id="xrLink" placeholder="vless://..."></textarea>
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
            <input class="field-input" id="mpLabel" type="text" placeholder="Residential Proxy" />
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
            <input class="field-input" id="mpHost" type="text" placeholder="proxy.example.com" />
          </div>
          <div class="field-group">
            <label class="field-label" for="mpPort">Port</label>
            <input class="field-input" id="mpPort" type="number" data-stepper="true" min="1" max="65535" step="1" value="1080" />
          </div>
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="mpUser">Username (optional)</label>
            <input class="field-input" id="mpUser" type="text" />
          </div>
          <div class="field-group">
            <label class="field-label" for="mpPass">Password (optional)</label>
            <input class="field-input" id="mpPass" type="password" />
          </div>
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="mpFront">Front Proxy Chain (host:port, optional)</label>
            <input class="field-input" id="mpFront" type="text" placeholder="127.0.0.1:7890" />
          </div>
          <div class="field-group">
            <label class="field-label" for="mpCountry">Country Hint</label>
            <input class="field-input" id="mpCountry" type="text" placeholder="US" />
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
            <input class="field-input" id="sshLabel" type="text" placeholder="VPS NL" />
          </div>
          <div class="field-group">
            <label class="field-label" for="sshCountry">Country Hint</label>
            <input class="field-input" id="sshCountry" type="text" placeholder="NL" />
          </div>
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label" for="sshHost">Host</label>
            <input class="field-input" id="sshHost" type="text" placeholder="vps.example.com" />
          </div>
          <div class="field-group">
            <label class="field-label" for="sshPort">Port</label>
            <input class="field-input" id="sshPort" type="number" data-stepper="true" min="1" max="65535" step="1" value="22" />
          </div>
        </div>
        <div class="field-group">
          <label class="field-label" for="sshUser">Username</label>
          <input class="field-input" id="sshUser" type="text" placeholder="tunnel" />
        </div>
        <div class="field-group">
          <label class="field-label" for="sshKnownHosts">Pinned known_hosts Entry</label>
          <input class="field-input" id="sshKnownHosts" type="text" placeholder="vps.example.com ssh-ed25519 AAAA..." />
        </div>
        <div class="field-group">
          <div class="field-label-row">
            <label class="field-label" for="sshKey">Private Key PEM (optional if ssh-agent used)</label>
            <button type="button" class="btn btn--sm" id="sshPickKeyBtn">${ICONS.file} Load Key File</button>
          </div>
          <textarea class="field-textarea" id="sshKey" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea>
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
            showToast(String(err?.message || err), 'err');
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
          <input class="field-input" id="backupPassInput" type="password" placeholder="Enter passphrase" />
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
      <span class="rc-autosave-indicator" id="settingsAutosaveStatus" aria-live="polite">Auto-save on</span>
    </div>

    <div class="rc-settings-scroll">
      <div class="rc-settings-pane ${activeTab === 'network' ? 'is-active' : ''}" data-settings-pane="network">
        <div class="rc-settings-section-head">
          <div>
            <h2 class="rc-settings-section-title">Network Profiles &amp; Hybrid Routing</h2>
            <p class="rc-settings-section-desc">Fail-closed routing profiles stored strictly in the OS-encrypted vault.</p>
          </div>
          <div class="inline-actions inline-actions--tight">
            <button type="button" class="btn btn--sm" id="setImportWgBtn">Import WireGuard</button>
            <button type="button" class="btn btn--sm" id="setImportXrBtn">Import Xray</button>
            <button type="button" class="btn btn--sm" id="setAddProxyBtn">Add Proxy</button>
            <button type="button" class="btn btn--sm" id="setAddSshBtn">Add SSH</button>
          </div>
        </div>

        <div class="rc-settings-panel">
          <div class="rc-settings-row">
            <div class="rc-settings-status-row">
              <span class="status-dot ${routeGlobal.phase === 'connected' ? 'status-dot--ok' : 'status-dot--err'}" id="settingsGlobalDot"></span>
              <span id="setGlobalStatusText"></span>
            </div>
            <div class="rc-settings-sidecars" id="settingsSidecarsRegion"></div>
          </div>
          <div class="rc-settings-row rc-settings-row-stack">
            <div class="profile-list" id="settingsProfileList"></div>
            <div id="settingsGlobalDisconnectWrap"></div>
          </div>
        </div>
      </div>

      <div class="rc-settings-pane ${activeTab === 'privacy' ? 'is-active' : ''}" data-settings-pane="privacy">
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
              <input class="field-input" id="isoCustomLang" type="text" placeholder="en-SG" />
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

      <div class="rc-settings-pane ${activeTab === 'workspace' ? 'is-active' : ''}" data-settings-pane="workspace">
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
        </div>

        <div class="rc-settings-section-head mt-sm">
          <div>
            <h2 class="rc-settings-section-title">Keyboard Shortcuts</h2>
            <p class="rc-settings-section-desc">Built-in quick navigation bindings.</p>
          </div>
        </div>

        <div class="rc-settings-panel rc-settings-shortcuts-pad">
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

      <div class="rc-settings-pane ${activeTab === 'backup' ? 'is-active' : ''}" data-settings-pane="backup">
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
            <div class="inline-actions inline-actions--tight">
              <button type="button" class="btn btn--primary btn--sm" id="exportBackupBtn">${ICONS.download} Export Encrypted Backup</button>
              <button type="button" class="btn btn--sm" id="importBackupBtn">${ICONS.upload} Import Encrypted Backup</button>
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

  // Hydrate Network tab
  shell.querySelector('#setGlobalStatusText').textContent =
    routeGlobal.phase === 'connected'
      ? `Global VPN Connected: ${routeGlobal.label}${routeGlobal.exitIp ? ` (${routeGlobal.exitIp})` : ''}`
      : 'Global Route: Blocked (Fail-Closed)';
  shell.querySelector('#setImportWgBtn').addEventListener('click', openImportWireguardModal);
  shell.querySelector('#setImportXrBtn').addEventListener('click', openImportXrayModal);
  shell.querySelector('#setAddProxyBtn').addEventListener('click', openManualProxyModal);
  shell.querySelector('#setAddSshBtn').addEventListener('click', openSshProfileModal);
  renderSettingsSidecars(shell.querySelector('#settingsSidecarsRegion'), settingsData);
  renderSettingsProfiles(shell.querySelector('#settingsProfileList'), profiles);
  renderGlobalDisconnectButton(shell.querySelector('#settingsGlobalDisconnectWrap'), routeGlobal);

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
  const hkSel = shell.querySelector('#setHotkeySelect');
  const sleepInput = shell.querySelector('#setAutoSleepInput');
  const hkBadge = shell.querySelector('#hkActiveBadge');
  hkSel.value = settingsData.globalHotkey || 'ctrl+alt+v';
  sleepInput.value = String(settingsData.autoSleepMinutes || 0);
  hkBadge.textContent = hkSel.value.toUpperCase();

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

  // Tab switching
  const tabBtns = Array.from(shell.querySelectorAll('[data-settings-tab]'));
  const panes = Array.from(shell.querySelectorAll('[data-settings-pane]'));
  for (const btn of tabBtns) {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-settings-tab') || 'network';
      CustomSelect.closeAll();
      setState({ settingsTab: targetTab });
      for (const peer of tabBtns) {
        const active = peer.getAttribute('data-settings-tab') === targetTab;
        peer.classList.toggle('active', active);
        peer.setAttribute('aria-selected', active ? 'true' : 'false');
      }
      for (const pane of panes) {
        pane.classList.toggle('is-active', pane.getAttribute('data-settings-pane') === targetTab);
      }
    });
  }

  // Debounced auto-save for Privacy Isolation and Workspace & Hotkeys
  const statusEl = shell.querySelector('#settingsAutosaveStatus');
  let isDisposed = false;

  const setSaveIndicator = (stateName, err) => {
    if (isDisposed || !statusEl) return;
    statusEl.classList.remove('is-saving', 'is-saved', 'is-error');
    if (stateName === 'pending') {
      statusEl.textContent = 'Unsaved changes...';
    } else if (stateName === 'saving') {
      statusEl.classList.add('is-saving');
      statusEl.textContent = 'Saving...';
    } else if (stateName === 'saved') {
      statusEl.classList.add('is-saved');
      statusEl.textContent = 'Saved';
    } else if (stateName === 'error') {
      statusEl.classList.add('is-error');
      statusEl.textContent = 'Save failed';
      showToast(String(err?.message || err || 'Failed to save settings.'), 'err');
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
        hkBadge.textContent = (updated?.globalHotkey || 'off').toUpperCase();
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
    unregisterFlusher();
    if (saver.isDirty()) {
      void saver.flush({ captureNow: true });
    }
    CustomSelect.destroyAll(shell);
  };
}
