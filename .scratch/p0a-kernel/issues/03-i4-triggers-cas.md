# 03：数据库级 I4 双 Trigger + `nodes` CAS 乐观锁 + G6 门禁

**What to build:** 从数据库引擎与并发协议两层彻底锁死楼层不可变性（I4）与分支一致性：
1. **SQLite 引擎级 I4 双 Trigger**：保留并断言既有 `nodes_immutable`（`BEFORE UPDATE ON nodes`，拦截对 `nodes` 的一切 `UPDATE`）；新增幂等数据库迁移，补充**无条件 `nodes_no_delete`**（`BEFORE DELETE ON nodes` 直接 `RAISE(ABORT, 'I4 violation: nodes cannot be deleted')`，与现有 `player_edits_no_delete` 及 `archiveStory()` 软归档一致，彻底拦截 `DELETE + INSERT` 绕过）；同时为 `stories` 表新增单调递增 `head_revision` 列。
2. **`nodes` CAS 乐观锁与过期后台任务丢弃**：`NodesPort` 与 `StoryStore` 的 `appendNode` / `setHead` / `swipeNode` / 编辑接口支持并强制校验 `expectedHeadId`（或 `expectedRevision`），冲突抛出标准 CAS 冲突错误；`packages/protocol` 定义标准 `409 Conflict` 负载，`packages/server` 写楼/切分支/swipe/编辑路由统一返回 `409`；后台队列入队记录 `anchorNodeId + storyRevision`，写回前校验路径/版本仍有效，过期自动标 `stale` 丢弃。
3. **推理签名（`reasoning_signature`）独立持久化与透传**：在独立 `node_metadata` 表（或建节点时一次写入的只读元数据列，严禁 `UPDATE nodes` 以兼容 `nodes_immutable` Trigger）保存模型返回的 `reasoning_signature`（thought signature），在多轮工具调用往返与续写请求中按渠道要求原样回传。
4. **上线 G6 门禁**：在 `scripts/check-invariants.mjs` + 契约测试中校验——① `NodesPort` 公开签名不含任何更新 `raw` 方法；② SQL 归一化扫描禁止 `UPDATE ... nodes` 与 `INSERT OR REPLACE INTO nodes`；③ **全迁移链跑完后从 `sqlite_master` 断言 `nodes_immutable` 与 `nodes_no_delete` 两道 I4 Trigger 均存在**（防表结构重建静默丢 Trigger）；④ 补齐 I17 插件热路径超时跳过写 Trace 的契约测试。

**Blocked by:** p0a-kernel/02

**Status:** done

- [x] SQLite 原生执行 `UPDATE nodes SET raw = ...` 与 `DELETE FROM nodes WHERE id = ...` 均被 `nodes_immutable` / `nodes_no_delete` Trigger 无条件中止并报错
- [x] 全迁移链（含合成旧版数据库升级场景）执行完毕后，`sqlite_master` 断言 `nodes_immutable` 与 `nodes_no_delete` 两道 I4 Trigger 均存在
- [x] 并发写入携带过期 `expectedHeadId` 或 `expectedRevision` 时，核心端口抛 CAS 冲突、HTTP 路由返回 `409` 且不污染当前分支；在途旧分支后台任务写回被自动标 `stale` 丢弃
- [x] `node_metadata`（或一次写入只读列）支持保存与读取 `reasoning_signature` 并在工具往返/续写请求中透传，不改写 `nodes` 也不触发 `nodes_immutable`
- [x] G6 门禁接入 `pnpm check` 并通过；相关 server/web E2E 通过（动到 web 发送参数时同步更新 `client.ts`）

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.1、§3(G6)

## Comments
可与 `p0a-kernel/04`、`p0a-kernel/05` 在独立 Git worktree 并行开发。
完成：2026-12-03 落地迁移 v87 无条件 `nodes_no_delete` Trigger + `stories.head_revision` + `node_metadata` 独立推理签名持久化与透传 + `NodesPort`/HTTP `409` CAS 乐观锁 + 在途过期后台任务 `stale` 丢弃 + G6 门禁接入；`pnpm check`（2623 unit）与 `branches`/`v4-story` Playwright E2E（8/8）全绿通过。
