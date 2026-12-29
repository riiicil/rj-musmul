import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  PINNED_SIDECARS,
  SidecarAbortedError,
  SidecarHashMismatchError,
  SidecarManager,
  SidecarStartError,
  buildSidecarEnv,
  cleanupOrphanSidecars,
  cleanupStaleConfigs,
  extractZipEntry as extractSidecarZipEntry,
  freePort,
  getPinnedSidecarExeSha256,
  installXrayBinary,
  sanitizeFirstLine,
  sha256File,
  verifyBinarySha256,
  writeSecretConfig
} from '../../electron/dist/network/sidecarManager.js';
import { readPickedTextFile } from '../../electron/dist/network/filePicker.js';
import { HybridNetworkRouter } from '../../electron/dist/network/hybridRouter.js';
import { WIREPROXY_ASSETS, WIREPROXY_VERSION } from '../../scripts/fetch-wireproxy.mjs';
import { XRAY_ASSETS, XRAY_VERSION, extractZipEntry } from '../../scripts/fetch-xray.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMockZip(name, content, method = 8) {
  const nameBuf = Buffer.from(name, 'utf8');
  const raw = Buffer.from(content);
  const data = method === 8 ? zlib.deflateRawSync(raw) : raw;

  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(method, 8);
  localHeader.writeUInt32LE(data.length, 18);
  localHeader.writeUInt32LE(raw.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(localHeader, 30);

  const centralHeader = Buffer.alloc(46 + nameBuf.length);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(method, 10);
  centralHeader.writeUInt32LE(data.length, 20);
  centralHeader.writeUInt32LE(raw.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt32LE(0, 42);
  nameBuf.copy(centralHeader, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralHeader.length, 12);
  eocd.writeUInt32LE(localHeader.length + data.length, 16);

  return Buffer.concat([localHeader, data, centralHeader, eocd]);
}

function makeFakeSession() {
  const calls = [];
  return {
    calls,
    async setProxy(cfg) {
      calls.push(cfg);
    },
    async closeAllConnections() {
      // No-op in unit test.
    }
  };
}

test('writeSecretConfig creates unique owner-only configs and cleanupStaleConfigs removes only owned files', () => {
  const dir = makeTempDir('rjmm-sidecar-cfg-');
  try {
    const a = writeSecretConfig(dir, 'wireproxy', 'conf', 'secret-a');
    const b = writeSecretConfig(dir, 'wireproxy', 'conf', 'secret-b');
    assert.notEqual(a, b);
    assert.equal(fs.readFileSync(a, 'utf8'), 'secret-a');
    assert.equal(fs.readFileSync(b, 'utf8'), 'secret-b');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(a).mode & 0o777, 0o600);
    }

    fs.writeFileSync(path.join(dir, 'xray-deadbeef.json'), 'secret-x');
    fs.writeFileSync(path.join(dir, 'ssh-key-deadbeef.pem'), 'secret-k');
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep');
    const removed = cleanupStaleConfigs(dir);
    assert.equal(removed, 4);
    assert.equal(fs.existsSync(path.join(dir, 'keep.txt')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sanitizeFirstLine redacts secrets and buildSidecarEnv caps Go memory', () => {
  assert.equal(sanitizeFirstLine('PrivateKey = supersecret\n'), 'The engine rejected its config.');
  assert.equal(sanitizeFirstLine('uuid mismatch in config\n'), 'The engine rejected its config.');
  assert.equal(sanitizeFirstLine('\n  bind: address already in use  \n'), 'bind: address already in use');

  const goEnv = buildSidecarEnv(true, { CUSTOM_FLAG: '1' });
  assert.equal(goEnv.GOMEMLIMIT, '32MiB');
  assert.equal(goEnv.GOGC, '50');
  assert.equal(goEnv.CUSTOM_FLAG, '1');

  const plainEnv = buildSidecarEnv(false);
  assert.equal(plainEnv.GOMEMLIMIT, undefined);
});

test('verifyBinarySha256 accepts matching digest and rejects mismatch', async () => {
  const dir = makeTempDir('rjmm-sidecar-sha-');
  try {
    const filePath = path.join(dir, 'bin.txt');
    const content = 'verified-sidecar-binary';
    fs.writeFileSync(filePath, content);
    const expected = crypto.createHash('sha256').update(content).digest('hex');
    await verifyBinarySha256(filePath, expected);
    await assert.rejects(
      () => verifyBinarySha256(filePath, '0'.repeat(64)),
      SidecarHashMismatchError
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SidecarManager starts mock wireproxy/xray, drains large pipes, redacts crash errors, and deletes configs', async () => {
  const dir = makeTempDir('rjmm-sidecar-mgr-');
  const runtimeDir = path.join(dir, 'runtime');
  const toolsDir = path.join(dir, 'tools');
  fs.mkdirSync(toolsDir, { recursive: true });

  const mockScript = path.join(dir, 'mock-sidecar.cjs');
  fs.writeFileSync(
    mockScript,
    `
const http = require('node:http');
const net = require('node:net');
const args = process.argv.slice(2);
if (args[0] === 'crash') {
  process.stderr.write('PrivateKey = leaked-value\\n');
  process.exit(2);
}
if (args[0] === 'xray') {
  const port = Number(args[1]);
  const server = net.createServer((s) => s.end());
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write('x'.repeat(300 * 1024) + '\\n');
  });
  setTimeout(() => {}, 60000);
}
if (args[0] === 'wireproxy') {
  const port = Number(args[1]);
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/readyz' ? 200 : 404);
    res.end('ok');
  });
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write('y'.repeat(300 * 1024) + '\\n');
  });
  setTimeout(() => {}, 60000);
}
`,
    'utf8'
  );

  try {
    const nodeSha = await sha256File(process.execPath);
    const manager = new SidecarManager({
      runtimeDir,
      localToolsDir: toolsDir,
      expectedSha256ByKind: { wireproxy: nodeSha, xray: nodeSha },
      spawnFn: (_bin, args, options) => {
        const mode = args[0] === 'run' ? 'xray' : args[0] === '-c' ? 'wireproxy' : 'crash';
        if (mode === 'wireproxy') {
          const hp = args[3].split(':')[1];
          return spawn(process.execPath, [mockScript, 'wireproxy', hp], options);
        }
        if (mode === 'xray') {
          const cfg = JSON.parse(fs.readFileSync(args[2], 'utf8'));
          const sp = String(cfg.inbounds[0].port);
          return spawn(process.execPath, [mockScript, 'xray', sp], options);
        }
        return spawn(process.execPath, [mockScript, 'crash'], options);
      }
    });

    const wp = await manager.startWireproxy('[Interface]\n', {
      binaryPath: process.execPath,
      socksPort: await freePort(),
      healthPort: await freePort(),
      timeoutMs: 5000
    });
    assert.equal(await wp.pongReady(), true);
    assert.equal(fs.existsSync(wp.configPath), true);
    await wp.stop();
    assert.equal(fs.existsSync(wp.configPath), false);

    const xrPort = await freePort();
    const xr = await manager.startXray(
      JSON.stringify({ inbounds: [{ port: xrPort }] }),
      { binaryPath: process.execPath, socksPort: xrPort, timeoutMs: 5000 }
    );
    assert.equal(xr.processExited(), false);
    assert.equal(await xr.pongReady(), true);
    assert.equal(fs.existsSync(xr.configPath), true);
    await xr.stop();
    assert.equal(fs.existsSync(xr.configPath), false);

    const crashManager = new SidecarManager({
      runtimeDir,
      localToolsDir: toolsDir,
      expectedSha256ByKind: { wireproxy: nodeSha },
      spawnFn: (_bin, _args, options) => spawn(process.execPath, [mockScript, 'crash'], options)
    });
    await assert.rejects(
      () =>
        crashManager.startWireproxy('[Interface]\n', {
          binaryPath: process.execPath,
          timeoutMs: 3000
        }),
      (err) =>
        err instanceof SidecarStartError &&
        err.message.includes('The engine rejected its config.') &&
        !err.message.includes('leaked-value')
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cleanupOrphanSidecars kills only matching executable path and keeps unrelated PIDs', async () => {
  const dir = makeTempDir('rjmm-sidecar-orphan-');
  try {
    const ledger = [
      { id: '1', kind: 'wireproxy', pid: 1001, exe: 'C:\\app\\wireproxy.exe', startedAt: 1 },
      { id: '2', kind: 'xray', pid: 2002, exe: 'C:\\app\\xray.exe', startedAt: 2 }
    ];
    fs.writeFileSync(path.join(dir, 'sidecars.json'), JSON.stringify(ledger));
    const killed = [];
    const result = await cleanupOrphanSidecars(dir, {
      platform: 'win32',
      processPathFn: async (pid) =>
        pid === 1001 ? 'c:\\app\\wireproxy.exe' : 'C:\\Windows\\System32\\notepad.exe',
      terminateFn: (pid) => killed.push(pid)
    });
    assert.deepEqual(killed, [1001]);
    assert.equal(result.killed, 1);
    assert.equal(result.kept, 1);
    assert.equal(fs.existsSync(path.join(dir, 'sidecars.json')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fetch script manifests and extractZipEntry work offline', () => {
  assert.equal(WIREPROXY_VERSION, 'v1.1.3');
  assert.equal(WIREPROXY_ASSETS['x86_64-pc-windows-msvc'].exe, 'wireproxy.exe');
  assert.equal(XRAY_VERSION, 'v26.11.9');
  assert.equal(XRAY_ASSETS['x86_64-pc-windows-msvc'].exe, 'xray.exe');

  const storedZip = makeMockZip('xray.exe', 'hello-stored', 0);
  assert.equal(extractZipEntry(storedZip, 'xray.exe').toString('utf8'), 'hello-stored');

  const deflateZip = makeMockZip('xray.exe', 'hello-deflated-content', 8);
  assert.equal(extractZipEntry(deflateZip, 'xray.exe').toString('utf8'), 'hello-deflated-content');
});

test('HybridNetworkRouter enforces fail-closed IP proof, opt-in direct, stale generation rejection, and health drop', async () => {
  const dir = makeTempDir('rjmm-router-');
  const stoppedHandles = [];
  let nextHandleId = 1;
  let probeExitIp = '198.51.100.42';
  let probeDirectIp = '203.0.113.10';
  let pongState = true;
  let exitedState = false;

  const fakeSidecars = {
    async startWireproxy(_conf, opts) {
      const id = `wp-${nextHandleId++}`;
      const handle = {
        id,
        kind: 'wireproxy',
        pid: 1234,
        socksPort: opts?.socksPort ?? 10888,
        configPath: '',
        processExited: () => exitedState,
        pongReady: async () => pongState,
        stop: async () => {
          stoppedHandles.push(id);
        }
      };
      return handle;
    },
    async stopAll() {}
  };

  const router = new HybridNetworkRouter({
    sidecars: fakeSidecars,
    prober: {
      probeDirectIp: async () => probeDirectIp,
      probeThroughForwarder: async () => probeExitIp
    }
  });

  const priv = 'uCTIK+56CPyCvwJxmU5dBfuyJvPuSXAq1FzHdnIxe1Q=';
  const pub = 'QP+A67Z2UBrMgvNIdHv8gPel5URWNLS4B3ZQ2hQIZlg=';
  const wgConf = `[Interface]\nPrivateKey = ${priv}\nAddress = 10.2.0.2/32\n[Peer]\nPublicKey = ${pub}\nAllowedIPs = 0.0.0.0/0\nEndpoint = 185.159.157.131:51820\n`;

  try {
    const acc1 = makeFakeSession();
    await router.registerAccountSession('acc-1', acc1, 'global_vpn');
    assert.equal(acc1.calls[0].proxyRules, '127.0.0.1:9');
    assert.equal(acc1.calls[0].proxyBypassRules, '<-loopback>');
    assert.equal(router.isAccountRouteOpen('acc-1', 'global_vpn'), false);

    // Same exit IP as direct IP must fail closed.
    probeExitIp = '203.0.113.10';
    const failStatus = await router.connectGlobal({
      kind: 'wireguard',
      profileId: 'p1',
      label: 'SG WG',
      confText: wgConf,
      countryHint: 'SG'
    });
    assert.equal(failStatus.phase, 'failed');
    assert.equal(acc1.calls[acc1.calls.length - 1].proxyRules, '127.0.0.1:9');
    assert.equal(router.isAccountRouteOpen('acc-1', 'global_vpn'), false);

    // Different exit IP verifies and switches session to local forwarder.
    probeExitIp = '198.51.100.42';
    const okStatus = await router.connectGlobal({
      kind: 'wireguard',
      profileId: 'p1',
      label: 'SG WG',
      confText: wgConf,
      countryHint: 'SG'
    });
    assert.equal(okStatus.phase, 'connected');
    assert.equal(okStatus.exitIp, '198.51.100.42');
    assert.ok(acc1.calls[acc1.calls.length - 1].proxyRules.startsWith('socks5://127.0.0.1:'));
    assert.equal(router.isAccountRouteOpen('acc-1', 'global_vpn'), true);

    // Late-registered account using global_vpn automatically pins to the verified forwarder.
    const accLate = makeFakeSession();
    await router.registerAccountSession('acc-late', accLate, 'global_vpn');
    assert.ok(accLate.calls[accLate.calls.length - 1].proxyRules.startsWith('socks5://127.0.0.1:'));

    const hud = router.getHudSummary();
    assert.equal(hud.globalPhase, 'connected');
    assert.equal(hud.countryHint, 'SG');
    assert.equal(hud.connectedScopes, 1);

    // Explicit opt-in direct marks direct scope open only for that account.
    assert.equal(router.isAccountRouteOpen('acc-direct', 'direct'), false);
    await router.connectAccountDirect('acc-direct');
    assert.equal(router.isAccountRouteOpen('acc-direct', 'direct'), true);

    // Process exit drops route fail-closed.
    exitedState = true;
    const healthAction = await router.checkHealth('global');
    assert.equal(healthAction, 'drop');
    assert.equal(router.getStatus('global').phase, 'failed');
    assert.equal(router.isAccountRouteOpen('acc-1', 'global_vpn'), false);
    assert.equal(acc1.calls[acc1.calls.length - 1].proxyRules, '127.0.0.1:9');

    // Opt-in direct applies only to that account.
    const acc2 = makeFakeSession();
    await router.registerAccountSession('acc-2', acc2, 'direct');
    const directStatus = await router.connectAccountDirect('acc-2');
    assert.equal(directStatus.phase, 'off');
    assert.equal(acc2.calls[acc2.calls.length - 1].proxyRules, 'direct://');
    assert.ok(stoppedHandles.length >= 2);
  } finally {
    await router.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readPickedTextFile reads valid text without exposing path and rejects empty, oversized, and binary files', () => {
  const dir = makeTempDir('rjmm-picker-');
  try {
    const validPath = path.join(dir, 'sg-proton-01.conf');
    fs.writeFileSync(validPath, '[Interface]\nPrivateKey = AAAA\n', 'utf8');
    const picked = readPickedTextFile(validPath);
    assert.equal(picked.fileName, 'sg-proton-01.conf');
    assert.equal(picked.suggestedLabel, 'sg-proton-01');
    assert.ok(picked.content.includes('PrivateKey = AAAA'));
    assert.equal('filePath' in picked, false);
    assert.equal('path' in picked, false);

    const emptyPath = path.join(dir, 'empty.conf');
    fs.writeFileSync(emptyPath, '', 'utf8');
    assert.throws(() => readPickedTextFile(emptyPath), /empty/i);

    const bigPath = path.join(dir, 'big.conf');
    fs.writeFileSync(bigPath, 'a'.repeat(70 * 1024), 'utf8');
    assert.throws(() => readPickedTextFile(bigPath), /limit/i);

    const binPath = path.join(dir, 'bin.key');
    fs.writeFileSync(binPath, Buffer.from([0x00, 0x01, 0x02]));
    assert.throws(() => readPickedTextFile(binPath), /binary/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installXrayBinary verifies archive SHA-256, rejects mismatches, and extracts exe with sidecar digest', async () => {
  const dir = makeTempDir('rjmm-xray-install-');
  try {
    const mockExe = 'fake-xray-binary-content';
    const zipBuf = makeMockZip('xray.exe', mockExe, 8);
    assert.equal(extractSidecarZipEntry(zipBuf, 'xray.exe').toString('utf8'), mockExe);

    const zipSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
    const exeSha = crypto.createHash('sha256').update(mockExe).digest('hex');

    await assert.rejects(
      () =>
        installXrayBinary(dir, {
          platform: 'win32',
          arch: 'x64',
          expectedArchiveSha256: '0'.repeat(64),
          fetchFn: async () => new Response(zipBuf, { status: 200 })
        }),
      SidecarHashMismatchError
    );
    assert.equal(fs.existsSync(path.join(dir, 'xray.exe')), false);

    const installed = await installXrayBinary(dir, {
      platform: 'win32',
      arch: 'x64',
      expectedArchiveSha256: zipSha,
      fetchFn: async () => new Response(zipBuf, { status: 200 })
    });
    assert.equal(installed.exe, 'xray.exe');
    assert.equal(installed.sha256, exeSha);
    assert.equal(installed.source, 'local');
    assert.equal(fs.readFileSync(path.join(dir, 'xray.exe'), 'utf8'), mockExe);
    assert.equal(
      fs.readFileSync(path.join(dir, 'xray.exe.sha256'), 'utf8').trim(),
      `${exeSha}  xray.exe`
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2.0c: cleanupOrphanSidecars preserves excluded active sidecar ledger and config files', async () => {
  const dir = makeTempDir('rjmm-sidecar-active-cleanup-');
  const runtimeDir = path.join(dir, 'runtime');
  const toolsDir = path.join(dir, 'tools');
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(toolsDir, { recursive: true });

  const staleCfg = path.join(runtimeDir, 'wireproxy-stale.conf');
  fs.writeFileSync(staleCfg, 'stale-secret', 'utf8');
  const orphanEntry = {
    id: 'orphan-1',
    kind: 'wireproxy',
    pid: 4444,
    exe: 'C:\\app\\wireproxy.exe',
    configPath: staleCfg,
    startedAt: 1
  };
  fs.writeFileSync(path.join(runtimeDir, 'sidecars.json'), JSON.stringify([orphanEntry]));

  const mockScript = path.join(dir, 'hold.cjs');
  fs.writeFileSync(mockScript, 'setTimeout(() => {}, 60000);', 'utf8');

  const killed = [];
  const nodeSha = await sha256File(process.execPath);
  const manager = new SidecarManager({
    runtimeDir,
    localToolsDir: toolsDir,
    expectedSha256ByKind: { wireproxy: nodeSha },
    healthCheckFn: async () => true,
    processPathFn: async (pid) => (pid === 4444 ? 'c:\\app\\wireproxy.exe' : null),
    terminateFn: (pid) => {
      killed.push(pid);
    },
    spawnFn: (_bin, _args, options) => spawn(process.execPath, [mockScript], options)
  });

  try {
    const activeHandle = await manager.startWireproxy('[Interface]\n', {
      binaryPath: process.execPath,
      socksPort: await freePort(),
      healthPort: await freePort(),
      timeoutMs: 3000
    });
    // Rewrite ledger to contain both stale orphan and active entry.
    const activeEntry = manager.listActive()[0];
    fs.writeFileSync(
      path.join(runtimeDir, 'sidecars.json'),
      JSON.stringify([orphanEntry, activeEntry])
    );

    const res = await manager.cleanupOrphans();
    assert.deepEqual(killed, [4444]);
    assert.equal(res.killed, 1);
    assert.equal(fs.existsSync(staleCfg), false);
    assert.equal(fs.existsSync(activeHandle.configPath), true);
    const remaining = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'sidecars.json'), 'utf8'));
    assert.deepEqual(
      remaining.map((e) => e.id),
      [activeEntry.id]
    );

    await activeHandle.stop();
    assert.equal(fs.existsSync(activeHandle.configPath), false);
  } finally {
    await manager.stopAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2.0c: SidecarManager registers in-flight child immediately and aborts cleanly via AbortSignal', async () => {
  const dir = makeTempDir('rjmm-sidecar-abort-');
  const runtimeDir = path.join(dir, 'runtime');
  const toolsDir = path.join(dir, 'tools');
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(toolsDir, { recursive: true });

  const mockScript = path.join(dir, 'slow.cjs');
  fs.writeFileSync(mockScript, 'setTimeout(() => {}, 60000);', 'utf8');

  let seenActiveDuringReady = 0;
  let seenLedgerDuringReady = 0;
  const controller = new AbortController();
  const terminated = [];
  const nodeSha = await sha256File(process.execPath);

  const manager = new SidecarManager({
    runtimeDir,
    localToolsDir: toolsDir,
    expectedSha256ByKind: { wireproxy: nodeSha },
    healthCheckFn: async () => {
      seenActiveDuringReady = manager.listActive().length;
      const ledger = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'sidecars.json'), 'utf8'));
      seenLedgerDuringReady = ledger.length;
      controller.abort();
      return false;
    },
    terminateFn: (pid) => {
      terminated.push(pid);
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // Ignore already-dead process.
      }
    },
    spawnFn: (_bin, _args, options) => spawn(process.execPath, [mockScript], options)
  });

  try {
    const sp = await freePort();
    const hp = await freePort();
    await assert.rejects(
      () =>
        manager.startWireproxy('[Interface]\n', {
          binaryPath: process.execPath,
          socksPort: sp,
          healthPort: hp,
          timeoutMs: 10_000,
          signal: controller.signal
        }),
      (err) => err instanceof SidecarAbortedError && err.aborted === true
    );
    assert.equal(seenActiveDuringReady, 1);
    assert.equal(seenLedgerDuringReady, 1);
    assert.equal(manager.listActive().length, 0);
    assert.equal(fs.existsSync(path.join(runtimeDir, 'sidecars.json')), false);
    assert.equal(terminated.length, 1);
  } finally {
    await manager.stopAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2.0c: HybridNetworkRouter guards stale checkHealth, runs parallel direct probe, retries cold probe, and returns superseded', async () => {
  const priv = 'uCTIK+56CPyCvwJxmU5dBfuyJvPuSXAq1FzHdnIxe1Q=';
  const pub = 'QP+A67Z2UBrMgvNIdHv8gPel5URWNLS4B3ZQ2hQIZlg=';
  const wgConf = `[Interface]\nPrivateKey = ${priv}\nAddress = 10.2.0.2/32\n[Peer]\nPublicKey = ${pub}\nAllowedIPs = 0.0.0.0/0\nEndpoint = 185.159.157.131:51820\n`;

  let nextId = 1;
  const events = [];
  const handles = [];
  let directProbeStarted = false;
  let sidecarSawDirectInFlight = false;
  let resolveSlowStart = null;
  let slowFirstStart = false;
  let releaseStalePong = null;
  let stalePongEnabled = false;
  let forwarderProbeCount = 0;
  let transientNulls = 2;

  const fakeSidecars = {
    async startWireproxy(_conf, opts) {
      const id = `wp-${nextId++}`;
      if (slowFirstStart) {
        slowFirstStart = false;
        await new Promise((resolve) => {
          resolveSlowStart = resolve;
          opts?.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      }
      if (directProbeStarted) {
        sidecarSawDirectInFlight = true;
      }
      let exited = false;
      const handle = {
        id,
        kind: 'wireproxy',
        pid: 5000 + nextId,
        socksPort: opts?.socksPort ?? 10888,
        configPath: '',
        processExited: () => exited,
        pongReady: async () => {
          if (id === 'wp-1' && stalePongEnabled) {
            return await new Promise((resolve) => {
              releaseStalePong = () => resolve(false);
            });
          }
          return true;
        },
        stop: async () => {
          exited = true;
        }
      };
      handles.push(handle);
      return handle;
    },
    async stopAll() {}
  };

  let probeExitIp = '198.51.100.50';
  const router = new HybridNetworkRouter({
    sidecars: fakeSidecars,
    probeRetryDelaysMs: [5, 5],
    prober: {
      probeDirectIp: async () => {
        directProbeStarted = true;
        await new Promise((r) => setTimeout(r, 15));
        return '203.0.113.10';
      },
      probeThroughForwarder: async () => {
        forwarderProbeCount += 1;
        if (transientNulls > 0) {
          transientNulls -= 1;
          return null;
        }
        return probeExitIp;
      }
    }
  });
  router.onStatusChange((status) => events.push({ phase: status.phase, exitIp: status.exitIp, label: status.label }));

  try {
    const acc = makeFakeSession();
    let sawConnectedDuringPin = false;
    const origSetProxy = acc.setProxy.bind(acc);
    acc.setProxy = async (cfg) => {
      if (cfg.proxyRules.startsWith('socks5://')) {
        sawConnectedDuringPin = router.getStatus('global').phase === 'connected';
      }
      await origSetProxy(cfg);
    };
    await router.registerAccountSession('a1', acc, 'global_vpn');

    // Parallel direct probe + retry on transient nulls + session pinned BEFORE phase flips connected.
    const ok1 = await router.connectGlobal({
      kind: 'wireguard',
      profileId: 'p1',
      label: 'First WG',
      confText: wgConf,
      countryHint: 'SG'
    });
    assert.equal(ok1.phase, 'connected');
    assert.equal(sidecarSawDirectInFlight, true);
    assert.equal(forwarderProbeCount, 3);
    assert.equal(sawConnectedDuringPin, false);

    // Stale checkHealth started against wp-1 must NOT drop newly connected wp-2.
    stalePongEnabled = true;
    const staleHealthPromise = router.checkHealth('global');
    await new Promise((r) => setTimeout(r, 10));
    const dupHealth = await router.checkHealth('global');
    assert.equal(dupHealth, 'keep');

    const ok2 = await router.connectGlobal({
      kind: 'wireguard',
      profileId: 'p2',
      label: 'Second WG',
      confText: wgConf,
      countryHint: 'JP'
    });
    assert.equal(ok2.phase, 'connected');
    assert.equal(ok2.label, 'Second WG');

    releaseStalePong?.();
    assert.equal(await staleHealthPromise, 'keep');
    assert.equal(router.getStatus('global').phase, 'connected');
    assert.equal(router.getStatus('global').label, 'Second WG');

    // Preempted connectGlobal returns superseded: true.
    slowFirstStart = true;
    const preemptedPromise = router.connectGlobal({
      kind: 'wireguard',
      profileId: 'p3',
      label: 'Slow WG',
      confText: wgConf
    });
    await new Promise((r) => setTimeout(r, 10));
    await router.disconnectScope('global');
    resolveSlowStart?.();
    const preempted = await preemptedPromise;
    assert.equal(preempted.superseded, true);
    assert.equal(router.getStatus('global').phase, 'off');
    assert.equal(router.getStatus('global').kind, 'blocked');
    assert.equal(router.isAccountRouteOpen('acc-1', 'global_vpn'), false);
  } finally {
    await router.shutdown();
  }
});

test('4.6 M-03: pinned Windows exe digests exist, resolveAndVerify fails closed without digest, and deletes tampered localTools binaries', async () => {
  assert.equal(
    getPinnedSidecarExeSha256('wireproxy', 'win32', 'x64'),
    'b176b561fd8bf15d828fcab484cfd5b4fb941cb9f61807901ca64b955af27e1f'
  );
  assert.equal(
    getPinnedSidecarExeSha256('xray', 'win32', 'x64'),
    '1ca7a2cf61ba2c5d20b21a80d405b57933939751081cb289f07bd8ddf7cc3185'
  );
  assert.equal(
    PINNED_SIDECARS.wireproxy.archives['x86_64-pc-windows-msvc'].exeSha256,
    'b176b561fd8bf15d828fcab484cfd5b4fb941cb9f61807901ca64b955af27e1f'
  );
  assert.equal(
    PINNED_SIDECARS.xray.archives['x86_64-pc-windows-msvc'].exeSha256,
    '1ca7a2cf61ba2c5d20b21a80d405b57933939751081cb289f07bd8ddf7cc3185'
  );
  assert.equal(getPinnedSidecarExeSha256('ssh', 'win32', 'x64'), null);
  assert.equal(getPinnedSidecarExeSha256('cloudflared', 'win32', 'x64'), null);
  assert.equal(getPinnedSidecarExeSha256('wireproxy', 'freebsd', 'x64'), null);

  const dir = makeTempDir('rjmm-sidecar-m03-');
  const runtimeDir = path.join(dir, 'runtime');
  const toolsDir = path.join(dir, 'tools');
  const extraResourcesDir = path.join(dir, 'resources');
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(toolsDir, { recursive: true });
  fs.mkdirSync(path.join(extraResourcesDir, 'tools'), { recursive: true });

  const exeName = process.platform === 'win32' ? 'xray.exe' : 'xray';
  const localXray = path.join(toolsDir, exeName);
  const bundledWpName = process.platform === 'win32' ? 'wireproxy.exe' : 'wireproxy';
  const bundledWp = path.join(extraResourcesDir, 'tools', bundledWpName);
  fs.writeFileSync(localXray, 'tampered-local-xray', 'utf8');
  fs.writeFileSync(
    `${localXray}.sha256`,
    `${crypto.createHash('sha256').update('tampered-local-xray').digest('hex')}  ${exeName}\n`,
    'utf8'
  );
  fs.writeFileSync(bundledWp, 'tampered-bundled-wp', 'utf8');

  try {
    // 1. Fail closed when no pinned digest is configured (even if mutable .sha256 exists or is deleted).
    const unpinnedManager = new SidecarManager({
      runtimeDir,
      localToolsDir: toolsDir,
      extraResourcesDir,
      spawnFn: () => {
        throw new Error('must never spawn unpinned binary');
      }
    });
    await assert.rejects(
      () => unpinnedManager.startXray('{}'),
      (err) => err instanceof SidecarStartError && /No pinned SHA-256 digest/i.test(err.message)
    );
    fs.rmSync(`${localXray}.sha256`, { force: true });
    await assert.rejects(
      () => unpinnedManager.startXray('{}'),
      (err) => err instanceof SidecarStartError && /No pinned SHA-256 digest/i.test(err.message)
    );
    // Env binary override without pinned digest must also fail closed.
    const prevEnv = process.env.RJ_MUSMUL_XRAY_BIN;
    process.env.RJ_MUSMUL_XRAY_BIN = localXray;
    try {
      await assert.rejects(
        () => unpinnedManager.startXray('{}'),
        (err) => err instanceof SidecarStartError && /No pinned SHA-256 digest/i.test(err.message)
      );
    } finally {
      if (prevEnv === undefined) delete process.env.RJ_MUSMUL_XRAY_BIN;
      else process.env.RJ_MUSMUL_XRAY_BIN = prevEnv;
    }

    // 2. Pinned digest mismatch deletes binary in localToolsDir (deleteOnMismatch: true).
    const pinnedManager = new SidecarManager({
      runtimeDir,
      localToolsDir: toolsDir,
      extraResourcesDir,
      expectedSha256ByKind: {
        xray: '1'.repeat(64),
        wireproxy: '2'.repeat(64)
      },
      spawnFn: () => {
        throw new Error('must never spawn mismatched binary');
      }
    });
    fs.writeFileSync(`${localXray}.sha256`, 'stale-digest', 'utf8');
    await assert.rejects(() => pinnedManager.startXray('{}'), SidecarHashMismatchError);
    assert.equal(fs.existsSync(localXray), false, 'tampered localToolsDir binary must be deleted');
    assert.equal(fs.existsSync(`${localXray}.sha256`), false, 'stale .sha256 file must be removed');

    // 3. Pinned digest mismatch outside localToolsDir (extraResources) rejects without deleting.
    await assert.rejects(() => pinnedManager.startWireproxy('[Interface]\n'), SidecarHashMismatchError);
    assert.equal(fs.existsSync(bundledWp), true, 'extraResources binary must not be deleted');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('4.6 M-13: xray and ssh handles use real tcpProbeFn for pongReady instead of always-true stub', async () => {
  const dir = makeTempDir('rjmm-sidecar-m13-');
  const runtimeDir = path.join(dir, 'runtime');
  const toolsDir = path.join(dir, 'tools');
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(toolsDir, { recursive: true });

  const holdScript = path.join(dir, 'hold.cjs');
  fs.writeFileSync(holdScript, 'setTimeout(() => {}, 60000);', 'utf8');

  const nodeSha = await sha256File(process.execPath);
  const probedPorts = [];
  let tcpAlive = true;

  const manager = new SidecarManager({
    runtimeDir,
    localToolsDir: toolsDir,
    expectedSha256ByKind: { xray: nodeSha },
    tcpProbeFn: async (port) => {
      probedPorts.push(port);
      return tcpAlive;
    },
    spawnFn: (_bin, _args, options) => spawn(process.execPath, [holdScript], options)
  });

  try {
    const xrPort = await freePort();
    const xr = await manager.startXray('{}', {
      binaryPath: process.execPath,
      socksPort: xrPort,
      timeoutMs: 3000
    });
    assert.equal(await xr.pongReady(), true);
    tcpAlive = false;
    assert.equal(await xr.pongReady(), false);
    assert.ok(probedPorts.includes(xrPort));
    await xr.stop();

    tcpAlive = true;
    const sshPort = await freePort();
    const ssh = await manager.startSsh({
      host: 'example.com',
      port: 22,
      username: 'alice',
      socksPort: sshPort,
      knownHostsEntry: 'example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey',
      binaryPath: process.execPath,
      timeoutMs: 3000
    });
    assert.equal(await ssh.pongReady(), true);
    tcpAlive = false;
    assert.equal(await ssh.pongReady(), false);
    assert.ok(probedPorts.includes(sshPort));
    await ssh.stop();
  } finally {
    await manager.stopAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
