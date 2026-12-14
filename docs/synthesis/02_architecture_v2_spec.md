# Dramaticer 新一代活体叙事操作系统架构与系统降熵总案（v4.0：Cordis 微内核与插件生态终版）

> **日期**：2026-12-04（v4.0：在 v3.6 冻结基线与已完结的 `P0-a`、`P0-b`、`P1-a` 微内核底座之上，正式合入 **Cordis 式微内核 + 全局/故事双作用域可插拔生态** 修订总案，并完成独立红队复核收口——保持 `P0-a`/`P0-b`/`P1-a` **零返工**，从 `P1-b` 起按新版 8 张粗粒度垂直切片工单推进，`P2` 垂类包解耦与跨端打包 Spike 结论经人类拍板后进入 `P3`）  
> **状态**：**v4.0 冻结权威总案（Final Frozen v4.0 — Ready for `P1-b` Execution）**  
> **核心定位**：面向下一代 AI 角色扮演（AIRP）的**极简深邃微内核（Narrative Micro-Kernel）+ 作用域可插拔生态（Cordis / Koishi 范式）**——内核只定物理定律、不绑定单一玩法，原生次世代玩法与 ST 兼容生态皆为平等插件，支持按全局或单故事自由开关与跨流派混搭（如「原生引擎 + 原卡前端」），同时死守 95%+ KV Cache、单事务 ACID、玩家主权与机器可执行的架构红线（I1–I18、G1–G10）。  
> **v4.0 红队复核校准要点（已全部合入正文）**：① 修正“切场快照前置击穿历史缓存”的悖论（改为历史流内**只追加内联场锚点 `SceneAnchorBlock`**）；② 修正“仅按场结算导致在场名单滞后”的漏洞（改为 **`Track B-Fast` 每楼极窄硬事实/0-LLM 短路 + `Track B-Deep` 场末强模型深度复盘**双速架构）；③ 补齐全局 vs 故事双作用域 `StoryPluginAssembler`、`retain` 留存契约与防双注入；④ 严守 I4 的段落级局部重写与物理分离 IC/OOC 锚点（`node_metadata`）；⑤ 旧故事无损惰性回退与零新外部依赖复用（`fflate` / `yaml` / `declarative.ts`），Card-UI v2 务实拆分为「一期高 ROI 必做 + 二期按需实验」。

---

## 0. 核心范式转向（v3.6 → v4.0）、北极星愿景与实盘基线

### 0.1 核心范式转向与五大代际跃迁

1. **微内核只定物理定律，不绑定单一玩法**：`packages/core` 零 ST 概念、零其他工作区包依赖（I1/I15、`G1=0`、`G2=0`、`G10=0`），只承载不可变楼层时空树与 CAS、统一主权写入网关（SQLite + 外置媒体 + 玩家锁）、`CompiledTurnIR` 三层缓存编译管线、多渠道路由与 I11 硬预算底座，以及 Cordis 风格双作用域插件运行时。
2. **原生次世代玩法与 ST 兼容生态皆为平等插件，按全局或单故事自由开关**：默认运行纯血原生次世代插件组合；游玩老酒馆角色卡时，可选择**一键拆包升级为原生**，也可仅对**单个故事**打开 ST 兼容插件群（或只叠加 `compat.st-card-sandbox` 形成「原生大脑 + 原卡前端」混搭），关闭即零痕迹、不污染其他故事。
3. **减法砍掉伪复杂与低 ROI 仿真，加法投向真正拉开代差的叙事体验**：废除内核平面世界书范式、把原生热尾缀（`hotSuffix`）瘦身至 ≤ 600–800 token、双速分离硬事实与软心理、补齐开放因果伏笔图与 IC/OOC / 段落局部重写 / 30 秒开局校准；以原生零代码声明式状态面板（`native.stage-panel`）为主力，ST 卡片沙箱克制聚焦一期 80% 高 ROI 安全兼容。

```mermaid
flowchart TB
    subgraph kernel["Micro-Kernel（packages/core：物理定律，零玩法偏见）"]
        tree["不可变楼层树 + CAS + 分支/局部重写底座"]
        sovereign["统一 SQLite / 外置媒体 + 玩家锁受守写入网关"]
        compiler["CompiledTurnIR 缓存编译（内联场锚点 + 超薄热尾缀）+ Trace"]
        sched["多渠道路由 + I11 硬预算 + 健康灯/重放"]
        cordis["Cordis 运行时：5 点总线 + 全局/故事双作用域 + 互斥装配"]
    end

    subgraph native["原生次世代插件群（默认启用，5 个粗粒度能力包）"]
        codex["native.world-codex：世界公理 + 活实体分层图谱 + 关系边"]
        mem["native.memory-scene：双速结算 + 开放因果伏笔 + 正向认知"]
        craft["native.narrative-craft：IC/OOC + 局部重写 + 开局校准 + 示范拨盘"]
        live["native.living-world：0-LLM 时钟 + 节奏锁幕后提案"]
        stage["native.stage-panel：零代码声明式原生状态面板"]
    end

    subgraph optional["可选垂类包（P2 独立工作区包，按需启用）"]
        visual["packages/visual-stage：视觉 DNA 舞台 + 按段 TTS"]
        canon["packages/canon：原著防剧透游标"]
        smith["worldsmith：对话式写卡创世 + 受众隔离 SKILL.md"]
    end

    subgraph compat["独立兼容插件群（packages/st-compat，5 个正交子插件可任意单独开关混搭）"]
        imp["compat.st-importer：默认拆包升级为原生且保留原卡前端资产（全局）"]
        stwb["compat.st-worldbook（仅与 world-codex 互斥）"]
        stpre["compat.st-preset（原样预设/宏，独立开关）"]
        stmvu["compat.st-mvu（mvu.* 隔离，可与原生共存）"]
        stui["compat.st-card-sandbox（原卡前端沙箱，可与原生全套自由混搭）"]
    end

    native --> cordis
    optional --> cordis
    compat --> cordis
```

**新一代 AIRP 的五大代际跃迁**：
1. **三层活体世界 + 节奏锁**：每楼 0-LLM 确定性时钟推进离场 NPC 议程 → 条件命中异步单点推演（硬 `viewpoint` 掩码）→ 产出「待触发幕后提案（Pending World Beats）」受节奏锁调控，在 ≤ 2 次/楼预算内让世界持续运转而不强行抢戏。
2. **认知级双速记忆 + 知识图谱**：统一 `world-codex` 图谱取代平面世界书；`Track B-Fast` 0-LLM 预筛/极窄硬事实保持每楼实时准确，`Track B-Deep` 每场 6–12 楼由强模型统一产出生动心理、双轴情感弧光与开放因果伏笔图（`open_threads`），配合正向认知建模彻底根除粉红大象。
3. **双轨纯文学演出 + 三层单调缓存编译**：前台绝对纯正文（物理分离 IC/OOC 锚点与正文），`CompiledTurnIR` 以「L0 极冷骨架 → L1 只追加历史与内联 `SceneAnchorBlock` → L2 超薄 `hotSuffix`（≤ 600–800t）」锁死冷前缀（实测百楼基线 `meanPrefixStabilityRate = 0.9563`），后台失败有 Dock 健康灯 + 代次隔离重放闭环。
4. **状态驱动的多模态舞台（P2 独立包）**：永久外貌字段锁（`lockedFields`）的角色视觉 DNA 直读活实体状态（衣着/战损/天气），异步出图与零主模型成本的可选舞台模式、逐段点击多声线 TTS 均抽离为可一键开关的 `packages/visual-stage`。
5. **零包袱内核 + 作用域可插拔生态**：内核严守 **5 点核心扩展总线**（拒绝 14 点重型 OS），以 Cordis 式全局/故事双作用域组装原生插件、ST 兼容子插件与垂类包，做到“内核零 ST、默认纯血原生、混搭零摩擦、关闭零残留”。

### 0.2 历史实盘基线（2026-12-03 `p0a-kernel/01`）与 `P0-a`–`P1-a` 已清偿成果

2026-12-03 立项基线审计覆盖 574 个非测试源文件、2,604 个单元测试与全绿 E2E；截至 2026-12-04 `p1a-decouple/07` 提交，**`P0-a`（01–07）、`P0-b`（01–06）、`P1-a`（01–07）已全部闭环**：

