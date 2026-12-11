# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11：完成 v5.0 实施前 W0-0 基线收口，未开始 W0-1。
- 基线提交 `58bc42c472c1fd68896e09efd3534324ff5c455e`：提交 628 项合法仓库改动，包含 100× UX、Book-Stage 01–04、重放并发协议 4+2 项修复、Wave A–D、验证技能与测试。
- `HUMAN-17`、`HUMAN-18` 已标记为已完成；`verify-replay-protocol` 的 `SYNC_COMMIT` 已同步到基线提交。
- 排除清单中的根目录本地文件、`.yq/`、`images/`、`.scratch/_tmp_asar_probe.mjs` 与审计文件均保留在本地，未进入提交。

## 下一步
- 从 W0-1 开始：清理 `code-plugins` / `playpacks` 残留、治理 CSS 分层预算并收口工程问题。
- 提交前发现 `packages/web/src/v4/NewStoryDialog.tsx` 的 import 顺序未通过 Biome；该文件属于存量改动，W0-0 未修改其代码。

## 眼下要注意
- W0-0 期间工作区新增了 `packages/core/src/direction/opening-candidates.ts`、`packages/st-compat/src/st-renderer/renderer.ts`、`packages/st-compat/src/st-renderer/shim-slash.ts`、`packages/web/src/sandbox/floor-sandbox-runtime-shim.ts` 四项未提交修改，已保留给人类或后续任务确认。
- 总 CSS 当前为 `39.6 / 40.0 KB`（gzip），W0-1 新增样式须留意压缩体积预算。
- 根目录未跟踪脚本会触发 `biome check .`，仓库代码使用 `pnpm exec biome check packages/` 校验。
