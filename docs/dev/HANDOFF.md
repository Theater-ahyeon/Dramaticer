# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（`p1a-decouple/02`，达成 **`G1 = 0`** 与 **`G2 = 0`**）：
  - **破除 L3 `plugins` 倒挂与 `tools -> chat`**：内置工具插件迁至 `tools/tool-plugins.ts`、后台任务插件迁至 `background/job-plugins.ts`、上下文槽位与内置扩展装配迁至 `chat/{slot-plugins,builtin-plugins}.ts`、默认块类型下沉 `blocks/default-types.ts`、`plugins/background-contracts.ts` 承接契约；草稿/手记/引号/JSON 解析/路线解析下沉至 L0 `domain/{draft,quote,json-output,director-plan-resolve}.ts`，消除 `tools -> chat` 与 `director/undo -> chat` 环。
  - **破除 L2 跨层反向与 `-> background` 反引**：将跨域后台处理器（`gap-pass`、`scene-log-job/parse`、`scene-archive-job`、`plan-prepare/review`）抽离至 L3 `background/`，消除 `{blueprint,director,images,ledger,memory,opening} -> background` 及全部 L2 链条反向边。
  - **全子域文件环清零**：拆解 `plugins`/`images`/`ledger`/`director`/`context`/`tools`/`canon`/`memory`/`background`/`blocks` 内部双向引用，17 个新文件均 `<= 501` 行且 14 个 `>1000L` 巨型文件零增长，类型逃逸 `69 -> 66`。
  - **基线与门禁**：`scripts/gate-baseline.json` 锁定 `G1 = 0`（`cyclicSubEdges = 0`、`cyclicFileEdges = 0`、`orderEdges = 0`）、`G2 = 0`（`storeReverse = 0`）、`bus = 6`；`pnpm check`（`invariants`/`typecheck`/`lint`/321 单测文件）与 Web 体积预算全绿。

## 下一步
1. `p1a-decouple/03`（`.scratch/p1a-decouple/issues/03-*.md`）：Core 超大文件内聚拆分（`repos/canon.ts` 豁免）与 Tier A 废弃数据库表清理（`v88`）。
2. `p1a-decouple/04`（`.scratch/p1a-decouple/issues/04-*.md`）：5 点核心扩展总线收口（`G10 = 0`）、三档安全模型（I18）与 `server` 7 文件解耦 `@dramaticer/st-compat`。
3. `p1a-decouple/05`（`.scratch/p1a-decouple/issues/05-*.md`）：迁移 `web/src/chat/` 至 `sandbox/` & `v4/`、删除平行 `helper-sandbox.ts` 与拆分 Web 巨型文件。

## 眼下要注意
- 根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列出文件路径或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
- 前端代码不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），避免击穿首屏 200 KB gzip 预算。
