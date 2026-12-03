# 01 架构收敛与冲突仲裁（ADR Synthesis）

> **日期**：2026-12-03（v1.2：人类已确认 5 项待拍板议题全部按推荐项 A 锁定，正式定稿并输出评审总案 `docs/synthesis/02_architecture_v2_spec.md`）  
> **角色**：首席架构师  
> **状态**：已拍板定稿（待外部 Agent 交叉评审）  
> **基线说明**：工作区中未找到 `docs/synthesis/00_current_reality.md`，本次仲裁已直接审计当前仓库实盘代码（`packages/{core,protocol,server,st-compat,web}` 共 574 个源文件、2,582 个通过门禁的单元测试、`docs/DESIGN.md` v1.0、`AGENTS.md` 不变量 I1–I18、`docs/dev/HANDOFF.md` 与 `HUMAN.md`），并交叉核验了 `FEATURE_AUDIT.md`（产品功能审计）与 `UI_UX_AUDIT.md`（41 张整站截图 + 源码行号审计）作为现状基线。

## 0. 输入方案清单（简称索引）

| 简称 | 来源文件 | 核心主张速览 |
|---|---|---|
| **现状代码** | 本仓库 `packages/*` + `docs/DESIGN.md` v1.0 | TS/Node 22 + SQLite(FTS5+`sqlite-vec`) + React/Vite；楼层树原文不可变（I4）；`state_diffs` 存差量（I5）；三速记忆；五路 RRF；快速/规划/深度三写法手动切换（I6）；插件内核 + 4 个 ST 兼容插件；NovelAI/ComfyUI + 分格视觉档案；原生原著同人。 |
| **现状产品/UI 审计** | `FEATURE_AUDIT.md`、`UI_UX_AUDIT.md`（qoder 只读审计，核心结论已源码复核） | 暴露现状“底层很重但前端闭环断点极多”的真实债：玩家锁拦不住结算器（`settle.ts:859`）、`turn.ts:643-745` 追加段绕预算破恒尾、swipe 同楼切换前端零调用、`/trace` 与 `dropped` 未接线、默认 `fast` 下实验写法不可达（P0-1）、走向删除无确认（P0-2）、六文风源/四指令通道打架、聊天导入导出与备份缺失；并主张直接砍/冻结插图全链路。 |
| **仓库提案（v2–v5）** | `docs/proposals/{v2,v2.1,v2.2,v3,v3-review,v4,v5,plugins,st-compat-plugins,preset-insights}.md` | 演进主线（v5 已落地为主体）：场级归档、每楼后台调用 ≤ 2 次、六节自然语言上下文、删除变更卡与逐拍动作、不干扰玩家、原著游标防剧透、智绘姬式分格档案、放弃 `st-classic-ui`。 |
| **方案 A** | `ai_rp_prompt_agent.html` | Rust + Tauri v2 重构；DSH 双轨（>95% 缓存）；每轮绑定状态快照 + 全量覆写 + CAS；L1 ADD-only + L2 强类型图谱 + 5-Query 重写 RRF + L3 Witness 认知棱镜；Concordia 离场批量推演 + 自动复杂度多 Agent 路由 + MCP/Skills；st-chatu8 DNA + TTS/BGM。 |
| **方案 B** | `ai_rp.html` | 非商业化大众产品；纯前端 WebGPU 4B–9B 端侧小模型 + BYOK + P2P 志愿算力池；默认全双工可打断实时语音 + 15 秒剧情切片分享；开放 `.soul` 单文件标准；后台导演主动抛突发事件。 |
| **方案 C** | `code_artifact.html`（与 `code_artifact (1).html` 哈希完全一致） | Rust + Tauri v2 Clean Architecture；SQLite + 本地向量 + **嵌入式图库 Kuzu**；事件溯源 + 每节点完整快照 + 全量覆写 + CAS；5-Query RRF + 图谱边权限 `Visibility Edge` 过滤；关键转折点自动唤醒多 Agent 导演团队；角色 DNA 作为 L2 状态机标准视图。 |
| **方案 D** | 对话正文《重构与升维方法论》 | 4 张核心表（`StoryNode` 绑定 `world_state_snapshot_id`、`WorldState`、`MemoryItem` 由后台执行 `ADD/UPDATE/DELETE` + `superseded_by`、`CharacterAsset`）；演员模型正文同步吐出轻量情绪/镜头/氛围指令驱动舞台模式；新建 `src/core-v2/` 绞杀者模式垂直切片替换。 |

---

## 一、运行时底座（Runtime Foundation）

### 冲突与分歧点

1. **后端语言与进程形态**：
   - **方案 A / C** 主张采用 Rust + Tauri v2 彻底重写后端运行内核，消灭 Node.js，直出五端原生安装包。
   - **方案 B** 主张纯浏览器 WebGPU 端侧小模型（4B–9B）+ 静态托管 + P2P 志愿算力池，完全消除本地后端进程。
   - **现状代码** 是 TypeScript strict + Node ≥ 22.19 + `better-sqlite3`（FTS5 + `sqlite-vec`）+ React/Vite，已沉淀 280 个 `core` 源码文件、171 个 `st-compat` 文件与 2,582 个单元测试。
2. **存储引擎数量**：
   - **方案 C** 引入三套存储引擎并行（SQLite + 独立本地向量索引 + 嵌入式图数据库 Kuzu）。
   - **现状代码 / 方案 A / D** 使用单文件 SQLite（WAL）统一承载业务表、FTS5 全文索引与 `sqlite-vec` 向量表。
3. **代码演进方式**：
   - **方案 D** 判定旧代码为“写了一半的硬拼接半成品”，主张新建 `src/core-v2/` 另起炉灶，以 4 张新表做绞杀者替换。
   - **现状代码** 已完成 `StoryStore` 领域仓储拆分（`store/repos/*`）、插件内核、楼层树与三速记忆，但 `migrations.ts` 残留约 20 张已废弃/过渡期死表（如 `story_arcs`、`story_beats`、`director_beat_states`、`ledger_change_cards`、`gap_pass_runs`、`world_wiki_revisions`、`story_director_bits` 等）。

### 最终拍板（采用谁）

- **运行内核**：采用**现状代码的 TypeScript (Node ≥ 22.19) + 单文件 SQLite (WAL + FTS5 + `sqlite-vec`)** 作为唯一权威内核，不重写为 Rust，不转向纯浏览器端侧运行时。
- **存储底座**：采用**单 SQLite 数据库**，淘汰 Kuzu 外部图数据库。
- **桌面分发形态**：采用 **Tauri v2 轻量原生壳 + Node Sidecar（或单二进制打包）** 解决零门槛安装，严禁把核心领域逻辑迁进 Rust。
- **改造策略**：采用**在现有 `packages/core` 原地减债与模块替换**，否决方案 D 的 `src/core-v2/` 另起炉灶。

