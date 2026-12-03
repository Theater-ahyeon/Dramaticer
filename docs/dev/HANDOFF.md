# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-03（p0a-kernel/01 门禁棘轮脚手架，人工授权修改保护文件）。升级 `scripts/check-invariants.mjs` 落地 G1/G2/G3/G10，零业务代码改动：
  - G1：27 子目录 + 10 根文件归属表（预登记 `domain/` 供工单 02）；TS AST 扫描覆盖 `import type` 并按名穿透 barrel re-export；环签名 = 环参与边集合（对删边单调，破环不误红），对照 `merge-base(HEAD, origin/main)` 子集棘轮；同子域文件级环与层序违规同棘轮。
  - G2：store→L2/L3 反引集合 ⊆ mergeBase（锁 16 子域）。G3：新文件 >600 告警 / >800 失败、碎片命名禁止；巨型文件/目录总量/类型逃逸对照 `scripts/gate-baseline.json`（`--write-baseline` 显式重锁）。G10：非字面量 `import()`/`createRequire` 与未注册总线命名空间子集棘轮。
  - 新增 `scripts/test/check-invariants.test.ts` 22 个红灯/绿灯用例（含真实 git 历史的 merge-base 集成用例）；基线锁定：173 子域环边、291 文件环边、59 层序违规、16 巨型文件、75 类型逃逸、6 总线转发签名。
- 验证：`pnpm check` 全绿（invariants + typecheck + lint + 2604 unit passed，7 live skipped）。

## 下一步
1. `p0a-kernel/02`：外科 L0 契约下沉（`domain/`）+ 同步防 `async` `UnitOfWork` + 三核心表（`nodes`/`state_diffs`/`player_edits`）窄端口反转。
2. 02 完成后 03/04/05 可三线隔离 worktree 并行，再 06/07；顺序见 `.scratch/README.md`。

## 眼下要注意
- 门禁纪律（详见 NOTES「架构门禁与棘轮」）：禁止在未破环 PR 中移动/重命名带环文件；往存量目录加文件会涨 G3 目录总量打红——新代码进新目录或与同目录删减抵消；合法净增长须 `--write-baseline` 重锁与增长同 commit 并写明理由。
- `scripts/check-invariants.mjs` 是 `.devloop/protected.sha` 保护文件，本次已获人工授权；devloop 下次启动自动接受新基线。
- server 与 e2e 读取 `core`/`protocol`/`st-compat` 的 `dist`；修改上述包后需先构建再单独跑 e2e（`pnpm e2e` 会自动触发完整构建）。