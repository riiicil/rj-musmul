# Architecture Blueprint — RJ Musmul

## 1. High-Level Stack

- **Shell:** Hardened Electron 45 (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, 7 `electronFuses`, `app://rjmm/` custom protocol).
- **Backend Core:** Pure TypeScript / Node 22+ inside Electron Main Process (**zero Python sidecar**).
- **Storage & Secrets:** `node:sqlite` (`DatabaseSync`, WAL mode, `quick_check`, `VACUUM INTO` backups) and OS `safeStorage` encrypted `vault.json` (`dpapi:` / loud `plain:` fallback) under `%LOCALAPPDATA%\.rjmusmul\`.
- **UI:** Zero-Build Vanilla HTML + `@layer` CSS + ES Modules (`Raycast Dark Precision`, teal accent `#079183`/`#14b8a6`, offline fonts, zero native emoji).
- **Sidecars (Hybrid `D-3`):** `wireproxy` (~6 MB, ISC) pre-bundled in `extraResources/tools/`; `xray` (MPL-2.0) and `cloudflared` (Apache-2.0) downloaded on demand into `%LOCALAPPDATA%\.rjmusmul\tools\` with pinned SHA-256 verification.

## 2. Dual-Mode Muse Engine

Each account owns one isolated partition (`persist:acc-<id>`) with `disable_non_proxied_udp` and `proxyBypassRules: "<-loopback>"`:

1. **Interactive Mode (`WebContentsView`):** Daily browsing, Folders/Projects, sleep/wake memory savings, Agent Radar, Decision Inbox, Trusted Auto-approve, and magic-byte Download Finalizer. Uses untrusted `preload-muse.ts` with **zero shell IPC**.
2. **Programmatic Direct Gateway (Hidden `https://muse.ai/robots.txt` light page):** Runs pure-TS `Noise_XX_25519_AESGCM_SHA256` + Protobuf over `wss://hatch.metaaivm.com/v1/noise` for AI Employees, byte-identical `profileFs` Account Swap, Studio Image 2 / Video 2 queue, MCP (33 tools), REST `/v1`, CLI, and Local Group Chat.

```mermaid
flowchart LR
    UI["Vanilla ESM UI (app://rjmm/)"] <--> IPC["Main Process IPC"]
    IPC <--> Deck["DeckManager + BoundsController"]
    IPC <--> Net["HybridNetworkRouter + SOCKS5 Forwarder"]
    IPC <--> Store["node:sqlite WAL + safeStorage Vault"]
    Deck --> WV["WebContentsView (persist:acc-id)"]
    Net --> WP["wireproxy (bundled) / xray (on-demand) / Proxy"]
    WV --> Net
```

## 3. UI & Progressive Navigation Rules

- **Titlebar (36px):** `[icon RJ] Musmul` + version badge + breadcrumb + window controls.
- **Left Icon Rail (48px):** Progressive phased rollout (only implemented routes rendered — zero dead placeholders):
  - Phase 0–1: `Deck (Ctrl+1)`, `Settings (Ctrl+2)`
  - Phase 2: `+ Workforce`, `+ Studio`
  - Phase 3: `+ Connect`
  - Phase 4: `+ Group Chat`
- **HUD Footer (46px):** Uncluttered strip with 2–3 essential live status pills (`Route`, `Views` / `Queue`). Extra badges appear only when enabled.
- **Overlay Safety:** All `WebContentsView` instances detach/hide whenever `activeRoute !== 'deck'` or any modal/dropdown overlay is open (`setOverlayOpen(true)`).
