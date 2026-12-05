# 规格：垂类包解耦、多模态舞台、创世工坊与 P3 打包实测（`p2-stage-studio`）

> 来源：2026-12-04 人类确认冻结总案 `docs/synthesis/02_architecture_v2_spec.md`（v4.0：Cordis 微内核与插件生态终版）第 0–5 节与 `docs/dev/DECISIONS.md`（ADR-0171）。前置里程碑 `p0a-kernel`（01–07）、`p0b-loops`（01–06）、`p1a-decouple`（01–07）与 `p1b-converge`（01–08）已全部闭环完成。

## 目标

在保持 `P0-a`–`P1-b` 零返工与 `G1=0`、`G2=0`、`G9=0`、`G10=0` 的 Cordis 微内核之上，完成 v4.0 架构 `P2`（M5）全部五项交付：将原著同人（`canon`）与多模态舞台（`visual-stage`）从 `packages/core` 抽离为独立可开关工作区包并消除唯一残留 `>1000` 行文件豁免，落地视觉 DNA 字段级锁定（`lockedFields`）、零主模型开销舞台模式与可选逐段多声线 TTS、受众隔离 `SKILL.md` 与应用层对话式创世工坊 `worldsmith`、收口 `UI_UX_AUDIT` P2 全部视觉打磨，并完成跨端打包 Spike 实测报告供人类拍板 P3（**不在本里程碑执行 P3 打包**）：

1. **L0 扩展总线最小拓宽与独立工作区包 `packages/canon` 抽离（`01`）**：
   - 在 `packages/core/src/domain/host-extensions.ts` 为 `StoryExtensionPluginContext` 增补 4 个窄钩子（`registerTool`、`registerBackgroundJob`、`registerDirectionContributor`、`registerTurnCommitHook`），同时开放 `UnitOfWork`/SQLite 扩展访问端口与 `StoryPack` 编解码段扩展钩子（守住 `G10=0`、不做平行总线）；
   - 将 `packages/core/src/canon/*`（14 文件）、`domain/canon*.ts`（4 文件）、`store/repos/canon.ts`（2,486 行，**全仓唯一残留 `>1000` 行基线豁免**）及 `packages/server/src/{canon-worker,routes-canon}.ts` 抽离为独立工作区包 `packages/canon`（`@dramaticer/canon`），内聚拆分原巨型仓储与路由；
   - 在 `packages/core/src/domain/cordis-plugins.ts`（`CAPABILITY_GROUPS` 已有 `"canon"`）注册 `native.canon`（`scope: "story"`、`capabilityGroup: "canon"`、`exclusivity: "additive"`、`uninstallPolicy: "retain"`），同步清理 `scripts/check-invariants.mjs` `OWNERSHIP`、`SERVER_PACKAGE_COMPOSITION_ROOTS`（原 `SERVER_ST_COMPAT_ROOTS`）与 `scripts/gate-baseline.json`（彻底清零 `>1000` 行巨型文件豁免）。
2. **独立工作区包 `packages/visual-stage`、视觉 DNA `lockedFields` 与适配器验证（`02`）**：
   - 将 `packages/core/src/images/*`（23 文件）、`domain/image-*.ts`（5 文件）、`store/repos/images*.ts`（3 文件）、`store/repos/entities.ts` 视觉档案方法及 `packages/server/src/routes-media.ts` 舞台生图端点抽离为独立工作区包 `packages/visual-stage`（`@dramaticer/visual-stage`，挂载 `native.visual-stage`，`uninstallPolicy: "retain"`）；**保留核心故事封面与头像 `story_media` 路由（`handleStoryCover`/`handleStoryPortrait`）在 `packages/server`**，使关闭视觉舞台插件时不影响书架与故事基础封面；
   - 将 `packages/st-compat/src/image-import/*` 迁至 `@dramaticer/visual-stage`（`visual-stage` 零依赖 `st-compat`，严守 `I15`），并将 `packages/web/src/v4/{FloorImages,FloorProse,VisualProfileList}.tsx` 残留的 `@dramaticer/core` 与 `@dramaticer/core/image-vocabulary` 直引全部迁移到 `@dramaticer/protocol`（守住 `G9=0`）；
   - 在 `CharacterVisualProfile` 与 `@dramaticer/protocol` 新增 `lockedFields: readonly VisualLockedField[]`（如 `hair`/`eyes`/`build`/`outfit`/`face`/`accessories`/`style`）：锁定字段原样保留视觉 DNA 设定不受抽取或状态漂移覆盖，未锁字段在提示词编译时直读实时 `entity_profiles` 与当前节点台账 `state_snapshots`（衣着、战损、地点/天气、神态）；完成 NovelAI 与 ComfyUI 适配器契约与生图流程验证（含门控 `*.live.test.ts` 口径，单元门禁零联网 `I10`）。
