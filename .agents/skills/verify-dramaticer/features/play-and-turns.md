# Play stage & turn execution

Play stage & turn execution lets a user read rich story floors (Markdown, persisted/streaming thinking, images, attachments, sandbox frames) in Book or Theater layout (plus orthogonal Zen mode), tune runtime model/sampling/preset/persona via the Topbar capsule, stream live SSE turns and quick replies, switch branches via `支线 ▾`, swipe candidates inline or in the version drawer, edit/retract floors while preserving immutable history (I4) with 15-step CAS Undo, operate the unified 5-tab Workbench (including `NextPromptInspector` & Cordis import diagnostics) and standalone `AssistantDrawer`, navigate >80-floor virtual windows, and verify floors with `dramaticer explain`.

## Sub-features

- `play-rich-turn-and-cache` sends a live SSE turn (`next-composer-textarea` + `next-composer-send-btn`), renders streaming thinking (`next-streaming-thinking`) and rich floor content (`next-rich-body-<nodeId>`), and updates `next-topbar-cache-slot` / `next-topbar-cache-open`.
- `play-topbar-capsule-and-stage` opens `next-topbar-capsule-popover` (`model`/`channel`（只读文本 `next-capsule-channel-readonly`）/`temperature`/`maxTokens`/`preset`/`persona`), toggles `书卷`/`剧场排版`/`禅模式` (`data-zen="1"`), and opens `支线 ▾` (`next-branch-dropdown-menu`).
- `play-swipe-edit-retract-i4-undo` generates a candidate (`next-floor-add-candidate-btn`), exercises 3-part inline swipe (`next-floor-swipe-prev-<id>`, `next-floor-swipe-<id>` → `next-version-drawer`, `next-floor-swipe-next-<id>`), edits inline (`E` → `next-floor-inline-editor` + `next-floor-inline-save`), retracts tail floor (`next-floor-retract-btn`), undoes via `next-undo-btn`, and proves original SQLite `raw` is untouched (I4).
- `play-workbench-5tabs-and-assistant` cycles all 5 tabs of `next-workbench` (`memory`, `director`, `timeline`, `lore`, `inspector` with `next-prompt-inspector` & `next-workbench-diagnostics-card`) and opens standalone lazy `AssistantDrawer` (`aside.assistant-drawer[role="dialog"]`).
- `play-virtual-window` activates `next-floor-window-viewport` and `next-floor-window-toolbar` jump controls automatically when a story exceeds 80 floors.
- `play-mobile-ergonomics` enforces `<= 4` topbar `<button>`s on `390×844` mobile, folds overflow controls into `next-topbar-more-btn` → `next-topbar-more-popover`, and opens `next-workbench` as a bottom drawer (`data-layout="drawer"`) via `next-composer-world-btn` with `overflowPx: 0`.
- `play-cli-explain` inspects a committed assistant floor via `dramaticer explain --node <nodeId> --db <path> --json` with zero LLM calls.

## How to get to it (user POV)

