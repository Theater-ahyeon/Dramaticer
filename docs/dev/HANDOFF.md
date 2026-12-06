# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-06（**v5 现代极简前端重做 + 真实模型与全链路体验深度打磨**）：
  - **界面视觉与交互重做（Batch 1–4）**：重做外壳与导航（桌面左轨可折叠 / 移动底部导航与弹窗层级防穿透）、书架与新建故事弹窗、故事游玩页（顶栏状态胶囊、正文排版与派生视图行内 Markdown / 卡片元标签折叠、底部渐隐防漏字输入台、紧贴输入台的回到最新按钮、触控友好操作栏、停靠栏健康灯静默策略与本地化显示）、记事百科（实体筛选、编辑态隐显、非人物立绘防 404、无红框聚焦态）、设定与世界图谱（「脚本与权限」独立顶层分页、导入器直导预设、法典换行与标题去重）、原著居中布局、创世工坊满屏双栏与移动端真分页切换、全局/故事设置与模型向导。
  - **真实模型游玩与核心链路修复**：
    - `packages/core/src/llm/configure.ts` 新增 `allowSameJudgeFamily`（默认 `false` 保评测严格，服务端运行时传入 `true`），彻底消除单供应商 Day-0 配置 HTTP 500 崩溃；`routes-channels.ts` 兼容 Vertex `apiKeyEnv: null` 往返保存。
    - `packages/core/src/domain/json-output.ts` 增强容错 JSON 解析（剥离前置思考块、提取围栏 JSON 与平衡括号扫描，新增 `json-output.test.ts`），修复后台开局包与场记解析失败。
    - `PlayFloorList.tsx` / `usePlayTurnStream.ts` 接入实时 `thinking.delta` 构思状态显示；`routes-next.ts` 与 `routes-chat-transfer.ts` 修复书架「上回说到」摘录清洗与导入聊天默认标题；`TtsSettingsSection.tsx` 修复开关自动保存竞态覆盖本地音色；`PlayComposer.tsx` 改用 `composedPath()` 防止点击推进后卸载按钮触发误收面板。
  - **全量门禁全绿**：`pnpm check`（`check-invariants`、`typecheck`、`biome` 1,352 文件、`vitest` 363 文件 / 2,940 用例）、`budget.mjs`（首屏 JS 170.1 / 200 KB，CSS 24.6 / 40 KB gzip，0 字体）与双端全量 `pnpm e2e`（167 passed / 3 skipped / 0 failed）全部通过。

## 下一步
- 重打 Windows 桌面版、Windows 绿色便携版与 Android 双 ABI 离线 APK 并刷新 GitHub Release `v0.1.0`；如需切换 Vertex 写作模型，在本地 `.env` 填入凭证路径、项目与区域后在全局设置开启即可。

## 眼下要注意
- 根目录未跟踪 `*_AUDIT.md`、`AGENTS.md` 本地修改与 `dist-release/` 均保持不入库。
