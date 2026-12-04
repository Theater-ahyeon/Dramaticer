# 03：Core 15 个超大文件内聚拆分与 Tier A 废弃数据库表清理（G3 / G6）

**What to build:** 在工单 `02` 实现 `G1 = 0` 无环基线后，安全拆分 `packages/core/src/` 中除豁免文件 `store/repos/canon.ts` 外的全部 **15 个 `>1,000` 行巨型文件**，并在不破坏历史迁移兼容链的前提下通过 `v88` 增量迁移清理 **Tier A 6 张真正孤立的废弃表**与死 `StoryStore` 方法：
1. **内聚拆分 15 个非豁免 Core 巨型文件（G3）**：
   - 拆分后每个文件原则上 `<= 600` 行（硬上限 `<= 800` 行，按 `check-invariants.mjs` `lineCount()` 口径统计），严格按内聚职责拆分，**严禁命中 `FRAGMENT_RE`**（禁止 `*-part2`、`*-misc`、`*-old` 等），**严禁产生新环（`G1 = 0` 持续成立）**：
     - `store/migrations.ts`（2,552 行）：**必须保持 `packages/core/src/store/migrations*.ts` 扁平命名**（如 `migrations-v01-v30.ts`、`migrations-v31-v60.ts`、`migrations-v61-v86.ts`、`migrations.ts` 仅聚合导出 `BASE_MIGRATIONS` / `buildMigrations`），以确保 `scripts/check-invariants.mjs:805` G6 Trigger 扫描全覆盖且 **绝对不修改或合并 `v1..v86` 任何一条 SQL**；
     - `plugins/code-plugin-worker.ts`（1,593 行）：按 Worker 宿主生命周期、权限门控/RPC 桥、脚本加载与校验拆分为内聚模块；
     - `store/repos/scenes.ts`（1,314 行）、`assistant.ts`（1,269 行）、`director-plan.ts`（1,244 行）、`images.ts`（1,088 行）、`stories.ts`（1,025 行）、`memory.ts`（1,011 行）：按子实体/查询面拆分为内聚仓储文件（注意兼顾临界文件 `store/story-store.ts` 991 行与 `store/repos/director-lines.ts` 982 行，确保均 `<= 800` 行）；
     - `chat/providers.ts`（1,265 行）、`chat/turn.ts`（1,118 行）：按上下文提供者类别与快/规划/深回合编排阶段拆解；
     - `ledger/settle.ts`（1,107 行）、`ledger/scene-log.ts`（1,079 行）：按状态结算/校验修复/落盘与场记抽取/提示构建拆解；
     - `llm/channels.ts`（1,037 行）：按渠道适配/请求规范化/模型目录拆解；
     - `images/organizer.ts`（1,016 行）、`memory/view.ts`（1,003 行）：按整理管线/标签解析与记忆视图投影拆解；
   - **`packages/core/src/store/repos/canon.ts`（2,486 行）在 `P1-a` 显式豁免**（待 `P2` 整包迁出至 `packages/canon`）。
