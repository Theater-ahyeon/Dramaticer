# 08：`UI_UX_AUDIT` P1 收口、长程基准测试、E2E 与 v4.0 全量门禁总验收

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §3 & §4 `P1-b` `08` 的全量界面收口、离线长程基准对比、三态插件热切换与 Card-UI v2 一期 Playwright E2E 验收，以及 v4.0 扩展架构门禁（`G1–G10`）终验：
1. **修复全部 `UI_UX_AUDIT` `P1-1`…`P1-10`（`packages/web/src/`、`core/src/`）**：
   - `P1-1`（`PlayComposer.tsx` / `v4.css`）：在空输入框状态下将「推进方向」显式露出为可直接点击的建议标签，不再深藏于 `pushMenu`（`▾`）；
   - `P1-2`（`ui.tsx` / `PlayComposer.tsx`）：为 `Editable` 补齐 `role="textbox"`、`aria-label`/`aria-multiline`、Esc 撤回、脏态标识，并修复 `onMouseDown` `preventDefault()` 阻断 blur 提交问题；
   - `P1-3`（`PlayFloorList.tsx` / `v4.css`）：生成中（`busy`）禁用楼层「上下文」按钮，优化移动端楼层操作栏触摸热区与收纳，消除窄屏拥挤；
   - `P1-4`（`Dock.tsx` / `GlobalSettings.tsx`）：在 Dock `上下文` 页签显式展示当前活跃写手模型与渠道指示器；
   - `P1-5`（`MemoryLedgerTabs.tsx` / `Dock.tsx` / `memory/view.ts`）：核验并确保台账、Dock 与记录页 0 英文内部 schema 键（联合 `03` 收口）；
   - `P1-6`（`Direction.tsx`）：折叠右侧空栏并调整 `.dirside`/`.dirask` 布局位置，不再把 4 个 AI 动作死压在页面最底端；
   - `P1-7`（`direction` 合并后原 `blueprint/deviations.ts` & `llm/fallback.ts`）：将 `milestone.<uuid>` 与内部模型别名（`alias`）全面翻译为可读中文显示名；
   - `P1-8`（`AssistantChatPane.tsx`）：收纳上方 4 个常驻 `<select>`、为空会话补齐新手引导 Chips、合并重复状态文案并人文化额度计数；
   - `P1-9`（`PlayFloorList.tsx` / `StorySandboxHost`）：废除一键 `放行全部` 危险按钮，改为按「图床与静态媒体」「公开前端 CDN」「自定义 API」三分组逐项勾选确认的中文安全清单；
   - `P1-10`（`Prefs.tsx`）：移除故事「偏好/写作」页签中的全局「外观」切换控件（外观归属全局设置）。
2. **离线长程 500 / 1000 楼确定性基准与 A/B 测试（`packages/core/test/`、零网络、零私有数据 I2/I10/I14）**：
   - 基于 `benchmark-100-floors.test.ts` 范式新增离线合成 **500 / 1000 楼长程基准测试**：
     - 验证实体合并派生缓存抑噪效果与 500/1000 楼长程实体/二字词召回率；
     - 验证跨场内联 `SceneAnchorBlock` 对前序历史 **0 字节破坏**、`meanPrefixStabilityRate >= 0.95`、`hotSuffix <= 800` tokens、`Track B-Fast` + `Track B-Deep` 常规均摊 `<= 1.2N`（严格 `<= 2N`）；
     - 跑通 **开放伏笔（`open_threads`）与正向认知隔离（vs 负向“X不知道”）A/B 合成对比**（校验零信息差穿帮泄露）；
   - 将脱敏统计报告写入 `docs/dev/reports/p1b-long-range-baseline.md`（仅含统计数字，严禁包含任何对话原文或私有名称）。
