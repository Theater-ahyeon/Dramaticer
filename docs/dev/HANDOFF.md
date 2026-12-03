# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-03（p0a-kernel/06）：完成 I11 后台硬预算（含重试上限与三类显式豁免）、I6 手动切换守卫与 G8 门禁（含 Iteration 1/2 审查与对抗修复）：
  - 新增 L0 `domain/background.ts` 与 `background/budget.ts`、`drain.ts` 准入控制：常规间隙任务计入 `2N`（`2 * budgetFloors`，含 `regularLimit === 0` 拦截）配额；`BackgroundJobType.client` 统一经 `countingClient` 计量 `plannerClient`；`LlmRouter.execute`、`LlmAllChannelsFailedError.totalAttempts` 与 `createFallbackClient` 跨续写轮次/保底累计实际调用数并严格受 `maxAttempts` 约束，避免多轮全失败击穿 `2N`。
  - 解耦 `floorAutoRetries`（`story_kv` 键 `background.auto_retries` 按真实执行记账，故事级任务按 `anchorNodeId` 分楼、重开仅重置 `attempts = 0` 而保留 `llm_calls`、`deferBackgroundJob` 零调用回滚与 `fromPending` 拦截不虚增 `attempts`）；`insertStoryJob` 仅在 `anchor_node_id` 变更时重开 `failed` 任务以防同楼 `setHead` 来回切换绕过上限，并为未执行过的 `pending (attempts = 0)` 任务刷新 `anchor_node_id` / `story_revision`。
  - 统一 `image_organize` 为 `regular`；`budget_exhausted` 同状态去重；`explainNode`（第 11 节）与 `GET /api/stories/:id/jobs`（复用活动注册表）对齐展示；G8 门禁接入 `scripts/check-invariants.mjs` 与 `background-budget-g8.test.ts`；同步 `scripts/gate-baseline.json`。
  - 验证：`pnpm check`（312 文件，2,664 unit passed，7 live skipped）、`server`/`web` 构建与 `budget.mjs`（JS 175.2/200 KB，CSS 16.6/40 KB）全绿。

## 下一步
1. 待 Wave 3 验证通过并提交 `p0a-kernel/06` 后，实现 `p0a-kernel/07`（P0-a2：`ancestor_path_hash` 70%–75% 预热 / 85%–90% 原子切换 / 95% 硬顶兜底、Anthropic/Gemini BP1/BP2/BP3 缓存断点与双口径缓存指标），收官 P0-a。
2. 在 `p0a-kernel/07` 中顺带将 `blocks/prompt-view-cache.ts` 的 SHA-256 改为纯 JS 确定性哈希，消除 `vite build` 的 `node:crypto` 外置告警。
3. P0-a 收官后进入 `p0b-loops`（按 `02_architecture_v2_spec.md` §4 建 spec 与粗粒度工单）。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 不可提交，每次 `git add` 显式列出文件路径，不用 `git add -A`。
- `store/repos/stories.ts` 与 `store/story-store.ts` 贴近 G3 巨型文件基线，修改后须先跑 `biome check --write` 再验 `check-invariants`。
