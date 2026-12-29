# Project Roadmap — RJ Musmul

This document tracks **RJ Musmul** (`0.1.0-dev.0` -> `0.1.0`) across Phases 0–5, following the mandatory `1 Sub-Phase = 1 Atomic Commit` discipline with inline documentation updates.

---

## Milestone Overview

| Phase | Branch (`dev` base) | Scope Summary | Status |
| :---: | :--- | :--- | :---: |
| **Phase 0** | `task/repo-bootstrap-governance` | Repo bootstrap, `.gitignore`, licenses, Raycast `DESIGN.md`, governance docs, Electron 45 shell, `node:sqlite`, `safeStorage` vault, spikes `S-01`/`S-04` | `[COMPLETE]` |
| **Phase 1** | `task/hybrid-network-interactive-deck` | Fail-closed SOCKS5 forwarder, `RouteGate`, `wireproxy`/Xray/SSH supervisor, isolated `WebContentsView` Deck, Folders/Projects, Radar, Auto-approve | `[COMPLETE]` |
| **Phase 2** | `task/deck-viewport-and-ui-polish`, `task/direct-gateway-workforce-studio` | UI foundation polish & race hardening (`2.0a`–`2.0d`), CTA/sleep/folder/modal polish (`2.1`), HUD/sync/launchers (`2.2`), verbatim `muse4ai` Noise XX + Protobuf Direct Gateway (`2.3`), AI Employees/Account Swap/Tasks (`2.4`), Studio Image 2 / Video 2 queue (`2.5`), Workforce & Studio UI (`2.6`), lease/auto-connect/error/launcher hardening (`2.7`), Deck/Studio/Workforce UI polish (`2.8`), Studio UX polish (`4a04a38`, merged to `dev` at `2e4c50c`) | `[COMPLETE]` |
| **Phase 3** | `task/agent-api-proxy-analytics` | Hardened REST `/v1`, stateless MCP (33 tools), OAuth 2.1, `cloudflared` tunnel, `cli/rjmusmul.mjs`, Muse Code Proxy (`:18421`), Usage Analytics, Connect UI, E2E audit remediations (`3.4`–`3.5`), live model fetch/sanitizer/Connect polish (`3.6`), & core hardening (`3.7`, merged to `dev` at `0e9f401`) | `[COMPLETE]` |
| **Phase 4** | `task/group-chat-mobile-relay` | Gateway-backed Local Group Chat Studio (`4.1`), E2EE Mobile Companion PWA Relay (`4.2`), Audit Remediation (`4.3`–`4.6`; Supabase Room (formerly 4.3) `[DEFERRED -> 0.2.x+]`) | `[COMPLETE]` |
| **Phase 5** | `task/packaging-hardening-release` | NSIS/Portable packaging, `installer.nsh`, `verify_electron_fuses.mjs` gate, CDP smoke test, `v0.1.0` release | `[PLANNED]` |

---

## Phase Breakdown

### Phase 0: Repository Bootstrap, Governance & Go/No-Go Spikes (`task/repo-bootstrap-governance`) `[COMPLETE]`

#### Sub-Phase 0.1 — `chore(repo): initialize workspace layout, licenses, and hygiene gates` `[COMPLETE]` (`a3d3156`)
- [x] Initialize repository on `task/repo-bootstrap-governance` and configure `origin` -> `https://github.com/riiicil/rj-musmul.git`.
- [x] Create `.gitignore` **before** first `git add` blocking `/bahan/`, `/scratch/`, `node_modules/`, `electron/dist/`, `dist/`, `*.sqlite3*`, `vault.json`, `/tools/`, `/runtime/`.
- [x] Create root `package.json` (`0.1.0-dev.0`), `pnpm-workspace.yaml`, `LICENSE` (MIT), `THIRD_PARTY_LICENSES.md`, `README.md`, `CHANGELOG.md`.
- [x] Add hygiene gates: `scripts/check_no_emoji.mjs`, `scripts/sync_version.mjs`, `scripts/check.ps1`.
- [x] Gate: `scripts/check.ps1` passed; `git status` confirmed `/bahan/` and `/scratch/` ignored.

#### Sub-Phase 0.2 — `docs(governance): author agents handbook, design tokens, and roadmap` `[COMPLETE]` (`f42149b`)
- [x] Install official Raycast `DESIGN.md` via `npx --yes getdesign@latest add raycast` and append RJ Musmul Suite overrides.
- [x] Author `AGENTS.md`, `CLAUDE.md`, `docs/{INDEX,DOCS_STYLE,GIT_POLICY,ARCHITECTURE,DECISIONS,ROADMAP,CURRENT_STATE,HANDOFF}.md`, and `docs/agent-logs/2026-12-26.md`.
- [x] Gate: `scripts/check.ps1` passed with `0` native emoji findings.

#### Sub-Phase 0.3 — `feat(electron): scaffold hardened electron 45 shell, sqlite store, and vault` `[COMPLETE]`
- [x] Scaffold `electron/` (`Electron 45.6.1`, 7 hardened `electronFuses`, `app://rjmm/`, `main.ts`, shell-only `preload.ts`).
- [x] Implement `electron/src/storage/db.ts` (`node:sqlite` WAL, `quick_check`, transactional migrations w/ `VACUUM INTO` rollback, 7-day daily backups) and `vault.ts` (`dpapi:`/`plain:`, `SecretUnreadableError`, `protectPlain()`).
- [x] Build minimal progressive Zero-Build Vanilla ESM `frontend/` (`[icon RJ] Musmul` titlebar, `Deck` + `Settings` only, uncluttered 46px HUD footer, offline fonts, overlay guard modal).
- [x] Mirror RJ Suite `.gitattributes` and full-depth `RJ_Auto_Metadata` governance templates (amended into `0.3`).
- [x] Run offline tests (`tests/core/storage.test.mjs` 4/4, `tests/frontend/shell_and_router.test.mjs` 2/2) and Spikes `S-01` `[GO]` & `S-04` `[GO]`.
- [x] Gate: `scripts/check.ps1` passed (`EMOJI_OK`, `VERSION_OK`, `tsc --noEmit`, 4/4 core, 2/2 frontend).

---

### Phase 1: Fail-Closed Hybrid Network, Privacy Isolation & Interactive Deck (`task/hybrid-network-interactive-deck`) `[COMPLETE]`

#### Sub-Phase 1.1 — `feat(network): implement fail-closed socks5 forwarder and route gate` `[COMPLETE]`
- [x] Port `directConnection.ts`, `forwarder.ts` (`Blocked`/`Direct`/`SOCKS5`/`HTTP`/`FrontChain` + live socket abort), and `routeGate.ts` (generation lock + ICMP/TCP health monitor).
- [x] Gate: `node --test tests/core/forwarder.test.mjs tests/core/route_gate.test.mjs`.

#### Sub-Phase 1.2 — `feat(network): add wireguard, xray, ssh parsers and verified sidecar supervisor` `[COMPLETE]`
- [x] Port `wgconf.ts`, `altroute.ts`, `sidecarManager.ts` (SHA-256 verification, `0600` configs, `GOMEMLIMIT=32MiB`, pipe draining, `taskkill /T /F`), `scripts/fetch-wireproxy.mjs`, `scripts/fetch-xray.mjs`, and `hybridRouter.ts`.
- [x] Gate: `node --test tests/core/wgconf.test.mjs tests/core/altroute.test.mjs tests/core/sidecar.test.mjs`.

#### Sub-Phase 1.3 — `feat(deck): build isolated multi-account deck and bounds guard` `[COMPLETE]`
- [x] Implement `network/isolation.ts`, `preload-muse.ts` (zero shell IPC, timezone/lang/geo/WebRTC isolation), `deck/bounds.ts`, `deck/deckManager.ts` (sleep/wake, auth popups, zoom), and `deck/downloadFinalizer.ts`.
- [x] Gate: `node --test tests/core/bounds.test.mjs tests/core/download.test.mjs tests/core/isolation.test.mjs` + `tsc --noEmit`.

#### Sub-Phase 1.4 — `feat(deck): add folders, projects, radar, and trusted auto-approve` `[COMPLETE]`
- [x] Port `deck/organize.ts`, `deck/radar.ts` (30-min stuck floor, `UsageHalf`), and `deck/autoapprove.ts` (opt-in, `CHECKOUT_KEYWORDS` blocklist, Decision Inbox) plus SQLite schema migration v2.
- [x] Gate: `node --test tests/core/organize.test.mjs tests/core/radar.test.mjs tests/core/autoapprove.test.mjs`.

