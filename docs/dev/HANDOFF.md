# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-13（**Wave 0–3 100x 产品化交付 + Gate 1/Gate 2 审查与修复全绿收口**）：
  - **核心后端与兼容底座（ADR-0179）**：落地故事级原子物理删除（`story_purge_guard` + v109 触发器，单楼 I4/G6 严格不可变）、`POST /api/stories/:id/nodes/:nodeId/retract` 尾楼撤回、ST `.tar.gz`/`.tgz` 备份安全导入（`archive-tar.ts` 防路径穿越/软硬链/Gzip 炸弹）、`st-helper-host` 42 项白名单能力与 `compat-adapters.ts` 编辑叠加修复，以及 `diagnostics-compat-tier` 三层体检与 Cordis 档位热切换。
  - **新壳默认化与 Wave 0–3 全功能（`packages/web`）**：新壳 `?ui=next` 成为默认入口并清退旧壳；完成 0-LLM 第 0 楼本地预览/引导向导、实时流式思考/附件/候选切换与真沙箱停靠、顶栏聚合胶囊与快捷指令、可写台账锁（CAS 409）/舞台 HUD/Codex 悬浮卡/Prompt 检视补注、500 楼虚拟滚动 + 时空树 DAG 编辑器（SSE 后台重提取/中止/支线对比）、局域网配对与阅读主题包，以及 4 项零负担按需模块（`native.canon` / `visual-stage` / `living-world` / `mcp`）。
  - **跨端发行与 Gate 2 复核修复**：修复移动端顶栏胶囊浮层即时卸载、`hasCardFrontend` 热切换实时响应、`NextMobileFloorSheet`/彻底删除弹窗 Android 返回键 `useOverlay` 注册、`applyThemePack("default")` DOM 还原、DAG 内联 `切支线` 头指针刷新与 `w3-m2` 真实按钮断言；同步修复 `sidecar.rs` 跨平台 `runtime/` 路径解析、`tauri.conf.json`/`package-desktop.mjs`/`release.yml` 更新器签名边界与 `--updater` 注入、`main.rs` `PageLoadEvent::Finished` 启动带入文件注入及移除未登记 `serde_json`（I3）。
  - **Gate 1 + Gate 2 实测全绿**：`pnpm run invariants`（`check-invariants: ok`）、`pnpm run typecheck`、`pnpm exec biome check packages/ scripts/ .agents/ apps/`（1,730 文件 0 错）、`cargo check --offline --locked` 与 `cargo test --offline`（16/16）、`web build` + `budget.mjs`（首屏 JS 114.9/200 KB、Play 39.2/55 KB）、重点 Vitest 7 套 36/36 及 Playwright E2E（15 passed, 3 skipped）全部通过。

## 下一步
- 由人类决定是否清理/提交根目录历史未跟踪审计文件（`ARCH_AUDIT.md`、`FEATURE_AUDIT.md`、`UI_UX_AUDIT.md` 等），并按需触发 `release.yml` 或真机 Android WebView/Desktop 安装包实测验收。

## 眼下要注意
- 本地 Biome 校验继续使用 `pnpm exec biome check packages/ scripts/ .agents/ apps/`；沙箱内执行 `cargo test` 若 OS 临时目录受限，已由 `sidecar.rs`/`prefs.rs`/`safe_mode.rs` 回退至 `apps/desktop/target/test-tmp`。
- 根目录未跟踪文件与同级目录均未越界修改；`tauri-plugin-updater` 需待配置真实发布公钥与签名密钥后由 `package-desktop.mjs --updater` 启用。
