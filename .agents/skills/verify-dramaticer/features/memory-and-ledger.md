# Memory, ledger & player locks

Memory, ledger & player locks lets a user inspect and edit all structured story facts (`状态与事实`, list view `next-ledger-view-list` or matrix view `next-ledger-view-matrix` / `next-ledger-matrix-table`) and all secrets (`秘密`, `next-epistemic-matrix` with three-state knowledge cells `next-epistemic-cell-*`) inside the Workbench `记忆与状态` tab (`next-workbench-panel-memory`), enforce player locks (I12) and `expectedEditRevision` optimistic CAS via `POST /api/stories/<storyId>/memory/state`, monitor the declarative `native.stage-panel` HUD (`next-stage-panel-hud`), and inspect entity relations, secrets, and false beliefs inline via the Codex epistemic quick card (`next-entity-quick-card`).

## Sub-features

- `memory-writable-ledger-and-locks` renders `next-ledger-panel` (`修订 #<editRevision>`), supports adding valid-schema state items (`next-ledger-add-*`), inline editing (`修改` → `保存并锁定`), and non-blocking lock toggling (`锁定`/`解锁`) with SQLite `player_edits` persistence.
- `memory-cas-409-recovery` catches stale `expectedEditRevision` (`HTTP 409 CAS_CONFLICT`) on inline edit/add, displays `next-ledger-cas-alert`, and reconciles latest state via `刷新台账` (`next-ledger-cas-refresh`).
- `memory-stage-panel-hud` renders the zero-JS declarative `next-stage-panel-hud` below the topbar (enabled by default in native/hybrid profiles) and toggles expanded widgets (`next-stage-panel-hud-toggle` → `next-stage-panel-hud-body`).
- `memory-codex-epistemic-card` opens `next-entity-quick-card` from prose entity clicks (or `.next-entity-mark` when `next-entity-underline-toggle` is enabled), showing profile, `人物关系网`, `TA 知道的秘密`, and `TA 此刻信以为真的错误认知` (`next-entity-quick-card-false-beliefs`).

## How to get to it (user POV)

- Open `工作台` → `记忆与状态` (`next-workbench-tab-memory`, `Alt+1`) or navigate directly to `/stories/<storyId>/memory`.
- Expand or collapse `next-stage-panel-hud` directly below the story topbar (`next-stage-panel-hud-toggle`).
- Toggle entity underlines in `排版` (`next-typography-btn` → `next-entity-underline-toggle`) and click any highlighted `.next-entity-mark` in prose (or click an entity name directly in prose) to open `next-entity-quick-card`.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) and logged in, with the demo story `<storyId>` created.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Open `/memory` & verify Stage Panel HUD.** Navigate `browser goto /stories/<storyId>/memory --run <runId>`, wait for `next-ledger-panel --has-text "状态与事实"` and `next-stage-panel-hud`. Click `next-stage-panel-hud-toggle`, wait for `next-stage-panel-hud-body`, then click `next-stage-panel-hud-toggle` again to collapse it.
- **Add & inline-edit a valid-schema locked state item.** Select `next-ledger-add-ns` = `character`, fill `next-ledger-add-path` = `"A核验.status"`, fill `next-ledger-add-value` = `"核验态一"`, click `next-ledger-add-submit`, and wait for `next-ledger-panel --has-text "核验态一"`. Click the first `修改` button inside `next-ledger-panel`, fill `input[aria-label^="修改"]` with `"核验态二"`, click `保存并锁定`, and wait for `next-ledger-panel --has-text "核验态二"`.
- **Prove CAS 409 conflict & refresh recovery.** Open inline edit on that row again (`修改`), advance `editRevision` externally via `api POST /api/stories/<storyId>/memory/state --json '{"path":["character","A核验","status"],"value":"外部更新态","locked":true}'`, then click `保存并锁定` in the stale UI. Wait for `next-ledger-cas-alert`, click `next-ledger-cas-refresh`, and wait for `next-ledger-panel --has-text "外部更新态"`.
- **Verify reload & SQLite persistence.** Reload (`browser reload --run <runId>`), confirm `next-ledger-panel --has-text "外部更新态"`, and query `db --run <runId> --sql "SELECT id, kind, target, locked FROM player_edits WHERE story_id = '<storyId>' ORDER BY id DESC LIMIT 10" --out memory-and-ledger/pe-after.db.json`.
- **Verify inline Codex epistemic quick card.** Click `next-typography-btn`, click `next-entity-underline-toggle`, press `Escape`, click `.next-entity-mark --last`, and wait for `next-entity-quick-card` and `next-entity-quick-card-false-beliefs`. Capture `memory-and-ledger/memory-and-codex.png`, then close via `next-entity-quick-card-close`.
- **Proof.** Confirm `browser state` has `overflowPx: 0` and `pageErrors: []` (note intentional CAS 409 adds one `409` console resource entry).

## Gotchas

- The settlement gateway (I12/G5) validates ledger field schemas: under `character`, use known fields like `status`, `mood`, `location`, `identity`, `tier` (arbitrary field names return HTTP `400`).
- `NextLedgerPanel` renders the complete `memory.state` list with no truncation (`NextLedgerPanel.tsx:118,533`), in list or matrix view (`next-ledger-view-list-btn` / `next-ledger-view-matrix-btn`); `NextEpistemicMatrix` renders all `memory.secrets` with their count (`秘密知情边界矩阵（N）`, `NextEpistemicMatrix.tsx:87,201`). There is no top-30 / top-8 cap.
- Collapse `next-stage-panel-hud` and click `.next-entity-mark --last` (not `--first` at Floor 1) so the sticky topbar/HUD does not intercept pointer events.
- `NextLedgerPanel` provides add, edit, and lock/unlock (no delete button). Inline edit/add pass `expectedEditRevision` CAS and trigger `next-ledger-cas-alert` on 409; lock toggles delegate to `toggleMemoryStateLockAction` and push reverse-edit undo entries.
- State writes go to `POST /api/stories/<storyId>/memory/state` (not `/memory/edit`). Active background replay staging also returns HTTP `409` (`ReplayConflictError`).
