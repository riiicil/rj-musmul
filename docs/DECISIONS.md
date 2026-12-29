# Architectural Decision Records (ADR) — RJ Musmul

## Index
- [ADR-001: Project Identity, Repository & Custom Protocol (`D-1`)](#adr-001-project-identity-repository--custom-protocol-d-1)
- [ADR-002: Built-in `node:sqlite` Over Native Addons (`D-2`)](#adr-002-built-in-nodesqlite-over-native-addons-d-2)
- [ADR-003: Hybrid Sidecar Binary Distribution (`D-3`)](#adr-003-hybrid-sidecar-binary-distribution-d-3)
- [ADR-004: Gateway-Backed Local Group Chat Over DOM Scraping & Deferred Supabase Room (`D-4`)](#adr-004-gateway-backed-local-group-chat-over-dom-scraping--deferred-supabase-room-d-4)
- [ADR-005: Standalone Zero-Dependency CLI Companion (`D-5`)](#adr-005-standalone-zero-dependency-cli-companion-d-5)
- [ADR-006: English-Only UI & Strict Zero Native Emoji Policy (`D-6`)](#adr-006-english-only-ui--strict-zero-native-emoji-policy-d-6)
- [ADR-007: Raycast Dark Precision via `getdesign` & Progressive Minimal Chrome (`D-7`)](#adr-007-raycast-dark-precision-via-getdesign--progressive-minimal-chrome-d-7)
- [ADR-008: Pre-1.0 Semantic Versioning (`0.1.0-dev.0` -> `0.1.0`) (`D-8`)](#adr-008-pre-10-semantic-versioning-010-dev0---010-d-8)

---

## ADR-001: Project Identity, Repository & Custom Protocol (`D-1`)
- **Status**: ACCEPTED
- **Date**: 2026-12-26
- **Context**: Combining `moccalatte/muse-deck`, `lucaisgrowing/muse-switcher`, and `andrew-babo/muse4ai` into a single RJ Suite desktop application required a stable repository name, private remote, Electron `appId`, custom protocol host, and isolated user-data directory before scaffolding.
- **Decision**: Name the project **RJ Musmul** (displaying `[icon RJ] Musmul` in the 36px titlebar), hosted at `c:\Users\admin\Desktop\git\RJ_Musmul` with private GitHub remote `https://github.com/riiicil/rj-musmul.git`, Electron `appId: com.rjmusmul.desktop`, custom protocol `app://rjmm/`, and runtime data directory `%LOCALAPPDATA%\.rjmusmul\`.
- **Consequences**:
  - **Positive**: Matches RJ Suite naming/isolation conventions (`RJ_Auto_Metadata`, `RJ_Curator`) with zero identifier churn across phases.
  - **Negative / Trade-offs**: Changing the app identifier or protocol later would require migrating user data directories and Electron session storage.

---

## ADR-002: Built-in `node:sqlite` Over Native Addons (`D-2`)
- **Status**: ACCEPTED
- **Date**: 2026-12-26
- **Context**: Native SQLite addons (`better-sqlite3`) require C++ build toolchains and `electron-rebuild` on every Electron version bump. Electron `45.6.1` ships Node `24.23.0` with built-in `node:sqlite` (`DatabaseSync`), already proven in `muse4ai`.
- **Decision**: Use Node's built-in `node:sqlite` (`DatabaseSync`) with `PRAGMA journal_mode=WAL`, `PRAGMA synchronous=NORMAL`, `PRAGMA foreign_keys=ON`, `PRAGMA quick_check` on open, transactional migrations with `VACUUM INTO` rollback, and 7-day rolling daily backups (`electron/src/storage/db.ts`).
- **Consequences**:
  - **Positive**: Zero native compilation, faster installs, clean cross-platform portability, validated `[GO]` in Spike `S-01`.
  - **Negative / Trade-offs**: Emits Node's `ExperimentalWarning: SQLite` at runtime; synchronous API calls must remain short and indexed in the Main Process.

---

## ADR-003: Hybrid Sidecar Binary Distribution (`D-3`)
- **Status**: ACCEPTED
- **Date**: 2026-12-26
- **Context**: `muse-deck` pre-bundles both `wireproxy` (ISC, ~6 MB) and `xray` (MPL-2.0, ~25 MB); `muse4ai` downloads `cloudflared` (Apache-2.0, ~55 MB) on demand; `RJ_Auto_Metadata` keeps external CLI tools on demand to minimize installer footprint and isolate copyleft licenses.
- **Decision**: Pre-bundle **only `wireproxy`** (~6 MB, permissive ISC license) inside `extraResources/tools/` so WireGuard VPN works offline immediately out of the box (protected by NSIS `PREINSTALL`/`PREUNINSTALL` close hooks). Keep **`xray`** (MPL-2.0) and **`cloudflared`** (Apache-2.0) **on demand** under `%LOCALAPPDATA%\.rjmusmul\tools\` with pinned SHA-256 verification before every spawn.
- **Consequences**:
  - **Positive**: Offline-ready WireGuard VPN (+6 MB only) while keeping heavy/optional MPL-2.0 and Apache-2.0 binaries cleanly separated from the core installer.
  - **Negative / Trade-offs**: First use of Xray (`VLESS`/`VMess`) or Cloudflare Tunnel requires an initial verified download; installer must terminate any running `wireproxy.exe` before upgrading.

---

## ADR-004: Gateway-Backed Local Group Chat Over DOM Scraping & Deferred Supabase Room (`D-4`)
- **Status**: ACCEPTED
- **Date**: 2026-12-26
- **Context**: `muse-switcher`'s Group Chat suffered garbled outputs, false-done detections, and turn mix-ups because it relied on 6,832 lines of fragile DOM scraping and `fetch` monkey-patching (`muse_scripts.rs`). `muse-deck` retired its DOM bridge for the same reason, replacing it with an external per-user Supabase Room (`roomchat.mjs`).
- **Decision**: Build Phase 4 **Local Group Chat** directly on `muse4ai`'s pure-TS **Noise XX + Protobuf Direct Gateway** (`wss://hatch.metaaivm.com/v1/noise`), which tracks Muse's real terminal message statuses without DOM scraping or external database setup. Defer `muse-deck`'s optional **Supabase Room (formerly 4.3)** to `0.2.x+`.
- **Consequences**:
  - **Positive**: Eliminates `muse-switcher` reliability bugs while avoiding mandatory Supabase provisioning for users.
  - **Negative / Trade-offs**: Dependent on Meta Muse's gateway wire protocol staying compatible; interactive `WebContentsView` Deck remains decoupled as fallback.

---

## ADR-005: Standalone Zero-Dependency CLI Companion (`D-5`)
- **Status**: ACCEPTED
- **Date**: 2026-12-26
- **Context**: `RJ Musmul` locks Electron's `runAsNode: false` security fuse (`ADR-001` / `verify_electron_fuses.mjs`), preventing `electron.exe` from acting as a CLI runtime via `ELECTRON_RUN_AS_NODE=1`.
- **Decision**: Ship a lightweight, zero-dependency pure-ESM CLI (`cli/rjmusmul.mjs`) in Phase 3 targeting system `node >= 22`, communicating strictly over the local REST `/v1` API.
- **Consequences**:
  - **Positive**: Enables scripting and terminal agent workflows without weakening `electronFuses`.
  - **Negative / Trade-offs**: Users running the CLI directly require Node 22+ installed on `PATH`.

---

## ADR-006: English-Only UI & Strict Zero Native Emoji Policy (`D-6`)
- **Status**: ACCEPTED
- **Date**: 2026-12-26
- **Context**: Donor repos mixed English, Indonesian (`muse-deck`), Vietnamese (`muse4ai`), and Chinese (`muse-switcher`). RJ Suite (`RJ_Auto_Metadata`, `RJ_Curator`) enforces English-only UI/docs/logs and zero native emoji.
- **Decision**: Standardize all UI strings, error codes, logs, documentation, and commit messages in **English only** for `0.x`, with **strict zero native emoji** enforced automatically by `scripts/check_no_emoji.mjs` inside `scripts/check.ps1`.
- **Consequences**:
  - **Positive**: Uniform codebase hygiene, zero translation drift, and consistent RJ Suite visual polish using inline Lucide SVGs.
  - **Negative / Trade-offs**: Localized catalogs (e.g., Bahasa Indonesia) are deferred until post-`0.1.0`.

---

## ADR-007: Raycast Dark Precision via `getdesign` & Progressive Minimal Chrome (`D-7`)
- **Status**: ACCEPTED
- **Date**: 2026-12-26
- **Context**: The owner requested bootstrapping `DESIGN.md` via `npx getdesign@latest add raycast`, using a clean `[icon RJ] Musmul` titlebar, avoiding crowded HUD footers, and avoiding dead placeholder navigation tabs.
- **Decision**: Generate root `DESIGN.md` via `npx getdesign@latest add raycast` with RJ Suite teal (`#079183`/`#14b8a6`) overrides, offline bundled fonts (`Inter`, `JetBrains Mono`, `Plus Jakarta Sans`), `[icon RJ] Musmul` 36px titlebar, progressive 48px left icon rail (only implemented routes rendered), and a calm 46px HUD footer limited to 2–3 essential live pills.
- **Consequences**:
  - **Positive**: Matches `RJ_Auto_Metadata` and `RJ_Curator` visually while keeping early phases clean and uncluttered.
  - **Negative / Trade-offs**: Navigation icons expand phase by phase (`Phase 0-1`: `Deck`, `Settings`; `Phase 2`: `+Workforce`, `+Studio`; `Phase 3`: `+Connect`; `Phase 4`: `+Group Chat`).

---

## ADR-008: Pre-1.0 Semantic Versioning (`0.1.0-dev.0` -> `0.1.0`) (`D-8`)
- **Status**: ACCEPTED
- **Date**: 2026-12-26
- **Context**: As a brand-new greenfield unified desktop app, tagging `1.0.0` before live multi-phase hardening would overstate maturity.
- **Decision**: Start canonical root `package.json` at **`0.1.0-dev.0`**, synchronize `electron/package.json` via `scripts/sync_version.mjs`, and advance to **`0.1.0`** at Phase 5 release readiness.
- **Consequences**:
  - **Positive**: Accurate SemVer signaling during active `0.x.x` iteration.
  - **Negative / Trade-offs**: None.

---

## Pre-Build Go/No-Go Spikes (`S-01`..`S-04`)

| Spike ID | Scope | Verdict | Notes |
| :--- | :--- | :---: | :--- |
| **S-01** | `node:sqlite` + Electron 45 + `safeStorage` + `app://rjmm/` + 7 `electronFuses` | `[GO]` | Verified on Electron `45.6.1` / Node `24.23.0`: `journal_mode=wal`, `VACUUM INTO` backup OK, `safeStorage` DPAPI round-trip OK. Migrated to `*Async` `safeStorage` in Sub-Phase `1.5`. Packaged fuse binary check & `U-04` `[VERIFIED LIVE]` in Sub-Phase `5.1` (`dist/win-unpacked/RJ Musmul.exe` `0.1.0`, `[FUSES_OK]`, 3-session `[CDP_SMOKE_OK]`, `db=WAL(v9)`, `vault=os/dpapi`). |
| **S-02** | Interactive `WebContentsView` + hidden `robots.txt` Noise XX coexistence | `[GO — VERIFIED LIVE at 4a04a38]` | Verified live against signed-in `muse.ai` accounts during Phase 2–4 live E2E sweeps. |
| **S-03** | Fail-closed `session.setProxy` + Node SOCKS5 forwarder + `wireproxy` + leak test | `[GO — VERIFIED LIVE at 4a04a38]` | Verified live against real WireGuard `.conf` profiles (fail-closed routing + exit IP) during Phase 1–4 live sweeps. |
| **S-04** | `WebContentsView` bounds clamping & modal/route auto-hide | `[GO]` | Verified on Electron `45.6.1`: `removeChildView` detach in `0ms`, clamped bounds `{x:48, y:36, width:952, height:618}` for 1000x700 window, clean re-attach. |
