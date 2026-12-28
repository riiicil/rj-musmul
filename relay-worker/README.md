# RJ Musmul — Self-Hosted E2EE Mobile Companion Relay (Cloudflare Worker)

Optional self-hosted Cloudflare Worker + Durable Object (`RelayRoom`) that lets you reach your desktop **RJ Musmul** instance from your phone when you are away from your local Wi-Fi or Tailscale network.

## Security Model

- **Zero plaintext visibility:** Desktop host and mobile PWA encrypt every RPC request and response locally using **AES-256-GCM** (`AAD = "rjmm-relay-v1"`) with a 32-byte key shared strictly via the URL fragment (`#relay=...&room=...&k=...`), which is never transmitted to the Worker.
- **No token in query strings:** The desktop host authenticates over WebSocket subprotocols (`['rjmm-relay-v1', 'auth.<hostToken>']`). On first host connection for a room, the Durable Object stores `SHA-256(hostToken)` and compares subsequent host connections in constant time.
- **Opaque routing with hard limits:** Frames are capped at 64 KiB, rooms allow at most 16 mobile clients, per-socket rate limiting enforces 180 frames per 10 seconds, strict CSP is emitted on all responses, `/ws` rejects mismatched browser `Origin` headers, and no wildcard CORS headers are emitted.
- **Optional `RELAY_SECRET` gate:** Disabled when unset. When configured as a Cloudflare Worker secret (`wrangler secret put RELAY_SECRET`), `/ws` upgrades require a matching value via the `X-Relay-Secret` header or the `secret.<value>` WebSocket subprotocol, compared via SHA-256 in constant time.
- **Self-hosted PWA assets:** Wrangler bundles `../frontend/mobile` directly into the same Worker origin so pairing URLs (`<workerBase>/m/#relay=...`) never depend on any third-party host.

## Quick Deploy

> [!IMPORTANT]
> Run Wrangler from inside the `relay-worker/` directory so `wrangler.toml` resolves `../frontend/mobile`.

1. Enter `relay-worker` and authenticate with your Cloudflare account:
   ```bash
   cd relay-worker
   npx wrangler login
   ```
2. Deploy the Worker and Durable Object:
   ```bash
   npx wrangler deploy
   ```
3. Copy your deployed `https://` Worker URL (for example, `https://rj-musmul-relay.<your-subdomain>.workers.dev`).
4. In **RJ Musmul -> Settings -> Network & Routing -> Mobile Companion**, paste your Worker URL, click **Test**, enable the companion relay, and generate a **Worker** pairing QR code.

## Local Development

```bash
cd relay-worker
npx wrangler dev
```

For local testing, RJ Musmul accepts `http://127.0.0.1:<port>` or `http://localhost:<port>` as a Worker URL in addition to `https://` URLs.

## Endpoints

- `GET /health` — Returns `{ "ok": true, "service": "rj-musmul-relay", "version": 1, "protocol": "rjmm-relay-v1" }`.
- `GET /ws?room=<room>&role=host|client` — WebSocket upgrade routed to the room's `RelayRoom` Durable Object.
- `GET /m/` and `GET /` — Serves the static Mobile Companion PWA from `frontend/mobile/`.
