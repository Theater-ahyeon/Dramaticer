# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-06（`p3-dist/03` 完成，方案 C Tauri v2 桌面壳与统一发布流水线）：
  - **桌面应用壳 `apps/desktop/`**：不加入 `pnpm-workspace.yaml`（零新增工作区 npm 依赖，严守 I3）；新增 `Cargo.toml` / `build.rs` / `tauri.conf.json` / `capabilities/default.json` / `src/main.rs` 与程序化图标脚本 `scripts/generate-desktop-icons.mjs`（生成 `icons/*`）；通过 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `CREATE_NO_WINDOW`）托管同级 `runtime/node.exe` Sidecar，以 `--host 127.0.0.1 --port 0` 启动并探活 `/api/health` 后用 `WebviewUrl::External` 打开桌面窗口，配套系统托盘菜单（显示主窗口 / 浏览器打开 / 打开数据目录 / 退出）与 `DRAMATICER_HEADLESS_SMOKE=1` 自动冒烟支持。
  - **统一发布脚本**：新增 `scripts/package-desktop.mjs`（自动定位 VS 2022 `vcvars64.bat` 与临时目录 `CARGO_TARGET_DIR`、支持 `DRAMATICER_SIGN_CMD` 钩子）与 `scripts/package-all.mjs`（单次 `pnpm build` 连续产出桌面版 + 便携版并汇总 `dist-release/SHA256SUMS.txt`），接入 `package.json` 的 `package:desktop` 与 `package:all`。
  - **实测验收全绿**：桌面版 `dramaticer-desktop-v0.1.0-win32-x64.zip`（**53.00 MiB**，`Dramaticer.exe` 6.41 MiB，3.55s 冷启）与便携版 `dramaticer-portable-v0.1.0-win32-x64.zip`（**50.79 MiB**，4.79s 冷启）均通过 `scripts/smoke-package.mjs`（`/api/health` 200 `schemaVersion=97`、`/api/lan/status` 默认关闭、`taskkill /F /PID` 无 `/T` 后 0 孤儿 `node.exe`、SQLite `quick_check: ok`）；`invariants`（`G1/G2/G9/G10=0`）、`typecheck`、`lint`（1,345 文件）与全量单元测试（358 文件 / 2,928 单测）全绿。

## 下一步
1. 执行 `p3-dist/04`：编写 `.dockerignore`、多阶段非 root 生产级 `Dockerfile`、`docker-compose.yml` 与结构/契约测试（本机 Docker daemon 在线时补做真机 `docker build` + 容器冒烟）。
2. 执行 `p3-dist/05`：编写 `.dramaticer.zip` 开放格式规范、`docs/plugins/community-plugin-guide.md` 社区插件指南、更新 `README.md`，并执行 `package:all` + 双包冒烟 + `pnpm check` + 全量 `pnpm e2e` 终验。

## 眼下要注意
- **严守不变量与门禁**：`G1=0`、`G2=0`、`G9=0`、`G10=0`、`0 >1000L`；零新增未登记 npm 依赖（I3）；严禁 `allow-same-origin`；不提交根目录未跟踪的 `*_AUDIT.md` 及 `dist-release/`。
