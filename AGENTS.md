# AGENTS.md：Dramaticer 开发规则

Dramaticer 是新一代 AI 角色扮演（AIRP）的叙事运行时：把故事当作有结构的系统来运行，程序管事实与调度，模型管文笔与意图。记忆管过去，导演管未来。现有生态的角色卡、世界书与预设可以导入，但兼容只是入口，不是地基（I15）。

## 文档地图（按需读取）

| 文件 | 作用 | 什么时候读 |
|---|---|---|
| `docs/dev/HANDOFF.md` | 上一个会话的交接（≤ 40 行） | **每次开始** |
| `GLOSSARY.md` | 命名表：界面、文档与工单只用这里的名字 | 写界面文字或文档前 |
| `docs/synthesis/02_architecture_v2_spec.md` | 演进架构总案（v4.0 Cordis 微内核）、分层归属表与 G1–G10 门禁 | 架构、分层、扩展点或门禁任务 |
| `docs/DESIGN.md` | 产品理念与核心原则（与 v4.0 总案在架构细节冲突时以后者为准；`docs/proposals/` 仅作背景） | 查产品设计与原则时 |
| `docs/agents/governance.md` | 架构降熵规程：七大工程属性、Deletion Test、12 维度检查与闭环重构 | 重构、清理平行实现、解耦或新增抽象前 |
| `docs/dev/NOTES.md` | 按模块整理的注意事项 | 动到对应模块时搜索 |
| `.scratch/README.md`、`docs/agents/issue-tracker.md` | 本地规格与工单总览及流转约定 | 仅在执行 `.scratch/` 工单时 |
| `docs/dev/HUMAN.md`、`docs/dev/INBOX.md` | 需要人类拍板的阻塞项 / 需求入口 | 遇阻塞决策或分拣需求时 |

> 不通读历史归档文件（`docs/dev/TASKS.md`、`TASKS-archive.md`、`DECISIONS.md`、`LOG.md`、`docs/dev/reports/`），查旧决定用搜索。大文件用脚本或分段读取，不整读进上下文。

## 工作方式与验证

- **开始**：读 `docs/dev/HANDOFF.md` 并查看 `git status`。先核对代码现状，已实现部分直接复用不重写。同一工作区同一时间只允许一个 agent 写文件；多 agent 并行须使用隔离 Git worktree。
- **排障与实现（根因优先）**：先复现再追问根因，确认触发状态是否合法再决定修消费端还是修产生源头，避免用 guard/重试/吞错掩盖缺陷，并同步排查同类模式。不确定外部库 API 时先查 `node_modules` 类型定义或写最小 spike 验证。
- **验证分层与闭环**（能由机器判定的约束优先下沉到更低成本、更强保证的层级；没有真实跑过并通过不宣称完成）：
  - **静态分析优先**：优先用 TypeScript strict、Biome 规则与 `scripts/check-invariants.mjs`（包边界、DAG、类型逃逸等门禁）在运行前拦截缺陷；重构与功能清理时同步清除死代码、未使用导出与孤立模块。
  - **高信噪比行为测试**：优先集成测试、端到端测试（`pnpm e2e` / `.agents/skills/verify-dramaticer/`）、公共端口契约测试与快照/黄金测试（如 `CompiledTurnIR`、ST 导入/导出、迁移输出），少写强耦合内部实现的脆弱单元测试；涉及解析器、正则/宏、台账 diff 折叠（I5）或双实现等价校验（如 `better-sqlite3` vs `node:sqlite`、`st-bench` 兼容比对、重构前后替换）时，按需采用属性/模糊/基于模型/差分测试。新增回归或门禁测试须验证其确实能抓到目标缺陷（先复现失败或做针对性变异校验，避免假绿）。
  - **关键协议形式化验证**：改动后台重放、并发互斥、台账锁相关核心文件时，须按 `.agents/skills/verify-replay-protocol/` 运行 TLA+/TLC 模型检验与实码对应校验；新增同类难以靠示例穷尽并发交错的核心状态机/协议时同样按需补齐模型检验。
  - **运行时防护与可观测性**：在关键边界（原文不可变 I4、结算器校验与玩家锁 I12、沙箱权限 I18、钩子预算 I17）保留显式运行时断言与不变量检查而非静默吞错；排查非确定性或多轮调度问题优先用确定性回放/合成 fixture（如 `packages/eval` 回放基线），并确保关键决策、超时、降级与丢弃项写入 `Trace`（可在 `dramaticer explain` 与 Web Trace 查看）。
  - **封闭反馈循环与收尾门禁**：保持验证本地与 CI（`.github/workflows/check.yml`）同口径、快速且可复现；结束前跑 `pnpm check`（执行 `invariants`、`typecheck`、`lint`、`test`；若根目录存在未跟踪临时脚本，改用 `pnpm exec biome check packages/` 校验仓库代码），涉及核心 UI/交互链路时补跑 `pnpm e2e` 或 `verify-dramaticer`，涉及评测/回放基线时按需跑 `pnpm test:eval`。
  - **智能体判断兜底**：规则、技能、提示词与代码审查仅用于以上工具无法判定的架构、产品语义与风险取舍；重复出现且可机械判定的问题必须沉淀回类型、lint、`check-invariants.mjs`、契约测试或 TLA+，不再继续堆叠文字规则。
