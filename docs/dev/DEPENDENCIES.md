# 依赖登记

每个依赖（包括开发依赖）都要在这里登记：包名用反引号括起来，写清楚它声明在哪个 `package.json`、是运行时还是开发时依赖、以及理由。`scripts/check-invariants.mjs` 会检查（不变量 I3）。

工作区内部依赖（例如 `packages/st-compat` 对 `@dramaticer/core` 的 `workspace:*`）由 pnpm workspace 解析，不需要在这里登记；检查脚本同样跳过以 `workspace:` 开头的版本。

| 依赖 | 位置 | 范围 | 理由 |
|---|---|---|---|
| 无（Node 内置模块） | `scripts/mutation-run.mjs` | dev | 三个限定模块的代码级变异测试；使用 Node 内置 `child_process`、`crypto`、`fs`、`path`、`url` 调用仓库现有 vitest，零新增依赖（I3） |
| `typescript` | 根目录 | dev | 类型检查与编译 |
| `vitest` | 根目录 | dev | 测试 |
| `@biomejs/biome` | 根目录 | dev | lint 与格式化 |
| `@types/node` | 根目录 | dev | Node 类型 |
| `better-sqlite3` | `packages/core` | runtime | SQLite 与 FTS5（ADR-0001） |
| `better-sqlite3` | `packages/st-compat`、`packages/eval` | runtime | ACU 对照组在内存 SQLite 里重放表格更新 |
| `@types/better-sqlite3` | `packages/core`、`packages/st-compat`、`packages/eval` | dev | 类型 |
| `@earendil-works/pi-ai` | `packages/core` | runtime | 模型层：流式生成、思考内容、用量与中止（ADR-0009） |
| `yaml` | `packages/core` | runtime | 解析 `data/channels.yaml` 与 `data/images.yaml` 配置 |
| `yaml` | `packages/media-runtime` | runtime | 解析 `data/images.yaml` 配置 |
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
| `semver` | `packages/core` | runtime | 卡片声明式插件的版本范围匹配（ADR-0089） |
| `@types/semver` | `packages/core` | dev | `semver` 的类型声明 |
| `fflate` | `packages/core`、`packages/st-compat`、`packages/eval`、`packages/visual-stage`、`packages/media-runtime` | runtime | 故事包、`.charx` V3 ZIP 角色卡、表情包与 NovelAI 响应的解包 |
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
| `zod` | `packages/core`、`packages/protocol`、`packages/server`、`packages/st-compat` | runtime | 统一跨端契约、结构化输出与 SQLite 行解码运行时校验（根 `pnpm.overrides` 唯一锁定 `^4.6.7`） |
| `happy-dom` | 根目录 | dev | 前端组件与 DOM 行为测试的轻量原生浏览器环境（Stage-0 S-U2 实证定稿） |
| `@testing-library/react` | 根目录 | dev | React 19 组件交互行为测试（配合 `happy-dom` 替换手写 MiniDOM） |
| `@testing-library/user-event` | 根目录 | dev | 前端测试真实用户交互事件模拟 |
| `knip` | 根目录 | dev | 死代码、未使用导出与依赖健康度静态扫描 |
| `quickjs-emscripten-core` | `packages/st-compat` | runtime | ST 兼容层模板/脚本/正则回退的隔离 QuickJS WASM 运行时核心（仅限 `st-compat`，守 I1/I15） |
| `@jitl/quickjs-ng-wasmfile-release-sync` | `packages/st-compat` | runtime | QuickJS-NG 精简单同步 release WASM 变体（避免引入 4-变体元包） |
| `re2js` | `packages/st-compat` | runtime | 线性时间正则引擎，防御 ST 正则规则的 ReDoS（仅限 `st-compat`，守 I1/I15） |
| `fast-json-patch` | `packages/st-compat` | runtime | RFC 6902 JSON Patch 应用与比对（MVU/卡片变量增量补丁） |
| `peggy` | `packages/st-compat` | dev | 构建时生成 ST 兼容层确定性语法解析器 |
| `@modelcontextprotocol/sdk` | `packages/server` | runtime | MCP 协议客户端/服务端官方 SDK（共享唯一 `zod@^4.6.7`） |
| `aws4fetch` | `packages/server` | runtime | 零依赖 AWS SigV4 签名客户端，用于 S3 兼容对象存储的加密云同步 |
| `marked` | `packages/web` | runtime | 正文与富文本 Markdown 解析（按需分包） |
| `dompurify` | `packages/web` | runtime | 浏览器端 HTML 净化，防止富文本与沙箱输出 XSS |
| `@types/dompurify` | `packages/web` | dev | `dompurify` 的类型声明 |
| `@tanstack/react-virtual` | `packages/web` | runtime | 长篇故事千楼列表的高性能虚拟滚动 |
| `zustand` | `packages/web` | runtime | 前端细粒度客户端状态管理 |
| `lucide-react` | `packages/web` | runtime | 纸墨界面按需 Tree-shaking 矢量图标库 |
| `@xyflow/react` | `packages/web` | runtime | 故事分支树与节点关系 DAG 交互画布（懒加载） |
| `@dagrejs/dagre` | `packages/web` | runtime | 故事分支 DAG 自动分层布局计算（懒加载） |
| `highlight.js` | `packages/web` | runtime | 代码块按需语法高亮（懒加载） |
| `qrcode` | `packages/web` | runtime | 局域网/配对连接二维码离线生成（懒加载） |
| `@types/qrcode` | `packages/web` | dev | `qrcode` 的类型声明 |
| `tauri-plugin-updater` | `apps/desktop/Cargo.toml` | runtime | Tauri v2 桌面端检查、校验、下载并安装 minisign 签名更新包 |
| `serde_json` | `apps/desktop/Cargo.toml` | runtime | Tauri 配置代码生成读取 JSON；单元测试解析配置与 capability，验证更新公钥、端点、权限和过期插件配置 |
| `minisign-verify` | `apps/desktop/Cargo.toml` | dev | 用 updater 使用的验签实现解析配置公钥，拒绝格式无效的公钥 |
| `base64` | `apps/desktop/Cargo.toml` | dev | 按 Tauri updater 格式解码配置公钥的外层 base64 |
