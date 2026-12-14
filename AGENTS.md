# AGENTS.md：Dramaticer 开发规则

Dramaticer 是新一代 AI 角色扮演（AIRP）的叙事运行时：把故事当作有结构的系统来运行，程序管事实与调度，模型管文笔与意图。记忆管过去，导演管未来。现有生态的角色卡、世界书与预设可以导入，但兼容只是入口，不是地基（I15）。

## 文档地图（按需读取）

| 文件 | 作用 | 什么时候读 |
|---|---|---|
| `docs/dev/HANDOFF.md` | 上一个会话的交接（≤ 40 行） | **每次开始** |
| `GLOSSARY.md` | 命名表：界面、文档与工单只用这里的名字 | 写界面文字或文档前 |
| `docs/synthesis/02_architecture_v2_spec.md` | 演进架构总案（v4.0 Cordis 微内核）、分层归属表与 G1–G10 门禁 | 架构、分层、扩展点或门禁任务 |
| `docs/DESIGN.md` | 产品理念与核心原则（与 v4.0 总案在架构细节冲突时以后者为准；`docs/proposals/` 仅作背景） | 查产品设计与原则时 |
| `docs/agents/governance.md` | 架构降熵规程：SSOT、Deletion Test 与闭环重构六步 | 重构、清理平行实现、解耦或新增抽象前 |
| `.agents/skills/deep-change-craft/SKILL.md` | 无法程序强制的工程判断：兄弟模式排查、深模块边界、红相测试与 I6/I7/I9/I11/I13 叙事审查 | 非平凡修 Bug、API/模块重构或改动叙事/界面语义前 |
| `docs/dev/NOTES.md` | 按模块整理的注意事项 | 动到对应模块时搜索 |
| `.scratch/README.md`、`docs/agents/issue-tracker.md` | 本地规格与工单总览及流转约定 | 仅在执行 `.scratch/` 工单时 |
| `docs/dev/HUMAN.md`、`docs/dev/INBOX.md` | 需要人类拍板的阻塞项 / 需求入口 | 遇阻塞决策或分拣需求时 |

> 不通读历史归档文件（`docs/dev/TASKS.md`、`TASKS-archive.md`、`DECISIONS.md`、`LOG.md`、`docs/dev/reports/`），查旧决定用搜索。大文件用脚本或分段读取，不整读进上下文。

## 工作方式与验证

- **开始**：读 `docs/dev/HANDOFF.md` 与 `git status`，先核对现状直接复用不重写。同一工作区同时只允许一个 agent 写文件；并行开发用隔离 Git worktree。
- **根因优先与模式收口**：先复现再追问根因，判断触发状态合法性再决定修产生源头还是消费端；避免用 guard/重试/吞错掩盖缺陷，**同步排查同类兄弟调用点并收口到单一权威实现（Deletion Test）**。不确定外部库 API 时先查 `node_modules` 类型定义或写最小 spike。
- **机器验证与红绿闭环**（能由机器判定的约束优先下沉到类型、Biome、`scripts/check-invariants.mjs`、契约测试或 TLA+，不再继续堆叠文字规则；未真实跑过并通过不宣称完成）：
  - **高信噪比测试与红相校验**：优先公共端口集成/契约/快照/E2E（`pnpm e2e` / `.agents/skills/verify-dramaticer/`），涉及解析、宏/正则、台账 diff（I5）或双实现等价校验时按需用属性/差分测试；**新增回归或门禁测试须先复现失败（红相）或做变异校验，避免假绿**。
  - **关键协议形式化验证**：改动后台重放、并发互斥、台账锁核心文件时，须按 `.agents/skills/verify-replay-protocol/` 运行 TLA+/TLC 模型检验与实码对应校验。
  - **运行时防护与收尾门禁**：在 I4/I12/I17/I18 关键边界保留显式运行时断言并将决策/超时/降级写入 `Trace`；结束前跑 `pnpm check`（`invariants`、`typecheck`、`lint`、`test`；根目录有未跟踪临时文件时用 `pnpm exec biome check packages/ .agents/ apps/`），涉及 UI 链路补跑 `pnpm e2e` 或 `verify-dramaticer`，涉及评测基线按需跑 `pnpm test:eval`。
- **收尾与提交**：重写 `docs/dev/HANDOFF.md`（≤ 40 行，机器门禁强制）；仅执行 `.scratch/` 工单时更新工单状态与 `## Comments`。验证全绿后精准提交并自动推送：严禁 `git add -A` 或 `git add .`，只逐个 `git add` 本次改动文件，commit 后默认自动 `git push` 到当前远端分支（如远端拒绝或冲突须立即停止并报告，禁止强推）。无人值守循环仅在运行 `tools/devloop/devloop.ps1` 时额外遵循 `tools/devloop/session-prompt.md`。

## 技术栈与包边界

