# WS-K1 内核存储终态实施计划

## 1. 现状清单

### 1.1 测量口径与 `core/src` 分布

测量基线：`HEAD = df108aa3f19b316dbe63961681d2d73c23d2390b`。只统计 `packages/core/src/**/*.ts` 与 `*.tsx`，行数使用 `wc -l` 口径；当前 434 个文件全部为 `.ts`。

```bash
find packages/core/src -type f \( -name '*.ts' -o -name '*.tsx' \) -print0 | xargs -0 cat | wc -l
find packages/core/src -type f \( -name '*.ts' -o -name '*.tsx' \) | wc -l
```

实测结果：`126,430` 行、`434` 个文件。

| 目录 | 文件数 | 行数 |
|---|---:|---:|
| `store/` | 84 | 32,790 |
| `domain/` | 63 | 20,409 |
| `chat/` | 40 | 12,964 |
| `memory/` | 39 | 10,186 |
| `background/` | 22 | 7,131 |
| `llm/` | 20 | 6,348 |
| `ledger/` | 22 | 6,039 |
| `direction/` | 24 | 5,214 |
| `assistant/` | 17 | 5,118 |
| `plugins/` | 19 | 3,149 |
| `tools/` | 11 | 2,269 |
| `context/` | 10 | 2,258 |
| `export/` | 6 | 2,189 |
| `settings/` | 7 | 1,990 |
| `explain/` | 6 | 1,614 |
| `sandbox/` | 6 | 1,479 |
| `retrieval/` | 4 | 1,464 |
| `blocks/` | 10 | 1,300 |
| `serial/` | 3 | 648 |
| `edits/` | 1 | 451 |
| `preferences/` | 4 | 371 |
| `structured/` | 5 | 349 |
| `cli/` | 1 | 155 |
| 根目录文件 | 10 | 545 |
| **合计** | **434** | **126,430** |

根目录文件及行数：`entity.ts` 1、`env-ref.ts` 34、`env.ts` 18、`index.ts` 140、`json.ts` 90、`run-log.ts` 1、`state.ts` 104、`timeline.ts` 79、`tokens.ts` 76、`trace.ts` 2。

### 1.2 `store/` 文件清单

实测 `store/` 为 `84` 个文件、`32,790` 行：根目录 `31` 个文件、`12,019` 行；`repos/` `49` 个文件、`18,663` 行；`ports/` `4` 个文件、`2,108` 行。

#### 1.2.1 `store/` 根目录

| 文件 | 行数 |
|---|---:|
| `packages/core/src/store/settings.ts` | 1 |
| `packages/core/src/store/json-value.ts` | 11 |
| `packages/core/src/store/story-media.ts` | 66 |
| `packages/core/src/store/migrations.ts` | 121 |
| `packages/core/src/store/media-blobs.ts` | 123 |
| `packages/core/src/store/migration-snapshot.ts` | 145 |
| `packages/core/src/store/revisions.ts` | 174 |
| `packages/core/src/store/migrations-baseline-tail.ts` | 226 |
| `packages/core/src/store/sync-lww.ts` | 233 |
| `packages/core/src/store/fact-snapshot-export.ts` | 245 |
| `packages/core/src/store/sqlite-driver.ts` | 289 |
| `packages/core/src/store/migrations-baseline.ts` | 311 |
| `packages/core/src/store/story-template-export.ts` | 336 |
| `packages/core/src/store/story-store-delegates.ts` | 360 |
| `packages/core/src/store/migrations-v100.ts` | 372 |
| `packages/core/src/store/story-pack-remap.ts` | 399 |
| `packages/core/src/store/story-pack-assets.ts` | 416 |
| `packages/core/src/store/housekeeping.ts` | 419 |
| `packages/core/src/store/migrations-v37-v50.ts` | 465 |
| `packages/core/src/store/uow.ts` | 468 |
| `packages/core/src/store/migrations-v69-v86.ts` | 479 |
| `packages/core/src/store/migrations-v51-v68.ts` | 504 |
| `packages/core/src/store/migrations-v21-v36.ts` | 536 |
| `packages/core/src/store/story-pack-snapshot.ts` | 539 |
| `packages/core/src/store/migrations-v01-v20.ts` | 543 |
| `packages/core/src/store/story-store-types.ts` | 549 |
| `packages/core/src/store/migrations-v2.ts` | 597 |
| `packages/core/src/store/backup.ts` | 604 |
| `packages/core/src/store/encrypted-sync.ts` | 729 |
| `packages/core/src/store/story-pack-io.ts` | 824 |
| `packages/core/src/store/story-store.ts` | 935 |

#### 1.2.2 `store/repos/`

| 文件 | 行数 |
|---|---:|
| `packages/core/src/store/repos/base.ts` | 55 |
| `packages/core/src/store/repos/shared.ts` | 107 |
| `packages/core/src/store/repos/story-archive.ts` | 102 |
| `packages/core/src/store/repos/assets-shared.ts` | 165 |
| `packages/core/src/store/repos/stories-templates.ts` | 154 |
| `packages/core/src/store/repos/story-cast-members.ts` | 144 |
| `packages/core/src/store/repos/writing-presets.ts` | 184 |
| `packages/core/src/store/repos/personas.ts` | 193 |
| `packages/core/src/store/repos/node-flags.ts` | 199 |
| `packages/core/src/store/repos/director-plan.ts` | 200 |
| `packages/core/src/store/repos/lore-libraries.ts` | 211 |
| `packages/core/src/store/repos/character-profiles.ts` | 212 |
| `packages/core/src/store/repos/stories-settings-codec.ts` | 217 |
| `packages/core/src/store/repos/memory-notebook.ts` | 222 |
| `packages/core/src/store/repos/living-world.ts` | 241 |
| `packages/core/src/store/repos/director-decisions.ts` | 248 |
| `packages/core/src/store/repos/nodes.ts` | 253 |
| `packages/core/src/store/repos/text-transforms.ts` | 259 |
| `packages/core/src/store/repos/assistant-rows.ts` | 261 |
| `packages/core/src/store/repos/openings.ts` | 266 |
| `packages/core/src/store/repos/stories-media.ts` | 289 |
| `packages/core/src/store/repos/assistant-actions.ts` | 302 |
| `packages/core/src/store/repos/entities.ts` | 329 |
| `packages/core/src/store/repos/sandbox.ts` | 342 |
| `packages/core/src/store/repos/scenes-summaries.ts` | 385 |
| `packages/core/src/store/repos/director-notes-decisions.ts` | 386 |
| `packages/core/src/store/repos/assistant-messages.ts` | 387 |
| `packages/core/src/store/repos/director-agendas.ts` | 404 |
| `packages/core/src/store/repos/replay.ts` | 417 |
| `packages/core/src/store/repos/story-purge.ts` | 417 |
| `packages/core/src/store/repos/sync-oplog.ts` | 449 |
| `packages/core/src/store/repos/scenes-archives.ts` | 459 |
| `packages/core/src/store/repos/ledger.ts` | 466 |
| `packages/core/src/store/repos/turns.ts` | 497 |
| `packages/core/src/store/repos/assistant.ts` | 532 |
| `packages/core/src/store/repos/director-lines.ts` | 532 |
| `packages/core/src/store/repos/director-plan-tree.ts` | 564 |
| `packages/core/src/store/repos/scenes.ts` | 573 |
| `packages/core/src/store/repos/outline.ts` | 621 |
| `packages/core/src/store/repos/usage-aggregate.ts` | 635 |
| `packages/core/src/store/repos/stories.ts` | 650 |
| `packages/core/src/store/repos/world-codex.ts` | 683 |
| `packages/core/src/store/repos/memory.ts` | 735 |
| `packages/core/src/store/repos/lore.ts` | 796 |
| `packages/core/src/store/repos/usage.ts` | 803 |
| `packages/core/src/store/repos/background.ts` | 836 |
| `packages/core/src/store/repos/memory-vectors.ts` | 921 |
| `packages/core/src/store/repos/media-blobs.ts` | 167 |
| `packages/core/src/store/repos/node-attachments.ts` | 193 |

