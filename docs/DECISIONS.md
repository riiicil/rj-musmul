# Architectural Decision Records — RJ Musmul

## Locked Owner Decisions (`ADR-001`..`ADR-008`)

### ADR-001 — Project Identity, Repository & Protocol (`D-1`)
- **Status:** `[LOCKED]`
- **Decision:** Project name is **RJ Musmul** (titlebar displays `[icon RJ] Musmul`), repo at `c:\Users\admin\Desktop\git\RJ_Musmul` (`origin`: `https://github.com/riiicil/rj-musmul.git`), `appId: com.rjmusmul.desktop`, custom protocol `app://rjmm/`, runtime data dir `%LOCALAPPDATA%\.rjmusmul\`.

### ADR-002 — Built-in `node:sqlite` Over Native Addons (`D-2`)
- **Status:** `[LOCKED]`
- **Decision:** Use Node 22+ built-in `node:sqlite` (`DatabaseSync`, WAL mode, `quick_check`, `VACUUM INTO` backups) as proven in `muse4ai`, avoiding `electron-rebuild` and native C++ toolchains.

### ADR-003 — Hybrid Sidecar Distribution (`D-3`)
- **Status:** `[LOCKED]`
- **Decision:** Pre-bundle **only `wireproxy`** (~6 MB, ISC) inside `extraResources/tools/` so WireGuard VPN works offline out of the box. Keep **`xray`** (~25 MB, MPL-2.0) and **`cloudflared`** (~55 MB, Apache-2.0) on-demand under `%LOCALAPPDATA%\.rjmusmul\tools\` with pinned SHA-256 verification before every spawn.

### ADR-004 — Gateway-Backed Local Group Chat (`D-4`)
- **Status:** `[LOCKED]`
- **Decision:** Build Phase 4 Local Group Chat directly on `muse4ai`'s Noise XX + Protobuf Direct Gateway (eliminating `muse-switcher`'s fragile DOM scraping and false-done bugs without external Supabase setup). Defer `muse-deck` Supabase Room (`4.3`) to `0.2.x+`.

### ADR-005 — Standalone Zero-Dep CLI Companion (`D-5`)
- **Status:** `[LOCKED]`
- **Decision:** Ship `cli/rjmusmul.mjs` (pure ESM, zero dependencies, runs on system Node 22+, talks to REST `/v1`) in Phase 3. Never rely on `ELECTRON_RUN_AS_NODE` because `runAsNode: false` fuse is locked.

### ADR-006 — English-Only & Strict Zero Native Emoji (`D-6`)
- **Status:** `[LOCKED]`
- **Decision:** Keep all UI copy, error messages, logs, docs, and commits in English for `0.x`, with zero native emoji enforced by `scripts/check_no_emoji.mjs`.

### ADR-007 — Raycast Dark Precision via `getdesign` (`D-7`)
- **Status:** `[LOCKED]`
- **Decision:** Install authoritative `DESIGN.md` using `npx getdesign@latest add raycast`, layered with RJ Suite teal (`#079183`/`#14b8a6`) interactive accent, offline bundled fonts, progressive navigation, and uncluttered HUD footer.

### ADR-008 — SemVer `0.x.x` Progression (`D-8`)
- **Status:** `[LOCKED]`
- **Decision:** Start versioning at `0.1.0-dev.0` and release Phase 5 as `0.1.0` rather than jumping directly to `1.0.0`.

---

## Pre-Build Go/No-Go Spikes (`S-01`..`S-04`)

| Spike ID | Scope | Verdict | Notes |
| :--- | :--- | :---: | :--- |
| **S-01** | `node:sqlite` + Electron 45 + `safeStorage` + `app://rjmm/` + 7 `electronFuses` | `[PENDING]` | Executed in Sub-Phase `0.3`. |
| **S-02** | Interactive `WebContentsView` + hidden `robots.txt` Noise XX coexistence | `[PENDING]` | Requires live `muse.ai` signed-in account. |
| **S-03** | Fail-closed `session.setProxy` + Node SOCKS5 forwarder + `wireproxy` + leak test | `[PENDING]` | Requires live WireGuard `.conf` profile (Phase 1). |
| **S-04** | `WebContentsView` bounds clamping & modal/route auto-hide | `[PENDING]` | Executed in Sub-Phase `0.3`. |
