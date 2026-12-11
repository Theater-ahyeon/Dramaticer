# 工单总览

> 规格与工单的约定见 `docs/agents/issue-tracker.md`。命名见仓库根目录 `GLOSSARY.md`。设计见 `docs/DESIGN.md` 与 `docs/synthesis/02_architecture_v2_spec.md`（架构与门禁以后者为准）。
> 一张工单是一条能独立验证的完整功能切片。按下面的顺序取第一张 `Status: ready-for-agent` 且依赖都已 `done` 的工单。
> **先核对现状**：W1–W7 阶段已经实现了自动记录、剧情线、大纲、分类导入等底座，工单里与之重合的部分直接复用。

## 推荐顺序

> 2026-12-09 起：按人类确认的 Book-Stage 交互重塑方案执行 `ux-bookstage` 01–04（优先级高于历史归档工单）。

ux-1. **阶段一 · 统一弹栈与主舞台瘦身**：`ux-bookstage/01`（**已完成**）
ux-2. **阶段二 · SideStage 单右屉与世界/导演/分支合流**：`ux-bookstage/02`（**已完成**）
ux-3. **阶段三 · 配置 5 层→2 层收口与极简外壳**：`ux-bookstage/03`（**已完成**）
ux-4. **阶段四 · 零阻力首 60 秒与移动端 Sheet 精修**：`ux-bookstage/04`（**已完成**）

> 2026-12-04 起：按冻结总案 `docs/synthesis/02_architecture_v2_spec.md`（v4.0 Cordis 微内核与插件生态终版）与 `docs/agents/governance.md` 执行。下面演进架构工单优先于旧顺序；v5 及更早工单（除暂缓的 `refactor/07`）均已完成。

arch-1. **P0-a 内核止血与门禁**：`p0a-kernel` 01–07（**已全部完成**）
arch-2. **P0-b 底线闭环**：`p0b-loops` 01–06（**已全部完成**）
arch-3. **P1-a 架构解耦与后台韧性**：`p1a-decouple` 01–07（**已全部完成**）
arch-4. **P1-b Cordis 收敛、双速记忆与插件生态**：`p1b-converge` 01–08（v4.0，**已全部完成**）
arch-5. **P2 垂类包解耦与打包 Spike**：`p2-stage-studio` `01–06`（**已全部完成**）
arch-6. **P3 跨端发行、局域网配对与开放生态文档**：`p3-dist` `01–05`（**已全部完成**，方案 C Tauri v2 桌面版 + 方案 A 绿色便携版 + 局域网配对 + Docker + 开放生态文档全量验收通过）

> 2026-11-20 起：按 `docs/proposals/v5.md`（人类已确认）执行。下面 v5 的顺序优先于旧顺序；旧功能已全部完成。

v5-1. M-A 骨架：`ui-v2` 01–05
v5-2. M-B 记忆：`memory-v5` 01–05、`direction-v5` 01–02
v5-3. M-C 原著：`canon` 01–06
v5-4. M-D 呈现：`card-ui` 01–02、`image-v2` 01–04
v5-5. M-E 收尾：`ui-v2` 06（全站文案清洗）

> 2026-11-19 起：以 MVP 为先（`docs/DESIGN.md` §15.2）。先做 `refactor` 01–04，再做 05–08。下面 1–8 的旧功能已全部完成。

0. `refactor`：01–04 是 MVP 收口；05–08 是 MVP 之后的工程整理。
0. `ui-lite`：轻量、美观的前端（人类 2026-11-19 要求）——01–06 已全部完成（2026-11-19）。
1. `director-yield`：改动小，直接修正已实现代码里干扰玩家的地方。
2. `ui` 01–02：外壳、书架、故事页，最先让人看到变化。
3. `memory`
4. `edit-everything`
5. `ui` 03–06
6. `writing-settings`
7. `ui` 07–08
8. `turn-modes`

## 功能与工单

### P0-a 内核红线止血、门禁棘轮与缓存主干（`p0a-kernel`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `p0a-kernel/01` | 自动化门禁棘轮脚手架（G1/G2/G3/G10，先立规矩） | 无 |
| `p0a-kernel/02` | 外科 L0 契约下沉 + 同步防 `async` `UnitOfWork` + 三核心表反转 | 01 |
| `p0a-kernel/03` | 数据库级 I4 双 Trigger + `nodes` CAS 乐观锁 + G6 门禁 | 02 |
| `p0a-kernel/04` | 玩家锁硬守卫 + `mvu.*` 写域隔离 + 后台字段全量覆写 + G5 门禁 | 02 |
| `p0a-kernel/05` | `CompiledTurnIR` 缓存主干 + 废 `request.rewrite` + 拆旁路 + G4 门禁 | 02 |
| `p0a-kernel/06` | I11 后台硬预算（含重试与豁免口径）+ I6 手动切换 + G8 门禁 | 03、04 |
| `p0a-kernel/07` | P0-a2：双水位块状滚动预热（含路径哈希）+ 多级缓存断点 | 05 |

