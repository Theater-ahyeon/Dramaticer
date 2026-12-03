# 02：外科 L0 契约下沉 + 同步防 `async` `UnitOfWork` + 三核心表反转

**What to build:** 为 P0-a1 后续三张核心止血工单铺好干净底座，避免 P1-a 二次搬迁返工：
1. **建立最小 L0 纯领域契约层（`packages/core/src/domain/`）**：零内部依赖、零 I/O 副作用，只放本次触碰的共享契约——`head_revision`/CAS 类型与冲突错误、台账路径规范与前缀锁判定纯函数、品牌化冻结 `CompiledTurnIR` / `LlmMessage` / Trace 契约、5 点核心扩展点类型与强类型事件/服务命名空间注册表。
2. **L1 同步 `UnitOfWork` 端口**：在 `packages/core/src/store/` 实现 `UnitOfWork.run(fn)`（单 SQLite `BEGIN IMMEDIATE` 同步事务），**运行时强制检查 `fn` 返回值——若为 `Promise` 或 `Thenable`（误写 `async`），立即同步回滚并抛出致命错误**，杜绝 `SQLITE_BUSY` 写锁雪崩；将现存异步 `StoryStore.runInTransaction` 标为 `@deprecated`（附注释禁止新增调用）。
3. **三张核心表 `store` 依赖反转**：为 `nodes`、`state_diffs`、`player_edits` 抽出最小窄仓储端口（`NodesPort`、`LedgerDiffsPort`、`PlayerEditsPort`）——注意 `player_edits` 现状位于 `store/repos/ledger.ts` 并在 `store/repos/scenes.ts:771` 直接查询，须一并抽清并切至 `PlayerEditsPort`；同时将 `store/repos/nodes.ts:16-17` 对 `retrieval/chunk-index.js`、`chunk-text.js` 的 L1 层内逆向依赖改为注入回调或明文记录留待 P1-a 清理（确保不增新违规边）；使这三个核心端口零反向 import L2/L3 业务子域，`StoryStore` 保留既有公共方法委托并兼容全部现有调用方。

**Blocked by:** p0a-kernel/01

**Status:** done

- [x] `packages/core/src/domain/` 零依赖 L1/L2/L3，且在 G1 归属表中登记为 L0
- [x] `UnitOfWork.run(fn)` 公共端口契约测试通过：跨域写入（如 `nodes` + `state_diffs`）中途抛错时事务 100% 回滚，数据库无部分写入残留
- [x] `UnitOfWork.run(async () => ...)` 或返回任意 Thenable 时，运行时立即同步抛出明确错误并回滚事务；旧 `StoryStore.runInTransaction` 已标 `@deprecated`
- [x] `NodesPort`、`LedgerDiffsPort`、`PlayerEditsPort`（含 `repos/scenes.ts:771` 改走端口）零反向 import L2/L3 业务模块，G1/G2 实测环/反引数比基线净减少
- [x] 现有 2,604+ 单元测试与 `pnpm check` 全绿通过，无破坏性对外 API 变更

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.1、§1.2、§4

## Comments
完成：2026-12-03 落地 L0 `domain/` 纯领域契约层、同步防 async `SqliteUnitOfWork`（支持 SAVEPOINT 嵌套与即时回滚）及 `NodesPort`/`PlayerEditsPort`/`LedgerDiffsPort` 三核心窄端口；`storeReverse` 16→14（清除 `edits`/`preferences`）、`cyclicSubEdges` 173→170、`cyclicFileEdges` 291→282、`orderEdges` 59→56、`escapes.store` 50→46；`pnpm check` 2,613 单测全绿。
