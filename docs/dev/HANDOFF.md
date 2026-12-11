# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**重前端酒馆卡 Phase 2，独立 worktree `feat/st-heavy-card-phase2`**）：
  - **离线前端运行时与 CDN 零报错改写（ADR-0175 / I3）**：在 `packages/st-compat` 新增并登记 MIT 运行时 `pinia`、`vue-router`、`showdown`、`marked`、`@tailwindcss/browser` 与零依赖 `vendor/fa-shim.css`，全部经 `/sandbox-assets/<bootNonce>/` 按需注入沙箱 iframe（主应用首屏 0 字节增量）；新增 `packages/web/src/sandbox/offline-vendor-rewrite.ts` 自动将已知 CDN `<script src>` 与未放行 FontAwesome `<link>` 重写为离线预装，且 `marked` 兼容直接函数调用与 `.parse()`。
  - **受控楼层内嵌挂点（`inline-slot`）与边缘浮件入口**：`shim-chat.ts` 检测 `#chat .mes[mesid="N"] .mes_text` 挂载后经 `floor:chat-slot` 上报实时高度（含后代测量与隐藏态 `vh` 锁死防护）；`sandbox-floor-slot.ts` 以 rAF 60fps 几何停靠与 `clip-path` 裁剪将常驻 `StorySandboxHost` iframe 无重载嵌入对应楼层；`floor-sandbox-runtime-shim.ts` + `StorySandboxLaunchers.tsx` 自动过滤隐形/SVG 滤镜容器，将真实悬浮件（`艾尔德兰面板`、`论坛`、`悬浮窗收纳` 等）以非阻塞边缘胶囊呈现并支持 `host:focus-widget`。
  - **自动化回归门禁**：新增 `packages/st-compat/test/heavy-card-compat.test.ts` 离线运行栈协同单测、`packages/server/test/sandbox-assets.test.ts` 资产端点单测、`packages/web/test/heavy-card-ui.test.ts` 改写与裁剪单测，以及 `packages/web/e2e/v5-heavy-card-compat.spec.ts` Playwright 桌面+移动全链路回归（4/4 全绿）。

## 下一步
- 待 `w0-1`～`w0-4` 合回 `main` 后，将 `feat/st-heavy-card-phase2` 合入 `main`（本分支未触碰 `v4.css` 与 `packages/core`，冲突面极小）。

## 眼下要注意
- 本分支位于隔离 worktree `.worktrees/st-phase2`（`feat/st-heavy-card-phase2`），主工作区 `main` 保持 `45c12b79` 干净状态。
- 新增 5 个运行时依赖均已在 `docs/dev/DEPENDENCIES.md` 与 `docs/dev/DECISIONS.md`（ADR-0175）登记，合并到其他环境后需执行一次 `pnpm install`。
