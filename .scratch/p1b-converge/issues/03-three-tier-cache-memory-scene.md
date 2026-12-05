# 03：三层单调缓存、双速记忆 `native.memory-scene` 与检索硬化

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §2.3 与 §2.4 的三层单调缓存架构（修正切场破缓存悖论）及认知级双速记忆插件 `native.memory-scene`，同步修补长程中文检索死角、embedding 漂移守卫、真重算刷新与台账一级界面全中文化，并清理过渡目录 `core/src/world-model/`：
1. **三层单调只追加缓存与渠道 TTL 保鲜档（`domain/compiled-turn.ts`、`context/compiler.ts`、`llm/breakpoints.ts`、`llm/channel-types.ts`、`web`）**：
   - **内联只追加场锚点（`SceneAnchorBlock`）**：在 `CompiledHistoryBlock` / `historyBlocks` 引入绑定 `sceneStartNodeId` 与不可变锚点哈希的 `SceneAnchorBlock`，仅在每场第 1 楼之前一次性追加进历史流，严禁把可变当前场快照放到 `historyBlocks` 之前；跨场切换对前序全部楼层保持 **0 字节破坏**，且随旧场被双水位滚动归档入 `chapterArchives` 时一并优雅移出；妥善处理 `breakpoints.ts`（`:134-144`）中 `historyBlocks` 内 `role: "system"` 转 `user` 规则，确保锚点既不被 `collapseSystemMessages` 提到冷前缀，也不击穿既有楼层前缀字节；
   - **超薄 `hotSuffix`（原生目标 `<= 600–800` tokens）**：仅承载本场内增量状态 delta、刚命中的 1–2 条相关旧事/开放伏笔、本轮 OOC/导演/改这句指令与轻量尾部契约，接入 G4 契约校验与 Trace 分段 token 统计；
   - **渠道 TTL 保鲜档预设**：在 `llm/channel-types.ts`（`LlmChannelConfig` / `ChannelYamlInput` / YAML 编解码）、`@dramaticer/protocol` 与 Web 渠道设置表单暴露 `cacheRetention`（`1h` 长间隔 / `5m` 标准 / 关闭），打通至 `pi-channel.ts` 与 `breakpoints.ts`。
2. **双速后台结算 `native.memory-scene`（`background/`、`memory/`、`ledger/`）**：
   - **`Track B-Fast`（每楼极速硬事实 / 智能短路，重构 `background/scene-log-job.ts`）**：
     - 先跑 **0-LLM 预筛**（禁用词表、高熵专有名词泄密初筛、实体名/地点词/动作词信号）；若正文短且无硬事实变化信号（如纯日常斗嘴），直接短路跳过本楼 LLM 提取并写入 Trace；
     - 收窄提取 Schema 为 **`floor_facts`（约 150–250 output tokens）**：仅抽取 ① 在场者增减与当前地点（保证 L1 场景加载与 Dock 100% 实时准确）、② 强结构化硬状态变更（时间、明确数值、关键持有物、显性伤势，经受守网关受祖先 `player_edits` 锁保护）、③ 显性秘密传播、④ 零增量 `suspectedInfoLeak` / `suspectedOoc` 轻提示；**明确禁止每楼调用修改内心好感（`affectionInner`）与深层关系**；
   - **`Track B-Deep`（每场 6–12 楼或切场触发深度复盘 `scene_review`，升级 `background/scene-archive-job.ts` & `ledger/scene-archive.ts`）**：
     - 优先使用更强模型（或更高思考档）一次读完整场 6–12 楼语境，统一产出：① 软心理与双轴情感弧光（`affectionInner` / `affectionOuter` / `inertia` / `turningPoint`）；② 局面卡「在场角色当下动机与暗流」（每人 1 句：表面态度 / 真实诉求 / 正在隐瞒什么）；③ `open_threads`（开放因果线与伏笔图）的新增、推进与兑现；④ 版本化实体自然语言状态块（含「自身实况」「外界口碑」及兼容旧库的 `base_profile_dirty` 投影桥接）+ 500/1000 楼**实体合并派生缓存**（抑噪），并复核本场偏置硬事实（绝不覆盖玩家锁）；
   - **I11 预算账本**：常规总调用均摊约 `0.8–1.2` 次/楼，严格 `<= 2N`（接入 G8 双速契约测试）。
