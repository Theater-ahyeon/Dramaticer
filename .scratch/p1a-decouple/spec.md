# 规格：架构降熵解耦、5 点扩展总线与后台韧性（`p1a-decouple`）

> 来源：2026-12-03 人类确认冻结总案 `docs/synthesis/02_architecture_v2_spec.md`（v3.6）第 1、2.6.1、3、4 节（`P1-a`）与 `docs/agents/governance.md`。前置里程碑 `p0a-kernel`（01–07）与 `p0b-loops`（01–06，`86db4332`）已全部完成。

## 目标

以「第一天理想态」完成 `packages/core`、`packages/server` 与 `packages/web` 的纯结构降熵解耦，收口 5 点核心扩展总线与三档安全模型，补齐后台静默失败补偿闭环与首个 100 楼离线合成基线，彻底清零核心架构环与 Store 反引（`G1 = 0`、`G2 = 0`、`G10 = 0`）：

1. **完整 L0 契约下沉、`UnitOfWork` 唯一事务入口（G5）与 `store/` 零反引（`G2 = 0`）**：
   - 将 `packages/core/src/store/*` 与 L0/L1 根文件（`trace.ts`、`entity.ts`、`run-log.ts`、`sandbox/`、`retrieval/`）中引用的纯类型、默认值常量、路径/状态校验与纯文本切分契约全量下沉至 `packages/core/src/domain/`（L0）；
   - 扩展 `UnitOfWorkPorts`（`packages/core/src/domain/ports.ts` + `store/uow.ts`）覆盖所有跨域事务写端口，将 `packages/core/src/` 中残余 11 处、`packages/st-compat/src/chat-import.ts` 1 处（共 12 处生产调用）及 3 处测试中的 `runInTransaction` 全部迁至 `uow.run(...)` 并彻底删除 `@deprecated StoryStore.runInTransaction`；
   - 解除 `StoreRepo`（`store/repos/base.ts`）对 `StoryStore` 的直接耦合，改为注入 `Database` + 窄端口/窄回调（覆盖 ~9 处跨仓储调用），清零 `scripts/gate-baseline.json` 全部 `14` 个 `storeReverse` 子域与 `11` 条 L1 层序违例边，达成 **`G2 = 0`**。
2. **四层全序无环 DAG（`G1 = 0`，严格遵守 R6 破环纪律）**：
   - 依据 `docs/synthesis/02_architecture_v2_spec.md` §1.1 与 `scripts/check-invariants.mjs` `OWNERSHIP` 全序表，逐层破除 L3 `plugins` 倒挂（将内置插件装配迁回所属域 `tools/tool-plugins.ts`、`background/job-plugins.ts`、`chat/slot-plugins.ts`、`chat/builtin-plugins.ts`、`blocks/default-types.ts`）、`tools -> chat/{draft,notes}`、L2 链条反向（含 6 个域 `-> background/types.ts`、L2 跨层直引与后台任务编排回流 L3/窄回调反转）以及同子域内文件环；
   - 将 `scripts/gate-baseline.json` 中 `170` 条 `cyclicSubEdges`（1 个 26 所有者巨型 SCC）、`275` 条 `cyclicFileEdges`（1 个 92 文件 SCC）与 `56` 条 `orderEdges` 全部降至 **`0 / 0 / 0`**（`G1 = 0`）。
