# World lore & settings

World lore & settings lets a user inspect and edit a story's isolated worldbook copy or World Codex entries, filter entries by behavior type, toggle or restore card defaults without affecting any other story, and manage global model channels and app settings at `/settings`.

## Sub-features

- `lore-filter` filters imported worldbook entries by behavior category (`人物地点`, `规则`, `全部`).
- `lore-edit-isolated` edits a worldbook entry in place (`你改的`), persists across reload, and leaves other stories imported from the same card untouched.
- `lore-toggle-and-restore` disables a single entry via its `switch`, then restores the card's original copy (`恢复原卡` → `确认恢复`) while preserving edit history.
- `lore-mode-switch` switches a story between `优化` and `原样` import modes and persists across reload.
- `settings-channels-view` displays configured roles and sections (`模型与渠道`, `预设库`, `主角人设库`, `用量与诊断`, `外观与备份`) on `/settings`.

## How to get to it (user POV)

- While inside a story, choose `设定` in the navigation rail (or open `/stories/<storyId>/lore`).
- Expand a worldbook entry row, edit its textarea, and choose `保存`, or toggle its `启用` switch.
- Choose `恢复原卡` and confirm with `确认恢复`, or toggle `导入方式` (`优化` / `原样`).
- Choose `全局设置` in the navigation rail (or open `/settings`) to inspect channels, presets, personas, usage, and backups.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.
- Two stories (`<storyA>` and `<storyB>`) are imported from a synthetic V2 character card containing at least two `character_book` entries (for example via `api POST /api/stories` + `api POST /api/stories/<id>/import` with a synthetic `chara_card_v2` JSON payload).

- **Open Lore page.** Navigate to `/stories/<storyA>/lore`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto /stories/<storyA>/lore --run <runId>` and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="lore"]'`. Verify the subtitle reports the entry count and `每轮固定带入` cost summary appears.
- **Filter entries by behavior type.** Click a category filter pill and then restore all. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[data-view="lore"]' --role button --name "re:人物地点"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector "#entries .entry" --count 1`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[data-view="lore"]' --role button --name "re:全部"`.
- **Edit one entry in story A.** Expand the first entry, update its content, and save. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --selector "#entries .entry .head" --first`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --within "#entries .entry" --selector "textarea" --first --value "门厅的铜灯已在暴雨前熄灭。"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "#entries .entry" --role button --name "保存" --first`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "已保存"`. Reload (`browser reload --run <runId>`) and verify the `你改的` badge remains visible.
- **Confirm story isolation.** Read story B's lore copy via API: `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories/<storyB>/lore-copy --run <runId> --out lore-and-settings/storyB-untouched.api.json`. Story B retains the original unmodified card entry text.
- **Disable and restore defaults.** Toggle the entry's enable switch off, then restore the card. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "#entries .entry" --role switch --name "re:启用" --first`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "已停用"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[data-view="lore"]' --role button --name "恢复原卡"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[data-view="lore"]' --role button --name "确认恢复"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "恢复成卡的原样"`.
- **Verify Global Settings.** Open `/settings` and verify channels and sections render cleanly. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto /settings --run <runId>`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="settings"]'`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="settings"]' --has-text "全局设置"`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser aria --run <runId> --out lore-and-settings/settings.aria.txt`, `browser screenshot --run <runId> --out lore-and-settings/settings.png`, and `browser console --run <runId> --out lore-and-settings/console.json`.

## Gotchas

- Native stories without an imported ST character card (such as the 0-LLM demo story or blank stories) render the World Codex console (`世界图谱`) on `/lore` rather than the ST worldbook copy list (`#entries .entry`) and `恢复原卡` button; always verify card-lore editing on a story with imported card entries.
- `恢复原卡` is a two-step inline confirmation (`恢复原卡` → `确认恢复`); clicking only the first button does not mutate anything.
- Never import real/private character cards from `eval-private/` or personal directories (I2); construct a minimal synthetic `chara_card_v2` JSON fixture instead.