**核心理由**：AI RP 单轮延迟 99% 消耗在 LLM 网络 I/O（`v3-review.md` 实测首字延迟 P50 4.5s、整轮 P50 50s），Rust 带来的毫秒级 CPU 收益对玩家零体感，却会直接报废现有 574 个 TS 源文件、2,582 个测试以及 `pi-ai` / `ejs` / `lodash` 生态，导致至少 6 个月功能停滞。单文件 SQLite 是保证“楼层写入 + 状态变更 + 记忆索引”具备严格 ACID 原子性的唯一低成本方案。

### 淘汰项与牺牲代价

| 淘汰项 | 放弃原因 | 必须承担的牺牲代价 |
|---|---|---|
| Rust 原生重写内核（方案 A/C） | 投入产出比极差，瓶颈在 LLM I/O 而非本地 CPU | 常驻内存高出约 80–150MB；Android/iOS 无法在 App 进程内直跑 Node 引擎（移动端须经局域网访问桌面端或自托管服务）。 |
| WebGPU 端侧 4B–9B 小模型 + P2P 算力池（方案 B） | 4B–9B 模型无法承载中位数 2.8 万字世界书与长程叙事质量；P2P 算力池引入隐私与运维失控 | 放弃“零 API Key 免费冷启动”和纯静态网页即开的泛大众获客路径。 |
| 嵌入式图数据库 Kuzu（方案 C） | 双数据库破坏回档事务原子性，且在万级实体规模下属于过度工程 | 放弃原生 Cypher 多跳图查询语法，改用 SQLite 关联表 + 递归 CTE。 |
| `src/core-v2/` 绞杀者重写（方案 D） | 现状内核远超“玩具原型”，重写会造成长期双核撕裂与测试资产清零 | 需要在原仓内忍受并逐步清理历史 schema 债，而非从 4 张空白表起步。 |

### 工程红线校验

- **KV Cache 命中率**：底座本身不改变 Prompt，但 SQLite 同步读取与内存 Context Pack 缓存保证前缀组装确定性，无额外抖动。
- **首字延迟**：Node + `better-sqlite3` 本地同步查询与 FTS5/`sqlite-vec` 检索耗时 < 50ms，相对 4.5s TTFT 可忽略。
- **Token 成本**：零底座附加开销；规避端侧小模型反复重 roll 导致的隐性时间与质量崩塌。
- **状态一致性**：单 SQLite WAL 事务保障节点、状态、记忆、游标四者同成同败，彻底杜绝多存储引擎双写脏数据。

### 对现有半成品的影响

- **直接复用**：`packages/core/src/store/repos/*`（活跃仓储）、`packages/core/src/llm/*`、`packages/server/*`、`packages/protocol/*`。
- **做适配层**：后期新增 Tauri v2 桌面打包壳层（负责拉起本地 Node sidecar、端口协商、系统托盘与局域网二维码），不改 `core`。
- **彻底删除 / 清理**：在 `packages/core/src/store/migrations.ts` 及相关仓储中，封存并清理已废弃旧机制表与死代码（`story_arcs`、`story_sequences`、`story_beats`、`director_beat_states`、`ledger_change_cards` 写路径、`gap_pass_runs`、`world_wiki_revisions`、`story_director_bits`），收拢数据库边界。

---

## 二、双轨流水线与 KV Cache（Dual-Track Pipeline & KV Cache）

### 冲突与分歧点

1. **前台主模型的输出纯度**：
   - **方案 A / C**（DSH 双轨）：前台 Track A **绝对纯净**，只输出文学正文，严禁在主模型 Prompt 里夹带任何状态栏、JSON 更新或演出控制协议。
   - **方案 D**：要求演员模型在流式输出正文时，**同步发出轻量的情绪、镜头与氛围指令**供前端实时切换立绘与 BGM。
   - **现状代码内部矛盾**：`docs/DESIGN.md` §6 宣称“输出只要正文”，但实盘代码 `packages/core/src/chat/template.ts`（L28–47）的默认模板 `TEXT_TAG_PROTOCOL` / `FUNCTION_CALL_PROTOCOL` 依然在末尾指示模型在正文后输出 `<state_update>` 与 `<plot_note>` 标签或工具调用。
2. **动态内容注入位置、追加段越权与 KV Cache 击穿**：
   - **方案 A / C**：冷前缀（固定人设 + 常驻设定 + 只追加历史）必须字节级锁死在最前，所有动态变动项一律置于历史尾部，目标 >95% 前缀缓存命中率。
   - **现状代码三处实盘缺陷（均已源码核实）**：
     1. `packages/core/src/chat/template.ts`（L164–177）的 `volatility` 排布将混合了“常驻 + 关键词动态触发”的 `lore` 排在 `summary` 和 `history` 之前——只要动态世界书条目增减，后面整段几万 Token 的 `summary + history` KV Cache 即刻全线击穿；且逐楼滑窗也会每轮失效前缀。
     2. `packages/core/src/chat/turn.ts`（L643–745，由 `FEATURE_AUDIT.md` 检出并复核）：在主组装器之外存在第三套“组装后硬插/追加管线”——`applyWritingEntries` 可按 `depth` 往历史中部插入写作条目直接击穿缓存，且 `writing` 拨盘、`plan` 准备、`deep` 自查清单、`rerollReason` 全部在 `protocol` 之后追加，既**绕过预算分配器**，又**打破「写作契约恒尾」**，叠加高级设置 12 槽裸模板编辑器导致三套上下文控制互相打架。
     3. `packages/core/src/context/pack.ts`（L63–90）：上下文包复用只校验设定条目 ID 是否存在、**不校验内容哈希**，玩家改完设定同楼重 roll 会静默复用旧内容。
3. **回合内同步辅助 LLM 调用**：
   - **方案 A / C**：主张在主生成前同步调用 LLM 做 5-Query 检索重写（阻塞在主回合内）。
   - **仓库提案 v5 & 现状代码**：坚持**回合内零额外模型调用**（I11），所有记账、抽取、选项与归档全部在间隙异步完成，每楼后台平均 ≤ 2 次调用。

### 最终拍板（采用谁）

- **前台纯净协议**：采用**方案 A/C 与 `v5.md` 的绝对纯正文协议**。主模型默认模板彻底剥离 `<state_update>`、`<plot_note>` 及任何立绘/镜头/BGM 同步标签，协议段默认只保留纯净 `WRITING_CONTRACT`（旧的 `TEXT_TAG_PROTOCOL` 降级为显式可选开关且默认关闭）。
- **严格冷热分离的 Prompt 布局**：采用**修正后的两段式易变性布局**，将现有 `lore` 强制一分为二，并改历史滑窗为**块状滚动（Chunked Eviction）**：
  1. **冷前缀区（Prefix Frozen，字节只追加）**：`character` → `persona` → `lore_constant`（仅常驻常识）→ `chapter_archives`（只追加的已定稿章摘要）→ `history`（经块协议 `prompt` 视图剔除旧状态栏/选项/分析块的正文；窗口触顶时按整场或固定块一次性归档腾出空间，禁止逐楼前移）。
  2. **热尾缀区（Volatile Suffix，每轮重建）**：`lore_dynamic`（**所有关键词、条件与预筛动态设定移入此处**）→ `world_index` → `situation` → `pages`（在场/重逢记事页 + 检索命中）→ `director`（仅推进或原著窗口）→ `user_will` → `WRITING_CONTRACT` → 本轮玩家消息。
