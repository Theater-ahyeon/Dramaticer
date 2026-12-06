import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";

/** 故事级沙箱临时提示词注入池在 `story_kv` 中的键名（领域中性，I1/I15）。 */
export const SANDBOX_PROMPT_INJECTIONS_KV_KEY = "sandbox.promptInjections";

/** 单个故事允许保留的最大沙箱临时注入条目数。 */
export const MAX_SANDBOX_PROMPT_INJECTIONS = 32;
/** 单条注入内容最大字符数。 */
export const MAX_SANDBOX_PROMPT_INJECTION_CHARS = 4_000;
/** 整个注入池总字符数硬上限。 */
export const MAX_SANDBOX_PROMPT_INJECTION_TOTAL_CHARS = 16_000;
/** 单回合提示词组装允许消耗的默认 token 上限（受 I17 保护）。 */
export const DEFAULT_SANDBOX_PROMPT_INJECTION_BUDGET_TOKENS = 2_000;

export const SANDBOX_PROMPT_INJECTION_POSITIONS = [
	"in_chat",
	"before_prompt",
	"after_prompt",
	"none",
] as const;

export type SandboxPromptInjectionPosition =
	(typeof SANDBOX_PROMPT_INJECTION_POSITIONS)[number];

export type SandboxPromptInjectionRole = "system" | "user" | "assistant";

export interface SandboxPromptInjection {
	readonly id: string;
	readonly content: string;
	readonly position: SandboxPromptInjectionPosition;
	readonly depth: number;
	readonly role: SandboxPromptInjectionRole;
	readonly order: number;
	readonly ephemeral: boolean;
	readonly shouldScan: boolean;
	readonly updatedAt: string;
}

export interface SandboxPromptInjectionInput {
	readonly id: string;
	readonly content: string;
	readonly position?: SandboxPromptInjectionPosition;
	readonly depth?: number;
	readonly role?: SandboxPromptInjectionRole;
	readonly order?: number;
	readonly ephemeral?: boolean;
	readonly shouldScan?: boolean;
}

function isPosition(value: unknown): value is SandboxPromptInjectionPosition {
	return (
		value === "in_chat" ||
		value === "before_prompt" ||
		value === "after_prompt" ||
		value === "none"
	);
}

function isRole(value: unknown): value is SandboxPromptInjectionRole {
	return value === "system" || value === "user" || value === "assistant";
}

function normalizeEntry(
	raw: SandboxPromptInjectionInput,
	defaultEphemeral: boolean,
	nowIso: string,
): SandboxPromptInjection {
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	if (id.length === 0 || id.length > 128) {
		throw new Error("注入条目 id 必须是 1 到 128 个字符的非空字符串");
	}
	if (typeof raw.content !== "string") {
		throw new Error(`注入条目 ${id} 的 content 必须是字符串`);
	}
	const content = raw.content.slice(0, MAX_SANDBOX_PROMPT_INJECTION_CHARS);
	const position: SandboxPromptInjectionPosition =
		raw.position === undefined
			? "in_chat"
			: isPosition(raw.position)
				? raw.position
				: "in_chat";
	const depth =
		typeof raw.depth === "number" && Number.isFinite(raw.depth)
			? Math.max(0, Math.min(200, Math.trunc(raw.depth)))
			: 0;
	const role: SandboxPromptInjectionRole =
		raw.role !== undefined && isRole(raw.role) ? raw.role : "system";
	const order =
		typeof raw.order === "number" && Number.isFinite(raw.order)
			? Math.trunc(raw.order)
			: 100;
	const ephemeral =
		typeof raw.ephemeral === "boolean" ? raw.ephemeral : defaultEphemeral;
	const shouldScan =
		typeof raw.shouldScan === "boolean" ? raw.shouldScan : false;
	return {
		id,
		content,
		position,
		depth,
		role,
		order,
		ephemeral,
		shouldScan,
		updatedAt: nowIso,
	};
}

function parseStoredEntry(value: unknown): SandboxPromptInjection | null {
	if (!isJsonObject(value)) return null;
	if (typeof value.id !== "string" || value.id.trim().length === 0) return null;
	if (typeof value.content !== "string") return null;
	const position = isPosition(value.position) ? value.position : "in_chat";
	const depth =
		typeof value.depth === "number" && Number.isFinite(value.depth)
			? Math.max(0, Math.min(200, Math.trunc(value.depth)))
			: 0;
	const role = isRole(value.role) ? value.role : "system";
	const order =
		typeof value.order === "number" && Number.isFinite(value.order)
			? Math.trunc(value.order)
			: 100;
	const ephemeral = value.ephemeral === true;
	const shouldScan = value.shouldScan === true;
	const updatedAt =
		typeof value.updatedAt === "string" && value.updatedAt.length > 0
			? value.updatedAt
			: new Date(0).toISOString();
	return {
		id: value.id.trim(),
		content: value.content.slice(0, MAX_SANDBOX_PROMPT_INJECTION_CHARS),
		position,
		depth,
		role,
		order,
		ephemeral,
		shouldScan,
		updatedAt,
	};
}

