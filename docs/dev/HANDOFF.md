# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p2-stage-studio/01`，`feat(p2-stage-studio/01)`）：
  - **L0 扩展总线最小拓宽**：`StoryExtensionPluginContext` 新增 `registerTool`、`registerBackgroundJob`、`registerDirectionContributor`、`registerTurnCommitHook` 4 窄钩子；`collectSlotProviders` 支持 `priority` 与空回退；`HostExtensions` 增加 `storyPackSections`；`UnitOfWorkPorts`/`StoryStore` 增加受控 `SqliteExtensionPort`（`G5` 同步事务）；`ContextItemSource` 改用领域中性 `kind: "extension"`；`CORDIS_PLUGIN_CATALOG` 注册 `native.canon`（13 插件、`uninstallPolicy: "retain"`）。
  - **独立包 `packages/canon`（`@dramaticer/canon`）抽离与拆巨**：完整迁出 `core/src/canon/*`、`domain/canon*.ts`、`store/repos/canon.ts` 与 `server/{canon-worker,routes-canon}.ts`，按职责内聚拆分为 `34` 个单文件 `<= 530` 行的模块（零 `*-part2`/`*-misc`）；仅在组合根 `packages/server/src/server.ts` 装配；纯 DTO 收口至 `packages/protocol/src/canon-{records,compile}.ts`（`G9 = 0`）。
  - **门禁与全量验证**：`scripts/check-invariants.mjs` 泛化 `SERVER_COMPOSITION_ROOTS` 并 `--write-baseline`，全仓 `>1000` 行文件豁免清零（`0` 个），`G1=0`/`G2=0`/`G9=0`/`G10=0`；`pnpm check`（348 文件 / 2872 用例，含 `native.canon` 开关 `retain`、`.dramaticer.zip` 往返、ACID 回滚与 `DirectionView`/`Replay` 协同）与 `v5-canon*.spec.ts`（22/22 E2E）全绿。
  - **Wave 2 故事包跨库修复**：`packages/canon/src/plugin.ts` 的 `importSection` 新增 `canon_books`/`canon_events` 跨库外键守卫（含 `book_id` 校验防自增 `event_id` 误绑）与 `ALLOWED_CANON_TABLE_COLUMNS` 列白名单，并补齐跨库集成测试。

## 下一步
1. **领取 `p2-stage-studio/02`（`Blocked by: 01` 已解除）**：抽离独立工作区包 `packages/visual-stage`（`story_media` 保留在 `server`）、清理 `web/src/v4/` `@dramaticer/core` 直引、视觉 DNA `lockedFields` 与 NovelAI/ComfyUI 适配。

## 眼下要注意
- **架构与门禁基线**：数据库当前 `v95`（`v76–v81` 原著 DDL 保留在 `core/src/store/migrations*.ts` 维持 `G7` 前向兼容）；全仓 `>1000` 行豁免已清零；`G1=0`、`G2=0`、`G9=0`、`G10=0` 持续锁定。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖、`src/` 零 `canon` 领域引用；`packages/canon` 零依赖 `@dramaticer/st-compat` 与 `@dramaticer/server`；严禁修改或删除 `nodes.raw`；严禁全仓沙箱出现 `allow-same-origin`。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
