# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13：WS-K1 第一步新增 `packages/core/src/storage/`，未切换调用方、未改根出口、未删除旧存储。
- `schema.ts` 冻结 v109 内核表、索引与触发器，支持 Float32/vec0 两种向量结构及动态维度；新增 `story_payloads`，按 ADR-0180 移除 `ledger_change_cards.assistant_conversation_id` 外键。
- `core-db.ts` 新增 `CoreDb.open(path, options?)`：只建 V1 空库或打开 `user_version=1` 的库，拒绝 v2–v109 旧库与更高版本；本步 `repos` 为空，七个域仓储尚未实现。
- `uow.ts` 新增同步 `SqliteUnitOfWork`：`BEGIN IMMEDIATE`、嵌套 SAVEPOINT、异常回滚、Promise/Thenable 同步拒绝。
- 结构验收覆盖 23 张既有核心表与全部内核派生对象；差异固定为 ADR 要求的 `story_payloads` 新增与台账外键移除。canon 扩展表按 I15 与 ADR-0180 排除，由独立包拥有。
- G1 已在 `scripts/check-invariants.mjs` 登记 `storage`（L1，rank 2.5），并同步架构总案 §1.1。

## 下一步
- 实现七个域仓储，补齐 `CoreDb.repos`、`ports` 与 `UnitOfWork` 的领域槽位；随后执行 K1-A 调用方切换与旧目录删除。
- K1-B 实现 `scripts/migrate-legacy-v109.ts` 与 `terminal-migration.test.ts`，冻结 v1/v60/v109 合成旧库和规范化导出哈希。
- 当前 `CoreDb` 复用旧驱动、连接配置与保洁实现；缺块回填依赖尚未实现的 `NarrativeRepository`。
- 卡正则进提示词仍未修复；继续在真实实例抓取泄漏请求，不再只改单测。

## 眼下要注意
- 本步只完成存储加法，不得报告成 K1-A 或存储终态完成。
- 新库有 24 张核心表；v109 内核派生表保留用于结构兼容，旧库迁移时须按 ADR 映射故事级事实。
- 跑门禁记录真实退出码；本地 lint 使用 `pnpm exec biome check packages/ .agents/ apps/`。
- 全量测试并行时有偶发失败，隔离复跑后再记录；提交披露必须先看结果。
- Live Gate A 仍缺源数据库、30 条消息、F0 配对与标注；真实跑前先修 `turn-mode-compare.ts:424-447` 的种子传递。