#### 1.2.3 `store/ports/`

| 文件 | 行数 |
|---|---:|
| `packages/core/src/store/ports/player-edits-port.ts` | 186 |
| `packages/core/src/store/ports/node-metadata-codec.ts` | 230 |
| `packages/core/src/store/ports/ledger-diffs-port.ts` | 820 |
| `packages/core/src/store/ports/nodes-port.ts` | 872 |

### 1.3 `story-store*` 三文件

| 文件 | 行数 | 主要导出 | 证据 |
|---|---:|---|---|
| `packages/core/src/store/story-store.ts` | 935 | `StoryStore` 接口与类；`CreateStoryInput`、`AppendNodeInput`、`NodeFlagsRecord`、`SetNodeFlagsResult`、`UpdateNodeFlagsInput`、`CreateNodeAttachmentInput`、`NodeAttachmentRecord`、`SearchChunksOptions`、`ChunkSearchMatch`、`ChunkWithoutVector`、`ChunkVectorInput`、`ChunkVectorForNode`、`SearchVectorsOptions`、`VectorSearchMatch`、`RecordEventExtractionsInput`、`HousekeepingOptions`、`HousekeepingResult`、`StoryStoreOpenOptions`、`AppendSyncOplogInput`、`ListSyncOplogOptions`、`SyncOplogEntry`、`SyncOplogOp`、`SyncOplogState`、`ListEntitiesOptions`、`ResolveEntitiesOptions`、`EnqueueBackgroundJobsInput`、`EnqueueStoryBackgroundJobsInput`、`ListBackgroundJobsOptions`、`CountBackgroundJobsOptions`、`FailBackgroundJobInput`、`ListBlueprintSuggestionsOptions`、`SaveBlueprintSuggestionsInput`、`PurgeStoryOptions`、`PurgeStoryResult`、`RetractNodeBranchResult` | `packages/core/src/store/story-store.ts:118-172,189` |
| `packages/core/src/store/story-store-delegates.ts` | 360 | 再导出 `REPOS`、`Repos`、`STORY_STORE_DELEGATES`、`StoryStoreMethodName`、`StoryStoreMethods`；`MUTATING_STORE_METHODS`、`runWithStoreReadScope`、`invalidateActiveStoreReadScope`、`attachStoryStoreDelegates` | `packages/core/src/store/story-store-delegates.ts:10-16,44,285,310,317` |
| `packages/core/src/store/story-store-types.ts` | 549 | `REPOS`、`Repos`、`STORY_STORE_DELEGATES`、`StoryStoreMethods`、`StoryStoreMethodName` | `packages/core/src/store/story-store-types.ts:38-80,498,531` |
| **合计** | **1,844** |  |  |

`Repos` 当前有 `32` 个槽位，其中 `29` 个具体仓储、`3` 个端口：`packages/core/src/store/story-store-types.ts:40-73`。`UnitOfWorkPorts` 当前有 `17` 个领域槽位和 `1` 个 SQLite 扩展槽位：`packages/core/src/domain/ports.ts:405-427`。

引用实测：

```bash
rg -n 'story-store(?:-delegates|-types)?\.js' packages apps scripts --glob '!**/dist/**' --glob '!**/node_modules/**'
rg -n '\bStoryStore\b' packages apps scripts --glob '!**/dist/**' --glob '!**/node_modules/**'
```

| 口径 | 行数 | 文件数 |
|---|---:|---:|
| 直接引用 `story-store*.js` 路径 | 148 | 146 |
| `StoryStore` 符号出现 | 2,080 | 542 |
| `core/src` 内 `StoryStore` 符号出现 | 662 | 167 |
| `core/src` 内直接引用三文件路径 | 145 | 143 |
| 测试文件内 `StoryStore` 符号出现 | 538 | 242 |

直接路径引用全部位于 `packages/core/src`（145 行）与 `packages/core/test`（3 行）。代表证据：

- `packages/core/src/index.ts:89,124`：根出口导出三文件类型与 `StoryStore`。
- `packages/core/src/assistant/worldsmith.ts:23`：运行时导入 `StoryStore`。
- `packages/core/src/chat/turn-types.ts:23`：回合类型导入 `StoryStore`。
- `packages/core/src/store/encrypted-sync.ts:17`：存储内部反向类型引用。
- `packages/core/test/assistant-proposals.test.ts:28`：测试直接导入 `StoryStore`。
- `packages/core/test/wave-a2-store-safety.test.ts:16`：测试直接导入委托实现。

按领域统计的直接 `store/` 导入为 `143` 个源码文件、`182` 行；其中 `chat/` `24` 个文件、`30` 行，`memory/` `25` 个文件、`29` 行，`direction/` `19` 个文件、`21` 行。完整清单可由以下命令复现：

```bash
rg -n 'from .*store/' packages/core/src --glob '!store/**'
```

### 1.4 迁移文件与迁移条数

