# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11：完成 W0-2 八项修复，分支 `feat/w0-2-bugfixes`。
- Android 远程模式改用独立随机回环端口的 `LanProxyServer`，固定已确认远端源，校验 Host，支持五种请求方法、Cookie、流式响应、Location 与 Set-Cookie 改写；切换模式时清理 WebView 存储并关闭代理。
- 桌面便携包写入根目录 `portable.flag`，与 `sidecar.rs` 的数据目录检测一致。
- 本地与 RFC1918 模型端点允许省略密钥，显式 `allowNoKey` 可允许其他无鉴权端点；公网缺失密钥仍返回 400。
- `PiLlmChannel` 新增 `idleTimeoutMs`，省略时继承 `timeoutMs`；深度写法中止时优先保存非空草稿。
- 后台调度按真实间隙执行 `gapPlanSeconds`，为延后任务建立定时器，服务启动扫描 pending 任务后恢复唤醒，关闭时清理定时器。
- 开场白使用当前默认人设名；默认人设迁移到 SQLite `app_kv`，旧 `.personas.json` 仅在首次读取时回填。

## 验证
- core/server 构建与 TypeScript 检查通过；9 个定向测试文件共 69 项通过。
- 修改的 TS 文件 Biome、打包脚本语法、Java 全部源码编译与真实 HTTP 代理集成检查通过。
- `run-check.mjs --strict-drift` 通过：732 个状态、388 个不同状态、零错误；`repro-findings.mjs --assert-all-fixed` 六项全部通过。
- `check-invariants.mjs` 仅报告既有 `direction` 目录体积基线差异：`opening-candidates.ts` 当前 182 行，基线 171 行；该目录没有本次修改。

## 下一步
- 合并 W0-2 后继续 W0-1 工程收口与 CSS 分层治理。
- Android 真机或模拟器上补充 WebView 页面、SSE 与模式切换冒烟；本次已完成 Java 编译和独立代理集成验证。

## 眼下要注意
- `LlmChannelConfig` 与 `PiLlmChannelOptions` 已提供 `idleTimeoutMs`；渠道 YAML 解析与 `createLlmChannel` 转发文件位于本次独占写域之外，尚未接入。
- 根目录未跟踪脚本会影响全仓 Biome；仓库代码继续使用定向文件检查。
