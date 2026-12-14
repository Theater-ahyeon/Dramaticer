# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13：WS-K1 第二步新增 `packages/core/src/storage/repos/` 七个域仓储，并接入 `CoreDb.repos`；未切换调用方、未改根出口、未删除旧存储。
- `StoryRepository` 承接 `stories/storyCastMembers/mediaBlobs`；`NarrativeRepository` 承接 `nodesPort/nodes/ledgerDiffsPort/playerEditsPort/ledger/nodeFlags/nodeAttachments`。
- `DirectionRepository` 承接 `scenes/director-lines/outline/openings/director-plan`；`KnowledgeRepository` 承接 `entities/memory/lore/worldCodex/loreLibraries`。
- `RuntimeRepository` 承接 `turns/background/replay/sandbox/storyPurge/syncOplog/usage`；`AssistantRepository` 承接 `assistant`；`AuthoringLibraryRepository` 承接 `personas/characterProfiles/textTransforms/writingPresets`。
- 域仓储方法类型由 `STORY_STORE_DELEGATES` 投影，运行时同步绑定既有槽位实现；跨域协作继续使用既有窄端口。
- `CoreDb.ports` 与 `UnitOfWork.run` 发放完整 `UnitOfWorkPorts`；同步事务、SAVEPOINT、Thenable 拒绝与回滚语义保留。
- I4/G6 测试验证编辑只新增节点、原文不变且 SQL 更新被触发器拒绝；玩家锁、修订号、CAS、楼层关联与助手会话关联均有行为覆盖。
- 验证：core unit 218 文件通过、6 文件跳过，1678 测试通过、13 跳过；`biome check` 12 文件通过；`pnpm run invariants` 通过；`pnpm run typecheck` 通过。

## 下一步
- 执行 K1-A：切换调用方到 `CoreDb.repos` 与领域窄端口，清理旧 `store/` 代理并同步表分类与门禁。
- K1-B 实现 `scripts/migrate-legacy-v109.ts` 与 `terminal-migration.test.ts`，冻结 v1/v60/v109 合成旧库和规范化导出哈希。
- K1-A 继续实现按仓储显式的读取缓存与写后失效；本步只完成存储加法。

## 眼下要注意
- 新库有 24 张核心表；v109 内核派生表保留用于结构兼容，旧库迁移时须按 ADR 映射故事级事实。
- 跑门禁记录真实退出码；本地 lint 使用 `pnpm exec biome check packages/ .agents/ apps/`。
- 全量测试并行时有偶发失败，隔离复跑后再记录；提交披露必须先看结果。
- Live Gate A 仍缺源数据库、30 条消息、F0 配对与标注；真实跑前先修 `turn-mode-compare.ts:424-447` 的种子传递。
