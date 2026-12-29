# Architecture Specification — RJ Musmul

## 1. System Overview

**RJ Musmul** (`0.1.0-dev.0` -> `0.1.0` architecture) is a local-first, hardened desktop workstation for managing isolated Meta Muse (`muse.ai`) accounts, fail-closed VPN/proxy routing, direct protocol automation, and AI workforce workflows. It combines the strongest layers of `muse-deck`, `muse-switcher`, and `muse4ai` on the RJ Suite **Electron 45 (`sandbox: true`, `contextIsolation: true`, `safeStorage`, 7 `electronFuses`, `app://rjmm/`) + Zero-Build Vanilla HTML/CSS/ESM + Pure TypeScript Core (zero Python sidecar)** stack styled via **Raycast Dark Precision** ([`DESIGN.md`](../DESIGN.md)).

```mermaid
flowchart LR
  subgraph Shell["Electron 45 Hardened Main Window (app://rjmm/)"]
    Main["electron/src/main.ts (app://rjmm/, safeStorage, IPC, lifecycle)"]
    Preload["electron/src/preload.ts (contextBridge window.rjMusmul)"]
    UI["Zero-Build Vanilla ESM UI (Raycast Dark Precision)"]
  end

  subgraph Core["Pure TypeScript Core (Node 24 / Electron Main Process)"]
    Store["node:sqlite WAL (%LOCALAPPDATA%/.rjmusmul/store.sqlite3) + vault.json"]
    Net["HybridNetworkRouter + SOCKS5 Forwarder + RouteGate (Fail-Closed)"]
    Deck["DeckManager + BoundsController (WebContentsView, Radar, Auto-Approve)"]
    GW["Direct Gateway Host (Noise XX + Protobuf, AccountLease)"]
    WF["EmployeeService + TaskService + StudioQueue (Phase 2)"]
    API["REST /v1 + MCP (33 Tools) + OAuth + MuseCodeProxy + Relay (Phase 3-4)"]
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

## 2. Repository Layout (`0.1.0-dev.0` -> `0.1.0` Target)

See [`docs/INDEX.md`](INDEX.md) Section 2 for the live repository directory tree. Implemented runtime subsystems live under `electron/src/{storage,network,deck,gateway,workforce,api,addons,lifecycle}/`, `cli/rjmusmul.mjs`, `relay-worker/`, `frontend/{components,services,pages,styles,mobile}/`, and `scripts/`. Packaging assets (`electron/build/installer.nsh`, `scripts/build.ps1`, `scripts/cdp_smoke.mjs`) land in Phase 5 (`Sub-Phase 5.1`).

---

## 3. Dual-Mode Muse Engine & Security Contracts

1. **Interactive Mode (`WebContentsView`):** Daily human browsing, Folders/Projects, sleep/wake memory savings, Agent Radar, Decision Inbox, Trusted Auto-approve, and magic-byte Download Finalizer. Uses a dedicated untrusted `preload-muse.ts` with **zero shell IPC**, `disable_non_proxied_udp`, and `proxyBypassRules: "<-loopback>"`.
2. **Programmatic Direct Gateway (Hidden `https://muse.ai/robots.txt`):** Runs pure-TS `Noise_XX_25519_AESGCM_SHA256` + Protobuf over `wss://hatch.metaaivm.com/v1/noise` (verbatim `muse4ai`) for AI Employees, byte-identical `profileFs` Account Swap, Studio Image 2 / Video 2 queue, REST `/v1`, MCP (33 tools), CLI, and Local Group Chat.
3. **Fail-Closed Hybrid Network Layer:** Every account independently selects Global Built-in VPN (`wireproxy`), Per-Account Proxy/Tunnel (`xray`, SSH, authenticated SOCKS5/HTTP + `?front=` chaining), or opt-in Direct. Default/failed state is `Blocked` (`127.0.0.1:9` dead-end or aborted forwarder sockets) — zero silent fallback to the real IP.
4. **Sidecar Distribution (`D-3` Hybrid):** Pre-bundle only `wireproxy` (~6 MB, ISC) inside `extraResources/tools/`; download `xray` (MPL-2.0) and `cloudflared` (Apache-2.0) on demand with pinned SHA-256 verification before every spawn. Pass `GOMEMLIMIT=32MiB`, drain stdout/stderr pipes, and terminate cleanly with `taskkill /pid <pid> /T /F`.
5. **Storage & Secret Boundaries:** `node:sqlite` (`WAL`, `quick_check`, transactional migrations w/ `VACUUM INTO` rollback, 7 daily backups) stores non-secret metadata only. Secrets live exclusively in `vault.json` encrypted via OS `safeStorage` (`dpapi:` / loud `plain:` fallback).
6. **Gateway-Backed Group Chat & Allowlisted Dispatchers (Phase 4):** `electron/src/addons/groupChat.ts` stores only non-secret transcripts and member references in SQLite (Schema v9, including `jobs.origin` isolation and `idx_jobs_origin`) and dispatches across 3 constrained backends: `muse` via `StudioCoordinator.createChatJob` (inheriting `AccountLease` and fail-closed routing), `openai` via vaulted `MuseCodeController` providers + `sanitizeChatPayload`, and `cli` via a strict allowlist (`claude`, `codex`, `gemini`, `muse`) with `shell: false`, sibling/PATH `node.exe` shim resolution (never spawning `electron.exe`), bounded stdout/timeout caps, and `taskkill /pid <pid> /T /F` teardown. Share-card PNG exports enforce magic-byte & 32 MiB verification plus canonical `redactSensitiveText` (covering PEM private keys, WireGuard keys, API keys incl. `ghu_`, `Authorization: Basic`/Bearer, JWTs, Mobile Relay fragments/query params, and `auth.`/`secret.` tokens), and renderer Markdown/Mermaid (`markdown_lite.js`, `mermaid_lite.js`) render via escape-first DOM and pure SVG without `<script>`, `<foreignObject>`, inline handlers, or `javascript:` URLs.
7. **E2EE Mobile Companion PWA Relay & Self-Host Worker (Phase 4.2–4.6):** `electron/src/addons/mobileRelay.ts` and `electron/src/addons/qrCode.ts` remain **off by default** (`DEFAULT_RELAY_BASE_URL = ''`, zero third-party URLs). SQLite Schema v9 retains `relay_pairings` (added in v8) storing only SHA-256 hex hashes of pairing tokens (`crypto.timingSafeEqual`) alongside `jobs.origin` (`studio | direct_chat | group_chat | workforce`); 32-byte AES-256-GCM pairing keys (`mobileRelay:key:<pairingId>`), the 32-byte Worker host token (`mobileRelay:hostToken`), and optional Worker shared secret (`mobileRelay:workerSecret`) live exclusively in `vault.json` and survive encrypted backup import via `AsyncVault.mergeScoped`. All RPC payloads across both transports use AES-256-GCM envelopes `{v:1, iv, ct}` with UTF-8 AAD `rjmm-relay-v1`, 120s clock-skew checks, a bounded 4096-entry `NonceLru`, and a 64 KiB body/frame cap, exposing only read-mostly handlers (`ping`, `status`, `accounts.list`, `groupChat.list`, `groupChat.messages` `limit<=100`, `groupChat.send` `text<=8000`). LAN/Tailscale mode binds strictly to a single user-selected private RFC1918/Tailscale/loopback IPv4 interface (refusing `0.0.0.0`), enforces exact `Host` (`421`), zero CORS + `OPTIONS 405`, path-traversal-safe `/m/*` static PWA serving (`frontend/mobile/` with pure-JS AES-256-GCM fallback for plain HTTP LAN and `history.replaceState` fragment scrubbing) under strict CSP/`no-store`/`nosniff`/`no-referrer`, and `POST /rpc` Bearer auth with 300ms failure delay + 60/60s pairing and 10/60s IP auth-fail `429` limits. Optional self-hosted Worker mode (`relay-worker/` Durable Object `RelayRoom`) authenticates the desktop host via `Sec-WebSocket-Protocol` `['rjmm-relay-v1', 'auth.<hostToken>']` (plus optional `'secret.<workerSecret>'` for both host and PWA when `RELAY_SECRET` is configured; SHA-256 constant-time DO check, zero query token, `rjmm-relay-v1` echo, 64 KiB cap, 16 clients/room, 180 frames/10s, zero wildcard CORS) and routes opaque E2EE frames only.

