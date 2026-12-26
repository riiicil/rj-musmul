# Current Project State — RJ Musmul

*Last Updated: 2026-12-26*  
*Active Branch: `task/hybrid-network-interactive-deck`*  
*Current Milestone: Phase 1 Complete (`Sub-Phase 1.5` `[COMPLETE]`, awaiting `[OWNER CHECKPOINT 1]`)*

---

## 1. Current Phase Progress

- **Phase 0 — Repository Bootstrap, Governance & Spikes**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Fail-Closed Hybrid Network & Interactive Deck**: `[COMPLETE]` (`Sub-Phase 1.1` `[COMPLETE]`, `Sub-Phase 1.2` `[COMPLETE]`, `Sub-Phase 1.3` `[COMPLETE]`, `Sub-Phase 1.4` `[COMPLETE]`, `Sub-Phase 1.5` `[COMPLETE]`, awaiting `[OWNER CHECKPOINT 1]`)
- **Phase 2 — Direct Muse Gateway, AI Workforce & Studio**: `[PLANNED]`
- **Phase 3 — Agent API, Muse Code Proxy & Analytics**: `[PLANNED]`
- **Phase 4 — Gateway-Backed Group Chat & Mobile Relay**: `[PLANNED]` (`Sub-Phase 4.3` Supabase Room `[DEFERRED -> 0.2.x+]`)
- **Phase 5 — Packaging, Hardening & `0.1.0` Release**: `[PLANNED]`

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Not created yet | Reserved for stable releases only (`v0.1.0`+) |
| `dev` | Integration | Receives `--no-ff` merges of completed phase branches (`Phase 0` merged at `2239304`) |
| `task/hybrid-network-interactive-deck` | Active | Phase 1 fail-closed hybrid network, privacy isolation, and interactive Deck |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target `0.1.0` State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `.gitattributes`, `.gitignore` blocking `/bahan/` & `/scratch/`, `package.json` (`0.1.0-dev.0`), `pnpm-workspace.yaml`, `LICENSE` (MIT), `THIRD_PARTY_LICENSES.md`, `scripts/{check.ps1,check_no_emoji.mjs,sync_version.mjs,verify_electron_fuses.mjs}` | Clean `dev`/`main` + `pnpm` workspace + gitignored donor clones/scratch/sidecars | `[COMPLETE]` |
| **Governance & Design System** | `DESIGN.md` (`npx getdesign@latest add raycast` + RJ Musmul overrides), `AGENTS.md`, `CLAUDE.md`, `README.md`, `CHANGELOG.md`, `docs/{INDEX,DOCS_STYLE,GIT_POLICY,ARCHITECTURE,DECISIONS,ROADMAP,CURRENT_STATE,HANDOFF}.md`, `docs/agent-logs/2026-12-26.md` mirrored to `RJ_Auto_Metadata` standards | Full English zero-emoji governance suite + formal ADRs + spike records | `[COMPLETE]` |
| **Electron 45 Shell (`electron/`)** | Electron `45.6.1` (`Node 24.23.0`), `app://rjmm/` protocol, `paths.ts` dev/packaged resolver (`frontend/` + `electron/resources/tools/`), hardened `preload.ts` (`window.rjMusmul`), 7 `electronFuses`, global hotkey (`globalShortcut`), async `safeStorage` | Hardened Electron 45 shell w/ async `safeStorage`, `WebContentsView` bounds manager & Fuses verification | `[COMPLETE]` |
| **SQLite WAL Store & Vault** | `storage/db.ts` (Schema v2: `node:sqlite` WAL, `quick_check`, transactional migrations w/ `VACUUM INTO` rollback, 7-day daily backups), `storage/vault.ts` (`Vault` + `AsyncVault` using Electron 45 `*Async` APIs), and `storage/backup.ts` (`scrypt` + `AES-256-GCM` export/import) | Production WAL schema covering accounts, routes, workforce, studio, API keys & analytics | `[COMPLETE]` |
| **Minimal Progressive UI (`frontend/`)** | Raycast Dark Precision `@layer` CSS, offline fonts (`Inter`, `JetBrains Mono`, `Plus Jakarta Sans`), `[icon RJ] Musmul` 36px titlebar, progressive 48px rail (`Deck`+`Settings`), minimal 46px HUD footer (3 pills, clickable route status), `pages/deck.js`, `pages/settings.js`, overlay guard modals | Complete phased routes (`Deck`, `Settings`, `Workforce`, `Studio`, `Connect`, `Group Chat`) | `[COMPLETE]` |
| **Hybrid Network & Sidecars** | `directConnection.ts`, `forwarder.ts`, `routeGate.ts`, `wgconf.ts`, `altroute.ts`, `sidecarManager.ts`, `hybridRouter.ts` (with `isAccountRouteOpen`, `setAccountMode`, `listAccountStatuses`), `ipProbe.ts` (SOCKS5 `ATYP=0x03`), wired into `main.ts` | Fail-closed SOCKS5 forwarder, `RouteGate`, bundled `wireproxy` (ISC), on-demand `xray`/`cloudflared`, privacy isolation | `[COMPLETE]` |
| **Interactive `WebContentsView` Deck** | `isolation.ts`, `preload-muse.ts` (zero shell IPC), `deck/{bounds,deckManager,downloadFinalizer,organize,radar,autoapprove}.ts` wired into `main.ts` with fail-closed `onPrepareSession` pinning, live `isAccountRouteOpen` gate on `onApproveSignal`, and full Deck UI | Multi-account partitions, sleep/wake, Folders/Projects, Radar, Auto-approve, magic-byte downloads | `[COMPLETE]` |
| **Direct Gateway & AI Workforce** | Not yet implemented | Verbatim `muse4ai` Noise XX + Protobuf channel, `AccountLease`, Employees, Swaps, Studio queue | `[PLANNED]` |
| **REST `/v1`, MCP, CLI & Proxy** | Not yet implemented | 33-tool MCP, REST `/v1`, OAuth 2.1, `cli/rjmusmul.mjs`, Muse Code Proxy `:18421`, Analytics | `[PLANNED]` |
| **Local Group Chat & Mobile Relay** | Not yet implemented | Gateway-backed Commander/Parallel/Pipeline studio & E2EE Mobile PWA Relay | `[PLANNED]` |
| **Supabase Room** | Not yet implemented | Deferred to `0.2.x+` per `ADR-004` | `[DEFERRED]` |