- **收尾**：重写 `docs/dev/HANDOFF.md`（≤ 40 行：做了什么、下一步、眼下要注意；长期注意事项写进 `docs/dev/NOTES.md`）。仅在执行 `.scratch/` 工单时更新工单状态与 `## Comments`。验证全绿后可按任务/分片自动精准提交：严禁使用 `git add -A` 或 `git add .`，只逐个 `git add` 本次改动文件并生成清晰 commit；默认只 commit 不 push（push 须按用户指令执行）。
- **自动循环模式**：仅当通过 `tools/devloop/devloop.ps1` 运行无人值守循环时，额外遵循 `tools/devloop/session-prompt.md` 中的工单轮询、`.devloop/result.json` 与长任务协议。

## 技术栈与包边界

- **技术栈**：TypeScript strict，ESM，Node ≥ 22.19，pnpm workspace，vitest，biome，SQLite（默认 `better-sqlite3` + `sqlite-vec`，Android 或 `DRAMATICER_SQLITE_DRIVER=node` 自动回退 `node:sqlite`）。新增外部依赖须在 `docs/dev/DEPENDENCIES.md` 登记（I3）。
- **包与端边界**（重构、解耦或新增抽象前先读 `docs/agents/governance.md`）：
  - `packages/core`：纯叙事微内核（楼层树、存储端口、台账、记忆、走向、上下文编译、LLM、Cordis 插件内核）。**零 ST 概念、不依赖任何其他工作区包（I1、I15）**，严守单向无环分层（G1/G2）。
  - `packages/protocol`：`server` 与 `web` 共用跨端 DTO 与事件契约的唯一权威源（G9）。
  - `packages/st-compat`：ST 全生态兼容插件群（可依赖 `core`，反向禁止）。
  - `packages/canon` / `packages/visual-stage` / `packages/eval`：原著游标、视觉舞台、离线评测独立包。
  - `packages/server` / `packages/web`：本地服务与前端展现层；不绕过 `protocol` 手写平行 DTO，不在界面层编造业务逻辑。
  - `apps/desktop`（Tauri v2 + Node Sidecar）/ `apps/android`（内置 Node 离线 APK）：跨端发行外壳。
- **测试、隐私与风格**：单元测试只用合成 fixture（`packages/*/test/fixtures/`），离线运行且禁用私有数据（I10）；需真实 LLM 的测试放进 `*.live.test.ts` 默认跳过，不擅自消耗用户额度（I14）。`eval-private/`、`data/`、`.env` 严禁进入测试数据、提交、文档或日志（I2）。代码标识符用英文、文档用中文，注释只写「为什么」，不留敷衍 TODO。

## 设计不变量

以下不变量来自设计与架构总案，标 🔒 的由 `scripts/check-invariants.mjs`（含 `G1–G10` 架构棘轮）在门禁中机器强制检查，其余在评审与测试中把关。

