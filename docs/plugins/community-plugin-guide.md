# Dramaticer 社区插件开发指南（Cordis v4.0）

> 本文档面向希望为 Dramaticer 编写扩展、面板、写作技能或工作区能力包的开发者。
> - 纯 JSON 声明式插件完整字段参考见 [`declarative-plugins.md`](declarative-plugins.md)
> - Worker 隔离代码插件清单与 API 参考见 [`code-plugins.md`](code-plugins.md)
> - 开放故事包格式规范见 [`../specs/story-pack-format.md`](../specs/story-pack-format.md)

---

## 1. 微内核架构与不可逾越的红线

Dramaticer v4.0 采用 **Cordis 式微内核 + 故事级可插拔插件生态**。核心包 `@dramaticer/core` 只提供不可变楼层树、台账事务、上下文编译管线与插件装配机制；原生次世代能力与第三方生态兼容均以可开关的能力包接入。

所有插件必须严格遵守以下设计不变量（由自动化门禁 `scripts/check-invariants.mjs` 与运行时沙箱双重强制）：

| 不变量 | 插件侧硬约束 |
|---|---|
| **I1 / I15** | `@dramaticer/core` 零外部生态耦合、不依赖任何其他工作区包；兼容语义只能留在独立扩展包中 |
| **I4 / I16** | 插件**永远不能**修改或删除已落盘的楼层原文 `nodes.raw`；对台账的一切写入必须经过唯一受守结算器校验（`validateLedgerDiff`） |
| **I17** | 回合内钩子受墙钟时间预算保护（默认 `DEFAULT_TURN_HOOK_BUDGET_MS = 5000ms`；楼层渲染默认 `500ms`），超时自动跳过并写入 Trace，可通过 `dramaticer explain --node <id>` 查看 |
| **I18** | 任何高权限沙箱桥能力或代码插件权限默认关闭，必须在安装/配置时向玩家显式声明并获授权；未声明调用直接拒绝并记入审计 Trace |

---

## 2. 五点核心扩展总线（Core Extension Bus）

经 Deletion Test 收敛后，内核对外只暴露 **5 个稳定扩展点**（`packages/core/src/domain/extensions.ts`）：

| 扩展点 ID | 职责 | 典型挂载物 |
|---|---|---|
| `content.codec` | 资产编解码与导入导出 | 角色卡/世界书/预设/聊天记录编解码、`.dramaticer.zip` 故事包与 `StoryPackSectionCodec` |
| `context.contributor` | 回合上下文贡献（区分 `cold` 静态缓存区与 `hot` 动态区） | 世界知识、记忆槽位、原著窗口、只读工具、显式 `TRANSPORT_REWRITER` |
| `world.schemaAndGuard` | 故事域台账字段约束与写域守卫（回合提交同一同步事务内运行） | 命名空间前缀白名单、自定义台账字段 schema、兼容变量域守卫 |
| `world.gapJob` | 回合间隙后台任务（受每楼后台调用预算与故障转移管控） | 场记结算、离场 NPC 推演、画面整理、预编译缓存刷新 |
| `view.stageAndBlock` | 舞台面板、块视图与楼层渲染沙箱 | 声明式只读 `stage-panel`、块渲染器、`FloorRendererProvider` |

> **强类型命名空间门禁（G10）**：核心总线事件与服务名全部收口在 `CORE_BUS_EVENTS`（8 个常量：`core:turn.beforeCompile`、`core:turn.afterCommit`、`core:floor.added`、`core:floor.updated`、`core:branch.switched`、`core:state.changed`、`core:lore.changed`、`core:background.jobFailed`）与 `CORE_BUS_SERVICES`（7 个常量）中，禁止在源码中散发未注册的隐式字符串事件名。

---

## 3. Cordis 双作用域、13 个能力包与 4 套预设

### 3.1 双作用域装配

- **全局作用域（`scope: "global"`）**：无单故事状态的能力（如 `compat.st-importer` 编解码器），进程启动时注册一次。
- **故事作用域（`scope: "story"`）**：每个故事拥有独立的插件开关覆写（存储在 `story_kv["plugins.scope_overrides"]`）。故事打开或切换配置时，`StoryPluginAssembler` 按需装配激活的能力包，并在故事切换或卸载时逆序调用全部 `onDispose()` 释放资源。卸载留存策略默认为 `uninstallPolicy: "retain"`（关闭插件不破坏历史数据）。

### 3.2 九大能力组与最小互斥规则

九个正交能力组（`CAPABILITY_GROUPS`）：`world-knowledge`、`prompt-preset`、`memory-settler`、`state-extension`、`living-world`、`narrative-craft`、`stage-renderer`、`canon`、`importer`。

- **唯一互斥对**：`world-knowledge` 组内的 `native.world-codex`（原生世界图谱）与 `compat.st-worldbook`（原样设定书触发）标记为 `exclusivity: "exclusive"` 且互列 `conflictsWith`，同一故事内二选一。
- **其余全正交叠加**：其余能力包均为 `additive`，可自由混搭——例如开启原生大脑（`native.world-codex` + `native.memory-scene` + `native.living-world`）的同时，单独叠加 `compat.st-card-sandbox`（原卡前端沙箱）或 `compat.st-mvu`（变量扩展）。

