# World lore, assets & settings

World lore, assets & settings lets a user switch writing modes and I11 compute profiles, inspect story lore and embedded studios (Luker Panel Studio, Audio & BGM Studio) inside the Workbench `设定与写作` tab, manage cross-story assets in the 6-tab Assets Studio (`/assets`), and configure model connections, dual-track appearance (including `#dramaticer-user-css` and `?safe_css=1`), light hot backup, and diagnostics on `/settings`.

## Sub-features

- `workbench-settings-tab` opens `next-workbench-panel-settings` (via `next-workbench-tab-settings`, `Alt+4`, or `/stories/<storyId>/lore`), exposing writing mode buttons (`快速`/`规划`/`深度`), per-story `next-compute-profile-select`, mutually exclusive `next-workbench-panel-studio-btn` (`panel-studio`) and `next-workbench-audio-studio-btn` (`audio-bgm-studio`), `next-export-template-btn`, and a read-only top-12 preview of per-story lore entries.
- `assets-studio-tabs` opens `/assets` (`next-nav-assets` → `assets-studio-page`) and renders the 6 first-class asset tabs (`studio-tab-{profiles,lore,presets,transforms,personas,quick-replies}`) plus `assets-panel-studio-toggle` (`/assets/panel-studio` → `panel-studio`).
- `settings-three-groups` renders all 3 groups on `/settings` (`next-settings-models`, `next-settings-assets`, `next-settings-app`) simultaneously without horizontal overflow, along with global `next-compute-profile-select` and `next-settings-audio-studio-toggle` (`audio-bgm-studio`).
- `settings-dual-track-and-safe-css` exposes Paper & Ink theme/accent buttons, hidden dual-track upload inputs (`next-settings-{avatar,wallpaper,font}-input`), Custom CSS injection (`next-settings-custom-css` + `next-settings-custom-css-save` → `<style id="dramaticer-user-css">`), `?safe_css=1` suppression (`next-settings-safe-css-banner` + detached `#dramaticer-user-css`), `next-export-light-backup-btn`, and `next-export-diagnostics-btn`.

## How to get to it (user POV)

- On `/stories/<storyId>/play`, open `工作台` → `设定与写作` (`next-workbench-tab-settings` / `Alt+4`) or visit `/stories/<storyId>/lore`.
- Choose `资产库` (`next-nav-assets` → `/assets` or `/assets/:tab`) in `next-nav-bar` to edit reusable character profiles, global lorebooks, presets/sampling, text transforms, personas, quick replies, or toggle `Luker 面板工坊` (`assets-panel-studio-toggle`).
- Choose `设置` (`next-nav-settings` → `/settings`) in `next-nav-bar` to probe model channels, jump to asset studios, toggle `语音与 BGM 工坊`, customize appearance/CSS, or export backups/diagnostics.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` created (e.g. demo story).
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify Workbench Settings, Lore & embedded studios.** Open `/stories/<storyId>/lore` and wait for `next-workbench-panel-settings`. Verify `next-compute-profile-select` and `next-export-template-btn`. Click `next-workbench-panel-studio-btn` and wait for `panel-studio`; click `next-workbench-audio-studio-btn` and wait for `audio-bgm-studio` (proving mutual exclusion).
- **Verify Assets Studio (`/assets` + tabs + Panel Studio).** Click `browser click --run <runId> --testid "next-nav-assets"`, wait for `browser wait-url --run <runId> --match "re:/assets"`, then wait for `assets-studio-page` and `studio-tab-profiles` (so lazy chunk finishes loading). Click `studio-tab-lore` (`wait-url --match "re:/assets/lore"`), click `assets-panel-studio-toggle` (`wait --testid "panel-studio"`), verify `browser state` has `overflowPx: 0` and empty `pageErrors`, and capture `lore-and-settings/assets-studio.png`.
- **Verify 3-group Settings page & Audio Studio (`/settings`).** Click `browser click --run <runId> --testid "next-nav-settings"`, wait for `next-settings-view`, `next-settings-models`, `next-settings-assets`, `next-settings-app`, `next-export-light-backup-btn`, `next-export-diagnostics-btn`, and `browser wait --run <runId> --testid "next-settings-avatar-input" --state attached`. Click `next-settings-audio-studio-toggle` and wait for `audio-bgm-studio`.
- **Verify Custom CSS injection & `?safe_css=1` suppression.** Fill `next-settings-custom-css` with `"body { --verify-css-probe: 1; }"`, click `next-settings-custom-css-save`, and confirm `browser wait --run <runId> --selector "#dramaticer-user-css" --state attached`. Navigate to `/settings?safe_css=1` and confirm both `browser wait --run <runId> --testid "next-settings-safe-css-banner"` and `browser wait --run <runId> --selector "#dramaticer-user-css" --state detached`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser screenshot --run <runId> --out lore-and-settings/settings-safe-css.png`, `browser aria --run <runId> --out lore-and-settings/settings.aria.txt`, and `browser console --run <runId> --out lore-and-settings/console.json`.

## Gotchas

- `AssetsStudioPage` is `React.lazy`; always wait on `--testid "assets-studio-page"` (not just `wait-url`) before screenshotting `/assets` to avoid capturing the `"加载中…"` fallback.
- `next-settings-avatar-input`, `next-settings-wallpaper-input`, and `next-settings-font-input` carry HTML `hidden`; default visibility waits time out—use `--state attached` or `browser upload`.
- `?safe_css=1` removes `<style id="dramaticer-user-css">` (custom CSS + custom `@font-face`), but does not strip `--next-user-wallpaper`.
- All three Settings groups render together in one scroll flow on `/settings`, and `/settings` has no logout button (`POST /api/logout` is API-only). Workbench `设定与写作` shows a read-only preview capped at 12 lore entries; I6 requires manual mode switches and I11 defaults `computeProfile` to `lean`.
- Never import private character cards from `eval-private/` or personal directories (I2); use synthetic `chara_card_v2` fixtures for card/lore tests.
