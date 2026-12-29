# Changelog — RJ Musmul

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
-

### Changed
-

### Fixed
-

## [0.1.0] - 2026-12-29

### Added
- **Interactive Deck & Hybrid Network (`Alt+1`):** Isolated per-account `WebContentsView` partitions (`persist:acc-<id>`) with sleep/wake control, Folders/Projects, Agent Radar, unread indicators, Decision Inbox, 3-mode opt-in Auto-Approve (with hard checkout and destructive blocklists), write-lease coordination, magic-byte downloads, fail-closed WireGuard (`wireproxy`), Xray, SSH, SOCKS5/HTTP proxy chaining, and Network Drawer auto-connect toggle.
- **Direct Gateway & AI Workforce (`Alt+2`):** Pure-TS Noise XX + Protobuf Direct Gateway (`wss://hatch.metaaivm.com/v1/noise`), AI Employees with Markdown workspace editing, 30-snapshot history, ZIP export/import, 7-step verified Account Swap with failed-swap undo, and `V-0001..` autonomous task orchestration.
- **Media Studio (`Alt+3`):** Image 2 and Video 2 generation queue with `Auto` staffed rotation, expandable Batches accordion with formula-safe CSV export, Video Extend Chains, Library with WEBP thumbnails, HTTP `206` byte-range streaming Lightbox, optional `ffmpeg` poster frames, and Trash-safe deletion.
- **Connect Hub (`Alt+4`):** Loopback REST `/v1` API (35 OpenAPI 3.1 routes), 33-tool stateless MCP server, ES256 OAuth 2.1 with 6-digit pairing, on-demand `cloudflared` tunnel, standalone CLI (`cli/rjmusmul.mjs`), Muse Code hot-switch proxy (`:18421/v1`, 8 presets incl. Ollama, live `/models` fetch, parameter sanitization), and SQLite Usage Analytics.
- **Group Chat & E2EE Mobile Relay (`Alt+5` / `Connect`):** Gateway-backed `Group Chat` (`Parallel`, `Commander`, `Review`, `A2A Relay`) and `Direct Chat` with XSS-safe Markdown/Mermaid rendering, clean operator prompt framing, and redacted PNG share export; plus off-by-default E2EE Mobile Companion PWA (`frontend/mobile/`) and self-host Cloudflare Worker Durable Object (`relay-worker/`).
- **Desktop Lifecycle & 5-Tab Settings (`Alt+6` / `Ctrl+,`):** System Tray with opt-in Close-to-Tray and dynamic VPN status, rotating 14-day Daily Auto-Log (`Open Logs Folder`), unified `%LOCALAPPDATA%\.rjmusmul\` packaged session layout with isolated dev environment, encrypted `.rjmmbak` backup export/import, and deduplicated `Backup & Diagnostics` and `About` tabs.
- **Packaging & Release Pipeline:** Windows `nsis` installer (`rj-musmul-installer.exe`) and `portable` executable (`RJ Musmul-Portable-0.1.0-x64.exe`) with NSIS process-close hooks, pre-bundled `wireproxy.exe`, refreshed app/installer/PWA icons, `dist/SHA256SUMS.txt`, `releases/v0.1.0.zip` auto-packaging (`scripts/build.ps1`), headless CDP smoke runner (`scripts/cdp_smoke.mjs`), and complete `THIRD_PARTY_LICENSES.md`.

### Security
- **Hardened Electron 45 Shell:** Locked all 7 `electronFuses` (verified by `scripts/verify_electron_fuses.mjs`), enforced `app://rjmm/` CSP, `handleTrustedIpc()` origin verification, single-instance locking, and zero-shell-IPC account partitions (`preload-muse.ts`).
- **Fail-Closed Routing & Pinned Sidecars:** Blocked default/error routes with `disable_non_proxied_udp` and `proxyBypassRules: "<-loopback>"`; verified pinned SHA-256 digests on `wireproxy`, on-demand `xray`, and `cloudflared` before every spawn.
- **Vault, Backup & Origin Isolation:** Stored secrets exclusively in OS `safeStorage` `vault.json`, enforced dialog-only `<=16 MiB` encrypted backup IPC with `AsyncVault.mergeScoped`, isolated `jobs.origin` (`studio | direct_chat | group_chat | workforce`), and cleared provider API keys on `baseUrl` origin changes.
- **Redaction, Relay & Web Safety:** Unified canonical 12-rule secret redaction (incl. `Cookie:`/`Set-Cookie:` and proxy URL credentials) across logs, chat, and PNG exports; enforced AES-256-GCM AAD `rjmm-relay-v1` + optional `RELAY_SECRET` in Mobile Relay; hardened `redirect: 'error'`, rate limits, OAuth/MCP scopes, and CSV formula guards.

### Fixed
- **Release Polish & QA Hardening:** Resolved Close-to-Tray reliability, studio dropdown overflow, focus rings, active-row indicators, contrast/a11y items, `workforce` job deletion protection, Mobile PWA polling preservation, and Settings `Backup & Diagnostics` vs `About` layout duplication.

## [0.1.0-dev.0] - 2026-12-26

### Added
- **Bootstrap & Foundation:** Initialized pnpm workspace, `.gitignore`, MIT & third-party license scaffolding, Raycast Dark Precision `DESIGN.md`, governance docs, hardened Electron `45.6.1` shell, `node:sqlite` WAL store, OS `safeStorage` vault, offline test suites, and Go/No-Go Spikes `S-01`/`S-04`.