---

## 4. Progressive UI & Overlay Safety

- **Titlebar (36px):** `[icon RJ] Musmul` + dynamic SemVer badge + breadcrumb + frameless window controls.
- **Left Icon Rail (48px):** Progressive rollout — only implemented routes are rendered (`Phase 0-1`: `Deck`, `Settings`; `Phase 2`: `+Workforce`, `+Studio`; `Phase 3`: `+Connect`; `Phase 4`: `+Group Chat`).
- **HUD Footer (46px):** Calm, uncluttered strip limited to essential live status pills (`Route`, `Awake` hidden when `0`, idle-hidden `Queue`, and degraded-only interactive `Storage`).
- **`WebContentsView` Overlay Guard:** All child browser views detach immediately whenever `activeRoute !== 'deck'` or any modal/dropdown overlay is open (`setOverlayOpen(true)`).

---

## 5. 3-Layer Offline Testing Strategy

1. **Core Unit & Protocol Tests (`node --test tests/core/*.test.mjs`):** Storage/vault (`0.3`), forwarder/routeGate/wgconf/isolation (Phase 1), mock Noise XX `fakeGateway` & `fakeMuseFs` (Phase 2), API/MCP/proxy/analytics (Phase 3), group chat/relay (Phase 4).
2. **Frontend DOM Tests (`node --test tests/frontend/*.test.mjs`):** Zero-dependency `_dom_shim.mjs` validating progressive rail, titlebar, minimal HUD, route switching, and overlay guards without launching Chromium.
3. **Typecheck, Hygiene, Fuse Verification & CDP Smoke (`scripts/check.ps1`):** `check_no_emoji.mjs`, `sync_version.mjs --check`, `tsc --noEmit`, `verify_electron_fuses.mjs` on packaged binaries, and isolated CDP smoke checks.
