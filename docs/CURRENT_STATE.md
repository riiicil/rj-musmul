# Current Project State — RJ Musmul

*Last Updated: 2026-12-26*  
*Active Branch: `task/direct-gateway-workforce-studio`*  
*Current Milestone: Phase 2 — Sub-Phase `2.0a`–`2.0d` merged (`954f488`), Sub-Phase `2.1` (`1daef0f`), `2.2` (`6751125`), `2.3` (`312b72f`), `2.4` (`fba4518`), `2.5` (`1f05728`) & `2.6` `[COMPLETE]` (Ready for `[OWNER CHECKPOINT 2]`)*

---

## 1. Current Phase Progress

- **Phase 0 — Repository Bootstrap, Governance & Spikes**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Fail-Closed Hybrid Network & Interactive Deck**: `[COMPLETE]` (`Sub-Phase 1.1`–`1.5` + `bed53c7`, merged to `dev` at `a3ccb72`)
- **Phase 2 — UI Polish & Race Hardening (`2.0a`–`2.0d`, `2.1`), HUD/Sync/Launchers (`2.2`), Direct Muse Gateway, AI Workforce & Studio (`2.3`–`2.6`)**: `[IN_PROGRESS]` (`2.0a`–`2.0d` `[COMPLETE]` merged at `954f488`, `2.1` `[COMPLETE]` at `1daef0f`, `2.2` `[COMPLETE]` at `6751125`, `2.3` `[COMPLETE]` at `312b72f`, `2.4` `[COMPLETE]` at `fba4518`, `2.5` `[COMPLETE]` at `1f05728`, `2.6` `[COMPLETE]`; awaiting `[OWNER CHECKPOINT 2]`)
- **Phase 3 — Agent API, Muse Code Proxy & Analytics**: `[PLANNED]`
- **Phase 4 — Gateway-Backed Group Chat & Mobile Relay**: `[PLANNED]` (`Sub-Phase 4.3` Supabase Room `[DEFERRED -> 0.2.x+]`)
- **Phase 5 — Packaging, Hardening & `0.1.0` Release**: `[PLANNED]`

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Not created yet | Reserved for stable releases only (`v0.1.0`+) |
| `dev` | Integration | Receives `--no-ff` merges of completed phase branches (`Phase 0` at `2239304`, `Phase 1` at `a3ccb72`, `2.0a`–`2.0d` at `954f488`) |
| `task/direct-gateway-workforce-studio` | Active | Phase 2 feature branch (`2.1`–`2.6` `[COMPLETE]`, ready for `[OWNER CHECKPOINT 2]`) |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target `0.1.0` State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `.gitattributes`, `.gitignore` blocking `/bahan/` & `/scratch/`, `package.json` (`0.1.0-dev.0`), `pnpm-workspace.yaml`, `LICENSE` (MIT), `THIRD_PARTY_LICENSES.md`, `scripts/{check.ps1,check_no_emoji.mjs,sync_version.mjs,verify_electron_fuses.mjs,dev.ps1,app.ps1,app.bat}` | Clean `dev`/`main` + `pnpm` workspace + gitignored donor clones/scratch/sidecars | `[COMPLETE]` |
| **Governance & Design System** | `DESIGN.md` (`npx getdesign@latest add raycast` + RJ Musmul overrides), `AGENTS.md`, `CLAUDE.md`, `README.md`, `CHANGELOG.md`, `docs/{INDEX,DOCS_STYLE,GIT_POLICY,ARCHITECTURE,DECISIONS,ROADMAP,CURRENT_STATE,HANDOFF}.md`, `docs/agent-logs/2026-12-26.md` mirrored to `RJ_Auto_Metadata` standards | Full English zero-emoji governance suite + formal ADRs + spike records | `[COMPLETE]` |
| **Electron 45 Shell (`electron/`)** | Electron `45.6.1` (`Node 24.23.0`), `app://rjmm/` protocol, `paths.ts` dev/packaged resolver (`frontend/` + `electron/resources/tools/`), hardened `preload.ts` (`window.rjMusmul`), 7 `electronFuses`, global hotkey (`globalShortcut`), async `safeStorage` | Hardened Electron 45 shell w/ async `safeStorage`, `WebContentsView` bounds manager & Fuses verification | `[COMPLETE]` |
| **SQLite WAL Store & Vault** | `storage/db.ts` (Schema v4: `node:sqlite` WAL, `quick_check`, transactional migrations w/ `VACUUM INTO` rollback, 7-day daily backups, shared `runInTransaction` SAVEPOINT helper across stores, additive workforce & studio tables), `storage/vault.ts` (`Vault` + mutex-serialized `AsyncVault` using Electron 45 `*Async` APIs), and `storage/backup.ts` (`scrypt` + `AES-256-GCM` export/import) | Production WAL schema covering accounts, routes, workforce, studio, API keys & analytics | `[COMPLETE]` |
| **Minimal Progressive UI (`frontend/`)** | Raycast Dark Precision `@layer` CSS, true variable offline fonts (`Inter ss03` `fvar`, `JetBrains Mono`, `Plus Jakarta Sans`), `[icon RJ] Musmul` 36px titlebar (`ICONS`-hydrated), progressive 48px rail (`Deck`+`Workforce`+`Studio`+`Settings`), minimal 46px HUD footer (`Route: Blocked` fallback, concise `VPN:` labels w/ exit IP tooltip, `Awake: X/8` w/ LRU/pinned-overflow/detached tooltip, idle-hidden `#hudQueuePill` opening Studio `queue` tab, degraded-only interactive `#hudStoragePill` opening Settings `backup` tab), `CustomSelect`, `enhanceNumberStepper`, `.rj-switch`/`.rj-checkbox`/monochrome `.rj-segment-group`, dark scrollbars, calibrated deep teal `.btn--primary` (`#067a6e`/`#ffffff`, `5.23:1`) + soft teal `.btn--accent-soft` (`#2dd4bf`, `8.68:1`), docked read-only Network Drawer, split modal footers + `Enter` submit + closing `inert`, folder tree rail, Workforce V-Flow Split Studio (`pages/workforce.js`), and Studio Image 2 / Video 2 workstation (`pages/studio.js`) | Complete phased routes (`Deck`, `Settings`, `Workforce`, `Studio`, `Connect`, `Group Chat`) | `[COMPLETE]` |
| **Hybrid Network & Sidecars** | `directConnection.ts`, `forwarder.ts`, `routeGate.ts` (`PONG_STALE_TICKS=3`), `wgconf.ts`, `altroute.ts`, `filePicker.ts`, `sidecarManager.ts` (early ledger registration, `AbortSignal`, async `taskkill`, active-excluding orphan cleanup, `installXrayBinary`), `hybridRouter.ts` (single-flight generation-locked `checkHealth`, parallel `probeDirectIp`, cold retries, `superseded` preemption, pre-open `pinSessions`), `ipProbe.ts`, wired into `main.ts` with awaited startup orphan cleanup & profile-delete cleanup | Fail-closed SOCKS5 forwarder, `RouteGate`, bundled `wireproxy` (ISC), on-demand `xray`/`cloudflared`, privacy isolation | `[COMPLETE]` |
| **Interactive `WebContentsView` Deck** | `isolation.ts`, `preload-muse.ts` (zero shell IPC), `deck/{bounds,deckManager,downloadFinalizer,organize,radar,autoapprove}.ts` wired into `main.ts` with blocked-viewport guard (`#07080a` bg, `did-fail-load` detach/recovery, `activeLoadGen`/`navGen`/`routeOpen` guards on `did-fail-load` & `did-start-navigation`, `onPrepareSession` route/navGen guard, `did-finish-load` re-attach), `emitUrlChange` dedup + `did-redirect-navigation`, `lastReportedUrls` dedup (cleared on `account:delete` & `backup:import`), `getViewAccounting()` (`pinnedViews`, `detachedBlockedViews`, `MAX_ACTIVE_VIEWS = 8` retained), `account:update` fail-before-mutate `resolveProfileSpec` & router refresh on `routeProfileId` change, separate `select` (`wake: false`) vs explicit `wake` for sleeping rows, `Blocked` badge accuracy, Pin/Sleep active states, fingerprinted list patching, and dirty-Settings protection | Multi-account partitions, sleep/wake, Folders/Projects, Radar, Auto-approve, magic-byte downloads | `[COMPLETE]` |
| **Direct Gateway, AI Workforce & Studio** | Sub-Phase `2.3` (`312b72f`), `2.4` (`fba4518`), `2.5` (`1f05728`) & `2.6` `[COMPLETE]`: pure-TS Noise XX + Protobuf channel (`electron/src/gateway/*`), `gatewayPage.iife.js` bundled by `esbuild`, `AccountLeaseCoordinator`, `workforce/*` (employees, SHA-256 blobs, strict ZIP, 30 snapshots, 7-step verified swap, `TaskService` `V-0001..`), `studioCoordinator` (Image 2 / Video 2 queue, inline fit <= 2 MiB, batches, extend chains, local library, OS Trash), read-only `app://rjmm/__media/{thumb,asset}/<id>` safe preview route in `main.ts`, `workforce:*` (`25`) + `studio:*` (`42`) IPC, and Vanilla ESM pages `frontend/pages/{workforce,studio}.js`. Live checks `U-04`/`S-02` queued for `[OWNER CHECKPOINT 2]` | Verbatim `muse4ai` Noise XX + Protobuf channel, `AccountLease`, Employees, Swaps, Studio queue, UI pages | `[COMPLETE]` |
| **REST `/v1`, MCP, CLI & Proxy** | Not yet implemented | 33-tool MCP, REST `/v1`, OAuth 2.1, `cli/rjmusmul.mjs`, Muse Code Proxy `:18421`, Analytics | `[PLANNED]` |
| **Local Group Chat & Mobile Relay** | Not yet implemented | Gateway-backed Commander/Parallel/Pipeline studio & E2EE Mobile PWA Relay | `[PLANNED]` |
| **Supabase Room** | Not yet implemented | Deferred to `0.2.x+` per `ADR-004` | `[DEFERRED]` |

