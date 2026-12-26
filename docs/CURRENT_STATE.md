# Current Project State — RJ Musmul

*Last Updated: 2026-12-26*  
*Active Branch: `task/deck-viewport-and-ui-polish`*  
*Current Milestone: Phase 2 Entry Remediation — Sub-Phase `2.0a` & `2.0b` `[COMPLETE]` (Next: `[OWNER CHECKPOINT 2.0]` -> `2.1`)*

---

## 1. Current Phase Progress

- **Phase 0 — Repository Bootstrap, Governance & Spikes**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Fail-Closed Hybrid Network & Interactive Deck**: `[COMPLETE]` (`Sub-Phase 1.1`–`1.5` + `bed53c7`, merged to `dev` at `a3ccb72`)
- **Phase 2 — UI Polish (`2.0a`–`2.0b`), Direct Muse Gateway, AI Workforce & Studio**: `[IN_PROGRESS]` (`Sub-Phase 2.0a` `[COMPLETE]`, `Sub-Phase 2.0b` `[COMPLETE]`, `[OWNER CHECKPOINT 2.0]` pending, `Sub-Phase 2.1`–`2.4` `[PLANNED]`)
- **Phase 3 — Agent API, Muse Code Proxy & Analytics**: `[PLANNED]`
- **Phase 4 — Gateway-Backed Group Chat & Mobile Relay**: `[PLANNED]` (`Sub-Phase 4.3` Supabase Room `[DEFERRED -> 0.2.x+]`)
- **Phase 5 — Packaging, Hardening & `0.1.0` Release**: `[PLANNED]`

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Not created yet | Reserved for stable releases only (`v0.1.0`+) |
| `dev` | Integration | Receives `--no-ff` merges of completed phase branches (`Phase 0` at `2239304`, `Phase 1` at `a3ccb72`) |
| `task/deck-viewport-and-ui-polish` | Active | Phase 2 entry UI/UX and viewport remediation (`2.0a` & `2.0b` `[COMPLETE]`, awaiting `[OWNER CHECKPOINT 2.0]`) |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target `0.1.0` State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `.gitattributes`, `.gitignore` blocking `/bahan/` & `/scratch/`, `package.json` (`0.1.0-dev.0`), `pnpm-workspace.yaml`, `LICENSE` (MIT), `THIRD_PARTY_LICENSES.md`, `scripts/{check.ps1,check_no_emoji.mjs,sync_version.mjs,verify_electron_fuses.mjs}` | Clean `dev`/`main` + `pnpm` workspace + gitignored donor clones/scratch/sidecars | `[COMPLETE]` |
| **Governance & Design System** | `DESIGN.md` (`npx getdesign@latest add raycast` + RJ Musmul overrides), `AGENTS.md`, `CLAUDE.md`, `README.md`, `CHANGELOG.md`, `docs/{INDEX,DOCS_STYLE,GIT_POLICY,ARCHITECTURE,DECISIONS,ROADMAP,CURRENT_STATE,HANDOFF}.md`, `docs/agent-logs/2026-12-26.md` mirrored to `RJ_Auto_Metadata` standards | Full English zero-emoji governance suite + formal ADRs + spike records | `[COMPLETE]` |
| **Electron 45 Shell (`electron/`)** | Electron `45.6.1` (`Node 24.23.0`), `app://rjmm/` protocol, `paths.ts` dev/packaged resolver (`frontend/` + `electron/resources/tools/`), hardened `preload.ts` (`window.rjMusmul`), 7 `electronFuses`, global hotkey (`globalShortcut`), async `safeStorage` | Hardened Electron 45 shell w/ async `safeStorage`, `WebContentsView` bounds manager & Fuses verification | `[COMPLETE]` |
| **SQLite WAL Store & Vault** | `storage/db.ts` (Schema v2: `node:sqlite` WAL, `quick_check`, transactional migrations w/ `VACUUM INTO` rollback, 7-day daily backups), `storage/vault.ts` (`Vault` + `AsyncVault` using Electron 45 `*Async` APIs), and `storage/backup.ts` (`scrypt` + `AES-256-GCM` export/import) | Production WAL schema covering accounts, routes, workforce, studio, API keys & analytics | `[COMPLETE]` |
| **Minimal Progressive UI (`frontend/`)** | Raycast Dark Precision `@layer` CSS, offline fonts, `[icon RJ] Musmul` 36px titlebar, progressive 48px rail (`Deck`+`Settings`), minimal 46px HUD footer (3 pills), `CustomSelect` (overlay-guarded, searchable), `enhanceNumberStepper`, `.rj-switch`/`.rj-checkbox`/`.rj-segment-group`, dark scrollbars, structured `sm`/`md`/`lg` modals with blur backdrop & focus trap, centered 4-tab Settings with debounced auto-save, unified zoom bar, reduced-motion micro-interactions | Complete phased routes (`Deck`, `Settings`, `Workforce`, `Studio`, `Connect`, `Group Chat`) | `[COMPLETE]` |
| **Hybrid Network & Sidecars** | `directConnection.ts`, `forwarder.ts`, `routeGate.ts`, `wgconf.ts`, `altroute.ts`, `filePicker.ts`, `sidecarManager.ts` (with `installXrayBinary` + `extractZipEntry`), `hybridRouter.ts`, `ipProbe.ts`, wired into `main.ts` with OS file pickers and `network:installXray` IPC | Fail-closed SOCKS5 forwarder, `RouteGate`, bundled `wireproxy` (ISC), on-demand `xray`/`cloudflared`, privacy isolation | `[COMPLETE]` |
| **Interactive `WebContentsView` Deck** | `isolation.ts`, `preload-muse.ts` (zero shell IPC), `deck/{bounds,deckManager,downloadFinalizer,organize,radar,autoapprove}.ts` wired into `main.ts` with blocked-viewport guard (`#07080a` bg, `did-fail-load` detach/recovery), `Blocked` badge accuracy, Pin/Sleep active states, in-place search/live patching, and dirty-Settings protection | Multi-account partitions, sleep/wake, Folders/Projects, Radar, Auto-approve, magic-byte downloads | `[COMPLETE]` |
| **Direct Gateway & AI Workforce** | Not yet implemented | Verbatim `muse4ai` Noise XX + Protobuf channel, `AccountLease`, Employees, Swaps, Studio queue | `[PLANNED]` |
| **REST `/v1`, MCP, CLI & Proxy** | Not yet implemented | 33-tool MCP, REST `/v1`, OAuth 2.1, `cli/rjmusmul.mjs`, Muse Code Proxy `:18421`, Analytics | `[PLANNED]` |
| **Local Group Chat & Mobile Relay** | Not yet implemented | Gateway-backed Commander/Parallel/Pipeline studio & E2EE Mobile PWA Relay | `[PLANNED]` |
| **Supabase Room** | Not yet implemented | Deferred to `0.2.x+` per `ADR-004` | `[DEFERRED]` |

