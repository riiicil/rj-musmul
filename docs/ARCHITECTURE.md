# Architecture Specification — RJ Musmul

## 1. System Overview

**RJ Musmul** (`0.1.0`) is a local-first, hardened Windows desktop workstation for managing isolated Meta Muse (`muse.ai`) accounts, fail-closed VPN/proxy routing, direct protocol automation, AI workforce workflows, Studio media generation, REST/MCP automation, and gateway-backed group chat. It runs on **Electron 45 (Hardened) + Pure TypeScript / Node 22+ Core (zero Python sidecar) + Zero-Build Vanilla HTML/`@layer` CSS/ES Modules (`frontend/`)** styled with **Raycast Dark Precision** ([`DESIGN.md`](../DESIGN.md), RJ Suite teal `#079183`/`#14b8a6` interactive accent, offline bundled `Inter ss03`, `JetBrains Mono`, and `Plus Jakarta Sans`).

```mermaid
flowchart LR
  subgraph Shell["Electron 45 Hardened Main Window (app://rjmm/)"]
    Main["electron/src/main.ts (protocol, tray, IPC, teardown)"]
    Preload["electron/src/preload.ts (contextBridge window.rjMusmul)"]
    UI["Zero-Build Vanilla ESM UI (6 Routes, 5-Tab Settings)"]
  end

  subgraph Core["Pure TypeScript Core (Node 24 / Electron Main Process)"]
    Store["node:sqlite WAL v9 + vault.json (DPAPI) + dailyLogger.ts"]
    Net["HybridNetworkRouter + SOCKS5 Forwarder + RouteGate (Fail-Closed)"]
    Deck["DeckManager + BoundsController (WebContentsView, Radar, Auto-Approve)"]
    GW["Direct Gateway Host (Noise XX + Protobuf, AccountLease)"]
    WF["EmployeeService + TaskService + StudioCoordinator"]
    API["REST /v1 + MCP (33 Tools) + OAuth + MuseCodeProxy + GroupChat + Relay"]
  end

  subgraph Partitions["Isolated Account Partitions (persist:acc-id)"]
    WV["Interactive WebContentsView (muse.ai + preload-muse.ts, zero shell IPC)"]
    HP["Hidden Light Page (muse.ai/robots.txt -> __msg Noise XX)"]
  end

  subgraph Sidecars["Sidecar Engines (Hybrid D-3)"]
    WP["wireproxy (pre-bundled ISC, extraResources/tools/)"]
    XR["xray / cloudflared (on-demand SHA-256, %LOCALAPPDATA%/.rjmusmul/tools/)"]
  end

  Main --> UI
  UI <--> Preload
  Preload <--> Main
  Main --> Store
  Main --> Deck
  Main --> Net
  Main --> WF
  Main --> API
  Deck --> WV
  GW --> HP
  Net --> WP
  Net --> XR
  WV --> Net
  HP --> Net
```

---

## 2. Repository Layout & Packaging (`0.1.0`)

See [`docs/INDEX.md`](INDEX.md) Section 2 for the live repository directory tree. Implemented runtime subsystems live under `electron/src/{storage,network,deck,gateway,workforce,api,addons,lifecycle}/`, `cli/rjmusmul.mjs`, `relay-worker/`, `frontend/{components,services,pages,styles,assets,mobile}/`, and `scripts/`.

**Packaging & Release Pipeline (`0.1.0`):**
- `electron/package.json` targets Windows `nsis` (`x64`, `rj-musmul-installer.exe`) and `portable` (`x64`, `RJ Musmul-Portable-0.1.0-x64.exe`), pre-bundling only `wireproxy.exe` (`extraResources/tools/wireproxy.exe`), `resources/icons/`, `LICENSE`, and `THIRD_PARTY_LICENSES.md`.
- `electron/build/installer.nsh` provides NSIS `customInit`/`customUnInit`/`customCheckAppRunning` close hooks (`taskkill.exe /F /T /IM`) for `RJ Musmul.exe`, `wireproxy.exe`, `xray.exe`, and `cloudflared.exe`.
- `scripts/build.ps1` verifies `wireproxy.exe` SHA-256, runs `scripts/check.ps1`, executes `electron-builder --win`, checks all 7 `electronFuses` on `dist/win-unpacked/RJ Musmul.exe` via `scripts/verify_electron_fuses.mjs`, performs unpacked hygiene checks, writes `dist/SHA256SUMS.txt`, and stages a flat release archive `releases/v<AppVersion>.zip` (installer, checksums, docs/licenses, plus optional `bahan/SC.url` and `bahan/SUPPORT ME.url` when present locally).
- `scripts/cdp_smoke.mjs` runs headless CDP smoke verification against either dev builds or `--exe "dist/win-unpacked/RJ Musmul.exe"`.

