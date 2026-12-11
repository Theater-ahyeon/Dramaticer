# Memory, ledger & relation graph

Memory, ledger & relation graph lets a user inspect structured story facts across five workbench tabs (entities, live ledger state, relations & secrets, timeline, and preferences), edit a ledger value inline so it locks against background overwrites, and confirm persistence across reload and SQLite.

## Sub-features

- `memory-tabs` switches cleanly across all five workbench tabs without horizontal overflow.
- `memory-relation-graph` renders the SVG character relation graph (`.mem-graph-svg`) with entity nodes and links.
- `memory-state-filter` filters live ledger rows by keyword (`筛选状态`) and clears back to the full table.
- `memory-state-edit-lock` edits a ledger cell inline, auto-locks it (`已保存并锁定，下一轮生效`), and persists across reload.
- `memory-pref-add` records a player writing preference in `偏好守则` and keeps it after reload.

## How to get to it (user POV)

- While inside a story, choose the `记忆` link in the navigation rail (or navigate directly to `/stories/<storyId>/memory`).
- Switch tabs across `人物与实体`, `局面与台账`, `关系与秘密`, `时间线与原著`, and `偏好守则`.
- Click any editable value cell (`role="textbox"`) in the `局面与台账` table to edit it inline, then press `Enter` (or blur) to commit and lock.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with the demo story《雾钟戏院 · 失窃的铜钥匙》(`storyId = <storyId>`) created so 3 entities (`沈砚`, `周明灯`, `顾清岚`), relations, secrets, and ledger state entries exist.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open Memory workbench.** From the story page, click `记忆` in the rail. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "nav.rail" --role link --name "记忆" --first` and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="memory"]'`.
- **Inspect relation graph.** Open the `关系与秘密` tab. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role tab --name "关系与秘密 · 关系图谱"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".mem-graph-svg"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".mem-graph-node" --count 3`. Verify all three demo characters (`沈砚`, `周明灯`, `顾清岚`) appear and capture `browser screenshot --run <runId> --out memory-and-ledger/relation-graph.png`.
- **Filter live ledger state.** Open the `局面与台账` tab and filter rows. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role tab --name "局面与台账 · 此刻局面"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".tbl-state tbody tr"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --label "筛选状态" --value "沈砚"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".tbl-state tbody" --has-text "沈砚"`. Clear filter with `browser click --run <runId> --role button --name "清空"`.
- **Edit and lock a ledger cell inline.** Edit the first editable cell in the ledger table and commit via `Enter`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --within ".tbl-state tbody tr" --role textbox --first --value "高度戒备（核验锁定）"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser press --run <runId> --within ".tbl-state tbody tr" --role textbox --first --key Enter`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "已保存并锁定"`.
- **Confirm persistence across reload and SQLite.** Reload the page and verify both UI and DB. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser reload --run <runId>`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".tbl-state tbody" --has-text "高度戒备（核验锁定）"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs db --run <runId> --sql "SELECT path, value, source FROM state_diffs WHERE story_id = '<storyId>' AND source = 'player' ORDER BY created_at DESC LIMIT 5" --out memory-and-ledger/player-state.db.json`. The query returns the player-authored diff row.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser aria --run <runId> --out memory-and-ledger/state-tab.aria.txt`, `browser screenshot --run <runId> --out memory-and-ledger/state-tab.png`, and `browser console --run <runId> --out memory-and-ledger/console.json`.

## Gotchas

- The five memory tabs expose descriptive `aria-label` names (`人物与实体 · 故事记事`, `局面与台账 · 此刻局面`, `关系与秘密 · 关系图谱`, `时间线与原著`, `偏好守则`), which differ slightly from their shorter visible labels (`人物与实体`, `局面与台账`, `关系与秘密`). Match the full `aria-label` or omit `--exact`.
- Inline `Editable` cells rendered as `<td contentEditable>` commit on `Enter` or blur; multiline `<p>`/`<dd>` editable fields insert a newline on `Enter` and commit on blur (`browser blur --run <runId>`).
- If a story was created as a blank story with zero turns and no demo/card data, the relation graph and ledger table are legitimately empty — create the demo story or run turns first rather than weakening assertions.
