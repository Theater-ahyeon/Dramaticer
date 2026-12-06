# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-06（`p3-dist/02` 完成，默认关闭且带单次时效 Token 配对的局域网安全访问）：
  - **协议与服务端**：新增 `packages/protocol/src/lan.ts` 与 `too_many_requests` 错误码（严守 `G9 = 0`）；新增 `packages/server/src/lan-access.ts`（`LanAccessController`）并在 `server.ts`/`auth.ts` 接入：默认严格仅监听 `127.0.0.1`，回环本机可一键开/关独立 `0.0.0.0:<port>` 动态监听；局域网业务请求强制 Cookie 鉴权（`401`），管理接口严格仅限回环本机（局域网调用 `403`）；单次消费高熵 16 位配对码（默认 5 分钟过期、SHA-256 + `timingSafeEqual`、单 IP 5 次/5 分钟 `429` 限流），支持一键断开全部局域网会话；`/sandbox-assets/<bootNonce>/` 保持免 Cookie 与严格 CSP/CORS。
  - **前端设置页与配对登录**：新增 `packages/web/src/api/lan.ts`、`packages/web/src/v4/LanAccessSection.tsx`（接入 `GlobalSettings.tsx`）并升级 `Login.tsx` 支持密码 / 配对码双模登录与 `?pair=` 链接自动预填。
  - **验证全绿**：`lan-access.test.ts`（2/2）、`auth.test.ts`（5/5）、Playwright `e2e/v5-lan-pairing.spec.ts`（桌面+移动 2/2）、`budget.mjs`（JS `159.5/200 KB`、CSS `21.4/40 KB`）、`invariants`（`G1/G2/G9/G10 = 0`）、`typecheck`、`lint`（1,343 文件）与全量单测（358 文件 / 2,928 单测）全部通过。

## 下一步
1. 执行 `p3-dist/03`：构建方案 C 桌面应用壳 `apps/desktop/`（Tauri v2 + Node Sidecar + Windows Job Object + 系统托盘）与统一发布脚本 `package:desktop` / `package:all`，在本机 Windows 真机编译并冒烟验收。
2. 顺次完成 `p3-dist/04`（多阶段生产 `Dockerfile` + `docker-compose.yml`）与 `p3-dist/05`（开放规范/社区插件文档/`README.md` + 全量 P3 终验）。

## 眼下要注意
- **严守不变量与门禁**：`G1=0`、`G2=0`、`G9=0`、`G10=0`、`0 >1000L`；零新增未登记 npm 依赖（I3）；严禁 `allow-same-origin`；不提交根目录未跟踪的 `*_AUDIT.md` 及 `dist-release/`。
