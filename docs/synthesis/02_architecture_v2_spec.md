# Dramaticer 新一代活体叙事操作系统架构与系统降熵总案（终版冻结 v3.4）

> **日期**：2026-12-03（v3.4：合入拆票前最终 6 项深度边界补丁——`Replay` 范围提交与共享祖先保护、`P0-a1/a2` 双波次切分、`UnitOfWork` 同步防 `async` 护栏与 Trigger 存续断言、预热 `ancestor_path_hash` 校验与双缓存口径、`scene_log` 零增量语义穿帮检测、G8 重试/豁免口径与 L2 偏序 DAG 校准）  
> **状态**：**终版冻结（Final Frozen — Ready for P0-a1 Ticket #1）**  
> **核心定位**：不甘于“修补旧版酒馆”，以「第一天理想态」构建**下一代开源活体叙事操作系统（Living Narrative OS）**——**极简深邃的 Narrative Kernel + 5 点精简核心扩展总线 + 独立可选垂类包（ST 全生态兼容 / 视觉 DNA 舞台 / 原著同人 / 对话式创世）**，同时死守 95%+ KV Cache、单事务 ACID、玩家主权与机器可执行的架构红线。

---

## 0. 北极星愿景、实盘真相与红队收敛结论

### 0.1 解除旧范式掣肘：新一代 AIRP 的五大代际跃迁
1. **活体世界，而非静止聊天框**：每楼 0-LLM 确定性时钟推进离场 NPC 议程与暗线条件，条件命中即按需单点推演并自然浮现（“推门而入”），章末批量推演兜底——在 ≤ 2 次/楼预算内让世界真正持续运转。
2. **认知级记忆，而非盲目 RAG**：严格 ADD-only 情景底座 + 三速分层 + 实体合并派生缓存（防千楼噪声）+ 双轴情感弧光（内心 vs 外在）+ 正向认知建模防粉红大象 + 离场硬视角掩码。
3. **双轨纯文学演出 + `CompiledTurnIR` 缓存锁死**：前台绝对纯正文，结构化中间态 `CompiledTurnIR` 物理锁死冷前缀与多级缓存断点，后台异步演算并配**失败状态灯 + 按楼层重放（Replay from Node）**补偿闭环。
4. **状态驱动的多模态舞台**：永久外貌字段锁（`lockedFields`）的角色视觉 DNA 直读世界状态机的衣着/战损/天气，异步出图 + 零主模型成本的可选视觉小说舞台（立绘差分/背景/BGM）。
5. **零包袱内核 + 克制而强大的扩展生态**：**拒绝“14 点大而全 OS 总线”的第二系统效应**——内核只保留 **5 个通过 Deletion Test 的核心扩展点**，大型垂类功能（`st-compat`、`canon`、`visual-stage`）作为独立可选工作区包挂在清晰端口上，做到“内核零 ST、默认极简克制、装上即无限拓展”。

### 0.2 经多方独立复核的实盘现状（2026-12-03）
Dramaticer 现有 574 个非测试源文件、2,582 个单元测试与全绿 E2E，但存在以下已源码确认的硬伤：

