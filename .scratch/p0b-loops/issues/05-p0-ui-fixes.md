# 05：`UI_UX_AUDIT` P0-1（实验写法可达 + 作用域明示）与 P0-2（走向删除确认与撤销）

**What to build:** 修复 `UI_UX_AUDIT` 中标注的 2 项 P0 级交互阻断缺陷，清理静默吞错与错误类型强转，保持 I6/G8 手动切换边界：
1. **P0-1：故事页实验写法可达、故事作用域明示与去强转（`packages/web/src/v4/Play.tsx`、`packages/web/src/v4/Prefs.tsx`、`packages/web/src/v4/AdvancedSettings.tsx`、`packages/protocol` / `packages/core` 必要类型、同步更新 `packages/web/e2e/v5-direction.spec.ts`）**：
   - 修复 `Play.tsx:2000-2019`：默认 `mode === "fast"` 时不再隐藏 `plan`/`deep`，始终渲染全部 3 个可选项：`快速`（`fast`）、`规划（实验）`（`plan`）、`深度（实验）`（`deep`）；
   - 在 `.metagroup`（写法与开关区）增加清晰作用域提示文案（如 `本故事固定写法，仅手动切换`），并对齐 `Prefs.tsx:602-606` 与 `AdvancedSettings.tsx:1252` 的文案说明，消除互相矛盾；
   - 修复 `Play.tsx:1056-1059` `changeMode` 与 `:828` `send`：放宽 `StorySettingsUpdate.turnMode` / `TurnRequest.mode` 类型到 `TurnMode | "plan"` 以移除 `as "fast"` 类型强转；`changeMode` 改为 `async`，`await api.updateSettings(storyId, { turnMode: value })`，失败时回滚本地 `mode` 并通过 `toast(errorText(error))` 显式报错（移除 `.catch(() => {})`）；
   - **I6 / G8 守则**：仅在用户显式点击切换的 `onChange` 处理器中调用 `updateSettings(..., { turnMode })`，绝不在加载/初始化/后台分支中自动写入 `turnMode`；
   - 同步更新 `packages/web/e2e/v5-direction.spec.ts:220-227`（原断言隐藏实验选项，随 P0-1 修复更新为验证 3 个选项均可见且可切换）。
2. **P0-2：剧情走向删除二次确认、视觉区分与 6 秒撤销轻提示（`packages/web/src/v4/Direction.tsx`、`packages/web/src/v4/ui.tsx`、`packages/web/src/v4/v4.css`）**：
   - 在 `Direction.tsx:28-98`（`WantRow`）视觉区分可逆的「完成」（`item.kind === "line"`，普通幽灵按钮）与不可逆删除（「删除」，带危险警示样式 `danger`）；
   - 为删除操作增加内联两步确认状态（首次点击「删除」展开「确认删除 / 取消」，`Escape` 或失焦取消），彻底消除 `Direction.tsx:258` 一键直接删除风险；
   - 在 `ui.tsx:72-102`（`ToastProvider`）将含 `undo` 回调的轻提示自动关闭时长由 `3800` ms 延长至 `6000` ms，并支持鼠标悬停或键盘聚焦时暂停倒计时。
3. **G3 / 体积预算守则**：保持 `Play.tsx`（2156 行）不膨胀、不引入 `"token"` 或英文内部 schema 键（G7），并验证 `budget.mjs` 过线。

**Blocked by:** 04

**Status:** done

- [x] `Play.tsx` 默认 `fast` 状态下可直接切换「快速 / 规划（实验）/ 深度（实验）」，且明确标注故事级手动作用域
- [x] 移除 `Play.tsx` `as "fast"` 强转与 `.catch(() => {})` 吞错；切换设置失败时正确回滚 `mode` 并弹窗提示；保持 I6/G8 零自动写入 `turnMode`
- [x] `Prefs.tsx` 与 `AdvancedSettings.tsx` 写法切换说明文案一致无冲突；`v5-direction.spec.ts` 同步更新并通过
- [x] `Direction.tsx` 「完成」与「删除」具备明确视觉区分（`danger`）与内联两步确认（「确认删除 / 取消」）；`ToastProvider` 带撤销轻提示停留 6000 ms 且支持悬停/聚焦暂停
- [x] `pnpm check`、Web 单测、体积预算（`<= 200 KB` JS / `<= 40 KB` CSS）及 `v5-direction.spec.ts`、`v4-story.spec.ts` 通过

**验证命令（使用 `C:\Program Files\PowerShell\7\pwsh.exe`）：**
- `pnpm check`
- `pnpm --filter @dramaticer/web exec vitest run`
- `pnpm --filter @dramaticer/web build; node packages/web/scripts/budget.mjs --dist packages/web/dist`
- `pnpm --filter @dramaticer/web exec playwright test e2e/v5-direction.spec.ts e2e/v4-story.spec.ts`

规格：`.scratch/p0b-loops/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.5、§3(I6/G7/G8)、§4(`P0-b`)；`UI_UX_AUDIT` P0-1 / P0-2

## Comments
完成：2026-12-04 完成 UI_UX_AUDIT P0-1（故事页实验写法可达、故事作用域明示与去强转/回滚提示）与 P0-2（剧情走向删除危险区分+两步确认及 6s 悬停/聚焦暂停撤销轻提示），Gate 05 通过。
