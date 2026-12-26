# Changelog — RJ Musmul

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
-

### Changed
-

### Fixed
-

## [0.1.0-dev.0] - 2026-12-26

### Added
- **Repository Bootstrap & Hygiene**: Initialized `RJ_Musmul` pnpm workspace (`0.1.0-dev.0`), `.gitattributes`, `.gitignore` (strictly blocking `/bahan/` and `/scratch/`), MIT `LICENSE`, `THIRD_PARTY_LICENSES.md`, `scripts/check_no_emoji.mjs`, `scripts/sync_version.mjs`, and `scripts/check.ps1`.
- **Governance & Design System**: Installed Raycast `DESIGN.md` via `npx getdesign@latest add raycast` with RJ Musmul Suite overrides, plus full RJ Suite governance docs mirroring `RJ_Auto_Metadata` (`AGENTS.md`, `CLAUDE.md`, `docs/*`).
- **Hardened Electron 45 Shell & Storage**: Scaffolded Electron `45.6.1` (`app://rjmm/`, 7 `electronFuses`, shell-only `preload.ts`), `node:sqlite` WAL store (`db.ts`) with `quick_check` and `VACUUM INTO` backups, OS `safeStorage` vault (`vault.ts`), minimal progressive Zero-Build Vanilla ESM UI (`[icon RJ] Musmul`, `Deck` + `Settings`, uncluttered HUD footer), offline tests, and Spikes `S-01` / `S-04` (`[GO]`).
