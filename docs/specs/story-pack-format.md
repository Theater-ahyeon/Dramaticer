# `.dramaticer.zip` 开放故事包格式规范（v1）

> **权威代码实现**：[`packages/core/src/plugins/story-pack-codec.ts`](../../packages/core/src/plugins/story-pack-codec.ts)、[`packages/core/src/plugins/story-pack-markdown.ts`](../../packages/core/src/plugins/story-pack-markdown.ts)、[`packages/core/src/store/story-pack-io.ts`](../../packages/core/src/store/story-pack-io.ts) 与 [`packages/core/src/domain/host-extensions.ts`](../../packages/core/src/domain/host-extensions.ts)。

## 1. 设计目标与原则

`.dramaticer.zip` 是 Dramaticer 的原生无损故事交换与归档格式（格式标识 `dramaticer-story-pack`，当前规范版本 `1`），遵循四条核心原则：

1. **人类可读、零厂商锁定**：压缩包内全部采用标准 UTF-8 文本格式（YAML、Markdown + Frontmatter、JSONL）与原始媒体文件；任何文本编辑器或脚本都可直接查看、审阅、比对差异与二次创作。
2. **完整无损往返（Lossless Round-Trip）**：完整保留不可变楼层树（含所有分支与 swipe）、三速记忆、台账差异、导演线与大纲、世界图谱实体与关系、玩家就地编辑与锁定、`SKILL.md` 技能、沙箱持久化数据与关联媒体。
3. **跨库安全导入与原子事务**：导入时在单个 SQLite 事务内重新生成全部主键（`storyId`、`nodeId`、`entityId`、`loreId`、`eventId`、`packId`、`cardId`），完整保留树形父子拓扑与所有外键引用；若任一步骤出错，数据库与已写入磁盘的媒体文件同步回滚。
4. **严格安全边界（I2 / I4 / I16）**：故事包**永不包含** `.env`、模型 API Key、用户密码或本机绝对路径；所有压缩包条目路径须通过防目录穿越校验（`assertSafeArchiveEntryPath`）；楼层节点按父先于子的拓扑序只追加插入，严守 `I4` 不可变触发器。

---

## 2. 压缩包目录结构

导出文件命名默认为 `<safeSlug(story.title)>.dramaticer.zip`，内部结构如下：

```text
<story>.dramaticer.zip
├── manifest.yaml                 # 必填：格式版本、故事元信息、计数摘要、沙箱存储与媒体清单
├── world.yaml                    # 必填：世界公理、故事级 KV（不含 writing.* 与 skills）、设置、模板与开局包
├── timeline.jsonl                # 必填：按拓扑序排列的楼层树与每楼附属记录（每行一个 JSON 对象）
├── entities/                     # 可选：世界图谱实体档案（每个实体一个 Markdown 文件）
│   └── <slug>-<shortId>.md
├── relations.yaml                # 可选：实体关系、未完线头、NPC 议程与待浮现世界事件
├── rules.yaml                    # 可选：规则、设定条目、导入审计、大纲基线、沙箱拒绝与导演静音线
├── style.md                      # 可选：YAML Frontmatter 存 writing.* KV，正文含角色设定、人设与文风示范
├── skills/                       # 可选：故事级 SKILL.md 受众隔离技能文件
│   └── <slug>.md
├── player-edits.yaml             # 可选：玩家就地编辑记录与记忆拒收日志
└── media/                        # 可选：故事封面、楼层插图、舞台背景等媒体文件
    ├── story-media/<slot>-<name>.<ext>
    └── ...（由扩展段 codec 写入，如 visual-stage / canon 附件）
```

> **核心必选文件**：导入器强制要求 `manifest.yaml`、`world.yaml` 与 `timeline.jsonl` 存在；其余文件缺失时按空集合降级导入，确保手写或最小故事包可被正常解析。

---

## 3. 各文件详细 Schema

### 3.1 `manifest.yaml`（必填）

```yaml
format: dramaticer-story-pack
version: 1
exportedAt: "2026-12-06T00:00:00.000Z"
schemaVersion: 97
story:
  originalId: "story-original-uuid"
  title: "雾港侦探手记"
  createdAt: "2026-12-01T12:00:00.000Z"
  headNodeId: "node-head-uuid"   # 空故事时为 null
  headRevision: 12
  archivedAt: null               # 软归档时间戳或 null
counts:
  nodes: 24
  entities: 6
  axioms: 4
  relations: 8
  openThreads: 3
  rules: 5
  loreEntries: 12
  playerEdits: 2
  mediaFiles: 1
sandboxStorage:
  schemaReserved: true
  protocolVersion: "m5"
  entries:
    - scope: "card-status-panel"
      key: "theme"
      value: "\"paper\""
      updatedAt: "2026-12-05T10:00:00.000Z"
media:
  - kind: story-media            # 取值：story-media | node-image | background-asset
    archivePath: "media/story-media/cover-main.png"
    slot: "cover"
    name: "main"
    mediaType: "image/png"
    byteSize: 48210
    createdAt: "2026-12-01T12:05:00.000Z"
```

