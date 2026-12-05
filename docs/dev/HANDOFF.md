# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p1b-converge/06` 完成，`feat(p1b-converge/06)`）：
  - **4 个正交 ST 子插件**：将 `st-compat` 拆分为注册在 Cordis 运行时的 `compat.st-importer`（全局默认开，原生拆包升级 + 无损保留原卡前端/正则 + `xiaobaix-tasks` 导入提示）、`compat.st-worldbook`（故事级默认关，仅与 `native.world-codex` 互斥，次关键词/概率/`sticky`/`cooldown`/`delay`/EJS/深度中插 + `TransportRewriter` `cache-degraded` 精准击穿报告 + 双燃料/I17 超时熔断）、`compat.st-preset`（故事级默认关，`additive`，宏/`SPreset` + 结构化降级报告）与 `compat.st-mvu`（故事级默认关，`additive`，`mvu.*` 写域硬隔离过受守网关与玩家锁 + 原生状态只读投影）。
  - **`A2` 修复与边界**：`worldbook-classify.ts` 将 `[initvar]` 归类为 `primaryKind: "state"`，防止漏入 `world_axioms`/`entities`/`renderCodexConstantL0`；`core` 仍零 ST 概念，`server` 仅 `server.ts:26` 单处导入 `st-compat`。
  - **验证通过**：Wave 3 审查 `APPROVE`，`pnpm check`（343/343、2848 passed | 7 skipped）、`G9` 零 `@dramaticer/core` 泄漏、`budget.mjs`（144.5/200 KB JS，18.2/40 KB CSS）全绿。

## 下一步
1. **推进 `p1b-converge/07`（`07-compat-st-card-sandbox`）**：实现 Card-UI v2 一期（`compat.st-card-sandbox`，Portal 宿主、`/sandbox-assets/`、防 SSRF、`sandbox_storage` + `Proxy`、13 能力与三分组 CSP）。
2. 随后推进 `p1b-converge/08` 收官 `P1-b`。

## 眼下要注意
- **既留 E2E 漂移待 `08` 修复**：`reviewer_t06_r3` 实跑全量 `pnpm e2e`（143/152 通过）发现 3 处源于 `p1b-converge/01–03` 的既有用例漂移（`packages/web/e2e/v4-polish.spec.ts:138` 台账中文键、`packages/web/e2e/v5-canon-start.spec.ts:155` `CodexConsole` 文本框、`packages/web/e2e/v5-image-inline.spec.ts:155` 可选 `native.image-stage` 默认关闭），非 `06` 引入，须在 `p1b-converge/08` 一并修复。
- **新契约与门禁**：数据库当前 `v94`；`G9` 静态 DTO 扫描棘轮已激活，`server` HTTP JSON 响应与 `web/src/api/` DTO 须源自 `@dramaticer/protocol`；严格复用既有依赖（I3）。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（`nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- **前端包体预算**：前端不得 value-import `@dramaticer/core` 根桶，守住首屏 200 KB gzip 预算。
