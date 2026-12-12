# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**Dramaticer 统一总方案 Wave 1 → Wave 4+ 全量验收 + 新壳全流程实机走查 + 私有重卡基准 + 技能同步与收口**）：
  - **Wave 1 → Wave 4+（16 片全量合入 `main`）**：安全止血（L2 `floor-renderer`、常驻 `--permission` `st-ejs`、`safeOutboundFetch`）、中性资产 `v105–v108`、写手 Variant S、场记/结算器 S2、Server-First、6 合 1 资产工作台、NextShell 新壳切流并彻底删除 `web/src/v4/`（218 文件/-114,701 行）、重卡单 Portal/LRU/三错熔断 + 纯 AST `st-ejs`、RP 动作/Vision/D17 CAS 撤销、TLA+ D19 扩容（24,324 状态 0 错 + 14/14 实码）、防串戏多卡群聊/Luker 面板工坊/伴侣舞台/音频 BGM、MCP 客户端 + 零依赖 `scrypt`/`AES-256-GCM` 加密同步 + 公平分桶后台泵 + 桌面 Sidecar 守护。
  - **隔离实例全流程走查（`live-next-shell-full3`）**：真实 Chromium 跑通密码门禁（401/错密/登录）→ R4 第 0 楼本地预览 → 0-LLM 示例故事 → 实时 SSE 回合 → 书卷/剧场切换与分支下拉 → 统一工作台 6 签（记忆/导演/时空/设定与写作/检视器/助手）→ CLI `explain --node --json`（exit 0）→ `/assets` 6 签资产库 → `/settings` 3 组设置 → 手机 `390×844` 零溢出 + 底部「世界」抽屉，全程 `overflowPx: 0`、`pageErrors: []`、`consoleErrors: []`。
  - **本地私有重卡基准（I2 脱敏）**：新增 `scripts/bench-st-cards.mjs` 与 `pnpm bench:st-cards`，本机 214 张卡（191 PNG / 23 JSON，58 重卡，196 世界书）聚合通过率 **`211 / 214 = 98.6%`**（阈值 ≥ 95%，仅 3 例 `invalid_json_payload`），零私有标题/路径入库或入日志。
  - **技能与跨端核验**：`.agents/skills/verify-dramaticer/`（`SKILL.md` + 6 份 `features/*.md`）已全面对齐切流后的 NextShell `NEXT_TESTIDS` 与路由；`node apps/android/test/run-java-tests.mjs` 通过；清理废弃 worktree `Dramaticer-wt-1a-web` 与 `feat/stage-1a-web-core` 分支。

## 下一步
- 在宿主机交互式终端（非沙箱子进程环境）执行 `cargo check --manifest-path apps/desktop/Cargo.toml` 验证 Tauri 桌面壳完整链接，并在连接实体 Android 设备后做一次 WebView `visualViewport` 与底屉手势走查。

## 眼下要注意
- 代理沙箱内执行 `cargo check` 会因 Windows `0xc0000142 (STATUS_DLL_INIT_FAILED)` 在 `libc` / `vswhom-sys` build-script 启动子进程时中断，属沙箱进程边界限制；`apps/desktop/src/*.rs` 独立 `rustc` 语法检查已通过。
- 根目录既有未跟踪本地/审计文件（`.baibai_book.json`、`.yq/`、`*_AUDIT.md`、`images/` 等）与同级用户 worktree（`Dramaticer-ext`、`Dramaticer-omp`）均刻意保留未删。
