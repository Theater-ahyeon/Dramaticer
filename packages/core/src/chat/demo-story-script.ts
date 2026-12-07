// 零私有数据「一键体验示例故事」的原创合成剧本与声明式舞台面板素材（严守 I1 / I2）。
import type { DirectorLineDiff } from "../domain/director-lines.js";
import type { DirectorCandidateKind } from "../domain/director-notes.js";
import {
	type StagePanelPayload,
	assertStagePanelPayload,
} from "../domain/stage-panel.js";
import type { CodexRoleInStory, CodexSecret } from "../domain/world-codex.js";
import type { JsonValue } from "../json.js";
import type { GuardedLedgerProposal } from "../ledger/gateway.js";

export const DEMO_DEFAULT_TITLE = "雾钟戏院 · 失窃的铜钥匙";

export const DEMO_CHARACTER_PROMPT = [
	"故事舞台位于沿海旧城白鸥港的百年木构戏院「雾钟戏院」。",
	"暴雨夜封桥，距离终场复排开演只剩十分钟，后台总控室用于解锁主灯台制动阀的零三号铜钥匙不翼而飞。",
	"在场主要角色包括舞台监督沈砚、首席灯光师周明灯与客座剧作家顾清岚；三人各自守着一段隐情，却又必须赶在第三声开场钟落尽前稳住舞台。",
].join("\n");

export const DEMO_PERSONA =
	"受剧团之邀前来协助复排记录的巡演编剧，观察敏锐，习惯以事实和细节理清人物之间的隐秘牵扯。";

export const DEMO_STAGE_PANEL_PAYLOAD: StagePanelPayload =
	assertStagePanelPayload(
		{
			panelId: "demo-fogbell-stage",
			title: "雾钟戏院 · 后台态势",
			placement: "dock",
			priority: 0,
			sections: [
				{
					id: "stage-now",
					title: "此刻舞台",
					widgets: [
						{
							id: "demo-scene",
							kind: "kv_grid",
							title: "现场局面",
							source: "ledger",
							path: ["scene"],
							maxItems: 6,
						},
						{
							id: "demo-time",
							kind: "kv_grid",
							title: "倒计时",
							source: "ledger",
							path: ["time"],
							maxItems: 4,
						},
					],
				},
				{
					id: "stage-cast",
					title: "在场人物与关系",
					widgets: [
						{
							id: "demo-entities",
							kind: "entity_cards",
							title: "核心人物",
							source: "codex_entities",
							entityKind: "character",
							includeFallback: true,
							maxItems: 6,
						},
						{
							id: "demo-relations",
							kind: "relation_list",
							title: "关系脉络",
							source: "codex_relations",
							maxItems: 8,
						},
					],
				},
				{
					id: "stage-clues",
					title: "证物与未收线头",
					widgets: [
						{
							id: "demo-items",
							kind: "inventory_list",
							title: "关键物品",
							source: "ledger",
							path: ["item"],
							maxItems: 8,
						},
						{
							id: "demo-threads",
							kind: "kv_grid",
							title: "开放伏笔",
							source: "codex_threads",
							maxItems: 6,
						},
						{
							id: "demo-axioms",
							kind: "kv_grid",
							title: "戏院法则",
							source: "codex_axioms",
							maxItems: 4,
						},
					],
				},
			],
		},
		"demoStagePanel",
	);

export const DEMO_WORLD_AXIOMS: readonly {
	readonly title: string;
	readonly content: string;
}[] = [
	{
		title: "雾钟戏院的钟楼机关",
		content:
			"主舞台顶棚与地下机房由黄铜配重齿轮联动，唯有后台总控室的零三号铜钥匙能解锁制动阀。",
	},
	{
		title: "暴雨夜封桥规矩",
		content:
			"台风级夜雨触发港务封桥后，白鸥港旧码头至清晨六时前只进不出，戏院内人员皆无法离场。",
	},
	{
		title: "三响开场钟时限",
		content:
			"开场钟共敲三轮，间隔五分钟；三响落尽前若主灯台无法复位，今夜复排便须中止。",
	},
];

