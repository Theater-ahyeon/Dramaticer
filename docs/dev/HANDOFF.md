# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-07（**Waves 13–16 全栈演进、工程降熵与 E2E 闭环合流**，基于 `fd233d7e`）：
  - **Wave 13（Web 自托管加固 + 缓存观测台 + 示例故事 + 双视口 UX 10 项收口，`65bbd66e`）**：新增 `session-store.ts`（SHA-256 哈希落盘 + 30 天 TTL + `:memory:` 自动降级）与 `POST /api/logout`、`/api/login` 客户端 IP 滑窗 429 冷却、`--trust-proxy` / `DRAMATICER_TRUST_PROXY` 严格反代 `Secure` Cookie 与同源校验，及 `docs/SELF_HOSTING.md`；上线 `GET /api/stories/:id/cache-history`、`byDay` 缓存口径与零依赖 `CacheSparkline.tsx`（用量卡与检视器均展示趋势与断缓存归因 Top 3）；新增 0-LLM 合成原创 6 楼示例故事 `POST /api/stories/demo`（预置实体关系、双候选、玩家锁台账、声明式舞台面板与隔离示范 Trace）；收口双视口 10 项 UX 问题（舞台吸顶激活态、390px 世界书标签零叠压、分支树固定顶栏、全屏抽屉隐藏底栏、引用块朗读对齐、命令面板去重与触控关闭、关系图谱圆环焦点态与窄屏适配）。
  - **Wave 14（分支可视化对比 + 全局人设库互通 + 章节目录与暖纸阅读，`ad710c14`）**：`GET /api/stories/:id/branches/compare` 计算 LCA 与台账 Diff，`BranchTreeDrawer` 升级紧凑 SVG 分叉轨线、千节点 ≤ 160 行窗口化与 `BranchCompareModal`；新增全局人设库、ST `personas.json` 双向导入导出与游玩页顶栏热切换主角人设（守 I4/I15/G10）；`PlaySearchBar` 新增「目录」场次快跳页签，`ReadingPrefsPopover` 新增护眼「暖纸」底色并跨刷新持久。
  - **Wave 15（MVU 变量树 + 表情立绘自动联动 + 世界书批量管理，`5ba91b4c`）**：懒加载 `MvuTreePanel` 支持路径检索、类型化编辑、字段/子树加解锁（全走 `editState` 网关守 I12/I16）；`visual-stage` 支持表情立绘 ZIP/多图批量导入并按角色 `mood` 自动匹配立绘；`POST /api/stories/:id/lore/batch` 与 `/lore` 多选栏支持单事务原子批量启停/常驻/删除（仅递增 1 次 `lore_revision`）。
  - **Wave 16（7 大单体拆解 + CSS 瘦身 + 206 条双视口 E2E 闭环 + 门禁向下锁紧，`fd233d7e`）**：拆解前端 4 大单体（`CanonBook` 2089→860L、`Library` 1777→869L、`PlayComposer` 1623→868L、`usePlaySession` 1592→≤600L）与服务端 3 大单体（`assistant`/`routes-stories`/`server` 全降 ≤600L），安全精简 CSS，新增 `waves13-15-features.spec.ts` 双视口 14/14 并锁定全量 206 条 E2E（203 passed / 3 skipped / 0 failed）；`gate-baseline.json` 向下锁紧（`packageLargeFiles` 95→91，`escapes: {}` 0 逃逸，G9 全零）。

## 下一步
- 完成全量 `pnpm check`、`pnpm build`、`budget.mjs`、推送 `origin/main` 与四端发布打包后，由 `@verifier` 执行合流后终验与三端真机/模拟器冒烟，随后刷新 GitHub Release `v0.1.0` 并无损同步本机运行目录。

## 眼下要注意
- 根目录未跟踪 `*_AUDIT.md`、`AGENTS.md` 本地修改与 `dist-release/` 保持不入库；私有目录与个人数据严禁进入仓库、日志或测试夹具（I2）。