3. **超大文件内聚拆分与 Tier A 废弃表清理（G3 / G6）**：
   - 在 `G1 = 0`、`G2 = 0` 达成后再拆文件（绝不在未破环前移动/重命名带环文件，严守 R6），按内聚职责拆分 `packages/core/src/` 中除豁免文件 `store/repos/canon.ts`（2,486 行，P2 迁出 `packages/canon`）外的全部 **15 个 `>1,000` 行巨型文件**至 `<= 600–800` 行/文件（严禁命中 `FRAGMENT_RE` 禁名，并兼顾临界文件 `store/story-store.ts` 991、`store/repos/director-lines.ts` 982 防越线）；
   - 拆分 `store/migrations.ts` 时严守 `check-invariants.mjs` G6 规则（文件保留于 `packages/core/src/store/migrations*.ts` 扁平命名）且 **不得修改或合并 `v1..v86` 历史迁移序列**，确保 `legacy-migration-g7.test.ts` 与 `nodes_immutable`/`nodes_no_delete` 双 Trigger 校验无损通过；
   - 在 `packages/core/src/store/migrations-v2.ts` 新增 `v88` 清理 **Tier A 6 张真正孤立废弃表**（`world_wiki_revisions`、`node_text` + `nodes_fts_insert`/`nodes_fts_delete`、`entity_candidates`、`event_pool`、`story_director_bits`、`story_director_bit_judgments`）并删去对应死读写与未使用的 `StoryStore` 死方法；**严禁在 P1-a 提前删除 Tier B 过渡活跃表**（`gap_pass_runs`、`ledger_change_cards`、`story_arcs`/`sequences`/`beats`、`director_*`、`scene_analyses`、`context_templates`、`opening_*` 等，留待 `P1-b` 语义收敛）。
4. **5 点核心扩展总线（`G10 = 0`）、三档安全模型（I18）与 `server` 全面解耦 `@dramaticer/st-compat`**：
   - 收口 `CORE_EXTENSION_POINTS`（`content.codec`、`context.contributor`、`world.schemaAndGuard`、`world.gapJob`、`view.stageAndBlock`），消除 `KernelSurface`（5 处总线转发方法）与 `LiteKernel.service<T>`（1 处）及 `EventBus`/`PluginContext` 的任意字符串逃逸，强类型绑定 `CORE_BUS_EVENTS` / `CORE_BUS_SERVICES` 并更新 `check-invariants.mjs` G10 AST 校验，使 `gate-baseline.json` `bus: 6 -> 0`（`G10 = 0`）；
   - 固化三档安全模型（Tier 1 声明式规则零代码执行；Tier 2 沙箱 iframe 严格 `sandbox="allow-scripts"` 无 `allow-same-origin` 且 `HIGH_PRIVILEGE_SANDBOX_CAPABILITIES` 默认关闭；Tier 3 `CodePluginRuntime` Worker 消息边界权限门控与安装清单，严守 I18）；
   - 在 L0 `domain/extensions.ts` 定义领域中性的 `ContentCodecRegistry`（`content.codec`）与 `FloorRendererProviderRegistry`（`view.stageAndBlock`），在 `packages/st-compat` 提供 `createStCompatHostExtensions()` 适配器；彻底移除 `packages/server/src/` 全部 **7 个文件**（`renderers.ts`、`routes-sandbox.ts`、`routes-card.ts`、`routes-stories.ts`、`routes-canon.ts`、`routes-chat-transfer.ts`、`routes-media.ts`）对 `@dramaticer/st-compat` 的直接导入，仅在 `server.ts`/`cli.ts` 唯一组合根注入，并新增架构门禁规则锁死该边界。
5. **Web `web/src/chat/` 迁出消亡、`helper-sandbox.ts` 删除与 Web 巨型文件内聚拆分**：
   - 处置 `packages/web/src/chat/` 全部 15 个文件：删除零生产调用方的平行冗余 `helper-sandbox.ts`（连同 `test/helper-sandbox.test.ts` 与 `e2e/helper-sandbox.spec.ts`）；将 `floor-sandbox.ts` 与 `sandbox.ts` 迁至 `packages/web/src/sandbox/`；将其余 12 个活跃模块迁至 `packages/web/src/v4/`；更新全仓引用后删除空的 `packages/web/src/chat/` 目录；
   - 按内聚职责拆分 `packages/web/src/` 中全部 7 个 `>800` 行 TypeScript/TSX 巨型文件（`Play.tsx`、`Memory.tsx`、`AssistantDrawer.tsx`、`api/client.ts`、`AdvancedSettings.tsx`、`VisualProfileEditor.tsx`、`CanonBook.tsx`）至 `<= 600–800` 行，保持 `v4.css`/`panels.css` 与 `design-tokens.test.ts` 兼容，守住 `budget.mjs`（首屏 JS `<= 200 KB` gzip、CSS `<= 40 KB` gzip、字体 `0` 个），并顺带清理 `P0-b` 遗留小项（`.metahint` 样式、`confirmedModeRef`、`rememberWritingMode` 校验后置、`ToastProvider` 悬停/聚焦保留）。
