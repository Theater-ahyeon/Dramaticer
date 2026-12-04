# 05：迁移 `web/src/chat/`、删除平行 `helper-sandbox.ts` 与拆分 7 个 Web 巨型文件

**What to build:** 彻底迁出并消除历史过渡目录 `packages/web/src/chat/` 与平行冗余沙箱实现 `helper-sandbox.ts`，按内聚职责拆分 `packages/web/src/` 中全部 7 个 `>800` 行 TypeScript/TSX 巨型文件（守住首屏体积预算），并顺带清理 `P0-b` 遗留界面小项：
1. **迁出并删除 `packages/web/src/chat/`（15 个文件全量处置）**：
   - **删除平行冗余沙箱**：删除零生产调用方的 `packages/web/src/chat/helper-sandbox.ts` 连同其孤立测试 `packages/web/test/helper-sandbox.test.ts` 与 `packages/web/e2e/helper-sandbox.spec.ts`（真实宿主在 `packages/st-compat/src/st-helper-host/sandbox.ts`）；
   - **迁入 `packages/web/src/sandbox/`**：移动 `floor-sandbox.ts` 与 `sandbox.ts` 至 `packages/web/src/sandbox/`，同步更新 `components/chat/FloorFrame.tsx`、`components/chat/SandboxBlock.tsx`、`test/floor-sandbox.test.ts`、`test/sandbox.test.ts` 的导入路径；
   - **迁入 `packages/web/src/v4/`**：移动其余 12 个活跃模块（`blocks.ts`、`channels-form.ts`、`deep-turn.ts`、`director-view.ts`、`format.ts`、`image-form.ts`、`ledger-view.ts`、`push.ts`、`reroll.ts`、`run-timeline.ts`、`settings-form.ts`、`template-form.ts`）至 `packages/web/src/v4/`，同步更新 `v4/`、`assistant/`、`components/` 与 `test/` 的全部导入；
   - 验证 `packages/web/` 内零残留 `src/chat/` 或 `helper-sandbox` 引用后，彻底删除空的 `packages/web/src/chat/` 目录（保留 React 组件目录 `packages/web/src/components/chat/`）。
2. **内聚拆分 7 个 `>800` 行 Web TypeScript/TSX 巨型文件（目标单文件 `<= 600–800` 行，禁止 `FRAGMENT_RE`）**：
   - `packages/web/src/v4/Play.tsx`（~2,151 行）→ 拆为 `usePlaySession.ts`（SSE 流式与全部回合/分支操作 hook）、`PlayFloorList.tsx`（`#script` 楼层列表/批注/操作栏）、`PlayComposer.tsx`（输入台/推进菜单/元控制）、`PlayHeader.tsx`（标题菜单/分支选择/概览）与轻量路由编排壳 `Play.tsx`；
   - `packages/web/src/v4/Memory.tsx`（~1,746 行）→ 拆为 `MemoryCanonBoard.tsx`、`MemoryWikiPanel.tsx`、`MemoryLedgerTabs.tsx` 与轻量容器 `Memory.tsx`；
   - `packages/web/src/assistant/AssistantDrawer.tsx`（~1,484 行）→ 拆为 `AssistantReviewPanel.tsx`、`AssistantConversationList.tsx`、`AssistantChatPane.tsx` 与抽屉编排 `AssistantDrawer.tsx`；
   - `packages/web/src/api/client.ts`（~1,567 行）→ 抽取 `api/http.ts`（`ApiError`、`isCasConflictApiError`、通用请求/流式传输）及领域 API 模块（`api/canon.ts`、`api/images.ts`、`api/memory.ts`、`api/settings.ts`），`api/client.ts` 保留统一公开 `ApiClient` 门面并由 `api/index.ts` 导出；
   - `packages/web/src/v4/AdvancedSettings.tsx`（~1,260 行）→ 拆为 `AdvancedModelForm.tsx`、`AdvancedImageSection.tsx`、`AdvancedTemplateSection.tsx` 与容器 `AdvancedSettings.tsx`；
   - `packages/web/src/v4/VisualProfileEditor.tsx`（~1,154 行）→ 拆为 `VisualProfileList.tsx`、`VisualOutfitList.tsx`、`VisualTagLibrary.tsx` 与容器 `VisualProfileEditor.tsx`；
   - `packages/web/src/v4/CanonBook.tsx`（~947 行）→ 拆为 `CanonCompilationView.tsx` 与 `CanonBook.tsx`；
   - 注：`v4/v4.css` 与 `v4/panels.css` 须保持 `test/design-tokens.test.ts` 与体积预算兼容（不破坏 tokens 检测）。