---

## 4. What Exists

- **Root Manifests & Hygiene:** `.gitattributes`, `.gitignore`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `LICENSE`, `THIRD_PARTY_LICENSES.md`, `README.md`, `CHANGELOG.md`, `DESIGN.md`, `AGENTS.md`, `CLAUDE.md`.
- **Governance (`docs/`):** `INDEX.md`, `DOCS_STYLE.md`, `GIT_POLICY.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `ROADMAP.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `agent-logs/2026-12-26.md`.
- **Electron & Storage (`electron/`):** `package.json`, `tsconfig.json`, `src/main.ts`, `src/paths.ts`, `src/preload.ts`, `src/preload-muse.ts`, `src/storage/db.ts`, `src/storage/vault.ts`, `src/storage/backup.ts`.
- **Network Core (`electron/src/network/`):** `directConnection.ts`, `forwarder.ts`, `routeGate.ts`, `wgconf.ts`, `altroute.ts`, `sidecarManager.ts`, `hybridRouter.ts`, `ipProbe.ts`, `isolation.ts`.
- **Deck Core (`electron/src/deck/`):** `bounds.ts`, `deckManager.ts`, `downloadFinalizer.ts`, `organize.ts`, `radar.ts`, `autoapprove.ts`.
- **Frontend (`frontend/`):** `index.html`, `app.js`, `router.js`, `state.js`, `assets/{logo_rj.png,fonts/*}`, `styles/{tokens,reset,layout,components,pages}.css`, `components/{icons,toast,dialog_modal}.js`, `services/ipc_bridge.js`, `pages/{deck,settings}.js`.
- **Resources, Scripts & Tests:** `resources/icons/{app.ico,app.png}`, `scripts/{check.ps1,check_no_emoji.mjs,sync_version.mjs,verify_electron_fuses.mjs,fetch-wireproxy.mjs,fetch-xray.mjs}`, `tests/core/{storage,backup,paths,ip_probe,forwarder,route_gate,wgconf,altroute,sidecar,isolation,bounds,download,organize,radar,autoapprove}.test.mjs`, `tests/frontend/{_dom_shim.mjs,shell_and_router.test.mjs,deck_and_settings.test.mjs}`.

---

## 5. What Does NOT Exist Yet

- Direct Noise XX + Protobuf gateway, AI Employees, Studio queue — Phase 2.
- REST `/v1`, MCP (33 tools), OAuth 2.1, `cloudflared`, `cli/rjmusmul.mjs`, Muse Code Proxy `:18421`, Usage Analytics — Phase 3.
- Local Group Chat engine, Mobile PWA Relay, `relay-worker/` — Phase 4.
- NSIS/Portable `scripts/build.ps1`, `installer.nsh`, and `cdp_smoke.mjs` — Phase 5.

---

## 6. Testing & Build Verification Status

- **`scripts/check.ps1`**: `[CHECK_OK]` — `check_no_emoji.mjs` (`0` native emoji across 80 files), `sync_version.mjs --check` (`0.1.0-dev.0`), Electron `build` (`tsc -p tsconfig.json`, `0` errors), `tests/core/*.test.mjs` (`88/88` pass), `tests/frontend/*.test.mjs` (`4/4` pass).
- **Live Headless Electron Dev Smoke (`app://rjmm/index.html`)**: `[PASS]` — Title `Musmul`, brand `Musmul`, `v0.1.0-dev.0`, Deck + Settings render cleanly, `assets/logo_rj.png` loaded (`naturalWidth: 500`), `dbSchemaVersion: 2` (`WAL`), DPAPI vault active, `wireproxy: bundled` detected, `0` console/HTTP/load errors.
- **Spikes (`scratch/spike_s01_s04.cjs` on Electron `45.6.1` / Node `24.23.0`)**:
  - `S-01` `[GO]`: `node:sqlite` (`journal_mode=wal`), `VACUUM INTO` backup, and `safeStorage` DPAPI round-trip passed.
  - `S-04` `[GO]`: `WebContentsView` clamped bounds and `0ms` detach/reattach passed.
  - `S-02` & `S-03`: `[READY FOR LIVE VERIFICATION]` (requires live Muse account / WireGuard `.conf`).

---

## 7. Immediate Next Step

- Pause at **`[OWNER CHECKPOINT 1]`** on `task/hybrid-network-interactive-deck` for live Windows verification of Phase 1 MVP before merging to `dev` and beginning Phase 2.
