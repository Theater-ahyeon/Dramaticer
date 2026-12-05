# 04：受众隔离 `SKILL.md` 与应用层对话式创世工坊 `worldsmith`

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §1.1、§1.3、§2.5 & §4 `P2` 第 ③ 项：补全声明式 `SKILL.md` 的 `audience: "writer" | "auditor" | "both"` 隔离机制（彻底阻断禁词表与防 OOC 红线泄露进主写手提示词，`I7`），并在应用层（`assistant` 运行时 + `/worldsmith` 懒加载工作台，**不占用 5 点内核总线**）落地对话式创世工坊 `worldsmith`：
1. **声明式 `SKILL.md` 受众隔离与故事持久化（`packages/core/src/domain/`、`plugins/`、`chat/`、`background/`、`tools/`、`server/`、`protocol/`）**：
   - 扩展 `packages/core/src/domain/declarative-plugins.ts` 中的 `SkillPayload`：增加 `readonly audience?: SkillAudience`（`SKILL_AUDIENCES = ["writer", "auditor", "both"] as const`，缺省为 `"writer"` 以完全向后兼容既有 `skill.dialogue-craft.json`）与可选 `readonly bannedWords?: readonly string[]`；
   - 更新 `packages/core/src/domain/declarative-parsers.ts` 与 `docs/plugins/declarative-plugins.md`（保持 `declarative-plugin-examples.test.ts` 全绿），并新增纯函数 `parseSkillMarkdown(rawText, defaults?)`（复用既有 `yaml` 与 `splitFrontmatter` 逻辑，**零新 npm 依赖 `I3`**）解析标准 `SKILL.md` YAML frontmatter（`name`、`description`、`audience`、`bannedWords`）及正文；
   - 实现故事级技能持久化与导入导出闭环：接入 `story_kv["plugins.skills"]`（或 L1/L3 技能仓储辅助模块）、修复 `packages/server/src/routes-card.ts:201` 使角色卡导入时的 `kind === "skill"` 插件真实落库，并接入 `.dramaticer.zip`（`story-pack-codec.ts` / `story-pack-io.ts`）无损导入/导出；在 `@dramaticer/protocol` 增加技能清单/上传 DTO（`G9 = 0`）；
   - **硬性写手/审计隔离守卫（`I7`、§2.5）**：
     - **写手路径**（`packages/core/src/chat/turn-compiler.ts` & `story-assembler.ts`）：仅加载 `audience === "writer" || audience === "both"` 的启用技能，严格校验 **`audience === "auditor"` 技能正文与全部 `bannedWords` 0 字节进入 `CompiledTurnIR`**（含 `fast` 与 `deep` 初始写手草稿提示词）；
     - **审计路径**：`auditor`/`both` 技能中的 `bannedWords` 合并进 `packages/core/src/background/scene-prefilter.ts`（0-LLM 每楼检测）；`auditor`/`both` 规则进入 `packages/core/src/background/plan-review.ts`（`createPlanReviewHandler` 事后复核）与 `scene-archive-job.ts` 场末复盘；`deep` 写法自查通过只读 `audit_draft` 工具或独立复核阶段读取 `auditor` 规则，绝不混入主写手系统提示词。
2. **应用层对话式创世工坊 `worldsmith`（`packages/protocol`、`core/src/assistant/`、`server/`、`web/`）**：
   - **协议契约（`packages/protocol/src/worldsmith.ts`）**：定义 `WorldsmithSessionView`、`WorldsmithMessageView`、`WorldsmithDraftView`（`title`、`worldAxioms[]`、`entities[]` 含 `roleInStory`/`summary`/`publicProfile`/`deepProfile`/`secrets`/`habits`、`relations[]`、`openThreads[]`、`styleExemplars[]`、`skills[]` 含 `audience`/`bannedWords`、`openingGreeting`、`persona`）、请求与物化结果 `WorldsmithFinalizeResult`（`G9 = 0`）；
   - **应用层控制器（`packages/core/src/assistant/worldsmith.ts`）**：复用 `LlmStreamingClient` 与 `runDeepTurn` / `AssistantRuntime` 驱动对话式共创（**不新增内核总线扩展点**，`G10 = 0`），提供结构化草稿编辑工具（`draft_set_world_axiom`、`draft_upsert_entity`、`draft_upsert_relation`、`draft_upsert_thread`、`draft_set_style`、`draft_upsert_skill` 等，复用 `world-codex` 与 `parseDeclarativePlugin` 校验）；
   - **单事务物化与故事包导出**：`materializeWorldsmithDraft(store, draft)` 在单次 `store.uow.run(ports => ...)` 中创建故事，写入 `world_axioms`、`entities` + `entity_profiles`、`entity_relations`、`open_threads`、`writing.exemplars`、`plugins.skills` 与可选首楼 `assistant` 开场白节点（遵循 `I4` 只追加），同时可直接调用 `exportStoryPack` 导出开放可读的 `.dramaticer.zip`；
   - **服务端路由（`packages/server/src/routes-worldsmith.ts`）**：提供 `/api/worldsmith/sessions` CRUD、`/api/worldsmith/sessions/:id/turns`（SSE 流式对话）、`/api/worldsmith/sessions/:id/finalize`（落库新故事）与 `/api/worldsmith/sessions/:id/export-pack`（下载 `.dramaticer.zip`）；
   - **懒加载 Web 创世工坊界面（`packages/web/src/v4/WorldsmithStudio.tsx` & `api/worldsmith.ts`）**：在 `App.tsx` 以 `React.lazy()` 挂载 `/worldsmith` 路由（0 增大首屏 JS 体积），在 `Library.tsx` / `NewStoryDialog.tsx` / `Shell.tsx` 命令面板提供「创世工坊」入口；双栏界面左侧为流式共创对话，右侧实时展示并可编辑世界法则、角色花名册、关系、伏笔、文风示范与受众隔离技能，支持一键「创建故事并开演」与「导出 `.dramaticer.zip`」。
