# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-03（`p0b-loops/01`）：接通 Web `swipeNode` 同楼候选切换（冷候选按需懒加载）、分支树导航与路由 `React.lazy` 拆包：
  - **Protocol & Core**：`StoryPathNode` 新增可选 `candidateCount` / `candidateIndex`，导出 `FloorCandidate` 与 `NodeCandidatesView`；`NodesPort` / `SqliteNodesPort` 新增 G6 合规只读查询 `countSiblingsForNodes`、`listNodeCandidates`（`includeContent` 延迟拉取冷候选正文）与轻量 `getTree` 摘要查询，`story-store.ts` 无净增长。
  - **Server**：新增 `GET /api/nodes/:id/candidates?offset=0&limit=10&includeContent=0`（上限 50），`toPathNodes` 回填候选计数/索引，完善分支与回合 CAS（`expectedHeadId` / `expectedRevision`）及 409 冲突返回。
  - **Web**：新建 `FloorSwipeControl.tsx`（`‹ k / N ›`、20+ 冷候选分页与按需预览、`swipeNode` 新建候选）、`BranchTreeDrawer.tsx`（`React.lazy` 懒加载拓扑可视化、当前路径/头节点高亮与中段非叶节点切回）与 `FloorProse.tsx`；`Play.tsx` 透传 CAS 并在 `409` 提示刷新；`App.tsx` / `Shell.tsx` 拆包次级路由与重抽屉（首屏 JS 95.7 KB gzip）。

## 下一步
1. 执行 `.scratch/p0b-loops/issues/02-unified-context-trace-reinject.md`（`p0b-loops/02`：统一 `/trace` 与 `dropped` 为单一「本轮上下文全文」视图并支持一键再注入）。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