| 类别 | 2026-12-03 基线实盘事实 | `P0-a`–`P1-a` 已完成清偿与 `P1-b` 衔接 |
|---|---|---|
| **子域循环依赖** | `core/src/` 27 子目录 + 10 根文件；基线锁定 173 条子域环边 / 291 条文件环边 / 59 条层序违规 / 16 个 `store` 对 L2/L3 反引；`server` 6 处直引 `st-compat` | **`P1-a` 已全部清零**：全量 L0 下沉 + `UnitOfWork` 唯一事务端口，`G1=0`、`G2=0`、`G10 bus=0`，`server` 除 `server.ts` 组合根外零导入 `st-compat` |
| **巨型上帝文件** | 基线锁定 16 个巨型文件（`migrations.ts` 2557、`repos/canon.ts` 2487、`Play.tsx` 2162、`providers.ts` 1919、`Memory.tsx` 1747、`code-plugin-worker.ts` 1594、`AssistantDrawer.tsx` 1485、`client.ts` 1453、`turn.ts` 1328、`AdvancedSettings.tsx` 1259 等）与 75 处类型逃逸 | **`P1-a` 已拆解全部非豁免超大文件**（Core 单文件 `<= 599` 行、Web `<= 762` 行）；`repos/canon.ts` 豁免至 `P2` 整体迁出为 `packages/canon` |
| **平行体系与废弃壳** | `web/src/chat/` vs `web/src/v4/`；Tier A 6 张废弃表；`core/director/` vs `core/direction/`；`gapPassEnabled` 活设置；生图五大块占设定主页；12 槽裸编辑器/placebo/空壳模型页 | **`P1-a` 已清退 `web/src/chat/`、平行 `helper-sandbox.ts` 与 Tier A 6 张死表（`v88`）**；**`P1-b/01` 收口剩余壳清理**：合并 `director`/`blueprint`/`opening` → `direction`、迁移 `gapPassEnabled`、删除 12 槽裸编辑器/空壳模型页/走向约束 placebo、将生图五大块移出设定主页 |
| **缓存与状态 5 颗暗雷** | ① 动态 `lore` 在 `history` 前；② `turn.ts` 旁路破恒尾；③ `request.rewrite` 改写冷前缀 + 总线任意字符串逃逸；④ `pack-format` 缺版本校验；⑤ 结算漏查祖先 `player_edits`、0 处 CAS、缺 `embedding_model_id` | **`P0-a` 已全部止血**：`CompiledTurnIR` + G4、双 Trigger `nodes_immutable`/`nodes_no_delete` + CAS + G6、唯一受守结算网关 + G5、I11 预算 + G8、`P1-a/06` 代次隔离重放 + `P1-a/07` 百楼 `0.9563` 基线；`embedding_model_id` 漂移守卫入 **`P1-b/03`** |
| **真接线 vs 新建工程** | `P0-b` 已接通 `swipeNode`、分支树、`/trace`+`dropped` 统一全上下文视图、Web 聊天导入导出、软归档恢复与 `.sqlite.bak` 启动备份；剩余全新建项（统一图谱/双速记忆/Persona 库/在线备份恢复/开放故事包/全保真预设/Card-UI v2） | 按 v4.0 架构精准排入 **`P1-b/01`–`08`**（严守零返工） |

### 0.3 不可违背的工程不变量（`AGENTS.md` I1–I18）

- `core` 零 ST 且不依赖他包（I1/I15）；`nodes.raw` 永不修改（I4，**下沉至 SQLite Trigger 引擎级锁死**）与三视图派生（I8）；状态存差量（I5）；写法（快速/规划/深度）纯手动切换、不做多 Agent 来回辩论、复查不阻塞正文（I6/I7）；不干预玩家、导向由走向派生且后台间隙均摊 ≤ 2 次/楼（I9/I11，**升级为 G8 机器门禁**）；单元测试不联网不用私有数据（I10）；台账经结算器校验、不强迫主模型输出结构（I12/I13）；玩家本地 ST 额度属玩家（I14）；插件不改原文且台账写入经结算器、热路径超时熔断写入 Trace、代码插件权限声明且未声明拒绝（I16–I18）。

---

## 1. 核心分层 DAG、`UnitOfWork`、5 点总线与 Cordis 双作用域装配

### 1.1 `packages/core/src/` 全量 27 子目录 + 10 根文件归属表（严格全序无环 DAG）

所有代码遵守**上层可依赖下层、层内按声明全序单向依赖、严禁任何文件级或子域级环**（`scripts/check-invariants.mjs` 直接校验本表，任何未登记的新目录或根文件门禁直接报错；`P1-a` 已实现 `G1 = 0` 与 `G2 = 0`）：

| 层级 | 层内单向全序规则（只许左→右，严禁反向） | 100% 实盘目录/文件归属 | 现状与演进动作 |
|---|---|---|---|
| **包级 Facade 出口** | 位于 L3 之上，只做公开 API 聚合导出（不参与 L0 计数，禁止被包内任何文件反引） | `index.ts` | 唯一对外桶出口 |
| **L0 `domain/`** | 零内部依赖、零运行时 I/O 副作用（仅纯类型、值对象、路径规范、纯校验、品牌化 `CompiledTurnIR`/`LlmMessage`/Trace/CAS/锁契约、5 点扩展契约、Cordis 插件作用域/能力组/互斥元数据与强类型事件/服务注册表） | 原 7 个纯根文件：`entity.ts`, `json.ts`, `tokens.ts`, `state.ts`, `timeline.ts`, `trace.ts`, `env-ref.ts` + `domain/` 共享契约 | `P1-a` 已全量下沉；`P1-b/01` 在 `domain/extensions.ts` 补齐 Cordis 作用域与能力组元信息 |
| **L1 基础设施与事务层** | `env / run-log → llm → store/storage → settings / sandbox → retrieval` | `env.ts`、`run-log.ts`（含 `process.env`/文件 I/O 副作用）、`llm`、`store`（提供 `UnitOfWork` + 窄仓储端口）、`storage`（`CoreDb`、冻结 DDL、同步 `UnitOfWork` 与七域仓储，过渡期复用旧驱动与保洁实现）、`settings`、`sandbox`（桥契约下沉 L0，严禁再增 `sandbox → plugins` 逆向边）、`retrieval`（合法依赖 `L0 + llm + store`，对 `memory` 类型下沉 `L0`） | `store` 对 L2/L3 反引已清零（`G2=0`）；ADR-0191 在 K1-A 过渡期将 `store/storage` 设为同秩合并组，文件级环与原始层序边继续独立检查 |
| **L2 领域深模块层** | 允许依赖 `L0 + L1`；采用**分组偏序 DAG**：核心主链 `blocks → structured → edits → ledger → memory → canon(暂留) → direction → context`；独立无边同级子域 `preferences`、`explain`、`serial`、`images(暂留)` 不硬排伪先后，严禁任何环 | `blocks`、`structured`、`edits`（玩家锁唯一权威）、`preferences`、`ledger`、`memory`、`direction`、`context`、`explain`、`serial`；**过渡合并/迁出**：`director`/`blueprint`/`opening` → **已于 `P1-b/01` 合并进 `direction`**；`world-model` → 已并入 `memory` 删除；`canon` → `P2` 整包迁出为 `packages/canon`（豁免拆分 `repos/canon.ts`）；`images` → `P1-b/01` 清出设定主页冻结，`P2` 迁出为 `packages/visual-stage` | `G1=0` 已实现；`blocks`/`context` 消费 L0 契约由 L3 注入 |
| **L3 编排与宿主层** | `plugins → tools → background → chat → assistant → cli` | `plugins`（5 点核心扩展宿主 + 声明式 `stage_panel`）、`tools`、`background`（间隙调度 + I11 硬预算 + 重放）、`chat`（双轨回合执行）、`assistant`（助手运行时，应用层 `worldsmith` 承载）、`cli` | 负责开 `UnitOfWork` 事务、注册后台任务、分发扩展点 |

