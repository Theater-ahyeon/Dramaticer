# World lore, assets & settings

World lore, assets & settings lets a user switch writing modes and I11 compute profiles, inspect story lore and embedded studios (Luker Panel Studio, Audio & BGM Studio) inside the Workbench `设定与写作` tab, manage cross-story assets in the 6-tab Assets Studio (`/assets`), and configure model connections, dual-track appearance, light hot backup, and diagnostics on `/settings`.

## Sub-features

- `workbench-settings-tab` opens `next-workbench-panel-settings` (via `next-workbench-tab-settings` or `/stories/<storyId>/lore`), exposing writing mode buttons (`快速`/`规划`/`深度`), `next-compute-profile-select`, `next-workbench-panel-studio-btn`, `next-workbench-audio-studio-btn`, `next-export-template-btn`, and per-story lore entries.
- `assets-studio-tabs` opens `/assets` (`next-nav-assets`) and renders the 6 first-class asset tabs (`角色档案`, `设定库`, `预设与采样`, `文本变换`, `主角人设`, `快捷指令`).
- `settings-three-groups` renders all 3 groups on `/settings` (`next-settings-models`, `next-settings-assets`, `next-settings-app`) simultaneously without horizontal overflow.
- `settings-dual-track-and-backups` exposes Paper & Ink theme/accent buttons, dual-track appearance inputs (`next-settings-avatar-input`, `next-settings-wallpaper-input`, `next-settings-font-input`, `next-settings-custom-css`), `?safe_css=1` escape banner (`next-settings-safe-css-banner`), `next-export-light-backup-btn`, and `next-export-diagnostics-btn`.

## How to get to it (user POV)

- On `/stories/<storyId>/play`, open `工作台` → `设定与写作` (`next-workbench-tab-settings`) or visit `/stories/<storyId>/lore`.
- Choose `资产库` (`next-nav-assets` → `/assets`) in `next-nav-bar` to edit reusable character cards, global lorebooks, presets/sampling, regex scripts, personas, and quick replies.
- Choose `设置` (`next-nav-settings` → `/settings`) in `next-nav-bar` to probe model channels, jump to asset studios, customize appearance, or export backups/diagnostics.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` created (e.g. demo story).
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify Workbench Settings & Lore tab.** Open `/stories/<storyId>/lore` (or click `next-workbench-toggle` → `next-workbench-tab-settings`). Wait for `next-workbench-panel-settings`, verify `next-compute-profile-select`, `next-workbench-panel-studio-btn`, `next-workbench-audio-studio-btn`, and `next-export-template-btn` are visible.
- **Verify Assets Studio (`/assets`).** Click `browser click --run <runId> --testid "next-nav-assets"`, wait for `browser wait-url --run <runId> --match "re:/assets"`, confirm `browser state --run <runId>` has `overflowPx: 0` and empty `pageErrors`, and capture `browser screenshot --run <runId> --out lore-and-settings/assets-studio.png`.
- **Verify 3-group Settings page (`/settings`).** Click `browser click --run <runId> --testid "next-nav-settings"`, wait for `next-settings-view`, `next-settings-models`, `next-settings-assets`, `next-settings-app`, `next-export-light-backup-btn`, and `next-export-diagnostics-btn`.
- **Verify `?safe_css=1` escape hatch.** Navigate to `/settings?safe_css=1` and wait for `browser wait --run <runId> --testid "next-settings-safe-css-banner"`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser screenshot --run <runId> --out lore-and-settings/settings.png`, `browser aria --run <runId> --out lore-and-settings/settings.aria.txt`, and `browser console --run <runId> --out lore-and-settings/console.json`.

## Gotchas

- All three Settings groups (`next-settings-models`, `next-settings-assets`, `next-settings-app`) render together in a single scroll flow on `/settings`; there are no hidden group tabs.
- I6 requires writing modes (`快速` / `规划` / `深度`) to switch only via explicit player clicks; I11 keeps `computeProfile` defaulted to `lean` until manually changed by the player.
- Never import private character cards from `eval-private/` or personal directories (I2); use synthetic `chara_card_v2` fixtures for card/lore tests.
