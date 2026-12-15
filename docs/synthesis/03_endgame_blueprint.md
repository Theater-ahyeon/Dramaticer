# Dramaticer 终局蓝图（SSOT）

> 日期：2026-12-14  
> 范围：只汇总本仓库已冻结的终态边界、WS-K1 至 WS-K5 目标与外部验收门槛。实现状态以最新测试与提交为准；本文件不复制外部报告，不引入私有数据。

## 1. 权威来源与优先级

1. 具体架构裁决：`docs/dev/DECISIONS.md` 的 ADR-0177、ADR-0178 与 ADR-0180–ADR-0192。
2. 架构合成：`docs/synthesis/01_adr_decisions.md` 的运行时、双轨流水线、状态机、记忆、Agent 与视觉兼容裁决；`docs/synthesis/02_architecture_v2_spec.md` 的分层 DAG、不变量与 G1–G10 门禁。
3. 存储终态实施口径：`docs/dev/reports/core-terminal-k1-plan.md` 的 WS-0 冻结项、K1-A/K1-B/K1-C 与 DoD#1/DoD#2 指标。
4. 真实评测门槛：`docs/dev/R6-PREREG.md` 与 `docs/dev/reports/live-gate-a-runbook.md`。

## 2. 已冻结的终态边界

### 2.1 运行时与产品边界

- 运行内核保持 TypeScript + Node ≥ 22.19 + 单文件 SQLite，不重写为 Rust，不转向纯浏览器端侧运行时，不引入 Kuzu 第二数据库；桌面分发采用 Tauri v2 轻量壳 + Node Sidecar。依据：`docs/synthesis/01_adr_decisions.md:37-44`。
- 前台正文与后台记账分离，回合内不做前置辅助模型调用；冷前缀只追加，动态设定进入热尾缀。依据：`docs/synthesis/01_adr_decisions.md:88-94`。
- 核心保持零 ST 概念、零其他工作区包依赖；`nodes.raw` 永不修改，状态存差量，写法只能手动切换，单元测试离线且不用私有数据。依据：`docs/synthesis/02_architecture_v2_spec.md:74-78`。

### 2.2 存储与协议边界

- 存储终态由 `CoreDb`、同步 `UnitOfWork` 与七个域仓储承接；V1 核心表固定 24 张，派生表不占核心表名额，终态上限 26 张。依据：`docs/dev/DECISIONS.md:2762-2789`、`docs/dev/reports/core-terminal-k1-plan.md:310-326`。
- 运行时迁移只有一个文件、一个版本，新库 `user_version=1`；v1–v109 旧库只由离线迁移器处理，源库只读、输出必须为新文件。依据：`docs/dev/DECISIONS.md:2790-2800`、`docs/dev/DECISIONS.md:2843-2847`。
- 跨端 DTO 只由 `@dramaticer/protocol` 拥有；三个内部文件名收敛为 `sandbox-surface.ts`、`mcp-capabilities.ts`、`sync-engine.ts`，包根导出名保持不变。依据：`docs/dev/DECISIONS.md:2817-2821`、`docs/synthesis/02_architecture_v2_spec.md:269`。
- 楼层不可变、玩家锁、CAS、受守台账写入、沙箱权限与 CSP/SSRF 边界继续由 G5、G6、G9、G10 机器门禁守护。依据：`docs/synthesis/02_architecture_v2_spec.md:257-270`。

### 2.3 `chat/` 终态归属

- `domain` 承接 `mode/profile/draft/notes`；`llm` 承接 `tool-protocol`；`world` 承接克隆、分叉、群聊、认知与 lore 等模块；`director` 承接导演撤销与规划回合。
- `compiler` 承接上下文、历史、槽位、模板、缓存与回合编译；`runtime` 承接纠错、深回合、执行器、指导、 impersonate 与回合生命周期；`storage` 不承接 `chat/` 文件。
- `chat/index.ts` 在 WS-K5 删除；包根现有符号保持兼容。依据：`docs/dev/DECISIONS.md:2831-2838`。

