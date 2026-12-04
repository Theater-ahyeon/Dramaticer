# 04：跨版本首次启动自动 `.sqlite.bak` 备份与旧库前向迁移 CI 测试（G6/G7）

**What to build:** 为存量 SQLite 数据库建立跨版本升级前安全网，并用合成历史旧库自动化测试把整条前向迁移链及数据库级 I4 双 Trigger 锁进 CI 门禁：
1. **Core 启动前自动备份模块（新建 `packages/core/src/store/migration-snapshot.ts`，接入 `packages/core/src/store/story-store.ts`）**：
   - **G3 守则与命名硬约束**：
     - 严禁增长 `packages/core/src/store/migrations.ts`（2552 行）与 `packages/core/src/store/story-store.ts`（1009 行）；`StoryStore.open` 仅新增单行调用并用等量换行精简保持 `story-store.ts <= 1009`；
     - **严禁命中 `scripts/check-invariants.mjs` `FRAGMENT_RE`**（如 `*-backup.ts`、`*-bak.ts`），文件命名为 `migration-snapshot.ts`；若 `store/` 目录总行数净增长，在同次 commit 运行 `node scripts/check-invariants.mjs --write-baseline` 同步 `scripts/gate-baseline.json`。
   - **触发条件与原子写入**：
     - 仅在磁盘库（非 `:memory:` / `file::memory:`）、文件已存在且非空、且 `0 < currentUserVersion < LATEST_SCHEMA_VERSION` 时触发（在 `applyMigrations` 执行之前）；
     - 使用 SQLite `VACUUM INTO` 写入临时文件再 `renameSync` 原子落盘为 `<dbPath>.sqlite.bak`（确保 WAL 帧合入单文件备份且保留迁移前精确的 `PRAGMA user_version` 与存量行）；
     - 已经是最新版本（`currentUserVersion === LATEST_SCHEMA_VERSION`）的正常重开绝不重复覆盖既有的 `.sqlite.bak`。
2. **旧库前向迁移 CI 测试（新建 `packages/core/test/legacy-migration-g7.test.ts`）**：
   - 构造覆盖关键历史版本检查点的合成旧库（至少覆盖 `v1`、`v39`、`v60`、`v86`），不仅写入 `stories`/`nodes`，还向经历过 `_next` 重建的表（`background_jobs`、`ledger_change_cards`、`story_settings`、`scene_archives`、`story_blueprints`）写入真实合成行；
   - 通过 `StoryStore.open(dbPath)` 一路前向迁移至 `LATEST_SCHEMA_VERSION` 后逐项断言：
     1. `<dbPath>.sqlite.bak` 已生成，其 `PRAGMA user_version` 等于旧库版本且旧行完好可读；
     2. 升级后主库 `user_version === LATEST_SCHEMA_VERSION`、`head_revision === 0`，所有跨 `_next` 重建表的存量行全部无损留存；
     3. 查询 `sqlite_master`（`type = 'trigger' AND tbl_name = 'nodes'`）断言 `nodes_immutable` 与 `nodes_no_delete` 均存在，且真实执行 `UPDATE nodes` 与 `DELETE FROM nodes` 均被引擎物理拦截报错；
     4. 模拟迁移中途抛错触发事务回滚时，主库 `user_version` 保持不变且 `.sqlite.bak` 保持完整未损坏；
     5. 再次打开已升级至最新版的数据库时不会无故重写 `.sqlite.bak`。

**Blocked by:** 03

**Status:** done

- [x] 新增 `packages/core/src/store/migration-snapshot.ts`（符合 G3 `FRAGMENT_RE`），`migrations.ts`（2552 行）与 `story-store.ts`（1009 行）无净增长
- [x] `StoryStore.open` 在 `0 < user_version < LATEST_SCHEMA_VERSION` 时通过 `VACUUM INTO` + 原子重命名生成 `<dbPath>.sqlite.bak`，最新版本重开不覆盖
- [x] `packages/core/test/legacy-migration-g7.test.ts` 覆盖 `v1`/`v39`/`v60`/`v86` 合成旧库及 `_next` 重建表真实行、`.sqlite.bak` 验证、回滚安全与 `sqlite_master` 双 Trigger 物理拦截断言
- [x] `pnpm check`（含 `invariants` G3/G6、`typecheck`、`lint`、`test`）全绿通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm --filter @dramaticer/core exec vitest run test/legacy-migration-g7.test.ts test/i4-cas-g6.test.ts`

规格：`.scratch/p0b-loops/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.6.2、§3(G3/G6/G7)、§4(`P0-b`)

## Comments

完成：2026-12-04 实现启动前 VACUUM INTO 原子 .sqlite.bak 备份及 v1/v39/v60/v64/v86 旧库前向迁移与触发器 CI 门禁测试，Gate 04 通过。
