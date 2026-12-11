# 01：统一弹栈管理器与主舞台（Play）彻底瘦身净化

**What to build:** 完成 Book-Stage 重塑阶段一，让玩家进入故事页的第一眼与每轮读写体感实现跃迁，同时保持全量测试与门禁全绿：

1. **统一全局弹栈管理器 `OverlayStackProvider`（`packages/web/src/v4/overlay-stack.tsx`）**：
   - 取代分散在 `Shell.tsx`、`PlayHeader.tsx`、`PlayComposer.tsx`、`PlayFloorList.tsx`、`BranchTreeDrawer.tsx`、`Inspector.tsx` 等多处的 `document.querySelector(".scrim:not(.pal-scrim)...")` 手写 `Escape` 判断；
   - 按压栈顺序（LIFO）单层关闭最顶层弹窗/浮层/抽屉，最底层才触发沉浸阅读退出或中止生成（I13/P2-13）；保持 IME 组合态安全（`isImeComposing`）。
2. **故事内极简化外壳（`Shell.tsx`、`ShellNav.tsx`、`v4.css`）**：
   - 按人类决策，进入故事页（`isPlayRoute`）时自动隐藏左侧重导航栏（桌面端与移动端均不再在正文舞台旁常驻 12 项左栏/底栏，通过顶栏 `← 书架`、命令面板 `Ctrl+K` 与右侧工作台访问全部功能）；非故事页（书架/创世工坊/原著/全局设置）保留清爽导航。
3. **主舞台顶栏 5 元素瘦身（`PlayHeader.tsx` 拆分 + `StoryExportModal.tsx` + `TurnConfigPopover.tsx`）**：
   - 顶栏收敛为 5 个清晰触点：① `← 书架`；② 故事标题 + `第 N 楼 ▾` 统一快跳触发器；③ **`[模型名 · 写法 ▾]` 统一回合配置胶囊**（点击胶囊任意部分就地弹出 `TurnConfigPopover`，直接切换正文写作模型、写法 `快速 / 规划 / 深度` 与主角人设，彻底修复右半段点击直接跳离故事页的问题，且保留「前往模型设置 / 管理人设库」链接）；④ 右侧工作台开关（含「原卡界面 / 舞台模式」条件入口）；⑤ 精简 `⋯` 故事菜单（取消 8 项二级折叠导出菜单，改为打开原生 `<dialog>` 卡片式 `StoryExportModal`，并保留阅读排版、沉浸阅读、分支树、故事统计、快捷键速查、重命名、本故事设置、移出书架）。
   - `StoryExportModal` 遵循现代 `<dialog>` 最佳实践（`showModal()`、`overscroll-behavior: contain` 含 `::backdrop`、pointerdown/pointerup 区域检测点击外部关闭兜底）。
   - 「上回说到」`recapbox` 改为默认折叠（不再每次进入故事都大段撑开遮挡首屏正文）。
4. **输入台去重与场景控制人话化（`PlayComposer.tsx`、`PlayComposerPushBar.tsx`、`PlayComposerMorePanel.tsx`）**：
   - 删除重复的底栏 `选项 ▾` 按钮，仅保留输入框左侧唯一的 `＋` 本轮菜单按钮（保持 `aria-label="本轮选项"` 与展开行为）；
   - 将输入台上方 `PlayComposerSuggestions` 中的 `directions` 与 `actions` 合并为唯一一行 **≤ 3 条**建议芯片（优先方向，不足则由行动补齐；默认单击直接发送，旁配小铅笔 `✎` 填入输入框微调；消除两种圆点区分）；
   - 从 `继续生成 ▾` 下拉菜单中移除已展示的重复方向项（仅在上方建议条被用户收起或存在额外方向时按需显示，默认聚焦「生成步长：单段 / 本场 / 跳转」与原著步进）；
   - 将 `PlayComposerMorePanel` 中令人困惑的「切入新场景」+「结束当前场」+「跳到时间」整合为直观的 **「切入下一场」**（可选填目标时间，默认自动收束当前场并触发场末整理；保留「仅换场不整理」折叠微选项供高阶需求），同步收纳侧边记录与快捷指令入口，底栏保持干净。
