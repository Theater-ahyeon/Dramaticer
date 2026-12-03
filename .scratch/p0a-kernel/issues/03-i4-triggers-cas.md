# 03：数据库级 I4 双 Trigger + `nodes` CAS 乐观锁 + G6 门禁

**What to build:** 从数据库引擎与并发协议两层彻底锁死楼层不可变性（I4）与分支一致性：
1. **SQLite 引擎级 I4 双 Trigger**：新增幂等数据库迁移——① `BEFORE UPDATE OF raw ON nodes` 触发直接 `RAISE(ABORT, 'I4 violation: nodes.raw is immutable')`；② `BEFORE DELETE ON nodes` 仅在整故事级联删除（所属 `stories` 行不存在或显式删除整故事流程）时放行，拦截一切单节点 `DELETE + INSERT` 绕过；同时为 `stories` 表新增单调递增 `head_revision` 列。
2. **`nodes` CAS 乐观锁与过期后台任务丢弃**：`NodesPort` 与 `StoryStore` 的 `appendNode` / `setHead` / `swipeNode` / 编辑接口支持并强制校验 `expectedHeadId`（或 `expectedRevision`），冲突抛出标准 CAS 冲突错误；`packages/protocol` 定义标准 `409 Conflict` 负载，`packages/server` 写楼/切分支/swipe/编辑路由统一返回 `409`；后台队列入队记录 `anchorNodeId + storyRevision`，写回前校验路径/版本仍有效，过期自动标 `stale` 丢弃。
3. **上线 G6 门禁**：在 `scripts/check-invariants.mjs` + 契约测试中校验——① `NodesPort` 公开签名不含任何更新 `raw` 方法；② SQL 归一化扫描禁止 `UPDATE ... nodes` 与 `INSERT OR REPLACE INTO nodes`；③ **全迁移链跑完后从 `sqlite_master` 断言两道 I4 Trigger 依然存在**（防表结构重建静默丢 Trigger）；④ 补齐 I17 插件热路径超时跳过写 Trace 的契约测试。

**Blocked by:** p0a-kernel/02

**Status:** ready-for-agent

- [ ] SQLite 原生执行 `UPDATE nodes SET raw = ...` 与单节点 `DELETE FROM nodes WHERE id = ...` 均被 Trigger 中止并报错；删除整个 story 时级联清理正常通过
- [ ] 全迁移链（含合成旧版数据库升级场景）执行完毕后，`sqlite_master` 断言两道 I4 Trigger 均存在
- [ ] 并发写入携带过期 `expectedHeadId` 或 `expectedRevision` 时，核心端口抛 CAS 冲突、HTTP 路由返回 `409` 且不污染当前分支；在途旧分支后台任务写回被自动标 `stale` 丢弃
- [ ] G6 门禁接入 `pnpm check` 并通过；相关 server/web E2E 通过（动到 web 发送参数时同步更新 `client.ts`）

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.1、§3(G6)

## Comments
可与 `p0a-kernel/04`、`p0a-kernel/05` 在独立 Git worktree 并行开发。
