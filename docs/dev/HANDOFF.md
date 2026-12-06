# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-06（**独立离线 Android APK 全闭环交付与 Android 15 模拟器实测通过，`ADR-0173`**）：
  - **SQLite 跨平台驱动与纯 JS 向量回退**：新增 `packages/core/src/store/sqlite-driver.ts`（桌面/服务端默认 `better-sqlite3 + sqlite-vec` 零变更；Android 或 `DRAMATICER_SQLITE_DRIVER=node` 自动切换至 Node 24 内置 `node:sqlite` 并在无 `vec0` 扩展时使用标准 `STRICT` `chunk_vectors` + `memory-vectors.ts` 纯 JS Float32 L2 精确检索）；同步更新 `story-store.ts`、`backup.ts`、`migration-snapshot.ts`、`chunk-index.ts`、`migrations.ts` 与 `migrations-v01-v20.ts`，并补齐 `node-sqlite-driver.test.ts` 与 `android-packaging.test.ts`。
  - **独立离线 Android 应用 `apps/android/`**（`minSdk=26`、`targetSdk=35`，零第三方 Gradle/Maven 依赖、零新增 npm 依赖 I3）：包含 `EngineManager.java`（防 Zip Slip 解压 `assets/runtime.zip`、托管 `libdramaticer_node.so` + 9 个隔离 `libd_*.so` + `cacert.pem`）、`EngineService.java`（`dataSync` 前台保活）、`DownloadHelper.java`（MediaStore 免存储权限保存至 `下载/Dramaticer/`）与 `MainActivity.java`（纸与墨主题、文件选择、Blob 捕获下载、返回键支持按需切换电脑局域网配对地址）。
  - **一键打包与 Android 15 实机冒烟**：新增 `scripts/package-android.mjs`（`pnpm run package:android`）与 `scripts/smoke-android.mjs`，产出 `dramaticer-android-v0.1.0-arm64-v8a.apk`（**50.21 MiB**，真机版）与 `dramaticer-android-v0.1.0-x86_64.apk`（**49.19 MiB**）；在 Android 15 模拟器实装启动 **4.57s**（含首次解压）通过 `/api/health` 200（`schemaVersion=97`）、建故事持久化与 WebView 渲染校验；更新 `README.md` 与 `DECISIONS.md`（`ADR-0173`）。

## 下一步
- Windows 桌面版、Windows 绿色便携版、Android 独立离线版 APK 与 Docker 部署已全部实测就绪；用户可在仓库根目录执行 `git push origin main` 推送全部提交。

## 眼下要注意
- `dist-release/` 下已就绪全部可直接分发的安装包与 `SHA256SUMS.txt`（已 gitignore）；根目录未跟踪 `*_AUDIT.md` 仍保持不入库。
