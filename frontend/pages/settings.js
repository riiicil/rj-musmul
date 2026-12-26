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
import { getState, setState } from '../state.js';

function overlayHook(open) {
  void setModalOverlayDelta(open ? 1 : -1);
}

async function refreshSettingsAndDeck() {
  const [settingsData, deckSnapshot] = await Promise.all([
    fetchSettings(),
    fetchDeckSnapshot()
  ]);
  setState({ settingsData, deckSnapshot });
  if (!patchSettingsLiveStatus(getState().status, deckSnapshot, settingsData)) {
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
    row.innerHTML = `
      <div class="profile-row-info">
        <div class="profile-row-name"></div>
        <div class="profile-row-meta"></div>
      </div>
      <div class="profile-row-actions">
        <button type="button" class="btn btn--primary btn--sm" data-connect="1">Connect Global</button>
        <button type="button" class="btn btn--danger btn--sm" data-delete="1">Delete</button>
      </div>
    `;
    row.querySelector('.profile-row-name').textContent = prof.label;
    row.querySelector('.profile-row-meta').textContent = `${prof.kind.toUpperCase()} - ${prof.host}:${prof.port}${prof.country_hint ? ` (${prof.country_hint})` : ''}`;
    row.querySelector('[data-connect]').addEventListener('click', async () => {
      try {
        const res = await networkApi.connectGlobal(prof.id);
        showToast(
          res?.phase === 'connected' ? `Connected: ${prof.label}` : `Blocked: ${res?.error || 'Failed'}`,
          res?.phase === 'connected' ? 'ok' : 'err'
        );
        await refreshSettingsAndDeck();
      } catch (err) {
        showToast(String(err?.message || err), 'err');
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
    discBtn.className = 'btn btn--danger btn--sm';
    discBtn.id = 'settingsDisconnectGlobalBtn';
    discBtn.style.marginTop = '8px';
    discBtn.textContent = 'Disconnect Global Route';
    discBtn.addEventListener('click', async () => {
      await networkApi.disconnectGlobal();
      showToast('Global route disconnected (Blocked).', 'warn');
      await refreshSettingsAndDeck();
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
    submitLabel: 'Save Profile',
    onOpenChange: overlayHook,
    renderContent: (body) => {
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
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <label class="field-label" for="wgConf">WireGuard Configuration</label>
            <button type="button" class="btn btn--sm" id="wgPickFileBtn">${ICONS.file} Load .conf File</button>
          </div>
          <textarea class="field-textarea" id="wgConf" placeholder="[Interface]\nPrivateKey = ...\nAddress = 10.2.0.2/32\n[Peer]\nPublicKey = ...\nEndpoint = 1.2.3.4:51820"></textarea>
        </div>
      `;
      body.querySelector('#wgPickFileBtn').addEventListener('click', async () => {
        try {
          const picked = await networkApi.pickWireguardFile();
          if (!picked || picked.canceled) {
            return;
          }
          body.querySelector('#wgConf').value = picked.content || '';
          const labelInput = body.querySelector('#wgLabel');
          if (!labelInput.value.trim() && picked.suggestedLabel) {
            labelInput.value = picked.suggestedLabel;
          }
          showToast(`Loaded ${picked.fileName}.`, 'ok');
        } catch (err) {
          showToast(String(err?.message || err), 'err');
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
            <select class="field-select" id="mpKind">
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
            <input class="field-input" id="mpPort" type="number" placeholder="1080" />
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
    submitLabel: 'Save SSH Profile',
    onOpenChange: overlayHook,
    renderContent: (body) => {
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
            <input class="field-input" id="sshPort" type="number" value="22" />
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
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <label class="field-label" for="sshKey">Private Key PEM (optional if ssh-agent used)</label>
            <button type="button" class="btn btn--sm" id="sshPickKeyBtn">${ICONS.file} Load Key File</button>
          </div>
          <textarea class="field-textarea" id="sshKey" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea>
        </div>
      `;
      body.querySelector('#sshPickKeyBtn').addEventListener('click', async () => {
        try {
          const picked = await networkApi.pickSshKeyFile();
          if (!picked || picked.canceled) {
            return;
          }
          body.querySelector('#sshKey').value = picked.content || '';
          showToast(`Loaded ${picked.fileName}.`, 'ok');
        } catch (err) {
          showToast(String(err?.message || err), 'err');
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
  const settingsData = st?.settingsData || {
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
  const snap = st?.deckSnapshot || { profiles: [], routeGlobal: null };
  const profiles = snap.profiles || [];
  const routeGlobal = snap.routeGlobal || { phase: 'off', label: 'Blocked' };

  const header = document.createElement('div');
  header.className = 'page-header';
  header.innerHTML = `
    <div>
      <h1 class="page-title">Settings</h1>
      <p class="page-subtitle">Hybrid routing profiles, privacy isolation, hotkeys, encrypted backup, and runtime diagnostics.</p>
    </div>
  `;
  container.appendChild(header);

  const stack = document.createElement('div');
  stack.className = 'settings-stack';

  setState({ settingsDirty: false });

  // 1. Network Profiles & Hybrid Routing
  const netCard = document.createElement('section');
  netCard.className = 'card';
  netCard.innerHTML = `
    <div class="settings-section-head">
      <div class="settings-section-title">${ICONS.shield} Network Profiles & Hybrid Routing</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn--sm" id="setImportWgBtn">Import WireGuard</button>
        <button type="button" class="btn btn--sm" id="setImportXrBtn">Import Xray</button>
        <button type="button" class="btn btn--sm" id="setAddProxyBtn">Add Proxy</button>
        <button type="button" class="btn btn--sm" id="setAddSshBtn">Add SSH</button>
      </div>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
      <div style="display:flex;align-items:center;gap:8px;font-size:12px;">
        <span class="status-dot ${routeGlobal.phase === 'connected' ? 'status-dot--ok' : 'status-dot--err'}" id="settingsGlobalDot"></span>
        <span id="setGlobalStatusText"></span>
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;" id="settingsSidecarsRegion"></div>
    </div>
    <div class="profile-list" id="settingsProfileList"></div>
    <div id="settingsGlobalDisconnectWrap"></div>
  `;
  netCard.querySelector('#setGlobalStatusText').textContent =
    routeGlobal.phase === 'connected'
      ? `Global VPN Connected: ${routeGlobal.label}${routeGlobal.exitIp ? ` (${routeGlobal.exitIp})` : ''}`
      : 'Global Route: Blocked (Fail-Closed)';

  netCard.querySelector('#setImportWgBtn').addEventListener('click', openImportWireguardModal);
  netCard.querySelector('#setImportXrBtn').addEventListener('click', openImportXrayModal);
  netCard.querySelector('#setAddProxyBtn').addEventListener('click', openManualProxyModal);
  netCard.querySelector('#setAddSshBtn').addEventListener('click', openSshProfileModal);

  renderSettingsSidecars(netCard.querySelector('#settingsSidecarsRegion'), settingsData);
  renderSettingsProfiles(netCard.querySelector('#settingsProfileList'), profiles);
  renderGlobalDisconnectButton(netCard.querySelector('#settingsGlobalDisconnectWrap'), routeGlobal);
  stack.appendChild(netCard);

  // 2. Privacy Isolation Defaults
  const iso = settingsData.defaultIsolation || {};
  const isoCard = document.createElement('section');
  isoCard.className = 'card';
  isoCard.innerHTML = `
    <div class="settings-section-head">
      <div class="settings-section-title">${ICONS.globe} Privacy Isolation Defaults</div>
    </div>
    <div class="field-row">
      <div class="field-group">
        <label class="field-label" for="isoTzMode">Timezone Mode</label>
        <select class="field-select" id="isoTzMode">
          <option value="auto">Auto (match route)</option>
          <option value="custom">Custom</option>
          <option value="system">System</option>
        </select>
      </div>
      <div class="field-group">
        <label class="field-label" for="isoCustomTz">Custom Timezone</label>
        <select class="field-select" id="isoCustomTz"></select>
      </div>
    </div>
    <div class="field-row">
      <div class="field-group">
        <label class="field-label" for="isoLangMode">Language Mode</label>
        <select class="field-select" id="isoLangMode">
          <option value="auto">Auto (match route)</option>
          <option value="custom">Custom</option>
          <option value="system">System</option>
        </select>
      </div>
      <div class="field-group">
        <label class="field-label" for="isoCustomLang">Custom Language (BCP 47)</label>
        <input class="field-input" id="isoCustomLang" type="text" placeholder="en-SG" />
      </div>
    </div>
    <div class="field-row">
      <div class="field-group">
        <label class="field-label" for="isoGeo">Geolocation</label>
        <select class="field-select" id="isoGeo">
          <option value="block">Block (Recommended)</option>
          <option value="fake">Spoof VPN city coordinates</option>
          <option value="system">Allow system</option>
        </select>
      </div>
      <div class="toggle-row" style="align-self:end;padding-bottom:6px;">
        <span>Block non-proxied WebRTC UDP</span>
        <input type="checkbox" id="isoWebrtc" />
      </div>
    </div>
    <button type="button" class="btn btn--primary btn--sm" id="saveIsoBtn">Save Isolation Defaults</button>
  `;
  const tzSel = isoCard.querySelector('#isoCustomTz');
  for (const place of settingsData.places || []) {
    const opt = document.createElement('option');
    opt.value = place.timezone;
    opt.textContent = `${place.timezone} (${place.language})`;
    tzSel.appendChild(opt);
  }
  isoCard.querySelector('#isoTzMode').value = iso.timezoneMode || 'auto';
  tzSel.value = iso.customTimezone || 'Asia/Singapore';
  isoCard.querySelector('#isoLangMode').value = iso.languageMode || 'auto';
  isoCard.querySelector('#isoCustomLang').value = iso.customLanguage || 'en-SG';
  isoCard.querySelector('#isoGeo').value = iso.geolocation || 'block';
  isoCard.querySelector('#isoWebrtc').checked = iso.blockWebrtc !== false;

  const markDirty = () => setState({ settingsDirty: true });
  for (const id of ['#isoTzMode', '#isoCustomTz', '#isoLangMode', '#isoCustomLang', '#isoGeo', '#isoWebrtc']) {
    const el = isoCard.querySelector(id);
    el?.addEventListener('change', markDirty);
    el?.addEventListener('input', markDirty);
  }

  isoCard.querySelector('#saveIsoBtn').addEventListener('click', async () => {
    const updated = await updateSettings({
      defaultIsolation: {
        timezoneMode: isoCard.querySelector('#isoTzMode').value,
        customTimezone: isoCard.querySelector('#isoCustomTz').value,
        languageMode: isoCard.querySelector('#isoLangMode').value,
        customLanguage: isoCard.querySelector('#isoCustomLang').value.trim(),
        geolocation: isoCard.querySelector('#isoGeo').value,
        blockWebrtc: isoCard.querySelector('#isoWebrtc').checked
      }
    });
    setState({ settingsData: updated, settingsDirty: false });
    showToast('Isolation defaults saved.', 'ok');
  });
  stack.appendChild(isoCard);

  // 3. Hotkeys & Auto-Sleep
  const hkCard = document.createElement('section');
  hkCard.className = 'card';
  hkCard.innerHTML = `
    <div class="settings-section-head">
      <div class="settings-section-title">${ICONS.keyboard} Hotkeys & Auto-Sleep</div>
    </div>
    <div class="field-row">
      <div class="field-group">
        <label class="field-label" for="setHotkeySelect">Global Window Toggle Hotkey</label>
        <select class="field-select" id="setHotkeySelect">
          <option value="ctrl+alt+v">Ctrl+Alt+V</option>
          <option value="ctrl+shift+v">Ctrl+Shift+V</option>
          <option value="alt+v">Alt+V</option>
          <option value="off">Off</option>
        </select>
      </div>
      <div class="field-group">
        <label class="field-label" for="setAutoSleepSelect">Idle Auto-Sleep</label>
        <select class="field-select" id="setAutoSleepSelect">
          <option value="0">Off</option>
          <option value="15">15 minutes</option>
          <option value="30">30 minutes</option>
          <option value="60">60 minutes</option>
        </select>
      </div>
    </div>
    <button type="button" class="btn btn--primary btn--sm" id="saveHotkeyBtn">Save Hotkey & Sleep</button>
    <div style="margin-top:12px;">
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
  `;
  const hkSel = hkCard.querySelector('#setHotkeySelect');
  hkSel.value = settingsData.globalHotkey || 'ctrl+alt+v';
  const sleepSel = hkCard.querySelector('#setAutoSleepSelect');
  sleepSel.value = String(settingsData.autoSleepMinutes || 0);
  hkCard.querySelector('#hkActiveBadge').textContent = hkSel.value.toUpperCase();
  hkSel.addEventListener('change', markDirty);
  sleepSel.addEventListener('change', markDirty);
  hkCard.querySelector('#saveHotkeyBtn').addEventListener('click', async () => {
    const updated = await updateSettings({
      globalHotkey: hkSel.value,
      autoSleepMinutes: Number(sleepSel.value) || 0
    });
    setState({ settingsData: updated, settingsDirty: false });
    hkCard.querySelector('#hkActiveBadge').textContent = (updated.globalHotkey || 'off').toUpperCase();
    showToast('Hotkeys and auto-sleep updated.', 'ok');
  });
  stack.appendChild(hkCard);

  // 4. Encrypted Backup
  const bakCard = document.createElement('section');
  bakCard.className = 'card';
  bakCard.innerHTML = `
    <div class="settings-section-head">
      <div class="settings-section-title">${ICONS.lock} Encrypted Backup (Export / Import)</div>
    </div>
    <p class="field-hint" style="margin-bottom:10px;">
      Uses scrypt + AES-256-GCM with your chosen passphrase. Browser sign-in cookies remain in OS
      partitions and are never exported. On import, auto-approve resets to OFF and media grants
      retain only block rules.
    </p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button type="button" class="btn btn--primary btn--sm" id="exportBackupBtn">${ICONS.download} Export Encrypted Backup</button>
      <button type="button" class="btn btn--sm" id="importBackupBtn">${ICONS.upload} Import Encrypted Backup</button>
    </div>
  `;
  bakCard.querySelector('#exportBackupBtn').addEventListener('click', () => openBackupModal('export'));
  bakCard.querySelector('#importBackupBtn').addEventListener('click', () => openBackupModal('import'));
  stack.appendChild(bakCard);

  // 5. Local Storage & Vault Diagnostics (IDs preserved for shell_and_router.test.mjs)
  const diagCard = document.createElement('section');
  diagCard.className = 'card';
  diagCard.innerHTML = `
    <div class="settings-section-head">
      <div class="settings-section-title">${ICONS.database} Local Storage & Vault</div>
    </div>
    <div class="kv-grid" id="settingsDiagGrid">
      <span class="kv-key">App Version</span><span class="kv-value" id="diagVersion"></span>
      <span class="kv-key">Platform</span><span class="kv-value" id="diagPlatform"></span>
      <span class="kv-key">Data Directory</span><span class="kv-value" id="diagDataDir"></span>
      <span class="kv-key">SQLite Mode / Schema</span><span class="kv-value" id="diagDb"></span>
      <span class="kv-key">Vault Protection</span><span class="kv-value" id="diagVault"></span>
    </div>
  `;

  diagCard.querySelector('#diagVersion').textContent = String(status.version || '0.1.0-dev.0');
  diagCard.querySelector('#diagPlatform').textContent = String(status.platform || 'unknown');
  diagCard.querySelector('#diagDataDir').textContent = String(status.dataDir || 'unavailable');
  diagCard.querySelector('#diagDb').textContent = `${status.dbMode || 'offline'} / v${status.dbSchemaVersion || 0}`;
  diagCard.querySelector('#diagVault').textContent = `${vault.level || 'plain'} (${vault.backend || 'unknown'}, entries: ${vault.entryCount || 0})`;
  stack.appendChild(diagCard);

  container.appendChild(stack);
}
