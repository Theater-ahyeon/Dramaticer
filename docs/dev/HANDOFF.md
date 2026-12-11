# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**Dramaticer v5.0 W0-0 + Wave 0 全量落地 & 合入重前端酒馆卡 Phase 2**）：
  - **W0-0 基线收口**：提交存量 808 项已验证改动（`58bc42c4` + `90d8b4d1`），关闭 `HUMAN-17`/`HUMAN-18`，`verify-replay-protocol` 零漂移通过。
  - **Wave 0 四路并行落地与跨边界收口**：
    - `W0-1`：清理 `code-plugins`/`playpacks`、`tar`/`pi-agent-core`/`spikes/pi` 与 `gapPassEnabled` 死逻辑，保留声明式 `requires`/`recommends` 与 `plugin_installations`；落地 **ADR-0176** 分层 CSS 预算（首屏 `≤ 24 KB`、核心常驻 `≤ 40 KB`、全量 `≤ 58 KB`、单懒加载 chunk `≤ 12 KB`）。
    - `W0-2`：Android 独立随机端口 `LanProxyServer.java`（含 SSE 零缓冲透传与 Origin 隔离）、桌面 `portable.flag`、本地无 Key 模型拉取、解除 90s 流式空闲硬截断并打通 `idleTimeoutMs` YAML 透传、`background.ts` 按 `gapPlanSeconds` 真实延迟唤醒与重启恢复（TLC 零漂移）、深度中止保草稿、开场白默认人设名、复用 `app_kv` 退场 `.personas.json`。
    - `W0-3`：`st-compat` 显示正则 `minDepth`/`maxDepth`/`placement` 与故事宏、世界书单条 `caseSensitive`/`\/`/8 位置锚点/`globalScanData`/`outlets`、`preset.ts` 跨轮变量持久化、`OutputPreprocessing` 与独立 `promptOnly` 正则。
    - `W0-4 + 跨边界收口`：TTS 彻底解绑 `native.visual-stage`（后端路由与全局/故事设置打通）、`bge-reranker` 全链路协议/后端/前端配置与测通、`SKILL.md` 管理、角色卡推荐对照条、Obsidian ZIP 导出、模型 `<select>`、完整 Markdown、实时 Token 胶囊与楼层元信息、重放 409 横幅。
  - **合入 `feat/st-heavy-card-phase2`（ADR-0175）**：合入离线扩展运行时（`pinia`/`vue-router`/`showdown`/`marked`/`@tailwindcss/browser`/`fa-shim.css`）、受控楼层内嵌挂点（`inline-slot`）、边缘浮件胶囊与 `v5-heavy-card-compat.spec.ts` 全链路回归，清理 `.worktrees/st-phase2`。
  - **项目验证规则沉淀**：将验证分层体系（静态分析/死代码清理 → 高信噪比行为/快照/属性/差分测试与变异校验 → TLA+ 形式化校验 → 运行时断言与确定性回放/可观测性 → 封闭反馈循环 → 智能体判断兜底与下沉原则）写入 `AGENTS.md` 与 `docs/agents/governance.md`。

## 下一步
- 做一次真实试玩校准后，按修订版 v5.0 方案进入 **Wave 1**（先 Stage 1A 一次性合入一等资产表 Schema/基线迁移/`StoryPackDbSnapshot`/Protocol DTO，再同级 worktree 多路并行 `W1-1`–`W1-5`）。

## 眼下要注意
- 根目录未跟踪本地/审计文件（`.baibai_book.json`、`.yq/`、`cu-probe-screen.png`、`images/`、`*_AUDIT.md` 等）刻意保留未入库；仓库 lint 请用 `pnpm exec biome check packages/`。
- 后续 Swarm 多 worktree 并行请建在仓库**同级目录**（如 `../Dramaticer-wt-w1-1`）而非嵌套在 `.worktrees/` 内，避免 Vitest SSR 触发双份 `react` 解析。
