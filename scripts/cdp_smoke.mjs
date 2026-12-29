/**
 * Headless CDP smoke test for dev and packaged RJ Musmul builds (U-04).
 * Verifies app://rjmm/ loads with 0 console/page errors, node:sqlite + safeStorage
 * vault initialize cleanly, a dummy WireGuard profile persists across 2 restarts,
 * shutdown exits with code 0, and 0 orphan sidecar processes remain.
 *
 * Usage:
 *   node scripts/cdp_smoke.mjs
 *   node scripts/cdp_smoke.mjs --exe "dist/win-unpacked/RJ Musmul.exe"
 *   node scripts/cdp_smoke.mjs --keep-temp
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON_PKG_JSON = path.join(REPO_ROOT, 'electron', 'package.json');
const SIDECAR_PROCESS_RE = /^(wireproxy|xray|cloudflared)(\.exe)?$/i;

function parseArgs(argv) {
  let exePath = null;
  let keepTemp = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--exe' && argv[i + 1]) {
      exePath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--exe=')) {
      exePath = path.resolve(arg.slice('--exe='.length));
    } else if (arg === '--keep-temp') {
      keepTemp = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { exePath, keepTemp };
}

function getLaunchTarget(exePath) {
  if (exePath) {
    if (!fs.existsSync(exePath)) {
      throw new Error(`Packaged executable not found: ${exePath}`);
    }
    return { command: exePath, args: [], label: `packaged (${exePath})` };
  }
  const require = createRequire(ELECTRON_PKG_JSON);
  const electronBinary = require('electron');
  const mainEntry = path.join(REPO_ROOT, 'electron', 'dist', 'main.js');
  if (!fs.existsSync(mainEntry)) {
    throw new Error(`Dev main entry not built: ${mainEntry}. Run pnpm run build first.`);
  }
  return { command: electronBinary, args: [mainEntry], label: `dev (${electronBinary})` };
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not allocate free TCP port.')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeDummyWgConf() {
  const privKey = crypto.randomBytes(32).toString('base64');
  const pubKey = crypto.randomBytes(32).toString('base64');
  const confText = [
    '[Interface]',
    `PrivateKey = ${privKey}`,
    'Address = 10.77.0.2/32',
    'DNS = 1.1.1.1',
    '',
    '[Peer]',
    `PublicKey = ${pubKey}`,
    'Endpoint = 203.0.113.10:51820',
    'AllowedIPs = 0.0.0.0/0',
    'PersistentKeepalive = 25',
    ''
  ].join('\n');
  return { privKey, confText };
}

function listSidecarProcesses() {
  if (process.platform === 'win32') {
    const ps = [
      'Get-CimInstance Win32_Process',
      '| Where-Object { $_.Name -match "^(wireproxy|xray|cloudflared)(\\.exe)?$" }',
      '| Select-Object ProcessId, Name, ExecutablePath',
      '| ConvertTo-Json -Compress'
    ].join(' ');
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { encoding: 'utf8', windowsHide: true }
    ).trim();
    if (!out) {
      return [];
    }
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  }
  const out = execFileSync('ps', ['-eo', 'pid=,comm=,args='], { encoding: 'utf8' });
  const results = [];
  for (const line of out.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(\S+)\s*(.*)$/);
    if (match && SIDECAR_PROCESS_RE.test(match[2])) {
      results.push({ ProcessId: Number(match[1]), Name: match[2], ExecutablePath: match[3] });
    }
  }
  return results;
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onErr = (event) => {
        cleanup();
        reject(new Error(`CDP WebSocket error: ${event?.message || 'connection failed'}`));
      };
      const cleanup = () => {
        this.ws.removeEventListener('open', onOpen);
        this.ws.removeEventListener('error', onErr);
      };
      this.ws.addEventListener('open', onOpen);
      this.ws.addEventListener('error', onErr);
    });

    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method} failed: ${JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) {
          fn(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, []);
    }
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}, timeoutMs = 15_000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP socket not open for ${method}`));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, timeoutMs = 15_000) {
    const res = await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      timeoutMs
    );
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Unknown evaluation error';
      throw new Error(`Renderer evaluation failed: ${desc}`);
    }
    return res.result?.value;
  }

  close() {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('CDP client closed'));
    }
    this.pending.clear();
    try {
      this.ws?.close();
    } catch {
      // Ignore close errors.
    }
  }
}

async function waitForTargets(port, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  const listUrl = `http://127.0.0.1:${port}/json/list`;
  const verUrl = `http://127.0.0.1:${port}/json/version`;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const [listRes, verRes] = await Promise.all([fetch(listUrl), fetch(verUrl)]);
      if (listRes.ok && verRes.ok) {
        const targets = await listRes.json();
        const version = await verRes.json();
        const page = targets.find(
          (t) =>
            t.type === 'page' &&
            typeof t.url === 'string' &&
            t.url.startsWith('app://rjmm/') &&
            t.webSocketDebuggerUrl
        );
        if (page && version.webSocketDebuggerUrl) {
          return { page, browserWsUrl: version.webSocketDebuggerUrl };
        }
      }
    } catch (err) {
      lastErr = err;
    }
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for app://rjmm/ CDP target on port ${port}: ${lastErr?.message || 'not found'}`
  );
}

async function waitForProcessExit(child, timeoutMs = 15_000) {
  if (child.exitCode !== null) {
    return { code: child.exitCode, signal: child.signalCode, forced: false };
  }
  return await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32' && child.pid) {
          execFileSync('taskkill.exe', ['/F', '/T', '/PID', String(child.pid)], {
            stdio: 'ignore',
            windowsHide: true
          });
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        // Ignore teardown errors.
      }
      resolve({ code: child.exitCode, signal: child.signalCode, forced: true });
    }, timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, forced: false });
    });
  });
}

async function runSession({ target, dataDir, sessionName, onReady }) {
  const port = await pickFreePort();
  const spawnArgs = [
    ...target.args,
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1'
  ];
  const env = { ...process.env, RJ_MUSMUL_DATA_DIR: dataDir };
  const stderrChunks = [];
  const child = spawn(target.command, spawnArgs, {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: false
  });
  child.stderr?.on('data', (chunk) => {
    if (stderrChunks.length < 32) {
      stderrChunks.push(chunk.toString('utf8'));
    }
  });

  const consoleErrors = [];
  const pageErrors = [];
  let pageClient = null;
  let browserClient = null;
  let result;
  try {
    const { page, browserWsUrl } = await waitForTargets(port);
    pageClient = new CdpClient(page.webSocketDebuggerUrl);
    await pageClient.connect();

    pageClient.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text || 'console.error');
      }
    });
    pageClient.on('Runtime.exceptionThrown', (params) => {
      const desc =
        params?.exceptionDetails?.exception?.description ||
        params?.exceptionDetails?.text ||
        'uncaught exception';
      pageErrors.push(desc);
    });
    pageClient.on('Log.entryAdded', (params) => {
      if (params?.entry?.level === 'error') {
        consoleErrors.push(params.entry.text || 'log error');
      }
    });

    await pageClient.send('Runtime.enable');
    await pageClient.send('Log.enable');
    await pageClient.send('Page.enable');

    // Wait for preload bridge and initial renderer boot.
    const readyDeadline = Date.now() + 20_000;
    let bridgeReady = false;
    while (Date.now() < readyDeadline) {
      const probe = await pageClient.evaluate(
        '({ href: location.href, hasBridge: Boolean(window.rjMusmul && window.rjMusmul.getAppStatus && window.rjMusmul.network), readyState: document.readyState })'
      );
      if (
        probe &&
        typeof probe.href === 'string' &&
        probe.href.startsWith('app://rjmm/') &&
        probe.hasBridge &&
        probe.readyState === 'complete'
      ) {
        bridgeReady = true;
        break;
      }
      await sleep(200);
    }
    assert.equal(bridgeReady, true, `[${sessionName}] app://rjmm/ bridge did not become ready.`);

    // Allow microtasks/deferred UI fetches to settle so console errors surface before checks.
    await sleep(500);
    result = await onReady(pageClient);

    assert.equal(
      consoleErrors.length,
      0,
      `[${sessionName}] Unexpected console errors:\n${consoleErrors.join('\n')}`
    );
    assert.equal(
      pageErrors.length,
      0,
      `[${sessionName}] Unexpected page errors:\n${pageErrors.join('\n')}`
    );

    browserClient = new CdpClient(browserWsUrl);
    await browserClient.connect();
    try {
      await browserClient.send('Browser.close', {}, 8_000);
    } catch {
      // Browser may sever the socket immediately while quitting.
    }
    const exitInfo = await waitForProcessExit(child, 15_000);
    assert.equal(exitInfo.forced, false, `[${sessionName}] App did not exit cleanly (forced kill).`);
    assert.equal(
      exitInfo.code,
      0,
      `[${sessionName}] Expected exit code 0, got ${String(exitInfo.code)} (signal=${String(exitInfo.signal)}).`
    );
    return result;
  } catch (err) {
    if (child.exitCode === null) {
      await waitForProcessExit(child, 3_000);
    }
    const stderr = stderrChunks.join('').trim();
    if (stderr) {
      console.error(`[CDP_SMOKE] ${sessionName} stderr:\n${stderr}`);
    }
    throw err;
  } finally {
    pageClient?.close();
    browserClient?.close();
  }
}

async function main() {
  const { exePath, keepTemp } = parseArgs(process.argv.slice(2));
  const target = getLaunchTarget(exePath);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-cdp-smoke-'));
  const baselineSidecars = new Set(listSidecarProcesses().map((p) => p.ProcessId));
  const { privKey, confText } = makeDummyWgConf();
  const profileLabel = 'CDP Smoke WG';
  let importedId = '';
  let vaultLevel = '';
  let expectedVersion = '';

  console.log(`[CDP_SMOKE] Target: ${target.label}`);
  console.log(`[CDP_SMOKE] Isolated data dir: ${dataDir}`);

  try {
    // Session 1: boot, verify app://rjmm/ + sqlite + safeStorage vault, import dummy WG profile.
    await runSession({
      target,
      dataDir,
      sessionName: 'session-1-import',
      onReady: async (cdp) => {
        const status = await cdp.evaluate('window.rjMusmul.getAppStatus()');
        assert.equal(status.dbMode, 'WAL', 'Expected node:sqlite WAL mode.');
        assert.ok(status.dbSchemaVersion > 0, 'Expected initialized SQLite schema version.');
        assert.ok(status.vault, 'Expected vault status object.');
        assert.equal(status.vault.unreadable, 0, 'Expected 0 unreadable vault entries.');
        assert.ok(typeof status.version === 'string' && status.version.length > 0, 'Expected version.');

        vaultLevel = status.vault.level;
        expectedVersion = status.version;
        const initialEntries = Number(status.vault.entryCount || 0);

        const profiles = await cdp.evaluate(
          `window.rjMusmul.network.importWireguard(${JSON.stringify({
            label: profileLabel,
            confText,
            countryHint: 'US'
          })})`
        );
        assert.ok(Array.isArray(profiles), 'Expected profile array after WireGuard import.');
        const imported = profiles.find((p) => p.label === profileLabel && p.kind === 'wireguard');
        assert.ok(imported, 'Imported WireGuard profile missing from list.');
        importedId = imported.id;

        const afterStatus = await cdp.evaluate('window.rjMusmul.getAppStatus()');
        assert.equal(afterStatus.vault.unreadable, 0, 'Expected 0 unreadable vault entries after import.');
        assert.ok(
          Number(afterStatus.vault.entryCount) >= initialEntries + 1,
          'Expected vault entry count to increase after WireGuard import.'
        );
        console.log(
          `[CDP_SMOKE] Session 1 OK: v=${status.version} db=WAL(v${status.dbSchemaVersion}) vault=${status.vault.level}/${status.vault.backend} entries=${afterStatus.vault.entryCount}`
        );
      }
    });

    const dbFile = path.join(dataDir, 'store.sqlite3');
    const vaultFile = path.join(dataDir, 'vault.json');
    assert.ok(fs.existsSync(dbFile), `Expected SQLite file at ${dbFile}`);
    assert.ok(fs.existsSync(vaultFile), `Expected vault file at ${vaultFile}`);
    const rawVaultText = fs.readFileSync(vaultFile, 'utf8');
    if (vaultLevel === 'os') {
      assert.equal(
        rawVaultText.includes(privKey),
        false,
        'OS-encrypted vault.json must not contain plaintext WireGuard private key.'
      );
    }

    // Sessions 2 & 3: restart twice against the same temp data dir and confirm persistence.
    for (const runIdx of [2, 3]) {
      await runSession({
        target,
        dataDir,
        sessionName: `session-${runIdx}-restart`,
        onReady: async (cdp) => {
          const status = await cdp.evaluate('window.rjMusmul.getAppStatus()');
          assert.equal(status.version, expectedVersion, 'Version drifted across restart.');
          assert.equal(status.dbMode, 'WAL', 'Expected SQLite WAL mode after restart.');
          assert.equal(status.vault.unreadable, 0, 'Vault became unreadable after restart.');
          assert.equal(status.vault.level, vaultLevel, 'Vault encryption level changed after restart.');
          assert.ok(Number(status.vault.entryCount) >= 1, 'Vault entries did not persist.');

          const profiles = await cdp.evaluate('window.rjMusmul.network.listProfiles()');
          const found = Array.isArray(profiles)
            ? profiles.find((p) => p.id === importedId && p.label === profileLabel)
            : null;
          assert.ok(found, `WireGuard profile ${importedId} did not persist in session ${runIdx}.`);
          console.log(
            `[CDP_SMOKE] Session ${runIdx} OK: persisted profile=${importedId} vault=${status.vault.level} entries=${status.vault.entryCount}`
          );
        }
      });
    }

    // Verify 0 new orphan wireproxy / xray / cloudflared sidecars remain.
    const remaining = listSidecarProcesses();
    const leaked = remaining.filter((proc) => !baselineSidecars.has(proc.ProcessId));
    assert.equal(
      leaked.length,
      0,
      `Detected leaked sidecar process(es): ${JSON.stringify(leaked)}`
    );

    console.log('[CDP_SMOKE_OK] All smoke checks passed (3 sessions, 0 console/page errors, 0 orphans).');
  } finally {
    if (keepTemp) {
      console.log(`[CDP_SMOKE] Kept temp data dir: ${dataDir}`);
    } else {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

main().catch((err) => {
  console.error(`[CDP_SMOKE_ERROR] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