校验规则：
- `format` 必须严格等于 `"dramaticer-story-pack"`，`version` 必须严格等于 `1`，否则整包拒绝导入。
- `media[].archivePath` 必须为安全的相对 POSIX 路径，禁止前导 `/`、反斜杠、`..` 或驱动器前缀；且条目在压缩包内必须实际存在。

### 3.2 `world.yaml`（必填）

包含故事级静态与配置数据：
- `worldAxioms`: `world_axioms` 表行数组（公理陈述、类别、优先级、锁定态等）。
- `storyKv` 保存故事设置和卡片资源，包括 `plugins.scope_overrides`。写作数据 `writing.*` 归入 `style.md`，`plugins.skills` 归入 `skills/*.md`。
- 从故事包导入会创建新故事。原卡脚本、书签、分支变量和持久化存储随故事保留。玩家授予的脚本操作权限、动态脚本开关和外部域名许可仅对原故事有效。导出时省略这些授权，导入旧包时也不沿用。重开同一故事和还原整库备份保持原有行为。
- `storySettings`: `story_settings` 表行对象或 `null`。
- `contextTemplate`: 若该故事使用自定义模板，对应的 `context_templates` 行对象或 `null`。
- `openingPacks` / `openingCandidates`: 开局包与首楼开场白候选数组。
- **扩展段注入字段**：已挂载的 `StoryPackSectionCodec` 可向 `world.yaml` 追加命名字段（如视觉档案标签库、原著绑定配置等）。

### 3.3 `entities/<slug>-<shortId>.md`

每个实体独立输出为一个带 YAML Frontmatter 的 Markdown 文件，便于阅读与版本管理。为防止实体正文内本身包含 `## 简介` 等二级标题导致解析歧义，导出器采用 HTML 注释锚点分段（若正文碰撞则自动生成随机 `sectionToken`）：

```markdown
---
id: "ent-uuid-001"
kind: "character"
name: "沈岚"
normalizedName: "沈岚"
description: "雾港旧书店老板，记忆力惊人。"
aliases:
  - "岚姐"
source: "manual"
createdAt: "2026-12-01T12:00:00.000Z"
roleInStory: "关键线人"
profileUpdatedAt: "2026-12-05T08:30:00.000Z"
---

<!-- dramaticer:section:summary -->
## 简介

雾港旧书店老板，表面淡泊，暗中收集十年前沉船案档案。

<!-- dramaticer:section:public_profile -->
## 公开档案

……

<!-- dramaticer:section:deep_profile -->
## 深度档案

……

<!-- dramaticer:section:secrets -->
## 秘密

```yaml
- id: "sec-1"
  summary: "她藏着船长日志的最后一页"
```

<!-- dramaticer:section:habits -->
## 习惯

```yaml
- "思考时用指节轻敲黄铜镇纸"
```
```

- 无 `<!-- dramaticer:section:* -->` 注释的手写 Markdown 实体文件也可被导入器识别（按二级标题 `## 简介` / `## 公开档案` / `## 深度档案` / `## 秘密` / `## 习惯` 回退解析，且正确跳过代码块内的标题）。
- 若安装了 `@dramaticer/visual-stage` 扩展段，对应人物的 `visualProfile` 会以结构化 YAML 写入 Frontmatter 并随包无损往返。

### 3.4 `relations.yaml`、`rules.yaml` 与 `player-edits.yaml`

| 文件 | 顶层键 | 说明 |
|---|---|---|
| `relations.yaml` | `relations`、`openThreads`、`npcAgendas`、`pendingWorldBeats` | 实体关系网、未完伏笔线头、离场 NPC 议程与待浮现活世界节拍 |
| `rules.yaml` | `storyRules`、`loreEntries`、`importAuditEntries`、`blueprintBaselines`、`sandboxRejections`、`directorMutedLines` | 世界规则、设定条目、导入审计记录、大纲基线、沙箱拒绝审计与导演已静音线 |
| `player-edits.yaml` | `playerEdits`、`memoryRejections` | 沿分支路径挂接的玩家就地修改记录与记忆冲突拒收记录 |

### 3.5 `style.md`

