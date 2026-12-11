import type { StagePanelPayload } from "@dramaticer/core";
import type {
	StagePanelInventoryItem,
	StagePanelKvItem,
	StagePanelRelationItem,
	StagePanelStatBarItem,
	StagePanelView,
	StagePanelWidgetView,
} from "@dramaticer/protocol";
import {
	UNSAFE_CHECK_RE,
	extractGaugeObject,
	isPlainRecord,
	sanitizePanelText,
} from "./mvu-to-panel-converter";

const RELATION_KEY_RE = /(?:relation|relations|relationships|bond|关系|人脉)/i;

function readByPath(
	snapshot: Record<string, unknown>,
	path?: readonly string[],
): unknown {
	if (path === undefined || path.length === 0) return snapshot;
	const effective =
		path[0] === "mvu" && !("mvu" in snapshot) ? path.slice(1) : path;
	let current: unknown = snapshot;
	for (const segment of effective) {
		if (!isPlainRecord(current)) return undefined;
		current = current[segment];
	}
	return current;
}

function formatPreviewScalar(value: unknown): string {
	if (value === null || value === undefined) return "—";
	if (typeof value === "boolean") return value ? "是" : "否";
	if (typeof value === "number") return String(value);
	if (typeof value === "string") return sanitizePanelText(value, "—");
	if (Array.isArray(value)) return `${value.length} 项`;
	if (isPlainRecord(value)) {
		const gauge = extractGaugeObject(value);
		if (gauge !== null) return `${gauge.current} / ${gauge.max}`;
		return `${Object.keys(value).length} 项`;
	}
	return String(value);
}

/** 用样例台账/MVU 快照本地实时渲染 L1 `StagePanelView` 预览，零网络调用。 */
export function evaluateStagePanelPreview(
	panel: StagePanelPayload,
	snapshot: Record<string, unknown>,
): StagePanelView {
	return {
		panelId: panel.panelId,
		title: panel.title,
		placement: panel.placement ?? "dock",
		sections: panel.sections.map((section) => ({
			id: section.id,
			title: section.title,
			widgets: section.widgets.map((widget): StagePanelWidgetView => {
				if (widget.kind === "stat_bars") {
					const target = readByPath(snapshot, widget.path);
					const record = isPlainRecord(target) ? target : snapshot;
					const items: StagePanelStatBarItem[] = widget.bars.map((bar) => {
						const rawVal = record[bar.key];
						const compound = extractGaugeObject(rawVal);
						const numeric =
							compound !== null
								? compound.current
								: typeof rawVal === "number" && Number.isFinite(rawVal)
									? rawVal
									: 0;
						const maxFromKey =
							bar.maxKey !== undefined &&
							typeof record[bar.maxKey] === "number" &&
							(record[bar.maxKey] as number) > 0
								? (record[bar.maxKey] as number)
								: undefined;
						const max = compound?.max ?? maxFromKey ?? bar.max ?? 100;
						return {
							key: bar.key,
							label: bar.label,
							value: numeric,
							max,
							displayValue: `${numeric} / ${max}`,
							...(bar.tone === undefined ? {} : { tone: bar.tone }),
						};
					});
					return {
						id: widget.id,
						kind: "stat_bars",
						title: widget.title,
						items,
					};
				}

				if (widget.kind === "kv_grid") {
					const target = readByPath(snapshot, widget.path);
					const record = isPlainRecord(target) ? target : snapshot;
					const items: StagePanelKvItem[] =
						widget.fields !== undefined && widget.fields.length > 0
							? widget.fields.map((field) => ({
									label: field.label,
									value: formatPreviewScalar(record[field.key]),
								}))
							: Object.entries(record)
									.filter(([, val]) => typeof val !== "object" || val === null)
									.slice(0, widget.maxItems ?? 8)
									.map(([k, val]) => ({
										label: sanitizePanelText(k, "字段"),
										value: formatPreviewScalar(val),
									}));
					return { id: widget.id, kind: "kv_grid", title: widget.title, items };
				}

				if (widget.kind === "inventory_list") {
					const target = readByPath(snapshot, widget.path);
					const limit = widget.maxItems ?? 12;
					const items: StagePanelInventoryItem[] = [];
					if (Array.isArray(target)) {
						for (let i = 0; i < Math.min(limit, target.length); i += 1) {
							const entry = target[i];
							if (typeof entry === "string") {
								items.push({
									id: `${widget.id}-${i}`,
									name: sanitizePanelText(entry, "物品"),
								});
							} else if (isPlainRecord(entry)) {
								items.push({
									id: `${widget.id}-${i}`,
									name: formatPreviewScalar(
										entry.name ?? entry.title ?? `条目 ${i + 1}`,
									),
									detail:
										entry.count !== undefined
											? `×${formatPreviewScalar(entry.count)}`
											: entry.desc !== undefined
												? formatPreviewScalar(entry.desc)
												: undefined,
								});
							}
						}
					} else if (isPlainRecord(target)) {
						for (const [k, v] of Object.entries(target).slice(0, limit)) {
							items.push({
								id: `${widget.id}-${k}`,
								name: sanitizePanelText(k, "物品"),
								detail: formatPreviewScalar(v),
							});
						}
					}
					return {
						id: widget.id,
						kind: "inventory_list",
						title: widget.title,
						items,
					};
				}

				if (widget.kind === "relation_list") {
					const relItems: StagePanelRelationItem[] = [];
					for (const [k, v] of Object.entries(snapshot)) {
						if (!RELATION_KEY_RE.test(k) || !isPlainRecord(v)) continue;
						for (const [targetName, relVal] of Object.entries(v).slice(
							0,
							widget.maxItems ?? 12,
						)) {
							relItems.push({
								fromName: "主角",
								toName: sanitizePanelText(targetName, "角色"),
								label: formatPreviewScalar(relVal),
							});
						}
					}
					return {
						id: widget.id,
						kind: "relation_list",
						title: widget.title,
						items: relItems,
					};
				}

				return {
					id: widget.id,
					kind: "entity_cards",
					title: widget.title,
					items: [],
				};
			}),
		})),
	};
}