3. **零主模型开销舞台模式与可选逐段多声线 TTS（`03`）**：
   - 新增 SQLite `v96` 增量迁移 `background_assets`（归属 `native.visual-stage`，`retain` 留存、纳入轻/全量备份）与 `@dramaticer/protocol` DTO（`BackgroundAssetRecord`、`StageModeStateView`、`TtsVoiceConfig`）；
   - 实现**零主模型 Token 增量舞台模式**：复用既有的 `scene_archive`/`scene_review` 复盘结果与台账地点/氛围，映射/按需异步生成舞台背景资产与在场角色立绘层，主写手 `turn.ts` / `CompiledTurnIR` **增加 0 token**；
   - 在 `native.visual-stage` 下提供默认关闭的可选**逐段点击多声线朗读（TTS）**：基于故事 `entities` 进行轻量角色归因并绑定声线（浏览器 `SpeechSynthesis` 或本地/兼容 TTS 端点），在 `FloorProse.tsx` 懒加载按段点击朗读组件，守住首屏 `<= 200 KB` gzip JS 预算。
4. **受众隔离 `SKILL.md` 与应用层对话式创世工坊 `worldsmith`（`04`）**：
   - 扩展声明式技能 `SkillPayload`（`packages/core/src/domain/declarative-plugins.ts` & `declarative-parsers.ts`）并新增标准 `SKILL.md` YAML frontmatter 解析器（复用既有 `yaml` 与 `splitFrontmatter`，零新依赖 `I3`），支持 `audience: "writer" | "auditor" | "both"` 与可选 `bannedWords`；
   - 严格物理隔离写手与审计路径（`I7`）：`compileChatTurn` 仅注入 `audience` 为 `"writer"` 或 `"both"` 的技能，**`auditor` 技能内容与 `bannedWords` 0 泄露进入主写手提示词**，仅流入 `runScenePrefilter`（0-LLM）、`createPlanReviewHandler`、`createSceneArchiveHandler` 与 `deep` 写法只读 `audit_draft` 工具（不进主写手初始系统提示词）；打通故事导入（含卡扩展 `skill`）与 `.dramaticer.zip` 持久化；
   - 在应用层（`core/src/assistant/worldsmith.ts`、`protocol/src/worldsmith.ts`、`server/src/routes-worldsmith.ts`、`web/src/v4/WorldsmithStudio.tsx` 懒加载 `/worldsmith` 路由，**不占用 5 点内核总线**，零新增 npm 依赖 `I3`）实现**对话式创世工坊 `worldsmith`**：经流式对话共创世界公理、角色花名册（`entity_profiles`）、关系边、开放伏笔、文风示范与受众隔离技能，在单次 `uow.run` 内物化为原生 `world-codex` 故事或导出开放 `.dramaticer.zip` 故事包。
5. **`UI_UX_AUDIT.md` P2 视觉打磨、命名表审计与跨平台打包 Spike 实测报告（`05`–`06`）**：
   - 修复 `UI_UX_AUDIT.md` 全部未关闭 P2 项（`P2-1`…`P2-10`、`P2-12`…`P2-14` 并核验已落地的 `P2-11`），核对全站文案与 `GLOSSARY.md` 一致性（`G7`），跑通全量 `pnpm check`（`G1–G10`）、`budget.mjs`（`<= 200 KB` JS / `<= 40 KB` CSS / 0 字体）、前向迁移测试与完整 Playwright E2E 回归（`05`）；
   - 在完全隔离的临时目录（不污染仓库 `package.json` 或全局环境）针对 4 套 P3 候选架构（① 内置 Node `node:sqlite` + 托盘 + 默认浏览器/PWA；② Electron；③ Tauri v2 + Sidecar `node:sqlite` + Windows Job Object；④ Node SEA 便携包）实测包体积、冷启耗时、`sqlite-vec` + `fts5` + 在线备份一致性、异常退出防孤儿锁库、局域网密码与 `/sandbox-assets/` CORS/CSP 表现及 Windows Defender 实测遥测，输出 `docs/dev/reports/p2-packaging-spike.md` 并在 `docs/dev/HUMAN.md` 提交拍板请求后**停止于 P3 之前**（`06`）。

## 6 张粗粒度工单及依赖拓扑

严格控制为 6 张可独立验证的垂直切片工单：

