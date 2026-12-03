# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-03（p0a-kernel/02）：完成外科 L0 契约下沉 + 同步防 `async` `UnitOfWork` + 三核心表窄端口反转：
  - 新增 `packages/core/src/domain/`（`cas`/`edits`/`ledger`/`preferences`/`llm`/`compiled-turn`/`trace`/`extensions`/`ports`），零 L1/L2/L3 依赖、零 I/O 副作用；旧模块原样重导出保兼容。
  - 新增 `packages/core/src/store/uow.ts`（`SqliteUnitOfWork`，`BEGIN IMMEDIATE` + 嵌套 `SAVEPOINT` + 运行时检测 `Promise`/Thenable 立即回滚并抛 `AsyncUnitOfWorkError`）；`StoryStore.runInTransaction` 标 `@deprecated`。
  - 抽出 `store/ports/{nodes-port,player-edits-port,ledger-diffs-port}.ts`，清掉 `repos/nodes.ts`/`repos/ledger.ts` 浅包装与 `repos/scenes.ts:771` 直接查 `player_edits`；`StoryStore.ports` 与 `StoryStore.uow` 暴露给调用方，检索索引以 `onNodeInserted` 回调注入 `SqliteNodesPort`。
  - 门禁指标：`storeReverse` 16→14（清零 `edits`/`preferences`）、`cyclicSubEdges` 173→170、`cyclicFileEdges` 291→282、`orderEdges` 59→56、`escapes.store` 50→46；`scripts/gate-baseline.json` 随合法新端口/UoW 基础设施（`index.ts` +5、`store/` +162）同步重锁。
  - 验证：新增 `packages/core/test/domain-uow-ports.test.ts`（9 用例），`pnpm check` 全绿（2,613 unit passed，7 live skipped）。

## 下一步
1. 并行或按序推进 `p0a-kernel/03`（I4 双 Trigger + CAS + `reasoning_signature` + G6）、`p0a-kernel/04`（统一受守结算网关 + 玩家锁 + `mvu.*` 隔离 + 后台字段全量覆写 + G5）、`p0a-kernel/05`（`CompiledTurnIR` + 废 `request.rewrite` + 拆旁路 + G4）。
2. 完成后继续 `p0a-kernel/06`（I11 硬预算 + I6 + G8）与 `p0a-kernel/07`（双水位预热 + 多级断点）。

## 眼下要注意
- 根目录未跟踪的 `*_AUDIT.md` 不可提交，每次 `git add` 显式列出文件路径，不用 `git add -A`。
- `scripts/gate-baseline.json` 随目录新增基础设施按规程 `--write-baseline` 重锁，并继续收紧环/反引/类型逃逸基线。
