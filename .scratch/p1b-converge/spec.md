# 规格：Cordis 插件生态收敛、原生次世代玩法与 Card-UI v2 一期（`p1b-converge`）

> 来源：2026-12-04 人类确认冻结总案 `docs/synthesis/02_architecture_v2_spec.md`（v4.0：Cordis 微内核与插件生态终版）第 0–5 节与 `docs/dev/DECISIONS.md`（ADR-0171）。前置里程碑 `p0a-kernel`（01–07）、`p0b-loops`（01–06）与 `p1a-decouple`（01–07）已全部闭环完成。

## 目标

在保持 `P0-a`、`P0-b`、`P1-a` 零返工与 `G1=0`、`G2=0`、`G10=0` 的微内核底座之上，落地 v4.0 Cordis 双作用域可插拔生态、原生次世代叙事插件群、务实分级 Card-UI v2 一期与全量 `UI_UX_AUDIT` P1 收口，并完成 500/1000 楼长程基线与 v4.0 扩展门禁（`G1–G10`）验收：

1. **Cordis 全局/故事双作用域装配底座与旧壳清理（`01`）**：
   - 在 L0 `packages/core/src/domain/extensions.ts` 补齐正交粗粒度能力包元数据（`origin`、`scope`、`capabilityGroup`、`exclusivity`、`conflictsWith`、`requires`、`defaultEnabled`）与最小互斥矩阵（仅 `world-knowledge` 组下 `native.world-codex` 与 `compat.st-worldbook` 互斥；`compat.st-card-sandbox` 与 `compat.st-mvu` 一律 `additive`，支持「原生大脑 + 原卡前端」跨流派自由混搭）；
   - 落地 `StoryPluginAssembler`、`StoryRuntimeManager`（`packages/server/src/runtime.ts`）与 `resolveStoryPluginSet`，把后台任务、渲染器与写域守卫下沉至故事作用域；以 `story_kv` 键 `plugins.scope_overrides` / `plugins.scope_revision` 实现原子热重载（`递增 plugins.scope_revision → dispose 旧故事运行时 → 递增 writing_revision`）；
   - 落地 4 套一键组合（`次世代原生 [默认]` / `原生引擎 + 原卡前端` / `极简纯写` / `酒馆全原样兼容`）、停用默认 `retain` 留存契约、一键将 `lore_entries` 迁入 `world-codex`（带 `migrated` 防双注入标记）与功能控制台界面；
   - 收口 `P1-a` 遗留旧壳：合并 `core/src/{director,blueprint,opening}` → `direction`（同步更新 `scripts/check-invariants.mjs` `OWNERSHIP` 与基线）、迁移 `gapPassEnabled` 活设置、删除 12/20 槽裸编辑器（`AdvancedTemplateSection`/`TemplateEditor`）、`Prefs` 空壳模型页（`tab === "model"`）与走向约束 `tension` placebo，并将生图五大块（`VisualProfileEditor`/`ImageSettings`/`AdvancedImageSection`）移出设定与设置主页，收归默认关闭的可选插件组。
2. **原生世界容器与多角色图谱 `native.world-codex`（`02`）**：
   - `packages/core/src/store/migrations-v2.ts` 新增 `v90` 迁移：`world_axioms`、`entity_profiles`（1:1 外键挂接既有 `entities` 且含 `role_in_story ∈ ('protagonist', 'main', 'supporting', 'background')`）、`entity_relations`、`open_threads`；全部变更统一递增 `story_kv.codex_revision` 并连同 `plugins.scope_revision` 纳入 `contextPackFingerprint` 实现 O(1) 失效重建；
   - 实现 L0–L3 四级按需供给（L0 冷骨架入 BP1、L1 场景 0-LLM 确定性加载+1-hop 关系、L2 混合语义进热尾缀、L3 只读工具深挖）；
   - 实现结构化秘密（`secrets_json`）与正向认知隔离：彻底消除 `situation.ts`/`plan-prepare.ts`/`plan-review.ts` 中的“X不知道”粉红大象提示词；对未迁入 `entity_profiles` 的存量旧故事提供无损惰性回退（`entities.description`、`notebook_versions`、`characterPrompt`），并凭 `migrated` 与互斥校验防止双注入。
