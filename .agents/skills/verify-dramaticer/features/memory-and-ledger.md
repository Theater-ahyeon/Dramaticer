# Memory, ledger & player locks

Memory, ledger & player locks lets a user inspect structured story facts (`状态与事实`, top 20) and secrets (`秘密` with `知情者`, top 8) inside the unified Workbench `记忆` tab (`next-workbench-panel-memory`), toggle player locks (I12) via `POST /api/stories/<storyId>/memory/state`—non-blocking even during active streaming—and confirm persistence across reload and SQLite.

## Sub-features

- `memory-workbench-tab` opens the `记忆` tab via `next-workbench-tab-memory` or direct deep link `/stories/<storyId>/memory`.
- `memory-state-and-secrets` renders structured ledger items (`状态与事实`) and character-scoped secrets (`秘密` with `知情者`).
- `memory-lock-toggle` toggles `锁定` / `解锁` on a state item via `POST /api/stories/<storyId>/memory/state`, pushing an undo entry and appending immutable rows to SQLite `player_edits` (I12).
- `memory-reload-persistence` preserves the locked state after reloading `/stories/<storyId>/memory` and grows `player_edits` beyond the pre-seeded baseline.

## How to get to it (user POV)

- On `/stories/<storyId>/play`, open `工作台` (`next-workbench-toggle`) or `世界` (`next-composer-world-btn`) and choose the `记忆` tab (`next-workbench-tab-memory`), or press `Alt+1`.
- Or navigate directly to `/stories/<storyId>/memory`, which renders `NextPlayView` with `next-workbench` pre-opened on `memory` (including across reload).
- Click `锁定` or `解锁` on any state card inside `next-workbench-panel-memory`.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with the demo story《雾钟戏院 · 失窃的铜钥匙》(`storyId = <storyId>`) created so structured ledger state and secrets exist.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open Memory tab via `/memory` deep link.** Navigate with `browser goto /stories/<storyId>/memory --run <runId>` and wait for `browser wait --run <runId> --testid "next-workbench-panel-memory" --has-text "状态与事实"` and `--has-text "秘密"`.
- **Record SQLite baseline before locking.** Query `db --run <runId> --sql "SELECT id, kind, target, locked FROM player_edits WHERE story_id = '<storyId>' ORDER BY id DESC" --out memory-and-ledger/pe-before.db.json` (the demo story pre-seeds 1 locked `item` row hidden past the UI's 20-item slice).
- **Toggle a player lock.** Click the first `锁定` button inside `next-workbench-panel-memory`: `browser click --run <runId> --within '[data-testid="next-workbench-panel-memory"]' --role button --name "锁定" --first`. Confirm the card transitions to `已锁定` / `解锁` (via `POST /api/stories/<storyId>/memory/state`, showing toast `已锁定为事实`).
- **Confirm persistence across reload & SQLite diff.** Reload (`browser reload --run <runId>` — stays on `/memory` so the tab re-opens automatically), wait for `next-workbench-panel-memory` `--has-text "已锁定"`, and re-query `db --run <runId> --sql "SELECT id, kind, target, locked FROM player_edits WHERE story_id = '<storyId>' ORDER BY id DESC" --out memory-and-ledger/pe-after.db.json`. Confirm row count grew strictly above `pe-before.db.json` and the latest row has `kind = 'state'`, `locked = 1`, and a target distinct from the pre-seeded `["item","零三号铜钥匙","holder"]`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser screenshot --run <runId> --out memory-and-ledger/memory-tab.png`, `browser aria --run <runId> --selector '[data-testid="next-workbench"]' --out memory-and-ledger/memory-tab.aria.txt`, and `browser console --run <runId> --out memory-and-ledger/console.json`.

## Gotchas

- State locks write to `POST /api/stories/<storyId>/memory/state` (NOT `/memory/edit`, which only handles `secret`, `wiki`, and `summary`).
- The demo story already pre-seeds 1 locked `player_edits` row (`["item","零三号铜钥匙","holder"]`, sorted past the UI's top-20 `memory.state.slice(0, 20)` window); always compare `player_edits` before vs after clicking `锁定` rather than checking `COUNT >= 1`.
- Unlocking via the UI appends 2 immutable `player_edits` rows (`editState` + `savePlayerEdit` with `locked = 0, source = 'restore'`). Post-toggle toasts are `已锁定为事实`, `已解除锁定`, or `锁定已更新（本轮落定后生效）` during streaming (when `next-workbench-lock-notice` is shown). Active background replay staging blocks lock writes with HTTP `409` (`ReplayConflictError`).
- Both `next-workbench-toggle` and `next-composer-world-btn` render at all widths; `next-workbench` switches from `data-layout="panel"` to `data-layout="drawer"` below `1200px`. Use `/stories/<storyId>/memory` (not `/play`) when testing persistence across `browser reload`, because `shellStore` keeps `workbenchOpen` in memory only.
