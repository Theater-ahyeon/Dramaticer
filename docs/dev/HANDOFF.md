# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p2-stage-studio/02`，`feat(p2-stage-studio/02)`）：
  - **独立包 `@dramaticer/visual-stage` 抽离**：新建 `packages/visual-stage`，完整迁出 `core/src/images/*`、`domain/image-*.ts`、`store/repos/images*.ts`、`entities.ts` 视觉档案读写与 `routes-media.ts` 舞台生图路由；`story_media` 封面/头像端点保留在 `packages/server`；通过 L0 `StoryExtensionPluginContext` 装配 `native.visual-stage`（`uninstallPolicy: "retain"`）并清理 `core/src/` 残留与 `web/src/v4/` `@dramaticer/core` 直引（`G9 = 0`）；`st-compat/src/image-import` 迁至单向依赖 `@dramaticer/visual-stage`（`I15`）。
  - **视觉 DNA `lockedFields` 与适配器验证**：实现 `lockedFields` 逐字段锁定（锁字段零漂移，未锁字段融合实时 `entity_profiles` + `state_snapshots`）与 Web 逐字段切换 UI；完成 NovelAI/ComfyUI 适配器单测（`novelai.live.test.ts` 离线跳过守卫 `I10`）与 `native.visual-stage` 开关/`retain` 验证。
  - **Wave 2 修复与全量验证**：补强中英文面容/衣着分词分类、`native.visual-stage` 停用按故事路由与后台入队 `409` 门控、`.dramaticer.zip` 跨库同名工作流 ID 重映射及前端编辑器锁草稿同步；`pnpm build`、`budget.mjs`（154.4/200 KB JS、18.8/40 KB CSS）、`pnpm check`（350/350、2883 passed、7 live skipped、`G1=0`/`G2=0`/`G9=0`/`G10=0`）与 `v5-image-*.spec.ts` / `v5-novelai-template.spec.ts`（10/10 E2E）全绿。

## 下一步
1. **领取 `p2-stage-studio/03`（`Blocked by: 02` 已解除）**：在 `native.visual-stage` 下落地 `v96` `background_assets`、复用 `scene_review` 的零主模型 Token 开销舞台模式与默认关闭的可选逐段点击多声线朗读（TTS）。

## 眼下要注意
- **架构与门禁基线**：数据库当前 `v95`（`v76–v81` 原著 DDL 保留在 `core/src/store/migrations*.ts` 维持 `G7` 前向兼容）；全仓 `>1000` 行豁免已清零；`G1=0`、`G2=0`、`G9=0`、`G10=0` 持续锁定。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖、`src/` 零 `canon`/`images` 领域引用；`packages/canon` 与 `packages/visual-stage` 严禁依赖 `@dramaticer/st-compat` 与 `@dramaticer/server`；严禁修改或删除 `nodes.raw`；严禁全仓沙箱出现 `allow-same-origin`。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
