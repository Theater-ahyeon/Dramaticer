# 02：`packages/visual-stage` 独立抽离、视觉 DNA `lockedFields` 与适配器验证

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §0.1、§1.3 & §4 `P2` 第 ① 项的基础层：将全部生图与视觉档案子系统从 `packages/core` 与 `packages/server` 抽离为独立可开关工作区包 `packages/visual-stage`（`@dramaticer/visual-stage`），消除 Web 层对 `@dramaticer/core` 的残留直引，并落地字段级锁定视觉 DNA（`lockedFields`）与 NovelAI/ComfyUI 适配器全链验证：
1. **抽离独立工作区包 `packages/visual-stage`（`@dramaticer/visual-stage`）并保留核心 `story_media`（`packages/core`、`packages/server`、`packages/visual-stage`）**：
   - 新建工作区包 `packages/visual-stage/`（`package.json`、`tsconfig.json`、`src/`、`test/`），并在根 `tsconfig.json` 与 `vitest.config.*` 注册工程引用；依赖 `@dramaticer/core`（与类型/DTO 层 `@dramaticer/protocol`，**严禁依赖 `@dramaticer/st-compat`**，守住 `I15`）；
   - 完整迁入 `packages/core/src/images/*`（23 文件）、`domain/image-{config,organizer,profiles,vocabulary,workflows}.ts`（5 文件）、`store/repos/images{,-library,-workflows}.ts`（3 文件）、`store/repos/entities.ts` 中视觉档案读写方法（`:23-146, 330-418`），以及 `packages/server/src/routes-media.ts` 中的生图与工作流管理路由（`/api/stories/:id/images*`、`/api/image-*`）；
   - **严守核心与扩展媒体边界**：`routes-media.ts:783-837` 的故事封面与角色头像端点（`handleStoryCover`/`handleStoryPortrait` 访问 `story_media`）属于核心书架/故事基础能力，保留在 `packages/server` 内，确保停用 `native.visual-stage` 时故事封面与头像仍正常显示；
   - 复用 `01` 提供的 L0 `StoryExtensionPluginContext` 钩子（`registerTool` 注册 `illustrate`、`registerBackgroundJob` 注册 `image_illustrate`、`registerTurnCommitHook` 在回合提交时原子关联节点插图、`registerStoryPackSection` 参与 `.dramaticer.zip` 导出导入），由 `native.visual-stage` 插件（`uninstallPolicy: "retain"`）统一装配，并在 `packages/server/src/server.ts` 组合根挂载。
2. **清理跨包耦合与 `web/src/v4/` `@dramaticer/core` 残留导入（`packages/protocol`、`st-compat`、`web`、`scripts/`）**：
   - 在 `packages/protocol/src/images.ts`（并经 `index.ts` 导出）补全 `ImageWorkflowRecord`、`CharacterVisualProfile`（含 `lockedFields`）、`VisualLockedField`、`VisualDressState`、`VisualSlotPart`、`VisualSlotView` 与静态词汇标签常量（`VISUAL_DRESS_STATES`、`VISUAL_SLOT_PARTS`、`VISUAL_SLOT_VIEWS` 等），确保 `protocol/dist/*.js` 零 `@dramaticer/core` 运行时引用（`G9 = 0`）；
   - 将 `packages/web/src/v4/{FloorImages,FloorProse,VisualProfileList}.tsx` 残留的 `@dramaticer/core` 与 `@dramaticer/core/image-vocabulary` 导入全部迁移至 `@dramaticer/protocol`；
   - 将 `packages/st-compat/src/image-import/*` 迁移至消费 `@dramaticer/visual-stage`（通过 `ImageImportContentCodec` 保持单向依赖）；删除 `packages/core/package.json` 的 `"./image-vocabulary"` 导出及 `core/src/index.ts`、`domain/story-settings.ts`、`assistant/actions.ts`、`chat/turn*.ts`、`background/job-plugins.ts` 中的 `images` 直接引用；
   - 更新 `scripts/check-invariants.mjs` `OWNERSHIP`（移除 `images`）与组合根检查并运行 `--write-baseline`，保持 `G1 = 0`、`G2 = 0`、`G9 = 0`、`G10 = 0`。
