# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-03（p0a-kernel/03）：完成 SQLite 引擎级 I4 双 Trigger + `nodes` CAS 乐观锁 + `reasoning_signature` 独立持久化透传 + G6 门禁：
  - 新增 `packages/core/src/store/migrations-v2.ts`（迁移 v87）：补充无条件 `nodes_no_delete` Trigger、`stories.head_revision` 单调修订号、`node_metadata` 独立元数据表及同故事一致性触发器、`background_jobs` 重建并加入 `stale` 状态与 `anchor_node_id`/`story_revision`。
  - `NodesPort`/`StoryStore` 全部写楼、切分支、swipe、编辑接口支持 `expectedHeadId`/`expectedRevision` CAS 校验并原子递增 `head_revision`；`protocol`/`server`/`web client` 贯通 `409 Conflict` 契约；后台排空在途写回检测到旧分支/旧版本自动标 `stale` 丢弃。
  - `reasoningNative`（含 `reasoning_signature`/thought signature）随 `appendNode` 原子落入 `node_metadata` 并在多轮工具调用与续写请求中原样透传，严禁 `UPDATE nodes`。
  - G6 静态门禁接入 `scripts/check-invariants.mjs`（禁 `NodesPort` 改删方法、SQL 归一化禁改删 `nodes`、校验双 Trigger 声明）并补全 `i4-cas-g6.test.ts` 与 `cas-conflict.test.ts`（含旧版合成库前向升级 `sqlite_master` 双 Trigger 断言与 I17 超时熔断验证）。
  - 验证：`pnpm check`（309 文件，2,623 unit passed，7 live skipped）与 `branches`/`v4-story` Playwright E2E（8/8）全绿通过。

## 下一步
1. 集成隔离 worktree 已完成的 `p0a-kernel/04`（统一受守结算网关 + 玩家锁 + `mvu.*` 隔离 + 后台字段全量覆写 + G5），重锁基线并跑通全量 `pnpm check`。
2. 推进 `p0a-kernel/05`（`CompiledTurnIR` + 废 `request.rewrite` + 拆旁路 + G4）、`p0a-kernel/06`（I11 硬预算 + I6 + G8）与 `p0a-kernel/07`（双水位预热 + 多级断点）。

## 眼下要注意
- 根目录未跟踪的 `*_AUDIT.md` 不可提交，每次 `git add` 显式列出文件路径，不用 `git add -A`。
- 新建迁移写入 `packages/core/src/store/migrations-v2.ts`，勿继续撑大 `migrations.ts`（2556 行基线）。
