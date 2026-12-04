# 01：完整 L0 契约下沉、`UnitOfWork` 唯一事务入口（G5）与 `store/` 零反引（`G2 = 0`）

**What to build:** 完成 `packages/core/src/domain/`（L0）纯契约下沉，将全仓所有事务调用收口至同步防 `async` 的 `UnitOfWork`，并打破 `StoreRepo -> StoryStore` 与 `store/* -> L1/L2/L3` 全部反引，达成 **`G2 = 0`**：
1. **L0 契约全量下沉（`packages/core/src/domain/` + L0/L1 根文件清理）**：
   - 将当前被 `store/repos/*.ts`、`store/settings.ts`、`store/story-store.ts` 与 `entity.ts` / `run-log.ts` / `trace.ts` / `sandbox/` / `retrieval/` 引用的纯数据契约、Schema 类型、`DEFAULT_*` 常量、纯校验器（`is*`/`assert*`）与纯文本分块策略下沉至 `packages/core/src/domain/`（按内聚分文件放置如 `domain/turn-types.ts`、`domain/story-settings.ts`、`domain/world-contracts.ts`、`domain/director-contracts.ts`、`domain/images-contracts.ts`、`domain/retrieval-contracts.ts` 等，严禁触发 `FRAGMENT_RE` 与 `>800` 行上限）；
   - 同步消解 L0 根文件向上导入违例：`trace.ts`（当前 9 条向上边）与 `entity.ts`（`-> retrieval/chunk-index.ts`）改为只依赖 L0 纯契约；`run-log.ts`（L1）取消对 `chat/mode.ts` 依赖、`sandbox/` 取消对 `plugins/` 依赖（使用 L0 `domain/extensions.ts`）；
   - 确保 `store/*` 对 L1（`retrieval` 7 条、`sandbox` 1 条、`settings` 3 条）与 L2/L3（`assistant`/`background`/`blocks`/`blueprint`/`canon`/`chat`/`context`/`director`/`images`/`ledger`/`memory`/`plugins`/`structured`/`world-model` 共 14 个子域 71 条文件边）全部清零，**`scripts/gate-baseline.json` 中 `storeReverse` 归零（`14 -> 0`）**。
2. **打破 `StoreRepo -> StoryStore` 与跨仓储耦合（`packages/core/src/store/`）**：
   - 改造 `packages/core/src/store/repos/base.ts`（`StoreRepo`），移除对 `StoryStore` 的直接依赖，改注入 `Database`、`SqliteNodesPort` / `SqlitePlayerEditsPort` 等窄端口以及用于约 9 处跨仓储调用的窄回调端口（覆盖 `director-plan.ts:1074,1111`、`director-lines.ts:483`、`lore.ts:589,627,771`、`ledger.ts:233,400`、`nodes.ts:169`、`stories.ts:875`、`openings.ts:243`）；
   - `StoryStore` 退为纯组合根，消除 `repos/*.ts <-> base.ts <-> story-store.ts` 全部 37 条包内环边；注意 **严守 R6**：本工单只通过抽取/下沉纯契约与接口反转破环，不在未破环前顺手重命名或搬迁尚在环中的文件。
3. **扩展 `UnitOfWorkPorts` 并彻底废除 `StoryStore.runInTransaction`（G5）**：
   - 在 `packages/core/src/domain/ports.ts` 与 `packages/core/src/store/uow.ts` 扩展 `UnitOfWorkPorts`（在现有 `nodes`、`ledgerDiffs`、`playerEdits` 基础上补齐其余跨域事务写端口），维持 `SqliteUnitOfWork` `BEGIN IMMEDIATE` / `SAVEPOINT` 与 `isThenable()` 同步防 `async` 抛错护栏（`AsyncUnitOfWorkError`）；
   - 将全部 **12 处生产调用方**迁移至 `uow.run(...)`：
     - `packages/core/src/chat/turn.ts`（`:770`, `:1008`）与 `packages/core/src/chat/correction.ts`（`:163`）；
     - `packages/core/src/director/chapter-plan.ts`（`:444`）与 `packages/core/src/director/undo.ts`（`:52`）；
     - `packages/core/src/ledger/cards.ts`（`:296`, `:336`, `:355`）、`clues.ts`（`:68`）与 `scene-control.ts`（`:223`, `:268`）；
     - `packages/st-compat/src/chat-import.ts`（`:215`）；
   - 同步迁移测试调用方（`packages/core/test/preferences.test.ts:283`、`store.test.ts:118,126`），并从 `packages/core/src/store/story-store.ts:552` 彻底删除 `@deprecated runInTransaction`；补充 `UnitOfWork` 跨域异常回滚与防 `async` 契约测试（G5）。
4. **同步门禁基线**：
   - 运行 `node scripts/check-invariants.mjs --write-baseline` 锁定 `storeReverse = 0` 与最新环边计数，并在提交说明写明基线变更理由。

**Blocked by:** none

**Status:** done

- [x] `packages/core/src/domain/` 完成 L0 纯契约下沉，L0 根文件（`trace.ts`/`entity.ts`）与 L1（`run-log.ts`/`sandbox/`/`store/`）无向上层序违例
- [x] `StoreRepo` 解除对 `StoryStore` 的直接依赖，`storeReverse` 由 `14` 清零至 `0`（`G2 = 0`）
- [x] `UnitOfWorkPorts` 覆盖全跨域写端口，全部 12 处生产 `runInTransaction` 调用方及 3 处测试迁移至 `uow.run(...)`
- [x] `@deprecated StoryStore.runInTransaction` 彻底删除（`rg "runInTransaction" packages/` 为空），G5 同步防 `async` 与中途抛错整体回滚测试通过
- [x] 全程遵守 R6，未顺手移动/重命名未破环文件；`core/src` 零 ST 概念（I1/I15）
- [x] `pnpm check` 全绿（含 `node scripts/check-invariants.mjs`）

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `rg -n "runInTransaction" packages/`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/store.test.ts packages/core/test/preferences.test.ts packages/st-compat/test/chat-import.test.ts`

规格：`.scratch/p1a-decouple/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.1、§1.2、§3(G2/G5)、§4(`P1-a` ①)

## Comments
完成：2026-12-04 完成 L0 纯契约全量下沉（domain/ 42 个内聚新文件）、StoreRepo 与 17 仓储解耦（G2 storeReverse 14->0，G1 顺降 170->71 sub / 275->17 file / 56->21 order）、UnitOfWorkPorts 扩充与 12 处生产+3 处测试迁移及删除 runInTransaction（G5）、修补 ComfyUI 保留键与原型链校验，pnpm check/typecheck/lint/321 单测/Web 体积预算全绿。