3. **长程检索硬化、零增量穿帮哨兵与既有记忆界面收口（`domain/retrieval.ts`、`retrieval/`、`memory/`、`store/`、`web/src/v4/`）**：
   - **中文 FTS5 二字词死角修复**：改造 `domain/retrieval.ts`（`buildTrigramQuery` `minQueryChars: 3` 盲区）与 `retrieval/chunk-index.ts`，增加中文 2-字 bigram / 本地轻量分词回退，确保两字人名/物名（如“林雪”“旧信”）100% 稳定召回；
   - **`embedding_model_id` 漂移守卫**：增量迁移为 `chunk_vectors` 增加 `embedding_model_id` 列（`memory-vectors.ts`），启动或切换 embedding 渠道模型不匹配时立即标 `stale`、触发后台重建并在检视器高亮中文告警；支持 `excludedLorePatterns` 与 `batchMaxFloors`；
   - **相对时间坐标、禁元话语与轻提示**：记忆事件注入基于 `storyTime` 差值标注相对时间坐标（如「距今 12 天前 · 第 38 楼」）；硬禁旁白元话语；在楼层角落为 `suspectedInfoLeak` / `suspectedOoc` / 命中禁用词展示非阻塞中文轻提示（「疑似信息差穿帮 / 人设偏离 / 命中禁用词 → 一键改这句或按此原因重写」）；
   - **真重算「重新整理」与百科锁恒胜**：将 `MemoryWikiPanel.tsx`（`:400-409`）假刷新按钮接通服务端真实汇编重算接口，同主题百科锁定句恒胜（`view-wiki.ts`）；
   - **台账一级界面全中文化（修复 `P1-5`）**：在 `memory/view.ts`、`MemoryLedgerTabs.tsx`（`:48-67`）与 `Dock.tsx`（`:258`）建立完整中文展示映射（如 `character`/`clue`/`tier`/`lead`/`minor`/`open` 全部映射为 `GLOSSARY.md` 中文词汇），使一级界面英文内部 schema 键 = `0`；
   - **删除过渡目录 `core/src/world-model/`**：确认 `world-model/` 能力全部并入 `memory/` 后迁清剩余引用（`chat/ledger-providers.ts`、`chat/builtin-plugins.ts`、`chat/slot-plugins.ts`、`core/src/index.ts`）并删除 `packages/core/src/world-model/`，同步更新 `scripts/check-invariants.mjs` `OWNERSHIP`、`docs/synthesis/02_architecture_v2_spec.md §1.1` 与 `--write-baseline`，保持 `G1 = 0`、`G2 = 0`。

**Blocked by:** 01, 02

**Status:** done

- [x] `SceneAnchorBlock` 在 `historyBlocks` 按场第 1 楼前只追加插入，跨场切换前序楼层 0 字节破坏且 `breakpoints.ts` 正确处理不破缓存；原生 `hotSuffix <= 800t`；渠道 `cacheRetention`（`1h`/`5m`）贯通配置与 UI
- [x] `Track B-Fast`（0-LLM 预筛/短路 + 150–250t `floor_facts` 禁改内心好感）与 `Track B-Deep`（场末强模型 `scene_review` 含双轴情感、动机、伏笔图、版本化实体及实体合并派生缓存）上线，均摊调用 `<= 2N`（G8）
- [x] 中文 FTS5 二字词检索通过单测；`chunk_vectors.embedding_model_id` 漂移检测标 `stale`、支持重建并在检视器告警
- [x] 注入事件带相对时间坐标；零增量 `suspectedInfoLeak`/`suspectedOoc` 在楼层角落展示非阻塞操作提示；`MemoryWikiPanel`「重新整理」接通真实重算且锁句恒胜
- [x] `MemoryLedgerTabs.tsx` / `Dock.tsx` / `view.ts` 完成全中文化（一级界面英文 schema 键 = 0）；`core/src/world-model/` 已并入删除并同步 `OWNERSHIP` 与 `--write-baseline`（`G1=0`、`G2=0`）
- [x] `pnpm check` 与对应单测（G4/G8/中文检索/漂移/双速预算）全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/compiled-turn-g4.test.ts packages/core/test/background-budget-g8.test.ts packages/core/test/memory-dual-speed.test.ts packages/core/test/retrieval-zh-drift.test.ts`
- `rg -n "world-model" packages/`

规格：`.scratch/p1b-converge/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.1、§2.3、§2.4、§3(G4/G7/G8)、§4(`P1-b` `03`)

## Comments

- 2026-12-05（worker_t03）：完成 03 工单 6 个垂直切片（三层单调缓存 `SceneAnchorBlock`/`hotSuffix <= 800t`/`cacheRetention`、双速 `native.memory-scene` + G8 `<= 2N`、`v91` 中文二字 bigram 检索/向量模型漂移守卫/设置、相对时间/禁第四面墙/角标轻提示/百科真重算与同主题锁恒胜/L1 台账全中文化/`lookupCodexEntries` secret 叠加、并入删除 `core/src/world-model/` 并同步基线，以及单测/路由测试/E2E 全量验证），待 Verification Wave 复核验收（未执行 git commit）。
- 完成：2026-12-05 Ticket 03 Iteration 2 通过 pnpm check (332 文件 / 2791 用例)、budget.mjs (134.5/200 KB JS)、8 项 Playwright E2E (28/28)、8/8 对抗探针及法证审计 (CLEAN)。
