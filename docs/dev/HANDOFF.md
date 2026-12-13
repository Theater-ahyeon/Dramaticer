# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13（**终态直接构建 Stage 2 四路并行合龙并推送，继 `WS-0` + Stage 1 后全绿落地**）：
  - **Stage 2 · Stream A（五大王牌界面与死工坊清零，净删 723 行）**：顶栏实时 KV-Cache 省钱徽章（`NextTopbarCacheSlot`）、二维可编辑锁定台账矩阵（`NextLedgerPanel` 去 `.slice(0,30)`）、一键「记忆手术刀」多选钉选重 roll（`NextPromptInspector`）、`秘密 × 角色` 三态矩阵与工作台全面去只读去截断（`NextEpistemicMatrix` / `NextWorkbench` / `NextWorkbenchSlots`）、懒加载 `@xyflow/react` + `@dagrejs/dagre` 时空树 DAG；物理删除 `features/audio-bgm/` 与 `features/panel-studio/`。
  - **Stage 2 · Stream B（Thin Surface Host + CharX v3 + MVU v3 + 四层作用域 STScript）**：落地 3-活体 iframe LRU + 零 JS DOMPurify 冻结快照（`ThinSurfaceHost.tsx` / `surface-lru-pool.ts`）并接入 `NextPlayStageExtras` 窗口化拉取；`st-renderer` 补齐 4 层变量作用域、`presetName/presetPrompts/presetExtensions/characterDescription` 4 项 Bootstrap（透传至 `host-extensions.ts`）与 STScript `{: :}` 闭包控制流；`st-mvu` 升级 `zod@^4.6.7` + `fast-json-patch` RFC 6902；`charx/` 改由 `fflate` 驱动并支持 CCv3 Decorators 与 `.risum`。
  - **Stage 2 · Stream C（内核世界裁决与真实 L2 混合检索）**：封死 `turn.ts` 与 `scene-archive-job.ts` 两条 I12 玩家锁旁路；新增 0-LLM `ConsistencyGuard`（生死 / 单点位置 / 物品归属 / 状态覆写 / 非知情者秘密防泄密，豁免 `mvu.*` 顺序补丁流与同批容器初始化）；`structured-fallback.ts` 落地 Zod v4 + 动态 Enum≤64 + 仅格式不兼容三阶降级（不吞 429/5xx 守 I11）；`epistemic.ts` 正向双块隔离；`world-codex-fts.ts` 升级真实 SQLite FTS5 trigram + CJK bigram + 向量 RRF（零 `Intl.Segmenter`）。
  - **Stage 2 · Stream D（反安慰剂静态活线门禁 + MiniDOM 清零 + 抓包 E2E，净删 755 行）**：落地 `scripts/check-live-wiring.mjs`（W1–W4）并正式并入 `scripts/check-invariants.mjs`（静态资源死链基线已收口至 `0/0`，未消费写 API 收口至 `85/85`）；新增 `knip.json`；剩余 13 个 web 测试全量迁入 `happy-dom` + RTL 并**物理删除 `packages/web/test/helpers/mini-dom.ts`**；Fake-LLM 新增 `/__capture/requests` 与 `golden-cards-capture.spec.ts` 字节级抓包 E2E。

## 下一步
- 启动 **Stage 3 终态收官与验收**：`packages/visual-stage` 瘦身（≤ 2.5k 行转 MCP 委托）、Desktop Tauri 自动更新签名 / Android 返回键对齐、`tsconfig.test.json` Phase B 全仓测试类型收口；在人类显式授权 `.env` 实调额度（I14）后再跑 Live Gate A（`G0` + `S-K1`）与 Live Gate B（`S-K3`）。

## 眼下要注意
- `scripts/check-invariants.mjs` 现已强制执行 `[LIVE]`（`check-live-wiring.mjs` W1–W4）；改动 `packages/core` 后跑跨包测试前记得 `tsc -b` 刷新 `dist/`。
- `pnpm run test` 覆盖 `--project unit --project unit-web`；本地 Biome 校验使用 `pnpm exec biome check packages/ .agents/ apps/ vitest.config.ts scripts/check-live-wiring.mjs knip.json`。
