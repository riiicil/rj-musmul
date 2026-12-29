import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(path.resolve(process.cwd(), 'electron/package.json'));
const ts = require('typescript');

const mainSrcPath = path.resolve(process.cwd(), 'electron/src/main.ts');
const directConnPath = path.resolve(process.cwd(), 'electron/src/network/directConnection.ts');

test('4.6 M-02: main.ts acquires single-instance lock before whenReady and isolates userData per RJ_MUSMUL_DATA_DIR', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  const setUserDataIdx = src.indexOf("app.setPath('userData'");
  const lockIdx = src.indexOf('app.requestSingleInstanceLock()');
  const secondIdx = src.indexOf("app.on('second-instance'");
  const whenReadyIdx = src.indexOf('app.whenReady()');

  assert.ok(setUserDataIdx > 0, 'RJ_MUSMUL_DATA_DIR must isolate userData before lock');
  assert.ok(lockIdx > setUserDataIdx, 'requestSingleInstanceLock must run after setPath(userData)');
  assert.ok(secondIdx > lockIdx, 'second-instance listener must be registered after lock check');
  assert.ok(whenReadyIdx > lockIdx, 'requestSingleInstanceLock must run before app.whenReady()');
  assert.ok(src.includes('if (!gotSingleInstanceLock)'), 'must guard startup on single-instance lock');
});

test('4.6 M-03: main.ts passes pinned sidecar executable SHA-256 digests to SidecarManager', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  assert.ok(src.includes("getPinnedSidecarExeSha256('wireproxy')"));
  assert.ok(src.includes("getPinnedSidecarExeSha256('xray')"));
  assert.ok(src.includes('expectedSha256ByKind:'));
});

test('4.6 M-05 & M-09: backup IPC enforces OS dialogs, 16 MiB stat cap, and try/finally service restart', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  const exportStart = src.indexOf("handleTrustedIpc(\n    'backup:export'");
  const importStart = src.indexOf("handleTrustedIpc(\n    'backup:import'");
  const importEnd = src.indexOf("handleTrustedIpc('window:minimize'", importStart);
  assert.ok(exportStart > 0 && importStart > exportStart && importEnd > importStart);

  const exportBlock = src.slice(exportStart, importStart);
  const importBlock = src.slice(importStart, importEnd);

  assert.ok(!exportBlock.includes('opts?.filePath') && !exportBlock.includes('opts.filePath'));
  assert.ok(exportBlock.includes('dialog.showSaveDialog'));

  assert.ok(!importBlock.includes('opts?.filePath') && !importBlock.includes('opts.filePath'));
  assert.ok(importBlock.includes('dialog.showOpenDialog'));
  assert.ok(importBlock.includes('MAX_BACKUP_IMPORT_BYTES'));
  assert.ok(importBlock.includes('fs.statSync(sourcePath)'));
  assert.ok(importBlock.includes('} finally {'));
  assert.ok(importBlock.includes('await initWorkforceServices()'));
});

test('4.6 M-06: every ipcMain.handle registration in main.ts goes through handleTrustedIpc', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  const rawHandles = src.match(/\bipcMain\.handle\s*\(/g) ?? [];
  assert.equal(
    rawHandles.length,
    1,
    `Expected exactly 1 raw ipcMain.handle inside handleTrustedIpc, found ${rawHandles.length}`
  );
  assert.ok(src.includes('event.sender !== mainWindow.webContents'));
  assert.ok(src.includes('event.senderFrame !== mainFrame'));
  assert.ok(src.includes('parsed.protocol === `${APP_PROTOCOL_SCHEME}:`'));
  assert.ok(src.includes('parsed.hostname === APP_PROTOCOL_HOST'));
});

test('4.6 M-10: account:delete clears partition storage data and cache with failure logging', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  const start = src.indexOf("handleTrustedIpc('account:delete'");
  const end = src.indexOf("handleTrustedIpc(\n    'account:activate'", start);
  assert.ok(start > 0 && end > start);
  const block = src.slice(start, end);
  assert.ok(block.includes('session.fromPartition(partitionForAccount(id))'));
  assert.ok(block.includes('clearStorageData()'));
  assert.ok(block.includes('clearCache()'));
});