| 类别 | 源码核实事实 | 处置策略 |
|---|---|---|
| **子域循环依赖** | `core/src/` 共 **27 子目录 + 10 根文件**；实测 **38 组双向环**，其中 `store` 反引 **20 个子域**（含 `llm`/`retrieval`）；`server` 6 个路由文件直接 import `@dramaticer/st-compat` | 四层全序 DAG + L0 下沉 + `UnitOfWork` 窄端口 + server 路由解耦 |
| **巨型上帝文件** | 10 文件超 1,200 行：`migrations.ts`(2557)、`repos/canon.ts`(2487)、`Play.tsx`(2162)、`providers.ts`(1919)、`Memory.tsx`(1747)、`code-plugin-worker.ts`(1594)、`AssistantDrawer.tsx`(1485)、`client.ts`(1453)、`turn.ts`(1328)、`AdvancedSettings.tsx`(1259) | 按内聚拆解（`repos/canon.ts` 豁免 P1 拆分，待 P2 整体迁出 `packages/canon`） |
| **平行体系与废弃表** | `web/src/chat/`(15) vs `web/src/v4/`(35)；`core/director/`(21) vs `core/direction/`(3)；`settle.ts`/`scene-log.ts`/`gap-pass.ts`（`gapPassEnabled` 为活设置需平滑迁移）；`migrations.ts` ~20 张废弃表；六文风、四指令、三上下文控制并存 | 迁移调用方后彻底删除旧体系；首启自动 `.sqlite.bak` + 旧库前向迁移门禁 |
| **缓存与状态 5 颗暗雷** | ① `template.ts:164` 动态 `lore` 在 `history` 前；② `turn.ts:643-751` 旁路插条目/拨盘/手记绕预算破恒尾；③ **`kernel-surface.ts:68-89` 现存 `request.rewrite` 钩子可直接改写整段消息数组破坏冷前缀**，且 `on/emit` + `service<T>` 允许任意字符串逃逸；④ `pack-format.ts:82-98` 不含 lore 内容哈希；⑤ `settle.ts` 全文件 **0 处查 `player_edits`**、全仓 0 处 `expectedHead` CAS、`chunk_vectors` 缺 `embedding_model_id` | P0-a 全部止血：废除 `request.rewrite` 改 `CompiledTurnIR`、补 SQLite `BEFORE UPDATE` Trigger 锁死 I4、修玩家锁与 CAS、加 `embedding_model_id` |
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
| **L1 基础设施与事务层** | `env / run-log → llm → store(含 UnitOfWork) → settings / sandbox → retrieval` | `env.ts`、`run-log.ts`（含 `process.env`/文件 I/O 副作用）、`llm`、`store`（提供 `UnitOfWork` + 窄仓储端口）、`settings`、`sandbox`、`retrieval`（合法依赖 `L0 + llm + store`，对 `memory` 类型下沉 `L0`） | `store` 清零对 20 子域的反引；`StoryStore` 退为组合根 |
| **L2 领域深模块层** | 允许依赖 `L0 + L1`；采用**分组偏序 DAG**（破 38 环前以 G1 AST 最小割集校准）：核心主链 `blocks → structured → edits → ledger → memory → canon(暂留) → direction → context`；独立无边同级子域 `preferences`、`explain`、`serial`、`images(暂留)` 不硬排伪先后，严禁任何环 | `blocks`、`structured`、`edits`（玩家锁唯一权威）、`preferences`、`ledger`、`memory`、`direction`、`context`、`explain`、`serial`；**过渡合并/迁出**：`director`/`blueprint`/`opening` → 合并进 `direction`；`world-model` → 并入 `memory` 删除；`canon` → P2 整包迁出为 `packages/canon`（P1 豁免拆 `repos/canon.ts`）；`images` → P1 清出主页冻结，P2 迁出为 `packages/visual-stage` | `blocks`/`context` 消费 L0 契约由 L3 注入（破 `plugins/chat/tools` 环）；`ledger`/`memory` 由 L3 注册后台任务（破 `background` 环） |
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
| 5 | `view.stageAndBlock` | 楼层渲染器、块视图、段落插图与可选舞台视图，只派生不改原文（I8） |

- **三档安全模型（修复 M1 分类错误）**：
  1. **纯数据声明式包**（零代码执行：JSON Schema、规则表、`SKILL.md` 纯文本知识、视觉 DNA）——可直接随卡打包；
  2. **沙箱前端代码**（HTML+JS iframe，如 `st-helper-host` 状态栏/美化脚本）——**按代码执行监管**，走 I18 权限声明、白名单交互桥与域名清单勾选确认（P1-9）；
  3. **Worker 隔离代码**（任意 JS 扩展）——安装时强制展示完整权限清单，Worker 消息边界执行运行时能力与命名空间校验（I18），随卡首次挂载的扩展/工具必须显式确认。