- **后台双轨纪律**：采用 **`v5.md` 的间隙双频预算**（每楼落定后 1 次合并的 `scene_log` 投机结算 + 场末滞后 1 楼的 1 次 `scene_archive`，平均 ≤ 2 次/楼，走独立后台渠道池 + 跨供应商保底），禁止回合内任何前置辅助 LLM 调用。

### 淘汰项与牺牲代价

| 淘汰项 | 放弃原因 | 必须承担的牺牲代价 |
|---|---|---|
| 演员模型同步吐出情绪/镜头/BGM 指令（方案 D） | F0 实测格式与状态指令是重 roll 第三大主因（13.7%，次因 26.7%），直接撕裂主模型文学注意力 | 放弃“正文流式吐字中途毫秒级切立绘表情”的极速联动，改为回复落定后 1–2 秒由后台 `scene_log` 驱动切换。 |
| 默认模板内置 `<state_update>` / `<plot_note>` 指令（现状 `template.ts`） | 违反绝对双轨解耦，且实盘数据显示未强制时模型极少主动写 `plot_note`（ADR-0029），反而污染尾部指令区 | 放弃由主模型顺手完成部分状态写入以省下少量后台结算的设想，100% 依赖后台 `scene_log`。 |
| 每楼精确贴合上下文上限的逐楼滑窗淘汰 | 每次移除最旧 1 楼都会使整段 `history` 字节偏移，直接导致 KV Cache 命中率归零 | 历史窗口会在“留白 10–15% 缓冲”与“触顶整块归档”之间周期性波动，无法每轮吃满最后一字节预算。 |

### 工程红线校验

- **KV Cache 命中率**：拆除 `lore_dynamic` 对 `history` 的前置污染 + 块状滚动历史，冷前缀连续 10+ 轮保持字节级不变，命中率由当前频繁抖动提升至 **90%–95%+**（受限于上游渠道透传能力，由渠道体检监测并在 Trace 记录）。
- **首字延迟**：回合内零前置 LLM 阻塞 + 前缀缓存命中，大幅压缩 prefill 时间，首字延迟收敛至单次网络往返下限。
- **Token 成本**：冷前缀享受供应商 Prompt Cache 折扣（通常降价 75%–90%）；同时块协议 `prompt` 视图剥离历史中 ~65% 的标签噪声（`v3-review.md` §0.3），净输入 Token 显著下降。
- **状态一致性**：后台结算失败或超时可独立重试，绝不阻塞或弄脏前台已落定正文。

### 对现有半成品的影响

- **直接复用**：`packages/core/src/blocks/history.ts`（prompt 视图剥离）、`packages/core/src/ledger/scene-log.ts`、`packages/server/src/background.ts`。
- **做适配层 / 定向重构**：
  - `packages/core/src/chat/template.ts`：拆分 `lore` 槽位为 `lore_constant`（冷前缀）与 `lore_dynamic`（热尾缀）；默认模板协议段改回纯 `WRITING_CONTRACT`。
  - `packages/core/src/chat/turn.ts`（L643–745）：**拆除组装器外的旁路追加逻辑**，将写作条目（仅允许进冷前缀或热尾缀，优化模式下禁止中插历史）、写作拨盘（统一六个文风来源为单一权威）、规划准备、深度清单、重 roll 指示全部收编进主组装器统一预算，严格保证 `WRITING_CONTRACT` 恒尾。
  - `packages/core/src/context/pack.ts`：上下文包复用校验从“仅查 ID 存在”改为“ID + 内容版本/哈希校验”。
  - `packages/core/src/chat/context-window.ts`：将历史裁剪策略改为块状滚动（整场/固定楼数批量滑出），保护前缀缓存。
- **彻底删除**：按 `FEATURE_AUDIT.md` 裁决，删除 `AdvancedSettings.tsx` 中的 12 槽「主上下文结构」裸编辑器（消除第三套互相打架的上下文入口），改由统一「本轮上下文全文 + `dropped`」视图提供可观测性。

---

## 三、状态机与周目回档（State Machine & Branch Time-Travel）

### 冲突与分歧点

1. **底层存储模型冲突（Diff 事件溯源 vs 每楼存全量快照）**：
   - **方案 A / C / D** 主张每个对话树节点直接绑定并落盘一份完整的 `WorldState` 快照（`world_state_snapshot_id`），切换分支直接加载该节点快照。
   - **现状代码（`DESIGN.md` I5 & `store/repos/ledger.ts`）** 规定**按楼层存 `state_diffs`（事件溯源），`state_snapshots` 仅作为惰性物化缓存**。
2. **后台状态更新协议冲突（增量补丁 vs 字段级全量覆写）**：
   - **方案 A / C**（引用 ST-BaiBai-Book v0.17 血泪教训）明确反对对易变状态（伤情、衣着、当前情绪/状态）使用增量碎片补丁（`conditionPatch`），因为小模型“只加不删”，导致旧伤越叠越长并冲掉玩家手动编辑；主张改用**受 Schema 约束的全量覆写**。
   - **现状代码（`ledger/settle.ts` & `scene-log.ts`）** 采用 `path + op: "set" | "delete" + value` 协议，但对复合状态（如角色 `status`、多件服装/伤势）缺乏结构化字段覆写约束，容易退化为自由字符串拼接。
3. **并发写入、玩家锁漏洞与分支交互断点**：
   - **方案 A / C**（吸收 Player-MINEPIG/dsh-tavern）强调必须引入 **CAS（乐观锁）并发校验**，防止玩家快速重写/切分支时滞后的后台结算写脏新状态。
   - **现状代码实盘缺陷（经 `FEATURE_AUDIT.md` 检出并源码复核）**：① `store/repos/nodes.ts` 缺少 `expectedHeadId` / `revision` CAS 锁；② `packages/core/src/ledger/settle.ts`（L859–911）的 `planFloor` 只跳过同楼已写路径、**不查祖先路径上的 `player_edits` 锁定**，导致后续楼层结算直接盖回玩家手改锁定的值（直接违反 DESIGN 原则 10）；③ **同楼多候选切换（swipe）前端零调用**（`api/client.ts:961 swipeNode` 已实现但未接线），且中途分支切走后无法从叶子下拉回到原位；④ 批注「撤回」实际执行静音导演线且无解除 UI、走向删除一键生效无确认（`UI_UX_AUDIT` P0-2）。

### 最终拍板（采用谁）

- **存储真相源**：采用**现状代码的「楼层树不可变原文（I4）+ 键值级 `state_diffs` 事件溯源（I5）+ 惰性物化 `state_snapshots` 缓存」**，否决方案 D“每节点落盘全量 `WorldState` 快照作为主存储”。
- **模型结算输出协议**：采用**方案 A/C 的「受 Schema 约束的字段级全量覆写」作为后台 LLM 的输入/输出契约**，由确定性结算器在落盘前自动与上一节点快照做 diff 后写入 `state_diffs`：
  - 对易变角色状态域（`location`、`outfit`、`injuries[]`、`status`、`posture`、`mood`），严禁模型输出“追加/删减片段”类增量文本补丁；模型必须输出变化后的完整字段值（如完整的当前伤情数组与完整当前穿着）。
  - 确定性结算器比对新旧值，自动跳过已被 `player_edits` 锁定的路径，再产出原子化的 `op: "set" | "delete"` 落入 `state_diffs`，并同步刷新该节点的 `state_snapshots` 缓存。
