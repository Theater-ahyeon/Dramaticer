import {
	assertJsonValue,
	assertPlainObject,
	rejectUnknownKeys,
} from "../json.js";

/** 原生零代码舞台面板内置的 5 种安全只读组件类型（Tier 1，无 JS / iframe）。 */
export const STAGE_PANEL_WIDGET_KINDS = [
	"stat_bars",
	"kv_grid",
	"entity_cards",
	"inventory_list",
	"relation_list",
] as const;

export type StagePanelWidgetKind = (typeof STAGE_PANEL_WIDGET_KINDS)[number];

export const STAGE_PANEL_DATA_SOURCES = [
	"ledger",
	"codex_entities",
	"codex_relations",
	"codex_axioms",
	"codex_threads",
] as const;

export type StagePanelDataSource = (typeof STAGE_PANEL_DATA_SOURCES)[number];

export const STAGE_PANEL_TONES = [
	"cinnabar",
	"ok",
	"warn",
	"bad",
	"slate",
] as const;

export type StagePanelTone = (typeof STAGE_PANEL_TONES)[number];

export interface StagePanelStatBarField {
	readonly key: string;
	readonly label: string;
	readonly max?: number;
	readonly maxKey?: string;
	readonly tone?: StagePanelTone;
}

export interface StagePanelKvField {
	readonly key: string;
	readonly label: string;
}

export interface StagePanelStatBarsWidget {
	readonly id: string;
	readonly kind: "stat_bars";
	readonly title: string;
	readonly source: "ledger" | "codex_entities";
	readonly path?: readonly string[];
	readonly entityKind?: string;
	readonly bars: readonly StagePanelStatBarField[];
}

export interface StagePanelKvGridWidget {
	readonly id: string;
	readonly kind: "kv_grid";
	readonly title: string;
	readonly source: "ledger" | "codex_axioms" | "codex_threads";
	readonly path?: readonly string[];
	readonly fields?: readonly StagePanelKvField[];
	readonly maxItems?: number;
}

export interface StagePanelEntityCardsWidget {
	readonly id: string;
	readonly kind: "entity_cards";
	readonly title: string;
	readonly source: "codex_entities" | "ledger";
	readonly entityKind?: string;
	readonly includeFallback?: boolean;
	readonly maxItems?: number;
}

export interface StagePanelInventoryListWidget {
	readonly id: string;
	readonly kind: "inventory_list";
	readonly title: string;
	readonly source: "ledger";
	readonly path?: readonly string[];
	readonly holderFilter?: string;
	readonly maxItems?: number;
}

export interface StagePanelRelationListWidget {
	readonly id: string;
	readonly kind: "relation_list";
	readonly title: string;
	readonly source: "codex_relations" | "ledger";
	readonly maxItems?: number;
}

export type StagePanelWidgetDefinition =
	| StagePanelStatBarsWidget
	| StagePanelKvGridWidget
	| StagePanelEntityCardsWidget
	| StagePanelInventoryListWidget
	| StagePanelRelationListWidget;

export interface StagePanelSectionDefinition {
	readonly id: string;
	readonly title: string;
	readonly widgets: readonly StagePanelWidgetDefinition[];
}

export interface StagePanelPayload {
	readonly panelId: string;
	readonly title: string;
	readonly placement?: "dock" | "stage_top";
	readonly priority?: number;
	readonly sections: readonly StagePanelSectionDefinition[];
}

const UNSAFE_MARKUP_RE =
	/<\s*\/?\s*[a-zA-Z][^>]*>|javascript:|vbscript:|data:text\/html|\bon[a-z]+\s*=/i;

function assertSafeText(value: unknown, path: string): string {
	if (typeof value !== "string") {
		throw new Error(`${path} 必须是字符串`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		throw new Error(`${path} 不能是空字符串`);
	}
	if (UNSAFE_MARKUP_RE.test(trimmed)) {
		throw new Error(`${path} 不允许包含 HTML 标签或可执行脚本片段`);
	}
	return trimmed;
}

function readOptionalPositiveInt(
	value: unknown,
	path: string,
): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
		throw new Error(`${path} 必须是正整数`);
	}
	return value;
}

