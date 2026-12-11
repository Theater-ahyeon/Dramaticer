# 依赖登记

每个依赖（包括开发依赖）都要在这里登记：包名用反引号括起来，写清楚它声明在哪个 `package.json`、是运行时还是开发时依赖、以及理由。`scripts/check-invariants.mjs` 会检查（不变量 I3）。

工作区内部依赖（例如 `packages/st-compat` 对 `@dramaticer/core` 的 `workspace:*`）由 pnpm workspace 解析，不需要在这里登记；检查脚本同样跳过以 `workspace:` 开头的版本。

| 依赖 | 位置 | 范围 | 理由 |
|---|---|---|---|
| `typescript` | 根目录 | dev | 类型检查与编译 |
| `vitest` | 根目录 | dev | 测试 |
| `@biomejs/biome` | 根目录 | dev | lint 与格式化 |
| `@types/node` | 根目录 | dev | Node 类型 |
| `better-sqlite3` | `packages/core` | runtime | SQLite 与 FTS5（ADR-0001） |
| `better-sqlite3` | `packages/st-compat`、`packages/eval` | runtime | ACU 对照组在内存 SQLite 里重放表格更新 |
| `@types/better-sqlite3` | `packages/core`、`packages/st-compat`、`packages/eval` | dev | 类型 |
| `@earendil-works/pi-ai` | `packages/core` | runtime | 模型层：流式生成、思考内容、用量与中止（ADR-0009） |
| `@earendil-works/pi-ai` | 根目录 | dev | `spikes/pi/` 的验证脚本使用（ADR-0009） |
| `@earendil-works/pi-agent-core` | 根目录 | dev | `spikes/pi/` 验证钩子使用；运行时执行器由 `packages/core` 自己实现（ADR-0022） |
| `yaml` | `packages/core` | runtime | 解析 `data/channels.yaml` 与 `data/images.yaml` 配置 |
| `yaml` | `packages/visual-stage` | runtime | 解析 `data/images.yaml` 配置 |
| `yaml` | `packages/st-compat`、`packages/eval` | runtime | 改写沙箱 ST 的 `config.yaml` 并保留原有键与注释（C-T01.b） |
| `ejs` | `packages/st-compat` | runtime | ST-Prompt-Template 的模板语法与编译（Apache-2.0，ADR-0111） |
| `lodash` | `packages/st-compat` | runtime | EJS 变量的路径读写与深合语义（MIT，ADR-0111） |
| `vue` | `packages/st-compat` | runtime | 为重度酒馆角色卡沙箱提供离线内置 `window.Vue`（Vue 3 全局生产构建，仅经 `/sandbox-assets/` 按需注入 iframe，零首屏增量，MIT，ADR-0174） |
| `pinia` | `packages/st-compat` | runtime | 为重度 Vue 角色卡沙箱提供离线内置 `window.Pinia`（IIFE 生产构建，仅经 `/sandbox-assets/` 按需注入 iframe，零首屏增量，MIT，ADR-0175） |
| `vue-router` | `packages/st-compat` | runtime | 为多页签重度 Vue 角色卡沙箱提供离线内置 `window.VueRouter`（全局生产构建，仅经 `/sandbox-assets/` 按需注入 iframe，零首屏增量，MIT，ADR-0175） |
| `showdown` | `packages/st-compat` | runtime | 为酒馆角色卡沙箱提供离线内置 `window.showdown` Markdown 转换器（仅经 `/sandbox-assets/` 按需注入 iframe，MIT，ADR-0175） |
| `marked` | `packages/st-compat` | runtime | 为酒馆角色卡沙箱提供离线内置 `window.marked` Markdown 渲染器（仅经 `/sandbox-assets/` 按需注入 iframe，MIT，ADR-0175） |
| `@tailwindcss/browser` | `packages/st-compat` | runtime | 为使用 Tailwind CDN 的重度角色卡提供离线浏览器端样式编译运行时（仅在检测到 Tailwind 引用时经 `/sandbox-assets/` 按需注入 iframe，MIT，ADR-0175） |
| `@types/ejs` | `packages/st-compat` | dev | `ejs` 的类型声明 |
| `@types/lodash` | `packages/st-compat` | dev | `lodash` 的类型声明 |
| `moment` | `packages/st-compat` | runtime | 宏引擎的时间宏与酒馆的 `moment` 格式一致（ADR-0104） |
| `seedrandom` | `packages/st-compat` | runtime | `{{pick}}` 的稳定抽取与酒馆一致（ADR-0104） |
| `droll` | `packages/st-compat` | runtime | `{{roll}}` 的骰子公式（ADR-0104） |
| `@types/seedrandom` | `packages/st-compat` | dev | `seedrandom` 的类型声明 |
| `semver` | `packages/core` | runtime | 卡片与玩法包的插件版本范围匹配（ADR-0089） |
| `@types/semver` | `packages/core` | dev | `semver` 的类型声明 |
| `tar` | `packages/core` | runtime | 解包 npm 来源的插件 tarball；测试里也用来生成 fixture tarball（ADR-0093） |
| `fflate` | `packages/core`、`packages/st-compat`、`packages/eval` | runtime | 解包 zip 来源的代码插件（ADR-0093）与 `.charx` V3 ZIP 角色卡 |
| `@standard-schema/spec` | `packages/core` | runtime | 插件配置 schema 的类型来源（ADR-0087）；只出现在公开类型声明里，不引入运行时代码 |
| `sqlite-vec` | `packages/core` | runtime | 块向量的 vec0 虚拟表与 KNN 检索（DESIGN §13） |
| `png-chunks-extract` | `packages/st-compat` | runtime | 解析角色卡 PNG 的块（ADR-0003） |
| `png-chunks-extract` | 根目录 | dev | `scripts/snapshot-private-data.mjs` 从角色卡提取世界书引用（ADR-0003） |
| `png-chunk-text` | `packages/st-compat` | runtime | 解码角色卡 PNG 的 tEXt 文本块（ADR-0003） |
| `png-chunk-text` | 根目录 | dev | 快照脚本读取角色卡 PNG（ADR-0003） |
| `react` | `packages/web` | runtime | 界面组件（DESIGN §13） |
| `react-dom` | `packages/web` | runtime | 浏览器渲染 |
| `react-router-dom` | `packages/web` | runtime | 页面路由 |
| `vite` | `packages/web` | dev | 开发服务器与前端构建（DESIGN §13） |
| `@vitejs/plugin-react` | `packages/web` | dev | JSX 转换 |
| `@types/react` | `packages/web` | dev | React 类型 |
| `@types/react-dom` | `packages/web` | dev | React DOM 类型 |
| `@playwright/test` | `packages/web` | dev | 端到端测试运行器与浏览器断言（R5-T12） |
| `@playwright/test` | `packages/eval` | dev | 驱动沙箱 ST 前端逐个组合触发生成（C-T01.b.c） |