3. **三层单调缓存与双速记忆 `native.memory-scene`（`03`）**：
   - `CompiledTurnIR` 的 `historyBlocks` 支持只追加内联场锚点块（`SceneAnchorBlock`，跨场不破坏前序历史 0 字节、妥善衔接 `breakpoints.ts` `system → user` 规则），原生 `hotSuffix` 硬控目标 `≤ 600–800` token，并在 `channel-types.ts` 与渠道设置页暴露 `1h`/`5m`（`cacheRetention`）保鲜档预设；
   - 落地双速后台结算：`Track B-Fast`（每楼 0-LLM 预筛与智能短路 + 约 150–250t 极窄 `floor_facts`，明令禁止逐楼修改内心好感）+ `Track B-Deep`（每场 6–12 楼或切场由强模型执行 `scene_review`，输出双轴情感弧光、局面卡当下动机、开放因果伏笔 `open_threads`、版本化实体自然语言与 500/1000 楼实体合并派生缓存），常规均摊 `0.8–1.2` 次/楼 `≤ 2N`（G8）；
   - 修复中文 FTS5 二字词检索死角，落库 `chunk_vectors.embedding_model_id` 防漂移（`stale` + 重建 + 检视器告警），追加相对时间坐标与零增量 `suspectedInfoLeak`/`suspectedOoc` 轻提示；把 `MemoryWikiPanel.tsx`「重新整理」假按钮接通真重算（百科锁句同主题恒胜）；全量台账一级界面中文化（`MemoryLedgerTabs.tsx`/`Dock.tsx`/`view.ts` 英文 schema 键 = 0）；清理已并入 `memory/` 的过渡目录 `core/src/world-model/`。
4. **创作交互与活体世界 `native.narrative-craft` & `native.living-world`（`04`）**：
   - 落地物理分离的 IC / OOC（`node_metadata.ooc_directive` 与 `turn_kind = "director_cue"`，在 `historyBlocks` 剥离，I8）与严格守死 I4 的段落级局部重写（`parseBlocks` 跨块守卫 + `NodesPort` CAS 新建同父兄弟节点，绝不 `UPDATE nodes`）；
   - 一键切场（触发 `scene_review`、推进时钟并开新 `SceneAnchorBlock`）、可选 30 秒开局校准（Session Zero）、文风示范片段与升级版写作拨盘（双人称独立配置、三档输入处理、防媚 User 与去油腻、`steer` 修复）；
   - 三层活体世界（0-LLM 每楼确定性时钟 → 硬 `viewpoint` 掩码异步单点 `offscreen_tick` → 受节奏锁调控的待触发幕后提案与可选 `<background>` 卡片）；将「规划」写法下沉为可手动切换的实验插件（严守 I6 纯手动切换）。
5. **原生声明式舞台面板 `native.stage-panel` 与资产安全网（`05`）**：
   - 扩展 `packages/core/src/plugins/declarative.ts` Tier 1 零代码 `stage_panel`（5 种内置安全组件：`stat_bars`、`kv_grid`、`entity_cards`、`inventory_list`、`relation_list`）；
   - 落地三开局路径（`card`、`blank`、`canon` 及 `chat`）统一的 Persona 人设库、SQLite 在线轻/全量备份与恢复；
   - 复用仓库既有 `fflate` 与 `yaml`（**零新增 npm 依赖，严守 I3**）实现开放可读的 `.dramaticer.zip` 原生无损故事包导出/导入；落地 **`G9`** 静态 DTO 扫描门禁（确保 `server` 与 `web/src/api` DTO 唯一源自 `@dramaticer/protocol`）。
6. **`st-compat` 五正交子插件解耦（`06`）**：
   - 将捆绑式 `host-extensions.ts` 拆为可任意单独开关的全局 `compat.st-importer`（默认原生拆包升级同时无损保留原卡前端与正则资产 + `xiaobaix-tasks` 提示）与故事级 `compat.st-worldbook`（仅与 `native.world-codex` 互斥，原样激活 + `Transport Rewriter`）、`compat.st-preset`（全保真宏/`SPreset`/降级报告）、`compat.st-mvu`（`mvu.*` 写域隔离 + 原生状态单向只读投影）。
