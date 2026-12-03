# Dramaticer 新一代活体叙事操作系统架构与系统降熵总案（全量校准终版 v3.6）

> **日期**：2026-12-03（v3.6：在 v3.5 冻结基础上，按真实重度卡片前端 API 与运行形态审计补齐 **Card-UI v2（卡片前端宿主升级）**并完成独立红队复核收口——落地内核零 ST 的故事级常驻沙箱宿主 + 零重挂可控浮层、`/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)` 不可变外置脚本端点与确定性加载序、防回环 SSRF 的全量域名扫描与分层桥载荷限额、独立 `sandbox_storage` 表与同步预水合 `Proxy` `localStorage`/`indexedDB` 零 `allow-same-origin` 桥接、本地 `$`/`_`/`toastr`/`window.Mvu`/只读 `SillyTavern.getContext()` 垫片、高权限默认关闭、接通 `st-helper-host` 多楼读写（非头保护）/故事世界书/受 G8 管控的后台生成 API，以及按图床/CDN/API 分指令收紧的 CSP 三分组审批）  
> **状态**：**全量校准冻结（Final Frozen v3.6 — Ready for `/goal` Execution）**  
> **核心定位**：不甘于“修补旧版酒馆”，以「第一天理想态」构建**下一代开源活体叙事操作系统（Living Narrative OS）**——**极简深邃的 Narrative Kernel + 5 点精简核心扩展总线 + 独立可选垂类包（ST 全生态兼容 / 视觉 DNA 舞台 / 原著同人 / 对话式创世）**，同时死守 95%+ KV Cache、单事务 ACID、玩家主权与机器可执行的架构红线。

---

## 0. 北极星愿景、实盘真相与红队收敛结论

### 0.1 解除旧范式掣肘：新一代 AIRP 的五大代际跃迁
1. **活体世界，而非静止聊天框**：每楼 0-LLM 确定性时钟推进离场 NPC 议程与暗线条件，条件命中即按需单点推演并自然浮现（“推门而入”），章末批量推演兜底——在 ≤ 2 次/楼预算内让世界真正持续运转。
2. **认知级记忆，而非盲目 RAG**：严格 ADD-only 情景底座 + 三速分层 + 实体合并派生缓存（防千楼噪声）+ 双轴情感弧光（内心 vs 外在）+ 正向认知建模防粉红大象 + 离场硬视角掩码。
3. **双轨纯文学演出 + `CompiledTurnIR` 缓存锁死**：前台绝对纯正文，结构化中间态 `CompiledTurnIR` 物理锁死冷前缀与多级缓存断点，后台异步演算并配**失败状态灯 + 按楼层重放（Replay from Node）**补偿闭环。
4. **状态驱动的多模态舞台**：永久外貌字段锁（`lockedFields`）的角色视觉 DNA 直读世界状态机的衣着/战损/天气，异步出图 + 零主模型成本的可选视觉小说舞台（立绘差分/背景/BGM）。
5. **零包袱内核 + 克制而强大的扩展生态**：**拒绝“14 点大而全 OS 总线”的第二系统效应**——内核只保留 **5 个通过 Deletion Test 的核心扩展点**，大型垂类功能（`st-compat`、`canon`、`visual-stage`）作为独立可选工作区包挂在清晰端口上，做到“内核零 ST、默认极简克制、装上即无限拓展”。

### 0.2 经多方独立复核的实盘现状（2026-12-03，`p0a-kernel/01` 已落盘基线）
Dramaticer 现有 574 个非测试源文件、**2,604 个单元测试**（含 `p0a-kernel/01` 新增 22 个门禁红绿灯测试）与全绿 E2E；G1/G2/G3/G10 自动棘轮已在 commit `ed728c8c` 上线锁死当前基线，现存待治理架构熵如下：

| 类别 | 源码核实事实 | 处置策略 |
|---|---|---|
| **子域循环依赖** | `core/src/` 共 **27 子目录 + 10 根文件**（已预登记 `domain/` 为 L0）；门禁精确锁定 **173 条子域环边 / 291 条文件环边 / 59 条层序违规 / 16 个 `store` 对 L2/L3 反引子域**；`server` 6 个路由文件直接 import `@dramaticer/st-compat` | 四层全序 DAG + L0 下沉 + `UnitOfWork` 窄端口 + server 路由解耦 |
| **巨型上帝文件** | 门禁基线锁定 **16 个巨型文件**与 **75 处类型逃逸**、**6 处总线转发签名**（最重 10 个：`migrations.ts` 2557、`repos/canon.ts` 2487、`Play.tsx` 2162、`providers.ts` 1919、`Memory.tsx` 1747、`code-plugin-worker.ts` 1594、`AssistantDrawer.tsx` 1485、`client.ts` 1453、`turn.ts` 1328、`AdvancedSettings.tsx` 1259） | 按内聚拆解（`repos/canon.ts` 豁免 P1 拆分，待 P2 整体迁出 `packages/canon`） |
| **平行体系与废弃表** | `web/src/chat/`(15，其中 `floor-sandbox.ts`/`sandbox.ts`/`blocks.ts`/`*-form.ts` 仍被 `v4/` 活跃复用) vs `web/src/v4/`(35)；`core/director/`(21) vs `core/direction/`(3)；`settle.ts`/`scene-log.ts`/`gap-pass.ts`（`gapPassEnabled` 为活设置需平滑迁移）；`migrations.ts` ~20 张废弃表；六文风、四指令、三上下文控制并存 | 先将 `web/src/chat/` 内活模块迁至 `web/src/sandbox/` 与 `web/src/v4/` 再清退废弃残留（含平行 `helper-sandbox.ts`）；其余旧体系迁移调用方后彻底删除；首启自动 `.sqlite.bak` + 旧库前向迁移门禁 |
| **缓存与状态 5 颗暗雷** | ① `chat/template.ts:164` 动态 `lore` 在 `history` 前；② `turn.ts:643-751` 旁路插条目/拨盘/手记绕预算破恒尾；③ **`kernel-surface.ts:68-89` 现存 `request.rewrite` 钩子可直接改写整段消息数组破坏冷前缀**，且 `on/emit` + `service<T>` 允许任意字符串逃逸；④ `pack-format.ts:82-98` 不含 lore 内容哈希；⑤ `settle.ts`、`PendingLedgerView.commit()` 与 `routes-sandbox.ts`（将沙箱写入伪造为 `source: "player"` 且不限 `mvu.*`）均漏查 `player_edits`、全仓 0 处 `expectedHead` CAS、`chunk_vectors` 缺 `embedding_model_id` | P0-a 全部止血：废除 `request.rewrite` 改 `CompiledTurnIR`、守死现有 `nodes_immutable` 并补无条件 `nodes_no_delete` Trigger、全写入通道收口唯一受守结算网关（玩家锁 + 通用前缀作用域）、补 CAS、加 `embedding_model_id` |
| **真接线 vs 新建项厘清** | 已有底层待接 UI：`swipeNode`、`/trace`、`dropped`、`chat-import.ts`/`chat-export.ts`、软归档恢复；**零实现的新建工程**：整库在线备份/恢复、原生无损可回导导出格式、Persona 库、全保真预设接入（依赖 P1 概念收敛） | 严禁把新建工程伪装成 P0-b 接线，全部合理排进 P1-b |

