# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 2 Entry Remediation (`Sub-Phase 2.0a`–`2.0d` `[COMPLETE]`, awaiting `[OWNER CHECKPOINT 2.0]` -> `2.1`)
- **Active Branch**: `task/deck-viewport-and-ui-polish`
- **Latest Commit**: `fix(ui): eliminate animation glitches and refine raycast visual craft` (after `2.0c` `1bd86e7`, `2.0b` `02e5f26`, `2.0a` `59687ae`)
- **Working Tree**: Clean upon commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji across 86 files, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` build, `96/96` core tests, `8/8` frontend tests, headless Electron CDP sweep `[PASS]`, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `2.0d` resolves animation/DOM glitches (`P2G-01`..`P2G-10`) and visual craft/contrast/layout findings (`P2U-01`..`P2U-12`) on `task/deck-viewport-and-ui-polish` while keeping all `2.0c` contracts (`ctx = { isClosed, onClose }`, LIFO `modalStack`, `renderContent` try/catch cleanup, monotonic `fetchSeq`, `settingsPendingPatch`, Select A -> B overlay continuity, and untouched `preload-muse.ts`) intact. Replaced the fake single-weight static fonts with genuine offline variable WOFF2 fonts (`inter-var.woff2` with `fvar`+`ss03`, `jetbrains-mono-var.woff2`, `plus-jakarta-sans-var.woff2`). Added duration-free easing tokens (`--ease-out`, `--ease-med`, `--ease-in-out`), white primary CTA tokens (`#ffffff`/`#07080a`, `20.04:1`) alongside `#067a6e` (`5.23:1`) `--btn--accent` and quiet `--btn--danger-quiet`, removed `backdrop-filter` from the opacity-animated modal scrim, re-tiered z-index (`80`/`200`/`220`/`300`), added docked right drawer variant (`rc-modal--drawer`), fixed `animation-delay: 0ms` reduced-motion guards, eliminated nested double fade-ins and double focus rings, and switched `stepperInstances` to `WeakMap`.

On JS components and pages, added `route_status.js` (`phaseTone`, `phaseBadgeClass`, `phaseDotClass`, `isActiveGlobalProfile`, `formatGlobalSettingsStatus`), hydrated `index.html` SVGs from `icons.js`, updated `dialog_modal.js` (`animationend` exit keeping `CustomSelect` alive until `finalizeClose`, `closingModals` immediate teardown), `custom_select.js` (pre-open dropup/align measurement, tracked timers, `maxHeight` clearing, direct option click update, `ArrowDown`/`ArrowUp` + ARIA label linking), `modal_focus.js` (smart initial focus inside `.rc-modal-body`), and `toast.js` (structured icon/title/message/close, dedup, cap 4, `animationend` exit). Upgraded `deck.js` (docked Network Drawer with inline `Disconnect`, connected/connecting row states, inline error alert, chevron accordion animating on toggle only, atomic `Delete Account` modal handoff, in-place Accounts/Projects tab switching, keyed folder/account/project reconciliation with single rotating chevron, `#deckRouteTitle` ellipsis, viewport fingerprinting, keyboard row activation) and `settings.js` (active-row `Disconnect`/`Cancel`, removed orphaned bottom disconnect block, `installingXray` & sidecar/profile fingerprinting, `820px` `#0d0d0d` panels, inline `Export Backup`/`Import Backup`, scoped auto-save badge with 2.5 s revert timer cleared on cleanup). Updated `DESIGN.md` to clarify white primary vs teal accent usage.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (`[OWNER CHECKPOINT 2.0]`)**: Pause for live visual & runtime sign-off across `2.0a`–`2.0d` (variable fonts, zero double modal flashes, docked Network Drawer, contrast/badges, WireGuard `.conf` picker + `muse.ai` login, clean `git status`) before merging `task/deck-viewport-and-ui-polish` into `dev` (`--no-ff`).
2. **Step 2 (Sub-Phase `2.1`)**: Branch `task/direct-gateway-workforce-studio` from `dev` and run Spike `S-02` / port `muse4ai` Noise XX + Protobuf Direct Gateway.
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
| 13 | 2026-12-26 | `task/deck-viewport-and-ui-polish` | *(pending)* | Sub-Phase `2.0d`: resolved `P2G-01`..`P2G-10` & `P2U-01`..`P2U-12` (true variable offline fonts w/ `fvar`+`ss03`, easing split, docked drawer, `animationend` exit, keyed Deck reconciliation, `phaseTone`, active-row Disconnect, white primary CTA `20.04:1`, structured toast cap/dedup, scoped autosave revert, `ICONS` hydration; `96/96` core, `8/8` frontend, CDP `[PASS]`) | `[OWNER CHECKPOINT 2.0]` |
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
