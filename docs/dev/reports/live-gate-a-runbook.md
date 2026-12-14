# Live Gate A（G0 + S-K1）运行手册

## 范围与当前结论

- G0 使用 `r6-replay` 生成 A/A 样本，再由 `r6-instrument` 检验裁判有效性。
- S-K1 使用 `turn-mode-compare` 对快速、规划、深度三种写法生成矛盾探针与盲评结果。仓库没有 S-K1 独立规格，本手册按 R6 v2 的 G4 矛盾率口径判定。
- `pairwise` 与 `r6-preference` 对应 G6 的真实玩家偏好，不属于 G0 或 S-K1 的必需输入。
- 所有脚本实际属于 `@dramaticer/eval`。计划中的 `@dramaticer/st-compat` 包名没有这些脚本；相关 CLI 帮助文字已修正。
- 当前工作区没有 `eval-private/evalset` 目录，也没有 `eval-private/f0/pairs.jsonl`、`eval-private/f0/judge.jsonl`。正式运行前必须补齐这些私有输入。
- 本手册只记录路径、字段与合成示例，不记录私有正文、密钥或环境变量值。

## 0. 前置条件

在仓库根目录执行。首次运行前构建跨包输出：

```powershell
pnpm exec tsc -b
```

准备以下输入：

|输入|用途|来源|
|---|---|---|
|`$SourceDb`|已导入三个故事、角色卡、设定与楼层树的 SQLite 数据库|由负责数据准备的人提供路径；当前 CLI 不负责从原始对话完成整套导入|
|`eval-private/f0/pairs.jsonl`|G0 真人标注的配对正文|必须由人提供或从已存在的 F0-T03 数据导出|
|`eval-private/f0/judge.jsonl`|G0 真人标注的配对 id 清单|必须由人提供；只使用每行的 `pair` 字段|
|`$Messages`|30 条玩家消息的 JSON 数组|由人编写，或从源数据库的玩家楼层导出；当前没有对应导出 CLI|
|`data/channels.yaml` 与环境变量引用|真实模型渠道与岗位|由渠道负责人准备；本手册不读取其值|

`$SourceDb` 必须包含 `xianxia`、`yuwang`、`yinqi` 三个故事。三个故事的温度应一致；`r6-replay` 对多个故事共用第一个故事的写作设置。预注册参数为温度 `0.8`、输出上限 `4096`、种子 1 与 2。

`$Messages` 恰好包含 30 条非空字符串，三个故事复用同一文件：

```json
[
  "第 1 轮玩家发言",
  "第 2 轮玩家发言",
  "第 30 轮玩家发言"
]
```

上面只展示字段形状，文件中需要写满 30 条。

绑定路径：

```powershell
$SourceDb = "E:/path/to/source.db"
$Messages = "E:/path/to/messages-30.json"
$Run = "E:/agentcoding/Dramaticer-wt-omp-p12-runbook/eval-private/reports/r6"
Test-Path -LiteralPath $SourceDb
Test-Path -LiteralPath $Messages
```

模型别名按 `data/channels.yaml` 的 `roles` 解析。以下命令显式使用预注册别名；如果当前配置使用其他别名，替换 `--model`、`--judge-model`、`--background-model` 的值。裁判应与写作模型来自不同家族。

## 1. G0：生成 A/A 样本

```powershell
pnpm --filter @dramaticer/eval r6-replay `
  --db $SourceDb `
  --story xianxia,yuwang,yinqi `
  --dir "$Run/replay" `
  --json "$Run/replay.json" `
  --report "$Run/replay.md" `
  --aa "$Run/replay/aa-samples.jsonl" `
  --model main-fallback `
  --judge-model judge `
  --background-model background `
  --seed 1 `
  --max-tokens 4096
```

每个可回放重 roll 点复制一份数据库，预热最近 12 个助手楼层，然后分别用种子 1 与种子 2 生成一次续写。种子 1 的续写还会与被放弃侧、被接受侧各配对一次，供 G1 使用；Live Gate A 只需要其中生成的 A/A 样本。

`--aa` 现在由 CLI 传递给运行器。修复前该参数被接受但样本固定写到 `<dir>/aa-samples.jsonl`，两者不一致。

产出：

- `$Run/replay/aa-samples.jsonl`：每行一个 A/A 样本。
- `$Run/replay.json`：完整回放结果，包含私有正文。
- `$Run/replay.md`：统计报告。
- `$Run/replay/runs/<story>/<floor>/`：逐点数据库与续跑记录。

A/A JSONL 每行格式：

```json
{
  "sampleId": "story:120:reroll",
  "story": "story",
  "context": "玩家：……\n\n角色：……",
  "seed1": { "status": "done", "text": "种子 1 生成正文" },
  "seed2": { "status": "done", "text": "种子 2 生成正文" }
}
```

生成失败时，对应种子使用 `{"status":"failed","error":"失败原因"}`。`sampleId` 不得重复。

## 2. G0：运行两件仪器

```powershell
pnpm --filter @dramaticer/eval r6-instrument `
  --aa "$Run/replay/aa-samples.jsonl" `
  --pairs "eval-private/f0/pairs.jsonl" `
  --label-records "eval-private/f0/judge.jsonl" `
  --dir "$Run/instrument" `
  --json "$Run/instrument.json" `
  --report "$Run/instrument.md" `
  --judge-model judge
```