---

## 4. What Exists

- **Root Manifests & Hygiene:** `.gitattributes`, `.gitignore`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `LICENSE`, `THIRD_PARTY_LICENSES.md`, `README.md`, `CHANGELOG.md`, `DESIGN.md`, `AGENTS.md`, `CLAUDE.md`.
- **Governance (`docs/`):** `INDEX.md`, `DOCS_STYLE.md`, `GIT_POLICY.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `ROADMAP.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `agent-logs/2026-12-26.md`.
- **Electron & Storage (`electron/`):** `package.json`, `tsconfig.json`, `src/main.ts`, `src/paths.ts`, `src/preload.ts`, `src/preload-muse.ts`, `src/storage/db.ts`, `src/storage/vault.ts`, `src/storage/backup.ts`.
- **Network Core (`electron/src/network/`):** `directConnection.ts`, `forwarder.ts`, `routeGate.ts`, `wgconf.ts`, `altroute.ts`, `filePicker.ts`, `sidecarManager.ts`, `hybridRouter.ts`, `ipProbe.ts`, `isolation.ts`.
- **Deck Core (`electron/src/deck/`):** `bounds.ts`, `deckManager.ts` (optional `AccountLeaseCoordinator` + `getAccountLeaseSummary`), `downloadFinalizer.ts`, `organize.ts`, `radar.ts`, `autoapprove.ts`.
- **Gateway Core (`electron/src/gateway/`):** `proto.ts`, `noise.ts`, `vmState.ts`, `museChoices.ts`, `events.ts`, `upload.ts`, `profileFs.ts`, `client.ts`, `httpProtocol.ts`, `bridge.ts`, `gatewayPage.ts`, `httpChannel.ts`, `fakeMuseFs.ts`, `fakeGateway.ts`.
- **Workforce & Studio Core (`electron/src/workforce/`):** `lease.ts` (`AccountLeaseCoordinator`), `profileScope.ts`, `blobs.ts` (`BlobStore`), `zip.ts`, `employeeRules.ts`, `museFiles.ts` (`MuseFiles`), `employeeStore.ts` (`EmployeeStore`), `employeeService.ts` (`EmployeeService`, `pullProfile`, `verifyLoaded`), `taskService.ts` (`TaskService`), `studioRules.ts`, `studioMedia.ts` (`StudioMediaStore`), `imageFitElectron.ts`, `studioStore.ts` (`StudioStore`), `studioCoordinator.ts` (`StudioCoordinator`).
- **Build Tooling:** `scripts/build_gateway_page.mjs` (`esbuild` browser/iife bundle of `gatewayPage.ts` into `electron/dist/page/gatewayPage.iife.js`, chained after `tsc` in `electron/package.json` `build`/`dev`/`pack`), `esbuild` `^0.28.2` devDependency in `electron/package.json`, and `allowBuilds.esbuild: false` in `pnpm-workspace.yaml` (no postinstall script needed).
- **Frontend (`frontend/`):** `index.html`, `app.js`, `router.js`, `state.js`, `assets/{logo_rj.png,fonts/{inter-var,jetbrains-mono-var,plus-jakarta-sans-var}.woff2}`, `styles/{tokens,reset,layout,components,pages}.css`, `components/{icons,route_status,toast,dialog_modal,modal_focus,custom_select,custom_controls}.js`, `services/{ipc_bridge,settings_autosave}.js`, `pages/{deck,workforce,studio,settings}.js`.
- **Resources, Scripts & Tests:** `resources/icons/{app.ico,app.png}`, `scripts/{check.ps1,check_no_emoji.mjs,sync_version.mjs,verify_electron_fuses.mjs,fetch-wireproxy.mjs,fetch-xray.mjs,build_gateway_page.mjs,dev.ps1,app.ps1,app.bat}`, `tests/core/{storage,backup,paths,ip_probe,forwarder,route_gate,wgconf,altroute,sidecar,isolation,bounds,download,organize,radar,autoapprove,gateway_client,gateway_upload,gateway_profile_fs_and_lease,employee_service,employee_swap,task_service,studio_coordinator}.test.mjs`, `tests/frontend/{_dom_shim.mjs,shell_and_router.test.mjs,deck_and_settings.test.mjs,workforce_and_studio.test.mjs}`.

