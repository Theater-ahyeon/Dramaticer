# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p1a-decouple/07` 已完成并提交，里程碑 `M3: P1-a (p1a-decouple)` `01`–`07` 全部收官）：
  - **离线 100 楼合成基线**：新增 `packages/core/test/benchmark-100-floors.test.ts` 与 `docs/dev/reports/p1a-100-floor-baseline.md`；`meanPrefixStabilityRate = 0.9563`（`>= 0.95`）、`5` 次滚动归档与 `5` 次重 roll、零降级与零越界截断，`BP1`/`BP2`/`BP3` 单调，3–8 分钟阅读间隔下 `1h` TTL 命中 `84.85%` vs `5m` TTL `51.12%`。
  - **后台韧性 E2E 与缺陷修复**：新增 `packages/web/e2e/p1a-resilience.spec.ts`（`4/4` 通过，覆盖 desktop/mobile 健康灯跳转、连续失败横幅、0-LLM 重算、N-LLM 共享祖先 `Replay from Node`、兄弟分支 `stale` 与中断隔离），并修复 `health.ts` 零调用无操作任务打断连续失败统计与 `AdvancedTemplateSection.tsx` 保存徽标误重置回归。
  - **全量门禁总验收全绿**：`G1 = 0`、`G2 = 0`、`G10 = 0`、`server/src/` 除组合根外零直引 `st-compat`、`pnpm check`（325/325 单元测试文件）、Web 体积预算（130.5 / 200 KB JS，17.7 / 40 KB CSS）与全量 `pnpm e2e`（141/141，3 skip）全部通过。

## 下一步
1. **必做前置文档与 ADR 同步提交**：在创建 `.scratch/p1b-converge/` 前，通读 v4.0 Cordis 架构修订文档并合并至 `docs/synthesis/02_architecture_v2_spec.md`，在 `docs/dev/DECISIONS.md` 追加一条（<= 10 行）ADR，运行 `pnpm run invariants` 与 `pnpm run lint` 后独立提交文档变更。
2. 文档提交完成后，按 v4.0 路线创建 `.scratch/p1b-converge/`（8 张粗粒度垂直切片工单）并推进 `M4: P1-b`。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
