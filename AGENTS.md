# AGENTS.md — RJ Musmul

> **Mandatory first-read for every AI agent working on this project.**
> Read this file completely before taking any action or modifying code.

---

## 1. Project Identity

**RJ Musmul** is a local-first, hardened desktop workstation for managing isolated Meta Muse (`muse.ai`) accounts, fail-closed VPN/proxy routing, direct protocol automation (Noise XX + Protobuf), and AI workforce workflows.

- **Repository:** `c:\Users\admin\Desktop\git\RJ_Musmul` (`origin`: `https://github.com/riiicil/rj-musmul.git` `[Private]`)
- **Desktop Shell:** Hardened Electron 45 (`sandbox: true`, `contextIsolation: true`, OS `safeStorage`, 7 `electronFuses`, `app://rjmm/` custom protocol, `taskkill /T /F` sidecar teardown)
- **Backend Core:** Pure TypeScript / Node 22+ inside Electron Main Process (**zero Python sidecar**)
- **Storage & Vault:** Node 22+ built-in `node:sqlite` (WAL mode, `quick_check`, `VACUUM INTO` backups) and OS-encrypted `vault.json` (`dpapi:` / loud `plain:` fallback) under `%LOCALAPPDATA%\.rjmusmul\`
- **Frontend UI:** Zero-Build Vanilla HTML + `@layer` CSS + ES Modules (`frontend/`) following [`DESIGN.md`](DESIGN.md) (`Raycast Dark Precision` with RJ Suite teal `#079183`/`#14b8a6` interactive accent, offline `Inter ss03`, `JetBrains Mono`, `Plus Jakarta Sans`)
- **UI Polish Rules:**
  - Titlebar (36px): `[icon RJ] Musmul` (brand logo + `Musmul`, never `RJ Musmul`)
  - Left Icon Rail (48px): **Progressive phased rollout** — only render implemented routes (`Deck` and `Settings` in Phase 0–1; no dead placeholder tabs)
  - Docked Footer (46px): **Minimal and uncluttered** — show only 2–3 essential live status pills
- **Language & Icon Policy:** **English-only** in `0.x`. **STRICT ZERO NATIVE EMOJI** in all UI, docs, logs, and commit messages. Use inline Lucide SVG icons in UI and bracketed tags (`[COMPLETE]`, `[IN_PROGRESS]`, `[PLANNED]`, `[DEFERRED]`) in docs.
- **Versioning:** SemVer `0.x.x` starting at `0.1.0-dev.0` -> `0.1.0` (root `package.json` is the canonical source of truth).

---

## 2. Required Reading Order

1. [`AGENTS.md`](AGENTS.md) *(this file)*
2. [`DESIGN.md`](DESIGN.md) *(Raycast Dark Precision design tokens and RJ Musmul overrides)*
3. [`docs/INDEX.md`](docs/INDEX.md) *(Documentation map)*
4. [`docs/DOCS_STYLE.md`](docs/DOCS_STYLE.md) *(Uniform templates and zero-emoji rules)*
5. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) *(System architecture and security contracts)*
6. [`docs/GIT_POLICY.md`](docs/GIT_POLICY.md) *(Branch hierarchy, atomic commits, SemVer, remote policy)*
7. [`docs/CURRENT_STATE.md`](docs/CURRENT_STATE.md) *(Live subsystem inventory)*
8. [`docs/HANDOFF.md`](docs/HANDOFF.md) *(Operational continuity brief)*
9. [`docs/ROADMAP.md`](docs/ROADMAP.md) *(Phases 0–5 checklist and gates)*
10. [`docs/DECISIONS.md`](docs/DECISIONS.md) *(ADRs and pre-build spike verdicts)*
11. [`docs/agent-logs/`](docs/agent-logs/) *(Daily flight recorder logs — newest at top)*

---

## 3. Core Technical Standards