### P0-b 底线闭环、数据安全网与 P0 界面修复（`p0b-loops`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `p0b-loops/01` | `swipeNode` 同楼候选切换（冷候选按需懒加载）与分支树导航 | 无 |
| `p0b-loops/02` | 统一 `/trace` + `dropped` 为单一「本轮上下文全文」视图（含一键再注入） | 01 |
| `p0b-loops/03` | Web 接通 `chat-import`/`chat-export`（含 `note_prompt` 与 `variables -> mvu.*`）与书架软归档恢复 | 02 |
| `p0b-loops/04` | 跨版本首次启动自动 `.sqlite.bak` 备份与旧库前向迁移 CI 测试（G6/G7） | 03 |
| `p0b-loops/05` | `UI_UX_AUDIT` P0-1（实验写法可达 + 作用域明示）与 P0-2（走向删除确认与撤销） | 04 |
| `p0b-loops/06` | G7 零命令行 Playwright E2E 全闭环验收（`p0b-loop.spec.ts`）与全量门禁 | 01、02、03、04、05 |

### P1-a 架构解耦、5 点总线与后台韧性（`p1a-decouple`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `p1a-decouple/01` | 完整 L0 契约下沉、`UnitOfWork` 唯一事务入口（G5）与 `store/` 零反引（`G2 = 0`） | 无 |
| `p1a-decouple/02` | 消除 Core 全部子域环、文件环与层序违例（`G1 = 0`，严守 R6） | 01 |
| `p1a-decouple/03` | Core 15 个超大文件内聚拆分（`canon.ts` 豁免）与 Tier A 废弃数据库表清理（`v88`） | 02 |
| `p1a-decouple/04` | 5 点核心扩展总线（`G10 = 0`）、三档安全模型（I18）与 `server` 7 文件解耦 `@dramaticer/st-compat` | 02 |
| `p1a-decouple/05` | 迁移 `web/src/chat/` 至 `sandbox/` & `v4/`、删除平行 `helper-sandbox.ts` 与拆分 7 个 Web 巨型文件 | 01 |
| `p1a-decouple/06` | Dock 后台健康状态灯、范围提交与共享祖先安全的 `Replay from Node`（`v89`）与连续失败横幅 | 01、04、05 |
| `p1a-decouple/07` | 离线 100 楼合成基线（`>=95%` 前缀稳定率）、`P1-a` 后台韧性 E2E 与全量门禁总验收 | 03、04、05、06 |

### P1-b 架构收敛、双速记忆与插件生态（`p1b-converge`，v4.0）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `p1b-converge/01` | Cordis 双作用域插件装配底座、4 套组合与旧壳清理（合入 `direction`/迁移 `gapPassEnabled`/删裸编辑器与 placebo/移出生图） | 无 |
| `p1b-converge/02` | 原生世界容器与多角色花名册 `native.world-codex`（`v90`、L0–L3 四级供给、正向认知建模、旧故事惰性回退） | 01 |
| `p1b-converge/03` | 三层单调缓存（`SceneAnchorBlock`、`hotSuffix <= 800t`、TTL）、双速 `native.memory-scene`、中文检索与台账全中文化 | 01、02 |
| `p1b-converge/04` | `native.narrative-craft`（IC/OOC 分离、I4 局部重写、切场、开局校准、写作拨盘）与 `native.living-world`（`规划`下沉实验插件） | 01、02、03 |
| `p1b-converge/05` | `native.stage-panel`（5 种零代码安全组件）、统一 Persona 库、SQLite 轻/全备份恢复、`.dramaticer.zip` 与 G9 门禁 | 01、02 |
| `p1b-converge/06` | `st-compat` 正交子插件解耦（`compat.st-importer` 含 `xiaobaix-tasks`、`compat.st-worldbook`、`compat.st-preset`、`compat.st-mvu`） | 01、02、04 |
| `p1b-converge/07` | `compat.st-card-sandbox`（Card-UI v2 一期：Portal 宿主、`/sandbox-assets/`、防 SSRF、`sandbox_storage` + `Proxy`、13 能力与三分组 CSP） | 01、05、06 |
| `p1b-converge/08` | `UI_UX_AUDIT` `P1-1`…`P1-10` 收口、500/1000 楼长程基准、三态热切换与 Card-UI 安全 E2E 及 v4.0 全量 `G1–G10` 总验收 | 01、02、03、04、05、06、07 |

