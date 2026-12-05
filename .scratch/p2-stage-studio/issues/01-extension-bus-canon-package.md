# 01：L0 扩展总线最小拓宽与 `packages/canon` 独立工作区包抽离

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §1.3 & §4 `P2` 第 ② 项，在守住极简 5 点总线（`G10 = 0`）与 `G1 = 0` / `G2 = 0` 的前提下，最小拓宽 L0 插件注册端口并将原著同人子系统（`canon`）完整抽离为独立可开关工作区包 `packages/canon`（`@dramaticer/canon`），同时消除全仓唯一残留的 `>1000` 行巨型文件豁免（`store/repos/canon.ts` 2,486 行）：
1. **最小拓宽 L0 `StoryExtensionPluginContext` 与 `StoryPack` / `UnitOfWork` 扩展访问（`packages/core/src/domain/`、`store/`、`plugins/`、`direction/`、`background/`、`chat/`）**：
   - 在 `packages/core/src/domain/host-extensions.ts` 为 `StoryExtensionPluginContext` 新增 **4 个窄扩展钩子**（保持 L0 领域中性、零 ST/原著概念，通过 Deletion Test，守住 `G10 = 0`）：
     - `registerTool(spec, executor)`：替代 `chat/turn-lifecycle.ts` 与 `chat/turn.ts` 对扩展工具的硬编码引用；
     - `registerBackgroundJob(kind, handler)`：替代 `background/job-plugins.ts` 对非核心后台任务的硬编码分支；
     - `registerDirectionContributor(contributor)`：替代 `direction/view.ts` 对原著时间线与 `canonPicks` 的直接导入；
     - `registerTurnCommitHook({ afterFloorCommit?, onSceneLog?, onReplayStage? })`：替代 `server/turns.ts`、`background/scene-log-job.ts`、`background/replay-staging.ts` 对 `pendingAdvance` / `canonCursors` 的硬编码调用；
   - 在 `HostExtensions` 增加 `registerStoryPackSection(...)`（供独立包参与 `.dramaticer.zip` `story-pack-codec.ts` / `story-pack-io.ts` 无损往返，不再让 `core/src/store/` 硬编码原著或生图序列化）；
   - 在 `UnitOfWork` / `StoryStore` 暴露受控的扩展事务/SQLite 句柄端口，使独立工作区包能在主流程同一同步防 `async` `BEGIN IMMEDIATE` 事务内原子提交自身表（守住 `G5` ACID）；
   - 在 `packages/core/src/domain/cordis-plugins.ts`（`CAPABILITY_GROUPS` 已声明 `"canon"`）注册 `native.canon` 描述符（`origin: "native"`、`scope: "story"`、`capabilityGroup: "canon"`、`exclusivity: "additive"`、`uninstallPolicy: "retain"`），支持按故事在插件控制台开关且停用保留 `story_canon` / `canon_cursors` / `canon_event_edits`。
2. **抽离独立工作区包 `packages/canon`（`@dramaticer/canon`）并内聚拆分巨型文件**：
   - 新建工作区包 `packages/canon/`（`package.json`、`tsconfig.json`、`src/`、`test/`），并在根 `tsconfig.json` 与 `vitest.config.*` 注册工程引用；依赖仅限 `@dramaticer/core`（以及类型/DTO 层 `@dramaticer/protocol`，零依赖 `@dramaticer/st-compat`）；
   - 将 `packages/core/src/canon/*`（14 文件）、`packages/core/src/domain/canon*.ts`（4 文件）、`packages/core/src/store/repos/canon.ts`（2,486 行）及 `packages/server/src/{canon-worker.ts,routes-canon.ts}`（1,105 行）完整迁入 `packages/canon`；
   - **内聚拆分消除巨型文件**：将原 `repos/canon.ts`（2,486 行）与 `routes-canon.ts`（1,105 行）按领域职责拆为内聚子模块（如 `CanonBookRepo` / `CanonExtractionRepo` / `CanonStoryRepo` 与按书库/抽取/故事游标划分的路由模块，单文件控制 `<= 600` 行，禁止 `*-part2`/`*-misc`）；
   - 保留 `core/src/store/migrations*.ts` 既有的 `v76–v81` 建表历史以维持存量旧库前向迁移（`G7`）与 `backup.ts` 单文件 SQLite 快照一致；清理 `core/src/index.ts`、`store/story-store*.ts`、`chat/providers.ts`、`chat/world-providers.ts`、`chat/story-assembler.ts` 中对 `canon` 的全部直接导入，统一经 `native.canon` 插件装配与 L0 扩展钩子接入。