---

## 3. Core Architecture, Lifecycle & Security Contracts

1. **Electron 45 Hardening & 7 Locked Fuses:**
   - Main shell enforces `sandbox: true`, `contextIsolation: true`, `app://rjmm/` custom protocol with `APP_SHELL_CSP` (`"default-src 'none'"` on `/__media/`), `handleTrustedIpc()` sender/frame/origin verification across all IPC handlers, `app.requestSingleInstanceLock()`, and OS `safeStorage`.
   - Maintain all 7 `electronFuses`: `runAsNode: false`, `enableCookieEncryption: true`, `enableNodeOptionsEnvironmentVariable: false`, `enableNodeCliInspectArguments: false`, `enableEmbeddedAsarIntegrityValidation: true`, `onlyLoadAppFromAsar: true`, and `grantFileProtocolExtraPrivileges: false`. Verify every packaged build with `scripts/verify_electron_fuses.mjs`.
   - Bounded teardown (`electron/src/lifecycle/teardown.ts`, `DEFAULT_TEARDOWN_BUDGET_MS = 3800`) stops API/proxy/relay/group-chat/workforce/router cleanly on quit.
2. **Untrusted Account Partitions & Interactive Deck (`WebContentsView`):**
   - Every Muse account runs inside `session.fromPartition("persist:acc-<id>")` with a separate self-contained untrusted preload (`electron/src/preload-muse.ts`) exposing **zero shell IPC**, frozen bootstrap state, `disable_non_proxied_udp`, `proxyBypassRules: "<-loopback>"`, and 16/16 `IN_APP_HOSTS` parity (incl. `metaaiusercontent.com`).
   - Supports Folders/Projects, sleep/wake memory management, Agent Radar, unread reply indicators, Decision Inbox, 3-mode opt-in Auto-Approve (`trusted` / `smart` / `all` with hard checkout and destructive blocklists), write-lease coordination (`AccountLeaseCoordinator` + `holdForDeck()`), and safe `data:`/`blob:` magic-byte Download Finalizer.
3. **Direct Gateway Over DOM Scraping (`D-4`):**
   - Never port `muse-switcher`'s 6,832-line DOM/fetch scraping scripts.
   - All programmatic Muse features (AI Employees, byte-identical `profileFs` Account Swap, Studio Image 2 / Video 2 queue, REST `/v1`, 33-tool MCP, standalone CLI `cli/rjmusmul.mjs`, and Local Group Chat) run exclusively through `muse4ai`'s pure-TS **Noise XX + Protobuf Direct Gateway** (`wss://hatch.metaaivm.com/v1/noise`) over a hidden `https://muse.ai/robots.txt` page (`esbuild` bundle `gatewayPage.iife.js`).
   - Optional `muse-deck` Supabase Room (formerly 4.3) is `[DEFERRED -> 0.2.x+]`.
4. **Fail-Closed Hybrid Network Layer:**
   - Each account independently binds to Global Built-in VPN (`wireproxy`), Per-Account Proxy/Tunnel (`xray`, SSH, authenticated SOCKS5/HTTP + front chaining), or opt-in Direct.
   - Default/error route state is `Blocked` (`127.0.0.1:9` dead-end or forwarder `Blocked` mode with aborted sockets). Never silently fall back to the real IP.
   - `routeGate.ts` uses generation locking, `PONG_STALE_TICKS = 3`, and `ReverifyTracker` (drop after 3 failed probes) paired with TCP exit-IP cross-checks.
