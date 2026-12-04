# 01：Cordis 双作用域插件装配底座与旧壳清理

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §1.4 的 Cordis 全局/故事双作用域插件装配底座、4 套开箱组合、留存与 `lore_entries` 一键迁移契约及功能控制台界面，并同步完成 `P1-a` 遗留旧壳清理（合入 `direction`、迁移 `gapPassEnabled`、删除 12/20 槽裸编辑器/空壳模型页/`tension` placebo、迁出生图五大块）：
1. **L0 Cordis 能力组元数据与最小互斥矩阵（`packages/core/src/domain/extensions.ts`）**：
   - 保持既有 `CORE_EXTENSION_POINTS`、`CORE_BUS_EVENTS`、`CORE_BUS_SERVICES` 与 13 项 `SANDBOX_BRIDGE_CAPABILITIES` 不变，为全部正交粗粒度能力包（克制在 10–12 个）补充结构化元数据：`id`、`origin`（`"native" | "compat" | "community"`）、`scope`（`"global" | "story"`）、`capabilityGroup`（`"world-knowledge" | "prompt-preset" | "memory-settler" | "state-extension" | "living-world" | "narrative-craft" | "stage-renderer" | "canon" | "importer"`）、`exclusivity`（`"exclusive" | "additive"`）、`conflictsWith?`、`requires?`、`defaultEnabled`；
   - 落地**最小互斥原则**：仅对真正冲突的能力设互斥（`world-knowledge` 组下 `native.world-codex` 与 `compat.st-worldbook` 二选一，防世界书双注入）；`compat.st-card-sandbox` 与 `compat.st-mvu` 一律声明为 `additive`，允许「原生大脑 + 原卡前端」跨流派混搭；
   - 实现 `resolveStoryPluginSet(catalog, globalDefaults, storyOverrides)` 纯校验器：硬拒绝同 `exclusive` 组冲突插件或未满足 `requires` 并存，返回清晰中文冲突原因与一键切换建议（接入 G10）；
   - 定义 4 套一键组合（Profiles）：**`次世代原生`（默认）**、**`原生引擎 + 原卡前端`**、**`极简纯写`**、**`酒馆全原样兼容`**。
2. **双作用域 `StoryPluginAssembler`、`StoryRuntimeManager` 与原子热重载（`core/src/plugins/`、`server/src/`）**：
   - 将全局级作用域（无单故事状态：`content.codec` 含 `compat.st-importer`、全局渠道适配器、全局 UI 工具面板）与故事级作用域（`context.contributor`、`world.schemaAndGuard`、`world.gapJob`、`view.stageAndBlock`、`TransportRewriter`）硬划分；
   - 新增 `StoryPluginAssembler` 接管故事内插件装配与 `dispose()` 生命周期，将 `server/src/runtime.ts`（`StoryRuntimeManager`）、`server/src/background.ts`（`BackgroundScheduler`）与 `server/src/renderers.ts`（`renderStoryFloors` 消除逐请求新建/销毁 `LiteKernel`）的插件解析、后台任务与写域守卫下沉至每故事运行时作用域；
   - 在 `story_kv` 新增键 `plugins.scope_overrides` 与递增版本号 `plugins.scope_revision`（`revisions.ts` 接入）；开关变更时在单事务内原子执行：**`递增 plugins.scope_revision → dispose 旧故事运行时 → 递增 writing_revision（O(1) 失效旧 context_pack）`**；同时把 `plugins.scope_revision` 纳入 `StoryRuntimeManager` 缓存指纹键与 `contextPackFingerprint`。
3. **中途切换 `retain` 契约、一键迁移 `lore_entries` 与功能控制台（`core` / `protocol` / `server` / `web`）**：
   - 停用任意插件一律默认 **`retain`**（保留历史表数据只停止执行，绝不删表毁数据）；
   - 从兼容模式切向原生模式时，提供一键「将既有 `lore_entries` 拆包迁入 `world-codex` / 原生结构」接口与界面按钮（迁移后为源条目打 `migrated` 标记，未迁入前按互斥规则不双注入，迁移完成即标 `migrated` 防重复注入）；
   - 在 `@dramaticer/protocol` 导出插件目录、4 套 Profiles、故事作用域覆写与冲突校验 DTO（G9），在 `server` 新增 `GET/PUT /api/stories/:id/plugins` 与 `POST /api/stories/:id/plugins/migrate-lore`，并在 Web 故事设置/功能面板落地中文「功能」控制台（无英文内部 schema 键，支持一键切换 4 套组合、单插件开关与冲突中文提示）。
