# 02：外科 L0 契约下沉 + 同步防 `async` `UnitOfWork` + 三核心表反转

**What to build:** 为 P0-a1 后续三张核心止血工单铺好干净底座，避免 P1-a 二次搬迁返工：
1. **建立最小 L0 纯领域契约层（`packages/core/src/domain/`）**：零内部依赖、零 I/O 副作用，只放本次触碰的共享契约——`head_revision`/CAS 类型与冲突错误、台账路径规范与前缀锁判定纯函数、品牌化冻结 `CompiledTurnIR` / `LlmMessage` / Trace 契约、5 点核心扩展点类型与强类型事件/服务命名空间注册表。
2. **L1 同步 `UnitOfWork` 端口**：在 `packages/core/src/store/` 实现 `UnitOfWork.run(fn)`（单 SQLite `BEGIN IMMEDIATE` 同步事务），**运行时强制检查 `fn` 返回值——若为 `Promise` 或 `Thenable`（误写 `async`），立即同步回滚并抛出致命错误**，杜绝 `SQLITE_BUSY` 写锁雪崩。
3. **三张核心表 `store` 依赖反转**：为 `nodes`、`state_diffs`、`player_edits` 抽出最小窄仓储端口（`NodesPort`、`LedgerDiffsPort`、`PlayerEditsPort`），让这三个仓储只依赖 `L0 domain/`，清掉它们对 L2/L3 业务子域的反向 import；`StoryStore` 保留既有公共方法委托并兼容全部现有调用方。

**Blocked by:** p0a-kernel/01

**Status:** ready-for-agent

- [ ] `packages/core/src/domain/` 零依赖 L1/L2/L3，且在 G1 归属表中登记为 L0
- [ ] `UnitOfWork.run(fn)` 公共端口契约测试通过：跨域写入（如 `nodes` + `state_diffs`）中途抛错时事务 100% 回滚，数据库无部分写入残留
- [ ] `UnitOfWork.run(async () => ...)` 或返回任意 Thenable 时，运行时立即同步抛出明确错误并回滚事务
- [ ] `nodes`、`state_diffs`、`player_edits` 对应仓储文件零反向 import L2/L3 业务模块，G1/G2 实测环/反引数比基线净减少
- [ ] 现有 2,582+ 单元测试与 `pnpm check` 全绿通过，无破坏性对外 API 变更

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.1、§1.2、§4

## Comments