test('4.6 M-01, M-11, M-15, M-23 glue and M-67 header comment are wired cleanly', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  assert.ok(src.includes('sc.deleteJob(jobId, { allowWorkforce: true })'));
  assert.ok(src.includes("handleTrustedIpc('studio:deleteJob'"));
  assert.ok(src.includes('return studioCoordinator.deleteJob(id);'));
  assert.ok(src.includes('deckManager?.syncDeckLease()'));
  assert.ok(src.includes('activeLease,'));
  assert.ok(src.includes('accountLeases: accountLeasesMap,'));
  assert.ok(src.includes('onLeaseChange:'));
  assert.ok(src.includes('patch.workerSecret = rawSecret;'));
  assert.ok(src.includes('decodeBoundedBase64'));
  assert.ok(src.includes('MAX_PNG_DATA_URL_CHARS'));

  const directSrc = fs.readFileSync(directConnPath, 'utf8');
  assert.ok(directSrc.includes('Settings -> Network & Routing'));
  assert.ok(!directSrc.includes('Settings -> Proxy'));
});

test('P1-04: backup:import stops active mobileRelayService before importBackupToDb', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  const importStart = src.indexOf("handleTrustedIpc(\n    'backup:import'");
  const importEnd = src.indexOf("handleTrustedIpc('window:minimize'", importStart);
  assert.ok(importStart > 0 && importEnd > importStart);
  const block = src.slice(importStart, importEnd);
  const stopRelayIdx = block.indexOf('await mobileRelayService?.stop()');
  const importDbIdx = block.indexOf('importBackupToDb(');
  assert.ok(stopRelayIdx > 0, 'backup:import must call await mobileRelayService?.stop()');
  assert.ok(importDbIdx > stopRelayIdx, 'mobileRelayService.stop() must run before importBackupToDb()');
});

test('P1-09: /__media/ protocol handler streams via createReadStream with Range/206/416 and preserves security guards', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  const mediaStart = src.indexOf("if (url.pathname.startsWith('/__media/'))");
  const mediaEnd = src.indexOf("const rawPath = decodeURIComponent", mediaStart);
  assert.ok(mediaStart > 0 && mediaEnd > mediaStart);
  const mediaBlock = src.slice(mediaStart, mediaEnd);

  assert.ok(!mediaBlock.includes('fs.readFileSync'), '/__media/ must not buffer whole files synchronously');
  assert.ok(mediaBlock.includes('fs.statSync(resolvedFile)'));
  assert.ok(mediaBlock.includes('fs.createReadStream(resolvedFile'));
  assert.ok(mediaBlock.includes('Readable.toWeb('));
  assert.ok(mediaBlock.includes("'Accept-Ranges': 'bytes'"));
  assert.ok(mediaBlock.includes("'Content-Range':"));
  assert.ok(mediaBlock.includes("'Content-Length':"));
  assert.ok(mediaBlock.includes('status: 206'));
  assert.ok(mediaBlock.includes('status: 416'));
  assert.ok(mediaBlock.includes('isPathInsideDir(resolvedFile, resolvedData)'));
  assert.ok(mediaBlock.includes('SAFE_MEDIA_MIME[ext]'));
  assert.ok(mediaBlock.includes("'Cache-Control': 'no-store'"));
  assert.ok(mediaBlock.includes("'X-Content-Type-Options': 'nosniff'"));

  // Transpile and unit-test parseHttpByteRange edge cases directly.
  const fnStart = src.indexOf('export type ParsedByteRange =');
  const fnEnd = src.indexOf('function registerAppProtocol(', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const snippet = src.slice(fnStart, fnEnd);
  const compiled = ts.transpileModule(snippet, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', compiled)(mod.exports);
  const { parseHttpByteRange } = mod.exports;

  assert.deepEqual(parseHttpByteRange(null, 100), { kind: 'none' });
  assert.deepEqual(parseHttpByteRange('', 100), { kind: 'none' });
  assert.deepEqual(parseHttpByteRange('items=0-5', 100), { kind: 'none' });
  assert.deepEqual(parseHttpByteRange('bytes=0-1, 4-5', 100), { kind: 'none' });
  assert.deepEqual(parseHttpByteRange('bytes=0-15', 100), { kind: 'satisfiable', start: 0, end: 15 });
  assert.deepEqual(parseHttpByteRange('bytes=90-999', 100), { kind: 'satisfiable', start: 90, end: 99 });
  assert.deepEqual(parseHttpByteRange('bytes=25-', 100), { kind: 'satisfiable', start: 25, end: 99 });
  assert.deepEqual(parseHttpByteRange('bytes=-10', 100), { kind: 'satisfiable', start: 90, end: 99 });
  assert.deepEqual(parseHttpByteRange('bytes=-500', 100), { kind: 'satisfiable', start: 0, end: 99 });
  assert.deepEqual(parseHttpByteRange('bytes=100-120', 100), { kind: 'unsatisfiable' });
  assert.deepEqual(parseHttpByteRange('bytes=50-40', 100), { kind: 'unsatisfiable' });
  assert.deepEqual(parseHttpByteRange('bytes=-0', 100), { kind: 'unsatisfiable' });
  assert.deepEqual(parseHttpByteRange('bytes=-', 100), { kind: 'unsatisfiable' });
  assert.deepEqual(parseHttpByteRange('bytes=abc-def', 100), { kind: 'unsatisfiable' });
  assert.deepEqual(parseHttpByteRange('bytes=0-0', 0), { kind: 'unsatisfiable' });
});

test('5.1 M-68: app://rjmm/ emits CSP HTTP header matching frontend meta CSP and media uses default-src none', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  const html = fs.readFileSync(path.resolve(process.cwd(), 'frontend/index.html'), 'utf8');
  const cspMatch = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(cspMatch, 'frontend/index.html must define meta CSP');
  assert.ok(src.includes(`export const APP_SHELL_CSP =\n  "${cspMatch[1]}";`), 'APP_SHELL_CSP must match index.html meta CSP');
  assert.ok(src.includes("'Content-Security-Policy': APP_SHELL_CSP"));
  assert.ok(src.includes("'Content-Security-Policy': \"default-src 'none'\""));
});

