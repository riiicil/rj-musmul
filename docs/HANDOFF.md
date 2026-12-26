# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 2 (`2.0a`–`2.0d` merged at `954f488`, `2.1` `1daef0f`, `2.2` `6751125`, `2.3` `312b72f`, `2.4` `fba4518`, `2.5` `1f05728` & `2.6` `[COMPLETE]`, awaiting `[OWNER CHECKPOINT 2]`)
- **Active Branch**: `task/direct-gateway-workforce-studio`
- **Latest Commit**: `feat(ui): build workforce and studio vanilla esm pages` (after `2.5` `1f05728`, `2.4` `fba4518`, `2.3` `312b72f`, `2.2` `6751125`, `2.1` `1daef0f`, `dev` merge `954f488`)
- **Working Tree**: Clean upon commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji across 127 files, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` + `esbuild` gateway page build, `145/145` core tests, `12/12` frontend tests, headless Electron CDP smoke `[PASS]`, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `2.6` completes Phase 2 implementation by adding the read-only safe media preview route (`app://rjmm/__media/{thumb,asset}/<id>` in `electron/src/main.ts` with traversal rejection, `dataDirPath` containment check, safe media MIME whitelist, `no-store`, and `nosniff`), expanding the progressive left rail (`deck`, `workforce`, `studio`, `settings`), adding the idle-hidden interactive `#hudQueuePill` in the 46px HUD footer, wrapping all `gateway` (2), `workforce` (25), and `studio` (42) IPC methods in `frontend/services/ipc_bridge.js`, and building the Raycast Dark Precision Zero-Build Vanilla ESM pages `frontend/pages/workforce.js` and `frontend/pages/studio.js`.

