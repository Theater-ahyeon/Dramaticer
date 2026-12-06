# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p2-stage-studio/05`，`feat(p2-stage-studio/05)`）：
  - **`UI_UX_AUDIT.md` P2-1..P2-14 视觉打磨**：完成全部 13 项 P2 交互与样式修复（桌面对话流统一左缘与取消段首缩进、停靠栏上下文中文预算占比与百分比图例、记忆概要结构化渲染与移动端台账卡片化、`.subtabs` 溢出渐变提示、全局设置居中布局与 NovelAI 左对齐复选框、中文自绘 workflow 导入按钮、设置页粘顶标签与外观上移、移动底栏字号与「工具」标签、`.dockclose` 改为语义明确「收起 ×」、`--nav-count` 动态指示器、`Escape`/`Ctrl+.` 中断生成快捷键及停靠栏空约束折叠），并核验 `P2-11`（`TOAST_UNDO_MS = 6000` + 悬停/聚焦暂停）与补齐回归断言（`p2-ui-polish.test.tsx`）。
  - **`GLOSSARY.md` 与 G7 一级界面一致性清理**：完成 `canon`、`visual-stage`、舞台模式/TTS、`worldsmith` 及 P2 修改页面命名表对照与英文 schema 键清洗，同步更新关联 E2E 与单元测试断言。
  - **全量门禁与体积验收通过**：Verification Wave 2（`APPROVE` + `PASS` + `CLEAN`）通过，`budget.mjs` 达标（首屏 JS `159.1 / 200 KB`、CSS `21.2 / 40 KB` gzip、0 字体），`pnpm check`（`check-invariants: ok`，357/357 单测文件 / 2924 passed，`G1=0`/`G2=0`/`G9=0`/`G10=0`）与 `pnpm e2e`（165 passed / 3 skipped）全绿。

## 下一步
1. **领取 `p2-stage-studio/06`（`06-p3-packaging-spike-report`，`Blocked by: 05` 已解除）**：在隔离临时目录实测 4 套跨平台 P3 打包方案并产出 `docs/dev/reports/p2-packaging-spike.md` 与 `docs/dev/HUMAN.md` 拍板入口，完成 M5 整仓收官审计后**止步于 P3 前**（不擅自执行 P3 打包）。

## 眼下要注意
- **架构与门禁基线**：数据库当前 `v97`（`v76–v81` 原著 DDL 保留在 `core/src/store/migrations*.ts` 维持 `G7` 前向兼容）；全仓 `>1000` 行豁免已清零；`G1=0`、`G2=0`、`G9=0`、`G10=0` 持续锁定；Web 首屏 JS 当前 `159.1 / 200 KB` gzip、CSS `21.2 / 40 KB` gzip。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖、`src/` 零 `canon`/`images` 领域引用；`packages/canon` 与 `packages/visual-stage` 严禁依赖 `@dramaticer/st-compat` 与 `@dramaticer/server`；严禁修改或删除 `nodes.raw`；严禁全仓沙箱出现 `allow-same-origin`。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