### 2.4 隔离方案

- 当前 EJS 与正则隔离以 QuickJS-WASM + re2js 为准，安全边界由进程内 QuickJS 上下文、ticks、超时、内存与栈上限承担；`idleMs` 与 `maxIdleWorkers` 仅为兼容字段。依据：`docs/dev/DECISIONS.md:2866-2873`。

## 3. WS-K1 至 WS-K5 目标

| 阶段 | 已冻结目标 | 验收口径 |
|---|---|---|
| **WS-K1** | 完成 `store/` 与 `retrieval/` 向 `storage/` 的收敛；`CoreDb` 组合根、七仓储、V1 24 表、唯一 V1 迁移、三个合成旧库离线迁移与字节级等价；协议文件重命名；迁移调用方并删除旧代理。 | K1-A/K1-B/K1-C 分阶段验收；不得把 K1 完成报告成终态完成。依据：`docs/dev/reports/core-terminal-k1-plan.md:310-326,418-530`、`docs/dev/DECISIONS.md:2849-2855`。 |
| **WS-K2–WS-K4** | 共同处理 `chat/`、LLM、world、director、compiler、runtime 等剩余模块，按 ADR-0188 归入 `domain/llm/world/director/compiler/runtime`，保持包根符号兼容并逐步移除旧路径。 | 当前库内没有逐张定义 WS-K2、WS-K3、WS-K4 的文件归属与顺序；执行前必须补冻结，不得从本蓝图推断新增切片。依据：`docs/dev/reports/core-terminal-k1-plan.md:555,609`、`docs/dev/DECISIONS.md:2831-2838`。 |
| **WS-K5** | 删除 `chat/` 与 `chat/index.ts`，同步架构归属表、活线门禁、测试路径与包根出口；清空旧大文件清单。 | `core/src ≤45,000` 行、核心表 `≤26`、全部 core 源码 `≤600` 行且旧文件清单为空。依据：`docs/dev/DECISIONS.md:2823-2829,2849-2855`、`docs/dev/reports/core-terminal-k1-plan.md:544-555`。 |

## 4. 外部验收门槛

### 4.1 Live Gate A

- 正式运行前必须补齐源数据库、30 条玩家消息、F0 配对与标注；当前交接记录仍将这些列为缺口。依据：`docs/dev/HANDOFF.md:23`、`docs/dev/reports/live-gate-a-runbook.md:9-15`。
- G0 先检验裁判有效性，S-K1 使用 `turn-mode-compare` 对快速、规划、深度三种写法生成矛盾探针与盲评结果。依据：`docs/dev/reports/live-gate-a-runbook.md:3-7`。

### 4.2 R6 整批真实运行

- 耗额度的 R6 整批对比排在 W1–W4 之后，避免对即将改写的运行时做门槛评测。依据：`docs/dev/DECISIONS.md:2242`。
- R6 v2 在运行前冻结 G0–G6 门槛、样本量、模型别名、种子与失败口径；G0 未通过或样本不足时，G1 与 G5 记为仪器无效。依据：`docs/dev/R6-PREREG.md:1-7,53-83`。

### 4.3 发行与端到端验收

- P3 发行硬门槛为裸机双击 1 分钟零命令行开玩，以及局域网 Token 配对安全验收通过。依据：`docs/synthesis/02_architecture_v2_spec.md:284`。
- Playwright 端到端具体用例数待 W1-5 实测后回填，当前 README 不沿用历史数字。依据：`README.md:358`。

## 5. 执行约束

- 任何阶段都不得削弱 I1–I18 与 G1–G10；新增跨端 DTO 必须进入 `protocol`，新增存储写入必须保持单事务与不可变楼层边界。
- K1 的存储完成、WS-K5 的结构终态、Live Gate A 与 R6 的真实效果是四种不同验收状态，必须分别记录。