function readOptionalFiniteNumber(
	value: unknown,
	path: string,
): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error(`${path} 必须是有限数字`);
	}
	return value;
}

function readOptionalPath(
	value: unknown,
	path: string,
): readonly string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error(`${path} 必须是非空字符串数组`);
	}
	return value.map((segment, index) =>
		assertSafeText(segment, `${path}[${index}]`),
	);
}

function assertWidgetDefinition(
	value: unknown,
	path: string,
): StagePanelWidgetDefinition {
	const obj = assertPlainObject(value, path);
	const kind = obj.kind;
	if (
		typeof kind !== "string" ||
		!(STAGE_PANEL_WIDGET_KINDS as readonly string[]).includes(kind)
	) {
		throw new Error(
			`${path}.kind 必须是 ${STAGE_PANEL_WIDGET_KINDS.join("、")} 之一`,
		);
	}
	const id = assertSafeText(obj.id, `${path}.id`);
	const title = assertSafeText(obj.title, `${path}.title`);

	switch (kind as StagePanelWidgetKind) {
		case "stat_bars": {
			rejectUnknownKeys(
				obj,
				["id", "kind", "title", "source", "path", "entityKind", "bars"],
				path,
			);
			const source = obj.source;
			if (source !== "ledger" && source !== "codex_entities") {
				throw new Error(`${path}.source 必须是 ledger 或 codex_entities`);
			}
			const ledgerPath = readOptionalPath(obj.path, `${path}.path`);
			const entityKind =
				obj.entityKind === undefined
					? undefined
					: assertSafeText(obj.entityKind, `${path}.entityKind`);
			if (obj.bars !== undefined && !Array.isArray(obj.bars)) {
				throw new Error(`${path}.bars 必须是数组`);
			}
			const bars = (obj.bars ?? []).map((item, idx) => {
				const barPath = `${path}.bars[${idx}]`;
				const barObj = assertPlainObject(item, barPath);
				rejectUnknownKeys(
					barObj,
					["key", "label", "max", "maxKey", "tone"],
					barPath,
				);
				const key = assertSafeText(barObj.key, `${barPath}.key`);
				const label = assertSafeText(barObj.label, `${barPath}.label`);
				const max = readOptionalFiniteNumber(barObj.max, `${barPath}.max`);
				if (max !== undefined && max <= 0) {
					throw new Error(`${barPath}.max 必须大于 0`);
				}
				const maxKey =
					barObj.maxKey === undefined
						? undefined
						: assertSafeText(barObj.maxKey, `${barPath}.maxKey`);
				const tone = barObj.tone;
				if (
					tone !== undefined &&
					(typeof tone !== "string" ||
						!(STAGE_PANEL_TONES as readonly string[]).includes(tone))
				) {
					throw new Error(
						`${barPath}.tone 必须是 ${STAGE_PANEL_TONES.join("、")} 之一`,
					);
				}
				return {
					key,
					label,
					...(max === undefined ? {} : { max }),
					...(maxKey === undefined ? {} : { maxKey }),
					...(tone === undefined ? {} : { tone: tone as StagePanelTone }),
				};
			});
			return {
				id,
				kind: "stat_bars",
				title,
				source,
				...(ledgerPath === undefined ? {} : { path: ledgerPath }),
				...(entityKind === undefined ? {} : { entityKind }),
				bars,
			};
		}
		case "kv_grid": {
			rejectUnknownKeys(
				obj,
				["id", "kind", "title", "source", "path", "fields", "maxItems"],
				path,
			);
			const source = obj.source;
			if (
				source !== "ledger" &&
				source !== "codex_axioms" &&
				source !== "codex_threads"
			) {
				throw new Error(
					`${path}.source 必须是 ledger、codex_axioms 或 codex_threads`,
				);
			}
			const ledgerPath = readOptionalPath(obj.path, `${path}.path`);
			if (obj.fields !== undefined && !Array.isArray(obj.fields)) {
				throw new Error(`${path}.fields 必须是数组`);
			}
			const fields =
				obj.fields === undefined
					? undefined
					: obj.fields.map((item, idx) => {
							const fieldPath = `${path}.fields[${idx}]`;
							const fObj = assertPlainObject(item, fieldPath);
							rejectUnknownKeys(fObj, ["key", "label"], fieldPath);
							return {
								key: assertSafeText(fObj.key, `${fieldPath}.key`),
								label: assertSafeText(fObj.label, `${fieldPath}.label`),
							};
						});
			const maxItems = readOptionalPositiveInt(
				obj.maxItems,
				`${path}.maxItems`,
			);
			return {
				id,
				kind: "kv_grid",
				title,
				source,
				...(ledgerPath === undefined ? {} : { path: ledgerPath }),
				...(fields === undefined ? {} : { fields }),
				...(maxItems === undefined ? {} : { maxItems }),
			};
		}
		case "entity_cards": {
			rejectUnknownKeys(
				obj,
				[
					"id",
					"kind",
					"title",
					"source",
					"entityKind",
					"includeFallback",
					"maxItems",
				],
				path,
			);
			const source = obj.source;
			if (source !== "codex_entities" && source !== "ledger") {
				throw new Error(`${path}.source 必须是 codex_entities 或 ledger`);
			}
			const entityKind =
				obj.entityKind === undefined
					? undefined
					: assertSafeText(obj.entityKind, `${path}.entityKind`);
			if (
				obj.includeFallback !== undefined &&
				typeof obj.includeFallback !== "boolean"
			) {
				throw new Error(`${path}.includeFallback 必须是布尔值`);
			}
			const maxItems = readOptionalPositiveInt(
				obj.maxItems,
				`${path}.maxItems`,
			);
			return {
				id,
				kind: "entity_cards",
				title,
				source,
				...(entityKind === undefined ? {} : { entityKind }),
				...(obj.includeFallback === undefined
					? {}
					: { includeFallback: obj.includeFallback }),
				...(maxItems === undefined ? {} : { maxItems }),
			};
		}
		case "inventory_list": {
			rejectUnknownKeys(
				obj,
				["id", "kind", "title", "source", "path", "holderFilter", "maxItems"],
				path,
			);
			if (obj.source !== "ledger") {
				throw new Error(`${path}.source 必须是 ledger`);
			}
			const ledgerPath = readOptionalPath(obj.path, `${path}.path`);
			const holderFilter =
				obj.holderFilter === undefined
					? undefined
					: assertSafeText(obj.holderFilter, `${path}.holderFilter`);
			const maxItems = readOptionalPositiveInt(
				obj.maxItems,
				`${path}.maxItems`,
			);
			return {
				id,
				kind: "inventory_list",
				title,
				source: "ledger",
				...(ledgerPath === undefined ? {} : { path: ledgerPath }),
				...(holderFilter === undefined ? {} : { holderFilter }),
				...(maxItems === undefined ? {} : { maxItems }),
			};
		}
		case "relation_list": {
			rejectUnknownKeys(
				obj,
				["id", "kind", "title", "source", "maxItems"],
				path,
			);
			const source = obj.source;
			if (source !== "codex_relations" && source !== "ledger") {
				throw new Error(`${path}.source 必须是 codex_relations 或 ledger`);
			}
			const maxItems = readOptionalPositiveInt(
				obj.maxItems,
				`${path}.maxItems`,
			);
			return {
				id,
				kind: "relation_list",
				title,
				source,
				...(maxItems === undefined ? {} : { maxItems }),
			};
		}
	}
}