#### Sub-Phase 1.5 — `feat(ui): implement raycast dark deck, network drawer, and settings pages` `[COMPLETE]`
- [x] Build `frontend/pages/deck.js`, upgrade `frontend/pages/settings.js`, migrate `safeStorage` sync calls to `*Async`, add global hotkeys and encrypted backup export/import.
- [x] Gate: `node --test tests/frontend/*.test.mjs` + `scripts/check.ps1` + `[OWNER CHECKPOINT 1]`.

---

### Phase 2: UI Polish (`2.0a`–`2.0d`), Direct Muse Gateway, AI Workforce & Studio Queue `[COMPLETE]` (merged to `dev` at `2e4c50c`)

#### Entry Remediation (`task/deck-viewport-and-ui-polish`)

##### Sub-Phase 2.0a — `fix(deck): guard blocked viewport, add pickers, and fix state ux` `[COMPLETE]`
- [x] Guard blocked viewport (`P1-01`): skip creating/attaching `WebContentsView` when `!routeOpen`, set `#07080a` background, detach and show dark retry card on main-frame `did-fail-load`, clear `activeAccountId` when sleeping blocked account without view.
- [x] Add native OS `.conf`/SSH key file pickers (`electron/src/network/filePicker.ts`, zero path leakage) and on-demand `installXrayBinary` with pinned SHA-256 verification and Settings `Install Xray` action (`P1-04` picker slice).
- [x] Fix Pin/Sleep active states (`.btn--ghost.is-active`, `aria-pressed`, icon swap, `.is-sleeping`) and `Blocked` (`badge--err`) badge (`P1-03`, `P1-11`).
- [x] Preserve `#deckSearchInput` focus via `#deckListRegion` patching and protect dirty Settings edits via `patchSettingsLiveStatus` (`P1-08`, `P1-09`); ignore `electron/resources/tools/*` in `.gitignore` (`P1-13`).
- [x] Gate: `scripts/check.ps1` (`91/91` core, `5/5` frontend) + headless CDP smoke `[CDP_SMOKE_20A_OK]`.

##### Sub-Phase 2.0b — `feat(ui): port rj custom components, tabbed settings, and motion` `[COMPLETE]`
- [x] Port RJ Suite `CustomSelect` (with overlay guard), `enhanceNumberStepper`, `.rj-switch`, `.rj-checkbox`, `.rj-segment-group`, dark scrollbars, centered top-tab Settings with debounced auto-save, structured modal tiers + focus trap, and micro-interactions (`P1-02`, `P1-04`, `P1-05`, `P1-06`, `P1-07`, `P1-10`, `P1-12`).
- [x] Gate: `node --test tests/frontend/*.test.mjs` (`6/6`) + `scripts/check.ps1` (`[CHECK_OK]`, `91/91` core, `6/6` frontend) + headless CDP smoke `[PASS]`.

##### Sub-Phase 2.0c — `fix(network): resolve startup, health, modal, and autosave races` `[COMPLETE]`
- [x] Harden startup orphan cleanup (`await cleanupOrphanSidecars` before IPC; preserve active ledger IDs/PIDs/config paths), early post-spawn sidecar registration, `AbortSignal` startup cancellation, and async `taskkill` teardown (`P2R-01`, `P2R-06`).
- [x] Calibrate `PONG_STALE_TICKS` to `3` (15 s interval), add single-flight generation/sidecar-locked `checkHealth()` with exit-IP emit, parallel `probeDirectIp()`, cold `probeThroughForwarder()` retries, `superseded: true` preemption, and pre-open `pinSessions()` (`P2R-02`, `P2R-05`, `P2R-07`, `P2R-08`).
- [x] Guard `DeckManager` `onPrepareSession` against closed routes / nav generation and surface rejections; re-attach active view on `did-finish-load` recovery; validate `resolveProfileSpec` before DB mutation; clean deleted profile refs (`P2R-08`, `P2R-12`).
- [x] Serialize `AsyncVault` mutations with a promise mutex and stale re-encrypt guard (`P2R-12`).
- [x] Add monotonic per-slice `fetchSeq` + microtask burst coalescing, pending live-patch flush on `overlayCount === 0`, live-subscribing Deck modals with busy button gating and `superseded` guards, LIFO modal `Escape` stack, `renderContent` throw cleanup, `navigateTo` modal close, Select A -> B overlay continuity, Deck list render fingerprinting, `Ctrl+1..9` route guard, and delta/pending-overlay Settings auto-save (`P2R-03`, `P2R-04`, `P2R-05`, `P2R-09`, `P2R-10`, `P2R-11`, `P2R-12`).
- [x] Gate: `scripts/check.ps1` (`96/96` core, `7/7` frontend, `[CHECK_OK]`) + headless Electron CDP smoke `[CDP_SMOKE_20C]`.

##### Sub-Phase 2.0d — `fix(ui): eliminate animation glitches and refine raycast visual craft` `[COMPLETE]`
- [x] Resolve `P2G-01`..`P2G-10` and `P2U-01`..`P2U-12` using the 3-skill playbook (`impeccable`, `emil-design-eng`, `web-design-guidelines`).
- [x] Gate: `scripts/check.ps1` (`96/96` core, `8/8` frontend, `[CHECK_OK]`) + live Electron CDP visual/contrast/motion sweep `[PASS]` -> awaiting `[OWNER CHECKPOINT 2.0]`.

#### Feature Branch (`task/direct-gateway-workforce-studio`)

#### Sub-Phase 2.1 — `fix(ui): calibrate cta tone, sleep select, folders, and modal footers` `[COMPLETE]` (`1daef0f`)
- [x] Recalibrated dark-mode CTA tokens (`.btn--primary` deep teal `#067a6e`/`#ffffff` `5.23:1`, `.btn--accent-soft` `rgba(7,145,131,0.16)`/`#2dd4bf` `8.68:1`) and updated `DESIGN.md` (`P2D-01`).
- [x] Converted Network Drawer top card to read-only telemetry with fallback disconnect only if active profile is missing; split `!activeAccount` into empty vs unselected states; hid default `[WG Global]` chips, flattened available sidecar badges to muted mono metadata, and stripped trailing ellipses from placeholders (`P2D-02`, `P2D-03`, `P2D-04`).
- [x] Separated `select` (`wake: false`) from explicit `wake` (`wake: true`) across `DeckManager`, `main.ts`, `preload.ts`, `ipc_bridge.js`, `app.js`, and `deck.js` so clicking a sleeping row shows `#vpWakeBtn` without waking or evicting views (`P2D-05`).
- [x] Added indented folder tree rail, `Ungrouped` divider, left teal active accent bar, and hover/focus-within reveal for compact `24x24` row/folder/project actions (`P2D-06`).
- [x] Added `renderFooterLeft`, `hideFooter`, `.rc-modal-footer--split`, `Enter` submit (non-textarea), and `panel.inert = true` on closing in `dialog_modal.js`; unified Drawer/Account Options/Decision Inbox footers, Settings `+ Add Profile` menu, compact `#tbInboxBtn`, and reduced-motion/fallback `is-tab-entering` cleanup (`P2D-07`).
- [x] Gate: `scripts/check.ps1` (`97/97` core, `9/9` frontend, `[CHECK_OK]`) + live headless Electron CDP sweep `[PASS]`.

#### Sub-Phase 2.2 — `feat(hud): streamline footer, fix live sync, and add launcher scripts` `[COMPLETE]` (`6751125`)
- [x] Replaced HUD fallbacks with `Route: Blocked` / `status-dot--err`, formatted concise `VPN:` labels without `(Connected)` and with exit IP tooltips via `formatHudRoute` / `formatRouteLabel`, renamed `Views: X/8` to `Awake: X/8` with LRU/pinned-overflow/detached tooltip, and hid `#hudStoragePill` when healthy (interactive button opening Settings `backup` tab when degraded) (`P2D-08`, `P2D-09`).
- [x] Always patched `#deckRouteCard` behind overlays via `patchDeckRouteCard` and scoped `onDeckChanged` refreshes with `shouldRefreshSettingsForReason` (`P2D-10`, `P2D-11`).
- [x] Added `emitUrlChange` dedup + `did-redirect-navigation`, `lastReportedUrls` dedup (cleared on `account:delete` & `backup:import`), `activeLoadGen`/`navGen`/`routeOpen` guards on `did-fail-load` and `did-start-navigation`, `getViewAccounting()` (`pinnedViews`, `detachedBlockedViews`; `MAX_ACTIVE_VIEWS = 8` retained, optional stepper deferred), and `account:update` fail-before-mutate `resolveProfileSpec` + router refresh on `routeProfileId` change (`P2D-12`, `P2D-13`).
- [x] Added pure Electron 45 / Node 22+ Windows launchers `scripts/dev.ps1` (`-CdpPort`/`-SkipBuildCheck`), `scripts/app.ps1`, and `scripts/app.bat` (115-byte CRLF ASCII, zero Python/FastAPI/8000, orphan `wireproxy`/`xray` check in `finally`) (`P2D-14`).
- [x] Gate: `scripts/check.ps1` (`100/100` core, `10/10` frontend, `[CHECK_OK]`), headless CDP smoke (`--remote-debugging-port=9222`) `[PASS]`, and launcher smoke (`scripts/dev.ps1 -CdpPort 9223 -SkipBuildCheck`) exit `0` (`U-04` live `muse.ai` SPA `wc.getURL()` deferred to `[OWNER CHECKPOINT 2]`).

