# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-03（p0a-kernel/05）：完成 `CompiledTurnIR` 缓存主干、废除 `request.rewrite`、拆除 `turn.ts` 旁路、冷热世界书分离、`story_kv` O(1) 修订号与 G4 门禁：
  - 新增 `context/compiler.ts` + `chat/turn-compiler.ts` 确立唯一 `CompiledTurnIR` 编译出口：统一把导演手记、写作条目、写作选项、规划准备、深回合自查/工作区与重 roll 纠正纳入预算与 `dropped` 追踪；支持有序多角色 `hotSuffix` 与 `assistantPrefill`（联动 `supportsPrefill` 透传/回落）；删除 `kernel-surface.ts`/`contracts.ts`/`turn-hooks.ts` 的 `request.rewrite` 旁路，改为显式 `TransportRewriter`（强制标 `cache-degraded` 与精确 `breakFloor`）。
  - 拆分 `lore` 为冷前缀 `lore_constant`（`history` 之前）与热尾缀 `lore_dynamic`（`history` 之后），抽离 `chat/lore-providers.ts` 与 `chat/history-provider.ts`（`chat/providers.ts` 缩减 433 行、`chat/turn.ts` 缩减 81 行）；默认原生模板协议段改回纯净 `WRITING_CONTRACT`（I13）。
  - 新增 `blocks/prompt-view-cache.ts`（按 `parserVersion + customStripTagsHash + regexFingerprint + rawHash` 缓存节点派生 prompt 视图）与 `store/revisions.ts`（复用 `story_kv` 维护 `lore_revision`/`writing_revision` 零 DDL 冲突，绑定 `pack-format.ts` 指纹实现 O(1) 失效重建）。
  - 默认 `maxTokens` 升级为按思考档位自适应（关闭 8192 / 低思考 16384 / 高思考 32768，受模型上限裁剪）；G4 静态/AST 门禁接入 `scripts/check-invariants.mjs` 并新增 15 轮字节稳定契约测试 `compiled-turn-g4.test.ts`。
  - 验证：`pnpm check`（311 文件，2,642 unit passed，7 live skipped）与 `v4-lore`/`v4-story`/`v5-inspector` Playwright E2E（10/10）全绿通过。

## 下一步
1. 完成 `p0a-kernel/06`（I11 后台硬预算含重试上限与显式豁免 + I6 手动切换 + G8）与 `p0a-kernel/07`（P0-a2 双水位块状滚动预热 + 多级缓存断点 BP1/BP2/BP3），收官 P0-a。
2. 顺带将 `blocks/prompt-view-cache.ts` 的 SHA-256 改为纯 JS 确定性哈希以消除 `vite build` 的 `node:crypto` 外置告警。
3. P0-a 收官后进入 `p0b-loops`（按 `02_architecture_v2_spec.md` §4 建 spec 与粗粒度工单）。

## 眼下要注意
- 根目录未跟踪的 `*_AUDIT.md` 不可提交，每次 `git add` 显式列出文件路径，不用 `git add -A`。
- `store/repos/stories.ts`（1027 行）与 `store/story-store.ts`（1009 行）贴近 G3 巨型文件基线，修改后须先跑 `biome check --write` 再验 `check-invariants`。