---

## 4. What Exists

- **Root Manifests & Hygiene:** `.gitattributes`, `.gitignore`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `LICENSE`, `THIRD_PARTY_LICENSES.md`, `README.md`, `CHANGELOG.md`, `DESIGN.md`, `AGENTS.md`, `CLAUDE.md`.
- **Governance (`docs/`):** `INDEX.md`, `DOCS_STYLE.md`, `GIT_POLICY.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `ROADMAP.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `agent-logs/2026-12-26.md`.
- **Electron & Storage (`electron/`):** `package.json`, `tsconfig.json`, `src/main.ts`, `src/paths.ts`, `src/preload.ts`, `src/preload-muse.ts`, `src/storage/db.ts`, `src/storage/vault.ts`, `src/storage/backup.ts`.
- **Network Core (`electron/src/network/`):** `directConnection.ts`, `forwarder.ts`, `routeGate.ts`, `wgconf.ts`, `altroute.ts`, `filePicker.ts`, `sidecarManager.ts`, `hybridRouter.ts`, `ipProbe.ts`, `isolation.ts`.
- **Deck Core (`electron/src/deck/`):** `bounds.ts`, `deckManager.ts`, `downloadFinalizer.ts`, `organize.ts`, `radar.ts`, `autoapprove.ts`.
- **Frontend (`frontend/`):** `index.html`, `app.js`, `router.js`, `state.js`, `assets/{logo_rj.png,fonts/*}`, `styles/{tokens,reset,layout,components,pages}.css`, `components/{icons,toast,dialog_modal,modal_focus,custom_select,custom_controls}.js`, `services/{ipc_bridge,settings_autosave}.js`, `pages/{deck,settings}.js`.
- **Resources, Scripts & Tests:** `resources/icons/{app.ico,app.png}`, `scripts/{check.ps1,check_no_emoji.mjs,sync_version.mjs,verify_electron_fuses.mjs,fetch-wireproxy.mjs,fetch-xray.mjs}`, `tests/core/{storage,backup,paths,ip_probe,forwarder,route_gate,wgconf,altroute,sidecar,isolation,bounds,download,organize,radar,autoapprove}.test.mjs`, `tests/frontend/{_dom_shim.mjs,shell_and_router.test.mjs,deck_and_settings.test.mjs}`.

