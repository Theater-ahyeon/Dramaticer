# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p1b-converge/03` 完成，`feat(p1b-converge/03)`）：
  - **三层单调缓存与渠道保鲜档**：`historyBlocks` 按场第 1 楼前只追加内联 `SceneAnchorBlock`（跨场前序 0 字节破坏，`breakpoints.ts` 正确孤立不击穿冷前缀）；原生 `hotSuffix <= 800t`；`cacheRetention`（`1h`/`5m`/off）贯通渠道 YAML、`protocol`、适配器与 Web UI。
  - **双速后台记忆 `native.memory-scene`**：落地 `Track B-Fast`（0-LLM 预筛/短路 + 窄 Schema `floor_facts` 禁改内心好感）与 `Track B-Deep`（场末 `scene_review` 含双轴情感、动机、伏笔图、版本化实体及实体合并派生缓存），满足 I11 `<= 2N`（G8）。
  - **迁移 `v91`、检索硬化与全中文化**：`migrations-v2.ts` 新增 `v91`（`chunks_fts_bigram` 中文二字分词、`chunk_vector_meta` `embedding_model_id` 漂移守卫、`scene_logs.hints_json` 等）；落地相对时间坐标、禁第四面墙、角落非阻塞穿帮提示、百科「重新整理」真重算与同主题锁恒胜、L1 台账全中文化（英文 schema 键 = 0）；并入删除过渡目录 `core/src/world-model/` 并同步基线（`G1=0`、`G2=0`）。
  - **实测门禁**：Iteration 2 通过 `pnpm check`（332 文件 / 2791 用例）、`budget.mjs`（134.5/200 KB JS，17.7/40 KB CSS）、8 项 Playwright E2E（28/28）、8/8 对抗探针及法证审计（CLEAN）。

## 下一步
1. **推进 `p1b-converge/04`（`04-native-narrative-craft-living-world`）**：落地 `native.narrative-craft`（物理 IC/OOC 分离、I4 段落级局部重写 CAS、一键切场、30s 开局校准、文风示范与升级版写作拨盘）、`native.living-world`（三层活体世界 + 节奏锁），并将「规划」写法下沉为手动开关实验插件（I6）。
2. 后续依次推进 `p1b-converge/05`..`08`。

## 眼下要注意
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（无条件 `nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换；`.dramaticer.zip` 严守 I3 零新增 npm 依赖。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或 `git add -u` 加显式新文件，切勿 `git add -A`。
- **前端包体预算**：前端不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），守住首屏 200 KB gzip 预算。