### A. Security, Privacy & Isolation Boundaries
- **Zero Telemetry:** Never add analytics SDKs or external phone-home calls.
- **Electron Hardening:** Maintain all 7 `electronFuses` (`runAsNode: false`, `enableCookieEncryption: true`, `enableNodeOptionsEnvironmentVariable: false`, `enableNodeCliInspectArguments: false`, `enableEmbeddedAsarIntegrityValidation: true`, `onlyLoadAppFromAsar: true`, `grantFileProtocolExtraPrivileges: false`). Verify packaged builds with `scripts/verify_electron_fuses.mjs`.
- **Untrusted Account Partitions:** Every Muse account runs inside `session.fromPartition("persist:acc-<id>")` with a separate untrusted preload (`preload-muse.ts`) exposing **zero shell IPC**. Always enforce `disable_non_proxied_udp` and `proxyBypassRules: "<-loopback>"`.
- **Fail-Closed Routing:** Default/error route state is `Blocked` (`127.0.0.1:9` dead-end or forwarder `Blocked` mode). Never silently fall back to the real IP.
- **Secret Storage:** Never store private keys, `.conf` bodies, proxy passwords, API keys, or tunnel tokens in SQLite, logs, or frontend state. Store all secrets in `vault.json` via OS `safeStorage`.

### B. `WebContentsView` Layering & Z-Order
- Child `WebContentsView` instances render above HTML DOM in Electron.
- Clamp bounds strictly in Main Process below the 36px titlebar, right of the 48px icon rail / sidebar, and above the 46px HUD footer.
- Automatically hide/detach all `WebContentsView` instances whenever `activeRoute !== 'deck'` OR any modal/dropdown overlay is open (`setOverlayOpen(true)`).

### C. Sidecar Distribution (Hybrid `D-3`)
- Pre-bundle **only `wireproxy`** (~6 MB, ISC) in `extraResources/tools/` (with NSIS `PREINSTALL`/`PREUNINSTALL` close hooks).
- Download **`xray`** (MPL-2.0) and **`cloudflared`** (Apache-2.0) **on demand** into `%LOCALAPPDATA%\.rjmusmul\tools\` with pinned SHA-256 verification before every spawn.
- Drain stdout/stderr pipes, pass `GOMEMLIMIT=32MiB` / `GOGC=50` to Go sidecars, and tear down cleanly with `taskkill /pid <pid> /T /F`.

### D. Direct Gateway Over DOM Scraping (`D-4`)
- Never port `muse-switcher`'s 6,832-line DOM/fetch scraping scripts.
- Programmatic Muse features (AI Employees, Account Swap, Studio Queue, MCP/REST, Local Group Chat) run exclusively through `muse4ai`'s pure-TS **Noise XX + Protobuf Direct Gateway** (`wss://hatch.metaaivm.com/v1/noise`).
- `muse-deck` Supabase Room (`4.3`) is `[DEFERRED -> 0.2.x+]`.

---

## 4. Branch & Git Rules

- **Branch Hierarchy:** `main` (stable releases only) <- `dev` (active integration) <- `task/<kebab-case-description>` (no phase number prefixes).
- **Never commit directly to `main` or `dev`.**
- **Single-Line Conventional Commits:** `<type>(<scope>): <description>` (<= 72 chars, single lowercase scope, imperative mood, zero body paragraphs, zero native emoji).
- **Atomic Sub-Phase Discipline (`1 Sub-Phase = 1 Commit`):** Every Sub-Phase `X.Y` commits code + automated tests + inline updates to `docs/CURRENT_STATE.md`, `docs/HANDOFF.md`, `docs/ROADMAP.md`, and `docs/agent-logs/YYYY-MM-DD.md` together.
- **No Remote Push Without Approval:** Never push to `origin` (`https://github.com/riiicil/rj-musmul.git`) or merge into `dev`/`main` without explicit owner authorization.

---

## 5. Hard Safety Rules

1. **NEVER** stage or commit `/bahan/`, `/scratch/`, `node_modules/`, `electron/dist/`, `dist/`, `releases/`, `*.sqlite3*`, `*.db*`, `vault.json`, `*.key`, `*.pem`, `*.conf`, `logs/`, `*.log`, `/tools/`, `/runtime/`, or `*.exe` / `*.zip`.
2. **NEVER** run `scripts/check_no_emoji.mjs` with `bahan/` or `scratch/` included.
3. Verify `git diff --cached --name-only` contains zero forbidden paths before every commit.
