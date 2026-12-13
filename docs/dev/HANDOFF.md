# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13（**`/correct` 系统性根除 6 类高频 Agent 重复误区**，每类独立精准提交 + 红相/变异实证）：
  1. **服务端 409 冲突错误边界**（`f7c84d76`）：`routes-common.ts` 的 `toBadRequest` 统一保真 `isCasConflictError`/`isReplayConflictError` 为 HTTP 409；简化 4 处路由重复/脆弱 `instanceof` 分支；`AGY` 禁 `instanceof ReplayConflictError/CasConflictError` 并补 `routes-conflict-boundary.test.ts`。
  2. **`TurnCoordinator` 四态并发互斥收口**（`c51c4c90` + TLC 同步 `d159ad5c`，42,365 状态 0 错）：`isStoryBusy`/`hasAnyActive`/`begin*` 统一覆盖 foreground/replay/correct/exclusiveLocks，新增 `hasActiveStoryTask`/`describeBusyConflict`/`abortAllStoryTasks`；清除 5 个路由手写局部判忙并加 `AGY` 门禁与 `turn-coordinator-mutual-exclusion.test.ts`。
  3. **`StoryStore` 委托单一权威源**（`5693054d`，净删 340 行）：`STORY_STORE_DELEGATES`（`as const satisfies`）成为唯一源，`StoryStoreMethods` 派生自委托表，`CACHED_READ_METHODS`/`MUTATING_STORE_METHODS` 强类型为 `StoryStoreMethodName`（变异验证 `tsc` 拦截拼写错）。
  4. **`NEXT_TESTIDS` 下沉中性层**（`64c97a18`）：移至 `packages/web/src/lib/testids.ts`（`shell/testids.ts` 再导出），消除 D2 边界导致的 `features/` 34 处硬编码（补齐 4 个漂移前缀），`AGY` 禁全仓手写 `data-testid="next-*"`。
  5. **MiniDOM 测试底座完全收口**（`7aa00df2`，净删 2,682 行）：迁移剩余 13 个重复 `MiniNode/MiniDocument` 测试文件至 `helpers/mini-dom.ts`（顺带修复 `isConnected` 与 `getBoundingClientRect` 滚动偏移），`WEB_MINIDOM_CLASS_CEILING` 锁死为 `0`，`TEST_TYPE_ESCAPE_CEILING` 降至 `184`。
  6. **Windows 测试清理重试门禁**（`22f38045`）：补齐 19 个测试文件共 26 处缺失 `maxRetries` 的 `rmSync` 调用，`AGY` 强制门禁归零。
  7. **规则对照表**：在 `AGENTS.md` 新增「工程规则与机器强制对照表」，将每条规则与对应架构/类型/CI 强制执行器一一配对。

## 下一步
- 观察远端 CI `check` 工作流运行结果，按需继续推进 P0 产品化任务（如正则管线接入、后台算力档位落盘等）。

## 眼下要注意
- 本地 Biome 校验继续使用 `pnpm exec biome check packages/ .agents/ apps/`；根目录历史未跟踪文件均未触碰。