/** 浏览器侧 L1 面板结构与安全校验（拒绝 HTML/脚本片段与非法结构）。 */
export function validateStagePanelSpec(raw: unknown):
	| { readonly ok: true; readonly panel: StagePanelPayload }
	| {
			readonly ok: false;
			readonly error: string;
	  } {
	if (!isPlainRecord(raw)) {
		return { ok: false, error: "面板 JSON 顶层必须是对象" };
	}
	const candidate =
		raw.kind === "stage-panel" && isPlainRecord(raw.payload)
			? raw.payload
			: raw;
	const serialized = JSON.stringify(candidate);
	if (UNSAFE_CHECK_RE.test(serialized)) {
		return {
			ok: false,
			error: "检测到不允许的 HTML 标签或可执行脚本片段（L1 严禁 JS/HTML）",
		};
	}
	if (
		typeof candidate.panelId !== "string" ||
		candidate.panelId.trim().length === 0
	) {
		return { ok: false, error: "缺少非空字符串 panelId" };
	}
	if (
		typeof candidate.title !== "string" ||
		candidate.title.trim().length === 0
	) {
		return { ok: false, error: "缺少非空字符串 title" };
	}
	if (!Array.isArray(candidate.sections) || candidate.sections.length === 0) {
		return { ok: false, error: "sections 必须是非空数组" };
	}
	const validKinds = new Set([
		"stat_bars",
		"kv_grid",
		"entity_cards",
		"inventory_list",
		"relation_list",
	]);
	for (const sec of candidate.sections) {
		if (
			!isPlainRecord(sec) ||
			!Array.isArray(sec.widgets) ||
			sec.widgets.length === 0
		) {
			return { ok: false, error: "每个分区都必须包含非空 widgets 数组" };
		}
		for (const widget of sec.widgets) {
			if (
				!isPlainRecord(widget) ||
				typeof widget.id !== "string" ||
				typeof widget.title !== "string" ||
				typeof widget.kind !== "string" ||
				!validKinds.has(widget.kind)
			) {
				return { ok: false, error: "存在非法组件定义或不支持的 widget kind" };
			}
		}
	}
	return { ok: true, panel: candidate as unknown as StagePanelPayload };
}

export const SAMPLE_MVU_SNAPSHOT: Readonly<Record<string, unknown>> = {
	主角: {
		hp: 82,
		max_hp: 100,
		mp: 45,
		san: 68,
		status: "警惕",
		location: "雾港旧灯塔",
		gold: 240,
	},
	林晚: {
		affection: 64,
		mood: "克制",
		stance: "暂且同行",
	},
	inventory: ["铜壳怀表", "煤油提灯", "港口通行证"],
	relations: {
		林晚: "旧识 · 试探",
		码头巡夜人: "警戒",
	},
};
