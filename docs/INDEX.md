# Documentation Index — RJ Musmul

> **Purpose**: Central navigation map and reading order for all governance, architecture, design, and operational documents in the **RJ Musmul** repository.

---

## 1. Required Reading Order for Agents

Every AI coding agent and contributor should start at `AGENTS.md` and consult these authoritative documents as needed:

| Order | Document | Role & Scope |
| :---: | :--- | :--- |
| **1** | [`AGENTS.md`](../AGENTS.md) | Lean entry-point router, non-negotiable safety rules, and zero-emoji/no-push boundaries. |
| **2** | [`DESIGN.md`](../DESIGN.md) | Raycast Dark Precision design tokens (`npx getdesign@latest add raycast`), `Inter` `ss03` typography, teal accent override, and RJ Musmul UI overrides. |
| **3** | [`docs/INDEX.md`](INDEX.md) | This documentation map and live `0.1.0` repository directory layout. |
| **4** | [`docs/DOCS_STYLE.md`](DOCS_STYLE.md) | Formatting standards, Zero Native Emoji rule, and mandatory templates for `CURRENT_STATE`, `HANDOFF`, `DECISIONS`, `CHANGELOG`, and `agent-logs`. |
| **5** | [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) | `0.1.0` hardened Electron 45 + pure TypeScript architecture, 7 fuses, dual-mode Muse engine, hybrid fail-closed network, System Tray, unified session/dev isolation, Daily Auto-Log, 5-tab Settings, UI chrome, packaging, and 3-layer test strategy. |
| **6** | [`docs/GIT_POLICY.md`](GIT_POLICY.md) | Branch topology (`main`, `dev`, `task/<kebab-case>`), Conventional Commits, atomic Sub-Phase loop, merge/remote push policy, and `0.x.x` SemVer rules. |
| **7** | [`docs/CURRENT_STATE.md`](CURRENT_STATE.md) | Live phase status, branch matrix, subsystem inventory, and test/build status. |
| **8** | [`docs/HANDOFF.md`](HANDOFF.md) | High-signal operational continuity brief from the immediate prior session. |
| **9** | [`docs/ROADMAP.md`](ROADMAP.md) | Phases 0–5 (`0.1`–`5.4` + release polish) execution checklist, deferred items, and verification gates. |
| **10** | [`docs/DECISIONS.md`](DECISIONS.md) | Formal Architectural Decision Records (`ADR-001`..`ADR-008`) and Pre-Build Spike verdicts (`S-01`..`S-04`). |
| **11** | [`docs/agent-logs/`](agent-logs/) | Daily chronological flight recorder logs (`YYYY-MM-DD.md`, newest entry at top). |

---

## 2. Repository Layout (`0.1.0`)

```text
RJ_Musmul/
├── AGENTS.md                        # Lean entry-point router & hard safety rules
├── CLAUDE.md                        # Thin governance pointer to AGENTS.md
├── DESIGN.md                        # Raycast Dark Precision design system + RJ Musmul overrides
├── README.md                        # Concise user & developer guide (MIT, 0.1.0)
├── CHANGELOG.md                     # High-signal Keep-a-Changelog release summary
├── LICENSE                          # MIT License (Copyright 2026 Riiicil)
├── THIRD_PARTY_LICENSES.md          # Donor MIT notices, fonts OFL-1.1, Lucide ISC, sidecar license texts
├── package.json                     # Root workspace manifest (canonical 0.1.0) & scripts
├── pnpm-lock.yaml                   # Locked Node/Electron dependency graph
├── pnpm-workspace.yaml              # Workspace packages (electron) & allowBuilds config
├── .gitattributes                   # LF/CRLF line ending normalization rules
├── .gitignore                       # Blocks /bahan/, /scratch/, node_modules, dist, releases, sqlite, vault, /tools/
├── bahan/                           # Local read-only donor clones & optional release URLs (gitignored)
├── scratch/                         # Temporary spike harnesses & diagnostics (gitignored)
├── cli/
│   └── rjmusmul.mjs                 # Zero-dependency Node 22+ CLI talking to local REST /v1
├── relay-worker/                    # Optional self-host Cloudflare Worker Durable Object relay
│   ├── src/worker.js
│   ├── wrangler.toml
│   └── README.md
├── resources/icons/                 # Packaged app icons (app.ico, app.png)
├── docs/                            # Governance, Architecture, Roadmap, Decisions & Logs
│   └── agent-logs/                  # 2026-12-26.md .. 2026-12-29.md
├── electron/                        # Hardened Electron 45 shell & pure TypeScript backend core
│   ├── package.json                 # Electron 45.6.1, 7 electronFuses, NSIS + Portable build config
│   ├── tsconfig.json                # Strict TypeScript config
│   ├── build/installer.nsh          # NSIS pre-install/pre-uninstall process-close hooks
│   └── src/
│       ├── main.ts                  # app://rjmm/ protocol, tray, IPC, storage, lifecycle & teardown
│       ├── paths.ts                 # Unified packaged/dev userData & sessionData resolver + legacy migration
│       ├── preload.ts               # Shell-only IPC bridge (window.rjMusmul)
│       ├── preload-muse.ts          # Zero-shell-IPC isolated preload for muse.ai partitions
│       ├── storage/                 # db.ts (WAL v9), vault.ts (AsyncVault DPAPI), backup.ts (.rjmmbak)
│       ├── network/                 # directConnection, forwarder, routeGate, wgconf, altroute, sidecarManager, hybridRouter, ipProbe, isolation, filePicker, autoConnect
│       ├── deck/                    # bounds, deckManager, downloadFinalizer, organize, radar, autoapprove
│       ├── gateway/                 # Noise XX + Protobuf Direct Gateway, gatewayPage, httpChannel, fakeGateway, fakeMuseFs
│       ├── workforce/               # lease, blobs, zip, employee*, taskService, studio*, imageFitElectron
│       ├── api/                     # REST /v1, OpenAPI 3.1, 33-tool MCP, ES256 OAuth 2.1, cloudflared tunnel
│       ├── addons/                  # museCodeConfig, museCodeProxy, usageTracker, groupChat, mobileRelay, qrCode
│       └── lifecycle/               # dailyLogger.ts (14-day + 12-rule redaction), teardown.ts
├── frontend/                        # Zero-Build Vanilla HTML + CSS (@layer) + ES Modules UI
│   ├── index.html, app.js, router.js, state.js
│   ├── assets/{app_icon.png,logo_rj.png,fonts/}  # Offline Inter, JetBrains Mono, Plus Jakarta Sans
│   ├── styles/{tokens,reset,layout,components,pages}.css
│   ├── components/                  # icons, route_status, toast, tooltip, pagination, dialog_modal, modal_focus, custom_select, custom_controls
│   ├── services/                    # ipc_bridge, settings_autosave, sound, markdown_lite, mermaid_lite
│   ├── pages/                       # deck, workforce, studio, connect, groupchat, settings (5 tabs)
│   └── mobile/                      # Zero-build E2EE Mobile Companion PWA (sw.js v2, pure-JS AES-GCM, offline fonts)
├── tests/
│   ├── core/                        # 34 offline node --test suites covering all backend subsystems & packaging
│   └── frontend/                    # _dom_shim.mjs + 7 DOM test suites across all routes & Mobile PWA
└── scripts/                         # check.ps1, build.ps1, cdp_smoke.mjs, check_no_emoji.mjs, sync_version.mjs, verify_electron_fuses.mjs, build_gateway_page.mjs, fetch-{wireproxy,xray}.mjs, lib_launcher.ps1, dev.ps1, app.{ps1,bat}
```