Workforce implements the V-Flow split studio (search-preserving employee rail, blank/adopt create modal, ZIP import/export, 6-tab detail shell with Tasks + inline turn/event viewer + reply/rerun/cancel/delete + brief composer, UTF-8 base64 `IDENTITY.md`/`SOUL.md`/`MEMORY.md` editors protected against live-push wipes while dirty, Skills/file modals, Snapshot restore, 7-step verified Account Swap preview/execute/retry/undo, and exact-name delete confirmation). Studio implements the 5-tab workstation (Composer for Image 2 / Video 2 text/reference + Repeat stepper, Queue with filters/search/`CONTENT_REFUSED` non-retry guard/review actions/job detail modal, Batches builder/pause/resume/cancel/retry/CSV export, Video Extend Chains list/detail/cancel/continue, and Library grid with safe thumbnails, favorites, rescan, OS Trash confirmation, video extend modal, text file preview, and `Use as Ref` Composer handoff). `electron/src/preload-muse.ts` remains untouched. Carried items: `allowBuilds.esbuild: false` in `pnpm-workspace.yaml`, two em dashes in `electron/src/gateway/client.ts` (L46, L253), `staffOf` returning `{ busy, mediaWhenStaffed: false }`, and deferred live checks `U-04`/`S-02` for `[OWNER CHECKPOINT 2]`.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (`[OWNER CHECKPOINT 2]`)**: Perform live verification of Direct Gateway (`S-02`), live `muse.ai` SPA `wc.getURL()` (`U-04`), Employee sync/swap, and Studio Image 2 / Video 2 generation before merging `task/direct-gateway-workforce-studio` into `dev` via `--no-ff`.
2. **Step 2 (Phase 3 / Sub-Phase `3.1`)**: Once owner approves checkpoint and merge, branch `task/agent-api-proxy-analytics` from `dev` and build hardened REST `/v1`, stateless MCP (33 tools), OAuth 2.1, `cloudflared` tunnel, and zero-dep `cli/rjmusmul.mjs`.
3. **Step 3 (Environment Quirk)**: Use `scripts/dev.ps1 -CdpPort <port>` (or clear `ELECTRON_RUN_AS_NODE` and launch `electron/node_modules/electron/dist/electron.exe electron/dist/main.js --remote-debugging-port=<port>`). Use a port other than `9222` if another browser holds `9222`.

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (Nested `.git` in `bahan/`)**: `/bahan/` holds full donor clones (`muse-deck`, `muse-switcher`, `muse4ai`). Never stage or commit `/bahan/` or `/scratch/`, and always verify `git diff --cached --name-only` before committing.
- **Trap 2 (Electron 45 Sync `safeStorage` Deprecation — `[RESOLVED in 1.5]`)**: `main.ts` now uses `AsyncVault` backed by `safeStorage.isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`. Keep synchronous `Vault` exported for legacy core test coverage only.
- **Trap 3 (`WebContentsView` Z-Order Occlusion)**: Native `WebContentsView` layers sit above HTML DOM. Every modal, dropdown, and non-Deck route must invoke `setModalOverlayDelta` / `setOverlayOpen(true)` so `DeckBoundsController` detaches active child views cleanly.
- **Trap 4 (`runAsNode: false` Fuse)**: Do not rely on `ELECTRON_RUN_AS_NODE=1` for sidecars or `cli/rjmusmul.mjs`.
- **Trap 5 (Go Sidecar Pipes & ICMP Stale Pongs)**: Continuously drain `wireproxy`/`xray` stdout/stderr, pass `GOMEMLIMIT=32MiB` / `GOGC=50`, and never drop a VPN route on stale ICMP pong alone without a TCP exit-IP cross-check.
- **Trap 6 (Node Experimental SQLite Warning)**: `node:sqlite` prints an experimental warning in Node `22`/`24`; `[MODULE_TYPELESS_PACKAGE_JSON]` also prints when importing `frontend/app.js` in Node tests. Both are expected and non-fatal.
- **Trap 7 (`preload-muse.ts` Sandbox Isolation)**: Keep `electron/src/preload-muse.ts` 100% self-contained (import only `webFrame` from `electron`, zero relative imports, zero `ipcRenderer`/`contextBridge` references even in comments — verified by `tests/core/isolation.test.mjs`).
- **Trap 8 (`[UNVERIFIED]` Selectors `U-02`/`U-03` & SPA URL `U-04`)**: `radar.ts` and `autoapprove.ts` DOM selectors are heuristic pending live verification (auto-approve remains strictly off-by-default with checkout and destructive blocklists); live `muse.ai` SPA `wc.getURL()` behavior (`U-04`) remains queued for manual verification at `[OWNER CHECKPOINT 2]`.
- **Trap 9 (Gateway Page Bundle)**: `electron/dist/page/gatewayPage.iife.js` is produced by `scripts/build_gateway_page.mjs` (chained after `tsc` in `electron/package.json` `build`/`dev`/`pack`); gateway tests and the hidden page need a fresh `pnpm run build:electron`. Keep `gatewayPage.ts` free of Node built-ins (`require(`), and keep `allowBuilds.esbuild: false` in `pnpm-workspace.yaml` or `pnpm --filter` commands stall on the build-script prompt.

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
| 19 | 2026-12-26 | `task/direct-gateway-workforce-studio` | *(pending)* | Sub-Phase `2.6`: added safe `app://rjmm/__media/{thumb,asset}/<id>` route in `main.ts`, expanded progressive rail (`deck`, `workforce`, `studio`, `settings`) + idle-hidden `#hudQueuePill`, wrapped `gateway`/`workforce`/`studio` APIs in `ipc_bridge.js`, built `frontend/pages/{workforce,studio}.js` + CSS + DOM tests (`145/145` core, `12/12` frontend, `127` emoji-scan files, CDP smoke `[PASS]`) | `[OWNER CHECKPOINT 2]` |
| 18 | 2026-12-26 | `task/direct-gateway-workforce-studio` | `1f05728` | Sub-Phase `2.5`: bumped SQLite schema to v4 (8 studio/library tables) + shared `runInTransaction` SAVEPOINT helper, implemented `workforce/{studioRules,studioMedia,imageFitElectron,studioStore,studioCoordinator}.ts`, replaced `TaskService` stubs in `main.ts`, wired `42` `studio:*` IPC methods & `'rjmm:studioChanged'`; `145/145` core (`7/7` new studio), `10/10` frontend, `124` emoji-scan files, CDP smoke `[PASS]` | Sub-Phase `2.6` |
| 17 | 2026-12-26 | `task/direct-gateway-workforce-studio` | `fba4518` | Sub-Phase `2.4`: bumped SQLite schema to v3 (7 workforce tables), implemented `workforce/{blobs,zip,employeeRules,museFiles,employeeStore,employeeService,taskService}.ts`, wired `25` `workforce:*` IPC methods & `'rjmm:workforceChanged'`; `138/138` core (`15/15` new workforce), `10/10` frontend, `118` emoji-scan files, CDP smoke `[PASS]` | Sub-Phase `2.5` |
| 16 | 2026-12-26 | `task/direct-gateway-workforce-studio` | `312b72f` | Sub-Phase `2.3`: ported pure-TS Noise XX + Protobuf Direct Gateway (`electron/src/gateway/*`, hidden sandboxed `BrowserWindow` via `GatewayChannelManager` with fail-closed route guard), `gatewayPage.iife.js` bundled by `esbuild` (`allowBuilds.esbuild: false`), zero-dep `bridge.ts` validators, `AccountLeaseCoordinator`, offline `FakeHttpChannel`/`FakeMuseFs`, `gateway:probe`/`gateway:getState` IPC; `123/123` core (`23/23` gateway), `10/10` frontend, `108` emoji-scan files, CDP smoke `[PASS]` | Sub-Phase `2.4` |
| 15 | 2026-12-26 | `task/direct-gateway-workforce-studio` | `6751125` | Sub-Phase `2.2`: resolved `P2D-08`..`P2D-14` (HUD `Route: Blocked` fallback, concise `VPN:` labels w/ exit IP tooltip, `Awake: X/8` w/ LRU/pinned-overflow/detached tooltip, degraded-only `#hudStoragePill`, live `#deckRouteCard` behind overlays, `onDeckChanged` reason filter, `did-redirect-navigation` + URL dedup, `activeLoadGen`/`navGen`/`routeOpen` guards, `account:update` fail-before-mutate router refresh, pure Electron Windows launchers `scripts/{dev.ps1,app.ps1,app.bat}`; `100/100` core, `10/10` frontend, CDP & launcher smoke `[PASS]`) | Sub-Phase `2.3` |
| 14 | 2026-12-26 | `task/direct-gateway-workforce-studio` | `1daef0f` | Sub-Phase `2.1`: resolved `P2D-01`..`P2D-07` (calibrated deep teal `.btn--primary` & `.btn--accent-soft`, read-only Drawer card + collapsible footer, split empty/unselected states, hidden default `[WG Global]` chips, quiet sidecars, sleep select vs wake, folder rail/`Ungrouped`/hover-reveal rows, split modal footers + `Enter` submit + `inert`, `+ Add Profile` menu, compact `#tbInboxBtn`, `is-tab-entering` fallback; `97/97` core, `9/9` frontend, CDP `[PASS]`) | Sub-Phase `2.2` |
| 13 | 2026-12-26 | `task/deck-viewport-and-ui-polish` | `237eaaa` | Sub-Phase `2.0d`: resolved `P2G-01`..`P2G-10` & `P2U-01`..`P2U-12` (merged to `dev` at `954f488`; `96/96` core, `8/8` frontend, CDP `[PASS]`) | Sub-Phase `2.1` |
| 12 | 2026-12-26 | `task/deck-viewport-and-ui-polish` | `1bd86e7` | Sub-Phase `2.0c`: resolved `P2R-01`..`P2R-12` (awaited active-safe orphan cleanup, `AbortSignal` sidecar start, `checkHealth` lock/gen guard, parallel/retry IP probes, `superseded` preemption, `AsyncVault` mutex, `fetchSeq` coalescing, live Deck modals, LIFO Escape, delta/pending-overlay Settings autosave + `clearTimer()` fix; `96/96` core, `7/7` frontend, CDP `[PASS]`) | Sub-Phase `2.0d` |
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
