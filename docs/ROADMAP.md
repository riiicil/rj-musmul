# Roadmap — RJ Musmul

## Phase 0 — Repository Bootstrap, Governance & Spikes (`task/repo-bootstrap-governance`)
- [x] `0.1` `chore(repo): initialize workspace layout, licenses, and hygiene gates` (`a3d3156`)
- [x] `0.2` `docs(governance): author agents handbook, design tokens, and roadmap`
- [ ] `0.3` `feat(electron): scaffold hardened electron 45 shell, sqlite store, and vault`
- [ ] `[OWNER CHECKPOINT 0]` Review spikes `S-01`/`S-04` and approve merge to `dev`

## Phase 1 — Fail-Closed Hybrid Network & Interactive Deck (`task/hybrid-network-interactive-deck`)
- [ ] `1.1` `feat(network): implement fail-closed socks5 forwarder and route gate`
- [ ] `1.2` `feat(network): add wireguard, xray, ssh parsers and verified sidecar supervisor`
- [ ] `1.3` `feat(deck): build isolated multi-account webcontentsview deck and bounds guard`
- [ ] `1.4` `feat(deck): add folders, projects, agent radar, and trusted auto-approve`
- [ ] `1.5` `feat(ui): implement raycast dark deck, network drawer, and settings pages`
- [ ] `[OWNER CHECKPOINT 1]` Live multi-account, VPN fail-closed, download, and modal z-order test

## Phase 2 — Direct Muse Gateway, AI Workforce & Studio (`task/direct-gateway-workforce-studio`)
- [ ] `2.1` `feat(gateway): port noise xx protobuf direct channel and hidden light page`
- [ ] `2.2` `feat(workforce): implement ai employees, snapshots, account swap, and tasks`
- [ ] `2.3` `feat(studio): implement image 2 and video 2 queue, batches, chains, and library`
- [ ] `2.4` `feat(ui): build workforce and studio vanilla esm pages`
- [ ] `[OWNER CHECKPOINT 2]` Live Direct Gateway probe, Employee sync, Swap, and Studio check

## Phase 3 — Agent API, Muse Code Proxy & Analytics (`task/agent-api-proxy-analytics`)
- [ ] `3.1` `feat(api): add hardened rest v1, stateless mcp 33 tools, and oauth 2.1`
- [ ] `3.2` `feat(proxy): implement muse code hot-switch proxy and usage analytics`
- [ ] `3.3` `feat(ui): build connect, api keys, proxy presets, and analytics dashboard`
- [ ] `[OWNER CHECKPOINT 3]` Verify external MCP client and Muse Code CLI hot-switch

## Phase 4 — Gateway-Backed Group Chat & Mobile Relay (`task/group-chat-mobile-relay`)
- [ ] `4.1` `feat(groupchat): build gateway-backed multi-account group chat engine`
- [ ] `4.2` `feat(relay): add e2ee mobile companion pwa relay and self-host worker`
- [ ] `4.3` `[DEFERRED -> 0.2.x+]` `feat(room): integrate optional supabase room and broadcast client`
- [ ] `[OWNER CHECKPOINT 4]` Verify multi-account Commander chat and mobile QR pairing

## Phase 5 — Packaging, Hardening & `0.1.0` Release (`task/packaging-hardening-release`)
- [ ] `5.1` `build(packaging): configure nsis, portable, fuses gate, and cdp smoke`
- [ ] `[OWNER CHECKPOINT 5]` Final sign-off before merging `dev` -> `main` and tagging `v0.1.0`
