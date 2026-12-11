import type {
	StagePanelInventoryListWidget,
	StagePanelKvField,
	StagePanelKvGridWidget,
	StagePanelPayload,
	StagePanelRelationListWidget,
	StagePanelSectionDefinition,
	StagePanelStatBarField,
	StagePanelStatBarsWidget,
	StagePanelTone,
	StagePanelWidgetDefinition,
} from "@dramaticer/core";

/** L1 声明式舞台面板插件外壳（零 JS / 零 HTML / 零 iframe）。 */
export interface DeclarativeStagePanelPlugin {
	readonly format: "dramaticer.plugin";
	readonly formatVersion: 1;
	readonly name: string;
	readonly version: string;
	readonly kind: "stage-panel";
	readonly title: string;
	readonly description: string;
	readonly payload: StagePanelPayload;
}

export interface MvuPanelConvertOptions {
	readonly panelId?: string;
	readonly title?: string;
	readonly placement?: "dock" | "stage_top";
	readonly rootPath?: readonly string[];
}

export interface MvuPanelConvertStats {
	readonly statBarsCount: number;
	readonly badgeCount: number;
	readonly kvCount: number;
	readonly listCount: number;
	readonly sanitizedCount: number;
}

export interface MvuPanelConvertResult {
	readonly panel: StagePanelPayload;
	readonly plugin: DeclarativeStagePanelPlugin;
	readonly stats: MvuPanelConvertStats;
	readonly warnings: readonly string[];
}

const SCRIPT_OR_STYLE_BLOCK_RE =
	/<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const HTML_TAG_RE = /<\s*\/?\s*[a-zA-Z][^>]*>/g;
const UNSAFE_URI_OR_HANDLER_RE =
	/(?:javascript:|vbscript:|data:text\/html|\bon[a-z]+\s*=\s*["']?[^"'\s>]*["']?)/gi;
export const UNSAFE_CHECK_RE =
	/<\s*\/?\s*[a-zA-Z][^>]*>|javascript:|vbscript:|data:text\/html|\bon[a-z]+\s*=/i;

const SKIPPED_META_KEYS = new Set([
	"$meta",
	"_meta",
	"$schema",
	"__proto__",
	"constructor",
	"prototype",
	"initialized_lorebooks",
	"stat_data_meta",
]);

interface GaugeHeuristic {
	readonly pattern: RegExp;
	readonly tone: StagePanelTone;
	readonly defaultMax: number;
}

const GAUGE_HEURISTICS: readonly GaugeHeuristic[] = [
	{
		pattern: /^(?:hp|health|life|vit|vitality|生命|血量|气血|体力|stamina)$/i,
		tone: "cinnabar",
		defaultMax: 100,
	},
	{
		pattern: /^(?:mp|mana|sp|energy|灵力|魔力|法力|精力|真气|内力)$/i,
		tone: "slate",
		defaultMax: 100,
	},
	{
		pattern:
			/^(?:affection|favor|favorability|love|bond|trust|intimacy|好感|好感度|亲密|亲密度|信任|羁绊)$/i,
		tone: "ok",
		defaultMax: 100,
	},
	{
		pattern:
			/^(?:san|sanity|mood|morale|stress|fatigue|理智|精神|心情|压力|疲劳|士气)$/i,
		tone: "warn",
		defaultMax: 100,
	},
	{
		pattern:
			/^(?:corruption|danger|threat|alert|infection|污染|腐化|危险|警戒|黑化)$/i,
		tone: "bad",
		defaultMax: 100,
	},
];

const BADGE_KEY_RE =
	/(?:status|state|mood|emotion|location|place|weather|stance|role|title|rank|realm|buff|debuff|condition|phase|状态|心情|情绪|位置|地点|天气|身份|头衔|境界|立场|阶段)/i;

const RELATION_KEY_RE = /(?:relation|relations|relationships|bond|关系|人脉)/i;
const INVENTORY_KEY_RE =
	/(?:inventory|items|bag|equip|equipment|gear|skills|quests|tasks|物品|背包|行囊|装备|技能|任务|道具)/i;
const NON_GAUGE_NUMBER_RE =
	/(?:^|_|-)(?:gold|money|coin|coins|cash|day|days|turn|turns|floor|year|month|hour|minute|age|level|lv|exp|count|total|金币|银两|金钱|天数|回合|年龄|等级|数量)$/i;

export function isPlainRecord(
	value: unknown,
): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.getPrototypeOf(value) === Object.prototype
	);
}

