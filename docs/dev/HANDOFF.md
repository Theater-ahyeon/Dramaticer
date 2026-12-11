# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**重前端酒馆角色卡兼容性收尾提交**）：承接基线提交 `58bc42c4`，补齐并提交最后 4 项实机复验修复（`opening-candidates.ts` 短路跳过卡片前端开场候选、`renderer.ts` 拆解 ```` ```text ```` HTML 围栏、`shim-slash.ts` 补齐 `SlashCommandParser.addCommand` 旧版别名、`floor-sandbox-runtime-shim.ts` 纳入 `position: fixed/absolute` 首楼高度测量），已验证 `check-invariants: ok`、全仓 `typecheck`/`pnpm build`、`biome check packages/`（1,694 文件 0 错）与 6 张重前端卡隔离实机截图全绿。
- 并行基线 `58bc42c4` / `90d8b4d1` 已含 W0-0 收口、`HUMAN-17`/`HUMAN-18` 与 `verify-replay-protocol` 同步。

## 下一步
- 另一会话正在 `w0-1`～`w0-4` 独立 worktree 推进 W0 清理、CSS 分层预算与兼容收口，待其合回 `main`。
- 后续可选 Phase 2 增强：按 I3 登记并离线内置常用前端运行时（Tailwind / FontAwesome / VueRouter / Pinia），以及为直操父 DOM `#chat .mes[mesid="0"]` 类超重卡提供受控楼层挂点。

## 眼下要注意
- 总 CSS 当前接近 `39.6 / 40.0 KB`（gzip），W0-1 新增样式须留意压缩体积预算。
- 根目录本地未跟踪文件（`.baibai_book.json`、`.yq/`、`images/`、`*_AUDIT.md`、`.scratch/_tmp_asar_probe.mjs`）均未纳入提交；仓库代码请使用 `pnpm exec biome check packages/` 校验。
- 修改 12 个受覆盖的后台重放/互斥/台账编辑文件后，务必运行 `node .agents/skills/verify-replay-protocol/scripts/run-check.mjs` 与 `repro-findings.mjs --assert-all-fixed`。
