# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11：完成 W0-1 工程收口与 CSS 分层治理。
- 删除 `domain/code-plugins.ts`、代码插件测试与 Worker 示例；助手 `plugin_list` 改为返回声明式安装记录。
- 卡片依赖核对移除 `playpack` 分支，保留声明式插件 `requires` / `recommends`；旧卡片 `playpacks` 字段读取时忽略。
- 保留 `plugin_installations` 表与故事包往返，安装记录改用 `PluginInstallationRecord` 中性类型。
- 移除 `gapPassEnabled` 类型、校验与读写；旧库 `gap_pass_enabled` 列保留并在读取时忽略。
- 移除根目录 `@earendil-works/pi-agent-core`、根目录 `@earendil-works/pi-ai`、core `tar` 与 `spikes/pi/`，锁文件和依赖登记已同步。
- 清理核心 CSS 重复规则，并将延迟视图样式拆入 `panels-secondary.css`；Play 与助手按需加载两个面板 CSS。
- CSS 构建实测：首屏 CSS `21.8 / 24 KB`，总 CSS `39.7 → 40.7 / 58 KB`，最大懒加载 CSS `11.3 / 12 KB`，字体 `0`。
- `design-tokens.test.ts` 继续守卫核心常驻 `v4.css + panels.css` ≤ 40 KB、WCAG AA 与禁用 `backdrop-filter`；新增单 chunk 预算测试与 ADR-0175。
- 定向验证：typecheck、改动文件 Biome、8 个定向测试文件共 112 项通过；web 构建与预算通过。
- 隔离实例验证：桌面书架、桌面/移动端故事页、移动端世界图谱均正常，`overflowPx: 0`，控制台与页面错误为 0；证据位于 `.tmp-verify-dramaticer/evidence/w0-1-css/`。

## 下一步
- 合并本分支后继续 W0-2；W3-3 可复用保留的声明式依赖核对逻辑。

## 眼下要注意
- `check-invariants.mjs` 的 G3 报告 `direction` 目录 4850 行超过基线 4839 行；该目录相对 HEAD 无改动，属于存量基线差异。
- `packages/st-compat/test/card-dependencies.test.ts` 仍断言旧推荐玩法包提示，与本次移除分支后的行为冲突；该路径在 W0-1 写域之外，未修改。
- `packages/web/test/ux-b2-b3.test.tsx` 有 3 项 React invalid hook call 失败，涉及未修改的 `PlayHeader`、`WritingEntries`、`MemoryWikiPanel`。
