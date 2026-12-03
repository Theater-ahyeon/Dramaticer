# 规格：底线闭环、数据安全网与 P0 界面修复（`p0b-loops`）

> 来源：2026-12-03 人类确认冻结总案 `docs/synthesis/02_architecture_v2_spec.md`（v3.6）第 2.6.2、3、4 节（`P0-b`）与 `docs/agents/governance.md`。前置里程碑 `p0a-kernel`（01–07）已全部完成（`27ce257e`、`77f5b9f2`）。

## 目标

打通所有「后端已有底座或仅差收口」的用户闭环，补齐存量 SQLite 安全网与旧库前向迁移门禁，修复影响核心可玩性的 P0 界面阻断项，并以零命令行 Playwright E2E 闭环通过 G7 门禁：

1. **Web `swipeNode` 同楼候选切换（冷候选按需懒加载，适配 20+ 规模）与分支树导航**：为 `StoryPathNode` 补充轻量候选计数/索引，新增分页候选端点 `GET /api/nodes/:id/candidates`，在前端拆出 `FloorSwipeControl` 与按需懒加载 `BranchTreeDrawer`（支持中段分支与非叶节点切回），并全程透传 CAS（`expectedHeadId` / `expectedRevision`）。
2. **统一「本轮上下文全文」与 `dropped` 视图（含一键再注入）**：修复 `lore_constant`/`lore_dynamic` 分类归属，合并 `/trace`、`context_packs` 与 `budget-dropped`/`missing-slot`/`condition-false` 为单楼完整上下文视图 `NodeContextDetailView`，落地基于 `story_kv`（`"context.reinject_once"`）的一次性 `hotSuffix` 强制再注入闭环（不破坏 G4 冷前缀稳定性），并以懒加载 `ContextFullModal` 接通 Dock 与每楼「上下文」按钮。
3. **Web `chat-import`/`chat-export` 与书架软归档恢复**：在 `packages/st-compat` 补齐 `note_prompt`（转通用 `WritingEntry` 写入 `core` 并于 `story_kv` `"compat.st.chat_header"` 无损保留 `chat_metadata`）与 `variables -> mvu.*` 全保真往返；新增 `routes-chat-transfer.ts` 暴露 Web 导入/导出端点；在 `StoriesRepo`/`StoryStore` 补齐 `listStories({ archived })` 与 `restoreStory`；打通 `NewStoryDialog` 第 4 种开局、故事菜单 JSONL 导出与 `Library` 归档恢复区。
4. **跨版本首次启动自动 `.sqlite.bak` 与旧库前向迁移 CI 测试（G6/G7）**：新增内聚模块 `packages/core/src/store/migration-snapshot.ts`，在 `StoryStore.open` 检测到 `0 < user_version < LATEST_SCHEMA_VERSION` 时通过 `VACUUM INTO` + 原子重命名生成 `.sqlite.bak`；新增合成历史旧库（覆盖 `v1`/`v39`/`v60`/`v86` 及 `_next` 重建表真实行）一路前向迁移测试，校验 `sqlite_master` `nodes_immutable`/`nodes_no_delete` 双 Trigger 与失败事务回滚安全。
5. **`UI_UX_AUDIT` P0-1 / P0-2 修复与前端代码分割保底**：修复 `Play.tsx` 中 `fast` 写法无法切入 `plan`/`deep`、静默吞错及 `as "fast"` 强转问题并明示故事级作用域；修复 `Direction.tsx` milestone「删除」无确认且与「完成」视觉无区分的问题，并把带撤销轻提示停留时长延至 6000 ms（支持悬停/聚焦暂停）；同时推进 `React.lazy` 路由与弹窗分割守住 Web 首屏体积预算。
6. **G7 零命令行 Playwright E2E 闭环验收**：新增 `packages/web/e2e/p0b-loop.spec.ts`（桌面端 + 移动端），串联“ST 卡 + 聊天 JSONL 导入 → 重写并 swipe 多候选对比与分支树恢复 → 查本轮上下文全文与未带入条目并一键再注入 → 导出 JSONL、移出书架与恢复 → P0-1/P0-2 回归”。

## 架构与不变量约束

