# P2 跨平台打包 Spike 实测对比报告（供 P3 拍板）

- 对应工单：`.scratch/p2-stage-studio/issues/06-p3-packaging-spike-report.md`
- 基准代码：`main` @ `5e664a49`（Schema 版本 `v97`，含 `@dramaticer/{core,protocol,canon,visual-stage,st-compat,server}` 与 `@dramaticer/web`）
- 实测环境：`Microsoft Windows NT 10.0.26200.0`（X64，非管理员会话）、`PowerShell 7.6.10`、`Node v24.13.0`、`pnpm 10.32.1`、`rustc/cargo 1.98.1`（`x86_64-pc-windows-msvc` + VS 2022 Build Tools `17.14.25` MSVC `14.44.35207` + WinSDK `10.0.26100.0`）、WebView2 Evergreen（`158.0.4370.45`/`61`）、Electron `45.6.1`、Windows Defender 实时防护全开（`AntivirusEnabled / RealTimeProtectionEnabled / BehaviorMonitorEnabled / IoavProtectionEnabled = True`）。
- 合规声明：全部构建与测试均在隔离临时目录完成，**零修改仓库 `package.json` / `pnpm-lock.yaml` / `DEPENDENCIES.md`（I3）**，**零使用私有数据（I2）**（仅使用合成 `v97` 测试夹具 `seed-v97.db`），**未执行 P3 正式打包与 Docker 发布**。

---

## 1. 4 套 P3 候选方案实测对比矩阵

统一测试夹具 `seed-v97.db`（由 `StoryStore.open` 创建，Schema `v97`，含 `nodes_immutable` 与 `nodes_no_delete` Trigger、中文二字词 `chunks_fts_bigram`、1024 维 `vec0` 向量、`compat.st-card-sandbox` 开启且挂载 `18,031 B` 的 `tavern_helper` 脚本以实测 `/sandbox-assets/` 外置加载与三分组 CSP）。