6. **后台双轨韧性（`§2.6.1`）：Dock 健康状态灯、范围提交与共享祖先安全的 `Replay from Node` 及连续失败横幅**：
   - `migrations-v2.ts` 新增 `v89`：`replay_runs` 表（`status: 'staging' | 'committed' | 'failed'`、`mode: 'deterministic' | 'llm'`、`branch_path_hash`、`start_node_id`、`end_node_id`、`replay_generation`、`failed_node_id`、`error`）、`memory_events` 与 `state_diffs` 新增 ADD-only 列 `replay_generation`（不触动 `memory_events_immutable` / `memory_events_no_delete` 行级 Trigger），以及 `replay_stale_branches` 跟踪受影响兄弟分支；
   - 实现只读已提交代次查询（严禁混读 `'staging'`/`'failed'` 半成品，严禁 `UPDATE`/`DELETE` `memory_events`）、0-LLM 确定性重算（按有效 `state_diffs` 重建快照并严格尊重 `player_edits` 祖先锁）与 N-LLM `Replay from Node`（使用 `exempt_replay` 预算豁免、`uow.run` 原子从 `staging -> committed` 转正、CAS/路径失配自动标记 `failed` + `needs_replay`、共享祖先分叉仅作用于当前分支并把兄弟分支下游标记 `stale`）；
   - 打通 `@dramaticer/protocol`、`POST /api/stories/:id/background/replay`、`GET /api/stories/:id/background/health`、前端 `Dock.tsx` 常驻 `green`/`yellow`/`red` 健康灯（点击直达失败楼层 `#floor-${nodeId}` 并可触发 0-LLM 重算或 N-LLM 重放）与 `BackgroundNotice.tsx` 非阻塞连续失败降级横幅。
7. **首个离线确定性 100 楼合成基线与全量 `P1-a` E2E 验收**：
   - 建设离线确定性 100 楼合成基准测试（零网络、零私有数据，守死 I1/I2/I10/I14），复用 `runChatTurn`、`compileChatTurn`、`reconcileRollingArchiveForNode` 与注入确定性时钟的 TTL 模拟写入客户端，采集并校验 **冷前缀字节稳定率 `>= 95%`**、`prefixRebuildReason`、BP1/BP2/BP3 断点单调性与模拟人类 3–8 分钟阅读间隔下的 TTL `cached_tokens` 命中率，输出脱敏统计基线报告；
   - 补齐 `P1-a` Playwright E2E（Dock 健康灯点击跳转 + `Replay from Node` + 兄弟分支 `stale` + 连续失败横幅），并通过全量 `pnpm check`（含 `G1=0`、`G2=0`、`G3`、`G5`、`G6`、`G7`、`G8`、`G10=0`）、`budget.mjs` 与 `pnpm e2e`。

## 架构与不变量约束

