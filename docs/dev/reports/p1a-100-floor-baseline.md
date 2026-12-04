# P1-a 离线 100 楼合成基线报告（统计版）

- 日期：2026-12-04
- 工单：`p1a-decouple/07`（依据 `docs/synthesis/02_architecture_v2_spec.md` §4 `P1-a` ⑤）
- 来源测试：`packages/core/test/benchmark-100-floors.test.ts`
- 验证命令：`pnpm exec vitest run --project unit packages/core/test/benchmark-100-floors.test.ts`
- 测试夹具口径：纯合成多角色长程叙事（3 名驻站角色 + 1 名玩家视角角色、3 条常驻世界设定、4 条动态关键词设定、开启 `scene_log` 与 `rolling_archive`），零真实角色卡/预设名、零对话原文、零网络请求（严守 I1 / I2 / I10 / I14）。
- 滚动窗口配置：`hMaxTokens = 10_000`，`prewarmRatio = 0.72`（7,200 tokens），`swapRatio = 0.85`（8,500 tokens），`hardCapRatio = 0.95`（9,500 tokens），`archiveSliceRatio = 0.35`，主预算 `budgetTokens = 28_000`。
- 时钟与间隔：注入确定性时钟，在每楼之间循环模拟 **3–8 分钟人类阅读间隔**（`180s / 240s / 330s / 210s / 420s / 270s / 480s / 195s / 360s / 300s`，其中 60% `<= 300s`、40% `> 300s`），并在 5 次模拟重 roll 前模拟 `15s` 阅读反应时间。

## 一、双口径缓存指标汇总（第 2–100 楼，n = 99）

| 指标 | 实测结果 | 门禁/目标 | 结论 |
|---|---|---|---|
| 主写入调用总次数（含 5 次重 roll） | `105` 次 | — | — |
| `coldPrefix` 分区哈希唯一数 | `1`（零变动） | `1` | 通过 |
| 冷前缀字节稳定率均值（`meanPrefixStabilityRate`） | `0.956304`（`95.63%`） | `>= 95%` | 通过 |
| 冷前缀字节稳定率中位数（P50） | `1.000000`（`100.00%`） | — | — |
| 冷前缀字节稳定率最小值 | `0.129358`（首次滚动归档切换楼） | — | — |
| 零重建轮次（`prefixRebuildReason === null`） | `94 / 99`（`94.95%`） | — | — |
| 滚动章归档可控重建（`chapter_archive_roll`） | `5 / 99`（`5.05%`） | `>= 3` 次循环 | 通过 |
| 硬顶截断（`truncated`） | `0` | `0` | 通过 |
| 缓存布局降级（`degraded === true`） | `0` | `0` | 通过 |
| 预热触发与原子切换匹配（`prewarm / swap`） | `5 / 5` | 一致 | 通过 |

`prefixRebuildReason` 分布（第 2–100 楼）：

| 重建原因 | 轮次数 | 占比 |
|---|---|---|
| `null`（零重建） | `94` | `94.95%` |
| `chapter_archive_roll` | `5` | `5.05%` |
| `cold_prefix_changed` | `0` | `0.00%` |
| `chapter_archive_changed` | `0` | `0.00%` |
| `history_evicted` | `0` | `0.00%` |
| `history_mutated` | `0` | `0.00%` |
| `degraded_layout` | `0` | `0.00%` |

## 二、BP1 / BP2 / BP3 断点与单调性校验

| 断点 | 覆盖区间 | 实测轨迹 | 单调性结论 |
|---|---|---|---|
| `bp1MessageIndex` | `coldPrefix`（角色 + 人设 + 常驻设定） | 全程恒定 `2`（`[2, 2]`） | 恒定非空，零退化 |
| `bp2MessageIndex` | `chapterArchives`（滚动章摘要） | 第 `42` 楼首次激活为 `3`，随后逐章单调递增 `3 -> 4 -> 5 -> 6 -> 7` | 激活后非空且严格单调不减 |
| `bp3MessageIndex` | `historyBlocks`（近期对话正文） | 首轮 `4`，窗口峰值 `89`，末轮 `76` | 严格 `> (bp2 ?? bp1)`；非滚动轮单调不减，仅在 5 次 `chapter_archive_roll` 受控回落 |

