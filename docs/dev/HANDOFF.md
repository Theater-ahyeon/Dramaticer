# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**修复 W4-A 同步并发/版本契约 Bug + 修复 CI Biome 格式报错 + 形式化模型全绿收口并推送 `origin/main`**）：
  - **产品修复（`988c13cb`）**：
    - [encrypted-sync.ts](file:///e:/agentcoding/Dramaticer/packages/core/src/store/encrypted-sync.ts) 的 `applyEncryptedSyncDelta` 在事务开头原子校验全部受影响故事无活跃重放暂存态（否则抛 `ReplayConflictError`），每条非拒绝 `player_edits` 写入递增 `stories.edit_revision`，并经 `store.appendStateDiffs` 物化 `state`/`pref` 同步修改与刷新 `state_snapshots`。
    - [routes-sync.ts](file:///e:/agentcoding/Dramaticer/packages/server/src/routes-sync.ts) 的 `POST /api/sync/apply-delta` 接入 `turns` / `turns.replay` / `turns.correct` 活跃守卫与 `ReplayConflictError` → HTTP `409` 映射。
    - 补齐 `w4-encrypted-sync.test.ts`（`better-sqlite3` + `node:sqlite` 双驱动全过）与 `w4-sync-routes.test.ts`（409 回归）测试，并在 `sync-oplog.ts` 消除 `app_kv` 与表白名单重复（保持 `check-invariants: ok`、`G3` 零膨胀）。
  - **形式化验证与 CI 修复**：同步 `verify-replay-protocol` 至 `988c13cb`（16 覆盖文件 0 漂移），修复 [ReplayProtocol.view.mjs](file:///e:/agentcoding/Dramaticer/.agents/skills/verify-replay-protocol/model/ReplayProtocol.view.mjs) 第 1 行 Biome 换行格式；全量验证全绿：`check-invariants: ok`、`typecheck`、`biome check packages/ scripts/ .agents/ apps/`（1,609 文件 0 错）、TLC 11/11 不变量（182,224 生成 / 29,832 状态 0 错）及 `repro-findings --assert-all-fixed`（15/15 `holds: true`）。

## 下一步
- 按需在宿主机交互终端执行 `cargo check --manifest-path apps/desktop/Cargo.toml`，并在实体 Android 设备做一次 WebView 底屉走查。

## 眼下要注意
- 本地执行 Biome 校验时，若根目录有未跟踪临时文件，请使用 `pnpm exec biome check packages/ scripts/ .agents/ apps/`（避免漏扫 `.agents/` 导致与 CI `biome check .` 失配）。
- 根目录未跟踪用户/审计文件与同级 `Dramaticer-ext`、`Dramaticer-omp` 均保持原样未动。
