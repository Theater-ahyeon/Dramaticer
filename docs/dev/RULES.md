# 规则（只收录机器判不了的条目）

> 每晚复盘当天提交与返工原因。结论**优先**落成类型、Lint 或测试（`scripts/check-*.mjs`、契约测试、TLA+ 等）；
> 只有机器无法判定的才写进本文件。改代码前先读本文件。
> 条目格式：日期 · 触发返工 · 根因 · 规则 · 为什么机器判不了。

## 现行

- 2026-12-13 · 初始 · — · 用户报的问题先**照原样复现**（真实入口 + 真实输入）再修；复现不了就先说明，不要凭猜测改。
  为什么机器判不了：是否「原样」复现、是否覆盖了用户实际路径，属于判断而非可判定约束。
- 2026-12-13 · 初始 · — · 每晚复盘当天提交，把返工原因写成规则；能机器化的当场机器化，不能的写进本文件。
  为什么机器判不了：复盘是否有洞见、规则是否值得留，属于判断。
- 2026-12-13 · 只读研究 subagent 跑了 87 步后 `fetch failed`，结论全丢 · 提示词没给工具预算、范围写太宽 · 只读研究类提示词必须写明工具调用预算（约 15–25 步）并要求「不要整读大文件，用 grep + 短区间」。
  为什么机器判不了：预算给多少、范围切多窄，取决于问题本身。
- 2026-12-13 · 停掉 agent 会连带删掉它的 share worktree，22 个未提交文件险些丢失 · 停止前没有先落检查点 · 任何 agent 停止、换模型或 kill 之前，先把它 worktree 的改动精准 `git add` + commit 到分支（不 push）。
  为什么机器判不了：「已提交」可机器查（`git status`），但「什么时候该停」是判断。
- 2026-12-13 · 子 agent 自报「0 错 / 全绿」不可直接采信 · 自报与实测可能不一致 · 主 agent 必须独立复跑关键门禁（至少 `tsc -p tsconfig.test.json` 的责任范围 + 相关测试）后再采信并合入。
  为什么机器判不了：复跑哪些门禁、抽验到什么程度，取决于改动风险。
- 2026-12-13 · 两次把「命令没跑起来」误读成「0 错」：一次是 `cmd | tail` 吞掉退出码，一次是没装依赖的 worktree 里 `pnpm exec tsc` 失败后用 `grep -c` 数错误行 · 门禁命令的退出码与运行环境没有先确认 · 跑门禁必须记录**真实退出码**（重定向到文件后读 `$?`，或 `set -o pipefail`），并先确认该 worktree 已 `pnpm install`；不要用管道或行数统计代替退出码。
  为什么机器判不了：这是执行者的命令习惯，仓库无法约束。
- 2026-12-13 · 本地 `pnpm run lint`（`biome check .`）在主仓与各 worktree 都失败 · 工作区里的未跟踪杂物（`images/`、`.yq/`、截图等）会被 Biome 检查 · 本地验证用限定范围 `pnpm exec biome check packages/ .agents/ apps/`；`pnpm check` 的全量 lint 只在干净检出（CI）上成立。
  为什么机器判不了：杂物因人而异，无法在仓库里枚举。

## 现行（追加）

- 2026-12-13 · 卫生切片的新断言写成「仓库根不存在 `images/sandbox-assets`」，在早已有该目录的工作区必然失败 · 断言耦合了工作区的既有状态 · 测试断言只能针对「本次测试自己创建/改动的东西」（用前后快照比对存在性与 mtime），不要断言环境的绝对状态。
  为什么机器判不了：断言是否过度耦合环境属于判断。

## 待机器化（已定位根因，尚未落地）

- `packages/server/test/backup-restore.test.ts` 的 128 MiB 流式恢复用例在高负载下约 2/3 概率返回 400（机器空闲后连跑 6 次全过）：需判定是服务端恢复路径的健壮性问题还是测试时序问题，并给出红相。

## 已机器化（不在本文件维护）

- 验证工具二进制响应导出
  → `control-dramaticer.mjs` 按 Content-Type 将 `api --out` 的二进制响应写为原始字节，JSON 信封另存为 `<path>.json`。
- 测试产物目录隔离
  → `packages/server/test/vertex-credentials.test.ts` 断言沙箱资产写入临时 `media/sandbox-assets`，并用前后快照确认仓库根 `images/sandbox-assets` 未被本次测试创建或改动。
- 每个改动都要跑测试、提交写明跑了什么与没试什么、每个修复要有在旧代码上失败的测试
  → `scripts/check-commit-discipline.mjs`（`pnpm run commits`，已并入 `pnpm check`）。
- 块注释里写进 `*/`（如把 `packages/<pkg>/src` 写成通配）导致注释提前闭合、模块加载即崩。
  实证：`node --check` 抓不到（语法仍合法），`biome.json` 又把 `scripts/**` 排除在 lint 之外
  → `scripts/check-scripts-loadable.mjs`（`pnpm run scripts:loadable`，已并入 `pnpm check`）。