### 3.3 四套开箱预设（`STORY_PLUGIN_PROFILES`）

| 预设 ID | 界面名称 | 核心组合 | 适用场景 |
|---|---|---|---|
| `next-gen-native` | 次世代原生（默认推荐） | 全套原生世界图谱、双速记忆、叙事工艺、活体世界、声明式面板、原著窗口 | 追求最佳长程记忆、前缀缓存命中与干净文笔 |
| `native-brain-card-ui` | 原生引擎 + 原卡前端 | 在次世代原生基础上单独开启 `compat.st-card-sandbox` | 既想用原生大脑与低 token 消耗，又想保留原角色卡精美前端美化 |
| `minimalist-pure-write` | 极简纯写 | 仅开 `native.world-codex` + `native.narrative-craft` + `native.canon` | 零后台模型消耗、低延迟直写 |
| `full-st-verbatim` | 酒馆全原样兼容 | 单故事开启 `compat.st-worldbook` + `compat.st-preset` + `compat.st-mvu` + `compat.st-card-sandbox` | 逐字复现依赖复杂酒馆脚本的经典角色卡，不影响其他故事 |

---

## 4. 三层插件开发阶梯（推荐从 Tier 1 起步）

### Tier 1A：零代码声明式舞台面板（`kind: "stage-panel"`）

如果你想在故事侧栏（`dock`）或舞台顶部（`stage_top`）展示角色数值、状态卡片、随身物品或关系网，**优先使用 `stage-panel`**——它是 100% 纯 JSON 只读投影，不运行任何 JS / iframe，天然免 XSS、零性能开销，并直接继承「纸与墨」亮暗主题。

支持的 **5 种组件**（`STAGE_PANEL_WIDGET_KINDS`）与 **5 种数据源**（`STAGE_PANEL_DATA_SOURCES`）：

| 组件 `kind` | 允许的 `source` | 关键配置字段 |
|---|---|---|
| `stat_bars` | `ledger`、`codex_entities` | `path`、`entityKind`、`bars: [{ key, label, max?, maxKey?, tone? }]`（`tone` 取 `cinnabar` / `ok` / `warn` / `bad` / `slate`） |
| `kv_grid` | `ledger`、`codex_axioms`、`codex_threads` | `path`、`fields?: [{ key, label }]`、`maxItems` |
| `entity_cards` | `codex_entities`、`ledger` | `entityKind`、`includeFallback`、`maxItems` |
| `inventory_list` | `ledger` | `path`、`holderFilter`、`maxItems` |
| `relation_list` | `codex_relations`、`ledger` | `maxItems` |

示例（可内嵌在角色卡或作为声明式插件导入）：

```json
{
	"format": "dramaticer.plugin",
	"formatVersion": 1,
	"name": "community.detective-board",
	"version": "1.0.0",
	"kind": "stage-panel",
	"title": "探案线索板",
	"payload": {
		"panelId": "detective-board",
		"title": "探案面板",
		"placement": "dock",
		"priority": 10,
		"sections": [
			{
				"id": "vital",
				"title": "侦探状态",
				"widgets": [
					{
						"id": "sanity-bars",
						"kind": "stat_bars",
						"title": "状态条",
						"source": "ledger",
						"path": ["character", "主角"],
						"bars": [
							{ "key": "体力", "label": "体力", "max": 100, "tone": "ok" },
							{ "key": "理智", "label": "理智", "max": 100, "tone": "cinnabar" }
						]
					},
					{
						"id": "clues",
						"kind": "kv_grid",
						"title": "未解线头",
						"source": "codex_threads",
						"maxItems": 8
					}
				]
			}
		]
	}
}
```

> 所有文本字段均经 `assertStagePanelPayload` 严格校验，自动拦截 HTML 标签、`javascript:` 或事件属性注入。

---

### Tier 1B：受众隔离的 `SKILL.md` 写作/审稿技能

Dramaticer 原生支持以 Markdown + YAML Frontmatter 编写故事技能（保存在 `story_kv["plugins.skills"]`，并随 `.dramaticer.zip` 导出至 `skills/<slug>.md`）。

核心安全与效果机制是**受众隔离（`audience`）**：

| `audience` | 注入到主写手提示词（`CompiledTurnIR`） | 注入到后台审校 / 复查模型 | 适用内容 |
|---|---|---|---|
| `writer`（默认） | 是（剥离 `bannedWords` 与 `audience` 字段） | 否 | 正向文风示范、叙事节奏、感官描写引导 |
| `auditor` | **否（0 字节接触，杜绝“粉红大象效应”）** | 是（含完整 `bannedWords` 禁词清单） | 禁用陈词、OOC 红线、格式合规检查 |
| `both` | 是（仅正文，**严格剥离 `bannedWords`**） | 是（含正文与 `bannedWords`） | 既指导正向写作又用于后台复查的准则 |