function serializeEntries(
	entries: readonly SandboxPromptInjection[],
): JsonValue {
	return entries.map(
		(entry): JsonObject => ({
			id: entry.id,
			content: entry.content,
			position: entry.position,
			depth: entry.depth,
			role: entry.role,
			order: entry.order,
			ephemeral: entry.ephemeral,
			shouldScan: entry.shouldScan,
			updatedAt: entry.updatedAt,
		}),
	);
}

/** 读取故事级沙箱临时提示词注入池。 */
export function readStorySandboxPromptInjections(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): SandboxPromptInjection[] {
	const raw = store.getStoryValue(storyId, SANDBOX_PROMPT_INJECTIONS_KV_KEY);
	if (!Array.isArray(raw)) return [];
	const out: SandboxPromptInjection[] = [];
	for (const item of raw) {
		const parsed = parseStoredEntry(item);
		if (parsed !== null) out.push(parsed);
	}
	return out;
}

/** 写入或更新沙箱临时提示词注入池（按 id 合并并强制容量与总字数上限）。 */
export function upsertStorySandboxPromptInjections(
	store: Pick<StoryStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
	items: readonly SandboxPromptInjectionInput[],
	options: { readonly once?: boolean; readonly nowIso?: string } = {},
): SandboxPromptInjection[] {
	const nowIso = options.nowIso ?? new Date().toISOString();
	const defaultEphemeral = options.once === true;
	const byId = new Map<string, SandboxPromptInjection>();
	for (const existing of readStorySandboxPromptInjections(store, storyId)) {
		byId.set(existing.id, existing);
	}
	for (const item of items) {
		const normalized = normalizeEntry(item, defaultEphemeral, nowIso);
		byId.set(normalized.id, normalized);
	}
	const all = [...byId.values()];
	const trimmed =
		all.length > MAX_SANDBOX_PROMPT_INJECTIONS
			? all.slice(all.length - MAX_SANDBOX_PROMPT_INJECTIONS)
			: all;
	const bounded: SandboxPromptInjection[] = [];
	let totalChars = 0;
	for (const entry of trimmed) {
		if (
			totalChars + entry.content.length >
			MAX_SANDBOX_PROMPT_INJECTION_TOTAL_CHARS
		) {
			const remaining = MAX_SANDBOX_PROMPT_INJECTION_TOTAL_CHARS - totalChars;
			if (remaining <= 0) break;
			bounded.push({
				...entry,
				content: entry.content.slice(0, remaining),
			});
			totalChars += remaining;
			break;
		}
		bounded.push(entry);
		totalChars += entry.content.length;
	}
	store.setStoryValue(
		storyId,
		SANDBOX_PROMPT_INJECTIONS_KV_KEY,
		bounded.length === 0 ? null : serializeEntries(bounded),
	);
	return bounded;
}

/** 按 id 列表移除沙箱临时提示词注入；省略 ids 时清空整个注入池。 */
export function removeStorySandboxPromptInjections(
	store: Pick<StoryStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
	ids?: readonly string[],
): SandboxPromptInjection[] {
	if (ids === undefined) {
		store.setStoryValue(storyId, SANDBOX_PROMPT_INJECTIONS_KV_KEY, null);
		return [];
	}
	const removeSet = new Set(
		ids.map((item) => item.trim()).filter((item) => item.length > 0),
	);
	if (removeSet.size === 0) {
		return readStorySandboxPromptInjections(store, storyId);
	}
	const next = readStorySandboxPromptInjections(store, storyId).filter(
		(entry) => !removeSet.has(entry.id),
	);
	store.setStoryValue(
		storyId,
		SANDBOX_PROMPT_INJECTIONS_KV_KEY,
		next.length === 0 ? null : serializeEntries(next),
	);
	return next;
}

/** 回合落盘后自动清理一次性（ephemeral）注入条目。 */
export function clearEphemeralStorySandboxPromptInjections(
	store: Pick<StoryStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
): SandboxPromptInjection[] {
	const current = readStorySandboxPromptInjections(store, storyId);
	if (!current.some((entry) => entry.ephemeral)) {
		return current;
	}
	const next = current.filter((entry) => !entry.ephemeral);
	store.setStoryValue(
		storyId,
		SANDBOX_PROMPT_INJECTIONS_KV_KEY,
		next.length === 0 ? null : serializeEntries(next),
	);
	return next;
}