WS-K1 已批准的目标归属（ADR-0180–ADR-0191）：L1 的 `store` 与 `retrieval` 合并为 `storage`，由 `CoreDb` 组合根、同步 `UnitOfWork` 与七个域仓储承接；V1 核心表固定 24 张，派生表不占核心表名额；`chat` 在 WS-K1 保留，WS-K5 按 ADR-0188 分入 `domain/llm/world/director/compiler/runtime`。K1-A 先保留 `StoryStore` 兼容门面并完成委托，目录删除与调用方迁移在后续步骤执行。实现提交必须同步更新本节归属表与门禁路径。

### 1.2 `UnitOfWork` 跨域单事务契约（防窄端口撕裂 ACID 与防 `async` 锁库）

L1 `store` 统一暴露同步 `UnitOfWork` 端口，内部开启单 SQLite `BEGIN IMMEDIATE` 事务并发放事务作用域窄端口集合（`nodes` / `ledger` / `memory` / `direction` / `edits` / `canon` 等）：
- **运行时同步防 `async` 护栏**：`uow.run(fn)` 必须在运行时检查回调返回值——一旦检测到 `Promise` / `Thenable`（误写 `async` 或调用异步 I/O），立即同步回滚并抛出致命错误，杜绝写锁挂起引发 `SQLITE_BUSY` 雪崩；
- L2 深模块只接收窄端口，不各自包跨域事务；
- L3 编排层（回合提交、后台结算落盘、代次隔离重放提交）在单次 `uow.run(ports => ...)` 内原子提交所有跨域写入，中途抛错整体回滚（由 G5 契约测试硬锁死）。

### 1.3 5 点核心扩展总线、三档安全模型与有状态扩展存储契约

通过 Deletion Test，内核只保留 **5 个真内核扩展边界**，大型一方垂类与兼容生态以**独立可选工作区包**形态组织（按需声明自有存储表/迁移、HTTP 路由与原生壳页面，不把内核总线膨胀成重型 OS）：

| # | 核心扩展点（L0 强类型定义） | 语义与硬护栏 |
|---|---|---|
| 1 | `content.codec` | 角色卡、聊天、故事包（`.dramaticer.zip`）、预设的导入导出编解码，产物经校验入库 |
| 2 | `context.contributor` | 统一冷热槽位贡献，显式标记 `volatility: 'cold' \| 'hot'`；`cold` 强制按稳定 `id` 排序并哈希 pin；`hot` 受 I17 超时熔断、统一预算与 `dropped` 追踪 |
| 3 | `world.schemaAndGuard` | 声明隔离的状态命名空间与校验钩子（如 `mvu.*`）；**所有写入必经唯一结算器并服从祖先路径玩家锁（I12/I16）** |
| 4 | `world.gapJob` | 间隙后台异步任务，接入 I11 预算核算（一次性导入/手动插图/主动重放与原著整书抽取显式声明豁免配额，不挤占常规每楼间隙预算） |
| 5 | `view.stageAndBlock` | 故事级常驻沙箱宿主、楼层渲染器、可控浮层槽、块视图、段落插图与可选舞台视图，只派生不改原文（I8）；L0 仅暴露领域中性的通用桥原语（`sendMessage`/`fillInput`/`readState`/`writeState`/`openImage`/`storage`/`events`/`overlay`/`readFloors`/`mutateFloors`/`readLore`/`writeLore`/`backgroundGenerate`），严守 I1/I15/I16/I18 |

- **三档安全模型**：
  1. **纯数据声明式包**（零代码执行：JSON Schema、规则表、`native.stage-panel` 的 `stage_panel` 声明、视觉 DNA、`SKILL.md` 纯文本知识）——可直接随故事包分发；
  2. **沙箱前端代码**（HTML+JS iframe，如 `compat.st-card-sandbox` 故事级常驻交互脚本与楼层渲染）——**按代码执行监管**，一律 `sandbox="allow-scripts"`（**全仓严禁 `allow-same-origin`**），静态外置脚本仅放行路径级 `${localAssetOrigin}/sandbox-assets/<bootNonce>/`（严禁进入 `connect-src` 或 `/api/*`），走 I18 权限声明、高权限默认关闭、白名单交互桥与三分组分指令收紧 CSP 审批；
  3. **Worker 隔离代码**（任意 JS 扩展）——安装时强制展示完整权限清单，Worker 消息边界执行运行时能力与命名空间校验（I18），随卡首次挂载的扩展/工具必须显式确认。
- **有状态扩展存储契约（M5）**：独立扩展/工作区包自有表（如 `sandbox_storage`、`world_axioms`、`entity_profiles` 等）须显式声明**分支锚定语义**（`story-level` 或 `node/path-anchored` 如 `canon_cursors`）、纳入轻/全量备份与恢复清单、并声明停用/卸载策略（默认 `retain` 保留历史数据供重装/切回恢复，`purge` 仅在用户显式重置确认时清空）。
- **`server` 路由解耦与独立包边界**：`packages/server` 仅在组合根 `server.ts` 装配外部插件集合，其余路由只消费宿主接口（已于 `P1-a/04` 锁死）；`packages/st-compat`（5 个正交兼容子插件）、`packages/visual-stage`（`P2` 独立抽离）、`packages/canon`（`P2` 独立迁出）、应用层 `worldsmith`（不占内核总线）各自独立解耦。

### 1.4 Cordis 式双作用域插件装配模型（Global + Story Scope）

在 `P1-a/04` 落地的 **5 点核心扩展总线**与强类型 `CORE_BUS_EVENTS` / `CORE_BUS_SERVICES`（`G10 = 0`）之上，v4.0 补齐严格隔离的 Cordis 式双作用域装配层，彻底消除“全局单例互相串味”与“开关地狱”：

#### 1.4.1 双层作用域硬划分与原子热重载
- **全局级作用域（Global Scope，无单故事状态）**：`content.codec`（导入/导出编解码器，含 `compat.st-importer`）、全局渠道适配器、全局 UI 工具面板注册。
- **故事级作用域（Story Scope，每故事独立装配与 `dispose()`）**：`context.contributor`、`world.schemaAndGuard`、`world.gapJob`、`view.stageAndBlock`、`TransportRewriter`。
  - 新增 **`StoryPluginAssembler`**，由 `StoryRuntimeManager` 按故事解析有效插件集合 `resolveStoryPluginSet(catalog, globalDefaults, storyOverrides)`，将原本 server 全局共享的后台任务注册表、渲染器提供者与写域守卫**全部下沉至故事运行时实例作用域**；
  - 故事插件配置存入 `story_kv`（键 `plugins.scope_overrides` 与递增版本号 `plugins.scope_revision`），修改开关时自动原子执行：**`递增 plugins.scope_revision → dispose 旧故事运行时 → 递增 writing_revision（O(1) 失效旧 context_pack）`**。

#### 1.4.2 能力组声明与正交互斥矩阵（L0 `domain/extensions.ts`）
插件总数克制在 **10–12 个正交粗粒度能力包**，每包在 L0 元数据中结构化声明：
- `id`、`origin`（`"native" | "compat" | "community"`）、`scope`（`"global" | "story"`）
- `capabilityGroup`（`"world-knowledge" | "prompt-preset" | "memory-settler" | "state-extension" | "living-world" | "narrative-craft" | "stage-renderer" | "canon" | "importer"`）
- `exclusivity`（`"exclusive" | "additive"`）、`conflictsWith?: readonly string[]`、`requires?: readonly string[]`、`defaultEnabled: boolean`
- **最小互斥原则（支持跨流派自由混搭）**：**只对真正冲突的能力设互斥**（例如 `world-knowledge` 组下 `native.world-codex` 与 `compat.st-worldbook` 二选一，防同一世界书双注入）；而 **`compat.st-card-sandbox`（原卡前端沙箱）与 `compat.st-mvu`（`mvu.*` 隔离写域）一律声明为 `additive`（可叠加）**，允许玩家在全套原生大脑（世界/记忆/缓存）之上单独打开原卡前端！
- **硬互斥校验（接入 G10）**：`resolveStoryPluginSet` 在编译期与保存接口拒绝同 `exclusive` 组冲突插件并存，并给出清晰的中文冲突提示与一键切换选项。

