# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 2 (`2.0a`–`2.0d` merged at `954f488`, `2.1` `1daef0f`, `2.2` `6751125` & `2.3` `[COMPLETE]`, next: `2.4`)
- **Active Branch**: `task/direct-gateway-workforce-studio`
- **Latest Commit**: `feat(gateway): port noise xx protobuf channel and hidden light page` (after `2.2` `6751125`, `2.1` `1daef0f`, `dev` merge `954f488`, `2.0d` `237eaaa`, `2.0c` `1bd86e7`, `2.0b` `02e5f26`, `2.0a` `59687ae`)
- **Working Tree**: Clean upon commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji across 108 files, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` + `esbuild` gateway page build, `123/123` core tests including `23/23` gateway, `10/10` frontend tests, headless Electron CDP smoke `[PASS]`, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `2.3` ports the `muse4ai` Noise XX + Protobuf Direct Gateway as pure English TypeScript on `task/direct-gateway-workforce-studio` (after `2.2` `6751125`). `electron/src/gateway/{proto,noise,vmState,museChoices,events,upload,profileFs,client,httpProtocol,bridge,gatewayPage,httpChannel}.ts` and `electron/src/workforce/{profileScope,lease}.ts` run the channel inside a hidden sandboxed `BrowserWindow` per account (`GatewayChannelManager`: lazy Electron loader, fail-closed `isRouteOpen` checks before/after `prepareSession` and after `loadURL`, epoch guard against close/drop races, `disable_non_proxied_udp`, `will-navigate` block, popup deny, `render-process-gone` cleanup). `gatewayPage.ts` is bundled by `esbuild` through `scripts/build_gateway_page.mjs` into `electron/dist/page/gatewayPage.iife.js` (browser/iife, chrome130, verified non-empty, contains `__msg`, no `require(`). `bridge.ts` holds zero-dependency `BridgeSchema<T>` validators (no `zod`) mirroring all runtime constraints. Constants: `KEEP_NAME='.rjmusmul-keep'`, `GW_NODE_ID='rj-musmul'`, `MUSE_DISCONNECTED` preserves `Muse is disconnected`. `AccountLeaseCoordinator` (`workforce/lease.ts`) enforces `employee`/`swap` exclusivity, a `job` cap (default `10`), and `deck` presence; `DeckManager` accepts it optionally and exposes `getAccountLeaseSummary`. Offline `FakeHttpChannel` and `FakeMuseFs` back `tests/core/gateway_{client,upload,profile_fs_and_lease}.test.mjs` (`23/23`).

Main-process wiring (`electron/src/main.ts`, `electron/src/preload.ts`): `accountLeases` and `gatewayManager` are wired into `hybridRouter.onStatusChange`, `account:delete`, `backup:import`, and `before-quit`. Read-only `gateway:probe` checks DB existence and the fail-closed route guard (`isRowRouteOpen`) before touching a channel, and `gateway:getState` returns the channel state plus an idle lease summary `{ accountId, exclusiveKind: null, exclusiveLabel: null, activeJobs: 0, deckActive: false, busy: false }` for unknown or idle accounts (never `null`). Tooling: `esbuild` `^0.28.2` is a devDependency of `electron/package.json`, and `pnpm-workspace.yaml` sets `allowBuilds.esbuild: false` (pnpm 11 otherwise blocks `pnpm --filter` commands; `esbuild` works through its optional platform binary with no postinstall). `electron/src/preload-muse.ts` is untouched (zero shell IPC preserved). Known cosmetic item: `electron/src/gateway/client.ts` has two em dashes inside error strings (lines 46 and 253), harmless but optional to replace with `-`. `U-04` (live `muse.ai` SPA `wc.getURL()` behavior) remains queued for manual verification at `[OWNER CHECKPOINT 2]`.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (Sub-Phase `2.4`)**: Implement `workforce/blobs.ts`, `employeeService.ts`, and `taskService.ts` (AI Employees, snapshots, Account Swap, `V-0001..` turns, autonomous cap) on top of `GatewayChannelManager` and `AccountLeaseCoordinator`; gate with `node --test tests/core/employee_service.test.mjs tests/core/employee_swap.test.mjs tests/core/task_service.test.mjs`.
2. **Step 2 (Sub-Phase `2.5`–`2.6`)**: After `2.4`, proceed to `2.5` Studio Queue and `2.6` Workforce/Studio UI pages; verify `U-04` (live `muse.ai` SPA `wc.getURL()`) manually at `[OWNER CHECKPOINT 2]`.
3. **Step 3 (Environment Quirk)**: Use `scripts/dev.ps1 -CdpPort <port>` (or delete `ELECTRON_RUN_AS_NODE` from child env and launch `electron/node_modules/electron/dist/electron.exe`) for CDP smoke checks in this shell.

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
| 16 | 2026-12-26 | `task/direct-gateway-workforce-studio` | *(pending)* | Sub-Phase `2.3`: ported pure-TS Noise XX + Protobuf Direct Gateway (`electron/src/gateway/*`, hidden sandboxed `BrowserWindow` via `GatewayChannelManager` with fail-closed route guard), `gatewayPage.iife.js` bundled by `esbuild` (`allowBuilds.esbuild: false`), zero-dep `bridge.ts` validators, `AccountLeaseCoordinator`, offline `FakeHttpChannel`/`FakeMuseFs`, `gateway:probe`/`gateway:getState` IPC; `123/123` core (`23/23` gateway), `10/10` frontend, `108` emoji-scan files, CDP smoke `[PASS]` | Sub-Phase `2.4` |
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