3. **顺带清理 `P0-b` 遗留工程小项**：
   - `packages/web/src/v4/v4.css` 补齐 `.metahint` 样式规则（配合 `Play.tsx` 故事级写法作用域提示）；
   - `usePlaySession.ts` / `Play.tsx` 落地 `confirmedModeRef` 追踪已确认写法，解决双连失败后的写法展示回退；
   - `packages/server/src/routes-setup.ts` 将 `rememberWritingMode` 移至写入校验通过之后执行；
   - `packages/web/src/v4/ui.tsx` 的 `ToastProvider` 在同文案再次提示时保留 `#focused` / `#hovered` 暂停态。
4. **首屏体积与单测验证**：
   - 验证 `node packages/web/scripts/budget.mjs --dist packages/web/dist` 满足首屏 JS `<= 200 KB` gzip、CSS `<= 40 KB` gzip、字体 `0` 个；验证全部 Web 单测与相关 E2E 通过。

**Blocked by:** 01

**Status:** done

- [x] `packages/web/src/chat/helper-sandbox.ts`、`test/helper-sandbox.test.ts`、`e2e/helper-sandbox.spec.ts` 已删除
- [x] `floor-sandbox.ts` 与 `sandbox.ts` 已迁至 `packages/web/src/sandbox/`，其余 12 个模块已迁至 `packages/web/src/v4/`，空 `packages/web/src/chat/` 目录已移除且全仓无遗留引用
- [x] 7 个 Web TS/TSX 巨型文件全部完成内聚拆分，每个 `.ts`/`.tsx` 文件 `<= 800` 行（绝大部分 `<= 600` 行），无 `FRAGMENT_RE` 命名
- [x] `P0-b` 4 项小修（`.metahint`、`confirmedModeRef`、`rememberWritingMode` 后置、`ToastProvider` 同文案保留态）全部落地
- [x] `packages/web` 体积预算（JS `<= 200 KB` gzip、CSS `<= 40 KB` gzip、字体 `0` 个）、Web 单测与 `pnpm check` 全绿通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `git grep -n -E "(chat/|helper-sandbox)" -- packages/web/src/ packages/web/test/ packages/web/e2e/`
- `node -e 'const fs=require("fs"),p=require("path");function w(d,o=[]){for(const e of fs.readdirSync(d,{withFileTypes:true})){const x=p.join(d,e.name);if(e.isDirectory())w(x,o);else if(/\.tsx?$/.test(e.name))o.push(x)}return o}for(const f of w("packages/web/src")){const t=fs.readFileSync(f,"utf8");const n=t===""?0:t.split("\n").length-(t.endsWith("\n")?1:0);if(n>800)console.error("OVER_800:",n,f)}'`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm --filter @dramaticer/web exec vitest run`

规格：`.scratch/p1a-decouple/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §0.2、§3(G3)、§4(`P1-a` ②)

## Comments
- 完成：2026-12-04 并行验证波一致通过（reviewer APPROVE / challenger CONFIRM / auditor CLEAN），已迁出并删除 web/src/chat/ 与平行 helper-sandbox，完成全部 8 个 >800 行 Web 文件内聚拆分（<=762 行）与 P0-b 4 项修复，首屏 JS 128.9 KB / CSS 17.5 KB、pnpm check 与 36 个相关 Playwright E2E 全绿。
