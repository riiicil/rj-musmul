# Agent Handoff Guide — RJ Musmul

## 1. Immediate Operational State

- **Current Milestone:** Phase 0 (Repository Bootstrap, Governance & Spikes)
- **Active Branch:** `task/repo-bootstrap-governance`
- **Latest Commit:** Sub-Phase `0.2` (in progress) after `a3d3156` (`0.1`)
- **Working Tree:** Active Phase 0 bootstrap
- **Build / Test State:** Hygiene gates (`check_no_emoji.mjs`, `sync_version.mjs`) passing

## 2. Active In-Flight Context

Sub-Phase `0.1` initialized the git repository on `task/repo-bootstrap-governance`, configured `origin` -> `https://github.com/riiicil/rj-musmul.git` (never push without approval), wrote `.gitignore` blocking `/bahan/` and `/scratch/`, added MIT & third-party licenses, and installed hygiene scripts. Sub-Phase `0.2` installed `DESIGN.md` via `npx getdesign@latest add raycast` and authored the governance documentation set.

## 3. Actionable Next Steps

1. **Sub-Phase `0.3`**: Scaffold hardened Electron 45 shell (`electron/package.json` with 7 `electronFuses`, `main.ts`, `preload.ts`), `node:sqlite` WAL store (`storage/db.ts`), `safeStorage` vault (`storage/vault.ts`), minimal progressive Zero-Build Vanilla ESM UI (`Deck` + `Settings`, `[icon RJ] Musmul` titlebar, uncluttered HUD footer), and offline tests.
2. **Spikes `S-01` & `S-04`**: Run offline Electron 45 verification spikes inside `scratch/` and record verdicts in `docs/DECISIONS.md`.
3. **Checkpoint 0**: Stop and report results to the owner before merging or starting Phase 1.

## 4. Critical Gotchas

- Never stage or commit `/bahan/` or `/scratch/` (donor clones contain nested `.git` directories).
- Never push to `origin` without explicit owner approval.
- Keep `runAsNode: false` and `onlyLoadAppFromAsar: true` intact in `electronFuses`.

## 5. How to Run & Verify Locally

```powershell
powershell -ExecutionPolicy Bypass -File scripts/check.ps1
```

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 02 | 2026-12-26 | `task/repo-bootstrap-governance` | `(pending)` | Installed Raycast `DESIGN.md` and governance docs | Sub-Phase `0.3` |
| 01 | 2026-12-26 | `task/repo-bootstrap-governance` | `a3d3156` | Repo init, `.gitignore`, licenses, hygiene gates | Sub-Phase `0.2` |
