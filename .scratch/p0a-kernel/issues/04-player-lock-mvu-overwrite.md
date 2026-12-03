# 04：玩家锁硬守卫 + `mvu.*` 写域隔离 + 后台字段全量覆写 + G5 门禁

**What to build:** 修复 `settle.ts`、`PendingLedgerView` 与 `routes-sandbox.ts` 三处玩家锁及写域绕过漏洞，确立唯一受守结算网关与四级仲裁：
1. **统一受守结算网关 + 玩家锁硬守卫 + 四级静态优先级**：在 `packages/core/src/ledger/` 建立唯一受守落盘网关，将 `settle.ts`（`planFloor` 等）、`scene-log.ts`、`PendingLedgerView.commit()`（`ledger/pending.ts:151-152`）及 `packages/server/src/routes-sandbox.ts:272-301` **全部收口至此网关**（立即删除 `routes-sandbox.ts` 把沙箱 `writeState` 伪造为 `source: "player"` 的漏洞）；落盘前强制加载当前分支祖先路径全部生效的 `player_edits` 锁定路径集合，落实四级优先级：`1. 祖先路径玩家锁 > 2. 本轮玩家手动编辑 > 3. 确定性规则扩展（MVU/TRPG） > 4. 后台 LLM 结算器`。锁定采用**路径前缀含子树否决**（锁 `character.林雪` 拦截其下全部字段，锁 `character.林雪.outfit` 仅拦截 `outfit` 而放行 `injuries`），命中锁定时拒绝直写并写入 `memory_rejections` / Trace。
2. **领域中性的插件写域隔离（硬锁 `st-mvu` / 沙箱仅写 `mvu.*`）**：核心网关支持通用 `allowedPrefixes?: readonly string[]` 约束（零 ST 概念，严守 I1/I15）；`packages/st-compat` 为 `st-mvu` 与 ST 卡片沙箱渲染器声明 `allowedPrefixes: ["mvu"]`，**严禁覆写原生 `character.*` / `scene.*`**；原生读取 MVU 变量保持单向只读映射。
3. **同步扩展 `ledger/schema.ts` + 后台字段级全量覆写契约（仅限后台结算模型，绝不约束主模型 I13）**：扩展 `packages/core/src/ledger/schema.ts`（`validateCharacter` 与 `LEDGER_PATH_GUIDE`）以合法支持 `character.<id>.injuries` 字符串数组或 `injuries.<slug>` 稳定键字典（以及 `mood`/`posture`）；收紧 `scene-log.ts` 与 `settle.ts` 后台提示词与校验，对易变角色状态域（`location`/`outfit`/`injuries`/`status`/`posture`/`mood`）要求后台模型输出变化字段的完整新值（禁止旧式碎片拼接），确定性结算器比对新旧快照自动生成叶字段 `op: "set" | "delete"` 落盘（数组按整字段锁，单条独立锁改用 `injuries.<slug>`）。
4. **上线 G5 公共端口行为契约测试**：编写重构存活的公共端口测试，覆盖锁定、优先级、全通道（含 `PendingLedgerView` 与 `routes-sandbox`）写域隔离与 `UnitOfWork` 原子回滚。

**Blocked by:** p0a-kernel/02

**Status:** done

- [x] 玩家锁定任意状态路径后，连续 5 楼 `settle`、`scene_log`、`PendingLedgerView` 与沙箱 `writeState` 对该路径及其子树的覆盖次数 = 0，被拒条目完整记入 `memory_rejections` 与 Trace
- [x] `routes-sandbox.ts` 不再伪造 `source: "player"`；沙箱或 `st-mvu` 试图写入非 `mvu.*` 路径（如 `character.林雪.outfit`）被统一结算网关硬拒绝并写入 Trace，写 `mvu.*` 路径且未锁时正常生效
- [x] `packages/core/src/ledger/schema.ts` 与 `LEDGER_PATH_GUIDE` 合法支持 `injuries` / `injuries.<slug>` / `mood` / `posture`；G5 组合场景测试全绿：锁 `character.林雪.outfit` + 不锁 `character.林雪.injuries` + 同楼规则扩展与后台结算同时提议修改两者 → `outfit` 0 覆盖、`injuries` 按优先级正常落盘、Trace 记录拒收原因
- [x] 后台 `scene_log` 输出易变字段新完整值时，结算器自动与旧快照 diff 写入精准 `state_diffs`，旧伤/旧衣着不叠罗汉；前台主模型（快速写法）协议不受任何结构化输出强制（I13）
- [x] `pnpm check` 全绿通过（含 `scripts/gate-baseline.json` 重锁：310 测试文件，2,633 unit passed）

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.2、§3(G5)

## Comments
可与 `p0a-kernel/03`、`p0a-kernel/05` 在独立 Git worktree 并行开发。
完成：2026-12-03 落地 `ledger/gateway.ts` 统一受守结算网关（祖先玩家锁前缀守卫、四级静态优先级、领域中性 `allowedPrefixes` 写域隔离、易变字段全量覆写差分器），全量收口 `settle.ts`/`scene-log.ts`/`pending.ts`/`routes-sandbox.ts`（消除 `source: "player"` 伪造），在 `st-compat` 声明 `mvu` 写域，扩展 `ledger/schema.ts` 与 `LEDGER_PATH_GUIDE`，并补齐 G5 公共端口契约测试。
