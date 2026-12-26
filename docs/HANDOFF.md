# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 1 In Progress (`Sub-Phase 1.1` `[COMPLETE]`)
- **Active Branch**: `task/hybrid-network-interactive-deck`
- **Latest Commit**: Sub-Phase `1.1` (`feat(network): implement fail-closed socks5 forwarder and route gate`)
- **Working Tree**: Clean upon Sub-Phase `1.1` commit
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji, `VERSION_OK 0.1.0-dev.0`, Electron `tsc -p tsconfig.json` build, `21/21` core tests, `2/2` frontend tests, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Sub-Phase `1.1` (`directConnection.ts`, `forwarder.ts`, `routeGate.ts`) is complete and verified on `task/hybrid-network-interactive-deck`. As a prior-phase audit fix, `scripts/check.ps1` was also updated to run `pnpm --filter @rj-musmul/electron run build` (`tsc -p tsconfig.json`) instead of `tsc --noEmit` so `tests/core/*.test.mjs` never executes against stale or missing `electron/dist/` artifacts.

The local SOCKS5 forwarder starts strictly in `blocked` mode, supports `direct`, authenticated `socks5`/`http` upstreams, and `?front=host:port` chaining, preserves domain names unresolved, rejects crafted domains and `UDP ASSOCIATE`, enforces epoch-locked handshakes, and aborts all tracked live sockets on mode switch. `routeGate.ts` provides `RouteMachine`, `RouteGate` (sync and FIFO async serialized locking), `RouteGatePool` for hybrid global/per-account scoping, `HealthTracker`, `ReverifyTracker`, and canonical IPv4/IPv6/IPv4-mapped `sameIp`.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (Stay on Active Branch)**: Continue on `task/hybrid-network-interactive-deck` for **Sub-Phase `1.2`**.
2. **Step 2 (Sub-Phase `1.2`)**: Implement `electron/src/network/wgconf.ts`, `electron/src/network/altroute.ts`, `electron/src/network/sidecarManager.ts` (SHA-256 verification, `0600` configs, `GOMEMLIMIT=32MiB`, pipe draining, `taskkill /T /F`), `scripts/fetch-wireproxy.mjs`, `scripts/fetch-xray.mjs`, and `electron/src/network/hybridRouter.ts`.
3. **Step 3 (Verify & Commit `1.2`)**: Add `tests/core/wgconf.test.mjs`, `tests/core/altroute.test.mjs`, and `tests/core/sidecar.test.mjs`, update inline docs, pass `.\scripts\check.ps1`, and commit atomically.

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
| 04 | 2026-12-26 | `task/hybrid-network-interactive-deck` | *(pending)* | Fixed `scripts/check.ps1` to emit `electron/dist`; implemented `directConnection.ts`, `forwarder.ts`, `routeGate.ts` + 17 new unit tests (`21/21` core, `2/2` frontend) | Sub-Phase `1.2` |
| 03 | 2026-12-26 | `task/repo-bootstrap-governance` | `4f70a9f` | Electron `45.6.1` shell, `node:sqlite` WAL, `safeStorage` vault, progressive UI, Spikes `S-01`/`S-04` `[GO]`, mirrored `RJ_Auto_Metadata` docs & `.gitattributes`, merged `--no-ff` to `dev` (`2239304`) | Phase 1 (`Sub-Phase 1.1`) |
| 02 | 2026-12-26 | `task/repo-bootstrap-governance` | `f42149b` | Installed Raycast `DESIGN.md` via `getdesign` and initial governance docs | Sub-Phase `0.3` |
| 01 | 2026-12-26 | `task/repo-bootstrap-governance` | `a3d3156` | Repo init, `.gitignore`, MIT & third-party licenses, hygiene scripts | Sub-Phase `0.2` |