/** 剥离 HTML 标签与脚本协议，确保所有文本严格满足 L1 安全约束。 */
export function sanitizePanelText(
	raw: string,
	fallback: string,
	counter?: { sanitized: number },
): string {
	const hadUnsafe = UNSAFE_CHECK_RE.test(raw);
	const cleaned = raw
		.replace(SCRIPT_OR_STYLE_BLOCK_RE, " ")
		.replace(HTML_TAG_RE, " ")
		.replace(UNSAFE_URI_OR_HANDLER_RE, " ")
		.replace(/[<>]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	if (hadUnsafe && counter !== undefined) {
		counter.sanitized += 1;
	}
	return cleaned.length > 0 ? cleaned.slice(0, 64) : fallback;
}

function makeSlug(raw: string, fallback: string): string {
	const ascii = raw
		.toLowerCase()
		.replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);
	return ascii.length > 0 ? ascii : fallback;
}

function makeUniqueId(base: string, used: Set<string>): string {
	let candidate = base;
	let index = 2;
	while (used.has(candidate)) {
		candidate = `${base}-${index}`;
		index += 1;
	}
	used.add(candidate);
	return candidate;
}

function findGaugeHeuristic(key: string): GaugeHeuristic | null {
	const normalized = key.trim();
	for (const item of GAUGE_HEURISTICS) {
		if (item.pattern.test(normalized)) return item;
	}
	return null;
}

function findPairedMaxKey(
	key: string,
	siblings: Record<string, unknown>,
): { maxKey: string; maxVal: number } | null {
	const lower = key.toLowerCase();
	const candidates = [
		`max_${key}`,
		`max${key}`,
		`${key}_max`,
		`${key}Max`,
		`max_${lower}`,
		`${lower}_max`,
		`最大${key}`,
		`${key}上限`,
	];
	for (const candidate of candidates) {
		for (const [sibKey, sibVal] of Object.entries(siblings)) {
			if (
				sibKey.toLowerCase() === candidate.toLowerCase() &&
				typeof sibVal === "number" &&
				Number.isFinite(sibVal) &&
				sibVal > 0
			) {
				return { maxKey: sibKey, maxVal: sibVal };
			}
		}
	}
	return null;
}

export function extractGaugeObject(
	value: unknown,
): { current: number; max: number } | null {
	if (
		Array.isArray(value) &&
		value.length === 2 &&
		typeof value[0] === "number" &&
		typeof value[1] === "number" &&
		Number.isFinite(value[0]) &&
		Number.isFinite(value[1]) &&
		value[1] > 0
	) {
		return { current: value[0], max: value[1] };
	}
	if (isPlainRecord(value)) {
		const cur = value.value ?? value.current ?? value.now ?? value.val;
		const max = value.max ?? value.limit ?? value.cap;
		if (
			typeof cur === "number" &&
			Number.isFinite(cur) &&
			typeof max === "number" &&
			Number.isFinite(max) &&
			max > 0
		) {
			return { current: cur, max };
		}
	}
	return null;
}

function isMaxCompanionKey(
	key: string,
	siblings: Record<string, unknown>,
): boolean {
	const stripped = key
		.replace(/^max[_-]?/i, "")
		.replace(/[_-]?max$/i, "")
		.replace(/^最大/, "")
		.replace(/上限$/, "");
	if (stripped === key || stripped.length === 0) return false;
	return Object.keys(siblings).some(
		(other) => other.toLowerCase() === stripped.toLowerCase(),
	);
}

interface CollectedSection {
	readonly id: string;
	readonly title: string;
	readonly widgets: StagePanelWidgetDefinition[];
}

/**
 * 确定性 0-LLM MVU 变量快照 → L1 `stage-panel` 安全声明式面板转换器：
 * - 数值槽（hp/mp/affection/san 或 `{value, max}`）→ `stat_bars`
 * - 短文本状态/布尔标记 → 紧凑状态 `kv_grid`
 * - 常规键值属性 → 键值 `kv_grid`
 * - 物品/技能/任务数组与关系映射 → `inventory_list` / `relation_list`
 * - 全流程零网络、零 LLM、零 JS/HTML 输出。
 */
