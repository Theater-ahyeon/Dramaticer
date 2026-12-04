# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p1a-decouple/01`，达成 `G2 = 0` 与 `G5` 唯一事务入口）：
  - **L0 契约全量下沉**：新增 `packages/core/src/domain/` 下 42 个内聚契约文件（`dirTotals.domain` 1,721 → 17,039 行），清理 `trace.ts`/`entity.ts`/`run-log.ts`/`sandbox/`/`store/` 全部向上层序违例；总类型逃逸 `escapes` 71 → 69（`domain = 0`），无新增超大文件。
  - **仓储解耦与 `G2 = 0`**：改造 `StoreRepo`（`store/repos/base.ts`）与 17 个仓储移除对 `StoryStore` 的直接依赖并反转跨仓储回调端口，`StoryStore` 退为纯组合根；`storeReverse` 由 `14 -> 0`（`G2 = 0`）。
  - **`UnitOfWork` 收口（G5）**：扩充 `UnitOfWorkPorts` 覆盖全跨域写端口，迁移 12 处生产调用方（含 `st-compat/chat-import.ts`）及 3 处测试至 `uow.run(...)`，彻底删除 `@deprecated StoryStore.runInTransaction`，补充 G5 防 `async`/回滚测试及 ComfyUI 保留键/原型链校验修复。
  - **基线与门禁**：同步 `scripts/gate-baseline.json`，当前指标：`storeReverse=0`、`cyclicSubEdges=71`（原 170）、`cyclicFileEdges=17`（原 275）、`orderEdges=21`（原 56）、`bus=6`；`pnpm check`（`invariants`/`typecheck`/`lint`/321 单测文件）与 Web 体积预算全绿。

## 下一步
1. 执行 `.scratch/p1a-decouple/issues/02-g1-acyclic-layers.md`（`p1a-decouple/02`）：消除剩余 `cyclicSubEdges=71`、`cyclicFileEdges=17`、`orderEdges=21`，达成 **`G1 = 0`**（严禁在破环前顺手重命名/移动带环文件）。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
