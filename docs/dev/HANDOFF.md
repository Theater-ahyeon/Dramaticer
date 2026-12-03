# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-03（p0a-kernel/07，收官 P0-a）：落地双水位块状滚动预热（含 `ancestor_path_hash` 校验）、Anthropic/Gemini 三级缓存断点（BP1/BP2/BP3）、双口径缓存指标与纯 JS 哈希：
  - 新增 `hashDeterministicHex`、`computeAncestorPathHash`、`computePrefixZones`、`comparePrefixStability` 与 `resolveCacheBreakpoints`（`domain/compiled-turn.ts`、`domain/llm.ts`、`domain/trace.ts`），移除 `blocks/prompt-view-cache.ts` 的 `node:crypto` 导入，彻底消除 Vite 浏览器外部化告警。
  - 新增 `memory/rolling-archive.ts` 与 `rolling-archive-state.ts`（窄接口 `RollingArchiveStore`、`story_kv` + `store.uow.run` + `store/revisions.ts` `context.rolling_revision` 原子失效）：70%–75% `H_max` 后台任务 `rolling_archive`（`tier: "gap"`, `regular`, 优先级 69）预热 `pending_chapter_archive` 且零冷前缀变动；85%–90% 在 `summary`/`history` 槽位与 `turn-cache.ts` 同步幂等对账，编辑/swipe/切分支 100% 拒绝脏转正；95% 硬顶仅写 `"truncated"` 截断不插摘要并丢弃过期在途摘要；重算旧档案按 `version + 1` / `supersedesId` 追加。同步抽离 `chat/summary-provider.ts` 与 `chat/turn-cache.ts`，所有 >1,000 行巨型文件均未增长。
  - 新增 `llm/breakpoints.ts` 与 `"anthropic-messages"` 支持（`channels.ts`、`pi-channel.ts`、`routes-channels.ts`、`channels-form.ts`、`ChannelWizard.tsx`）：隔离易变 `hotSuffix` 避免被 `pi-ai` `collapseSystemMessages` 提升进 `system` / `systemInstruction`，Anthropic 挂载 BP1/BP2/BP3（`<= 4` 断点）并清除尾部自动 `cache_control`，Gemini 保持冷前缀隔离并支持可选 `cachedContent`，OpenAI 兼容渠道保持零侵入；修复 `pi-channel.ts` `promptTokens = input + cacheRead + cacheWrite`。
  - 打通双口径缓存指标（`prefixStabilityRate` + `cachedTokensRate`）至 `TurnTraceCache`、`explainNode`、`protocol` (`FloorCost`)、`routes-next.ts`、`director-view.ts` 与 `Inspector.tsx`；同步 `scripts/gate-baseline.json`；`pnpm check`、`server`/`web` 构建、`budget.mjs`（JS 175.3/200 KB）与相关 E2E 全绿。

## 下一步
1. 待本批次审核（`ARCH_AUDIT` / `FEATURE_AUDIT` / `UI_UX_AUDIT`）并提交 `p0a-kernel/07` 后，按 `docs/synthesis/02_architecture_v2_spec.md` §4 进入 `P0-b`（`p0b-loops`：建立 `.scratch/p0b-loops/` 规格与 ≤6 张粗粒度工单）。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径，不用 `git add -A`。
- `packages/web/src/chat/channels-form.ts` 等前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），否则 Vite 会把 Node 端核心包打进首屏包并击穿 200 KB 预算。