7. **`compat.st-card-sandbox` Card-UI v2 一期（`07`）**：
   - 顶层 Portal `StorySandboxHost`（零重挂与永久关闭逃生舱，支持 `overlay` 声明式入口）+ 轻量 `FloorSandbox` + 故事级父代管事件总线；
   - `/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)` 外置静态端点（`async=false`、`crossorigin="anonymous"`、延迟 `DOMContentLoaded`、Cookie 认证旁路且无重定向、仅限 `/sandbox-assets/*` 的窄 CORS）；
   - 修复 `domains.ts`（分块全量扫描 + `//host` + `assertSandboxDomain` 硬拒回环与内网 SSRF）与分层桥限额（512 KB JSON + 令牌桶）；
   - 新增 `sandbox_storage` 表（M5）+ 零 `allow-same-origin` 同步预水合 `Proxy localStorage`、按需本地 `$`/`_`/`toastr`/`window.Mvu`/只读 `SillyTavern.getContext()`（混搭模式暴露原生只读投影）；将运行时从旧 5 能力 `domain/sandbox.ts` 迁至 L0 13 能力 `domain/extensions.ts` + `readStorySandboxGrantedCapabilities()`（高权限默认关）；头楼 `setChatMessages` CAS 建兄弟节点 + 非头楼只读保护（`is_hidden` 走 `PluginDisplayState`）+ 三分组分指令 CSP。
8. **`UI_UX_AUDIT` P1 收口、长程基准与全量 v4.0 门禁验收（`08`）**：
   - 修完 `UI_UX_AUDIT` `P1-1`…`P1-10`；
   - 跑通离线 500/1000 楼长程召回与开放伏笔/正向知情 A/B 基准测试；
   - 通过纯原生 / 原生大脑+原卡前端混搭 / 酒馆全原样三态插件热切换及 Card-UI v2 一期安全/CSP/SSRF Playwright E2E，实现全量 `G1–G10`（含 v4.0 `G4`/`G6`/`G8`/`G9`/`G10` 扩展）与 `pnpm check` / `pnpm e2e` 全绿。

## 8 张粗粒度工单及依赖拓扑

严格控制为 8 张可独立验证的垂直切片工单：

1. **`01-cordis-plugin-assembly-shell-cleanup.md`**（`Blocked by: none`）
   - L0 `domain/extensions.ts` Cordis 能力组元数据与最小互斥矩阵；`StoryPluginAssembler`、`StoryRuntimeManager`、`resolveStoryPluginSet` 与 `story_kv`（`plugins.scope_overrides`/`scope_revision`）原子热重载；4 套 Profiles、`retain` 留存与一键 `lore_entries` 迁移、插件控制台 UI；合并 `director`/`blueprint`/`opening` → `direction`（更新 `check-invariants.mjs` 与基线）、迁移 `gapPassEnabled`、删除 12/20 槽裸编辑器/空壳模型页/`tension` placebo、迁出生图五大块。
2. **`02-native-world-codex.md`**（`Blocked by: 01`）
   - 迁移 `v90`（`world_axioms`、`entity_profiles`、`entity_relations`、`open_threads`）与 `codex_revision` 指纹绑定；L0–L3 四级供给；结构化秘密与正向认知建模（彻底清除 `situation.ts`/`plan-prepare.ts`/`plan-review.ts` 粉红大象）；旧故事无损惰性回退与防双注入。
3. **`03-three-tier-cache-memory-scene.md`**（`Blocked by: 01, 02`）
   - `historyBlocks` 内联 `SceneAnchorBlock`（跨场前序 0 字节破坏，衔接 `breakpoints.ts`）、原生 `hotSuffix ≤ 800t` 与渠道 `1h`/`5m` TTL；双速 `native.memory-scene`（`Track B-Fast` 0-LLM 预筛与极窄 `floor_facts` 禁改内心好感 + `Track B-Deep` 场末强模型 `scene_review` 与 500/1000 楼实体合并缓存，满足 `≤ 2N`）；中文 FTS5 二字词修复 + `embedding_model_id` 漂移守卫 + 相对时间坐标 + `suspectedInfoLeak`/`suspectedOoc` 轻提示；「重新整理」接真重算 + 台账全中文化（0 英文键）；清理并入 `memory/` 的 `core/src/world-model/`。
4. **`04-native-narrative-craft-living-world.md`**（`Blocked by: 01, 02, 03`）
   - 物理 IC/OOC 分离（`node_metadata.ooc_directive` 与 `turn_kind = "director_cue"`，I8 剥离）与 I4 段落局部重写（`NodesPort` CAS 兄弟节点 + `parseBlocks` 守卫）；一键切场、可选 30s Session Zero 校准、文风示范与升级版写作拨盘（双人称/三档输入/防媚去油腻/`steer` 修复）；三层活体世界（0-LLM 时钟 → 掩码异步 `offscreen_tick` → 节奏锁提案与可选 `<background>` 卡片）；「规划」写法下沉为手动开启实验插件（严守 I6）。
