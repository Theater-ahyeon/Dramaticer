# Direction & outline

Direction & outline lets a user inspect a story's planned plot beats (`剧情走向` / wants) and open threads (`开放伏笔与因果线` / opens) inside the read-only unified Workbench `导演` tab (`next-workbench-panel-director`), inspect up to 3 selectable push directions (`next-push-directions-tail`) at the end of the prose stream, and verify synchronization with `/api/stories/<storyId>/direction` and `POST /api/stories/<storyId>/direction/edit`.

## Sub-features

- `direction-workbench-tab` opens the `导演` tab via `next-workbench-tab-director` (`Alt+2`) or direct deep link `/stories/<storyId>/outline`.
- `direction-wants-opens-and-push` renders `剧情走向` (`wants`), `开放伏笔与因果线` (`opens`), and `next-push-directions-tail` (`next-push-direction-0..2`).
- `direction-api-sync` reflects direction mutations committed via `POST /api/stories/<storyId>/direction/edit` inside `next-workbench-panel-director` after reloading `/stories/<storyId>/outline`.

## How to get to it (user POV)

- On `/stories/<storyId>/play`, open `工作台` (`next-workbench-toggle`) or `世界` (`next-composer-world-btn`) and choose the `导演` tab (`next-workbench-tab-director`), or press `Alt+2`.
- Or navigate directly to `/stories/<storyId>/outline`, which renders `NextPlayView` with `next-workbench` pre-opened on `director` (including across reload).
- At the bottom of the floor stream, click a `next-push-direction-<idx>` card to send it as a turn, or press bare keys `1` / `2` / `3` outside inputs to fill `next-composer-textarea` without sending.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` that has at least 1 floor (e.g., the 6-floor demo story《雾钟戏院 · 失窃的铜钥匙》so `canAdd: true`).
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open Director tab via `/outline` deep link.** Navigate with `browser goto /stories/<storyId>/outline --run <runId>` and wait for `browser wait --run <runId> --testid "next-workbench-panel-director" --has-text "剧情走向"` and `browser wait --run <runId> --testid "next-push-directions-tail"`.
- **Inspect API baseline.** Read `api GET /api/stories/<storyId>/direction --run <runId> --out direction-and-outline/before.api.json` and confirm `canAdd: true` and that `wants` and `opens` match what renders in `next-workbench-panel-director`.
- **Commit a direction item & verify reload sync on `/outline`.** Seed a new want line through the real API (`api POST /api/stories/<storyId>/direction/edit --run <runId> --json '{"op":"add-want","text":"在配电廊查清零三号铜钥匙的下落"}' --out direction-and-outline/edit.api.json`), reload while staying on `/stories/<storyId>/outline` (`browser reload --run <runId>`), and confirm `browser wait --run <runId> --testid "next-workbench-panel-director" --has-text "在配电廊查清零三号铜钥匙的下落"`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser screenshot --run <runId> --out direction-and-outline/director-tab.png`, `browser aria --run <runId> --selector '[data-testid="next-workbench"]' --out direction-and-outline/director-tab.aria.txt`, and `browser console --run <runId> --out direction-and-outline/console.json`.

## Gotchas

- `shellStore` keeps `workbenchOpen` in memory only (reset to `false` on reload). Always test reload persistence on `/stories/<storyId>/outline` (whose `initialWorkbenchTab="director"` re-opens the tab on mount), not on `/play`.
- The Workbench `director` tab is read-only and hydrated solely from `GET /api/stories/<storyId>/bootstrap` (`boot.direction`), not refetched on tab switch—which is why a reload is required after calling `POST /api/stories/<storyId>/direction/edit`.
- `POST /api/stories/<storyId>/direction/edit` strictly validates unknown keys and rejects empty stories with HTTP `400` (`canAdd: false` when `head === null`).
- Director suggestions are advisory (I9); clicking a `next-push-direction-<idx>` item triggers an immediate turn stream, whereas pressing `1`/`2`/`3` only populates `next-composer-textarea`.