#### Sub-Phase 2.3 — `feat(gateway): port noise xx protobuf channel and hidden light page` `[COMPLETE]` (`312b72f`)
- [x] Ported `proto.ts`, `noise.ts`, `vmState.ts`, `museChoices.ts`, `events.ts`, `upload.ts`, `profileFs.ts`, `client.ts`, `httpProtocol.ts`, zero-dep `bridge.ts`, `gatewayPage.ts` (bundled by `esbuild` via `scripts/build_gateway_page.mjs`), `httpChannel.ts` (`GatewayChannelManager`, fail-closed route guard), `workforce/profileScope.ts`, and `workforce/lease.ts` (`AccountLeaseCoordinator`); wired `gateway:probe`/`gateway:getState` IPC and lease cleanup into `main.ts`/`preload.ts`/`deckManager.ts`.
- [x] Gate: Offline `FakeHttpChannel` & `FakeMuseFs` suites pass 100% (`23/23` gateway, `123/123` core, `10/10` frontend, `[CHECK_OK]`) + headless CDP smoke `[PASS]` (`U-04` live `muse.ai` SPA `wc.getURL()` deferred to `[OWNER CHECKPOINT 2]`).

#### Sub-Phase 2.4 — `feat(workforce): add employees, snapshots, account swap, and tasks` `[COMPLETE]` (`fba4518`)
- [x] Bumped SQLite schema to v3 (`employees`, `employee_files`, `employee_snapshots`, `employee_swaps`, `employee_tasks`, `employee_task_turns`, `employee_task_events`).
- [x] Built `workforce/{blobs,zip,employeeRules,museFiles,employeeStore,employeeService,taskService}.ts` (`V-0001..` turns, idempotency, 30-snapshot retention, strict ZIP export/import, 7-step verified Account Swap with retry/`undoSwap`, autonomous cap of `6`) and wired `25` `workforce:*` IPC methods in `main.ts`/`preload.ts`.
- [x] Gate: `node --test tests/core/employee_service.test.mjs tests/core/employee_swap.test.mjs tests/core/task_service.test.mjs` (`15/15`), `scripts/check.ps1` (`138/138` core, `10/10` frontend, `[CHECK_OK]`), CDP smoke `[PASS]`.

#### Sub-Phase 2.5 — `feat(studio): add image 2 and video 2 queue, batches, chains, library` `[COMPLETE]` (`1f05728`)
- [x] Bumped SQLite schema to v4 (`batches`, `jobs`, `attempts`, `refs`, `remote_sources`, `assets`, `extend_chains`, `muse_conversations`) and added shared `runInTransaction` SAVEPOINT helper in `storage/db.ts`.
- [x] Built `workforce/{studioRules,studioMedia,imageFitElectron,studioStore,studioCoordinator}.ts` (Image 2 / Video 2 queue, image fit <= 2 MiB, chunked `file_ref` uploads, no-ack reconcile, batches, cumulative video extend chains, OS Trash, local library with `RISKY_EXT` guard), replaced `TaskService` host stubs in `main.ts`, and wired `42` `studio:*` IPC methods & `'rjmm:studioChanged'`.
- [x] Gate: `node --test tests/core/studio_coordinator.test.mjs` (`7/7`), `scripts/check.ps1` (`145/145` core, `10/10` frontend, `[CHECK_OK]`), CDP smoke `[PASS]`.

#### Sub-Phase 2.6 — `feat(ui): build workforce and studio vanilla esm pages` `[COMPLETE]` (`8432a98`)
- [x] Added safe read-only `app://rjmm/__media/{thumb,asset}/<id>` route in `electron/src/main.ts` with traversal guard, `dataDirPath` containment, safe media MIME whitelist, `no-store`, and `nosniff`.
- [x] Added `Workforce` and `Studio` routes to the progressive left rail, idle-hidden `#hudQueuePill` in the HUD footer, Lucide icons, `gatewayApi`/`workforceApi`/`studioApi` wrappers in `ipc_bridge.js`, and built `frontend/pages/{workforce,studio}.js` plus Raycast Dark Precision styles.
- [x] Gate: `node --test tests/frontend/*.test.mjs` (`12/12`), `scripts/check.ps1` (`145/145` core, `12/12` frontend, `127` emoji-scan files, `[CHECK_OK]`), headless CDP smoke (`--remote-debugging-port=9226`) `[PASS]`.

#### Sub-Phase 2.7 — `fix(workforce): harden leases, auto-connect, errors, and launcher` `[COMPLETE]` (`a090856`)
- [x] Added fail-closed opt-in startup auto-connect (`electron/src/network/autoConnect.ts`, `auto_connect_route` + `last_global_profile_id`, `#setAutoConnectRoute` switch in Settings Network tab) gated after `cleanupOrphanSidecars()` and cleared on explicit Disconnect, matching delete, and `backup:import` (`P26B-01`).
- [x] Distinguished `proxy_error` route-blocked errors in `looseReady()` and disabled/tagged blocked accounts in Workforce Create & Swap pickers (`P26B-02`).
- [x] Wired shared channel refcount (`GatewayChannelManager.useChannel`, `StudioCoordinator.useChannel`, idle-unload deferral) and `EmployeeHost.holdEmployee` across `createFromAccount`, `previewSwap`, `doSync` (skipped when `inSwap`), `writeFile`, and `restore`; hardened `createFromAccount` (blobs pulled before `tx()` insert/account check, abort listener, `recover()` orphan blob sweep) (`P26B-03`, `P26B-04`).
- [x] Made `stopWorkforceServices()` / `initWorkforceServices()` async and awaited before SQLite mutation/close in `backup:import` and `before-quit`; closed gateway channels on route changes, added `withFetchSlot` abort cleanup, ticked `employeeService` on reconnect, wired `diskFree` (`statfs`), locked `prepareSession` mode lookup (`registerAccountSessionLocked`), and preferred graceful `win.close()` with 500ms `win.destroy()` fallback (`P26B-05`, `P26B-06`).
- [x] Added `EmployeeService.readFileOptional` returning `{ exists: false, path, size: 0, sha256: null, contentBase64: '' }` for missing files via `workforce:readEmployeeFile` and aligned new-skill writes to `workspace/custom-skills/${slug}/SKILL.md` (`P26B-07`, `P26B-08`).
- [x] Extracted `scripts/lib_launcher.ps1` (`Test-ElectronBuildStale`, `Invoke-ElectronBuild`, `Invoke-OrphanSidecarCheck`, `Start-ElectronDirect`), updated `scripts/{app.ps1,dev.ps1}` to launch `electron.exe` directly without inner `pnpm ... dev`, and updated `scripts/app.bat` to forward `%*` and end with `exit /b %ERRORLEVEL%` (`P26B-09`, `P26B-10`).
- [x] Gate: `scripts/check.ps1` (`158/158` core, `14/14` frontend, `130` emoji-scan files, `[CHECK_OK]`), launcher parse/CRLF/ASCII checks `[PASS]`, headless Electron CDP smoke (`--remote-debugging-port=9227`) `[PASS]`.

