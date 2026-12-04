# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p1a-decouple/05`，已完成并提交）：
  - **迁出并清理 `packages/web/src/chat/`**：删除零生产调用方的 `helper-sandbox.ts` 与其孤立单测/E2E，将 `floor-sandbox.ts`/`sandbox.ts` 迁至 `packages/web/src/sandbox/`，其余 12 个活跃模块迁至 `packages/web/src/v4/` 并同步全部引用，删除空 `chat/` 目录。
  - **Web 巨型文件内聚拆分**：将 `Play.tsx`、`Memory.tsx`、`AssistantDrawer.tsx`、`api/client.ts`、`AdvancedSettings.tsx`、`VisualProfileEditor.tsx`、`CanonBook.tsx` 等全部 8 个 `>800` 行 Web TS/TSX 文件拆分为内聚子模块（单文件 `<= 762` 行，无 `FRAGMENT_RE`）。
  - **顺带落地 `P0-b` 4 项小修**：补齐 `v4.css` `.metahint` 样式、`usePlaySession.ts` `confirmedModeRef` 双连失败回退追踪、`routes-setup.ts` `rememberWritingMode` 后置校验与 `ui.tsx` `ToastProvider` 同文案保留态。
  - **验证与体积预算**：首屏 JS 128.9 KB / CSS 17.5 KB gzip（预算内，字体 0 个），`pnpm check`、Web 单测与 36 个相关 Playwright E2E 全绿，并行验证波一致通过（`reviewer APPROVE` / `challenger CONFIRM` / `auditor CLEAN`）。

## 下一步
1. `p1a-decouple/06`（`.scratch/p1a-decouple/issues/06-background-health-replay-from-node.md`）：Dock 后台健康状态灯、范围提交与共享祖先安全的 `Replay from Node` 与连续失败横幅。
2. `p1a-decouple/07`（`.scratch/p1a-decouple/issues/07-p1a-e2e-and-gates-closeout.md`）：完成 `P1-a` 端到端闭环与门禁收官（随后按用户指令先更新 v4.0 架构文档与 ADR 再创建 `P1-b` 工单）。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
