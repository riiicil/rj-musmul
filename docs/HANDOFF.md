# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 2 Entry Remediation (`Sub-Phase 2.0a` `[COMPLETE]`, Next: `2.0b`)
- **Active Branch**: `task/deck-viewport-and-ui-polish`
- **Latest Commit**: `fix(deck): guard blocked viewport, add pickers, and fix state ux` (after `dev` merge `a3ccb72`)
- **Working Tree**: Clean upon commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` build, `91/91` core tests, `5/5` frontend tests, live headless Electron CDP smoke `[PASS]`, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `2.0a` resolves findings `P1-01`, `P1-03`, `P1-04` (file pickers + actionable Xray install), `P1-08`, `P1-09`, `P1-11`, and `P1-13` on `task/deck-viewport-and-ui-polish` (branched from `dev` after Phase 1 merge `a3ccb72`). `DeckManager` now skips creating/attaching native `WebContentsView` instances when `!routeOpen`, sets `#07080a` background on views, detaches and records errors on main-frame `did-fail-load` (ignoring subframes and `-3`), clears `activeAccountId` when sleeping a blocked account without a view, and exposes `syncAccountRouteOpen`/`markScopeViewsNeedReload` wired into `main.ts` (`hybridRouter.onStatusChange`, `account:activate`, `account:navigate`, `network:*`).

`electron/src/network/filePicker.ts` reads `.conf` and SSH key files strictly in Main Process without leaking absolute paths, and `installXrayBinary` in `electron/src/network/sidecarManager.ts` downloads pinned Xray releases with pre-extraction SHA-256 verification and sidecar `.sha256` digests. On the frontend, `deck.js` renders `Blocked` (`badge--err`) instead of `Ready` when `!routeOpen`, toggles `.is-active`/`aria-pressed`/icon swap on Pin and Sleep with `.is-sleeping` row dimming, adds a dark `loadError` retry card, adds `.conf` file picking, and patches `#deckListRegion` in place so `#deckSearchInput` keeps focus. `settings.js` adds `.conf`/SSH key pickers, actionable `Install Xray`, `settingsDirty` tracking, and in-place `patchSettingsLiveStatus` so background IPC pushes never wipe unsaved form inputs. `.gitignore` now ignores `electron/resources/tools/*` so downloaded `.sha256` digests stay untracked.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (Sub-Phase `2.0b`)**: Implement `feat(ui): port rj custom components, tabbed settings, and motion` on `task/deck-viewport-and-ui-polish` (covering `P1-02`, `P1-04` custom controls + dark scrollbars, `P1-05`, `P1-06`, `P1-07`, `P1-10`, `P1-12`).
2. **Step 2 (`[OWNER CHECKPOINT 2.0]`)**: Pause for live visual sign-off on dark fail-closed viewport, `muse.ai` login, custom controls, tabbed Settings, and micro-interactions before merging `task/deck-viewport-and-ui-polish` into `dev`.
3. **Step 3 (Pre-Phase 2 Spike `S-02` & Sub-Phase `2.1`)**: Branch `task/direct-gateway-workforce-studio` from `dev` and port the `muse4ai` Noise XX + Protobuf Direct Gateway (`gateway/` + `workforce/lease.ts`).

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
| 10 | 2026-12-26 | `task/deck-viewport-and-ui-polish` | *(pending)* | Sub-Phase `2.0a`: guarded blocked viewport (`#07080a`, `did-fail-load`), added OS `.conf`/SSH key pickers + `installXrayBinary`, fixed Pin/Sleep active states & `Blocked` badge, preserved `#deckSearchInput` focus & dirty Settings edits, ignored `electron/resources/tools/*` (`91/91` core, `5/5` frontend, CDP smoke `[PASS]`) | Sub-Phase `2.0b` |
| 09 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `bed53c7` | Fixed dev-mode `frontend/` (`404 Not Found`) and `electron/resources/tools/` (`wireproxy.exe`) lookup via `electron/src/paths.ts`, merged Phase 1 to `dev` at `a3ccb72` | Sub-Phase `2.0a` |
| 08 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `c26c1ca` | Added `AsyncVault`, `ipProbe.ts`, `backup.ts`, wired `HybridNetworkRouter`/hotkeys/IPC into `main.ts`/`preload.ts`, built `deck.js` & upgraded `settings.js` + 7 core & 2 frontend tests (`83/83` core, `4/4` frontend) | `[OWNER CHECKPOINT 1]` |
| 07 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `3347f80` | Added SQLite schema v2, `organize.ts`, `radar.ts`, `autoapprove.ts`, wired `DeckManager`/`main.ts` + 22 new unit tests (`76/76` core, `2/2` frontend) | Sub-Phase `1.5` |
| 06 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `39c94b9` | Implemented `isolation.ts`, sandboxed `preload-muse.ts`, `bounds.ts`, `downloadFinalizer.ts`, `deckManager.ts`, wired `main.ts` + 16 new unit tests (`54/54` core, `2/2` frontend) | Sub-Phase `1.4` |
| 05 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `2717385` | Implemented `wgconf.ts`, `altroute.ts`, `sidecarManager.ts`, `hybridRouter.ts`, `scripts/fetch-{wireproxy,xray}.mjs` + 17 new unit tests (`38/38` core, `2/2` frontend) | Sub-Phase `1.3` |
| 04 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `82f8e43` | Fixed `scripts/check.ps1` to emit `electron/dist`; implemented `directConnection.ts`, `forwarder.ts`, `routeGate.ts` + 17 new unit tests (`21/21` core, `2/2` frontend) | Sub-Phase `1.2` |
| 03 | 2026-12-26 | `task/repo-bootstrap-governance` | `4f70a9f` | Electron `45.6.1` shell, `node:sqlite` WAL, `safeStorage` vault, progressive UI, Spikes `S-01`/`S-04` `[GO]`, mirrored `RJ_Auto_Metadata` docs & `.gitattributes`, merged `--no-ff` to `dev` (`2239304`) | Phase 1 (`Sub-Phase 1.1`) |
| 02 | 2026-12-26 | `task/repo-bootstrap-governance` | `f42149b` | Installed Raycast `DESIGN.md` via `getdesign` and initial governance docs | Sub-Phase `0.3` |
| 01 | 2026-12-26 | `task/repo-bootstrap-governance` | `a3d3156` | Repo init, `.gitignore`, MIT & third-party licenses, hygiene scripts | Sub-Phase `0.2` |
