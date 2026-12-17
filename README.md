<div align="center">

# Dramaticer

**新一代 AI 角色扮演与活体叙事操作系统**  
*Next-Generation Local-First Narrative Runtime for Long-Horizon AI Role-Playing*

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8%20Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Windows Desktop](https://img.shields.io/badge/Windows%20Desktop-Tauri%20v2%20(53%20MiB)-24C8DB)](apps/desktop/)
[![Android APK](https://img.shields.io/badge/Android%20APK-Standalone%2050%20MiB-3DDC84?logo=android&logoColor=white)](apps/android/)
[![SQLite](https://img.shields.io/badge/Storage-CoreDb%20%2B%20V1%2024%20Tables-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Unit Tests](https://img.shields.io/badge/Unit%20Tests-3%2C984%20Cases-2d6a43)](#7-工程治理质量门禁与评测体系)
[![E2E](https://img.shields.io/badge/Playwright%20E2E-352%20Cases%20%2F%206%20Skipped-2d6a43)](#7-工程治理质量门禁与评测体系)
[![Frontend Budget](https://img.shields.io/badge/First--Screen%20JS-126.7%20KB%20gzip-b03a2e)](#49-纸与墨设计系统七技能助手与数据安全网)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg)](LICENSE)

[**1 分钟快速开始**](#2-1-分钟快速开始) · [**架构总览**](#3-系统架构与-cordis-v40-微内核) · [**设计总案**](docs/DESIGN.md) · [**Cordis v4.0 架构规格**](docs/synthesis/02_architecture_v2_spec.md) · [**开放故事包规范**](docs/specs/story-pack-format.md) · [**插件开发指南**](docs/plugins/community-plugin-guide.md) · [**命名表**](GLOSSARY.md)

---

> **「把故事当作有结构的系统来运行——程序管事实与调度，模型管文笔与意图。记忆管过去，导演管未来。」**

</div>

---

## 1. 为什么需要 Dramaticer？

大语言模型让开放式交互叙事成为可能，但传统 AI 角色扮演（AIRP）生态长期困在一个脆弱的范式里：**把角色卡、世界书、预设与聊天记录硬拼成一段不断膨胀的字符串，再寄希望于单次推理同时完成「记住百楼前伏笔、恪守知情边界、推动长线冲突、维护状态数值与撰写优美正文」**。

当故事延伸到数百上千楼、世界观扩展到数万字时，这种「全字符串拼贴」范式的物理极限就会全面爆发。Dramaticer 并非又一个聊天前端，而是一套建立在**不可变事件溯源、确定性状态投影、零阻塞间隙调度与故事级可插拔微内核**之上的本地优先叙事运行时：

| 传统生态的痛点（实证取证） | Dramaticer 的系统级解法 |
|---|---|
| **长程遗忘与信息串戏**：百楼前伏笔丢失，不在场的角色凭空知晓未公开秘密 | **三速记忆 + 正向认知知情边界 + 五路 RRF 混合检索**：此刻局面（每楼）、故事记事（场末版本化）、归档检索协同工作，不知情者严禁越界 |
| **世界书常驻膨胀**：大型角色卡世界书中位数 70 条，每轮固定常驻约 **28,000 字符** | **十类行为分型导入 + 原生世界图谱（L0–L3）+ 三层 Prompt 缓存**：仅公理与世界索引常驻，其余按出场、因果与触发按需供给，高前缀缓存命中率大幅省费 |
| **近半数输出算力被记账吞噬**：语料中 **45%** 回复携带变量更新块、**45%** 携带总结块 | **正文与记账彻底解耦**：主模型在回合内专注写故事正文；状态抽取、场记、归档与活体世界推演全部移至回合间隙后台，状态面板由程序确定性绘制 |
| **剧情空转与高频返工**：开局 1–10 楼重 roll 率高达 **24.9%**，主因是「不推进」与「没听指示」 | **剧情走向两栏 + 推进方向菜单 + 不干扰原则（I9）+ 创世工坊**：玩家自由行动时零干扰，点「推进」时按需给出 2–3 个方向；带原因重写自动沉淀为长期偏好 |
| **生态锁定与脚本安全风险**：旧式卡片脚本耦合在主页面、数据难以跨工具迁移 | **兼容只是入口，不是地基（I15）**：Cordis v4.0 故事级插件隔离兼容层与零 `allow-same-origin` Card-UI v2 沙箱；原生资产导出为人类可读的 [`.dramaticer.zip`](docs/specs/story-pack-format.md) |

---

## 2. 1 分钟快速开始

### 方式一：Windows 桌面版（推荐 · 零命令行 · 约 53 MiB）

无需安装 Node.js、无需敲命令、不写注册表，解压即开玩：

1. 获取或本地构建发行包 `dist-release/dramaticer-desktop-v0.1.0-win32-x64.zip`（源码仓运行 `pnpm run package:desktop` 即可生成）。
2. **完整解压**到任意英文或中文目录（切勿直接在压缩包预览窗口中双击运行）。
3. **双击 `Dramaticer.exe`**：
   - 首次运行若弹出 Windows SmartScreen 蓝色提示（开源项目未使用商业代码签名证书），点击**「更多信息」→「仍要运行」**即可。
   - 桌面壳基于 **Tauri v2 (WebView2) + 内置精简 Node 运行时**，约 3–4 秒即在原生桌面窗口中启动，并在右下角系统托盘驻留（支持显示窗口、浏览器打开、打开数据目录与安全退出）。
   - 内置 **Windows Job Object** 进程守卫：即使异常强杀主窗口，后台 Node 服务也会瞬间自动回收，**0 孤儿进程、绝不锁坏数据库**。
4. 打开后前往**「设置 · 模型与渠道」**填入任意 OpenAI 兼容 / Google Gemini / Vertex API Key，即可在书架导入角色卡、导入长篇小说原著，或打开**创世工坊**从零共创故事。
5. 桌面便携压缩包的全部故事数据库、配置与图片存放在同级 `data/` 文件夹内，整文件夹拷贝即可迁移或备份；桌面安装版默认使用 `%APPDATA%/Dramaticer`，可在程序内「打开数据目录」确认实际位置。

### 方式二：Android 独立离线版 APK（推荐 · 打开即玩 · 约 50 MiB）

无需电脑、无需安装 Termux，装好 APK 点开图标直接本地运行全套 Dramaticer 引擎（Android 8.0–15，适用绝大多数 64 位安卓手机）：

1. 获取或本地构建真机安装包 `dist-release/dramaticer-android-v0.1.0-arm64-v8a.apk`（源码仓运行 `pnpm run package:android` 即可生成，另支持 `--abi x86_64` / `--abi all`）。
2. 将 APK 传到手机点击安装（允许安装未知来源应用）。
3. **直接打开 Dramaticer App**：
   - 首次打开约 4–5 秒自动解压内置 Node 24 LTS + `node:sqlite` + 中文 FTS5 本地引擎并进入「纸与墨」界面，后续冷启秒进；前台服务自动保活防切出杀后台。
   - 在 App 内「设置 · 模型与渠道」填写模型 API Key 即可直接开玩；导入角色卡 / `.dramaticer.zip` / 小说原著与导出备份均走系统文件选择器与系统 `下载/Dramaticer/` 目录（Android 10+ 零存储权限弹窗）。
   - 在首页按系统返回键可随时弹出快捷菜单：支持**一键切换连接电脑桌面版 / NAS 局域网配对链接**、切回手机本地离线引擎、重启引擎或彻底退出。

### 方式三：Windows 绿色便携版（浏览器 / PWA · 约 60 MiB）

习惯在 Chrome / Edge 中游玩或安装为 PWA 的玩家，可选用配套便携包 `dist-release/dramaticer-portable-v0.1.0-win32-x64.zip`（`pnpm run package:release` 生成）：
- 同样内置独立 `node.exe` 与带 Job Object 的 Win32 托盘启动器 `Dramaticer.exe`，双击自动打开默认浏览器（支持 PWA 安装），并附带 `dramaticer.bat` 命令行排障入口。
- 旧版本存档升级：包内提供 `migrate-legacy.bat`，用法见 `使用说明.txt`。先备份同级 `data/`，迁移输出必须是尚不存在的新文件，成功后用新库启动。
- 数据目录：绿色便携版使用同级 `data/`，桌面安装版默认使用 `%APPDATA%/Dramaticer`。从便携版迁到桌面安装版时，先把新库放入桌面版实际数据目录，再启动。

### 方式四：局域网手机 / 平板联机（默认关闭 · 一次性配对码）

想在手机或平板上继续玩电脑里的故事？Dramaticer 内置零配置、默认关闭的局域网安全访问网关：

1. 程序默认**严格只监听 `127.0.0.1`**，零局域网暴露。
2. 在电脑端打开**「设置 · 局域网联机」** → 开启局域网开关 → 点击**「生成配对码」**（生成 16 位高熵一次性配对码与直连链接，默认 5 分钟过期、单次消费即作废、带单 IP 防暴力破解 `429` 限流）。
3. 用同一 Wi-Fi 下的手机浏览器（或直接在 Android App 返回菜单切换地址）打开配对链接即可完成鉴权登录；玩完随时可在电脑端一键关闭开关或断开全部局域网会话。

### 方式五：NAS / 服务器 Docker 一键部署

仓库内置多阶段、非 root（`node` 用户）、数据卷隔离与 `/api/health` 健康检查的生产级 [`Dockerfile`](Dockerfile) 与 [`docker-compose.yml`](docker-compose.yml)：

```bash
# 1. 设置强访问密码（监听 0.0.0.0 时未设置密码服务端会硬拒绝启动）
export DRAMATICER_SERVER_PASSWORD="请替换为你的高强度访问密码"

# 2. 构建并后台启动（持久化数据全部落在当前目录 ./data）
docker compose up -d --build
```

启动后访问 `http://<服务器IP>:8787`，输入密码登录并在网页内配置模型密钥即可开玩。若需暴露公网，请在前方配置 HTTPS 反向代理（如 Caddy / Nginx / Cloudflare Tunnel）。

### 方式六：开发者从源码构建与一键打包

环境要求：**Node.js ≥ 22.19**、**pnpm 10.32+**（编译桌面壳另需 Rust + VS Build Tools；编译 Android APK 另需 JDK 17 + Android SDK `platforms` / `build-tools`）。

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/Theater-ahyeon/Dramaticer.git
cd Dramaticer
corepack enable
pnpm install

# 2. 编译全部 9 个工作区包与前端，启动本地服务（http://127.0.0.1:8787）
pnpm build
pnpm serve

# 3. 打包各端发行包（输出到 dist-release/）
pnpm run package:desktop   # Windows 桌面版 (Tauri v2)
pnpm run package:android   # Android 独立离线版 APK (arm64-v8a；支持 --abi all)
pnpm run package:release   # Windows 绿色便携版
pnpm run package:all       # 一键构建全部可用端发行包并生成 SHA256SUMS.txt
```

---

## 3. 系统架构与 Cordis v4.0 微内核

### 3.1 全景分层架构

```mermaid
flowchart TB
    assets["外部生态与创作入口：角色卡 (V1–V3 PNG/JSON) · 世界书 · 预设 · 对话记录 · 长篇小说 TXT · .dramaticer.zip"]

    subgraph core["纯叙事运行微内核 (@dramaticer/core —— 零外部生态耦合、零工作区依赖 I1/I15)"]
        tree["不可变楼层树 (I4 双 Trigger)<br/>原文永不修改 · 分支树 & Swipe · 三视图派生 (显示 / Prompt / 记忆)"]
        memory["三速记忆 & 原生世界图谱<br/>此刻局面 · 记事页版本 · 五路 RRF 检索 · L0–L3 按需供给"]
        cache["三层单调缓存主干<br/>双水位 (lore / writing) · SceneAnchorBlock · 高前缀缓存命中"]
        direction["剧情走向 & 活体世界 (I9)<br/>两栏走向 · 推进方向菜单 · 离场 NPC 推演 · 协同大纲"]
        modes["三种手动写法 (I6)<br/>快速 (按需只读工具) · 规划 (间隙预跑+后台复查) · 深度 (单 Agent 草稿区)"]
        cordis["Cordis 双作用域装配 & 5 点核心总线<br/>content.codec · context.contributor · world.schemaAndGuard · world.gapJob · view.stageAndBlock"]
    end

    subgraph addons["一等独立可选扩展包 (零反向依赖 core)"]
        canon["@dramaticer/canon<br/>原著拆章抽取 · 全书汇编 · 动态防剧透游标"]
        visual["@dramaticer/visual-stage<br/>视觉 DNA · 舞台模式 · 分角色 TTS · ComfyUI / NovelAI 插图"]
        stcompat["@dramaticer/st-compat<br/>5 个可开关兼容子插件 · 十类分型导入 · CLI 排障工具"]
    end

    protocol["跨端契约唯一权威源 (@dramaticer/protocol, G9=0)"]
    server["本地服务端 (@dramaticer/server)<br/>HTTP + SSE 流式回合 · 间隙队列 · 局域网配对网关 · 创世工坊 & 七技能助手"]
    web["纸与墨前端 (@dramaticer/web)<br/>React 19 · 首屏 126.7 KB gzip · PWA · Card-UI v2 隔离沙箱"]
    desktop["桌面宿主 (apps/desktop)<br/>Tauri v2 (WebView2) · Node Sidecar · Windows Job Object · 系统托盘"]

    assets --> stcompat
    assets --> canon
    assets --> core
    stcompat --> cordis
    canon --> cordis
    visual --> cordis
    core --> protocol
    protocol --> server
    protocol --> web
    server --> web
    web --> desktop
    server --> desktop
```

### 3.2 Cordis v4.0 故事级插件生态与 3 种故事模式

每个故事在 `story_kv["plugins.scope_overrides"]` 中维护独立的插件开关，切换故事自动装载与卸载，关闭插件默认采用 `retain` 策略保留历史数据不丢失。**13 个正交能力包中，仅「原生世界图谱」与「原样设定书触发」互斥，其余全部可按需自由混搭：**

| 开箱预设模式 | 标识 | 开启的核心能力组合 | 适用场景 |
|---|---|---|---|
| **原生模式** | `next-gen-native` | 由原生记忆、设定与叙事模块协调 | 从空白开局或继续原生故事 |
| **原生大脑 + 原卡界面** | `native-brain-st-ui` | 保留原生叙事并启用原卡前端沙箱 | 使用原卡的交互界面 |
| **酒馆全兼容** | `st-full-compat` | 使用酒馆世界书、预设、变量和原卡沙箱 | 按原卡的规则和关键词继续游玩 |

书架中点「新建故事」挑选开场或新建空白故事。点「选择文件导入」可读入现有角色卡。打开故事后，顶栏「模型与预设」用于选择预设，「工作台」管理故事内容，「更多」提供排版、专注阅读与模型请求详情。手机上的「模型与预设」也在「更多」中。点最后一段下方的「更多操作」可撤回、比较支线或重新提取。

在故事里按 **Ctrl+K** 搜索「世界书」或「上下文预算」可直达相应设置。手机上点「工具」展开写作选项，按 Esc 可收起。回复生成时，可以把下一句和附件一起排队。上一轮成功后才会自动发送，也可以在发送前取回。书架置顶会立即生效，保存失败会恢复原位。刚归档的故事可在提示消失前点「撤销」，之后也能从「已归档」恢复。

如果末条回复达到输出上限，点正文下方的「调整输出上限」，修改本故事的最大输出后保存。修改只影响后续生成，不会自动重发。未闭合的变量更新块不会出现在原卡正文、检索和书签摘录中。原文保留，可在检视器排查。

独立世界书可在工作台「设定与写作」中点击「导入世界书」，一次选择多份 JSON。内容相同的文件重复导入会复用已有条目。使用带前端的角色卡时，在工作台「检视器」切到「酒馆全兼容」，按故事授予变量写入和代发消息权限。关闭原生记忆后，写作请求仍可携带当前故事的卡变量。大型世界书如果没有命中预期条目，可在工作台「设定与写作」点「故事设置」提高上下文预算，保存后点「返回故事」。兼容世界书扫描默认使用预算的一半，较大的预算会增加模型输入用量。

导出 PNG 或 CharX 时，新导入卡的内嵌世界书保留原有顺序、编号、扫描设置和扩展字段，附加世界书条目使用空闲编号。旧档缺少原始内嵌书时，导出器从现存设定重建。旧档中曾自动转为实体的条件线索按玩家当前关键词触发，手改档案继续保留。

<details>
<summary>展开查看 13 个内置正交能力包清单（8 原生 + 5 兼容）</summary>

| 能力包 ID | 来源 | 作用域 | 能力分组 | 说明 |
|---|---|---|---|---|
| `native.world-codex` | 原生 | 故事级 | `world-knowledge`（与 `st-worldbook` 互斥） | 统一世界公理与角色花名册，L0–L3 按需供给 |
| `native.memory-scene` | 原生 | 故事级 | `memory-settler` | 每楼硬事实、场末复盘、中文双字 FTS5 + 向量检索 |
| `native.narrative-craft` | 原生 | 故事级 | `narrative-craft` | 写作拨盘、IC/OOC 分离、局部改写、切场与开局校准 |
| `native.living-world` | 原生 | 故事级 | `living-world` | 离场 NPC 议程推演、剧情走向两栏与推进方向生成 |
| `native.stage-panel` | 原生 | 故事级 | `stage-renderer` | 零 JS 安全声明式只读舞台面板（5 种内置组件） |
| `native.visual-stage` | 原生 | 故事级 | `stage-renderer`（默认关闭） | 角色视觉 DNA、舞台沉浸模式、分角色 TTS 与剧情插图 |
| `native.plan-mode` | 原生 | 故事级 | `narrative-craft`（默认关闭） | 多阶段规划写法实验开关（仅玩家手动切换） |
| `native.canon` | 原生 | 故事级 | `canon` | 原著拆章抽取、全书汇编与防剧透动态事件游标 |
| `compat.st-importer` | 兼容 | 全局级 | `importer` | 角色卡、世界书、预设、聊天记录与智绘姬资产导入编解码 |
| `compat.st-worldbook` | 兼容 | 故事级 | `world-knowledge`（与 `world-codex` 互斥） | 原样关键词/常驻/定时世界书触发与合成 `TransportRewriter` |
| `compat.st-preset` | 兼容 | 故事级 | `prompt-preset` | 原样提示词预设展开、宏求值与 `SPreset` 输出预处理 |
| `compat.st-mvu` | 兼容 | 故事级 | `state-extension` | 隔离 `mvu.*` 命名空间的兼容变量扩展与只读 `$native` 投影 |
| `compat.st-card-sandbox` | 兼容 | 故事级 | `stage-renderer` | 务实版 Card-UI v2 隔离前端沙箱与交互桥 |

</details>

---

## 4. 核心能力支柱详解

### 4.1 不可变楼层树、分支树与三视图派生（I4 / I8）
- **数据库级防改防删**：`nodes` 表由 SQLite `nodes_immutable`（禁改 `raw`）与 `nodes_no_delete`（禁删节点）双触发器硬保护，并发提交走 `head_revision` CAS 乐观锁；`reasoning_signature` 等思考签名存在独立 `node_metadata` 表，不污染原文。
- **任意分叉与局部重写**：重写（swipe，冷候选按需懒加载对比）、就地编辑、选中正文某一段触发浮动工具条「改这句」，全部作为兄弟节点挂在同一父节点下；随时打开**分支树抽屉**查看与跳转任意历史分支。
- **单一原文派生三视图**：流式块解析器将同一原文确定性派生为**显示视图**（折叠思考链、选项卡片、批注、沙箱状态栏）、**提示词视图**（历史楼层自动剥离噪声块保护前缀缓存）与**记忆视图**（纯净叙事进入检索与台账）。

### 4.2 三速记忆、原生世界图谱与三层缓存主干
- **原生世界图谱（`native.world-codex`）**：将世界设定整理为「公理 + 实体花名册 + 关系网 + 未完线头」，按 L0（常驻世界索引）→ L1（公开档案）→ L2（深度档案）→ L3（秘密）分级按出场和因果供给。
- **三速记忆与双层直读**：
  - **此刻局面（每楼）**：每楼轻量后台提取时间、地点、在场者、生活细节、关键物品与知情边界，经唯一受守结算网关落盘（玩家锁定项绝对不可被后台覆盖）。
  - **故事记事（场末版本化）**：每个人物、地点、势力一页，支持就地编辑、自动锁定与按版本回滚；内置零 LLM / 零增量成本的 `suspectedInfoLeak`（疑串戏）与 `suspectedOoc`（疑偏人设）预警。
  - **五路 RRF 混合检索**：融合中文二字词增强 FTS5 BM25、`sqlite-vec` 向量检索（附 `embedding_model_id` 防模型漂移与自动脏标）、实体路由、事件检索与新近度衰减。
- **三层单调缓存主干**：基于 `story_kv` 的 `lore_revision` / `writing_revision` 双水位与双水位块状滚动预热、场锚块（`SceneAnchorBlock`）及紧凑热尾（`hotSuffix`），经 100 / 500 / 1000 楼离线长程合成基准实测保持高前缀稳定率，大幅压低大模型重复输入成本。

### 4.3 剧情走向、活体世界与「不干扰玩家」（I9）
- **两栏剧情走向**：「想发生的」（含总纲、关键事件里程碑与玩家锁定方向，注入写手时自动过滤后续结局剧透）与「还没收的线」（伏笔按搁置时长排序）。
- **严格的不干扰原则**：玩家自由输入行动时，导演绝不强插指令；仅当玩家点击「推进」时，程序才按需从两栏取出 2–3 个方向供点选（且允许模型不采纳）。历史楼层的导演批注支持「仅撤回」或「撤回并重写」。
- **三层活体世界**：离场重要 NPC 在后台按暗线时钟推进独立议程，可在界面直观查看暗线进度、手动推到台前或以可选 `<background>` 幕间卡片呈现世界在幕后的运转。

### 4.4 三种手动写法与零阻塞间隙调度（I6 / I7 / I11 / I13）

三种写法**严格仅由玩家手动切换**，程序绝不越权切换：

| 写法 | 执行方式 | 适用场景与防失控上限 |
|---|---|---|
| **快速**（默认） | 上下文编译 → 单次流式主调用（可按需调用 `memory_search`、`ledger_read`、`lore_lookup`、`state_get` 本地只读工具） | 首字延迟最低；工具软上限默认 3 轮；不强迫模型调工具 |
| **规划**（实验插件） | 固定阶段流水线：挑记忆 → 在场角色独立意图 → 定本楼计划 → 写正文 → **非阻塞后台复查**（发现矛盾生成兄弟修正稿） | 开启**提前备好（`plan_prepare`）**后在玩家阅读间隙预先完成推进与选项的前置阶段，点击即写正文 |
| **深度**（实验） | 单 Agent 虚拟只读文件树（`故事/状态.md`、`秘密.md`、`人物/*.md` 等）草稿工作区循环：调研 → 起草/修补 `草稿.md` → 对照程序自查清单 → `commit_draft` | 设防失控上限（工具次数 / 时长 / 工具上下文 token）；模型直接输出正文同样正常落楼 |

### 4.5 对话式创世工坊（Worldsmith）与受众隔离 `SKILL.md`
- **创世工坊**：直接从书架进入，以自然聊天方式与 AI 共创世界公理、主要人物、秘密关系、开场情境与技能规范，一键定稿为原生 `world-codex` 故事或直接导出 `.dramaticer.zip`。
- **受众隔离 `SKILL.md`**：技能文件通过 Frontmatter 的 `audience: writer | auditor | both` 实现物理隔离——`auditor` 规则与 `bannedWords` 禁词表**0 字节接触主写手提示词（杜绝“粉红大象效应”）**，只在后台审校/复查阶段严格把关。

### 4.6 原著同人独立引擎（`@dramaticer/canon`）
将长篇小说 `.txt`（自动识别 UTF-8 / UTF-16 / GB18030）导入为可交互同人底座：自动分章可合并拆分 → 按章抽取事件、话术与别名（支持暂停续跑与单章重跑）→ 全书汇编生成人物底色与时间线 → 开局任选切入点与扮演原著/原创角色 → **随楼层分支自然回退的动态防剧透游标窗口**，绝不剧透未到章节。

### 4.7 视觉舞台、分格视觉档案与多声线朗读（`@dramaticer/visual-stage`）
默认关闭零开销，按故事按需启用：
- **视觉 DNA（支持 `lockedFields` 锁定外貌基因）** 与 12 格分格视觉档案、服装库、关键词标签库；
- **舞台沉浸模式**：复用后台 `scene_review` 场景投影与 `background_assets` 切换背景氛围，**零主模型额外 token 消耗**；
- **可选按段点击分角色朗读（TTS）**：支持浏览器原生多声线归因与兼容语音接口（内置 SSRF 校验）；
- **画面整理与剧情插图**：完整适配 **ComfyUI** 自定义工作流与 **NovelAI V3 / V4.x / V5**，支持按段落插图、换种/改词/换模板重绘与删图不撞号。

### 4.8 务实版 Card-UI v2 卡片沙箱与零代码声明式面板
- **首选 Tier 1 零代码 `stage-panel`**：纯 JSON 声明 5 种安全只读组件（`stat_bars`、`kv_grid`、`entity_cards`、`inventory_list`、`relation_list`），无 JS / iframe，天然免 XSS 并自动适配「纸与墨」双主题。
- **兼容 Tier 2 隔离沙箱（Card-UI v2）**：稳定 Portal 宿主 `StorySandboxHost` + 轻量楼层沙箱，**严禁 `allow-same-origin`**；独立 `/sandbox-assets/<bootNonce>/` 资源端点；`sandbox_storage` 数据库持久化与同步预水合 `Proxy` `localStorage`/`indexedDB` 垫片；本地内置只读交互桥与 13 项领域中性原语（其中 `sendMessage`、`writeState`、`mutateFloors`、`writeLore`、`backgroundGenerate` 5 项高权限默认关闭须玩家逐项显式授权，I18）；全量域名扫描 + 三分组分指令 CSP 审批 + 硬拒回环/内网地址防 SSRF。

### 4.9 「纸与墨」设计系统、七技能助手与数据安全网
- **纸与墨（Paper & Ink）美学**：宣纸亮色（`#fcfaf5`）与松烟墨暗色（`#121213`）双主题，朱砂（`#a34131`）单强调色，本机字体栈零字体下载，WCAG AA 自动对比度校验，桌面与移动端自适应，支持 `Ctrl + K` 全局命令面板与「本轮上下文全文」单一检视弹窗（含 `dropped` 原因与一键再注入）。
- **七技能隔离助手**：排障（`troubleshoot`）、使用指南（`guide`）、台账修订、参谋、资料员、卡片工坊、设置向导——独立存储绝不污染正剧，一切修改均生成待确认提案经玩家批准后生效。
- **全维度数据安全网**：旧库启动会被拒绝并提示使用包内迁移入口生成新库，跨版本不会自动备份或自动迁移；支持在线轻量/完整 SQLite 备份与恢复，恢复前由 `.pre-restore-*.sqlite.bak` 生成安全快照；书架支持软归档与恢复；支持对话记录导入/导出与统一 Persona 库；后台连续失败时顶部自动展示脱敏健康灯与安全范围提交的 `Replay from Node` 重放补算。

---

## 5. 配置、四岗位路由与命令行参考

### 5.1 四岗位模型路由与跨供应商后台保底
在 `data/channels.yaml`（或在网页「设置 · 模型与渠道」可视化配置）中将模型解耦为四个岗位：`writer`（正文）、`settler`（结算抽取）、`planner`（导演规划与开局）、`judge`（评测裁判）。
- 后台模型推荐配置指向**另一家供应商**的 `fallback` 保底渠道，主后台遇 `402`/`403`/`5xx` 时无缝接管，确保记忆与走向永不断线；
- **`writer` 正文岗位绝不自动跨模型切换**，避免同一故事中途文风突变；
- 支持在线渠道体检（实测流式、原生工具调用、思考参数与缓存命中透传）。

### 5.2 环境变量速查（`.env`）

| 变量名 | 说明 |
|---|---|
| `DRAMATICER_MAIN_BASE_URL` / `API_KEY` / `MODEL` | 正文写作主渠道（亦可在首次启动后直接于网页内可视化填写） |
| `DRAMATICER_BG_BASE_URL` / `API_KEY` / `MODEL` | 后台结算、场记、归档与导演规划渠道 |
| `DRAMATICER_BG2_BASE_URL` / `API_KEY` / `MODEL` | 跨供应商后台保底渠道（强烈推荐） |
| `DRAMATICER_BG_REASONING_EFFORT` | 可选：后台模型思考强度（`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`） |
| `SILICONFLOW_API_KEY` | 可选：用于 `bge-m3` 向量嵌入与 `bge-reranker-v2-m3` 重排序 |
| `DRAMATICER_SERVER_PASSWORD` | Web 访问密码；监听 `0.0.0.0`（如 Docker 部署）时**强制必填** |
| `DRAMATICER_DATA_DIR` | 可选：覆盖桌面版/便携版默认的同级 `data/` 数据目录 |
| `DRAMATICER_SIGN_CMD` | 可选：打包阶段代码签名钩子命令（如 `signtool sign ... {file}`） |

### 5.3 `dramaticer-serve` 与 `dramaticer` CLI 工具集

```bash
# 服务端参数
dramaticer-serve [--db <路径>] [--port <端口，支持 0 随机空闲端口>] [--host <地址>] [--env <路径>]
                 [--channels <路径>] [--images <路径>] [--media-dir <路径>]
                 [--docs-root <目录>] [--assistant-web-search <地址>] [--web <目录>]

# CLI 子命令（源码仓用 pnpm dramaticer <子命令>，便携包用 .\dramaticer.bat <子命令>）
```

| 子命令 | 用途 |
|---|---|
| `probe <channel> [--model <alias>]` | 在线探测渠道流式、函数调用、思考参数与前缀缓存透传能力 |
| `chat --story <id> --user <text> [--card <path>] [--world <path>]` | 终端单轮交互，支持带角色卡与世界书测试 |
| `work --db <path>` | 手动排空并执行数据库中的后台间隙任务队列 |
| `explain --node <nodeId> --db <path> [--json]` | **零模型调用只读排障**：打印指定楼层完整上下文分段、检索名次、导演决策与插件钩子耗时 |
| `stats rerolls --db <path> [--story <id>] [--json]` | **北极星指标**：按原因、楼层区间与导演参与度统计每百楼重写率 |
| `ledger cards <storyId> --db <path>` / `--approve\|--reject\|--rollback` | 查看与裁决台账变更卡 |
| `open --story <id> --db <path>` | 生成、列出或选定开局包与首楼开场候选 |
| `director plan --story <id> --db <path>` | 查看、导入或生成导演长线计划 |
| `actions --node <nodeId> --db <path>` | 查看指定楼层生成的候选行动选项 |
| `images workflow import\|list\|show ...` | 管理 ComfyUI 生图工作流 |

---

## 6. 开放生态与二次开发文档

- **开放故事包规范**：[`docs/specs/story-pack-format.md`](docs/specs/story-pack-format.md) — 定义 `.dramaticer.zip` v1 完整目录布局、YAML/Markdown/JSONL Schema、跨库 ID 重映射与 `StoryPackSectionCodec` 扩展段契约。
- **社区插件开发指南**：[`docs/plugins/community-plugin-guide.md`](docs/plugins/community-plugin-guide.md) — Cordis v4.0 微内核架构、5 点核心扩展总线、双作用域装配与三层开发阶梯（声明式 `stage-panel` & 受众隔离 `SKILL.md` → Card-UI v2 隔离沙箱 → Worker 代码插件与工作区能力包）。
- **声明式插件与代码插件参考**：[`docs/plugins/declarative-plugins.md`](docs/plugins/declarative-plugins.md) · [`docs/plugins/code-plugins.md`](docs/plugins/code-plugins.md) · [`docs/plugins/examples/`](docs/plugins/examples/)。
- **工程降熵与架构治理规程**：[`docs/agents/governance.md`](docs/agents/governance.md) · [`docs/dev/DECISIONS.md`](docs/dev/DECISIONS.md)（172 条 ADR）。

---

## 7. 工程治理、质量门禁与评测体系

### 7.1 仓库结构

```text
Dramaticer/
├── AGENTS.md                            # 自主开发协议、18 条设计不变量与安全红线
├── GLOSSARY.md                          # 全站统一命名表（界面、文档与代码标识符对照）
├── apps/
│   ├── desktop/                         # 方案 C：Tauri v2 桌面壳（Rust + Node Sidecar + Windows Job Object + 托盘）
│   └── android/                         # Android 独立离线客户端（内置 Node 24 LTS + node:sqlite + 前台保活 + 局域网切换）
├── packages/
│   ├── core/                            # 纯叙事运行微内核（零酒馆概念、零工作区依赖，严守 I1/I15）
│   ├── protocol/                        # server 与 web 共享的跨端协议唯一权威源（G9 = 0）
│   ├── canon/                           # 原著同人独立扩展包（拆章、抽取、汇编、动态防剧透游标）
│   ├── visual-stage/                    # 视觉舞台独立扩展包（视觉 DNA、舞台模式、插图管线与分角色 TTS）
│   ├── st-compat/                       # 经典生态兼容扩展层（5 个可开关兼容子插件、十类分型导入与 CLI）
│   ├── server/                          # 本地 HTTP + SSE 服务端、间隙调度器与默认关闭的局域网配对网关
│   └── web/                             # React 19 + Vite 「纸与墨」前端、PWA、体积门禁与 Playwright E2E
├── scripts/
│   ├── check-invariants.mjs             # I1–I18 与 G1–G10 零外部依赖自动化架构门禁
│   ├── stage-runtime.mjs                # 100% 离线零符号链接扁平生产运行时装配器
│   ├── package-desktop.mjs              # Windows 桌面版打包脚本（含可选签名钩子）
│   ├── package-android.mjs              # Android 独立离线 APK 打包与签名脚本（支持 arm64-v8a / x86_64）
│   ├── package-release.mjs              # Windows 绿色便携版打包脚本（含 Win32 托盘启动器）
│   ├── package-all.mjs                  # 一键全端构建与 SHA256SUMS.txt 汇总
│   ├── smoke-package.mjs                # Windows 安装包真机冷启 + 强杀防孤儿 + SQLite 完整性冒烟验收
│   └── smoke-android.mjs                # Android 15 模拟器 APK 安装、内置引擎启动与持久化全闭环验收
├── Dockerfile                           # 生产级多阶段非 root Docker 镜像
├── docker-compose.yml                   # 一键 Compose 部署模板
└── docs/                                # DESIGN、Cordis v4.0 架构总案、开放规范、插件文档与 ADR
```

### 7.2 自动化门禁与实测验收数据

每次提交均须通过全套自动化工程门禁：

```bash
pnpm check                 # invariants + typecheck + biome lint + unit tests
pnpm e2e                   # build + 首屏体积预算门禁 + Playwright 桌面与移动端 E2E
pnpm run package:all       # 构建桌面版 & 便携版并生成校验和
```

当前实测基线：
- **架构降熵门禁（`node scripts/check-invariants.mjs`）**：`check-invariants: ok` — `G1 = 0`（零子域/文件环）、`G2 = 0`（零存储层反引）、`G3`（零千行巨型文件）、`G6`（`I4` 双触发器与签名守护）、`G9 = 0`（零平行协议 DTO）、`G10 = 0`（零总线命名空间与动态加载逃逸）、`I1/I2/I3/I10/I15` 全通过。
- **类型与静态检查**：TypeScript strict 全仓 **0 错误**，Biome 检查 **1,950 文件 0 错误**。
- **前端首屏预算（`budget.mjs`）**：首屏 JS **126.7 / 200 KB**、CSS **6.2 / 14 KB**（gzip）、打包字体 **0 个**。
- **离线单元测试**：**573 个测试文件 / 3,984 个离线用例**（9 个文件、16 个用例跳过；含 V1 内核迁移、v1/v60/v109 合成旧库离线迁移与失败清理、恢复前 `.pre-restore-*.sqlite.bak` 安全快照、`node:sqlite` 与纯 JS L2 向量回退、三层缓存、500/1000 楼长程基线、Card-UI 安全、局域网配对、Android 契约与 Docker 契约）。
- **Playwright 端到端验收（2026-12-17）** 桌面 1440×900 执行 178 项，移动 390×844 执行 174 项。共 352 项，6 项按平台或独立试玩配置跳过。两种视口使用独立的本地服务与模拟渠道。
- **跨端安装包实测冒烟**：
  - Windows 桌面版（历史实测，2026-12-06）：**52.99 MiB**，3.87s 冷启；无 `.env` 冷启 `/api/health` 200、`taskkill /F /PID`（无 `/T`）后 **0 孤儿 `node.exe`**、SQLite `quick_check: ok`。本机无 cargo 桌面壳，未重测。
  - Windows 绿色便携版（历史实测，2026-12-14）：ZIP **60.34 MiB（63,271,040 字节）**，冷启 **3.413s**；`/api/health` 200 且 `schemaVersion=1`，`/api/stories` 与 PWA manifest 均 200，`taskkill /F /PID`（无 `/T`）后 **0 孤儿 `node.exe`**，SQLite `quick_check: ok`、`user_version=1`。
  - Android 独立离线版（历史实测，2026-12-06）：`arm64-v8a` **50.21 MiB** / `x86_64` **49.19 MiB**；Android 15 模拟器启动 **4.57s**（含首次解压）到达 `/api/health` 200，故事写入持久化与 WebView 加载全部通过。本机无模拟器，未重测。

<details>
<summary>展开查看十八条设计不变量（I1–I18）完整清单</summary>

| # | 不变量 | 强制方式 |
|---|---|---|
| **I1** 🔒 | `core` 绝不依赖 `st-compat`，绝不出现任何外部生态概念 | `check-invariants.mjs` |
| **I2** 🔒 | 私有数据（`eval-private/`、`data/`、`.env`）绝不入库；源码中绝不出现私有数据绝对路径 | `check-invariants.mjs` |
| **I3** 🔒 | 每一个运行时与开发时依赖均须在 `docs/dev/DEPENDENCIES.md` 中登记理由 | `check-invariants.mjs` |
| **I4** 🔒 | 楼层原文（`nodes.raw`）永不修改、永不删除；swipe、编辑、局部改写均新建节点 | SQLite 双 Trigger + G6 + 测试 |
| **I5** | 状态按楼层存差异（`state_diffs`），不存快照；快照仅为计算缓存 | 架构审查 + 测试 |
| **I6** | 快速、规划、深度三种写法**只能由玩家手动切换**，程序绝不自动切换 | G8 + 测试 |
| **I7** | 不做多 Agent 自由来回讨论；固定阶段有上限并写入 Trace；后台复查绝不阻塞正文显示 | 架构审查 + 测试 |
| **I8** | 显示、prompt、记忆三视图均从原文派生；正则、渲染与批注绝不修改原文 | 架构审查 + 测试 |
| **I9** | 推进方向由程序从剧情走向取出供玩家点选；玩家自由输入不加干扰；导演只给建议 | 架构审查 + 测试 |
| **I10** 🔒 | 单元测试绝对离线，不访问外部网络、不使用私有数据 | `check-invariants.mjs` |
| **I11** | 能放到回合间隙的工作绝不放进回合内；后台调用受每楼硬预算（G8）管控 | G8 + 测试 |
| **I12** | 台账是唯一结构化事实视图，写入须有出处并经唯一受守结算器校验修复 | G5 + 测试 |
| **I13** | 尊重模型能动性：不强制调工具或输出固定结构；模型直接输出正文照常接住落楼 | 架构审查 + 测试 |
| **I14** | 玩家本地外部额度属于玩家：评测优先离线回放，实时调用须显式申请并设上限 | 评测规程 |
| **I15** 🔒 | **兼容只是入口，不是地基**：`core` 零工作区依赖，外部兼容语义仅存于独立兼容包 | `check-invariants.mjs` |
| **I16** | 插件不能修改楼层原文；插件写台账必须经由结算器校验与修复 | 插件内核强制 |
| **I17** | 回合内插件钩子设严格时间预算，超时跳过并写入 Trace，可在 `explain` 中查看 | 插件钩子测试 |
| **I18** | 高权限沙箱能力与代码插件权限默认关闭、须显式声明与授权；未声明调用拒绝并记录 | 沙箱与 Worker 测试 |

</details>

---

## 8. 隐私安全、演进里程碑与开源协议

### 隐私与本地优先
- **100% 本地优先，零遥测**：除你在渠道配置中显式指定的模型、嵌入与生图接口外，Dramaticer 不向任何第三方发送任何数据。
- **密钥全链路隔离**：API Key 仅存于本机 `.env` 并在服务端内存使用，前端 API、助手工具、日志与健康横幅全链路脱敏。
- **默认零暴露**：默认只绑定 `127.0.0.1`；局域网联机默认关闭且采用单次消费配对码与防暴力限流；Docker 暴露 `0.0.0.0` 时强制校验访问密码。

### 演进里程碑
- [x] **P0-a 内核红线止血与缓存主干**：L0 契约下沉、同步 `UnitOfWork`、`I4` 双 Trigger、玩家锁守卫、双水位缓存主干与 `G1–G10` 自动门禁。
- [x] **P0-b 底线闭环与数据安全网**：Swipe 懒加载对比、分支树导航、统一「本轮上下文全文」视图、聊天导入导出、软归档恢复与跨版本离线迁移验证。
- [x] **P1-a 架构解耦与后台韧性**：清零全部包环与存储层反引（`G1 = 0`、`G2 = 0`）、拆解巨型文件、收敛 5 点核心扩展总线（`G10 = 0`）、后台健康灯与安全范围 `Replay from Node`。
- [x] **P1-b Cordis v4.0 插件生态与双速记忆**：故事级插件装配与 4 套开箱预设、`native.world-codex`、三层单调缓存、中文二字词 FTS5、`native.narrative-craft` & `native.living-world`、`native.stage-panel`、正交兼容子插件与务实版 Card-UI v2 沙箱。
- [x] **P2 垂类包抽离与创作舞台**：抽离独立工作区包 `@dramaticer/canon` 与 `@dramaticer/visual-stage`、上线舞台沉浸模式与分角色朗读 TTS、对话式创世工坊与受众隔离 `SKILL.md`。
- [x] **P3 跨端发行、局域网配对与开放规范**：Windows Tauri v2 桌面版（53 MiB）、绿色便携版（51 MiB）与 **Android 独立离线版 APK（50 MiB，内置 Node 24 LTS + `node:sqlite` + Android 15 实测通过）**三端落地；默认关闭的局域网单次配对码访问、生产级 Docker/Compose 部署、`.dramaticer.zip` v1 规范与 Cordis v4.0 社区插件指南。
- [ ] **后续探索方向**：macOS / Linux 桌面预编译分发、社区插件目录与公开合成评测基准。

### 许可证
本项目采用 [**GNU Affero General Public License v3.0 (AGPL-3.0-only)**](LICENSE) 开源许可证发布。`packages/st-compat` 中的兼容插件均基于公开文档描述的运行时行为独立实现，未复制任何上游源码。