1. **`01-extension-bus-canon-package.md`**（`Blocked by: none`）
   - 最小拓宽 L0 `StoryExtensionPluginContext`（`registerTool`、`registerBackgroundJob`、`registerDirectionContributor`、`registerTurnCommitHook`）与 `UnitOfWork`/SQLite、`StoryPack` 编解码段扩展端口；抽离 `packages/core/src/{canon,domain/canon*,store/repos/canon.ts}` 与 `server/{canon-worker,routes-canon}` 至独立可开关包 `packages/canon`（拆分 `repos/canon.ts` 2,486L 与 `routes-canon.ts` 1,105L）；注册 `native.canon`（`retain`）；更新 `OWNERSHIP`、组合根守卫与 `--write-baseline`（彻底消除全仓唯一 `>1000L` 文件豁免），通过单测/集成与原著开关 E2E。
2. **`02-visual-stage-package-dna-adapters.md`**（`Blocked by: 01`）
   - 抽离 `packages/core/src/{images,domain/image-*,store/repos/images*}`、`entities.ts` 视觉档案方法与 `routes-media.ts` 舞台生图路由至 `packages/visual-stage`（`story_media` 封面/头像留在 `packages/server`）；迁移 `st-compat/image-import` 依赖及 `web/src/v4/{FloorImages,FloorProse,VisualProfileList}` 类型至 `@dramaticer/protocol`；实现视觉 DNA `lockedFields` + 实时 `entity_profiles`/台账状态融合编译；验证 NovelAI 与 ComfyUI 适配器及 E2E。
3. **`03-stage-mode-multi-voice-tts.md`**（`Blocked by: 02`）
   - 新增 `v96` `background_assets` 迁移与协议 DTO，落地零主模型 Token 开销的**舞台模式**（复用 `scene_review` 复盘与环境背景资产）；在 `native.visual-stage` 下落地默认关闭的可选**逐段点击多声线朗读（TTS）**（角色归因 + 声线配置 + `FloorProse.tsx` 懒加载点击朗读），守住 `budget.mjs <= 200 KB` 并通过 Playwright E2E。
4. **`04-worldsmith-studio-audience-skills.md`**（`Blocked by: 01`）
   - 落地 `SKILL.md` `audience: "writer" | "auditor" | "both"` + `bannedWords` 解析、存储与严格写手/审计隔离（契约测试断言 0 `auditor` 泄露入 `CompiledTurnIR`）；落地应用层对话式创世工坊 `worldsmith`（`core/src/assistant/worldsmith.ts`、`protocol/src/worldsmith.ts`、`server/src/routes-worldsmith.ts`、懒加载 `/worldsmith` Web 视图），原生产出 `world-codex` 故事与 `.dramaticer.zip` 并通过 E2E。
5. **`05-ui-ux-p2-polish-m5-gates.md`**（`Blocked by: 02, 03, 04`）
   - 完成 `UI_UX_AUDIT.md` 全部 P2 视觉打磨（修复 13 项未关项 `P2-1..P2-10`, `P2-12..P2-14`，核验 `P2-11`）、全站 `GLOSSARY.md` 命名一致审查、守住首屏预算（`<= 200 KB` JS / `<= 40 KB` CSS / 0 字体），并跑通全量 `pnpm check`（`G1–G10`、`G1=0`、`G2=0`、`G9=0`、`G10=0`）与全套 Playwright E2E。
6. **`06-p3-packaging-spike-report.md`**（`Blocked by: 05`）
   - 在隔离临时目录执行 4 套 P3 跨平台打包候选方案实测 Spike（`Node + node:sqlite + 托盘 + PWA`、`Electron`、`Tauri v2 + Sidecar`、`Node SEA`），记录体积、冷启、`sqlite-vec`/`fts5`/备份、防孤儿锁库、CORS/CSP 与 Windows Defender 实测数据到 `docs/dev/reports/p2-packaging-spike.md` 并写入 `docs/dev/HUMAN.md` 请求人类拍板 P3；完成 M5 全工程法证核查并**止步于 P3 执行之前**。

依赖拓扑：
```
01 ─┬─▶ 02 ──▶ 03 ──┐
    │               ├─▶ 05 ──▶ 06
    └─▶ 04 ─────────┘
```

## 核心接口契约

- **`packages/core/src/domain/host-extensions.ts` & `cordis-plugins.ts`**：
  - `StoryExtensionPluginContext` 新增 4 个窄钩子：`registerTool`、`registerBackgroundJob`、`registerDirectionContributor`、`registerTurnCommitHook`；`HostExtensions` 增补 `StoryPack` 扩展段编解码注册钩子；`UnitOfWork` / `StoryStore` 暴露受控 SQLite 扩展句柄；
  - `CORDIS_PLUGIN_CATALOG` 新增 `native.canon`（`origin: "native"`, `scope: "story"`, `capabilityGroup: "canon"`, `exclusivity: "additive"`, `uninstallPolicy: "retain"`），与既有 `native.visual-stage` 对齐。
