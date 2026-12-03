# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-03（p0a-kernel/04）：合入隔离 worktree 完成的统一受守结算网关 + 玩家锁硬守卫 + `mvu.*` 写域隔离 + 后台易变字段全量覆写 + G5 门禁：
  - 新增 `packages/core/src/ledger/gateway.ts`（595 行，零 `StoryStore` 依赖、零 ST 概念）：集中执行祖先路径 `player_edits` 前缀锁（含子树否决）、四级静态优先级仲裁（`player_lock > player_edit > rule_extension > background_settler`）、领域中性 `allowedPrefixes` 写域守卫、易变字段全量覆写差分（`diffVolatileFieldOverwrites`）及 `memory_rejections`/Trace 拒收记录。
  - 全四路写入通道收口至唯一网关：`settle.ts`（缩至 1107 行）、`scene-log.ts`（缩至 1079 行）、`pending.ts` 与 `packages/server/src/routes-sandbox.ts`（停止伪造 `source: "player"`，改按 `rule_extension` + 渲染器声明前缀鉴权）；`st-compat` 为 `st-mvu` 与 ST 渲染器声明 `allowedPrefixes: ["mvu"]`。
  - 扩展 `packages/core/src/ledger/schema.ts` 与 `LEDGER_PATH_GUIDE` 合法支持 `injuries`/`injuries.<slug>`/`mood`/`posture`；新增 `packages/core/test/ledger-gateway-g5.test.ts`（8 项 G5 公共端口契约测试，含 `UnitOfWork` 原子回滚）。
  - 同步重锁 `scripts/gate-baseline.json`（`ledger`/`plugins` 目录总量随新网关与写域字段更新）；`pnpm check` 全绿（310 测试文件，2,633 unit passed，7 live skipped）。

## 下一步
1. 并行推进 `p0a-kernel/05`（`CompiledTurnIR` 缓存主干 + 废 `request.rewrite` + 拆 `turn.ts` 旁路 + `lore_constant`/`lore_dynamic` + `story_kv` 版本号 + G4）与 `p0a-kernel/06`（I11 后台硬预算含重试上限与显式豁免 + I6 手动切换 + G8，独立 worktree）。
2. `05` 完成后推进 `p0a-kernel/07`（双水位块状滚动预热 + 多级缓存断点），收官 P0-a 后进入 P0-b。

## 眼下要注意
- 根目录未跟踪的 `*_AUDIT.md` 不可提交，每次 `git add` 显式列出文件路径，不用 `git add -A`。
- `packages/core/src/chat/providers.ts`（1918 行）与 `chat/turn.ts`（1327 行）为 G3 巨型文件基线，新增逻辑须放独立内聚文件并缩减旧文件行数。
