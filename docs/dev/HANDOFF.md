# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13：WS-K1 第三步 A 完成 `StoryStore` 门面化；公开 API、旧槽位视图、迁移、玩家锁、修订号、CAS、楼层关联与后台任务语义保持不变。
- `StoryStore` 的 350 个委托方法经 `CoreDb.repos` 七个域仓储转发；`STORY_STORE_DELEGATES` 与读缓存/写失效表继续作为单一权威源。
- 差分测试 `packages/core/test/story-store-facade-diff.test.ts` 对比旧槽位路径与新门面：建故事、追加、编辑、滑动、重掷、玩家锁拒绝、CAS 409、事务回滚、跨域写入、后台任务、缓存命中与失效；结果及全表副作用差异为 0。
- 安全点与轻量备份提取到 `storage/story-store-safety.ts`、`storage/story-store-export.ts`；`StoryStore` 主文件 595 行，稳定 `ports`/`extensionDb` 句柄跨数据库替换继续有效。
- ADR-0191 将 `store/storage` 设为 K1-A 同秩合并组；文件级环、原始层序边与 Store 对 L2/L3 反引仍独立检查。
- 验证：core unit 219 文件通过、6 文件跳过，1680 测试通过、13 跳过；server/st-compat unit 172 文件通过、2 文件跳过，1025 测试通过、2 跳过；`biome check` 8 文件通过；`pnpm run invariants` 通过；`pnpm run typecheck` 通过。
- 2026-12-14：完成三个限定模块的代码级变异测试；运行器、定义、自测与报告分别在 `scripts/mutation-run.mjs`、`scripts/mutation-suites.json`、`scripts/mutation-run.test.mjs`、`docs/dev/MUTATION.md`（零依赖；精确唯一文本替换；`finally` 还原并校验 HEAD 字节哈希）。
- 变异得分：备份恢复 7/8（87.5%）、EJS 6/8（75%）、存储 6/8（75%），合计 19/24（79.17%）；5 个存活体均为等价变异，理由逐条记录在报告。

## 下一步
- 执行后续 K1 步骤：迁移调用方到 `CoreDb.repos` 与领域窄端口，删除 `StoryStore` 和旧 `store/` 代理，并移除 ADR-0191 的过渡合并组规则。
- K1-B 实现 `scripts/migrate-legacy-v109.ts` 与 `terminal-migration.test.ts`，冻结 v1/v60/v109 合成旧库和规范化导出哈希。
- 新库有 24 张核心表；v109 内核派生表保留用于结构兼容，旧库迁移时须按 ADR 映射故事级事实。

## 眼下要注意
- `StoryStore` 仍保留组合根职责：数据库打开/迁移、安全点、备份恢复、故事包导入与分块回填；这些位置不属于 350 个仓储委托方法。
- 跑门禁记录真实退出码；本地 lint 使用 `pnpm exec biome check packages/ .agents/ apps/`。
- 全量测试并行时 `sync-engine.test.ts` 曾出现计时相关失败，单独复跑及最终串行跨包回归均通过。
- Live Gate A 仍缺源数据库、30 条消息、F0 配对与标注；真实跑前先修 `turn-mode-compare.ts:424-447` 的种子传递。
