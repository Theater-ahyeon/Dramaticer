# 01：`swipeNode` 同楼候选切换（冷候选按需懒加载）与分支树导航

**What to build:** 接通前端一直未接入的 `swipeNode` 能力，补齐同楼 20+ 候选按需分页加载与分支树导航（含中段非叶节点切回），同时建立 `React.lazy` 拆包基线以守住 Web 首屏 `<= 200 KB` gzip 预算：
1. **Protocol（`packages/protocol/src/story.ts`）**：
   - `StoryPathNode` 新增可选字段 `readonly candidateCount?: number; readonly candidateIndex?: number;`（保持向后兼容）；
   - 新增 `FloorCandidate`（`id`、`parentId`、`role`、`createdAt`、`preview`、`content?`、`hasChildren`、`childCount`、`latestLeafId`、`isHead`）与 `NodeCandidatesView`（`nodeId`、`parentId`、`storyId`、`total`、`offset`、`limit`、`candidates`）。
2. **Core（`packages/core/src/domain/ports.ts`、`packages/core/src/store/ports/nodes-port.ts`、`packages/core/src/store/story-store.ts`）**：
   - 在 `NodesPort` 与 `SqliteNodesPort` 新增 **符合 G6 命名守则** 的只读查询方法（**严禁方法名含 `update`/`delete`/`remove`/`replace`/`mutate`/`raw`**，使用 `includeContent` 而非 `includeRaw`）：
     - `countSiblingsForNodes(storyId: string, nodeIds: readonly string[]): ReadonlyMap<string, { count: number; index: number }>`；
     - `listNodeCandidates(nodeId: string, options?: { offset?: number; limit?: number; includeContent?: boolean }): NodeCandidatesPage`（基于 `nodes_parent_idx` 按 `created_at ASC, row_id ASC` 分页，返回子孙标记与最深叶节点 ID，避免 20+ 候选全量拉取 `raw`）；
     - 为 `getTree`（`routes-stories.ts:415`）补充轻量树摘要查询（`SELECT id, parent_id, role, created_at, substr(raw, 1, 160) AS preview FROM nodes`），避免树导航把全部历史楼层正文读进内存。
   - **G3 守则**：`packages/core/src/store/story-store.ts`（1009 行）严禁净增长，新增辅助方法控制在净零或下沉至轻量辅助模块。
3. **Server（`packages/server/src/routes.ts`、`packages/server/src/routes-nodes.ts`、`packages/server/src/routes-stories.ts`）**：
   - 新增 `GET /api/nodes/:id/candidates?offset=0&limit=10&includeContent=0`（默认 `limit = 10`、上限 `50`）返回 `NodeCandidatesView`；
   - `toPathNodes`（`routes-stories.ts:688-705`）回填 `candidateCount` 与 `candidateIndex`。
4. **Web（`packages/web/src/api/client.ts`、`packages/web/src/components/chat/FloorSwipeControl.tsx`、`packages/web/src/v4/BranchTreeDrawer.tsx`、`packages/web/src/v4/Play.tsx`、`packages/web/src/App.tsx`、`packages/web/src/v4/Shell.tsx`）**：
   - `client.ts` 新增 `getNodeCandidates(nodeId, options?)`，并在 `Play.tsx` 对 `setHead`、`swipeNode`、`editNode`、`regenerate` 与流式发送透传 `expectedHeadId` / `expectedRevision`（遇到 `409` CAS 冲突提示并刷新分支状态）；
   - 新建 `FloorSwipeControl.tsx`：在多候选楼层渲染 `‹ k / N ›` 快速切页、20+ 冷候选分页预览/按需拉取正文对比弹窗，以及「新增候选（`swipeNode`）」直写入口；
   - 新建 `BranchTreeDrawer.tsx`（`React.lazy` 懒加载）：可视化 `StoryTree` 父子拓扑、高亮当前路径、当前 `headNodeId` 徽标与分叉点，支持点击任意节点（含中段非叶节点）通过 `setHead` 切换并可从失焦的中段节点切回，同时保持 `branches.spec.ts` `aria-label="分支"` 兼容；
   - 在 `App.tsx` 与 `Shell.tsx` 对次级路由（`CanonLibrary`/`CanonBook`/`Memory`/`DirectionPage`/`Lore`/`Prefs`/`GlobalSettings`）与重抽屉（`Inspector`/`AssistantDrawer`/`BranchTreeDrawer`）启用 `React.lazy` + `Suspense`，控制 `Play.tsx`（2156 行）不增长。

**Blocked by:** none

**Status:** done

- [x] `protocol` 扩展 `StoryPathNode`（`candidateCount`/`candidateIndex`）并导出 `FloorCandidate` / `NodeCandidatesView`
- [x] `NodesPort`/`SqliteNodesPort` 落地 G6 合法命名的 `countSiblingsForNodes`、`listNodeCandidates` 与轻量树摘要查询，且 `story-store.ts`（1009 行）无净增长
- [x] `GET /api/nodes/:id/candidates` 与 `StoryPath` 候选元数据上线，20+ 同楼候选单页只返回分页切片、冷候选正文按需懒加载
- [x] `FloorSwipeControl` 接通 `swipeNode`（新建候选）与 `setHead`（同楼切换 + CAS `expectedHeadId`/`expectedRevision`），`409` 冲突友好刷新
- [x] 懒加载 `BranchTreeDrawer` 支持从任意分叉点与中段非叶节点切换并恢复
- [x] 一级界面无 `"token"` 或英文内部 schema 键；`App.tsx`/`Shell.tsx` 完成 `React.lazy` 拆包，Web 体积预算通过且现有 `branches.spec.ts` 通过
- [x] 补齐单元测试（20+ 候选分页与树中段切换）与 `pnpm check` 全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm --filter @dramaticer/core exec vitest run test/i4-cas-g6.test.ts`
- `pnpm --filter @dramaticer/server exec vitest run`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm --filter @dramaticer/web exec playwright test e2e/branches.spec.ts`

规格：`.scratch/p0b-loops/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.1、§3(G3/G6/G7)、§4(`P0-b`)

## Comments
- 完成：2026-12-03 实现 `NodesPort`/`SqliteNodesPort` G6 只读候选分页与轻量树摘要、`GET /api/nodes/:id/candidates`、`StoryPathNode` 候选元数据、`FloorSwipeControl`、`BranchTreeDrawer`、`Play.tsx` CAS 透传与 `React.lazy` 拆包（首屏 JS 降至 95.7 KB gzip），`pnpm check`、核心/服务端/前端单测与 `branches.spec.ts` 全绿。