| 文件 | 行数 | `version` 条数 | 版本 |
|---|---:|---:|---|
| `packages/core/src/store/migrations.ts` | 121 | 0 | 注册与执行入口 |
| `packages/core/src/store/migrations-baseline.ts` | 311 | 0 | 空库基准 DDL |
| `packages/core/src/store/migrations-baseline-tail.ts` | 226 | 0 | 空库基准 DDL 后半段 |
| `packages/core/src/store/migrations-v01-v20.ts` | 543 | 20 | 1–20 |
| `packages/core/src/store/migrations-v21-v36.ts` | 536 | 16 | 21–36 |
| `packages/core/src/store/migrations-v37-v50.ts` | 465 | 14 | 37–50 |
| `packages/core/src/store/migrations-v51-v68.ts` | 504 | 18 | 51–68 |
| `packages/core/src/store/migrations-v69-v86.ts` | 479 | 18 | 69–86 |
| `packages/core/src/store/migrations-v2.ts` | 597 | 13 | 87–99 |
| `packages/core/src/store/migrations-v100.ts` | 372 | 10 | 100–109 |
| **合计** | **4,154** | **109** | **1–109，无缺号** |

注册顺序见 `packages/core/src/store/migrations.ts:35-44`；当前最新版本为 `109`，见 `packages/core/src/store/migrations.ts:52-54`；顺序断言见 `packages/core/src/store/migrations.ts:56-64`。空库基准路径见 `packages/core/src/store/migrations.ts:85-109`，旧库逐版执行路径见 `packages/core/src/store/migrations.ts:112-119`。

### 1.5 `CREATE TABLE` 出现处与表清单

`packages/core/src` 中共有 `236` 处 `CREATE [VIRTUAL] TABLE`，分布在 `11` 个文件：

| 文件 | 出现次数 |
|---|---:|
| `packages/core/src/store/migrations-baseline-tail.ts` | 47 |
| `packages/core/src/store/migrations-baseline.ts` | 55 |
| `packages/core/src/store/migrations-v01-v20.ts` | 24 |
| `packages/core/src/store/migrations-v100.ts` | 16 |
| `packages/core/src/store/migrations-v2.ts` | 19 |
| `packages/core/src/store/migrations-v21-v36.ts` | 18 |
| `packages/core/src/store/migrations-v37-v50.ts` | 16 |
| `packages/core/src/store/migrations-v51-v68.ts` | 15 |
| `packages/core/src/store/migrations-v69-v86.ts` | 22 |
| `packages/core/src/retrieval/chunk-index.ts` | 2 |
| `packages/core/src/memory/world-codex-fts.ts` | 2 |

原始 DDL 中去重后得到 `132` 个表名。当前表分类清单登记 `128` 个表，其中 `fact` `83` 个、`derived` `26` 个、`diagnostic` `19` 个；故事域 fact 表 `57` 个。证据：`scripts/sqlite-table-classification.json:2-130,132-190`。分类门禁只扫描 `store/migrations-*.ts`，见 `scripts/sqlite-table-classification.mjs:41-62,91-100`。

分类清单中的 `128` 个表：

`app_kv`、`assistant_actions`、`assistant_compactions`、`assistant_conversations`、`assistant_events`、`assistant_message_text`、`assistant_messages`、`background_assets`、`background_jobs`、`background_jobs_next`、`background_jobs_v87`、`blueprint_suggestion_requests`、`blueprint_suggestions`、`canon_books`、`canon_chapter_extractions`、`canon_chapters`、`canon_compilations`、`canon_compiled_entities`、`canon_cursors`、`canon_entities`、`canon_event_edits`、`canon_events`、`canon_extractions`、`canon_facts`、`canon_voices`、`chapter_compressions`、`character_cards`、`character_outfits`、`character_profiles`、`character_visual_profiles`、`chunk_vector_meta`、`chunk_vectors`、`chunks`、`chunks_fts`、`chunks_fts_bigram`、`context_packs`、`context_templates`、`director_beat_states`、`director_candidate_actions`、`director_chapter_reviews`、`director_decisions`、`director_lines`、`director_muted_lines`、`director_notes`、`entities`、`entity_aliases`、`entity_candidates`、`entity_profiles`、`entity_relations`、`entity_summary_cache`、`event_extractions`、`event_pool`、`gap_pass_runs`、`global_lorebooks`、`global_regex_scripts`、`image_workflows`、`import_audit_entries`、`ledger_change_cards`、`ledger_change_cards_next`、`ledger_settlements`、`llm_usage_events`、`lore_entries`、`lore_libraries`、`lore_library_links`、`lore_prefilter`、`media_blobs`、`memory_event_quotes`、`memory_events`、`memory_rejections`、`node_attachments`、`node_flags`、`node_images`、`node_metadata`、`node_text`、`nodes`、`notebook_versions`、`npc_agendas`、`open_threads`、`opening_candidates`、`opening_packs`、`pending_world_beats`、`personas`、`player_edits`、`plot_notes`、`plugin_installations`、`preference_events`、`replay_run_nodes`、`replay_runs`、`replay_stale_branches`、`sandbox_rejections`、`sandbox_storage`、`sandbox_storage_v104`、`scene_analyses`、`scene_archives`、`scene_archives_next`、`scene_controls`、`scene_logs`、`state_diffs`、`state_snapshots`、`stories`、`story_arcs`、`story_beats`、`story_blueprint_baselines`、`story_blueprints`、`story_blueprints_next`、`story_canon`、`story_cast_members`、`story_director_bit_judgments`、`story_director_bits`、`story_kv`、`story_lorebook_links`、`story_media`、`story_purge_guard`、`story_rules`、`story_sequences`、`story_settings`、`story_settings_next`、`summaries`、`sync_oplog`、`tag_library_entries`、`text_transforms`、`traces`、`turn_run_events`、`turn_runs`、`world_axioms`、`world_wiki_revisions`、`worldsmith_sessions`、`writing_presets`。

原始 DDL 中另外 `4` 个未进入分类清单的名字：`chunk_text`、`chunk_text_bigram`、`temp.codex_l2_fts`、`temp.codex_l2_fts_bigram`。它们来自运行时临时 FTS 表，见 `packages/core/src/retrieval/chunk-index.ts:59-65`、`packages/core/src/memory/world-codex-fts.ts:44-53`。

### 1.6 `chat/` 与 `retrieval/`

#### 1.6.1 `chat/` 文件清单