- **有状态扩展存储契约（修复 M5）**：独立扩展/工作区包自有表须显式声明**分支锚定语义**（`story-level` 或 `node/path-anchored` 如 `canon_cursors`）、纳入整库备份与恢复清单、并声明卸载数据策略（`retain` 保留供重装恢复，或 `purge` 用户确认清空）。
- **`server` 路由解耦**：收敛 `packages/server` 中 6 个直接 import `@dramaticer/st-compat` 的路由文件，改为从宿主启动时注册的 `content.codec` / 渲染器 / 沙箱服务集合消费能力。
- **独立工作区包分工**：`packages/st-compat`（ST 全生态兼容）、`packages/visual-stage`（P1 从设定主页清场冻结，P2 解冻抽离，自有 NovelAI/ComfyUI 队列仅复用 L1 通用限速工具）、`packages/canon`（P2 整体迁出为独立可选包，不硬塞总线）；对话式创世（`worldsmith`）归应用层助手技能，不占内核总线；MCP Bridge 延后至 P3+ 按需作为工具适配评估。

---

## 2. 六大正交核心能力契约（红队硬化终版）

### 2.1 `timeline`（时空树 + CAS + 引擎级 I4 锁死）
- **引擎级不可变（I4）**：在 SQLite 建表迁移直接加两道 Trigger——① `BEFORE UPDATE OF raw ON nodes`（直接 `RAISE(ABORT, 'I4 violation')`）；② `BEFORE DELETE ON nodes`（仅当所属 `stories` 行正在被整故事删除时放行级联删除，拦截一切单节点 `DELETE + INSERT` 绕过）；同时在 G6 与 G7 历史库前向迁移测试中从 `sqlite_master` 断言全迁移链跑完后 Trigger 依然存在（防 12 步表重建静默丢 Trigger），辅以 `NodesPort` 无写 `raw` 方法签名检查。
- **CAS 乐观锁**：`stories.head_revision` 单调递增；写楼/swipe/切分支/编辑必带 `expectedHeadId`/`expectedRevision`（冲突返 `409`）；过期后台任务标 `stale` 丢弃。
- **前端完整闭环**：接通 `swipeNode` 同楼多候选切换与分支树导航（含中途位置恢复）；拆清「真撤回（head 回退 + 可 redo）」与「静音导演线（可解除）」。

### 2.2 `world`（写域硬隔离 × 后台字段覆写 × 四级优先级仲裁）
- **写域硬隔离**：`st-mvu` **严禁写入原生 `character.*` / `scene.*`，只能写 `mvu.*`**；原生界面或视觉扩展读取 MVU 变量只走单向只读映射，从根源消除 80% 三方冲突。
- **四级静态优先级 + 叶字段前缀锁**：`1. 祖先路径玩家锁 > 2. 本轮玩家手动编辑 > 3. 确定性规则扩展（MVU/TRPG） > 4. 后台 LLM 结算器`。锁按路径前缀（含子树）在结算器绝对否决；叶字段逐一比对（锁 `character.林雪.outfit` 不挡 `injuries` 更新）；数组字段（如 `injuries`）锁粒度定为整字段（若需单条伤势独立锁则改用稳定 key 字典 `injuries.<slug>`）。
- **后台结算模型契约（明确仅约束后台结算模型，严守 I13 不约束前台主模型）**：对易变状态字段输出单字段完整新值，确定性结算器比对新旧快照落 `state_diffs`；`st-mvu` 在沙箱求值出绝对值后经 `settler` 通道提案。

