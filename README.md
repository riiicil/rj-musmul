# RJ Musmul

Local-first, hardened desktop workstation for managing isolated [muse.ai](https://muse.ai) accounts, fail-closed VPN/proxy routing, direct protocol automation, and AI workforce workflows.

Built on the RJ Suite architecture: **Electron 45 (Hardened) + Zero-Build Vanilla HTML/CSS/ESM (Raycast Dark Precision) + Pure TypeScript Core**.

> Status: `0.1.0-dev.0` (Phase 0 bootstrap). Not affiliated with Meta Platforms, Inc.

## Architecture Overview

- **Desktop Shell:** Electron 45 with `sandbox: true`, `contextIsolation: true`, OS `safeStorage`, `app://rjmm/` custom protocol, and 7 hardened `electronFuses`.
- **Storage & Vault:** Node 22+ built-in `node:sqlite` (WAL mode, `quick_check`, `VACUUM INTO` backups) and OS-encrypted `vault.json` (`dpapi:` / loud `plain:` fallback) stored under `%LOCALAPPDATA%\.rjmusmul\`.
- **Progressive UI:** Fixed 48px icon rail revealing routes only as each phase ships (`Deck` and `Settings` in Phase 0–1), `[icon RJ] Musmul` 36px titlebar, and a minimal 46px status footer.
- **No Telemetry:** Local-first storage only; zero analytics or third-party cloud relay defaults.

## Development & Verification

```powershell
pnpm install
pnpm run build:electron
pnpm run check
```

## Documentation

Start with [`AGENTS.md`](AGENTS.md) and [`docs/INDEX.md`](docs/INDEX.md).

## License

[MIT](LICENSE) — Copyright (c) 2026 Riiicil. Third-party attributions live in [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md).
