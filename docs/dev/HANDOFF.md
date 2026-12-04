# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p0b-loops/06`，收官 `M2: P0-b`）：`p0b-loops` 01–06 已全部完成并闭环验收：
  - **06（G7 零命令行 E2E 与全量门禁）**：新增 `packages/web/e2e/p0b-loop.spec.ts`（桌面 `1440×900` 与手机 `390×844` 零 CLI 走通 ST 卡/聊天导入 → 重写 & swipe 冷候选 & 分支树中段恢复 → 全上下文 + `dropped` + 一次性再注入 → JSONL 导出 + 书架软归档恢复 → P0-1 写法可达/P0-2 走向两步删除确认，断言一级界面 `"token"`=0/无英文内部键/无水平溢出）；对齐 `e2e/v4-story.spec.ts`（CAS 字段与 `ContextFullModal`）。
  - **全量 E2E 暴露阻塞修复**：`core/background/budget.ts` 将 `image_organize` 纳入 `EXEMPT_ILLUSTRATION_JOB_KINDS`（I11 插图配额豁免，保持 344 行零增）；`core/ledger/settle.ts` 改用 `store.uow.run`（保持 1107 行）；`server/story-media.ts`、`routes-stories.ts`、`routes-canon.ts` 将卡图落盘移至异步写锁事务外并用 `{ flag: "wx" }` 原子防重及失败清理，消除 PNG 卡导入异步事务崩溃；补齐对应单元测试。
  - **P0-b 全里程碑成果（01–06）**：`swipeNode` 冷候选懒加载与分支树中段导航 + 路由拆包；`/trace` + `dropped` 统一全上下文与 G4 安全一次性 `hotSuffix` 再注入；Web ST 聊天双向导入导出与书架软归档恢复；启动前 `VACUUM INTO` `.sqlite.bak` 快照与旧库前向迁移 G6/G7 门禁；`UI_UX_AUDIT` P0-1/P0-2 修复；全量 `invariants`、`typecheck`、`lint`、unit（321 文件 / 2733 用例，7 live 跳过）、`budget.mjs`（JS 130.6 / 200 KB，CSS 17.5 / 40 KB，0 字体）与 `pnpm e2e`（143 passed, 3 skipped）全绿。

## 下一步
1. 进入下一里程碑 `P1-a`：按 `docs/synthesis/02_architecture_v2_spec.md` §4 `P1-a` 规划并创建 `.scratch/p1a-decouple/` 规格与粗粒度工单（L0 下沉与 `UnitOfWork`、`G1=0` 与 `G2=0`、拆分超大文件、`web/src/chat/` 迁至 `sandbox/` 与 `v4/`、核心 5 点扩展总线解耦 `server` 对 `st-compat` 直引、Dock 后台健康与安全 `Replay from Node`）。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
