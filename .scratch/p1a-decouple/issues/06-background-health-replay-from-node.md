# 06：Dock 后台健康状态灯、范围提交与共享祖先安全的 `Replay from Node` 与连续失败横幅

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §2.6.1 的双轨后台「静默失败与状态漂移」完整补偿闭环（Store ADD-only 代次隔离 → Core 0-LLM/N-LLM 重放引擎 → Protocol/Server 接口 → Web Dock 健康灯与连续失败降级横幅）：
1. **Store ADD-only 重放表与代次隔离查询（`packages/core/src/store/`）**：
   - 在 `packages/core/src/store/migrations-v2.ts` 新增 `v89` 增量迁移：
     - 新建 `replay_runs` 表（`id`, `story_id`, `mode TEXT CHECK (mode IN ('deterministic','llm'))`, `status TEXT CHECK (status IN ('staging','committed','failed'))`, `branch_path_hash`, `start_node_id`, `end_node_id`, `replay_generation`, `failed_node_id`, `error`, `created_at`, `committed_at`）；
     - 新建 `replay_stale_branches` 表（记录共享祖先重放后受影响兄弟分支的 `branch_head_id`、`start_node_id`、`replay_run_id`、`reason`、`marked_at`，支持后续重放后清除）；
     - 为 `memory_events` 与 `state_diffs` 新增 ADD-only 列 `replay_generation INTEGER NOT NULL DEFAULT 0 CHECK (replay_generation >= 0)`（DDL `ALTER TABLE ... ADD COLUMN` 不触发行级 Trigger，必须在 `legacy-migration-g7.test.ts` 验证 `memory_events_immutable`、`memory_events_no_delete`、`nodes_immutable`、`nodes_no_delete` 全部存续）；
   - 更新 `SqliteLedgerDiffsPort`（`getStateDiffs`、`getStateDiffsAlongPath`、`countStateDiffsAlongPath`）与 `MemoryRepo`（`getEventsForPath`、`getEventsForNode`、`countEventsForNode`）：只读取 `replay_generation = 0` 或所属 `replay_runs.status = 'committed'` 的最新有效代次行（若某楼存在更高已提交 `replay_generation`，取该节点最新已提交代次），**绝不读取或混读 `'staging'` 或 `'failed'` 行**，且 **绝不 `UPDATE` 或 `DELETE` `memory_events` 历史行**。
2. **Core 重放引擎与健康聚合（`packages/core/src/background/`）**：
   - **0-LLM 确定性重算**：针对区间 `N..head` 清除缓存 `state_snapshots` 并按当前有效 `state_diffs` 纯代码重建快照，严格尊重 `player_edits` 祖先路径锁（0 LLM 调用）；
   - **N-LLM `Replay from Node`（范围提交 + 共享祖先保护 + 玩家锁）**：
     - 分配新 `replay_generation` 与 `branch_path_hash = computeAncestorPathHash(pathToHead)`，先写入 `replay_runs(..., status: 'staging')`；
     - 识别共享祖先 `N` 之外的兄弟分支（`nodes` 在 `N` 下的非当前路径叶节点），在原子提交时将其写入 `replay_stale_branches`（默认仅重放当前分支路径，不跨分支污染）；
     - 使用 `exempt_replay` 预算类别（`replay_scene_log` / `replay_settle`）重跑 `N..head` 后台结算，所有产出的 `memory_events` 与 `state_diffs` 写入 `replay_generation = gen` 且严格经统一结算网关拒绝覆盖 `player_edits` 祖先锁字段；
     - **单 `uow.run` 原子转正（G5）**：若区间全部楼层成功且 CAS（`head` / `branch_path_hash`）仍匹配，在单个 `uow.run` 内把 `replay_runs.status` 置为 `'committed'`、使 `N..head` 快照失效并标记兄弟分支 `stale`；若任意一楼失败或期间被新回合 CAS 打断，立即把 `replay_runs` 置为 `'failed'`（记录 `failed_node_id` 与 `error`），读取端继续只看上一已提交代次（绝不静默混读 `gen=2` 前段与 `gen=1` 后段），健康灯显式标红为需要重放；
   - **扩展 `readBackgroundHealth`（`packages/core/src/background/health.ts`）**：
     - 增加 `light: "green" | "yellow" | "red"`（`red`：连败熔断 `paused`、存在失败任务或失败未收口 `replay_runs`；`yellow`：存在待跑/运行中任务、`staleBranches` 非空或预算暂缓；`green`：一切正常）、`failedNodeId`、`failedFloorNo`、`staleBranches`、`activeReplay` 字段。