export const DEMO_FLOORS = {
	f1: "我收起湿透的雨伞，在第一声开场钟落定前推开雾钟戏院的后台侧门，朝总控室走廊走去。",
	f2: [
		"木门合拢时带进一阵带着海盐味的冷风。舞台监督沈砚几乎是立刻迎了上来，手里那本硬皮调度簿攥得发皱。",
		"「出事了，」他压低嗓音，视线扫过廊下亮着的琥珀色壁灯，「总控室那把零三号铜钥匙不见了。没有它，主灯台的配重制动阀就松不开。」",
		"几步之外，首席灯光师周明灯背靠配电箱抱起双臂，铁扳手在指节间慢慢转着；拱门阴影里，客座剧作家顾清岚单手扶着一只深褐色漆皮提箱，抬眼望向这边，神色平静得近乎反常。",
	].join("\n\n"),
	f3: "我先走到总控室门前检查铜锁与值班登记簿，顺便留意周明灯和顾清岚的神色变化。",
	f4: [
		"黄铜锁芯干干净净，既没有刮擦，也没有强行撬动的痕迹——取走钥匙的人，进门时用的本就是熟路。翻开值班登记簿，最后一笔签名停在七点二十五分，页角却沾着一小撮细碎的淡黄色松香粉。",
		"沈砚刚要用纸巾封存证物，配电箱旁的周明灯便冷哼了一声：「别光盯着簿子。刚才熄灯试台那两分钟，二层配电廊可闪过一盏提灯。」",
		"他说这话时没看你，目光却偏偏越过半截栏杆，停在了顾清岚提箱的铜扣上。",
	].join("\n\n"),
	f5: "第二声开场钟快响了。我把沾着松香粉的簿页亮在两人面前，直接追问刚才究竟是谁动过总控室的备钥挂钩。",
	f6a: [
		"第二声开场钟恰在此时穿透雨幕，沉沉压过木廊。顾清岚没有急着辩解，反而将漆皮提箱放上值班台，拨开铜扣，从夹层里抽出一角泛黄的炭笔图纸。",
		"「半小时前我确实上过二层走廊，」她的声音不高，字字清晰，「但我是去核对旧灯台配重井的检修口。我推开总控室时，零三号挂钩就已经空了——而松香粉，从来只沾在拉弦乐器或老式灯绳的滑轮上。」",
		"她指尖轻轻点了点图纸边缘一道朱红批注。一旁的周明灯脸色倏地一沉，握着扳手的手背青筋微起，窗外恰有一记闷雷滚过海面。",
	].join("\n\n"),
	f6b: [
		"没等顾清岚开口，周明灯先一步跨前，反手压下走廊侧墙的主闸。成排壁灯骤然熄灭，只余值班台上方一盏暖黄应急灯，把三人的影子拉得又长又利。",
		"「不用绕弯子了，」周明灯盯着顾清岚的提箱，嗓音沙哑得像磨过粗砂，「钥匙没丢，是我顺手藏进了总控室暗格。我倒想问问顾小姐，你带着三十年前失踪机关师的图纸闯进雾钟戏院，今夜到底想把灯台降到哪一层？」",
		"沈砚倒抽一口凉气，下意识挡在值班台前；第二声开场钟的余韵在黑暗的走廊里久久不散。",
	].join("\n\n"),
} as const;

export interface DemoCharacterSeed {
	readonly key: "shen" | "zhou" | "gu";
	readonly name: string;
	readonly aliases: readonly string[];
	readonly description: string;
	readonly roleInStory: CodexRoleInStory;
	readonly summary: string;
	readonly publicProfile: string;
	readonly deepProfile: string;
	readonly secrets: readonly CodexSecret[];
	readonly habits: readonly string[];
}