- **I1 / I15（内核零 ST 依赖）**：`packages/core/src/` 严禁出现任何 ST 概念、术语（含注释）或对其他工作区包的导入；`server` 除启动组合根外严禁导入 `@dramaticer/st-compat`，一切编解码与楼层渲染扩展均经 `content.codec` 与 `view.stageAndBlock` 注册表消费。
- **I4 / G6（原文不可变与历史迁移兼容）**：绝不修改 `migrations.ts` `v1..v86` 历史迁移；所有表清理（`v88`）与重放表新增（`v89`）一律以增量方式追加至 `packages/core/src/store/migrations-v2.ts`；`nodes_immutable`、`nodes_no_delete`、`memory_events_immutable`、`memory_events_no_delete` 四道 Trigger 全链后必须完整存续；`ALTER TABLE ... ADD COLUMN replay_generation` 为 DDL 不触发行级 Trigger，须在 `legacy-migration-g7.test.ts` 实测验证；绝不出现任何修改或删除 `nodes.raw` / `memory_events` 历史行的逻辑。
- **G1 / R6（严格四层全序无环与破环纪律）**：新增或拆分后的每个 `packages/core/src/` 顶层目录/根文件必须在 `scripts/check-invariants.mjs` `OWNERSHIP` 中注册。在完成 `G1 = 0` 与 `G2 = 0` 之前，禁止移动或重命名尚在环中的文件；最终锁定 `cyclicSubEdges = 0`、`cyclicFileEdges = 0`、`orderEdges = 0`、`storeReverse = 0`。
- **G3（文件复杂度、禁名与目录总量棘轮）**：除豁免的 `store/repos/canon.ts` 外，拆分后的 `core/src` 与 `web/src` TS/TSX 文件原则上 `<= 600` 行，硬上限 `<= 800` 行（按 `check-invariants.mjs` `lineCount()` 口径统计）；严禁命中 `FRAGMENT_RE`（`-(part\d+|misc\d*|tmp|temp|old|copy|bak|backup|dump|junk|stuff)\.`）；每次目录重构后运行 `node scripts/check-invariants.mjs --write-baseline` 同步正当基线变更并在提交说明记录理由。
- **G5 / I12（唯一同步事务与玩家锁）**：`UnitOfWork.run` 必须同步拒绝任何返回 `Promise`/`Thenable` 的回调（`AsyncUnitOfWorkError`）；`Replay from Node` 原子转正必须运行于单个 `uow.run(...)` 内，且 0-LLM 与 N-LLM 重放均不得覆盖 `player_edits` 祖先路径锁定字段。
- **G8 / I6 / I11（后台预算豁免与手动写法）**：用户主动触发的 `Replay from Node` 使用 `exempt_replay` 预算类别（`replay_*`），不挤占每楼常规 `2N` 后台额度；不新增任何自动改写 `turnMode` 的代码路径。
- **G9 / G10 / I18（契约唯一与总线安全）**：所有新增跨端 DTO 必须导出自 `packages/protocol`；所有插件/内核总线事件与服务调用必须使用 `domain/extensions.ts` 声明的 `CORE_BUS_EVENTS` / `CORE_BUS_SERVICES`，`gate-baseline.json` `bus` 清零；高权限沙箱能力默认关闭且 Worker 边界按 `grantedPermissions` 强制校验。
- **I2 / I10 / G7（隐私、离线测试与界面洁净）**：100 楼基线测试与 E2E 全程使用合成故事与模拟客户端，严禁网络 URL 与私有路径/真实角色卡名；一级界面（Dock 健康灯、后台失败降级横幅、重放操作栏）全部采用 `GLOSSARY.md` 中文词汇，严禁暴露英文内部 schema 键（如 `replay_generation`、`branch_path_hash`、`needs_replay`、`exempt_replay`、`staging`）。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁暂存或提交；禁止 `git add -A`。

## 7 张粗粒度工单及依赖拓扑

严格控制在 7 张可独立验证的垂直切片工单：

1. **`01-l0-uow-store-decouple.md`**（`Blocked by: none`）
   - 完成 `packages/core/src/domain/` 全量 L0 契约下沉（消解 `store/* -> L2/L3` 71 条与 `store/* -> L1` 11 条反引）；扩展 `UnitOfWorkPorts` 并迁移全部 12 处生产 + 3 处测试 `runInTransaction` 调用方，删除 `@deprecated StoryStore.runInTransaction`（G5）；解除 `StoreRepo -> StoryStore` 依赖，实现 **`G2 = 0`**（`storeReverse = 0`）。
2. **`02-core-acyclic-dag-g1.md`**（`Blocked by: 01`）
   - 按 `OWNERSHIP` 四层全序依赖破除 `packages/core/src/` 全部子域环与文件环及层序违例（L3 `plugins` 内置装配外移、`tools -> chat` 解耦、L2 跨层与 `-> background/types.ts` 反引消除、子域内文件环破除），严守 R6，实现 **`G1 = 0`**（`cyclicSubEdges = 0`、`cyclicFileEdges = 0`、`orderEdges = 0`）。
