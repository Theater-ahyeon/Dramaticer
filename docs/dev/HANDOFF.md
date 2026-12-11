# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**Dramaticer 统一总方案 Wave 1 → Wave 4+ 全量实施、切流并全仓验收通过**，仅本地 commit 未 push）：
  - **Wave 1（8 片）**：`W1-S`（L2 `floor-renderer`、常驻 `--permission` `st-ejs`、`safeOutboundFetch`、非回环禁 `stdio` MCP、D11 能力棘轮与 ADR-0178）、`W1-D`（D7 中性资产表 `v105`、fail-closed 表分类、D15 DTO、`connected{bootId, versions}`）、`W1-L`（`web/src/{lib,features}`、D2/D4/D5/D6/D16、门禁泛化）、`W1-B`（D9 统一正文视图、D10 `mvu` 冻结与 ST 词汇棘轮）、`W1-W`（写手 Variant S）、`W1-T2`（场记/结算器 S2 + #4a/#4b + `玩家锁定路径` 尾部注入 + LLM `mvu.*` 丢弃记 Trace）、`W1-E`（设备会话、扫码直登、`ETag` 304、`?w=320` 零依赖缩略图）、`W1-A`（一等资产路由 + `features/studios/` 6 合 1 资产工作台）。
  - **Wave 2（4 片）**：`W2-A`（`web/src/shell/` 新壳 U1–U14、R4 0-LLM 预览、Profiler 0 重绘）、`W2-B`（`st-ejs` 纯 AST 子集、MVU v1、ST 整包 Dry-Run/Tier B 抢救、D14 重卡单 Portal/LRU/三错熔断与四类红线测试）、`W2-C`（`v106` `node_flags`/`node_attachments`/`edit_revision`、Vision G4 契约、`GenerationParams` 白名单、代写/续写/`/hide`/共享子树克隆/D17 CAS 逆向撤销/多设备 `activeRun` 附着）、`W2-D`（D19 TLA+ 6 动作扩容至 24,324 状态零错误 + 14/14 实码通过）。
  - **Wave 3（3 片）**：`W3-B`（`v107`、防串戏多卡群聊、`promptCacheKey` 分角色、`.dramaticer` 模板 I2 毒药 0 命中、`RuntimeComputeProfile` & 默认关 `TurnAuditJob`、`exportLightBackup`、脱敏诊断包、`plot-beat`、`.epub` 与 wiki-diff）、`W3-C`（Luker 面板工坊 + 0-LLM MVU 转换器、伴侣视觉舞台 + 可选 VN、多引擎 TTS/BGM）、`W3-A`（默认壳切流、`features/compare/`、**彻底删除 `web/src/v4/` 218 文件/-114,701 行**、`check-invariants.mjs` `src/v4/` 字面量归零、单口径体积实测 `JS 104.1 / CSS 4.3 / 总 CSS 8.8 / Play 16.4 KB gz`）。
  - **Wave 4+（`W4-A`）**：标准 MCP 客户端（Streamable HTTP/loopback stdio + I18 审批 + I17 超时）、`v108` `sync_oplog` + 零依赖 `scrypt`/`AES-256-GCM` 端到端加密增量同步、按故事公平分桶后台调度泵、桌面 Sidecar 崩溃自动拉起与跨平台层补齐。
  - **全仓最终验证**：`pnpm build`、`check-invariants: ok`、`typecheck`、`biome check packages/`（1605 文件 0 错）、`budget.mjs`、TLC `--strict-drift` + `repro-findings --assert-all-fixed`、全仓单测（454/454 非 live 文件 3356 用例全绿）、`node:sqlite` 双驱动矩阵（10/10 文件 47/47 用例）与 Playwright 桌面+移动 E2E（2/2）全通过。

## 下一步
- 按需审阅本地 `main` 提交链后决定是否推送远端；如需在本机跑私有重卡基准，可执行 `pnpm bench:st-cards`（语料位于 `eval-private/st-cards/`）；在 Android 实机上可做一次 WebView `visualViewport`/底屉人工走查，并在修复宿主机 Rust `libc` 工具链后跑一次 `cargo check --manifest-path apps/desktop/Cargo.toml`。

## 眼下要注意
- 根目录既有未跟踪本地/审计文件（`.baibai_book.json`、`.yq/`、`*_AUDIT.md`、`images/` 等）及旧 worktree（`Dramaticer-ext`、`Dramaticer-omp`、`Dramaticer-wt-1a-web`）均刻意保留未删。
- `verify-dramaticer` 特性文档此前针对旧 `v4` 壳维护，切流新壳后下次使用建议再跑一次 `/maintain-verification-skill` 对齐新壳选择器。
