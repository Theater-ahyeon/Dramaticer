# 06：G7 零命令行 Playwright E2E 全闭环验收（`p0b-loop.spec.ts`）与全量门禁

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §4 `P0-b` 与 §3 `G7` 要求的零命令行端到端验收流水线，串联工单 `01`–`05` 的全部能力并通过桌面端与移动端全量 `pnpm e2e`：
1. **新建 E2E 用例 `packages/web/e2e/p0b-loop.spec.ts`**（覆盖 `desktop` `1440×900` 与 `mobile` `390×844`，全程零 CLI、零 `page.request` 作弊，全部通过界面操作完成）：
   - **步骤 1（ST 卡 + 聊天记录导入）**：从 `NewStoryDialog` 导入合成 ST 角色卡与含 `note_prompt`、`swipes`、`variables` 的合成 `.jsonl` 聊天记录，进入故事页确认导入楼层与作者注释生效；
   - **步骤 2（重写、Swipe 冷候选切换与分支树中段恢复）**：触发 `重写` 生成新候选，验证 `FloorSwipeControl` 切换候选（含多候选分页/新增候选 `swipeNode`），打开 `BranchTreeDrawer` 切往其他分支并能从非叶中段节点再次切回恢复；
   - **步骤 3（本轮上下文全文 + `dropped` + 一键再注入）**：从楼层按钮与 Dock「上下文」打开「本轮上下文全文」，验证完整提示词分块与「因预算未带入」渲染，断言一级界面无 `"token"` 与无英文内部 schema 键（`budget-dropped`、`missing-slot`、`condition-false`、`mvu.*`、`note_prompt`、`turnMode`），点击「下轮带入」后触发下一轮并验证该条确实进入上下文；
   - **步骤 4（导出、书架软归档与恢复）**：从故事菜单执行「导出聊天记录 (JSONL)」验证导出文件含 `note_prompt`/swipes/变量；执行「移出书架」回到书架，展开「已移出书架」并点击「恢复到书架」，验证故事恢复且原有楼层与分支完好；
   - **步骤 5（P0-1 与 P0-2 回归 + 布局检查）**：在默认 `快速` 写法下直接切换至 `规划（实验）` 与 `深度（实验）` 并刷新页面验证持久化；在剧情走向点击关键事件「删除」确认不会一步误删（点击「取消」保留，再点「删除」→「确认删除」才删除）；关键步骤执行 `expectNoHorizontalOverflow(page)` 无水平溢出。
2. **门禁与体积总验收**：
   - 运行 `pnpm check`（含 `invariants` G1–G8/G10、`typecheck`、`lint`、`test`）；
   - 运行 `pnpm build` 与 `node packages/web/scripts/budget.mjs --dist packages/web/dist` 验证首屏 JS `<= 200 KB` gzip、CSS `<= 40 KB` gzip、字体 `0` 个；
   - 运行全量 `pnpm e2e`（全部 spec 文件在 desktop + mobile 均通过）。

**Blocked by:** 01, 02, 03, 04, 05

**Status:** done

- [x] `packages/web/e2e/p0b-loop.spec.ts` 落地且全部使用合成数据（严禁使用私有数据或 ST 私有路径，守死 I2/I10）
- [x] `p0b-loop.spec.ts` 在 `desktop` 与 `mobile` 均零 CLI 通过：导入 → 重写 & swipe 对比 & 分支树中段恢复 → 全上下文 + 未带入 + 再注入 → 导出 + 归档恢复 → P0-1 & P0-2
- [x] 一级界面与 E2E 断言确认 `"token"` = 0、英文内部 schema 键 = 0、无水平溢出
- [x] `pnpm check` 全绿通过
- [x] `pnpm build; node packages/web/scripts/budget.mjs --dist packages/web/dist` 通过（JS `<= 200 KB` / CSS `<= 40 KB` / 字体 `0`）
- [x] 全量 `pnpm e2e` 通过无回归

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm --filter @dramaticer/web exec playwright test e2e/p0b-loop.spec.ts`
- `pnpm e2e`

规格：`.scratch/p0b-loops/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §3(G7)、§4(`P0-b`)

## Comments
完成：2026-12-04 落地零命令行 G7 E2E 用例 packages/web/e2e/p0b-loop.spec.ts，对齐 v4-story.spec.ts 并修复阻塞全量 E2E 的 image_organize I11 预算豁免与卡图入库同步事务问题，pnpm check / budget.mjs / 全量 pnpm e2e（143 passed, 3 skipped）全部通过，P0-b 全里程碑闭环。
