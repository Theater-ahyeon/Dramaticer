# Direction & outline

Direction & outline lets a user inspect a story's planned plot beats (`剧情走向` / wants) and open threads (`开放伏笔与因果线` / opens) inside the unified Workbench `导演` tab (`next-workbench-panel-director`) and verify synchronization with the `/api/stories/<storyId>/direction` contract.

## Sub-features

- `direction-workbench-tab` opens the `导演` tab via `next-workbench-tab-director` or direct deep link `/stories/<storyId>/outline`.
- `direction-wants-and-opens` renders both `剧情走向` (`wants`) and `开放伏笔与因果线` (`opens`) sections inside `next-workbench-panel-director`.
- `direction-api-sync` reflects direction mutations committed via `POST /api/stories/<storyId>/direction/edit` inside the live Workbench `导演` tab after reload.

## How to get to it (user POV)

- On `/stories/<storyId>/play`, open `工作台` (`next-workbench-toggle` on desktop, `next-composer-world-btn` on mobile) and choose the `导演` tab (`next-workbench-tab-director`).
- Or navigate directly to `/stories/<storyId>/outline`, which renders `NextPlayView` with `next-workbench` pre-opened on `director`.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with the demo story《雾钟戏院 · 失窃的铜钥匙》(`storyId = <storyId>`) created.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open Director tab.** Navigate with `browser goto /stories/<storyId>/outline --run <runId>` (or click `next-workbench-toggle` → `next-workbench-tab-director`). Wait for `browser wait --run <runId> --testid "next-workbench-panel-director"`.
- **Inspect API baseline.** Read `api GET /api/stories/<storyId>/direction --run <runId> --out direction-and-outline/before.api.json` and confirm `wants` and `opens` match what renders in `next-workbench-panel-director`.
- **Commit a direction item & verify UI sync.** Seed a new want line through the real API (`api POST /api/stories/<storyId>/direction/edit --run <runId> --json '{"op":"add-want","text":"在配电廊查清零三号铜钥匙的下落"}' --out direction-and-outline/edit.api.json`), reload (`browser reload --run <runId>`), and confirm `browser wait --run <runId> --testid "next-workbench-panel-director" --has-text "在配电廊查清零三号铜钥匙的下落"`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser screenshot --run <runId> --out direction-and-outline/director-tab.png`, `browser aria --run <runId> --selector '[data-testid="next-workbench"]' --out direction-and-outline/director-tab.aria.txt`, and `browser console --run <runId> --out direction-and-outline/console.json`.

## Gotchas

- `next-workbench` starts collapsed on `/stories/:id/play`; use `/stories/<storyId>/outline` or click `next-workbench-toggle` before targeting `next-workbench-tab-director`.
- Director suggestions are advisory (I9): the model is never forced to follow a want line verbatim, and players retain manual control over push directions (`next-push-directions-tail`).
