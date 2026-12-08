/**
 * 台账内部字段与枚举的中文显示标签唯一权威源（L1 UI 与派生摘要共用，遵循 GLOSSARY.md）。
 * 存储与写回接口保留英文原始路径/键值，界面层不得直接暴露未映射的内部键名。
 */

export const LEDGER_NAMESPACE_LABELS: Readonly<Record<string, string>> = {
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

export const LEDGER_FIELD_LABELS: Readonly<Record<string, string>> = {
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

export const LEDGER_VALUE_LABELS: Readonly<Record<string, string>> = {
	lead: "核心",
	minor: "次要",
	open: "未解",
	progress: "推进中",
	advancing: "推进中",
	in_progress: "推进中",
	fulfilled: "已兑现",
	resolved: "已解决",
	abandoned: "已放弃",
	protagonist: "主角",
	main: "核心配角",
	supporting: "配角",
	background: "背景",
	preference: "你的偏好",
	boundary: "你的底线",
	correction: "你纠正过",
	major: "重要",
	npc: "配角",
	ally: "盟友",
	enemy: "敌对",
	rival: "对手",
	villain: "反派",
	neutral: "中立",
	friendly: "友善",
	hostile: "敌意",
	wary: "戒备",
	suspicious: "起疑",
	calm: "平静",
	anxious: "焦躁",
	angry: "愤怒",
	sad: "低落",
	happy: "愉悦",
	character: "人物",
	location: "地点",
	item: "物件",
	faction: "势力",
	lore: "常识",
	event: "事件",
	unknown: "未分类",
	other: "其他",
	closed: "已关闭",
	done: "已完成",
	completed: "已完成",
	pending: "待定",
	active: "活跃",
	inactive: "停用",
	disabled: "已停用",
	enabled: "已启用",
	alive: "存活",
	dead: "身亡",
	injured: "受伤",
	healthy: "健康",
	normal: "正常",
	present: "在场",
	absent: "不在场",
	true: "是",
	false: "否",
	yes: "是",
	no: "否",
	none: "无",
	null: "无",
	low: "低",
	medium: "中",
	high: "高",
};

export function translateLedgerSegment(segment: string): string {
	return (
		LEDGER_NAMESPACE_LABELS[segment] ?? LEDGER_FIELD_LABELS[segment] ?? segment
	);
}

export function translateLedgerField(field: string): string {
	return (
		LEDGER_FIELD_LABELS[field] ??
		LEDGER_FIELD_LABELS[field.toLowerCase()] ??
		LEDGER_NAMESPACE_LABELS[field] ??
		field
	);
}

export function translateLedgerOwner(path: readonly string[]): string {
	const prefix = path.slice(0, -1);
	if (prefix.length === 0) return translateLedgerSegment(path[0] ?? "");
	return prefix.map((seg) => translateLedgerSegment(seg)).join(" · ");
}

export function translateLedgerDisplayValue(value: unknown): unknown {
	if (typeof value === "boolean") {
		return value ? "是" : "否";
	}
	if (typeof value === "string") {
		return (
			LEDGER_VALUE_LABELS[value] ??
			LEDGER_VALUE_LABELS[value.toLowerCase()] ??
			value
		);
	}
	return value;
}

const CLUE_STATUS_REVERSE: Readonly<Record<string, string>> = {
	未解: "open",
	推进中: "progress",
	已兑现: "fulfilled",
	已解决: "fulfilled",
};

const CHARACTER_TIER_REVERSE: Readonly<Record<string, string>> = {
	核心: "lead",
	次要: "minor",
};

const ROLE_IN_STORY_REVERSE: Readonly<Record<string, string>> = {
	主角: "protagonist",
	核心配角: "main",
	配角: "supporting",
	背景: "background",
};

const GENERAL_VALUE_REVERSE: Readonly<Record<string, string>> =
	Object.fromEntries(
		Object.entries(LEDGER_VALUE_LABELS).map(([key, label]) => [label, key]),
	);

/**
 * 将一级界面中文化后的台账值（如「未解」「已兑现」「核心」「次要」「是」「否」）
 * 反向映射回存储层规范值，供提交 `/memory/state` 前调用。
 */
export function reverseTranslateLedgerValue(
	value: unknown,
	path: readonly string[] = [],
	previous?: unknown,
): unknown {
	if (typeof value !== "string") return value;
	const trimmed = value.trim();
	const namespace = path[0] ?? "";
	const field = path[path.length - 1] ?? "";
	if (namespace === "clue" && field === "status") {
		return CLUE_STATUS_REVERSE[trimmed] ?? trimmed;
	}
	if (namespace === "character" && field === "tier") {
		return CHARACTER_TIER_REVERSE[trimmed] ?? trimmed;
	}
	if (field === "roleInStory") {
		return ROLE_IN_STORY_REVERSE[trimmed] ?? trimmed;
	}
	if (typeof previous === "boolean") {
		if (trimmed === "是" || trimmed === "true") return true;
		if (trimmed === "否" || trimmed === "false") return false;
	}
	if (
		typeof previous === "string" &&
		Object.hasOwn(LEDGER_VALUE_LABELS, previous)
	) {
		return GENERAL_VALUE_REVERSE[trimmed] ?? trimmed;
	}
	return value;
}

/**
 * 解析界面就地编辑的台账输入文本：先做中文枚举/布尔反向映射，再按既有类型解析 JSON 或保留字符串。
 */
export function parseLocalizedLedgerValue(
	text: string,
	path: readonly string[] = [],
	previous?: unknown,
): unknown {
	const reversed = reverseTranslateLedgerValue(text, path, previous);
	if (typeof reversed !== "string") return reversed;
	if (typeof previous === "string") return reversed;
	if (previous === undefined) {
		const trimmed = reversed.trim();
		if (trimmed === "是") return true;
		if (trimmed === "否") return false;
	}
	try {
		return JSON.parse(reversed);
	} catch {
		return reversed;
	}
}

/** 将台账校验错误信息中的英文内部字段与枚举值替换为中文显示标签（不改变核心校验逻辑）。 */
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