- **技术栈**：TypeScript strict，ESM，Node ≥ 22.19，pnpm workspace，vitest，biome，SQLite（默认 `better-sqlite3` + `sqlite-vec`，Android 或 `DRAMATICER_SQLITE_DRIVER=node` 自动回退 `node:sqlite`）。新增外部依赖须在 `docs/dev/DEPENDENCIES.md` 登记（I3）。
- **核心边界**（工作区包清单见 `pnpm-workspace.yaml`；重构或新增抽象前先读 `docs/agents/governance.md`）：
  - `packages/core`：纯叙事微内核，**零 ST 概念、不依赖任何其他工作区包（I1/I15）**，严守单向无环分层（G1/G2）。
  - `packages/protocol`：`server` 与 `web` 共用跨端 DTO/事件契约唯一权威源（G9）；`web` 不引入 `@dramaticer/core` 运行时值，不在界面层编造业务逻辑。
  - `packages/st-compat`：ST 全生态兼容插件群（仅单向依赖 `core`）；`canon` / `visual-stage` / `eval` 保持独立包边界；`apps/desktop`（Tauri v2）/ `apps/android` 为跨端外壳。
- **测试、隐私与风格**：单元测试仅用合成 fixture（`packages/*/test/fixtures/`），离线且禁私有数据（I10）；真实 LLM 测试放 `*.live.test.ts` 默认跳过（I14）；`eval-private/`、`data/`、`.env` 严禁进入测试、提交、文档或日志（I2）。代码标识符英文、文档中文，注释只写「为什么」，不留敷衍 TODO。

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

### 工程规则与机器强制对照表

| 规则 / 禁区 | 强制层级与执行器 |
|---|---|
| `core` DAG 与层序、`store/` 零反引、`CompiledTurnIR` 单一出口、`protocol` 唯一 DTO 源、D2 `features\|lib ↛ shell` | 架构 + `scripts/check-invariants.mjs`（`G1/G2/G4/G7/G9/D2`） |
| 文件体积/碎片命名/类型逃逸棘轮（源码与测试） | `check-invariants.mjs`（`G3`）+ `scripts/check-agent-hygiene.mjs`（`AGY`） |
| `StoryStore` 仓储委托、类型签名与读缓存/写失效表对齐 | 架构 + TypeScript 编译期（`STORY_STORE_DELEGATES` 单一源 `as const satisfies`） |
| 服务端路由保真 409（CAS/重放冲突）且禁 `instanceof ReplayConflictError/CasConflictError` | 架构（`routes-common.ts` `toBadRequest`）+ `AGY` + 行为测试 |
| 故事并发四态互斥（回合 / 重放 / 选区改写 / 独占锁），路由禁手写局部判忙 | 架构（`TurnCoordinator` 单一判忙与互斥）+ `AGY` + `verify-replay-protocol`（TLC + `repro-findings.mjs`） |
| `NEXT_TESTIDS` 交互地标单一源，禁硬编码 `next-*` 与 Skill 漂移 | 架构（`packages/web/src/lib/testids.ts` 中性层）+ `AGY` |
| Web 测试统一复用 `helpers/mini-dom.ts`（`miniDomDupes = 0`），测试 `rmSync` 必带 `maxRetries` | 架构 + `AGY` |
| 前端零新增静默 `.catch(() => {})`、移动端长按配对 `onTouchCancel`、ST prompt 正则角色穷尽与附件保留 | `AGY` |
| `HANDOFF.md ≤ 40 行`、禁 `git add -A/.`、CI 完整历史与体积预算 | `AGY` + `.github/workflows/check.yml` + `packages/web/scripts/budget.mjs` |
| 提交纪律：每条提交披露 `验证:` 与 `未验证:`，`fix` 提交附 `红相:`，改 `src`/`apps` 必伴随测试或写 `无测试改动: <原因>` | `scripts/check-commit-discipline.mjs`（`pnpm run commits`，已并入 `pnpm check`） |

## 改动纪律（机器优先）

- **提交披露**（`pnpm run commits` 机器强制）：每条提交信息必须含 `验证:`（实际跑过的命令）与 `未验证:`（没有就写 `无`）；`fix` 类提交必须含 `红相:`（在旧代码上失败的那条测试）；改动 `packages/*/src/**` 或 `apps/**` 必须伴随测试改动，或写 `无测试改动: <原因>`。
- **先复现再修**：用户报的问题先按原样复现（真实入口 + 真实输入），确认现象与根因后再动代码；复现不了就先说明，不要凭猜测改。
- **每晚复盘**：复盘当天提交与返工原因；结论优先落成类型 / Lint / 测试，只有机器判不了的才写进 `docs/dev/RULES.md`，且改代码前先读该文件。

## 设计变更与本文件维护

- 发现设计行不通或需要突破某条不变量时，不要自行绕过或悄悄缩扩范围：涉及架构、不变量或对外格式变更的，在 `docs/dev/DECISIONS.md` 末尾追加一条 ≤ 10 行 ADR 并同步更新对应文档；改变产品目标、里程碑或存在破坏性迁移的，写进 `docs/dev/HUMAN.md` 请人类确认。
- 可根据架构、目录或验证工具链的实质演进同步精简与更新本文件，但**未经人类明确确认不得弱化设计不变量或机器门禁**。
