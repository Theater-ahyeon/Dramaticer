# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-11-29（阅读排版、书架检索与楼层复制）：新增阅读设置（正文字号三档、行距三档，存 `localStorage` 的 `dramaticer.reading`，改写 `--prose-scale` 与 `--lh-prose`，正文与原著共用），放在 `GlobalSettings` 与 `Prefs` 的「外观」分区；`Library` 新增标题搜索与「最近更新 / 标题 / 楼数」排序，搜索或非默认排序时不显示 hero；`Play` 楼层操作区新增「复制」。细节写进 `NOTES.md` 的「阅读排版与书架搜索」一节。
- 验证：`tsc -b`、web 的 `tsc --noEmit`、`biome check packages/web`、`check-invariants.mjs`、`vite build`、web 单测（258 个里只有 `api-client` 的中止语义用例照旧失败）通过；本机跑不了 e2e。
- 上一次 2026-11-28（全站截图评审修复与 GitHub 同步收口）：桌面/暗色/手机端 30 张截图评审汇总修复，覆盖 `Play`/`Dock`/`Shell`/`AssistantDrawer`/`Memory`/`CanonBook`/`Prefs` 等 14 个组件与 CSS 深色令牌；当时的 `pnpm check` 与 `pnpm e2e` 全绿。

## 下一步
1. 没有待做的开发工单。`.scratch/refactor/issues/07-eval-package.md` 按人类指示（`2026-11-19`「暂时不用评测」）继续延后。
2. 人类填入 `NOVELAI_API_KEY` 后跑一次 `DRAMATICER_LIVE=1 pnpm vitest run packages/core/test/novelai.live.test.ts`，核对 `image-v2/03` 的 live 验收项。
3. 后续 UI/UX PR 细化建议（可交由协作 agent 提 PR）：`floor-sandbox.ts` 拦截外链图片时回退为单行文本提示；`Inspector.tsx` 沙箱 URL 换行与同域合并；`.subtabs` 动效与 `/outline` `/memory` 空表对齐；`Library` 封面首屏单字占位与 `top center` 裁剪；移动端 `.opts` 换行/渐变遮罩与底栏「更多」收纳。

## 眼下要注意
- server 与 e2e 读取 `core`/`protocol`/`st-compat` 的 `dist`；修改上述包后需先构建再单独跑 e2e（`pnpm e2e` 会自动触发完整构建）。
- e2e 共享同一个后台 `BackgroundScheduler`：在测试里直接向 SQLite 写入已结算内容（如 `scene_logs`）时，需一并写入对应的 `done` 状态 `background_jobs` 记录，避免后台队列重复覆盖。
