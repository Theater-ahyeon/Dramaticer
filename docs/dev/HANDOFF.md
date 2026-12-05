# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p1b-converge/07` 完成，`feat(p1b-converge/07)`）：
  - **Card-UI v2 一期（`compat.st-card-sandbox`）**：上线顶层稳定 Portal `StorySandboxHost`（零重挂切换、永久关闭逃生舱、原生 `overlay` 启动钮）、轻量 `FloorSandbox` 与故事级事件总线（`floor:added`/`floor:updated`/`branch:switched`/`state:changed` 深度上限与限流）；落地 `/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)` 外置端点（Cookie 旁路、无重定向、窄 CORS、`async=false`、`crossorigin="anonymous"`、延迟 `DOMContentLoaded`）。
  - **存储、垫片与安全边界**：`v95` 新增 `sandbox_storage`（M5 2 MiB 配额/`retain`/`purge`/`.dramaticer.zip` 全量备份），实现零 `allow-same-origin` 预水合 `Proxy localStorage/sessionStorage` 与本地 `$`/`_`/`toastr`/`window.Mvu`/只读 `SillyTavern.getContext()`（混搭含原生只读投影）；全量迁至 L0 13 能力 `I18`（5 项高权限默认关）、头楼 `setChatMessages` CAS 兄弟节点与非头 `is_hidden` 派生 `PluginDisplayState`；落地 512 KB 分块防 SSRF 扫描与三分组分指令 CSP。
  - **验证通过**：Wave 2 复核 `APPROVE`，`pnpm check`（346/346、2862 passed | 7 skipped）、`budget.mjs`（152.5/200 KB JS，18.4/40 KB CSS）与 8 项 E2E（36/36）全绿。

## 下一步
1. **推进 `p1b-converge/08`（`08-p1b-ui-and-acceptance`）**：收口 `UI_UX_AUDIT` `P1-1`…`P1-10`、修复下述 3 项既有 E2E 漂移、完成 500/1000 楼长程基准、三态热切换与 Card-UI 安全 E2E 及 v4.0 全量 `G1–G10` 验收，收官 `P1-b`。

## 眼下要注意
- **3 处既有 `p1b-converge/01–03` E2E 漂移须在 `08` 一并修复**：`packages/web/e2e/v4-polish.spec.ts:138`（台账中文键）、`packages/web/e2e/v5-canon-start.spec.ts:155`（`CodexConsole` 文本框）、`packages/web/e2e/v5-image-inline.spec.ts:155`（可选 `native.image-stage` 默认关闭）。
- **新契约与门禁**：数据库当前 `v95`；`G9` 静态 DTO 扫描棘轮激活，`server` HTTP JSON 响应与 `web/src/api/` DTO 须源自 `@dramaticer/protocol`（`protocol/dist` 零 `@dramaticer/core` 泄漏）；严格复用既有依赖（I3）。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（`nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或使用 `git add -u` 加显式新文件，切勿 `git add -A`；前端守住首屏 200 KB gzip 预算。