- **I1 / I15（内核零 ST 依赖）**：`packages/core/src/` 严禁出现任何 ST 概念、术语（含注释）或对其他工作区包的导入。ST 聊天格式解析、`note_prompt` 解析与 `compat.st.chat_header` 编解码全部收口在 `packages/st-compat`；`core` 只通过通用 `WritingEntry` 与 `story_kv` 持久化。
- **I4 / G6（楼层原文物理不可变）**：绝不新增修改或删除 `nodes.raw` 的方法与 SQL；`NodesPort` 与 `SqliteNodesPort` 的新增成员名严禁匹配 `scripts/check-invariants.mjs` 的 `/^(update|delete|remove|replace|mutate)|raw/i`（例如不得命名为 `includeRaw` 或 `listRawCandidates`，应使用 `includeContent` / `preview` 等中性命名）；全迁移链后必须保留 `nodes_immutable` 与 `nodes_no_delete` 双 Trigger。
- **I6 / G8（手动切换写法）**：`turnMode` 仅允许由玩家在界面显式点击切换并调用 `PUT /api/stories/:id/settings`，禁止程序自动路径改写 `turnMode`；移除 `Play.tsx` 的 `as "fast"` 强转与 `.catch(() => {})` 吞错。
- **G3（超大文件锁死、命名与目录总量棘轮）**：
  - `packages/core/src/` 下现有 >1,000 行巨型文件（含 `store/migrations.ts` 2552、`store/story-store.ts` 1009、`store/repos/stories.ts` 1027、`memory/view.ts` 1003、`chat/turn.ts` 1201 等）**严禁净增长（哪怕 1 行）**；新逻辑优先放在独立内聚新模块（如 `store/migration-snapshot.ts`、`store/repos/story-archive.ts`、`explain/context-detail.ts`、`context/reinject.ts`）。
  - **严禁命中 `FRAGMENT_RE` 禁名**（`-(part\d+|misc\d*|tmp|temp|old|copy|bak|backup|dump|junk|stuff)\.`）：例如不得命名为 `sqlite-backup.ts` 或 `*-bak.ts`，须用 `migration-snapshot.ts` 等语义名。
  - 若 `core/src` 子目录总行数因合法新模块净增长，必须在同一次 commit 中运行 `node scripts/check-invariants.mjs --write-baseline` 重锁 `scripts/gate-baseline.json` 并在提交信息写明理由。
- **G4（`CompiledTurnIR` 冷前缀稳定性）**：一次性再注入（`"context.reinject_once"`）必须注入 `hotSuffix`（或仅提升指定已丢弃分段优先级），严禁破坏 `coldPrefix` 字节稳定率，并在回合提交事务内原子清空。
- **Web 体积预算与首屏约束**：`node packages/web/scripts/budget.mjs --dist packages/web/dist` 必须满足 **首屏 JS `<= 200 KB` gzip、CSS `<= 40 KB` gzip、字体文件 `0` 个**（当前首屏 JS 已达 `175.3 / 200 KB`）。`packages/web/src/` 严禁 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子路径）；新抽屉/模态框与次级路由通过 `React.lazy` + `Suspense` 拆包，不撑大 `Play.tsx`（2156 行）。
- **G7 一级界面洁净度**：`Play`、`Dock`、`ContextFullModal`、`Library`、`Direction` 等一级界面严禁出现英文 `"token"` 字样或内部英文 schema 键（如 `budget-dropped`、`missing-slot`、`condition-false`、`mvu.*`、`note_prompt`、`turnMode`），统一采用 `GLOSSARY.md` 中文词汇与「字 / 字符 / 占比 %」口径。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁暂存或提交；禁止 `git add -A`。

## 6 张粗粒度工单及依赖拓扑

严格控制在 6 张垂直切片工单（存储/内核 → 协议/接口 → 界面 → 单元测试/E2E 闭环）：

1. **`01-swipe-cold-candidates-branch-tree.md`**（`Blocked by: none`）
   - `NodesPort`/SQLite 轻量候选分页查询、`StoryPathNode` 候选元数据、CAS 透传、`GET /api/nodes/:id/candidates`、`FloorSwipeControl` 与懒加载 `BranchTreeDrawer`（含 `App.tsx`/`Shell.tsx` `React.lazy` 拆包基线）。
2. **`02-unified-context-trace-dropped.md`**（`Blocked by: 01`）
   - 修复 `lore_constant`/`lore_dynamic` 分类、新增 `explain/context-detail.ts` 与 `context/reinject.ts`、`GET /api/nodes/:id/context-detail`、`GET/POST/DELETE /api/stories/:id/context/reinject`、原子消费 `story_kv` `"context.reinject_once"` 与懒加载 `ContextFullModal`。
