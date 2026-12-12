# Play stage & turn execution

Play stage & turn execution lets a user read story floors in Book or Theater layout (plus orthogonal Zen mode), send a live SSE turn through the composer, switch branches via the branch dropdown, add swipe candidates & open the version drawer, edit any floor inline while preserving immutable history (I4) with 15-step CAS Undo, open the unified 6-tab Workbench (right panel on desktop, bottom drawer on mobile), and cross-check any floor with the read-only `dramaticer explain` CLI.

## Sub-features

- `play-demo-load` renders the demo story《雾钟戏院 · 失窃的铜钥匙》inside `next-play-view` and `next-floor-list`.
- `play-send-turn` submits a player turn from `next-composer-textarea`, streams the reply until `next-composer-stop-btn` disappears, and appends both floors to `next-floor-list`.
- `play-stage-and-zen` toggles reading layout (`next-stage-book` / `next-stage-theater`) and independent Zen mode (`next-stage-zen` → `data-zen="1"` on `next-shell-root`) without horizontal overflow.
- `play-branch-dropdown` opens `next-branch-dropdown-menu` from `next-branch-dropdown-btn` (replaced by `next-canon-track-badge` on Canon stories) and closes on `Escape`.
- `play-swipe-inline-edit-i4-undo` adds a candidate (`next-floor-add-candidate-btn`), opens `next-version-drawer` via `next-floor-swipe-<nodeId>`, edits inline (`E` → `next-floor-inline-editor` + `next-floor-inline-save`), undoes via `next-undo-btn`, and proves the original node's `raw` text in SQLite is untouched (I4).
- `play-workbench-desktop-and-mobile` opens the unified 6-tab `next-workbench` via `next-workbench-toggle` on desktop (`data-layout="panel"`) and via `next-composer-world-btn` on mobile `390×844` (`data-layout="drawer"`).
- `play-cli-explain` inspects a committed assistant floor via `dramaticer explain --node <nodeId> --db <path> --json` with zero LLM calls.

## How to get to it (user POV)