5. **Hybrid Sidecar Distribution (`D-3`):**
   - Pre-bundle **only `wireproxy`** (~6 MB, ISC) in `extraResources/tools/` (with NSIS pre-install/pre-uninstall close hooks).
   - Download **`xray`** (MPL-2.0) and **`cloudflared`** (Apache-2.0) **on demand** into `%LOCALAPPDATA%\.rjmusmul\tools\` with pinned SHA-256 verification before every spawn (fail-closed, mismatch deletion).
   - Drain stdout/stderr pipes, pass `GOMEMLIMIT=32MiB` / `GOGC=50` to Go sidecars, and tear down cleanly with `taskkill /pid <pid> /T /F`.
6. **Storage, Vault & Secret Boundaries:**
   - Built-in `node:sqlite` (Schema v9, WAL mode, `quick_check`, transactional migrations w/ `VACUUM INTO` rollback, 7-day rolling daily backups) stores non-secret metadata only, including `jobs.origin` (`studio | direct_chat | group_chat | workforce`) and `relay_pairings` (SHA-256 token hashes only).
   - **Never** store private keys, `.conf` bodies, proxy passwords, API keys, or tunnel tokens in SQLite, logs, or frontend state. Store all secrets exclusively in `vault.json` via OS `safeStorage` (`dpapi:` / loud `plain:` fallback; mutex-serialized `AsyncVault` + `mergeScoped` + `probeHealth()`).
   - Encrypted `.rjmmbak` backup import (`<=16 MiB`, dialog-only IPC) stops active relay services, resets `mobile_relay_enabled='0'` / clears stale `mobile_relay_room_id`, preserves unrelated local vault scopes via `mergeScoped`, and reconciles removed account references atomically.
7. **System Tray & Close-to-Tray (`2.1`):**
   - Opt-in `close_to_tray` setting (default `'0'`, instant-save `#setCloseToTray` switch in `Settings -> Workspace & Hotkeys`).
   - When enabled, closing the main window hides it cleanly to the Windows System Tray (detaching `WebContentsView` layers and syncing Deck leases) instead of exiting.
   - Tray menu dynamically reflects live VPN/router state (`Show Musmul`, route status, `Quit Musmul`). Tray click/double-click, `second-instance`, and the global hotkey restore the window; only explicit `Quit Musmul` triggers full `runBoundedTeardown(...)` and tray disposal.
8. **Unified Electron `userData`/`sessionData` & Dev Isolation (`2.2`):**
   - `resolveAppDataLayout()` (`electron/src/paths.ts`) resolves and calls `app.setPath('userData'/'sessionData')` **before** `app.requestSingleInstanceLock()` and `app.whenReady()`.
   - **`RJ_MUSMUL_DATA_DIR` override:** `<override>/user-data` (for isolated tests/automation).
   - **Packaged builds:** data under `%LOCALAPPDATA%\.rjmusmul\`, Electron session under `%LOCALAPPDATA%\.rjmusmul\electron-session\`, with one-time non-destructive `migrateLegacyUserDataIfNeeded()` (marker-guarded, skips `Singleton*`/`lockfile`, preserves legacy folder).
   - **Dev builds:** cleanly isolated under `%LOCALAPPDATA%\.rjmusmul\dev\` and `%LOCALAPPDATA%\.rjmusmul\electron-session-dev\` so DPAPI `os_crypt` keys and `vault.json` never collide with packaged installs.
9. **Rotating Daily Auto-Log (`2.4`, `electron/src/lifecycle/dailyLogger.ts`):**
   - Pure-TS `DailyLogger` (zero Electron imports, `RJ_LOGS_DIR` override, default `<dataDir>/logs/YYYY-MM-DD/app.log`) with automatic 14-day folder pruning, single-line best-effort writes, and canonical **12-rule `redactSensitiveText()`** (PEM keys, WireGuard keys, emails, API keys incl. `sk-`/`AIza`/`ghp_`/`ghu_`/`rjmm_`, AWS keys, `Authorization: Basic`/Bearer, JWTs, Mobile Relay `#t=&k=` fragments & `auth.<hostToken>`, plus `Cookie:`/`Set-Cookie:` header values and `://user:pass@` proxy URL credentials).
   - Shared across backend diagnostics and `groupChat.ts` (re-exported as single source of truth). Exposed to the UI via `handleTrustedIpc('app:openLogsDir')` and `handleTrustedIpc('app:getInfo')`.
