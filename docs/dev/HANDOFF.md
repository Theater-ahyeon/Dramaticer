# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-03（`p0b-loops/02`）：统一 `/trace` + `dropped` 为「本轮上下文全文」视图并落地不破坏冷前缀缓存的一键再注入闭环：
  - **Core**：新建 `explain/context-detail.ts` 与 `context/reinject.ts`（`memory/view.ts` 零净增长、`chat/turn.ts` 净缩减），修复 `lore_constant`/`lore_dynamic` 类别归属为「设定」，`assembler.ts`/`compiler.ts` 补充可选 `preview` 兼容历史无 `preview` Trace，合并 `/trace`、`context_packs` 正文与 `budget-dropped`/`missing-slot`/`condition-false`；基于 `story_kv` 键 `"context.reinject_once"` 实现一次性再注入（命中丢弃段走 `forceIncludeSegmentIds`，外部片段仅入 `hotSuffix`、绝不修改 `coldPrefix` 守住 G4），并在下一回合提交事务内原子清空；同步 `scripts/gate-baseline.json`。
  - **Protocol & Server**：新增 `NodeContextDetailView`、`ContextReinjectRequest`/`Item`/`QueueView` 及 `GET /api/nodes/:id/context-detail`、`GET / POST / DELETE /api/stories/:id/context/reinject`。
  - **Web**：新建懒加载 `ContextFullModal.tsx`（中文分区展示全文、因预算未带入、条件未触发/无内容、去修改与下轮带入/取消），接通 `Dock.tsx` 入口与角标及 `Play.tsx` 每楼「上下文」按具体 `node.id` 打开；一级界面满足 G7 洁净度，补齐 Core/Server/Web 单测并保持首屏 JS 体积预算通过。

## 下一步
1. 执行 `.scratch/p0b-loops/issues/03-chat-import-export-archive-restore.md`（`p0b-loops/03`：Web 接通 `chat-import`/`chat-export` 含 `note_prompt` 与 `variables -> mvu.*` 与书架软归档恢复）。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