export function convertMvuSnapshotToStagePanel(
	snapshot: Record<string, unknown>,
	options: MvuPanelConvertOptions = {},
): MvuPanelConvertResult {
	const counter = { sanitized: 0 };
	const warnings: string[] = [];
	const rootPath = options.rootPath ?? ["mvu"];
	const panelId = makeSlug(
		sanitizePanelText(
			options.panelId ?? "mvu-safe-panel",
			"mvu-safe-panel",
			counter,
		),
		"mvu-safe-panel",
	);
	const panelTitle = sanitizePanelText(
		options.title ?? "MVU 安全状态面板",
		"MVU 安全状态面板",
		counter,
	);
	const placement = options.placement ?? "dock";

	const usedSectionIds = new Set<string>();
	const usedWidgetIds = new Set<string>();
	const sections: CollectedSection[] = [];
	let statBarsCount = 0;
	let badgeCount = 0;
	let kvCount = 0;
	let listCount = 0;

	const collectGroup = (
		groupTitle: string,
		groupPath: readonly string[],
		record: Record<string, unknown>,
		depth: number,
	): void => {
		if (depth > 4) {
			warnings.push(`路径 ${groupPath.join(".")} 嵌套超过 4 层，已截断。`);
			return;
		}
		const bars: StagePanelStatBarField[] = [];
		const badgeFields: StagePanelKvField[] = [];
		const kvFields: StagePanelKvField[] = [];
		const extraWidgets: StagePanelWidgetDefinition[] = [];
		const nestedGroups: Array<{
			key: string;
			val: Record<string, unknown>;
		}> = [];

		for (const [rawKey, rawValue] of Object.entries(record)) {
			if (SKIPPED_META_KEYS.has(rawKey) || rawKey.startsWith("$")) continue;
			const safeKey = sanitizePanelText(rawKey, "field", counter);
			const safeLabel = sanitizePanelText(rawKey, "字段", counter);

			if (typeof rawValue === "string") {
				sanitizePanelText(rawValue, "", counter);
			}

			// 1. 复合数值条 {value, max} 或 [current, max]
			const compoundGauge = extractGaugeObject(rawValue);
			if (compoundGauge !== null) {
				const heuristic = findGaugeHeuristic(safeKey);
				bars.push({
					key: safeKey,
					label: safeLabel,
					max: compoundGauge.max,
					tone: heuristic?.tone ?? "cinnabar",
				});
				continue;
			}

			// 2. 数值字段：识别 gauge 或普通标量
			if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
				if (isMaxCompanionKey(rawKey, record)) continue;
				const heuristic = findGaugeHeuristic(safeKey);
				const pairedMax = findPairedMaxKey(rawKey, record);
				if (
					heuristic !== null ||
					pairedMax !== null ||
					(!NON_GAUGE_NUMBER_RE.test(safeKey) &&
						rawValue >= 0 &&
						rawValue <= 100)
				) {
					const inferredMax =
						pairedMax?.maxVal ??
						heuristic?.defaultMax ??
						(rawValue > 100 ? Math.ceil(rawValue / 100) * 100 : 100);
					bars.push({
						key: safeKey,
						label: safeLabel,
						max: inferredMax,
						...(pairedMax !== null
							? { maxKey: sanitizePanelText(pairedMax.maxKey, "max", counter) }
							: {}),
						tone: heuristic?.tone ?? "cinnabar",
					});
				} else {
					kvFields.push({ key: safeKey, label: safeLabel });
				}
				continue;
			}

			// 3. 字符串与布尔：短状态走状态徽章组，其余走键值网格
			if (typeof rawValue === "string" || typeof rawValue === "boolean") {
				const isBadge =
					typeof rawValue === "boolean" ||
					BADGE_KEY_RE.test(safeKey) ||
					(rawValue.trim().length > 0 && rawValue.trim().length <= 16);
				if (isBadge) {
					badgeFields.push({ key: safeKey, label: safeLabel });
				} else {
					kvFields.push({ key: safeKey, label: safeLabel });
				}
				continue;
			}

			// 4. 数组：归类为紧凑列表（inventory_list）
			if (Array.isArray(rawValue)) {
				for (const item of rawValue) {
					if (typeof item === "string") sanitizePanelText(item, "", counter);
				}
				const widgetId = makeUniqueId(
					`list-${makeSlug(safeKey, "items")}`,
					usedWidgetIds,
				);
				const listWidget: StagePanelInventoryListWidget = {
					id: widgetId,
					kind: "inventory_list",
					title: safeLabel,
					source: "ledger",
					path: [...rootPath, ...groupPath, safeKey],
					maxItems: Math.max(8, Math.min(30, rawValue.length + 4)),
				};
				extraWidgets.push(listWidget);
				listCount += 1;
				continue;
			}

			// 5. 嵌套对象：关系映射 / 物品映射 / 子分区
			if (isPlainRecord(rawValue)) {
				const entries = Object.entries(rawValue).filter(
					([k]) => !SKIPPED_META_KEYS.has(k) && !k.startsWith("$"),
				);
				if (entries.length === 0) continue;
				if (RELATION_KEY_RE.test(safeKey)) {
					const relWidget: StagePanelRelationListWidget = {
						id: makeUniqueId(`rel-${makeSlug(safeKey, "rel")}`, usedWidgetIds),
						kind: "relation_list",
						title: safeLabel,
						source: "ledger",
						maxItems: Math.max(8, Math.min(24, entries.length + 4)),
					};
					extraWidgets.push(relWidget);
					listCount += 1;
				} else if (INVENTORY_KEY_RE.test(safeKey)) {
					const invWidget: StagePanelInventoryListWidget = {
						id: makeUniqueId(`inv-${makeSlug(safeKey, "inv")}`, usedWidgetIds),
						kind: "inventory_list",
						title: safeLabel,
						source: "ledger",
						path: [...rootPath, ...groupPath, safeKey],
						maxItems: Math.max(8, Math.min(30, entries.length + 4)),
					};
					extraWidgets.push(invWidget);
					listCount += 1;
				} else {
					nestedGroups.push({ key: safeKey, val: rawValue });
				}
			}
		}

		const sectionWidgets: StagePanelWidgetDefinition[] = [];
		const ledgerPath = [...rootPath, ...groupPath];
		if (bars.length > 0) {
			const statWidget: StagePanelStatBarsWidget = {
				id: makeUniqueId(
					`bars-${makeSlug(groupTitle, "stats")}`,
					usedWidgetIds,
				),
				kind: "stat_bars",
				title: `${groupTitle} · 数值槽`,
				source: "ledger",
				path: ledgerPath,
				bars,
			};
			sectionWidgets.push(statWidget);
			statBarsCount += bars.length;
		}
		if (badgeFields.length > 0) {
			const badgeWidget: StagePanelKvGridWidget = {
				id: makeUniqueId(
					`badges-${makeSlug(groupTitle, "status")}`,
					usedWidgetIds,
				),
				kind: "kv_grid",
				title: `${groupTitle} · 状态徽章`,
				source: "ledger",
				path: ledgerPath,
				fields: badgeFields,
				maxItems: Math.max(6, badgeFields.length),
			};
			sectionWidgets.push(badgeWidget);
			badgeCount += badgeFields.length;
		}
		if (kvFields.length > 0) {
			const kvWidget: StagePanelKvGridWidget = {
				id: makeUniqueId(`kv-${makeSlug(groupTitle, "kv")}`, usedWidgetIds),
				kind: "kv_grid",
				title: `${groupTitle} · 详情属性`,
				source: "ledger",
				path: ledgerPath,
				fields: kvFields,
				maxItems: Math.max(8, kvFields.length),
			};
			sectionWidgets.push(kvWidget);
			kvCount += kvFields.length;
		}
		sectionWidgets.push(...extraWidgets);

		if (sectionWidgets.length > 0) {
			sections.push({
				id: makeUniqueId(
					`sec-${makeSlug(groupTitle, "group")}`,
					usedSectionIds,
				),
				title: groupTitle,
				widgets: sectionWidgets,
			});
		}

		for (const child of nestedGroups) {
			collectGroup(child.key, [...groupPath, child.key], child.val, depth + 1);
		}
	};

	collectGroup("核心状态", [], snapshot, 0);

	if (sections.length === 0) {
		sections.push({
			id: "sec-overview",
			title: "基础状态",
			widgets: [
				{
					id: "kv-overview",
					kind: "kv_grid",
					title: "变量总览",
					source: "ledger",
					path: [...rootPath],
					maxItems: 12,
				},
			],
		});
		warnings.push("快照中未检测到可分类变量，已生成默认总览面板。");
	}

	const panel: StagePanelPayload = {
		panelId,
		title: panelTitle,
		placement,
		priority: 10,
		sections: sections as readonly StagePanelSectionDefinition[],
	};

	const plugin: DeclarativeStagePanelPlugin = {
		format: "dramaticer.plugin",
		formatVersion: 1,
		name: `luker.panel.${panelId}`,
		version: "1.0.0",
		kind: "stage-panel",
		title: panelTitle,
		description: "由 Luker 0-LLM MVU 转换器自动生成的安全声明式 L1 舞台面板。",
		payload: panel,
	};

	return {
		panel,
		plugin,
		stats: {
			statBarsCount,
			badgeCount,
			kvCount,
			listCount,
			sanitizedCount: counter.sanitized,
		},
		warnings,
	};
}
