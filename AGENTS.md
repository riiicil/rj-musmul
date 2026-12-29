# AGENTS.md — RJ Musmul

> **Lean entry-point router.** Read this first, then consult only the docs relevant to your task.

## Project Identity

**RJ Musmul** (`0.1.0`) is a local-first, hardened Windows desktop workstation for isolated Meta Muse (`muse.ai`) accounts, fail-closed VPN/proxy routing, pure-TS Noise XX + Protobuf automation, and AI workforce workflows.
- **Stack:** Electron 45 + Node 22+ TypeScript (zero Python) + `node:sqlite` WAL + OS `safeStorage` `vault.json` + Zero-Build Vanilla HTML/CSS/ESM UI (`DESIGN.md` Raycast Dark Precision).
- **Policy:** English-only (`0.x`), **zero native emoji** anywhere (Lucide SVGs in UI; `[COMPLETE]` tags in docs), root `package.json` is canonical SemVer.

## Documentation Router

| Topic | Authoritative Doc |
| :--- | :--- |
| Design tokens, teal accent & UI craft | [`DESIGN.md`](DESIGN.md) |
| Documentation map & `0.1.0` repo tree | [`docs/INDEX.md`](docs/INDEX.md) |
| Templates & zero-emoji doc standards | [`docs/DOCS_STYLE.md`](docs/DOCS_STYLE.md) |
| Architecture, 7 fuses, `WebContentsView`, `D-3`/`D-4`, Tray, Sessions, Daily Logger, 5-tab Settings, UI chrome & packaging | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Branches, Conventional Commits, SemVer & push policy | [`docs/GIT_POLICY.md`](docs/GIT_POLICY.md) |
| Live subsystem inventory & test results | [`docs/CURRENT_STATE.md`](docs/CURRENT_STATE.md) |
| Latest handoff state & gotchas | [`docs/HANDOFF.md`](docs/HANDOFF.md) |
| Phases 0–5 checklist & deferred items | [`docs/ROADMAP.md`](docs/ROADMAP.md) |
| ADRs (`ADR-001`..`ADR-008`) & spikes (`S-01`..`S-04`) | [`docs/DECISIONS.md`](docs/DECISIONS.md) |
| Daily logs (newest entry at top) | [`docs/agent-logs/`](docs/agent-logs/) |

## Hard Safety & Non-Negotiable Rules

1. **Forbidden Paths:** Never stage/commit `/bahan/`, `/scratch/`, `node_modules/`, `electron/dist/`, `dist/`, `releases/`, `*.sqlite3*`, `*.db*`, `vault.json`, `*.key`, `*.pem`, `*.conf`, `logs/`, `*.log`, `/tools/`, `/runtime/`, `*.exe`, or `*.zip`. Check `git diff --cached --name-only` before every commit.
2. **Emoji Scan:** Never run `scripts/check_no_emoji.mjs` with `bahan/` or `scratch/` included.
3. **Git & Remote:** Never commit to `main`/`dev`; follow `1 Sub-Phase = 1 Commit` with inline doc updates; never push to `origin` or merge into `dev`/`main` without owner approval.
4. **Security & Isolation:** Zero telemetry. Default/error account route is `Blocked` (never fall back to real IP). `preload-muse.ts` exposes **zero shell IPC**. Secrets stay in `vault.json` only.
5. **Direct Gateway (`D-4`):** No DOM scraping; Supabase Room (formerly 4.3) is `[DEFERRED -> 0.2.x+]`.
