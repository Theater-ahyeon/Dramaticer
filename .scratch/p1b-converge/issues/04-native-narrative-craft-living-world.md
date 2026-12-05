# 04：创作交互与活体世界 `native.narrative-craft` & `native.living-world`

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §2.1 & §2.5 的创作高频交互插件 `native.narrative-craft`（物理 IC/OOC 分离、I4 段落级局部重写、一键切场、30s 开局校准、文风示范与升级版原生写作拨盘）与三层活体世界插件 `native.living-world`，并将「规划」写法下沉为可手动开启的实验插件：
1. **物理 IC / OOC 分离（严守 I4 与 I8，`store` / `blocks` / `context` / `chat` / `web`）**：
   - 在 `packages/core/src/store/migrations-v2.ts` 新增增量迁移扩展 `node_metadata` 只读列：`ooc_directive TEXT`、`turn_kind TEXT NOT NULL DEFAULT 'normal' CHECK (turn_kind IN ('normal', 'director_cue'))`、`rewrite_source_node_id TEXT`、`rewrite_range_json TEXT`（不动 `nodes` 表与 `nodes_immutable`/`nodes_no_delete` Trigger）；
   - **IC + OOC 附注**：IC 正文入 `nodes.raw`，OOC 指令写入 `node_metadata.ooc_directive`，仅当轮进入超薄 `hotSuffix`，下一轮历史视图零残留；
   - **纯 OOC 导演推进**：写入带 `node_metadata.turn_kind = "director_cue"` 的不可变锚点节点，在前端阅读流渲染为可折叠「导演提示」微标，在 `historyBlocks` prompt 视图中自动剥离（I8），完整保留分支树、重写与 swipe 能力；前后端 `@dramaticer/protocol` 与输入框支持显式切换 IC / OOC / 附注发送。
2. **严格守死 I4 的段落级局部重写 / 截断续写（`blocks/parser.ts`、`chat/`、`server`、`web`）**：
   - 在 `blocks/parser.ts` 实现 `parseBlocks` 段落边界守卫，仅允许在完整正文段落内框选（禁止跨未闭合块标签或跨段落边界）；
   - 模型仅生成目标替换片段；服务端拼合 `prefix + rewritten + suffix` 后经 `NodesPort`（带 `expectedHeadId`/`expectedRevision` CAS）创建**同父兄弟节点**并切换 `head`，在 `node_metadata` 记录 `rewrite_source_node_id` 与 `rewrite_range_json`，**绝不 `UPDATE nodes`**；原稿完整保留在兄弟节点中支持随时 swipe 撤回；Web 端实现选中段弹出「改这句 / 局部重写 / 从此处截断续写」交互。
3. **一键切场、30s 开局校准、文风示范与升级版写作拨盘（`native.narrative-craft`）**：
   - **一键切场 / 跳时间（Scene Cut）**：前端触发后原子完成本场 `scene_review` 触发、推进世界时钟并开启下一轮新 `SceneAnchorBlock`；
   - **可选 30 秒开局校准（Session Zero）**：新建故事后可选快速对齐主角切入点、初始关系张力与 2–3 段**文风示范片段（Style Exemplars）**，降低前 10 楼重 roll 率；
   - **写作拨盘 SSOT 升级（`domain/writing.ts`、`settings/writing.ts`、`chat/turn-compiler.ts`、`protocol`、`web`）**：补齐**双人称独立配置（主角人称 × 角色人称）**、**输入处理三档（严格防抢话 / 仅扩写润色 / 允许顺势推进少量动作）**、**防媚 User 与去油腻开关**、修复既有 `steer` 行为异常，并把文风示范片段注入编译管线，消除前后端拨盘枚举散落问题。
4. **三层活体世界 + 节奏锁（`native.living-world`，重构 `memory/npc-agenda.ts` & `background/job-plugins.ts`）**：
   - **第一层（0-LLM 每楼确定性时钟）**：每楼纯代码推进离场 NPC 议程时间轴（`dueAtStoryTime`）；
   - **第二层（条件命中异步单点 `offscreen_tick`）**：仅当 `dueAtStoryTime` / `triggerLocation` / `triggerEventTag` 命中且在 I11 预算内时，派发带硬 **`viewpoint` 掩码**（不泄密）的异步单点推演；
   - **第三层（受节奏锁调控的待触发幕后提案）**：产出「待触发幕后提案（Pending World Beats）」与可选折叠 `<background>` 幕间卡片（不污染主历史），在高潮或亲密场次受节奏锁缓行、不强行破门抢戏；保留章末宏观补全兜底。
5. **「规划」写法下沉为手动开关实验插件（严守 I6）**：
   - 将原耦合在 `chat/turn.ts` 与 `story_kv` `"writingMode"` 的 `规划`（`plan`）写法收归为独立可选实验插件（在 `次世代原生` 组合默认关闭，玩家可在功能控制台或写作「实验」区**纯手动切换**启用），主界面默认露出 `快速` 与 `深度` 两种写法，**绝不新增任何程序自动改写 `turnMode` 的代码路径**（通过 G8 静态扫描与 E2E 验证）。

**Blocked by:** 01, 02, 03

**Status:** done

- [x] `migrations-v2.ts` 新增增量迁移扩展 `node_metadata`（`ooc_directive`、`turn_kind`、`rewrite_source_node_id`、`rewrite_range_json`）；纯 OOC `director_cue` 在 `historyBlocks` 自动剥离（I8），IC+OOC 附注仅进当轮 `hotSuffix`
- [x] 段落级局部重写 / 截断续写经 `parseBlocks` 校验并用 `NodesPort` CAS 创建同父兄弟节点，绝不 `UPDATE nodes`（G6），原稿可通过 swipe 切回
- [x] 一键切场（`scene_review` + 时钟 + 新 `SceneAnchorBlock`）、可选 30s Session Zero 校准、文风示范片段与升级版写作拨盘（双人称/三档输入/防媚去油腻/`steer` 修复）全链路贯通
- [x] `native.living-world` 三层活体世界落地（0-LLM 时钟 → `viewpoint` 掩码异步 `offscreen_tick` → 节奏锁 Pending World Beats + 可选 `<background>` 卡片，符合 I11 `<= 2N`）
- [x] `规划`（`plan`）写法下沉为默认关闭、纯手动切换的可选实验插件（`G8` 扫描程序写 `turnMode` = 0）
- [x] `pnpm check`、相关单测（IC/OOC 剥离、局部重写 CAS/I4、三层活体世界时钟与掩码、`G6`/`G8`）全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/i4-cas-g6.test.ts packages/core/test/narrative-craft.test.ts packages/core/test/living-world.test.ts packages/core/test/background-budget-g8.test.ts`

规格：`.scratch/p1b-converge/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.1、§2.5、§3(G6/G8/G9)、§4(`P1-b` `04`)

## Comments
完成：2026-12-05 落地 `native.narrative-craft` 与 `native.living-world`（迁移 `v92`/`v93`、物理 IC/OOC 分离与 `director_cue` I8 剥离、I4 同父兄弟节点 CAS 局部重写/截断续写、一键切场、30s Session Zero + 文风示范 + 写作拨盘 SSOT 升级与 `steer` 修复、三层活体世界与节奏锁、纯手动 `native.plan-mode` 隔离及 `SelectionRewritePopover` DOM 加固）；Iteration 2 验证波通过 `pnpm check`（336/336 文件、2811/2811 用例）、`budget.mjs`（141.1/200 KB JS，17.7/40 KB CSS）、8 项 Playwright E2E（42/42）、12/12 对抗套件与 10/10 实证探针及法证审计（CLEAN）。
