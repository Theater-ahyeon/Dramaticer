# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13（**Agent 文档/规则/Skill 盘点、9 组三臂对照盲评实验、机器门禁下沉与冗余指令精简**）：
  - **9 组隔离对照实验 + 盲评结论**：围绕 3 个真实开发任务（T1 `web` 内联编辑与移动端、T2 `st-compat` MVU 路径域、T3 `st-compat` 系统槽位正则）运行 `Full` / `Domain-Only` / `Minimal` 三臂实验并完全盲评；三臂均分 `Full 94.67` > `Domain-Only 80.33` > `Minimal 73.67`。按预注册规则保留高杠杆因果条款（根因+兄弟模式排查、Deletion Test/SSOT、红相验证、设计不变量），删除全部冗余、冲突与过时说明。
  - **规则下沉为类型约束与机器门禁**：
    - `packages/st-compat/src/st-content/regex.ts` 新增编译期穷尽 `never` 守卫 `resolveStPromptRegexPlacement` 并统一接入 `card-sandbox.ts` 与 `spreset.ts`（同时修掉 `system` 误伤与 `{ role, content }` 丢失 `attachments` 缺陷）；`NextFloorList.tsx` 补齐 `onTouchCancel={clearLongPress}`。
    - 新增 `scripts/check-agent-hygiene.mjs` 并接入 `scripts/check-invariants.mjs`（`[AGY]`）：强制检查 `HANDOFF.md <= 40 行`、`session-prompt.md` 禁 `git add -A/.`、`GLOSSARY.md` 无过时 6-tab 描述、`verify-dramaticer` 索引与 `data-testid` 零漂移、`verify-replay-protocol/model/states/` 零残留、`packages/web/src/**` 静默吞错棘轮、ST prompt 正则穷尽映射与附件保留、移动端长按 `onTouchCancel`、以及 `packages/web/test/` MiniDOM 拷贝棘轮。
    - 新增变异验证门禁测试 `packages/core/test/agent-hygiene-gate.test.ts` 与行为契约测试 `packages/st-compat/test/st-prompt-regex-placement.test.ts`。
  - **精准精简与修复**：清理 `.agents/skills/verify-replay-protocol/model/states/` 4 个残留 TLC 状态文件；修复 `tools/devloop/session-prompt.md` 与 `AGENTS.md` 冲突的 `git add -A` 及 `GLOSSARY.md:79` 过时 6-tab 描述；去重 `verify-dramaticer/features/README.md`、精简 `docs/agents/governance.md` 与 `AGENTS.md`（100% 保留 `I1–I18` 与 `G1–G10`）、清理 `docs/dev/NOTES.md` 已下线 `v4/` / `.walk/` 死条目。

## 下一步
- 按需推送本地待推提交到远端触发 CI，或继续推进 P0 产品化修复（如 T1 内联编辑/移动端编楼、T2 MVU 根键放行、正则管线接入等）。

## 眼下要注意
- 本地 Biome 校验继续使用 `pnpm exec biome check packages/ .agents/ apps/`；根目录历史未跟踪文件均未触碰。
