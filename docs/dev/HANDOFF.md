# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-04（M3.5：v4.0 Cordis 架构总案与 `ADR-0171` 独立文档同步提交；前序 M3 `P1-a` `p1a-decouple/01..07` 已完成于 `f85ae8f5`）：
  - **M3 `P1-a` 基线**：微内核全量 L0 下沉与 `UnitOfWork`、`G1=0` / `G2=0` / `G10=0`、5 点核心扩展总线解耦、`Replay from Node`（`v89` 代次隔离）、100 楼合成基线（`meanPrefixStabilityRate = 0.9563`）与全量门禁（`pnpm check` 325/325、`pnpm e2e` 141/141）全绿。
  - **M3.5 v4.0 架构收敛**：`docs/synthesis/02_architecture_v2_spec.md` 已升级至 **v4.0 冻结终版（Cordis 微内核 + 全局/故事双作用域可插拔生态）**，并在 `docs/dev/DECISIONS.md` 追加 `ADR-0171`、同步更新 `docs/dev/LOG.md`；`P0-a`–`P1-a` 零返工，`pnpm run invariants` 与 `pnpm run lint` 通过。

## 下一步
1. **启动 `M4: P1-b`（`.scratch/p1b-converge/`）**：按 `docs/synthesis/02_architecture_v2_spec.md` §4 建立新版 8 张粗粒度垂直切片工单并依次推进：
   - `01` Cordis 插件装配底座（`StoryPluginAssembler` / 双作用域 / 互斥矩阵 / 4 Profiles / `retain`）与旧壳清理
   - `02` 原生 `native.world-codex` 插件（迁移 `v90`，L0–L3 四级图谱与旧故事惰性回退）
   - `03` 三层缓存与 `native.memory-scene`（内联 `SceneAnchorBlock`、`hotSuffix ≤ 800t`、双速 `Track B-Fast/Deep`、中文 FTS5 与台账全中文化）
   - `04` `native.narrative-craft` & `native.living-world`（IC/OOC 物理分离、I4 局部重写、开局校准、写作拨盘、节奏锁提案、规划实验插件化）
   - `05` `native.stage-panel`（扩展 `declarative.ts`）与资产安全网（Persona 库、在线轻/全备份、`.dramaticer.zip` 复用 `fflate`+`yaml` 零新依赖）
   - `06` `st-compat` 正交子插件群（`st-importer` / `st-worldbook` / `st-preset` / `st-mvu`）
   - `07` `compat.st-card-sandbox`（Card-UI v2 一期：Portal 宿主、`/sandbox-assets/`、防 SSRF、`sandbox_storage`、`Proxy` 零 `allow-same-origin`、头楼 CAS、三分组 CSP）
   - `08` `UI_UX_AUDIT` P1-1…P1-10 收口与 500/1000 楼长程、三态插件热开关、Card-UI 安全与全量 G1–G10 验收。

## 眼下要注意
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（无条件 `nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换；`.dramaticer.zip` 严守 I3 零新增 npm 依赖。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或 `git add -u` 加显式新文件，切勿 `git add -A`。
- **前端包体预算**：前端不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），守住首屏 200 KB gzip 预算。