### 2.3 `compiler`（`CompiledTurnIR` 唯一出口 + 废除 `request.rewrite` + 多级缓存断点）
- **废除 `request.rewrite` 旁路（修复 B3）**：删除 `kernel-surface.ts:68-89` 任意改写消息数组钩子，并拆除 `turn.ts:643-751` 旁路追加与 12 槽裸编辑器。
- **双层编译结构 `CompiledTurnIR`**：
  - `compiler` 唯一产出结构化只读对象：`{ coldPrefix, chapterArchives, historyBlocks[], hotSuffix, contract }`，品牌标记冻结，杜绝外部篡改。
  - **冷前缀防双重失效（含带路径哈希校验的双水位预热）**：`historyBlocks` 按节点缓存派生 prompt 视图（`key = parserVersion + regexFingerprint`）防 I8 解析器漂移；历史软上限 `H_max`（如 24k–32k tokens）实行**双水位预热切换**：
    - **预热水位（70%–75% `H_max`）**：后台提前生成最旧 **30%–40%**（约 15–25 楼）的章摘要并暂存为 `pending_chapter_archive`，**强制绑定 `(start_node_id, end_node_id, ancestor_path_hash)`**（暂不注入 `CompiledTurnIR`）；
    - **滚动水位（85%–90% `H_max`）**：前台先做 O(1) `ancestor_path_hash` 校验——匹配则同步原子切换（弃旧块 + 转正 `pending`），保证真正只触发 **1 次**前缀重建；若期间发生编辑/swipe/切分支导致哈希失配，直接丢弃废摘要并重算或走 95% 硬顶截断，严禁脏转正；
    - **硬顶兜底（95% `H_max`）**：若极端情况下 `pending` 仍未就绪，只截断旧块不插摘要，待下个滚动周期合并，绝不在窗口中途插队二次破缓存；重算档案以新版本追加不改旧节。
  - **多级缓存断点与双口径指标拆分**：在支持显式断点的渠道（Anthropic/Gemini）设三级断点（BP1：`character+persona+lore_constant` 末；BP2：`chapter_archives` 末；BP3：`history` 末）；P1 基线将缓存指标拆分为两项独立口径——**前缀字节稳定率 ≥ 95%**（框架可控硬指标）与**实测 `cached_tokens` 命中率**（反映人类 3–8 分钟阅读间隔下的渠道 TTL 衰减，用于校准长 TTL 开关与断点策略）。
  - **ST 原样模式隔离（修复 Q2 & M7）**：默认「ST 缓存友好模式」将 `depth: 0..4` 重映射到 `hotSuffix` 尾部保 95% 缓存；用户显式开启「ST 原样模式」时，走 `ext-st-compat` 提供的故事级**终态序列化器（`Transport Rewriter`: `CompiledTurnIR → PromptMessage[]`）**执行中插，强制标记 `cache-degraded`、在 Trace 与检视器精确报告击穿楼层（如“已插入至倒数第 4 楼，缓存仅命中至第 38 楼”）；计时器（`sticky/cooldown/delay`）以**当前分支祖先路径位置**为时钟源，切分支/swipe 重建；EJS/递归受指令数 + wall-clock 双限燃料保护，单条目超限跳过写 Trace，整钩子超时（I17）该轮整体回落优化模式 + 显式横幅。
  - **`pack.ts` 内容哈希**：复用包指纹覆盖引用设定、记事、拨盘内容哈希。

