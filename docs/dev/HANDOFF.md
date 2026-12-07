# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-07（**Waves 6–12 全栈演进、提示词缓存优化与封版发布合流**，基于 `ccd6ae10`）：
  - **重度酒馆卡兼容与主干 P0 根治（Waves 6–7）**：补齐 `jquery-shim.js` 属性构造/父窗归一/`.toArray()`/`toastr` 回调、间接 `ident.top`/`ident.parent` 与 Lodash 父窗重定向、`Mvu.events`/`loadWorldInfo`/`POPUP_TYPE`/双参 `replaceScriptButtons`/`#chat` 显影及 `img-src`/`media-src`/`worker-src blob:`（严守 G10/I18）；建立 `llm_usage_events` 主账本修复用量全零；补齐 `enable_thinking: false` 透传回退、原著同块别名校验/宽松裁剪、创世工坊与助手顶栏及 BP1–BP3 可视化；根治 `.dramaticer.zip` Trace 与 `opening_packs`/`opening_candidates` 分叉/导出 500、停用世界书保留、ST `.jsonl` OOC 保真与书架单次聚合/置顶标签/批量导入。
  - **原生体验跃迁与性能降熵（Waves 8–11）**：记忆 `?floor=` 直跳、零依赖 SVG 关系图谱与秘密获知途径；原著别名整段检索、文风示范摘录、划选配图与舞台快捷换装；0-LLM 正则测试器与首行缩进；Desktop 托盘关闭偏好、Android 系统分享接卡、老存档 `.jsonl` 一键补建记忆（守 I11）；跨故事 `Ctrl+K` FTS5 检索与「同世界开新局」；双向 ST `.png`/`.charx` 角色卡导出；随行朗读迷你条 + 整楼自动连播、预设库参数微调与双预设对比；Migration v100 索引、消除 `GET /floors` N+1 SQL 与高风险自动本地安全点；`packages/core/src` 类型逃逸归零（`escapes: {}`），新增 G3 600 行与裸 `createObjectURL` AST 门禁，内聚拆解 5 处巨型文件（`PlayFloorList.tsx` 2,932 → 1,400 行），CSS 单包瘦身至 31.0 / 40 KB gzip。
  - **提示词缓存命中率优化（Wave 12，`ccd6ae10`）**：重构 `scene-log-job.ts` / `gap-pass.ts` 纯静态 system + 步进锚点窗口 + 冷热分离与 `BP1`/`BP3`；故事低频段迁回 `coldPrefix`；降级布局保留 `breakFloor - 1` 断点且防 `atDepth` system 上提；助手链路显式断点、OpenAI 兼容 `prompt_cache_key` 自动降级回退与用量页 `steadyCacheHitRate`；真实 10 轮对照实测总命中 `77.66%`（稳态 `78.73%`，较基线 `70.8%` 提升 +7.93 pp）、`writer 85.65%`、`settler 65.58%`（稳态 `67.63%`）、`planner 98.56%`，场记 `10/10` 有效产出且 `27/27` 引文全验。
  - **门禁与双端 E2E**：7 组 24 条 E2E 回归及共享库置顶污染已全清（`5fd311c9`），全仓 `pnpm check`、双端 E2E、重度卡真点击与 4 端发布包封版完成。

## 下一步
- 由 `@verifier` 完成最终三端打包产物冒烟验收，随后刷新 GitHub Release `v0.1.0` 并无损同步本机运行目录（不触碰私有数据目录）。

## 眼下要注意
- 根目录未跟踪 `*_AUDIT.md`、`AGENTS.md` 本地修改与 `dist-release/` 保持不入库；私有目录与个人数据严禁进入仓库、日志或测试夹具（I2）。
