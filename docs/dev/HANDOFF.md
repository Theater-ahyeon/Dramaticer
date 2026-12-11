# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**统一主纲领 Wave 1 全部 8 片全绿合入 `main`**）：
  - **`W1-S`**：`floor-renderer` 剥离 L2、常驻 `--permission` `st-ejs` 热子进程（fail-closed + I17 预算 + RPC 重入隔离）、`safeOutboundFetch`（DNS-Pinning + 永禁云元数据）、非回环禁 `stdio` MCP、D11 能力映射门禁与 ADR-0178 / HUMAN-29..31 全部拍板登记。
  - **`W1-D`**：D7 中性资产表 `v105`（`character_profiles`/`lore_libraries`/`lore_library_links`/`text_transforms`/`story_cast_members`/`state_diffs.anchor_*`）与空库基线双驱动等价、fail-closed 表分类门禁、D15 增量 DTO 与 `ServerEventHub` `connected{bootId, versions}`。
  - **`W1-L`**：`web/src/{lib,features}` 中立底座（D4/D5/D6/D16）、D2 依赖边界、11 处 `src/v4/` 门禁泛化（字面量 `11 → 1`）与 G7 缺文件 fail-closed、分入口 `budget.mjs`（`entry:next` 14/22/8/38 KB）及修复 `wave-c3-resilience-budget.test.tsx`。
  - **`W1-B`**：D9 唯一正文视图 `deriveCanonicalProseView`（5 消费方差分全一致，删 `global-search` 平行表）、D10 `mvu` 冻结与插件路径指南、`check-st-vocab-ratchet.mjs`（变异校验红灯通过）。
  - **`W1-W` & `W1-T2`**：写手 Variant S（290 字静态 BP1 + REPLACE/TRUNCATE）与场记/结算器 Variant S2（`mvu` 冻结文件 `14 → 13`、`settle-plan` 拒无引文 `knowledge.*`、`玩家锁定路径` 动态尾部注入、LLM `mvu.*` 写入丢弃记 Trace、Track 2 Case 1–5 契约测试）。
  - **`W1-E` & `W1-A`**：设备会话列表与单设备踢下线、扫码直登、媒体 `ETag`/`304` + `?w=320` 零依赖缩略图 + `/api/media/blobs/:id`；一等资产服务端路由 + `features/studios/` 6 合 1 资产工作台（懒加载 CSS 仅 `1.27 KB gz`）；`GLOSSARY.md` 对齐 U5 命名。

## 下一步
- 启动 **Wave 2** 三路并行（`W2-A` 新壳 `src/shell` `?ui=next`、`W2-B` 重卡宿主/st-ejs AST 子集/ST 备份 Dry-Run、`W2-C` RP 高频动作/多模态/多设备附着与 `v106`），合入后执行 `W2-D`（D19 TLA+ 扩容与双壳冒烟），再推进 **Wave 3** 切流删 `v4` 与护城河及 **Wave 4+**。

## 眼下要注意
- 从 Wave 2 起冻结 `packages/web/src/v4/**`（仅修 bug，文件与行数只降不升）。
- `packages/web` 体积现状：首屏 JS `121.2/200 KB`、首屏 CSS `21.8/24 KB`、总 CSS `43.1/58 KB`、单懒加载 CSS `11.6/12 KB`；新壳 `entry:next` 严守 `14/22/8/38 KB gz`。
