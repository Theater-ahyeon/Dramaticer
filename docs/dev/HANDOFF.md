# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p1a-decouple/03`，已完成并提交）：
  - **Core 超大文件内聚拆分（G3）**：除豁免项 `store/repos/canon.ts`（2,486 行）外，全部非豁免 Core `>1,000` 行及临界文件均完成内聚拆分，拆分后单文件全部 `<= 599` 行，无 `FRAGMENT_RE` 命名；`store/migrations*.ts` 保持扁平于 `store/`，完整保留 `v1..v86` 与 `nodes_immutable`/`nodes_no_delete` 双 Trigger。
  - **Tier A 废弃表与死方法清理（G6）**：在 `store/migrations-v2.ts` 新增 `v88` 迁移，安全删除 `world_wiki_revisions`、`node_text`（含 `nodes_fts_insert`/`nodes_fts_delete`）、`entity_candidates`、`event_pool`、`story_director_bits`、`story_director_bit_judgments` 共 6 张 Tier A 废弃表及对应死读写和零调用 `StoryStore` 方法，Tier B 过渡活跃表完好保留；删除已废弃的 `director/{bit-judgments,bits,pool}.ts`。
  - **门禁与验证**：`G1 = 0`、`G2 = 0` 持续成立；`scripts/gate-baseline.json` 已同步；`node scripts/check-invariants.mjs` 与 `pnpm check` 全绿，并行验证波一致通过（`reviewer APPROVE` / `challenger CONFIRM` / `auditor CLEAN`）。

## 下一步
1. `p1a-decouple/04`（`.scratch/p1a-decouple/issues/04-5point-bus-security-server-decouple.md`）：5 点核心扩展总线收口（`G10 = 0`）、三档安全模型（I18）与 `server` 7 文件解耦 `@dramaticer/st-compat`。
2. `p1a-decouple/05`（`.scratch/p1a-decouple/issues/05-*.md`）：迁移 `web/src/chat/` 至 `sandbox/` & `v4/`、删除平行 `helper-sandbox.ts` 与拆分 Web 巨型文件。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
