# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13（**架构/类型/API 深化 + 静态分析/测试/CI 升级 + 纯判断型 Skill 补齐**）：
  - **代码架构、类型系统与 API 设计**：
    - `tsconfig.base.json` 启用 `noFallthroughCasesInSwitch: true` 与 `noImplicitOverride: true` 并全工作区通过 `typecheck`。
    - 抽离深模块 `packages/web/src/shell/InlineFloorEditor.tsx`（`key={node.id}` 独占草稿，消除清空回弹/跨楼泄漏并隔离 `NextFloorList` 按键重绘，`NextFloorList.tsx` 降至 553 行）；`NextMobileFloorSheet` 新增 `onStartInlineEdit` 与 `NEXT_TESTIDS.mobileFloorEditBtn`（「编辑本楼」）。
    - 抽离纯函数守卫 `packages/st-compat/src/subplugins/mvu-path-guard.ts`（导出 `isDisallowedMvuKey` / `isDisallowedMvuPath` / `sanitizeMvuValue`），放行 `/character/*` 等合法卡根键入 `mvu.*`，同时封死 RFC 6901 穿越、空白、`$native`、`[initvar]` 多轮僵尸拒绝与 `diff.value` 嵌套对象/数组偷渡。
    - 抽取权威共享 `packages/web/test/helpers/mini-dom.ts`（严格 fail-loud `firePropEvent` + `onTestFinished` 自动卸载），迁移 `android-bridge.test.ts` 与 `w1-m4-sync-and-purge.test.tsx`（净删 368 行重复 MiniDOM 样板）。
  - **静态分析、自动化测试与 CI**：
    - 新增 `packages/web/test/next-floor-inline-edit.test.tsx`（含零重绘隔离与移动端触控/卸载断言）与 `packages/st-compat/test/st-mvu-path-scope.test.ts`（含 RFC 6901 表驱动 + 多轮幂等 + 玩家锁 + 嵌套清洗断言）。
    - 升级 `scripts/check-agent-hygiene.mjs`（MiniDOM 重复上限降为 `26`、新增 `packages/*/test/**` `as unknown as` 类型逃逸棘轮 `201`、校验 CI 完整性与 `deep-change-craft` Skill）及变异测试。
    - 升级 `.github/workflows/check.yml`：补齐 `fetch-depth: 0`（修复 CI 浅克隆跳过 G1/G2/G10 merge-base 棘轮）、新增 `pnpm run build` + `budget.mjs` 前端体积预算门禁 + `repro-findings.mjs --assert-all-fixed` 并发协议实码守卫。
  - **无法程序强制的 Rules 与 Skills**：
    - 新增纯判断型 Skill `.agents/skills/deep-change-craft/SKILL.md`（覆盖根因兄弟模式排查、深模块 Deletion Test、高信噪比红相测试与 `I6/I7/I9/I11/I13` + 纸墨审美审查），并在 `AGENTS.md` 文档地图加 1 行索引。

## 下一步
- 按需将本地待推提交推送到远端触发升级后的 CI（含 `fetch-depth: 0`、`budget.mjs` 与 `repro-findings.mjs`）复核。

## 眼下要注意
- 本地 Biome 校验继续使用 `pnpm exec biome check packages/ .agents/ apps/`；根目录历史未跟踪文件均未触碰。
