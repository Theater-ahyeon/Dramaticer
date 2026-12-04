# 02：原生世界容器与多角色花名册 `native.world-codex`（迁移 `v90`）

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §2.2 的原生世界容器、多角色平等花名册（Cast）与活实体分层知识图谱 `native.world-codex`（取代内核平面世界书与单字符串 `characterPrompt` 绑架），实现四级按需供给、结构化秘密正向认知建模与存量旧故事无损惰性回退：
1. **数据库迁移 `v90` 与 `codex_revision` 指纹绑定（`packages/core/src/store/`、`context/`）**：
   - 在 `packages/core/src/store/migrations-v2.ts` 新增增量迁移 `v90`（严禁修改 `v1..v89` 历史迁移或触动不可变 Trigger）：
     - `world_axioms(id, story_id, title, content, sort_order, enabled, updated_at)`：仅存全局不变法则与时代常识（建议 500–2,000 token）；
     - `entity_profiles(entity_id PRIMARY KEY REFERENCES entities(id), story_id, role_in_story TEXT NOT NULL CHECK (role_in_story IN ('protagonist','main','supporting','background')), summary, public_profile, deep_profile, secrets_json, habits_json, updated_at)`：1:1 外键挂接既有 `entities`（不重建 `entities` 表，保全部历史外键/触发器），统一承载主角动态画像与多角色花名册；
     - `entity_relations(id, story_id, source_entity_id, relation_type, target_entity_id, note, anchor_node_id, updated_at)`：轻量一跳关系边，支持随分支演进；
     - `open_threads(id, story_id, title, status, entity_ids_json, location_entity_id, source_node_id, resolved_node_id, updated_at)`：开放因果线与伏笔图；
   - 实现对应 L0 契约、仓储端口与 `UnitOfWorkPorts` 事务窄端口，全部图谱写入统一递增 `story_kv.codex_revision`；
   - 在 `packages/core/src/context/pack-format.ts` 与 `pack.ts` 将 `codexRevision` 与 `01` 引入的 `pluginsScopeRevision` 一并纳入 `contextPackFingerprint`，实现 O(1) 精确失效重建。
2. **L0–L3 四级按需供给（`native.world-codex` 插件）**：
   - 将 `native.world-codex` 注册为 `capabilityGroup: "world-knowledge"`、`exclusivity: "exclusive"`、`scope: "story"` 插件：
     - **L0 常驻骨架（进冷前缀 BP1）**：`world_axioms` + 核心花名册底色（`protagonist` / `main`）+ 全世界实体 `summary` 一句话目录（约 200–600 字世界地图）；
     - **L1 场景确定性加载（主力，0-LLM）**：根据当前地点、在场人物与互动物品，确定性注入这些实体的 `public_profile` + 动态画像（含生活习惯），并沿 `entity_relations` 自动带出 1-hop 强关联实体的精简说明；
     - **L2 混合语义兜底（进热尾缀）**：结合本轮输入与近期上下文跑混合检索，召回未在场但语义强相关的 `deep_profile` 与过往事件；
     - **L3 按需工具深挖**：在 `快速` / `深度` 写法下注册只读工具，供模型从 L0 目录发现后按需翻阅完整 `deep_profile`（严守 I13，不强迫模型调用）。
3. **结构化秘密与正向认知建模（彻底根除粉红大象）**：
   - `secrets_json` 结构化记录 `{ id, fact, knownBy[], mistakenBeliefs: Record<actorId, string>, unlockWhen? }`；
   - 全面替换 `memory/situation.ts`（`:238-251`）、`background/plan-prepare.ts`（`:362-367`）、`background/plan-review.ts`（`:144-154`）与 `memory/view.ts` 中的“……；X、Y不知道”负向表述：前台上下文改为**正向陈述各角色当前局部认知 / 错误认知（`mistakenBeliefs`）** + 独立「私密事实（仅知情者：A）」块，**严禁在私密事实或秘密渲染块出现任何不知情者姓名**。
4. **存量旧故事无损惰性回退、防双注入与 Web 图谱工作台（`core` / `protocol` / `server` / `web`）**：
   - 当旧故事尚未建立 `entity_profiles` 行时，自动惰性回退读取 `entities.description` 作为 `public`、`notebook_versions` 作为 `dynamic`、`characterPrompt` 作为默认世界核心底色（绝不出现旧故事空白）；
   - 严格通过 `lore_entries` `migrated` 标记与 `world-knowledge` 组互斥规则（`native.world-codex` 开启时禁止同名/已迁入 `lore_entries` 与 `characterPrompt` 重复注入，确保 0 双注入）；
   - 扩展 `@dramaticer/protocol`、`server` 接口与 Web「设定 / 世界图谱」视图（全中文命名：世界法则、角色花名册、关系、私密与误解、开放伏笔，0 英文内部 schema 键）。

**Blocked by:** 01

**Status:** done

- [x] `migrations-v2.ts` 新增 `v90`（`world_axioms`、`entity_profiles` 1:1 FK、`entity_relations`、`open_threads`），`legacy-migration-g7.test.ts` 验证全迁移链与 `nodes_immutable`/`nodes_no_delete` 存续
- [x] `codex_revision` 与 `plugins.scope_revision` 纳入 `contextPackFingerprint`，图谱变更 O(1) 失效 `context_pack`
- [x] `native.world-codex` 实现 L0–L3 四级供给（BP1 冷目录、L1 确定性+1-hop、L2 语义兜底、L3 只读工具）
- [x] `secrets_json` 与正向认知渲染上线，彻底消除 `situation.ts`/`plan-prepare.ts`/`plan-review.ts` 中的“X不知道”粉红大象表述（单测断言未知者姓名不出现在秘密块中）
- [x] 旧故事无 `entity_profiles` 时惰性回退读取 `entities.description`/`notebook_versions`/`characterPrompt`；`migrated` 标记与互斥开关确保零双注入；Web 图谱面板全中文化且 `pnpm check` 全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/world-codex.test.ts packages/core/test/epistemic-positive.test.ts packages/core/test/legacy-migration-g7.test.ts`
- `rg -n "不知道" packages/core/src/memory/ packages/core/src/background/`

规格：`.scratch/p1b-converge/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.2、§3(G4/G6/G7/G9)、§4(`P1-b` `02`)

## Comments
- 完成：2026-12-04 落地数据库迁移 `v90`（`world_axioms`、`entity_profiles` 1:1 FK、`entity_relations`、`open_threads`）与 `codex_revision`/`plugins.scope_revision` 指纹失效、`native.world-codex` L0–L3 四级按需供给、结构化秘密正向认知模型（根除“X不知道”粉红大象）、旧故事惰性回退与零双注入，以及 `@dramaticer/protocol`/`server` 路由与全中文 Web「世界图谱」工作台；门禁、`invariants`、`lint` 与 targeted 单测均通过。
