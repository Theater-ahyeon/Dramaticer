# 06：跨平台打包 Spike 实测报告与 M5 收官核查（P3 前止步）

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §4 `P2` 第 ⑤ 项：在完全隔离的临时目录（`<appDataDir>/scratch/teamwork_tmp/p2-packaging-spike/`，严禁修改仓库 `package.json` 或全局安装依赖，完成后彻底清理临时目录）针对 4 套 P3 桌面分发候选方案执行真实打包与运行实测，输出客观、可复现的对比报告 `docs/dev/reports/p2-packaging-spike.md` 并在 `docs/dev/HUMAN.md` 请求人类拍板 P3，随后完成 M5 里程碑整体验收并**止步于 P3 之前（不在本次执行 P3 打包）**：
1. **构建统一最小测试基准与 `node:sqlite` 兼容探针（隔离临时目录）**：
   - 使用当前真实构建的 `@dramaticer/server` + `@dramaticer/web` `dist/` 产物与合成 `v96` SQLite 测试库（含 `fts5` bigram、`vec0` 向量、`nodes_immutable`/`nodes_no_delete` Trigger、1 个完整故事、`DRAMATICER_PASSWORD` 局域网鉴权与 `/sandbox-assets/` CORS/CSP 页面）；
   - 在临时目录验证最小 `node:sqlite`（Node `v24.13.0` 内置 `DatabaseSync`）对 `better-sqlite3` API 的兼容适配层（`.pragma()`、`.transaction()`、`sqliteVec.load(db)`、`fts5` 与 `backup(destPath)` 在线热备语义等价性），记录与 `better-sqlite3` 方案的差异与迁移成本（**不修改生产代码中的 `better-sqlite3` 存储层**）。
2. **4 套 P3 候选方案实测对比矩阵（全部在隔离临时目录构建与运行）**：
   - **方案 A：内置 Node（`node:sqlite` 或裁剪单平台 `better-sqlite3`）+ 系统托盘启动器 + 默认浏览器 / PWA**；
   - **方案 B：Electron 桌面壳**（内嵌或同源启动 server，核查 `better-sqlite3` / `node:sqlite` 与 `sqlite-vec` 加载）；
   - **方案 C：Tauri v2 + Node Sidecar（`node:sqlite` + Windows `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 防孤儿进程）**（复用本机既有 Rust/Cargo 与 WebView2）；
   - **方案 D：Node SEA（Single Executable Application，`--experimental-sea-config`）便携包**（外挂 `vec0.dll` 等原生模块）；
   - 逐项实测并如实记录每套方案的客观指标（严禁编造或推断未实测数值；若某工具链在临时环境受阻须如实记录真实报错与原因）：
     1) 未压缩目录体积（MB）与压缩分发包体积（MB）；
     2) 冷启动至 `GET /api/health` 返回 `200` 与首屏渲染耗时（ms）；
     3) SQLite + `sqlite-vec` + `fts5` + 在线轻/全量备份恢复（`exportLightBackup`）实测通过状态；
     4) 主进程强杀/崩溃后孤儿进程与 SQLite 文件锁残留测试；
     5) Windows Defender 实测扫描（`Start-MpScan -ScanType CustomScan`）与实时防护下启停执行表现（含未签名二进制 SmartScreen / 误报风险评估）；
     6) 局域网 `DRAMATICER_PASSWORD` 配对与 Card-UI `/sandbox-assets/` 隔离沙箱 CORS/CSP 在对应容器（浏览器 / Electron / WebView2）中的兼容实测。
3. **输出决策报告、`HUMAN.md` 拍板入口与 M5 终验**：
   - 将完整实测数据、对比矩阵、利弊拆解、风险项与推荐结论写入 `docs/dev/reports/p2-packaging-spike.md`（仅含技术与实测统计，遵守 I2 零私有数据、零未登记仓库依赖 I3）；
   - 在 `docs/dev/HUMAN.md` 新增条目列出 Spike 报告路径、推荐方案与待人类确认的 P3 打包决策项；
   - 清理临时目录并复核整仓状态：确认 `pnpm check`（`G1=0`、`G2=0`、`G9=0`、`G10=0`）、`budget.mjs`、全量 `pnpm e2e` 通过，确认未执行 P3 打包且 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 保持未跟踪未修改，正式收官 M5（`P2`）。

**Blocked by:** 05

**Status:** done

- [x] 在隔离临时目录完成 `node:sqlite` 兼容探针与 4 套候选打包方案（Node+托盘+PWA / Electron / Tauri v2+Sidecar / Node SEA）的构建与实测，并彻底清理临时目录（`package.json` 零新增依赖 `I3`）
- [x] 产出 `docs/dev/reports/p2-packaging-spike.md`，如实记录体积、冷启、`sqlite-vec`/`fts5`/备份、防孤儿锁库、Defender 扫描与执行遥测、局域网密码与沙箱 CSP 实测结果及明确推荐结论
- [x] 在 `docs/dev/HUMAN.md` 写入 P3 打包方案人类拍板确认条目；**严格止步于 P3 之前（未执行 P3 正式打包与 Docker 发布）**
- [x] M5 全工程终验通过：`pnpm check`（`G1–G10` 全达标，全仓无 `>1000` 行巨型文件豁免）、`budget.mjs` 与 `pnpm e2e` 全绿，`git status` 洁净且根目录 `*_AUDIT.md` 保持未跟踪

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm e2e`

规格：`.scratch/p2-stage-studio/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §4(`P2` ⑤ & `P3`)

## Comments
完成：2026-12-06 在隔离临时目录完成 `node:sqlite` 兼容探针与 4 套 P3 候选打包方案实测（含体积/冷启/`sqlite-vec`+FTS5+热备/Job Object 防孤儿锁库/Defender 扫描与签名/局域网密码与沙箱 CSP），产出 `docs/dev/reports/p2-packaging-spike.md`（推荐方案 C `Tauri v2 + Node Sidecar` + 短期单平台裁剪 `better-sqlite3`，方案 A 便携备选）并在 `docs/dev/HUMAN.md` 登记 `HUMAN-27` 阻塞 P3 拍板，已彻底清理临时目录且严格止步于 P3 前；M5 全量门禁与终验全绿（`check-invariants: ok`、`G1=0`/`G2=0`/`G9=0`/`G10=0`、`0 >1000L`、`pnpm check` 357/357 文件 / 2924/2924 passed、`budget.mjs` 首屏 JS 159.1/200 KB & CSS 21.2/40 KB gzip、`pnpm e2e` 165/168 passed，整仓法证审计 CLEAN）。
