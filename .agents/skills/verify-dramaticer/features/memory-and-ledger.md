# Memory, ledger & player locks

Memory, ledger & player locks lets a user inspect structured story facts and secrets inside the unified Workbench `记忆` tab (`next-workbench-panel-memory`), toggle player locks (I12) with a single click—even during active streaming—and confirm persistence across reload and SQLite.

## Sub-features

- `memory-workbench-tab` opens the `记忆` tab via `next-workbench-tab-memory` or direct deep link `/stories/<storyId>/memory`.
- `memory-state-and-secrets` renders structured ledger items (`状态与事实`) and character-scoped secrets (`秘密` with `知情者`).
- `memory-lock-toggle` toggles `锁定` / `解锁` on a state item via `/api/stories/<storyId>/memory/edit` and records a `player_edits` entry (I12).
- `memory-reload-persistence` preserves the locked state after reloading `/stories/<storyId>/memory` and matches read-only SQLite rows.

## How to get to it (user POV)

- On `/stories/<storyId>/play`, open `工作台` (`next-workbench-toggle` on desktop, `next-composer-world-btn` on mobile) and choose the `记忆` tab (`next-workbench-tab-memory`).
- Or navigate directly to `/stories/<storyId>/memory`, which renders `NextPlayView` with `next-workbench` pre-opened on `memory`.
- Click `锁定` or `解锁` on any state card inside `next-workbench-panel-memory`.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with the demo story《雾钟戏院 · 失窃的铜钥匙》(`storyId = <storyId>`) created so structured ledger state and secrets exist.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open Memory tab via deep link or Workbench.** Navigate with `browser goto /stories/<storyId>/memory --run <runId>` (or click `next-workbench-toggle` → `next-workbench-tab-memory` from `/play`). Wait for `browser wait --run <runId> --testid "next-workbench-panel-memory"`.
- **Verify state and secrets render.** Confirm `状态与事实` and `秘密` headings appear inside `next-workbench-panel-memory` (`browser wait --run <runId> --testid "next-workbench-panel-memory" --has-text "状态与事实"`).
- **Toggle a player lock.** Click the first `锁定` button inside `next-workbench-panel-memory`: `browser click --run <runId> --within '[data-testid="next-workbench-panel-memory"]' --role button --name "锁定" --first`. Confirm the card transitions to `已锁定` / `解锁`.
- **Confirm persistence across reload & SQLite.** Reload (`browser reload --run <runId>`), wait for `next-workbench-panel-memory` `--has-text "已锁定"`, and inspect SQLite via `db --run <runId> --sql "SELECT id, kind, target, locked FROM player_edits WHERE story_id = '<storyId>' ORDER BY id DESC LIMIT 10" --out memory-and-ledger/player-edits.db.json`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser screenshot --run <runId> --out memory-and-ledger/memory-tab.png`, `browser aria --run <runId> --selector '[data-testid="next-workbench"]' --out memory-and-ledger/memory-tab.aria.txt`, and `browser console --run <runId> --out memory-and-ledger/console.json`.

## Gotchas

- Navigating directly to `/stories/<storyId>/play` starts with `next-workbench` collapsed; use `/stories/<storyId>/memory` or click `next-workbench-toggle` first.
- A freshly created blank story with zero turns legitimately shows `暂无状态记录` and `暂无秘密条目`; use the 0-LLM demo story or run turns first.
- During active streaming, `next-workbench-lock-notice` displays `流式期间允许修改锁定项，本轮落定后生效` — player lock edits remain non-blocking.
