# 03：零主模型开销舞台模式与可选逐段多声线朗读（TTS）

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §0.1 & §4 `P2` 第 ① 项的舞台呈现与朗读能力：在 `native.visual-stage` 可选开关控制下，复用 `scene_review` 场景复盘与台账状态实现**零主写手 Token 增量**的「舞台模式」（Stage Mode）与默认关闭的可选**逐段点击多声线朗读（TTS）**：
1. **`background_assets` 持久化（`v96`）与舞台投影协议（`packages/core/src/store/migrations-v2.ts`、`packages/protocol`、`packages/visual-stage`）**：
   - 在 `packages/core/src/store/migrations-v2.ts` 新增增量迁移 `v96`：创建 `background_assets(id, story_id, scene_key, location, mood_tag, prompt_summary, media_path, source_node_id, created_at, updated_at)` 表（遵守 `I4` 不动 `nodes_immutable`/`nodes_no_delete` Trigger，`story-level` 锚定、`retain` 卸载策略，并纳入 SQLite 轻/全量备份与恢复及前向迁移 G7 校验）；
   - 在 `packages/protocol/src/images.ts`（或 `stage.ts` 再由 `index.ts` 导出）定义 `BackgroundAssetRecord`、`BackgroundAssetUpsertInput`、`StageModeStateView`（当前舞台背景资产、在场角色视觉/立绘层、场景复盘氛围摘要）、`TtsVoiceConfig`、`TtsVoiceAssignment`、`TtsStorySettings`（守住 `G9 = 0`）；
   - 在 `packages/visual-stage` 实现 `BackgroundAssetsRepo` 与纯投影构建器：读取既有的 `scene_archives` / `story_kv["memory.scene_motivations:*"]`（`scene_review` 复盘成果）与当前分支 `state_snapshots`（地点、时间、氛围、在场角色与视觉 DNA），**0 次追加主写手 LLM 调用且 `CompiledTurnIR` 增加 0 token**（G4/I11）；若玩家主动触发或开启可选背景生图，走 `world.gapJob` 后台生成并严格遵循 `I11` 间隙预算与手动插图豁免口径，绝不阻塞正文输出。
2. **可选舞台模式界面与交互（`packages/visual-stage` server 路由、`packages/web/src/v4/`）**：
   - 在 `packages/visual-stage` 注册舞台路由：`GET /api/stories/:id/stage`（返回 `StageModeStateView`）、`POST /api/stories/:id/stage/background`（绑定或异步生成场景背景资产）、`GET/PUT /api/stories/:id/tts`（读写声线配置）；仅在 `native.visual-stage` 启用时激活；
   - 在故事页提供可随时开关的**懒加载舞台模式视图**（`React.lazy` 独立分块，展示舞台背景图层、在场角色与场景氛围提示，遵守 `GLOSSARY.md` 中文词汇与纸墨风格，严禁玻璃模糊或装饰渐变），停用插件时优雅隐藏且保留全部 `background_assets`（`retain`）。
3. **可选逐段点击多声线朗读（TTS）与体积守恒（`packages/visual-stage`、`packages/web/src/v4/FloorProse.tsx`）**：
   - 在 `native.visual-stage` 插件选项下新增默认关闭的「逐段点击朗读」开关与角色声线配置面板：
     - **零主模型开销角色归因**：在 `packages/visual-stage` 实现确定性段落归因器（结合故事 `entities` 别名、引号对话与前后文指代推断发言角色或旁白，映射至玩家为各角色配置的声线；**绝不向主写手模型追加任何舞台/朗读格式指令或 Token**）；
     - **双渠道播放适配**：默认支持浏览器原生 `window.speechSynthesis` 多音色/语速配置，同时支持可选本地/OpenAI 兼容 TTS HTTP 代理端点（服务端代理严格复用 SSRF 防护，单元测试零联网 `I10`）；
     - 在 `FloorProse.tsx` 仅当 `native.visual-stage` 与 TTS 子开关均开启时渲染轻量分段点击朗读按钮与播放状态指示；代码拆分为懒加载模块确保 `packages/web/scripts/budget.mjs` 首屏 JS 保持 `<= 200 KB` gzip。

**Blocked by:** 02

**Status:** done

- [x] `migrations-v2.ts` 新增 `v96` `background_assets` 表并纳入轻/全量备份与前向迁移 `legacy-migration-g7.test.ts` 校验
- [x] `@dramaticer/protocol` 导出 `BackgroundAssetRecord`、`StageModeStateView`、`TtsVoiceConfig` / `TtsVoiceAssignment` 契约且 `G9 = 0`
- [x] 实现零主模型 Token 开销舞台模式：单测断言开启舞台模式/TTS 前后 `compileChatTurn` 产出的 `CompiledTurnIR` 字节完全一致（0 token 增量），背景生成不阻塞正文且符合 `I11`
- [x] 实现逐段确定性角色归因与可选点击多声线朗读（默认关闭，支持 `speechSynthesis` 与可配置兼容端点，服务端代理含 SSRF 守卫）
- [x] Web 舞台模式视图与朗读控制全中文化（无英文 schema 键）、懒加载打包后 `budget.mjs` 维持 `<= 200 KB` gzip JS / `<= 40 KB` gzip CSS / `0` 字体
- [x] 单测覆盖舞台状态投影、零 Token 增量契约、`v96` 迁移与多声线归因；Playwright E2E 覆盖舞台模式与 TTS 开关交互，`pnpm check` 全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/visual-stage/test/ packages/core/test/legacy-migration-g7.test.ts`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm --filter @dramaticer/web exec playwright test e2e/v5-stage-mode-tts.spec.ts`

规格：`.scratch/p2-stage-studio/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §0.1、§3(`G4`/`G7`/`G8`/`G9`)、§4(`P2` ①)

## Comments
完成：2026-12-05 新增 `v96` `background_assets` 表与前向迁移/备份校验、零主模型 Token 增量舞台模式投影与 `illustration_stage_background` 豁免后台任务、默认关闭的确定性多声线归因与双渠道 TTS（含防混淆/自端口/DNS 重绑定 SSRF 代理及 `.dramaticer.zip` 脱敏）、懒加载纸墨风 Web 舞台模式与朗读面板；Verification Wave（Reviewer APPROVE / Challenger PASSED / Auditor CLEAN）全量复核通过：`pnpm build` + `budget.mjs`（157.3/200 KB JS、19.2/40 KB CSS、0 字体）、`pnpm check`（353/353 文件、2906 passed、7 skipped、`G1=0`/`G2=0`/`G9=0`/`G10=0`）及 `e2e/v5-stage-mode-tts.spec.ts`（8/8 passed）。
