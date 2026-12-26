# Git Policy — RJ Musmul

## 1. Branch Hierarchy

- `main`: Stable public/private releases only. Direct commits forbidden.
- `dev`: Active integration branch. Completed `task/*` branches merge via `git merge --no-ff`.
- `task/<kebab-case-description>`: Working branches for every phase. **Never include phase numbers** in branch names.

| Phase | Canonical Task Branch Name |
| :--- | :--- |
| **Phase 0** | `task/repo-bootstrap-governance` |
| **Phase 1** | `task/hybrid-network-interactive-deck` |
| **Phase 2** | `task/direct-gateway-workforce-studio` |
| **Phase 3** | `task/agent-api-proxy-analytics` |
| **Phase 4** | `task/group-chat-mobile-relay` |
| **Phase 5** | `task/packaging-hardening-release` |

## 2. Atomic Sub-Phase Commit Discipline

Every Sub-Phase (`0.1`..`5.1`) equals **1 Atomic Commit** bundling:
1. Implementation code
2. Automated offline tests
3. Inline documentation updates (`docs/CURRENT_STATE.md`, `docs/HANDOFF.md`, `docs/ROADMAP.md`, `docs/agent-logs/YYYY-MM-DD.md`)

Commit message format:
```text
<type>(<scope>): <description>
```
- Single-line subject only (no body paragraphs or bullets).
- Maximum 72 characters, lowercase type and single lowercase scope, imperative mood, zero native emoji.
- Allowed types: `feat`, `fix`, `refactor`, `docs`, `style`, `chore`, `test`, `perf`, `build`.

## 3. Remote Push & Prohibited Paths

- **Remote:** `origin` -> `https://github.com/riiicil/rj-musmul.git` `[Private]`
- **Never push or merge to `dev`/`main` without explicit owner authorization.**
- **Never commit:** `/bahan/`, `/scratch/`, `node_modules/`, `electron/dist/`, `dist/`, `releases/`, `*.sqlite3*`, `*.db*`, `vault.json`, `*.key`, `*.pem`, `*.conf`, `logs/`, `*.log`, `/tools/`, `/runtime/`, `*.exe`, `*.zip`.

## 4. Semantic Versioning (`0.x.x`)

- Canonical source of truth: root `package.json` (`"version"`).
- Initial version: `0.1.0-dev.0`, advancing to `0.1.0` at Phase 5 release readiness (never jumping straight to `1.0.0`).
- Sync `electron/package.json` via `node scripts/sync_version.mjs` (enforced by `scripts/check.ps1`).