| 文件 | 行数 |
|---|---:|
| `packages/core/src/chat/mode.ts` | 1 |
| `packages/core/src/chat/notes.ts` | 1 |
| `packages/core/src/chat/draft.ts` | 6 |
| `packages/core/src/chat/profile.ts` | 7 |
| `packages/core/src/chat/index.ts` | 24 |
| `packages/core/src/chat/plan-turn.ts` | 26 |
| `packages/core/src/chat/director-undo.ts` | 65 |
| `packages/core/src/chat/deep-turn.ts` | 80 |
| `packages/core/src/chat/guidance.ts` | 103 |
| `packages/core/src/chat/context-window.ts` | 146 |
| `packages/core/src/chat/tool-protocol.ts` | 146 |
| `packages/core/src/chat/impersonate.ts` | 163 |
| `packages/core/src/chat/executor-types.ts` | 174 |
| `packages/core/src/chat/builtin-plugins.ts` | 202 |
| `packages/core/src/chat/turn-types.ts` | 212 |
| `packages/core/src/chat/executor-tools.ts` | 226 |
| `packages/core/src/chat/template.ts` | 259 |
| `packages/core/src/chat/summary-provider.ts` | 284 |
| `packages/core/src/chat/text-transform-pipeline.ts` | 301 |
| `packages/core/src/chat/turn-cache.ts` | 316 |
| `packages/core/src/chat/clone-world.ts` | 325 |
| `packages/core/src/chat/group-chat.ts` | 367 |
| `packages/core/src/chat/correction.ts` | 380 |
| `packages/core/src/chat/clone-subtree.ts` | 381 |
| `packages/core/src/chat/world-providers.ts` | 397 |
| `packages/core/src/chat/demo-story-script.ts` | 398 |
| `packages/core/src/chat/turn-compiler.ts` | 409 |
| `packages/core/src/chat/lore-simulate.ts` | 421 |
| `packages/core/src/chat/history-provider.ts` | 449 |
| `packages/core/src/chat/ledger-providers.ts` | 457 |
| `packages/core/src/chat/group-chat-epistemic.ts` | 459 |
| `packages/core/src/chat/slot-plugins.ts` | 509 |
| `packages/core/src/chat/turn-lifecycle.ts` | 532 |
| `packages/core/src/chat/providers.ts` | 564 |
| `packages/core/src/chat/fork-story.ts` | 573 |
| `packages/core/src/chat/demo-story.ts` | 574 |
| `packages/core/src/chat/lore-providers.ts` | 596 |
| `packages/core/src/chat/executor.ts` | 609 |
| `packages/core/src/chat/turn.ts` | 888 |
| `packages/core/src/chat/story-assembler.ts` | 934 |
| **合计** | **12,964** |

`chat/` 内部相对导入为 `91` 行、`22` 个文件。`chat/` 外部的直接生产引用为 `6` 行、`5` 个文件：

- `packages/core/src/assistant/runtime.ts:1`
- `packages/core/src/assistant/setup.ts:1`
- `packages/core/src/assistant/tools.ts:1-2`
- `packages/core/src/assistant/worldsmith.ts:2`
- `packages/core/src/context/pack-format.ts:2`

根出口另有两处直接导出：`packages/core/src/index.ts:4-5`。`chat/index.ts:1-24` 导出 `24` 个 chat 模块。跨包没有直接导入 `@dramaticer/core/chat`，`packages/core/package.json:7-27` 也没有开放该子路径；跨包 `@dramaticer/core` 引用为 `540` 行、`498` 个文件，当前门禁无法仅凭路径区分其中哪些符号来自 `chat/`。

测试直接引用 `3` 行：

- `packages/core/test/compiled-turn-g4.test.ts:5`
- `packages/core/test/p0-first-principles.test.ts:6`
- `packages/core/test/world-codex.test.ts:2`

脚本与测试中的 core chat 路径字面量共 `19` 行、`5` 个文件。门禁路径见 `scripts/check-live-wiring.mjs:26,36,42,72,93,125`、`scripts/check-st-vocab-ratchet.mjs:39`、`scripts/check-invariants.mjs:1755,1800,1814,1820,1835,1838,1841,2611,2659,2801`。

#### 1.6.2 `retrieval/` 文件清单

| 文件 | 行数 | 直接引用证据 |
|---|---:|---|
| `packages/core/src/retrieval/chunk-index.ts` | 202 | `packages/core/src/index.ts:56`；`packages/core/src/assistant/docs.ts:5`；`packages/core/test/chunk-index.test.ts:2` |
| `packages/core/src/retrieval/chunk-text.ts` | 10 | `packages/core/src/index.ts:57`；`packages/core/test/chunk-text.test.ts:2` |
| `packages/core/src/retrieval/global-search.ts` | 441 | `packages/core/src/index.ts:58` |
| `packages/core/src/retrieval/hybrid.ts` | 811 | `packages/core/src/index.ts:59`；`packages/core/src/chat/providers.ts:20`；`packages/core/src/tools/read-tools.ts:19` |
| **合计** | **1,464** | **9 处直接引用** |

## 2. 目标形态

| 对象 | 现在是什么 | 变成什么 |
|---|---|---|
| 存储目录 | `store/` `84` 文件、`32,790` 行；`retrieval/` `4` 文件、`1,464` 行；`storage/` 不存在 | `packages/core/src/storage/` 吸收两者；`store/` 与 `retrieval/` 消失 |
| 数据库入口 | `StoryStore` 组合根，935 行，负责打开数据库、迁移、事务、仓储装配、备份与委托 | `CoreDb` + 同步防 `async` 的 `UnitOfWork` + `7` 个域仓储；接口见 ADR-0182 |
| 事务 | `SqliteUnitOfWork` 已实现 `BEGIN IMMEDIATE`、嵌套 `SAVEPOINT`、Promise/Thenable 同步回滚，见 `packages/core/src/store/uow.ts:417-468` | 实现迁入 `storage/uow.ts`，保留现有同步防护与跨域原子提交语义 |
| 仓储 | `Repos` 有 `32` 个槽位，见 `packages/core/src/store/story-store-types.ts:40-73` | 收敛为 `7` 个域仓储；名称、路径与 32 槽位映射见 ADR-0181 |
| 代理 | `story-store.ts`、`story-store-delegates.ts`、`story-store-types.ts` 共 `1,844` 行 | 三文件与 `StoryStore` 符号归零；根出口改为导出 `CoreDb` 与窄端口 |
| 内核迁移 | `10` 个迁移文件、`109` 个顺序版本、`4,154` 行 | 一个运行时迁移文件、一个版本，新库 `user_version=1`（ADR-0183） |
| 核心表 | 分类清单 `128` 张；原始 DDL 唯一表名 `132` 个 | V1 基线 `24` 张，终态验收上限 `26` 张；名单、字段与排除规则见 ADR-0180 |
| 旧库迁移 | `StoryStore.open()` 内联执行前向迁移，见 `packages/core/src/store/story-store.ts:338-418` | 独立离线工具 `scripts/migrate-legacy-v109.ts`；只写新文件，目标 V1，失败清理（ADR-0189） |
| 检索 | `retrieval/` 独立 L1 目录 | 迁入 `storage/`，保留 trigram、CJK bigram、`sqlite-vec`/Float32 三轨检索 |
| `chat/` | `40` 文件、`12,964` 行，仍被根出口、assistant、context 与门禁引用 | 终态废除；按总案 DAG 属于 WS-K5 合龙范围。WS-K1 只更新存储导入路径，不提前删除 `chat/` |
| 内核行数 | `126,430` 行 | 终态 `≤45,000` 行。仅删除三文件代理的上限估计为 `124,586` 行，尚未计入 `CoreDb` 与新仓储；WS-K1 无法单独达到该指标 |

