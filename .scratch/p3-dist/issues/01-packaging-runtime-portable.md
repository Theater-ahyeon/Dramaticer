# p3-dist/01：修复打包阻塞项、统一运行时装配与方案 A 绿色便携包

- **Status:** done
- **Blocked by:** 无

## 目标
修完 `docs/dev/reports/p2-packaging-spike.md` §3 实测暴露的仓库打包阻塞项，抽出统一的共享后端运行时装配脚本 `scripts/stage-runtime.mjs`，并升级 `scripts/package-release.mjs` 产出方案 A 零命令行绿色便携包（内置 `node.exe` + 裁剪 `better-sqlite3` + Win32 托盘/Job Object 启动器 + PWA 清单）。

## 实施范围
1. **放开 `--port 0`**：`packages/server/src/config.ts` 允许 `--port 0`（0..65535）以支持操作系统动态分配空闲回环端口；补齐单测。
2. **修复扁平 `node_modules` 下 `lodash.min.js` 解析**：`packages/st-compat/src/st-renderer/vendor.ts` 改用原生 ESM `fileURLToPath(import.meta.resolve("lodash/lodash.min.js"))` 兜底（严守 G10 不增加 `createRequire`），确保在 pnpm monorepo 与扁平打包目录均 100% 可解析；补齐单测。
3. **PWA 清单**：新增 `packages/web/public/manifest.webmanifest` 并在 `packages/web/index.html` 引入 `<link rel="manifest">`，保证首屏 JS/CSS 体积零增长。
4. **共享运行时装配 `scripts/stage-runtime.mjs`**：
   - 收集全部 6 个运行时工作区包（`core`、`protocol`、`canon`、`visual-stage`、`st-compat`、`server`）的 `dist/` + 精简 `package.json` + `packages/st-compat/vendor/` + `packages/web/dist/` + `docs/`（`DESIGN.md`、`plugins/`、`specs/`）+ 根配置模板；
   - **绝不预复制 `channels.example.yaml` 到 `data/channels.yaml`**（确保首次无 `.env` 启动优雅进入向导）；
   - 同盘暂存、单平台裁剪 `better-sqlite3`（仅留当前平台 `.node`）、复制当前 `process.execPath`（`node.exe`）实现零前置安装 Node.js；
   - 严禁把 `.env`、`data/`、`eval-private/` 或根 `*_AUDIT.md` 纳入包体。
5. **升级方案 A 绿色便携包 `scripts/package-release.mjs`**：
   - 调用 `stage-runtime.mjs`，在 Windows 上用 `.NET Framework csc.exe` 编译内置 Win32 托盘 + Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）轻量启动器 `Dramaticer.exe`（自动绑定 `--port 0` 并拉起浏览器，强杀主进程 0 孤儿/0 锁库），同时保留免系统 Node 的 `start.bat`/`start.ps1` 与 `dramaticer.bat`；
   - 输出 `dist-release/dramaticer-portable-v<ver>-<platform>-<arch>.zip` 与 SHA-256。

## 验收项
- [x] `packages/server` 支持 `--port 0` 且有单元测试覆盖。
- [x] `packages/st-compat/src/st-renderer/vendor.ts` 在扁平 `node_modules` 与工作区下均可稳定定位 `lodash.min.js` 且有单元测试。
- [x] `packages/web/dist/manifest.webmanifest` 生成且 `budget.mjs` 通过。
- [x] 实跑 `pnpm run package:release` 生成便携 `.zip`，解压到隔离目录启动 `Dramaticer.exe`（无 `.env` 无 `channels.yaml`）验证 `/api/health` 200 且 `taskkill /F /PID`（无 `/T`）后 0 孤儿 `node.exe`、0 SQLite 锁库。
- [x] `pnpm check` 全绿，零新增未登记依赖（I3）。

## Comments
完成：2026-12-06 落地 --port 0/--env、vendor.ts 扁平解析、PWA 清单、零符号链接离线运行时装配器 scripts/stage-runtime.mjs、方案 A 绿色便携包（50.78 MiB .zip）及真机 Job Object 防孤儿冒烟验证（357 文件/2926 单测全绿）。
