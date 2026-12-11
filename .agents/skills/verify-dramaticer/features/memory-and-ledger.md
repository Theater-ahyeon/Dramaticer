# Memory, ledger & relation graph

Memory, ledger & relation graph lets a user inspect structured story facts across five workbench tabs (entities, live ledger state, relations & secrets, timeline, and preferences), edit a ledger value inline so it locks against background overwrites, and confirm persistence across reload and SQLite.

## Sub-features

- `memory-tabs` switches cleanly across all five workbench tabs without horizontal overflow.
- `memory-relation-graph` renders the SVG character relation graph (`.mem-graph-svg`) with entity nodes and links.
- `memory-state-filter` filters live ledger rows by keyword (`筛选状态`) and clears back to the full table.
- `memory-state-edit-lock` edits a ledger cell inline, auto-locks it (`已保存并锁定，下一轮生效`), and persists across reload.
- `memory-pref-add` records a player writing preference in `偏好守则` and keeps it after reload.

## How to get to it (user POV)

- From Book-Stage `/play`, choose `打开完整记忆 ›` inside `#dock` (or from other story pages choose `记忆` in `nav.rail`, or navigate directly to `/stories/<storyId>/memory`).
- Switch tabs across `人物与实体`, `局面与台账`, `关系与秘密`, `时间线与原著`, and `偏好守则`.
- Click any editable value cell (`role="textbox"`) in the `局面与台账` table to edit it inline, then press `Enter` (or blur) to commit and lock; add writing rules in `偏好守则` via the `.say textarea` input and `加上`.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with the demo story《雾钟戏院 · 失窃的铜钥匙》(`storyId = <storyId>`) created so 3 entities (`沈砚`, `周明灯`, `顾清岚`), relations, secrets, and ledger state entries exist.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open Memory workbench and verify all 5 tabs.** From `/play`, open Memory via `#dock` (or use `browser goto /stories/<storyId>/memory --run <runId>`). Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "#dock" --role link --name "打开完整记忆 ›"` and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="memory"]'`. Switch across all five tabs (`人物与实体 · 故事记事`, `关系与秘密 · 关系图谱`, `局面与台账 · 此刻局面`, `时间线与原著`, `偏好守则`) and confirm `browser state --run <runId>` reports `overflowPx: 0`.
- **Inspect relation graph.** Open the `关系与秘密` tab. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role tab --name "关系与秘密 · 关系图谱"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".mem-graph-svg"`, and confirm all three demo characters render as graph node buttons (`browser wait --run <runId> --within ".mem-graph-svg" --role button --name "re:沈砚"`, likewise `re:周明灯` and `re:顾清岚`). Capture `browser screenshot --run <runId> --out memory-and-ledger/relation-graph.png`.
- **Filter live ledger state.** Open the `局面与台账` tab and filter rows. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role tab --name "局面与台账 · 此刻局面"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".tbl-state tbody tr" --first`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --role searchbox --name "筛选状态" --value "沈砚"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".tbl-state tbody" --has-text "沈砚"`. Clear filter with `browser click --run <runId> --role button --name "清空"`.
- **Edit and lock a ledger cell inline.** Edit the first editable cell in the ledger table and commit via `Enter`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --within ".tbl-state tbody tr" --role textbox --first --value "高度戒备（核验锁定）"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser press --run <runId> --within ".tbl-state tbody tr" --role textbox --first --key Enter`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "已保存并锁定"`. Reload (`browser reload --run <runId>`) and wait for `.tbl-state tbody` `--has-text "高度戒备（核验锁定）"`.
- **Add a writing preference.** Switch to `偏好守则` and add a rule. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role tab --name "偏好守则"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --selector ".say textarea" --value "保持克制冷峻（核验偏好）"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "加上"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "已保存并锁定"`. Reload (`browser reload --run <runId>`) and verify `保持克制冷峻（核验偏好）` persists inside `[data-view="memory"]`.
- **Confirm persistence in SQLite and capture proof.** Query both `state_diffs` and `player_edits` ordered by `id DESC` (note the demo story pre-seeds one `source='player'` diff, so verify your newly written values appear in the returned rows): run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs db --run <runId> --sql "SELECT id, path, value, source FROM state_diffs WHERE story_id = '<storyId>' AND source = 'player' ORDER BY id DESC LIMIT 10" --out memory-and-ledger/player-state.db.json` and `db --run <runId> --sql "SELECT id, kind, target, locked FROM player_edits WHERE story_id = '<storyId>' ORDER BY id DESC LIMIT 10" --out memory-and-ledger/player-edits.db.json`. Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser aria --run <runId> --out memory-and-ledger/state-tab.aria.txt`, `browser screenshot --run <runId> --out memory-and-ledger/state-tab.png`, and `browser console --run <runId> --out memory-and-ledger/console.json`.

## Gotchas

- The five memory tabs expose descriptive `aria-label` names (`人物与实体 · 故事记事`, `局面与台账 · 此刻局面`, `关系与秘密 · 关系图谱`, `时间线与原著`, `偏好守则`), which differ slightly from their shorter visible labels (`人物与实体`, `局面与台账`, `关系与秘密`). Match the full `aria-label` or omit `--exact`.
- In `局面与台账`, both `<search>` and `<input type="search">` carry `aria-label="筛选状态"`, so use `--role searchbox --name "筛选状态"` (not `--label "筛选状态"`, which triggers a Playwright strict-mode violation), and pass `--first` when waiting on `.tbl-state tbody tr`.
- `.mem-graph-svg` includes item/clue/newly-settled nodes in addition to the 3 initial demo characters, so assert the character node buttons (`--within ".mem-graph-svg" --role button --name "re:沈砚"`) rather than an exact `.mem-graph-node` count of `3`.
- Plain `Enter` (`!shiftKey`) commits and blurs across all `Editable` elements (`<td>`, `<p>`, `<dd>`, `<h3>`); `Shift+Enter` inserts a newline.
- If a story was created as a blank story with zero turns and no demo/card data, the relation graph and ledger table are legitimately empty — create the demo story or run turns first rather than weakening assertions.