- Open `/stories/<storyId>/play` via `一键体验示例故事` (`next-shelf-demo-btn`) or `继续` (`next-shelf-story-open-<id>`) on `/`.
- Compose turns in `next-composer-textarea` (`发送`/`排队`, `停下`, `快速`/`规划`/`深度`, `对话`/`OOC`, `继续生成 ▾`, attachments `next-composer-attach-input`, voice `next-composer-voice-btn`, quick-reply chips `next-quick-reply-bar`).
- Adjust runtime settings in `next-topbar-capsule-btn`, reading mode in `next-stage-{book,theater,zen}`, typography in `next-typography-btn`, branches in `支线 ▾` (`next-branch-dropdown-btn`), and standalone assistant in `next-topbar-assistant-btn` (`Ctrl+Shift+A`).
- Open the 5-tab `工作台` via `next-workbench-toggle` (`Alt+1..4` / `Alt+I`) on desktop or `世界` (`next-composer-world-btn`) on mobile.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) with the default fake HTTP channel enabled and authenticated, and the demo story `<storyId>` created.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Send a live SSE turn & verify Topbar Capsule / Stage / Zen.** Open `/stories/<storyId>/play`, fill `next-composer-textarea`, click `next-composer-send-btn`, and wait for `next-composer-stop-btn --count 0 --timeout 30000` and `next-floor-list --has-text "<prompt>"`. Open `next-topbar-capsule-btn` → wait for `next-topbar-capsule-popover` → `Escape`. Toggle `next-stage-theater`, `next-stage-book`, and `next-stage-zen` (`next-shell-root --attr data-zen --attr-value 1` then off).
- **Prove inline Swipe, Version drawer, I4 inline edit & CAS Undo.** Read `origHeadId` from `api GET /api/stories/<storyId>/bootstrap` and snapshot `SELECT id, raw FROM nodes WHERE id = '<origHeadId>'`. Click `next-floor-add-candidate-btn` and wait for `next-composer-stop-btn --count 0`. Read `candHeadId`, open `next-floor-swipe-<candHeadId>` → `next-version-drawer` → `Escape`, switch back via `next-floor-swipe-prev-<candHeadId>`, focus `next-floor-<origHeadId>`, press `e`, fill `next-floor-inline-editor`, click `next-floor-inline-save`, undo via `next-undo-btn`, and re-query SQLite to confirm `origHeadId.raw` is unchanged.
- **Verify 5-tab Workbench, PromptInspector, Diagnostics, standalone AssistantDrawer & CLI `explain`.** Click `next-workbench-toggle` and wait for `[data-testid="next-workbench"][data-layout="panel"]`. Cycle `next-workbench-tab-{memory,director,timeline,lore,inspector}` waiting for `next-workbench-panel-<tab>`. On `inspector`, wait for `next-prompt-inspector` and `next-workbench-diagnostics-card`. Click `next-workbench-open-assistant-btn` → wait for `aside.assistant-drawer[role="dialog"]` → `Escape`. Run `cli --run <runId> --out play-and-turns/explain.cli.json -- explain --node <origHeadId> --json` (`exitCode: 0`).
- **Verify mobile (`390×844`) `<= 4` topbar buttons, More popover & bottom drawer.** Run `browser viewport mobile --run <runId>`, open `/stories/<storyId>/play`, assert `browser state` has `overflowPx: 0` and `browser count --selector '[data-testid="next-play-topbar"] button'` is `<= 4`. Open `next-topbar-more-btn` → `next-topbar-more-popover` → `Escape`. Click `next-composer-world-btn` and wait for `[data-testid="next-workbench"][data-layout="drawer"]`.
- **Proof.** Save `play-and-turns/mobile-drawer.png`, `play-and-turns/explain.cli.json`, `play-and-turns/orig-{before,after}.db.json`, and `final/console.json`.

## Gotchas

- `next-workbench` has **5 tabs** (`memory`, `director`, `timeline`, `lore`, `inspector`); `next-workbench-tab-settings` and `next-workbench-tab-assistant` do not exist.
- Topbar labels are `支线 ▾` (`next-branch-dropdown-btn`, replaced by `next-canon-track-badge` on Canon stories) and `原卡交互面板` (`next-heavy-card-toggle`).
- `next-composer-steer-btn` only renders while generating (`runId !== null`) in `plan` / `deep` modes, and `plan` mode requires `native.plan-mode` enabled.
- `NextFloorWindow` virtual scroll activates only when `nodes.length > 80` (`packages/web/src/lib/virtual-window.ts:1`), but the first path page loads at most 60 floors (`PLAY_PATH_DEFAULT_PAGE = 60`, `packages/web/src/lib/play-path-paging.ts:6`). After importing a >80-message `.jsonl` chat, click `next-floor-load-older` until the cumulative path exceeds 80 floors before asserting `next-floor-window-viewport` and `next-floor-window-toolbar`.
- With the fake channel enabled, assistant prose is deterministic synthetic text; do not claim live LLM quality.
