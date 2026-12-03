# 规格：内核红线止血、门禁棘轮与缓存主干（`p0a-kernel`）

> 来源：2026-12-03 人类确认冻结总案 `docs/synthesis/02_architecture_v2_spec.md`（v3.6）第 1–4 节与 `docs/agents/governance.md`。

## 目标

分两个内部波次完成 P0-a：

1. **P0-a1（工单 01–06）：先立规矩 → 底盘止血 → 主干缓存**
   - 先用自动集合子集棘轮（G1/G2/G3/G10）锁死现有依赖与代码熵基线，确保从第 2 张工单起全程在机器门禁保护下推进；
   - 外科前置最小 L0 纯契约（`domain/`）、同步防 `async` 的 `UnitOfWork` 壳与三张核心表（`nodes`、`state_diffs`、`player_edits`）的窄端口反转；
   - 压实引擎级 I4（保留现有 `nodes_immutable` + 新增无条件 `nodes_no_delete` 双 Trigger 与 `sqlite_master` 存续校验）、`nodes` CAS 乐观锁与 `reasoning_signature` 独立元数据透传；
   - 收口 `settle.ts`、`scene-log.ts`、`PendingLedgerView.commit()` 与 `routes-sandbox.ts`（停伪造 `source: "player"`）至统一受守结算网关：修复祖先 `player_edits` 锁漏洞、硬锁通用前缀写域（`mvu.*`）、扩展 `ledger/schema.ts`（支持 `injuries`/`injuries.<slug>`/`mood`/`posture`）并收紧后台 `scene_log` 字段级全量覆写；
   - 落地品牌冻结且支持有序多角色 `hotSuffix` + `assistantPrefill` 的 `CompiledTurnIR`、按思考档位自适应默认 `maxTokens`、废除 `request.rewrite`、拆除 `turn.ts:643-751` 旁路、拆分 `lore_constant`/`lore_dynamic`、节点级 prompt 视图缓存（含 `customStripTags`）与 `pack.ts` O(1) `lore_revision`/`writing_revision` 失效校验；
   - 机械化 I11 后台预算（含重试上限与豁免口径）与 I6 手动切换。
2. **P0-a2（工单 07）：双水位块状滚动预热 + 多级缓存断点**
   - 在缓存主干稳定后，落地带 `ancestor_path_hash` 校验的 70%–75% 预热 / 85%–90% 原子切换 / 95% 硬顶兜底，以及 Anthropic/Gemini 三级缓存断点与双口径缓存指标。

## 依赖拓扑（03 / 04 / 05 可三线在独立 worktree 并行）

- `01` → `02` → (`03` || `04` || `05`)
- `03`, `04` → `06`
- `05` → `07`

## 原则

- 所有契约测试（G4/G5/G6/G8）绑定**公共行为端口**而非脆弱文件路径，确保 P1-a 解耦与文件拆分时测试存活。
- 严禁在未破环的 PR 中顺手重命名或移动带环文件（防 G1 文件级环签名漂移）。
- 后台字段级全量覆写协议仅约束后台结算模型，严禁施加于前台主模型（守死 I13）。
- 变更保留存量数据前向迁移兼容性与对外契约；每张工单完成时必须实跑 `pnpm check` 通过。

## 不做

- 本目录不做前端 `swipeNode` / `/trace` / 聊天导入 UI（归下一批 `p0b-loops`）。
- 本目录不做全量 173 条子域环边清零、巨型文件拆分、目录合并、整库备份或 Persona 库（归 `p1a-decouple` / `p1b-converge`）。