### 0.3 不可违背的工程不变量（`AGENTS.md` I1–I18）
- `core` 零 ST 且不依赖他包（I1/I15）；`nodes.raw` 永不修改（I4，**下沉至 SQLite Trigger 引擎级锁死**）与三视图派生（I8）；状态存差量（I5）；三写法纯手动切换、不做多 Agent 辩论、复查不阻塞（I6/I7）；不干预玩家与间隙均摊 ≤ 2 次/楼（I9/I11，**升级为 G8 机器门禁**）；台账经结算器校验、不强迫主模型输出结构（I12/I13）；插件不改原文、热路径超时熔断、代码插件权限声明展示（I16–I18）。

---

## 1. 核心分层 DAG、100% 模块归属与 `UnitOfWork` 事务模型

### 1.1 `packages/core/src/` 全量 27 子目录 + 10 根文件归属表（废除“同层禁依赖”，实行严格全序无环 DAG）

所有代码遵守**上层可依赖下层、层内按声明全序单向依赖、严禁任何文件级或子域级环**；任何未登记的新目录门禁直接报错：

| 层级 | 层内单向全序规则（只许左→右，严禁反向） | 100% 实盘目录/文件归属 | 演进与清退动作 |
|---|---|---|---|
| **包级 Facade 出口** | 位于 L3 之上，只做公开 API 聚合导出（不参与 L0 计数，禁止被包内任何文件反引） | `index.ts` | 唯一对外桶出口 |
| **L0 `domain/`** | 零内部依赖、零运行时 I/O 副作用（仅纯类型、值对象、路径规范、纯校验、品牌化 `CompiledTurnIR`/`LlmMessage`/Trace/CAS/锁契约、5 点扩展契约与强类型事件/服务注册表） | 原 7 个纯根文件：`entity.ts`, `json.ts`, `tokens.ts`, `state.ts`, `timeline.ts`, `trace.ts`, `env-ref.ts` + 下沉共享契约 | **P0-a 外科前置**：先下沉 CAS/路径/锁/IR/Trace 与 3 张核心表端口；P1-a 全量完成 |
| **L1 基础设施与事务层** | `env / run-log → llm → store(含 UnitOfWork) → settings / sandbox → retrieval` | `env.ts`、`run-log.ts`（含 `process.env`/文件 I/O 副作用）、`llm`、`store`（提供 `UnitOfWork` + 窄仓储端口）、`settings`、`sandbox`（桥契约下沉 L0，严禁再增 `sandbox → plugins` 逆向边）、`retrieval`（合法依赖 `L0 + llm + store`，对 `memory` 类型下沉 `L0`） | `store` 清零对 16 个 L2/L3 子域的反引；`StoryStore` 退为组合根 |
| **L2 领域深模块层** | 允许依赖 `L0 + L1`；采用**分组偏序 DAG**（破 173 条子域环边前以 G1 AST 最小割集校准）：核心主链 `blocks → structured → edits → ledger → memory → canon(暂留) → direction → context`；独立无边同级子域 `preferences`、`explain`、`serial`、`images(暂留)` 不硬排伪先后，严禁任何环 | `blocks`、`structured`、`edits`（玩家锁唯一权威）、`preferences`、`ledger`、`memory`、`direction`、`context`、`explain`、`serial`；**过渡合并/迁出**：`director`/`blueprint`/`opening` → 合并进 `direction`；`world-model` → 并入 `memory` 删除；`canon` → P2 整包迁出为 `packages/canon`（P1 豁免拆 `repos/canon.ts`）；`images` → P1 清出主页冻结，P2 迁出为 `packages/visual-stage` | `blocks`/`context` 消费 L0 契约由 L3 注入（破 `plugins/chat/tools` 环）；`ledger`/`memory` 由 L3 注册后台任务（破 `background` 环） |
| **L3 编排与宿主层** | `plugins → tools → background → chat → assistant → cli` | `plugins`（5 点核心扩展宿主）、`tools`、`background`（间隙调度 + I11 硬预算 + 重放）、`chat`（双轨回合执行）、`assistant`（助手运行时，应用层 `worldsmith` 承载）、`cli` | 负责开 `UnitOfWork` 事务、注册后台任务、分发扩展点 |

### 1.2 `UnitOfWork` 跨域单事务契约（防窄端口撕裂 ACID 与防 `async` 锁库）
L1 `store` 统一暴露同步 `UnitOfWork` 端口，内部开启单 SQLite `BEGIN IMMEDIATE` 事务并发放事务作用域窄端口集合（`nodes` / `ledger` / `memory` / `direction` / `edits` / `canon`）：
- **运行时同步防 `async` 护栏**：`uow.run(fn)` 必须在运行时检查回调返回值——一旦检测到 `Promise` / `Thenable`（误写 `async` 或调用异步 I/O），立即同步回滚并抛出致命错误，杜绝写锁挂起引发 `SQLITE_BUSY` 雪崩；
- L2 深模块只接收窄端口，不各自包跨域事务；
- L3 编排层（回合提交、后台结算落盘、重放结算）在单次 `uow.run(ports => ...)` 内原子提交所有跨域写入，中途抛错整体回滚（由 G5 契约测试硬锁死）。

### 1.3 克制的 5 点核心扩展总线 + 独立工作区包（混合模型，拒绝第二系统效应）

通过 Deletion Test，将原 10 个核心扩展点**砍至 5 个真内核边界**，并明确承认**混合模型**：核心能力通过 5 点总线接入，重型一方垂类（ST 兼容、原著、视觉舞台）以**独立可选工作区包**形态组织（按需声明自有存储表/迁移、HTTP 路由与原生壳页面，不为了 2 个一方模块把内核总线膨胀成 14 点重型 OS）：

| # | 核心扩展点（L0 强类型定义） | 语义与硬护栏 |
|---|---|---|
| 1 | `content.codec` | 角色卡、聊天、故事包、预设的导入导出编解码，产物经校验入库 |
| 2 | `context.contributor` | 统一冷热槽位贡献，显式标记 `volatility: 'cold' \| 'hot'`；`cold` 强制按稳定 `id` 排序并哈希 pin（内容变动须走 `hot` 或显式归档事件）；`hot` 受 I17 超时熔断、统一预算与 `dropped` 追踪 |
| 3 | `world.schemaAndGuard` | 声明隔离的状态命名空间与校验钩子（如 `mvu.*`）；**所有写入必经唯一结算器并服从玩家锁（I12/I16）** |
| 4 | `world.gapJob` | 间隙后台异步任务，接入 I11 预算核算（长任务如原著整书抽取显式声明为独立 `longRunning` 豁免队列，不塞进每楼间隙配额） |
| 5 | `view.stageAndBlock` | 故事级常驻沙箱宿主、楼层渲染器、可控浮层槽、块视图、段落插图与可选舞台视图，只派生不改原文（I8）；L0 仅暴露领域中性的通用桥能力（`storage`/`events`/`overlay`/`readFloors`/`mutateFloors`/`readLore`/`writeLore`/`backgroundGenerate`），严守 I1/I15/I16/I18 |