### 2.4 `memory`（ADD-only + 双层直读投影 + 正向防粉红大象 + 防向量漂移）
- **设定副本与记事页双层投影（修复 Q8）**：`lore_entries` 与 `notebook_versions` 物理隔离；记事页「底色」段改为对 `lore_entries / entities.description` 的**实时直读投影**（挂 `source_content_hash` 缓存，改设定零延迟同步）；「现在/经历」段归 `notebook_versions`；底色大幅变更时标 `base_profile_dirty` 触发未锁动态段自检、与锁句冲突仅出 Diff 建议；升级卡走三方合并并重烘焙 `characterPrompt`。
- **千楼长程去噪与向量防漂移（修复 M3/M4）**：`chunks`/`chunk_vectors` 落库 `embedding_model_id`，启动/换渠道不匹配即标 `stale` + 后台重建 + 检视器告警；新增可重建的**「按实体事件合并派生缓存」**抑制 500–1000+ 楼重复事件噪声；P1 基线必含 500/1000 楼合成长程召回抽检。
- **正向认知建模防粉红大象（修复 Q6）**：彻底废除否定式“B 绝不知道 X，严禁提及”；改为**正向陈述角色当前局部/错误认知**（如“林雪当前以为密室只有旧账本”）+ 秘密本体独立置于「私密事实（仅限知情者：A）」块且**严禁在该块出现不知情者 B 姓名**；穿帮检测采用双层配合——① **0-LLM 兜底扫描**收缩为「高熵专有名词（人名/地名/唯一物证）且全场在场者均不知情」时触发，避免通用词误报；② **零增量语义穿帮检测**：在每楼必跑的 `scene_log` 后台输出里顺路增加可选字段 `suspectedInfoLeak: { leaked, actor?, reason? }`（0 额外 LLM 调用，能识别同场知情者 A + 不知情者 B 混编时的语义说漏嘴）；命中后在对应楼层角落亮**非阻塞轻提示（「疑似信息差穿帮 → 一键按此原因重 roll」）**。
- **双轴情感、元话语禁令与中文台账**：`situation` 与记事页固定渲染 `affectionInner/affectionOuter/inertia/turningPoint`；硬禁旁白元话语；百科锁定句恒胜；「重新整理」接真重算；台账全量中文化映射。

### 2.5 `director`（三层活世界引擎：0-LLM 时钟触发 + 按需单点推演 + 章末兜底）
彻底消除“章间冻结 40 楼”的体感落差，同时严格不破 ≤ 2 次/楼预算（当前 `scene_log` 1.0 + `archive` ~0.15 + 章末 ~0.1 ≈ 1.25，余 ~0.75 headroom）：
1. **每楼 0-LLM 确定性 World Tick**：纯代码推进离场 NPC 议程计时器（`dueAtStoryTime`）、位置移动、截止日期与关系惯性衰减；
2. **命中触发按需单点 `offscreen_tick`**：每楼 `scene_log` 更新时间/地点/事件后，纯代码扫描离场议程触发条件（`dueAtStoryTime` / `triggerLocation` / `triggerEventTag`）；仅命中时（约每 5–10 楼 1 次）异步派发 1 次带 `viewpoint` 硬掩码的单点推演，产出待浮现事件进 `director` 队列，下一楼自然“推门而入”；
3. **章末宏观批量推演兜底**：处理无具体触发器的长线宏观势力演化。
- 三写法（快速/规划/深度）纯手动切换（I6/I7），修复默认 `fast` 切不到实验写法（P0-1）并明示故事级作用域；删除未生效的走向约束「松/中/强」。

### 2.6 双轨后台韧性与存量数据无损升级（补齐两大隐性盲区）
1. **异步后台「静默失败与状态漂移」补偿闭环**：
   - Dock 顶栏常驻**后台健康状态灯**（绿/黄/红，点击直达失败楼层与原因）；
   - 新增 **Replay from Node（从指定楼层重放结算队列）**，明确区分两类操作、防半成品混读与跨分支污染：
     - **确定性重算（0 LLM）**：改了历史锁或快照损坏时，纯代码重放当前有效 `state_diffs` 重建快照缓存；
     - **重跑后台 LLM 结算（N 次 LLM）**：某楼 `scene_log` 失败或幻觉后重跑 `N..head`；为 `memory_events` 与 `state_diffs` 引入带范围提交语义的 `replay_runs(id, status: 'staging' | 'committed' | 'failed', branch_path_hash, start_node_id, end_node_id)` 与 `replay_generation`——重放全段期间只写 `staging`，**整段成功才原子切换为 `committed` 有效代次**，严守 ADD-only（不改不删旧行）；中途失败或被新回合 CAS 打断时，绝不静默混读 `gen=2` 前段与 `gen=1` 后段，而是在健康灯里将未完成段显式标红为 `needs_replay`；若起点 `N` 是多分支共享祖先，重放默认仅作用于当前分支路径，并将受影响的兄弟分支下游显式标记为 `stale`；自动尊重所有玩家锁；
   - 连续失败 N 次时前台亮非阻塞降级横幅（提示检查后台渠道/保底状态）。
