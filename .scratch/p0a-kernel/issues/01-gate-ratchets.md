# 01：自动化门禁棘轮脚手架（G1/G2/G3/G10）

**What to build:** 升级 `scripts/check-invariants.mjs`（保持零外部依赖或复用仓库既有 TypeScript 编译器 API）上线四条机器防回归门禁：
1. **G1（文件 + 子域双层无环自动棘轮）**：登记 `packages/core/src/` 全部 27 子目录 + 10 根文件归属表（`index.ts` 为 L3 之上 Facade，`env.ts`/`run-log.ts` 为 L1，其余 7 根文件为 L0，L2 采用分组偏序 DAG），未登记新子域直接报错；扫描覆盖 `import type` 并穿透 barrel `index.ts` re-export；废除手工白名单，改为对照 `merge-base` 自动计算环集合并断言 `currentCycles ⊆ mergeBaseCycles`（同时检测同子域内文件级双向环 `a.ts <-> b.ts`）。
2. **G2（Store 零新增反引）**：自动断言 `packages/core/src/store/` 对 L2/L3 子域的依赖集合 `⊆ mergeBase`。
3. **G3（目录总量 + 文件复杂度 + 类型逃逸）**：新建非测试源码文件 >600 行告警 / >800 行失败；禁止 `*-part2.ts` / `*-misc.ts` 等无内聚碎片命名；对存量 >1,000 行巨型文件、目录级总行数与 `as any`/`as unknown` 计数实施只减不增棘轮。
4. **G10（总线与动态导入逃逸封堵）**：静态禁止 `packages/core/src/` 内非字面量 `import()` 与 `createRequire`；校验 `emit`/`service` 命名空间必须来自已声明的注册常量（对存量违规走自动子集棘轮，禁新增任意字符串）。

**Blocked by:** 无

**Status:** done

- [x] `packages/core/src/` 全部 27 子目录 + 10 根文件在门禁归属表中 100% 登记，新增未登记目录时 `pnpm check` 失败
- [x] G1 解析 `import type` 与 barrel re-export，在无 git 历史或独立测试夹具上支持显式 `--baseline` 模式供单元测试验证
- [x] 门禁单元测试覆盖以下红灯用例：新增 1 条子域环、新增 1 条同子域文件级环、新增 `store -> L2` 反引、新增 >800 行源码文件、新增 `*-part2.ts`、新增动态 `import(expr)` 或未注册 `service("ad-hoc")` 均触发失败
- [x] 现有代码库在未改动业务代码的前提下，`pnpm check` 全绿通过并锁定当前棘轮基线
- [x] 在 `docs/dev/NOTES.md` 简要记录 G1 执行纪律（禁止在未破环 PR 中移动/重命名带环文件）

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.1、§3

## Comments
注：`scripts/check-invariants.mjs` 属于 `.devloop/protected.sha` 保护文件，本工单须在人工授权的交互会话中执行（devloop 下次启动会自动接受新基线）。
完成：2026-12-03 G1/G2/G3/G10 棘轮落地（环签名用环参与边集合，对删边单调；G3 尺寸棘轮走 `scripts/gate-baseline.json` 快照重锁），22 个红灯/绿灯测试与 `pnpm check` 全绿（2604 unit），基线锁定：173 子域环边、291 文件环边、59 层序违规、16 store 反引、16 巨型文件、75 类型逃逸。