总案依据：`dramaticer_endgame_empirical_blueprint.md:37-46,115,139-140`。当前仓库架构总案仍登记旧目录 `store`、`retrieval`、`chat`，见 `docs/synthesis/02_architecture_v2_spec.md:82-92`；WS-0 必须同步更新归属表与门禁。

## 3. WS-0 前置冻结

WS-0 的正式命令清单在现有仓库与终态资料中未定义。以下冻结项来自总案明确点名的五份接口，以及实测发现的必要补充。

### 3.1 `packages/core/src/domain/`

冻结内容：

- Zod v4 领域模型、错误码、品牌化类型与纯校验函数。
- `NodesPort`、`LedgerDiffsPort`、`PlayerEditsPort`、`SqliteExtensionPort`、`UnitOfWork`、`UnitOfWorkPorts` 的最终方法签名。
- 领域中性的 `TextTransformPipeline`、`LoreLibraryProvider`、`ExternalCapabilityBridge` 端口。
- `core` 零其他工作区包依赖；`protocol` 对 `core` 只允许类型导入。

现有证据：`packages/core/src/domain/ports.ts:74-183,398-432`；`scripts/check-invariants.mjs:1256-1278,1141-1196`。

### 3.2 `packages/core/src/storage/{schema,uow}.ts`

以下接口自 ADR-0180–ADR-0190 起已有决定；WS-0 据此冻结完整类型与 DDL。

这两个文件当前不存在。WS-0 必须冻结：

- `24` 张核心表的名称、字段、索引、触发器、外键、严格表属性与分类。
- `CoreDb` 的公开接口、构造方式、关闭方式、驱动选择与扩展端口。
- `7` 个域仓储的名称、职责、方法签名与旧 `32` 槽位映射。
- 同步 `UnitOfWork` 的嵌套事务、Promise/Thenable 拒绝、回滚与错误类型。
- 唯一内核迁移的文件位置、版本号、空库基准与 v109 旧库升级边界。
- `≤26` 张表的统计口径：是否排除 FTS 影子表、临时表、SQLite 内部表与扩展包表。

现有可复用实现：`packages/core/src/store/uow.ts:417-468`、`packages/core/src/store/sqlite-driver.ts:241-291`、`packages/core/src/domain/ports.ts:398-432`。

### 3.3 `packages/protocol/src/`

三个目标文件由现有 `sandbox.ts`、`mcp.ts`、`sync.ts` 重命名承接，包根导出名保持不变（ADR-0186）。

总案点名的文件中，`blocks.ts` 与 `rp-actions.ts` 已存在；`sandbox-surface.ts`、`mcp-capabilities.ts`、`sync-engine.ts` 将由现有 `sandbox.ts`、`mcp.ts`、`sync.ts` 重命名产生（ADR-0186）。

冻结内容：

- 块解析、沙箱 Surface、MCP 能力、同步引擎、RP 动作的 DTO 与事件类型。
- `web` 与 `server` 共用类型只从 `protocol` 导入。
- `protocol` 不运行时依赖 `core`。

现有证据：`packages/protocol/src/index.ts:4,19,30-32,40`；`scripts/check-invariants.mjs:1141-1196,1888-1904`。

### 3.4 `tsconfig.test.json`

当前已包含全部工作区测试目录，见 `tsconfig.test.json:19-44`。WS-0 必须冻结：

- 测试文件包含范围与禁止排除项。
- `pnpm run typecheck` 中的 `tsc -p tsconfig.test.json --noEmit` 持续作为门禁。
- 新增存储测试使用合成数据、离线运行，并覆盖双 SQLite 驱动。

### 3.5 `scripts/check-invariants.mjs` 及关联门禁

需要同步冻结并修改的路径：

- `OWNERSHIP`：`store`、`retrieval` 迁入 `storage`，见 `scripts/check-invariants.mjs:76-124`。
- G2：反向依赖判断当前固定为 `u === "store"`，见 `scripts/check-invariants.mjs:592-595`。
- G3：当前 core 新文件 `601–800` 行只警告、`>800` 行失败，见 `scripts/check-invariants.mjs:1400-1405`；`600` 行硬上限只覆盖 server/web/st-compat，见 `scripts/check-invariants.mjs:135-139`。终态要求单文件 `≤600` 行，WS-0 必须补齐 core 新文件规则。
- G6：端口与迁移路径固定为 `store/`，见 `scripts/check-invariants.mjs:1494,1712-1724`。
- 表分类：扫描目录固定为 `store/`，见 `scripts/sqlite-table-classification.mjs:91-100`。
- ST 词汇：历史迁移豁免固定为 `migrations-v100.ts`，见 `scripts/check-st-vocab-ratchet.mjs:15,31-38`。
- 活线门禁：多处运行时前缀固定为 `core/src/chat/`，见 `scripts/check-live-wiring.mjs:26,36,42,72,93,125`。
- 根出口：`packages/core/src/index.ts:4-5,65-125` 必须与存储新接口一起迁移。

### 3.6 补充冻结项

- `StoryStore` 替换为 `CoreDb` 后的公共导出清单；当前跨包 `@dramaticer/core` 引用为 `540` 行、`498` 个文件，不能只统计直接路径导入。
- `chat/` 符号向七个终态模块的归属见 ADR-0188，属于 WS-K5 的输入。
- DoD#2 的三个合成旧库版本、数据矩阵、字节级比较对象、参考输出与规范化规则见 ADR-0184、ADR-0185。
- 旧库迁移只写新文件，源库保护与失败清理见 ADR-0189。