#### 1.4.3 开箱 4 套一键组合（Profiles）+ 中途切换留存契约
- **次世代原生（默认）**：启用 5 个 `native.*` 插件（`world-codex` / `memory-scene` / `narrative-craft` / `living-world` / `stage-panel`）；**关闭全部 `compat.st-*` 运行时插件**（仅保留全局 `compat.st-importer`）。
- **原生引擎 + 原卡前端（混搭推荐）**：保留全部原生大脑（`native.world-codex` + `native.memory-scene` + `native.living-world` + `native.narrative-craft`），**只单独开启 `compat.st-card-sandbox`**（若卡含 MVU 变量则一并叠加 `compat.st-mvu`），**关闭 `compat.st-worldbook` 与 `compat.st-preset`**——兼得活实体图谱 / 95%+ 缓存与老卡精美前端交互。
- **极简纯写**：仅启用 `native.world-codex`（精简档）+ `native.narrative-craft`，零离场推演与低后台消耗。
- **酒馆全原样兼容（单故事按需）**：开启 `compat.st-worldbook` + `compat.st-preset` + `compat.st-mvu` + `compat.st-card-sandbox`，自动暂停该故事内互斥的原生世界知识项，**零影响其他故事**。
- **半途切换安全契约（M5）**：停用任意插件一律默认 **`retain`（保留历史数据只停止执行，不毁表）**；原生与兼容插件共享同一不可变楼层树与 `player_edits` 玩家锁；从「酒馆兼容」切向「次世代原生」时在插件控制台提供一键「将既有 `lore_entries` 拆包迁入 `world-codex`」引导动作，且已迁移条目自动标 `migrated` 防重复注入。

---

## 2. 七大正交核心、原生次世代插件群与 ST 兼容体系契约

### 2.1 `timeline`（时空树 + CAS + 引擎级 I4 锁死 + IC/OOC 锚点与段落局部重写）

- **引擎级不可变（I4）**：保留并断言 `nodes_immutable`（`BEFORE UPDATE ON nodes`）与无条件 `nodes_no_delete`（`BEFORE DELETE ON nodes` 直接 `RAISE(ABORT, 'I4 violation')`，已在 `v87` 落盘，与 `player_edits_no_delete` 及软归档 `archiveStory()` 一致），在 G6 与历史库前向迁移测试中从 `sqlite_master` 断言全迁移链后两道 Trigger 依然存在，辅以 `NodesPort` 无写 `raw` / 删除方法签名检查。
- **CAS 乐观锁与推理签名透传**：`stories.head_revision` 单调递增；写楼/swipe/切分支/编辑必带 `expectedHeadId`/`expectedRevision`（冲突返 `409`）；过期后台任务标 `stale` 丢弃；推理签名（`reasoning_signature`）写入独立 `node_metadata` 只读列透传，严禁 `UPDATE nodes`。
- **前端完整闭环与冷热 Swipe 性能**：已接通 `swipeNode`、分支树导航与中途恢复（主对话流仅加载激活分支，20+ 冷候选按需懒加载）；拆清「真撤回（head 回退 + 可 redo）」与「静音导演线（可解除）」。
- **IC / OOC 物理分离（带合法不可变树锚点，v4.0）**：
  - **IC + OOC 附注**：IC 正文入 `nodes.raw`，OOC 指令写入 `node_metadata.ooc_directive`（只读元数据，不进 `nodes.raw`），仅当轮进入超薄 `hotSuffix`，下一轮历史视图零残留；
  - **纯 OOC 导演推进**：写入带 `node_metadata.turn_kind = "director_cue"` 的锚点节点，在阅读流渲染为可折叠导演微标，在 `historyBlocks` prompt 视图中自动剥离（I8），完整保留分支树、重写与 swipe 能力。
- **段落级局部重写 / 截断续写（严守 I4，v4.0）**：
  - 仅允许在正文段落内框选（按 `parseBlocks` 校验禁止跨未闭合块标签）；模型仅生成目标替换段，服务端拼合 `prefix + rewritten + suffix` 后经 `NodesPort`（带 CAS）创建**同父兄弟节点**并切换 `head`，`node_metadata` 记来源范围，绝不 `UPDATE nodes`，保留原稿随时 swipe 撤回。

### 2.2 `world` & `native.world-codex`（受守结算网关 × 世界容器与活实体分层图谱，迁移 `v90`）

- **全通道统一受守网关与写域硬隔离**：`settle.ts`、`scene-log.ts`、`PendingLedgerView.commit()` 与 `routes-sandbox.ts` 已全部收口至唯一核心受守结算网关（`P0-a/04`）；支持领域中性写域前缀约束（`compat.st-mvu` / ST 渲染器锁死 `allowedPrefixes: ["mvu"]`，严守 I15，禁止写入原生 `character.*`/`scene.*`）。
- **四级静态优先级 + 叶字段前缀锁 + 字段级全量覆写**：`1. 祖先路径玩家锁 > 2. 本轮玩家手动编辑 > 3. 确定性规则扩展（MVU/TRPG） > 4. 后台 LLM 结算器`。易变字段（`injuries[]` / `injuries.<slug>`、`outfit`、`mood`、`posture` 等）由后台产出完整字段值，结算器按前缀树拦截锁路径（如锁 `character.林雪.outfit` 不挡 `injuries`）后算差分落 `state_diffs`。
- **`native.world-codex`：世界容器 + 多角色花名册 + 活实体分层图谱（迁移 `v90`，取代平面世界书）**：
  - 把“世界书”彻底降级为外部导入格式；内核原生以**统一知识图谱**承接设定与演进，消除 `lore_entries` vs `entities`/`notebook` 双表割裂：
    - `world_axioms(id, story_id, title, content, sort_order, enabled, updated_at)`：仅存全局不变法则与时代常识（建议 500–2,000 token），永久驻留冷前缀 BP1；
    - `entity_profiles(entity_id PRIMARY KEY REFERENCES entities(id), story_id, role_in_story, summary, public_profile, deep_profile, secrets_json, habits_json, updated_at)`：1:1 挂接既有 `entities`（不重建 `entities` 表，保全部历史外键/触发器），其中 `role_in_story ∈ ('protagonist', 'main', 'supporting', 'background')` 统一承载**主角动态画像 + 多角色平等花名册（Cast）**，取代单字符串 `characterPrompt` 绑架；
    - `entity_relations(id, story_id, source_entity_id, relation_type, target_entity_id, note, anchor_node_id, updated_at)`：轻量一跳关系边，支持随分支演进；
    - `open_threads(id, story_id, title, status, entity_ids_json, location_entity_id, source_node_id, resolved_node_id, updated_at)`：开放因果线与伏笔图；
    - 全部变更统一递增 `story_kv.codex_revision`，绑定进 `contextPackFingerprint` 实现 O(1) 失效重建。
  - **存量旧故事无缝前向回退**：旧故事打开且尚无 `entity_profiles` 行时，自动惰性回退读取 `entities.description` 作为 `public`、`notebook_versions` 作为 `dynamic`、`characterPrompt` 作为默认世界核心底色，**绝不出现旧故事空白**；并严格按 `migrated` 标记与作用域互斥防止双注入。
  - **四级按需供给（取代关键词子串瞎撞）**：
    1. **L0 常驻骨架（进冷前缀 BP1）**：世界公理 + 核心角色底色 + 全世界实体 `summary` 一句话目录（约 200–600 字，给模型一张世界地图）；
    2. **L1 场景确定性加载（主力，0-LLM）**：根据当前地点、在场人物与互动物品，确定性注入这些实体的 `public + dynamic`（附相对时间坐标与生活习惯），并沿 `entity_relations` 自动带出 1-hop 强关联实体的精简说明；
    3. **L2 混合语义兜底（进热尾缀）**：结合本轮输入与近期上下文跑 BM25（修复中文 FTS5 二字词死角）+ 向量检索（`embedding_model_id` 防漂移），召回未在场但语义强相关的 `deep` 与过往事件；
    4. **L3 按需工具深挖**：模型从 L0 目录得知库中存在某深层设定时，在快速/深度写法可调只读工具翻阅完整 `deep_profile`。
  - **结构化秘密与正向认知隔离**：`secrets_json` 显式记录 `{ id, fact, knownBy[], mistakenBeliefs: Record<actorId, string>, unlockWhen? }`；前台渲染采用**正向陈述角色当前局部/错误认知** + 独立「私密事实（仅知情者：A）」块（严禁在该块出现不知情者姓名，彻底消除粉红大象效应）。

