# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p0b-loops/04`）：落地跨版本首次启动自动 `.sqlite.bak` 备份与旧库前向迁移 CI 门禁测试（G6/G7）：
  - **Core**：新建 `packages/core/src/store/migration-snapshot.ts`（75 行，避开 `FRAGMENT_RE`），并在 `packages/core/src/store/story-store.ts`（991 行，净零增长；`migrations.ts` 保持 2552 行）`StoryStore.open` 处于 `sqliteVec.load(db)` 之后、`applyMigrations` 之前调用 `ensurePreMigrationSnapshot`；同步更新 `scripts/gate-baseline.json`。
  - **原子备份语义**：仅对文件库且 `existsSync(dbPath) && statSync(dbPath).size > 0 && 0 < user_version < LATEST_SCHEMA_VERSION` 触发，通过 `VACUUM INTO` 写入唯一 `.tmp`（合入未 checkpoint 的 WAL 帧）、只读校验快照 `PRAGMA user_version` 后 `renameSync` 原子落盘 `<dbPath>.sqlite.bak`；`:memory:`/`file::memory:`、新库（`user_version=0`）及最新版重开绝不覆盖既有 `.sqlite.bak`，备份失败即抛错中止迁移。
  - **前向迁移门禁**：新建 `packages/core/test/legacy-migration-g7.test.ts`（9 条用例），覆盖 `v1`/`v39`/`v60`/`v64`/`v86` 合成旧库与 `_next` 重建表（`background_jobs`、`ledger_change_cards`、`story_settings`、`scene_archives`、`story_blueprints`）存量行无损迁移、`WAL` 未落盘帧捕获、最新版不重写、迁移错误事务回滚保护及 `sqlite_master` 双 Trigger（`nodes_immutable` / `nodes_no_delete`）物理拦截。

## 下一步
1. 执行 `.scratch/p0b-loops/issues/05-p0-ui-fixes.md`（`p0b-loops/05`：`UI_UX_AUDIT` P0-1 实验写法可达与作用域明示 + P0-2 走向删除确认与撤销）。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
- `e2e/v4-story.spec.ts` 第 255 行与第 363 行的旧断言对齐已安排在 `p0b-loops/06`（`06-g7-playwright-e2e.md`）统一处理。