#### Sub-Phase 2.8 — `fix(ui): polish deck rows, centered studio, workforce, and controls` `[COMPLETE]` (`79c7469`)
- [x] Added shared `formatIpcError(err)` in `frontend/services/ipc_bridge.js` (applied across `app.js`, `settings.js`, `deck.js`, `studio.js`, `workforce.js`, `dialog_modal.js`), shared `makeSwitchControl(id, checked, opts)` in `custom_controls.js`, modal `submittingLabel` + `.rc-btn-spinner` in `dialog_modal.js`, `ICONS.eye`/`ICONS.loader` in `icons.js`, and `state.workforceDrafts` in `state.js` (`P26U-05`, `P26U-08`, `P26U-09`, `P26U-12`).
- [x] Polished Deck rows to elevated compact single-row cards (`[dot] [name] [pin] [status badge] [hover chevron-v trigger]`) with fixed `setModalOverlayDelta`-guarded `.deck-row-popover` menu and unified `accountStatusMeta` casing/dot tone (`P26U-01`, `P26U-02`).
- [x] Removed duplicate `"Studio"` heading, centered `.studio-topbar` tabs, added `.rj-select` + `resize: none` textareas, wired `syncStepper(planVal)` on `planType` change, captured `modalBodyRef` in Batch Builder, added `.txt`/`.csv` Batch file picker, drag-drop ref zone, `1 MP4 / 50 images` & `Ctrl+Enter` hints, balanced `.studio-empty-card`, server-side `queryJobs` pagination, and fingerprinted DOM patching preserving `.studio-progress-fill` transitions (`P26U-03`, `P26U-04`, `P26U-05`).
- [x] Completed Workforce `.rj-select`/`.rj-switch` parity, wrapping `.wf-header-actions` (`Swap`/`Attach`/`Export`), scrollable `.wf-tabs` (`Identity`/`Soul`/`Memory`), `Skills` vs `Files / Memory Logs` (collapsed daily `memory/*.md` + read-only `View` for `config/*`), Delete placeholder `'Type name to confirm'` + exact-match button lock, Adopt/Swap/Sync spinners, amber `Unbound` badge + `Attach`/`Attach Account` + disabled `Sync` tooltip, bordered `#wfImportZipBtn`, `Up to date (N files)` phrasing, pane fingerprints, dirty draft persistence across route switches, dirty `Reload` confirmation, `detail.files`-gated `ensureMarkdownLoaded`, blocked-only picker placeholder + disabled `#wfPreviewSwapBtn`, and `P2D-04` placeholder ellipsis cleanup (`P26U-05`..`P26U-12`).
- [x] Gate: Updated `tests/frontend/{deck_and_settings,workforce_and_studio}.test.mjs` (`16/16` frontend, `158/158` core, `130` emoji-scan files, `scripts/check.ps1` `[CHECK_OK]`), live Electron CDP verification at `1280x800` & `960x720` `[PASS]` (0 errors, 0 overflow/clipping, 0 stray processes), and `web-design-guidelines`/`emil-design-eng`/`impeccable` sweep `[PASS]`.

#### Post-`2.8` Sync — `dc5b482` & `9270a5b` (`feat(ui): adopt workbench density, portal select, pagination, tooltips`) `[COMPLETE]`
- [x] Enabled `mediaWhenStaffed: true` in `electron/src/main.ts` (`dc5b482`) so idle staffed accounts join `Auto` Image/Video rotation (busy employees excluded) and added opt-in `studioSoundEnabled` persistence.
- [x] Adopted RJ Suite UI primitives: viewport-fixed `CustomSelect` portal (`.is-viewport-overlay`, `z-index: 260`, arrow `.is-highlighted`, scroll/resize close), docked `36px` `pagination.js` (`.rc-ac-pagination`, Library List/Grid toggle + `Shift+Click` range select), global `#rcTooltip.rc-tooltip` portal (skipping `[data-tooltip]` & open `.rj-select-trigger`), `sound.js` chime + `#setStudioSoundEnabled`, `2px` rail pill + pure-CSS rail `[data-tooltip]`, `--text-body: #cdcdcd`, monochrome active tabs, muted autosave pill, `flex-shrink: 0` chrome strips, merged slim Workforce `.wf-topbar` + unified `.wf-composer`, full-height `.studio-body--composer` w/ 1-row compact toggles, `Auto (N ready)` + `.studio-inline-alert`, and `.is-settled` dimming.
- [x] Gate: `scripts/check.ps1` (`159/159` core, `19/19` frontend, `133` emoji-scan files, `[CHECK_OK]`) + live Electron CDP verification (`--remote-debugging-port=9229`, `1280x800` & `960x720`, 0 errors/overflow/clipping, 0 stray processes) `[PASS]`.

#### Checkpoint 2 Remediation — `31cbf45` & `3b8a78c` (`fix(ui): merge studio queue, fix tooltips, ref overflow, and inbox`) `[COMPLETE]`
- [x] Added raw `a.path` fallback in `getAssetThumbPath` for `.webp` images when Electron `nativeImage` returns empty, expanded `REPLY_POLICY_RE` to classify safety-check refusals and country/region restrictions as non-retryable `CONTENT_REFUSED`, and persisted `resultText` + reply snippets on no-media replies (`31cbf45`).
- [x] Merged Studio's `Queue` tab into Composer's right column (`4` tabs: `Composer`, `Batches`, `Chains`, `Library`; legacy `queue` normalizes to `composer`; `#hudQueuePill` routes to `composer` + `studioQueueFilter`), added `.status-dot-badge` & `.row-border-glow` running rows across Queue and 2-column Batches (removing linear progress bars, adding bordered `Export CSV` and `#studioBatchRefHint`), fixed Reference chip overflow, and added Library/Job Details in-app Lightbox preview + `Muse Reply` (`3b8a78c`).
- [x] Hardened `tooltip.js` (`:focus-visible`-only keyboard trigger, ancestor `title` `stashedNodes`, `[aria-expanded="true"]` & disabled suppression with `[data-tooltip-disabled]` opt-in), removed redundant `title` attributes across `CustomSelect`/Deck/Workforce/Studio, and upgraded Decision Inbox (active account name on switch, quiet warned notice, live `#inboxTrustRegion` chips, one-click `Trust Site` on non-checkout cards) (`3b8a78c`).
- [x] Gate: `scripts/check.ps1` (`160/160` core, `21/21` frontend, `134` emoji-scan files, `[CHECK_OK]`) + live Electron CDP verification (`--remote-debugging-port=9230`, `1280x800` & `960x720`, real `.webp` thumb & lightbox verified, 0 errors/overflow/stray processes) `[PASS]`.

#### Studio Queue & Batches UX Polish — `feat(studio): compact queue chevron menu, job delete, batch accordion` (`4a04a38`) `[COMPLETE]`
- [x] Implemented safe transactional `StudioStore.{deleteJob,clearFinishedJobs,deleteBatch}`, `StudioCoordinator.{deleteJob,clearFinishedJobs,deleteBatch}`, and `studio:{deleteJob,clearFinishedJobs,deleteBatch}` IPC (`45` Studio methods) preserving all Library `assets` rows (detaching `assets.batch_id = NULL` on batch delete) and disk media files.
- [x] Added conditional `#studioClearFinishedBtn` (`Clear Finished` confirm modal), compact 1-line Queue rows (`createQueueRow`/`patchQueueRow`, `.studio-job-prompt` `title` only when `> 48` chars, `.studio-job-err`, `.status-dot-badge` + `.studio-row-menu-btn` opening viewport-fixed `#studioRowMenu.studio-row-menu` on `document.body` with contextual actions & `.is-danger` `Delete`).
- [x] Upgraded Batches to an expandable accordion (`expandedBatchIds` surviving live snapshots, clickable `.studio-batch-head` + `.studio-batch-chevron-btn`, single concise primary action, `.studio-batch-menu-btn` popover incl. `Delete Batch`, and `.studio-batch-body`/`.studio-batch-jobs` rendering indented child rows via `queryJobs({ batchId })` while preserving `.is-running` + `.row-border-glow`).
- [x] Gate: `scripts/check.ps1` (`163/163` core incl. `12/12` `studio_coordinator.test.mjs`, `22/22` frontend incl. `7/7` `workforce_and_studio.test.mjs`, `134` emoji-scan files, `[CHECK_OK]`) + live Electron CDP verification (`--remote-debugging-port=9230`, `1280x800` & `960x720`, `[CDP_UX_VERIFY_OK]`, 3 screenshots verified, 0 errors/overflow/stray processes) `[PASS]` -> Phase 2 merged `--no-ff` to `dev` at `2e4c50c`.

---

### Phase 3: Agent API, Muse Code Proxy & Analytics (`task/agent-api-proxy-analytics`) `[COMPLETE]` (merged to `dev` at `0e9f401`)