4. **旧壳清理与架构收敛（`core`、`scripts/check-invariants.mjs`、`web`）**：
   - **合并 `director` / `blueprint` / `opening` → `direction`**：将 `packages/core/src/{director,blueprint,opening}/` 内活跃模块按内聚职责迁入 `packages/core/src/direction/`（控制单文件 `<= 600–800` 行、严禁 `FRAGMENT_RE`），更新全部引用与 `scripts/check-invariants.mjs` `OWNERSHIP` 表并运行 `node scripts/check-invariants.mjs --write-baseline`，保持 `G1 = 0`、`G2 = 0`、`G10 = 0`；
   - **迁移 `gapPassEnabled`**：将 `domain/story-settings.ts`、`store/repos/stories.ts`、`stories-settings-codec.ts`、`background/defaults.ts`、`AdvancedModelForm.tsx` / `settings-form.ts` 中的 `gapPassEnabled` 活设置迁移到 Cordis 插件开关（`native.memory-scene` / 故事作用域覆写），保持存量旧库读取兼容并在 UI 移除重复独立开关；
   - **删除三大旧壳**：删除 `AdvancedTemplateSection.tsx` / `components/settings/TemplateEditor.tsx` 中的 12/20 槽裸上下文模板编辑器、删除 `Prefs.tsx` 中空壳模型页（`tab === "model"`）、删除 `Direction.tsx` / `direction/edit.ts` / `direction/view.ts` / `domain/blueprint.ts` 中零消费方的走向约束 `tension`（弱/中/强）placebo；
   - **迁出生图五大块**：将 `Lore.tsx`（`:657`）、`GlobalSettings.tsx`（`:92-95`）与 `AdvancedSettings.tsx`（`:233-246`）中的生图五大块（`VisualProfileEditor.tsx` / `ImageSettings.tsx` / `AdvancedImageSection`）移出设定与设置主页，收口到默认关闭的可选视觉插件组入口，守住 `budget.mjs` 体积预算。

**Blocked by:** none

**Status:** done

- [x] L0 `domain/extensions.ts` 补齐正交能力组元数据、4 套 Profiles 与最小互斥矩阵（`world-knowledge` 互斥；`compat.st-card-sandbox`/`compat.st-mvu` 为 `additive`），`resolveStoryPluginSet` 拒绝冲突并给出中文切换建议
- [x] `StoryPluginAssembler`、`StoryRuntimeManager`、`BackgroundScheduler`、`renderStoryFloors` 完成故事作用域隔离与 `dispose()`；`story_kv` 落地 `plugins.scope_overrides` 与 `plugins.scope_revision`（`scope_revision++ -> dispose -> writing_revision++`）
- [x] 半途切换默认 `retain` 留存；一键 `lore_entries` 迁移带 `migrated` 标记防双注入；`@dramaticer/protocol` + `/api/stories/:id/plugins*` + Web 中文功能控制台上线
- [x] `director`/`blueprint`/`opening` 全部合并入 `direction`（更新 `OWNERSHIP` 与 `--write-baseline`，维持 `G1=0`/`G2=0`/`G10=0`）；`gapPassEnabled` 迁入插件开关
- [x] 删除 12/20 槽裸编辑器（`AdvancedTemplateSection`/`TemplateEditor`）、`Prefs` 空壳 `model` 页与走向 `tension` placebo；生图五大块移出设定与设置主页进入默认关闭可选插件组
- [x] 单测覆盖 `resolveStoryPluginSet` 互斥校验、故事作用域隔离与热重载 `dispose()`、`retain` 与 `lore_entries` 迁移；`pnpm check` 与 `budget.mjs` 全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/plugins-cordis.test.ts packages/server/test/runtime-scope.test.ts`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`

规格：`.scratch/p1b-converge/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §0.2、§1.1、§1.3、§1.4、§3(G1/G3/G10)、§4(`P1-b` `01`)

## Comments
完成：2026-12-04 落地 Cordis 双作用域插件装配底座、4 套组合与中文功能控制台、lore_entries 拆包暂存迁移与 4 项旧壳清理（director/blueprint/opening 合入 direction、gapPassEnabled 迁入插件、删三处空/裸壳、生图五大块迁入懒加载默认关闭插件组），全量 pnpm check（326/326 单测文件 / 2758 passed, 7 live skipped）与 10 组 Playwright E2E（28/28）及 budget.mjs 全绿（未执行 git commit，留待 Verification Wave 验收）。