- **三档安全模型（修复 M1 分类错误）**：
  1. **纯数据声明式包**（零代码执行：JSON Schema、规则表、`SKILL.md` 纯文本知识、视觉 DNA）——可直接随卡打包；
  2. **沙箱前端代码**（HTML+JS iframe，如 `st-helper-host` 故事级常驻交互脚本与楼层状态栏）——**按代码执行监管**，一律 `sandbox="allow-scripts"`（**永不开启 `allow-same-origin`**），静态外置脚本仅放行路径级 `${localAssetOrigin}/sandbox-assets/`（严禁进入 `connect-src` 或 `/api/*`），走 I18 权限声明、白名单交互桥，以及按「图床媒体 / 公开 CDN / 自定义 API」三类分组勾选并分指令收紧的 CSP 审批（P1-9）；
  3. **Worker 隔离代码**（任意 JS 扩展）——安装时强制展示完整权限清单，Worker 消息边界执行运行时能力与命名空间校验（I18），随卡首次挂载的扩展/工具必须显式确认。
- **有状态扩展存储契约（修复 M5）**：独立扩展/工作区包自有表须显式声明**分支锚定语义**（`story-level` 或 `node/path-anchored` 如 `canon_cursors`）、纳入整库备份与恢复清单、并声明卸载数据策略（`retain` 保留供重装恢复，或 `purge` 用户确认清空）。
- **`server` 路由解耦**：收敛 `packages/server` 中 6 个直接 import `@dramaticer/st-compat` 的路由文件，改为从宿主启动时注册的 `content.codec` / 渲染器 / 沙箱服务集合消费能力。
- **独立工作区包分工**：`packages/st-compat`（ST 全生态兼容）、`packages/visual-stage`（P1 从设定主页清场冻结，P2 解冻抽离，自有 NovelAI/ComfyUI 队列仅复用 L1 通用限速工具）、`packages/canon`（P2 整体迁出为独立可选包，不硬塞总线）；对话式创世（`worldsmith`）归应用层助手技能，不占内核总线；MCP Bridge 延后至 P3+ 按需作为工具适配评估。

---

## 2. 七大正交核心与宿主能力契约（红队硬化终版）

### 2.1 `timeline`（时空树 + CAS + 引擎级 I4 锁死）
- **引擎级不可变（I4）**：保留并断言现有 `nodes_immutable`（`BEFORE UPDATE ON nodes`，拦截对 `nodes` 的一切 `UPDATE`），新增无条件 `nodes_no_delete`（`BEFORE DELETE ON nodes` 直接 `RAISE(ABORT, 'I4 violation')`，与既有 `player_edits_no_delete` 及软归档 `archiveStory()` 语义一致，彻底拦截 `DELETE + INSERT` 绕过）；同时在 G6 与 G7 历史库前向迁移测试中从 `sqlite_master` 断言全迁移链跑完后两道 Trigger 依然存在（防 12 步表重建静默丢 Trigger），辅以 `NodesPort` 无写 `raw` 方法签名检查。
- **CAS 乐观锁**：`stories.head_revision` 单调递增；写楼/swipe/切分支/编辑必带 `expectedHeadId`/`expectedRevision`（冲突返 `409`）；过期后台任务标 `stale` 丢弃。
- **前端完整闭环与冷热 Swipe 性能**：接通 `swipeNode` 同楼多候选切换与分支树导航（含中途位置恢复）；针对实盘单楼最高可达 20+ 个候选的场景，主对话流仅加载激活分支正文，**冷候选按需懒加载**并支持快速跳转；拆清「真撤回（head 回退 + 可 redo）」与「静音导演线（可解除）」。
- **推理签名透传（不改 `raw`、不触发 `nodes_immutable`）**：在独立 `node_metadata` 表或建节点时一次写入的只读元数据列中保存 `reasoning_signature`（thought signature），在多轮工具调用或续写时按渠道要求原样回传，严禁 `UPDATE nodes`。

### 2.2 `world`（写域硬隔离 × 后台字段覆写 × 四级优先级仲裁）
- **全通道统一受守网关与写域硬隔离**：`settle.ts`、`scene-log.ts`、`PendingLedgerView.commit()` 与 `packages/server/src/routes-sandbox.ts`（**立即停止将沙箱 `writeState` 伪造标记为 `source: "player"`**）全部收口至唯一核心受守结算网关；核心支持领域中性的插件写域前缀约束（由 `packages/st-compat` 为 `st-mvu` / ST 渲染器声明 `allowedPrefixes: ["mvu"]`，严守 I15），**严禁写入原生 `character.*` / `scene.*`，只能写 `mvu.*`**；原生界面或视觉扩展读取 MVU 变量只走单向只读映射，从根源消除 80% 三方冲突。
- **四级静态优先级 + 叶字段前缀锁 + Schema 同步扩展**：`1. 祖先路径玩家锁 > 2. 本轮玩家手动编辑 > 3. 确定性规则扩展（MVU/TRPG） > 4. 后台 LLM 结算器`。同步扩展 `packages/core/src/ledger/schema.ts` 与 `LEDGER_PATH_GUIDE`（放行 `character.<id>.injuries` 字符串数组或 `injuries.<slug>` 稳定字典键，以及 `mood`/`posture`）；锁按路径前缀（含子树）在结算器绝对否决；叶字段逐一比对（锁 `character.林雪.outfit` 不挡 `injuries` 更新）；数组字段锁粒度定为整字段（单条独立锁改用 `injuries.<slug>`）。
- **后台结算模型契约（明确仅约束后台结算模型，严守 I13 不约束前台主模型）**：对易变状态字段输出单字段完整新值，确定性结算器比对新旧快照落 `state_diffs`；`st-mvu` 在沙箱求值出绝对值后经 `settler` 通道提案。