- **YAML Frontmatter**：`writingKv`（`story_kv` 中所有 `writing.*` 键，含写作拨盘、人称、输入处理档位、防媚/去油腻开关与示范片段配置）。
- **Markdown 正文**：`## 角色设定原文`、`## 玩家人设` 与 `## 文风示范片段`，供人类直接审阅故事风格。

### 3.6 `skills/<slug>.md`

将故事安装的受众隔离技能导出为独立 Markdown 文档（详见 [`docs/plugins/community-plugin-guide.md`](../plugins/community-plugin-guide.md)）：

```markdown
---
id: "craft.noir-dialogue"
version: "1.0.0"
name: "冷硬派克制对白"
description: "保持对话短促克制，避免解释性独白"
audience: "both"
bannedWords:
  - "不由自主"
  - "微微一笑"
enabled: true
source: "manual"
---

- 人物对白控制在两句以内，把情绪交给动作与停顿。
```

- 导入时优先读取 `skills/*.md` 写入 `story_kv["plugins.skills"]`，并自动刷新 `writing_revision`。

### 3.7 `timeline.jsonl`（必填）

每行一个 UTF-8 JSON 对象，按楼层树**父先于子**的拓扑顺序排列。每行结构如下：

| 字段 | 类型 | 说明 |
|---|---|---|
| `node` | `object \| null` | `nodes` 表行（`id`, `story_id`, `parent_id`, `role`, `raw`, `created_at`）；仅末尾孤立记录可为 `null` |
| `metadata` | `object \| null` | `node_metadata` 行（含 `reasoning_signature`、`rewrite_source_node_id` 等，与 `nodes` 分表存储以严守 I4） |
| `stateDiffs` | `object[]` | 该楼层的台账差异行（`state_diffs`，严守 I5） |
| `ledgerSettlement` | `object \| null` | 该楼层的结算记录（`ledger_settlements`） |
| `ledgerChangeCards` | `object[]` | 源自该楼层的台账变更卡（`ledger_change_cards`） |
| `trace` | `object \| null` | 该楼层的完整上下文与钩子追踪（`traces`） |
| `directorDecision` / `directorLines` / `directorNotes` | `object \| null` | 该楼层的导演决策、剧情线与批注 |
| `plotNotes` / `storyBlueprints` / `blueprintSuggestions` | `object[]` | 情节笔记、协同大纲与偏离建议 |
| `memoryEvents` / `memoryEventQuotes` | `object[]` | 记忆事件与原文出处引用 |
| `summaries` / `chapterCompressions` | `object[]` | 场/章摘要与章节压缩记录 |
| `sceneLog` / `sceneArchive` / `sceneControl` | `object \| null` | 此刻局面、归档与场景控制 |
| `preferenceEvents` / `notebookVersions` | `object[]` | 玩家重写偏好事件与记事页版本历史 |
| *扩展段字段* | 任意 JSON | 由注册的 `StoryPackSectionCodec.exportSection` 通过 `timelineEntriesByNodeId` 合并附加 |

---

## 4. 跨库 ID 重映射与事务原子性

为确保同一故事包可以多次导入到同一数据库而不产生任何主键冲突，导入器（`writeStoryPackDbSnapshot`）严格执行以下映射表：

| 原始标识 | 重映射策略 | 联动更新的引用字段 |
|---|---|---|
| `story.originalId` | 新生成 UUID (`newStoryId`) | 全部表的 `story_id` 列 |
| `nodes[].id` | `nodeIdMap`（旧 ID → 新 UUID） | `parent_id`、`stories.head_node_id`、`node_metadata.rewrite_source_node_id`、`state_diffs.node_id`、`traces.node_id`、`memory_events.source_node_id`、`summaries.start_node_id / end_node_id`、`player_edits.node_id`、`open_threads.source_node_id / resolved_node_id`、`preference_events.payload`（`abandonedNodeId` / `acceptedNodeId` / `beforeNodeId` / `afterNodeId`）等 |
| `entities[].id` | `entityIdMap`（旧 ID → 新 UUID） | `entity_aliases`、`entity_profiles`、`entity_relations.source_entity_id / target_entity_id`、`open_threads.entity_ids_json / location_entity_id`、`npc_agendas.entity_id`、`pending_world_beats.entity_id`、`lore_entries.entity_id`、`notebook_versions.entity_id` |
| `lore_entries[].id` | `loreIdMap` | `player_edits.target`（当 `kind === "lore"`） |
| `memory_events[].id` | `eventIdMap` | `memory_event_quotes.event_id` |
| `opening_packs[].id` | `packIdMap` | `opening_candidates.pack_id` |
| `ledger_change_cards[].id` | `cardIdMap` | `preference_events.payload.cardId`（当 `kind === "card_decision"`） |

