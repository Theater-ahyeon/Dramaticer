# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p1b-converge/04` 完成，`feat(p1b-converge/04)`）：
  - **创作交互 `native.narrative-craft`（`v92`）**：物理 IC/OOC 分离（`ooc_directive` 仅进当轮 `hotSuffix`；纯 OOC `director_cue` 阅读流折叠提示、`historyBlocks` 自动剥离以守 I8）；I4 段落级局部重写 / 截断续写经 `parseBlocks` 边界守卫与 `NodesPort` CAS 创建同父兄弟节点；一键切场（原子 `scene_review` + 时钟 + 新 `SceneAnchorBlock`）、30s Session Zero 校准、文风示范片段、写作拨盘 SSOT（双人称 × 三档输入 × 防媚去油腻 × `steer` 修复）及 `SelectionRewritePopover` DOM 加固全贯通。
  - **活体世界 `native.living-world`（`v93`）与 `native.plan-mode` 隔离**：落地 0-LLM 确定性时钟 → `viewpoint` 掩码异步 `offscreen_tick` → 节奏锁 `PendingWorldBeat` 与可选 `<background>` 卡片（严守 I11）；将「规划」写法下沉为默认关闭、纯手动切换的实验插件 `native.plan-mode`（G8 程序写 `turnMode` = 0）。
  - **实测门禁**：Iteration 2 通过 `pnpm check`（336/336 文件、2811/2811 用例）、`budget.mjs`（141.1/200 KB JS，17.7/40 KB CSS）、8 项 Playwright E2E（42/42）、12/12 对抗套件、10/10 实证探针及法证审计（CLEAN）。

## 下一步
1. **推进 `p1b-converge/05`（`05-native-stage-panel-asset-safety`）**：落地声明式原生状态面板 `native.stage-panel`（5 种只读安全组件）、三开局统一 Persona 库、SQLite 在线轻/全量备份恢复、基于 `fflate` + `yaml` 的开放可读 `.dramaticer.zip` 原生无损故事包（零新增 npm 依赖 I3），以及 **`G9`** 静态 DTO 扫描门禁。
2. 后续依次推进 `p1b-converge/06`..`08`。

## 眼下要注意
- **模块与交互观察项**：数据库已达 `v92/v93`；`packages/core/src/store/ports/nodes-port.ts` 现为 853 行，后续改动注意内聚拆分边界；`SelectionRewritePopover` 零重叠兄弟节点选中仍有轻量润色余地，可在后续 UI 收口顺带完善。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖；严禁修改或删除 `nodes.raw`（无条件 `nodes_no_delete`）；严禁全仓任何沙箱出现 `allow-same-origin`；I6 回合模式纯手动切换；`.dramaticer.zip` 严守 I3 零新增 npm 依赖。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或 `git add -u` 加显式新文件，切勿 `git add -A`。
- **前端包体预算**：前端不得 value-import `@dramaticer/core` 根桶（只用 `import type` 或浏览器安全子径），守住首屏 200 KB gzip 预算。
