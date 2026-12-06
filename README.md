<div align="center">

# Dramaticer

**新一代 AI 角色扮演与活体叙事操作系统**  
*Next-Generation Local-First Narrative Runtime for Long-Horizon AI Role-Playing*

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8%20Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Desktop](https://img.shields.io/badge/Windows%20Desktop-Tauri%20v2%20(53%20MiB)-24C8DB)](apps/desktop/)
[![SQLite](https://img.shields.io/badge/Storage-SQLite%20v97%20%2B%20FTS5%20%2B%20sqlite--vec-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Unit Tests](https://img.shields.io/badge/Unit%20Tests-2%2C932%20Passed-2d6a43)](#质量门禁与评测体系)
[![E2E](https://img.shields.io/badge/Playwright%20E2E-167%20Passed-2d6a43)](#质量门禁与评测体系)
[![Frontend Budget](https://img.shields.io/badge/First--Screen%20JS-159.5%20KB%20gzip-b03a2e)](#纸与墨设计系统与无障碍)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg)](LICENSE)

[**1 分钟零命令行开玩**](#-1-分钟快速开始) · [**设计总案 (DESIGN)**](docs/DESIGN.md) · [**Cordis v4.0 架构总案**](docs/synthesis/02_architecture_v2_spec.md) · [**开放故事包规范**](docs/specs/story-pack-format.md) · [**社区插件指南**](docs/plugins/community-plugin-guide.md) · [**命名表**](GLOSSARY.md)

---

> **「把故事当作有结构的系统来运行——程序管事实与调度，模型管文笔与意图。记忆管过去，导演管未来。」**

</div>

---

## 1. Dramaticer 是什么？

当 AI 角色扮演延伸到几百上千楼、世界观扩展到数万字时，传统的「角色卡 + 世界书 + 聊天记录硬拼字符串」会迅速遭遇**灾难性遗忘、信息串戏、剧情停滞与半数算力被状态栏/总结吞噬**的瓶颈。

**Dramaticer** 是从底层重新设计的**本地优先叙事运行时（Narrative Runtime）**：
- **记忆管过去**：不可变楼层树（`I4` SQLite 触发器防改防删）+ 三速记忆（此刻局面 / 故事记事 / 归档）+ 五路 RRF 融合检索（中文 FTS5 + `sqlite-vec` 向量 + 实体路由 + 事件 + 新近度）+ 三层 Prompt 缓存主干。
- **导演管未来**：剧情走向两栏（「想发生的 / 还没收的线」）、推进方向菜单、离场人物动向与活体世界推演，以及严格的**「不干扰玩家」**原则（`I9`）。
- **Cordis v4.0 可插拔微内核**：原生次世代大脑、原著同人（`@dramaticer/canon`）、视觉舞台与分角色朗读（`@dramaticer/visual-stage`）、传统酒馆兼容（`@dramaticer/st-compat`）全部以**故事级可开关能力包**运行——同一个书架里，A 故事可以跑纯次世代原生模式，B 故事可以混搭「原生大脑 + 原卡前端沙箱」，C 故事可以开「酒馆全原样兼容」，互不干扰。
- **完全本地、零遥测、开放资产**：故事、密钥与图片全部存在你的本机 `data/` 目录，并支持导出为人类可读的 [`.dramaticer.zip` 开放故事包](docs/specs/story-pack-format.md) 与在线 SQLite 快照备份。

---

## 2. 1 分钟快速开始

### 方式一：Windows 桌面版（推荐 · 零命令行 · 约 53 MiB）

无需安装 Node.js、无需命令行、不写注册表，解压即玩：

1. 获取发行包 `dramaticer-desktop-v0.1.0-win32-x64.zip`（源码仓内运行 `pnpm run package:desktop` 即可在 `dist-release/` 生成）。
2. **解压到任意目录**（请勿直接在压缩包预览窗口中双击运行）。
3. **双击 `Dramaticer.exe`**：
   - 首次启动若出现 Windows SmartScreen 蓝色提示（开源项目未购买商业代码签名证书），点击**「更多信息」→「仍要运行」**即可。
   - 程序内置精简 Node 运行时，几秒内自动在原生桌面窗口（WebView2）中打开，并在右下角系统托盘驻留。
   - 即使异常强退，内置的 **Windows Job Object** 也会自动回收后台进程，绝不残留孤儿进程或锁坏数据库。
4. 进入网页后，在**「设置 · 模型与渠道」**填入任意 OpenAI 兼容 / Google Gemini / Vertex API Key，即可在书架新建故事、导入角色卡或进入**创世工作室**开玩。
5. 你的全部故事数据库、配置与图片均保存在同级 `data/` 文件夹内，整文件夹拷贝即可迁移或备份。

### 方式二：Windows 绿色便携版（浏览器 / PWA · 约 51 MiB）

偏爱在 Chrome / Edge 中游玩或使用浏览器插件的玩家，可选用配套便携包 `dramaticer-portable-v0.1.0-win32-x64.zip`（`pnpm run package:release` 生成）：
- 同样内置独立 `node.exe` 与带 Job Object 的托盘启动器 `Dramaticer.exe`，双击即在默认浏览器打开（支持安装为桌面 PWA），并附带 `dramaticer.bat` 命令行排障工具。

### 方式三：局域网手机 / 平板联机（默认关闭 · 一次性配对码）

1. Dramaticer 默认**只监听本机回环 `127.0.0.1`**，零局域网暴露。
2. 想躺在床上用手机或平板继续玩电脑上的故事：在电脑端打开**「设置 · 局域网联机」**→ 打开局域网开关 → 点击**「生成配对码」**（默认 5 分钟过期、单次消费、防暴力破解限流）。
3. 用手机浏览器打开显示的局域网链接（或输入配对码）即可安全登录。玩完后可随时在电脑端一键关闭开关或断开全部局域网会话。

### 方式四：NAS / 服务器 Docker 一键部署

项目内置多阶段、非 root（`node` 用户）、数据卷隔离与健康检查的生产级 [`Dockerfile`](Dockerfile) 与 [`docker-compose.yml`](docker-compose.yml)：

```bash
# 1. 设置强访问密码（监听 0.0.0.0 时未设置密码服务端会硬拒绝启动）
export DRAMATICER_SERVER_PASSWORD="请替换为你的高强度访问密码"

# 2. 构建并后台启动（所有数据持久化在当前目录 ./data 下）
docker compose up -d --build
```

启动后访问 `http://<你的服务器IP>:8787`，输入密码登录并在「设置 · 模型与渠道」填写模型密钥即可使用。若需公网访问，请在前方配置 HTTPS 反向代理（如 Caddy / Nginx / Cloudflare Tunnel）。

### 方式五：开发者从源码构建与一键打包

环境要求：**Node.js ≥ 22.19**、**pnpm 10.32+**（编译桌面壳还需 Rust 工具链与 VS Build Tools）。

```bash
# 1. 克隆并安装依赖
git clone https://github.com/Theater-ahyeon/Dramaticer.git
cd Dramaticer
corepack enable
pnpm install

# 2. 构建全仓并启动本地服务（http://127.0.0.1:8787）
pnpm build
pnpm serve

# 3. 一键产出全部桌面版 + 绿色便携版 + SHA256SUMS.txt（输出到 dist-release/）
pnpm run package:all
```

---

## 3. 核心特性与 Cordis v4.0 架构亮点

### 3.1 四套开箱故事模式（每故事独立配置）

在故事设置中可一键切换 4 套预设，或对 13 个正交能力包逐项自由组合（仅「原生世界图谱」与「原样设定书触发」互斥，其余全部正交可叠加）：

| 预设模式 | 标识 | 特点与适用场景 |
|---|---|---|
| **次世代原生**（默认推荐） | `next-gen-native` | 原生世界图谱 + 双速记忆 + 叙事工艺 + 活体世界 + 声明式舞台面板 + 原著窗口，长程一致性与缓存命中率最优 |
| **原生引擎 + 原卡前端** | `native-brain-card-ui` | 保留原生大脑与低 token 优势，同时开启 Card-UI v2 沙箱呈现经典角色卡的精美前端美化 |
| **极简纯写** | `minimalist-pure-write` | 关闭后台记账与活体推演，极速低成本直写 |
| **酒馆全原样兼容** | `full-st-verbatim` | 仅对当前故事启用原样世界书、原样预设、MVU 变量与前端沙箱，不影响书架上的其他故事 |

### 3.2 核心系统能力总览

- **不可变楼层树与三视图派生（I4 / I8）**：`nodes` 表由 SQLite 双触发器防改防删；重写（swipe）、就地编辑、局部改句与分支树均追加新节点；流式解析器自动将同一原文派生为显示、Prompt 与记忆三视图。
- **三速记忆与双层缓存主干**：此刻局面（每楼轻量硬事实）+ 故事记事（动态主角/相对时间/生活细节/NPC 关系，每场更新）+ 五路 RRF 归档检索；结合 `lore_revision` / `writing_revision` 双水位与高缓存命中率排布，大幅节省重复输入 token。
- **剧情走向与活体世界（I9）**：「想发生的」与「还没收的线」两栏管理剧情线、伏笔与大纲；离场人物后台推演与可选幕间动态卡片；推进时按需给 2–3 个方向，绝不覆写玩家自由输入。
- **三种手动写法（I6 / I13）**：**快速**（单次主调用 + 按需只读工具）、**规划（实验）**（固定阶段 + 间隙提前备好 + 非阻塞后台复查）、**深度**（单 Agent 虚拟文件树草稿工作区循环），完全由玩家手动切换。
- **对话式创世工作室（Worldsmith）与受众隔离 `SKILL.md`**：聊天式从零共创世界观、角色、公理与开场；写作技能按 `audience: writer | auditor | both` 严格隔离，禁词表绝不污染主写手提示词。
- **原著同人独立包（`@dramaticer/canon`）**：长篇小说导入自动识别编码与分章、按章抽取、全书汇编、随分支回退的动态防剧透游标窗口。
- **视觉舞台与配音（`@dramaticer/visual-stage`）**：角色视觉 DNA（带锁定字段）、舞台沉浸模式、按段点击式分角色 TTS 朗读、画面整理与 ComfyUI / NovelAI V3–V5 剧情插图。
- **务实版 Card-UI v2 卡片沙箱与声明式面板**：优先提供零 JS 安全声明式 `stage-panel`（5 种只读组件）；兼容经典卡片脚本时运行在严禁 `allow-same-origin` 的隔离沙箱中，预水合 `sandbox_storage`、强制域名白名单防 SSRF、5 项高权限能力默认关闭须显式授权（I18）。
- **四岗位模型路由与跨供应商后台保底**：`writer` / `settler` / `planner` / `judge` 独立路由；后台渠道支持跨供应商自动故障转移与顶部健康状态灯提示，正文岗位绝不擅自切换模型改变文风。
- **数据安全网**：跨版本首启自动 `.sqlite.bak` 备份、在线轻/全 SQLite 备份与恢复、书架软归档恢复、对话记录导入导出、以及开放可读的 [`.dramaticer.zip` 无损故事包](docs/specs/story-pack-format.md)。

### 3.3 纸与墨设计系统与无障碍

前端（`packages/web`）采用自研**「纸与墨（Paper & Ink）」**视觉系统：宣纸亮色与松烟墨暗色双主题、朱砂单强调色、全系统本机字体栈零字体下载、WCAG AA 自动对比度门禁、桌面端与移动端自适应，以及 `packages/web/scripts/budget.mjs` 强制体积门禁（首屏 JS ≤ 200 KB gzip、CSS ≤ 40 KB gzip、0 打包字体）。

---

## 4. 仓库结构

```text
Dramaticer/
├── apps/
│   └── desktop/                     # 方案 C：Tauri v2 桌面壳（Rust + Node Sidecar + Windows Job Object + 托盘）
├── packages/
│   ├── core/                        # 纯叙事运行微内核（零酒馆概念、零工作区包依赖，严守 I1/I15）
│   ├── protocol/                    # server 与 web 共用的跨端接口与事件契约唯一权威源（G9）
│   ├── canon/                       # 原著同人独立扩展包（拆章、抽取、汇编、防剧透窗口）
│   ├── visual-stage/                # 视觉舞台独立扩展包（视觉 DNA、舞台模式、插图管线与分角色 TTS）
│   ├── st-compat/                   # 经典生态兼容扩展层（可开关 5 插件群、十类分型导入、CLI 工具集）
│   ├── server/                      # 本地 HTTP + SSE 服务端、间隙调度器与默认关闭的局域网配对网关
│   └── web/                         # React 19 + Vite 「纸与墨」前端、PWA、体积门禁与 Playwright E2E
├── scripts/
│   ├── check-invariants.mjs         # I1–I18 与 G1–G10 自动化架构门禁（零外部依赖）
│   ├── stage-runtime.mjs            # 100% 离线零符号链接扁平运行时装配器
│   ├── package-desktop.mjs          # 方案 C Tauri v2 桌面版打包脚本（含可选 DRAMATICER_SIGN_CMD 签名钩子）
│   ├── package-release.mjs          # 方案 A 绿色便携版打包脚本（含 Win32 托盘启动器）
│   ├── package-all.mjs              # 一键构建双发行包并生成 SHA256SUMS.txt
│   └── smoke-package.mjs            # 跨端安装包真机冷启 + 强杀防孤儿 + SQLite 完整性冒烟脚本
├── Dockerfile                       # 生产级多阶段非 root Docker 镜像
├── docker-compose.yml               # 一键 Compose 部署模板
└── docs/
    ├── DESIGN.md                    # 产品与系统总设计案
    ├── synthesis/02_architecture_v2_spec.md  # Cordis v4.0 演进架构总案与 G1–G10 门禁
    ├── specs/story-pack-format.md   # .dramaticer.zip v1 开放故事包格式规范
    └── plugins/                     # 社区插件开发指南、声明式插件规范、代码插件 API 与示例
```

---

## 5. 常用开发与运维命令

```bash
# 全量门禁（设计不变量 + 类型检查 + Biome Lint + 单元测试）
pnpm check

# 仅跑架构不变量与依赖/边界/圈复杂度门禁（G1–G10）
pnpm run invariants

# 运行 Playwright 端到端验收（桌面 + 移动端视口 + 首屏体积门禁）
pnpm e2e

# 命令行只读排障（零模型调用查看楼层完整上下文、检索排名与插件耗时）
pnpm dramaticer explain --node <nodeId> --db data/dramaticer.db

# 北极星指标：每百楼带原因重写率统计
pnpm dramaticer stats rerolls --db data/dramaticer.db

# 打包与真机冒烟验收
pnpm run package:all
node scripts/smoke-package.mjs --zip dist-release/dramaticer-desktop-v0.1.0-win32-x64.zip --mode desktop
node scripts/smoke-package.mjs --zip dist-release/dramaticer-portable-v0.1.0-win32-x64.zip --mode portable
```

### 常用环境变量

| 变量名 | 说明 |
|---|---|
| `DRAMATICER_MAIN_BASE_URL` / `API_KEY` / `MODEL` | 正文写作主渠道（亦可在网页「设置 · 模型与渠道」内可视化配置） |
| `DRAMATICER_BG_BASE_URL` / `API_KEY` / `MODEL` | 后台记账、结算与导演规划渠道 |
| `DRAMATICER_BG2_BASE_URL` / `API_KEY` / `MODEL` | 跨供应商后台保底渠道（强烈推荐） |
| `DRAMATICER_SERVER_PASSWORD` | Web 访问密码；监听 `0.0.0.0`（如 Docker 部署）时**强制必填** |
| `DRAMATICER_DATA_DIR` | 覆盖桌面壳/便携版默认的同级 `data/` 数据目录 |
| `DRAMATICER_SIGN_CMD` | 打包可选代码签名钩子（如 `signtool sign ... {file}`） |

---

## 6. 质量门禁与评测体系

每次发布与合并均通过全套自动化工程门禁：
- **架构不变量与降熵门禁（`pnpm run invariants`）**：机械强制 `I1` / `I2` / `I3` / `I10` / `I15` 以及 `G1 = 0`（零包环与子域环）、`G2 = 0`（零存储层反引）、`G3`（零千行巨型文件）、`G6`（`I4` 不可变双触发器与签名校验）、`G9 = 0`（跨端协议单一权威源）、`G10 = 0`（零总线命名空间与动态加载逃逸）。
- **离线单元测试（`pnpm test`）**：覆盖 97 版数据库迁移与旧库前向兼容、块协议流式解析、三速记忆与双层缓存、五路检索、原著抽取、活体世界、Cordis 双作用域装配、Card-UI v2 沙箱、局域网配对与 Docker 契约。
- **Playwright 端到端验收（`pnpm e2e`）**：基于离线假模型渠道在桌面与移动端双视口全流程验证书架、创世工作室、游玩、分支树、重写、就地编辑、舞台模式、卡片渲染、原著同人、局域网配对与设置页。
- **真机安装包冒烟（`scripts/smoke-package.mjs`）**：对桌面版与便携版实测无 `.env` 冷启 `/api/health` 200、默认局域网关闭、强制 `taskkill /F /PID`（不带 `/T`）验证 0 孤儿 `node.exe` 与 SQLite `quick_check: ok`。

---

## 7. 隐私、安全与许可证

- **100% 本地优先，零遥测**：除你显式配置的模型与生图渠道外，程序不向任何第三方发送数据。密钥仅保存在本机 `.env` 并仅在服务端内存使用，前端与日志全链路脱敏。
- **许可证**：本项目采用 [**GNU Affero General Public License v3.0 (AGPL-3.0-only)**](LICENSE) 开源发布。`packages/st-compat` 中的兼容插件均基于公开文档行为独立实现，未复制任何上游源码。
