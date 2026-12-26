# Documentation Index — RJ Musmul

> **Purpose**: Central navigation map and reading order for all governance, architecture, design, and operational documents in the **RJ Musmul** repository.

---

## 1. Required Reading Order for Agents

Every AI coding agent and contributor must read these documents in order before modifying any code:

| Order | Document | Role & Scope |
| :---: | :--- | :--- |
| **1** | [`AGENTS.md`](../AGENTS.md) | Root governance policy, Electron/partition security boundaries, zero-emoji & progressive UI rules, and atomic Sub-Phase commit loop (`1 Sub-Phase = 1 Commit`). |
| **2** | [`DESIGN.md`](../DESIGN.md) | Raycast Dark Precision design tokens (`npx getdesign@latest add raycast`), `Inter` `ss03` typography, teal accent override, and RJ Musmul UI overrides. |
| **3** | [`docs/INDEX.md`](INDEX.md) | This documentation map and target repository directory layout. |
| **4** | [`docs/DOCS_STYLE.md`](DOCS_STYLE.md) | Formatting standards, Zero Native Emoji rule, and mandatory templates for `CURRENT_STATE`, `HANDOFF`, `DECISIONS`, `CHANGELOG`, and `agent-logs`. |
| **5** | [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) | Target `0.1.0` hardened Electron 45 + pure TypeScript architecture, dual-mode Muse engine, hybrid fail-closed network, storage/vault contracts, and 3-layer test strategy. |
| **6** | [`docs/GIT_POLICY.md`](GIT_POLICY.md) | Branch topology (`main`, `dev`, `task/<kebab-case>`), Conventional Commits, merge policy, remote push policy, and `0.x.x` SemVer synchronization rules. |
| **7** | [`docs/CURRENT_STATE.md`](CURRENT_STATE.md) | Live phase status, branch matrix, subsystem inventory, and test/build status. |
| **8** | [`docs/HANDOFF.md`](HANDOFF.md) | High-signal operational continuity brief from the immediate prior session. |
| **9** | [`docs/ROADMAP.md`](ROADMAP.md) | Phases 0–5 (`0.1`–`5.1`) execution checklist, deferred items, and verification gates. |
| **10** | [`docs/DECISIONS.md`](DECISIONS.md) | Formal Architectural Decision Records (`ADR-001`..`ADR-008`) and Pre-Build Spike verdicts (`S-01`..`S-04`). |
| **11** | [`docs/agent-logs/`](agent-logs/) | Daily chronological flight recorder logs (`YYYY-MM-DD.md`, newest entry at top). |

---

## 2. Repository Layout (`0.1.0-dev.0`)

```text
RJ_Musmul/
├── AGENTS.md                        # Root agent governance & required reading order
├── CLAUDE.md                        # Thin governance pointer to AGENTS.md
├── DESIGN.md                        # Raycast Dark Precision design system + RJ Musmul overrides
├── README.md                        # User & developer quickstart (MIT, 0.1.0-dev.0)
├── CHANGELOG.md                     # Keep-a-Changelog SemVer release log
├── LICENSE                          # MIT License (Copyright 2026 Riiicil)
├── THIRD_PARTY_LICENSES.md          # Donor MIT notices (muse-deck, muse-switcher, muse4ai, muse2api) & sidecars
├── package.json                     # Root workspace manifest (0.1.0-dev.0) & scripts
├── pnpm-lock.yaml                   # Locked Node/Electron dependency graph
├── pnpm-workspace.yaml              # Workspace packages (electron)
├── .gitattributes                   # LF/CRLF line ending normalization rules
├── .gitignore                       # Strictly ignores /bahan/, /scratch/, node_modules, dist, sqlite, vault, /tools/
├── bahan/                           # Local read-only donor clones: muse-deck/, muse-switcher/, muse4ai/ (gitignored)
├── scratch/                         # Temporary spike harnesses & diagnostics (gitignored)
├── resources/icons/                 # Application icons (app.ico, app.png)
├── docs/                            # Governance, Architecture, Roadmap, Decisions & Logs
├── electron/                        # Hardened Electron 45 shell & pure TypeScript backend core
│   ├── package.json                 # Electron 45.6.1, 7 electronFuses, NSIS + Portable build config
│   ├── tsconfig.json                # Strict TypeScript config
│   └── src/
│       ├── main.ts                  # app://rjmm/ protocol, storage init, IPC, hardened BrowserWindow
│       ├── preload.ts               # Shell-only IPC bridge (window.rjMusmul)
│       └── storage/{db,vault}.ts    # node:sqlite WAL store & OS safeStorage DPAPI vault
├── frontend/                        # Zero-Build Vanilla HTML + CSS (@layer) + ES Modules UI
│   ├── index.html, app.js, router.js, state.js
│   ├── assets/{logo_rj.png,fonts/}  # Offline bundled Inter, JetBrains Mono, Plus Jakarta Sans
│   ├── styles/{tokens,reset,layout,components,pages}.css
│   ├── components/{icons,toast,dialog_modal}.js
│   ├── services/ipc_bridge.js
│   └── pages/{deck,settings}.js     # Progressive Phase 0-1 routes only (no placeholder tabs)
├── tests/
│   ├── core/storage.test.mjs        # Offline node --test storage & vault suites
│   └── frontend/{_dom_shim.mjs,shell_and_router.test.mjs}
└── scripts/                         # check.ps1, check_no_emoji.mjs, sync_version.mjs, verify_electron_fuses.mjs
```
