# Play stage & turn execution

Play stage & turn execution lets a user read story floors, switch swipe candidates, edit a floor while preserving immutable history (I4), send a new turn through the streaming SSE runtime, inspect branches and cache history, and cross-check any floor with the read-only `dramaticer explain` CLI.

## Sub-features

- `play-demo-load` renders all 6 floors of the demo story《雾钟戏院 · 失窃的铜钥匙》.
- `play-swipe-switch` cycles floor 6 between its 2 candidates (`1 / 2` and `2 / 2`) without mutating prose.
- `play-send-turn` submits a player turn, streams the assistant reply, and commits both user and assistant nodes.
- `play-immutable-edit` edits a floor via `整楼编辑` and creates a new sibling node while keeping the original `raw` text untouched (I4).
- `play-branch-and-inspector` opens the Branch Tree drawer and Inspector dialog with non-NaN cache history SVG sparkline.
- `play-cli-explain` inspects a committed assistant floor via `dramaticer explain --node <nodeId> --json` with zero LLM calls.

## How to get to it (user POV)

- Click `体验示例故事` on the shelf (or click `继续 ▸` / a story card on `/` to reach `/stories/<storyId>/play`).
- Use the floor swipe navigation buttons (`下一个候选` / `上一个候选` / `查看全部 N 个候选`) on a multi-candidate floor.
- Type into the composer (`输入行动或对话`) and choose `发送` (or press `Enter` on desktop).
- Hover or focus a floor toolbar and choose `整楼编辑`, then save with `保存编辑版本`.
- Choose `打开分支树` in the story header (mobile: `故事菜单` → `打开分支树`) and `打开检视器` in the navigation rail (mobile: `工具` → `检视器`, or press `Control+.`).
- Run `dramaticer explain --node <nodeId> --db <path> --json` in a terminal.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) with the default local fake HTTP channel enabled and authenticated in the browser.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.
- The browser is logged in and at `/` (or already on `/stories/<storyId>/play` of a freshly created demo story).

- **Create and open the demo story.** From `/`, create the 0-LLM demo story. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "体验示例故事" --first` and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait-url --run <runId> --match "re:/stories/[^/]+/play$"`. Wait for 6 floors: `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '#script [id^="floor-"]' --count 6`. Record `<storyId>` from the URL.
- **Switch floor 6 candidates.** Verify `1 / 2`, advance to `2 / 2`, and switch back. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --within ".swipe-nav" --role button --name "查看全部 2 个候选" --has-text "1 / 2"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within ".swipe-nav" --role button --name "下一个候选" --last`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector "#script" --has-text "钥匙没丢，是我顺手藏进了总控室暗格"`. Capture the switched state with `browser screenshot --run <runId> --out play-and-turns/swipe-2-of-2.png`, then switch back via `browser click --run <runId> --within ".swipe-nav" --role button --name "上一个候选" --last`.
- **Send a live SSE turn.** Enter a player action and submit. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --role textbox --name "输入行动或对话" --value "我拿起桌上的铜钥匙，仔细查看齿痕。"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "发送"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '#script [id^="floor-"]' --count 8 --timeout 30000`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --role button --name "停下" --count 0 --timeout 30000`. The new assistant floor appears in `#script`.
- **Edit a floor immutably (I4).** Capture the node count before editing via `db --run <runId> --sql "SELECT COUNT(*) AS cnt FROM nodes WHERE story_id = '<storyId>'" --out play-and-turns/nodes-before-edit.db.json`. Hover the last floor and open `整楼编辑`: run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser hover --run <runId> --selector '#script [id^="floor-"]' --last`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "整楼编辑" --last`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --within 'dialog[aria-label="整楼编辑"]' --selector "textarea" --value "我借着壁灯的光，仔细核对铜钥匙上的编号。"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within 'dialog[aria-label="整楼编辑"]' --role button --name "保存编辑版本"`. Wait for the updated text in `#script`, then confirm SQLite row count increased by 1 and the original `raw` row still exists untouched via `db --run <runId> --sql "SELECT id, parent_id, role, substr(raw, 1, 40) AS excerpt FROM nodes WHERE story_id = '<storyId>' ORDER BY created_at" --out play-and-turns/nodes-after-edit.db.json`.
- **Open Branch Tree & Inspector.** On desktop, open Branch Tree: `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "打开分支树"` and `browser wait --run <runId> --selector ".branchtree-rail-svg" --first`, then close with `browser press --run <runId> --key Escape`. Open Inspector: `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "打开检视器"`, wait for `browser wait --run <runId> --testid "inspector-cache-sparkline"`, capture `browser screenshot --run <runId> --out play-and-turns/inspector.png`, and close with `browser click --run <runId> --role button --name "关闭检视器"`.
- **Cross-check with CLI.** Take the latest assistant `<nodeId>` from `nodes-after-edit.db.json` and run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs cli --run <runId> --out play-and-turns/explain.cli.json -- explain --node <nodeId> --json`. Exit code is `0` and stdout is valid JSON describing that floor.
- **Proof.** Reload `/stories/<storyId>/play` (`browser reload --run <runId>`), wait for `#script [id^="floor-"]`, check `browser state --run <runId>` (`overflowPx: 0`), and save `browser aria --run <runId> --out play-and-turns/play-reloaded.aria.txt`, `browser screenshot --run <runId> --out play-and-turns/play-reloaded.png`, and `browser console --run <runId> --out play-and-turns/console.json`.

## Gotchas

- `整楼编辑` buttons are hover-revealed on desktop; if a click reports not visible, hover the floor (`browser hover --selector '#script [id^="floor-"]' --last`) first or use the last floor's visible toolbar.
- On mobile (`390×844`), `打开分支树` is inside `--role button --name "故事菜单"` (menuitem `打开分支树`) and `打开检视器` is inside `--role button --name "工具" --exact` (menuitem `检视器`).
- When editing a user floor that already has an assistant child, Dramaticer switches the active head to the new sibling user node so the path floor count may temporarily reflect the new branch until you generate a reply or switch back in the Branch Tree.
- With the local fake channel enabled, the assistant reply is deterministic synthetic prose from `packages/web/e2e/fake-channel.mjs`; do not claim live LLM quality from it.
