# Agent Handoff Guide — RJ Musmul

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 0 Complete (`Sub-Phase 0.1`-`0.3` `[COMPLETE]`, merging into `dev`)
- **Active Branch**: `task/repo-bootstrap-governance` (owner-approved `--no-ff` merge & push to `origin/dev`)
- **Latest Commit**: Sub-Phase `0.3` amended with full `RJ_Auto_Metadata`-mirrored governance docs & `.gitattributes`
- **Working Tree**: Clean upon Phase 0 amend & merge
- **Build / Test State**: `.\scripts\check.ps1` (`[CHECK_OK]`: `0` native emoji, `VERSION_OK 0.1.0-dev.0`, Electron `tsc --noEmit`, `4/4` core tests, `2/2` frontend tests, Spikes `S-01` & `S-04` `[GO]`)

---

## 2. Active In-Flight Context

Phase 0 (`0.1`, `0.2`, `0.3`) is complete and verified. All governance documents (`DOCS_STYLE.md`, `GIT_POLICY.md`, `INDEX.md`, `DECISIONS.md`, `ROADMAP.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `ARCHITECTURE.md`, `CHANGELOG.md`) and `.gitattributes` now mirror `RJ_Auto_Metadata`'s full RJ Suite standard. With owner approval, Phase 0 is being merged (`--no-ff`) into `dev` and pushed to `origin/dev` (`https://github.com/riiicil/rj-musmul.git`).

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (Start Phase 1 Branch)**: Ensure you are on updated `dev`, then run `git checkout -b task/hybrid-network-interactive-deck dev`.
2. **Step 2 (Sub-Phase `1.1`)**: Implement `electron/src/network/directConnection.ts` (verbatim from `bahan/muse4ai/desktop/src/shared/directConnection.ts`), `electron/src/network/forwarder.ts` (porting `bahan/muse-deck/src-tauri/src/forwarder.rs` + `bahan/muse-switcher/windows/src-tauri/src/proxy_relay.rs` `?front=` chaining to Node `net`), and `electron/src/network/routeGate.ts` (porting `bahan/muse-deck/src-tauri/src/route.rs`).
3. **Step 3 (Verify & Commit `1.1`)**: Add `tests/core/forwarder.test.mjs` and `tests/core/route_gate.test.mjs`, update inline docs, pass `.\scripts\check.ps1`, and commit atomically.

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
| 03 | 2026-12-26 | `task/repo-bootstrap-governance` | *(amended)* | Electron `45.6.1` shell, `node:sqlite` WAL, `safeStorage` vault, progressive UI, Spikes `S-01`/`S-04` `[GO]`, mirrored `RJ_Auto_Metadata` docs & `.gitattributes`, merged `--no-ff` to `dev` & pushed | Phase 1 (`Sub-Phase 1.1`) |
| 02 | 2026-12-26 | `task/repo-bootstrap-governance` | `f42149b` | Installed Raycast `DESIGN.md` via `getdesign` and initial governance docs | Sub-Phase `0.3` |
| 01 | 2026-12-26 | `task/repo-bootstrap-governance` | `a3d3156` | Repo init, `.gitignore`, MIT & third-party licenses, hygiene scripts | Sub-Phase `0.2` |