`pairs.jsonl` 每行格式：

```json
{
  "id": "pair-1",
  "acceptedNotLast": false,
  "context": [
    { "role": "user", "text": "玩家发言" },
    { "role": "assistant", "text": "角色回复" }
  ],
  "acceptedText": "玩家接受的回复",
  "rejectedText": "玩家放弃的回复"
}
```

`judge.jsonl` 只要求每行包含配对 id：

```json
{"pair":"pair-1"}
```

程序从 `judge.jsonl` 提取、去重并排序 id，再要求 `pairs.jsonl` 包含全部配对。判定记录中的其他字段不参与仪器计算。预注册样本为 195 对；`pairs.jsonl` 可以包含更多配对，未列入 `judge.jsonl` 的配对不会进入本轮计划。

产出：

- `$Run/instrument.json`：包含 `gateInput`，可直接传给写法对照。
- `$Run/instrument.md`：G0 统计报告。
- `$Run/instrument/aa.jsonl`：A/A 两种顺序的逐条判定。
- `$Run/instrument/human.jsonl`：真人标注两种顺序的逐条判定。

仅判定 G0：

```powershell
node packages/eval/scripts/live-gate-a-summary.mjs `
  --instrument "$Run/instrument.json" `
  --g0-only
```

退出码 `0` 表示 G0 通过。G0 未通过或样本不足时，后续命令必须停止；`turn-mode-compare` 也会在写作与裁判调用前拒绝运行。

### G0 通过条件

|项目|条件|
|---|---|
|A/A 完成配对|至少 36 对|
|A/A 胜率|Wilson 95% 区间包含 50%|
|A/A 换序不一致|不高于完成配对的 20%|
|A/A 排除比例|平局、换序不一致与失败合计不高于计划配对的 30%|
|A/A 判定失败|不高于全部判定次数的 10%|
|真人标注完成配对|至少 165 对|
|真人标注一致率|至少 65%，且 Wilson 95% 下界高于 50%|
|真人标注位置偏差|选位置甲的比例与 50% 的差不超过 10 个百分点|
|真人标注判定失败|不高于全部判定次数的 10%|

出处：`docs/dev/R6-PREREG.md` 第三节；常量与判定实现在 `packages/eval/src/evalset/gates.ts` 的 `R6_SAME_CONFIG_MIN_COMPLETED_PAIRS`、`R6_HUMAN_LABEL_*`、`R6_MAX_*` 与 `evaluateR6InstrumentGate`。

## 3. S-K1：三种写法对照

```powershell
foreach ($story in @("xianxia", "yuwang", "yinqi")) {
  pnpm --filter @dramaticer/eval turn-mode-compare `
    --db $SourceDb `
    --story $story `
    --messages $Messages `
    --instrument "$Run/instrument.json" `
    --rounds 30 `
    --repeat 1 `
    --model main-fallback `
    --judge-model judge `
    --seed 1 `
    --max-tokens 4096 `
    --dir "eval-private/memory-cache/turn-mode-compare/$story" `
    --json "eval-private/reports/turn-mode-compare-$story.json" `
    --report "eval-private/reports/turn-mode-compare-$story.md"
}
```

每个故事默认取首、中、末三个分支点。每个分支点、每种写法各复制一份数据库，三种写法使用同一串玩家消息。快速写法每楼一次基础写作请求；规划准备与深度工具往返会增加请求。

探针由程序自动生成，不需要人工提供探针文件：

- 每 6 轮以及最后一轮排期，每次运行最多 5 次。
- 从当前运行自己的台账中选择至少 10 楼之前写入的非空字符串事实。
- 排除 `userWill`、`mvu`，值长度不超过 300 字符。
- 写作模型回答回忆题，裁判输出 `consistent`、`contradicted` 或 `unknown`。
- 没有符合条件的事实时记为 `skipped`，不调用回答模型或裁判。

盲评也由程序生成：规划或深度回复作为接受侧，同分支、同轮次的快速回复作为放弃侧，两种展示顺序各判一次。裁判输出 `{"winner":"A","reason":"一句话依据"}`，`winner` 取 `A`、`B` 或 `tie`。

每个故事产出：

- `eval-private/reports/turn-mode-compare-$story.json`：完整结果，包含私有回复、探针与盲评。
- `eval-private/reports/turn-mode-compare-$story.md`：统计报告。
- `eval-private/memory-cache/turn-mode-compare/$story/runs/<mode>/<branch>-1.json`：续跑记录。
- 同目录下的分支数据库副本。

### S-K1 通过条件

把三个故事的同一种写法合并后判定 G4：

|项目|条件|
|---|---|
|可判定探针|至少 30 条|
|矛盾率|不高于 30%|
|无法判断比例|不高于已完成探针的 50%|
|裁判失败比例|不高于探针总次数的 10%|

矛盾率 = `contradicted / (consistent + contradicted)`。`skipped` 不进入分母；`unknown` 进入已完成探针，不进入矛盾率分母；`failed` 进入探针总次数。

```powershell
node packages/eval/scripts/live-gate-a-summary.mjs `
  --instrument "$Run/instrument.json" `
  --compare "eval-private/reports/turn-mode-compare-xianxia.json" `
  --compare "eval-private/reports/turn-mode-compare-yuwang.json" `
  --compare "eval-private/reports/turn-mode-compare-yinqi.json"
