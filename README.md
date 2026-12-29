# RJ Musmul

Local-first, hardened desktop workstation for managing isolated [muse.ai](https://muse.ai) accounts, fail-closed VPN/proxy routing, direct protocol automation, AI workforce workflows, Studio media generation, REST/MCP automation, and gateway-backed group chat.

Built on the RJ Suite architecture: **Electron 45 (Hardened) + Zero-Build Vanilla HTML/CSS/ESM (Raycast Dark Precision) + Pure TypeScript Core (zero Python sidecar)**.

> Status: `0.1.0` (Phase 5 release readiness). Independent open-source project; not affiliated with Meta Platforms, Inc.

## Capabilities & Routes

- **`Deck` (`Alt+1`):** Multi-account isolated `WebContentsView` browser partitions (`persist:acc-<id>`) with sleep/wake memory management, Folders/Projects, Agent Radar, unread reply indicators, Decision Inbox, 3-mode opt-in Auto-Approve (`trusted` / `smart` / `all` with hard checkout and destructive blocklists), write-lease coordination, and magic-byte Download Finalizer.
- **`Workforce` (`Alt+2`):** AI Employees backed by the pure-TS Noise XX + Protobuf Direct Gateway (`wss://hatch.metaaivm.com/v1/noise`), Markdown identity/soul/memory/skills workspace editing, 30-snapshot history, ZIP export/import, 7-step verified Account Swap with failed-swap undo, and `V-0001..` autonomous task orchestration.
- **`Studio` (`Alt+3`):** Image 2 and Video 2 generation queue with `Auto` staffed rotation, Batches accordion + formula-safe CSV export, cumulative Video Extend Chains, Library with downscaled WEBP thumbnails, HTTP `206` byte-range streaming Lightbox, `ffmpeg` poster frames, and Trash-safe deletion preserving Library assets.
- **`Connect` (`Alt+4`):** 4-tab integration hub:
  - **Agent API:** Loopback REST `/v1` server (35 OpenAPI 3.1 routes), 33-tool stateless Streamable HTTP MCP server, ES256 OAuth 2.1 (PKCE S256 + 6-digit pairing), and on-demand `cloudflared` tunnel.
  - **Muse Code Proxy:** Local hot-switch OpenAI-compatible proxy (`:18421/v1`) with 8 presets (incl. OpenRouter, Anthropic, OpenAI, Gemini, DeepSeek, Ollama), live `/models` fetch, 3-layer parameter sanitization, and optional local bearer auth.
  - **Usage Analytics:** Daily/hourly SQLite token & request tracking, inline SVG stacked trend chart, CSV/JSON export, and storage diagnostics.
  - **Mobile Relay:** Off-by-default E2EE Mobile Companion PWA (`frontend/mobile/`) supporting single-interface LAN/Tailscale and optional self-hosted Cloudflare Worker Durable Object (`relay-worker/`) transports with AES-256-GCM envelopes and optional `RELAY_SECRET` authentication.
- **`Group Chat` (`Alt+5`):** Gateway-backed 2-tab studio (`Group Chat` | `Direct Chat`) supporting `Parallel`, `Commander`, `Review`, and `A2A Relay` modes, 4 templates, Muse/OpenAI/allowlisted CLI dispatchers, XSS-safe Markdown + pure-SVG Mermaid rendering, canonical secret redaction, and 2x Retina redacted PNG share export.
- **`Settings` (`Alt+6` / `Ctrl+,`):** Centered 4-tab auto-save configuration for Network & Routing, Privacy Isolation, Workspace & Hotkeys, and Encrypted Backup & Restore (`.rjmmbak`).

## Architecture & Security

- **Hardened Electron 45 Shell:** `sandbox: true`, `contextIsolation: true`, OS `safeStorage` (`dpapi:` / loud `plain:` fallback), `app://rjmm/` custom protocol, `handleTrustedIpc()` sender/frame/origin enforcement, `app.requestSingleInstanceLock()`, 7 locked `electronFuses`, and untrusted `preload-muse.ts` exposing zero shell IPC.
- **Fail-Closed Hybrid Networking:** Every account independently binds to Global Built-in VPN (`wireproxy`), Per-Account Proxy/Tunnel (`xray`, SSH, authenticated SOCKS5/HTTP + front chaining), or opt-in Direct. Default/error route state is `Blocked` with `disable_non_proxied_udp` and `proxyBypassRules: "<-loopback>"`.
- **Hybrid Sidecar Distribution (`D-3`):** Pre-bundles only `wireproxy` (`v1.1.3`, ISC) inside `extraResources/tools/` for offline WireGuard VPN (protected by NSIS pre-install/pre-uninstall close hooks). Downloads `xray` (`v26.11.9`, MPL-2.0) and `cloudflared` (`2026.10.4`, Apache-2.0) on demand into `%LOCALAPPDATA%\.rjmusmul\tools\` with pinned SHA-256 verification before every spawn.
- **Local-First Storage & Vault:** Node 22+ built-in `node:sqlite` (Schema v9, WAL mode, `quick_check`, transactional migrations with `VACUUM INTO` rollback, 7-day rolling backups) storing non-secret metadata only, paired with OS-encrypted `vault.json` under `%LOCALAPPDATA%\.rjmusmul\`. Zero telemetry.

## Standalone CLI (`cli/rjmusmul.mjs`)

Because Electron's `runAsNode: false` security fuse is locked, RJ Musmul ships a zero-dependency Node 22+ ESM CLI speaking strictly to the local REST `/v1` API:

```powershell
node cli/rjmusmul.mjs --help
node cli/rjmusmul.mjs --token <api-key> health
node cli/rjmusmul.mjs --token <api-key> status
node cli/rjmusmul.mjs --token <api-key> generate --kind image --prompt "Studio product shot" --wait 50
```

Set `RJMUSMUL_API_URL` (default `http://127.0.0.1:47821`) and `RJMUSMUL_API_KEY` to omit global flags.

## Development, Verification & Packaging

Requires Node `>=22.0.0` and `pnpm >=9.0.0`.

```powershell
pnpm install
pnpm run build:electron
pnpm run check
```

- **Launch locally (Windows):** `scripts/dev.ps1` (dev Electron) or `scripts/app.ps1` / `scripts/app.bat` (direct launch).
- **Full verification gate:** `powershell -ExecutionPolicy Bypass -File scripts/check.ps1` (zero-emoji check, version sync, TypeScript + `esbuild` gateway page build, core & frontend test suites, and `verify_electron_fuses.mjs` when a packaged build is present).
- **Package Windows NSIS & Portable installers:** `powershell -ExecutionPolicy Bypass -File scripts/build.ps1` (verifies `wireproxy.exe`, runs `scripts/check.ps1`, executes `electron-builder --win`, verifies all 7 `electronFuses` on `dist/win-unpacked/RJ Musmul.exe`, and emits `dist/SHA256SUMS.txt` for `rj-musmul-installer.exe` and `RJ Musmul-Portable-0.1.0-x64.exe`).
- **Headless CDP smoke test:** `node scripts/cdp_smoke.mjs` (or `--exe "dist/win-unpacked/RJ Musmul.exe"`).

## Documentation

Start with [`AGENTS.md`](AGENTS.md) and [`docs/INDEX.md`](docs/INDEX.md).

## License

[MIT](LICENSE) — Copyright (c) 2026 Riiicil. Third-party attributions, bundled font OFL-1.1 notices, Lucide ISC license, and sidecar license texts live in [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md).