3. **测试与契约守卫（`packages/core/test/`、`packages/server/test/`、`packages/web/e2e/`）**：
   - 新增单测断言 `parseSkillMarkdown` 解析及 `auditor` 技能 / `bannedWords` 在 `fast` 与 `deep` 主写手 `CompiledTurnIR` 中 **0 泄露**，同时验证 `scene-prefilter` 与 `plan-review` 正确生效；
   - 新增 `worldsmith` 会话持久化、草稿工具演进、`uow.run` 原子物化入 `world-codex` 与 `.dramaticer.zip` 导出回导集成测试（全部使用合成数据与 mock 渠道，零联网 `I10`）；
   - 新增 Playwright E2E 验证从书架进入创世工坊、完成对话草案、导入 `SKILL.md` 并一键创建故事/导出 `.dramaticer.zip`。

**Blocked by:** 01

**Status:** done

- [x] `SkillPayload` 扩展 `audience: "writer" | "auditor" | "both"` 与 `bannedWords`；实现 `parseSkillMarkdown`（复用 `yaml` 零新依赖 `I3`）及 `routes-card.ts` / `.dramaticer.zip` 故事级技能持久化
- [x] 单测与契约检查断言 **`auditor` 技能内容与 `bannedWords` 0 泄露进入主写手 `CompiledTurnIR`**（`I7`），并正确路由至 `scene-prefilter`、`plan-review`、`scene-archive-job` 与 `deep` 只读 `audit_draft` 工具
- [x] `packages/protocol/src/worldsmith.ts` 定义全部 `Worldsmith*` DTO 并通过 `G9 = 0`；应用层 `core/src/assistant/worldsmith.ts` 复用 `AssistantRuntime` 驱动对话式创世（0 新增内核总线点，`G10 = 0`）
- [x] `materializeWorldsmithDraft` 在单次 `uow.run` 原子写入 `world_axioms` / `entity_profiles` / `entity_relations` / `open_threads` / `writing.exemplars` / `plugins.skills`，并支持直接导出 `.dramaticer.zip`
- [x] `routes-worldsmith.ts` 与懒加载 `/worldsmith` Web 创世工坊上线（全中文符合 `GLOSSARY.md`，`budget.mjs` 首屏仍 `<= 200 KB` gzip JS）
- [x] 单测、`worldsmith` + `SKILL.md` 隔离 Playwright E2E 与 `pnpm check` 全部通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/skill-audience.test.ts packages/core/test/worldsmith.test.ts packages/server/test/worldsmith.test.ts packages/core/test/declarative-plugin-examples.test.ts`
- `pnpm --filter @dramaticer/web exec playwright test e2e/v5-worldsmith.spec.ts`

规格：`.scratch/p2-stage-studio/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.1、§1.3、§2.5、§3(`G4`/`G5`/`G9`/`G10`)、§4(`P2` ③)

## Comments
完成：2026-12-05 落地声明式 `SKILL.md` 受众隔离（`audience: "writer" | "auditor" | "both"`、`bannedWords`、`parseSkillMarkdown`、`routes-card.ts` 与 `.dramaticer.zip` 故事级持久化，守住 `auditor` 与 `bannedWords` 0 字节进入主写手 `CompiledTurnIR` 并路由至 `scene-prefilter`/`plan-review`/`scene-archive-job`/`audit_draft`）与应用层对话式创世工坊 `worldsmith`（`v97` `worldsmith_sessions` 表、`@dramaticer/protocol` `Skill*`/`Worldsmith*` DTO、单次 `uow.run` 原子物化 `world-codex`/`plugins.skills`/开场白节点与 `.dramaticer.zip` 导出、`/api/worldsmith/*` 路由及懒加载 `/worldsmith` 中文工作台）；Verification Wave 2（`APPROVE` + `PASS` + `CLEAN`）与收尾复核全量通过：`pnpm check`（`check-invariants: ok`，`biome check` 1335 文件 0 错误，356/356 测试文件 / 2919 passed / 7 skipped，`G1=0`/`G2=0`/`G9=0`/`G10=0`）、`budget.mjs`（首屏 JS `158.1 / 200 KB`、CSS `20.6 / 40 KB` gzip、0 字体）及 `e2e/v5-worldsmith.spec.ts`（2/2 passed）。
