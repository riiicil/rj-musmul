# CLAUDE.md — RJ Musmul

See [`AGENTS.md`](AGENTS.md) for the complete mandatory agent handbook, reading order, technical standards, git policy, and safety rules.

Key invariants at a glance:
- **Stack:** Hardened Electron 45 + Zero-Build Vanilla HTML/CSS/ESM (`Raycast Dark Precision`, teal accent `#079183`/`#14b8a6`) + Pure TypeScript Core (zero Python sidecar) + `node:sqlite` + `safeStorage`.
- **UI:** `[icon RJ] Musmul` 36px titlebar, progressive 48px left icon rail (implemented routes only), minimal 46px HUD footer (2–3 pills max), **English-only**, **strict zero native emoji**.
- **Git:** `1 Sub-Phase = 1 Atomic Commit` on `task/<kebab-case>`, single-line Conventional Commit <= 72 chars, never commit `/bahan/` or `/scratch/`, never push to `origin` without owner approval.
- **Versioning:** `0.x.x` SemVer starting at `0.1.0-dev.0`.
