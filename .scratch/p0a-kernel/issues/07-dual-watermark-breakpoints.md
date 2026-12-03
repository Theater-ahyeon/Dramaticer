# 07：P0-a2 双水位块状滚动预热（含路径哈希）+ 多级缓存断点

**What to build:** 在 `p0a-kernel/05` 缓存主干稳定之后，落地高命中率的长程历史滚动与显式多级缓存断点：
1. **双水位块状滚动预热机制**：
   - 为历史窗口设定按 token 计算的软上限 `H_max`（可配置，默认 24k–32k tokens）与三级水位：
     - **预热水位（70%–75% `H_max`）**：后台提前生成最旧 30%–40% 楼层的章摘要，暂存为 `pending_chapter_archive`，**强制绑定 `(start_node_id, end_node_id, ancestor_path_hash)`**（暂不注入 `CompiledTurnIR`）；
     - **滚动水位（85%–90% `H_max`）**：前台同步做 O(1) `ancestor_path_hash` 校验——匹配则原子切换（同时丢弃旧块 + 转正 `pending_chapter_archive` 进入 `chapterArchives`，确保真正只触发 1 次前缀重建）；若期间发生编辑/swipe/切分支导致哈希失配，直接丢弃废摘要并重新预热或走硬顶兜底，严禁脏转正；
     - **硬顶兜底（95% `H_max`）**：若 `pending` 仍失败/未就绪，只截断旧块不插摘要，待下一滚动周期合并，绝不在窗口中途插队二次破缓存。
   - 重算旧档案时以新版本追加，不原地篡改已冻结冷前缀段落。
2. **多级缓存断点与双口径指标**：
   - 在支持的渠道适配器（Anthropic / Gemini）上为 `CompiledTurnIR` 标注三级显式缓存断点：BP1（`coldPrefix` 末）、BP2（`chapterArchives` 末）、BP3（`historyBlocks` 末），不支持显式断点的 OpenAI 兼容渠道保持零侵入；
   - Trace 与检视器拆分统计并展示两项独立缓存口径：**前缀字节稳定率**（框架可控指标，目标 ≥ 95%）与**实测 `cached_tokens` 命中率**（反映真实渠道 TTL 衰减）。

**Blocked by:** p0a-kernel/05

**Status:** done

- [x] 合成长对话达到 70%–75% `H_max` 时自动触发后台预热生成 `pending_chapter_archive`（绑定 `start_node_id` / `end_node_id` / `ancestor_path_hash`），此时冷前缀字节不变
- [x] 达到 85%–90% `H_max` 且路径哈希匹配时，同步原子切换（弃旧块 + 转正摘要），整个滚动周期仅发生 1 次前缀变动，连续 25 轮前缀字节稳定率 ≥ 95%
- [x] 70%–85% 之间对历史楼层执行编辑、swipe 或切分支时，`ancestor_path_hash` 校验 100% 拒绝脏转正并丢弃旧 `pending`
- [x] 95% 硬顶且 `pending` 未就绪时仅截断旧块不插队，后续摘要到达不中途篡改冷前缀
- [x] 支持显式断点的渠道请求正确携带 BP1/BP2/BP3 标记；Trace 同时记录「前缀字节稳定率」与「实测 `cached_tokens` 命中率」两项口径
- [x] `pnpm check` 与相关 `pnpm e2e` 全绿通过

规格：`.scratch/p0a-kernel/spec.md`；总案：`docs/synthesis/02_architecture_v2_spec.md` §2.3、§4(P0-a2)

## Comments
完成：2026-12-03 落地基于 `ancestor_path_hash` 的双水位块状滚动预热（70%–75% 预热 / 85%–90% 同步 UoW 原子切换 / 95% 硬顶截断不插队 / 新版本追加重算）、纯 JS 视图哈希消除 `node:crypto` Vite 告警、`"anthropic-messages"` 与 Anthropic/Gemini 三级缓存断点（BP1/BP2/BP3）及 `promptTokens` 修复，以及 Trace / explain / protocol / routes-next / Inspector / director-view 双口径缓存指标；`pnpm check`、`server`/`web` 构建、`budget.mjs` 与相关 E2E 全绿通过。