---

## 5. What Does NOT Exist Yet

- REST `/v1`, MCP (33 tools), OAuth 2.1, `cloudflared`, `cli/rjmusmul.mjs`, Muse Code Proxy `:18421`, Usage Analytics — Phase 3.
- Local Group Chat engine, Mobile PWA Relay, `relay-worker/` — Phase 4.
- NSIS/Portable `scripts/build.ps1`, `installer.nsh`, and `cdp_smoke.mjs` — Phase 5.

---

## 6. Testing & Build Verification Status

- **`scripts/check.ps1`**: `[CHECK_OK]` — `check_no_emoji.mjs` (`0` native emoji across 127 files), `sync_version.mjs --check` (`VERSION_OK 0.1.0-dev.0`), Electron `build` (`tsc -p tsconfig.json` + `esbuild` gateway page bundle `64070` bytes, `0` errors), `tests/core/*.test.mjs` (`145/145` pass, including `23/23` gateway, `15/15` workforce, and `7/7` studio coordinator tests), `tests/frontend/*.test.mjs` (`12/12` pass, including `2/2` new Workforce & Studio DOM tests).
- **Live Headless Electron CDP Smoke (`app://rjmm/index.html`, Sub-Phase `2.6`, `--remote-debugging-port=9226`)**: `[PASS]` — progressive rail shows `["deck", "workforce", "studio", "settings"]`; `wfCount: 25`, `studioCount: 42`; `#hudQueuePill` hidden at rest; Workforce empty state renders (`EMPLOYEES (0)`); Studio switches cleanly across all 5 tabs (`composer`, `queue`, `batches`, `chains`, `library`); `app://rjmm/__media/thumb/..%2Ffoo` returns `400`, missing thumb/asset return `404`; returning to `Deck` succeeds; `0` console/page errors; `0` stray `electron`/`wireproxy`/`xray` processes after exit. `electron/src/preload-muse.ts` untouched.
- **Live Headless Electron CDP Smoke (`app://rjmm/index.html`, Sub-Phase `2.5`, `--remote-debugging-port=9225`)**: `[PASS]` — `window.rjMusmul.studio` exposes `42` methods; `getSnapshot()` returns `{ jobs, batches, chains, counts, diskState, diskFreeBytes, compat, busyConversations, rev }` with all counts `0`; `listBatches()` and `listChains()` return `[]`; `window.rjMusmul.workforce` exposes `25` methods; rail still shows only `deck` and `settings`; `0` console/page errors; `0` stray `electron`/`wireproxy`/`xray` processes after exit. `electron/src/preload-muse.ts` untouched.
- **Live Headless Electron CDP Smoke (`app://rjmm/index.html`, Sub-Phase `2.4`, `--remote-debugging-port=9224`)**: `[PASS]` — `window.rjMusmul.workforce` exposes `25` methods; `listEmployees()` and `listTasks()` return `[]`; rail still shows only `deck` and `settings`; `0` console/page errors; `0` stray `electron`/`wireproxy`/`xray` processes after exit. `electron/src/preload-muse.ts` untouched.
- **Gateway Offline Suites (Sub-Phase `2.3`)**: `[PASS]` — `node --test tests/core/gateway_*.test.mjs` ran `23/23` (`gateway_client`, `gateway_upload`, `gateway_profile_fs_and_lease`) fully offline via `FakeHttpChannel`/`FakeMuseFs`; `pnpm --filter @rj-musmul/electron typecheck` and `build` exit `0` (`gatewayPage.iife.js` `64070` bytes, `esbuild 0.28.2`).
- **Live Headless Electron CDP Smoke (`app://rjmm/index.html`, Sub-Phase `2.3`, `--remote-debugging-port=9222`)**: `[PASS]` — `typeof gateway.probe` and `typeof gateway.getState` are `function` (keys `probe`, `getState`); `gateway.getState('nonexistent-id')` did not throw and returned channel `{ hasChannel: false, hasPage: false, open: false, memoryBytes: null }` plus idle lease `{ accountId, exclusiveKind: null, exclusiveLabel: null, activeJobs: 0, deckActive: false, busy: false }`; rail still shows only `Deck` and `Settings`; `0` console/page errors; `0` stray `electron`/`wireproxy`/`xray` processes after exit. `electron/src/preload-muse.ts` untouched.
- **Live Headless Electron CDP Smoke (`app://rjmm/index.html`, Sub-Phase `2.2`, `--remote-debugging-port=9222`)**: `[PASS]` — Confirmed `Route: Blocked` (`status-dot--err`), `Awake: 0/8` with LRU tooltip, hidden `#hudStoragePill` when healthy (`WAL` + `dpapi` + `0` unreadable), `0` console/page errors, and `0` stray `electron`/`wireproxy`/`xray` processes after exit.
- **Launcher Smoke (Sub-Phase `2.2`)**: `[PASS]` — `Parser::ParseFile` `0` errors on `scripts/dev.ps1` and `scripts/app.ps1`, `scripts/app.bat` (`115` bytes, CRLF, ASCII-only), zero Python/FastAPI/uvicorn/8000 references, and `scripts/dev.ps1 -CdpPort 9223 -SkipBuildCheck` reached `app://rjmm/index.html` and exited code `0` with `0` stray `wireproxy`/`xray` processes.
- **Live Headless Electron CDP Smoke (`app://rjmm/index.html`, Sub-Phase `2.1`)**: `[PASS]` — Confirmed calibrated `.btn--primary` (`rgb(6, 122, 110)` / `rgb(255, 255, 255)`) and `.btn--accent-soft` (`rgba(7, 145, 131, 0.16)` / `rgb(45, 212, 191)`), compact icon-only empty `#tbInboxBtn`, folder tree rail (`11px` margin, `9px` padding), `Ungrouped` divider, hidden default `[WG Global]` badge, split unselected viewport card, sleeping row click keeping `sleeping: true, awake: false` with `#vpWakeBtn`, left teal active bar (`inset 2px 0 0 #14b8a6`), Drawer footer toggle on Quick Import, Account Options split footer (`Delete Account` left, `Save & Apply` right), quiet `wireproxy: bundled` metadata + amber `xray: missing`, `+ Add Profile` menu open/Escape close, soft `Export Backup` CTA, `is-tab-entering` cleanup, and `0` console/page errors.
- **Deferred / Manual Items**: `MAX_ACTIVE_VIEWS = 8` retained (optional `maxActiveViews` Settings stepper deferred); `U-04` (live `muse.ai` SPA `wc.getURL()` behavior) remains for manual verification at `[OWNER CHECKPOINT 2]`.
- **Spikes (`scratch/spike_s01_s04.cjs` on Electron `45.6.1` / Node `24.23.0`)**:
  - `S-01` `[GO]`: `node:sqlite` (`journal_mode=wal`), `VACUUM INTO` backup, and `safeStorage` DPAPI round-trip passed.
  - `S-04` `[GO]`: `WebContentsView` clamped bounds and `0ms` detach/reattach passed.
  - `S-02` & `S-03`: `[READY FOR LIVE VERIFICATION]` (requires live Muse account / WireGuard `.conf`).

---

## 7. Immediate Next Step

- Complete **`[OWNER CHECKPOINT 2]`** (live Direct Gateway `S-02`, live `muse.ai` SPA `wc.getURL()` `U-04`, Employee sync/swap, and Studio Image 2 / Video 2 generation), then merge `task/direct-gateway-workforce-studio` -> `dev` (`--no-ff`) after owner approval and start **Phase 3 (`3.1`)**.