### 2.3 `compiler`（`CompiledTurnIR` 三层缓存架构：内联只追加场锚点 + 超薄热尾缀 + 多级断点）

- **唯一出口与旁路禁绝**：废除 `request.rewrite` 旁路与组装器外拼接；`compiler` 唯一产出品牌冻结只读对象 `CompiledTurnIR`（`{ coldPrefix, chapterArchives, historyBlocks[], hotSuffix[], contract, assistantPrefill? }`）。`hotSuffix` 保持**有序多角色消息数组**（`system`/`user`/`assistant`），`WRITING_CONTRACT` 恒尾，`assistantPrefill?: string` 联动渠道 `supportsPrefill`，默认 `maxTokens` 按思考档位自适应（`8192` / `16384` / `32768`），`historyBlocks` 按 `parserVersion + customStripTagsHash + regexFingerprint` 缓存派生视图。
- **三层单调只追加结构（v4.0 修正“切场破缓存悖论”）**：严禁把“当前场快照”放在 `historyBlocks` 之前，改为严格单调只追加的三层结构（接入 G4 门禁）：
  1. **L0 故事极冷层（BP1，整故事几乎零变动）**：`world_axioms` + 核心角色底色 + 精简 L0 世界目录 + 核心不变写作原则 + Persona（兼容模式下含静态 `lore_constant`）。
  2. **L1 只追加时间流（BP2 章归档 → BP3 流尾）**：
     - `chapterArchives`（BP2 末，沿用 P0-a2 双水位预热：70%–75% `H_max` 预热绑定 `ancestor_path_hash` 的 `pending_chapter_archive` → 85%–90% O(1) 校验匹配原子切换、失配 100% 拒绝脏转正 → 95% 硬顶仅截断不插队）；
     - `historyBlocks`（BP3 末）：由普通楼层派生视图与 **内联场级锚点块（`SceneAnchorBlock`，`role: "system"`，仅在每场第 1 楼之前一次性追加，绑定 `sceneStartNodeId` 与不可变哈希）**组成——跨场切换对前序全部楼层 **0 字节破坏**，且随旧场被双水位滚动归档时一并优雅移出。
  3. **L2 超薄热尾缀（`hotSuffix`，原生硬控目标 ≤ 600–800 token）**：只放**本场内的增量变化**（本场新变动状态 delta、刚命中的 1–2 条旧事/开放因果伏笔、本轮 OOC/导演/改这句指示、轻量尾部契约提醒与可选 `assistantPrefill`），既消减每轮数千字未缓存开销，又让模型注意力紧贴上一楼语感。
- **渠道 TTL 保鲜档、多级断点与 O(1) 失效**：渠道配置提供显式 TTL 策略选择（默认标准 / 长间隔玩家可选扩展 1h TTL 或显式 Context Cache）；Anthropic/Gemini 设 BP1/BP2/BP3 断点；Trace 拆分展示「前缀字节稳定率（目标 ≥ 95%）」与「实测 `cached_tokens` 命中率」；`story_kv` 维护 `lore_revision`、`writing_revision`、`codex_revision` 与 `plugins.scope_revision` 实现 `pack.ts` O(1) 精确失效。

### 2.4 `native.memory-scene`（双速后台结算 + 开放因果伏笔图 + 正向认知 + 零增量穿帮/OOC 哨兵）

摒弃“每楼让弱小模型猜心理”与“等 5 楼才更新在场名单”两种极端，采用**双速分工**：

1. **Track B-Fast（每楼极速硬事实 / 智能短路）**：
   - **0-LLM 预筛与智能短路**：先跑 0-LLM 扫描（禁用词表、高熵专有名词泄密初筛、实体名/地点词/动作词检测）；若正文短且无任何硬事实变化信号（纯日常斗嘴），可跳过本楼 LLM 提取并写 Trace；
   - **极窄 Schema `floor_facts`（约 150–250 output tokens）**：仅抽取 4 类客观显性事实——① 在场者增减与当前地点（保证下一楼 L1 场景加载与 Dock 100% 实时准确）；② 强结构化硬状态变更（时间、明确数值、关键持有物、显性伤势，经受守网关受祖先玩家锁保护）；③ 显性秘密传播；④ 零增量 `suspectedInfoLeak` / `suspectedOoc` 轻提示。**明确禁止小模型逐楼乱改内心好感与深层关系！**
2. **Track B-Deep（每场 1 次高质量深度复盘 `scene_review`，每 6–12 楼或切场触发）**：
   - 优先使用更强模型（或更高思考档），一次读完整场 6–12 楼完整语境后统一产出：
     - 软心理与双轴情感弧光（`affectionInner` / `affectionOuter` / `inertia` / `turningPoint`）；
     - 局面卡**「在场角色当下动机与暗流」**（每人 1 句：表面态度 / 真实诉求 / 正在隐瞒什么）；
     - **开放因果线 / 伏笔图（`open_threads`）**的新增、推进与兑现；
     - 实体版本化自然语言状态块（衣着质感、伤势细节、生活习惯、NPC 间关系，含「自身实况」与「外界口碑」及与旧库兼容的 `base_profile_dirty` 投影桥接）与 500/1000 楼**实体合并派生缓存**（抑噪），并复核本场内可能抽偏的硬事实（绝不覆盖玩家锁）。
   - **预算账本**：常规总调用均摊约 `0.8–1.2 次/楼`（智能短路时更低），远低于 I11 `≤ 2N` 硬门禁（G8）。
3. **长程检索硬化与既有体验收口**：
   - `chunks`/`chunk_vectors` 落库 `embedding_model_id`（启动或换渠道不匹配即标 `stale` + 后台重建 + 检视器告警）；**修复中文 FTS5 trigram 二字词死角**（增加中文 bigram / 本地轻量分词回退并与向量重建统一升级索引）；支持 `excludedLorePatterns` 与 `batchMaxFloors`；
   - 记忆事件注入时基于 `storyTime` 差值标注**相对时间坐标**（「距今 12 天前 · 第 38 楼」）；硬禁旁白元话语；百科锁定句同主题恒胜；假按钮「重新整理」接入真实重算；**全量台账中文化映射（一级界面英文 schema 键 = 0）**；命中泄露/OOC/禁用词时在楼层角落亮非阻塞轻提示（「疑似信息差穿帮 / 人设偏离 / 命中禁用词 → 一键改这句或按此原因重 roll」）。

### 2.5 `native.narrative-craft` & `native.living-world`（活世界 + 高频交互 + 写作控制 + `SKILL.md` 隔离）

- **三层活世界 + 节奏锁（`native.living-world`）**：每楼 0-LLM 确定性时钟推进离场议程（`dueAtStoryTime`）→ 条件命中（`dueAtStoryTime`/`triggerLocation`/`triggerEventTag`）异步派发带硬 `viewpoint` 掩码的单点 `offscreen_tick` 推演 → 产出 **「待触发幕后提案（Pending World Beats）」**（可选折叠 `<background>` 幕间卡片，不污染主历史），在高潮/亲密场次受节奏锁缓行，不强行破门抢戏；章末宏观补全兜底。
- **高频创作交互与开局校准（`native.narrative-craft`）**：
  - **IC / OOC 物理分离**与**段落级局部重写 / 截断续写**（严守 I4，见 §2.1）；
  - **一键切场 / 跳时间（Scene Cut）**：显式切幕并触发本场 `scene_review`、推进世界时钟与开启新 `SceneAnchorBlock`；
  - **30 秒开局校准（Session Zero，可选）**：新建故事后可选快速对齐主角切入点、初始关系张力与 2–3 段**文风示范片段（Style Exemplars）**，直击 1–10 楼 24.9% 重 roll 痛点；
  - **写作拨盘补齐与旧壳清理**：补齐**双人称独立配置（主角 × 角色）**、**输入处理三档（严格防抢话 / 仅扩写润色 / 允许顺势推进少量动作）**、**防媚 User 与去油腻开关**，叠加 2–3 段文风示范给写手；`P1-b/01` 同步完成合并 `director`/`blueprint`/`opening` → `direction`、迁移 `gapPassEnabled` 活设置、删除 12 槽裸编辑器/空壳模型页/走向约束 placebo、将生图五大块移出设定主页收为默认关闭可选插件。