| # | 不变量 | 检查方式 |
|---|---|---|
| I1 / I15 | **兼容只是入口，不是地基**：`core` 不依赖任何其他工作区包且不出现 ST 概念；ST 语义只在 `st-compat` 实现，不为兼容修改 `core` 数据模型与不变量 | 🔒（I1/I15） |
| I2 | 私有数据（`eval-private/`、`data/`、`.env`）绝不被 git 跟踪；仓库代码不出现指向本机私有数据的绝对路径 | 🔒（I2） |
| I3 | 每个外部依赖（含 devDependencies）均须在 `docs/dev/DEPENDENCIES.md` 登记 | 🔒（I3） |
| I4 / I16 | **楼层原文不可修改**：存储层与插件均无更新/删除 `raw` 的接口；swipe、重写与编辑都是新建节点 | 🔒（G6）+ 测试 |
| I5 | 状态按楼层存 diff，不存快照；快照只是计算缓存 | 审查 |
| I6 | 三种写法（快速、规划、深度，见 `GLOSSARY.md`）只能由玩家手动切换，程序不自动切换；抽取、结算、摘要全部放后台 | 🔒（G8）+ 审查 |
| I7 | 不做多 agent 之间的来回讨论；允许程序规定顺序且有上限的固定阶段（写入 Trace）；后台检查不阻塞正文显示 | 审查 |
| I8 | 显示、prompt、记忆三种视图均从原文派生；正则和渲染不修改原文 | 审查 |
| I9 | 推进方向由程序从剧情走向（或原著窗口）取出供玩家点选，可由后台预生成；导演只给建议，模型可不采纳 | 审查 |
| I10 / I14 | 单元测试不访问网络、不使用私有数据；不擅自消耗用户真实 LLM 额度（真实调用放 `*.live.test.ts` 默认跳过） | 🔒（I10）+ 审查 |
| I11 | 能放到间隙（回复落定后到下次输入前）做的工作不放进回合内（深度写法下模型主动调研除外）；间隙后台调用默认受每楼预算约束（默认 `lean` 档平均 ≤ 2 次，导入与插图豁免；仅在玩家手动开启 `RuntimeComputeProfile` 高配档时按所选档位放宽），预跑仅针对推进 | 审查 |
| I12 / I16 | 台账是唯一结构化视图，写入须有原文出处；所有写入（模型、后台、插件）均须经结算器校验与修复，且不得覆盖玩家锁定项 | 🔒（G5）+ 审查 |
| I13 | 尊重模型能动性：快速写法不强制工具调用或固定结构；规划/深度写法下模型直接输出仍被接住成为楼层；提示词不下剧本式命令 | 审查 |
| I17 | 回合内插件钩子有时间预算，超时跳过并写入 Trace，可在 `dramaticer explain` 查看 | 审查 |
| I18 | 代码插件权限必须声明并在安装时展示；沙箱高权限能力默认关闭，未声明调用直接拒绝并记录 | 🔒（G10）+ 审查 |

> 门禁还覆盖 `G1`（core DAG 与层序）、`G2`（`store/` 零反引）、`G3`（文件体积/碎片命名/类型逃逸棘轮）、`G4`（`CompiledTurnIR` 单一出口与冷前缀顺序）、`G7`（零重排与 SW MIME 校验）、`G9`（`protocol` 契约唯一源），详见 `docs/synthesis/02_architecture_v2_spec.md`。

## 设计变更与本文件维护

- 发现设计行不通或需要突破某条不变量时，不要自行绕过或悄悄缩扩范围：涉及架构、不变量或对外格式变更的，在 `docs/dev/DECISIONS.md` 末尾追加一条 ≤ 10 行 ADR 并同步更新对应文档；改变产品目标、里程碑或存在破坏性迁移的，写进 `docs/dev/HUMAN.md` 请人类确认。
- 可根据架构、目录或验证工具链的实质演进同步精简与更新本文件，但**未经人类明确确认不得弱化设计不变量或机器门禁**。
