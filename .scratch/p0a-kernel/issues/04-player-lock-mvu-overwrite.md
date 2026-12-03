# 04：玩家锁硬守卫 + `mvu.*` 写域隔离 + 后台字段全量覆写 + G5 门禁

**What to build:** 修复 `settle.ts` 玩家锁承诺违约漏洞，确立唯一结算器的写域隔离与四级仲裁：
1. **修复玩家锁漏洞 + 四级静态优先级**：改造 `packages/core/src/ledger/settle.ts`（`planFloor` 等全部结算落盘入口），落盘前必须加载当前分支祖先路径全部生效的 `player_edits` 锁定路径集合；落实四级优先级：`1. 祖先路径玩家锁 > 2. 本轮玩家手动编辑 > 3. 确定性规则扩展（MVU/TRPG） > 4. 后台 LLM 结算器`。锁定采用**路径前缀含子树否决**（锁 `character.林雪` 拦截其下全部字段，锁 `character.林雪.outfit` 仅拦截 `outfit` 而放行 `injuries`），命中锁定时拒绝直写并写入 `memory_rejections` / Trace。
2. **`st-mvu` 写域硬隔离**：在 `packages/st-compat/src/st-mvu/` 与核心结算器校验中硬锁 `mvu` 来源写入**只能落入 `mvu.*` 命名空间**，严禁覆写原生 `character.*` / `scene.*`；原生读取 MVU 变量保持单向只读映射。
3. **后台字段级全量覆写契约（仅限后台结算模型，绝不约束主模型 I13）**：收紧 `scene-log.ts` 与 `settle.ts` 后台提示词与校验，对易变角色状态域（`location`/`outfit`/`injuries[]`/`status`/`posture`/`mood`）要求后台模型输出变化字段的完整新值（禁止 `conditionPatch` 碎片拼接），确定性结算器比对新旧快照自动生成叶字段 `op: "set" | "delete"` 落盘（数组按整字段锁，不搞下标锁）。
4. **上线 G5 公共端口行为契约测试**：编写重构存活的公共端口测试，覆盖锁定、优先级、写域隔离与 `UnitOfWork` 原子回滚。

**Blocked by:** p0a-kernel/02

**Status:** ready-for-agent

- [ ] 玩家锁定任意状态路径后，连续 5 楼 `settle` 与 `scene_log` 后台结算对该路径及其子树的覆盖次数 = 0，被拒条目完整记入 `memory_rejections` 与 Trace
- [ ] G5 组合场景测试全绿：锁 `character.林雪.outfit` + 不锁 `character.林雪.injuries` + 同楼规则扩展与后台结算同时提议修改两者 → `outfit` 0 覆盖、`injuries` 按优先级正常落盘、Trace 记录拒收原因
- [ ] `st-mvu` 试图写入非 `mvu.*` 路径（如 `character.林雪.outfit`）被结算器硬拒绝并写入 Trace，写 `mvu.*` 路径且未锁时正常生效
- [ ] 后台 `scene_log` 输出易变字段新完整值时，结算器自动与旧快照 diff 写入精准 `state_diffs`，旧伤/旧衣着不叠罗汉；前台主模型（快速写法）协议不受任何结构化输出强制（I13）
- [ ] `pnpm check` 全绿通过

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.2、§3(G5)

## Comments
可与 `p0a-kernel/03`、`p0a-kernel/05` 在独立 Git worktree 并行开发。
