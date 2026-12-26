# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 1 In Progress (`Sub-Phase 1.4` `[COMPLETE]`)
- **Active Branch**: `task/hybrid-network-interactive-deck`
- **Latest Commit**: Sub-Phase `1.4` (`feat(deck): add folders, projects, radar, and trusted auto-approve`)
- **Working Tree**: Clean upon Sub-Phase `1.4` commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` build, `76/76` core tests, `2/2` frontend tests, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `1.4` (SQLite schema migration `v2`, `deck/organize.ts`, `deck/radar.ts`, `deck/autoapprove.ts`, and `DeckManager`/`main.ts` signal wiring) is complete and verified on `task/hybrid-network-interactive-deck`. All modules are English-only with zero native emoji, and `electron/src/preload-muse.ts` remained untouched and strictly self-contained.

`OrganizeStore` persists folders, projects, saved side chats, and decision notes (`folders` deletion ungroups accounts via `ON DELETE SET NULL`), while `NewSideChatTracker` enforces bounded `/thread/new` -> `/thread/<id>` tracking with settle windows, sign-in detour resets, and fail-closed `!routeAllowed` blocking. `RadarTracker` tracks heuristic agent statuses with a 30-minute (`1800s`) quiet/stuck floor and `UsageHalf` tri-state merge/clear semantics (`U-03 [UNVERIFIED]`). `AutoApproveStore` and `DecisionInbox` keep auto-approve strictly opt-in off-by-default (`warned: true` required before `enabled: true`), block all `CHECKOUT_KEYWORDS` and `DESTRUCTIVE_KEYWORDS` even when trusted or in smart mode (`U-02 [UNVERIFIED]`), and verify in-flight click tokens before logging. `main.ts` currently sets `gatesOpen` fail-closed (`!row.sleeping && row.route_mode === 'direct'`) until `HybridNetworkRouter` is wired in Sub-Phase `1.5`.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (Stay on Active Branch)**: Continue on `task/hybrid-network-interactive-deck` for **Sub-Phase `1.5`**.
2. **Step 2 (Sub-Phase 1.5)**: Build `frontend/pages/deck.js`, upgrade `frontend/pages/settings.js`, wire `HybridNetworkRouter` into `main.ts` (replacing the temporary `route_mode === 'direct'` gate on `onApproveSignal` with live route-gate verification), migrate sync `safeStorage.*` calls to `*Async`, and add global hotkeys (`Ctrl+1..9`, `Ctrl+Alt+V`) plus encrypted backup export/import.
3. **Step 3 (Verify & Commit `1.5`)**: Add frontend tests, update inline docs, pass `.\scripts\check.ps1`, commit atomically, and pause at `[OWNER CHECKPOINT 1]`.

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (Nested `.git` in `bahan/`)**: `/bahan/` holds full donor clones (`muse-deck`, `muse-switcher`, `muse4ai`). Never stage or commit `/bahan/` or `/scratch/`, and always verify `git diff --cached --name-only` before committing.
- **Trap 2 (Electron 45 Sync `safeStorage` Deprecation)**: Electron `45.6.1` deprecates `safeStorage.isEncryptionAvailable` / `encryptString` / `decryptString` in favor of `*Async` (`isAsyncEncryptionAvailable`, `encryptStringAsync`, `decryptStringAsync`). Migrate `main.ts` in Sub-Phase `1.5`.
- **Trap 3 (`WebContentsView` Z-Order Occlusion)**: Native `WebContentsView` layers sit above HTML DOM. Every modal, dropdown, and non-Deck route must invoke `setOverlayOpen(true)` so `DeckBoundsController` detaches active child views cleanly.
- **Trap 4 (`runAsNode: false` Fuse)**: Do not rely on `ELECTRON_RUN_AS_NODE=1` for sidecars or `cli/rjmusmul.mjs`.
- **Trap 5 (Go Sidecar Pipes & ICMP Stale Pongs)**: Continuously drain `wireproxy`/`xray` stdout/stderr, pass `GOMEMLIMIT=32MiB` / `GOGC=50`, and never drop a VPN route on stale ICMP pong alone without a TCP exit-IP cross-check.
- **Trap 6 (Node Experimental SQLite Warning)**: `node:sqlite` prints an experimental warning in Node `22`/`24`; this is expected and non-fatal.
- **Trap 7 (`preload-muse.ts` Sandbox Isolation)**: Keep `electron/src/preload-muse.ts` 100% self-contained (import only `webFrame` from `electron`, zero relative imports, zero `ipcRenderer`/`contextBridge` references even in comments — verified by `tests/core/isolation.test.mjs`).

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
| 07 | 2026-12-26 | `task/hybrid-network-interactive-deck` | *(pending)* | Added SQLite schema v2, `organize.ts`, `radar.ts`, `autoapprove.ts`, wired `DeckManager`/`main.ts` + 22 new unit tests (`76/76` core, `2/2` frontend) | Sub-Phase `1.5` |
| 06 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `39c94b9` | Implemented `isolation.ts`, sandboxed `preload-muse.ts`, `bounds.ts`, `downloadFinalizer.ts`, `deckManager.ts`, wired `main.ts` + 16 new unit tests (`54/54` core, `2/2` frontend) | Sub-Phase `1.4` |
| 05 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `2717385` | Implemented `wgconf.ts`, `altroute.ts`, `sidecarManager.ts`, `hybridRouter.ts`, `scripts/fetch-{wireproxy,xray}.mjs` + 17 new unit tests (`38/38` core, `2/2` frontend) | Sub-Phase `1.3` |
| 04 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `82f8e43` | Fixed `scripts/check.ps1` to emit `electron/dist`; implemented `directConnection.ts`, `forwarder.ts`, `routeGate.ts` + 17 new unit tests (`21/21` core, `2/2` frontend) | Sub-Phase `1.2` |
| 03 | 2026-12-26 | `task/repo-bootstrap-governance` | `4f70a9f` | Electron `45.6.1` shell, `node:sqlite` WAL, `safeStorage` vault, progressive UI, Spikes `S-01`/`S-04` `[GO]`, mirrored `RJ_Auto_Metadata` docs & `.gitattributes`, merged `--no-ff` to `dev` (`2239304`) | Phase 1 (`Sub-Phase 1.1`) |
| 02 | 2026-12-26 | `task/repo-bootstrap-governance` | `f42149b` | Installed Raycast `DESIGN.md` via `getdesign` and initial governance docs | Sub-Phase `0.3` |
| 01 | 2026-12-26 | `task/repo-bootstrap-governance` | `a3d3156` | Repo init, `.gitignore`, MIT & third-party licenses, hygiene scripts | Sub-Phase `0.2` |
