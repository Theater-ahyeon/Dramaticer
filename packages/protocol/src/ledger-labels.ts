/**
 * 跨端台账错误本地化格式化（纯字符串映射，零 Node / core 运行时依赖）。
 * 字段与命名空间映射与 core `ledger-labels.ts` 保持逐项一致（由契约单测守卫）。
 */

const LEDGER_NAMESPACE_LABELS: Readonly<Record<string, string>> = {
	character: "角色",
	characters: "角色",
	location: "地点",
	locations: "地点",
	item: "物品",
	items: "物品",
	player: "主角",
	world: "世界",
	scene: "场面",
	relation: "关系",
	relationship: "关系",
	relationships: "关系",
	time: "时间",
	clue: "线索",
	knowledge: "认知",
	userWill: "用户意志",
	rule: "规则",
	mvu: "卡变量",
};

const LEDGER_FIELD_LABELS: Readonly<Record<string, string>> = {
	tier: "角色层级",
	roleInStory: "故事角色定位",
	identity: "身份",
	appearance: "外貌",
	outfit: "衣着",
	clothes: "衣着",
	status: "状态",
	location: "位置",
	place: "地点",
	places: "地点",
	current: "当前",
	posture: "姿态",
	pose: "姿势",
	mood: "情绪",
	injuries: "伤势",
	injury: "伤势",
	type: "关系类型",
	stage: "关系阶段",
	turningPoint: "转折点",
	affectionInner: "内在好感",
	affectionOuter: "外在好感",
	inertia: "关系惯性",
	holder: "持有者",
	origin: "来历",
	owner: "归属",
	name: "名称",
	description: "描述",
	parent: "所属地点",
	atmosphere: "氛围",
	participants: "在场者",
	text: "内容",
	hp: "体力",
	health: "体力",
	action: "行为",
	attitude: "态度",
	affection: "好感",
	trust: "信任",
	knows: "知道",
	alive: "生死",
	count: "数量",
	note: "备注",
	openedAt: "开启时间",
	updatedAt: "更新时间",
	log: "流转记录",
	role: "角色定位",
	roleinstory: "故事角色定位",
	category: "分类",
	kind: "类型",
	importance: "重要度",
	priority: "优先级",
	faction: "阵营",
	occupation: "职业",
	personality: "性格",
	goal: "目标",
	goals: "目标",
	secret: "秘密",
	secrets: "秘密",
	inventory: "随身物品",
	items: "随身物品",
	equipment: "装备",
	weapon: "武器",
	money: "金钱",
	gold: "金币",
	energy: "精力",
	stamina: "体力",
	sanity: "理智",
	emotion: "情绪",
	mp: "魔力",
	state: "状态",
	affectioninner: "内在好感",
	affectionouter: "外在好感",
	relation: "关系",
	relationship: "关系",
	turningpoint: "转折点",
	present: "在场",
	active: "活跃状态",
	summary: "摘要",
	notes: "备注",
	level: "等级",
	score: "评分",
	favorability: "好感度",
	loyalty: "忠诚度",
	suspicion: "怀疑度",
	fear: "恐惧度",
};

function translateLedgerSegment(segment: string): string {
	return (
		LEDGER_NAMESPACE_LABELS[segment] ?? LEDGER_FIELD_LABELS[segment] ?? segment
	);
}

/** 将台账校验错误信息中的英文内部字段与枚举值替换为中文显示标签。 */
export function formatLocalizedLedgerError(message: string): string {
	return message
		.replace(
			/status 只能是 open、progress、fulfilled/g,
			"状态 只能是 未解、推进中、已兑现",
		)
		.replace(/tier 只能是 lead、minor/g, "角色层级 只能是 核心、次要")
		.replace(/affectionInner/g, "内在好感")
		.replace(/affectionOuter/g, "外在好感")
		.replace(/turningPoint/g, "转折点")
		.replace(/台账路径 ([^ ]+) 无效：/g, (_match, rawPath: string) => {
			const parts = rawPath
				.split(".")
				.map((part) => part.replace(/^"|"$/g, ""))
				.map((seg) => translateLedgerSegment(seg));
			return `台账「${parts.join(" · ")}」无效：`;
		});
}
