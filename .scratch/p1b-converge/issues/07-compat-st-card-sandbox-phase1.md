# 07：`compat.st-card-sandbox` 插件与 Card-UI v2 一期（高 ROI 安全兼容与混搭）

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §2.7 的 **Card-UI v2 一期高 ROI 必做规范**，将 `compat.st-card-sandbox` 实现为可与全套原生插件自由混搭的 `additive` 故事级插件，全面消除旧 5 能力沙箱与截断/SSRF/Cookie/重挂缺口（**严守全仓零 `allow-same-origin`、高权限默认关闭 I18、头楼 CAS 不改删原文 I4**）：
1. **双层沙箱宿主、零重挂 Portal 与故事级事件总线（`web/src/sandbox/`、`FloorFrame.tsx`）**：
   - 顶层稳定 React Portal 挂载 **`StorySandboxHost`**（每故事唯一常驻实例：通过 CSS `0×0` 隐藏 ↔ 固定抽屉/模态框切换，**绝不跨父节点重挂卸载重跑**；永久保留顶部原生关闭条与一键停用逃生舱；卡片经 `overlay` 提交声明式 `{ id, label, icon, badge }` 由宿主原生渲染启动按钮）；
   - 保留轻量 **`FloorSandbox`**（只跑本楼显示正则与内联片段，支持离屏挂载卸载）；
   - 落地父页面代理的**故事级事件总线**（`floor:added`、`floor:updated`、`branch:switched`、`state:changed`，带环路深度上限与速率限制），连接 `StorySandboxHost` 与 `FloorSandbox`。
2. **外置内容寻址资产端点 `/sandbox-assets/` 与确定性加载序（`server/`、`story-media`、`web`）**：
   - 在 `data/media/` 外置大体积卡片脚本/样式与本地 `vendor/` 库（单文件 `<= 16 MB`，彻底解耦原 `200 KB` 内联硬顶），新增只读不可变静态端点 **`GET /sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)`**：
     - 响应头含 `Cache-Control: public, max-age=31536000, immutable` 与 `X-Content-Type-Options: nosniff`；
     - **旁路 Cookie 会话认证**（兼容 `P3` 局域网密码模式并**严禁 `30x` 重定向**）、进程启动随机 **`bootNonce`** 防路径指纹探测、`Access-Control-Allow-Origin: *` **仅限 `/sandbox-assets/*`**（绝不施加于 `/api/*`）；
   - 沙箱加载器为外置 `<script>` / ES module 设置 **`async = false`** 与 **`crossorigin = "anonymous"`**，待全部预置库与外置脚本加载就绪后再派发**延迟 `DOMContentLoaded`**。
3. **防 SSRF 域名全量扫描与分层桥限额（`core/src/sandbox/domains.ts`、`web/src/sandbox/floor-sandbox.ts`）**：
   - 修复 `scanSandboxDomains`：按 SHA-256 **分块全量扫描**（彻底消除 `2 MB` 截断盲区）并覆盖协议相对路径 `//host/...`；
   - 强化 `assertSandboxDomain`：**硬拒回环、通配与内网 SSRF 地址**（`localhost`、`*.localhost`、`127.*`、`0.0.0.0`、`::1`、RFC1918 `10.*` / `172.16-31.*` / `192.168.*`、链路本地 `169.254.*`），支持自定义 API `:port`；
   - 修复拦截器对 `about:srcdoc` 相对路径的误报，且仅核对自定义 API 放行组；
   - 解耦 `MAX_FLOOR_BRIDGE_TEXT`（放宽至 `16 KB`）与结构化 JSON 桥载荷（`512 KB` 上限 + 令牌桶限流）。
4. **独立 `sandbox_storage`（M5）、零 `allow-same-origin` `Proxy localStorage` 与本地垫片（`core/store/`、`st-compat/src/st-renderer/`、`web/src/sandbox/`）**：
   - `migrations-v2.ts` 新增增量迁移创建 **`sandbox_storage`** 表（显式 M5 契约：`story-level` 锚定、纳入轻/全量备份恢复、停用 `retain` / 重置 `purge`）；
   - **全仓严禁 `allow-same-origin`**：`StorySandboxHost` 引导阶段内存预水合完整快照（单故事配额 `2 MB`，`FloorSandbox` 不内联 `2 MB`），以完整 **`Proxy` 覆写 `window.localStorage` / `sessionStorage`**（读 100% 同步，写按键级增量异步落库并在 `pagehide` / 切故事时刷盘广播）；
   - 按需注入本地 `vendor/` **`$`（jQuery）**、**`_`（lodash）**、**`toastr`**、**`window.Mvu`**（锁死 `mvu.*` 经受守网关）与只读 **`SillyTavern.getContext()`**（**「原生引擎 + 原卡前端」混搭模式下同步暴露原生 `world-codex` / 台账的只读状态投影**）；物理阻断 `parent.document` / `top.document` 访问并按脚本捕获 `SecurityError`。
