# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**`/maintain-verification-skill` 与 `/maintain-formal-verification-skill` 双技能例行维护完成**，严守只改验证资产不改产品代码）：
  - **`verify-dramaticer`（结果：`changed`）**：5 路只读源码核对 + 单实例全链路实机验证（`maintain-verify-20261211`，`schemaVersion=108`，48 份证据留存，零残留进程），修正 6 份 `features/*.md` 的实码漂移（含 `POST /memory/state` 错写为 `/memory/edit`、示例故事预置锁越过 top-20 切片的 SQLite 基线比对陷阱、`/outline` 重载依赖路由重开、`/assets` 懒加载竞态等待、隐藏文件输入 `--state attached`、真实 `#dramaticer-user-css` 注入与 `?safe_css=1` 卸载验证、I4 不可变编辑+候选抽屉+15 步撤销实测）。
  - **`verify-replay-protocol`（结果：`updated` + `bug`）**：审阅 `c70d798b..5158b83e` 全部 15 个提交与新增写入路径。确认 `background.ts` 公平分桶轮转无协议影响、`routes-wiki-diff.ts` 经 `editState` 已受保护；**查出 `W4-A`（`2d40345d` / `6809abe9`）真实并发/版本契约 Bug**：`packages/core/src/store/encrypted-sync.ts:608-640`（`applyEncryptedSyncDelta`）裸 SQL 插入 `player_edits` 时未递增 `stories.edit_revision`、未物化 `state_diffs`/`state_snapshots`，且 `packages/server/src/routes-sync.ts:164-199` 缺少 `turns.isStoryBusy` / `getActiveStagingReplay` 守卫。已将同步基线推进至 `5158b83e`（16 覆盖文件），在 `ReplayProtocol.tla` 与 `repro-findings.mjs` 中如实建模 `SyncApplyDelta`，TLC 与实码均稳定复现 `PlayerEditNeverLost` / `AdoptLockSafe` / `EditRevisionCasSafe` 违规；其余 8 条不变量全绿（30,674 状态 0 错）且变异校验通过。

## 下一步
- 修复 `W4-A` 同步 Bug（在产品代码单独提交）：在 `applyEncryptedSyncDelta` 插入 `player_edits` 时同步递增 `stories.edit_revision` 并在事务内物化锁定状态 diff / 失效快照；在 `routes-sync.ts` 的 `POST /api/sync/apply-delta` 中接入 `turns.isStoryBusy` / `getActiveStagingReplay` 409 守卫；修完后同步更新 `ReplayProtocol.tla` 跑通 `run-check.mjs --strict-drift` 与 `repro-findings.mjs --assert-all-fixed`。
- 按需在宿主机交互终端执行 `cargo check --manifest-path apps/desktop/Cargo.toml`，并在实体 Android 设备做一次 WebView 底屉走查。

## 眼下要注意
- 当前 `verify-replay-protocol` 的 `run-check.mjs` 与 `repro-findings.mjs --assert-all-fixed` 会按预期返回非 0，反映上述已确认且尚未修复的产品代码 Bug（未弱化任何不变量）。
- 根目录未跟踪用户/审计文件与同级 `Dramaticer-ext`、`Dramaticer-omp` 均保持原样未动。
