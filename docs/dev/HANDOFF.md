# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p1a-decouple/06`，已完成并提交）：
  - **Store ADD-only 重放代次隔离（`v89`）**：新增 `replay_runs`、`replay_stale_branches` 及 `memory_events`/`state_diffs` 的 ADD-only `replay_generation` 列（`legacy-migration-g7.test.ts` 验证四道不可变 Trigger 全存续），`SqliteLedgerDiffsPort` 与 `MemoryRepo` 仅读 `generation = 0` 或最新已提交代次。
  - **Core 重放引擎与健康聚合**：落地 `0-LLM` 确定性重算与 `exempt_replay` N-LLM `Replay from Node`（单 `uow.run` 原子转正、中途失败标 `'failed'` 不混读、共享祖先兄弟分支标 `stale`、严格尊重 `player_edits` 祖先路径锁），扩展 `readBackgroundHealth` 返回 `light`/`failedNodeId`/`failedFloorNo`/`staleBranches`/`activeReplay`。
  - **Protocol / Server / Web 闭环**：`@dramaticer/protocol` 导出 `BackgroundHealthView` 等 G9 契约；上线 `POST /api/stories/:id/background/replay`（含 CAS `409`）与 `GET /replay-runs`；`DockHealthBar.tsx` / `Dock.tsx` 落地常驻红/黄/绿健康灯（直达失败楼层防乒乓与重算/重放入口）及 `BackgroundNotice.tsx` 非阻塞连续失败降级横幅。
  - **验证通过**：Iteration 3 并行验证波一致通过（`reviewer APPROVE` / `challenger CONFIRM` / `auditor CLEAN`），`pnpm check`、相关单测与 E2E 全绿。

## 下一步
1. `p1a-decouple/07`（`.scratch/p1a-decouple/issues/07-p1a-e2e-and-100floor-baseline.md`）：完成 `P1-a` 端到端闭环、100 楼长程基线与门禁收官。
2. 完成 `p1a-decouple/07` 提交后、创建 `.scratch/p1b-converge/` 前，按用户指令先合并 v4.0 Cordis 架构修订至 `docs/synthesis/02_architecture_v2_spec.md` 与 `docs/dev/DECISIONS.md` 并独立提交文档变更。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