5. **划词 4+1 胶囊与正文区去噪（`SelectionRewritePopover.tsx`、`PlayFloorList.tsx`、`FloorRow.tsx`、`ReadingPrefsPopover.tsx`）**：
   - `SelectionRewritePopover` 默显 **4+1 极简工具条**（`改写`、`截断续写`、`修正事实`、`复制`、`⋯` 更多展开：`就地修改`、`删除选中`、`标记信息差穿帮`、`为选中段落配图`、`查看原文`），支持 `role="toolbar"` 键盘方向键导航与最小触控尺寸；
   - 将正文顶部漂浮的 `实体速览：开/关` 开关移入 `ReadingPrefsPopover`（`Aa` 阅读排版浮层）中，净化正文画布；
   - 统一 `FloorRowToolbar` 中「从这里分支」命名（用户楼不再称「停在此处」），并将「未展开侧边记录」时的页边保持极致轻量化。

**Blocked by:** none

**Status:** done

- [x] 新增 `OverlayStackProvider` 并接入 `Shell`、`PlayHeader`、`PlayComposer`、`PlayFloorList`、`BranchTreeDrawer`、`Inspector`，按 LIFO 顺序响应 `Escape` 且无 `querySelector` 弹栈冲突
- [x] 进入故事页（`/stories/:id/play`）时隐藏左侧常驻导航栏，正文画布居中舒展，顶栏 `← 书架` 与 `Ctrl+K` / 快捷工具畅通无阻
- [x] `PlayHeader` 瘦身至 5 元素格局，拆分 `TurnConfigPopover`（同浮层就地切换模型 / 写法 / 人设，点击写法不再跳离故事页）与原生 `<dialog>` 卡片式 `StoryExportModal`（取消 8 项嵌套子菜单），`PlayHeader.tsx` 行数大幅下降（1,512→606L）
- [x] `PlayComposer` 消除重复的 `选项 ▾` 按钮，合并上方建议条为 ≤ 3 条（单击直发 + 旁配 `✎` 填入修改），精简 `继续生成 ▾` 与「切入下一场」场景控制
- [x] `SelectionRewritePopover` 收敛为 4+1 胶囊（主栏 `改写 / 截断续写 / 修正事实 / 复制 / ⋯`，次级项可一键展开且所有既有能力零丢失），正文顶部悬浮 `实体速览` 迁入 `ReadingPrefsPopover`
- [x] 更新相关前端单测并新增 Book-Stage Phase 1 专项单测，跑通 `check-invariants`、`typecheck`、`biome check packages/`、`vitest` 与 `budget.mjs`（首屏 JS `118.7 / 200 KB`、首屏 CSS `21.6 / 24 KB`、总 CSS `40.0 / 40 KB`、0 字体）
- [x] 启动隔离本地实例（`verify-dramaticer --run bookstage-p1`）完成桌面（1440×900）与移动端（390×844）真实浏览器验收，确认零报错、零横向溢出、活体流式回合落库无误并已清理临时实例

**验证命令：**
- `pnpm vitest run packages/web/test`
- `node scripts/check-invariants.mjs && pnpm run typecheck && pnpm exec biome check packages/`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`

规格：`.scratch/ux-bookstage/spec.md`

## Comments
认领：2026-12-09 开始实施阶段一（统一弹栈 + 主舞台顶栏/输入台/划词/正文净化）。
完成：2026-12-09 完成阶段一全部实现、6 项专项单测（前端 86 文件 538/538 全绿）、体积预算与 `verify-dramaticer` 双视口实机验收（捕获并修复桌面端 `← 书架`/`第 N 楼 ▾`/`＋` 遗留隐藏与 `TurnConfigPopover` 长人设裁切）。
