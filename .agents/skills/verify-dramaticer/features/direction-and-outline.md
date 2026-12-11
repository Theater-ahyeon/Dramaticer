# Direction & outline

Direction & outline lets a user view and curate a story's two planning columns — `想发生的` (premise, volumes, milestones, scene goals) and `开放伏笔 · 因果线` (editable plot lines merged with active Codex threads) — edit items inline with automatic locking, manually toggle locks, and see the same columns live inside the Play page director dock.

## Sub-features

- `direction-two-columns` displays both `wants` (`想发生的`) and `opens` (`开放伏笔 · 因果线`) columns on `/stories/<storyId>/outline`.
- `direction-inline-edit-lock` edits a direction item inline, saves via API, and automatically marks it locked (`aria-pressed="true"`).
- `direction-manual-lock` toggles an item's `锁定` / `已锁定` button and persists across reload.
- `direction-play-dock-sync` reflects the exact same edited and locked items in the Play page `导演` dock tab.

## How to get to it (user POV)

- From a non-Play story page (such as `/memory` or `/lore`), choose `走向` in `nav.rail` (or open `/stories/<storyId>/outline` directly, since Book-Stage `/play` hides `nav.rail`).
- Edit any editable item heading (`role="textbox"` inside `.dirrow[data-id]`) and press `Enter` to commit.
- Choose `锁定` or `已锁定` inside an item's action row.
- On `/stories/<storyId>/play`, expand `#dock` if collapsed (desktop: `.head-dock-toggle` `展开右栏`; mobile: `.dockbtn` `边栏`) and choose the `导演` tab.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` that has direction items (for example the demo story《雾钟戏院 · 失窃的铜钥匙》or a story seeded via `POST /api/stories/<storyId>/direction/edit` with `{"op":"add-want","text":"..."}` or `POST /api/stories/<storyId>/blueprint/edit`).
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open Direction page.** Navigate via `nav.rail` link `走向` (from `/memory` or `/lore`) or `browser goto /stories/<storyId>/outline --run <runId>`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="direction"]'`. Confirm heading `剧情走向`, `[data-column="wants"]` (`想发生的`), and `[data-column="opens"]` (`开放伏笔 · 因果线`) are visible.
- **Inspect API baseline.** Capture the before-state via `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories/<storyId>/direction --run <runId> --out direction-and-outline/before.api.json`. Confirm `wants` or `opens` contains at least one editable item; if empty on a blank story, report the unmet precondition instead of skipping.
- **Edit an item inline and verify auto-lock.** Update the first editable row heading in `[data-column="opens"] .dirrow[data-id]` (or `[data-column="wants"] .dirrow[data-id]` if editing a want) and press `Enter`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --within '[data-column="opens"] .dirrow[data-id]' --role textbox --first --value "追查零三号铜钥匙在配电廊失踪的真相"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser press --run <runId> --within '[data-column="opens"] .dirrow[data-id]' --role textbox --first --key Enter`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --within '[data-column="opens"] .dirrow[data-id]' --selector ".lock" --first --attr aria-pressed --attr-value "true"`.
- **Confirm persistence on reload and API.** Reload the page and re-read `/direction`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser reload --run <runId>`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-column="opens"]' --has-text "追查零三号铜钥匙在配电廊失踪的真相"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories/<storyId>/direction --run <runId> --out direction-and-outline/after-edit.api.json`.
- **Toggle manual lock and confirm persistence.** Unlock the edited item, reload, then re-lock it. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[data-column="opens"] .dirrow[data-id]' --selector ".lock" --first`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --within '[data-column="opens"] .dirrow[data-id]' --selector ".lock" --first --attr aria-pressed --attr-value "false"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser reload --run <runId>`, confirm `aria-pressed="false"` persists, then click `.lock` again and wait for `aria-pressed="true"`. Save `api GET /api/stories/<storyId>/direction --run <runId> --out direction-and-outline/after-lock.api.json`.
- **Verify Play dock sync.** Switch to the story Play page and open the `导演` tab in `#dock`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "nav.rail" --role link --name "故事" --first`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="play"]'`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "#dock" --role tab --name "导演"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector "#dock" --has-text "追查零三号铜钥匙在配电廊失踪的真相"`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser aria --run <runId> --selector "#dock" --out direction-and-outline/dock-director.aria.txt`, `browser screenshot --run <runId> --out direction-and-outline/dock-director.png`, and `browser console --run <runId> --out direction-and-outline/console.json`.

## Gotchas

- On desktop (`>1040px`), `#dock` starts collapsed (`.play.dock-collapsed`) on empty stories, card-frontend stories, or when persisted collapsed; click `--selector ".head-dock-toggle"` (`展开右栏`) to expand it. On mobile (`≤1040px`), click `--selector ".dockbtn"` (`边栏`) before selecting `导演`.
- `[data-column="opens"]` merges editable `DirectionOpenItem` rows (`.dirrow.open[data-id]`) with read-only Codex threads (`.dirrow.open` without `data-id`, `role="textbox"`, or `.lock`); always scope edit/lock selectors to `.dirrow[data-id]`.
- AI suggestion buttons (`补全`, `找漏洞`, `三种走向`, `展开这一卷`) are disabled when no `writer` model is configured in `channels.yaml`; with the default fake HTTP channel they are enabled.
- Player-added want lines (`kind: "line"`) show a single-click `完成` button; the inline two-step confirmation (`删除` → `确认删除` / `取消`, `Escape` cancels) applies to blueprint `volume` and `milestone` rows.
- If `<Play>` was already kept alive with its `导演` tab previously mounted before editing on `/outline`, returning via client-side navigation without reloading may show stale dock data until reloaded.