- Click `一键体验示例故事` (`next-shelf-demo-btn`) or click the `继续` button inside a story card (`next-shelf-story-<id>`) on `/` to open `/stories/<storyId>/play`.
- Type into `next-composer-textarea` and click `发送` (`next-composer-send-btn`, which turns into `排队` while streaming) or press `Enter` on desktop; switch writing mode (`next-composer-mode-select`: `快速`/`规划`/`深度`), send kind (`next-composer-kind-select`), `继续生成 ▾` (`next-composer-continue-btn`), or streaming `引导` (`next-composer-steer-btn`, `plan`/`deep` only).
- Toggle `书卷` (`next-stage-book`), `剧场排版` (`next-stage-theater`), `禅模式` (`next-stage-zen`), and conditional `伴侣舞台` (`next-companion-toggle`) / `原卡舞台` (`next-heavy-card-toggle`) in `next-play-topbar`.
- Use `新增版本` (`next-floor-add-candidate-btn`), `‹i/n›` (`next-floor-swipe-<nodeId>` → `next-version-drawer`), double-click or focus + `E` for inline editing (`保存为新版本`), and `撤销` (`next-undo-btn` / `Ctrl+Z`).
- Open `分支 ▾` (`next-branch-dropdown-btn`) or `工作台` (`next-workbench-toggle` / `next-composer-world-btn`), and run `dramaticer explain --node <nodeId> --db <path> --json` in a terminal.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) with the default local fake HTTP channel enabled and authenticated in the browser.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Create and open the demo story.** From `/`, click `browser click --run <runId> --testid "next-shelf-demo-btn"`, wait for `browser wait-url --run <runId> --match "re:/stories/[^/]+/play$"`, and wait for `next-play-view` and `next-floor-list`. Record `<storyId>` from `browser state --run <runId>`.
- **Send a live SSE turn.** Fill `browser fill --run <runId> --testid "next-composer-textarea" --value "我推开总控室木门，检查配电箱上的铜锁。"`, click `browser click --run <runId> --testid "next-composer-send-btn"`, wait for streaming completion (`browser wait --run <runId> --testid "next-composer-stop-btn" --count 0 --timeout 30000`), and verify persistence (`browser wait --run <runId> --testid "next-floor-list" --has-text "我推开总控室木门"`).
- **Verify stage layout, Zen toggle & branch dropdown.** Click `next-stage-theater`, then `next-stage-book`. Click `next-stage-zen`, confirm `browser wait --run <runId> --testid "next-shell-root" --attr data-zen --attr-value 1`, then toggle `next-stage-zen` off. Click `next-branch-dropdown-btn`, wait for `next-branch-dropdown-menu`, and press `Escape`.
- **Prove swipe drawer, inline edit (I4) & CAS Undo.** Read `origHeadId` from `api GET /api/stories/<storyId>/bootstrap --run <runId>` and snapshot its `raw` via `db --run <runId> --sql "SELECT id, raw FROM nodes WHERE id = '<origHeadId>'" --out play-and-turns/orig-node.db.json`. Click `next-floor-add-candidate-btn`, wait for `next-composer-stop-btn --count 0`, read new `candHeadId` from `bootstrap`, click `next-floor-swipe-<candHeadId>`, wait for `next-version-drawer`, and press `Escape`. Click `next-floor-<candHeadId>`, press `e`, fill `next-floor-inline-editor` with `"【核验不可变编辑】铜锁表面并无撬痕，只留下一层松香。"`, click `next-floor-inline-save`, wait for `next-floor-list` `--has-text "【核验不可变编辑】"`, click `next-undo-btn`, and re-query `SELECT id, raw FROM nodes WHERE id = '<origHeadId>'` to prove the original `raw` is byte-for-byte unchanged.
- **Open desktop Workbench (6 tabs) & cross-check CLI `explain`.** Click `next-workbench-toggle` and wait for `next-workbench`. Cycle through `next-workbench-tab-{memory,director,timeline,settings,inspector,assistant}` waiting for each `next-workbench-panel-<tab>`. Run `cli --run <runId> --out play-and-turns/explain.cli.json -- explain --node <origHeadId> --json` (expect `exitCode: 0`).
- **Verify mobile Play (`390×844`) & bottom drawer.** Switch viewport via `browser viewport mobile --run <runId>`, open `/stories/<storyId>/play`, verify `browser state --run <runId>` reports `overflowPx: 0` and empty `pageErrors`, click `next-composer-world-btn`, and wait for `browser wait --run <runId> --selector '[data-testid="next-workbench"][data-layout="drawer"]'`.
- **Proof.** Save desktop workbench and mobile drawer screenshots (`play-and-turns/play-workbench.png`, `play-and-turns/mobile-drawer.png`), `browser aria --run <runId> --out play-and-turns/play.aria.txt`, and `browser console --run <runId> --out play-and-turns/console.json`.

## Gotchas

- Clicking a story card container (`next-shelf-story-<id>`) on `/` does not navigate; click the `继续` button inside the card.
- `next-workbench` starts collapsed on `/stories/:id/play` (whereas deep links `/stories/:id/{memory,outline,lore}` pre-open it); always click `next-workbench-toggle` or `next-composer-world-btn` before waiting on `next-workbench`.
- `next-branch-dropdown-btn` is replaced by `next-canon-track-badge` (`原著轨` / `蝴蝶轨·已改写`) on Canon-bound stories; `next-composer-steer-btn` (`引导`) only renders in `plan` / `deep` modes, never in `fast`.
- `dramaticer explain` requires `--node <nodeId>` (and `--db <path>` when run outside `control-dramaticer.mjs cli`, which auto-injects `--db`).
- With the local fake channel enabled, the assistant reply is deterministic synthetic prose from `packages/web/e2e/fake-channel.mjs`; do not claim live LLM quality from it.
