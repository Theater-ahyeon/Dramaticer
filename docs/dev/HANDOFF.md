# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p2-stage-studio/04`，`feat(p2-stage-studio/04)`）：
  - **声明式 `SKILL.md` 受众隔离与故事持久化**：扩展 `SkillPayload`（`audience: "writer" | "auditor" | "both"`、`bannedWords`）并实现零新依赖 `parseSkillMarkdown`（`I3`），打通 `story_kv["plugins.skills"]`、角色卡导入 `routes-card.ts` 落库与 `.dramaticer.zip` 无损编解码及 `@dramaticer/protocol` DTO（`G9 = 0`）；写手路径（`turn-compiler`/`story-assembler`）严格校验 `auditor` 正文与全部 `bannedWords` 0 字节进入 `CompiledTurnIR`（`I7`），并路由至 `scene-prefilter`、`plan-review`、`scene-archive-job` 与只读 `audit_draft` 工具。
  - **应用层对话式创世工坊 `worldsmith`（`v97` `worldsmith_sessions`）**：新增 `v97` `worldsmith_sessions`（`STRICT`）及 `Worldsmith*` 协议契约（`G9 = 0`）；应用层 `core/src/assistant/worldsmith*.ts` 复用 `AssistantRuntime` 与结构化草稿工具（0 新增内核总线点，`G10 = 0`），支持单次 `uow.run` 原子物化 `world_axioms`/`entity_profiles`/`entity_relations`/`open_threads`/`writing.exemplars`/`plugins.skills`/开场白节点及直接导出 `.dramaticer.zip`；打通 `/api/worldsmith/*` 路由与懒加载 `/worldsmith` 中文工作台。
  - **全量验证通过**：Verification Wave 2（`APPROVE` + `PASS` + `CLEAN`）与收尾检查全绿：`pnpm check`（`check-invariants: ok`，`biome check` 1335 文件 0 错误，356/356 测试文件 / 2919 passed / 7 skipped，`G1=0`/`G2=0`/`G9=0`/`G10=0`）、`budget.mjs`（首屏 JS `158.1 / 200 KB`、CSS `20.6 / 40 KB` gzip、0 字体）与 `e2e/v5-worldsmith.spec.ts`（2/2 passed）。

## 下一步
1. **领取 `p2-stage-studio/05`（`05-ui-ux-p2-polish-m5-gates`，`Blocked by: 02, 03, 04` 已全部解除）**：完成 `UI_UX_AUDIT.md` P2-1..P2-14 视觉打磨、`GLOSSARY.md` 一致性核对、`<= 200 KB` gzip JS 预算与 M5 全量门禁/E2E 验证。

## 眼下要注意
- **架构与门禁基线**：数据库当前 `v97`（`v76–v81` 原著 DDL 保留在 `core/src/store/migrations*.ts` 维持 `G7` 前向兼容）；全仓 `>1000` 行豁免已清零；`G1=0`、`G2=0`、`G9=0`、`G10=0` 持续锁定；Web 首屏 JS 当前 `158.1 / 200 KB` gzip。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖、`src/` 零 `canon`/`images` 领域引用；`packages/canon` 与 `packages/visual-stage` 严禁依赖 `@dramaticer/st-compat` 与 `@dramaticer/server`；严禁修改或删除 `nodes.raw`；严禁全仓沙箱出现 `allow-same-origin`。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
