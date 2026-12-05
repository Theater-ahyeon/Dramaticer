# 06：`packages/st-compat` 正交可开关子插件解耦（导入器 / 世界书 / 预设 / MVU）

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §2.7 的 ST 生态正交可混搭插件拆分，将当前整包捆绑的 `packages/st-compat/src/host-extensions.ts`（`createStCompatHostExtensions`）与 `st-bench/` 适配器解耦为独立注册于 Cordis 运行时的 **4 个正交子插件**（`compat.st-card-sandbox` 在 `07` 落地，五者互不捆绑、可与原生任意混搭；`core` 仍保持零 ST 概念 I1/I15，`server` 除组合根外仍零导入 `st-compat`）：
1. **`compat.st-importer`（全局作用域 / 默认开 / `additive`）**：
   - 通过 `content.codec` 承载 ST V2/V3 角色卡、世界书、预设与 `.jsonl` 聊天导入；
   - **默认走「原生拆包升级」**：将世界书智能拆入 `world_axioms` + `entity_profiles` + `secrets_json` + `entity_relations`（已拆包源条目在兼容表留痕或标 `migrated` 防双注入）；将预设映射为采样参数、文风示范与原生写作拨盘，并自动由原生接管冲突 CoT/记账/正则；
   - **同时无损保留原卡的前端脚本与显示正则资产**（不丢弃脚本/正则元数据），使玩家随时可在故事功能控制台单独开启 `compat.st-card-sandbox` 游玩「原生大脑 + 原卡前端」；
   - **新增 `xiaobaix-tasks` 识别与显式提示**：导入与导入检查报告（`import-audit`）显式检测并展示卡内 `xiaobaix-tasks` 资产提示。
2. **`compat.st-worldbook`（故事作用域 / 默认关 / `exclusive` 仅与 `native.world-codex` 互斥）**：
   - 将既有的 `st-content/world-info-activation.ts`（1,269 行）原样世界书激活（次关键词、概率、`sticky` / `cooldown` / `delay` 祖先路径时钟、EJS 求值、深度中插）封装为独立故事作用域插件；
   - 通过故事作用域 **`CORE_BUS_SERVICES.TRANSPORT_REWRITER`（`TransportRewriter`：`CompiledTurnIR → PromptMessage[]`）**执行原样中插与重写，强制将 Trace 标记为 **`cache-degraded`** 并精确报告击穿缓存的楼层/原因；
   - 接入 EJS 与宏递归双限燃料（fuel）保护及 **I17 热路径超时熔断**，超时跳过时写入 Trace 并在阅读页展示非阻塞回落横幅（`dramaticer explain` 可查）。
3. **`compat.st-preset`（故事作用域 / 默认关 / `additive`）**：
   - 将既有 `st-content/preset-mapping.ts`、`macros.ts` 与 `SPreset`（`ChatSquash` / `MacroNest` / `RegexBinding` / `OutputPreprocessing` / 宏求值）封装为独立故事作用域插件，经故事级 `TransportRewriter` 生效并产出结构化**兼容降级报告**（记录被合并/忽略/受限的指令与宏）；
   - 可独立于 `compat.st-worldbook` 与 `compat.st-card-sandbox` 单独开关（关闭即切回原生文风示范与写作拨盘，零污染其他故事）。
4. **`compat.st-mvu`（故事作用域 / 默认关 / `additive` 可与原生记忆/世界共存）**：
   - 将既有 `packages/st-compat/src/st-mvu/`（`initvar.ts`、`ledger.ts`、`schema.ts`、`update.ts`）封装为独立故事作用域插件，注册到 `world.schemaAndGuard`；
   - **写域硬隔离（I12 / I15 / I16 / G5）**：强制锁死 `allowedPrefixes: ["mvu"]` 经内核唯一受守结算网关仲裁，严格服从 `player_edits` 祖先路径玩家锁，**绝不覆写原生 `character.*` / `scene.*` 台账或 `entity_profiles`**；
   - **原生状态单向只读投影**：在「原生大脑 + 原卡前端/MVU」混搭模式下，向脚本沙箱与变量读取端暴露只读投影视图（如从 `world-codex` / 原生台账只读映射核心角色状态），写回仍严格限于 `mvu.*`。

**Blocked by:** 01, 02, 04

**Status:** done

- [x] `compat.st-importer` 上线（全局默认开）：默认「原生拆包升级」且无损保留原卡前端/正则资产，导入检查明确识别并展示 `xiaobaix-tasks` 提示
- [x] `compat.st-worldbook` 上线（故事级默认关，仅与 `native.world-codex` 互斥）：完整支持次关键词/概率/`sticky`/`cooldown`/`delay`/EJS/深度中插，经 `TransportRewriter` 标 `cache-degraded` + 精确击穿报告 + 燃料/I17 超时熔断
- [x] `compat.st-preset` 上线（故事级默认关，`additive`）：全保真宏/`SPreset` 与结构化降级报告，可单独关闭切回原生拨盘
- [x] `compat.st-mvu` 上线（故事级默认关，`additive` 可与原生共存）：`mvu.*` 写域硬隔离过受守网关与玩家锁，支持单向只读原生状态投影
- [x] `packages/core/src/` 仍保持零 ST 概念、`server` 除组合根外零导入 `st-compat`（I1/I15），`pnpm check` 及 `st-compat` 全部单测全绿

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/st-compat/test/`
- `pnpm exec vitest run --project unit --maxWorkers=4 packages/core/test/ledger-gateway-g5.test.ts packages/server/test/extensions-decouple.test.ts`

规格：`.scratch/p1b-converge/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §1.4、§2.7、§3(G5/G10)、§4(`P1-b` `06`)

## Comments
完成：2026-12-05 解耦 `st-compat` 为 4 个正交 Cordis 子插件（`compat.st-importer` 含 `xiaobaix-tasks` 提示、`compat.st-worldbook` 含燃料与 I17 超时熔断及 `cache-degraded` 报告、`compat.st-preset` 含 `SPreset` 与降级报告、`compat.st-mvu` 含 `mvu.*` 写域硬隔离与原生只读投影），同步修复 `worldbook-classify.ts` `[initvar]` 归类（`A2`）；`pnpm check`（343/343、2848 passed）与 `budget.mjs`（144.5 KB JS / 18.2 KB CSS）全绿；既有 3 项 `p1b-converge/01-03` E2E 漂移转交 `08` 处理。