export const DEMO_CHARACTERS: readonly DemoCharacterSeed[] = [
	{
		key: "shen",
		name: "沈砚",
		aliases: ["沈监督", "舞台监督"],
		description: "雾钟戏院青年舞台监督，掌管后台值班簿与调度流程。",
		roleInStory: "main",
		summary: "做事一丝不苟的年轻舞台监督，竭力维持今夜复排秩序。",
		publicProfile:
			"总随身带着硬皮调度簿，记得戏院每一盏灯与每一道后台暗门的使用规矩。",
		deepProfile:
			"半年前旧班主病重时曾托付他守住戏院地下机房的旧档案，对任何外客打听老机关都格外敏感。",
		secrets: [
			{
				id: "sec-shen-pact",
				fact: "沈砚曾替旧班主立下密约，答应在戏院修缮前绝不向外人公开地下暗道图纸。",
				knownBy: ["沈砚"],
				mistakenBeliefs: { 周明灯: "以为沈砚只关心今夜复排能不能按时开场" },
				unlockWhen: "当暗道图纸与三十年前旧案直接交汇时",
			},
		],
		habits: ["紧张时会无意识摩挲硬皮调度簿边角", "习惯按开场钟倒计时记录时间"],
	},
	{
		key: "zhou",
		name: "周明灯",
		aliases: ["周师傅", "老周"],
		description: "戏院首席灯光师，熟悉百年悬吊灯台与旧式配重机关。",
		roleInStory: "main",
		summary: "在雾钟戏院守灯二十年的老灯光师，外冷内热、耳力惊人。",
		publicProfile:
			"腰间常挂一柄黄铜试电扳手，能凭齿轮微响听出顶棚配重绳是否受力异常。",
		deepProfile:
			"三十年前那位失踪机关师曾是他的启蒙师父，他对企图拆改灯台机关的人心存戒备。",
		secrets: [
			{
				id: "sec-zhou-saw",
				fact: "周明灯在熄灯试台前曾亲眼看见有人影在总控室门廊徘徊，却暂未说出全貌。",
				knownBy: ["周明灯"],
				mistakenBeliefs: { 沈砚: "以为周明灯只是凭直觉怀疑外来的剧作家" },
			},
		],
		habits: ["思考时在指间缓缓转动试电扳手", "说话简短直接，不喜拐弯抹角"],
	},
	{
		key: "gu",
		name: "顾清岚",
		aliases: ["顾小姐", "客座剧作家"],
		description: "受邀改写终场戏本的客座剧作家，随身携带漆皮提箱。",
		roleInStory: "supporting",
		summary: "言辞克制的客座剧作家，借改本之名追查一桩尘封旧事。",
		publicProfile:
			"举止沉稳，总提着一只深褐色漆皮提箱，对舞台建筑结构有远超普通编剧的了解。",
		deepProfile:
			"她手中的炭笔残页来自三十年前失踪的机关师，线索直指雾钟戏院主灯台下方的检修暗室。",
		secrets: [
			{
				id: "sec-gu-manuscript",
				fact: "顾清岚提箱夹层里藏着失踪机关师的完整手稿索引，此行真正目的是核实暗室遗物。",
				knownBy: ["顾清岚"],
				mistakenBeliefs: { 沈砚: "以为她只是来赶修终场台词的客座编剧" },
			},
		],
		habits: ["陈述关键事实时会放慢语速", "手掌习惯轻按提箱铜扣"],
	},
];

export const DEMO_DIRECTOR_LINES: readonly DirectorLineDiff[] = [
	{
		action: "set",
		line: {
			id: "line-missing-key",
			kind: "main",
			who: "沈砚与众人",
			want: "在第三声开场钟落尽前找回零三号铜钥匙并复位主灯台",
			obstacle: "门锁完好无撬痕，三人都对半小时前的动线有所隐瞒",
			countdown: 3,
			preparations: [
				"比对值班簿松香粉与周明灯的灯具保养盒",
				"请顾清岚展开残页核对总控室暗格位置",
				"先登顶棚查看制动阀是否已被手动卡死",
			],
		},
	},
	{
		action: "set",
		line: {
			id: "line-partner-trust",
			kind: "relationship",
			who: "沈砚与周明灯",
			want: "确认多年搭档究竟是在暗中护着戏院，还是另藏私心",
			obstacle: "周明灯性子倔强，被当面质疑时容易彻底闭口",
			countdown: 4,
			preparations: [
				"支开旁人私下核对半小时前二层走廊的脚步声",
				"先亮出旧班主留下的保养记录缓解敌意",
			],
		},
	},
	{
		action: "set",
		line: {
			id: "line-old-blueprint",
			kind: "promise",
			who: "顾清岚",
			want: "借查案之机核实三十年前失踪机关师留在暗室里的旧物",
			obstacle: "一旦真实目的暴露，沈砚可能当场终止合作",
			countdown: 5,
			preparations: [
				"以协助解开灯台机关为筹码换取进入暗室的机会",
				"先交代残页出处，试探周明灯对旧师父的态度",
			],
		},
	},
];

export const DEMO_CANDIDATE_ACTIONS: readonly {
	readonly kind: DirectorCandidateKind;
	readonly text: string;
}[] = [
	{
		kind: "action",
		text: "请顾清岚把残页摊在值班台上，对照朱红批注立刻核查总控室的检修暗格",
	},
	{
		kind: "action",
		text: "顺着松香粉转向周明灯，直接问他腰带那枚空挂钩和老式滑轮的关联",
	},
	{
		kind: "scene_change",
		text: "暂缓走廊对峙，随沈砚登上顶棚主灯台查看配重制动阀的现状",
	},
];

