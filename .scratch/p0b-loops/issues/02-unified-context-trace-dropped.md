# 02：统一 `/trace` + `dropped` 为单一「本轮上下文全文」视图（含一键再注入）

**What to build:** 打通本轮实际发送给模型的上下文全文与未带入明细，解决目前 `/trace` 在前端零调用、`readContextBreakdown` 过滤掉非 `included` 条目及遗漏 `lore_constant`/`lore_dynamic` 的断点，并落地不破坏冷前缀缓存的一键再注入闭环：
1. **Core（新增内聚模块 `packages/core/src/explain/context-detail.ts`、`packages/core/src/context/reinject.ts`，配合 `packages/core/src/context/assembler.ts`、`packages/core/src/chat/turn-compiler.ts`、`packages/core/src/chat/turn.ts`）**：
   - **G3 守则**：严禁增长 `memory/view.ts`（1003 行）或 `chat/turn.ts`（1201 行）；新建 `explain/context-detail.ts` 与 `context/reinject.ts` 并在同次 commit 按需同步 `scripts/gate-baseline.json`；
   - 在 `context-detail.ts` 修复 `lore_constant`（常驻设定）与 `lore_dynamic`（触发设定）的类别归属，合并 `store.getTurnTrace(nodeId)`、`store.getContextPack(trace.parentNodeId)`（提取已编译 `segments`/`messages` 正文）与 `budget-dropped` / `missing-slot` / `condition-false` 条目为 `readNodeContextDetail(store, nodeId)`；
   - 在 `assembler.ts` / `compiler.ts` 为 `ContextTraceEntry` 补充可选 `preview?: string`（兼容既有无 `preview` 历史 Trace），使 `budget-dropped` 分段在详情视图中可读可预览；
   - 在 `context/reinject.ts` 落地基于 `story_kv` 键 `"context.reinject_once"` 的一次性再注入队列：
     - `compileChatTurn` 读取待再注入项：若命中已丢弃分段 ID（`segmentId`）则通过 `forceIncludeSegmentIds` 在 `selectWithinBudget` 中提权选中；若为外部内容/设定/记忆片段则追加进 `hotSuffix`（高优先级，**绝不修改 `coldPrefix` 以守住 G4 前缀字节稳定率**）；
     - 队列在下一回合成功提交的 `UnitOfWork` 事务内原子清空。
2. **Protocol & Server（`packages/protocol/src/panels.ts`、`packages/server/src/routes.ts`、`packages/server/src/routes-nodes.ts`、`packages/server/src/routes-memory.ts`）**：
   - 新增 `NodeContextDetailView`、`ContextReinjectRequest`、`ContextReinjectItem`、`ContextReinjectQueueView`；
   - 新增 `GET /api/nodes/:id/context-detail` 与 `GET / POST / DELETE /api/stories/:id/context/reinject`（均走中文标签或结构化枚举，前端不暴露英文键）。
3. **Web（`packages/web/src/api/client.ts`、`packages/web/src/v4/ContextFullModal.tsx`、`packages/web/src/v4/Dock.tsx`、`packages/web/src/v4/Play.tsx`）**：
   - 新建懒加载 `ContextFullModal.tsx`（`React.lazy`），按中文分区展示：
     - **「本轮上下文全文」**：按真实投喂顺序展示冷前缀 / 章节归档 / 对话历史 / 热后缀 / 写作要求块与正文；
     - **「因预算未带入」**：列出所有未带入条目、中文原因（「超出预算」等）、折叠预览、「去修改」深链与一键「下轮带入」按钮（调用 `POST /api/stories/:id/context/reinject` 并可撤销取消）；
     - **「条件未触发 / 本轮无内容」**：统一中文化展示 `condition-false` / `missing-slot`；
   - 接通 `Dock.tsx`（「上下文」标签新增「查看上下文全文」按钮与未带入数量角标）与 `Play.tsx` 每楼「上下文」按钮（传入具体 `node.id` 打开该楼层完整上下文，而非只切到 head 的 Dock）。
   - **G7 洁净度**：`Dock`、`ContextFullModal` 与 `Play` 一级界面严禁出现 `"token"`、`"budget-dropped"`、`"missing-slot"`、`"condition-false"` 等英文内部键（容量以「字 / 字符 / 占比 %」呈现）。

**Blocked by:** 01

**Status:** done

- [x] 新增 `explain/context-detail.ts` 与 `context/reinject.ts`，`memory/view.ts`（1003 行）与 `chat/turn.ts`（1201 行）零净增长
- [x] `lore_constant` 与 `lore_dynamic` 在上下文类别拆解中归属「设定」而非「其他」
- [x] `GET /api/nodes/:id/context-detail` 合并 `/trace`、`context_packs` 正文与 `dropped`/`missing-slot`/`condition-false` 状态，兼容历史无 `preview` Trace
- [x] `GET / POST / DELETE /api/stories/:id/context/reinject` 落地，一次性再注入进入 `hotSuffix`（或 `forceIncludeSegmentIds`）并在下轮提交后原子清空，不破坏 `coldPrefix` 字节稳定率（G4）
- [x] 懒加载 `ContextFullModal` 接通 Dock 与每楼「上下文」按钮，一级界面 0 `"token"`、0 英文内部 schema 键
- [x] 补齐 Core/Server 单元测试（含 G4 冷前缀不变断言与再注入一次性清空）及前端体积检查，`pnpm check` 全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm --filter @dramaticer/core exec vitest run test/context-cache.test.ts`
- `pnpm --filter @dramaticer/server exec vitest run`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm --filter @dramaticer/web exec playwright test e2e/v4-dock.spec.ts`

规格：`.scratch/p0b-loops/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §3(G3/G4/G7)、§4(`P0-b`)

## Comments
完成：2026-12-03 新增 `explain/context-detail.ts` 与 `context/reinject.ts`（`memory/view.ts` 零净增长、`chat/turn.ts` 净缩减），修复 `lore_constant`/`lore_dynamic` 类别归属并打通 `GET /api/nodes/:id/context-detail` 与 `GET/POST/DELETE /api/stories/:id/context/reinject`（仅进 `hotSuffix`/`forceIncludeSegmentIds` 且提交后原子清空、不改 `coldPrefix`），接通懒加载 `ContextFullModal`、Dock 与楼层「上下文」入口并满足 G7 洁净度；Gate 02 迭代 2 审查/挑战/审计全通过，`pnpm run invariants` 与 `pnpm run lint` 全绿。
