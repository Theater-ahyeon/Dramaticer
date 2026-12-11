# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**统一主纲领 `W1-D` 数据与协议片完成、验证全绿并提交至 `feat/w1-d-data-protocol`**）：
  - **D7 领域中性资产 Schema（`v105` 前向迁移 + 空库基线严格等价）**：保留 `v103`/`v104` 历史迁移不动；新增 `v105` 无损迁入 `character_profiles`（新增 `source_blob_id`、`ext_json`）、`lore_libraries`、`lore_library_links`、`text_transforms`（新增 `ext_json`）、`story_cast_members`（含同故事实体校验触发器），并在 `state_diffs` 新增持久化出处锚点列 `anchor_start`/`anchor_end`；同步更新空库基线 DDL，旧 ST 表已 DROP。
  - **Core 资产仓储与故事包往返**：中性化 `domain/assets.ts`，以 `character-profiles.ts` / `lore-libraries.ts` / `text-transforms.ts` / `story-cast-members.ts` 替换 ST 命名仓储；抽出无环辅助模块 `store/story-pack-assets.ts`，更新 `StoryPackDbSnapshot` / `story-pack-io.ts` / `story-pack-codec.ts` 全量往返 `character_profiles`、`lore_libraries`、`lore_library_links`、`text_transforms`、`story_cast_members`、`media_blobs`（含 `sourceBlobId`）。
  - **SQLite 表分类门禁 fail-closed 与变异验证**：`scripts/sqlite-table-classification.{json,mjs}` 登记全部新中性 `fact` 表（旧 `v103` 已删表降为历史 `derived`），缺分类清单/存储目录/`story-pack-snapshot.ts` 一律 fail-closed；实测两项变异（未分类假表 + 移除 `storyCastMembers` 字段）均触发 `[SQLITE_TABLE_CLASS]` 非零退出并复原通过。
  - **D15 增量传输 DTO 与 X7 `connected{bootId, versions}`**：`packages/protocol/src/` 落地中性资产 DTO 及 `ServerConnectedEvent`、`LedgerSettledEvent`（仅失效信号、无引文载荷）、`TextAnchorSpan`、`StoryHealthSnapshotDto`、`EntityAggregateDto`、`editRevision` / `EditCasGuard`、`CorrectionOpDto` / `NodeRewriteRange`（零 G9 基线增长、零 `packages/web/**` 改动）；`ServerEventHub` 新增 `bootId`、`getVersions()`、首帧 `{ bootId, versions }` 与 `ledger.settled` 推送。
  - **验证结果**：`pnpm run build`、`pnpm run typecheck`、`node scripts/check-invariants.mjs`、`biome check`（1749 文件）全绿；`better-sqlite3` 13 份测试（118/118）+ 7 份回归（85/85）及 `DRAMATICER_SQLITE_DRIVER=node` 双驱动 8 份测试（47/47，含 v103/v104→v105 迁移与中途冲突原子回滚）全绿。

## 下一步
- 合入 `feat/w1-d-data-protocol`（worktree：`E:\agentcoding\Dramaticer-wt-w1-d`）至 `main`。
- 按分波依赖并行或顺序推进 **`W1-L`（中立层与门禁泛化）** 与 **`W1-B`（块注册表统一 + ST 词汇棘轮）**。

## 眼下要注意
- `stories.card_id` 与 `personas.default_card_id` 列名保留不变以兼容现有 `routes-card.ts` 与 `personas`，其语义指向 `character_profiles(id)`。
- `scripts/gate-baseline.json` 仅随新增中性仓储与 `v105` 迁移重锁 `domain`/`store`/`timeline.ts` 规模，G9 四项指标保持全 0。
- `packages/web/**` 零改动；`W1-L` 再处理 `packages/web/test/wave-c3-resilience-budget.test.tsx` 的存量预算漂移。
