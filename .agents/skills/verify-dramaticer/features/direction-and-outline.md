# Direction & outline

Direction & outline lets a user view and curate a story's two planning columns — `想发生的` (premise, volumes, milestones, scene goals) and `还没收的线` (unresolved plot lines and threads) — edit items inline with automatic locking, manually toggle locks, and see the same columns live inside the Play page director dock.

## Sub-features

- `direction-two-columns` displays both `wants` (`想发生的`) and `opens` (`还没收的线`) columns on `/stories/<storyId>/outline`.
- `direction-inline-edit-lock` edits a direction item inline, saves via API, and automatically marks it locked (`aria-pressed="true"`).
- `direction-manual-lock` toggles an item's `锁定` / `已锁定` button and persists across reload.
- `direction-play-dock-sync` reflects the exact same edited and locked items in the Play page `导演` dock tab.

## How to get to it (user POV)

- While inside a story, choose `走向` in the navigation rail (or open `/stories/<storyId>/outline`).
- Edit any item heading (`role="textbox"` inside `.dirrow`) and press `Enter` to commit.
- Choose `锁定` or `已锁定` inside an item's action row.
- On `/stories/<storyId>/play`, open the side dock (always visible on desktop; `.dockbtn` on mobile) and choose the `导演` tab.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` that has direction items (for example the demo story《雾钟戏院 · 失窃的铜钥匙》or a story seeded via `POST /api/stories/<storyId>/direction` / blueprint baseline).
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open Direction page.** Navigate via the rail link `走向`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "nav.rail" --role link --name "走向" --first` and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="direction"]'`. Confirm heading `剧情走向` and both `[data-column="wants"]` and `[data-column="opens"]` are visible.
- **Inspect API baseline.** Capture the before-state via `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories/<storyId>/direction --run <runId> --out direction-and-outline/before.api.json`. Confirm `wants` or `opens` contains at least one editable item; if empty on a blank story, report the unmet precondition instead of skipping.
- **Edit an item inline and verify auto-lock.** Update the first editable row heading in `[data-column="opens"]` (or `[data-column="wants"]` if editing a want) and press `Enter`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --within '[data-column="opens"] .dirrow' --role textbox --first --value "追查零三号铜钥匙在配电廊失踪的真相"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser press --run <runId> --within '[data-column="opens"] .dirrow' --role textbox --first --key Enter`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --within '[data-column="opens"] .dirrow' --selector ".lock" --first --attr aria-pressed --attr-value "true"`.
- **Confirm persistence on reload and API.** Reload the page and re-read `/direction`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser reload --run <runId>`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-column="opens"]' --has-text "追查零三号铜钥匙在配电廊失踪的真相"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories/<storyId>/direction --run <runId> --out direction-and-outline/after.api.json`.
- **Verify Play dock sync.** Switch to the story Play page and open the `导演` tab in `#dock`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "nav.rail" --role link --name "故事" --first`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="play"]'`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "#dock" --role tab --name "导演"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector "#dock" --has-text "追查零三号铜钥匙在配电廊失踪的真相"`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser aria --run <runId> --within "#dock" --out direction-and-outline/dock-director.aria.txt`, `browser screenshot --run <runId> --out direction-and-outline/dock-director.png`, and `browser console --run <runId> --out direction-and-outline/console.json`.

## Gotchas

- On mobile (`390×844`), `#dock` is collapsed behind `.dockbtn` on `/play`; click `--selector ".dockbtn"` before selecting the `导演` tab.
- AI suggestion buttons (`补全`, `找漏洞`, `三种走向`, `展开这一卷`) are disabled when no writer/planner model is configured in `channels.yaml`; with the default fake HTTP channel they are enabled.
- Deleting a player want item triggers an inline two-step confirmation (`删除` → `确认删除` / `取消`); pressing `Escape` cancels without deleting.
