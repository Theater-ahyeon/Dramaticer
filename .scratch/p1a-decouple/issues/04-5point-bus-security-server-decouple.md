# 04：5 点核心扩展总线（`G10 = 0`）、三档安全模型（I18）与 `server` 解耦 `@dramaticer/st-compat`

**What to build:** 收口 5 点核心扩展总线与三档安全门控，消除总线上任意字符串逃逸（`G10` `bus = 0`），并通过 `content.codec` 与 `view.stageAndBlock` 注册表彻底解除 `packages/server/src/` 全部 **7 个文件**对 `@dramaticer/st-compat` 的直接依赖：
1. **5 点核心扩展总线强类型收口与 `G10 = 0`**：
   - 在 `packages/core/src/plugins/kernel-surface.ts`（5 处 `emit/parallel/serial/bail/waterfall`）、`packages/core/src/plugins/lite-kernel.ts`（`service<T>`）、`EventBus` 与 `PluginContext` 上废除任意 `string` 参数签名，统一强类型绑定 L0 `domain/extensions.ts` 的 `CoreBusEventName`（`CORE_BUS_EVENTS`）与 `CoreBusServiceName`（`CORE_BUS_SERVICES`），并辅以 `isRegisteredBusEvent`/`isRegisteredBusService` 运行时拒绝未注册名；
   - 更新 `packages/core/test/plugin-kernel-suite.ts` 与 `plugin-runtime.test.ts` 使用注册常量；
   - 校准 `scripts/check-invariants.mjs` G10 AST 检查规则：允许调用方使用 `CORE_BUS_EVENTS.*` / `CORE_BUS_SERVICES.*`（或已静态声明注册的常量），继续硬拒任意字符串字面量与未收口 `string` 转发签名，并更新 `scripts/gate-baseline.json` 使 **`bus` 由 `6` 降至 `0`（`G10 = 0`）**。
2. **三档安全模型与 I18 权限门控加固**：
   - 核验并补齐契约测试覆盖全部三档安全等级（I18）：
     - Tier 1 声明式包（`plugins/declarative.ts`）：纯数据 Schema 校验，零可执行代码路径；
     - Tier 2 沙箱前端代码（`sandbox/domains.ts` + `HIGH_PRIVILEGE_SANDBOX_CAPABILITIES`）：所有 iframe 严格 `sandbox="allow-scripts"`（无 `allow-same-origin`），高权限能力默认关闭；
     - Tier 3 Worker 隔离代码（`CodePluginRuntime`）：安装时完整声明权限，Worker 消息边界按 `grantedPermissions` 校验并拒绝未声明的 `network`/`files`/`model`/`ledger-write` 调用且写入审计记录（不做静默放行）。
3. **`server` 全部 7 个文件全面解耦 `@dramaticer/st-compat`**：
   - 在 `packages/core/src/domain/extensions.ts` 定义领域中性的宿主扩展接口（经 `CORE_BUS_SERVICES.CONTENT_CODEC_REGISTRY` 与 `CORE_BUS_SERVICES.STAGE_BLOCK_REGISTRY` 注册并可由 `StartServerOptions.extensions` 注入）：
     1. **`ContentCodecRegistry`（`content.codec`）**：覆盖 `card`（解析 JSON/PNG、导入卡与世界书、导入差异、导入后钩子含开场白与默认呈现配置）、`preset`（导入写作拨盘与写作条目报告）、`chat`（解析/导入/导出聊天文档）、`imageImport`（角色画面库与提示词预设导入）；
     2. **`FloorRendererProviderRegistry`（`view.stageAndBlock`）**：覆盖扩展提供的楼层渲染器摘要列表、启用开关、ID 归属判断、渲染器实例化与写域前缀约束策略（`permissions`、`allowedStatePrefixes`）；
   - 在 `packages/st-compat` 导出 `createStCompatHostExtensions()`（集中实现上述编解码与楼层渲染器适配，对外不泄露 ST 概念进 `core`/`server` 路由）；
   - 重构以下 **全部 7 个 `packages/server/src/` 文件**移除 `@dramaticer/st-compat` 导入，改为消费注入的 `HostExtensions`（`ContentCodecRegistry` / `FloorRendererProviderRegistry`），并在缺少对应编解码器/扩展时返回明确领域错误（如 `501` / `400`）：
     1. `packages/server/src/renderers.ts`
     2. `packages/server/src/routes-sandbox.ts`
     3. `packages/server/src/routes-card.ts`
     4. `packages/server/src/routes-stories.ts`
     5. `packages/server/src/routes-canon.ts`
     6. `packages/server/src/routes-chat-transfer.ts`
     7. `packages/server/src/routes-media.ts`
   - 仅保留唯一启动组合根（`packages/server/src/server.ts` / `cli.ts`）默认挂载 `createStCompatHostExtensions()`，允许测试注入空扩展 `emptyHostExtensions()` 验证 `server` 无 `st-compat` 仍可独立启动和运行核心路由。
4. **门禁规则加固**：
   - 在 `scripts/check-invariants.mjs` 新增不变式检查：除唯一组合根入口外，`packages/server/src/` 严禁出现对 `@dramaticer/st-compat` 的 `import` / `export ... from`。

**Blocked by:** 02

**Status:** done

- [x] `KernelSurface`、`LiteKernel`、`EventBus`、`PluginContext` 全面强类型绑定 `CORE_BUS_EVENTS` / `CORE_BUS_SERVICES`，`scripts/gate-baseline.json` `bus = 0`（`G10 = 0`）
- [x] 三档安全模型（声明式零执行、沙箱禁 `allow-same-origin` + 高权限默认关、Worker I18 未授权拒绝与审计）具备完整契约测试
- [x] `domain/extensions.ts` 落地 `ContentCodecRegistry` 与 `FloorRendererProviderRegistry`；`st-compat` 导出 `createStCompatHostExtensions()`
- [x] `packages/server/src/` 上述全部 7 个文件零 `@dramaticer/st-compat` 导入，仅 `server.ts`/`cli.ts` 组合根注入；`check-invariants.mjs` 锁死该边界
- [x] 注入空扩展启动 `server` 时核心叙事接口正常运转，注入 ST 兼容扩展时既有导入/导出/渲染器/沙箱接口全兼容无退化
- [x] `pnpm check` 全绿通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `node scripts/check-invariants.mjs`
- `rg -n "@dramaticer/st-compat" packages/server/src/`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/plugin-runtime.test.ts packages/server/test/stories.test.ts packages/server/test/sandbox.test.ts`

规格：`.scratch/p1a-decouple/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.3、§3(G10)、§4(`P1-a` ③)

## Comments
- 完成：2026-12-04 并行验证波一致通过（reviewer APPROVE / challenger CONFIRM / auditor CLEAN），已实现 5 点核心扩展总线强类型收口（G10 bus=0）、三档安全模型与 I18 契约门控及 server 全部 7 个文件解耦 @dramaticer/st-compat（仅 server.ts 组合根注入并锁死不变式）。