示例 `skills/wuxia-craft.md`：

```markdown
---
id: "community.wuxia-craft"
version: "1.0.0"
name: "武侠招式与去陈词规范"
description: "写实短打招式指导与后台禁用词审计"
audience: "both"
bannedWords:
  - "不由自主"
  - "如遭雷击"
  - "嘴角勾起一抹"
enabled: true
source: "manual"
---

- 打斗描写注重步法、借力与兵刃重量，每段只交代一至两招的因果变化。
- 避免用抽象形容词替代具体动作。
```

---

### Tier 2：沙箱楼层渲染器与 Card-UI v2 交互桥

当确实需要自定义交互式 HTML/JS（如复杂战棋地图、动态状态栏、兼容经典卡脚本）时，使用 `floor-renderer` 或 `FloorRendererProvider`。所有前端脚本运行在**严禁 `allow-same-origin`** 的隔离沙箱 iframe 内，宿主通过受控桥暴露 13 项领域中性原语（`SANDBOX_BRIDGE_CAPABILITIES`）：

- **8 项标准/只读能力**（声明后即可使用）：`readState`、`openImage`、`storage`（预水合至数据库 `sandbox_storage` 表）、`events`、`overlay`、`readFloors`、`readLore`、`fillInput`。
- **5 项高权限能力（默认关闭，须玩家在界面逐项显式授权，I18）**：`sendMessage`、`writeState`（强制经由唯一受守结算器并受 `allowedStatePrefixes` 限制）、`mutateFloors`（按 I4 新建节点）、`writeLore`、`backgroundGenerate`（受全局后台预算门控 G8 约束）。
- **外链域名白名单**：沙箱内任何外部静态资源/请求默认由 CSP 拦截，仅放行玩家在当前故事中审批通过的域名，且硬性拒绝一切回环/内网地址（防 SSRF）。

---

### Tier 3：Worker 隔离代码插件与工作区能力包

1. **第三方独立代码插件（Worker Sandbox）**：
   - 将 `dramaticer.plugin.json` 与 `plugin.mjs` 放入插件目录，在独立 Node `worker_threads` 中运行，通过 `activate(api, config)` 注册槽位、只读工具与块类型。
   - 必须逐项声明 `network` / `files` / `model` / `ledger-write` 四类权限（详见 [`code-plugins.md`](code-plugins.md) 与内置示例 [`docs/plugins/examples/code-travel-log/`](examples/code-travel-log/)）。

2. **工作区级一等能力包（`StoryExtensionPluginFactory`）**：
   - 如 `@dramaticer/canon`、`@dramaticer/visual-stage`、`@dramaticer/st-compat` 一样，实现 `StoryExtensionPluginFactory<StoryStore>` 并在宿主装配时注入 `HostExtensions.storyPlugins`：

```ts
import type { StoryExtensionPluginFactory, StoryStore } from "@dramaticer/core";

export const myWeatherPlugin: StoryExtensionPluginFactory<StoryStore> = {
	pluginId: "community.dynamic-weather",
	apply(ctx) {
		ctx.registerSlot("scene", {
			plugin: "community.dynamic-weather",
			provide(req) {
				return {
					source: "community.dynamic-weather",
					messages: [{ role: "system", content: "当前天气：微雨。" }],
				};
			},
		}, { priority: 10 });

		ctx.onDispose(() => {
			// 故事切换或关闭插件时自动清理资源
		});
	},
};
```

`StoryExtensionPluginContext` 提供的全部注册能力：`registerSlot`、`registerTool`、`registerDisabledTool`、`registerBackgroundJob`、`registerDirectionContributor`、`registerTurnCommitHook`、`registerTransportRewriter`、`registerAfterTurnHook`、`registerWorldGuard`、`onDispose`。

---

## 5. 本地开发、调试与验收清单

```bash
# 1. 运行设计不变量与架构门禁（确保零 I1/I15/G1/G2/G9/G10 违规）
pnpm run invariants

# 2. 运行类型检查、Lint 与相关单元测试
pnpm run typecheck
pnpm run lint
pnpm vitest run --project unit packages/core/test/plugins.test.ts

# 3. 零模型调用排障：检查你的插件槽位贡献、钩子耗时与超时记录
pnpm dramaticer explain --node <nodeId> --db data/dramaticer.db --json
```

发布插件前请逐项核对：
- [ ] 能用声明式 `stage-panel` 或 `SKILL.md` 解决的，不滥用高权限脚本或代码插件。
- [ ] 写入台账时严格遵守命名空间边界与结算器校验，不尝试直接写 `nodes` 表。
- [ ] 全部回合内钩子控制在远小于 `5000ms` 的耗时内；耗时模型推理一律注册为 `world.gapJob` 后台任务。
- [ ] 在故事关闭/切换插件时通过 `onDispose` 释放所有定时器与内存句柄，且提供可脱离网络运行的离线单元测试（I10）。