### 2.3 `compiler`（`CompiledTurnIR` 唯一出口 + 废除 `request.rewrite` + 多级缓存断点）
- **废除 `request.rewrite` 旁路（修复 B3）**：删除 `kernel-surface.ts:68-89` 任意改写消息数组钩子，并拆除 `turn.ts:643-751` 旁路追加与 12 槽裸编辑器。
- **双层编译结构 `CompiledTurnIR`**：
  - `compiler` 唯一产出结构化只读对象：`{ coldPrefix, chapterArchives, historyBlocks[], hotSuffix[], contract, assistantPrefill? }`，品牌标记冻结，杜绝外部篡改。
  - **多角色 `hotSuffix` 与尾预填充保真**：`hotSuffix` 保持**有序多角色消息数组**（`system`/`user`/`assistant`），不拍扁为单条 `system` 文本；新增顶层可选槽位 **`assistantPrefill?: string`**（位于最后一条 `user` 消息之后，与渠道体检 `supportsPrefill` 联动，支持则原生透传，不支持则回落 nudge 或告警），同时保证 `WRITING_CONTRACT` 恒在最终 `user` 消息前/内且不被覆盖；默认 `maxTokens` 按思考档位自适应（关闭 `8192` / 低思考 `16384` / 高思考 `32768`，受模型上限裁剪），导入预设时忠实继承其采样与推理参数。
  - **冷前缀防双重失效（含带路径哈希校验的双水位预热与 `customStripTags`）**：`historyBlocks` 按节点缓存派生 prompt 视图（`key = parserVersion + customStripTagsHash + regexFingerprint`，支持故事/预设级配置自定义剥离标签纳入统一缓存键）防 I8 解析器漂移；历史软上限 `H_max`（如 24k–32k tokens）实行**双水位预热切换**：
    - **预热水位（70%–75% `H_max`）**：后台提前生成最旧 **30%–40%**（约 15–25 楼）的章摘要并暂存为 `pending_chapter_archive`，**强制绑定 `(start_node_id, end_node_id, ancestor_path_hash)`**（暂不注入 `CompiledTurnIR`）；
    - **滚动水位（85%–90% `H_max`）**：前台先做 O(1) `ancestor_path_hash` 校验——匹配则同步原子切换（弃旧块 + 转正 `pending`），保证真正只触发 **1 次**前缀重建；若期间发生编辑/swipe/切分支导致哈希失配，直接丢弃废摘要并重算或走 95% 硬顶截断，严禁脏转正；
    - **硬顶兜底（95% `H_max`）**：若极端情况下 `pending` 仍未就绪，只截断旧块不插摘要，待下个滚动周期合并，绝不在窗口中途插队二次破缓存；重算档案以新版本追加不改旧节。
  - **多级缓存断点与双口径指标拆分**：在支持显式断点的渠道（Anthropic/Gemini）设三级断点（BP1：`character+persona+lore_constant` 末；BP2：`chapter_archives` 末；BP3：`history` 末）；P1 基线将缓存指标拆分为两项独立口径——**前缀字节稳定率 ≥ 95%**（框架可控硬指标）与**实测 `cached_tokens` 命中率**（反映人类 3–8 分钟阅读间隔下的渠道 TTL 衰减，用于校准长 TTL 开关与断点策略）。
  - **ST 原样模式隔离（修复 Q2 & M7）**：默认「ST 缓存友好模式」将预设中历史前静态条目直接映射进 `coldPrefix`、历史后条目保留角色顺序进 `hotSuffix`、动态世界书 `depth: 0..4` 重映射到 `hotSuffix` 尾部保 95% 缓存；用户显式开启「ST 原样模式」时，走 `ext-st-compat` 提供的故事级**终态序列化器（`Transport Rewriter`: `CompiledTurnIR → PromptMessage[]`）**执行中插，强制标记 `cache-degraded`、在 Trace 与检视器精确报告击穿楼层（如“已插入至倒数第 4 楼，缓存仅命中至第 38 楼”）；计时器（`sticky/cooldown/delay`）以**当前分支祖先路径位置**为时钟源，切分支/swipe 重建；EJS/递归受指令数 + wall-clock 双限燃料保护，单条目超限跳过写 Trace，整钩子超时（I17）该轮整体回落优化模式 + 显式横幅。
  - **`pack.ts` O(1) 变更校验**：复用现有 `story_kv` 维护单调递增 `lore_revision` 与 `writing_revision`（零 DDL 迁移冲突，适配上千条世界书大卡，避免每次全量哈希），`pack.ts` 指纹绑定上述版本号，修改任意设定/拨盘/指令后 O(1) 精确失效重建。

### 2.4 `memory`（ADD-only + 双层直读投影 + 正向防粉红大象 + 防向量漂移）
- **设定副本与记事页双层投影（修复 Q8）**：`lore_entries` 与 `notebook_versions` 物理隔离；记事页「底色」段改为对 `lore_entries / entities.description` 的**实时直读投影**（挂 `source_content_hash` 缓存，改设定零延迟同步）；「现在/经历」段归 `notebook_versions`；底色大幅变更时标 `base_profile_dirty` 触发未锁动态段自检、与锁句冲突仅出 Diff 建议；升级卡走三方合并并重烘焙 `characterPrompt`。
- **千楼长程去噪、中文二字词修复与向量防漂移（修复 M3/M4）**：`chunks`/`chunk_vectors` 落库 `embedding_model_id`，启动/换渠道不匹配即标 `stale` + 后台重建 + 检视器告警；**修复 `retrieval/chunk-index.ts` 中文 FTS5 trigram 对二字词（人名/地名/道具）返回 `null` 或零交集的死角**，增加中文 bigram / 本地轻量分词回退并与向量重建统一升级索引；新增可重建的**「按实体事件合并派生缓存」**抑制 500–1000+ 楼重复事件噪声；支持排除工具/规则类世界书不入记忆摘要（`excludedLorePatterns`）及历史回填分批限流（`batchMaxFloors`）；P1 基线必含 500/1000 楼合成长程召回抽检。
- **实体记忆深化（动态主角 + 相对时间 + 生活细节与 NPC 关系网）**：
  - 为主角建立动态记事页，区分「自身实况」与「外界口碑/他人印象」；
  - 记忆事件 `storyTime` 与当前世界时钟求差，注入上下文时自动标注**相对时间坐标**（如「距今 12 天前 · 第 38 楼」），防止旧事件里的“昨天”引发时间错乱；
  - 记事页预留极简「生活习惯/癖好」与「NPC 间关系」小槽，防摘要压缩洗掉人物活人感。
- **正向认知建模防粉红大象 + 零增量语义穿帮/OOC 检测（修复 Q6）**：彻底废除否定式“B 绝不知道 X，严禁提及”；改为**正向陈述角色当前局部/错误认知**（如“林雪当前以为密室只有旧账本”）+ 秘密本体独立置于「私密事实（仅限知情者：A）」块且**严禁在该块出现不知情者 B 姓名**；穿帮与 OOC 检测采用双层零增量配合——① **0-LLM 兜底扫描**覆盖「高熵专有名词且全场无人知情」及「玩家配置的禁用词/去 AI 味词表」；② **零增量语义检测**：在每楼必跑的 `scene_log` 后台输出里顺路增加可选字段 `suspectedInfoLeak: { leaked, actor?, reason? }` 与 `suspectedOoc: { detected, actor?, reason? }`（0 额外 LLM 调用）；命中后在对应楼层角落亮**非阻塞轻提示（「疑似信息差穿帮 / 人设偏离 / 命中禁用词 → 一键改这句或按此原因重 roll」）**。
- **双轴情感、元话语禁令与中文台账**：`situation` 与记事页固定渲染 `affectionInner/affectionOuter/inertia/turningPoint`；硬禁旁白元话语；百科锁定句恒胜；「重新整理」接真重算；台账全量中文化映射。