2. **Tier A 废弃数据库表与死方法清理（`migrations-v2.ts` `v88`）**：
   - 清理以下 **6 张真正无活跃运行期消费者的 Tier A 废弃表**的死读写代码与测试引用：
     1. `world_wiki_revisions`（清理 `repos/scenes.ts#appendWikiRevisions` / `listWikiRevisionsAlongPath` 与 `story-store.ts` 对应包装）；
     2. `node_text` FTS5 虚表与 `nodes_fts_insert` / `nodes_fts_delete` 触发器（清理 `repos/memory.ts#searchNodeText` 与 `story-store.ts` 包装，已被 `chunks_fts` 替代；将 `store.test.ts` 与 `st-compat/test/chat-import.test.ts` 中 `searchNodeText` 断言迁至 `chunks_fts` / `getNode`）；
     3. `entity_candidates`（清理 `repos/entities.ts#upsertEntityCandidate`/`listEntityCandidates` 与 `ledger/settle.ts:403` 死写）；
     4. `event_pool`（清理 `repos/director-plan.ts#listEventPool`/`upsertEventPool` 与 `st-compat/src/dramaticer-extension.ts` 死调用）；
     5. `story_director_bits` 与 `story_director_bit_judgments`（清理相关死读写与测试残留，核查 `st-compat/src/evalset/scene-log-compare.ts` 仅保留或同步迁移）；
   - 删去其他活表上确认零调用方的死 `StoryStore` 包装方法（如 `listStoryMedia`、`addEntityAlias`、`getCharacterVisualProfile`、`listLedgerSettlements`、`getSceneControl`、`isSummaryValid`、`isCompressionValid`、`getDirectorNotes`、`saveDirectorChapterReview`、`countPlotNotesForNode`、`saveDirectorDecision`、`getStoryBlueprintRecord`、`listStoryBlueprintRecords`、`getBlueprintSuggestionRequest`、`listBlueprintSuggestionRequests`、`countNodeImagesForWorkflow`、`getCharacterOutfit`、`deleteCharacterOutfit`、`upsertTagLibraryEntry`、`deleteTagLibraryEntry`、`updateLoreEntry`、`clearContextPacks`、`listAssistantCompactions`、`setAssistantConversationStatus`、`countPendingAssistantActions`、`getBackgroundJob`、`ensureCanonChapterExtraction`、`listCanonCursors` 等，逐一 `rg` 确认零调用后再删）；
   - 在 `packages/core/src/store/migrations-v2.ts` 新增 `v88` 迁移，执行 `DROP TRIGGER IF EXISTS nodes_fts_insert; DROP TRIGGER IF EXISTS nodes_fts_delete; DROP TABLE IF EXISTS node_text; DROP TABLE IF EXISTS world_wiki_revisions; DROP TABLE IF EXISTS entity_candidates; DROP TABLE IF EXISTS event_pool; DROP TABLE IF EXISTS story_director_bit_judgments; DROP TABLE IF EXISTS story_director_bits;`；
   - **硬性禁令**：**严禁修改 `v1..v86` 历史迁移 SQL**，**严禁删除 Tier B 过渡活跃表**（`gap_pass_runs`、`ledger_change_cards`、`story_arcs`/`sequences`/`beats`、`director_*`、`scene_analyses`、`context_templates`、`opening_*` 等）。
3. **验证兼容与更新基线**：
   - 运行 `legacy-migration-g7.test.ts` 验证 `v1`/`v39`/`v60`/`v64`/`v86` 一路迁移至 `v88` 后 `sqlite_master` 仍完整保留 `nodes_immutable` 与 `nodes_no_delete` 双 Trigger；
   - 运行 `node scripts/check-invariants.mjs --write-baseline` 同步目录行数/巨型文件清零基线。

**Blocked by:** 02

**Status:** done

- [x] 除 `store/repos/canon.ts` 外，全部 15 个 `>1,000` 行 Core 文件（及临界文件）均已完成内聚拆分且单文件 `<= 800` 行（绝大部分 `<= 600` 行），无 `FRAGMENT_RE` 命名
- [x] `G1 = 0` 与 `G2 = 0` 在拆分后保持成立（无新环、无新层序违例）
- [x] `migrations*.ts` 保持扁平于 `store/`，完整保留 `v1..v86` 与 `nodes_immutable` / `nodes_no_delete` 双 Trigger
- [x] `migrations-v2.ts` `v88` 安全删除 Tier A 6 张废弃表及 `nodes_fts_*` 触发器，死读写与无调用 `StoryStore` 方法已清理；Tier B 过渡活跃表完好无损
- [x] `legacy-migration-g7.test.ts` 与 `pnpm check` 全绿通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/legacy-migration-g7.test.ts packages/core/test/store.test.ts packages/st-compat/test/chat-import.test.ts`

规格：`.scratch/p1a-decouple/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §0.2、§3(G3/G6)、§4(`P1-a` ②)

## Comments
- 实现完成（2026-12-04）：已完成 Tier A 6 张废弃表（`v88`）与确认零调用死方法清理，以及全部非豁免 Core 超大文件拆分（拆分后单文件全部 `<= 599` 行，仅豁免项 `store/repos/canon.ts` 保持 2,486 行未动）；已同步 `scripts/gate-baseline.json`，`check-invariants`、`typecheck`、`lint`、`unit`（321 文件 / 2,728 测试通过，7 跳过）及 web build + 体积预算全绿。按派工要求暂不提交，待并行验证波审阅后提交并置 `done`。
- 完成：2026-12-04 并行验证波一致通过（reviewer APPROVE / challenger CONFIRM / auditor CLEAN），已清理 Tier A 6 张废弃表（v88）与零调用死方法，全部非豁免 Core 超大文件内聚拆分至 <=599 行且 G1=0 / G2=0。