3. **组合根装配、门禁更新与完整迁移验证（`packages/server`、`scripts/`）**：
   - 在组合根 `packages/server/src/server.ts` 注册 `@dramaticer/canon` 插件、后台 Worker 与 HTTP 路由；`packages/server/src/routes-backup.ts` 改通过通用后台 Worker 暂停/恢复接口协作，不直接依赖 `@dramaticer/canon`；
   - 更新 `scripts/check-invariants.mjs`：从 `OWNERSHIP` 移除已迁出的 `canon`，将 `SERVER_ST_COMPAT_ROOTS` 泛化为组合根包边界检查（覆盖 `st-compat` 与独立垂类包不得在 `server.ts` 之外直引），运行 `node scripts/check-invariants.mjs --write-baseline` 确认 `scripts/gate-baseline.json` 中 `store/repos/canon.ts` 消失（全仓 `>1000` 行文件豁免清零），守住 `G1 = 0`、`G2 = 0`、`G9 = 0`、`G10 = 0`；
   - 将既有 `packages/core/test/canon*.test.ts` 与 `packages/server/test/canon*.test.ts` 迁移/补齐至 `packages/canon/test/`，新增 `native.canon` 故事作用域开关（含 `retain` 留存、`.dramaticer.zip` 往返、L0 钩子协同 `DirectionView` / `Replay`）单测与 `v5-canon*.spec.ts` E2E 回归验证。

**Blocked by:** none

**Status:** done

- [x] `StoryExtensionPluginContext` 落地 4 个窄钩子（`registerTool`、`registerBackgroundJob`、`registerDirectionContributor`、`registerTurnCommitHook`）及 `StoryPack` / `UnitOfWork` 受控扩展端口，`G10 = 0`
- [x] `CORDIS_PLUGIN_CATALOG` 注册 `native.canon`（`scope: "story"`、`capabilityGroup: "canon"`、`exclusivity: "additive"`、`uninstallPolicy: "retain"`），支持按故事热开关且 `retain` 不毁表
- [x] `packages/canon` 独立工作区包建立并完整迁移 `core/src/canon/*`、`domain/canon*.ts`、`store/repos/canon.ts` 与 `server/{canon-worker,routes-canon}.ts`，`repos/canon.ts` 与 `routes-canon.ts` 已内聚拆分（单文件 `<= 600` 行）
- [x] `packages/core/src/` 零 `canon` 残留引用；`packages/server/src/` 仅组合根 `server.ts` 装配 `@dramaticer/canon`；`packages/protocol` 与 `packages/canon` DTO 对齐且 `G9 = 0`
- [x] `scripts/check-invariants.mjs` 更新 `OWNERSHIP` 与组合根边界并 `--write-baseline`，`scripts/gate-baseline.json` 彻底清零 `>1000` 行巨型文件豁免，`G1 = 0`、`G2 = 0`、`G10 = 0`
- [x] 迁移与新增单测（含 `native.canon` 开关/`retain`/事务 ACID/故事包往返）及 `v5-canon*.spec.ts` Playwright E2E 全部通过，`pnpm check` 全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/canon/test/`
- `pnpm --filter @dramaticer/web exec playwright test e2e/v5-canon.spec.ts e2e/v5-canon-start.spec.ts e2e/v5-canon-page.spec.ts e2e/v5-canon-window.spec.ts`

规格：`.scratch/p2-stage-studio/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §0.2、§1.1–§1.4、§3(`G1`/`G2`/`G3`/`G5`/`G9`/`G10`)、§4(`P2` ②)

## Comments
完成：2026-12-05 完成 L0 `StoryExtensionPluginContext` 4 个窄钩子、`HostExtensions.storyPackSections`、`UnitOfWork`/`StoryStore` `SqliteExtensionPort`、`native.canon` 目录登记与独立工作区包 `@dramaticer/canon`（34 源文件均 <= 530 行、G9 = 0、`gate-baseline.json` 清零 >1000 行巨型文件），`pnpm check`（348 文件 / 2872 用例）与 `v5-canon*.spec.ts`（22/22 E2E）全绿。
Wave 2 修复：2026-12-05 为 `.dramaticer.zip` 跨库 `importSection` 补齐 `canon_books`/`canon_events` 外键守卫（含冲突 `book_id` 防误绑）与 `ALLOWED_CANON_TABLE_COLUMNS` 列白名单，并新增跨库与列过滤集成测试（`packages/canon/test/` 7 文件 / 49 用例通过）。