| 实测维度 | 方案 A1：内置 `node.exe` (`node:sqlite` shim) + Win32 托盘/Job + 浏览器 | 方案 A2：内置 `node.exe` (裁剪 `better-sqlite3`) + Win32 托盘/Job + 浏览器 | 方案 B：Electron `45.6.1` 独立壳 (`better-sqlite3`) | 方案 C：Tauri v2 (`2.13.0`) + Node Sidecar (`node:sqlite`) + Job Object | 方案 D：Node SEA (`--experimental-sea-config` + `postject` + 外挂资源) |
|---|---|---|---|---|---|
| **① 未压缩体积 / `.zip` 体积** | `138.34 MiB` (`145,061,871 B`) / **`48.30 MiB`** (`50,649,478 B`) | `140.30 MiB` (`147,115,373 B`) / **`49.23 MiB`** (`51,625,486 B`) | `412.14 MiB` (`432,160,498 B`) / **`171.74 MiB`** (`180,079,963 B`) | `152.52 MiB` (`159,923,642 B`) / **`50.94 MiB`** (`53,413,775 B`)（主壳 `8.65 MiB`） | `96.73 MiB` (`101,425,175 B`) / **`35.64 MiB`** (`37,372,862 B`)（`exe` `95.26 MiB`） |
| **② 冷启动至 `/api/health` 200（3 次实测 min / median / max）** | `1,495 / 1,503 / 3,430 ms` | `1,454 / 1,499 / 4,172 ms` | `1,320 / 1,423 / 3,597 ms` | `1,573 / 1,591 / 2,667 ms` | `224 / 317 / 1,636 ms`（启用 `useCodeCache`） |
| **②b 容器首屏 `#root` 就绪耗时** | `204 ms`（含密码登录 `444 ms`，Playwright Chromium） | `129 ms`（含密码登录 `557 ms`，Playwright Chromium） | `1,466 ms`（含登录 `1,174 ms`，含启动至沙箱就绪总耗时） | `1,061 ms`（含登录 `704 ms`，WebView2 从进程启动计） | `84 ms`（含密码登录 `662 ms`，Playwright Chromium） |
| **③ SQLite + `sqlite-vec` (`v0.1.9`) + FTS5 + `exportLightBackup`** | **通过**（`schemaVersion=97`，轻备份 `5,640,192 B` 校验通过） | **通过**（`schemaVersion=97`，轻备份 `5,640,192 B` 校验通过） | **通过**（`win32-x64.node` `NAPI=10` 免重建直载，`5,640,192 B`） | **通过**（`schemaVersion=97`，轻备份 `5,640,192 B` 校验通过） | **通过**（外挂 `vec0.dll`，`schemaVersion=97`，轻备份 `5,640,192 B`） |
| **④ 强杀主进程 (`taskkill /F /PID`, 无 `/T`) 孤儿与 SQLite 锁** | **0 孤儿进程 / 0 锁库**（Job Object 秒杀 `node.exe`） | **0 孤儿进程 / 0 锁库**（Job Object 秒杀 `node.exe`） | **0 孤儿进程 / 0 锁库**（Mojo IPC 断开后子进程自退） | **0 孤儿进程 / 0 锁库**（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 秒杀 Sidecar） | **0 孤儿进程 / 0 锁库**（单进程自退出） |
| **⑤ Defender 扫描耗时（`Start-MpScan` / `MpCmdRun -ScanType 3`）** | `7,107 ms` / `6,623 ms`（退出码 `0`，0 威胁） | `7,161 ms` / `6,631 ms`（退出码 `0`，0 威胁） | `8,187 ms` / `7,812 ms`（退出码 `0`，0 威胁） | `6,607 ms` / `7,707 ms`（退出码 `0`，0 威胁） | `1,398 ms` / `593 ms`（退出码 `0`，0 威胁） |
| **⑤b 二进制数字签名（`Get-AuthenticodeSignature`）与 SmartScreen 风险** | `node.exe` **Valid** (`CN=OpenJS Foundation`)；`Dramaticer.exe` (`~20 KB`) `NotSigned` | `node.exe` **Valid** (`CN=OpenJS Foundation`)；`Dramaticer.exe` `NotSigned` | `electron.exe` **`NotSigned`** | `node.exe` **Valid** (`CN=OpenJS Foundation`)；`dramaticer-tauri-spike.exe` (`8.65 MiB`) `NotSigned` | **`NotSigned`**（`postject` 注入直接**破坏**原 OpenJS 签名，产出 `95.26 MiB` 篡改 PE，SmartScreen 风险最高） |
| **⑥ 局域网 `--host 0.0.0.0` `DRAMATICER_SERVER_PASSWORD` + `/sandbox-assets/` CORS/CSP** | **全通过**（`401`→`204` Cookie；无 Cookie 拉 `/sandbox-assets/` `200` + `ACAO:*`；`origin="null"`，`DOMContentLoaded` 与 CSP 阻断通过） | **全通过** | **全通过**（`BrowserWindow` 内 `WebFrameMain` 实测 `origin="null"`、`DOMContentLoaded` 及 CSP 阻断全通过） | **全通过**（`WebView2` 加载 `http://127.0.0.1:<port>`，`allow-scripts` 零 `allow-same-origin`、`floor:ready` 回执与登录全通过） | **全通过** |

> 注：方案 A1/A2/B/C/D 的首次冷启（Run 1：`3,430` / `4,172` / `3,597` / `2,667` / `1,636 ms`）均显著慢于第 2/3 次（`~1.3–1.6s` 或 SEA `0.22–0.32s`），原因为 Windows Defender 实时防护首次扫描未签名的 `.exe` 与大量未缓存 JS 文件。

---

## 2. `node:sqlite`（Node `v24.13.0`）与 `better-sqlite3` 兼容探针实测结论

在不修改仓库生产代码的前提下，我们在隔离目录编写了 `better-sqlite3` → `node:sqlite`（`DatabaseSync` + `backup`）兼容垫片，并对 `StoryStore.open` 跑通全量一致性验证（结果：`v1..v97` 迁移、嵌套 `UnitOfWork` 与回滚、`sqlite-vec` 向量读写与 `Buffer.isBuffer` 校验、中文二字词 FTS5、`nodes_immutable`/`nodes_no_delete` I4 Trigger、`exportLightBackup` + `validateSqliteBackupFile` + `replaceDatabaseFromFile`、以及 `better-sqlite3` 与 `node:sqlite` 跨引擎互开同一数据库文件 **7 项全部通过**）。

实测确认的 **5 处真实 API 差异** 与迁移成本如下：