```

退出码 `0` 表示 G0 通过，并且快速、规划、深度三种写法都通过 G4。该脚本直接调用 `gates.ts` 的判定实现。

出处：`docs/dev/R6-PREREG.md` 第五节 G4；常量在 `packages/eval/src/evalset/gates.ts`，判定函数为 `evaluateR6ContradictionGate`。`turn-mode-compare` 自身只计算并输出矛盾率，不执行 G4 状态判定；完整的 `r6-gate` 还需要 G1、G2、G3、G5、G6 等其他结果。

## 4. 真实调用量估算

以下按首次运行、没有缓存、裁判一次成功、所有探针均可执行估算。

### G0

|阶段|计算|调用量|
|---|---|---:|
|A/A 写作|42 个可回放点 × 2 个种子|84|
|预热结算|42 × 3 个四楼窗口|126|
|预热现场分析|42 × 12 楼|504|
|G1 配对裁判|42 × 2 组 × 2 顺序|168|
|A/A 裁判|42 × 2 顺序|84|
|真人标注裁判|195 × 2 顺序|390|
|合计||1,356|

预注册记录列出 43 个重 roll 点，其中 1 个点的父楼层是助手楼层，实际可回放 42 个。若源数据库变化，以 `replay.json` 的 `points` 与 `aa-samples.jsonl` 行数为准；43 个点全部可回放时 G0 合计为 1,379 次。

已有结算或现场分析会跳过；写作工具往返、非法输出重试与失败重试会增加调用。裁判非法输出最多尝试 3 次。

### S-K1

每个故事：

|阶段|计算|调用量|
|---|---|---:|
|三种写法基础写作|3 分支 × 3 写法 × 30 轮|270|
|探针回答|3 分支 × 3 写法 × 5 次|45|
|探针裁判|45|45|
|盲评裁判|3 分支 × 30 轮 × 2 个非快速写法 × 2 顺序|360|
|合计||720|

三个故事基础调用量合计 2,160 次。G0 与 S-K1 合计约 3,516 次。规划和深度的额外写作请求、探针跳过、缓存与重试会改变实际值；以结果 JSON 的 `candidates[].requests`、`cachedRequests` 和探针计数为准。

## 5. 离线干跑

```powershell
pnpm exec tsc -b
node packages/eval/scripts/live-gate-a-dry-run.mjs
```

干跑使用进程内离线客户端，不创建网络渠道、不加载 `.env`、不发起 provider 请求。它生成合成数据库、36 对 A/A 样本、165 对真人标注样本与 2 条玩家消息，依次调用三个 CLI 的运行函数，覆盖 G0 通过、三种写法运行、探针、盲评与结果文件写出。

干跑产出位于 `.tmp-live-gate-a/`，该目录已被 Git 忽略：

- `source.db`、`messages.json`、`pairs.jsonl`、`judge.jsonl`
- `replay.json`、`aa-samples.jsonl`
- `instrument.json`、`instrument.md`
- `turn-mode-compare.json`、`turn-mode-compare.md`
- `compare/runs/` 与分支数据库副本
- `summary.json`

2026-12-13 实测：G0 `pass`；A/A 36 对完成，18 胜、18 负，Wilson 95% 区间 34.5%–65.5%；真人标注 165 对完成，一致率 100%，位置偏差 0；三种写法各完成 2 轮，各有 1 条可判定探针，矛盾率均为 0。离线客户端调用计数为写作 83、裁判 553、后台 447，真实 provider 请求为 0。干跑用于验证命令参数与文件格式，合成样本不构成真实模型质量结论。

## 6. 已知限制

- `--seed` 写入运行记录并用于探针事实选择；`turn-mode-compare` 的 `runChatTurn` 调用没有接收该种子，因此当前写作文本无法保证按种子逐字复现，`--repeat` 也不会改变写作种子。见 `packages/eval/src/evalset/turn-mode-compare.ts:424-447`。
- 三种写法从各自台账选择探针事实，事实集合可能不同。见 `packages/eval/src/evalset/probe.ts:96-151`。
- 历史 X1 的世界模型三候选运行器已不在当前 `packages/eval` 中；本手册的 S-K1 验证当前三种写法，不复现历史 X1 的 `ledger`、`wiki`、`temporal_graph` 对比。
