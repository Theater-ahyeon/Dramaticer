# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13（**修复 `release.yml` CI 语法错误 + 3 项已复现并发与开关脱节 Bug + 形式化与真机验证全绿**）：
  - **CI 工作流修复（`943dcbec`）**：修复 `.github/workflows/release.yml` `publish` job 步骤级 `if:` 引用 `secrets` 导致的解析报错，改为 `env:` + shell 条件判断，并补齐 `actions/checkout@v6` 与 `actions/setup-node@v6`（`node-version: 22`）；确认主 `check` Run `49106705391` 已全绿通过（5m57s）。
  - **并发协议修复（`549df051`，Bug #1/#2）**：
    - `handleRetractNode` 增加 `turns.isStoryBusy(storyId)` 409 守卫与 `ReplayConflictError` 409 映射；`StoryPurgeRepo.retractNodeBranch` 事务内原子校验 `getActiveStagingReplay(storyId)`。
    - `StoryPurgeRepo.purgeStoryPermanently` 增加 fail-fast 与事务内原子 `getActiveStagingReplay(storyId)` 校验；`TurnCoordinator` 新增 `acquireExclusiveLock` / `isStoryLocked` / `beginCorrect`，`DELETE /api/stories/:id?permanent=true` 在中止与 `disposeStory` 期间全程持有排他锁闭合 TOCTOU 窗口。
  - **按需模块与 Cordis 开关单一真相源修复（`0c6d5068`，Bug #3）**：
    - `GLOBAL_DEFAULT_STORY_PLUGIN_IDS`（`native.visual-stage` / `native.living-world` / `native.canon`）允许通过 `PUT /api/plugins/global` 持久化并刷新故事缓存，`resolveStoryPluginSet` 合并顺序调整为 `defaultEnabled -> profile -> globalDefaults -> storyOverrides.switches`（单故事显式覆写仍具最高优先级，未配置时零额外回显保持默认关闭零负担）。
    - 前端 `NextSettingsModulesSection` 跳过非 Cordis 的 `native.mcp` 服务端调用，`NextCompanionStageSlot` / `NextWorkbenchVisualStageSlot` 对旧缓存提供幂等兜底，`NextShellRoot` 安全模式重置移除无效 `st-compat.helper` 并同步清理本地开关；同步移除 `verify-dramaticer` 的 409 Gotcha。
  - **验证全绿**：`run-check.mjs --strict-drift`（13/13 不变量 0 错，42,365 状态，0 漂移）、`repro-findings.mjs --assert-all-fixed`（2 guards + 16 findings 全 `holds: true`）、隔离 `verify-dramaticer` 真机实测（`/settings` 开启 `native.visual-stage` 后旧故事与新建故事的 4 个 `VisualStageWorkbench` Tab 及 `/visual-profiles`、`/nodes/:id/images`、`/visual-stage/expressions` 全 200、0 409、0 `consoleErrors`/`pageErrors`）、`pnpm run invariants`、`pnpm run typecheck`、`biome check`（1,730 文件 0 错）与全量 Vitest（476 套 3,563 项全绿）通过。

## 下一步
- 按需将本次修复提交推送到远端以触发 CI 复核，或由人类决定是否清理根目录历史未跟踪审计文件（`ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 等）。

## 眼下要注意
- 本地 Biome 校验继续使用 `pnpm exec biome check packages/ scripts/ .agents/ apps/`；根目录历史未跟踪文件均未越界修改。