- **写法路由与 `SKILL.md` 受众隔离**：
  - 严守 I6 纯手动切换：主界面默认露出**快速（常规演出：单次主调用 + 原生 Thinking + 最多 3 轮只读工具）**与**深度（深度精修：高潮戏手动草稿自检）**；**规划（plan）**写法下沉为可在插件控制台手动开启的可选实验插件（Next-Gen Native 组合默认关闭，玩家随时手动重开）。
  - 声明式 `SKILL.md` 支持 `audience: 'writer' | 'auditor' | 'both'`——正面文风与世界观礼仪给写手，禁词表与防 OOC/防油腻红线隔离给 `auditor`（深度自查或快速 0-LLM/后台审计），0 泄露进主写手提示词（I7）。

### 2.6 后台韧性、媒体物理分离、`native.stage-panel` 与开放故事包（`.dramaticer.zip`）

- **双轨后台韧性（已于 `P1-a/06` 落地）**：Dock 顶栏常驻**后台健康状态灯**（绿/黄/红，直达失败楼层）；**Replay from Node** 明确区分「0-LLM 确定性重算」与「N-LLM 范围重放（`replay_runs` + `replay_generation` 单 `uow.run` 原子转正、不混读半成品、共享祖先兄弟分支标 `stale`、自动尊重祖先玩家锁）」；连续失败亮非阻塞降级横幅。
- **媒体分离、Persona 库与在线备份安全网**：所有插图/音频/大体积卡片脚本外置存放在 `data/media/<sha256[:2]>/<sha256>.ext`；跨主版本首启自动 `.sqlite.bak` 备份与前向迁移 CI 校验；`P1-b/05` 补齐三开局路径统一的 **Persona 人设库**，以及 **SQLite 秒级轻备份（仅 SQLite）与完整归档备份恢复（SQLite + 媒体目录，WAL 静默 + 停后台 + 递增 revision + 清缓存）**。
- **`native.stage-panel` 声明式原生面板（Tier 1 零代码）**：扩展既有 `plugins/declarative.ts`，新增 `stage_panel` 声明式定义与 5 种内置安全组件（`stat_bars`、`kv_grid`、`entity_cards`、`inventory_list`、`relation_list`），只读绑定 `world-codex` 与台账，天然适配暗色与移动端，零 JS、零 iframe、零安全风险。
- **开放可读故事包（`.dramaticer.zip`，零新增外部依赖）**：直接复用仓库已登记的 `fflate` + `yaml`（**零新增 npm 依赖，严守 I3**）；明文目录结构：`manifest.yaml` + `world.yaml` + `entities/*.md` + `relations.yaml` + `rules.yaml` + `style.md` + `timeline.jsonl` + `media/`；契约全部定义于 `packages/protocol`（通过 G9），同时作为无损导出/回导标准与脱离 ST PNG EXIF 的原生创作格式。

### 2.7 `packages/st-compat` 正交可混搭插件群与 Card-UI v2 务实分级版

全部 ST 生态兼容逻辑严格隔离在 `packages/st-compat`，拆为 **5 个完全解耦、可任意单独开关的子插件**（绝不捆绑）：

| 插件 ID | 作用域 / 默认 / 叠加性 | 职责、混搭能力与边界 |
|---|---|---|
| `compat.st-importer` | 全局 / **默认开** / `additive` | 导入 ST V2/V3 角色卡、世界书、预设（含 `xiaobaix-tasks` 显式提示）、`.jsonl` 聊天；**默认走「原生拆包升级」**（世界书 → `world_axioms` + 活实体 + `secrets` + 关系边；预设 → 采样参数 + 文风示范 + 冲突 CoT/记账/正则自动托管原生），**同时无损保留原卡的前端脚本与显示正则资产**，方便玩家随时单独打开 `compat.st-card-sandbox` 游玩。 |
| `compat.st-worldbook` | 故事级 / 默认关 / **`exclusive`（仅与 `native.world-codex` 互斥）** | 仅负责原样世界书激活（次关键词、概率、`sticky`/`cooldown`/`delay` 祖先路径时钟、EJS 与深度中插）；经故事级 **`Transport Rewriter`（`CompiledTurnIR → PromptMessage[]`）** 执行，强制标 `cache-degraded`、报告精确击穿楼层，受 EJS/递归双限燃料保护与 I17 超时回落横幅。 |
| `compat.st-preset` | 故事级 / 默认关 / `additive` | 仅负责原样 ST 预设与 `SPreset`（`ChatSquash`/`MacroNest`/`RegexBinding`/`OutputPreprocessing`/宏求值）并输出降级报告；可独立关闭以改用原生文风示范与写作拨盘。 |
| `compat.st-mvu` | 故事级 / 默认关 / **`additive`（可与原生记忆/世界共存）** | 仅负责 MVU 变量解析与规则写入，强制锁死在 `mvu.*` 命名空间经统一受守结算网关仲裁（I12/I16），绝不覆写原生实体与台账；支持单向只读视图将原生状态投影供原卡前端读取。 |
| `compat.st-card-sandbox` | 故事级 / 默认关 / **`additive`（可与全套原生插件自由混搭）** | 仅负责原卡前端美化正则、楼层渲染与故事级常驻交互沙箱（**零依赖 `compat.st-worldbook` 与 `compat.st-preset`**，与 `native.world-codex` + `native.memory-scene` 无缝共存）。按下方 **Card-UI v2 务实分级版** 实施。 |

#### Card-UI v2 务实分级技术规范（一期高 ROI 必做 vs 二期按需实验）

- **内核零 ST 与安全底线（I1/I15/I18）**：L0 `domain/` 仅定义领域中性通用原语，零 ST 符号进入 `core`；所有沙箱 iframe 严格使用 `sandbox="allow-scripts"`，**全仓严禁 `allow-same-origin`**；「标准展示/只读能力（默认允许）」与「高权限写入/开销能力（`sendMessage`/`writeState`/`mutateFloors`/`writeLore`/`backgroundGenerate`）」硬拆分，**高权限默认关闭**（I18）。
- **一期必做（`P1-b/07`，80% 高 ROI 兼容，支持与原生全套混搭）**：
  1. **双层沙箱宿主与零重挂可控浮层**：顶层稳定 Portal 挂载 **`StorySandboxHost`**（每故事唯一实例，CSS `0×0` 隐藏 ↔ 固定抽屉/模态框切换，绝不做 React 跨父节点重挂，永久保留顶部关闭条与一键停用逃生舱，卡片经 `overlay` 发声明式 `{ id, label, icon, badge }` 由宿主原生渲染启动钮）+ 轻量 **`FloorSandbox`**（仅跑本楼显示正则与内联片段，支持离屏挂载卸载）；两者通过父页面代理的故事级事件总线（环路深度上限 + 限流）接收 `floor:added/updated`、`branch:switched`、`state:changed`。
  2. **外置内容寻址端点与确定性加载序**：大体积脚本/资源包（≤ 16 MB/文件，解耦内联 200 KB 上限）与 `vendor/` 库经 `data/media/` 外置，由 `/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)` 只读不可变端点提供（`Cache-Control: public, max-age=31536000, immutable`、`nosniff`、**旁路 Cookie 认证以兼容 P3 局域网密码模式且严禁 `30x` 重定向**、`bootNonce` 防指纹探测、`Access-Control-Allow-Origin: *` 仅限 `/sandbox-assets/*` 绝不施加于 `/api/*`）；外置脚本与 ES module 设 `async=false` 与 `crossorigin="anonymous"`，待全部预置库与外置脚本就绪后再派发延迟 `DOMContentLoaded`。
  3. **防 SSRF 域名扫描与分层桥限额**：修复 `domains.ts`（按 SHA-256 分块全量扫描消除 2 MB 截断死角，覆盖 `//host/...`；**`assertSandboxDomain` 硬拒回环/通配/内网主机** `localhost`/`*.localhost`/`127.*`/`0.0.0.0`/`::1`/RFC1918；CDN `script-src` 仅允许 `https://`，自定义 API 支持 `:port`；拦截器只核对自定义 API 组并妥善处理 `about:srcdoc` 相对路径）；解耦 `MAX_FLOOR_BRIDGE_TEXT`（16 KB）与结构化 JSON 桥载荷（512 KB + 令牌桶限流）。
  4. **独立 `sandbox_storage` 表（M5 契约）+ 零 `allow-same-origin` 同步预水合 `Proxy` 与本地垫片**：新增 `sandbox_storage` 表（`story-level` 锚定、纳入轻/全量备份、停用 `retain` / 重置 `purge`）；`StorySandboxHost` 引导阶段内存预水合完整快照（单故事配额 2 MB，`FloorSandbox` 不内联 2 MB），以完整 **`Proxy` 覆写 `window.localStorage`/`sessionStorage`**（读 100% 同步，写按键级增量落库并在 `pagehide`/切故事刷盘广播）；按需加载本地 `vendor/` `$`（jQuery）、`_`（lodash）、`toastr`、`window.Mvu`（锁死 `mvu.*` 经受守网关）与只读 `SillyTavern.getContext()`（**混搭原生模式时同时暴露原生只读状态投影**）。
  5. **头楼 CAS 写入与三分组分指令 CSP**：`getChatMessages`/`getLastMessageId`/`getCurrentMessageId` 返回活动分支分页窗口；**头楼（head）`setChatMessages`/`createChatMessages`** 走 `NodesPort` CAS 建同楼兄弟节点并切头（非头历史楼层只读保护——纯显示/隐藏 `is_hidden` 改写派生 `PluginDisplayState` 不动时空树，非头正文改写默认拒绝）；`getLorebookEntries`/`setLorebookEntries` 限定故事级设定副本并递增 `lore_revision`；按「图床与静态媒体（仅 `img-src`/`media-src`/`font-src`）」「公开前端 CDN（仅 `https://` `script-src`/`style-src`/`font-src`，**不进 `connect-src`**）」「自定义 API（显式警示后放 `connect-src`，支持 `:port`）」三组审批（修 `UI_UX_AUDIT` P1-9）；`/sandbox-assets/` 严禁进 `connect-src`；物理阻断 `parent.document`/`top.document` 并按脚本捕获 `SecurityError`。
