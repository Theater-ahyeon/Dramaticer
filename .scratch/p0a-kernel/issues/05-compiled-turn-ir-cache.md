# 05：`CompiledTurnIR` 缓存主干 + 废 `request.rewrite` + 拆旁路 + G4 门禁

**What to build:** 彻底修复当前上下文组装与 KV Cache 的三重实盘击穿漏洞，确立唯一编译出口：
1. **结构化只读 `CompiledTurnIR`（支持多角色 `hotSuffix` 与尾预填充）**：主上下文组装器唯一产出带品牌标记的冻结对象 `{ coldPrefix, chapterArchives, historyBlocks[], hotSuffix[], contract, assistantPrefill? }`，并提供确定性序列化为 `LlmMessage[]`——`hotSuffix` 保持**有序多角色消息数组**（`system`/`user`/`assistant`），不拍扁为单条 `system` 文本；可选 `assistantPrefill` 位于最后一条 `user` 消息之后并与渠道体检 `supportsPrefill` 联动（不支持时回落 nudge 或告警）；默认 `maxTokens` 按思考档位自适应（关闭 `8192` / 低思考 `16384` / 高思考 `32768`，受模型上限裁剪）。
2. **废除 `request.rewrite` 与旁路拼接**：
   - 删除 `packages/core/src/plugins/kernel-surface.ts:68-89` 的通用任意消息数组改写钩子 `request.rewrite`（迁移存量调用方；ST 原样模式历史中插能力改为故事级显式终态序列化器 `Transport Rewriter`，触发时强制标记 `cache-degraded` 并在 Trace 记录精确击穿楼层）；
   - 拆除 `packages/core/src/chat/turn.ts:643-751` 的组装器外旁路追加（`withDirectorNotes`、`applyWritingEntries`、`appendExtra`、`rerollReason`），全部收编进主组装器并统一受预算与 `dropped` 记录管理。
3. **严格冷热分离 + 纯净正文默认协议**：
   - 拆分 `packages/core/src/chat/template.ts` 的 `lore` 槽位为 `lore_constant`（冷前缀：仅常驻常识）与 `lore_dynamic`（热尾缀：关键词/条件动态条目）；
   - 默认原生协议段改回纯净 `WRITING_CONTRACT`（去掉默认诱导输出 `<state_update>` / `<plot_note>` 的说明，旧协议仅作显式可选开关且默认关），确保 `WRITING_CONTRACT` 恒在最终 `user` 消息前/内且不被覆盖。
4. **节点级 prompt 视图缓存（含 `customStripTags`）+ `pack.ts` O(1) 版本号校验**：
   - 为 `historyBlocks` 增加按节点缓存的派生 prompt 视图（key = `parserVersion + customStripTagsHash + regexFingerprint`），支持故事/预设自定义剥离标签并防解析器微调静默击穿冷前缀；
   - 修复 `packages/core/src/context/pack-format.ts:82-98` 与 `pack.ts:63-90`：复用现有 `story_kv` 存储单调递增 `lore_revision` 与 `writing_revision`（零 DDL 迁移，彻底避免与 `p0a-kernel/03` 在 `migrations.ts` 上产生并行合并冲突，同时适配上千条世界书大卡 O(1) 校验），复用指纹绑定上述版本号，改设定/拨盘后同楼重 roll 100% O(1) 失效重建。
5. **上线 G4 门禁**：绑定行为端口——AST 棘轮扫描组装器外构造 `LlmMessage`、任何原样布局变体强制标 `cache-degraded`、合成 15 轮对话断言连续多轮冷前缀字节 100% 一致、改设定内容 `pack` 100% 失效。

**Blocked by:** p0a-kernel/02

**Status:** done

- [x] `kernel-surface.ts` 不再暴露无约束的 `request.rewrite` 钩子；所有原生上下文均经 `CompiledTurnIR` 唯一出口组装并受统一预算与 `dropped` 追踪
- [x] `CompiledTurnIR` 保持有序多角色 `hotSuffix`（`system`/`user`/`assistant`）与可选 `assistantPrefill` 透传/回落逻辑；默认 `maxTokens` 按思考档位自适应（8K/16K/32K 且受模型上限裁剪）
- [x] `lore_constant` 位于 `history` 之前、`lore_dynamic` 位于 `history` 之后；动态世界书条目增减时冷前缀字节 0 变化
- [x] 默认原生模板协议段为纯净 `WRITING_CONTRACT`（不含默认 `<state_update>` / `<plot_note>` 诱导）；`turn.ts` 不再在组装器外追加 `LlmMessage`
- [x] 修改 `lore_entries` 文本或写作设置时递增 `lore_revision`/`writing_revision`，同楼重生成 100% O(1) 触发 `context_pack` 失效重建；节点派生 prompt 视图按 `parserVersion + customStripTagsHash + regexFingerprint` 缓存命中
- [x] G4 契约测试与 AST 棘轮接入 `pnpm check` 全绿，现有 `pnpm e2e` 无回归

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.3、§3(G4)

## Comments
可与 `p0a-kernel/03`、`p0a-kernel/04` 在独立 Git worktree 并行开发（`lore_revision`/`writing_revision` 复用 `story_kv`，不触碰 `migrations.ts`，与 `03` 零迁移版本号冲突）。默认 `maxTokens` 升级为思考档位自适应时，同步更新校验旧 `4096` 默认值的单测断言至新档位表。
完成：2026-12-03 落地 `context/compiler.ts` + `chat/turn-compiler.ts` 唯一 `CompiledTurnIR` 出口、废除 `request.rewrite` 并引入故事级显式 `TransportRewriter`（强制标 `cache-degraded`）、拆分 `lore_constant`/`lore_dynamic` 并迁出 `chat/{lore-providers,history-provider}.ts`（`providers.ts` 缩减 433 行、`turn.ts` 缩减 81 行）、默认协议段改回纯净 `WRITING_CONTRACT`、落地 `blocks/prompt-view-cache.ts` 与 `store/revisions.ts`（`story_kv` O(1) 修订号）、自适应默认 `maxTokens`（8K/16K/32K）与 G4 门禁；`pnpm check`（311 文件 2642 单测）与 `v4-lore`/`v4-story`/`v5-inspector` Playwright E2E（10/10）全绿通过。
