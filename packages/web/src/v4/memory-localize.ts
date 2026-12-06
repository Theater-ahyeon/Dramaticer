import {
	translateLedgerDisplayValue,
	translateLedgerField,
	translateLedgerOwner,
	translateLedgerSegment,
} from "@dramaticer/core/ledger-labels";

const EXTRA_FIELD_LABELS: Readonly<Record<string, string>> = {
	tier: "角色层级",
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
	mood: "情绪",
	emotion: "情绪",
	health: "健康",
	hp: "体力",
	mp: "魔力",
	status: "状态",
	state: "状态",
	location: "位置",
	place: "地点",
	outfit: "衣着",
	clothes: "衣着",
	appearance: "外貌",
	posture: "姿态",
	pose: "姿势",
	identity: "身份",
	injuries: "伤势",
	injury: "伤势",
	affection: "好感",
	affectioninner: "内在好感",
	affectionouter: "外在好感",
	trust: "信任",
	attitude: "态度",
	relation: "关系",
	relationship: "关系",
	stage: "关系阶段",
	turningpoint: "转折点",
	inertia: "关系惯性",
	alive: "生死",
	present: "在场",
	active: "活跃状态",
	summary: "摘要",
	notes: "备注",
	note: "备注",
	description: "描述",
	name: "名称",
	owner: "归属",
	holder: "持有者",
	origin: "来历",
	atmosphere: "氛围",
	participants: "在场者",
	count: "数量",
	level: "等级",
	score: "评分",
	favorability: "好感度",
	loyalty: "忠诚度",
	suspicion: "怀疑度",
	fear: "恐惧度",
};

const EXTRA_VALUE_LABELS: Readonly<Record<string, string>> = {
	lead: "核心",
	major: "重要",
	minor: "次要",
	protagonist: "主角",
	main: "核心配角",
	supporting: "配角",
	background: "背景",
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
	open: "未解",
	progress: "推进中",
	advancing: "推进中",
	in_progress: "推进中",
	fulfilled: "已兑现",
	resolved: "已解决",
	closed: "已关闭",
	done: "已完成",
	completed: "已完成",
	abandoned: "已放弃",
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
	preference: "你的偏好",
	boundary: "你的底线",
	correction: "你纠正过",
};

function stripQuotes(raw: string): string {
	const trimmed = raw.trim();
	if (
		trimmed.length >= 2 &&
		((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
			(trimmed.startsWith("'") && trimmed.endsWith("'")))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

export function localizeFieldName(field: string): string {
	const clean = field.trim();
	const fromCore = translateLedgerField(clean);
	if (fromCore !== clean) return fromCore;
	const lower = clean.toLowerCase();
	return EXTRA_FIELD_LABELS[lower] ?? clean;
}

export function localizeSegmentName(segment: string): string {
	const clean = segment.trim();
	const fromCore = translateLedgerSegment(clean);
	if (fromCore !== clean) return fromCore;
	const lower = clean.toLowerCase();
	return EXTRA_VALUE_LABELS[lower] ?? EXTRA_FIELD_LABELS[lower] ?? clean;
}

export function localizeOwnerPath(path: readonly string[]): string {
	const translated = translateLedgerOwner(path);
	return translated
		.split(" · ")
		.map((part) => localizeSegmentName(part))
		.join(" · ");
}

export function localizeSingleToken(raw: string): string {
	const unquoted = stripQuotes(raw);
	const fromCore = translateLedgerDisplayValue(unquoted);
	if (typeof fromCore === "string" && fromCore !== unquoted) {
		return fromCore;
	}
	const lower = unquoted.toLowerCase();
	return EXTRA_VALUE_LABELS[lower] ?? raw;
}

export function localizeDisplayValue(value: unknown): unknown {
	if (typeof value === "boolean") {
		return value ? "是" : "否";
	}
	if (typeof value === "string") {
		const unquoted = stripQuotes(value);
		const direct = localizeSingleToken(unquoted);
		if (direct !== unquoted) return direct;
		if (/^[A-Za-z_]+(?:\s*[,，、/·]\s*[A-Za-z_]+)+$/.test(unquoted)) {
			const parts = unquoted.split(/\s*([,，、/·])\s*/);
			const translated = parts
				.map((part, idx) => (idx % 2 === 1 ? "、" : localizeSingleToken(part)))
				.join("");
			if (translated !== unquoted) return translated;
		}
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((item) => localizeDisplayValue(item));
	}
	return translateLedgerDisplayValue(value);
}

/** 将「字段：值」形式的记忆语句与局面摘要彻底中文化，绝不泄露裸英文内部枚举值；自由叙事里的时刻/网址/引语保持原样。 */
export function localizeStatementLine(text: string): string {
	const trimmed = text.trim();
	const sep = trimmed.search(/[：:]/);
	if (sep <= 0) {
		return localizeSingleToken(trimmed);
	}
	const key = trimmed.slice(0, sep).trim();
	const val = trimmed.slice(sep + 1).trim();
	// 跳过时间戳（如 20:30）、协议（http://）与带引号叙事对话，避免破坏自由文本。
	if (/^\d+$/.test(key) || /^https?$/i.test(key)) {
		return trimmed;
	}
	const mappedKey = localizeFieldName(key);
	const mappedVal = String(localizeDisplayValue(val));
	if (mappedKey === key && mappedVal === val) {
		return trimmed;
	}
	return `${mappedKey}：${mappedVal}`;
}

/** 将多行或标点拼接的记事正文（如「现在」里的 `protagonist，lead。` 或 `tier：lead；roleInStory：protagonist`）逐段中文化。 */
export function localizeMemoryParagraph(text: string): string {
	if (text.trim() === "") return text;
	return text
		.split("\n")
		.map((line) =>
			line
				.split(/([；;，,、·。])/)
				.map((part, idx) => {
					if (idx % 2 === 1) return part;
					const leading = part.match(/^\s*/)?.[0] ?? "";
					const trailing = part.match(/\s*$/)?.[0] ?? "";
					const core = part.trim();
					if (core === "") return part;
					return `${leading}${localizeStatementLine(core)}${trailing}`;
				})
				.join(""),
		)
		.join("\n");
}