1. **事务状态属性不同**：`node:sqlite` 为 `db.isTransaction`，而 `packages/core/src/store/uow.ts:392` 读取 `db.inTransaction`。
2. **缺失 `.pragma()` 与 `.transaction()`**：`DatabaseSync` 无这两个方法；需自行封装 `PRAGMA ...`（支持 `{ simple: true }`）与基于 `BEGIN`/`SAVEPOINT`/`RELEASE`/`ROLLBACK` 的嵌套事务包装器。
3. **`backup()` 返回值不兼容**：`await sqlite.backup(db, destPath)` 返回裸 `number`（页数，例如 `15`），而 `story-store.ts:268, 281` 期待 `{ totalPages, remainingPages }`。
4. **命名参数严格校验**：`node:sqlite` 语句默认对对象多余键抛 `Unknown named parameter`，必须对每条预编译语句显式调用 `stmt.setAllowUnknownNamedParameters(true)` 才能匹配 `better-sqlite3` 行为。
5. **只读选项大小写与 BLOB/行对象类型差异**：构造选项为 `readOnly`（非 `readonly`）且需显式 `allowExtension: true` 才能加载 `vec0.dll`；`get()`/`all()` 返回 `[Object: null prototype]` 且 BLOB 返回 `Uint8Array`（`Buffer.isBuffer(val) === false`），直接导致 `memory-vectors.ts:107` 抛异常，必须在读取行时转换 `Buffer.from(...)`。
6. **实验性告警与迁移成本权衡**：Node `v24.13.0` 首次使用 `node:sqlite` 仍会输出 `ExperimentalWarning: SQLite is an experimental feature`（需加 `--no-warnings` 屏蔽）。相比之下，把 `better-sqlite3` 仅保留 `win32-x64.node` 裁剪到单平台只需 **`1.90 MiB`**（`.zip` 仅多 **`0.93 MiB`**），且零 API 语义差异风险。**结论：P3 阶段短期可直接使用单平台裁剪 `better-sqlite3`（或提供 `node:sqlite` 作为备用构建目标），待 Node `node:sqlite` 稳定脱敏后再正式迁移 `core/src/store/`。**

---

## 3. 实测暴露的仓库打包与构建阻塞项（P3 动工前须修复）

本次真实打包实测发现了 5 处现存工程缺口（当前 P2 阶段未改动生产代码，留待 P3 工单统一修复）：

1. **`scripts/package-release.mjs` 产物遗漏与首启崩溃（严重）**：
   - `scripts/package-release.mjs:68` 仍写死 `["core", "protocol", "st-compat", "server"]`，遗漏了 M5 新增的 **`canon`** 与 **`visual-stage`**，且未复制 `packages/st-compat/vendor/`（导致运行时沙箱垫片缺失）。
   - `scripts/package-release.mjs:126` 将 `channels.example.yaml` 预复制为 `data/channels.yaml`。实测证明当用户未配置 `.env` 时，`loadChannelsConfig` 因找不到 `${DRAMATICER_BG_BASE_URL}` 环境变量导致**首次启动直接退出（Exit 1）**；而省略 `data/channels.yaml` 时 `server.ts:261` 会优雅进入设置向导。
   - **Windows 跨盘符 `pnpm deploy --legacy` 缺陷**：目标路径与仓库不在同一盘符（如 `E:` → `C:`）时 `pnpm v10` 拼错路径并报 `ENOENT`。P3 打包脚本应改用同盘暂存或扁平生产装配。
2. **`--port 0` 被参数校验拒绝（`packages/server/src/config.ts:131`）**：当前要求端口 `1..65535`，桌面壳（Tauri / Electron / 托盘启动器）无法让 `server` 自主绑定 OS 临时端口，只能由宿主先探测空闲端口再传入（或 P3 放开 `--port 0`）。
3. **扁平 `node_modules` 下 `lodash.min.js` 解析失败（`packages/st-compat/src/st-renderer/vendor.ts:21`）**：当 `@dramaticer/st-compat` 位于 `node_modules/@dramaticer/st-compat` 时，`resolve(root, "..", "..", "node_modules", "lodash")` 会拼出 `node_modules/node_modules/lodash` 导致启动报错，需在 `vendor.ts` 用 `createRequire(import.meta.url).resolve("lodash/lodash.min.js")` 替代硬编码相对路径。
4. **Electron 主进程 ESM 顶层 `await` 死锁与 PWA 缺失**：
   - 实测 Electron `45.6.1`（内置 Node `24.23.0`、`NAPI=10`）可直接加载 `better-sqlite3` `win32-x64.node` 无需 `@electron/rebuild`；但 ESM 主入口使用 top-level `await` 会导致 `app.whenReady()` 永久挂起，必须包裹进 `app.whenReady().then(...)`。
   - `packages/server/src/static-files.ts:26` 已支持 `.webmanifest`，但 `packages/web/index.html` 尚无 `<link rel="manifest">` 与 Service Worker，因此方案 A 目前是「默认浏览器体验」，尚非可安装 PWA。