3. **视觉 DNA `lockedFields` 实时融合编译与 NovelAI / ComfyUI 适配器验证（`packages/visual-stage`、`packages/web`）**：
   - 为 `CharacterVisualProfile` 扩展字段级锁定 `lockedFields: readonly VisualLockedField[]`（如 `"hair" | "eyes" | "build" | "outfit" | "face" | "accessories" | "style"`，向后兼容旧 `locked: boolean` 与无 `lockedFields` 存量档案）；
   - 实现提示词编译期状态融合：命中 `lockedFields` 的外观字段严格原样保留角色视觉 DNA（后台抽取、换装或战损更新 **0 漂移/0 覆盖**）；未锁定的动态字段自动直读该角色实时 `entity_profiles` 与当前激活节点的台账 `state_snapshots`（衣着、战损、地点/天气、情绪神态）；
   - 验证 NovelAI（含模型族参数构造与 `novelai.live.test.ts` 门控入口）与 ComfyUI（workflow 导入与变量占位注入）适配器完整可用；在 Web 视觉档案编辑器增加每个 DNA 字段的独立锁定切换 UI（遵守 `GLOSSARY.md` 中文词汇）；将既有 `packages/core/test/` 12 份生图单测、`server/test/images.test.ts` 迁入或对齐至 `packages/visual-stage/test/` 并新增 `lockedFields` 零漂移与插件 `retain` 开关单测 + E2E 验证。

**Blocked by:** 01

**Status:** done

- [x] `packages/visual-stage` 独立工作区包建立并完整迁移 `core/src/images/*`、`domain/image-*.ts`、`store/repos/images*.ts`、`entities.ts` 视觉档案方法与 `routes-media.ts` 舞台生图路由；`story_media` 封面/头像保留在 `packages/server`
- [x] `packages/core/src/` 零 `images` 残留引用（删除 `./image-vocabulary` 导出）；`packages/st-compat/src/image-import` 迁移至单向依赖 `@dramaticer/visual-stage`（`I15`）
- [x] `@dramaticer/protocol` 导出完整视觉词汇与 `lockedFields` DTO；`web/src/v4/{FloorImages,FloorProse,VisualProfileList}.tsx` 彻底消除 `@dramaticer/core` 导入（`G9 = 0`）
- [x] 实现视觉 DNA `lockedFields` 锁字段（换装/战损/抽取时锁字段 0 漂移）与未锁字段直读实时 `entity_profiles` + 台账 `state_snapshots` 融合编译，且 Web 档案界面可逐字段切换锁定
- [x] NovelAI 与 ComfyUI 适配器单测（含 `novelai.live.test.ts` 门控结构检查，单元测试零联网 `I10`）及 `native.visual-stage` 开关/`retain` 测试全部通过
- [x] 更新 `OWNERSHIP` 与 `--write-baseline`，`pnpm check`（`G1=0`/`G2=0`/`G9=0`/`G10=0`）、`budget.mjs` 与 `v5-image-*.spec.ts` / `v5-novelai-template.spec.ts` Playwright E2E 全部通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/visual-stage/test/ packages/st-compat/test/image-import.test.ts packages/web/test/image-form.test.ts`
- `pnpm --filter @dramaticer/web exec playwright test e2e/v5-image-inline.spec.ts e2e/v5-image-organizer.spec.ts e2e/v5-image-profiles.spec.ts e2e/v5-novelai-template.spec.ts`

规格：`.scratch/p2-stage-studio/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §0.1、§1.1、§1.3、§3(`G1`/`G2`/`G3`/`G9`/`G10`)、§4(`P2` ①)

## Comments
- 实现与全量门禁验证已完成（保留工作区未提交变更以待 Verification Wave 审计）：`pnpm run build`、`pnpm check`（350 test files / 2880 tests passed, 7 live skipped; 1297 files biome clean; invariants ok）、`budget.mjs`（首屏 JS 154.1/200 KB、CSS 18.8/40 KB）与 4 份 Playwright E2E（10/10 passed）全部通过。
完成：2026-12-05 抽离独立工作区包 `@dramaticer/visual-stage`（`story_media` 封面/头像保留在 `packages/server`），清理 `packages/core` `images` 残留与 `web/src/v4/` `@dramaticer/core` 直引（`G9 = 0`），`packages/st-compat/src/image-import` 迁至单向依赖 `@dramaticer/visual-stage`（`I15`），落地视觉 DNA `lockedFields` 逐字段锁定与实时 `entity_profiles` + `state_snapshots` 融合编译及 NovelAI/ComfyUI 适配器验证；Wave 2 修复 `lockedFields` 多语词条分类与标签拆分零漂移、`native.visual-stage` 按故事路由/入队门控（停用返回 `409`）、`.dramaticer.zip` 跨库同名工作流 ID 重映射及前端锁切换草稿同步后，`pnpm build`、`budget.mjs`（首屏 JS 154.4/200 KB、CSS 18.8/40 KB）、`pnpm check`（350 文件 / 2883 用例通过，7 live 跳过；1297 文件 Biome Clean；`invariants` `G1=0`/`G2=0`/`G9=0`/`G10=0`）与 4 份 Playwright E2E（10/10）全绿。