### 2.5 `director`（三层活世界 + 幕间卡片）、写作控制与 `SKILL.md` 受众隔离
彻底消除“章间冻结 40 楼”的体感落差，同时严格不破 ≤ 2 次/楼预算（当前 `scene_log` 1.0 + `archive` ~0.15 + 章末 ~0.1 ≈ 1.25，余 ~0.75 headroom）：
1. **每楼 0-LLM 确定性 World Tick**：纯代码推进离场 NPC 议程计时器（`dueAtStoryTime`）、位置移动、截止日期与关系惯性衰减；
2. **命中触发按需单点 `offscreen_tick`**：每楼 `scene_log` 更新时间/地点/事件后，纯代码扫描离场议程触发条件（`dueAtStoryTime` / `triggerLocation` / `triggerEventTag`）；仅命中时（约每 5–10 楼 1 次）异步派发 1 次带 `viewpoint` 硬掩码的单点推演，产出待浮现事件进 `director` 队列，下一楼自然“推门而入”，并支持可选开关以折叠**「幕后幕间卡片（`<background>` 派生视图，不污染主历史）」**呈现给偏好群像的玩家；
3. **章末宏观批量推演兜底**：处理无具体触发器的长线宏观势力演化。
- **原生高频写作控制**：写作拨盘补充中文 AIRP 最高频三项原生控制——**双人称独立配置（主角人称 × 角色人称）**、**玩家输入处理三档（严格防抢话 / 仅扩写润色 / 允许顺势推进少量动作）**、**角色独立意志/防媚 User 与去油腻开关**；三写法（快速/规划/深度）纯手动切换（I6/I7），修复默认 `fast` 切不到实验写法（P0-1）并明示故事级作用域；删除未生效的走向约束「松/中/强」。
- **`SKILL.md` 受众隔离（Writer vs Auditor）**：声明式 `SKILL.md` 支持 `audience: 'writer' | 'auditor' | 'both'`——正面文风与世界观礼仪只给写手模型，**禁词规则与防 OOC/防霸总红线对主写手隐藏**，仅在深度写法的只读自查清单或快速写法的 0-LLM/后台审计阶段生效（彻底规避写手注意力稀释与粉红大象效应，严守 I7）。

### 2.6 双轨后台韧性、媒体物理分离与存量数据无损升级
1. **异步后台「静默失败与状态漂移」补偿闭环**：
   - Dock 顶栏常驻**后台健康状态灯**（绿/黄/红，点击直达失败楼层与原因）；
   - 新增 **Replay from Node（从指定楼层重放结算队列）**，明确区分两类操作、防半成品混读与跨分支污染：
     - **确定性重算（0 LLM）**：改了历史锁或快照损坏时，纯代码重放当前有效 `state_diffs` 重建快照缓存；
     - **重跑后台 LLM 结算（N 次 LLM）**：某楼 `scene_log` 失败或幻觉后重跑 `N..head`；为 `memory_events` 与 `state_diffs` 引入带范围提交语义的 `replay_runs(id, status: 'staging' | 'committed' | 'failed', branch_path_hash, start_node_id, end_node_id)` 与 `replay_generation`——重放全段期间只写 `staging`，**整段成功才原子切换为 `committed` 有效代次**，严守 ADD-only（不改不删旧行）；中途失败或被新回合 CAS 打断时，绝不静默混读 `gen=2` 前段与 `gen=1` 后段，而是在健康灯里将未完成段显式标红为 `needs_replay`；若起点 `N` 是多分支共享祖先，重放默认仅作用于当前分支路径，并将受影响的兄弟分支下游显式标记为 `stale`；自动尊重所有玩家锁；
   - 连续失败 N 次时前台亮非阻塞降级横幅（提示检查后台渠道/保底状态）。
2. **媒体与大体积脚本物理分离 + 存量 SQLite 无损升级安全网**：
   - 所有插图、背景、参考图、音频二进制，以及现代角色卡内嵌的**大体积前端脚本/SPA 资产包（实盘可达数 MB，突破 200 KB 内联上限）**，严禁作为大 BLOB 重复塞进 SQLite 或每楼内联 `srcdoc`，统一按内容寻址外置存放于 `data/media/<sha256[:2]>/<sha256>.ext`，沙箱 iframe 通过本地静态资源端点一次加载并复用浏览器缓存；在线备份明确区分**秒级轻备份（仅 SQLite）**与**完整归档备份（SQLite + 媒体/资产目录）**；
   - 跨主版本首次启动前自动创建 `.sqlite.bak` 备份；所有迁移幂等单向、失败一键回滚；CI 新增「历史旧版本合成库一路前向迁移至最新版」自动化测试（含 `sqlite_master` 双 Trigger 校验）。

### 2.7 卡片前端宿主升级（Card-UI v2：内核零 ST × 现代重度交互卡高保真兼容）
- **内核零 ST、安全底线与权限分级（I1/I15/I18）**：L0 `domain/` 仅定义领域中性的通用沙箱宿主与交互桥原语（在原有 `sendMessage`/`fillInput`/`readState`/`writeState`/`openImage` 基础上，扩展 `storage`、`events`、`overlay`、`readFloors`、`mutateFloors`、`readLore`、`writeLore`、`backgroundGenerate`；不新增任何 `sandbox → plugins` 逆向边），**零 ST 符号进入 `core`**；全部 ST 前端垫片与兼容接口收口在 `packages/st-compat`。所有沙箱 iframe 严格使用不透明源 `sandbox="allow-scripts"`，**永不开启 `allow-same-origin`**。严格拆分「标准展示/只读能力（默认允许）」与「高权限写入/开销能力（`sendMessage`/`writeState`/`mutateFloors`/`writeLore`/`backgroundGenerate`）」，高权限能力**默认关闭**，须在导入审批或故事设置中由玩家显式勾选开启（I18）。
- **双层沙箱宿主 + 零重挂可控浮层（修复 iframe 裁剪与状态丢失）**：
  - 拆分**故事级常驻沙箱宿主（`StorySandboxHost`，每故事唯一实例，切故事或关闭时彻底销毁）**与**轻量楼层渲染沙箱（`FloorSandbox`，仅跑本楼显示正则 HTML 与楼层内联片段，支持离屏按需挂载/卸载，消除每楼重复注入数 MB 全局脚本导致的 OOM）**；两者经父页面代理的故事作用域事件总线（含环路深度上限与频率限流）互通，并接收宿主生命周期事件（`floor:added/updated`、`branch:switched`、`state:changed`）；
  - `StorySandboxHost` 挂载于顶层稳定 Portal（**绝不做 React 跨父节点迁移重挂**，防 iframe 重载丢内存态），仅通过 CSS 在 `0×0` 隐藏态与宿主包壳的固定抽屉/模态框间切换（宿主壳永久保留顶部关闭条与一键停用逃生舱）；悬浮启动钮由卡片通过 `overlay` 发送声明式元数据 `{ id, label, icon, badge }`，由宿主壳原生渲染并回传点击事件。
