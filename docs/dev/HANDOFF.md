# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p0b-loops/03`）：打通 Web 零 CLI 导入/导出 ST 聊天记录与书架软归档恢复闭环：
  - **ST-Compat**：`importChatToStore` 解析 `chatMetadata` 写入 `"st:author-note"` `WritingEntry` 与 `"compat.st.chat_header"`；`exportChatDocument`/`exportChatJsonl` 自动回退读取头元数据并写回已编辑的 `note_prompt`/`note_depth`/`note_role`/`note_position`、swipes 与 `variables`（来自 `mvu.*`）。
  - **Core**：新建 `store/repos/story-archive.ts` 保持 `stories.ts`/`story-store.ts` 零净增长（G3）；`Story` 新增 `archivedAt`，扩展 `listStories({ archived })` 并新增 `restoreStory(id)`；严守 `core` 零 ST 概念（I1/I15），同步 `scripts/gate-baseline.json`。
  - **Protocol & Server**：`StoryView` 新增 `archivedAt` 并新增 `ImportChatRequest`/`ImportChatResult`/`ExportChatResult`；新建 `routes-chat-transfer.ts` 提供 `POST /api/stories/from-chat` 与 `GET /api/stories/:id/export-chat`；`routes-stories.ts` 支持 `?archived=active|archived|all` 与 `POST /api/stories/:id/restore`（404/409/200）。
  - **Web**：`client.ts` 新增聊天导入导出与归档恢复接口；`NewStoryDialog.tsx` 新增「导入聊天记录」开局（`.jsonl`）；`Play.tsx` + `story-export.ts` 菜单新增「导出聊天记录」；`Library.tsx` 新增「已移出书架」折叠区与「恢复到书架」；补齐往返单测并通过 `pnpm check`、体积预算与 `import-audit.spec.ts`。

## 下一步
1. 执行 `.scratch/p0b-loops/issues/04-sqlite-bak-and-forward-migration.md`（`p0b-loops/04`：跨版本首次启动自动 `.sqlite.bak` 备份与旧库前向迁移 CI 测试）。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
- `e2e/v4-story.spec.ts` 第 255 行与第 363 行的旧断言对齐已安排在 `p0b-loops/06`（`06-g7-playwright-e2e.md`）统一处理。
