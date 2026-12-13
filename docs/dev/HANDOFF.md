# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13（**终态直接构建 `WS-0` + Stage 1 四路并行引擎合龙并推送**）：
  - **`WS-0`（`4f956da1`）**：全仓锁定 23 项 Stage-0 实证依赖（唯一 `zod@^4.6.7`，剔除 `drizzle-orm`）；切断 `web → core` 运行时值越界并补 `AGY` 门禁；修复 `encrypted-sync.ts` 同槽 max-HLC LWW、`pi-channel.ts` `onPayload`/Anthropic `stream()` 结构化输出、`turn-mode-compare.ts:373` `plan` 档静默退化；启用 `tsconfig.test.json` Phase A 接入 `typecheck` 并清理 10 处 `new URL`。
  - **Stage 1 · Stream A（`031f83d8`，净删 6,456 行）**：落地 QuickJS-WASM Sync 沙箱（V8 32 MiB 页锁 + OOM 重建 + 256 KiB 栈锁 + 预加载 `ejs`/`lodash`）、`re2js` 无 ReDoS 正则引擎（禁 `LOOKBEHINDS` + CRLF/`m`/`y`/`v` 45ms 回退）、`st-ejs` 写盘修复与 `0.0.0.0` 局域网支持，物理删除 4,118 行 `st-helper-host` 死轨。
  - **Stage 1 · Stream B（`624149b1`）**：落地 `marked` + `dompurify` + 按需 `highlight.js` + 增量流式排版、`@tanstack/react-virtual` + `vendor-prose`（`includeDependenciesRecursively: false`）、第 0 楼备用开场白 `‹1/N›`、末楼真原因重写、`Impersonate`、单故事顶栏隔离、剧场头像真名，及 `appearance.ts` 迁后端媒体库（零空 catch）。
  - **Stage 1 · Stream C（`2ba9bbe1`）**：以官方 `@modelcontextprotocol/sdk` 交付 Tools/Resources/Prompts/Sampling 四原语 MCP 平台并接入回合循环（`core` 零 MCP SDK 依赖）；彻底接通 `text_transforms`、`lore_libraries` 与 `compute-profile` 三条安慰剂断头线。
  - **Stage 1 · Stream D（`215bd191`）**：交付零手动加密自动 `SyncEngine`（WebDAV / `aws4fetch` S3 / LAN Peer + 409 退避 + 媒体懒同步）升级 `NextSyncPanel`；启用 Vitest `unit-web`（`happy-dom` + RTL）迁移 3 个最重前端测试，并接入默认 `pnpm run test`。

## 下一步
- 启动 **Stage 2 并行施工**：五大降维王牌界面（实时 KV-Cache 省钱徽章 / 二维台账矩阵 / 一键记忆手术刀 / 秘密认知矩阵 / `@xyflow/react` 时空树 DAG）+ Thin Surface Host 3-iframe 窗口化 + 完整 CharX v3/MVU v3 + 静态活线反安慰剂门禁 + 余量 MiniDOM 清零。

## 眼下要注意
- `pnpm run test` 现同时覆盖 `--project unit --project unit-web`；本地 Biome 校验继续使用 `pnpm exec biome check packages/ .agents/ apps/ vitest.config.ts`。
