# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-06（`p2-stage-studio/06` 收官，M5 `P2` `01–06` 全部完成）：
  - **跨平台打包 Spike 实测报告**：在隔离临时目录完成 `node:sqlite` 兼容探针与 4 套候选方案（A1/A2 内置 Node+托盘+浏览器、B Electron、C Tauri v2+Node Sidecar+Job Object、D Node SEA）构建与运行实测，产出 `docs/dev/reports/p2-packaging-spike.md`（推荐主力 **方案 C** + P3 初期单平台裁剪 `better-sqlite3`，**方案 A** 作绿色便携备选），并已彻底清理临时目录（`package.json` 零新增依赖）。
  - **人类拍板阻塞登记**：已在 `docs/dev/HUMAN.md` 新增 `HUMAN-27` 请求人类拍板 P3 发行形态、SQLite 引擎策略与代码签名方案，**严格止步于 `P3` 之前**（未执行任何 P3 打包）。
  - **M5（`p2-stage-studio` 01–06）全量收官门禁通过**：覆盖 `packages/canon`、`packages/visual-stage`（`lockedFields`、舞台模式与可选 TTS）、受众隔离 `SKILL.md` 与 `worldsmith`、P2 视觉打磨与 Spike 报告；`node scripts/check-invariants.mjs`（`check-invariants: ok`，`0 >1000L`，`G1=0`/`G2=0`/`G9=0`/`G10=0`）、`budget.mjs`（首屏 JS `159.1 / 200 KB`、CSS `21.2 / 40 KB` gzip、0 字体）、`pnpm check`（`357 passed | 7 skipped (364)` 文件，`2924 passed | 7 skipped (2931)` 用例，`biome check .` 1336 文件）、`pnpm e2e`（`165 passed`，`3 skipped`）与整仓法证审计 `CLEAN`。

## 下一步
1. **等待人类在 `docs/dev/HUMAN.md`（`HUMAN-27`）拍板后，再启动 `P3`（`p3-dist`）建票与正式打包**；M5（`p2-stage-studio`）已全部完成并停止于 `P3` 之前。

## 眼下要注意
- **架构与门禁基线**：数据库当前 `v97`（`v76–v81` 原著 DDL 保留在 `core/src/store/migrations*.ts` 维持 `G7` 前向兼容）；全仓 `>1000` 行文件豁免已清零；`G1=0`、`G2=0`、`G9=0`、`G10=0` 持续锁定；Web 首屏 JS `159.1 / 200 KB` gzip、CSS `21.2 / 40 KB` gzip。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖、`src/` 零 `canon`/`images` 引用；`packages/canon` 与 `packages/visual-stage` 严禁依赖 `@dramaticer/st-compat` 与 `@dramaticer/server`；严禁修改或删除 `nodes.raw`；严禁沙箱出现 `allow-same-origin`。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁修改、暂存或提交；禁止 `git add -A`。