3. **`03-core-giant-splits-dead-tables.md`**（`Blocked by: 02`）
   - 在无环基线下安全拆分 `packages/core/src/` 全部 **15 个**非豁免 `>1,000` 行巨型文件（`store/repos/canon.ts` 豁免；`migrations*.ts` 保持扁平于 `store/` 下确保 G6 扫描且不动 `v1..v86`）；新增 `migrations-v2.ts` `v88` 清理 **Tier A 6 张废弃表**及无调用 `StoryStore` 死方法，保留 Tier B 活跃过渡表与历史迁移门禁。
4. **`04-5point-bus-security-server-decouple.md`**（`Blocked by: 02`）
   - 收口 5 点核心扩展总线与强类型 `CORE_BUS_EVENTS` / `CORE_BUS_SERVICES`，消除 `KernelSurface`/`LiteKernel` 字符串逃逸并升级 G10 AST 门禁使 `bus = 0`（`G10 = 0`）；巩固三档安全模型与 I18 权限校验；落地 `ContentCodecRegistry`（`content.codec`）与 `FloorRendererProviderRegistry`（`view.stageAndBlock`），在 `st-compat` 实现 `createStCompatHostExtensions()` 并彻底解耦 `packages/server/src/` 全部 **7** 个直引文件（仅 `server.ts`/`cli.ts` 组合根注入）+ 新增门禁规则。
5. **`05-web-chat-migration-giant-splits.md`**（`Blocked by: 01`）
   - 将 `packages/web/src/chat/` 15 个文件全量迁至 `packages/web/src/sandbox/`（`floor-sandbox.ts`、`sandbox.ts`）与 `packages/web/src/v4/`（12 个活跃模块），删除平行废弃的 `helper-sandbox.ts`（含 `test/helper-sandbox.test.ts` 与 `e2e/helper-sandbox.spec.ts`）并移除空的 `web/src/chat/`；内聚拆分 7 个 `>800` 行 Web TS/TSX 巨型文件（`Play.tsx`、`Memory.tsx`、`AssistantDrawer.tsx`、`api/client.ts`、`AdvancedSettings.tsx`、`VisualProfileEditor.tsx`、`CanonBook.tsx`），守住 `budget.mjs` 体积预算并清理 `P0-b` 遗留小项。
6. **`06-background-health-replay-from-node.md`**（`Blocked by: 01, 04, 05`）
   - `migrations-v2.ts` 新增 `v89`（`replay_runs`、`replay_generation` ADD-only 列、`replay_stale_branches`）；实现只读已提交代次查询、0-LLM 确定性重算与 `exempt_replay` N-LLM `Replay from Node`（`staging -> committed` 单 `uow.run` 原子提交、CAS 保护、共享祖先兄弟分支标 `stale`、尊重 `player_edits` 祖先锁）；扩展 `BackgroundHealth`、`@dramaticer/protocol` DTO 与 `POST /api/stories/:id/background/replay`；落地 Dock 常驻绿/黄/红健康状态灯（点击跳转失败楼层并支持一键重放）与连续失败非阻塞降级横幅。
7. **`07-p1a-e2e-and-100floor-baseline.md`**（`Blocked by: 03, 04, 05, 06`）
   - 落地离线确定性 100 楼合成基准测试（校验冷前缀字节稳定率 `>= 95%`、BP1/BP2/BP3 断点与模拟人类阅读 TTL 下的 `cached_tokens` 命中率，产出脱敏基线报告 `docs/dev/reports/p1a-100-floor-baseline.md`）；新增 `P1-a` Playwright E2E（后台健康灯点击直达 + 0-LLM/N-LLM `Replay from Node` + 兄弟分支 `stale` + 连续失败横幅）；完成全量 `pnpm check`（`G1=0`、`G2=0`、`G3`、`G5`、`G6`、`G7`、`G8`、`G10=0`）、`budget.mjs` 与 `pnpm e2e` 闭环验收。

