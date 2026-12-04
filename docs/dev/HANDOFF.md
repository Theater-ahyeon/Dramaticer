# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p1a-decouple/04`，已完成并提交）：
  - **5 点核心扩展总线收口（`G10 = 0`）**：`KernelSurface`、`LiteKernel`、`EventBus` 与 `PluginContext` 全面强类型绑定 `CORE_BUS_EVENTS` / `CORE_BUS_SERVICES`，运行时拒绝未注册事件/服务名；`scripts/check-invariants.mjs` 与 `scripts/gate-baseline.json` 同步将 `bus` 降至 `0`。
  - **三档安全模型与 I18 门控**：补齐 `packages/core/test/security-tiers-i18.test.ts` 契约测试，验证 Tier 1 声明式零执行、Tier 2 沙箱 `allow-scripts` 禁 `allow-same-origin` 及高权限默认关闭、Tier 3 Worker I18 未授权拒绝与审计日志。
  - **`server` 全面解耦 `@dramaticer/st-compat`**：L0 `domain/host-extensions.ts` 落地 `ContentCodecRegistry` 与 `FloorRendererProviderRegistry`，`st-compat` 导出 `createStCompatHostExtensions()`；`packages/server/src/` 全部 7 个路由/渲染文件移除直接导入，仅 `server.ts` 组合根注入并由 `check-invariants.mjs` 锁死边界，补齐 `extensions-decouple.test.ts` 验证空扩展与 ST 兼容扩展。
  - **门禁与验证**：`G1 = 0`、`G2 = 0`、`G10 bus = 0` 全部达成；并行验证波一致通过（`reviewer APPROVE` / `challenger CONFIRM` / `auditor CLEAN`）。

## 下一步
1. `p1a-decouple/05`（`.scratch/p1a-decouple/issues/05-web-chat-migration-giant-splits.md`）：将 `web/src/chat/` 活跃模块迁移至 `web/src/sandbox/` 与 `web/src/v4/`、删除平行 `helper-sandbox.ts` 与空 `chat/` 目录，并拆分 Web 巨型文件。
2. `p1a-decouple/06`（`.scratch/p1a-decouple/issues/06-background-health-replay-from-node.md`）：Dock 后台健康指示灯、带范围提交与共享祖先安全的 `Replay from Node` 及连续失败横幅。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
