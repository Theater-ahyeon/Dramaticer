import {
	type JsonObject,
	type JsonValue,
	isJsonObject,
} from "@dramaticer/core";
import type { StChatDocument } from "../chat-jsonl.js";

export interface StChatMediaMetadata {
	readonly messageIndex: number;
	readonly source: string;
	readonly url: string;
	readonly caption: string | null;
	readonly kind: "image" | "audio" | "video" | "other";
}

export interface StTierBOutlineNote {
	readonly title: string;
	readonly content: string;
}

export interface StTierBRescueContext {
	readonly document: StChatDocument;
}

export interface StTierBRescueContribution {
	readonly adapterId: string;
	readonly ledgerEntries?: Readonly<Record<string, JsonValue>>;
	readonly outlineNotes?: readonly StTierBOutlineNote[];
	readonly mediaMetadata?: readonly StChatMediaMetadata[];
	readonly notes?: readonly string[];
	readonly summary: string;
}

/** 可插拔 Tier B 静态抢救适配器接口：只做确定性静态提取，不执行脚本或调用 LLM。 */
export interface StTierBAdapter {
	readonly id: string;
	readonly label: string;
	extract(ctx: StTierBRescueContext): StTierBRescueContribution | null;
}

export interface StTierBRescueAggregate {
	readonly contributions: readonly StTierBRescueContribution[];
	readonly ledgerEntries: JsonObject;
	readonly outlineNotes: readonly StTierBOutlineNote[];
	readonly mediaMetadata: readonly StChatMediaMetadata[];
	readonly notes: readonly string[];
}

export interface AssistantFloorReasoning {
	readonly messageIndex: number;
	readonly reasoning: string;
}

/** 从导入对话的助手楼层提取 `extra.reasoning` / `reasoning` 思考链文本（守 I4，不改写正文）。 */
export function extractAssistantFloorReasonings(
	document: StChatDocument,
): readonly AssistantFloorReasoning[] {
	const results: AssistantFloorReasoning[] = [];
	for (const msg of document.messages) {
		if (msg.isUser || msg.isSystem) continue;
		const extra = isJsonObject(msg.raw.extra) ? msg.raw.extra : null;
		const rawReasoning =
			(extra !== null && typeof extra.reasoning === "string"
				? extra.reasoning
				: null) ??
			(typeof msg.raw.reasoning === "string" ? msg.raw.reasoning : null);
		if (rawReasoning !== null && rawReasoning.trim().length > 0) {
			results.push({ messageIndex: msg.index, reasoning: rawReasoning });
		}
	}
	return results;
}

function collectLwbKeys(
	obj: JsonObject,
	target: Record<string, JsonValue>,
): void {
	for (const [key, val] of Object.entries(obj)) {
		if (/^LWB_/i.test(key) && val !== undefined) {
			target[key] = val;
		}
	}
}

/** Tier B 适配器 1：静态抢救 `LWB_*` 扩展变量与 `{{xbgetvar}}`/`{{xbsetvar}}` 宏引用。 */
export const lwbTierBAdapter: StTierBAdapter = {
	id: "lwb-vars",
	label: "LWB / xbgetvar 静态变量抢救",
	extract({ document }) {
		const vars: Record<string, JsonValue> = {};
		const referencedKeys = new Set<string>();

		if (isJsonObject(document.header.chatMetadata)) {
			collectLwbKeys(document.header.chatMetadata, vars);
			if (isJsonObject(document.header.chatMetadata.extensions)) {
				collectLwbKeys(document.header.chatMetadata.extensions, vars);
			}
		}

		for (const msg of document.messages) {
			collectLwbKeys(msg.raw, vars);
			if (isJsonObject(msg.raw.extra)) {
				collectLwbKeys(msg.raw.extra, vars);
			}
			for (const match of msg.text.matchAll(
				/\{\{\s*xbsetvar\s*::\s*([^:}]+?)\s*::\s*([^}]*?)\s*\}\}/gi,
			)) {
				const k = match[1]?.trim();
				if (k) vars[k] = match[2]?.trim() ?? "";
			}
			for (const match of msg.text.matchAll(
				/\{\{\s*xbgetvar\s*::\s*([^}]+?)\s*\}\}/gi,
			)) {
				const k = match[1]?.trim();
				if (k) referencedKeys.add(k);
			}
		}

		const varKeys = Object.keys(vars);
		if (varKeys.length === 0 && referencedKeys.size === 0) return null;
		const payload: JsonObject = {
			values: vars,
			...(referencedKeys.size > 0
				? { referencedKeys: [...referencedKeys] }
				: {}),
		};
		return {
			adapterId: "lwb-vars",
			ledgerEntries: { lwb: payload },
			notes: [
				`LWB 静态变量 ${varKeys.length} 项，xbgetvar 引用 ${referencedKeys.size} 项`,
			],
			summary: `抢救 ${varKeys.length} 项 LWB 变量`,
		};
	},
};