/** 校验声明式舞台面板负载：纯 JSON 只读结构，禁止任何 HTML、脚本或可执行代码。 */
export function assertStagePanelPayload(
	raw: unknown,
	path = "stagePanel.payload",
): StagePanelPayload {
	assertJsonValue(raw, path);
	const obj = assertPlainObject(raw, path);
	rejectUnknownKeys(
		obj,
		["panelId", "title", "placement", "priority", "sections"],
		path,
	);
	const panelId = assertSafeText(obj.panelId, `${path}.panelId`);
	const title = assertSafeText(obj.title, `${path}.title`);
	const placement = obj.placement;
	if (
		placement !== undefined &&
		placement !== "dock" &&
		placement !== "stage_top"
	) {
		throw new Error(`${path}.placement 必须是 dock 或 stage_top`);
	}
	const priority = readOptionalFiniteNumber(obj.priority, `${path}.priority`);
	if (!Array.isArray(obj.sections) || obj.sections.length === 0) {
		throw new Error(`${path}.sections 必须是非空数组`);
	}
	const sectionIds = new Set<string>();
	const widgetIds = new Set<string>();
	const sections: StagePanelSectionDefinition[] = obj.sections.map(
		(secRaw, sIdx) => {
			const secPath = `${path}.sections[${sIdx}]`;
			const secObj = assertPlainObject(secRaw, secPath);
			rejectUnknownKeys(secObj, ["id", "title", "widgets"], secPath);
			const secId = assertSafeText(secObj.id, `${secPath}.id`);
			if (sectionIds.has(secId)) {
				throw new Error(`${secPath}.id 重复：${secId}`);
			}
			sectionIds.add(secId);
			const secTitle = assertSafeText(secObj.title, `${secPath}.title`);
			if (!Array.isArray(secObj.widgets) || secObj.widgets.length === 0) {
				throw new Error(`${secPath}.widgets 必须是非空数组`);
			}
			const widgets = secObj.widgets.map((wRaw, wIdx) => {
				const widget = assertWidgetDefinition(
					wRaw,
					`${secPath}.widgets[${wIdx}]`,
				);
				if (widgetIds.has(widget.id)) {
					throw new Error(`${secPath}.widgets[${wIdx}].id 重复：${widget.id}`);
				}
				widgetIds.add(widget.id);
				return widget;
			});
			return { id: secId, title: secTitle, widgets };
		},
	);
	return {
		panelId,
		title,
		...(placement === undefined ? {} : { placement }),
		...(priority === undefined ? {} : { priority }),
		sections,
	};
}