导入执行顺序：
1. 校验 `manifest.yaml` 与全部压缩包路径安全性，先将媒体写入 `mediaDir/story-media/pack-<tag>/` 并记录已写文件列表。
2. 在单个 SQLite 事务中创建 `stories`（`head_node_id` 暂为 `NULL`）→ 写入设置、KV、公理、实体 → 按拓扑序只追加写入 `nodes` → 回填 `stories.head_node_id` → 写入关系、规则、楼层附属表、玩家编辑、`sandbox_storage` → 调用已注册的扩展段 `importSection()` → 递增全部 `ALL_STORY_REVISION_KEYS`（驱使缓存重新预热）。
3. 任意步骤抛出异常时，SQLite 事务自动回滚，并同步删除本次导入写入磁盘的全部媒体文件。

---

## 5. 扩展段注册约定（`StoryPackSectionCodec`）

核心包（`@dramaticer/core`）对 `@dramaticer/visual-stage`、`@dramaticer/canon` 等独立工作区包保持零依赖（I15）。可选扩展包通过实现 `StoryPackSectionCodec` 挂载到 `HostExtensions.storyPackSections` 参与 `.dramaticer.zip` 读写：

```ts
export interface StoryPackSectionCodec {
	readonly sectionId: string;
	exportSection(input: {
		readonly db: SqliteExtensionPort;
		readonly storyId: string;
		readonly imagesMediaDir?: string;
	}): StoryPackSectionExport | null;
	importSection(input: {
		readonly db: SqliteExtensionPort;
		readonly storyId: string;
		readonly worldData: Readonly<Record<string, unknown>>;
		readonly files: Readonly<Record<string, Uint8Array>>;
		readonly nodeIdMap: ReadonlyMap<string, string>;
		readonly entityIdMap: ReadonlyMap<string, string>;
		readonly imagesMediaDir?: string;
		readonly packMediaTag?: string;
		readonly trackCreatedFile?: (diskPath: string) => void;
		readonly entityVisualProfiles?: readonly Readonly<Record<string, unknown>>[];
		readonly timelineRecords?: readonly Readonly<Record<string, unknown>>[];
		readonly manifestMedia?: readonly StoryPackManifest["media"][number][];
	}): StoryPackSectionImportOutcome | void;
}
```

- 若目标实例未安装某个扩展包，导入器会自动忽略未知扩展字段与扩展文件，核心故事内容仍可 100% 正常打开与继续游玩。

---

## 6. 最小合法示例

手写一个仅含世界设定与开场楼层的最小 `.dramaticer.zip` 只需 3 个文件：

1. `manifest.yaml`：
```yaml
format: dramaticer-story-pack
version: 1
exportedAt: "2026-12-06T00:00:00.000Z"
schemaVersion: 97
story:
  originalId: "minimal-001"
  title: "雨夜电车站"
  createdAt: "2026-12-06T00:00:00.000Z"
  headNodeId: "n-1"
  headRevision: 1
  archivedAt: null
counts:
  nodes: 1
  entities: 0
  axioms: 1
  relations: 0
  openThreads: 0
  rules: 0
  loreEntries: 0
  playerEdits: 0
  mediaFiles: 0
sandboxStorage:
  schemaReserved: true
  protocolVersion: "m5"
  entries: []
media: []
```

2. `world.yaml`：
```yaml
worldAxioms:
  - id: "ax-1"
    story_id: "minimal-001"
    category: "world"
    statement: "零点后的末班电车只停靠有雾的站台。"
    priority: 10
    locked: 0
    created_at: "2026-12-06T00:00:00.000Z"
    updated_at: "2026-12-06T00:00:00.000Z"
storyKv: []
storySettings: null
contextTemplate: null
openingPacks: []
openingCandidates: []
```

3. `timeline.jsonl`：
```json
{"node":{"id":"n-1","story_id":"minimal-001","parent_id":null,"role":"assistant","raw":"站台上的旧时钟刚过十一点五十八分，铁轨尽头亮起一盏琥珀色的车灯。","created_at":"2026-12-06T00:00:00.000Z"},"metadata":null,"stateDiffs":[],"ledgerSettlement":null,"ledgerChangeCards":[],"trace":null,"directorDecision":null,"directorLines":null,"directorNotes":null,"plotNotes":[],"storyBlueprints":[],"blueprintSuggestions":[],"memoryEvents":[],"memoryEventQuotes":[],"summaries":[],"chapterCompressions":[],"sceneLog":null,"sceneArchive":null,"sceneControl":null,"preferenceEvents":[],"notebookVersions":[]}
```
