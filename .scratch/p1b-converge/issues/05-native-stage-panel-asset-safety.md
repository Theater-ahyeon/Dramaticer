# 05：原生声明式舞台面板 `native.stage-panel`、资产安全网与 G9 门禁

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §1.3 & §2.6 的原生零代码声明式状态面板 `native.stage-panel`、三开局统一 Persona 人设库、SQLite 在线轻/全量备份恢复、基于现有 `fflate` + `yaml` 的开放可读 `.dramaticer.zip` 原生无损故事包，以及 **`G9`** 静态 DTO 扫描门禁：
1. **声明式原生状态面板 `native.stage-panel`（Tier 1 零代码，`domain/declarative-plugins.ts`、`declarative-parsers.ts`、`plugins/declarative.ts`、`web`）**：
   - 在 `DECLARATIVE_PLUGIN_KINDS` 新增 `"stage-panel"`（`stage_panel` 声明式定义），内置 **5 种安全只读组件**：`stat_bars`（数值条）、`kv_grid`（键值网格）、`entity_cards`（人物/地点卡片）、`inventory_list`（持有物清单）、`relation_list`（关系清单）；
   - 只读绑定 `world-codex` 与台账快照（绝不执行 JS、绝不挂载 iframe、天然适配暗色主题与移动端，严守 I8/I16/I18）；在故事停靠栏/舞台区提供原生渲染视图，支持开箱即用。
2. **三开局路径统一 Persona 人设库（`store`、`protocol`、`server`、`web/src/v4/NewStoryDialog.tsx`）**：
   - 新增 `personas` SQLite 表（增量迁移 `migrations-v2.ts`）与仓储/端口：支持全局人设模板（名称、外貌/身份描述、默认绑定世界角色槽、更新时间戳）CRUD；
   - 在 `@dramaticer/protocol` 导出 Persona DTO，在 `server` 提供 `/api/personas*` 接口；
   - 在 `NewStoryDialog.tsx` 统一接入全部 **3 条开局路径**（`card` 角色卡、`blank` 空白开局、`canon` 原著同人，并顺带覆盖 `chat` 导入）的 Persona 选择器与内联新建入口，替代此前仅 `canon` 自定义身份可用的割裂体验。
3. **SQLite 在线轻/全量备份与恢复（`core`、`protocol`、`server`、`web`）**：
   - **秒级轻备份（仅 SQLite）**：暂停/静默后台写队列与 WAL checkpoint 后执行在线热备份导出（`VACUUM INTO` / `.backup()`），不阻塞读；
   - **完整归档备份与恢复（SQLite + `data/media/` 外置媒体）**：打包数据库与 `data/media/`；恢复时原子停止后台调度、校验归档完整性与不可变 Trigger（`sqlite_master`）、替换或还原后**递增全部作用域 `revision` 并清空缓存与运行时**；接通 `@dramaticer/protocol`、`/api/backup*` / `/api/restore*` 与设置页安全网界面。
4. **开放可读 `.dramaticer.zip` 原生无损故事包（零新 npm 依赖，严守 I3）**：
   - 直接复用已登记在 `docs/dev/DEPENDENCIES.md` 的 **`fflate`（`^0.8.3`）与 `yaml`（`^2.9.1`）**，**严禁新增任何外部 npm 依赖**；
   - 定义公开可读的目录契约：`manifest.yaml` + `world.yaml` + `entities/*.md` + `relations.yaml` + `rules.yaml` + `style.md` + `timeline.jsonl` + `media/`（涵盖 `world-codex`、不可变楼层树与元数据、`player_edits`、`sandbox_storage`（M5 清单预留）、写作设置与外置媒体）；
   - 通过 `content.codec` 扩展点实现无损导出（`GET /api/stories/:id/export-pack`）与校验回导（`POST /api/stories/from-pack`），完整契约定义于 `@dramaticer/protocol`，脱离 ST PNG EXIF 限制并可在测试验证导出→重新导入零信息丢失。
5. **落地并执行 `G9` 静态 DTO 扫描门禁（`scripts/check-invariants.mjs`、`packages/protocol/`）**：
   - 在 `scripts/check-invariants.mjs` 落地 **`G9`** 静态 AST/扫描棘轮：校验 `packages/server/src/` HTTP JSON 响应边界与 `packages/web/src/api/` 请求/响应 DTO 均源自 `@dramaticer/protocol`，阻止 `server` 与 `web` 绕过 `protocol` 手写平行跨端 DTO；必要时运行 `--write-baseline` 锁定合法基线并确保 `G9` 在 `pnpm check` 中生效。

**Blocked by:** 01, 02

**Status:** done

- [x] `declarative.ts` / `domain/declarative-plugins.ts` 支持 `stage-panel` 与 5 种内置安全组件（`stat_bars`、`kv_grid`、`entity_cards`、`inventory_list`、`relation_list`），零 JS/零 iframe 只读渲染
- [x] Persona 人设库落地（`personas` 迁移、`@dramaticer/protocol`、`/api/personas*`），`NewStoryDialog.tsx` 的 `card`/`blank`/`canon`（及 `chat`）全部支持选取/创建 Persona
- [x] SQLite 在线轻备份（仅 DB）与完整备份/恢复（DB + `data/media/`，WAL 静默 + 停后台 + 递增 revision + 清缓存 + 校验不可变 Trigger）贯通前后端
- [x] `.dramaticer.zip` 原生无损故事包导出/回导上线（复用 `fflate` + `yaml`，`package.json` 零新增依赖 I3），往返导入导出无损测试通过
- [x] `scripts/check-invariants.mjs` 落地 **`G9`** 静态 DTO 扫描门禁并锁定基线，`pnpm check` 与相关单测全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/stage-panel.test.ts packages/core/test/story-pack-zip.test.ts packages/server/test/backup-restore.test.ts packages/protocol/test/protocol.test.ts`

规格：`.scratch/p1b-converge/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.3、§2.6、§3(G9)、§4(`P1-b` `05`)

## Comments
完成：2026-12-05 交付原生声明式状态面板 `native.stage-panel`（5 种零 JS/零 iframe 只读组件：`stat_bars`、`kv_grid`、`entity_cards`、`inventory_list`、`relation_list`）、`v94` `personas` 统一模板库（覆盖 `card`/`blank`/`canon`/`chat` 开局与 `/api/personas*`）、SQLite 在线轻/全量备份与原子恢复（停后台队列、校验归档与不可变 Trigger、递增 revision 并清缓存）、基于现有 `fflate`+`yaml` 零新增 npm 依赖（I3）的开放可读 `.dramaticer.zip` 无损故事包，以及 `scripts/check-invariants.mjs` + `gate-baseline.json` 的 `G9` 静态 DTO 扫描棘轮；Iteration 3 验收全过：`pnpm check`（340/340 文件、2831/2831 用例，含 `G9`）、`budget.mjs`（144.1/18.2 KB）、8 项 Playwright E2E（42/42）、6 套件（55/55）与 15 楼双往返实证探针（PASS）及法证审计（CLEAN）。