export const DEFAULT_NATIVE_STAGE_PANEL_PAYLOAD: StagePanelPayload = {
	panelId: "native-stage-default",
	title: "舞台面板",
	placement: "dock",
	priority: 0,
	sections: [
		{
			id: "current-stage",
			title: "当前舞台",
			widgets: [
				{
					id: "scene-info",
					kind: "kv_grid",
					title: "当前场景",
					source: "ledger",
					path: ["scene"],
					maxItems: 8,
				},
				{
					id: "time-info",
					kind: "kv_grid",
					title: "故事时间",
					source: "ledger",
					path: ["time"],
					maxItems: 4,
				},
				{
					id: "actor-stats",
					kind: "stat_bars",
					title: "角色状态",
					source: "ledger",
					path: ["character"],
					bars: [],
				},
			],
		},
		{
			id: "cast-and-relations",
			title: "在场人物与关系",
			widgets: [
				{
					id: "stage-entities",
					kind: "entity_cards",
					title: "人物档案",
					source: "codex_entities",
					entityKind: "character",
					includeFallback: true,
					maxItems: 12,
				},
				{
					id: "stage-relations",
					kind: "relation_list",
					title: "关系脉络",
					source: "codex_relations",
					maxItems: 16,
				},
			],
		},
		{
			id: "inventory-and-threads",
			title: "行囊与伏笔",
			widgets: [
				{
					id: "stage-inventory",
					kind: "inventory_list",
					title: "随身与场景物品",
					source: "ledger",
					path: ["item"],
					maxItems: 20,
				},
				{
					id: "stage-threads",
					kind: "kv_grid",
					title: "未完线头",
					source: "codex_threads",
					maxItems: 10,
				},
			],
		},
	],
};

export const DEFAULT_NATIVE_STAGE_PANEL = {
	format: "dramaticer.plugin" as const,
	formatVersion: 1 as const,
	name: "native.stage-panel.default",
	version: "1.0.0",
	kind: "stage-panel" as const,
	title: "默认原生舞台面板",
	description: "只读投影当前场景、时间、人物档案、关系、物品与未完线头。",
	payload: DEFAULT_NATIVE_STAGE_PANEL_PAYLOAD,
};