test('5.1 M-69: runBoundedTeardown enforces aggregate budget under 4s', async () => {
  const { runBoundedTeardown, DEFAULT_TEARDOWN_BUDGET_MS } = require(
    path.resolve(process.cwd(), 'electron/dist/lifecycle/teardown.js')
  );
  assert.ok(DEFAULT_TEARDOWN_BUDGET_MS < 4000);
  const started = Date.now();
  const timers = [];
  try {
    const results = await runBoundedTeardown(
      [
        {
          name: 'slow-1',
          timeoutMs: 1000,
          run: () => new Promise((r) => timers.push(setTimeout(r, 5000)))
        },
        {
          name: 'slow-2',
          timeoutMs: 1000,
          run: () => new Promise((r) => timers.push(setTimeout(r, 5000)))
        },
        {
          name: 'skipped-3',
          timeoutMs: 1000,
          run: () => undefined
        }
      ],
      1000,
      200
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 450, `Expected aggregate teardown < 450ms, got ${elapsed}ms`);
    assert.equal(results.length, 3);
    assert.equal(results[0].timedOut, true);
    assert.equal(results[2].timedOut, true);
    assert.ok(String(results[2].error).includes('aggregate budget'));
  } finally {
    for (const t of timers) clearTimeout(t);
  }
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  assert.ok(src.includes('runBoundedTeardown(') && src.includes('3800'));
});

test('5.1 M-70 & R2:L-12: main.ts wires backup recovery dialog and vault:probeHealth IPC', () => {
  const src = fs.readFileSync(mainSrcPath, 'utf8');
  const preloadSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/src/preload.ts'), 'utf8');
  assert.ok(src.includes('recoverDatabaseFromLatestBackup'));
  assert.ok(src.includes('Restore Latest Backup'));
  assert.ok(src.includes("handleTrustedIpc(\n    'vault:probeHealth'"));
  assert.ok(src.includes('lastVaultHealth = await vault.probeHealth()'));
  assert.ok(src.includes('vaultHealth: lastVaultHealth'));
  assert.ok(preloadSrc.includes("ipcRenderer.invoke('vault:probeHealth', opts)"));
});
