# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p2-stage-studio` 建票，`docs(p2-stage-studio)`）：
  - **建立 M5（`P2`）规格与 6 张粗粒度工单**：按 `docs/synthesis/02_architecture_v2_spec.md` v4.0 §4 建成 `.scratch/p2-stage-studio/spec.md` 与 `issues/01..06.md`（`01` L0 扩展总线拓宽与 `packages/canon` 抽离 → `02` `packages/visual-stage` 抽离与 `lockedFields` → `03` 零主模型开销舞台模式与可选逐段多声线 TTS → `04` 受众隔离 `SKILL.md` 与 `worldsmith` → `05` `UI_UX_AUDIT` P2 打磨与 M5 全量门禁 → `06` 跨平台打包 Spike 实测报告并止步 P3 前），同步更新 `.scratch/README.md`。
  - **建票门禁验证**：`pnpm run invariants`（`G1=0`、`G2=0`、`G9=0`、`G10=0`）与 `pnpm run lint` 全绿。

## 下一步
1. **领取 `p2-stage-studio/01`（`Blocked by: none`）**：最小拓宽 L0 `StoryExtensionPluginContext`（4 窄钩子）与 `StoryPack`/`UnitOfWork` 端口，注册 `native.canon` 并抽离 `packages/canon`（拆分 `repos/canon.ts` 2,486L 与 `routes-canon.ts` 1,105L），同步 `OWNERSHIP` 与 `--write-baseline` 清零全仓 `>1000` 行豁免。

## 眼下要注意
- **架构与门禁基线**：数据库当前 `v95`；`G1=0`、`G2=0`、`G9=0`、`G10=0` 已归零并受棘轮锁定，`protocol/dist` 零 `@dramaticer/core` 泄漏，`server`/`web/src/api/` 须持续守住 `@dramaticer/protocol` 单一 DTO 契约。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（`nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换；严禁擅自执行 `P3` 打包。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或使用 `git add -u` 加显式新文件，切勿 `git add -A`；前端守住首屏 200 KB gzip 预算。