- **外置内容寻址端点 + 确定性加载序 + 防 SSRF 域名扫描 + 分层限额**：
  - 大体积卡片脚本包（≤ 16 MB/文件，解耦内联 `FLOOR_RENDERER_TEXT_LIMIT = 200 KB`）与本地共享兼容库经 `data/media/` 外置，由本地服务暴露只读不可变端点 `/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)` 与固定 `vendor/` 白名单（设 `Cache-Control: public, max-age=31536000, immutable`、`X-Content-Type-Options: nosniff`，**旁路 Cookie 认证以兼容 P3 局域网密码模式、严禁 `30x` 重定向**、`bootNonce` 防外部网页指纹探测本机，`Access-Control-Allow-Origin: *` **仅限 `/sandbox-assets/*` 绝不施加于 `/api/*`**）；CSP 仅允许路径级 `${localAssetOrigin}/sandbox-assets/<bootNonce>/` 加载静态资源且**严禁进入 `connect-src`**，默认拒绝 `'unsafe-eval'`/`blob:` 并在检视器明示诊断；
  - 沙箱加载外置脚本与 ES module 强制设 `async = false` 与 `crossorigin="anonymous"`（保证完整错误堆栈用于按脚本诊断），并**等待全部预置库与外置脚本加载完成后再派发延迟的 `DOMContentLoaded`**；
  - 修复 `domains.ts`：① 消除 `MAX_SCAN_LENGTH = 2 MB` 截断死角（按 SHA-256 缓存分块全量扫描，同时覆盖协议相对 `//host/...` URL）；② **`assertSandboxDomain` 硬拒回环/通配/内网主机**（`localhost`/`*.localhost`/`127.*`/`0.0.0.0`/`::1`/RFC1918），杜绝借外域白名单 SSRF 访问本机服务；③ 外部 CDN `script-src` 仅允许 `https://`，自定义 API 组支持可选 `:port`；沙箱内 `fetch`/`XHR`/`WebSocket` 拦截器只核对自定义 API（`connect-src`）组并妥善处理 `about:srcdoc` 相对路径；
  - 解耦 `MAX_FLOOR_BRIDGE_TEXT`（输入文本上限 16 KB）与结构化 JSON 桥载荷上限（单次 512 KB + 令牌桶限流）。
- **独立 `sandbox_storage` 表（含 M5 契约）+ 同步预水合 `Proxy` 与预置垫片**：
  - 新增专用表 `sandbox_storage`（与热键 `story_kv` 物理隔离），显式履行 M5 有状态扩展契约：**`story-level` 锚定、纳入轻备份与完整备份、停用卡片时 `retain` 保留 / 用户手动重置时 `purge` 清空**；
  - `StorySandboxHost` 引导阶段内存预水合完整快照（单故事配额 2 MB），`FloorSandbox` 不内联全量 2 MB（防 `N × 2 MB` 内存膨胀，仅按小阈值内联或走异步读）；以完整 **`Proxy` 覆写 `window.localStorage`/`sessionStorage`**（支持 `localStorage["k"] = v`、`Object.keys`、`'k' in`、`.length`），读 100% 同步，写按**键级增量（key-level delta）**落库并在 `pagehide`/切故事时强制同步刷盘且广播同故事沙箱；同时提供基本 `IDBObjectStore` KV 事件协议（`IDBOpenDBRequest`/`IDBTransaction`）的轻量 `indexedDB` 垫片（复杂游标/索引在检视器明示诊断）；
  - 按需从 `/sandbox-assets/<bootNonce>/vendor/` 加载本地 `$`（jQuery 兼容）、`_`（lodash 兼容）、`toastr`（映射宿主轻提示；新增 npm 运行时依赖须按 I3 登记 `DEPENDENCIES.md` 与 `DECISIONS.md`）、`window.Mvu`（严锁 `mvu.*` 经统一受守结算网关校验并服从祖先玩家锁）及安全只读 `SillyTavern.getContext()`。
- **接通 `st-helper-host` 后端能力并严守 I4/I11/I16/I18**：
  - `getChatMessages` / `getLastMessageId` / `getCurrentMessageId` 返回当前活动分支真实分页窗口；
  - `setChatMessages` / `mutateFloors` **严禁改写 `nodes.raw`**，且默认**仅允许对当前头楼层（head）**通过 `NodesPort` CAS 创建同楼兄弟节点并切头（满足 I4 并保留撤回/swipe 历史）；**对非头历史楼层严禁静默切头截断后续楼层**——纯显示/隐藏变更（`is_hidden` 等）改写派生 `PluginDisplayState` 不动时空树，正文改写默认拒绝（仅在调用方显式申请分叉且玩家于宿主界面确认后才允许分叉）；`createChatMessages` 同走 CAS；
  - `getLorebookEntries` / `setLorebookEntries` 严格限定故事级设定副本，写入必递增 `story_kv.lore_revision`（O(1) 缓存失效）并记审计 Trace；
  - `generate` / `generateRaw` 走高权限 `backgroundGenerate`，**强制路由后台渠道池、严禁阻塞主正文、切故事立即 Abort**；因宿主无法跨不透明源核验 iframe 内点击真伪，**所有由 iframe `postMessage` 发起的未确认调用一律计入 G8 `2N` 配额并设单楼默认上限 `1` 次与故事级熔断器**；**仅当玩家在宿主原生渲染的确认条或宿主浮层动作按钮上显式点击时**，才签发手动豁免令牌（同手动插图豁免口径）并全程写入 Trace 与成本明细。
- **三类分组外域审批与 `parent.document` 诚实边界**：导入时按「图床与静态媒体（仅 `img-src`/`media-src`/`font-src`）」「公开前端 CDN（仅 `https://` `script-src`/`style-src`/`font-src`，**不放 `connect-src`**）」「自定义 API（显式警示后放 `connect-src`，支持 `:port`）」三组勾选审批（修 `UI_UX_AUDIT` P1-9）；物理阻断 `parent.document`/`top.document` 写宿主 DOM，按脚本隔离捕获 `SecurityError` 并在检视器提示；对极少数深度魔改酒馆内部 `#chat` DOM 或依赖私有外服的卡片，诚实界定约 **85%–90%** 高保真兼容边界并在检视器透明标注受限项。

---

## 3. 可机器执行的架构门禁体系（G1–G10，零手工白名单、零文件绑定）