- **`packages/core/src/domain/declarative-plugins.ts` & `declarative-parsers.ts`**：
  - `SkillPayload` 扩展 `audience?: "writer" | "auditor" | "both"`（缺省兼容 `"writer"`）与 `bannedWords?: readonly string[]`；新增 `parseSkillMarkdown()` 解析 YAML frontmatter `SKILL.md`。
- **`packages/core/src/store/migrations-v2.ts`**：
  - `03` 增量追加 `v96`（`background_assets` 表，纳入轻/全量备份且守住 `nodes_immutable`/`nodes_no_delete` Trigger 存续）；`04` 若需持久化创世工坊会话可复用 `assistant_conversations` 或增量迁移。
- **`packages/protocol/src/`（`G9 = 0` 唯一跨端权威）**：
  - `canon.ts`、`images.ts`（含 `ImageWorkflowRecord`、`CharacterVisualProfile.lockedFields`、`VisualDressState`/`VisualSlotPart`/`VisualSlotView` 及静态标签常量、`BackgroundAssetRecord`、`StageModeStateView`、`TtsVoiceConfig`、`TtsVoiceAssignment`）、`worldsmith.ts`（会话/草稿/流式回合/物化与导出契约）与 `skills.ts`（含 `SkillAudience`）全部由 `@dramaticer/protocol` 导出。
- **`packages/canon` & `packages/visual-stage`**：
  - 各自依赖 `@dramaticer/core`（与类型级/契约级的 `@dramaticer/protocol`），**零依赖 `@dramaticer/st-compat`**，在组合根 `packages/server/src/server.ts` 注册插件、后台 Worker 与专属 HTTP 路由；`packages/st-compat/src/image-import/` 可单向依赖 `@dramaticer/visual-stage`。

## 架构与不变量约束

- **I1 / I15（内核零 ST 与独立垂类包边界）**：`packages/core/src/` 保持零其他工作区包依赖、零 ST 术语（含注释）与零 `canon`/`images` 残留；`packages/server/src/` 除组合根 `server.ts` 外禁止直接导入 `@dramaticer/st-compat`、`@dramaticer/canon` 或 `@dramaticer/visual-stage`；`G1 = 0`、`G2 = 0`、`G10 = 0` 持续锁死。
- **I3（零未登记运行时依赖）**：`SKILL.md` 解析与 `.dramaticer.zip` 输出复用既有 `yaml` 与 `fflate`；P3 Spike 所需临时探针工具仅安装在隔离临时目录（`<appDataDir>/scratch/teamwork_tmp/`），**严禁污染仓库 `package.json` 或全局安装**，Spike 结束后彻底清理临时目录。
- **I4 / I8 / G6（不可变原文与零泄露三视图）**：维持 `nodes_immutable` 与无条件 `nodes_no_delete` Trigger；舞台模式背景、视觉 DNA 与 TTS 朗读仅从原文与只读状态/场景复盘派生，绝不修改 `nodes.raw`；`UI_UX_AUDIT` P2 修复与创世工坊不引入任何 `allow-same-origin`。
- **I6 / I7 / I11 / G8（单向不泄露、零主模型增量与纯手动写法）**：`auditor` 技能与 `bannedWords` **0 字节进入主写手 `CompiledTurnIR`**；舞台模式与逐段 TTS **0 增加主写手 LLM Token**，任何背景图异步生成受 `I11` 间隙预算与手动插图豁免口径约束；写法切换保持 100% 玩家手动。
- **G3 / G7 / G9 / 仓库卫生**：随着 `repos/canon.ts` 迁出，`scripts/gate-baseline.json` 中 `>1000` 行巨型文件豁免彻底清零；`packages/web/src/v4/` 不再直引 `@dramaticer/core`；全部跨端 DTO 通过 `G9` 静态扫描；Web 首屏守住 `<= 200 KB` gzip JS、`<= 40 KB` gzip CSS、`0` 打包字体；根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁修改、暂存或提交，禁止 `git add -A`。

## 不做

- **不执行 `P3` 打包与正式发布**：`06` 仅完成隔离临时目录的跨端打包 Spike 实测并输出报告交人类拍板，不在 `P2` 直接执行 P3 桌面包/Docker 打包或修改生产数据库引擎（仍用既有 `better-sqlite3`）。
- **不实施 Card-UI v2 二期实验项**：完整 `indexedDB` 垫片、非头跨楼分叉 `mutateFloors`、未确认卡片自发 `backgroundGenerate` 不属于 `P2` 范围。
- **不在单元测试联网或触碰私有数据（I2 / I10 / I14）**：NovelAI / ComfyUI 实网测试归入默认跳过的 `*.live.test.ts`，单元测试全部使用合成夹具与本地 mock。