function setLedger(
	path: readonly string[],
	value: JsonValue,
	reason?: string,
): GuardedLedgerProposal {
	return {
		path,
		op: "set",
		value,
		...(reason === undefined ? {} : { reason }),
	};
}

export const DEMO_LEDGER_PROPOSALS = {
	f2: [
		setLedger(
			["time", "current"],
			"暴雨夜 · 晚七点四十五分（第一声开场钟后）",
			"第一声开场钟落定",
		),
		setLedger(["scene", "current", "place"], "雾钟戏院 · 后台总控室廊下"),
		setLedger(
			["scene", "current", "atmosphere"],
			"暴雨拍打木窗，开演前夕骤生变故",
		),
		setLedger(
			["scene", "current", "participants"],
			["沈砚", "周明灯", "顾清岚"],
		),
		setLedger(["character", "沈砚", "tier"], "lead"),
		setLedger(["character", "沈砚", "identity"], "雾钟戏院舞台监督"),
		setLedger(["character", "沈砚", "location"], "后台总控室门外"),
		setLedger(["character", "沈砚", "mood"], "克制焦灼"),
		setLedger(["character", "沈砚", "status"], "手持硬皮调度簿核对记录"),
		setLedger(["character", "周明灯", "tier"], "lead"),
		setLedger(["character", "周明灯", "identity"], "首席灯光师"),
		setLedger(["character", "周明灯", "location"], "走廊配电箱旁"),
		setLedger(["character", "周明灯", "mood"], "沉默戒备"),
		setLedger(["character", "顾清岚", "tier"], "lead"),
		setLedger(["character", "顾清岚", "identity"], "客座剧作家"),
		setLedger(["character", "顾清岚", "location"], "走廊拱门阴影处"),
		setLedger(["character", "顾清岚", "mood"], "冷静审慎"),
		setLedger(["item", "零三号铜钥匙", "holder"], "下落不明"),
		setLedger(["item", "零三号铜钥匙", "location"], "最后见于总控室挂钩"),
		setLedger(
			["item", "零三号铜钥匙", "origin"],
			"雾钟戏院主灯台配重制动阀专用铜钥",
		),
		setLedger(["item", "漆皮提箱", "holder"], "顾清岚"),
		setLedger(["item", "漆皮提箱", "location"], "值班台旁"),
		setLedger(
			["item", "漆皮提箱", "origin"],
			"深褐色旧提箱，夹层藏有炭笔机关图纸",
		),
		setLedger(
			["clue", "missing_brass_key", "text"],
			"总控室铜锁无撬痕，零三号铜钥匙在第一声开场钟前失踪",
		),
		setLedger(["clue", "missing_brass_key", "status"], "open"),
		setLedger(["clue", "missing_brass_key", "openedAt"], "第 2 楼"),
	],
	f4: [
		setLedger(["item", "松香碎屑", "holder"], "沈砚"),
		setLedger(["item", "松香碎屑", "location"], "封存于值班簿夹页"),
		setLedger(
			["item", "松香碎屑", "origin"],
			"从值班簿页角检出，疑与老式灯绳滑轮有关",
		),
		setLedger(["clue", "missing_brass_key", "status"], "progress"),
		setLedger(["clue", "missing_brass_key", "updatedAt"], "第 4 楼"),
		setLedger(["relation", "沈砚", "周明灯", "type"], "多年搭档"),
		setLedger(["relation", "沈砚", "周明灯", "stage"], "合作中出现猜疑"),
		setLedger(["relation", "沈砚", "周明灯", "affectionInner"], "亲近"),
		setLedger(["relation", "沈砚", "周明灯", "affectionOuter"], "平常"),
	],
	f6a: [
		setLedger(
			["time", "current"],
			"暴雨夜 · 晚七点五十分（第二声开场钟落定，距开演十分钟）",
		),
		setLedger(
			["scene", "current", "atmosphere"],
			"第二声开场钟响起，残页现身，三人对峙一触即发",
		),
		setLedger(
			["character", "顾清岚", "status"],
			"当众出示半张泛黄机关图纸残页",
		),
		setLedger(["character", "周明灯", "mood"], "骤然紧绷"),
		setLedger(
			["clue", "red_ink_blueprint", "text"],
			"顾清岚出示的残页边缘带有朱红批注，指向灯台检修口与地下暗室",
		),
		setLedger(["clue", "red_ink_blueprint", "status"], "open"),
		setLedger(["clue", "red_ink_blueprint", "openedAt"], "第 6 楼"),
	],
} as const;