- **并发与回档控制**：采用**方案 A/C 的「CAS 乐观锁」**，对前台写楼、分支切换、玩家编辑与后台写回全部强制校验 `expectedHeadId` / `nodeId + version`；分支切换或重写导致父路径变化时，在途旧后台任务的结果一律丢弃标 `stale`。

**核心理由**：区分“存储层”与“模型通信协议层”即可彻底消除伪矛盾——存储层必须用 `state_diffs` 事件溯源，否则 1,000 楼含大卡 MVU 状态的全量 JSON 快照不仅存储暴涨，而且一旦玩家回溯修改第 50 楼的某个锁定事实，全量快照表根本无法沿后代分支重算；而在模型协议层强制全量字段覆写，则根治了小模型写增量补丁“只叠不删”的腐化问题。

### 淘汰项与牺牲代价

| 淘汰项 | 放弃原因 | 必须承担的牺牲代价 |
|---|---|---|
| 每节点独立全量 JSON 快照表为主存储（方案 D） | 无法支持“修改历史节点事实后沿后代重算”，且无法做字段级来源（`player` vs `settler` vs `mvu`）审计 | 代码需维护路径累加与快照缓存失效重算逻辑，实现略复杂于直接查单行快照。 |
| 增量片段补丁协议 `conditionPatch`（旧插件范式） | 社区实战已证伪：小模型反复追加旧状态不删除，导致状态栏膨胀失真 | 后台 `scene_log` 每次更新角色状态多消耗约 50–150 output tokens（输出完整字段值而非短增量）。 |
| 变更卡审批流（`v3` 旧设计，`v5` 已废除） | 频繁弹窗打断叙事心流，增加管理负担 | 低风险后台状态写入不经人工逐条弹窗确认，依赖事后「一切可改 + 自动锁定 + 历史撤销」兜底。 |

### 工程红线校验

- **KV Cache 命中率**：状态快照仅以 ≤ 500 token 的自然语言「此刻局面」渲染在热尾缀区，零前缀缓存破坏。
- **首字延迟**：任意分支周目切换直接命中该节点的 `state_snapshots` 缓存表，状态回溯耗时 < 5ms。
- **Token 成本**：仅在后台 Flash 模型对本楼发生变化的在场角色输出全量字段，成本增幅可忽略（< 150 tokens/楼）。
- **状态一致性**：**最高等级保障**——不可变楼层树 + 节点绑定 diff + CAS 乐观锁 + 字段级全量覆写 + 玩家锁定拦截，100% 消灭“回档后状态错位”“旧伤叠罗汉”“双标签并发脏写”三类顽疾。

### 对现有半成品的影响

- **直接复用**：`packages/core/src/state.ts`、`packages/core/src/edits/index.ts`（玩家锁定守卫）、`state_diffs` 与 `state_snapshots` 表结构。
- **做适配层 / 增量增强**：
  - `packages/core/src/store/repos/nodes.ts` & `packages/server/src/turns.ts`：补齐 `expectedHeadId` / `revision` CAS 乐观锁与过期后台任务丢弃机制。
  - `packages/core/src/ledger/scene-log.ts` & `settle.ts`：**立即修复 `planFloor` 漏查祖先 `player_edits` 锁的漏洞**（凡玩家锁定路径，结算器只能降级为助手提案或跳过，严禁直写覆盖）；收紧角色易变字段 Schema（引入结构化 `injuries[]` / `outfit` 全量覆写约定），落盘前由程序做新旧值 diff 转化。
  - `packages/web/src/v4/{Play,Direction}.tsx`：接通已有的 `swipeNode` API 实现同楼候选切换 + 分支树导航与中途位置恢复；拆开「真撤回（head 回退）」与「静音导演线（可解除）」；走向条目删除补二次确认或 6s 撤销 toast（`UI_UX_AUDIT` P0-2 / P2-11）。
- **彻底删除**：彻底移除 `packages/core/src/ledger/cards.ts` 变更卡写入链路（保留旧表只读兼容历史库）。

---

## 四、记忆与 NPC 认知隔离（Memory & NPC Epistemic Isolation）

### 冲突与分歧点

1. **归档写入范式冲突（ADD-only vs `ADD / UPDATE / DELETE` 仲裁）**：
   - **方案 D**（旧版 Mem0 范式）要求后台归档 Agent 每轮执行 `ADD / UPDATE / DELETE` 冲突仲裁，用 `superseded_by` 覆盖旧记忆。
   - **方案 A**（2026 新版 Mem0 范式）与 **现状代码（`DESIGN.md` §7.2）** 严格禁止后台修改或删除旧记忆，强制 **ADD-only 只追加**，新旧事实并存、读取时按故事时间（`storyTime`）消解。
2. **记忆结构冲突（图数据库强类型图谱 vs 三速记忆 + 实体记事页）**：
   - **方案 A / C** 主张构建强类型叙事图谱（人物/地点/物品/事件/伏笔节点 + 边，方案 C 配 Kuzu 图库）。
   - **现状代码（`v5.md` + X1 实测 ADR-0130）** 已通过对照实验证伪 `temporal_graph` 与模型自由改写 Wiki，收敛为「三速记忆」：此刻局面（每楼，≤ 500t）+ 分节按场版本的实体记事页（底色/现在/经历）+ 只追加归档（`memory_events` + `chunks`）+ 200 字常驻「世界索引」+ 重逢提醒。
3. **检索路径冲突（每轮同步 5-Query LLM 重写 vs 零模型确定性五路 RRF）**：
   - **方案 A / C**（借鉴 ST-BaiBai-Book）要求每轮生成前先调一次 LLM 把输入重写为固定 5 条查询，再做 RRF。
   - **现状代码（`retrieval/hybrid.ts`）** 回合内绝不调模型，直接执行确定性 5 路 RRF（BM25×2 + 向量×1 + 实体×0.5 + 事件×0.5 + 新近×1，ADR-0084）。
4. **NPC 认知隔离冲突（图谱边权限硬过滤 vs 单主模型下的显式知情边界标注）**：
   - **方案 A / C** 主张在检索层套上 `Witnesses` / `Visibility Edge` 掩码，把某 NPC 没目击的事实直接从上下文里**过滤删掉**。
   - **现状代码（`v4.md` §3.2 & `v5.md` §3.1）** 指出物理约束：**前台单主模型同时扮演场景内所有 NPC 与旁白**——若按某一不知情 NPC 硬过滤删除密室事件，同场的知情者与旁白会同步失忆！因此前台必须用**显式知情边界标注**，而非硬删除。

### 最终拍板（采用谁）

