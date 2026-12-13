# Visual stage & card sandbox host

Visual stage & card sandbox host covers two distinct stage layers on `/stories/<storyId>/play`: (1) the Wave-3 on-demand `native.visual-stage` module (`VisualStageWorkbench` with 4 tabs — `dna`, `imagegen`, `expressions`, `tts` — plus `CompanionStage` VN drawer), and (2) the ST-compatible card-frontend sandbox (`StorySandboxHost`, `sandbox="allow-scripts"`, zero `allow-same-origin`, I18/G10).

## Sub-features

- `visual-stage-zero-overhead-when-off` hides `next-companion-toggle`, `next-visual-stage-open-btn`, and `next-workbench-visual-stage-toggle` while `native.visual-stage` is disabled.
- `visual-stage-workbench-and-companion` (when `native.visual-stage` is enabled) exposes `next-workbench-visual-stage-toggle` (Workbench `lore` tab) and `next-companion-toggle` (topbar), lazily mounting `visual-stage-workbench` (`visual-stage-tab-{dna,imagegen,expressions,tts}` → `visual-stage-{dna,imagegen,expressions,tts}-panel`) and `next-visual-stage-drawer` (`companion-stage`, `companion-vn-toggle`).
- `card-sandbox-host` mounts `story-sandbox-host` (`NextHeavyCardSlot` via `next-heavy-card-toggle` `原卡交互面板` or auto-mounted when `hasCardFrontend === true`) with `sandbox="allow-scripts"`, isolated `/sandbox-assets/<bootNonce>/`, `sandbox-floor-slot` / `sandbox-widget-dock` / `sandbox-script-buttons-bar`, and I18 rejection reporting in Workbench `检视器`.

## How to get to it (user POV)

- For Visual Stage: enable `视觉与声线舞台` (`next-settings-module-toggle-native.visual-stage`) in `/settings` AND enable `pluginOverrides.switches["native.visual-stage"] = true` on the target story, then open `伴侣舞台` (`next-companion-toggle`) in the Play topbar or `next-workbench-visual-stage-toggle` in Workbench `设定与写作`.
- For Card Sandbox Host: import a card with an embedded HTML/JS frontend (or switch compat profile to `native-brain-st-ui` / `st-full-compat` in Workbench `检视器`) and toggle `原卡交互面板` (`next-heavy-card-toggle`).

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` created.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify default-OFF zero overhead.** On `/stories/<storyId>/lore`, assert `next-workbench-visual-stage-toggle` and `next-companion-toggle` are hidden/absent.
- **Enable `native.visual-stage` (UI + story plugin switch) & verify all 4 tabs + Companion drawer.** On `/settings`, click `next-settings-module-toggle-native.visual-stage`. Enable the story-level plugin switch via `api PUT /api/stories/<storyId>/settings --json '{"pluginOverrides":{"switches":{"native.visual-stage":true}}}'`. Open `/stories/<storyId>/lore`, click `next-workbench-visual-stage-toggle`, wait for `visual-stage-workbench`, cycle `visual-stage-tab-{dna,imagegen,expressions,tts}` waiting for each `visual-stage-{dna,imagegen,expressions,tts}-panel`, capture `visual-stage/visual-stage-workbench.png`, close via `visual-stage-close-btn`, then click `next-companion-toggle` and wait for `next-visual-stage-drawer`.
- **Verify ST Card Sandbox Host.** Import a synthetic card-frontend fixture (see `packages/web/e2e/v5-heavy-card-compat.spec.ts`), open Play, verify `story-sandbox-host` mounts, and confirm every sandbox iframe carries `sandbox="allow-scripts"` without `allow-same-origin`.
- **Proof.** Check `browser state` (`overflowPx: 0`, `pageErrors: []`).

## Gotchas

- **Known prerequisite / UX gap:** Toggling `next-settings-module-toggle-native.visual-stage` in `/settings` only updates browser `localStorage`; without also enabling `pluginOverrides.switches["native.visual-stage"] = true` on the story on the server, `/visual-profiles`, `/nodes/:id/images`, and `/visual-stage/expressions` return HTTP `409`.
- Never weaken iframe sandboxing (no `allow-same-origin`, G10/I18) and never use private/copyrighted cards for sandbox verification (I2).
