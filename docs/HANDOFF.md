# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 1 Complete (`Sub-Phase 1.5` `[COMPLETE]`, awaiting `[OWNER CHECKPOINT 1]`)
- **Active Branch**: `task/hybrid-network-interactive-deck`
- **Latest Commit**: Dev-mode path fix (`fix(electron): resolve root frontend and dev resources paths`) after `c26c1ca`
- **Working Tree**: Clean upon commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` build, `88/88` core tests, `4/4` frontend tests, live headless Electron dev smoke `[PASS]`, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `1.5` completes Phase 1 on `task/hybrid-network-interactive-deck`. `AsyncVault` (`electron/src/storage/vault.ts`) migrates Electron main-process secret storage to Electron 45 `safeStorage.*Async` (`isAsyncEncryptionAvailable`, `encryptStringAsync`, `decryptStringAsync` with transparent `shouldReEncrypt` rotation). `electron/src/network/ipProbe.ts` implements zero-dependency direct and SOCKS5 `ATYP=0x03` public IP probing. `electron/src/storage/backup.ts` implements `scrypt` + `AES-256-GCM` encrypted backup export/import that excludes browser cookies, forces imported `auto_approve_rules` to `enabled: false, smart: false`, strips `download_dir`, and retains only `block` media permissions.

`HybridNetworkRouter` (`isAccountRouteOpen`, `setAccountMode`, `listAccountStatuses`, and auto-pinning in `registerAccountSession`) and `SidecarManager` are now wired into `electron/src/main.ts`, replacing the temporary `row.route_mode === 'direct'` check in `onApproveSignal` with live `hybridRouter.isAccountRouteOpen(accountId, mode)` verification. `DeckManager` defers `loadURL()` until `onPrepareSession` finishes pinning the account partition fail-closed. The Raycast Dark Precision frontend (`frontend/pages/deck.js`, upgraded `frontend/pages/settings.js`, `components/{icons,dialog_modal,toast}.js`, `styles/{components,pages}.css`, `services/ipc_bridge.js`, `router.js`, `state.js`, `app.js`) ships the full multi-account Deck, Network Route Drawer, Folders/Projects/Side-Chat tracker, Decision Inbox (`U-02 [UNVERIFIED]` notice), Privacy Isolation defaults, global hotkey (`globalShortcut`) and in-app shortcuts (`Ctrl+1..9`, `Ctrl+,`), and encrypted backup UI while preserving the 3-pill HUD footer and progressive left rail (`Deck`, `Settings`).

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (`[OWNER CHECKPOINT 1]`)**: Wait for owner live Windows verification of Phase 1 MVP (multi-account login, WireGuard/per-account proxy fail-closed, sleep/wake, downloads, modal z-order) and approval to merge `task/hybrid-network-interactive-deck` into `dev` via `--no-ff`.
2. **Step 2 (Pre-Phase 2 Spike `S-02`)**: Confirm concurrent interactive tab + hidden `robots.txt` Noise XX coexistence (`U-01`) and check structured quota/approval endpoints (`U-03`, `U-06`).
3. **Step 3 (Begin Phase 2)**: Branch `task/direct-gateway-workforce-studio` from `dev` and start Sub-Phase `2.1` (`gateway/` Noise XX + Protobuf channel and `workforce/lease.ts`).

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
| 09 | 2026-12-26 | `task/hybrid-network-interactive-deck` | *(pending)* | Fixed dev-mode `frontend/` (`404 Not Found`) and `electron/resources/tools/` (`wireproxy.exe`) lookup via `electron/src/paths.ts`, added 5 unit tests (`88/88` core, `4/4` frontend), verified live headless Electron dev boot (`0` errors) | `[OWNER CHECKPOINT 1]` |
| 08 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `c26c1ca` | Added `AsyncVault`, `ipProbe.ts`, `backup.ts`, wired `HybridNetworkRouter`/hotkeys/IPC into `main.ts`/`preload.ts`, built `deck.js` & upgraded `settings.js` + 7 core & 2 frontend tests (`83/83` core, `4/4` frontend) | `[OWNER CHECKPOINT 1]` |
| 07 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `3347f80` | Added SQLite schema v2, `organize.ts`, `radar.ts`, `autoapprove.ts`, wired `DeckManager`/`main.ts` + 22 new unit tests (`76/76` core, `2/2` frontend) | Sub-Phase `1.5` |
| 06 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `39c94b9` | Implemented `isolation.ts`, sandboxed `preload-muse.ts`, `bounds.ts`, `downloadFinalizer.ts`, `deckManager.ts`, wired `main.ts` + 16 new unit tests (`54/54` core, `2/2` frontend) | Sub-Phase `1.4` |
| 05 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `2717385` | Implemented `wgconf.ts`, `altroute.ts`, `sidecarManager.ts`, `hybridRouter.ts`, `scripts/fetch-{wireproxy,xray}.mjs` + 17 new unit tests (`38/38` core, `2/2` frontend) | Sub-Phase `1.3` |
| 04 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `82f8e43` | Fixed `scripts/check.ps1` to emit `electron/dist`; implemented `directConnection.ts`, `forwarder.ts`, `routeGate.ts` + 17 new unit tests (`21/21` core, `2/2` frontend) | Sub-Phase `1.2` |
| 03 | 2026-12-26 | `task/repo-bootstrap-governance` | `4f70a9f` | Electron `45.6.1` shell, `node:sqlite` WAL, `safeStorage` vault, progressive UI, Spikes `S-01`/`S-04` `[GO]`, mirrored `RJ_Auto_Metadata` docs & `.gitattributes`, merged `--no-ff` to `dev` (`2239304`) | Phase 1 (`Sub-Phase 1.1`) |
| 02 | 2026-12-26 | `task/repo-bootstrap-governance` | `f42149b` | Installed Raycast `DESIGN.md` via `getdesign` and initial governance docs | Sub-Phase `0.3` |
| 01 | 2026-12-26 | `task/repo-bootstrap-governance` | `a3d3156` | Repo init, `.gitignore`, MIT & third-party licenses, hygiene scripts | Sub-Phase `0.2` |
