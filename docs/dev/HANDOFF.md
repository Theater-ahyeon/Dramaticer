# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-06（**重度酒馆卡兼容 A1–A3 + Wave 1–5 终版封版**）：
  - **重度角色卡前端兼容（A1–A3 + 全 4 张实机重度卡零爆栈收官）**：落地直出 HTML 防转义与首楼高度握手、离线 Vue 3 / Zod / YAML / jQuery / Lodash / Toastr 沙箱资产、gzip 自解压域名扫描与公共 CDN/图床一键放行（严守 I18 跳过 `api`/SSRF）、故事级提示词注入池与 TavernHelper/Slash 管道/后台静默生成（I4/I11/I17/I18）、虚拟酒馆 DOM 镜像与防递归 `__stParentShim`（`parentProxy`/`VirtualParentFunction`/动态 `<script>` 注入型跨帧跳板/`dispatchEvent`/`eventEmit`/jQuery `trigger` 全链路防爆栈护栏）、无同源 `indexedDB` 跨源代理、单故事默认关闭的 `allowDynamicEval` CSP 开关、抽屉/弹窗/全屏原卡界面与面板内人话诊断及 `sandbox.local` 静默过滤；实测 4 张真实重度 MVU/Vue 卡全零栈溢出且中文 `.charx` 导入全通。
  - **全站功能与交互演进（Wave 1–4）**：补齐预设库持久化与导入/导出（含世界书纯 JSON 导出）、流式重试与零成本微调、命名存档点与分叉独立故事、候选字级 Diff 与 0-LLM 划选改写、记忆来源/认知标签与台账边界规则面板、世界书 0-LLM 模拟触发、Obsidian 百科 ZIP / EPUB 3.0 / 图文 MD-ZIP 导出、Inspector 分层 Token 占比条与直开完整上下文弹窗、OLED 深色与 5 组强调色、全站无障碍焦点与内联二次确认、移动端 `390×844` 零横向溢出与记忆行单列自适应。
  - **双端原生壳与长程游玩加固（Wave 5A–5B + 场记宽容归一）**：
    - Windows Desktop：修复非配置启动失败误隔离健康 YAML、补齐 WebView2 外链拦截、本机回环令牌优雅停服 + SQLite WAL checkpoint + 活跃任务关闭确认、混合 DPI 物理坐标窗口恢复与托盘单实例唤醒。
    - Android WebView：`.charx`/`.jsonl` 选择器兜底、API ≥ 30 `WindowInsets.CONSUMED`、硬件返回键优先关闭浮层、`DownloadJsBridge.downloadUrl` 原生流式直下防大包 OOM、失败 Toast、`onResume` 引擎探活恢复与状态栏主题联动。
    - 长程游玩与后台稳定性：长对话 `before` 游标分页突破 200 楼上限、切故事状态完整复位、SSE `id:` 真实序号续接与折帧防双拼、连点双发锁防 409、落定防瞬闪、流式上滑防抢滚动、触屏划词浮条避让原生工具栏；场记 `scene_log` 漏填 `present` 归一为空数组并记入 `repairs`（不编造事实，守 I12）。
  - **终版门禁全绿**：`pnpm check`（`invariants`、`typecheck`、`biome` 1,440 文件 0 错、全仓 403 测试文件 / 3,125 单测全绿）、`web build` + `budget.mjs`（首屏 JS 107.7 / 200 KB、CSS 30.1 / 40 KB gzip、0 字体）、全量双端 `pnpm e2e`（189 passed / 3 skipped / 0 failed）、四端打包与三端真机冒烟全通。

## 下一步
- 保持 `v0.1.0` 发布产物与本地运行目录同步，后续按需推进新迭代工单。

## 眼下要注意
- 根目录未跟踪 `*_AUDIT.md`、`AGENTS.md` 本地修改与 `dist-release/` 均保持不入库；私有目录与个人数据严禁进入仓库、日志或测试夹具（I2）。