2. **存量 SQLite 无损升级安全网**：
   - 跨主版本首次启动前自动创建 `.sqlite.bak` 备份；所有迁移幂等单向、失败一键回滚；
   - CI 新增「历史旧版本合成库一路前向迁移至最新版」自动化测试（防止清理 ~20 张旧表时破坏老用户数百楼长线存档）。

---

## 3. 可机器执行的架构门禁体系（G1–G10，零手工白名单、零文件绑定）

| 门禁 | 校验机制 | 硬规则（违反即 `pnpm check` 失败） |
|---|---|---|
| **G1（文件+子域双层无环自动棘轮）** | 确定性 AST 依赖扫描（含 `import type`、穿透 barrel `index.ts` re-export、覆盖全部 27 子域 + 根文件归属表） | ① 未登记归属的新子域直接失败；② 校验 L0→L3 与层内全序（`index.ts` 为 L3 之上 Facade 不计入 L0）；③ **废除人工白名单**：CI 自动断言 `currentCycles ⊆ mergeBaseCycles`；④ 同步禁新增**同子域内文件级环（`a.ts <-> b.ts`）**（执行纪律：禁止在未破环的 PR 里顺手重命名或移动带环文件，移动/拆分须与破环在同一 PR 内闭环） |
| **G2（Store 零反引）** | 同上静态扫描 | `store/` 对 L2/L3 依赖集合断言 `⊆ mergeBase` 直至清零并锁死 = ∅ |
| **G3（目录总量 + 文件复杂度 + 类型逃逸）** | 静态扫描 + PR 指标 | 新建非测试文件 >600 告警 / >800 失败；禁止无内聚命名（`*-part2.ts`/`*-misc.ts`）；**叠加目录级总行数棘轮 + `as any`/`as unknown` 计数只减不增** |
| **G4（`CompiledTurnIR` 冷前缀与唯一出口）** | 品牌冻结类型 + AST + 合成契约测试 | `CompiledTurnIR` 只读品牌冻结；AST 棘轮扫描组装器外构造 `LlmMessage`；任何原样布局变体强制标 `cache-degraded`；合成多轮测试冷前缀字节稳定 + `pack.ts` 改内容必失效 |
| **G5（写域、玩家锁、CAS 与 `UnitOfWork` ACID）** | 公共端口行为契约测试（重构存活） | ① `st-mvu` 只写 `mvu.*`；② 锁 `outfit` + 不锁 `injuries` + 规则/结算同楼改两者 → `outfit` 0 覆盖、Trace 记拒收；③ 过期 `expectedHeadId` 返 `409`；④ **`UnitOfWork` 跨域写入中途抛错整体回滚** |
| **G6（数据库级 I4 + I16/I17）** | SQLite Trigger + `sqlite_master` 存续断言 + 端口签名 + 契约测试 | SQLite `BEFORE UPDATE OF raw` + `BEFORE DELETE`（仅放行整故事级联删除）Trigger 物理拦截，**全迁移链后从 `sqlite_master` 断言 Trigger 存续** + `NodesPort` 无更新 `raw` 签名 + SQL 归一化扫描 `INSERT OR REPLACE`；插件热路径超时跳过写 Trace |
| **G7（闭环 E2E、UI 洁净与旧库迁移）** | Playwright E2E + 静态扫描 + 迁移测试 | E2E 验证 swipe 切候选、`dropped` 渲染、后台失败重放；一级界面英文内部 schema 键 = 0；WCAG AA 测试；历史合成旧库前向迁移测试通过（含 `sqlite_master` Trigger 校验） |
| **G8（I11 硬预算 + I6 手动切换）** | 假时钟调度契约测试 + E2E | 合成 N 楼假时钟跑后台队列（含时钟触发离场推演与自动重试——**自动重试计入 `2N` 配额且单楼上限 1 次**），断言后台 LLM 调用 ≤ `2N`（显式豁免一次性导入、手动插图与**用户主动触发的 `Replay from Node`**）；程序任意非用户操作路径写 `turnMode` = 0 |
| **G9（`protocol` 唯一跨端契约）** | 静态 DTO 扫描棘轮 | 新增 `server` 响应与 `web/src/api` DTO 必须源自 `packages/protocol` |
| **G10（封堵总线与动态导入逃逸）** | AST + 运行时校验 | `emit`/`service` 必须使用 L0 声明注册的强类型命名空间（拒任意字符串）；`core` 内禁非字面量 `import()` / `createRequire`；Worker 边界运行时校验权限（I18） |