5. **`05-native-stage-panel-asset-safety.md`**（`Blocked by: 01, 02`）
   - 扩展 `declarative.ts` Tier 1 `stage_panel`（5 种安全组件）；三开局统一 Persona 人设库；SQLite 在线轻/全量备份恢复；复用 `fflate` + `yaml`（零新依赖，I3）的开放 `.dramaticer.zip` 故事包；实现 **`G9`** 静态 DTO 扫描门禁。
6. **`06-st-compat-orthogonal-subplugins.md`**（`Blocked by: 01, 02, 04`）
   - 拆解 `st-compat` 为全局 `compat.st-importer`（默认原生拆包并保留原卡前端资产 + `xiaobaix-tasks` 提示）及故事级 `compat.st-worldbook`（仅与 `world-codex` 互斥，原样激活 + `Transport Rewriter`）、`compat.st-preset`（全保真宏/`SPreset`/降级报告）、`compat.st-mvu`（`mvu.*` 写域隔离 + 原生只读投影）。
7. **`07-compat-st-card-sandbox-phase1.md`**（`Blocked by: 01, 05, 06`）
   - Card-UI v2 一期：`StorySandboxHost` Portal + `FloorSandbox` + 事件总线、`/sandbox-assets/<bootNonce>/`（`async=false`、`crossorigin="anonymous"`、延迟 `DOMContentLoaded`、Cookie 旁路、窄 CORS）、`domains.ts` 全量扫描 + `assertSandboxDomain` 防 SSRF、512 KB 桥限额、`sandbox_storage` 表（M5）+ 零 `allow-same-origin` `Proxy localStorage` + 本地垫片 + 原生只读投影、迁移至 L0 13 能力模型（高权限默认关）、头楼 CAS + 非头只读 + 三分组分指令 CSP。
8. **`08-p1-ui-closeout-long-range-gates.md`**（`Blocked by: 01, 02, 03, 04, 05, 06, 07`）
   - 修复 `UI_UX_AUDIT` `P1-1`…`P1-10`；500/1000 楼长程召回与因果伏笔/正向知情 A/B 测试；三态插件热切换与 Card-UI v2 一期安全/CSP/SSRF Playwright E2E；落地并跑通全部 v4.0 `G1–G10`（`G1=0`、`G2=0`、`G9=0`、`G10=0`）与 `pnpm check` / `pnpm e2e`。

依赖拓扑：
```
01 ─┬─▶ 02 ─┬─▶ 03 ──▶ 04 ────────┬─▶ 06 ──┐
    │       ├────────▶ 05 ────────┴────────┼─▶ 07 ──▶ 08
    └───────┴──────────────────────────────┘
```

## 核心接口契约

- **`packages/core/src/domain/extensions.ts`**：
  - 维持 5 点总线常量 `CORE_EXTENSION_POINTS`、`CORE_BUS_EVENTS`、`CORE_BUS_SERVICES` 与 13 项 `SANDBOX_BRIDGE_CAPABILITIES`（5 项高权限 `HIGH_PRIVILEGE_SANDBOX_CAPABILITIES` 默认关闭）；
  - 新增 Cordis 插件元数据契约（`PluginOrigin`、`PluginScope`、`CapabilityGroup`、`PluginExclusivity`、`CordisPluginDescriptor`、`StoryPluginProfileId`、`resolveStoryPluginSet` 冲突校验器）。
- **`packages/core/src/store/migrations-v2.ts`**：
  - 按工单顺序增量追加（绝不修改 `v1..v89` 与既有不可变 Trigger）：
    - `v90`（`02`）：`world_axioms`、`entity_profiles`（FK `entities(id)`）、`entity_relations`、`open_threads`；
    - 后续增量迁移（`03`/`04`/`05`/`07`）：`chunk_vectors.embedding_model_id`、`node_metadata` 扩展列（`ooc_directive`、`turn_kind`、`rewrite_source_node_id`、`rewrite_range_json`）、`personas`、`sandbox_storage`。
- **`packages/core/src/domain/compiled-turn.ts` & `packages/core/src/context/pack-format.ts`**：
  - `CompiledHistoryBlock` 扩展或联合支持内联 `SceneAnchorBlock`（绑定 `sceneStartNodeId` 与不可变锚点哈希）；`contextPackFingerprint` 纳入 `codexRevision` 与 `pluginsScopeRevision`。