## 三、模拟人类阅读间隔（3–8 分钟）TTL `cached_tokens` 命中率对比

由真实前缀匹配的 `PrefixCacheSimulator` 在同一份 `LlmRequest` 序列化消息流与 `cacheBreakpoints` 上同步测得（`5m = 300,000 ms` 驱动持久化 `TurnTrace.cache`，`1h = 3,600,000 ms` 为同流影子对照）：

| 口径 / 窗口 | 总输入 Tokens | 缓存读取（`cache_read`） | 缓存写入（`cache_creation`） | 未缓存尾缀（`uncached`） | `cached_tokens` 命中率 | `BP1` 命中次数 | 零命中轮次 |
|---|---|---|---|---|---|---|---|
| 5m TTL · 全量（第 1–100 楼，105 次调用） | `877,206` | `447,573` | `348,866` | `80,767` | `51.02%`（`0.510226`） | `64 / 105` | `41`（含首轮 + 40 次超时） |
| 1h TTL · 全量（第 1–100 楼，105 次调用） | `877,206` | `742,897` | `53,542` | `80,767` | `84.69%`（`0.846890`） | `104 / 105` | `1`（仅首轮冷启动） |
| 5m TTL · 预热后（第 2–100 楼口径，104 次调用） | `875,587` | `447,573` | `347,505` | `80,509` | `51.12%`（`0.511169`） | `64 / 104` | `40` |
| 1h TTL · 预热后（第 2–100 楼口径，104 次调用） | `875,587` | `742,897` | `52,181` | `80,509` | `84.85%`（`0.848456`） | `104 / 104` | `0` |

观测结论：在 3–8 分钟人类阅读间隔下，5m TTL 因 40% 轮次超过 300 秒产生 `40` 次冷重建，而 1h TTL 命中率高出 **+33.73 个百分点**（`84.85%` vs `51.12%`），且在 5 次 `chapter_archive_roll` 期间 `BP1`（`104 / 104`）仍保持命中。

## 四、模拟带原因重写率与 I11 后台预算核算

### 1. 模拟带原因重写率（`readRerollRates`）

在第 `6 / 24 / 48 / 72 / 90` 楼触发 `regenerateAssistantTurn` 并写入纠正型 `userWill`（全部落入 `hotSuffix`）：

| 区间 | 有效楼层数 | 重 roll 次数 | 百楼重写率 | 引起冷前缀重建次数 |
|---|---|---|---|---|
| 早期（1–10 楼） | `10` | `1` | `10.00 / 百楼` | `0` |
| 后期（11+ 楼） | `91` | `4` | `4.40 / 百楼` | `0` |
| 合计（含开场节点） | `101` | `5` | `5.00 / 百楼` | `0` |

原因分布：

| 原因码 | 标签 | 早期 | 后期 | 合计 |
|---|---|---|---|---|
| `too-short` | 太短 | `1` | `1` | `2` |
| `not-progressed` | 没推进 | `0` | `1` | `1` |
| `off-character` | 人设不对 | `0` | `1` | `1` |
| `avoid-line` | 别推这条线 | `0` | `1` | `1` |

### 2. I11 后台预算核算（`readBackgroundBudgetSnapshot`）

| 指标 | 实测值 | 约束 | 结论 |
|---|---|---|---|
| 计费基数楼层（`budgetFloors`） | `200` | — | — |
| 常规后台配额上限（`regularLimit = 2N`） | `400` | `2N` | — |
| 常规后台实际消耗（`regularUsed`，含 `scene_log` + `rolling_archive`） | `106`（其中 `rolling_archive = 5`） | `<= 400` | 通过（占配额 `26.5%`） |
| 剩余常规配额（`remainingRegular`） | `294` | `>= 0` | 通过 |
| 豁免类后台消耗（`exemptUsed.total`） | `0` | — | — |

## 五、复现与门禁命令

```powershell
pnpm exec vitest run --project unit packages/core/test/benchmark-100-floors.test.ts
node scripts/check-invariants.mjs
pnpm check
```