- **底层归档写入**：采用**现状代码 + 方案 A 的严格 ADD-only 范式**，彻底否决方案 D 的后台 `UPDATE / DELETE`。底层 `memory_events` 只追加、带楼层锚点与 `storyTime`；实体记事页刷新通过 `notebook_versions` 追加新版本实现（旧版本不改不删）。
- **记忆拓扑与写作铁律**：采用**现状代码 `v5.md` 的「三速记忆 + 世界索引 + 重逢提醒」**，淘汰独立图数据库；同时在记事页与局面卡中**强制落盘社区验证的两条硬约束**（采纳方案 A/C 经验）：
  1. **摘要/记事元话语禁令**：提示词禁止输出“本场推进了双方关系”类 AI 旁白元总结，强制客观白描具体言行与变化；
  2. **慢热关系线显式固化**：将台账中已定义的双轴情感字段（`relation.<from>.<to>.{affectionInner, affectionOuter, inertia, turningPoint}`，见 `ledger/settle.ts` L82）正式接通到 `situation.ts` 与记事页「现在」节，强制跨场保留，严禁被摘要压缩抹平。
- **检索管线**：采用**现状代码的「回合内零 LLM 调用的确定性 5 路 RRF + 父文档回溯」**，淘汰同步 5-Query LLM 查询重写。针对玩家短输入（如“继续”“嗯”，中位数 14 字），由程序确定性拼接「上一楼核心实体 + 本场目标 + 玩家输入」生成查询，而非同步调模型重写。
- **NPC 认知隔离（按执行通道硬划分）**：
  - **前台单主模型演出通道**：采用 **`v4/v5` 的「显式知情边界标注 + 在场角色对主角/秘密已知与未知清单」**（不硬过滤删真相，避免误伤同场知情角色与旁白），配合 `scene_log` 事后 `SECRET_LEAK_REASON` 拦截。
  - **后台单 NPC 离场推演通道（`npc_agenda`）及单视角只读查询**：启用 `retrieval/hybrid.ts` 既有的 `viewpoint`（`witnesses`）**硬过滤掩码**，确保独立推演某个离场 NPC 时，其上下文物理不可见任何未目击或未被转述的事件。

### 淘汰项与牺牲代价

| 淘汰项 | 放弃原因 | 必须承担的牺牲代价 |
|---|---|---|
| 后台归档 `UPDATE / DELETE` 覆盖旧记忆（方案 D） | 小模型误判冲突率高，一旦误删关键伏笔无法找回，且破坏多分支回溯 | `memory_events` 表体积随楼层线性增长，需靠读取时按路径与故事时间排序消解。 |
| 独立图数据库 + 复杂节点边图谱引擎（方案 A/C） | X1 实测 `temporal_graph` 未胜出，投入复杂度与收益严重倒挂 | 无法执行复杂的多跳关系链自动推导（如“A 的仇人的师兄的债务”），依赖世界索引与实体记事页显式记录。 |
| 回合内前置 5-Query LLM 检索重写（方案 A/C） | 每轮增加 1 次同步串行 LLM 调用，直接拉高首字延迟 1–2 秒并增加固定 Token 账单 | 当玩家用极其隐晦的代称/比喻影射百轮前旧事且未命中实体名时，单路确定性检索召回率略低于 5-Query 重写（由快速模式按需 `memory_search` 工具补位）。 |
| 前台主通道的 `Visibility Edge` 强硬隐藏（方案 C） | 单模型演群戏时，隐藏真相会导致同场知情角色与旁白一起失忆 | 在极弱的写作模型上，显式标注“B 不知道此事”仍有极低概率被模型“逆向心理”提及，需靠后台 `SECRET_LEAK_REASON` 告警与重写纠偏。 |

### 工程红线校验

- **KV Cache 命中率**：世界索引、此刻局面、在场/重逢记事页与检索父段全部位于热尾缀区，绝不污染冷前缀。
- **首字延迟**：确定性 5 路 RRF（SQLite FTS5 + `sqlite-vec`）< 50ms，零同步 LLM 阻塞。
- **Token 成本**：记忆段总预算硬顶 ≤ 2,000 token（局面 ≤ 500t + 世界索引 ~200 字 + 记事页与命中父段）；省去每轮 5-Query 重写的 LLM 费用。
- **状态一致性**：所有 `memory_events`、`notebook_versions` 均绑定楼层锚点，严格按当前分支祖先路径取值，跨分支零记忆串台。

### 对现有半成品的影响

- **直接复用**：`packages/core/src/memory/{event,notebook,quote}.ts`、`packages/core/src/retrieval/hybrid.ts`、`packages/core/src/ledger/reunion.ts`。
- **做适配层 / 定向增强**：
  - `packages/core/src/memory/situation.ts`：把 `settle.ts` 中已落盘的双轴好感（`affectionInner` / `affectionOuter` / `inertia`）与在场 NPC 的「已知/未知要点清单」接入局面卡渲染。
  - `packages/core/src/ledger/scene-archive.ts` & `memory/notebook.ts`：在场末编译提示词中硬编码「元话语禁令」与「慢热关系线保留」规则。
  - `packages/core/src/retrieval/hybrid.ts`：为短输入（< 15 字符）补充确定性上下文关键词拼接，不调用 LLM。
  - `packages/core/src/memory/npc-agenda.ts`：调用检索时强制传入目标 NPC 的 `viewpoint` 过滤掩码。
  - `packages/core/src/memory/view.ts` & `packages/web/src/v4/{Memory,Dock}.tsx`（吸收 `FEATURE_AUDIT.md` & `UI_UX_AUDIT.md`）：① 修复百科锁定句与新自动抽取句无仲裁并存的问题（同主题冲突时锁定句恒胜）；② 把 `Memory.tsx:1187` 假按钮「重新整理」接入真实重算，并补齐秘密/局面手动新增入口与中文台账字段映射（淘汰英文 schema 键直出，P1-5）；③ 接通已有的 `/trace` 与 `dropped` API 到单一「本轮上下文全文」视图（支持被预算丢弃内容一键再注入），兑现“改一切之前先看见一切”。

---

## 五、多 Agent 与 Skills 编排（Multi-Agent Orchestration & Skills）

### 冲突与分歧点

1. **编排模式切换权（系统自动动态路由 vs 玩家纯手动切换）**：
   - **方案 A / C**（借鉴 Luker）：主张根据任务复杂度或“关键剧情转折点”，**由系统自动**把普通单步直出切换为“上下文提炼 → 节拍起草 → OOC 审核”多 Agent 团队。
   - **现状代码（`AGENTS.md` I6 / I7）**：明令**禁止程序自动切换写法（I6）**，**禁止多 Agent 来回讨论（I7）**。实盘依据：`v3-review.md` §0.7 统计 TauriTavern Agent 模式失败率高达 23%、漂移率 49%、P50 耗时 66 秒（最长 634 秒），程序擅自切换会让玩家遭遇不可预测的卡顿与 3–5 倍 Token 账单。
