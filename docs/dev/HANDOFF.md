# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-07（**Waves 13–18 夜间全栈演进、双仓零超千行降熵与 07:00 CST 封版合流**，基于 `3f4f39ed`）：
  - **Wave 13（Web 自托管加固 + 缓存观测台 + 示例故事 + 双视口 UX 10 项收口，`65bbd66e`）**：持久化 SHA-256 会话（30 天 TTL + `:memory:` 降级）与 `POST /api/logout`、`/api/login` IP 滑窗 429 冷却、`--trust-proxy` 反代 `Secure` Cookie 与同源校验、`docs/SELF_HOSTING.md`；上线 `GET /api/stories/:id/cache-history`、`byDay` 缓存口径与零依赖 `CacheSparkline.tsx`；新增 0-LLM 合成原创 6 楼示例故事 `POST /api/stories/demo`；收口双视口 10 项 UX/移动/无障碍摩擦点。
  - **Wave 14（分支可视化对比 + 全局人设库互通 + 章节目录与暖纸阅读，`ad710c14`）**：`GET /api/stories/:id/branches/compare`（LCA + 台账 Diff）、`BranchTreeDrawer` SVG 轨线与千节点 ≤ 160 行窗口化 + `BranchCompareModal`；全局人设库、ST `personas.json` 双向互通与游玩页热切换主角人设；搜楼条「目录」快跳与跨刷新持久护眼「暖纸」底色。
  - **Wave 15（MVU 变量树 + 表情立绘自动联动 + 世界书批量管理，`5ba91b4c`）**：懒加载 `MvuTreePanel` 路径搜索、类型化编辑与字段/子树加解锁（全走 `editState` 网关守 I12/I16）；`visual-stage` 支持表情立绘 ZIP/多图导入并按角色 `mood` 自动联动；`POST /api/stories/:id/lore/batch` 与 `/lore` 多选栏单事务批量管理。
  - **Wave 16–17（7 大单体拆解 + CSS 瘦身 + 206 条双视口 E2E + 真实 LLM 3 轮活体与三端冒烟，`7d742b58`）**：拆解前端 4 大单体与服务端 3 大单体并精简 CSS；新增 `waves13-15-features.spec.ts`（14/14）锁定全量 206 条 E2E（203 passed / 3 skipped / 0 failed）；真实 LLM 3 轮活体验证 15 次调用缓存观测台全非零与三端隔离冒烟全 PASS。
  - **Wave 18（自托管退出闭环 + Zen 沉浸阅读 + 快捷键/统计弹窗 + 终极双仓清零，`3f4f39ed`）**：全局设置按鉴权门控接入「退出登录」闭环；游玩页接入 `data-zen="1"` 沉浸阅读、`ShortcutsDialog`（`?` 键带输入焦点拦截）与 0-LLM `StoryStatsDialog`；Nginx 反代模板补充 `$remote_addr` 防伪造首跳；拆解 `routes-memory.ts`（1,090→498L）、`Shell.tsx`（1,414→483L）、`NewStoryDialog.tsx`（1,208→650L），实现 **`packages/core/src/` 与 `packages/server/src/` 双双零 `>1,000L` 文件**，`gate-baseline.json` 缩至 89 项、`escapes: {}` 0 逃逸、G9 全零。

## 下一步
- 完成最终全量 `pnpm check`、`pnpm build`、`budget.mjs`、推送 `origin/main` 与四端重打，交由 `@verifier` 跑终验三端冒烟后刷新 GitHub Release `v0.1.0` 并无损增量同步本机运行目录。

## 眼下要注意
- 根目录未跟踪 `*_AUDIT.md`、`AGENTS.md` 本地修改与 `dist-release/` 保持不入库；私有目录与个人数据严禁进入仓库、日志或测试夹具（I2）。