10. **Group Chat & E2EE Mobile Companion PWA Relay:**
    - `electron/src/addons/groupChat.ts` dispatches `muse` (`StudioCoordinator.createChatJob`), `openai` (vaulted `MuseCodeController` providers + `sanitizeChatPayload`), and allowlisted `cli` (`claude`, `codex`, `gemini`, `muse` w/ `shell: false` and `node.exe` shim resolution). Operator `[Current Request]` is unwrapped (`C1` fix) while peer/external transcripts, quotes, and deliverables remain delimited in `<untrusted_*>` tags. Share PNG exports apply canonical 12-rule redaction; `markdown_lite.js` and `mermaid_lite.js` render XSS-safe DOM and pure SVG.
    - `electron/src/addons/{mobileRelay,qrCode}.ts` remain **off by default** (`DEFAULT_RELAY_BASE_URL = ''`). All RPC payloads use AES-256-GCM envelopes `{v:1, iv, ct}` with AAD `rjmm-relay-v1`, 120s clock-skew checks, 4096-entry `NonceLru`, and 64 KiB caps across single-interface LAN/Tailscale HTTP (refusing `0.0.0.0`, exact `Host`, no CORS, strict CSP) and optional self-hosted Cloudflare Worker Durable Object (`relay-worker/`) transports with `Sec-WebSocket-Protocol` host auth and optional constant-time `RELAY_SECRET`. Zero-build `frontend/mobile/` PWA includes pure-JS AES-256-GCM fallback, fragment scrubbing, offline fonts, and `sw.js` v2.

---

## 4. UI Chrome, 5-Tab Settings & `WebContentsView` Overlay Safety

- **Titlebar (36px):** `[icon RJ] Musmul` (brand logo + `Musmul`, never `RJ Musmul`) + dynamic SemVer badge + breadcrumb + frameless window controls.
- **Left Icon Rail (48px):** Progressive phased rollout — only implemented routes are rendered (no dead placeholder tabs): `Deck` (`Alt+1`), `Workforce` (`Alt+2`), `Studio` (`Alt+3`), `Connect` (`Alt+4`), `Group Chat` (`Alt+5`), and `Settings` (`Alt+6` / `Ctrl+,`).
- **Docked HUD Footer (46px):** Minimal and uncluttered — only 2-3 essential live status pills (`Route`, `Awake` hidden when `0`, idle-hidden `Queue`, degraded-only interactive `Storage`).
- **5-Tab Settings (`frontend/pages/settings.js`, `2.5`):** Centered auto-saving tabs:
  1. `Network & Routing` (VPN/Proxy/SSH profiles, startup auto-connect, sidecar status)
  2. `Privacy Isolation` (WebRTC, timezone/language/geo isolation defaults)
  3. `Workspace & Hotkeys` (global hotkey, `Close to Tray`, Studio sound, shortcuts reference)
  4. `Backup & Diagnostics` (encrypted `.rjmmbak` export/import, 2-column Storage/Vault/Paths diagnostics + `Open Logs Folder`)
  5. `About` (app icon `frontend/assets/app_icon.png`, `Musmul` wordmark, SemVer badge, Zero Telemetry & License, 2-column Runtime Stack, sanitized `Copy System Info`)
- **`WebContentsView` Layering & Z-Order Guard:** Child `WebContentsView` instances render above HTML DOM in Electron. Bounds are strictly clamped in Main Process below the 36px titlebar, right of the 48px icon rail / sidebar, and above the 46px HUD footer. All child views hide/detach immediately whenever `activeRoute !== 'deck'` OR any modal/dropdown overlay is open (`setOverlayOpen(true)`).

---

## 5. 3-Layer Offline Testing & Verification Strategy

1. **Core Unit & Protocol Tests (`node --test tests/core/*.test.mjs`):** Storage/vault/backup, paths & session migration, daily logger & redaction, tray/session rules, network/forwarder/routeGate/wgconf/sidecar/isolation, mock Noise XX `fakeGateway` & `fakeMuseFs`, workforce/studio, API/MCP/OAuth/proxy/analytics, group chat, mobile relay, shell hardening, and packaging.
2. **Frontend DOM Tests (`node --test tests/frontend/*.test.mjs`):** Zero-dependency `_dom_shim.mjs` validating shell, progressive rail, titlebar, minimal HUD, route switching, modals, portals, overlay guards, Markdown/Mermaid, Mobile PWA, and all 6 routes without launching Chromium.
3. **Full Gate, Packaging & CDP Smoke (`scripts/check.ps1`, `scripts/build.ps1`, `scripts/cdp_smoke.mjs`):** `check_no_emoji.mjs` (never scan `bahan/` or `scratch/`), `sync_version.mjs --check`, Electron `tsc` + `esbuild` gateway page bundle, `verify_electron_fuses.mjs` on packaged binaries, and headless CDP smoke verification.
