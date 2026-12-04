# 03：Web 接通 `chat-import`/`chat-export`（含 `note_prompt` 与 `variables -> mvu.*`）与书架软归档恢复

**What to build:** 打通网页端零 CLI 导入/导出 ST 聊天记录与书架软归档恢复闭环，确保 `note_prompt` 作者注释与 `mvu.*` 状态变量双向无损往返，同时严守 I1/I15（`core` 零 ST 概念）与 G3 行数锁：
1. **ST-Compat（`packages/st-compat/src/chat-import.ts`、`packages/st-compat/src/chat-export.ts`）**：
   - 在 `importChatToStore`（`chat-import.ts:74-84`）解析 `entry.header.chatMetadata`：
     - 调用既有 `readStAuthorNote(entry.header.chatMetadata)`（`st-content/author-note.ts:34-50`），若存在 `note_prompt` 则映射为通用 `WritingEntry`（`id: "st:author-note"`、`placement` 对应 `before-history`/`in-history`/`after-history`、`depth`、`role`、`enabled: true`、`scope: "turn"`）并通过 `writeWritingEntries(store, storyId, ...)` 写入，使作者注释立即参与 `compileChatTurn`；
     - 通过 `store.setStoryValue(storyId, "compat.st.chat_header", ...)` 持久化原始头元数据（`characterName`、`userName`、`chatMetadata`、`raw`），该键由 `st-compat` 拥有，绝不进入 `core`。
   - 在 `exportChatDocument` / `exportChatJsonl`（`chat-export.ts:39-88`）：
     - 当未传 `options.source` 时自动回退读取 `store.getStoryValue(storyId, "compat.st.chat_header")` 还原 `user_name`、`character_name` 与 `chat_metadata`，并将已编辑的 `"st:author-note"` `WritingEntry` 同步写回 `chat_metadata.note_prompt`/`note_depth`/`note_role`/`note_position`，确保导入后经 Web 导出仍无损保留 `note_prompt`、swipes 与 `variables`（从 `mvu.*` 重建）。
2. **Core 软归档列表与恢复（`packages/core/src/timeline.ts`、`packages/core/src/store/repos/stories.ts`、`packages/core/src/store/story-store.ts`，可选新增 `packages/core/src/store/repos/story-archive.ts`）**：
   - **G3 守则**：`store/repos/stories.ts`（1027 行）与 `store/story-store.ts`（1009 行）**严禁净增长**；可将归档/恢复辅助查询抽入 `store/repos/story-archive.ts` 并精简原文件签名行；
   - `Story` 增加可选 `archivedAt?: string | null`；
   - 扩展 `listStories(options?: { archived?: "active" | "archived" | "all" })`（默认 `"active"` 保持既有调用不变）并新增 `restoreStory(id: string): Story`（清空 `archived_at = NULL`，不存在或未归档抛出明确错误）。
3. **Protocol & Server（`packages/protocol/src/story.ts`、`packages/server/src/routes.ts`、`packages/server/src/routes-stories.ts`、新增 `packages/server/src/routes-chat-transfer.ts`）**：
   - `StoryView` 增加 `archivedAt?: string | null`；新增领域中性契约 `ImportChatRequest`、`ImportChatResult`、`ExportChatResult`；
   - 新建 `routes-chat-transfer.ts`（隔离对 `@dramaticer/st-compat` 的直接导入，方便 `P1-a` 统一切换扩展总线）：
     - `POST /api/stories/from-chat`（接收 JSONL 文本与可选标题，调用 `parseChatJsonl` + `importChatToStore`，返回 `201 ImportChatResult`）；
     - `GET /api/stories/:id/export-chat`（调用 `exportChatJsonl`，返回 `200 ExportChatResult`）；
   - `routes-stories.ts` 支持 `GET /api/stories?archived=active|archived|all` 与 `POST /api/stories/:id/restore`（不存在返 `404`，未归档返 `409`，成功返 `200 StoryView`）。
4. **Web（`packages/web/src/api/client.ts`、`packages/web/src/v4/NewStoryDialog.tsx`、`packages/web/src/v4/Play.tsx`、`packages/web/src/v4/Library.tsx`）**：
   - `client.ts` 新增 `importChat`、`exportChat`、`listStories({ archived })`、`restoreStory`；
   - `NewStoryDialog.tsx` 新增第 4 种开局选项「导入聊天记录」（支持 `.jsonl` 文件选择/读取、可选故事名，导入成功后跳转 `/stories/:id/play`）；
   - `Play.tsx` 故事菜单在既有「导出正文」旁新增「导出聊天记录」（下载 `.jsonl` 文件），保持 `Play.tsx` 行数不净增（可将导出菜单逻辑放到独立小组件/helper）；
   - `Library.tsx` 新增「已移出书架」折叠区/抽屉，展示已归档故事并提供「恢复到书架」按钮（点击调用 `restoreStory` 后刷新激活书架，保留全部楼层与状态）。

**Blocked by:** 02

**Status:** done

- [x] `st-compat` `importChatToStore` 完整解析并写入 `note_prompt`（转 `WritingEntry`）与 `"compat.st.chat_header"`，`exportChatDocument` 无损回写 `chat_metadata`（含 `note_prompt`）、swipes 与 `variables`（来自 `mvu.*`）
- [x] `packages/core/src/` 零 ST 术语/导入（I1/I15），且 `stories.ts`（1027 行）与 `story-store.ts`（1009 行）无净增长（G3）
- [x] `StoryStore` 落地 `listStories({ archived })` 与 `restoreStory(id)`；`routes-stories.ts` 与 `routes-chat-transfer.ts` 落地 `from-chat`、`export-chat`、`?archived=...` 与 `restore` 接口
- [x] `NewStoryDialog` 支持导入 `.jsonl` 聊天记录、`Play` 支持导出 `.jsonl`、`Library` 支持查看已移出故事并一键恢复到书架
- [x] 一级界面无 `"token"` 或 `"mvu.*"` / `"note_prompt"` 等英文内部键；Web 体积预算 `<= 200 KB` JS / `<= 40 KB` CSS 通过
- [x] 补齐往返单元测试（`note_prompt` + swipes + `variables -> mvu.*` + 归档恢复），`pnpm check` 与 `import-audit.spec.ts` 通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm --filter @dramaticer/st-compat exec vitest run`
- `pnpm --filter @dramaticer/server exec vitest run`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm --filter @dramaticer/web exec playwright test e2e/import-audit.spec.ts`

规格：`.scratch/p0b-loops/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §3(I1/I15/G3/G7)、§4(`P0-b`)

## Comments
- 完成：2026-12-04 接通 Web ST 聊天记录导入/导出（`note_prompt`、`swipes` 与 `variables -> mvu.*` 双向无损往返）与书架软归档恢复闭环，全部单测、`pnpm check`、体积预算与 `import-audit.spec.ts` 通过（注：`e2e/v4-story.spec.ts` 第 255 行与第 363 行的旧断言对齐已安排在 `06-g7-playwright-e2e.md` 统一验收中处理）。