### 3.7 冻结验证

每个冻结提交至少运行：

```bash
pnpm run invariants
pnpm run typecheck
pnpm exec vitest run --project unit packages/core/test/domain-uow-ports.test.ts packages/core/test/i4-cas-g6.test.ts packages/core/test/node-sqlite-driver.test.ts packages/core/test/sqlite-table-classification.test.ts
```

涉及迁移接口时追加：

```bash
pnpm exec vitest run --project unit packages/core/test/legacy-migration-g7.test.ts packages/core/test/stage1a-v104-migration.test.ts packages/core/test/migration-rollback.test.ts packages/core/test/wave-c2-sqlite-health.test.ts
```

## 4. 有序步骤

### K1-A：存储实现与调用方原子切换

**文件集**

- 新增 `packages/core/src/storage/schema.ts`、`packages/core/src/storage/uow.ts`、`packages/core/src/storage/core-db.ts`、`7` 个域仓储文件；路径见 ADR-0181、ADR-0182。
- 将 `packages/core/src/retrieval/` 的 `4` 个文件迁入 `packages/core/src/storage/`。
- 删除 `packages/core/src/store/` 的 `84` 个文件与 `packages/core/src/retrieval/` 目录。
- 修改 `143` 个直接导入 `store/` 的 core 源码文件、`4` 个直接导入 `retrieval/` 的源码文件、`packages/core/src/index.ts`。
- 修改直接引用旧路径或 `StoryStore` 的测试；当前测试中有 `242` 个文件出现 `StoryStore` 符号。
- 修改 `scripts/check-invariants.mjs`、`scripts/sqlite-table-classification.mjs`、`scripts/sqlite-table-classification.json`、`scripts/check-st-vocab-ratchet.mjs`、`scripts/check-live-wiring.mjs`、`scripts/gate-baseline.json` 中与存储路径、表清单、归属和活线前缀有关的条目。
- 修改 `packages/core/package.json` 仅在公开子路径确实变化时；当前包没有开放 `./store`、`./retrieval`、`./chat` 子路径。

**执行顺序**

1. 按 WS-0 冻结的 `24` 表与 `7` 域接口建立 `storage/` 实现。
2. 将现有驱动、UoW、备份、安全点、故事包、检索与仓储行为迁入新目录，保持公共行为。
3. 将全部调用方从 `StoryStore` 方法切换到 `CoreDb` 与窄端口。
4. 删除 `story-store*` 三文件及所有旧路径导出。
5. 同步修改门禁路径、表分类与归属表。
6. 运行存储、迁移、I4/G6、双驱动、跨包调用方测试。

**验证**

```bash
pnpm run invariants
pnpm run typecheck
pnpm exec vitest run --project unit packages/core/test/domain-uow-ports.test.ts packages/core/test/i4-cas-g6.test.ts packages/core/test/node-sqlite-driver.test.ts packages/core/test/store.test.ts packages/core/test/legacy-migration-g7.test.ts packages/core/test/stage1a-v104-migration.test.ts packages/core/test/migration-rollback.test.ts packages/core/test/wave-c2-sqlite-health.test.ts packages/core/test/story-purge.test.ts packages/core/test/w4-encrypted-sync.test.ts
DRAMATICER_SQLITE_DRIVER=node pnpm exec vitest run --project unit packages/core/test/domain-uow-ports.test.ts packages/core/test/i4-cas-g6.test.ts packages/core/test/node-sqlite-driver.test.ts packages/core/test/legacy-migration-g7.test.ts packages/core/test/migration-rollback.test.ts
```

验收指标：`storage/` 存在；`store/` 与 `retrieval/` 不存在；`story-store*` 三文件与 `StoryStore` 源码符号为 `0`；核心表数量进入 WS-0 冻结口径；唯一内核迁移入口存在；G1/G2/G3/G6/I1/I15 通过。

**独立恢复**

代码提交可以独立恢复。已经迁移的用户数据库不能仅靠恢复代码回到旧结构；必须保留迁移前副本，并由 K1-B 的离线工具提供可重复的前向迁移。

**无法独立切分的原因**

- `schema.ts` 的表定义决定仓储 SQL、故事包快照字段与迁移 DDL。
- `StoryStore` 在 `packages/core/src/store/story-store.ts:260-335` 统一装配全部仓储，任何单个仓储切换都会留下跨域不一致。
- `story-store-types.ts:80-531` 是运行时委托与类型签名的共同来源，删除它必须同时迁移全部调用方。
- G1/G2/G6、表分类、ST 词汇豁免与活线门禁都固定使用旧路径。
- `packages/core/src/index.ts:65-125` 同时导出存储类型、类与工具，根出口切换必须与实现同步。
- 检索从 `retrieval/` 迁入 `storage/` 会改变 `assistant/`、`chat/`、`tools/` 与测试的导入路径。

因此，新存储实现、旧目录删除、调用方切换、根出口与门禁修改必须作为一次原子提交。内部可以按上述顺序实施，但不能分成多个各自通过全部门禁的独立提交。

### K1-B：离线旧库迁移与字节级等价验证

**文件集**

- 新增 `scripts/migrate-legacy-v109.ts`。
- 新增迁移等价测试 `packages/core/test/terminal-migration.test.ts`（ADR-0184）。
- 新增 v1、v60、v109 三个合成旧库的确定性生成器与预期哈希，不提交二进制夹具（ADR-0184）。
- 如需要新的指标脚本，只允许新增独立脚本，不改 K1-A 已冻结的存储接口。

**执行顺序**

1. 用当前 v109 迁移链构造三个确定性旧库，记录源库 SHA-256 与生成参数。
2. 将每个旧库复制为两份：一份由旧路径生成参考结果，一份交给 `scripts/migrate-legacy-v109.ts`。
3. 按 WS-0 冻结的字节级口径比较结果。
4. 增加故意破坏数据的反例，确认比较器能够判红。
5. 在 `better-sqlite3` 与 `DRAMATICER_SQLITE_DRIVER=node` 下各运行一次。
6. 验证源库未被修改、失败时输出库不残留半成品。

**验证**

```bash
pnpm exec vitest run --project unit packages/core/test/terminal-migration.test.ts
DRAMATICER_SQLITE_DRIVER=node pnpm exec vitest run --project unit packages/core/test/terminal-migration.test.ts
pnpm run invariants
pnpm run typecheck
```

**实测（2026-12-14）**

