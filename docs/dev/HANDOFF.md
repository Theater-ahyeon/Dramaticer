# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-11（**全套 8 项 100× 用户体验跃迁全部落地并验证收官**，零后端改动、零新增依赖）：
  - **第一批（核心游玩闭环）**：
    - 楼底「世界脉搏」微胶囊条（`WorldPulseStrip.tsx` / `world-pulse-model.ts`），支持人文化展示、按需加载精确台账、一键修订/锁定与末楼向上防遮挡展开；
    - Cursor 式原地浮窗精修（`InlineRewritePanel.tsx` / `SelectionRewritePopover.tsx`）、无损纯净正文编辑（`FloorEditModal.tsx` / `floor-edit-prose.ts`）与玩家楼「保存并重新生成」；
    - 末候选 `＋` 一击刷卡、末楼分体 `重写 ▾`、任意中段楼「重写此楼」及 0-LLM 跨候选「黄金拼稿」（`CandidateRemixPanel.tsx` / `FloorSwipeControl.tsx`）。
  - **第二批（掌控与入戏）**：
    - 首字等待「入戏脉动」（`ContextAwakeningStrip.tsx` / `StreamingFloorSection.tsx`），零额外开销展示唤起人物、秘密数、场景目标、强注数与前缀缓存率；
    - 输入台 `@` 记忆直指强注与自然括号 `((OOC))` / `（（OOC））` 识别（`PlayComposerMentions.tsx` / `PlayComposer.tsx`），直连既有 `/context/reinject` 热后缀通道；
    - 书卷（默认纸感竖线引文）/ 剧场（群像印章色标）/ 气泡三套阅读风格与滚读自动隐壳（`reading-style.ts` / `ReadingPrefsPopover.tsx` / `FloorProse.tsx` / `Play.tsx`）。
  - **第三批（移动端与资产闭环）**：
    - 移动端单手手势（末楼横滑切候选与末位左拉橡皮筋再写一版、右缘左扫开侧栏、段落双击/长按微菜单：`usePlayTouchGestures.ts` / `ParagraphQuickMenu.tsx`）与有声互动剧跨楼连读追更（`useFloorTts.ts` / `TtsMiniBar.tsx`）；
    - 可复用「角色卡库」（`CardLibraryModal.tsx`）、横向开场白画廊（`Opening.tsx`），以及书架顶栏 3 元素、头图 `继续 ▸ + ⋯`、故事 `⋯` 菜单折叠次级工具的全面减噪（`Library.tsx` / `LibraryStoryViews.tsx` / `PlayHeader.tsx`）。
  - **全绿验证**：`check-invariants: ok`、`biome check packages/`（1,694 文件 0 错）、`@dramaticer/web` 构建 0 错、`budget.mjs` 通过（首屏 JS `118.8 / 200 KB`，首屏 CSS `21.8 / 24 KB`，总 CSS `39.6 / 40 KB` gzip，字体 `0`）、单测 **91/91 文件 560/560 用例通过**，及 `verify-dramaticer` 隔离真实 Chromium 桌面/移动端端到端实测通过并已清理实例。

## 下一步
- 本轮 8 项 100× UX 升级、先前 Book-Stage（`ux-bookstage/01`–`04`）及后台重放并发协议 4+2 项修复均已完成；待人类试玩审阅后统一或分批提交 Git。

## 眼下要注意
- 工作区含既有未提交改动与根目录未跟踪文件（`.baibai_book.json`、`.yq/`、`*_AUDIT.md`），本次未执行 `git commit`。
- 总 CSS 当前为 `39.6 / 40.0 KB`（gzip），后续在 `panels.css` / `v4.css` 新增样式须留意压缩体积预算或先清理冗余规则。
- 根目录未跟踪脚本会触发 `biome check .`，仓库内代码请使用 `pnpm exec biome check packages/` 校验。
