# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p1b-converge/05` 完成，`feat(p1b-converge/05)`）：
  - **原生舞台面板 `native.stage-panel`**：在 `declarative-plugins.ts`/`declarative.ts` 新增零代码只读 `stage_panel`（`stat_bars`、`kv_grid`、`entity_cards`、`inventory_list`、`relation_list`），只读绑定 `world-codex` 与台账快照，零 JS/零 iframe 接入停靠栏舞台区（`StagePanelView.tsx`）。
  - **统一 Persona 库（`v94`）**：新增 `personas` 迁移、仓储、protocol DTO 与 `/api/personas*`，`NewStoryDialog.tsx` 全开局路径（`card`/`blank`/`canon`/`chat`）统一支持 Persona 选取与内联新建（`PersonaPicker.tsx`）。
  - **资产安全网与 `.dramaticer.zip`**：落地 SQLite 在线轻备份与含 `data/media/` 的完整备份/原子恢复（停后台、校验归档与不可变 Trigger、递增全部作用域 `revision` 并清缓存，前端 `BackupSection.tsx`）；复用已登记 `fflate` + `yaml`（零新增 npm 依赖 I3）实现开放可读 `.dramaticer.zip` 故事包导出/回导，15 楼双往返无损。
  - **G9 门禁与实测验收**：`scripts/check-invariants.mjs` + `gate-baseline.json` 落地 `G9` 静态 DTO 扫描棘轮（阻断绕过 `@dramaticer/protocol` 的跨端平行 DTO）；Iteration 3 通过 `pnpm check`（340/340、2831/2831 含 `G9`）、`budget.mjs`（144.1/200 KB JS，18.2/40 KB CSS）、8 项 E2E（42/42）、6 套件（55/55）及法证审计（CLEAN）。

## 下一步
1. **推进 `p1b-converge/06`（`06-st-compat-orthogonal-subplugins`）**：将 `st-compat` 拆解为正交可独立开关子插件（`compat.st-importer` 含 `xiaobaix-tasks` 提示、`compat.st-worldbook`、`compat.st-preset`、`compat.st-mvu`）。
2. 后续依次推进 `p1b-converge/07`..`08`。

## 眼下要注意
- **新契约与门禁**：数据库已达 `v94`（`personas`）；**`G9` 静态 DTO 扫描棘轮已激活**，`server` HTTP JSON 响应与 `web/src/api/` DTO 须源自 `@dramaticer/protocol`；`.dramaticer.zip` 严格复用 `fflate` + `yaml`，不得引入未登记依赖（I3）。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（无条件 `nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或 `git add -u` 加显式新文件，切勿 `git add -A`。
- **前端包体预算**：前端不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），守住首屏 200 KB gzip 预算。