5. **Tauri v2 Windows 编译与 Core CJS 捆绑细节**：
   - 本机默认 `PATH` 存在 MinGW `gcc`/`ld`，Tauri `cargo build --release` 必须先加载 VS 2022 `vcvars64.bat` 使用 MSVC `14.44.35207` 链接，且需要占位 `icons/icon.ico`。
   - `packages/core/src/index.ts:5` 桶导出了带 top-level `await` 的 `./cli/index.js`，会阻断 `esbuild --format=cjs` 单文件打包（供方案 D 使用）。

---

## 4. 各方案优缺点拆解与 P3 推荐结论

| 方案 | 核心优势 | 核心短板 | 适用定位 |
|---|---|---|---|
| **方案 C（Tauri v2 + Node Sidecar + Windows Job Object）** | **综合最优**：真原生独立桌面窗口（无需抢占浏览器标签页）、`.zip` 仅 `50.94 MiB`（比 Electron 小 70%）、Windows Job Object 内核级 0 孤儿防锁库、WebView2 原生通过同源/Cookie/CSP 沙箱、内置 `node.exe` 保留 OpenJS 签名 | 需要 Rust + VS Build Tools 构建链路；需通过 `WebviewUrl::External("http://127.0.0.1:<port>")` 保证 Origin 一致性；`8.65 MiB` 主壳 exe 在未购签名证书时仍需处理首次 SmartScreen 提示 | **P3 主推默认桌面包** |
| **方案 A（内置 `node.exe` + Win32 托盘/Job + 浏览器/PWA）** | 极简可控（`.zip` `48.3–49.2 MiB`）、C# 托盘仅 `~20 KB` 免 Rust/MSVC、天然适配手机/平板局域网浏览器；Job Object 同样 0 孤儿 | 依赖玩家默认浏览器与标签页，缺乏独立窗口与应用图标沉浸感；PWA 尚缺 `manifest.webmanifest` | **P3 轻量便携/无 WebView2 兜底包**（与方案 C 共用同一后端构建产物） |
| **方案 B（Electron `45.6.1`）** | 跨平台桌面行为最统一，免依赖系统 WebView2，`NAPI=10` 免重建可直载 `better-sqlite3` | 体积过大（未压缩 `412.14 MiB` / `.zip` `171.74 MiB`），Chromium 多进程内存占用高，且未签名 `electron.exe` 体积大、扫描慢 | 不推荐作为主力（仅作跨平台桌面兜底备选） |
| **方案 D（Node SEA）** | 体积最小（`96.73 MiB` / `.zip` `35.64 MiB`）、冷启最快（`317 ms`） | `postject` 直接**破坏** `node.exe` 原签名（产出 `95.26 MiB` 未签名 PE，SmartScreen 风险最高）；无法真正单文件（仍需外挂 `vec0.dll`/`web`/`vendor`/`ejs`）；无 GUI 壳且强依赖 CJS 改写 | **不推荐** |

### 最终推荐（待人类在 `docs/dev/HUMAN.md` `HUMAN-27` 拍板）

1. **主桌面发行形态**：采用 **方案 C（Tauri v2 + Node Sidecar + Windows Job Object）**，以 `WebviewUrl::External("http://127.0.0.1:<port>")` 加载本地服务（保留 `--host 0.0.0.0` + `DRAMATICER_SERVER_PASSWORD` 局域网扩展能力），并用 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 杜绝异常退出锁库。
2. **SQLite 引擎策略**：P3 初期在 Sidecar 中**优先使用单平台裁剪 `better-sqlite3`（仅 `+1.90 MiB`）**，待 Node `node:sqlite` 移除 `ExperimentalWarning` 并稳定后再切换；同时可复用同一运行时目录低成本附带 **方案 A（托盘 + 浏览器）** 作为绿色免 WebView2 备选。
3. **代码签名建议**：无论选择方案 C 还是方案 A，面向 Windows 普通用户公开发布时均建议为外层启动器 `.exe`（`8.65 MiB` Tauri 壳或 `~20 KB` 托盘启动器）配置代码签名证书，避免 SmartScreen 拦截首次双击体验。
