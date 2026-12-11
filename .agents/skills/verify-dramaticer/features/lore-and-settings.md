# World lore & settings

World lore & settings lets a user inspect and edit a story's isolated worldbook copy or World Codex entries, filter entries by behavior type, toggle or restore card defaults without affecting any other story, and manage global model channels and app settings at `/settings`.

## Sub-features

- `lore-filter` filters imported worldbook entries by behavior category (`人物地点`, `规则`, `全部`).
- `lore-edit-isolated` edits a worldbook entry in place (`你改的`), persists across reload, and leaves other stories imported from the same card untouched.
- `lore-toggle-and-restore` disables a single entry via its `switch`, then restores the card's original copy (`恢复原卡` → `确认恢复`) while preserving edit history.
- `lore-mode-switch` switches a story between `优化` and `原样` import modes and persists across reload.
- `settings-channels-view` displays the 3-group `/settings` layout (`模型连接` with `bge-reranker 重排序`, `创作资产库` with `主角人设库`/`预设库`/`视觉生图`/`音频与朗读`, and `应用与数据` with `外观与阅读默认`/`局域网访问`/`备份与恢复`/`用量与诊断`).

## How to get to it (user POV)

- While inside a non-Play story page, choose `设定` in `nav.rail` (or navigate directly to `/stories/<storyId>/lore`).
- Expand a worldbook entry row via `展开编辑`, edit its textarea, and choose `保存`, or toggle its `启用` switch.
- Choose `恢复原卡` and confirm with `确认恢复`, or toggle `导入方式` (`优化` / `原样`).
- Choose `全局设置` in `nav.rail` (or open `/settings`) and switch across the three `全局设置分组` buttons (`模型连接`, `创作资产库`, `应用与数据`).

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.
- Two stories (`<storyA>` and `<storyB>`) are imported from a synthetic V2 character card containing at least two `character_book` entries via `api POST /api/stories/from-card --json '{"card":{"format":"json","data":"<stringified chara_card_v2 JSON>"}}'` (twice).

- **Open Lore page.** Navigate to `/stories/<storyA>/lore`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto /stories/<storyA>/lore --run <runId>` and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="lore"]'`. Verify the subtitle reports the entry count and `每轮固定带入` cost summary appears.
- **Filter entries by behavior type.** Click a rendered category filter chip and restore all. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[data-view="lore"]' --role button --name "re:人物地点|规则|未分类|常识" --first`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector "#entries .entry" --count 1`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[data-view="lore"]' --role button --name "re:^全部"`.
- **Switch import mode and verify persistence.** Toggle `导入方式` to `原样`, reload, then switch back to `优化`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[role="group"][aria-label="导入方式"]' --role button --name "原样"`, `browser wait --run <runId> --selector ".toast" --has-text "原样"`, `browser reload --run <runId>`, `browser wait --run <runId> --within '[role="group"][aria-label="导入方式"]' --role button --name "原样" --attr aria-pressed --attr-value "true"`, then click `优化` and wait for `.toast` `--has-text "优化"`.
- **Edit one entry in story A.** Expand the first entry via its accessible toggle button, update its content, and save. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "#entries .entry" --role button --name "展开编辑" --first`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --within "#entries .entry" --selector "textarea" --first --value "门厅的铜灯已在暴雨前熄灭。"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "#entries .entry" --role button --name "保存" --first`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "已保存"`. Reload (`browser reload --run <runId>`) and verify the `你改的` badge remains visible.
- **Confirm story isolation.** Read story B's lore copy via API: `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories/<storyB>/lore-copy --run <runId> --out lore-and-settings/storyB-untouched.api.json`. Story B retains the original unmodified card entry text.
- **Disable and restore defaults.** Toggle the entry's enable switch off, then restore the card. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within "#entries .entry" --role switch --name "re:启用" --first`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "已停用"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[data-view="lore"]' --role button --name "恢复原卡"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --within '[data-view="lore"]' --role button --name "确认恢复"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "恢复成卡的原样"`.
- **Verify Global Settings 3-group layout.** Open `/settings` and verify all three conditionally mounted groups render cleanly. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto /settings --run <runId>`, `browser wait --run <runId> --testid "gs-group-models"` (confirm `bge-reranker` renders), click `--within 'nav[aria-label="全局设置分组"]' --role button --name "创作资产库"` and wait `--testid "gs-group-assets"` (confirm `音频与朗读` renders), then click `--within 'nav[aria-label="全局设置分组"]' --role button --name "应用与数据"` and wait `--testid "gs-group-app"` (confirm `外观与阅读默认` and `备份与恢复` render).
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser aria --run <runId> --out lore-and-settings/settings.aria.txt`, `browser screenshot --run <runId> --out lore-and-settings/settings-app.png`, and `browser console --run <runId> --out lore-and-settings/console.json`.

## Gotchas

- Native stories without an imported ST character card render `世界图谱` on `/lore` only when `worldCodexEnabled` is true (otherwise they show the empty welcome card `这个故事还没有设定内容`), rather than the ST worldbook copy list (`#entries .entry`) and `恢复原卡` button; always verify card-lore editing on a story with imported card entries.
- `/settings` mounts only the active group in `nav[aria-label="全局设置分组"]` (`模型连接`, `创作资产库`, `应用与数据`), so sections from inactive groups are not in the DOM until their group button is clicked.
- `恢复原卡` is a two-step inline confirmation (`恢复原卡` → `确认恢复`); clicking only the first button does not mutate anything.
- Never import real/private character cards from `eval-private/` or personal directories (I2); construct a minimal synthetic `chara_card_v2` JSON fixture instead.
