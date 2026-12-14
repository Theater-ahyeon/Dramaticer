# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13：WS-K1 计划第 7 节的 11 项设计决策已写成 ADR-0180–ADR-0190；只修改文档，未实施存储代码。
- 决定包含 24 张 V1 核心表及排除规则、七个域仓储与 32 槽位映射、`CoreDb.open()`、单文件单版本 V1 迁移、v1/v60/v109 合成旧库、规范化 JSONL 字节等价、三个 protocol 文件重命名、core 新文件 600 行门禁、`chat/` 终态归属、离线迁移只写新文件、DoD#1 分阶段验收。
- `story_payloads` 承接未单列的故事级事实；`ledger_change_cards.assistant_conversation_id` 移除外键并由仓储校验关联；`story_purge_guard` 留在 24 表内以保留 I4 删除边界。
- 同步文档：`docs/dev/DECISIONS.md`、`docs/dev/reports/core-terminal-k1-plan.md`、`docs/synthesis/02_architecture_v2_spec.md`。

## 下一步
- WS-0：按 ADR 冻结完整 DDL、逐表旧库映射、七仓储方法签名、CoreDb 公共出口与 600 行门禁；24 表名单属于新设计，现有代码没有可直接复用的定义。
- K1-A：存储实现、旧目录删除、调用方、根出口与门禁必须一次原子切换；涉及 542 个文件。
- K1-B：实现 `scripts/migrate-legacy-v109.ts` 与 `terminal-migration.test.ts`，先冻结参考导出 SHA-256。
- 卡正则进提示词仍未修复；继续在真实实例抓取泄漏请求，不再只改单测。

## 眼下要注意
- ADR 是设计草案，尚未实现；不得把文档决定报告成存储迁移完成。
- 跑门禁记录真实退出码；本地 lint 使用 `pnpm exec biome check packages/ .agents/ apps/`。
- 全量测试并行时有偶发失败，隔离复跑后再记录；提交披露必须先看结果。
- Live Gate A 仍缺源数据库、30 条消息、F0 配对与标注；真实跑前先修 `turn-mode-compare.ts:424-447` 的种子传递。