| 门禁 | 校验机制 | 硬规则（违反即 `pnpm check` 失败） |
|---|---|---|
| **G1（文件+子域双层无环自动棘轮）** | 确定性 AST 依赖扫描（含 `import type`、穿透 barrel `index.ts` re-export、覆盖全部 27 子域 + 根文件归属表） | ① 未登记归属的新子域直接失败；② 校验 L0→L3 与层内全序（`index.ts` 为 L3 之上 Facade 不计入 L0）；③ **废除人工白名单**：CI 自动断言 `currentCycles ⊆ mergeBaseCycles`；④ 同步禁新增**同子域内文件级环（`a.ts <-> b.ts`）**（执行纪律：禁止在未破环的 PR 里顺手重命名或移动带环文件，移动/拆分须与破环在同一 PR 内闭环） |
| **G2（Store 零反引）** | 同上静态扫描 | `store/` 对 L2/L3 依赖集合断言 `⊆ mergeBase` 直至清零并锁死 = ∅ |
| **G3（目录总量 + 文件复杂度 + 类型逃逸）** | 静态扫描 + `scripts/gate-baseline.json` 快照棘轮 | 新建非测试文件 >600 告警 / >800 失败；禁止无内聚命名（`*-part2.ts`/`*-misc.ts`）；**叠加目录级总行数与 `as any`/`as unknown` 快照棘轮**（新增代码优先进新目录或与同目录删减抵消；合法净增长须用 `--write-baseline` 重锁与增长同 commit 并写明理由） |
| **G4（`CompiledTurnIR` 冷前缀与唯一出口）** | 品牌冻结类型 + AST + 合成契约测试 | `CompiledTurnIR` 只读品牌冻结；AST 棘轮扫描组装器外构造 `LlmMessage`；任何原样布局变体强制标 `cache-degraded`；合成多轮测试冷前缀字节稳定 + `pack.ts` 改内容必失效 |
| **G5（写域、玩家锁、CAS 与 `UnitOfWork` ACID）** | 公共端口行为契约测试（重构存活） | ① `st-mvu` 只写 `mvu.*`；② 锁 `outfit` + 不锁 `injuries` + 规则/结算同楼改两者 → `outfit` 0 覆盖、Trace 记拒收；③ 过期 `expectedHeadId` 返 `409`；④ **`UnitOfWork` 跨域写入中途抛错整体回滚** |
| **G6（数据库级 I4 + I16/I17）** | SQLite Trigger + `sqlite_master` 存续断言 + 端口签名 + 契约测试 | 保留现有 `nodes_immutable`（`BEFORE UPDATE ON nodes`）并新增无条件 `nodes_no_delete`（`BEFORE DELETE ON nodes`）物理拦截，**全迁移链后从 `sqlite_master` 断言两道 Trigger 存续** + `NodesPort` 无更新 `raw` 签名 + SQL 归一化扫描 `INSERT OR REPLACE`；插件热路径超时跳过写 Trace；`[P1-b 扩展]` 沙箱 `mutateFloors`/`setChatMessages` 默认仅限头节点建兄弟节点（非头不截断后代）且全仓沙箱禁止 `allow-same-origin` |
| **G7（闭环 E2E、UI 洁净与旧库迁移）** | Playwright E2E + 静态扫描 + 迁移测试 | E2E 验证 swipe 切候选、`dropped` 渲染、后台失败重放；一级界面英文内部 schema 键 = 0；WCAG AA 测试；历史合成旧库前向迁移测试通过（含 `sqlite_master` Trigger 校验） |
| **G8（I11 硬预算 + I6 手动切换）** | 假时钟调度契约测试 + E2E | 合成 N 楼假时钟跑后台队列（含时钟触发离场推演与自动重试——**自动重试计入 `2N` 配额且单楼上限 1 次**），断言后台 LLM 调用 ≤ `2N`（显式豁免一次性导入、手动插图与**用户主动触发的 `Replay from Node`**）；程序任意非用户操作路径写 `turnMode` = 0；`[P1-b 扩展]` 全部未由宿主原生 UI 确认的 iframe `backgroundGenerate` 计入 `2N` 且单楼上限 1 次 |
| **G9（`protocol` 唯一跨端契约）** | 静态 DTO 扫描棘轮 | 新增 `server` 响应与 `web/src/api` DTO 必须源自 `packages/protocol` |
| **G10（封堵总线、动态导入与沙箱权限逃逸）** | AST + 运行时校验 + CSP 契约测试 | `emit`/`service` 必须使用 L0 声明注册的强类型命名空间（拒任意字符串）；`core` 内禁非字面量 `import()` / `createRequire`；Worker 边界运行时校验权限（I18）；`[P1-b 扩展]` 沙箱高权限默认关且运行时校验、分组 CSP 断言图床域不可进 `script-src`/`connect-src`、`/sandbox-assets/` 不可进 `connect-src` 且 `assertSandboxDomain` 拒回环/内网地址 |

---

## 4. 零返工分阶段实施路线（P0-a → P3）

