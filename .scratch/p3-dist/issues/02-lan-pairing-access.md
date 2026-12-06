# p3-dist/02：默认关闭且带 Token 配对的局域网访问

- **Status:** done
- **Blocked by:** 01

## 目标
在保持默认严格回环监听（`127.0.0.1`）与现有 `--host 0.0.0.0` + `DRAMATICER_SERVER_PASSWORD` 兼容的前提下，提供面向手机/平板同局域网访问的「默认关闭 + 一键开启 + 单次时效配对 Token + 暴力限流 + 一键断开撤销」完整闭环。

## 实施范围
1. **协议契约（`@dramaticer/protocol`，严守 G9）**：新增 `packages/protocol/src/lan.ts` 并从 `index.ts` 导出：`LanAccessStatus`、`LanPairingTokenView`、`EnableLanAccessRequest`、`LanPairRequest` 等。
2. **配对与局域网监听管理（`packages/server/src/lan-access.ts` + `auth.ts` + `server.ts`）**：
   - 仅允许**回环本机请求**调用局域网管理接口（`GET /api/lan/status`、`POST /api/lan/enable`、`POST /api/lan/disable`、`POST /api/lan/pairing-token`、`DELETE /api/lan/pairing-token`、`POST /api/lan/revoke-sessions`），局域网客户端调用一律返回 `403`；
   - 默认局域网监听关闭；开启时在独立 HTTP 监听器绑定 `0.0.0.0:<lanPort>`（自动选定或指定端口），展示本机实际私网 IPv4 访问地址列表；关闭时立即 `closeAllConnections()` 并清空全部局域网会话；
   - 局域网请求（非回环监听器进入）**必须**持有有效局域网会话 Cookie（`/api/health`、`/api/lan/pair`、静态资源与 `/sandbox-assets/<bootNonce>/` 例外；其中 `/sandbox-assets/` 继续保持免 Cookie、窄 CORS 与 `origin="null"` CSP）；
   - 配对 Token 采用高熵随机串（带易读分组格式），默认 5 分钟过期、单次消费即作废、时间恒定比对、按客户端 IP 实行滑动窗口暴力尝试限流（超限返回 `429`）；`POST /api/lan/pair` 验证通过后签发 `HttpOnly; SameSite=Strict` 会话 Cookie；
   - 本机回环访问保持免登录顺滑体验，桌面壳与现有测试 100% 零破坏；`--host 0.0.0.0` + `DRAMATICER_SERVER_PASSWORD` 传统模式同样支持配对接口与密码登录。
3. **前端设置页与配对登录（`packages/web`）**：
   - `GlobalSettings.tsx` 新增「局域网访问」卡片（`LanAccessSection.tsx`）：清晰提示「默认关闭、仅限可信局域网」、一键开启/关闭、展示局域网地址列表、一键生成/刷新/复制时效配对码与直连配对链接（`http://<ip>:<port>/login?pair=<code>`）、显示已配对设备数与「一键断开全部局域网设备」；
   - `Login.tsx` 同时支持密码登录与局域网配对码登录（打开带 `?pair=` 链接时自动预填并一键配对）。
4. **测试与 E2E**：
   - 服务端安全单测（默认关闭、非回环管理接口 403、未认证局域网 API 401、单次配对成功签发 Cookie、重放被拒、过期被拒、暴力尝试 429、一键撤销会话失效、关闭后连接断开、`/sandbox-assets/` 局域网 CORS/CSP 保持完好）；
   - Playwright E2E（`packages/web/e2e/v5-lan-pairing.spec.ts`）。

## 验收项
- [x] 默认启动仅监听 `127.0.0.1`，不暴露任何局域网端口。
- [x] 局域网 Token 配对安全单测全部通过（401/403/429/单次消费/过期/撤销/沙箱资产隔离）。
- [x] 设置页可一键开关局域网、生成配对码并完成登录配对（Playwright E2E 通过）。
- [x] `pnpm check` 与 `budget.mjs` 全绿，G9 = 0。

## Comments
完成：2026-12-06 落地 @dramaticer/protocol 局域网契约、LanAccessController 动态监听/单次时效高熵配对码/IP 滑动窗口 429 限流/回环独占管理 403、设置页 LanAccessSection 与 Login ?pair= 自动配对；lan-access.test.ts、v5-lan-pairing.spec.ts（2/2）与全量门禁（358 文件/2928 单测、G9=0、JS 159.5/200 KB）全绿。