2. **导演介入度与活世界推演频次**：
   - **方案 A**（Concordia 式活世界）：每推进一个场景或跨越一段游戏时间，后台并行触发所有离场 NPC 独立批量推演。
   - **方案 B**：后台导演随时主动抛出突发事件或让 NPC 主动发消息打断玩家。
   - **现状代码（`v5.md` 第四节 & I9 / I11）**：坚守**不干扰玩家原则**——玩家输入行动时导演不插手；仅在玩家点「推进」时从「剧情走向」给出 2–3 个方向；后台每楼平均 ≤ 2 次预算（现有 `npc-agenda.ts` 仅在章节边界做单次批量推进）。
3. **Skills 格式与 MCP 接入节奏**：
   - **方案 A / C**：全面采用 `SKILL.md`（兼容 Claude Skills / MCP SEP-2640）封装战斗、文风、规则并按需挂载，并规划可视化多 Agent 编排画布。
   - **现状代码**：`plugins/declarative.ts` 已实现 JSON 版 `SkillPlugin` 与卡片随包分发（`extensions.dramaticer`），但 `DESIGN.md` §18 将完整 MCP 互通列为「暂缓」。

### 最终拍板（采用谁）

- **回合编排与路由**：采用**现状代码的「快速 / 规划 / 深度三档写法纯手动切换 + 固定单向阶段，禁止自动路由与多 Agent 来回辩论」（I6 / I7）**，彻底否决方案 A/C 的自动复杂度路由与同步 OOC 审稿循环。默认永远走「快速」；「规划」与「深度」收进设置/手选区，且任何复查阶段异步落为兄弟 swipe，绝不阻塞正文流式输出。
- **导演与活世界推演**：采用**现状代码 `v5.md` 的「不干扰玩家 + 剧情走向两栏」+ 改造复用现有 `npc-agenda.ts` 的「章节级单次批量离场推演」**，否决方案 A 的场景级每 NPC 并行 Concordia 模拟与方案 B 的导演强制打断。离场暗线仅在章节结束或玩家触发「跳跃」推进时，用 **1 次后台合并调用**推进所有到期离场 NPC 的议程，结果沉淀进「剧情走向 → 想发生的 / 暗线倒计时」，只在玩家推进或进入相关场景时自然显化。
- **Skills 与写卡工作流**：采用**`SKILL.md`（YAML Frontmatter + Markdown 正文）作为人类可读的声明式技能标准源码格式，在导入层编译为 Dramaticer 原生 `SkillPlugin`（按场景/关键词按需注入热尾缀）**；同时复用现有**应用内助手（`packages/core/src/assistant/`）扩展为对话式 Diff 写卡工作室**（吸收方案 A/C 的造卡交互）。**继续暂缓外部 MCP Server/Client 与可视化编排画布**。

### 淘汰项与牺牲代价

| 淘汰项 | 放弃原因 | 必须承担的牺牲代价 |
|---|---|---|
| 系统自动在单步与多 Agent 导演团队间动态路由（方案 A/C） | 违反 I6；导致首字延迟与 Token 消耗剧烈不可控，且弱渠道易触发协议漂移失败 | 玩家必须在想追求极致质量的高潮回合主动点选「规划」或「深度」，系统不会自动替玩家加戏。 |
| Concordia 式每场景 N 个离场 NPC 并行模拟（方案 A） | 彻底击穿每楼 ≤ 2 次后台调用的成本与限流预算 | 离场暗线按章（约 10–15 楼）或按「跳跃」推进，颗粒度粗于实时逐场社会模拟。 |
| 导演/NPC 主动打断发消息（方案 B） | 破坏玩家主控权（F0 数据中“没听我的”占重 roll 18.2%） | 放弃纯被动的“微信弹窗式 NPC 主动找你聊天”轻陪伴体验。 |
| 可视化多 Agent 拖拽画布 & 完整 MCP 协议栈（方案 A/C） | 重型低代码工程陷阱，与当前核心叙事闭环争夺有限研发精力 | 极客创作者暂不能用拖拽节点编排自定义多 Agent 拓扑或挂载外部任意 MCP Server。 |

### 工程红线校验

- **KV Cache 命中率**：按需触发的 `SKILL.md` 技能仅在命中场景时注入热尾缀，平时仅暴露极短索引，避免把 8,000 Token 玩法规则塞进全局冷前缀。
- **首字延迟**：默认「快速」写法零编排延迟；「规划」写法对「推进·一步」在间隙提前备好，命中时回合内仅剩单次正文生成。
- **Token 成本**：单次章节级批量 `npc_agenda` 均摊到每楼仅约 0.1 次 Flash 调用，稳守 ≤ 2 次/楼红线；杜绝多 Agent 串联导致单轮账单翻 3–5 倍。
- **状态一致性**：离场 NPC 推演产出不直接强改当前在场硬状态，而是以带楼层/章节锚点的剧情线与记事写入，沿树路径可撤销与回溯；写卡助手的修改走待确认 Diff 动作，绝不静默污染正在游玩的故事副本。

### 对现有半成品的影响

- **直接复用**：`packages/core/src/chat/{turn,plan-turn,deep-turn}.ts`、`packages/core/src/direction/*`、`packages/core/src/assistant/*`。
- **做适配层 / 缺陷修复**：
  - `packages/web/src/v4/Play.tsx`（L2010–2023，已复核 `UI_UX_AUDIT` P0-1）：修复默认 `fast` 写法下只渲染「快速」按钮导致实验写法不可达的阻断 Bug；明示写法作用域（故事级），并统一三写法的写作中插话（steer）受理或仅在支持写法下展示入口。
  - `packages/core/src/plugins/declarative.ts`：新增 `SKILL.md`（Frontmatter + Markdown）解析器编译到现有 `SkillPlugin` 结构，支持随卡打包与场景触发。
  - `packages/core/src/memory/npc-agenda.ts`：接通到 `v5` 章节清点与「剧情走向」两栏，并强制绑定目标 NPC 的 `viewpoint` 记忆过滤。
  - `packages/core/src/assistant/`：把既有「卡片工坊」技能升级为支持逐项 Diff 审批的世界书/角色卡/视觉档案对话式编辑流。
- **彻底删除**：确认 `packages/core/src/director/` 中残留的旧 `bits` / `mechanisms` 死路径彻底清理完毕；按 `FEATURE_AUDIT.md` 裁决，**删除存而未生效的走向约束「松/中/强」placebo 控件**，并收敛手记/写作条目/once/方向四条平行指令通道（或禁止在快/规划下暴露不进 prompt 的导演手记写入框）。

---

## 六、视觉多模态与 ST 生态兼容（Visual/Multimodal & ST Ecosystem Compat）

### 冲突与分歧点

1. **多模态主形态与生图去留冲突（外部蓝图重投 vs qoder 审计要求冻结砍掉）**：
   - **方案 B**：主张默认亚秒级全双工可打断语音（ASR + LLM + TTS）+ 15 秒配音分镜视频切片。
   - **方案 D**：主张“阅读画布 + 舞台模式（立绘差分 + 背景 + BGM）”双视图 + 异步事件 CG。
   - **方案 A / C & 现状代码（`packages/core/src/images/`）**：聚焦 st-chatu8（智绘姬）式**结构化角色 DNA（分格外貌 + 独立服装 + 标签库）+ 异步段落插图（NovelAI V3/V4/V5 & ComfyUI）**，但现状代码未把视觉档案与台账 `character.*.outfit` / `status` 硬绑定，且全链路零真实验收。
   - **`FEATURE_AUDIT.md`（qoder 强反方）**：主张**直接砍掉或冻结整条插图链路**（含设定页下半屏的生图五大块与 NAI/workflow 管理），指出它零真实验收、强占设定主页面一半篇幅制造认知噪音、且分格档案/标签库并非出图前置。
