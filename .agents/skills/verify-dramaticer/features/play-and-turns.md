# Play stage & turn execution

Play stage & turn execution lets a user read story floors in Book, Theater, or Zen mode, send a live SSE turn through the composer, switch branches via the branch dropdown, open the unified 6-tab Workbench (right panel on desktop, bottom drawer on mobile), verify immutable floor persistence (I4), and cross-check any floor with the read-only `dramaticer explain` CLI.

## Sub-features

- `play-demo-load` renders the demo story《雾钟戏院 · 失窃的铜钥匙》inside `next-play-view` and `next-floor-list`.
- `play-send-turn` submits a player turn from `next-composer-textarea`, streams the reply until `next-composer-stop-btn` disappears, and appends both floors to `next-floor-list`.
- `play-stage-modes` toggles between Book (`next-stage-book`), Theater (`next-stage-theater`), and Zen (`next-stage-zen`) reading modes without horizontal overflow.
- `play-branch-dropdown` opens `next-branch-dropdown-menu` from `next-branch-dropdown-btn` and closes cleanly on `Escape`.
- `play-workbench-desktop-and-mobile` opens the unified 6-tab `next-workbench` via `next-workbench-toggle` on desktop (`data-layout="panel"`) and via `next-composer-world-btn` on mobile `390×844` (`data-layout="drawer"`).
- `play-cli-explain` inspects a committed assistant floor via `dramaticer explain --node <nodeId> --json` with zero LLM calls.

## How to get to it (user POV)

- Click `一键体验示例故事` (`next-shelf-demo-btn`) or any story card on `/` to navigate to `/stories/<storyId>/play`.
- Type into `next-composer-textarea` and click `发送` (`next-composer-send-btn`) or press `Enter` on desktop.
- Toggle reading surfaces using `书卷` (`next-stage-book`), `剧场排版` (`next-stage-theater`), and `禅模式` (`next-stage-zen`) in `next-play-topbar`.
- Open `分支 ▾` (`next-branch-dropdown-btn`) to inspect branches, or click `工作台` (`next-workbench-toggle` on desktop) / `世界` (`next-composer-world-btn` on mobile) to open `next-workbench`.
- Run `dramaticer explain --node <nodeId> --db <path> --json` in a terminal.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) with the default local fake HTTP channel enabled and authenticated in the browser.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Create and open the demo story.** From `/`, click `browser click --run <runId> --testid "next-shelf-demo-btn"`, wait for `browser wait-url --run <runId> --match "re:/stories/[^/]+/play$"`, and wait for `browser wait --run <runId> --testid "next-play-view"` and `browser wait --run <runId> --testid "next-floor-list"`. Record `<storyId>` from `browser state --run <runId>`.
- **Send a live SSE turn.** Fill `browser fill --run <runId> --testid "next-composer-textarea" --value "我推开总控室木门，检查配电箱上的铜锁。"`, click `browser click --run <runId> --testid "next-composer-send-btn"`, wait for streaming completion via `browser wait --run <runId> --testid "next-composer-stop-btn" --count 0 --timeout 30000`, and verify persistence in the stream with `browser wait --run <runId> --testid "next-floor-list" --has-text "我推开总控室木门"`.
- **Verify stage toggles & branch dropdown.** Click `next-stage-theater`, then `next-stage-book`. Click `next-branch-dropdown-btn`, wait for `next-branch-dropdown-menu`, and press `Escape` (`browser press --run <runId> --key Escape`).
- **Open desktop Workbench & inspect all 6 tabs.** Click `browser click --run <runId> --testid "next-workbench-toggle"` and wait for `next-workbench`. Cycle through `next-workbench-tab-{memory,director,timeline,settings,inspector,assistant}` and wait for each `next-workbench-panel-<tab>`. On `inspector`, confirm Context/Token/Trace breakdown and Sandbox Rejections render cleanly.
- **Cross-check with CLI & SQLite.** Fetch `api GET /api/stories/<storyId>/bootstrap --run <runId>` to read `path.headNodeId`, then run `cli --run <runId> --out play-and-turns/explain.cli.json -- explain --node <headNodeId> --json` (expect `exitCode: 0`) and `db --run <runId> --sql "SELECT COUNT(*) AS cnt FROM nodes WHERE story_id = '<storyId>'" --out play-and-turns/nodes.db.json`.
- **Verify mobile Play (`390×844`) & bottom drawer.** Switch viewport with `browser viewport mobile --run <runId>`, reload `/stories/<storyId>/play`, verify `browser state --run <runId>` reports `overflowPx: 0` and empty `pageErrors`, click `browser click --run <runId> --testid "next-composer-world-btn"`, and wait for `browser wait --run <runId> --testid "next-workbench"`.
- **Proof.** Save desktop and mobile screenshots (`play-and-turns/play-desktop.png`, `play-and-turns/workbench-desktop.png`, `play-and-turns/play-mobile-drawer.png`), `browser aria --run <runId> --out play-and-turns/play.aria.txt`, and `browser console --run <runId> --out play-and-turns/console.json`.

## Gotchas

- `next-workbench` starts collapsed on `/stories/:id/play`; always click `next-workbench-toggle` (desktop) or `next-composer-world-btn` (mobile) before waiting on `next-workbench`.
- `dramaticer explain` requires `--node <nodeId>` (not `--story`); fetch `headNodeId` from `GET /api/stories/<storyId>/bootstrap` or SQLite `nodes`.
- With the local fake channel enabled, the assistant reply is deterministic synthetic prose from `packages/web/e2e/fake-channel.mjs`; do not claim live LLM quality from it.
