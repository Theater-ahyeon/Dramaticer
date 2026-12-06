# 05：`UI_UX_AUDIT.md` P2 视觉打磨、`GLOSSARY.md` 全站一致性与 M5 全量门禁验收

**What to build:** 落地 `docs/synthesis/02_architecture_v2_spec.md` §4 `P2` 第 ④ 项：解决 `UI_UX_AUDIT.md` 全部未关闭 `P2` 视觉与体验打磨项（核验 `P2-11` 并修复其余 13 项），完成 `P2` 全部新页面的 `GLOSSARY.md` 命名一致核对、守住首屏体积与 WCAG AA 护栏，并跑通 M5 全部静态门禁与 E2E 回归（严禁修改或提交 `UI_UX_AUDIT.md`）：
1. **修复 `UI_UX_AUDIT.md` 全部 P2 视觉与交互细节项（`packages/web/src/v4/`、`packages/visual-stage` Web 视图）**：
   - `P2-1`（`v4.css:1333-1354`）：统一桌面对话流左边缘（取消 `.prose` 居中偏移使其左缘与玩家楼层/操作行对齐，保留可读限宽并取消对话流不必要的段首 `text-indent: 2em`）；
   - `P2-2`（`Dock.tsx:381-383, 419-452`）：停靠栏「上下文」总量补充中文量纲/预算占比（如 `占预算 X%` / 中文单位，一级界面仍遵守 0 英文 `token`），分类条与图例显示百分比；
   - `P2-3`（`MemoryLedgerTabs.tsx:32-36`）：将记忆概要从 `<pre className="situation">` 改为结构化行/散文渲染，消除 `- ` markdown 列表符杂讯；
   - `P2-4`（`v4.css:786-794`）：为 `.subtabs` / `.tabs` 横向溢出增加边缘渐变遮罩或可视滑动提示；
   - `P2-5`（`MemoryLedgerTabs.tsx:37-146` & `v4.css`）：移动端（`<= 760px`）台账从四列硬挤表格切换为卡片式排版（所有者+项目、当前值、可折叠最后变化），避免高行与碎换行；
   - `P2-6`（`GlobalSettings.tsx:47-95` & `NovelAiTemplate.tsx:68-79`）：全局设置向导卡改限宽居中或双栏布局消除右半死白；NovelAI 模板复选框与标签改为左对齐紧邻配对；
   - `P2-7`（视觉设置中对应 `ImageSettings.tsx:263-272` 导入 workflow 控件）：替换原生英文 `<input type="file">` 为隐藏 input + 中文自绘 `.btn` 与已选文件名提示；
   - `P2-8`（`Prefs.tsx:143-170` & `GlobalSettings.tsx:116-131`）：设置页 `.subtabs` 粘顶定位，将全局「外观」调整至全局设置显眼高位；
   - `P2-9`（`v4.css:568-573` & `Shell.tsx:379-388`）：移动端底栏文字提至 `>= 11.5px`，为 `⋯` 按钮补全可见「工具」标签；
   - `P2-10`（`v4.css:2090-2109` & `Play.tsx:179-185`）：去除 `.dockclose::before` 伪装拖拽抓手的外观，改为语义明确的「收起 ×」关闭按钮；
   - `P2-11`（`ui.tsx:73-120`）：核验既有 `TOAST_UNDO_MS = 6000` 与悬停/聚焦暂停倒计时实现并补齐回归断言（不引入多余改动）；
   - `P2-12`（`v4.css:411, 564` & `Shell.tsx:342`）：移除 `.navs .ind` 硬编码 `100% / 7` 与 `66px` 步进，改为 `--nav-count` CSS 变量或项内高亮；
   - `P2-13`（`PlayComposer.tsx` & `usePlaySession.ts`）：生成中无菜单/抽屉打开时按 `Escape`（或 `Ctrl+.`）触发 `abort.current?.abort()` 中断生成，并在「停下」按钮旁标注快捷键提示；
   - `P2-14`（`Direction.tsx:84-101, 250-340`）：空剧情约束时合并收起为「添加剧情约束」切换入口，内容为空时隐藏禁用的「锁定」chip。
2. **`GLOSSARY.md` 全站命名审查、体积预算与 M5 全量自动化门禁验收**：
   - 对 `canon`、`visual-stage`、`StageMode`、TTS、`worldsmith` 及全部 P2 修改界面进行 `GLOSSARY.md` 命名一致审查（一级界面 0 英文 schema 键、`G7`）；
   - 运行 `node packages/web/scripts/budget.mjs --dist packages/web/dist` 确认首屏 JS `<= 200 KB` gzip、CSS `<= 40 KB` gzip、字体 `0` 个；
   - 更新/扩充 `packages/web/e2e/v4-polish.spec.ts` / `v4-a11y.spec.ts`（桌面 `1440×900` 与移动 `390×844`）覆盖 P2 关键修复与 WCAG AA，并跑通全量 `pnpm check`（`G1=0`、`G2=0`、`G9=0`、`G10=0`、`G3–G8` 全达标）与全量 `pnpm e2e`。

**Blocked by:** 02, 03, 04

**Status:** done

- [x] `UI_UX_AUDIT.md` 13 项未关 P2（`P2-1`…`P2-10`、`P2-12`…`P2-14`）全部修复，且验证 `P2-11`（`TOAST_UNDO_MS = 6000` + 悬停/聚焦暂停）工作正常
- [x] 全站（含 `visual-stage`、舞台模式/TTS、`worldsmith`、`canon`）界面文案符合 `GLOSSARY.md`，一级界面英文 schema 键 = 0
- [x] `node packages/web/scripts/budget.mjs --dist packages/web/dist` 通过（首屏 JS `<= 200 KB` gzip、CSS `<= 40 KB` gzip、0 打包字体）
- [x] 全量 `pnpm check`（`invariants` `G1=0`/`G2=0`/`G9=0`/`G10=0`、`typecheck`、`lint`、全部 `unit` 单测）与全量 Playwright `pnpm e2e`（含 `v4-a11y.spec.ts`、`v4-polish.spec.ts` 及新增 P2 断言）全部通过
- [x] 根目录 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 保持未修改且未跟踪

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm e2e`

规格：`.scratch/p2-stage-studio/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §3(`G1–G10`)、§4(`P2` ④)；审计基线：`UI_UX_AUDIT.md`（只读）

## Comments
完成：2026-12-05 完成 `UI_UX_AUDIT.md` P2-1..P2-14 视觉打磨与回归验证（含 `P2-11` `TOAST_UNDO_MS = 6000` + 悬停/聚焦暂停），完成 `canon`/`visual-stage`/舞台模式/TTS/`worldsmith` 全站 `GLOSSARY.md` 与 G7 一级界面中文化清理；`budget.mjs` 通过（首屏 JS `159.1/200 KB`、CSS `21.2/40 KB` gzip、0 字体），`pnpm check`（357/357 单测文件 / 2924 passed，`G1=0`/`G2=0`/`G9=0`/`G10=0`）与 `pnpm e2e`（165 passed / 3 skipped）全绿，根目录 `*_AUDIT.md` 保持未修改且未跟踪。
