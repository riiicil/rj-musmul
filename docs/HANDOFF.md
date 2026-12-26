# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 2 (`2.0a`–`2.0d` merged at `954f488`, `2.1` `[COMPLETE]`, next: `2.2`)
- **Active Branch**: `task/direct-gateway-workforce-studio`
- **Latest Commit**: `fix(ui): calibrate cta tone, sleep select, folders, and modal footers` (after `dev` merge `954f488`, `2.0d` `237eaaa`, `2.0c` `1bd86e7`, `2.0b` `02e5f26`, `2.0a` `59687ae`)
- **Working Tree**: Clean upon commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji across 86 files, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` build, `97/97` core tests, `9/9` frontend tests, headless Electron CDP sweep `[PASS]`, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `2.1` resolves post-`2.0d` UI/UX items `P2D-01`..`P2D-07` on `task/direct-gateway-workforce-studio` (branched from `dev` merge `954f488`). Recalibrated `.btn--primary` to WCAG AA deep teal (`#067a6e`/`#ffffff`, `5.23:1`, border `#0d8f82`) for singular modal/form/empty-state actions and added `.btn--accent-soft` (`rgba(7,145,131,0.16)`/`#2dd4bf`, `8.68:1`) for persistent chrome (`+ Account`, `+ Project`, `+ Add Profile`, `Export Backup`, and unactivated Drawer connect buttons), updating `DESIGN.md` to match. Separated `select` (`wake: false`) from explicit `wake` (`wake: true`) across `DeckManager.activateAccount`, `main.ts` `account:activate`, `preload.ts`, `ipc_bridge.js`, `app.js` (`Ctrl+1..9`), and `deck.js` so clicking a sleeping account row selects it without waking/evicting views and exposes `#vpWakeBtn`.

Upgraded `dialog_modal.js` with `renderFooterLeft`, `hideFooter`, `.rc-modal-footer--split`, `Enter` submit (unmodified, non-textarea `<input>`, skipped when `CustomSelect.hasOpen()`), and `panel.inert = true` during `.is-closing` exit. In `deck.js`, made Network Drawer top card read-only telemetry (fallback `#drawerDisconnectBtn` only if active profile missing), moved Quick Import submit into the collapsible sticky Drawer footer, moved Account Options `Delete Account` left and folded `Apply Route Now` into `Save & Apply`, moved Decision Inbox `Save Auto-Approve Rules` into the footer and `Clear Logs` into the section header, split `!activeAccount` into empty vs unselected states, hid default `[WG Global]` badges, added folder tree rail (`11px` margin, `9px` padding, left hairline) + `Ungrouped` divider + left teal active bar + hover/focus-within `24x24` row/folder/project actions, compacted `#tbInboxBtn`, and stripped trailing ellipses from placeholders. In `settings.js`, replaced the 4 header add buttons with a keyboard-accessible `+ Add Profile` menu (preserving IDs `#setImportWgBtn`, `#setImportXrBtn`, `#setAddProxyBtn`, `#setAddSshBtn`), flattened available sidecar badges to muted `.rc-sidecar-meta` text, stripped placeholder trailing ellipses, and added reduced-motion + `200ms` fallback cleanup for `is-tab-entering`.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (Sub-Phase `2.2`)**: Implement `P2D-08`..`P2D-14` on `task/direct-gateway-workforce-studio` (`Awake: X/8` footer pill, hide healthy `Store` pill, concise `VPN:` route labels, `index.html` `Route: Blocked` fallback, always-patch `#deckRouteCard` behind overlays, filter `onDeckChanged(reason)`, `did-redirect-navigation` + URL dedup, `did-fail-load` `navGen` guard, pinned overflow handling, `account:update` router refresh on `routeProfileId` change, and Windows launcher scripts `scripts/{dev.ps1,app.bat,app.ps1}`).
2. **Step 2 (Sub-Phase `2.3`+)**: After `2.2`, proceed to `2.3` Direct Gateway (`muse4ai` Noise XX + Protobuf channel + `AccountLease`), `2.4` AI Workforce, `2.5` Studio Queue, and `2.6` Workforce/Studio UI pages.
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
| 14 | 2026-12-26 | `task/direct-gateway-workforce-studio` | *(pending)* | Sub-Phase `2.1`: resolved `P2D-01`..`P2D-07` (calibrated deep teal `.btn--primary` & `.btn--accent-soft`, read-only Drawer card + collapsible footer, split empty/unselected states, hidden default `[WG Global]` chips, quiet sidecars, sleep select vs wake, folder rail/`Ungrouped`/hover-reveal rows, split modal footers + `Enter` submit + `inert`, `+ Add Profile` menu, compact `#tbInboxBtn`, `is-tab-entering` fallback; `97/97` core, `9/9` frontend, CDP `[PASS]`) | Sub-Phase `2.2` |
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
