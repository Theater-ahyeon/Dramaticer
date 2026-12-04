# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p1b-converge/01` 完成，`feat(p1b-converge/01)`）：
  - **Cordis 双作用域底座**：落地 L0 正交能力组元数据、`resolveStoryPluginSet` 最小互斥矩阵（`world-knowledge` 互斥；`compat.st-card-sandbox`/`compat.st-mvu` 为 `additive`）与 4 套开箱组合；实现 `StoryPluginAssembler`、`StoryRuntimeManager`/`BackgroundScheduler`/`renderStoryFloors` 故事作用域隔离与 `story_kv`（`plugins.scope_overrides` / `plugins.scope_revision`）原子热重载（`scope_revision++ -> dispose -> writing_revision++`）。
  - **留存迁移与控制台**：停用默认 `retain` 留存；实现 `lore_entries` 拆包暂存迁移（带 `migrated` 防双注入）；补齐 `@dramaticer/protocol`、`/api/stories/:id/plugins*` 与 Web 中文功能控制台。
  - **旧壳清理与收敛**：`director`/`blueprint`/`opening` 合并入 `direction` 并同步 `OWNERSHIP` 与基线；`gapPassEnabled` 迁入插件开关；删除 12/20 槽裸编辑器、`Prefs` 空壳 `model` 页与走向 `tension` placebo；生图五大块移出设定与设置主页进入默认关闭可选插件组。
  - **实测门禁**：`pnpm check`（326/326 单测文件 / 2758 passed, 7 live skipped）、10 组 Playwright E2E（28/28）、`check-invariants`（`G1=0`/`G2=0`/`G10=0`）与 `budget.mjs` 全绿。

## 下一步
1. **推进 `p1b-converge/02`**：落地原生 `native.world-codex` 插件（迁移 `v90`：`world_axioms`、`entity_profiles`、`entity_relations`、`open_threads`、`codex_revision` 绑定 `contextPackFingerprint`，L0–L3 四级喂入、旧故事惰性回退与防双注入）。
2. 后续依次推进 `p1b-converge/03`..`08`。

## 眼下要注意
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（无条件 `nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换；`.dramaticer.zip` 严守 I3 零新增 npm 依赖。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或 `git add -u` 加显式新文件，切勿 `git add -A`。
- **前端包体预算**：前端不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），守住首屏 200 KB gzip 预算。
