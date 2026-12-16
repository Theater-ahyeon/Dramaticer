# Encrypted sync & MCP tool servers

Encrypted sync & MCP tool servers lets a user configure automatic background encrypted sync (`next-sync-panel` in `/settings`: passphrase, enable toggle, LAN peer / WebDAV / S3 transport, poll interval, sync-now and refresh, backed by `/api/sync/status`, `/api/sync/config`, `/api/sync/run`), fall back to manual AES-256-GCM + scrypt encrypted delta export/apply under a collapsed compatibility `<details>`, handle HTTP `409` active-turn/replay sync conflicts, and (when `native.mcp` is enabled) register, discover, and approve external MCP tool servers (`next-mcp-servers-panel`) on `/settings`.

## Sub-features

- `sync-auto-and-manual-delta` renders `next-sync-panel` (`端到端加密自动同步`): passphrase `next-sync-passphrase-input`, background auto-sync enable checkbox, media-on-pull checkbox, transport select (`lan-peer` / `webdav` / `s3`), poll interval, `立即同步` / `刷新状态` / `保存自动同步配置` buttons, status line `next-sync-status`, and conflict banner `next-sync-conflict-banner` on HTTP `409`. The manual delta controls (`next-sync-export-btn`, hidden `next-sync-apply-file-input`, `next-sync-apply-json-input`, `next-sync-apply-btn`, `next-sync-summary-banner`) live inside the default-closed `<details>` labelled `兼容模式：离线手动导出 / 导入加密增量包（.json）` (`NextSyncPanel.tsx:544-593`).
- `mcp-on-demand-panel` remains unmounted (`next-mcp-servers-panel` count = `0`, zero `/api/mcp/*` requests) while `native.mcp` is off, and lazily mounts `next-mcp-servers-panel` when `next-settings-module-toggle-native.mcp` is switched on; the registration form (`next-mcp-{name-input,transport-select,command-input,args-input,url-input,timeout-input,save-btn}`) renders only after clicking `next-mcp-add-btn` (`McpServersPanel.tsx:24-31,213-319`).

## How to get to it (user POV)

- Navigate to `/settings` (`next-nav-settings`) and scroll to `端到端加密自动同步` (`next-sync-panel`). Expand `兼容模式：离线手动导出 / 导入加密增量包（.json）` if you need the manual delta export/apply controls.
- On `/settings`, toggle `MCP 工具服务` (`next-settings-module-toggle-native.mcp`) inside `按需故事模块` (`next-settings-modules`) to reveal `next-mcp-servers-panel` directly below; click `next-mcp-add-btn` to reveal the registration form.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with at least one story present so oplog entries exist.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify encrypted sync round-trip.** On `/settings`, wait for `next-sync-panel` and `next-sync-apply-file-input --state attached`. Fill `next-sync-passphrase-input` with `"verify-sync-pass"`. Export an encrypted delta via `api POST /api/sync/export-delta --run <runId> --json '{"passphrase":"verify-sync-pass"}' --out sync-and-mcp/sync-export.json`, save `.response.body.envelope` to a temporary `.json` file inside `.tmp-verify-dramaticer/runs/<runId>/`. Click the compatibility summary (`browser click --selector 'details > summary'`) to expand the collapsed `<details>`, upload via `browser upload --testid "next-sync-apply-file-input" --file <tmpSyncFile>`, click `next-sync-apply-btn`, and wait for `next-sync-summary-banner`.
- **Verify auto-sync status & manual sync trigger.** Wait for `next-sync-status`, click `刷新状态`, and verify the status line updates without console errors. Configure/save the auto-sync form (`保存自动同步配置`) with a loopback transport only when running against the isolated instance, then click `立即同步` and check `next-sync-status` / `next-sync-conflict-banner` / console.
- **Verify on-demand MCP panel.** Confirm `next-mcp-servers-panel` is absent while `native.mcp` is off. Click `next-settings-module-toggle-native.mcp`, wait for `next-mcp-servers-panel`, click `next-mcp-add-btn`, and wait for `next-mcp-name-input`.
- **Proof.** Capture `sync-and-mcp/mcp-panel.png`, verify `browser state` (`overflowPx: 0`), and check `final/console.json`.

## Gotchas

- The manual delta controls (`next-sync-export-btn`, `next-sync-apply-file-input`, `next-sync-apply-json-input`, `next-sync-apply-btn`) sit inside a default-closed `<details>` (`NextSyncPanel.tsx:544-593`); `browser upload` works on the hidden input, but `browser click` on `next-sync-apply-btn` fails until you expand the summary. The panel heading is `端到端加密自动同步`, not `端到端加密增量同步`.
- `next-sync-apply-file-input` also uses `display: none`; use `--state attached` or `browser upload --file <path>` rather than visibility waits.
- Encrypted delta envelopes routinely exceed Windows' 32 KB CLI argument limit (`ENAMETOOLONG`); always pass large envelopes through `browser upload --testid "next-sync-apply-file-input" --file <path>` instead of `browser fill --value <envelope>`.
- `POST /api/sync/apply-delta` returns HTTP `409` whenever a foreground turn, background replay, or correction session is active (`turns.hasAnyActive()`, `routes-sync.ts:447`; `next-sync-conflict-banner`). `POST /api/sync/run` drives the automatic `SyncEngine.syncNow()` (`routes-sync.ts:341-372`), whose pull path defers conflicting segments instead of overwriting active state.