| 阶段 | 核心交付 | 硬验收门槛 |
|---|---|---|
| **P0-a1：先立规矩 + 底盘止血 + 主干缓存** | ① **Ticket #1 已完成（`ed728c8c`）**：G1/G2/G3/G10 自动棘轮脚手架上线并锁死基线；② **底盘止血**：外科前置 L0 `domain/` 最小契约 + 3 张核心表（`nodes`/`state_diffs`/`player_edits`）`store` 反转 + 同步防 `async` 的 `UnitOfWork` 壳 + 守死 `nodes_immutable` 与无条件 `nodes_no_delete` 双 Trigger（含 `sqlite_master` 校验）+ `nodes` CAS + `reasoning_signature` 独立元数据持久化透传 + `settle.ts`/`scene-log.ts`/`PendingLedgerView`/`routes-sandbox.ts` 全通道收口唯一受守网关（玩家锁 + 通用前缀作用域 `mvu.*` + 停伪造 `source: "player"`）+ `ledger/schema.ts` 扩展与后台字段全量覆写 + G5/G6/G8 公共端口契约测试；③ **缓存主干**：落地支持有序多角色 `hotSuffix` 与 `assistantPrefill` 的 `CompiledTurnIR`、按思考档位自适应默认 `maxTokens`、拆分 `lore_constant`/`lore_dynamic`、拆除 `turn.ts:643-751` 旁路、废除 `request.rewrite`、节点 prompt 视图缓存（含 `customStripTags`）、`pack.ts` O(1) `lore_revision`/`writing_revision` 版本校验与 G4 门禁。 | `pnpm check` & `pnpm e2e` 全绿；从 Ticket #2 起全程在 G1/G2/G3/G10 棘轮保护下推进；G4/G5/G6/G8 全绿；SQLite 引擎级拒绝修改/删除 `nodes`。 |
| **P0-a2：双水位块状滚动预热 + 多级断点** | ① 在 P0-a1 缓存主干稳定后，落地 70%–75% 预热 `pending_chapter_archive`（绑定 `ancestor_path_hash`）→ 85%–90% 原子切换 → 95% 硬顶兜底；② 落地 Anthropic/Gemini 三级缓存断点与双口径缓存统计（前缀字节稳定率 vs 实测 `cached_tokens` 命中率）。 | 前缀字节稳定率 ≥ 95%；预热期间编辑/切分支触发哈希失配 100% 拒绝脏转正。 |
| **P0-b：纯真接线闭环 + 数据安全网 + P0 UI** | ① Web 接通 `swipeNode` 同楼候选切换（冷候选按需懒加载，适配 20+ swipe）与分支树导航（含中途恢复）；② 接通 `/trace` + `dropped` 成单一「本轮上下文全文」视图（支持一键再注入）；③ Web 接通已有 `chat-import.ts`/`chat-export.ts`（无损保留 `note_prompt` 作者注释与 `variables` → `mvu.*`）与书架软归档恢复；④ 补齐跨版本首次启动自动 `.sqlite.bak` 备份与旧库前向迁移测试；⑤ 修 `UI_UX_AUDIT` P0-1（实验写法可达+作用域明示）、P0-2（走向删除确认/撤销）。 | G7 E2E 全绿：零 CLI 完成“ST 卡+聊天导入 → 重 roll 并 swipe 对比 → 查完整请求体与 `dropped` → 归档恢复”；P0 UI 清零。 |
| **P1-a：纯结构降熵 + 5 点精简总线 + 后台韧性 + 尽早跑基线** | ① 完成全量 L0 下沉、`UnitOfWork` 单事务端口与窄仓储，清零 `store` 16 个反引子域与 `core` 全部 173 条子域环边 / 291 条文件环边（G1 = 0，文件+子域双层无环）；② 拆解 `providers.ts`/`Play.tsx`/`Memory.tsx`/`migrations.ts`（`repos/canon.ts` 豁免拆分）；先将 `web/src/chat/` 内活模块迁入 `web/src/sandbox/`（`floor-sandbox.ts`/`sandbox.ts`）与 `web/src/v4/`（表单与共享视图辅助），清退平行 `helper-sandbox.ts` 与旧页后移除空目录，并删除废弃表死读写；③ 收敛为 **5 点核心扩展总线 + 三档安全模型**，解耦 `server` 6 处直引 `st-compat`；④ 补齐 Dock 后台健康状态灯 + **Replay from Node 重放队列（范围提交 + 共享祖先保护）** + 连续失败降级横幅；⑤ 尽早跑出首个**真实百楼试玩基线**（实测重写率 + 人类真实 TTL 下的 `cached_tokens` 命中率）。 | G1 环 = 0、G2 反引 = 0；G5 `UnitOfWork` 回滚通过；后台失败重放 E2E 通过；产出真实基线数据。 |
| **P1-b：语义收敛 + 新建资产安全网 + 认知/活世界/ST 原样 + Card-UI v2** | ① 合并 `director`/`blueprint`/`opening`→`direction`、合并结算路径（迁移 `gapPassEnabled` 活设置）、删除 12 槽裸编辑器/空壳模型页/走向约束 placebo；生图五大块清出设定主页收为默认关闭包；收敛六文风/四指令/6 入口、拆清真撤回与静音，写作拨盘补齐双人称独立配置、输入处理三档（防抢话/扩写/推进）与防媚/去油腻开关；② **在新 Schema 上新建**：全保真预设模块包导入（支持 `prompt_order` 宏求值 `setvar/getvar`、折叠分组开关、兼容 `SPreset` 的 `ChatSquash`/`MacroNest`/`RegexBinding`/`OutputPreprocessing`、冲突 CoT/记账/深度正则一键托管给原生双轨，以及 `xiaobaix-tasks` 导入显式提示）、Persona 人设库（三开局统一）、SQLite 在线轻备份与完整媒体归档恢复（WAL 静默+停后台+递增 revision+清缓存，媒体内容寻址外置）、原生无损可回导故事包（契约入 `protocol` 过 G9）；③ 落地 `embedding_model_id` 防漂移 + **中文 FTS5 二字词检索修复**统一升级索引、记事页「底色直读 + 派生演化」双层投影（含动态主角画像/相对时间消歧/生活细节与 NPC 关系网）、正向认知 + 0-LLM 禁用词/高熵泄露与 `scene_log` 零增量 `suspectedInfoLeak`/`suspectedOoc` 轻提示、500/1000 楼实体合并派生缓存、三层活世界（含可选 `<background>` 幕间卡片）、双轴好感与中文台账、假按钮「重新整理」接真重算；④ 接通 `ext-st-compat` 原样模式（`Transport Rewriter` 精确击穿报告 + 祖先路径时钟源 + 4 级硬降级）；⑤ **落地 Card-UI v2 卡片前端宿主升级**（顶层稳定 Portal 挂载的 `StorySandboxHost` + CSS 抽屉/浮层与原生启动钮、`/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)` 外置端点与 `async=false`/`crossorigin` 确定性加载序、分块全量扫描与回环/内网域硬拒、结构化桥 512 KB 限额、独立 `sandbox_storage` 表与零 `allow-same-origin` 同步预水合 `Proxy` `localStorage`/`indexedDB` 垫片、本地 `$`/`_`/`toastr`/`window.Mvu`/只读 `SillyTavern.getContext()`、高权限默认关闭、接通多楼读写 CAS 与非头保护/故事世界书/受 G8 管控的后台 `generate`，以及按图床/CDN/API 三分组分指令 CSP 审批）；⑥ 修完 `UI_UX_AUDIT` P1-1…P1-10；跑 500/1000 楼合成长程召回与正向知情 A/B 验证。 | 一级界面英文 schema 键 = 0；全新建项过 G9；中文二字词 BM25 召回回归全绿；换同维 embedding 触发告警重建；500/1000 楼长程召回与活世界 G8 预算验收通过；Card-UI v2 E2E 全绿（数 MB 脚本经 `/sandbox-assets/` 单次加载且 `DOMContentLoaded` 序正确、跨楼事件互通、零 `allow-same-origin` 下 `Proxy` `localStorage` 刷新持久、头楼 `setChatMessages` 建兄弟节点过 I4 Trigger 且非头不截断后代、`Mvu` 写入严锁 `mvu.*` 且服从玩家锁、未确认卡片 `generate` 受 G8 `2N` 约束、三分组 CSP 阻断图床执行脚本且拒回环域 SSRF）。 |
| **P2：原生降维体验全面释放 + 打包 Spike** | ① 解冻并独立 `packages/visual-stage`：角色视觉 DNA（`lockedFields`）确定性直读 `world` 状态机衣着/战损/天气 + NovelAI（含参考图组/Vibe 组）与 ComfyUI 实测 + 零主模型成本可选「舞台模式」（立绘差分/背景/BGM）与可选按段点击式分角色 TTS 朗读（本地缓存）；② 将 `canon` 整体移出 `core` 为独立可选包 `packages/canon`（直接依赖 L0/L2 稳定端口，不硬塞总线）；③ 上线应用层对话式创世 & Diff 写卡工作室（`worldsmith`）与支持 **`audience: writer \| auditor \| both` 受众隔离**的声明式 `SKILL.md` 按需加载；④ 合入 `UI_UX_AUDIT` P2 视觉打磨；⑤ **执行 2–3 天跨端打包 Spike**：实测对比「内置 Node 22(`node:sqlite`) + 系统托盘启动器 + 默认浏览器/PWA（最低熵候选）」「Electron（成熟原生签名防僵尸）」「Tauri v2 + Sidecar(`node:sqlite` + Windows Job Object)」「Node SEA 便携包」的 Defender 误报、体积与启停稳定性。 | 换装/战损生图自动匹配且锁字段 0 漂移；舞台/朗读模式主模型 Token 增量 = 0；`packages/canon` 独立包通过门禁；`auditor` 技能 0 泄露进主写手提示词；产出打包 Spike 实测拍板结论。 |
| **P3：按 Spike 证据跨端分发与生态开放** | ① 按 P2 Spike 胜出方案发布一键零命令行桌面包 + 默认关闭且带 Token 配对的局域网手机访问 + Docker 自托管镜像；② 发布 5 点核心扩展开发文档与社区声明式包分发规范；按需评估外部 MCP Bridge 工具扩展。 | 裸机双击 1 分钟零命令行开玩；局域网 Token 配对安全验收通过。 |
