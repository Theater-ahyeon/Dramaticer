# 06：I11 后台硬预算（含重试与豁免口径）+ I6 手动切换 + G8 门禁

**What to build:** 把目前仅停留在文档注释里的 I11（每楼后台均摊 ≤ 2 次）与 I6（写法纯手动切换）升级为运行时硬约束与机器门禁：
1. **I11 后台调用硬预算控制器**：在 `packages/core/src/background/` 落地故事级预算核算与准入控制——
   - 常规间隙任务（`scene_log`、`scene_archive`、章末清点、预跑、`offscreen_tick`）计入 `≤ 2 * confirmedFloors` 均摊配额；
   - **自动重试计入 `2N` 配额且单楼自动重试上限为 1 次**，防止上游 API 抖动时静默打爆预算；
   - **显式豁免清单**（单独记账、检视器分栏展示，不挤占常规配额）：一次性导入任务（如原著整书抽取）、玩家开启的剧情插图、用户主动触发的 `Replay from Node`；
   - 超预算时按优先级延后低优后台任务并将跳过原因写入 Trace 与检视器。
2. **I6 手动切换守卫与 G8 门禁**：
   - 确保核心与服务端不存在任何非用户显式操作路径自动修改 `turnMode`；
   - 落地 **G8 门禁**：① 假时钟合成 20 楼跑完整后台调度队列（含模拟上游 429/500 自动重试），断言计费后台调用总数严格 `≤ 40` 且超限被拦有记录；② 测试/静态断言程序自动路径写 `turnMode` 次数 = 0。

**Blocked by:** p0a-kernel/03, p0a-kernel/04

**Status:** done

- [x] `background/` 落地 I11 预算控制器，单楼自动重试硬上限 = 1 且计入 `2N` 配额
- [x] 一次性导入、插图、用户主动 `Replay from Node` 走显式豁免口径并独立计数，不与常规间隙预算混淆
- [x] 假时钟合成 20 楼（含故障重试与豁免任务混合）G8 契约测试断言常规后台调用 `≤ 40`，超预算任务被有序延后并记录原因
- [x] I6 测试确认无任何程序自动路径修改故事 `turnMode`
- [x] G8 接入 `pnpm check` 并全绿通过

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.5、§3(G8)

## Comments

完成：2026-12-03 落地 L0 `domain/background.ts` 与 `background/budget.ts`（I11 `2N` 硬预算控制器、含 `regularLimit === 0` 与 `maxAttempts` 封顶、基于 `story_kv` 的单楼真实重试计数、可重复 `story` 任务按 `anchor_node_id` 变更重开并刷新未执行 `pending` 锚点且保留 `llm_calls`、三类显式豁免独立记账及优先级延后同态去重记录）、`LlmRouter`/`LlmAllChannelsFailedError.totalAttempts`/`createFallbackClient` 多轮与保底调用累计计量、`drain.ts`（`BackgroundJobType.client` 统一计量 `plannerClient` 与 `deferBackgroundJob` 零调用回滚）、`explainNode` 预算事件输出、G8 AST/契约/回归测试，打通 `StoryJobsView.budget`（传入活动注册表并对齐 `image_organize` 为 `regular`），通过 `pnpm check`（2664 unit）、`server`/`web` 构建及 `budget.mjs`。