2. **角色卡资产标准与进度安全网冲突（自创 `.soul` vs ST V2/V3 + 资产进出口缺失）**：
   - **方案 B**：新造开源 `.soul` 单文件灵魂格式，意图取代旧格式。
   - **现状代码（I15）& 方案 A / C / D**：零摩擦导入 SillyTavern V2/V3（PNG/JSON）角色卡、世界书与正则，所有原生增强资产挂载在 `extensions.dramaticer`。
   - **`FEATURE_AUDIT.md` 检出的底线缺口**：对几百上千楼的长线重度 ST 迁移用户，**聊天导入仅 CLI、UI 导出只有不可回导的 Markdown、整库备份/恢复无 UI、书架归档无恢复 UI、导入卡/空白开局缺失人设（Persona）入口、预设导入默认丢原文**——这些属于“进不来、带不走、怕丢档”的产品生死线缺失。
3. **ST 生态兼容边界冲突（`HUMAN-22`）**：
   - `docs/proposals/st-compat-plugins.md` 已明确砍掉 `st-classic-ui`（不直接跑 ST 前端扩展），保留 4 个沙箱兼容插件（`st-content`、`st-mvu`、`st-ejs`、`st-helper-host`）。
   - 现状未决缺口：`st-content` 1,269 行完整世界书激活实现（次关键词逻辑、概率、`sticky/cooldown/delay` 定时、深度注入）躺在 `st-compat` 未接入 `server` 运行时；目前「原样模式」仅执行常驻标记与主关键词。

### 最终拍板（采用谁）

- **生图与视觉多模态（对 qoder vs 外部蓝图的硬裁决）**：采用**「先隔离冻结、后按状态机绑定解冻」——保留底层已建的 `packages/core/src/images/` 资产但立即从故事「设定」主页面彻底剥离为默认关闭的可选内置插件/独立媒体页；在核心文字叙事闭环（P0/P1）验收前，严禁新增生图与舞台模式功能**。
  - **解冻后的唯一演进路径（采用方案 A/C 的状态机绑定 DNA）**：待主线达标后，只在 `CharacterVisualProfile` 补齐永久外貌 `lockedFields` 并直读 `state_snapshots`（`character.*.outfit` / `status` / `scene.current`），完成 NovelAI 实测；立绘/BGM 舞台模式仅作为零主模型成本的可选前端视图，**彻底淘汰全双工实时语音（方案 B）**。
- **资产格式与生态防腐层（补齐 qoder 底线 Missing）**：采用**现状代码的「ST V2/V3 无损导入 + `extensions.dramaticer` 原生承载 + 4 个隔离兼容插件」（I15）**，淘汰自创 `.soul` 新标准（方案 B）与 `st-classic-ui`；并**把「聊天导入 UI + 可回导导出/整库备份恢复 + 归档恢复 + 统一 Persona 人设库 + 保真预设导入」提升至最高优 P0/P1 刚需**。
  - **兼容模式隔离规则**：默认「优化模式」将导入内容分型为原生槽位并严守热尾缀 KV Cache 规则；「原样模式」只在用户显式切换时挂载 `st-content` 兼容插件，并受回合内时间预算约束（I17）；若原样模式的深度注入改写了历史中部，检视器必须标黄提示“原样深度注入导致缓存命中降级”。

### 淘汰项与牺牲代价

| 淘汰项 | 放弃原因 | 必须承担的牺牲代价 |
|---|---|---|
| 亚秒级全双工可打断实时语音 & 15s 配音分镜（方案 B） | 属于完全独立的实时音视频架构，TTS/ASR 费用与延迟门槛极高，偏离长篇文字叙事主场景 | 放弃“戴耳机不打字、通勤闭眼听演”的泛大众音频交互形态。 |
| 独立 `.soul` 开放角色标准（方案 B） | 冷启动必死：社区存量资产全部是 ST V2/V3，强推新格式只会自我孤立 | 角色卡外层仍需沿用 ST V3 PNG/JSON 壳体（原生能力装在 `extensions.dramaticer` 内）。 |
| ST 前端扩展直接运行（`st-classic-ui`） | 强迫内核迁就 ST 单线程模型且触发 AGPL-3.0 许可证传染风险 | 柏宝书、小小白盒等第三方 ST JS 扩展无法直接运行，必须由 Dramaticer 原生记忆/导演/渲染插件替代其功能。 |

### 工程红线校验

- **KV Cache 命中率**：画面整理、插图队列、立绘/BGM 状态全部在 Track B 异步执行，**零字符侵入主模型冷前缀**；ST 兼容插件在优化模式下严禁向冷前缀注入动态文本。
- **首字延迟**：生图与媒体渲染 100% 异步非阻塞，零首字延迟损耗；`st-content` / `st-ejs` / `st-helper-host` 回合内钩子受 I17 时间预算熔断，超时跳过写 Trace。
- **Token 成本**：默认每场末 1 张插图或玩家手动触发（不默认每楼生图），立绘/BGM 复用每楼既有 `scene_log` 产出，**零额外 Token 消耗**。
- **状态一致性**：插图绑定具体 `node_id`，切换周目自然隔离；动态衣着与战损直读 `state_snapshots`，彻底消除图文穿帮；`st-mvu` 与 `st-helper-host` 的状态读写强制经结算器校验（I16），绝不绕过台账或修改原文（I4）。

### 对现有半成品的影响

- **直接复用（先期冻结外露）**：`packages/core/src/images/{novelai,novelai-params,comfyui,queue,tags,zip}.ts`、`packages/st-compat/src/{st-mvu,st-ejs,st-helper-host,st-renderer}/*`、`packages/st-compat/src/image-import/*`。
- **做适配层 / 优先级重排**：
  - **立刻清理设定页污染**：把 `Lore.tsx` 下半屏的生图五大块（智绘姬导入/视觉档案/服装/标签库/画面整理条目）迁出故事设定页，收进默认关闭的「生图」可选插件面板；把设定/设置/全局三页收拢为「故事设定 + 全局」两层（`FEATURE_AUDIT.md`）。
  - **立刻补齐 ST 迁移与进度安全网**：将已有的 CLI 聊天导入/导出与整库备份/恢复、书架归档恢复接进 Web UI；在「导入卡 / 空白 / 原著」三条开局路径统一补齐 Persona 人设选择；将全保真预设导入器接进产品路径（停止默认压缩丢原文）。
  - **二期解冻视觉增强**：`packages/core/src/images/{types,profiles,organizer,expand}.ts` 补齐 `lockedFields` 并直读 `state_snapshots`；`packages/web/src/v4/` 按需叠加轻量「舞台模式」。
  - `packages/server/`：根据《待人工拍板清单》第 3 项决定是否把 `packages/st-compat/src/st-content/` 完整激活引擎接进「原样模式」运行时。

