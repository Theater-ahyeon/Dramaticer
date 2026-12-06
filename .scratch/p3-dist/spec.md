# P3 跨端发行、局域网配对与开放生态文档规格（`p3-dist`）

> 依据：`docs/synthesis/02_architecture_v2_spec.md`（v4.0 §4 `P3`）、`docs/dev/reports/p2-packaging-spike.md`、`docs/dev/HUMAN.md`（`HUMAN-27` 已批准）、`docs/dev/DECISIONS.md`（`ADR-0172`）。

## 目标
把已经完整通过门禁与 E2E 的 Dramaticer v4.0 交付为「零命令行、双击 1 分钟开玩」的成品发行体系，同时交付安全可控的局域网手机访问、生产级 Docker 镜像，以及面向创作者与开发者的开放规范文档。

## 核心决策（ADR-0172 / HUMAN-27 已锁定）
1. **主桌面包（方案 C）**：`apps/desktop/` 基于 **Tauri v2 + 内置 Node Sidecar + Windows Job Object**（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），使用 `WebviewUrl::External("http://127.0.0.1:<port>")` 加载本地服务，确保 Origin/Cookie/Card-UI v2 三分组 CSP 100% 行为一致、强杀 0 孤儿进程 / 0 SQLite 锁库。
2. **绿色便携备选（方案 A）**：共用 `scripts/stage-runtime.mjs` 产出的同一生产运行时，附带内置 `node.exe` + ~20 KB Win32 托盘/Job 启动器 `Dramaticer.exe`（`csc.exe` 编译）+ 浏览器/PWA 体验。
3. **SQLite 引擎**：P3 初期保留单平台裁剪 `better-sqlite3`（零行为差异，`+1.90 MiB`）；不修改 `core/src/store/`。
4. **代码签名**：开源预览阶段暂不购置商业签名证书，构建脚本支持可选 `DRAMATICER_SIGN_CMD` 钩子，文档明示 Windows SmartScreen 首次提示说明。
5. **局域网安全访问**：默认严格仅监听 `127.0.0.1`（关闭局域网）；在设置页或 CLI 显式开启时，对局域网连接强制要求单次时效配对 Token（或 `DRAMATICER_SERVER_PASSWORD`）换取 `HttpOnly; SameSite=Strict` 会话 Cookie，支持限流、一键作废与立刻关闭局域网监听；`/sandbox-assets/<bootNonce>/` 保持免 Cookie 与严格 CSP 隔离。
6. **不变量红线**：严守 I1–I18 与 G1–G10（`G1=0`、`G2=0`、`G9=0`、`G10=0`、`0 >1000L`、零新增未登记 npm 依赖、零 `allow-same-origin`、绝不提交根 `*_AUDIT.md` 或 `dist-release/`）。

## 工单切分（5 张粗粒度垂直切片）
1. `01-packaging-runtime-portable`：修复 5 项打包阻塞项、落地共享运行时装配器与方案 A 绿色便携包（含实测强杀 0 孤儿验收）。
2. `02-lan-pairing-access`：默认关闭且带单次时效配对 Token 的局域网访问（协议 DTO、服务端动态监听与限流/作废、设置页控制台与 `Login` 配对、单测与 E2E）。
3. `03-desktop-tauri-release`：方案 C `apps/desktop/`（Tauri v2 + Sidecar + Job Object + 托盘）与 `package:desktop` / `package:all` 发布脚本及真机实测冒烟验收。
4. `04-docker-compose-deploy`：多阶段生产 `Dockerfile`、`.dockerignore`、`docker-compose.yml` 与验证测试。
5. `05-open-specs-docs-final-gates`：`.dramaticer.zip` 开放规范、Cordis v4.0 社区插件指南、`README.md` 零命令行上手手册与全仓 P3 最终验收。