function readQrfPlotEntries(value: JsonValue, out: StTierBOutlineNote[]): void {
	if (typeof value === "string" && value.trim().length > 0) {
		out.push({ title: "导入剧情脉络（qrf_plot）", content: value.trim() });
		return;
	}
	if (Array.isArray(value)) {
		for (const [idx, item] of value.entries()) {
			if (typeof item === "string" && item.trim().length > 0) {
				out.push({ title: `剧情节点 ${idx + 1}`, content: item.trim() });
			} else if (isJsonObject(item)) {
				const title =
					(typeof item.title === "string" && item.title.trim()) ||
					(typeof item.name === "string" && item.name.trim()) ||
					`剧情节点 ${idx + 1}`;
				const content =
					(typeof item.content === "string" && item.content.trim()) ||
					(typeof item.summary === "string" && item.summary.trim()) ||
					(typeof item.plot === "string" && item.plot.trim()) ||
					"";
				if (content.length > 0) out.push({ title, content });
			}
		}
		return;
	}
	if (isJsonObject(value)) {
		const summary =
			(typeof value.summary === "string" && value.summary.trim()) ||
			(typeof value.plot === "string" && value.plot.trim()) ||
			(typeof value.outline === "string" && value.outline.trim()) ||
			(typeof value.content === "string" && value.content.trim()) ||
			null;
		if (summary !== null) {
			const title =
				(typeof value.title === "string" && value.title.trim()) ||
				"导入剧情走向（qrf_plot）";
			out.push({ title, content: summary });
		}
		if (value.beats !== undefined) readQrfPlotEntries(value.beats, out);
		if (value.milestones !== undefined)
			readQrfPlotEntries(value.milestones, out);
		if (value.entries !== undefined) readQrfPlotEntries(value.entries, out);
	}
}

/** Tier B 适配器 2：静态抢救 `qrf_plot` 剧情走向与大纲记录。 */
export const qrfPlotTierBAdapter: StTierBAdapter = {
	id: "qrf-plot",
	label: "qrf_plot 剧情大纲抢救",
	extract({ document }) {
		const notes: StTierBOutlineNote[] = [];
		if (isJsonObject(document.header.chatMetadata)) {
			if (document.header.chatMetadata.qrf_plot !== undefined) {
				readQrfPlotEntries(document.header.chatMetadata.qrf_plot, notes);
			}
			if (
				isJsonObject(document.header.chatMetadata.extensions) &&
				document.header.chatMetadata.extensions.qrf_plot !== undefined
			) {
				readQrfPlotEntries(
					document.header.chatMetadata.extensions.qrf_plot,
					notes,
				);
			}
		}
		for (const msg of document.messages) {
			if (msg.raw.qrf_plot !== undefined) {
				readQrfPlotEntries(msg.raw.qrf_plot, notes);
			}
			if (isJsonObject(msg.raw.extra) && msg.raw.extra.qrf_plot !== undefined) {
				readQrfPlotEntries(msg.raw.extra.qrf_plot, notes);
			}
		}
		if (notes.length === 0) return null;
		return {
			adapterId: "qrf-plot",
			outlineNotes: notes,
			notes: [`qrf_plot 剧情走向 ${notes.length} 条`],
			summary: `抢救 ${notes.length} 条 qrf_plot 剧情大纲`,
		};
	},
};