---

## 七、全局执行优先级修正（融合实盘代码与 qoder 审计的落地顺序）

合并两轮审计后，暴露出一个决定性的现实：**当前仓库最痛的短板不是缺少“多 Agent / 舞台模式 / Rust 重写”，而是“底座已建 80%，但核心闭环在最后 10% 断链 + 缓存/玩家锁存在实盘漏洞”**。唯一合理的执行序为：

1. **P0（止血与核心红线修复——先让承诺成立）**：
   - **内核红线**：拆分 `template.ts` 的 `lore_constant` / `lore_dynamic` + 协议段纯正文化 + 拆除 `turn.ts:643-745` 旁路追加段 + `pack.ts` 内容哈希校验 + 块状历史滚动（子系统 2）；修复 `settle.ts:859` 结算器绕过 `player_edits` 锁的严重漏洞 + `nodes.ts` 补 CAS 乐观锁 + 易变字段全量覆写（子系统 3）。
   - **产品/UI 阻断闭环（来自 `FEATURE_AUDIT` & `UI_UX_AUDIT`）**：接通已有的 `swipeNode` 同楼多候选切换与分支树导航；接通 `/trace` 与 `dropped` 成「本轮上下文全文」视图；修复默认 `fast` 写法下实验写法不可达（P0-1）；补走向删除二次确认/撤销（P0-2）；补齐聊天导入 UI、可回导导出、整库备份/恢复与三模式统一 Persona 入口。
2. **P1（概念瘦身、记忆认知补强与 UI 防呆）**：
   - **概念减负**：从 `Lore.tsx` 剥离生图五大块；删除 12 槽裸编辑器、空壳模型页、走向约束 placebo 控件与历史废弃死表；合并「六个文风源 → 单一权威」「四条指令通道 → 带作用域标签」「真撤回 vs 静音导演线」。
   - **记忆与防呆**：`situation.ts` 渲染双轴好感与在场者已知/未知清单（中文映射去英文 schema 键 P1-5）；修假按钮「重新整理」与百科锁定句仲裁；`scene-archive.ts` 注入元话语禁令；`npc-agenda.ts` 接通 `viewpoint` 过滤并并入 `v5` 章节清点；修完 `UI_UX_AUDIT` P1-1…P1-10（含 Editable 失焦提交冲突、沙箱放行清单确认、写作现场显示当前模型）。
3. **P2（视觉 DNA 解冻与创作者能力）**：
   - 在真实试玩重写率基线跑通后，解冻生图插件：打通 `visual_profiles` 字段锁与 `state_snapshots` 硬绑定，完成 NovelAI 实测；补齐 `SKILL.md` 导入编译器与助手 Diff 写卡工作室；合入 `UI_UX_AUDIT` P2 视觉打磨。
4. **P3（分发打包与可选舞台）**：
   - Tauri v2 轻量壳打包本地 Node sidecar（配局域网扫码）；按需增加零主模型成本的轻量「舞台模式」视图。

---

## 待人工拍板清单

以下 5 项属于产品战略与投入优先级取舍，架构师不能越权替你决定，请你逐项拍板：

### 议题 1：核心用户群与产品定位边界
- **选项 A（推荐，与 `FEATURE_AUDIT.md` 基线一致）**：**重度长线 AIRP 叙事内核优先（大型角色卡、几百到上千楼、ST 迁移用户），用“开箱示范卡 + 极简默认界面”兼容新手**。坚持 BYOK + 长剧情 + 原著同人主赛道，不追泛大众音频社交。
- **选项 B**：**彻底转向大众零门槛微剧场（方案 B 路线）**。弱化 ST 大卡与复杂状态机，主攻 5 分钟互动短剧、生活演练沙盒与 15 秒剧情切片传播。
- **选项 C**：**纯极客创作与硬核跑团工作台**。放弃新手门槛，优先把插件市场、可视化导演编排与复杂数值规则系统做到极致。

### 议题 2：多端形态与数据同步策略
- **选项 A（推荐）**：**桌面原生安装包（Tauri v2 壳 + Node sidecar）+ 局域网扫码供手机访问 + 可选个人 Docker 自托管**。零中心化服务器账单，手机端直接用浏览器/PWA 连桌面端或个人 VPS，避开移动端直跑数据库与多端离线冲突合并泥潭。
- **选项 B**：**纯本地单机多端独立运行 + 端到端加密（E2EE）WebDAV / S3 同步**。每台设备（含手机）本地存完整 SQLite 库，通过快照/操作日志同步（研发与冲突解决成本极高，且移动端需解决 Node/SQLite 原生移植）。
- **选项 C**：**官方托管轻云端同步服务（中心化账号 + 加密云备份）**。体验最丝滑，但立刻引入服务器持续运维账单、合规与中心化信任成本。

### 议题 3：ST「原样模式」的世界书完整激活范围（对应 `HUMAN-22`）
- **选项 A（推荐）**：**接通已写完的 `st-content` 完整酒馆激活引擎（1,269 行）到「原样模式」**（支持次关键词逻辑、概率、`sticky/cooldown/delay`、深度注入），但默认故事走「优化模式」，且当原样模式深度注入击穿前缀缓存时在检视器显式告警。
- **选项 B**：**冻结「原样模式」在现有轻量能力（仅常驻标记 + 主关键词）**，不接入完整 ST 定时与递归激活语义，节省运行时接线与长尾回归维护成本。

### 议题 4：生图与视觉沉浸感（qoder「冻结剥离」vs 外部蓝图「视觉 DNA 支柱」）的投入节奏
- **选项 A（推荐）**：**先隔离冻结生图 UI（清出设定页、降为默认关闭的可选插件），集中打穿 P0/P1 核心叙事闭环（swipe、玩家锁、缓存、/trace、导入备份、真实试玩重写率基线），再解冻推进状态机硬绑定视觉 DNA（含 NovelAI 实测）与轻量舞台模式**。
- **选项 B**：**直接永久砍掉原生生图全链路**，把 `packages/core/src/images/` 剥离为外部社区插件仓库，Dramaticer 本体专注做最极致的纯文字叙事引擎。
- **选项 C**：**不等核心评测，与 P0 同步推进状态机绑定视觉 DNA + 视觉小说舞台模式（立绘/背景/BGM）**，先做出肉眼可见的视听代差以吸引社区种子用户。

### 议题 5：模型算力供给策略
- **选项 A（推荐）**：**纯 BYOK（支持所有 OpenAI 兼容端点、Google/Vertex 及用户本机 Ollama / LM Studio）**。安装包体积极小，软件零算力负担，后台结算可由玩家自由指向廉价 Flash 中转或本机 Ollama。
- **选项 B**：**BYOK + 应用内一键下载并托管端侧小模型（专供后台 `scene_log` 结算与本地 embedding）**。减少玩家配置第二条后台渠道的门槛，但大幅增加跨平台 GPU/NPU 驱动适配与模型分发运维复杂度。