- 运行时内核迁移为 `packages/core/src/store/migrations.ts` 一个文件、一个版本，新库 `user_version=1`；历史 v1–v109 链仅由 `scripts/legacy-v109/` 与离线工具使用。
- 确定性生成器版本 `k1b-deterministic-v1`，种子 `k1b-2026-12-14`，向量维度 4，页面大小 4096、`auto_vacuum=INCREMENTAL`、`journal_mode=DELETE`。
- v1 / v60 / v109 的 better-sqlite3 源库 SHA-256 分别为 `e1729cba97b2bff39ef1dce3ca1520ed23eeff4af4b0b1b20d02f622e5cde461`、`9e8b94484d897e027eb30dc0f35d8ff0ff6ef9cafb6140efed0dc05d8b22799c`、`d53473e8e092a7e73a234dc2b3a3f14af46a63ee62fa7bba9b36d0a610e58449`；node 驱动分别为 `0fc27631b38c28468091af7fdb4dadb90dcf3531430e1f256be869f76bfc6983`、`6f1cdb5e324866c3f85c3d2032975f1cbb689171594ece187f87a1e2e730bac1`、`31c1ff5a0cf7184fb8aaa7bc2bb3ed07306a28fcccdd7778cbc76fed8cb28d2c`。
- 两个驱动的规范化 SHA-256 相同：v1 `d1aa65a3a588c228aaf5526c32031201625abe2d8c993e4d48a9deaae548f3a8`、v60 `dc7ec5a734a69a2c80423f12a5a21f693b62d3d591416ad00634d6fef53848dc`、v109 `17040364afa53ce883c6bf2baca967fc3af9f4a1c31c42c2c2f6c5ddd1ea1595`。
- 比较覆盖核心结构、全部业务表数据、FTS 查询、Float32 小端向量位模式与媒体路径哈希；三个旧库差异数均为 0。数据、触发器与媒体故意破坏均判红。
- 真实 Node CLI、WAL 已提交数据、源库 SHA-256 不变、向量维度校验、扩展表保留、媒体链接独立复制、输出已存在拒绝、原地迁移拒绝、迁移失败与媒体失败清理均有测试覆盖。

**独立恢复**

代码可以独立恢复。旧库迁移只写新文件并保留源库，失败清理临时输出且不生成备份（ADR-0189）。

### K1-C：文档、归属表与验收记录

**文件集**

- `docs/synthesis/02_architecture_v2_spec.md`
- `docs/dev/reports/core-terminal-k1-plan.md`
- `docs/dev/HANDOFF.md`
- 若架构或不变量发生变化，按仓库规则在 `docs/dev/DECISIONS.md` 追加 ADR。

**执行顺序**

1. 将七个终态模块与 `storage/` 归属写入架构总案。
2. 记录 K1 实测指标、未决项与 DoD#2 比较口径。
3. 重写 `docs/dev/HANDOFF.md`，保持 `≤40` 行。
4. 运行文档与门禁检查。

**验证**

```bash
pnpm exec biome check docs/dev/reports/core-terminal-k1-plan.md docs/synthesis/02_architecture_v2_spec.md
pnpm run invariants
```

**独立恢复**

文档提交可以独立恢复。

### 步骤文件集交叉检查

| 步骤 | 是否与其他 K1 步骤共享文件 | 说明 |
|---|---|---|
| K1-A | 否 | 原子步骤，内部子步骤共享文件，不能单独提交 |
| K1-B | 否 | 只新增离线脚本、测试与夹具；依赖 K1-A 冻结的存储接口 |
| K1-C | 否 | 只修改文档与 ADR |

WS-0 是 K1 的前置提交，不计入 K1 步骤。WS-0 会创建或冻结 `storage/schema.ts`、`storage/uow.ts` 与门禁接口；K1-A 在这些冻结接口之上完成实现和路径切换。若 K1-A 需要改变冻结接口，必须回到 WS-0 重新冻结，不能局部修改后继续。

## 5. 验证口径

### 5.1 DoD#1 机器指标

| 指标 | 当前实测 | 目标 | 测量方式 |
|---|---:|---:|---|
| `core/src` 行数 | 126,430 | K1 记录当前值；WS-K5 终验 ≤45,000 | `find packages/core/src -type f \( -name '*.ts' -o -name '*.tsx' \) -print0 \| xargs -0 cat \| wc -l` |
| `core/src` 文件数 | 434 | 未定义 | `find packages/core/src -type f \( -name '*.ts' -o -name '*.tsx' \) \| wc -l` |
| 核心表 | 分类清单 128；原始 DDL 唯一名 132 | V1 24；终态 ≤26 | 按 ADR-0180 分类后对新建空库执行 `SELECT name FROM sqlite_master WHERE type='table' ORDER BY name` |
| 内核迁移 | 10 个文件、109 个顺序版本 | 1 文件、1 版本 | 运行时注册入口与版本数分别统计，均必须为 1（ADR-0183） |
| `StoryStore` 代理 | 三文件 1,844 行；源码符号 662 行、167 文件 | 0 | `test ! -e packages/core/src/store/story-store.ts` 等三文件检查；`rg -n '\bStoryStore\b' packages/core/src` 必须无输出 |
| 单文件行数 | core 当前 39 个文件超过 600 行 | 新文件 ≤600；旧文件不得增长；WS-K5 全部 ≤600 | `find packages/core/src -type f -name '*.ts' -print0 \| xargs -0 wc -l \| awk '$1>600 && $2!="total"'`；门禁规则见 ADR-0187 |

`core/src ≤45k` 是终态总指标。K1-A 完成后仍需 WS-K2 至 WS-K5 处理 `chat/`、LLM、world、director、compiler、runtime 等模块；分阶段验收口径见 ADR-0190，不能把 K1 完成误报为 DoD#1 完成。

### 5.2 DoD#2 三个合成旧库字节级等价

现有能力：

- 运行时合成旧库：`packages/core/test/legacy-migration-g7.test.ts:106-125,325-330` 覆盖 v1、v39、v60、v64、v86；`packages/core/test/stage1a-v104-migration.test.ts:13-91,99-103` 覆盖 v103、v104；`packages/core/test/migration-rollback.test.ts:48-81` 覆盖 v103/v104。
- 结构等价：`packages/core/test/wave-c2-sqlite-health.test.ts:217-266` 比较表、列、索引、触发器；`packages/core/test/story-purge.test.ts:54-96` 比较触发器；`packages/core/test/w4-encrypted-sync.test.ts:44-70` 比较 `sync_oplog` 结构。
- 数据保持：迁移测试检查指定业务行、`nodes.raw`、玩家锁、沙箱存储与资产数据。
- 现有字节断言只覆盖备份文件未被覆盖，例如 `packages/core/test/migration-rollback.test.ts:193-194,219`。