3. **`03-chat-import-export-archive-restore.md`**（`Blocked by: 02`）
   - `st-compat` 补齐 `readStAuthorNote` (`note_prompt` -> `WritingEntry` + `"compat.st.chat_header"`) 与无损导出、`StoriesRepo` 归档筛选与 `restoreStory`、`routes-chat-transfer.ts`（`from-chat` / `export-chat`）与 `GET /api/stories?archived=...` / `POST /api/stories/:id/restore`、Web 导入/导出/恢复界面。
4. **`04-startup-sqlite-bak-legacy-migration.md`**（`Blocked by: 03`）
   - 新增 `store/migration-snapshot.ts`（`VACUUM INTO` + 原子替换生成 `.sqlite.bak`）、`StoryStore.open` 跨版本自动备份钩子、以及覆盖 `v1`/`v39`/`v60`/`v86` 合成旧库（含 `_next` 重建表与事务回滚、`sqlite_master` 双 Trigger 校验）的 `legacy-migration-g7.test.ts`。
5. **`05-p0-ui-fixes.md`**（`Blocked by: 04`）
   - `UI_UX_AUDIT` P0-1（`Play.tsx` 三写法可达 + 故事作用域提示 + 撤回失败并去 `as "fast"` + 文案对齐 `Prefs.tsx`/`AdvancedSettings.tsx` + 同步 `v5-direction.spec.ts`）与 P0-2（`Direction.tsx` 「完成」/「删除」视觉区分与两步确认、`ToastProvider` 6000 ms 撤销与悬停暂停）。
6. **`06-g7-playwright-e2e.md`**（`Blocked by: 01, 02, 03, 04, 05`）
   - 新增 `packages/web/e2e/p0b-loop.spec.ts`（桌面端 + 移动端零命令行全闭环），完成 `pnpm check`、`budget.mjs` 与全量 `pnpm e2e` 验收。

依赖拓扑：`01` → `02` → `03` → `04` → `05` → `06`。

## 核心接口契约

- **`packages/protocol/src/story.ts`**：
  - `StoryView` 新增可选 `readonly archivedAt?: string | null`。
  - `StoryPathNode` 新增可选 `readonly candidateCount?: number; readonly candidateIndex?: number;`。
  - 新增 `FloorCandidate`（`id`, `parentId`, `role`, `createdAt`, `preview`, `content?`, `hasChildren`, `childCount`, `latestLeafId`, `isHead`）与 `NodeCandidatesView`（`nodeId`, `parentId`, `storyId`, `total`, `offset`, `limit`, `candidates`）。
  - 新增领域中性传输契约 `ImportChatRequest`、`ImportChatResult`、`ExportChatResult`。
- **`packages/protocol/src/panels.ts`**：
  - 新增 `NodeContextDetailView`（统一聚合本轮编译区块与消息、按中文类别拆分的命中条目、`dropped` / `missingSlots` / `conditionFalse`、检索/缓存/钩子摘要）与 `ContextReinjectRequest` / `ContextReinjectItem` / `ContextReinjectQueueView`。
- **HTTP 端点（`packages/server`）**：
  - `GET /api/nodes/:id/candidates?offset=0&limit=10&includeContent=0` -> `200 NodeCandidatesView`
  - `GET /api/nodes/:id/context-detail` -> `200 NodeContextDetailView`
  - `GET / POST / DELETE /api/stories/:id/context/reinject` -> `200 ContextReinjectQueueView`
  - `POST /api/stories/from-chat` -> `201 ImportChatResult`；`GET /api/stories/:id/export-chat` -> `200 ExportChatResult`
  - `GET /api/stories?archived=active|archived|all`（默认 `active`）；`POST /api/stories/:id/restore` -> `200 StoryView`（未归档返 `409`，不存在返 `404`）

## 不做

- 不在本阶段拆分 `core`/`web` 既有的 >1,000 行巨型文件（仅禁止其继续增长，全面拆分与 `G1=0`/`G2=0`、`server -> st-compat` 6 处直引全面解耦归 `p1a-decouple`）。
- 不在本阶段做 `Replay from Node` 重放队列与 Dock 后台健康状态灯（归 `p1a-decouple`）。
- 不在本阶段做在线轻/全量备份恢复、Persona 库、全保真预设导入、原生无损故事包（G9）或 Card-UI v2 沙箱宿主升级（归 `p1b-converge`）。
- 不在本阶段修改 `packages/core/src/store/migrations.ts` 的既有迁移脚本或引入破坏性 schema 变更。
