# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13/14（**以 omp step5 为劳力推进终态；主干 13 条提交均经「主干全量门禁 + 关键用户路径实证」后推送**）：
  - **门禁**：新增 `scripts/check-commit-discipline.mjs`（每条提交须披露 `验证:`/`未验证:`，`fix` 须附 `红相:`，改 `src`/`apps` 必伴随测试或写 `无测试改动:`）与 `scripts/check-scripts-loadable.mjs`（`scripts/**` 被 biome 忽略，改为子进程真实 import），均并入 `pnpm check`；披露放宽为接受 `- 验证:` 列表项。
  - **前端**：备份恢复二次确认、32 处空 `catch` 清零、工坊导入与删库确认、STScript 不再当正文发给模型（快捷回复栏与输入框两条路径）、移动端写作台避开固定底栏、流式输出时触摸解除贴底锁；未消费写接口基线 85 → 79。
  - **内核与服务端**：测试类型全量收口（522 → 0，`pnpm typecheck` 现覆盖 core/st-compat/server 测试）、真实渠道工具协议保真与结构化降级边界、安全模式拦截故事级插件覆写（实证 403）、备份恢复流式 ZIP 误判与 I/O 错误分类（400 → 500）。
  - **发行与评测**：Tauri minisign 自动更新（实跑签名构建并验签通过，私钥在仓库外）、Live Gate A 运行手册与离线干跑（真实请求 0 条）、WS-K1 内核存储终态实施计划（`docs/dev/reports/core-terminal-k1-plan.md`）。

## 下一步
- **卡正则进提示词仍未修复**（玩家第一痛点），优先继续，详见「眼下要注意」。
- WS-K1：先定计划第 7 节的 11 项设计决策并写 ADR，再做 K1-A（原子步骤，涉及 542 个文件）。
- 其余：EJS 缺口（`include` 抛错 / 未知键抛错 / 无时间预算）、`visual-stage` 瘦身（依赖 MCP 平台）、WS-QA 黄金重卡矩阵。
- Live Gate A：缺人提供的源数据库、30 条消息、F0 配对与标注；`turn-mode-compare.ts:424-447` 种子未传给写作，真实跑前先修。

## 眼下要注意
- **卡正则**：5 轮修复单测全绿，但真实实例始终泄漏——后台导演/开局提示词仍含原文，主回合请求抓不到。已排除陈旧产物与错误链接（worktree 链接与 dist 均正确）。结论：修复没落在服务端实际发请求的路径上；续做必须先在真实实例里抓到泄漏请求并顺藤摸瓜，不要再对着单测修。
- 跑门禁必须记录**真实退出码**（管道与 `grep -c` 会把失败显示成成功），worktree 先 `pnpm install`；本地 lint 用 `pnpm exec biome check packages/ .agents/ apps/`（`biome check .` 会被未跟踪杂物污染）。
- 全量测试在多 agent 并行时有偶发（`sync-engine`、`backup-restore`、`w3-m1-canon-lazy`、`wave-a2-store-safety`），隔离复跑即绿；提交披露必须**先看结果再写**。
- 验证工具：`api --out` 二进制已改为写原始字节；建卡要带 `{format:"json",data}` 信封；端口从 `browser state` 取；流式抓包用 `/__capture/stream`。
- Antigravity 的 5 个 Stage-3 worker 仍在跑（配额重置后会重复劳动），其 worktree 产物已抢救提交到分支。
