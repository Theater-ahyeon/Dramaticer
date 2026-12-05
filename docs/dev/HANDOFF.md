# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p1b-converge/08` 完成，`M4: P1-b` 收官，`feat(p1b-converge/08)`）：
  - **界面与台账收口**：完成 `UI_UX_AUDIT` `P1-1`…`P1-10`（空输入推进建议露出、`Editable` a11y/Esc/blur、生成中禁上下文与移动端 44px 热区、Dock 活跃写手模型/渠道指示器、L1 英文 schema 键清零、走向栏位收拢与中文名、助手收纳与引导、`PlayFloorList` 三分组 CSP 勾选取代一键放行、偏好移除全局外观），并修复 3 项既有 `01–03` E2E 漂移。
  - **长程基准与 A/B**：新增 `benchmark-long-range.test.ts` 与脱敏报告 `docs/dev/reports/p1b-long-range-baseline.md`（500 楼前缀稳定率 `0.974943`、`hotSuffix <= 284t`、跨场锚点 0 破坏、双速调用 `400/1000` 均摊 `<= 1.2N`；1000 楼合并压缩率 `0.0217`、召回 `20/20`；开放伏笔与正向认知 A/B 零穿帮泄露）；同时落地节点路径/快照/场景/待处理/检索路径只读 SQL 与查询优化。
  - **全量门禁与验证**：`G1=0`、`G2=0`、`G9=0`、`G10=0` 与 v4.0 扩展 `G4/G6/G8/G9/G10` 全部达标；`pnpm check`（347/347、2868 passed | 7 skipped）、`budget.mjs`（153.6/200 KB JS，18.8/40 KB CSS，0 字体）与 `pnpm e2e`（153 passed / 3 skipped / 0 failed，含 `v5-plugin-states` 与 `v5-card-ui-security`）全绿。

## 下一步
1. **启动 `M5: P2`（`p2-stage-studio`）**：先按 `docs/synthesis/02_architecture_v2_spec.md` §4 建立 `.scratch/p2-stage-studio/` 规格与粗粒度工单（`packages/visual-stage`、`packages/canon` 抽离、对话式 `worldsmith` 与 `audience` 隔离、`UI_UX_AUDIT` P2 润色、跨平台打包 Spike 实测报告供人类确认 P3，**不直接执行 P3 打包**）。

## 眼下要注意
- **架构与门禁基线**：数据库当前 `v95`；`G1=0`、`G2=0`、`G9=0`、`G10=0` 已归零并受棘轮锁定，`protocol/dist` 零 `@dramaticer/core` 泄漏，`server`/`web/src/api/` 须持续守住 `@dramaticer/protocol` 单一 DTO 契约。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（`nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换；严禁擅自执行 `P3` 打包。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或使用 `git add -u` 加显式新文件，切勿 `git add -A`；前端守住首屏 200 KB gzip 预算。