- **二期按需实验（不阻塞 `P1-b` 主线）**：
  - 完整 `indexedDB` 垫片（基本 `IDBObjectStore`/`IDBOpenDBRequest`/`IDBTransaction` KV 事件协议，复杂游标/索引在检视器诊断）；
  - 非头跨楼分叉 `mutateFloors`（仅在调用方显式申请分叉且玩家于宿主界面确认后允许）；
  - 卡片自发 `backgroundGenerate`（`generate`/`generateRaw` 强制走后台池、不阻塞正文、切故事 Abort；由 iframe `postMessage` 发起的未确认调用一律计入 G8 `2N` 且单楼上限 1 次 + 故事级熔断器，仅宿主原生确认条/按钮显式点击签发手动豁免令牌）。

---

## 3. 可机器执行的架构门禁体系（G1–G10，零手工白名单、零文件绑定）

| 门禁 | 校验机制 | 硬规则（违反即 `pnpm check` 失败） |
|---|---|---|
| **G1（文件+子域双层无环自动棘轮）** | 确定性 AST 依赖扫描（含 `import type`、穿透 barrel `index.ts` re-export、覆盖 §1.1 全量归属表） | ① 未登记归属的新子域直接失败；② 校验 L0→L3 与层内全序（`index.ts` 为 L3 之上 Facade）；③ CI 断言 `currentCycles ⊆ mergeBaseCycles`；④ 禁新增同子域内文件级环（`P1-a` 已锁死 **G1 = 0**） |
| **G2（Store 零反引）** | 同上静态扫描 | `store/` 对 L2/L3 依赖集合断言 `⊆ mergeBase`（`P1-a` 已清零并锁死 **= ∅**） |
| **G3（目录总量 + 文件复杂度 + 类型逃逸）** | 静态扫描 + `scripts/gate-baseline.json` 快照棘轮 | 新建非测试文件 ≤600 行；core 新路径立即硬执行，现有超限文件按 ADR-0187 独立冻结且不得增长，重命名按新路径检查；禁止无内聚命名（`*-part2.ts`/`*-misc.ts`）；叠加目录总行数与 `as any`/`as unknown` 快照棘轮 |
| **G4（`CompiledTurnIR` 三层缓存与唯一出口）** | 品牌冻结类型 + AST + 合成契约测试 | `CompiledTurnIR` 只读品牌冻结；AST 禁组装器外构造 `LlmMessage`；原样布局变体强制标 `cache-degraded`；**`[v4.0 扩展]`** 断言内联 `SceneAnchorBlock` 跨场追加对前序历史 **0 字节破坏**、原生模式 `hotSuffix` 遵循 ≤ 800 token 预算、`codex_revision`/`lore_revision`/`writing_revision` 变更 O(1) 失效 `context_pack` |
| **G5（写域、玩家锁、CAS 与 `UnitOfWork` ACID）** | 公共端口行为契约测试（重构存活） | ① `compat.st-mvu` 只写 `mvu.*`；② 锁 `outfit` 不锁 `injuries` → `outfit` 0 覆盖、Trace 记拒收；③ 过期 `expectedHeadId` 返 `409`；④ `UnitOfWork` 跨域写入中途抛错整体回滚 |
| **G6（数据库级 I4 + I16/I17 + 沙箱边界）** | SQLite Trigger + `sqlite_master` 存续断言 + 端口签名 + 静态扫描 | 断言 `nodes_immutable` 与无条件 `nodes_no_delete` 双 Trigger 全迁移链存续 + `NodesPort` 无改 `raw`/删除签名 + 禁 `INSERT OR REPLACE`；插件热路径超时跳过写 Trace；**`[v4.0 扩展]`** 段落级局部重写、IC/OOC 锚点与头楼沙箱 `setChatMessages` 100% 过双 Trigger（非头不截断后代）且全仓静态扫描严禁沙箱 `allow-same-origin` |
| **G7（闭环 E2E、UI 洁净与旧库迁移）** | Playwright E2E + 静态扫描 + 迁移测试 | E2E 验证 swipe 切候选、`dropped` 渲染、后台失败重放；一级界面英文内部 schema 键 = 0；WCAG AA 测试；历史合成旧库前向迁移测试通过（含 `sqlite_master` 双 Trigger 校验） |
| **G8（I11 硬预算 + I6 手动切换）** | 假时钟调度契约测试 + E2E | 合成 N 楼假时钟跑后台队列（含自动重试——计入 `2N` 且单楼上限 1 次），程序非用户路径写 `turnMode` = 0；**`[v4.0 扩展]`** 验证双速结算（`Track B-Fast` 每楼轻检/硬事实 + `Track B-Deep` 场末深度复盘）常规均摊调用严格 `≤ 2N`（目标 `≤ 1.2N`）；若启用二期未确认 iframe `backgroundGenerate`，计入 `2N` 且单楼上限 1 次 |
| **G9（`protocol` 唯一跨端契约）** | 静态 DTO 扫描棘轮 | 新增 `server` 响应（含 `.dramaticer.zip` 故事包契约与插件控制台 DTO）与 `web/src/api` DTO 必须源自 `packages/protocol` |
| **G10（总线、动态导入、互斥装配与 CSP/SSRF）** | AST + 运行时校验 + CSP 契约测试 | `emit`/`service` 仅用 L0 强类型命名空间；`core` 禁非字面量 `import()`/`createRequire`；Worker 校验权限（I18）；`server` 除组合根外禁导 `st-compat`；**`[v4.0 扩展]`** 验证 `resolveStoryPluginSet` 拒绝同 `exclusive` 组冲突并存；关闭全部 `compat.st-*` 时纯原生端到端零异常运行；沙箱高权限默认关；三分组 CSP 阻断图床执行脚本、`/sandbox-assets/` 不进 `connect-src` 且 `assertSandboxDomain` 拒回环/内网地址 |

---

## 4. 零返工分阶段实施路线（`P0-a` → `P3`）

