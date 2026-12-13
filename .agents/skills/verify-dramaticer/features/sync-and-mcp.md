# Encrypted sync & MCP tool servers

Encrypted sync & MCP tool servers lets a user export and apply AES-256-GCM + scrypt encrypted incremental sync deltas across devices (`next-sync-panel`), handle HTTP `409` active-turn/replay sync conflicts, and (when `native.mcp` is enabled) register, discover, and approve external MCP tool servers (`next-mcp-servers-panel`) on `/settings`.

## Sub-features

- `sync-delta-export-and-apply` renders `next-sync-panel` (`next-sync-status`, `next-sync-passphrase-input`, `next-sync-export-btn`, hidden `next-sync-apply-file-input`, `next-sync-apply-json-input`, `next-sync-apply-btn`), verifies encrypted export/apply round-trip, and renders `next-sync-summary-banner` (or `next-sync-conflict-banner` on HTTP `409`).
- `mcp-on-demand-panel` remains unmounted (`next-mcp-servers-panel` count = `0`, zero `/api/mcp/*` requests) while `native.mcp` is off, and lazily mounts `next-mcp-servers-panel` (`next-mcp-{add-btn,name-input,transport-select,command-input,url-input,save-btn}`) when `next-settings-module-toggle-native.mcp` is switched on.

## How to get to it (user POV)

- Navigate to `/settings` (`next-nav-settings`) and scroll to `端到端加密增量同步` (`next-sync-panel`).
- On `/settings`, toggle `MCP 工具服务` (`next-settings-module-toggle-native.mcp`) inside `按需故事模块` (`next-settings-modules`) to reveal `next-mcp-servers-panel` directly below.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with at least one story present so oplog entries exist.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify encrypted sync round-trip.** On `/settings`, wait for `next-sync-panel` and `next-sync-apply-file-input --state attached`. Fill `next-sync-passphrase-input` with `"verify-sync-pass"`. Export an encrypted delta via `api POST /api/sync/export-delta --run <runId> --json '{"passphrase":"verify-sync-pass"}' --out sync-and-mcp/sync-export.json`, save `.response.body.envelope` to a temporary `.json` file inside `.tmp-verify-dramaticer/runs/<runId>/`, upload it via `browser upload --testid "next-sync-apply-file-input" --file <tmpSyncFile>`, click `next-sync-apply-btn`, and wait for `next-sync-summary-banner`.
- **Verify on-demand MCP panel.** Confirm `next-mcp-servers-panel` is absent while `native.mcp` is off. Click `next-settings-module-toggle-native.mcp` and wait for `next-mcp-servers-panel`.
- **Proof.** Capture `sync-and-mcp/mcp-panel.png`, verify `browser state` (`overflowPx: 0`), and check `final/console.json`.

## Gotchas

- `next-sync-apply-file-input` uses `display: none`; use `--state attached` or `browser upload --file <path>` rather than visibility waits.
- Encrypted delta envelopes routinely exceed Windows' 32 KB CLI argument limit (`ENAMETOOLONG`); always pass large envelopes through `browser upload --testid "next-sync-apply-file-input" --file <path>` instead of `browser fill --value <envelope>`.
- `POST /api/sync/apply-delta` returns HTTP `409` whenever a foreground turn, background replay, or correction session is active (`next-sync-conflict-banner`).
