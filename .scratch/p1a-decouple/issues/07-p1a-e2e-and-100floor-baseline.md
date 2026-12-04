# 07：离线 100 楼合成基线、`P1-a` 后台韧性 E2E 与全量门禁总验收

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §4 `P1-a` ⑤ 要求的离线确定性 100 楼合成基线测试与统计报告，补齐 `P1-a` 后台健康灯与 `Replay from Node` Playwright E2E，并完成 `P1-a` 全量门禁总验收：
1. **离线确定性 100 楼合成基准测试（`packages/core/test/benchmark-100-floors.test.ts`）**：
   - 严格遵循 I1/I2/I10/I14：零网络请求（无真实 HTTP URL）、零私有数据/真实角色卡名、仅使用纯合成多角色长程叙事 fixture；
   - 复用 `runChatTurn`、`compileChatTurn`、`reconcileRollingArchiveForNode` 与 `drainBackgroundJobs`（含 `rolling_archive` 双水位预热）连续运行 **100 楼**：
     - 注入确定性可推进时钟与带真实前缀匹配的模拟写作客户端，模拟人类 3–8 分钟阅读间隔下的 TTL 窗口（如 5m / 1h TTL）并产出真实 `usage.cachedTokens`；
     - 采集并校验双口径缓存指标：
       1. **框架可控冷前缀字节稳定率 `>= 95%`**（统计第 2..100 楼 `trace.cache.prefixStabilityRate` 均值、`prefixRebuildReason` 分布与可控滚动重建次数）；
       2. **BP1 / BP2 / BP3 缓存断点索引单调不退化**；
       3. **模拟人类 TTL 下的 `cached_tokens` 命中率**与模拟带原因重写率；
   - 将仅含脱敏统计数字的基线结果写入 `docs/dev/reports/p1a-100-floor-baseline.md`（严禁包含任何对话原文或私有名称）。
2. **新增 `P1-a` 后台韧性 Playwright E2E（`packages/web/e2e/p1a-resilience.spec.ts`）**：
   - 覆盖 `desktop`（`1440×900`）与 `mobile`（`390×844`），零 CLI 作弊：
     - **连续失败横幅与健康灯变红**：注入模拟后台渠道失败使后台连续失败，验证非阻塞降级横幅出现且 Dock 后台健康灯亮红（不阻塞前台继续阅读或发送）；
     - **点击健康灯跳转失败楼层**：点击 Dock 健康灯，验证页面滚动/聚焦到对应失败楼层并展示中文失败原因；
     - **0-LLM 确定性重算 & N-LLM `Replay from Node`（含共享祖先 `stale` 与中途失败隔离）**：从分叉树祖先楼层触发重放并恢复后，验证健康灯恢复绿/黄，且受影响兄弟分支在切过去时明确显示需要重放提示；中断/失败的重放不污染已提交记忆与状态视图；
     - 断言一级界面无英文内部 schema 键且关键交互无水平溢出。
3. **`P1-a` 全里程碑总门禁验收**：
   - 验证 `scripts/gate-baseline.json` 达成 **`G1 = 0`（`cyclicSubEdges = 0`、`cyclicFileEdges = 0`、`orderEdges = 0`）、`G2 = 0`（`storeReverse = 0`）、`G10 = 0`（`bus = 0`）**，全量 `G3`/`G5`/`G6`/`G7`/`G8`/`G9` 门禁通过；
   - 运行 `pnpm check`、`pnpm build` + `budget.mjs` 与全量 `pnpm e2e` 确认零回归；
   - 确保根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 未被提交。

**Blocked by:** 03, 04, 05, 06

**Status:** done

- [x] `packages/core/test/benchmark-100-floors.test.ts` 落地且在离线合成 100 楼上稳定通过（`meanPrefixStabilityRate >= 0.95`、无网络/无私有数据）
- [x] `docs/dev/reports/p1a-100-floor-baseline.md` 产出完整脱敏统计基线（冷前缀稳定率、前缀重建次数、TTL `cached_tokens` 命中率与重写率）
- [x] `packages/web/e2e/p1a-resilience.spec.ts` 在 `desktop` 与 `mobile` 通过（Dock 健康灯点击跳转 + 0-LLM/N-LLM `Replay from Node` + 兄弟分支 `stale` + 连续失败横幅）
- [x] `G1 = 0`、`G2 = 0`、`G10 = 0` 与全部非豁免 `>1,000` 行巨型文件清零，`server/src/` 除组合根外零直引 `@dramaticer/st-compat`
- [x] `pnpm check`、`pnpm build` + `budget.mjs` 与全量 `pnpm e2e` 全绿通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/benchmark-100-floors.test.ts`
- `pnpm check`
- `node -e 'const b=require("./scripts/gate-baseline.json"); console.log({sub:b.cyclicSubEdges.length,file:b.cyclicFileEdges.length,order:b.orderEdges.length,storeRev:b.storeReverse.length,bus:Object.keys(b.bus).length,oversized:b.oversized.filter(x=>x!=="store/repos/canon.ts")})'`
- `pnpm build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm --filter @dramaticer/web exec playwright test e2e/p1a-resilience.spec.ts`
- `pnpm e2e`

规格：`.scratch/p1a-decouple/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.6.1、§3(G1–G10)、§4(`P1-a` ⑤)

## Comments
- 完成：2026-12-04 落地离线 100 楼合成基线（`meanPrefixStabilityRate = 0.9563`、`5` 次重 roll、`1h` TTL `84.85%` vs `5m` TTL `51.12%`）、`p1a-resilience.spec.ts`（`4/4`）与 `G1=0`/`G2=0`/`G10=0` 总门禁验收，顺修 `health.ts` 连续失败/`failedNodeId` 聚合与 `AdvancedTemplateSection.tsx` 保存徽标误重置；`pnpm check`（`325/325`）、体积预算（`130.5/17.7 KB`）及 `pnpm e2e`（`141/141`）全绿。
