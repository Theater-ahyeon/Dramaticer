# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-05（`p2-stage-studio/03`，`feat(p2-stage-studio/03)`）：
  - **`v96` `background_assets` 与舞台模式**：在 `migrations-v2.ts` 新增 `v96` `background_assets`（`STRICT` + 同故事约束 Trigger，保留 `nodes_immutable`/`nodes_no_delete`，纳入轻/全量备份与 `.dramaticer.zip` 编解码）；在 `@dramaticer/protocol` 导出舞台与 TTS 契约（`G9 = 0`）；在 `@dramaticer/visual-stage` 实现 `buildStageModeStateView` 与 `illustration_stage_background`（`exempt_illustration` 间隙任务），`CompiledTurnIR` 保持 0 token 增量且仅暴露 `surfaceAttitude` 等公开态势。
  - **可选逐段点击多声线 TTS 与安全防护**：在 `native.visual-stage` 下新增默认关闭的 TTS 配置与确定性段落归因器（与 `FloorProse.tsx` 块过滤 1:1 对齐）；支持浏览器 `speechSynthesis` 与防 SSRF 服务端代理（阻断混淆环回、`serverPort` 自端口、私网 CIDR、重定向与 DNS 重绑定；`.dramaticer.zip` 导入强制重置开关与凭据引用）。
  - **懒加载 Web 界面与全量验收**：`StageModeView`、`TtsSettingsSection`、`tts-player` 独立懒加载分块上线（纸墨风格与 `GLOSSARY.md` 中文文案，`.tts-p-btn` 位于段落外保持划词改写偏移无损）；`pnpm build`、`budget.mjs`（157.3/200 KB JS、19.2/40 KB CSS、0 字体）、`pnpm check`（353/353、2906 passed、7 skipped、`G1=0`/`G2=0`/`G9=0`/`G10=0`）与 `e2e/v5-stage-mode-tts.spec.ts`（8/8）全绿，Verification Wave 审校通过。

## 下一步
1. **领取 `p2-stage-studio/04`（`04-worldsmith-studio-audience-skills`，`Blocked by: 01` 已解除）**：落地 `SKILL.md` 的 `audience: writer | auditor | both` 与 `bannedWords` 零泄露隔离（`I7`），并在应用层实现对话式创世工坊 `worldsmith`（原子写入 `world-codex` / 导出 `.dramaticer.zip`）。

## 眼下要注意
- **架构与门禁基线**：数据库当前 `v96`（`v76–v81` 原著 DDL 保留在 `core/src/store/migrations*.ts` 维持 `G7` 前向兼容）；全仓 `>1000` 行豁免已清零；`G1=0`、`G2=0`、`G9=0`、`G10=0` 持续锁定。
- **严守不变量与红线（I1–I18）**：`packages/core` 零 ST 概念且零工作区跨包依赖、`src/` 零 `canon`/`images` 领域引用；`packages/canon` 与 `packages/visual-stage` 严禁依赖 `@dramaticer/st-compat` 与 `@dramaticer/server`；严禁修改或删除 `nodes.raw`；严禁全仓沙箱出现 `allow-same-origin`。
- **仓库卫生**：根目录未跟踪的 `ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 严禁提交；每次 `git add` 显式列文件或使用 `git add -u` 加显式新文件，切勿 `git add -A`。
