# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-14：WS-C3 补齐 MCP 平台本地合成服务与真实官方 SDK 会话集成测试。
- `packages/server/test/fixtures/synthetic-mcp-server.ts` 提供离线 Tools、Resources、Prompts、Sampling；每个客户端连接拥有独立服务实例。
- `packages/server/test/mcp-platform-primitives.test.ts` 覆盖四原语成功路径，以及回环 SSRF、内网 SSRF、非回环 stdio、未声明工具权限、Sampling 超配额拒绝路径。
- 平台新增统一调用 Trace，持久化至 app_kv `mcp_invocation_traces`；Tools 调用、资源与提示模板调用、Sampling 及注册拒绝均记账。
- 自定义 `transportFactory` 与内置传输统一先经过部署策略校验，非回环 stdio 无法通过测试入口绕过。
- SDK 与唯一 `zod@^4.6.7` 已在 `packages/server/package.json`、`docs/dev/DEPENDENCIES.md` 登记，本次没有新增依赖。
- 验证：MCP 专项 4 测试与既有 W4 MCP 2 测试通过；`biome check` 10 文件通过；`pnpm run invariants` 通过。
- server 全量在并行负载下曾出现 `sync-engine.test.ts:622` 与 `:743` 两条计时断言失败，隔离复跑 2/2 通过（负载偶发，非本次改动引入）。
- `pnpm run typecheck` 已通过（含 Web 与测试 TypeScript 检查）。
- 2026-12-14：WS-QA 新增六类离线合成重卡夹具（长世界书、多角色群像、正则、EJS、MVU、Card-UI），位于 `packages/web/e2e/fixtures/heavy-cards/`。
- `heavy-cards-matrix.spec.ts` 在桌面与移动视口验证导入、显示与提示词正则、世界书/EJS/MVU 证据、Card-UI 交互、零控制台错误与 `overflowPx: 0`；实测 12 通过、0 失败。
- `scripts/check-heavy-cards.mjs` 生成 30 张合成重卡并跑导入与首轮，失败非零退出；实测 30 张失败 0，无效夹具验证退出码 1；门禁已接入 `pnpm check` 的 `check:heavy-cards`。
- 2026-12-14：K1-B 内核迁移收敛为 1 个注册版本（新库 `user_version=1`），历史 v1–v109 链移到 `scripts/legacy-v109/`；canon 的 13 张表 / 8 个索引 / 1 个触发器保留在 `store/migrations-canon.ts`（保持核心建表、语义归 canon 包）。
- 离线迁移器 `scripts/migrate-legacy-v109.ts`（`pnpm run migrate:legacy`）只写新文件、源库只读；全库等价比对含扩展表，双驱动三库差异 0，破坏反例均判红；跨包全量 413 文件 / 2806 用例 0 失败。

## 下一步
- WS-C3 后续将 visual-stage 生图与配音委托接入该 MCP 平台，并复用合成服务器验证委托链路。
- 执行后续 K1 步骤：迁移调用方到 `CoreDb.repos` 与领域窄端口，删除 `StoryStore` 和旧 `store/` 代理，并移除 ADR-0191 的过渡合并组规则。
- K1-B 实现 `scripts/migrate-legacy-v109.ts` 与 `terminal-migration.test.ts`，冻结 v1/v60/v109 合成旧库和规范化导出哈希。

## 眼下要注意
- `StoryStore` 仍保留组合根职责：数据库打开/迁移、安全点、备份恢复、故事包导入与分块回填；这些位置不属于 350 个仓储委托方法。
- 跑门禁记录真实退出码；本地 lint 使用 `pnpm exec biome check packages/ .agents/ apps/`。
- 全量测试并行时 `sync-engine.test.ts` 曾出现计时相关失败，单独复跑及最终串行跨包回归均通过。
- Live Gate A 仍缺源数据库、30 条消息、F0 配对与标注；真实跑前先修 `turn-mode-compare.ts:424-447` 的种子传递。
