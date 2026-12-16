# Visual stage & card sandbox host

Visual stage & card sandbox host covers two distinct stage layers on `/stories/<storyId>/play`: (1) the Wave-3 on-demand `native.visual-stage` module (`VisualStageWorkbench` with 4 tabs — `dna`, `imagegen`, `expressions`, `tts` — plus `CompanionStage` VN drawer), and (2) the ST-compatible card-frontend sandbox (`StorySandboxHost`, `sandbox="allow-scripts"`, zero `allow-same-origin`, I18/G10).

## Sub-features

- `visual-stage-zero-overhead-when-off` hides `next-companion-toggle`, `next-visual-stage-open-btn`, and `next-workbench-visual-stage-toggle` while `native.visual-stage` is disabled.
- `visual-stage-workbench-and-companion` (when `native.visual-stage` is enabled) exposes `next-workbench-visual-stage-toggle` (Workbench `lore` tab) and `next-companion-toggle` (topbar), lazily mounting `visual-stage-workbench` (`visual-stage-tab-{dna,imagegen,expressions,tts}` → `visual-stage-{dna,imagegen,expressions,tts}-panel`) and `next-visual-stage-drawer` (`companion-stage`, `companion-vn-toggle`).
- `card-sandbox-host` mounts `story-sandbox-host` (`NextHeavyCardSlot` via `next-heavy-card-toggle` `原卡交互面板` or auto-mounted when `hasCardFrontend === true`) with `sandbox="allow-scripts"`, isolated `/sandbox-assets/<bootNonce>/`, `sandbox-floor-slot` / `sandbox-widget-dock` / `sandbox-script-buttons-bar`, and I18 rejection reporting in Workbench `检视器`.

## How to get to it (user POV)

- For Visual Stage: enable `视觉舞台与插图` (`next-settings-module-toggle-native.visual-stage`) in `/settings` (which persists the global default via `PUT /api/plugins/global` and synchronizes to stories), then open `伴侣舞台` (`next-companion-toggle`) in the Play topbar or `next-workbench-visual-stage-toggle` in Workbench `设定与写作`.
- For Card Sandbox Host: import a card with an embedded HTML/JS frontend (or switch compat profile to `native-brain-st-ui` / `st-full-compat` in Workbench `检视器`) and toggle `原卡交互面板` (`next-heavy-card-toggle`).

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` created.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify default-OFF zero overhead.** On `/stories/<storyId>/lore`, assert `next-workbench-visual-stage-toggle` and `next-companion-toggle` are hidden/absent.
- **Enable `native.visual-stage` in `/settings` & verify all 4 tabs + Companion drawer.** On `/settings`, click `next-settings-module-toggle-native.visual-stage`. Open `/stories/<storyId>/lore`, click `next-workbench-visual-stage-toggle`, wait for `visual-stage-workbench`, cycle `visual-stage-tab-{dna,imagegen,expressions,tts}` waiting for each `visual-stage-{dna,imagegen,expressions,tts}-panel` (confirm `/visual-profiles`, `/nodes/:id/images`, and `/visual-stage/expressions` all return HTTP `200`, zero `409`), capture `visual-stage/visual-stage-workbench.png`, close via `visual-stage-close-btn`, then click `next-companion-toggle` and wait for `next-visual-stage-drawer`.
- **Verify ST Card Sandbox Host.** Import a synthetic card-frontend fixture (see `packages/web/e2e/v5-heavy-card-compat.spec.ts`), open Play, verify `story-sandbox-host` mounts, and confirm every sandbox iframe carries `sandbox="allow-scripts"` without `allow-same-origin`.
- **Proof.** Check `browser state` (`overflowPx: 0`, `pageErrors: []`).

## Gotchas

- `visual-stage-workbench`, `visual-stage-close-btn`, `visual-stage-tab-*`, `visual-stage-*-panel`, `companion-stage`, `companion-vn-toggle`, `story-sandbox-host`, `sandbox-floor-slot`, `sandbox-widget-dock`, and `sandbox-script-buttons-bar` are component-local literal testids (`VisualStageWorkbench.tsx:87,100,116`, `CompanionStage.tsx:191,205`, `StorySandboxHost.tsx:981`, `StorySandboxLaunchers.tsx:75,229,300`), not keys in `packages/web/src/lib/testids.ts`; the entry toggles (`next-companion-toggle`, `next-workbench-visual-stage-toggle`, `next-visual-stage-open-btn`, `next-visual-stage-drawer`, `next-heavy-card-toggle`) are in `NEXT_TESTIDS`.
- Never weaken iframe sandboxing (no `allow-same-origin`, G10/I18) and never use private/copyrighted cards for sandbox verification (I2).
