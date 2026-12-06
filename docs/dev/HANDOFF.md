# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-06（`p3-dist/01` 完成，按 `HUMAN-27` / `ADR-0172` 启动 P3 跨端发行）：
  - **修复打包前置阻塞**：`packages/server/src/config.ts` & `cli.ts` 支持 `--port 0`（动态空闲回环端口）与 `--env`（支持打包/Docker 密钥随 `data/.env` 持久化）；`packages/st-compat/src/st-renderer/vendor.ts` 修复扁平 `node_modules` 与 ESM 兜底解析 `lodash.min.js`；补齐 PWA `packages/web/public/{manifest.webmanifest,icon.svg}` 与 `<link rel="manifest">`（首屏 JS 仍为 `159.1 / 200 KB`、CSS `21.2 / 40 KB`）。
  - **共享离线运行时装配与方案 A 绿色便携包**：新建 `scripts/stage-runtime.mjs`（100% 离线 BFS 扁平 `node_modules`、零符号链接、收集全部 6 个运行时包 + `st-compat/vendor/` + `web/dist` + 单平台裁剪 `better-sqlite3` + 内置 `node.exe`、不预置 `data/channels.yaml`）；升级 `scripts/package-release.mjs` 与 `scripts/win32-tray-launcher.cs` 编译内置 Win32 托盘 + Windows Job Object 启动器 `Dramaticer.exe`；新建 `scripts/smoke-package.mjs`。
  - **真机实测与门禁全绿**：实跑生成 `dist-release/dramaticer-portable-v0.1.0-win32-x64.zip`（`50.78 MiB`），隔离解压无 `.env` 冷启 `/api/health` 200（`schemaVersion=97`），仅强杀主进程（无 `/T`）后 0 孤儿 `node.exe`、SQLite `quick_check: ok`；全量 `invariants` / `typecheck` / `lint`（1,337 文件）/ 单元测试（357 文件 / 2,926 单测）全部通过。

## 下一步
1. 执行 `p3-dist/02`：实现默认关闭且带单次时效 Token 配对的局域网访问（协议 DTO、服务端动态监听与限流/作废、设置页控制台与 `Login` 配对、安全单测与 E2E）。
2. 顺次推进 `p3-dist/03`（方案 C Tauri v2 桌面壳与统一发布流水线）、`p3-dist/04`（生产级 Docker/Compose）、`p3-dist/05`（开放规范与社区插件文档 + 全量终验）。

## 眼下要注意
- **严守不变量与门禁**：`G1=0`、`G2=0`、`G9=0`、`G10=0`、`0 >1000L`；零新增未登记 npm 依赖（I3）；严禁 `allow-same-origin`；不提交根目录未跟踪的 `*_AUDIT.md` 及 `dist-release/`。
