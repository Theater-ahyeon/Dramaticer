# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**统一主纲领 `W1-S` 安全止血片完成并验证，待人类审批后合入 `main`**，未自动 commit）：
  - **权威基线与治理登记**：追加 **ADR-0178**（采纳 `dramaticer_unified_master_blueprint.md` 覆盖旧方案冲突条款与 ADR-0177 ≤40 API 上限）；在 `docs/dev/HUMAN.md` 登记 §八 3 项待拍板决策（`HUMAN-29` `mvu.*→ext.*`、`HUMAN-30` `RuntimeComputeProfile` 放宽档、`HUMAN-31` 私有重卡语料维护）。
  - **D12 `st-ejs` 隔离升级**（`packages/st-compat/src/st-ejs/{sandbox,sandbox-worker}.ts`）：每故事常驻零权限 `--permission` 热子进程（空 env、64MB 堆、逐次新建 `vm` 上下文、60s 空闲/`dispose`/越权/超时 `SIGKILL` 回收）；启动探针 fail-closed（`StEjsPermissionUnavailableError`）；`mode: "turn"` 默认 2s I17 钩子预算；`AsyncLocalStorage` 识别同步 RPC 重入（如嵌套 `getwi`）自动走隔离短命子进程防互锁。
  - **D13 外发请求 & MCP 策略**（`packages/server/src/{safe-outbound-fetch,mcp-policy,routes-channel-models,index}.ts`）：新增单次 DNS 解析 + IP Pinning（防 DNS-Rebinding）、永禁云元数据、默认禁私网、逐跳重定向复核并剥离跨源敏感头的 `safeOutboundFetch` 并接入渠道模型拉取路由；非回环部署硬禁 `stdio` MCP，Streamable HTTP MCP 须命中 `DRAMATICER_MCP_HTTP_ALLOWLIST`。
  - **R3 / D11 安全门禁与变异验证**（`st-helper-functions.ts`、`scripts/check-security-ratchet.mjs`、`scripts/check-invariants.mjs`）：废除 ≤40 上限改为 `ST_HELPER_CAPABILITY_MAP satisfies Record<StHelperFunctionName, SandboxBridgeCapability>`；AST 校验 `mvu.ts` 调用 `commitGuardedLedgerWrites`、L1/L2 边界与全仓零 `allow-same-origin`；修复原 `collectStringLiterals` 中 `ts.forEachChild` 提前中止 Bug；5 项变异均实测触发 `[I18]` 红灯并复原通过。
  - **验证结果**：`pnpm run invariants`、`pnpm run typecheck`、`biome check .`、W1-S 9 份专项单测（64/64）与 `scripts/test/check-invariants.test.ts`（48/48）全绿；全仓 `pnpm test` 共 497/498 文件通过，唯一红灯为 `main` 存量遗留 `packages/web/test/wave-c3-resilience-budget.test.tsx`（期望旧值 `totalCssKb: 40`，`budget.mjs` 已按 ADR-0176 升至 `58`；因 `W1-S` 严禁触碰 `packages/web/**` 未修改）。

## 下一步
- 由用户确认并提交/合入 `feat/w1-s-security`（worktree：`E:\agentcoding\Dramaticer-wt-w1-s`）至 `main`。
- 按施工顺序进入 **`W1-D`（数据与协议）**：在独立同级 worktree 对齐 D7 领域中性资产表与协议增量 DTO，补双驱动迁移/回滚与 `StoryPackDbSnapshot` 往返单测。

## 眼下要注意
- `W1-S` 改动严格限定在允许路径内，零改动 `packages/web/**` 与 `packages/core/src/store/migrations*.ts`。
- `packages/web/test/wave-c3-resilience-budget.test.tsx` 的 `totalCssKb` 断言漂移须在允许触碰 `packages/web/**` 的后续片（`W1-L`）同步修正。
- 后续每片继续使用仓库**同级目录** worktree（如 `E:\agentcoding\Dramaticer-wt-w1-d`），严禁嵌套在 `.worktrees/` 内。
