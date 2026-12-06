# p3-dist/03：方案 C 桌面应用壳（Tauri v2 + Node Sidecar + Windows Job Object）与统一发布流水线

- **Status:** done
- **Blocked by:** 01、02

## 目标
落地 `ADR-0172` 拍板的主桌面发行方案：**`apps/desktop/`（Tauri v2 + 内置 Node Sidecar + Windows Job Object + 系统托盘）**，并与方案 A 绿色便携版共享同一后端装配产线，在本机 Windows 真实编译出桌面安装包并跑通冷启、沙箱与强杀防孤儿冒烟验收。

## 实施范围
1. **桌面壳工程 `apps/desktop/`**（不加入 `pnpm-workspace.yaml`，零新增工作区 npm 依赖，严守 I3；`.gitignore` 忽略 `apps/desktop/target/`）：
   - `Cargo.toml`、`build.rs`、`tauri.conf.json`、`capabilities/default.json`、`icons/icon.ico` + PNG 图标（脚本程序化生成原创图标）；
   - `src/main.rs`：
     - 定位同级 `runtime/node.exe` 与 `runtime/packages/server/dist/cli.js`（开发态支持环境变量覆盖）；数据目录默认定位在可执行文件同级 `data/`（便携免污染注册表，支持 `DRAMATICER_DATA_DIR` 覆盖）；
     - Windows 下创建带 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 的 Job Object 并绑定 Node Sidecar，杜绝任何崩溃/任务管理器强杀遗留孤儿进程或锁坏 SQLite；
     - 以 `--host 127.0.0.1 --port 0` 启动 Sidecar，解析输出中的真实回环地址并轮询 `/api/health` 200 后，用 `WebviewUrl::External("http://127.0.0.1:<port>")` 打开主窗口；
     - 系统托盘图标与菜单：「显示主窗口」「在默认浏览器打开」「打开数据目录」「退出（先优雅停 Sidecar 再退进程）」，点击关闭窗口支持最小化或退出；启动异常时弹出清晰中文错误提示框。
2. **统一发布脚本**：
   - `scripts/package-desktop.mjs`（`package.json` 新增 `package:desktop` 与 `package:all`）：复用 `scripts/stage-runtime.mjs` 装配 `runtime/`、自动检测 VS 2022 `vcvars64.bat` 编译 `cargo build --release`、支持可选 `DRAMATICER_SIGN_CMD` 代码签名钩子、输出 `dist-release/dramaticer-desktop-v<ver>-win32-x64.zip` 与 `SHA256SUMS.txt`；
   - `scripts/smoke-package.mjs`：自动化冒烟验证工具（解压桌面/便携包到隔离目录、无 `.env` 实测冷启 `/api/health` 200、验证 `seed-v97` 与 `/sandbox-assets/`、`taskkill /F /PID` 无 `/T` 验证 0 孤儿 `node.exe` 与 0 SQLite 锁库）。

## 验收项
- [x] `apps/desktop/` 在本机通过 `pnpm run package:desktop` 成功编译并生成 `dist-release/dramaticer-desktop-v<ver>-win32-x64.zip`（体积约 50–60 MiB）。
- [x] 自动化冒烟测试 `scripts/smoke-package.mjs` 对方案 C 桌面包与方案 A 绿色便携包均实测通过（冷启 `/api/health` 200、0 孤儿进程、0 SQLite 锁库）。
- [x] `pnpm check` 与 `check-invariants.mjs` 全绿，零未登记 npm 依赖（I3）。

## Comments
- 完成：2026-12-06 落地 `apps/desktop/` Tauri v2 桌面壳（内置 Node Sidecar + Windows Job Object + 系统托盘 + 原创图标生成）与统一发布流水线 `package:desktop` / `package:all`；实测桌面版 `53.00 MiB`（`Dramaticer.exe` 6.41 MiB，3.55s 冷启）与便携版 `50.79 MiB`（4.79s 冷启）均通过双包真机冒烟测试（0 孤儿 `node.exe`、SQLite `quick_check: ok`、默认局域网关闭），全量 `invariants`/`typecheck`/`lint`/`vitest`（358 文件 / 2,928 单测）全绿。
