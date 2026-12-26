# Git Policy — RJ Musmul

## 1. Branch Hierarchy

```mermaid
flowchart TD
    Main["main (Stable Releases Only)"]
    Dev["dev (Active Integration Branch)"]
    Task0["task/repo-bootstrap-governance (Phase 0)"]
    Task1["task/hybrid-network-interactive-deck (Phase 1)"]
    Task2["task/direct-gateway-workforce-studio (Phase 2)"]

    Main --> Dev
    Dev --> Task0
    Task0 -->|"git merge --no-ff"| Dev
    Dev --> Task1
    Task1 -->|"git merge --no-ff"| Dev
    Dev --> Task2
    Task2 -->|"git merge --no-ff"| Dev
```

- **`main`**: Production and stable releases only. Direct commits to `main` are strictly forbidden.
- **`dev`**: Active integration branch. All completed `task/*` branches merge into `dev` via `--no-ff`.
- **`task/*`**: Working branches branched from `dev`. All feature implementation, refactoring, tests, and documentation updates occur exclusively in task branches.

---

## 2. Branch Naming Conventions

Format: `task/<kebab-case-description>`

- Short, descriptive, and all lowercase with hyphen-separated words.
- **Do NOT include phase number prefixes** (use `task/hybrid-network-interactive-deck`, never `task/phase1-network`).

| Phase | Canonical Task Branch Name | Invalid Branch Name |
| :--- | :--- | :--- |
| **Phase 0** | `task/repo-bootstrap-governance` | `task/phase0-init` |
| **Phase 1** | `task/hybrid-network-interactive-deck` | `task/phase1-network` |
| **Phase 2** | `task/direct-gateway-workforce-studio` | `task/phase2-gateway` |
| **Phase 3** | `task/agent-api-proxy-analytics` | `task/phase3-api` |
| **Phase 4** | `task/group-chat-mobile-relay` | `task/phase4-chat` |
| **Phase 5** | `task/packaging-hardening-release` | `task/phase5-release`, `release/v0.1.0` |

---

## 3. Atomic Sub-Phase Commit Discipline & Conventional Commits

Every Sub-Phase (`0.1` through `5.1`) equals **1 Atomic Commit** that bundles implementation code, automated tests, and updated governance documentation (`docs/CURRENT_STATE.md`, `docs/HANDOFF.md`, `docs/ROADMAP.md`, and `docs/agent-logs/YYYY-MM-DD.md`) in the **same commit**. (Only governance-bootstrap Sub-Phase `0.2` produces a docs-only commit.)

```text
<type>(<scope>): <description>
```

- **Single-Line Only (No Body)**: Commit messages must be a single line only — do **NOT** add body paragraphs, `WHY:` lines, bullet points, or multi-line explanations.
- **Subject Line**: Maximum 72 characters, lowercase type and single scope, imperative mood, zero native emoji.
- **Single Scope Only**: Always use one lowercase scope token inside parentheses (`<type>(<scope>):`); comma-separated multi-scopes (such as `fix(a,b):`) are prohibited.
- **Allowed Types**: `feat`, `fix`, `refactor`, `docs`, `style`, `chore`, `test`, `perf`, `build`.

---

## 4. Merge Policy

When all Sub-Phases of a phase are complete and verified (and only after owner confirmation):
```powershell
git checkout dev
git merge --no-ff task/<branch-name> -m "merge: branch 'task/<branch-name>' into dev"
git push origin dev
git branch -d task/<branch-name>
```

---

## 5. Remote Push Policy

- **Configured Private Remote**: `origin` -> `https://github.com/riiicil/rj-musmul.git`
- **No Unauthorized Remote Pushes**: AI agents and scripts must **NEVER** push branches or tags to `origin` without explicit owner authorization, and must verify `.gitignore` blocks all sensitive/local artifacts before any approved push.
- Remote branch pruning (`git push origin --delete ...`) is permitted only when explicitly authorized by the repository owner.

---

## 6. Prohibited Files & Repository Hygiene

The following files and directories must never be tracked or committed:
- Package managers and caches: `node_modules/`, `.pnpm-store/`, `*.tsbuildinfo`.
- Build outputs and binaries: `dist/`, `releases/`, `electron/dist/`, `electron/out/`, `build/`, `*.exe`, `*.zip`, `*.dmg`, `*.AppImage`, `*.deb`.
- Databases, vaults, configs, and credentials: `*.sqlite3*`, `*.db*`, `*.sqlite`, `vault.json`, `safe_storage*.bin`, `.env`, `.env.*`, `*.env`, `*.key`, `*.pem`, `*.conf`.
- Local sidecar binaries and transient runtime folders: `/tools/`, `/runtime/`, `electron/resources/tools/wireproxy*`, `electron/resources/tools/xray*`, `electron/resources/tools/cloudflared*`.
- Runtime logs, donor clones, and scratch dirs: `logs/`, `*.log`, `/bahan/`, `/scratch/`.

---

## 7. Release & Versioning Policy

The project strictly follows **Semantic Versioning 2.0.0 (SemVer)** (`vX.Y.Z`: `MAJOR.MINOR.PATCH`), starting in the **`0.x.x`** pre-1.0 development series (`0.1.0-dev.0` -> `0.1.0`).

### A. Version Increment Rules
- **MAJOR (`X.0.0`)**: Reserved until the architecture is declared stable for public `1.0.0`.
- **MINOR (`0.X.0`)**: New major capabilities or milestone releases during `0.x.x` (e.g., `0.1.0`, `0.2.0`).
- **PATCH (`0.0.X`)**: Backwards-compatible bug fixes, parser hardening, or documentation fixes.

### B. Version Synchronization
Root **`package.json`** (`"version"`) is the single canonical source of truth for Semantic Versioning (`X.Y.Z` or `X.Y.Z-dev.N`). Before committing release or packaging changes:
1. Run `node scripts/sync_version.mjs` (or `node scripts/sync_version.mjs --check`, enforced by `scripts/check.ps1`) to synchronize:
   - Root `package.json` (canonical SemVer source)
   - `electron/package.json` (exact SemVer)
2. Runtime targets (`electron/src/main.ts`, `frontend/app.js` `#appVersionTag`) resolve the version dynamically at boot, never from hardcoded literals.
3. For stable tags on `main`, ensure `README.md` and `CHANGELOG.md` also reflect the release version.

### C. Release Tagging & Merge Sequence
1. Ensure all verification suites pass (`scripts/check.ps1`: zero-emoji, version sync, Electron `tsc --noEmit`, `tests/core/*.test.mjs`, `tests/frontend/*.test.mjs`) and documentation is synchronized on the working branch.
2. Package installer artifacts (`dist/` NSIS + Portable) and verify `scripts/verify_electron_fuses.mjs` passes `[FUSES_OK]`.
3. Merge the task branch into `dev` using non-fast-forward:
   ```powershell
   git checkout dev
   git merge --no-ff task/<branch-name> -m "merge: branch 'task/<branch-name>' into dev"
   git push origin dev
   git branch -d task/<branch-name>
   ```
4. Merge `dev` into `main` for the official release:
   ```powershell
   git checkout main
   git merge --no-ff dev -m "chore(release): vX.Y.Z"
   ```
5. Create an annotated Git tag matching the version:
   ```powershell
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   ```
6. Push branches and tags to the remote repository only upon explicit user instruction:
   ```powershell
   git push origin main dev --tags
   ```
