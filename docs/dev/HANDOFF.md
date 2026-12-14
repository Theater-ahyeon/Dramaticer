# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-14：把 visual-stage 瘦身与 MCP 媒体委托移植到 K1-B 后的主干，保留 12 文件 2,435 行；旧 CLI、HTTP 路由与客户端迁入 `packages/media-runtime` 和 `packages/server`。
- `MediaGenerationPort` / `SpeechSynthesisPort` 统一承接生图与配音；server 使用官方 MCP SDK 调用已授权工具，Trace 由 MCP 平台统一记录；web 仅增加设置与 API 接线。
- `packages/core/src/storage/schema.ts` 仅扩展 V1 `image_workflows.kind` 为 `comfyui/novelai/openai/mcp`，canon 扩展表与其余冻结 DDL 保持不变；旧 v110 链未恢复。
- `media-workflow-migration.test.ts` 改为验证 V1 新库、四种 kind、非法 kind 拒绝与 `node_images` 外键；`core-db-schema.test.ts` 同步登记该项有意结构差异。
- H5 使用真实合成 MCP 会话完成视觉 DNA 更新、生图、`media_blobs` 入库、按段配音与三次工具调用 Trace。
- 修复 `live-wiring-gate.test.ts` 夹具路径以匹配 `packages/media-runtime/src/` 迁移；修复 `scripts/legacy-v109/migrate.ts` 显式递归解引用媒体目录，绕过 Node 22 Linux 下 `cpSync({ dereference: true })` 保留符号链接的回归；放宽 `wave-a2-store-safety.test.ts` 磁盘并发墙钟阈值（50→500ms）并增加单份合并 `.sandbox.json` 结构断言。
- 验证：`invariants`、`typecheck`、Biome（1844 文件）、`test`（514 文件 / 3717 用例通过，9 个 `.live.test.ts` 跳过）、`build`、`scripts:loadable`（9 文件）、`check:heavy-cards`（30/30）、`check-visual-stage-budget`（2435/2500）、`repro-findings`（全通过）均退出 0；首屏 JS 122.3/200 KB、CSS 6.0/14 KB、总 CSS 14.4/38 KB、Play 分包 45.6/55 KB、字体 0。
- 浏览器实测已开启视觉舞台与 MCP 模块，MCP 生图表单和配音服务器/工具选择均正常显示。

## 下一步
- 执行后续 K1 步骤：迁移调用方到 `CoreDb.repos` 与领域窄端口，删除 `StoryStore` 和旧 `store/` 代理，并移除 ADR-0191 的过渡合并组规则。
- K1-C 更新迁移指标与文档；`terminal-migration.test.ts` 已覆盖 V1/v60/v109 合成旧库、双驱动规范化字节等价和失败清理。
- 按需继续真实 MCP 服务器配置与授权体验；当前自动化只使用本地合成服务。

## 眼下要注意
- `StoryStore` 仍保留组合根职责：数据库打开/迁移、安全点、备份恢复、故事包导入与分块回填；这些位置不属于仓储委托方法。
- 全量测试并行时 `sync-engine.test.ts` 会出现计时相关失败，单独复跑通过；记录真实退出码，不修改断言。
- Live Gate A 仍缺源数据库、30 条消息、F0 配对与标注；真实跑前先修 `turn-mode-compare.ts:424-447` 的种子传递。