当前缺少：

1. 三个固定、可重复读取的合成旧库夹具，或等效的确定性生成器与预期哈希。
2. `scripts/migrate-legacy-v109.ts`。
3. 字节级比较对象与参考结果定义。
4. 数据库文件、规范化导出、逐表行序列化或媒体文件之间的等价规则。
5. 双驱动下的预期哈希与反例测试。

DoD#2 的“字节级等价”按 ADR-0185 比较确定性规范化 JSONL 字节，物理 SQLite 页面差异不参与。WS-0 按以下冻结内容实现 K1-B：

- 三个旧库固定为 v1、v60、v109，数据矩阵与生成参数见 ADR-0184。
- 参考结果由 K1-A 切换前的 `StoryStore.open()` 导出并冻结 SHA-256。
- 比较规范化 JSONL 字节；结构、FTS 查询、float32 位模式与媒体哈希另行断言。
- 生成库固定页面大小 4096、`auto_vacuum=INCREMENTAL`、`journal_mode=DELETE`；比较排除 WAL 与页面元数据。
- 源库只读、输出必须不存在、失败清理临时文件、不生成备份（ADR-0189）。

## 6. 风险与红线

| 红线 | 最易发生的步骤 | 具体风险与防护 |
|---|---|---|
| I15：`core` 不出现 ST 概念 | K1-A | 迁移 `migrations-v100.ts` 时改变历史 v103–v105 文本位置，会让 `scripts/check-st-vocab-ratchet.mjs:15,31-38` 的豁免失效；新存储文件不得引入 ST 术语。 |
| I1：`core` 不依赖其他工作区包 | WS-0、K1-A | `CoreDb` 不得导入 `protocol`、`canon`、`visual-stage` 或 `st-compat`；跨端 DTO 留在 `protocol`。检查点：`scripts/check-invariants.mjs:1256-1278`。 |
| G1/G2：分层与存储零反向依赖 | K1-A | `retrieval/` 迁入 `storage/` 后，若存储代码导入 `memory`、`context`、`chat` 等上层模块，会直接产生反向依赖。检查点：`scripts/check-invariants.mjs:76-124,592-595,1383-1435`。 |
| G3：单文件 ≤600 行 | K1-A | 当前 core 有 `39` 个文件超过 `600` 行，且门禁对 core 新文件 `601–800` 行只警告。迁移大文件时可能触发新文件规则；必须按职责划分，不能按行数切出无内聚碎片。 |
| G9：`protocol` 唯一 DTO 源 | WS-0、K1-A | 目标协议文件尚未齐全；`CoreDb` 接口或根出口可能重新定义跨端 DTO。检查点：`scripts/check-invariants.mjs:1141-1196,1888-1904`。 |
| I4/G6：楼层原文不可修改 | K1-A、K1-B | 合并迁移与表结构时可能遗漏 `nodes_immutable`、`nodes_no_delete`，或暴露更新/删除 `raw` 的方法。检查点：`scripts/check-invariants.mjs:1445-1497,1582-1596,1712-1724`；行为测试：`packages/core/test/i4-cas-g6.test.ts:70-137`。 |
| 核心表计数真实性 | K1-A | 通过排除表、改分类或只统计新建库来满足 `≤26`，会掩盖旧数据未迁移。必须同时检查旧库迁移后的实际表集合与业务行。 |
| DoD#2 假通过 | K1-B | 只比较少量行或结构，却称为字节级等价。比较器必须对故意修改的数据、触发器或媒体文件判红。 |
| `chat/` 提前删除 | K1-A | K1 只应改存储导入路径；提前删除 `chat/` 会使 WS-K2 至 WS-K5 缺少执行入口，并破坏活线门禁。 |
| 根入口兼容性 | K1-A | 跨包 `540` 行、`498` 个文件引用 `@dramaticer/core`，直接路径统计会漏掉这些调用方。必须使用类型检查与跨包测试覆盖。 |

## 7. 设计决策（ADR 草案）

以下 11 项已由 ADR-0180 至 ADR-0190 给出可执行决定；ADR 尚未实施，WS-0 与 K1 按这些决定冻结接口。表名单与新存储结构属于本计划新增设计，现有代码未提供 24 表定义。

1. **核心表**：V1 固定 24 张 `fact|diagnostic` 表，新增 `story_payloads` 承接未单列的故事级事实；`derived`、FTS 影子表、SQLite 内部表、临时表与已登记扩展包表不占名额（ADR-0180）。
2. **七个域仓储**：`StoryRepository`、`NarrativeRepository`、`DirectionRepository`、`KnowledgeRepository`、`RuntimeRepository`、`AssistantRepository`、`AuthoringLibraryRepository`，完整承接 32 槽位（ADR-0181）。
3. **CoreDb**：`storage/core-db.ts` 提供同步 `open()`、`repos`、`uow`、窄端口与关闭/保洁接口；v109 旧库由离线工具升级（ADR-0182）。
4. **迁移计数**：运行时只有一个迁移文件、一个版本，新库 `user_version=1`；v1–v109 历史链仅供离线迁移（ADR-0183）。
5. **合成旧库**：确定性生成 v1、v60、v109 三库，提交生成器与源库/导出 SHA-256，不提交二进制夹具（ADR-0184）。
6. **字节级等价**：比较排序与类型规范化后的 UTF-8 JSONL 字节，并单独比较结构指纹、FTS 查询、float32 位模式与媒体 SHA-256（ADR-0185）。
7. **三个协议文件**：由 `sandbox.ts`、`mcp.ts`、`sync.ts` 重命名为 `sandbox-surface.ts`、`mcp-capabilities.ts`、`sync-engine.ts`，保留包根 DTO 名称（ADR-0186）。
8. **600 行门禁**：core 新路径立即硬执行，现有 39 个超限文件单独冻结且不得增长，重命名按新路径处理（ADR-0187）。
9. **chat 归属**：40 文件按 ADR-0188 分入 domain/llm/world/director/compiler/runtime，包根符号保持兼容；WS-K1 只改存储依赖，WS-K5 删除 `chat/`。
10. **旧库迁移**：只写新文件，源库只读；同目录临时库成功后原子重命名，失败清理且不生成备份（ADR-0189）。
11. **DoD#1**：WS-0、K1-A、K1-B、K1-C 分阶段验收；`core/src ≤45,000` 与全部文件 `≤600` 在 WS-K5 完成后终验（ADR-0190）。