5. **迁移至 L0 13 能力模型（高权限默认关）、头楼 CAS 写入与三分组分指令 CSP（`domain/extensions.ts`、`routes-sandbox.ts`、`st-renderer/config.ts`、`web`）**：
   - 将 `FloorFrame.tsx`、`floor-sandbox.ts`、`routes-sandbox.ts` 与 `st-renderer/config.ts` 从旧 5 能力 `domain/sandbox.ts`（其默认开启 `sendMessage`/`writeState`）全量迁移至 L0 13 能力 `domain/extensions.ts` + `readStorySandboxGrantedCapabilities()`，**全部 5 项高权限能力（`sendMessage`/`writeState`/`mutateFloors`/`writeLore`/`backgroundGenerate`）默认关闭**（I18）；
   - `getChatMessages` / `getLastMessageId` / `getCurrentMessageId` 返回活动分支分页窗口；**头楼（head）`setChatMessages` / `createChatMessages`** 经 `NodesPort` CAS 创建同楼兄弟节点并切头（非头历史楼层只读保护——纯显示/隐藏 `is_hidden` 写入派生 `PluginDisplayState` 不动时空树，非头正文修改默认拒绝）；`getLorebookEntries` / `setLorebookEntries` 仅操作当前故事设定副本并递增 `lore_revision`；
   - 落地**三分组分指令收紧 CSP**（`buildSandboxContentSecurityPolicy` + 前端审批清单）：① 图床与静态媒体（仅 `img-src`/`media-src`/`font-src`，**不进 `script-src`/`connect-src`**）；② 公开前端 CDN（仅 `https://` 的 `script-src`/`style-src`/`font-src`，**不进 `connect-src`**）；③ 自定义 API（显式警示后进 `connect-src`，支持 `:port`）；**`/sandbox-assets/` 严禁进入 `connect-src`**。

**Blocked by:** 01, 05, 06

**Status:** done

- [x] `StorySandboxHost`（顶层稳定 Portal、CSS 隐藏/显示零重挂、永久关闭逃生舱、原生 `overlay` 启动钮）与轻量 `FloorSandbox` 及故事级事件总线（环路深度/限流）上线
- [x] `/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)` 端点上线（Cookie 旁路、无重定向、窄 CORS、`async=false`、`crossorigin="anonymous"`、延迟 `DOMContentLoaded`）
- [x] `domains.ts` 分块全量扫描 + `//host` + `assertSandboxDomain` 拒回环/内网 SSRF；`about:srcdoc` 相对路径无误报；桥上限拆分为 16 KB 文本 / 512 KB JSON + 令牌桶
- [x] `sandbox_storage`（M5）表与零 `allow-same-origin` 同步预水合 `Proxy localStorage/sessionStorage` 上线；本地 `$`/`_`/`toastr`/`window.Mvu`/只读 `SillyTavern.getContext()`（含原生只读投影）就绪；阻断 `parent.document`/`top.document`
- [x] 彻底废除旧 5 能力 `domain/sandbox.ts` 运行时接线，全量切至 L0 13 能力 + `readStorySandboxGrantedCapabilities()`（5 项高权限默认关闭 I18）；头楼 `setChatMessages` 走 CAS 兄弟节点、非头 `is_hidden` 走 `PluginDisplayState`、三分组 CSP 严格生效
- [x] `pnpm check`、沙箱安全/SSRF/CSP/Proxy 存储/头楼 CAS 单测及 `budget.mjs` 全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/security-tiers-i18.test.ts packages/core/test/sandbox-domains.test.ts packages/server/test/sandbox-assets.test.ts packages/st-compat/test/st-renderer-v2.test.ts`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`

规格：`.scratch/p1b-converge/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.3、§2.7（Card-UI v2 一期）、§3(G6/G10)、§4(`P1-b` `07`)

## Comments
完成：2026-12-05 落地 Card-UI v2 一期与 `compat.st-card-sandbox`（Portal `StorySandboxHost`、轻量 `FloorSandbox` 与故事级事件总线，`/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)` 外置端点与延迟 `DOMContentLoaded`，`v95` `sandbox_storage` + 零 `allow-same-origin` 预水合 `Proxy localStorage/sessionStorage`，本地 `$`/`_`/`toastr`/`window.Mvu`/只读 `SillyTavern.getContext()` 含原生只读投影，L0 13 能力 `I18` 默认关高权限，头楼 `setChatMessages` CAS 兄弟节点与非头 `is_hidden` 派生 `PluginDisplayState`，防 SSRF 全量分块扫描与三分组 CSP）；Wave 2 复核通过，`pnpm check`（346/346、2862 passed | 7 skipped）、`budget.mjs`（152.5/200 KB JS，18.4/40 KB CSS）及 8 项 E2E（36/36）全绿。