| 阶段 | 工单切片与核心交付 | 状态与硬验收门槛 |
|---|---|---|
| **`P0-a1` & `P0-a2`（`p0a-kernel/01–07`）** | ① **底盘止血**：G1/G2/G3/G10 自动棘轮、L0 最小契约与 `UnitOfWork`、`nodes_immutable`/`nodes_no_delete` 双 Trigger + CAS + `node_metadata.reasoning_signature`、全通道受守结算网关（`mvu.*` + 祖先玩家锁）、I11 预算 + G8；② **缓存主干与双水位预热**：`CompiledTurnIR` + G4、70–75% 预热 / 85–90% 原子切换 / 95% 硬顶、Anthropic/Gemini BP1/BP2/BP3 断点与双口径统计。 | **已完成**（`pnpm check` & `pnpm e2e` 全绿，SQLite 引擎级拒绝改删 `nodes`，前缀稳定率 ≥ 95%） |
| **`P0-b`（`p0b-loops/01–06`）** | 接通 `swipeNode`（20+ 冷候选懒加载）与分支树导航、`/trace`+`dropped` 统一全上下文视图与一次性再注入、Web 聊天导入导出与软归档恢复、首启原子 `.sqlite.bak` 备份与前向迁移 G7 门禁、`UI_UX_AUDIT` P0-1/P0-2 与 G7 零命令行 E2E。 | **已完成**（G7 E2E 143/143 全绿，P0 UI 清零） |
| **`P1-a`（`p1a-decouple/01–07`）** | 全量 L0 下沉与 `UnitOfWork`、`G1=0` 与 `G2=0`、拆分除 `repos/canon.ts` 外全部超大文件、清退 `web/src/chat/` 与 Tier A 6 张死表（`v88`）、5 点核心扩展总线（`G10 bus=0`）与 `server` 解耦、Dock 后台健康灯 + 代次隔离 `Replay from Node`（`v89`）+ 失败横幅、离线 100 楼基线（`meanPrefixStabilityRate = 0.9563`）与韧性 E2E。 | **已完成**（`G1=0`、`G2=0`、`G10=0`、`pnpm check` 325/325 & `pnpm e2e` 141/141 全绿） |
| **新版 `P1-b`（`.scratch/p1b-converge/`，8 张粗粒度垂直切片工单）** | **`01` Cordis 插件装配底座与旧壳清理**：`StoryPluginAssembler`、全局/故事双作用域、`story_kv`（`plugins.scope_overrides`/`scope_revision`）、最小互斥矩阵（支持原生大脑 + 原卡前端混搭）、4 套 Profiles、`retain` 留存契约与一键 `lore_entries` 迁移、插件控制台 UI；合并 `director`/`blueprint`/`opening`→`direction`、迁移 `gapPassEnabled`、删除 12 槽裸编辑器/placebo/空壳模型页，生图五大块迁出设定主页。<br>**`02` 原生 `native.world-codex` 插件（迁移 `v90`）**：世界容器与多角色花名册、`world_axioms`、`entity_profiles`、`entity_relations`、`open_threads`、`codex_revision`、L0–L3 四级供给、旧故事无损惰性回退与防双注入、结构化秘密与正向认知。<br>**`03` 三层缓存与 `native.memory-scene` 插件**：内联只追加 `SceneAnchorBlock` + `hotSuffix ≤ 800t` + 渠道 TTL 保鲜档；双速后台（`Track B-Fast` 0-LLM 短路/极窄 `floor_facts` 禁改内心好感 + `Track B-Deep` 场末强模型 `scene_review`）、开放因果伏笔图、局面卡当下动机、中文 FTS5 二字词修复 + `embedding_model_id` 防漂移 + 实体合并派生缓存 + 正向认知 + 零增量穿帮/OOC 轻提示 + 假按钮「重新整理」接真重算 + 台账全中文化。<br>**`04` `native.narrative-craft` & `native.living-world` 插件**：IC/OOC 物理分离（`ooc_directive`/`director_cue`）、守死 I4 的段落级局部重写、一键切场、30s 开局校准、文风示范与升级版原生写作拨盘（双人称/三档输入/防媚去油腻）、三层活世界 + 节奏锁提案（`<background>` 可选卡片）、规划写法收为可手动开关实验插件。<br>**`05` `native.stage-panel` 与资产安全网**：扩展 `declarative.ts` 零代码原生状态面板（5 种内置组件）；Persona 库（三开局统一）、SQLite 在线轻/全备份恢复、基于现有 `fflate`+`yaml` 的 `.dramaticer.zip` 开放故事包（过 G9，零新依赖）。<br>**`06` `st-compat` 正交可开关子插件群**：`compat.st-importer`（默认原生拆包升级且无损保留原卡前端资产 + `xiaobaix-tasks` 提示）+ 彼此完全解耦的 `compat.st-worldbook`、`compat.st-preset`（全保真宏/`SPreset`/`Transport Rewriter` 降级报告）与可叠加共存的 `compat.st-mvu`。<br>**`07` `compat.st-card-sandbox` 插件（Card-UI v2 一期，可与原生全套混搭）**：Portal 常驻宿主 + 轻量楼层沙箱、`/sandbox-assets/<bootNonce>/`、防 SSRF 全量扫描、`sandbox_storage`（M5）+ 零 `allow-same-origin` `Proxy localStorage`、本地 `$`/`_`/`toastr`/`window.Mvu`/只读 `getContext`（含原生只读状态投影）、高权限默认关、头楼 CAS + 非头只读保护、三分组 CSP。<br>**`08` P1 UI 收口与全量长程验收**：修完 `UI_UX_AUDIT` P1-1…P1-10；跑通 500/1000 楼长程召回与因果伏笔/正向知情 A/B、插件热开关（含「纯原生 / 原生大脑+原卡前端混搭 / 酒馆全原样」三态切换）与 Card-UI v2 一期全量 E2E。 | **下一阶段（待建票）**：关掉全部 `compat.st-*` 后全链路纯原生运行；「原生大脑 + `compat.st-card-sandbox`」混搭 E2E 通过；跨场内联锚点对前序历史 0 字节破坏、`hotSuffix ≤ 800t`；中文二字词、embedding 漂移、500/1000 楼因果伏笔召回全绿；双速后台满足 G8；一级界面英文 schema 键 = 0；Card-UI v2 一期安全/CSP/SSRF E2E 全绿；全量 G1–G10 通过。 |
| **新版 `P2`（独立垂类包 + 打包 Spike）** | ① 独立可开关包 `packages/visual-stage`（视觉 DNA `lockedFields` 直读活实体状态 + NovelAI/ComfyUI 实测 + 零主模型成本舞台模式与按段点击多声线 TTS）；② 独立可开关包 `packages/canon`（迁出 `repos/canon.ts`）；③ 应用层对话式创世 `worldsmith`（原生输出 `.dramaticer.zip`/`world-codex`）+ 受众隔离 `SKILL.md`（`audience: writer \| auditor \| both`）；④ 合入 `UI_UX_AUDIT` P2 视觉打磨；⑤ **执行 2–3 天跨端打包 Spike**：实测对比「内置 Node 22(`node:sqlite`) + 系统托盘启动器 + 默认浏览器/PWA」「Electron」「Tauri v2 + Sidecar(`node:sqlite` + Windows Job Object)」「Node SEA 便携包」的 Defender 误报、体积与启停稳定性，产出报告供人类拍板 P3（不在本轮直接执行 P3）。 | 全部垂类包可一键开关；`auditor` 技能 0 泄露进主写手；换装/战损生图锁字段 0 漂移；舞台/朗读主模型 Token 增量 = 0；产出打包 Spike 实测拍板报告。 |
| **`P3`（待人类确认 Spike 结论后执行）** | 按胜出方案发布一键零命令行桌面包 + 默认关闭且带 Token 配对的局域网访问 + Docker 镜像 + 社区插件与 `.dramaticer.zip` 开放规范文档。 | 裸机双击 1 分钟零命令行开玩；局域网 Token 配对安全验收通过。 |

---

## 5. 合规备忘（不阻塞 `P1-a` / `P1-b` 开工）

1. **显式永久销毁故事 / 废弃分支 GC（I4 边界）**：确认前严格保留现行无条件 `nodes_no_delete` Trigger（G6 锁死）；若后续需要支持“用户显式永久删除敏感故事/清理大量废弃 swipe”，必须走独立 ADR + `docs/dev/HUMAN.md` 人类授权后再引入受控维护清理接口。
2. **「规划」写法下沉为可选实验插件（I6 兼容）**：严格遵守 I6 纯手动切换（G8 静态扫描锁死程序零自动改写 `turnMode`）；仅默认在「次世代原生」组合中关闭「规划」插件，玩家随时可在插件控制台手动重新开启，不改变任何不变量。
