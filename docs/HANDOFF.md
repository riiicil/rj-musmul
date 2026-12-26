# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 2 Entry Remediation (`Sub-Phase 2.0a`–`2.0c` `[COMPLETE]`, Next: `2.0d` -> `[OWNER CHECKPOINT 2.0]` -> `2.1`)
- **Active Branch**: `task/deck-viewport-and-ui-polish`
- **Latest Commit**: `fix(network): resolve startup, health, modal, and autosave races` (after `2.0b` `02e5f26`, `2.0a` `59687ae`)
- **Working Tree**: Clean upon commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji across 85 files, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` build, `96/96` core tests, `7/7` frontend tests, headless Electron CDP smoke `[CDP_SMOKE_20C]`, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `2.0c` resolves concurrency and race findings `P2R-01`..`P2R-12` on `task/deck-viewport-and-ui-polish` with zero `preload-muse.ts` changes and zero `2.0d` visual/CSS refactors. Hardened `sidecarManager.ts` (early post-spawn active/ledger registration, `AbortSignal` startup cancellation with `SidecarAbortedError`, async `terminateProcessTreeAsync`, health-port collision check, active-excluding `cleanupOrphanSidecars`/`cleanupStaleConfigs`), `routeGate.ts` (`PONG_STALE_TICKS = 3` aligned to 15 s health timer), `hybridRouter.ts` (single-flight generation/sidecar-locked `checkHealth()` with exit-IP emit, parallel `probeDirectIp()`, cold `probeThroughForwarder()` retries, `superseded: true` preemption, pre-open `pinSessions()`, abort-first `disconnectScope`/`shutdown`), `deckManager.ts` (`onPrepareSession` route/navGen guard + rejection surfacing, `did-finish-load` view re-attach), `main.ts` (`await cleanupOrphanSidecars` before IPC, `resolveProfileSpec` before DB mutation, async `network:deleteProfile` reference cleanup), and `vault.ts` (promise-mutex serialized `AsyncVault` mutations + stale re-encrypt guard).

On the frontend, added monotonic per-slice `fetchSeq` + `mergeSettingsOverlay` (`state.js`), microtask burst coalescing + pending live-patch flush on `overlayCount === 0` + `Ctrl+1..9` route/catch guard (`app.js`), LIFO Escape stack + `onClose`/`isClosed` context + `renderContent` throw cleanup + submit button gating (`dialog_modal.js`), Select A -> B overlay continuity (`custom_select.js`), route-change modal closing (`router.js`), fingerprinted list patching + live-subscribing Deck modals with busy/superseded/closed guards (`deck.js`), and delta/pending-overlay Settings auto-save with `tzSel` refresh gating and `{ keepalive: true }` flushing (`settings.js`), plus fixed a stale debounce timer bug in `settings_autosave.js` (`clearTimer()` inside `runSaveLoop()`).

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (Sub-Phase `2.0d`)**: Stay on `task/deck-viewport-and-ui-polish` and resolve `P2G-01`..`P2G-10` and `P2U-01`..`P2U-12` following the 3-skill playbook order (`impeccable`, `emil-design-eng`, `web-design-guidelines`).
2. **Step 2 (`[OWNER CHECKPOINT 2.0]`)**: Pause for live visual sign-off across `2.0a`–`2.0d` before merging `task/deck-viewport-and-ui-polish` into `dev` and branching `task/direct-gateway-workforce-studio` for Spike `S-02` / Sub-Phase `2.1`.
3. **Step 3 (Environment Quirk)**: When spawning Electron directly for CDP smoke tests in this shell, delete `ELECTRON_RUN_AS_NODE` from child env and launch `electron/node_modules/electron/dist/electron.exe`.

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (Nested `.git` in `bahan/`)**: `/bahan/` holds full donor clones (`muse-deck`, `muse-switcher`, `muse4ai`). Never stage or commit `/bahan/` or `/scratch/`, and always verify `git diff --cached --name-only` before committing.
- **Trap 2 (Electron 45 Sync `safeStorage` Deprecation — `[RESOLVED in 1.5]`)**: `main.ts` now uses `AsyncVault` backed by `safeStorage.isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`. Keep synchronous `Vault` exported for legacy core test coverage only.
- **Trap 3 (`WebContentsView` Z-Order Occlusion)**: Native `WebContentsView` layers sit above HTML DOM. Every modal, dropdown, and non-Deck route must invoke `setModalOverlayDelta` / `setOverlayOpen(true)` so `DeckBoundsController` detaches active child views cleanly.
- **Trap 4 (`runAsNode: false` Fuse)**: Do not rely on `ELECTRON_RUN_AS_NODE=1` for sidecars or `cli/rjmusmul.mjs`.
- **Trap 5 (Go Sidecar Pipes & ICMP Stale Pongs)**: Continuously drain `wireproxy`/`xray` stdout/stderr, pass `GOMEMLIMIT=32MiB` / `GOGC=50`, and never drop a VPN route on stale ICMP pong alone without a TCP exit-IP cross-check.
- **Trap 6 (Node Experimental SQLite Warning)**: `node:sqlite` prints an experimental warning in Node `22`/`24`; `[MODULE_TYPELESS_PACKAGE_JSON]` also prints when importing `frontend/app.js` in Node tests. Both are expected and non-fatal.
- **Trap 7 (`preload-muse.ts` Sandbox Isolation)**: Keep `electron/src/preload-muse.ts` 100% self-contained (import only `webFrame` from `electron`, zero relative imports, zero `ipcRenderer`/`contextBridge` references even in comments — verified by `tests/core/isolation.test.mjs`).
- **Trap 8 (`[UNVERIFIED]` Selectors `U-02`/`U-03`)**: `radar.ts` and `autoapprove.ts` DOM selectors are heuristic pending live verification; auto-approve remains strictly off-by-default with checkout and destructive blocklists.

---

## 5. How to Run & Verify Locally

1. Run full verification gate: `powershell -ExecutionPolicy Bypass -File scripts/check.ps1`
2. Build Electron TypeScript: `pnpm run build:electron`
3. Run core unit tests only: `node --test tests/core/*.test.mjs`
4. Run frontend DOM tests only: `node --test tests/frontend/*.test.mjs`

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 12 | 2026-12-26 | `task/deck-viewport-and-ui-polish` | *(pending)* | Sub-Phase `2.0c`: resolved `P2R-01`..`P2R-12` (awaited active-safe orphan cleanup, `AbortSignal` sidecar start, `checkHealth` lock/gen guard, parallel/retry IP probes, `superseded` preemption, `AsyncVault` mutex, `fetchSeq` coalescing, live Deck modals, LIFO Escape, delta/pending-overlay Settings autosave + `clearTimer()` fix; `96/96` core, `7/7` frontend, CDP `[PASS]`) | Sub-Phase `2.0d` |
| 11 | 2026-12-26 | `task/deck-viewport-and-ui-polish` | `02e5f26` | Sub-Phase `2.0b`: ported `CustomSelect` (overlay guard + searchable), `enhanceNumberStepper`, `modal_focus.js`, `settings_autosave.js`; standardized `sm`/`md`/`lg` modals with blur & focus trap; converted Settings to centered 4-tab auto-save shell; polished Deck zoom bar/segments/meta; removed inline styles; added reduced-motion `@keyframes` (`91/91` core, `6/6` frontend, CDP smoke `[PASS]`) | Sub-Phase `2.0c` |
| 10 | 2026-12-26 | `task/deck-viewport-and-ui-polish` | `59687ae` | Sub-Phase `2.0a`: guarded blocked viewport (`#07080a`, `did-fail-load`), added OS `.conf`/SSH key pickers + `installXrayBinary`, fixed Pin/Sleep active states & `Blocked` badge, preserved `#deckSearchInput` focus & dirty Settings edits, ignored `electron/resources/tools/*` (`91/91` core, `5/5` frontend, CDP smoke `[PASS]`) | Sub-Phase `2.0b` |
| 09 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `bed53c7` | Fixed dev-mode `frontend/` (`404 Not Found`) and `electron/resources/tools/` (`wireproxy.exe`) lookup via `electron/src/paths.ts`, merged Phase 1 to `dev` at `a3ccb72` | Sub-Phase `2.0a` |
| 08 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `c26c1ca` | Added `AsyncVault`, `ipProbe.ts`, `backup.ts`, wired `HybridNetworkRouter`/hotkeys/IPC into `main.ts`/`preload.ts`, built `deck.js` & upgraded `settings.js` + 7 core & 2 frontend tests (`83/83` core, `4/4` frontend) | `[OWNER CHECKPOINT 1]` |
| 07 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `3347f80` | Added SQLite schema v2, `organize.ts`, `radar.ts`, `autoapprove.ts`, wired `DeckManager`/`main.ts` + 22 new unit tests (`76/76` core, `2/2` frontend) | Sub-Phase `1.5` |
| 06 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `39c94b9` | Implemented `isolation.ts`, sandboxed `preload-muse.ts`, `bounds.ts`, `downloadFinalizer.ts`, `deckManager.ts`, wired `main.ts` + 16 new unit tests (`54/54` core, `2/2` frontend) | Sub-Phase `1.4` |
| 05 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `2717385` | Implemented `wgconf.ts`, `altroute.ts`, `sidecarManager.ts`, `hybridRouter.ts`, `scripts/fetch-{wireproxy,xray}.mjs` + 17 new unit tests (`38/38` core, `2/2` frontend) | Sub-Phase `1.3` |
| 04 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `82f8e43` | Fixed `scripts/check.ps1` to emit `electron/dist`; implemented `directConnection.ts`, `forwarder.ts`, `routeGate.ts` + 17 new unit tests (`21/21` core, `2/2` frontend) | Sub-Phase `1.2` |
| 03 | 2026-12-26 | `task/repo-bootstrap-governance` | `4f70a9f` | Electron `45.6.1` shell, `node:sqlite` WAL, `safeStorage` vault, progressive UI, Spikes `S-01`/`S-04` `[GO]`, mirrored `RJ_Auto_Metadata` docs & `.gitattributes`, merged `--no-ff` to `dev` (`2239304`) | Phase 1 (`Sub-Phase 1.1`) |
| 02 | 2026-12-26 | `task/repo-bootstrap-governance` | `f42149b` | Installed Raycast `DESIGN.md` via `getdesign` and initial governance docs | Sub-Phase `0.3` |
| 01 | 2026-12-26 | `task/repo-bootstrap-governance` | `a3d3156` | Repo init, `.gitignore`, MIT & third-party licenses, hygiene scripts | Sub-Phase `0.2` |