依赖拓扑：
```
01 ─┬─▶ 02 ─┬─▶ 03 ──────────────────┐
    │       └─▶ 04 ─┐                ├─▶ 07
    └─▶ 05 ─────────┴─▶ 06 ──────────┘
```

## 核心接口契约

- **`packages/core/src/domain/ports.ts`**：
  - 扩展 `UnitOfWorkPorts`，覆盖所有跨域写事务必需的窄端口（`nodes`、`ledgerDiffs`、`playerEdits` 及故事/台账/记忆/走向/原著/开场白/后台任务所需的事务窄接口）；`StoryStore` 移除 `runInTransaction` 方法（`G5` 唯一入口为 `uow.run`）。
- **`packages/core/src/domain/extensions.ts`**：
  - 维持 5 点总线常量 `CORE_EXTENSION_POINTS`、`CORE_BUS_EVENTS`、`CORE_BUS_SERVICES`；新增领域中性的 `ContentCodecRegistry`（`card`/`preset`/`chat`/`imageImport` 编解码与入库协议）与 `FloorRendererProviderRegistry`（`listSummaries`/`setEnabled`/`ownsRendererId`/`createFloorRenderer`/`getWritePolicy`）。
- **`packages/protocol/src/`（`panels.ts` / `story.ts`）**：
  - 扩展 `BackgroundHealthView`（`light: "green" | "yellow" | "red"`、`paused`、`failures`、`failedNodeId`、`failedFloorNo`、`kind`、`error`、`at`、`pendingCount`、`runningCount`、`staleBranches`、`activeReplay`）；
  - 新增 `BackgroundReplayRequest`（`startNodeId`、`mode: "deterministic" | "llm"`、`expectedHeadId?`、`expectedRevision?`）与 `BackgroundReplayResult`（`runId`、`status`、`mode`、`replayGeneration`、`recomputedNodes`、`staleBranchHeadIds`、`failedNodeId?`、`error?`）。
- **`packages/server/src/routes-next.ts` & `server.ts`**：
  - `StartServerOptions` 接收可选 `extensions?: HostExtensions`（默认由组合根装配 `createStCompatHostExtensions()`，单测可注入空扩展验证零 ST 依赖运行）；
  - 扩展 `GET /api/stories/:id/background/health` 返回 `BackgroundHealthView & { roles }`；新增 `POST /api/stories/:id/background/replay` 触发 0-LLM 重算或 N-LLM 后台重放，新增 `GET /api/stories/:id/background/replay-runs` 查询重放记录。
- **`packages/core/src/store/migrations-v2.ts`**：
  - 新增 `v88`（删除 Tier A 6 张废弃表及 `nodes_fts_*` 触发器）与 `v89`（新增 `replay_runs`、`replay_stale_branches`，为 `memory_events` 与 `state_diffs` 添加 `replay_generation` 列），严禁修改 `migrations.ts` `v1..v86` 或破坏 `nodes_immutable`/`nodes_no_delete`/`memory_events_immutable`/`memory_events_no_delete`。

## 不做

- 不在本阶段拆分 `packages/core/src/store/repos/canon.ts`（2,486 行豁免至 `P2` 整体迁出 `packages/canon`）。
- 不在本阶段删除 Tier B 过渡活跃表（`gap_pass_runs`、`ledger_change_cards`、`story_arcs`/`sequences`/`beats`、`director_*`、`scene_analyses`、`context_templates`、`opening_*`、`character_visual_profiles` 等）——留待 `P1-b` 语义收敛与 `P2` 抽离。
- 不在本阶段做全保真预设导入、Persona 库、SQLite 在线备份/恢复、原生无损故事包（G9 导出格式）、正向认知防粉红大象、三层活体世界、ST 原样 `Transport Rewriter` 或 Card-UI v2 沙箱宿主升级（均归 `P1-b`）。
- 不在本阶段访问真实外部 LLM/网络或读取任何私有数据路径（100 楼基线严格离线合成跑通）。