---

## 5. What Does NOT Exist Yet

- Direct Noise XX + Protobuf gateway, AI Employees, Studio queue — Phase 2.
- REST `/v1`, MCP (33 tools), OAuth 2.1, `cloudflared`, `cli/rjmusmul.mjs`, Muse Code Proxy `:18421`, Usage Analytics — Phase 3.
- Local Group Chat engine, Mobile PWA Relay, `relay-worker/` — Phase 4.
- NSIS/Portable `scripts/build.ps1`, `installer.nsh`, and `cdp_smoke.mjs` — Phase 5.

---

## 6. Testing & Build Verification Status

- **`scripts/check.ps1`**: `[CHECK_OK]` — `check_no_emoji.mjs` (`0` native emoji across 85 files), `sync_version.mjs --check` (`0.1.0-dev.0`), Electron `build` (`tsc -p tsconfig.json`, `0` errors), `tests/core/*.test.mjs` (`91/91` pass), `tests/frontend/*.test.mjs` (`6/6` pass).
- **Live Headless Electron CDP Smoke (`app://rjmm/index.html`, Sub-Phase `2.0b`)**: `[PASS]` — Deck renders `.rj-segment-group`, `.deck-zoom-bar`, `#deckRouteMeta` tooltip, dark canvas `#07080a` (`rgb(7, 8, 10)`), `Route Blocked (Fail-Closed)` card with `activeViews=0` and `Blocked` badge when `@smokecheck` is activated; Add Account modal shows `.rc-modal-backdrop` (`backdrop-filter: blur(4px)`), `.rc-modal--md`, header/footer/close `X`, `3` `.rj-select-wrapper` controls, and focus inside modal; Settings shows centered 4-tab `.rc-settings-tabs`, `4` `.rj-select-wrapper` + `1` `.rj-switch` with disabled `#isoCustomTz`/`#isoCustomLang` in `auto` mode, `max-width: 760px`, `.rj-stepper` on `#setAutoSleepInput`, and `0` console/page errors.
- **Spikes (`scratch/spike_s01_s04.cjs` on Electron `45.6.1` / Node `24.23.0`)**:
  - `S-01` `[GO]`: `node:sqlite` (`journal_mode=wal`), `VACUUM INTO` backup, and `safeStorage` DPAPI round-trip passed.
  - `S-04` `[GO]`: `WebContentsView` clamped bounds and `0ms` detach/reattach passed.
  - `S-02` & `S-03`: `[READY FOR LIVE VERIFICATION]` (requires live Muse account / WireGuard `.conf`).

---

## 7. Immediate Next Step

- Pause at **`[OWNER CHECKPOINT 2.0]`** for live visual sign-off on dark fail-closed viewport, `muse.ai` login, custom controls, tabbed Settings, and micro-interactions before merging `task/deck-viewport-and-ui-polish` into `dev` and branching `task/direct-gateway-workforce-studio` for Sub-Phase **`2.1`**.