#### Sub-Phase 3.1 — `feat(api): add hardened rest v1, stateless mcp 33 tools, and oauth 2.1` (`17b4e68`) `[COMPLETE]`
- [x] Bumped SQLite schema to v5 (`api_keys`, `api_requests`, `api_replies`, `oauth_clients`, `oauth_codes`, `oauth_tokens`, `oauth_consents`) and added zero-dep Agent API stack under `electron/src/api/{types,store,service,openapi,mcp,oauth,tunnel,server,controller}.ts` (35 REST `/v1` routes in exact 1:1 parity with `openApiDocument`, 33 stateless Streamable HTTP MCP tools across `2026-07-28` and legacy `2025-11-25`/`06-18`/`03-26`, pure-Node ES256 OAuth 2.1 with PKCE S256, 6-digit pairing gate, opt-in `staff` scope, and refresh reuse family revocation, plus pinned SHA-256 on-demand `cloudflared` tunnel manager).
- [x] Wired `ApiController` into `electron/src/main.ts` (`initWorkforceServices`/`stopWorkforceServices`, 13 `api:*` IPC handlers, `'rjmm:apiChanged'` push) and `electron/src/preload.ts` (`window.rjMusmul.api`), keeping the server off by default on boot and secrets in `AsyncVault`.
- [x] Built standalone zero-dep Node 22+ CLI `cli/rjmusmul.mjs` (15 REST `/v1` commands, `--url`, `--token`, `--json`, `--help`).
- [x] Landed Phase 3 hardening items `F-01` (case-insensitive Windows `isPathInsideDir` containment on `app://rjmm/__media/*` + `rerootLibraryAssetPath` portability in `StudioCoordinator` & `StudioStore`) and `F-02` (`StudioCoordinator.saveBatchDraft` input validation returning `StudioCommandError('validation')`).
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`: `147` emoji-scan files / `0` emoji, `VERSION_OK 0.1.0-dev.0`, Electron `tsc` + `esbuild` build, `175/175` core tests incl. `api_openapi_and_routes`, `api_mcp_and_scopes`, `api_oauth_and_tunnel`, `22/22` frontend tests); `electron/src/preload-muse.ts` untouched.

#### Sub-Phase 3.2 — `feat(proxy): implement muse code hot-switch proxy and usage analytics` (`416533f`) `[COMPLETE]`
- [x] Bumped SQLite schema to v6 (`muse_code_providers`, `usage_daily` + `idx_usage_daily_date`, `usage_hourly` + `idx_usage_hourly_ts`) and updated `tests/core/storage.test.mjs` (`7/7`).
- [x] Implemented `electron/src/addons/{museCodeConfig,museCodeProxy,usageTracker}.ts` (7 English presets, atomic `settings.json` + one-time `.rjmusmul.bak`, loopback `:18421/v1` hot-switch proxy off by default with Origin/Host `403` and zero CORS, optional SHA-256/`timingSafeEqual` local bearer token `R-04`, 16 MiB caps, `stream_options` auto-inject + 400 retry, SSE + JSON BYOK token tracking, SQLite daily/hourly usage ledger with 365d/168h pruning, RFC 4180 CSV & JSON exports, and scoped resets).
- [x] Implemented `F-03` bounded shutdown teardown (`electron/src/lifecycle/teardown.ts`) and wired `app.on('before-quit')`, `MuseCodeController`, and `UsageTracker` into `electron/src/main.ts` and `electron/src/preload.ts` (`9` `museCode:*` + `5` `usage:*` IPC handlers and `'rjmm:museCodeChanged'`/`'rjmm:usageChanged'` push channels).
- [x] Gate: `node --test tests/core/muse_code_proxy.test.mjs tests/core/usage_tracker.test.mjs` (`4/4` + `8/8`), `scripts/check.ps1` (`[CHECK_OK]`: `153` emoji-scan files / `0` emoji, `VERSION_OK 0.1.0-dev.0`, Electron `tsc` + `esbuild` build, `187/187` core tests, `22/22` frontend tests); `electron/src/preload-muse.ts` untouched.

#### Sub-Phase 3.3 — `feat(ui): build connect, api keys, proxy presets, and analytics` (`ac40b29`) `[COMPLETE]`
- [x] Added `Connect` (`Alt+4`) route to the progressive left rail (`frontend/index.html`, `frontend/router.js`, `frontend/app.js`, `frontend/state.js`, `frontend/components/icons.js`) and wrapped `connectApi`, `museCodeApi`, `usageApi`, and `'rjmm:{api,museCode,usage}Changed'` push channels in `frontend/services/ipc_bridge.js`.
- [x] Built 3-tab `frontend/pages/connect.js` + `frontend/styles/pages.css` (`Agent API` server/keys/one-time token/OAuth 2.1 6-digit pairing/Tunnel/docked paginated requests, `Muse Code Proxy` 7 presets/provider CRUD+test+apply/proxy toggle + `R-04` local bearer auth, and `Usage Analytics` 24h/14d inline SVG stacked trend chart/CSV+JSON export/scoped reset + `diskFree` diagnostics).
- [x] Gate: `node --test tests/frontend/*.test.mjs` (`25/25`, incl. `3/3` `tests/frontend/connect.test.mjs`) + `scripts/check.ps1` (`[CHECK_OK]`, `187/187` core, `25/25` frontend, `155` emoji-scan files) + live headless Electron CDP smoke `[CDP_CONNECT_33_OK]`.

#### Sub-Phase 3.4 — `fix(deck): fix login flow, blank switch, f01 media, and quit hang` (`f5a0bc6`) `[COMPLETE]`
- [x] Fixed `RC-1` (`failedLoadGen` guard preventing Chromium error-document `did-finish-load` from re-attaching a blank failed view; `reloadEntryToTarget` uses `loadURL` after failed loads), `RC-2` (`isPersistableAccountUrl` blocking ephemeral OAuth/AYMH redirect hops from persisting to `accounts.last_url` and falling back stale DB URLs to `https://muse.ai/`), and `RC-3` (Chrome UA stripping, `window.opener`-preserving `{ action: 'allow' }` auth popups with `did-create-window` auto-close & `will-redirect`, expanded SSO/MFA hosts + `isMuseHost`).
- [x] Fixed `RC-4` (`activateSelf` `nextSliceSeq` guard, `onNavigationChange` on `did-finish-load`/`navigateBack`/`navigateForward` + `account:navigate` emits, Reload waiting on pending `onPrepareSession`, `DeckBoundsController` `setVisible`/`invalidate` repaint, `onRenderProcessGone` DB sleep update, and `onSwitchSignal` wiring) and `RC-5` (monotonic `overlaySeq` in `router.js`/`ipc_bridge.js`/`preload.ts`/`main.ts` and immediate `notifyClose()` in `dialog_modal.js`).
- [x] Fixed `F-03-LIVE` (`mainWindow.on('closed')` disposing hidden gateway/deck views and triggering `app.quit()`, `stopWorkforceServices({ fast: true })` calling `api.killNow()`, parallel `HybridNetworkRouter.shutdown()`, stray-window destroy on final exit) and `F-01-LIVE` (`isPathInsideDir` `realpathSync` symlink containment, `resolveAssetPath` preferring in-`libraryDir` reroot before fallback, `referenceFromAsset`/`readChatText`/`batchFromAssets` using `resolveAssetPath`, and `isPathInsideDir` on static `app://rjmm/` handler).
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`: `0` native emoji across 155 files, `189/189` core tests, `26/26` frontend tests) + live headless Electron CDP smoke `[CDP_SMOKE_34_OK]` (`exitCode: 0` in `65ms`, `0` console/page errors, `0` stray processes).

#### Sub-Phase 3.5 — `fix(connect): harden api, proxy streaming, csv export, and connect ui` (`944562d`) `[COMPLETE]`
- [x] Remediated Section `13.2` backend security & streaming items (`P3B-01`..`P3B-09`): CSV formula neutralization (`usageTracker.ts`), full-lifecycle streaming timeout & client-disconnect abort (`museCodeProxy.ts`), strict loopback `Host`/bound-port & `..` path-traversal rejection, model-preserving byte-capped 400 `stream_options` retry, `settings.json` re-sync on `updateProxyConfig` & `testProvider` vault-key guard, live `recordMuseTurn` in `main.ts`, IP rate-limited `/oauth/*` + ES256-verified `revoke()` + direct `getPendingConsent` + required `client_id`/`redirect_uri` in `exchangeCode`, signed-URL rate-limit + `failDelayMs` before ZIP build (`StaffApi.exportZip` `onVerified`), loopback-only tunnel/domain `Host` & forwarded-IP trust, `TunnelManager` download max-bytes cap + error hostname clear, `Connection: close` on oversized drain, aligned MCP rate buckets, and 50s `--wait` chunking in `cli/rjmusmul.mjs`.
- [x] Remediated Section `13.2` Connect UI items (`P3U-01`..`P3U-08`): `CustomSelect.refresh`, fingerprinted & focus-guarded live updates without redundant Vault IPC, `.rj-checkbox` & `.rj-stepper` port inputs, portal `CustomSelect` options, `queueMicrotask` one-time token modal handoff, clamped SVG stacked bars/`B` suffix/30d ticks/ARIA labels, `#navConnectBadge` + off-route OAuth pairing toast, `.badge--neutral`, busy button states + Enter submit, conditional cell tooltips, sidecar diagnostics, and `connectApiRequests` slice-seq guard.
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`: `0` native emoji across 155 files, `203/203` core tests, `29/29` frontend tests) + live headless Electron CDP smoke `[CDP_CONNECT_35_OK]` (`1280x800` & `960x720`, `0` console/page errors, `0` horizontal overflow, `exitCode: 0` in `82ms`, `0` stray processes).

#### Sub-Phase 3.6 — `feat(proxy): add live model fetch, param sanitizer, connect polish` (`e8a900c`) `[COMPLETE]`
- [x] Upgraded `museCodeConfig.ts` & `museCodeProxy.ts` (`M36-01`, `M36-02`, `C36-06`, `C36-07`): updated preset defaults (`anthropic/claude-sonnet-5.6`, `gemini-4-neon`, `gpt-5.4`, `deepseek-chat`), added 8th `ollama` preset (`127.0.0.1:11434/v1`, `authMode: none`), raised model list cap `200` -> `2000` with Gemini `models/` stripping and cached `modelMeta`, wired 3-layer `sanitizeChatPayload` (L1 metadata strip & `max_tokens`/`max_completion_tokens` remap, L2 OpenAI reasoning/Gemini/Anthropic/non-OpenRouter heuristics, L3 reactive 400/422 auto-sanitize retry up to 2 retries + bounded learning cache) and `forceProviderModel` (`muse_code_force_model`), silenced normal client-initiated disconnects from setting `lastError`, and ordered `applyProvider` to run `applyProviderAt` before committing active state.
- [x] Updated OAuth consent HTML and client-cap copy from Settings to Connect (`electron/src/api/oauth.ts`, `C36-08`) and added nearest-existing-parent `statfs` fallback in `electron/src/main.ts` so `studioSnapshot.diskFreeBytes` populates on fresh boot (`C36-03`).
- [x] Polished `frontend/pages/connect.js`, `frontend/styles/pages.css`, and `frontend/app.js` (`C36-01`..`C36-05`, `M36-01`): `.rc-settings-topbar` parity, `960px` `.connect-pane` w/ `is-tab-entering`, inline `Fetch Models` + latency/count badge + searchable `CustomSelect` + `Chat models only` filter + `saveProvider` metadata persistence + `Force active provider model` switch, `112x32` numeric port inputs w/ uniform Apply buttons, 4x2 Quick Presets grid, `CLI Actions` dropdown, `/v1/openapi.json` fix, live `studioSnapshot` `diskFree` badge mapping, horizontal `.connect-sidecars-strip` w/ `.status-dot`, zero `(R-04)`/`.badge--neutral`/`.rj-stepper`, pointerdown-safe `armFocusOutGuard`, and Connect-route provider refresh in `app.js`.
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`: `0` native emoji across 156 files, `209/209` core tests, `30/30` frontend tests) + live headless Electron CDP smoke `[CDP_CONNECT_36_OK]` (`--remote-debugging-port=9236`, `1280x800` & `960x720`, `0` console/page errors, `0` horizontal overflow, `Studio Disk Free` populated, `exitCode: 0` in `102ms`, `0` stray processes).

#### Sub-Phase 3.7 — `fix(core): harden backup vault, startup fallback, ipc guards, and deck` (`8034c57`) `[COMPLETE]`
- [x] `K37-01`: Added atomic `AsyncVault.mergeScoped(removeRefs, entries)` in `electron/src/storage/vault.ts` and switched `importBackupToDb` (`electron/src/storage/backup.ts`) to scoped profile-ref replacement so unrelated API/proxy vault keys (`muse_code_key:*`, `muse_code_proxy_token`, `api_signing_secret`, `api_oauth_jwk`) survive backup import.
- [x] `K37-02`: Added `resolveDeckDownloadDir` (`deckManager.ts` / `main.ts`) wrapping `app.getPath('downloads')` in `try/catch` with `path.join(dataDirPath, 'downloads')` fallback so missing OS Downloads paths never abort backend service boot.
- [x] `K37-03`: Added transactional `deleteAccountRecords(db, accountId)` (`db.ts` / `main.ts`) clearing dangling `project_chats.account_id = ''` on `account:delete`, and wrapped Deck saved-chat activation/navigation in `try/catch` error toasts (`frontend/pages/deck.js`).
- [x] `K37-04`: Synced persisted Chromium per-origin zoom (`clampZoomFactor(wc.getZoomFactor())`) into `entry.zoomFactor` on `did-finish-load` in `deckManager.ts` before emitting `onNavigationChange`.
- [x] `K37-05` & `K37-06`: Restricted Workforce `Undo Swap` strictly to failed un-undone swaps with `destSnapshotId` (`frontend/pages/workforce.js`) and added cold local `SNAPSHOT_REASON.detached` fallback preserving `syncError`/`syncErrorAt` on live backup failure during `employeeService.detach()`.
- [x] `K37-07` & `K37-08`: Hardened `studioCoordinator.exportBatchCsv` with CSV formula neutralization and `resolveAssetPath`, validated `resolveReview` resolution enum (`import` | `resend` | `dismiss`), and applied shared IPC validators (`requirePlainObject`, `requireString`, `requireNonEmptyString`, `optionalString`, `optionalNullableString`, `requireOneOf`, `normalizeParseBatchDefaults`) across `account:*`, `gateway:*`, and `studio:*` handlers in `main.ts`.
- [x] `K37-09`: Added explicit `RouteMachine` `'disconnect'` -> `'off'` transition in `routeGate.ts`/`hybridRouter.ts`, stripped `@rj-musmul/electron/` from Chrome UAs, made `organize:startNewSideChat` fail fast, added ended `staff-turn:` job cleanup on `taskService.remove()` + `TaskHost.deleteJob` wiring, scaled `CustomSelect` overlay `maxW` to viewport/trigger width, added `Alt+1..5` shortcuts row & Title Case `#hkActiveBadge` in Settings, raised `.studio-row-menu` `z-index` to `310`, and wrapped `pnpm` build in `scripts/check.ps1` with `$ErrorActionPreference = 'Continue'` + `$LASTEXITCODE` check.
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`: `0` native emoji across 156 files, `217/217` core tests, `32/32` frontend tests) + live headless Electron CDP smoke (`--remote-debugging-port=9237`, `1280x800` & `960x720`, `0` console/page errors, `0` horizontal overflow, `exitCode: 0` in `108ms`, `0` stray processes) -> Phase 3 merged `--no-ff` to `dev` at `0e9f401`.

---

### Phase 4: Gateway-Backed Group Chat & Mobile Relay (`task/group-chat-mobile-relay`) `[COMPLETE]` (awaiting `[OWNER CHECKPOINT 4]`)

#### Sub-Phase 4.1 — `feat(groupchat): build gateway-backed multi-account group chat engine` (`684af44`) `[COMPLETE]`
- [x] Bumped SQLite schema to v7 (`group_chats`, `group_chat_members`, `group_chat_messages`, zero secrets) and built pure-TS `electron/src/addons/groupChat.ts` (zero Electron imports, 4 modes `parallel`/`commander`/`review`/`a2a_relay` hops `1..6`, 4 English templates, quote-reply & ~12k transcript cap, `redactSensitiveText`, PNG magic-byte/32 MiB validator, busy guard, `AbortController` cancel, startup `interrupted` recovery, and Muse/OpenAI/strictly allowlisted CLI dispatchers with `shell: false`, sibling/PATH `node.exe` shim resolution, & `taskkill /T /F`).
- [x] Wired `10` `groupChat:*` IPC handlers, `rjmm:groupChatChanged`, bounded teardown `cancelAll()`, and `organize:renameFolder`/`renameProject` `requireNonEmptyString` + storage-ready guards into `electron/src/{main,preload}.ts`.
- [x] Built XSS-safe `frontend/services/{mermaid_lite,markdown_lite}.js` and 2-tab `frontend/pages/groupchat.js` (`Group Chat` | `Direct Chat`, 2x Retina redacted PNG share export, `@mention` ID helper, quote-reply, docked pagination, viewport-fixed `CustomSelect`, Direct Chat `studio.{createChatJob,pickChatAttachment,conversationView}`), added `Group Chat` (`Alt+6`) to the left rail and Settings `Alt+1..6`, and implemented `R1:F-14` Deck Folder/Project rename controls & modals in `frontend/pages/deck.js`.
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`: `0` native emoji across `162` files, `VERSION_OK 0.1.0-dev.0`, Electron `tsc` + `esbuild` build, `232/232` core tests incl. `15` `group_chat.test.mjs`, `37/37` frontend tests incl. `4` `groupchat.test.mjs` & `R1:F-14` rename tests) + live headless Electron CDP smoke `[CDP_SMOKE_41_OK]` (`1280x800` & `960x720`, `0` errors/overflow, `exitCode: 0` in `172ms`, `0` stray processes).

#### Sub-Phase 4.2 — `feat(relay): add e2ee mobile companion pwa relay and self-host worker` (`7ad3569`) `[COMPLETE]`
- [x] Bumped SQLite schema to v8 (`relay_pairings` storing SHA-256 token hashes only + `idx_relay_pairings_mode_active`) and verified `mobileRelay:*` vault secrets survive encrypted backup import via `AsyncVault.mergeScoped`.
- [x] Built pure-TS `electron/src/addons/qrCode.ts` (ISO/IEC 18004 byte mode, ECC M, auto versions 1-40, 8-mask penalty scoring, sanitized `<svg>`/`<rect>`/`<path>` SVG output) and `electron/src/addons/mobileRelay.ts` (off-by-default, `DEFAULT_RELAY_BASE_URL = ''`, zero third-party URLs, strict `normalizeRelayBaseUrl`, AES-256-GCM AAD `rjmm-relay-v1` `{v:1, iv, ct}`, 120s skew + `NonceLru` + 64 KiB cap, single-interface LAN server refusing `0.0.0.0`, Host `421`, no-CORS + `OPTIONS 405`, traversal-safe `/m/*` CSP static server, `POST /rpc` SHA-256/`timingSafeEqual` + 300ms delay + 60/60s pairing & 10/60s IP auth-fail `429`, Worker WS `Sec-WebSocket-Protocol` `['rjmm-relay-v1', 'auth.<hostToken>']` + backoff reconnect + multi-pairing key decryption, and 6 read-mostly RPCs).
- [x] Wired `9` `mobileRelay:*` IPC handlers, `rjmm:mobileRelayChanged`, and bounded teardown shutdown into `electron/src/{main,preload}.ts`; added Settings -> Network & Routing "Mobile Companion" card + Pair Device QR modal (`data:image/svg+xml;base64,...`) in `frontend/pages/settings.js` & `frontend/services/ipc_bridge.js`.
- [x] Built zero-build `frontend/mobile/` PWA (pure-JS NIST SP 800-38D AES-256-GCM fallback for plain HTTP LAN + WebCrypto in secure contexts, fragment parse/persist/`history.replaceState` scrub, `window.isSecureContext`-gated `sw.js`, 3s LAN polling + Worker WS) and self-host Cloudflare Worker Durable Object `relay-worker/` (`RelayRoom` with SHA-256 constant-time host auth via subprotocol, `rjmm-relay-v1` echo, 64 KiB/16 clients/180 per 10s, zero wildcard CORS, `/m/*` static routing).
- [x] Resolved all 6 Sub-Phase `4.1` audit findings (Direct Chat `createChatJob` detail-object ID extraction, `job:<id>` -> `conversationId` promotion, existing-conversation `accountPref` binding, `@mention` boundary + longest-alias matching, live candidate refresh on route/deck/provider events, and backend `redactSensitiveText` PEM/JWT parity).
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`: `0` native emoji across `174` files, `VERSION_OK 0.1.0-dev.0`, Electron `tsc` + `esbuild` build, `241/241` core tests incl. `9` `mobile_relay.test.mjs`, `43/43` frontend tests incl. `4` `mobile_relay.test.mjs`) + live headless Electron CDP & LAN loopback smoke (`--remote-debugging-port=9238`, `1280x800` & `960x720`, `0` errors/overflow, `exitCode: 0` in `226ms`, `0` stray processes) -> awaiting `[OWNER CHECKPOINT 4]` before Phase 5.

#### Sub-Phase 4.3 — `fix(core): isolate chat origins and harden mobile relay security` (`f6b53fa`) `[COMPLETE]`
- [x] `P4B-01`: Tag job origins (`studio | direct_chat | group_chat | workforce`), filter Direct Chat & Studio Queue strictly, protect Direct Chat from `clearFinishedJobs`, and decouple Direct Chat thread queries from Studio's 100-row queue window.
- [x] `P4B-02`: Call `stopLanServer()` before setting `lanError` in `mobileRelay.ts` so invalid bind host error is preserved.
- [x] `P4B-03`: Add `"/"` to `run_worker_first`, emit strict CSP from `worker.js`, restrict `#host=` allowlist in `transport.js`, validate `/ws` `Origin`, and add optional `RELAY_SECRET` gate.
- [x] `P4B-04`: Reset `mobile_relay_enabled='0'` and clear stale `room_id` on encrypted backup import in `backup.ts`.
- [x] `P4B-05`: Add `redirect: 'error'` on `testWorker()` and `createOpenAiMemberDispatcher()`, plus `64 KB` body cap on `testWorker()`.
- [x] `P4B-06`: Serialize `MobileRelayService` lifecycle via `opQueue` + `disposed` flag, cache active room symmetric key in memory, throttle consecutive decrypt failures, and rotate room on revoke.
- [x] `P4B-07`: Add `#t=...&k=...` fragment and `auth.<hostToken>` patterns to redaction regexes in `groupChat.ts` and `markdown_lite.js`.
- [x] `P4B-08`: Throw explicit error on `renameProject()` when `changes === 0`, and prune `group_chat_members` on `account:delete`.
- [x] `P4B-09`: Split chained Mermaid edges (`A --> B --> C`) sequentially in `mermaid_lite.js`.
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`, `0` emoji / `176` files, `VERSION_OK 0.1.0-dev.0`, `tsc` + `esbuild` `64070` bytes, `249/249` core, `46/46` frontend).

#### Sub-Phase 4.4 — `fix(mobile): eliminate pwa polling wipe and polish mobile relay ux` (`d83e093`) `[COMPLETE]`
- [x] `P4M-01`: Mount Mobile PWA chrome & composer once and patch only status/list/thread DOM regions on 3s polling.
- [x] `P4M-02`: Attach `hashchange` listener in `frontend/mobile/app.js` to re-run `consumeUrlPairing()` and scrub `location.hash`.
- [x] `P4M-03`: Add loopback QR warning, gate Pair Device & LAN option when Relay is OFF, add form gap, defer QR `src`, clear default device name, and trim duplicate `LAN - ` prefix.
- [x] `P4M-04`: Wrap `Revoke` in confirm modal (noting Worker room rotation), validate port inline with `.field-error` + `aria-invalid`, preserve draft/clear stale hint on `Apply`, style `Test` errors, serialize saves, and add loading state.
- [x] `P4M-05`: Surface `Mobile Relay` as a dedicated tab in Connect (removing Settings card), combine `Bind Interface` + compact `LAN Port` on one row, collapse Worker URL behind toggle when off, and trim repetitive copy.
- [x] `P4M-06`: Pending/running assistant labels, `>=44px` tap targets, focus/a11y fixes, manifest icon dimensions (`256x256`), offline `.woff2` fonts (Worker allowlist + `sw.js` v2, unused `favicon.ico` removed), `"Musmul"` branding, remove raw enums/duplicate Ping, add `Re-pair` CTA, and WCAG AA revoked opacity.
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`, `0` emoji / `176` files, `VERSION_OK 0.1.0-dev.0`, `tsc` + `esbuild` `64070` bytes, `249/249` core, `48/48` frontend).

#### Sub-Phase 4.5 — `fix(ui): polish groupchat modals, portals, a11y, and spatial layout` (`314248a`) `[COMPLETE]`
- [x] `P4U-01`: Fix `New Group Chat` modal focus scroll (`preventScroll: true`) & visible inline `.field-error` (`aria-invalid`, `scrollIntoView`, `errorInView=true`), compact 1-row template chips, paired top row, 3-col OpenAI member fields, zero scroll (`431/431`), sync `maxlength` + duplicate warning.
- [x] `P4U-02`: Fix docked pagination collision/visibility (`compact`, `hideSinglePage`), Settings dock `CustomSelect` portal (`.rc-settings-scroll` + `overlay: true`), Deck empty folders (`F-04`), Edit Group `.get()` abort (`F-08`), `.badge--info` (`F-14`), and Deck rename single inline error (`F-18`).
- [x] `P4U-03`: `DESIGN.md` polish (`.field-textarea` Inter + `--mono`, hairline card borders, `.btn--danger-quiet`, `.badge--accent`, Title Case badges), toast lift (`bottom: 108px`) clear of `#gcSendBtn`, contiguous rail hotkeys (`Alt+1..5` + `Alt+6`/`Ctrl+,`), `GC_ICONS` moved to `icons.js`, `"Musmul"` PNG watermark, zero em dashes in `app.js`, strip `'U-02 [UNVERIFIED]:'`, `'Disk: Low'`, a11y/keyboard/nesting fixes, and Connect port inline error.
- [x] `P4U-04`: Trim duplicate placeholders/actions, lift `.gc-stage-title` cap, compact `Add Provider` modal, conditional `Per-Account Profile`, flatten `.connect-rows`, `.studio-account-repeat-row`, 2-col short fields in Settings Privacy / Add SSH / Create API Key, and hide HUD `Awake: 0/8` when `0`.
- [x] Gate: `scripts/check.ps1` (`[CHECK_OK]`, `0` emoji / `176` files, `VERSION_OK 0.1.0-dev.0`, `tsc` + `esbuild` `64070` bytes, `249/249` core, `51/51` frontend) + live CDP sweep (`1280x800`, `960x720`, `390x844`, `exitCode: 0` in `177ms`, `0` orphans).

#### Sub-Phase 4.6 — `fix(core): protect workforce jobs, harden shell/relay, and fix pwa badge` *(pending)* `[COMPLETE]`
- [x] `4.6-A` Gate Blockers (`M-01`..`M-03`): Excluded `'workforce'` from `StudioStore.clearFinishedJobs()`, gated user `StudioCoordinator.deleteJob()` (`{ allowWorkforce: true }` for `TaskService.remove()` only) & hid Studio row Delete for workforce task turns (`M-01`); added `app.requestSingleInstanceLock()` before `whenReady()`/`initStorage()`/`cleanupOrphanSidecars()` with `RJ_MUSMUL_DATA_DIR`-isolated lock & `second-instance` window focus (`M-02`); embedded pinned Windows exe SHA-256 digests (`wireproxy.exe`, `xray.exe`) via `getPinnedSidecarExeSha256()`/`expectedSha256ByKind` with fail-closed `resolveAndVerify()` & `deleteOnMismatch: true` for `localToolsDir` (`M-03`).
- [x] `4.6-B` Security & Data Integrity (`M-05`..`M-07`, `M-09`..`M-18`, `M-20`..`M-21`, `M-23`, `M-55`..`M-59`, `M-63`): Dialog-only `<=16 MiB` backup IPC (`M-05`); `handleTrustedIpc()` across all 177 IPC handlers (`M-06`); `fallbackOrigin`-only `#host=` check in Mobile PWA (`M-07`); `try/finally` backup import + preserved local settings + removed-account reconciliation (`M-09`); `clearStorageData()`/`clearCache()` on `account:delete` (`M-10`); `R-03` `holdForDeck()` + `#deckLeaseBanner` (`M-11`); single-flight hidden gateway open (`M-12`); `ReverifyTracker` `'drop'` + real `xray`/`ssh` TCP probes (`M-13`); frozen `preload-muse.ts` isolation w/ zero `localStorage` override & 15-host `IN_APP_HOSTS` parity (`M-14`, `M-55`); bounded IPC/base64 validators (`M-15`); clear vaulted key on provider `baseUrl` origin change (`M-16`); `redirect: 'error'` (`M-17`); 4 MiB bounded `testProvider` stream (`M-18`); per-IP/global `authfail` buckets + `maxRequestsPerSocket` + `Connection: close` (`M-20`); canonical 10-rule secret redaction parity (`M-21`); end-to-end optional `RELAY_SECRET` (`workerSecret` / `&s=` / `secret.<value>`, `M-23`); CSV leading-whitespace guard (`M-56`); MCP `Object.hasOwn` + pre-validation rate charge (`M-57`, `M-58`); `create` bucket on `GET /oauth/authorize` (`M-59`); last-device-only Worker revoke room rotation (`M-63`).
- [x] `4.6-C` Functional, Modal & Mobile PWA (`M-08`, `M-24`..`M-30`, `M-32`..`M-41`, `M-43`..`M-45`, `M-60`..`M-62`): Studio cancel states + `cancelChain` `finally` release (`M-24`); `AbortSignal` in `ElectronHttpChannel.connect()` (`M-25`); per-stream NDJSON `TextDecoder` (`M-26`); stacked-modal `isTopmost()` Tab guard + async opener guards + sticky `openFormModal` error banner (`M-08`, `M-43`); modal-aware global hotkeys (`M-44`); Workforce/Studio input `aria-label`s (`M-45`); Group Chat `MAX_GROUP_MEMBERS=24`/dup/`"all"`/`maxlength=160` (`M-27`), readiness-gated Send + `job:` lock + `refreshDirectJobs` (`M-28`), near-bottom scroll + keyed patching + scoped `aria-live` (`M-38`), `conversationView` rev gate (`M-39`), `aria-describedby` (`M-40`), compact 2x2 zero-clip zero-scroll template chips + Edit overwrite confirm (`M-61`), single-member copy (`M-62`); Settings autosave `dirtyKeys` snapshot (`M-29`) & `openManualProxyModal` `overlay: true` (`M-30`); Connect `Rotate Token`/`Clear Token` danger confirm modals, `workerDraftDirty` Enable block, deduped `portInput` (`M-32..M-35`); Mobile PWA `[hidden] { display: none !important; }` + `.m-badge[hidden]` + `.m-thread-title` ellipsis (`M-36`), in-place list patching + monotonic `refreshSeq` (`M-37`), IME `isComposing` guards (`M-41`), `'Desktop Musmul host is offline.'` (`M-60`).
- [x] `4.6-D` Docs Backfill & Verification (`M-52`, `M-64`..`M-67`): Fixed `relay-worker/README.md:28` & `directConnection.ts:3`, backfilled `4.5` `314248a`, updated `DECISIONS.md` `(formerly 4.3)` & `S-02`/`S-03`, synced `CURRENT_STATE.md`/`ARCHITECTURE.md`/`HANDOFF.md` (`Alt+5`/`Alt+6`/`Ctrl+,`, 4-tab Connect, Schema v9, `U-04` packaged fuses).
- [x] Gate: Direct `scripts/check.ps1` exit `0` (`[CHECK_OK]`, `0` emoji / `177` files, `VERSION_OK 0.1.0-dev.0`, `tsc` + `esbuild` `64773` bytes, `276/276` core, `57/57` frontend) + live Stage 2 CDP + probe gate `[STAGE2_CDP_GATE_OK]` (`M-01`, `M-02`, `M-07`, `M-36`, `M-61` `415/415` zero scroll & 4 unclipped chips at `1280x800`/`960x720`, `0` errors/overflow, `exitCode: 0` in `243ms`, `0` orphans) -> `[OWNER CHECKPOINT 4]`.

#### Supabase Room (formerly 4.3) — `[DEFERRED -> 0.2.x+]` `feat(room): integrate optional supabase room and broadcast client` `[DEFERRED]`
- [ ] Deferred per `ADR-004` (`D-4`).

---

### Phase 5: Packaging, Hardening & `0.1.0` Release (`task/packaging-hardening-release`) `[PLANNED]`

#### Sub-Phase 5.1 — `build(packaging): configure nsis, portable, fuses gate, and cdp smoke` `[PLANNED]`
- [ ] Add `electron/build/installer.nsh`, `scripts/build.ps1`, `scripts/cdp_smoke.mjs`, pre-bundle `wireproxy.exe` (ISC), verify `scripts/verify_electron_fuses.mjs` `[FUSES_OK]`, and bump `0.1.0`.
- [ ] Gate: Full `scripts/check.ps1` + `scripts/build.ps1` + CDP smoke + `[OWNER CHECKPOINT 5]`.