- **`packages/protocol/src/`（G9 唯一跨端权威）**：
  - 导出插件控制台与作用域配置 DTO（`StoryPluginScopeState`、`StoryPluginProfileId`）、`world-codex` 视图与编辑 DTO、渠道 `cacheRetention` 字段、双速记忆/局部重写/切场/写作拨盘/活体世界提案 DTO、Persona/备份恢复/`.dramaticer.zip` DTO、沙箱资产与三分组 CSP 审批 DTO。
- **`packages/server/src/`（`runtime.ts`、`background.ts`、`renderers.ts`、`routes-*.ts`）**：
  - 引入 `StoryPluginAssembler` 与 `StoryRuntimeManager` 故事作用域装配与 `dispose()`；新增 `/api/stories/:id/plugins*`、`/api/personas*`、`/api/backup*`、`/api/restore*`、`/api/stories/:id/export-pack`、`/api/stories/from-pack` 与 `/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)`。

## 架构与不变量约束

- **I1 / I15（内核零 ST 与无环分层）**：`packages/core/src/` 零 ST 术语（含注释）且零依赖其他工作区包；合入 `director`/`blueprint`/`opening` → `direction` 与清理 `world-model/` 时须同步更新 `scripts/check-invariants.mjs` `OWNERSHIP` 与 `--write-baseline`，保持 `G1 = 0`、`G2 = 0`、`G10 = 0`；L0 `domain/` 仅暴露领域中性通用原语。
- **I3（零未登记运行时依赖）**：`.dramaticer.zip` 直接复用已登记的 `fflate` 与 `yaml`，`vendor/` 沙箱本地脚本纳入自有静态资产管线，不新增任何未在 `docs/dev/DEPENDENCIES.md` 与 `DECISIONS.md` 登记的 npm 依赖。
- **I4 / G6 / I8（不可变原文与三视图派生）**：全链维持 `nodes_immutable` 与无条件 `nodes_no_delete` Trigger；IC/OOC 锚点、段落局部重写、头楼沙箱 `setChatMessages` 均通过 `NodesPort` CAS 创建节点或写入只读 `node_metadata` / `PluginDisplayState`，绝不 `UPDATE`/`DELETE` `nodes`；OOC `director_cue` 从 `historyBlocks` 剥离。
- **I6 / G8（纯手动写法与双速预算）**：不新增任何程序自动切换 `turnMode` 路径；「规划」下沉为手动开启实验插件；双速 `Track B-Fast` + `Track B-Deep` 均摊调用严格 `≤ 2N`（目标 `0.8–1.2N`）。
- **I12 / I16 / G5（唯一事务与写域隔离）**：所有跨域写入走同步防 `async` `UnitOfWork.run(...)`；`compat.st-mvu` 与沙箱状态写域锁死 `mvu.*`，严守祖先路径 `player_edits` 锁。
- **I18 / 沙箱零 `allow-same-origin`**：全仓（`web/src`、`core/src`、`st-compat/src`）严禁出现 `allow-same-origin`；高权限沙箱能力默认关闭；`assertSandboxDomain` 阻断回环与内网 SSRF；三分组 CSP 阻断图床执行脚本并禁止 `/sandbox-assets/` 进入 `connect-src`。
- **G7 / G9 / 仓库卫生**：一级界面 0 英文内部 schema 键，全用 `GLOSSARY.md` 中文词汇；新增跨端 DTO 全部经 `packages/protocol` 导出并通过 `G9` 静态扫描；根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁暂存或提交，禁止 `git add -A`。

## 不做

- 不在 `P1-b` 实施 Card-UI v2 二期实验项（完整 `indexedDB` 垫片、非头楼跨楼分叉 `mutateFloors`、未确认卡片自发 `backgroundGenerate`——不阻塞 `P1-b` 主线）。
- 不在 `P1-b` 提前抽离 `packages/visual-stage`、`packages/canon`（`store/repos/canon.ts` 仍豁免至 `P2`）、应用层 `worldsmith`、`UI_UX_AUDIT` P2 视觉打磨或跨端打包 Spike（均归 `P2`），也不执行 `P3` 打包。
- 不在单元测试访问网络或读取/提交私有数据（I2/I10/I14）。
- 不松动 `nodes_no_delete` Trigger，也不把 `turnMode` 改为程序自动切换。
