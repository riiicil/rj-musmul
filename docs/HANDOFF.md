# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 1 In Progress (`Sub-Phase 1.2` `[COMPLETE]`)
- **Active Branch**: `task/hybrid-network-interactive-deck`
- **Latest Commit**: Sub-Phase `1.2` (`feat(network): add wg, xray, ssh parsers and verified sidecar manager`)
- **Working Tree**: Clean upon Sub-Phase `1.2` commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` build, `38/38` core tests, `2/2` frontend tests, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `1.2` (`wgconf.ts`, `altroute.ts`, `sidecarManager.ts`, `hybridRouter.ts`, `scripts/fetch-wireproxy.mjs`, `scripts/fetch-xray.mjs`) is complete and verified on `task/hybrid-network-interactive-deck`. All parsers are English-only with zero native emoji and never emit secrets in error messages or summaries.

`SidecarManager` enforces pinned/sidecar SHA-256 verification before spawn, atomic `0600` unique runtime configs with stale cleanup, `GOMEMLIMIT=32MiB` / `GOGC=50` for Go sidecars, continuous stdout/stderr pipe draining, PID + executable-path orphan reaping, and `taskkill /pid <pid> /T /F` teardown on Windows. `HybridNetworkRouter` coordinates global VPN, per-account proxy/tunnel, and explicit opt-in direct routing with fail-closed `DEAD_END_RULES` (`127.0.0.1:9`) and IP-change proof.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (Stay on Active Branch)**: Continue on `task/hybrid-network-interactive-deck` for **Sub-Phase `1.3`**.
2. **Step 2 (Sub-Phase `1.3`)**: Implement `electron/src/network/isolation.ts`, `electron/src/preload-muse.ts` (zero shell IPC, timezone/lang/geo/WebRTC isolation), `electron/src/deck/bounds.ts`, `electron/src/deck/deckManager.ts` (sleep/wake, auth popups, zoom), and `electron/src/deck/downloadFinalizer.ts`.
3. **Step 3 (Verify & Commit `1.3`)**: Add `tests/core/bounds.test.mjs`, `tests/core/download.test.mjs`, and `tests/core/isolation.test.mjs`, update inline docs, pass `.\scripts\check.ps1`, and commit atomically.

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (Nested `.git` in `bahan/`)**: `/bahan/` holds full donor clones (`muse-deck`, `muse-switcher`, `muse4ai`). Never stage or commit `/bahan/` or `/scratch/`, and always verify `git diff --cached --name-only` before committing.
- **Trap 2 (Electron 45 Sync `safeStorage` Deprecation)**: Electron `45.6.1` deprecates `safeStorage.isEncryptionAvailable` / `encryptString` / `decryptString` in favor of `*Async` (`isAsyncEncryptionAvailable`, `encryptStringAsync`, `decryptStringAsync`). Migrate `main.ts` during Phase 1 or Phase 5.
- **Trap 3 (`WebContentsView` Z-Order Occlusion)**: Native `WebContentsView` layers sit above HTML DOM. Every modal, dropdown, and non-Deck route must invoke `setOverlayOpen(true)` so `DeckBoundsController` detaches active child views cleanly.
- **Trap 4 (`runAsNode: false` Fuse)**: Do not rely on `ELECTRON_RUN_AS_NODE=1` for sidecars or `cli/rjmusmul.mjs`.
- **Trap 5 (Go Sidecar Pipes & ICMP Stale Pongs)**: Continuously drain `wireproxy`/`xray` stdout/stderr, pass `GOMEMLIMIT=32MiB` / `GOGC=50`, and never drop a VPN route on stale ICMP pong alone without a TCP exit-IP cross-check.
- **Trap 6 (Node Experimental SQLite Warning)**: `node:sqlite` prints an experimental warning in Node `22`/`24`; this is expected and non-fatal.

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
| 05 | 2026-12-26 | `task/hybrid-network-interactive-deck` | *(pending)* | Implemented `wgconf.ts`, `altroute.ts`, `sidecarManager.ts`, `hybridRouter.ts`, `scripts/fetch-{wireproxy,xray}.mjs` + 17 new unit tests (`38/38` core, `2/2` frontend) | Sub-Phase `1.3` |
| 04 | 2026-12-26 | `task/hybrid-network-interactive-deck` | `82f8e43` | Fixed `scripts/check.ps1` to emit `electron/dist`; implemented `directConnection.ts`, `forwarder.ts`, `routeGate.ts` + 17 new unit tests (`21/21` core, `2/2` frontend) | Sub-Phase `1.2` |
| 03 | 2026-12-26 | `task/repo-bootstrap-governance` | `4f70a9f` | Electron `45.6.1` shell, `node:sqlite` WAL, `safeStorage` vault, progressive UI, Spikes `S-01`/`S-04` `[GO]`, mirrored `RJ_Auto_Metadata` docs & `.gitattributes`, merged `--no-ff` to `dev` (`2239304`) | Phase 1 (`Sub-Phase 1.1`) |
| 02 | 2026-12-26 | `task/repo-bootstrap-governance` | `f42149b` | Installed Raycast `DESIGN.md` via `getdesign` and initial governance docs | Sub-Phase `0.3` |
| 01 | 2026-12-26 | `task/repo-bootstrap-governance` | `a3d3156` | Repo init, `.gitignore`, MIT & third-party licenses, hygiene scripts | Sub-Phase `0.2` |