3. **三态插件热切换 & Card-UI v2 一期安全 Playwright E2E（`packages/web/e2e/`）**：
   - 覆盖 `desktop`（`1440×900`）与 `mobile`（`390×844`），零 CLI 作弊：
     - **三态热切换 E2E**：在同一运行环境验证 ① **`次世代原生`**（关掉全部 `compat.st-*` 后全链路纯原生端到端运行）、② **`原生引擎 + 原卡前端` 混搭**（`native.world-codex` + `native.memory-scene` + `compat.st-card-sandbox` 共存互不冲突，且尝试同开 `native.world-codex` + `compat.st-worldbook` 时被中文冲突提示阻断）、③ **`酒馆全原样兼容`**（及半途切换 `retain` 留存与一键迁移 `lore_entries`）；
     - **Card-UI v2 一期安全/CSP/SSRF E2E**：断言沙箱 iframe **零 `allow-same-origin`**、`StorySandboxHost` 开关抽屉不触发重挂且永久保留顶部关闭条、`/sandbox-assets/<bootNonce>/` 无 Cookie 加载与延迟 `DOMContentLoaded`、`Proxy localStorage` 刷新页面持久保留、头楼 `setChatMessages` CAS 生成兄弟节点且非头正文只读不可改、三分组 CSP 阻断图床域名执行 `<script>`、`assertSandboxDomain` 拒绝 `127.0.0.1` / `192.168.*` 内网地址、高权限默认关闭。
4. **落地并跑通全部 v4.0 扩展门禁（`G1–G10`）与里程碑终验**：
   - 在 `scripts/check-invariants.mjs` 与相关契约测试套件补全并验证全部 **v4.0 门禁扩展**：
     - `G4` [v4.0]（`SceneAnchorBlock` 跨场前序 0 字节破坏、`hotSuffix <= 800t`、`codex_revision`/`plugins.scope_revision` O(1) 失效）；
     - `G6` [v4.0]（局部重写、IC/OOC 锚点、头楼 `setChatMessages` 过双 Trigger 且非头不截断后代、全仓零 `allow-same-origin`）；
     - `G8` [v4.0]（双速结算均摊 `<= 2N`、程序零写 `turnMode`）；
     - `G9` [v4.0]（`server` 与 `web/src/api` DTO 源自 `@dramaticer/protocol`）；
     - `G10` [v4.0]（互斥组校验、纯原生端到端、`HIGH_PRIVILEGE_SANDBOX_CAPABILITIES` 默认关闭、三分组 CSP 与 `/sandbox-assets/` 不进 `connect-src`、`assertSandboxDomain` SSRF 拦截）；
   - 确认 `G1 = 0`、`G2 = 0`、`G9 = 0`、`G10 = 0`，`pnpm check`、`pnpm build` + `budget.mjs`、`pnpm e2e` 全绿；确保根目录 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 始终未跟踪未提交。

**Blocked by:** 01, 02, 03, 04, 05, 06, 07

**Status:** done

- [x] `UI_UX_AUDIT` `P1-1`…`P1-10` 全部修复验证（含 `P1-8` 于 `AssistantChatPane.tsx`、一级界面英文 schema 键 = 0、三分组 CSP 勾选取代一键 `放行全部`）
- [x] 离线 500/1000 楼长程合成基准与开放伏笔/正向认知 A/B 测试通过，产出脱敏统计报告 `docs/dev/reports/p1b-long-range-baseline.md`
- [x] Playwright E2E 通过插件三态热切换（纯原生 / 原生大脑+原卡前端混搭 / 酒馆全原样）、`retain` 与一键迁移、冲突阻断及 Card-UI v2 一期全量安全/CSP/SSRF 场景
- [x] `scripts/check-invariants.mjs` 与契约测试覆盖并跑通全部 v4.0 扩展门禁（`G1=0`、`G2=0`、`G3`、`G4`、`G5`、`G6`、`G7`、`G8`、`G9=0`、`G10=0`）
- [x] `pnpm check`、`pnpm build` + `budget.mjs` 与全量 `pnpm e2e` 全绿；`ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 保持未跟踪

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/benchmark-long-range.test.ts`
- `pnpm build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm e2e`

规格：`.scratch/p1b-converge/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §3(G1–G10)、§4(`P1-b` `08`)

## Comments

完成：2026-12-05 完成 G1=0/G2=0/G9=0/G10=0、UI_UX_AUDIT P1-1..P1-10、离线 500/1000 楼合成基准与开放伏笔/正向认知 A/B（`docs/dev/reports/p1b-long-range-baseline.md`）、v4.0 G1–G10 门禁与契约测试、`v5-plugin-states`/`v5-card-ui-security` Playwright E2E（desktop+mobile 153 passed/3 skipped），`pnpm check`（347/347 文件、2868 用例）与 `pnpm build` + `budget.mjs`（153.6/200 KB JS、18.8/40 KB CSS）全绿，收官 `M4: P1-b`。
