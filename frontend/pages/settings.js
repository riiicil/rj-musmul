import { ICONS } from '../components/icons.js';

export function renderSettingsPage(container, state) {
  const status = state?.status || {};
  const vault = status.vault || {};

  const header = document.createElement('div');
  header.className = 'page-header';
  header.innerHTML = `
    <div>
      <h1 class="page-title">Settings</h1>
      <p class="page-subtitle">Local runtime diagnostics and storage verification.</p>
    </div>
  `;

  const card = document.createElement('section');
  card.className = 'card';
  card.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;color:var(--accent-text);">
      ${ICONS.database}
      <strong>Local Storage & Vault</strong>
    </div>
    <div class="kv-grid" id="settingsDiagGrid">
      <span class="kv-key">App Version</span><span class="kv-value" id="diagVersion"></span>
      <span class="kv-key">Platform</span><span class="kv-value" id="diagPlatform"></span>
      <span class="kv-key">Data Directory</span><span class="kv-value" id="diagDataDir"></span>
      <span class="kv-key">SQLite Mode / Schema</span><span class="kv-value" id="diagDb"></span>
      <span class="kv-key">Vault Protection</span><span class="kv-value" id="diagVault"></span>
    </div>
  `;

  card.querySelector('#diagVersion').textContent = String(status.version || '0.1.0-dev.0');
  card.querySelector('#diagPlatform').textContent = String(status.platform || 'unknown');
  card.querySelector('#diagDataDir').textContent = String(status.dataDir || 'unavailable');
  card.querySelector('#diagDb').textContent = `${status.dbMode || 'offline'} / v${status.dbSchemaVersion || 0}`;
  card.querySelector('#diagVault').textContent = `${vault.level || 'plain'} (${vault.backend || 'unknown'}, entries: ${vault.entryCount || 0})`;

  container.appendChild(header);
  container.appendChild(card);
}
