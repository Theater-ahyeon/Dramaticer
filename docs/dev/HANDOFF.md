# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p0b-loops/05`）：解决 `UI_UX_AUDIT` P0-1 与 P0-2 并完成 Gate 05 验收：
  - **P0-1 故事页写法可达与作用域明示**：`packages/protocol/src/{settings,turn}.ts` 放宽 `WritingMode = TurnMode | "plan"`，移除 `Play.tsx` 与 `chat/settings-form.ts` 中的 `as "fast"`/`as TurnMode` 强转；新建 `packages/web/src/v4/turn-mode.ts`，在 `Play.tsx`（保持 `2151 <= 2156` 行）始终渲染「快速 / 规划（实验）/ 深度（实验）」三选项与 `"本故事固定写法，仅手动切换"` 提示，并将切换改造成带过期守卫（`modeReqRef`）与错误回滚/弹窗提示的异步流程（严守 I6/G8 零自动写入），同步对齐 `Prefs.tsx` 与 `AdvancedSettings.tsx` 文案及 `e2e/v5-direction.spec.ts`。
  - **P0-2 剧情走向删除确认与 6s 悬停撤销**：`Direction.tsx` 与 `v4.css` 区分可逆「完成」（`ghost`）与不可逆「删除」（`danger`），点击删除展开内联两步确认（`.dirconfirm` 确认删除/取消，支持 `Escape` 与失焦自动取消）；`ui.tsx` 引入 `ToastCountdown` 将带撤销轻提示延至 `6000` ms 并支持鼠标悬停/键盘聚焦暂停倒计时。
  - **验证**：`invariants`、`typecheck`、`lint`、全量 unit（321 文件 / 2731 用例）、Web 体积预算（130.6 / 200 KB JS，17.5 / 40 KB CSS）与 `v5-direction` + `v4-dock` E2E（12/12）全绿。

## 下一步
1. 执行 `.scratch/p0b-loops/issues/06-g7-playwright-e2e.md`（`p0b-loops/06`：全量 G7 Playwright E2E 闭环与收官 `P0-b`）。

## 眼下要注意
- `e2e/v4-story.spec.ts` 第 255 行（Ticket 01 409 CAS 字段）与第 363 行（Ticket 02 `ContextFullModal`）的旧断言对齐将在 `p0b-loops/06` 统一处理。
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