function inferMediaKind(
	url: string,
	explicitKind?: unknown,
): StChatMediaMetadata["kind"] {
	if (
		explicitKind === "image" ||
		explicitKind === "audio" ||
		explicitKind === "video"
	) {
		return explicitKind;
	}
	if (/\.(png|jpe?g|webp|gif|avif)(?:[?#]|$)/i.test(url)) return "image";
	if (/\.(mp3|ogg|wav|m4a|flac)(?:[?#]|$)/i.test(url)) return "audio";
	if (/\.(mp4|webm|mov)(?:[?#]|$)/i.test(url)) return "video";
	return "other";
}

function collectChatu8Media(
	value: JsonValue,
	messageIndex: number,
	out: StChatMediaMetadata[],
): void {
	if (Array.isArray(value)) {
		for (const item of value) collectChatu8Media(item, messageIndex, out);
		return;
	}
	if (typeof value === "string" && value.trim().length > 0) {
		out.push({
			messageIndex,
			source: "st-chatu8",
			url: value.trim(),
			caption: null,
			kind: inferMediaKind(value.trim()),
		});
		return;
	}
	if (!isJsonObject(value)) return;
	const url =
		(typeof value.url === "string" && value.url.trim()) ||
		(typeof value.src === "string" && value.src.trim()) ||
		(typeof value.path === "string" && value.path.trim()) ||
		null;
	if (url !== null) {
		const caption =
			(typeof value.caption === "string" && value.caption.trim()) ||
			(typeof value.prompt === "string" && value.prompt.trim()) ||
			(typeof value.alt === "string" && value.alt.trim()) ||
			null;
		out.push({
			messageIndex,
			source: "st-chatu8",
			url,
			caption,
			kind: inferMediaKind(url, value.kind ?? value.type),
		});
	}
	for (const nestedKey of ["images", "media", "items", "assets"]) {
		if (value[nestedKey] !== undefined) {
			collectChatu8Media(value[nestedKey], messageIndex, out);
		}
	}
}

/** Tier B 适配器 3：静态抢救 `st-chatu8` 插图/多媒体元数据。 */
export const stChatu8TierBAdapter: StTierBAdapter = {
	id: "st-chatu8",
	label: "st-chatu8 媒体元数据抢救",
	extract({ document }) {
		const media: StChatMediaMetadata[] = [];
		for (const msg of document.messages) {
			const extra = isJsonObject(msg.raw.extra) ? msg.raw.extra : null;
			if (extra !== null) {
				if (extra["st-chatu8"] !== undefined) {
					collectChatu8Media(extra["st-chatu8"], msg.index, media);
				}
				if (extra.chatu8 !== undefined) {
					collectChatu8Media(extra.chatu8, msg.index, media);
				}
			}
			if (msg.raw["st-chatu8"] !== undefined) {
				collectChatu8Media(msg.raw["st-chatu8"], msg.index, media);
			}
		}
		if (media.length === 0) return null;
		return {
			adapterId: "st-chatu8",
			mediaMetadata: media,
			notes: [`st-chatu8 媒体元数据 ${media.length} 条`],
			summary: `抢救 ${media.length} 条 st-chatu8 媒体元数据`,
		};
	},
};

export const DEFAULT_ST_TIER_B_ADAPTERS: readonly StTierBAdapter[] =
	Object.freeze([lwbTierBAdapter, qrfPlotTierBAdapter, stChatu8TierBAdapter]);

export function runTierBAdapters(
	document: StChatDocument,
	adapters: readonly StTierBAdapter[] = DEFAULT_ST_TIER_B_ADAPTERS,
): StTierBRescueAggregate {
	const contributions: StTierBRescueContribution[] = [];
	const ledgerEntries: JsonObject = {};
	const outlineNotes: StTierBOutlineNote[] = [];
	const mediaMetadata: StChatMediaMetadata[] = [];
	const notes: string[] = [];

	for (const adapter of adapters) {
		const result = adapter.extract({ document });
		if (result === null) continue;
		contributions.push(result);
		if (result.ledgerEntries) {
			for (const [k, v] of Object.entries(result.ledgerEntries)) {
				ledgerEntries[k] = v;
			}
		}
		if (result.outlineNotes) outlineNotes.push(...result.outlineNotes);
		if (result.mediaMetadata) mediaMetadata.push(...result.mediaMetadata);
		if (result.notes) notes.push(...result.notes);
	}

	return { contributions, ledgerEntries, outlineNotes, mediaMetadata, notes };
}
