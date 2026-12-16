# World lore, assets & settings

World lore, assets & settings lets a user switch writing modes (I6), adjust I11 compute profiles, bind story presets and quick-reply sets inside the Workbench `设定与写作` tab (`next-workbench-panel-lore`), inspect Cordis 3-tier import diagnostics inside `检视器` (`next-workbench-diagnostics-card`), manage cross-story assets with per-story bindings (`StoryBindBar`) in the 6-tab Assets Studio (`/assets`), and configure model channels/API keys, 5 theme packs (default + 4 reading themes), dual-track appearance (`#dramaticer-user-css` & `?safe_css=1`), on-demand Wave-3 module switches, LAN pairing, and light backups on `/settings`.

## Sub-features

- `workbench-lore-tab` opens `next-workbench-panel-lore` (`next-workbench-tab-lore`, `Alt+4`, or `/stories/<storyId>/lore`), exposing manual writing modes (`快速`/`规划`/`深度`), per-story `next-compute-profile-select`, preset quick-apply (`next-workbench-preset-select` + `next-workbench-preset-apply-btn`), quick-reply binding (`next-workbench-qr-bind-btn`), `next-export-template-btn`, and the full story lore list (`next-wb-lore-toggle-const-<id>` constant toggle, `next-wb-lore-edit-btn-<id>` → `next-wb-lore-edit-input-<id>` → `next-wb-lore-edit-save-<id>` inline edit; `NextWorkbenchSlots.tsx:500-570`).
- `workbench-import-diagnostics` renders `next-workbench-diagnostics-card` in `next-workbench-panel-inspector` (`Alt+I`), showing `next-diagnostics-tier-badge`, hot-switch Cordis profiles (`next-diagnostics-profile-{next-gen-native,native-brain-st-ui,st-full-compat}`), action hints, and compute-profile buttons.
- `assets-studio-and-bind-bar` opens `/assets` (`next-nav-assets` → lazy `assets-studio-page`) with 6 tabs (`studio-tab-{profiles,lore,presets,transforms,personas,quick-replies}`) and `studio-story-bind-bar` inside `lore`, `presets`, `transforms`, and `quick-replies`.
- `settings-channels-and-wizard` renders `next-channels-section` on `/settings` (7 provider templates, add/delete/enable, Base URL, encrypted API key save, fetch/search models, fallback ordering, live probe) and `next-channels-open-wizard` → `next-onboarding-wizard-dialog`.
- `settings-themes-css-lan-modules` renders 5 theme pack buttons (default + 4 reading themes: `next-theme-pack-{default,mist-paper,warm-apricot,cyan-ink-night,pine-soot-care}` → `html[data-theme-pack]`), hidden dual-track inputs (`next-settings-{avatar,wallpaper,font}-input`), `#dramaticer-user-css` & `?safe_css=1`, 4 on-demand module switches (`next-settings-modules`), LAN pairing (`next-settings-lan-card`), and backup/diagnostic exports (`next-export-light-backup-btn`, `next-export-diagnostics-btn`).

## How to get to it (user POV)

- Open `工作台` → `设定与写作` (`next-workbench-tab-lore`, `Alt+4`) or visit `/stories/<storyId>/lore`; open `检视器` (`next-workbench-tab-inspector`, `Alt+I`) for import diagnostics.
- Click `资产库` (`next-nav-assets` → `/assets` or `/assets/:tab`) to manage profiles, lorebooks, presets, text transforms, personas, and quick replies.
- Click `设置` (`next-nav-settings` → `/settings`) for channels, asset shortcuts, appearance/theme packs/CSS, on-demand modules, LAN pairing, and encrypted sync (`sync-and-mcp.md`).

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` created.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify Workbench `lore` & `inspector` diagnostics.** Open `/stories/<storyId>/lore`, wait for `next-workbench-panel-lore`, `next-compute-profile-select`, `next-workbench-preset-select`, and `next-export-template-btn`. Switch to `next-workbench-tab-inspector` and wait for `next-workbench-diagnostics-card` and `next-diagnostics-tier-badge`.
- **Verify Assets Studio & `StoryBindBar`.** Click `next-nav-assets`, wait for `assets-studio-page`, click `studio-tab-lore`, wait for `studio-story-bind-bar`, click `studio-tab-personas`, wait for `studio-personas`, and save `lore-and-settings/assets-studio.png`.
- **Verify `/settings` cards, Onboarding Wizard, Theme Pack & `?safe_css=1`.** Click `next-nav-settings`, wait for `next-settings-view`, `next-channels-section`, `next-settings-modules`, `next-settings-lan-card`, `next-sync-panel`, and `--state attached` on `next-settings-avatar-input`. Click `next-channels-open-wizard` → wait for `next-onboarding-wizard-dialog` → `next-onboarding-wizard-dismiss`. Click `next-theme-pack-warm-apricot` and verify `html[data-theme-pack="warm-apricot"]`. Fill `next-settings-custom-css` with `"body { --verify-css-probe: 1; }"`, click `next-settings-custom-css-save`, verify `#dramaticer-user-css --state attached`, visit `/settings?safe_css=1`, and confirm `next-settings-safe-css-banner` + `#dramaticer-user-css --state detached`.
- **Proof.** Check `browser state` (`overflowPx: 0`) and save `lore-and-settings/settings-safe-css.png` and `final/console.json`.

## Gotchas

- `AudioBgmStudio` and `PanelStudio` were removed from NextShell (`zero fake UI`); do not drive legacy `audio-bgm-studio` / `panel-studio` buttons.
- `AssetsStudioPage` is `React.lazy`; always wait on `assets-studio-page` after URL change.
- `next-settings-{avatar,wallpaper,font}-input` carry HTML `hidden`; use `--state attached` or `browser upload`.
- `?safe_css=1` detaches `<style id="dramaticer-user-css">` without stripping `--next-user-wallpaper`.
- LAN management controls in `next-settings-lan-card` render only when accessed over loopback (`canManage: true`).