### P2 垂类包解耦、多模态舞台、创世工坊与 P3 打包实测（`p2-stage-studio`，v4.0）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `p2-stage-studio/01` | L0 扩展总线最小拓宽（4 窄钩子 + `StoryPack`/`UnitOfWork` 端口）、注册 `native.canon` 并抽离独立工作区包 `packages/canon`（清零全仓 `>1000` 行文件豁免） | 无 |
| `p2-stage-studio/02` | 抽离独立工作区包 `packages/visual-stage`（`story_media` 保留在 `server`）、清理 `web/src/v4/` `@dramaticer/core` 直引、视觉 DNA `lockedFields` 与 NovelAI/ComfyUI 适配 | 01 |
| `p2-stage-studio/03` | `v96` `background_assets`、零主模型 Token 开销舞台模式（复用 `scene_review`）与默认关闭的可选逐段点击多声线朗读（TTS） | 02 |
| `p2-stage-studio/04` | 受众隔离 `SKILL.md`（`audience: writer \| auditor \| both` + `bannedWords` 0 泄露主写手）与应用层对话式创世工坊 `worldsmith`（原生输出 `world-codex`/`.dramaticer.zip`） | 01 |
| `p2-stage-studio/05` | `UI_UX_AUDIT` P2 全部视觉打磨、`GLOSSARY.md` 全站命名一致、首屏 `<= 200 KB` 预算与 M5 全量 `pnpm check`/`pnpm e2e`/`G1–G10` 验收 | 02、03、04 |
| `p2-stage-studio/06` | 隔离临时目录实测 4 套 P3 打包方案（`Node+node:sqlite` / `Electron` / `Tauri v2` / `Node SEA`），产出 `docs/dev/reports/p2-packaging-spike.md` 与 `HUMAN.md` 拍板入口（止步于 P3 前） | 05 |

### P3 跨端发行、局域网配对与开放生态文档（`p3-dist`，v4.0 / ADR-0172）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `p3-dist/01` | 修复 P3 打包阻塞项（`--port 0`、`vendor.ts` 扁平解析、PWA 清单）、统一生产运行时装配与方案 A 绿色便携包（内置 Node + Win32 托盘/Job Object） | 无 |
| `p3-dist/02` | 默认关闭且带单次时效 Token 配对的局域网访问（动态监听开关、暴力破解限流、设置页配对控制台与 `Login` 免密配对、安全单测与 E2E） | 01 |
| `p3-dist/03` | 方案 C 桌面壳 `apps/desktop/`（Tauri v2 + Node Sidecar + Windows Job Object + 系统托盘）与统一发布流水线（`package:desktop` / `package:all` + 实测冒烟验收） | 01、02 |
| `p3-dist/04` | 生产级多阶段 `Dockerfile`、`.dockerignore` 与 `docker-compose.yml`（非 root、健康检查、持久化卷、强制密码保护）及结构与构建验证 | 01、02 |
| `p3-dist/05` | `.dramaticer.zip` 开放格式规范、Cordis v4.0 社区插件开发指南、`README.md` 零命令行上手手册与全量 `P3` 最终门禁/E2E/打包冒烟验收 | 01、02、03、04 |

### 导演不干扰玩家（`director-yield`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `director-yield/01` | 按内容判断玩家意图，不干预时什么都不加 | 无 |
| `director-yield/02` | 突发延后，节奏只在推进时生效 | 01 |
| `director-yield/03` | 玩家行动改写剧情线；默认值调整 | 01 |
| `director-yield/04` | 「这不是我要的」与干扰统计 | 01 |

### 记忆层（`memory`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `memory/01` | 记录只追加并挂上实体 | 无 |
| `memory/02` | 状态与秘密由记录算出 | 01 |
| `memory/03` | 按谁在场取用记忆 | 01 |
| `memory/04` | 百科页面由记录汇编，章末反思 | 01 |
| `memory/05` | 偏好来自纠正与重写原因 | 无 |
| `memory/06` | 本轮上下文的构成与来源 | 03 |