---

## 4. 零返工分阶段实施路线（P0-a → P3）

| 阶段 | 核心交付 | 硬验收门槛 |
|---|---|---|
| **P0-a1：先立规矩 + 底盘止血 + 主干缓存** | ① **Ticket #1 先立规矩**：上线 G1/G2/G3/G10 的 `mergeBase` 自动棘轮脚手架，先跑通 `pnpm check` 锁定现状零新增；② **底盘止血**：外科前置 L0 `domain/` 最小契约 + 3 张核心表（`nodes`/`state_diffs`/`player_edits`）`store` 反转 + 同步防 `async` 的 `UnitOfWork` 壳 + SQLite I4 双 Trigger（含 `sqlite_master` 校验）+ `nodes` CAS + `settle.ts` 玩家锁与 `mvu.*` 写域隔离 + 后台字段全量覆写 + G5/G6/G8 公共端口契约测试；③ **缓存主干**：落地 `CompiledTurnIR`、拆分 `lore_constant`/`lore_dynamic`、拆除 `turn.ts:643-751` 旁路、废除 `request.rewrite`、节点 prompt 视图缓存、`pack.ts` 内容哈希与 G4 门禁。 | `pnpm check` & `pnpm e2e` 全绿；从 Ticket #2 起全程在 G1/G2/G3/G10 棘轮保护下推进；G4/G5/G6/G8 全绿；SQLite 引擎级拒绝修改/单删 `nodes.raw`。 |
| **P0-a2：双水位块状滚动预热 + 多级断点** | ① 在 P0-a1 缓存主干稳定后，落地 70%–75% 预热 `pending_chapter_archive`（绑定 `ancestor_path_hash`）→ 85%–90% 原子切换 → 95% 硬顶兜底；② 落地 Anthropic/Gemini 三级缓存断点与双口径缓存统计（前缀字节稳定率 vs 实测 `cached_tokens` 命中率）。 | 前缀字节稳定率 ≥ 95%；预热期间编辑/切分支触发哈希失配 100% 拒绝脏转正。 |
| **P0-b：纯真接线闭环 + 数据安全网 + P0 UI** | ① Web 接通 `swipeNode` 同楼候选切换与分支树导航（含中途恢复）；② 接通 `/trace` + `dropped` 成单一「本轮上下文全文」视图（支持一键再注入）；③ Web 接通已有 `chat-import.ts`/`chat-export.ts` 与书架软归档恢复；④ 补齐跨版本首次启动自动 `.sqlite.bak` 备份与旧库前向迁移测试；⑤ 修 `UI_UX_AUDIT` P0-1（实验写法可达+作用域明示）、P0-2（走向删除确认/撤销）。 | G7 E2E 全绿：零 CLI 完成“ST 卡+聊天导入 → 重 roll 并 swipe 对比 → 查完整请求体与 `dropped` → 归档恢复”；P0 UI 清零。 |
| **P1-a：纯结构降熵 + 5 点精简总线 + 后台韧性 + 尽早跑基线** | ① 完成全量 L0 下沉、`UnitOfWork` 单事务端口与窄仓储，清零 `store` 20 反引与 `core` 全部 38 组环（G1 = 0，文件+子域双层无环）；② 拆解 `providers.ts`/`Play.tsx`/`Memory.tsx`/`migrations.ts`（`repos/canon.ts` 豁免拆分）；删除 `web/src/chat/` 与废弃表死读写；③ 收敛为 **5 点核心扩展总线 + 三档安全模型**，解耦 `server` 6 处直引 `st-compat`；④ 补齐 Dock 后台健康状态灯 + **Replay from Node 重放队列** + 连续失败降级横幅；⑤ 尽早跑出首个**真实百楼试玩基线**（实测重写率 + 人类真实 TTL 下的 `cached_tokens` 命中率）。 | G1 环 = 0、G2 反引 = 0；G5 `UnitOfWork` 回滚通过；后台失败重放 E2E 通过；产出真实基线数据。 |
| **P1-b：语义收敛 + 新建资产安全网 + 认知/活世界/ST 原样** | ① 合并 `director`/`blueprint`/`opening`→`direction`、合并结算路径（迁移 `gapPassEnabled` 活设置）、删除 12 槽裸编辑器/空壳模型页/走向约束 placebo；生图五大块清出设定主页收为默认关闭包；收敛六文风/四指令/6 入口、拆清真撤回与静音；② **在新 Schema 上新建**：全保真预设导入、Persona 人设库（三开局统一）、SQLite 在线整库备份/恢复（WAL 静默+停后台+递增 revision+清缓存）、原生无损可回导故事包（契约入 `protocol` 过 G9）；③ 落地 `embedding_model_id` 防漂移重建、记事页「底色直读 + 派生演化」双层投影、正向认知建模 + 0-LLM 泄露轻提示、500/1000 楼实体合并派生缓存、三层活世界（0-LLM 时钟触发 + 按需 `offscreen_tick` + 章末兜底）、双轴好感与中文台账、假按钮「重新整理」接真重算；④ 接通 `ext-st-compat` 原样模式（`Transport Rewriter` 精确击穿报告 + 祖先路径时钟源 + 4 级硬降级）；⑤ 修完 `UI_UX_AUDIT` P1-1…P1-10；跑 500/1000 楼合成长程召回与正向知情 A/B 验证。 | 一级界面英文 schema 键 = 0；全新建项过 G9；换同维 embedding 触发告警重建；500/1000 楼长程召回与活世界 G8 预算验收通过。 |
| **P2：原生降维体验全面释放 + 打包 Spike** | ① 解冻并独立 `packages/visual-stage`：角色视觉 DNA（`lockedFields`）确定性直读 `world` 状态机衣着/战损/天气 + NovelAI 实测 + 零主模型成本可选「舞台模式」（立绘差分/背景/BGM）；② 将 `canon` 整体移出 `core` 为独立可选包 `packages/canon`（直接依赖 L0/L2 稳定端口，不硬塞总线）；③ 上线应用层对话式创世 & Diff 写卡工作室（`worldsmith`）与声明式 `SKILL.md` 按需加载；④ 合入 `UI_UX_AUDIT` P2 视觉打磨；⑤ **执行 2–3 天跨端打包 Spike**：实测对比「内置 Node 22(`node:sqlite`) + 系统托盘启动器 + 默认浏览器/PWA（最低熵候选）」「Electron（成熟原生签名防僵尸）」「Tauri v2 + Sidecar(`node:sqlite` + Windows Job Object)」「Node SEA 便携包」的 Defender 误报、体积与启停稳定性。 | 换装/战损生图自动匹配且锁字段 0 漂移；舞台模式主模型 Token 增量 = 0；`packages/canon` 独立包通过门禁；产出打包 Spike 实测拍板结论。 |
| **P3：按 Spike 证据跨端分发与生态开放** | ① 按 P2 Spike 胜出方案发布一键零命令行桌面包 + 默认关闭且带 Token 配对的局域网手机访问 + Docker 自托管镜像；② 发布 5 点核心扩展开发文档与社区声明式包分发规范；按需评估外部 MCP Bridge 工具扩展。 | 裸机双击 1 分钟零命令行开玩；局域网 Token 配对安全验收通过。 |