3. **Protocol 与 Server 接口（`packages/protocol/src/`、`packages/server/src/routes-next.ts`）**：
   - 在 `@dramaticer/protocol` 导出 `BackgroundHealthView`、`BackgroundReplayRequest`、`BackgroundReplayResult`、`ReplayRunSummary`（G9 唯一跨端契约，严禁 `server`/`web` 手写平行 DTO）；
   - 扩展 `GET /api/stories/:id/background/health` 返回 `BackgroundHealthView & { roles }`；
   - 新增 `POST /api/stories/:id/background/replay`（校验 `startNodeId` 在当前路径 + CAS `expectedHeadId`/`expectedRevision` 冲突返 `409`，支持 `mode: "deterministic" | "llm"`）与 `GET /api/stories/:id/background/replay-runs`。
4. **Web UI 接线（`Dock.tsx`、`BackgroundNotice.tsx`、`Play.tsx`、`api/`）**：
   - **`Dock.tsx` 常驻后台健康状态灯**：在停靠栏顶栏展示常驻绿/黄/红指示灯与中文状态提示；点击状态灯（尤其黄/红时）可定位并滚动至失败楼层（`#floor-${failedNodeId}` / `?node=...`）、展示失败原因或受影响分支提示，并提供「确定性重算（不耗模型）」与「从该楼重放（重跑后台结算）」入口；
   - **`BackgroundNotice.tsx` 连续失败降级横幅**：连续失败触发熔断时在前台展示非阻塞降级横幅（提示检查后台渠道，并支持一键定位至失败楼层）；
   - **G7 一级界面洁净度**：所有界面文本严格采用 `GLOSSARY.md` 中文命名，严禁出现英文内部 schema 键（如 `replay_generation`、`branch_path_hash`、`needs_replay`、`exempt_replay`、`staging`）。

**Blocked by:** 01, 04, 05

**Status:** done

- [x] `migrations-v2.ts` `v89` 落地 `replay_runs`、`replay_stale_branches` 与 ADD-only `replay_generation`，`legacy-migration-g7.test.ts` 验证四道不可变 Trigger 全存续
- [x] `SqliteLedgerDiffsPort` 与 `MemoryRepo` 仅读已提交代次，绝不混读 `'staging'`/`'failed'` 且绝不改删 `memory_events`
- [x] 0-LLM 确定性重算与 `exempt_replay` N-LLM `Replay from Node` 落地，单 `uow.run` 原子转正、中途失败标红不混读、共享祖先兄弟分支标 `stale`、祖先玩家锁 0 覆盖
- [x] `@dramaticer/protocol` 导出 `BackgroundHealthView` / `BackgroundReplayRequest` / `BackgroundReplayResult`；`POST /api/stories/:id/background/replay`（含 CAS `409`）与扩展 `/health` 上线
- [x] `Dock.tsx` 常驻绿/黄/红健康灯（点击直达失败楼层 + 触发重算/重放）与 `BackgroundNotice.tsx` 非阻塞连续失败横幅上线，一级界面无英文内部键（G7）
- [x] 覆盖 `replay_runs` 失败回退隔离、共享祖先 `stale`、玩家锁保留与 `exempt_replay` G8 预算的单测及 `pnpm check` 全绿通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/legacy-migration-g7.test.ts packages/core/test/background-replay.test.ts packages/server/test/background.test.ts`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`

规格：`.scratch/p1a-decouple/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.6.1、§3(G5/G6/G8/G9)、§4(`P1-a` ④)

## Comments
- 完成：2026-12-04 Iteration 3 并行验证波一致通过（reviewer APPROVE / challenger CONFIRM / auditor CLEAN），已落地 v89 ADD-only 重放代次表与触发器存续、0-LLM/N-LLM 范围提交与共享祖先 stale 隔离、G9 协议/路由与 Dock 常驻健康灯（红/黄/绿跳转修复与防乒乓）及连续失败横幅，pnpm check 与 E2E 全绿。