### 一切可改（`edit-everything`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `edit-everything/01` | 设定的故事副本与修改 | 无 |
| `edit-everything/02` | 记忆直接修改：校验、锁定、历史 | memory/02、memory/04 |
| `edit-everything/03` | 规划对象的出处、锁定与回滚 | 无 |

### 三种写法（`turn-modes`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `turn-modes/01` | 规划：固定阶段的一楼 | 无 |
| `turn-modes/02` | 提前备好 | 01 |
| `turn-modes/03` | 深度：起草、自查、修改、交稿 | 无 |
| `turn-modes/04` | 写法对照 | 01、03 |

### 写作与卡的配置（`writing-settings`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `writing-settings/01` | 原生写作选项与预设对应 | 无 |
| `writing-settings/02` | 卡的推荐配置与故事固定版本 | 无 |

### 新界面（`ui`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `ui/01` | 外壳、设计变量与书架 | 无 |
| `ui/02` | 故事页：正文、批注与输入台 | 01 |
| `ui/03` | 故事页停靠栏：导演、记忆、上下文 | 02、memory/06、director-yield/01 |
| `ui/04` | 记忆页 | 01、edit-everything/02 |
| `ui/05` | 大纲页 | 01 |
| `ui/06` | 设定页与导入检查 | 01、edit-everything/01 |
| `ui/07` | 设置页 | 01、writing-settings/01 |
| `ui/08` | 命令面板、手机端与整体验收 | 02、03、04、05、06、07 |

### MVP 收口与工程整理（`refactor`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `refactor/01` | 默认接通 v4 导演与自动记录 | 无 |
| `refactor/02` | 其余功能开关接通运行时 | 01 |
| `refactor/03` | 后台渠道保底与失败可见 | 无 |
| `refactor/04` | 北极星指标：每百楼带原因重写率 | 无 |
| `refactor/05` | 按领域拆分 StoryStore | 01 |
| `refactor/06` | 按领域拆分 server 路由 | 01 |
| `refactor/07` | 评测工具移到 packages/eval | 01 |
| `refactor/08` | 删除未胜出的实验候选 | 01、04 |

### 轻量、美观的前端（`ui-lite`）

| 工单 | 交付 | 依赖 |
|---|---|---|
| `ui-lite/01` | 减重：去掉三维背景、指针特效、开场动画与打包字体 | 无 |
| `ui-lite/02` | 新的设计系统与样式重写（纸与墨、朱砂强调色、外观切换） | 01 |
| `ui-lite/03` | 故事页的阅读体验 | 02 |
| `ui-lite/04` | 书架、记忆、大纲、设定、设置统一到新设计 | 02 |
| `ui-lite/05` | 旧工具面板换到新设计，删除 `styles.css` | 02 |
| `ui-lite/06` | 体积预算检查与可访问性验收 | 03、04、05 |

### v5 工单

| 功能 | 工单 | 依赖 |
|---|---|---|
| 界面重构 `ui-v2` | 01 全局模型渠道与新建故事 · 02 故事页输入台与楼层操作 · 03 开场白与开局候选 · 04 检视器与全局助手 · 05 拆除「更多」· 06 文案清洗 | 02←01；03、04←02；05←01、04；06←05 |
| 三速记忆 `memory-v5` | 01 后台合并与调用预算 · 02 局面卡与世界索引 · 03 记事页场末编译 · 04 上下文六节 · 05 出处放宽与直接编辑 | 02、03←01；04←02、03；05←03 |
| 原著同人 `canon` | 01 导入与分章 · 02 按章抽取与预估 · 03 全书汇编 · 04 从原著开局 · 05 原著窗口与游标 · 06 原著页与编辑 | 02←01、memory-v5/01；03←02、memory-v5/03；04←03、ui-v2/01；05←04、memory-v5/04；06←05、ui-v2/05 |
| 剧情插图 `image-v2` | 01 分格视觉档案、服装与标签库 · 02 画面整理 · 03 NovelAI 按模型族生成请求 · 04 插图插段与重绘 | 02←01、memory-v5/01；03←02；04←02、ui-v2/02 |
| 剧情走向 `direction-v5` | 01 剧情走向一页 · 02 推进方向菜单与删减 | 01←memory-v5/01；02←01 |
| 卡片前端 `card-ui` | 01 楼层渲染器扩展点与沙箱 · 02 酒馆美化正则与助手脚本作为渲染插件 | 01←ui-v2/02；02←01 |
