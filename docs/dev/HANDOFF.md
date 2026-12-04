# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p1b-converge/02` 完成，`feat(p1b-converge/02)`）：
  - **迁移 `v90` 与指纹失效**：在 `migrations-v2.ts` 新增 `v90`（`world_axioms`、`entity_profiles` 1:1 FK、`entity_relations`、`open_threads`），晋升 `world_codex.staged_axioms` 并保持 `nodes_immutable`/`nodes_no_delete`；全图谱写入经 `UnitOfWorkPorts` 原子递增 `story_kv.codex_revision` 并纳入 `contextPackFingerprint` 实现 O(1) 精确失效。
  - **`native.world-codex` L0–L3 与回退**：注册 `world-knowledge` 互斥插件，落地 L0 冷目录骨架（BP1）、L1 在场+1-hop 确定性供给、L2 混合检索兜底与 L3 `codex_lookup` 只读工具；旧故事无 `entity_profiles` 时惰性回退 `entities.description`/`notebook_versions`/`characterPrompt`，配合 `lore_entries.migrated` 防双注入。
  - **正向认知建模与工作台**：落地 `secrets_json`（`knownBy`/`mistakenBeliefs`），彻底清除 `memory/` 与 `background/` 中“X不知道”粉红大象措辞（`rg` 0 命中）；补齐 `@dramaticer/protocol`、`/api/stories/:id/codex*` 路由与全中文 Web「世界图谱」控制台。
  - **实测门禁**：Ticket 02 门禁通过（PASS）；收尾复验 targeted 单测 4 文件 / 20 用例全过、`rg`“不知道” 0 命中、`check-invariants`（`G1=0`/`G2=0`/`G10=0`）与 `pnpm run lint` 全绿。

## 下一步
1. **推进 `p1b-converge/03`**：落地三层单调只追加缓存（内联 `SceneAnchorBlock`、`hotSuffix <= 800t`、渠道 TTL 保鲜档）、双速后台结算 `native.memory-scene`（`Track B-Fast` 与 `Track B-Deep`）、中文 FTS5 两字分词与 `embedding_model_id` 漂移守卫、真重算刷新、台账一级界面全中文化及清理 `core/src/world-model/`。
2. 后续依次推进 `p1b-converge/04`..`08`。

## 眼下要注意
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（无条件 `nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换；`.dramaticer.zip` 严守 I3 零新增 npm 依赖。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或 `git add -u` 加显式新文件，切勿 `git add -A`。
- **前端包体预算**：前端不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），守住首屏 200 KB gzip 预算。
