# p3-dist/05：开放规范文档、社区插件指南、`README.md` 与全量 P3 终验

- **Status:** done
- **Blocked by:** 01、02、03、04

## 目标
补齐 P3 要求的开放生态文档（`.dramaticer.zip` 开放故事包格式规范、Cordis v4.0 社区插件开发指南、面向普通玩家零命令行上手的 `README.md`），并执行全仓库最终验收（`check-invariants`、`pnpm build`、`budget.mjs`、`pnpm check`、全量 `pnpm e2e` 与桌面/便携双包冒烟验证）。

## 实施范围
1. **`docs/specs/story-pack-format.md`**：完整定义 `.dramaticer.zip` v1 开放可读故事包格式规范（目录清单 `manifest.yaml`、`world.yaml`、`entities/*.md`、`relations.yaml`、`rules.yaml`、`style.md`、`timeline.jsonl`、`media/`、跨库 ID 重映射与字段白名单、扩展段注册约定、示例与校验规则），并纳入打包内置 `docs/`。
2. **`docs/plugins/community-plugin-guide.md`**：编写面向社区开发者的 Cordis v4.0 插件开发与安全指南（微内核边界 I1/I15–I18、5 点核心扩展总线、全局 vs 故事双作用域 `StoryPluginAssembler`、能力组与最小互斥矩阵、零代码声明式 `stage_panel` 5 组件与 `SKILL.md` 受众隔离写法、代码插件权限声明与本地调试流程）。
3. **更新 `README.md`**：面向普通玩家与开发者重写简洁明了的快速上手说明——① Windows 桌面版（方案 C）与绿色便携版（方案 A）双击 1 分钟零命令行开玩（含首次 SmartScreen 说明）；② 局域网手机/平板 Token 配对教程；③ Docker 一键部署教程；④ v4.0 4 套预设模式与开放生态文档索引。
4. **全量终验与收官**：
   - 运行 `node scripts/check-invariants.mjs`、`pnpm build` + `budget.mjs`、`pnpm check`、全量 `pnpm e2e`、`pnpm run package:all` + `scripts/smoke-package.mjs`；
   - 更新全部 `p3-dist` 工单状态、`.scratch/README.md`、`docs/dev/HANDOFF.md` 与 `docs/dev/LOG.md`。

## 验收项
- [x] `docs/specs/story-pack-format.md` 与 `docs/plugins/community-plugin-guide.md` 内容与真实源码/Schema 100% 对齐且无私有信息（I2）。
- [x] `README.md` 覆盖桌面双击安装、绿色便携版、局域网配对、Docker 部署与开发命令。
- [x] `node scripts/check-invariants.mjs`、`pnpm check`、`budget.mjs`、全量 `pnpm e2e` 与桌面/便携双包实测冒烟 100% 通过。

## Comments
- 完成：2026-12-06 新增 `docs/specs/story-pack-format.md`（`.dramaticer.zip` v1 开放故事包格式规范）与 `docs/plugins/community-plugin-guide.md`（Cordis v4.0 社区插件开发与安全指南），重写面向玩家 1 分钟零命令行上手的 `README.md`；完成最终全量验收：`check-invariants` 全绿、`typecheck` 0 错、`lint`（1,346 文件）0 错、`budget.mjs`（JS 159.5/200 KB、CSS 21.4/40 KB、0 字体）、全量单元测试（359 文件 / 2,932 单测通过）、全量 Playwright E2E（桌面 + 移动 167 通过 / 3 跳过 / 0 失败）、`package:all` + 双包真机冒烟（桌面版 52.99 MiB 3.87s 冷启、便携版 50.79 MiB 4.42s 冷启，均 0 孤儿 `node.exe`、SQLite `quick_check: ok`）。P3 全部 5 张工单圆满收官。
