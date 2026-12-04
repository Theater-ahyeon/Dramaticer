# 02：消除 Core 全部子域环、文件环与层序违例（`G1 = 0`）

**What to build:** 在工单 `01` 清零 `storeReverse` 的基础上，依据 `docs/synthesis/02_architecture_v2_spec.md` §1.1 与 `scripts/check-invariants.mjs` `OWNERSHIP` 四层全序依赖规则，消除 `packages/core/src/` 中全部残余环与层序违例，达成 **`G1 = 0`**（`cyclicSubEdges = 0`、`cyclicFileEdges = 0`、`orderEdges = 0`）：
1. **破除 L3 `plugins` 倒挂与 `tools -> chat` 反引**：
   - 将内置插件/槽位/任务装配从 L3 rank 0 的 `plugins/` 迁回各自真正所属的域：
     - 工具插件注册迁至 `tools/`（L3 rank 1）；
     - 后台任务插件注册迁至 `background/`（L3 rank 2）；
     - 上下文槽位提供者与内置扩展包装配迁至 `chat/`（L3 rank 3）；
     - 默认块类型注册下沉至 `blocks/`（L2 rank 0）或 `domain/`；
   - 消除 `blocks/{history,parser}.ts -> plugins/block-types.ts`、`explain/explain.ts -> plugins/turn-hooks.ts`、`director/card-extension.ts -> plugins/declarative.ts`、`context/assembler.ts -> plugins/turn-hooks.ts`、`images/tool.ts -> tools/registry.ts`（改为消费 L0 契约并由 L3 注入）；
   - 将 `tools/{draft,note,read,workspace}-tools.ts -> chat/{draft,notes}.ts` 依赖的草稿/手记基础操作下沉至 L2（`blocks/`/`edits/`/`domain/`），由 `tools/` 与 `chat/` 单向共用。
2. **破除 L2 跨层反向与 `-> background/types.ts` 反引**：
   - 消除 `{blueprint,director,images,ledger,memory,opening} -> background/types.ts`（6 个子域 25 条文件边），将后台任务入队签名与载荷类型上收 L0 `domain/` 或由 L3 编排注入；
   - 消解 L2 链条反向边（`edits/index.ts -> ledger/schema.ts, memory/lore.ts`、`ledger -> canon/{cursor,edits}, director/{bit-judgments,bits,plan}, memory/*`、`memory -> context/assembler, director/{plan,pool}`、`canon/window -> context/assembler`、`canon/start -> director/lines`、`director -> context/{condition,template}`、`opening/opening -> context/template`、`retrieval/hybrid -> memory/event`）；
   - 将跨多个 L2 域（同时操作 `ledger`+`memory`+`director`+`canon`）的后台任务处理器（如 `ledger/scene-log.ts`、`ledger/gap-pass.ts`、`ledger/scene-archive.ts`、`canon/start.ts` 中的跨领域编排逻辑）抽离至 L3 `background/` / `chat/` 或改为注入窄端口回调；将纯条件求值/JSON/引用辅助（`context/condition.ts` 等）下沉至 L0 `domain/` 或 L2 低阶模块。
3. **破除同子域内文件级环（`cyclicFileEdges -> 0`）**：
   - 清理各子域内部双向互引文件环：`plugins`（21 条）、`images`（18 条）、`ledger`（18 条）、`director`（5 条）、`context`（4 条）、`tools`（4 条）、`canon`（3 条）、`memory`（3 条）、`background`（1 条）、`blocks`（1 条）以及 `store` 残余环；
   - 严守 R6：所有拆分/迁移动作与破环在同一批次内闭环；如新增任何顶层目录/根文件须同步登记于 `scripts/check-invariants.mjs` `OWNERSHIP`（不推荐新增未规划目录）；新文件禁止命中 `FRAGMENT_RE` 且遵守 `<= 600–800` 行约束。
4. **锁死零环基线**：
   - 运行 `node scripts/check-invariants.mjs --write-baseline` 验证并锁定 `cyclicSubEdges = []`、`cyclicFileEdges = []`、`orderEdges = []`、`storeReverse = []`，确保此后任何新环都会直接导致 `pnpm check` 失败。

**Blocked by:** 01

**Status:** done

- [x] L3 `plugins` 倒挂、`tools -> chat` 与 `{blueprint,director,images,ledger,memory,opening} -> background` 全部消除
- [x] L2 主链 `blocks -> structured -> edits -> ledger -> memory -> canon -> direction -> context` 单向无环且无 `orderEdges`
- [x] 全子域内文件环全部消除，不存在任何 2 个及以上文件的 SCC
- [x] `scripts/gate-baseline.json` 中 `cyclicSubEdges = 0`、`cyclicFileEdges = 0`、`orderEdges = 0`、`storeReverse = 0`（`G1 = 0`、`G2 = 0`）
- [x] 所有文件符合 G3 命名规范（无 `FRAGMENT_RE`）与 `OWNERSHIP` 登记要求，核心零 ST 依赖（I1/I15）
- [x] `pnpm check` 全绿通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `node -e 'const b=require("./scripts/gate-baseline.json"); console.log({sub:b.cyclicSubEdges.length,file:b.cyclicFileEdges.length,order:b.orderEdges.length,storeRev:b.storeReverse.length})'`

规格：`.scratch/p1a-decouple/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.1、§3(G1/G2)、§4(`P1-a` ①)

## Comments
完成：2026-12-04 达成 G1=0 与 G2=0（cyclicSubEdges 71->0、cyclicFileEdges 17->0、orderEdges 21->0、storeReverse=0），消除 L3 plugins 倒挂、tools->chat、L2->background 与 L2 反向边，17 个新文件均 <=501 行且 14 个巨型文件 0 增长（类型逃逸 69->66），pnpm check/typecheck/lint/321 单测/Web 体积预算全绿。
