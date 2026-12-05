# P1-b 500/1,000 楼长程合成基准、双速记忆与开放伏笔 A/B 报告

- 对应工单：`.scratch/p1b-converge/issues/08-p1-ui-closeout-long-range-gates.md`
- 测试脚本：`packages/core/test/benchmark-long-range.test.ts`
- 运行方式：100% 离线确定性内存库（`StoryStore.open(":memory:")` + 确定性时钟 + `next-gen-native` 纯原生 Cordis 组合 + 合成客户端），**零网络请求（I10）、零私有数据或 ST 概念（I1/I2/I14/I15）**。

## 1. 500 助手轮（1,000 已确认楼层）全原生 Cordis 闭环基线

- 数据来源：`[bench-500]`（Block 1，500 轮实跑 `runChatTurn` + `StoryPluginAssembler` + `drainBackgroundJobs`，`64.90s`）

| 指标 | 实测结果 | 门槛 / 目标 |
|---|---|---|
| 已确认节点数（`confirmedNodes`） | `1,000`（`500` 助手轮 + `500` 玩家轮） | `1,000` |
| 平均前缀稳定率（`meanPrefixStabilityRate`） | `97.49%`（`0.974943`） | `>= 95%` |
| 前缀重建分布（`rebuildCounts`） | `none: 486`, `cold_prefix_changed: 2`, `chapter_archive_roll: 11` | 仅预期重建 |
| `SceneAnchorBlock` 跨场过渡校验（`sceneAnchorTransitionsChecked`） | `47` 次，Prefix 字节破坏 `0` 次 | `>= 30` 次且 `0` 破坏 |
| `hotSuffix` token 上限（`maxHotSuffixTokens` / `meanHotSuffixTokens`） | 最大 `284` / 均值 `266.93` | `<= 800` |
| 5m vs. 1h 前缀缓存命中率（`hit5m` vs. `hit1h`） | `54.57%`（`0.545686`） vs. `91.19%`（`0.911892`） | `hit1h > hit5m` |
| 双速后台调用（`fastLlmCalls` + `deepLlmCalls`） | `351 + 49 = 400`（`0-LLM` 预筛跳过 `150` 低信号回合；均摊 `0.80` 次/轮） | `<= 600`（`1.2N`） |
| 常规后台预算消耗（`budgetRegularUsed / budgetRegularLimit`） | `412 / 2,000`（含 `12` 次滚动归档） | `<= 2,000`（`2N`） |
| 滚动卷归档数（`rollingArchivesCount`） | `11` 卷（`rollingLlmCalls = 12`） | `> 0` |
| 实体摘要缓存抑噪长度（`chenMergedChars`） | `217` 字 | `<= 365` 字 |
| 2 字中文关键词跨 500 轮 FTS5 召回（`needleHits / needleTotal`） | `10 / 10`（`100%`） | `100%` |

## 2. 1,000 助手楼（2,000 已确认楼层）尺度扩展基线

- 数据来源：`[bench-1000]`（Block 2，950 助手楼底座 + 第 951..1,000 轮实跑 `runChatTurn` + `85` 场次归档实体合并，`17.48s`）

| 指标 | 实测结果 | 门槛 / 目标 |
|---|---|---|
| 已确认节点数（`confirmedNodes`） | `2,000` | `2,000` |
| 85 场原始轨迹噪声字符（`rawArchiveNoiseChars`） | `6,142` 字 | `> 4,000` 字 |
| 实体合并缓存压缩后（`mergedSummaryChars`） | `133` 字（`sourceArchiveCount = 85`，压缩率 `2.17%`） | `<= 365` 字 |
| 20 个 2 字中文关键词跨 1,000 助手楼 FTS5 bigram 召回 | `20 / 20`（`100%`） | `>= 95%` |
| 第 951..1,000 轮实时跨场 Prefix 校验（`anchorChecked`） | `5` 次，Prefix 字节破坏 `0` 次 | `0` 破坏 |
| 第 951..1,000 轮 `hotSuffix` 最大 token | `206` | `<= 800` |

## 3. `open_threads` 与正向认知隔离 A/B 合成对比

- 数据来源：`[bench-ab]`（Block 3，对照组 A 负向「X不知道」Prompt 注入 vs. 实验组 B 正向 `belief_only` + `open_threads` 生命周期，同一秘密与场景矩阵）

| 对比维度 | 对照组 A（负向「X不知道」） | 实验组 B（正向认知隔离 + `open_threads`） |
|---|---|---|
| 负向认知禁句数（`negativeEpistemicPhrases`） | `1` | `0` |
| 粉红大象敏感词暴露数（`pinkElephantTerms`） | `1` | `0`（`crossViewpointLeaks = 0`） |
| `ScenePrefilter` 疑似泄密告警（`suspectedInfoLeakFlagged`） | `true`（命中未授权角色在场时的秘密词） | `false`（知情者揭露前严格隔离；揭露后 `positiveBeliefClearedAfterReveal = true`） |
| `open_threads` 生命周期追踪 | `0` 条（未启用） | `1` 条完整流转 `open -> advancing -> resolved`，收束后从活跃索引移除（`resolvedRemovedFromActiveIndex = true`） |

## 4. 关键结论与工程收益

1. **长程缓存与稳定性**：500 轮实时闭环均值 Prefix 稳定率达 `97.49%`，`1h` TTL 缓存命中率 `91.19%` 显著高于 `5m` TTL 的 `54.57%`，跨场插入 `SceneAnchorBlock` 与第 951..1,000 轮高深度切换均实现 `0` 字节 Prefix 破坏。
2. **双速后台预算与抑噪**：`0-LLM` 预筛结合 Track B-Fast / Track B-Deep 双速分层，500 轮仅耗 `400` 次双速 LLM 调用（`0.80` 次/轮，低于 `1.2N` 门槛）；85 场实体合并缓存将 `6,142` 字冗余轨迹确定性压缩至 `133` 字（`2.17%`），在 1,000 助手楼（2,000 节点）下 FTS5 二字词召回保持 `100%`。
3. **存储热路径常数级降阶**：配合基准实现过程中将 `getPathToNode`、`getStateSnapshot`、`readSceneSegments`（新增 `listSceneEndNodeIdsOnPath`）与 `enqueueMissingBackgroundJobs` 从逐节点 `N+1` 查询改为单条 `WITH RECURSIVE` / 批量预读后，500 轮实跑 + 1,000 楼尺度测试稳定控制在 `82.6s` 内完成。
