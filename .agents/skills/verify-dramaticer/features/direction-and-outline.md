# Direction & outline

Direction & outline lets a user inspect a story's planned plot beats (`剧情走向` / wants) and open threads (`开放伏笔与因果线` / opens) inside the Workbench `导演` tab (`next-workbench-panel-director`), interact with up to 3 selectable push directions (`next-push-directions-tail`) at the end of the prose stream, synchronize with `/api/stories/<storyId>/direction` and `POST /api/stories/<storyId>/direction/edit`, and (when `native.living-world` is enabled) manage offscreen living-world proposals and multi-card group chat directly inside the `导演` tab.

## Sub-features

- `direction-workbench-tab` opens the `导演` tab via `next-workbench-tab-director` (`Alt+2`), Command Palette (`next-palette-item-wb-director`), or deep link `/stories/<storyId>/outline`.
- `direction-wants-opens-and-push` renders `剧情走向` (`wants`, including 3 premise slots unless hidden), `开放伏笔与因果线` (`opens`), and `next-push-directions-tail` (`next-push-direction-0..2`, hidden while streaming, `data-faded="true"` when composer draft is non-empty).
- `direction-api-sync` reflects mutations committed via `POST /api/stories/<storyId>/direction/edit` inside `next-workbench-panel-director`: UI edits (wants add/lock/delete, open close, scene control) update the local view immediately (`NextWorkbench.tsx:171-195,278-413`), while external API edits require reloading or re-entering `/stories/<storyId>/outline`.
- `living-world-and-group-chat` (on-demand `native.living-world`, default OFF with zero DOM/network overhead) exposes `next-workbench-living-world-toggle` inside `next-workbench-panel-director`, lazily mounting `next-living-world-panel` with `幕后提案` (`next-living-world-tab-proposals`) and `多卡群聊` (`next-living-world-tab-group-chat`).

## How to get to it (user POV)

- On `/stories/<storyId>/play`, open `工作台` (`next-workbench-toggle`), `世界` (`next-composer-world-btn`), or `Ctrl+K` (`next-palette-item-wb-director`), and choose `导演` (`next-workbench-tab-director`, `Alt+2`), or visit `/stories/<storyId>/outline`.
- Click a `next-push-direction-<idx>` card below the floor stream to send it as a turn, or press bare keys `1` / `2` / `3` outside inputs to fill `next-composer-textarea` without sending (I9).
- To use Living World & Group Chat, enable `native.living-world` in `/settings` (`next-settings-module-toggle-native.living-world`, which updates the plugin scope; the server plugin manifest must report the module enabled), then click `next-workbench-living-world-toggle` inside `导演`.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with a story `<storyId>` that has at least 1 floor (e.g., demo story so `canAdd: true`).
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open `/outline` & verify push-direction key fill.** Navigate `browser goto /stories/<storyId>/outline --run <runId>`, wait for `next-workbench-panel-director --has-text "剧情走向"` and `next-push-directions-tail`. Press key `1` (`browser press --key 1`) and verify `[data-testid="next-push-directions-tail"][data-faded="true"]`.
- **Commit a direction edit & verify reload sync.** Call `api POST /api/stories/<storyId>/direction/edit --run <runId> --json '{"op":"add-want","text":"在配电廊查清零三号铜钥匙的下落"}' --out direction-and-outline/edit.api.json`, run `browser reload --run <runId>`, and wait for `next-workbench-panel-director --has-text "在配电廊查清零三号铜钥匙的下落"`.
- **Verify editable director tab.** On `/stories/<storyId>/outline`, wait for `next-workbench-panel-director --has-text "剧情走向"`, fill `next-wb-director-add-want-input`, click `next-wb-director-add-want-btn`, and wait for the new want text without reloading; reload and wait for it again to prove persistence. Then `api POST /api/stories/<storyId>/direction/edit --json '{"op":"add-want","text":"..."}'`, reload, and wait for the new text. Cover `next-wb-director-close-open-*` and `next-wb-scene-control-*` with the same immediate-update plus reload proof.
- **Verify on-demand Living World & Group Chat.** On `/settings`, toggle `next-settings-module-toggle-native.living-world` ON. Return to `/stories/<storyId>/outline`, click `next-workbench-living-world-toggle`, wait for `next-living-world-panel`, click `next-living-world-tab-group-chat`, and wait for `next-group-chat-strategy-select`.
- **Proof.** Check `browser state` (`overflowPx: 0`) and save `direction-and-outline/director.png`, `direction-and-outline/living-world-group-chat.png`, and `final/console.json`.

## Gotchas

- `shellStore` keeps `workbenchOpen` in memory only; always test reload sync on `/stories/<storyId>/outline` (not `/play`).
- `剧情走向` and `开放伏笔与因果线` are editable in the director tab: wants add/lock/delete (`next-wb-director-add-want-input/btn`, `next-wb-director-lock-want-*`, `next-wb-director-delete-want-*`), opens close (`next-wb-director-close-open-*`), and scene control (`next-wb-scene-control-{end,jump-input,jump,pace,status}`) write through `api.editDirection` and update the local view immediately. External API edits still require reload or re-entering `/stories/<storyId>/outline` because the initial state hydrates from `GET /api/stories/<storyId>/bootstrap` (`boot.direction`).
- `POST /api/stories/<storyId>/direction/edit` strictly validates unknown keys and rejects empty stories with HTTP `400` (`canAdd: false` when `head === null`).
- Do not confuse `next-push-directions-tail` (director suggestions, I9) with `next-quick-reply-bar` (composer slash/quick-reply sets configured in Workbench `lore` tab and `/assets/quick-replies`).
