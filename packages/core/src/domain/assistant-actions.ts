import { type JsonObject, assertJsonValue, isJsonObject } from "../json.js";
import { parseDirectorPlan } from "./director-plan.js";
import {
	STORY_SETTINGS_UPDATE_KEYS,
	type StorySettingsUpdate,
	assertStoredContextTemplate,
	assertStorySettingsUpdate,
} from "./story-settings.js";

/** 助手待确认动作的种类；台账修改不在其中，它直接生成台账变更卡。 */
export const ASSISTANT_ACTION_KINDS = [
	"channels",
	"settings",
	"template",
	"lore",
	"director_plan",
	"card",
	"image_config",
] as const;

export type AssistantActionKind = (typeof ASSISTANT_ACTION_KINDS)[number];

export const ASSISTANT_ACTION_STATUSES = [
	"pending",
	"approved",
	"rejected",
] as const;

export type AssistantActionStatus = (typeof ASSISTANT_ACTION_STATUSES)[number];

/** `auto` 级别也只直接执行的种类；其余种类一律等待玩家确认。 */
export const AUTO_EXECUTABLE_ACTION_KINDS = ["channels"] as const;

const AUTO_EXECUTABLE_ACTION_KIND_SET: ReadonlySet<string> = new Set(
	AUTO_EXECUTABLE_ACTION_KINDS,
);

export const DEFAULT_ASSISTANT_ACTION_LIST_LIMIT = 50;
export const MAX_ASSISTANT_ACTION_LIST_LIMIT = 100;

export type AssistantActionErrorCode = "not_found" | "invalid_status";

export class AssistantActionError extends Error {
	readonly code: AssistantActionErrorCode;

	constructor(code: AssistantActionErrorCode, message: string) {
		super(message);
		this.name = "AssistantActionError";
		this.code = code;
	}
}

export class AssistantActionPayloadError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AssistantActionPayloadError";
	}
}

/** 删除会话时仍有待确认动作；先批准或拒绝再删除。 */
export class AssistantConversationHasPendingActionsError extends Error {
	readonly conversationId: string;
	readonly pendingCount: number;

	constructor(conversationId: string, pendingCount: number) {
		super(
			`助手会话 ${conversationId} 还有 ${pendingCount} 个待确认动作，先批准或拒绝再删除`,
		);
		this.name = "AssistantConversationHasPendingActionsError";
		this.conversationId = conversationId;
		this.pendingCount = pendingCount;
	}
}

export interface AssistantAction {
	readonly id: string;
	readonly conversationId: string;
	readonly storyId: string | null;
	readonly kind: AssistantActionKind;
	readonly summary: string;
	readonly payload: JsonObject;
	readonly status: AssistantActionStatus;
	readonly rejectionReason: string | null;
	readonly createdAt: string;
	readonly decidedAt: string | null;
}

export interface NewAssistantActionInput {
	readonly id?: string;
	readonly conversationId: string;
	readonly kind: AssistantActionKind;
	readonly summary: string;
	readonly payload: JsonObject;
	readonly createdAt?: string;
}

export interface ListAssistantActionsOptions {
	readonly conversationId?: string;
	readonly storyId?: string;
	readonly status?: AssistantActionStatus;
	readonly limit?: number;
}

export function isAssistantActionKind(
	value: unknown,
): value is AssistantActionKind {
	return (
		typeof value === "string" &&
		(ASSISTANT_ACTION_KINDS as readonly string[]).includes(value)
	);
}

export function assertAssistantActionKind(
	value: unknown,
	label: string,
): asserts value is AssistantActionKind {
	if (!isAssistantActionKind(value)) {
		throw new Error(
			`${label} 只能是 ${ASSISTANT_ACTION_KINDS.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
}

export function isAssistantActionStatus(
	value: unknown,
): value is AssistantActionStatus {
	return (
		typeof value === "string" &&
		(ASSISTANT_ACTION_STATUSES as readonly string[]).includes(value)
	);
}

export function assertAssistantActionStatus(
	value: unknown,
	label: string,
): asserts value is AssistantActionStatus {
	if (!isAssistantActionStatus(value)) {
		throw new Error(
			`${label} 只能是 ${ASSISTANT_ACTION_STATUSES.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
}

export function assertAssistantActionListLimit(
	value: unknown,
	label: string,
): asserts value is number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 1 ||
		value > MAX_ASSISTANT_ACTION_LIST_LIMIT
	) {
		throw new Error(
			`${label} 必须是 1 到 ${MAX_ASSISTANT_ACTION_LIST_LIMIT} 之间的整数：${String(value)}`,
		);
	}
}

/** 自动级别是否可以不经确认执行某种动作。 */
export function canAutoExecuteAssistantAction(
	kind: AssistantActionKind,
): boolean {
	return AUTO_EXECUTABLE_ACTION_KIND_SET.has(kind);
}

const CHANNELS_KEYS = ["channels", "models", "embeddings", "roles"] as const;
const TEMPLATE_KEYS = ["templateId", "name", "template"] as const;
const CARD_KEYS = ["cardName", "characterPrompt", "persona"] as const;
const LORE_ENTRY_KEYS = [
	"entityId",
	"name",
	"content",
	"constant",
	"keywords",
] as const;

/**
 * 校验待确认动作的载荷。创建时与批准前各调用一次：创建时尽早拒绝模型
 * 生成的非法提案，批准前重新校验，防止写入函数拿到过期或手改的载荷。
 */
export function assertAssistantActionPayload(
	kind: AssistantActionKind,
	payload: JsonObject,
): void {
	assertJsonValue(payload, "payload");
	if (!isJsonObject(payload)) {
		throw new AssistantActionPayloadError("payload 必须是 JSON 对象");
	}
	switch (kind) {
		case "channels":
			assertChannelsPayload(payload);
			return;
		case "settings":
			assertSettingsPayload(payload);
			return;
		case "template":
			assertTemplatePayload(payload);
			return;
		case "lore":
			assertLorePayload(payload);
			return;
		case "director_plan":
			assertDirectorPlanPayload(payload);
			return;
		case "card":
			assertCardPayload(payload);
			return;
		case "image_config":
			assertImageConfigPayload(payload);
			return;
	}
}

function assertKnownKeys(
	payload: JsonObject,
	allowed: readonly string[],
	label: string,
): void {
	for (const key of Object.keys(payload)) {
		if (!allowed.includes(key)) {
			throw new AssistantActionPayloadError(`${label}.${key} 是未知字段`);
		}
	}
}

function assertChannelsPayload(payload: JsonObject): void {
	assertKnownKeys(payload, CHANNELS_KEYS, "payload");
	if (Object.keys(payload).length === 0) {
		throw new AssistantActionPayloadError("payload 至少要包含一个渠道配置段");
	}
	for (const key of CHANNELS_KEYS) {
		const value = payload[key];
		if (value !== undefined && !isJsonObject(value)) {
			throw new AssistantActionPayloadError(`payload.${key} 必须是对象`);
		}
	}
}

function assertSettingsPayload(payload: JsonObject): void {
	assertKnownKeys(payload, STORY_SETTINGS_UPDATE_KEYS, "payload");
	if (Object.keys(payload).length === 0) {
		throw new AssistantActionPayloadError("payload 至少要包含一个设置字段");
	}
	if (payload.imageConfig !== undefined) {
		throw new AssistantActionPayloadError(
			"生图配置使用 image_config 动作，不放在 settings 里",
		);
	}
	try {
		assertStorySettingsUpdate(payload as StorySettingsUpdate);
	} catch (error) {
		throw new AssistantActionPayloadError(
			error instanceof Error ? error.message : String(error),
		);
	}
}

function assertTemplatePayload(payload: JsonObject): void {
	assertKnownKeys(payload, TEMPLATE_KEYS, "payload");
	const template = payload.template;
	if (!isJsonObject(template)) {
		throw new AssistantActionPayloadError("payload.template 必须是对象");
	}
	try {
		assertStoredContextTemplate(template);
	} catch (error) {
		throw new AssistantActionPayloadError(
			error instanceof Error ? error.message : String(error),
		);
	}
	if (payload.templateId !== undefined && payload.templateId !== null) {
		if (typeof payload.templateId !== "string" || !payload.templateId.trim()) {
			throw new AssistantActionPayloadError(
				"payload.templateId 必须是非空字符串或 null",
			);
		}
	}
	if (payload.name !== undefined) {
		if (typeof payload.name !== "string" || payload.name.trim().length === 0) {
			throw new AssistantActionPayloadError("payload.name 必须是非空字符串");
		}
	}
	if (payload.templateId === undefined || payload.templateId === null) {
		if (payload.name === undefined) {
			throw new AssistantActionPayloadError("新建模板必须提供 payload.name");
		}
	}
}

function assertCardPayload(payload: JsonObject): void {
	assertKnownKeys(payload, CARD_KEYS, "payload");
	if (Object.keys(payload).length === 0) {
		throw new AssistantActionPayloadError("payload 至少要包含一个卡片字段");
	}
	try {
		assertStorySettingsUpdate(payload as StorySettingsUpdate);
	} catch (error) {
		throw new AssistantActionPayloadError(
			error instanceof Error ? error.message : String(error),
		);
	}
}

function assertImageConfigPayload(payload: JsonObject): void {
	assertKnownKeys(payload, ["imageConfig"], "payload");
	if (!isJsonObject(payload.imageConfig)) {
		throw new AssistantActionPayloadError(
			"payload.imageConfig 必须是 JSON 对象",
		);
	}
	try {
		assertJsonValue(payload.imageConfig, "payload.imageConfig");
	} catch (error) {
		throw new AssistantActionPayloadError(
			error instanceof Error ? error.message : String(error),
		);
	}
}

function assertDirectorPlanPayload(payload: JsonObject): void {
	assertKnownKeys(payload, ["plan"], "payload");
	try {
		parseDirectorPlan(payload.plan, "payload.plan");
	} catch (error) {
		throw new AssistantActionPayloadError(
			error instanceof Error ? error.message : String(error),
		);
	}
}

function assertLorePayload(payload: JsonObject): void {
	assertKnownKeys(payload, ["entries"], "payload");
	const entries = payload.entries;
	if (!Array.isArray(entries) || entries.length === 0) {
		throw new AssistantActionPayloadError("payload.entries 必须是非空数组");
	}
	entries.forEach((item, index) => {
		const label = `payload.entries[${index}]`;
		if (!isJsonObject(item)) {
			throw new AssistantActionPayloadError(`${label} 必须是对象`);
		}
		for (const key of Object.keys(item)) {
			if (!(LORE_ENTRY_KEYS as readonly string[]).includes(key)) {
				throw new AssistantActionPayloadError(`${label}.${key} 是未知字段`);
			}
		}
		for (const key of ["name", "content"] as const) {
			const value = item[key];
			if (typeof value !== "string" || value.trim().length === 0) {
				throw new AssistantActionPayloadError(
					`${label}.${key} 必须是非空字符串`,
				);
			}
		}
		if (
			item.entityId !== undefined &&
			item.entityId !== null &&
			(typeof item.entityId !== "string" || item.entityId.trim().length === 0)
		) {
			throw new AssistantActionPayloadError(
				`${label}.entityId 必须是非空字符串或 null`,
			);
		}
		if (item.constant !== undefined && typeof item.constant !== "boolean") {
			throw new AssistantActionPayloadError(`${label}.constant 必须是布尔值`);
		}
		if (item.keywords !== undefined) {
			if (!Array.isArray(item.keywords)) {
				throw new AssistantActionPayloadError(
					`${label}.keywords 必须是字符串数组`,
				);
			}
			for (const keyword of item.keywords) {
				if (typeof keyword !== "string" || keyword.trim().length === 0) {
					throw new AssistantActionPayloadError(
						`${label}.keywords 里只能是非空字符串`,
					);
				}
			}
		}
	});
}

/**
 * 规范化载荷：对象键排序后序列化，同样的内容永远得到同一个键。
 * 创建待确认动作时用它判断是否已有相同的待定动作。
 */
export function canonicalAssistantActionPayload(payload: JsonObject): string {
	return JSON.stringify(sortJson(payload));
}

function sortJson(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortJson);
	if (value !== null && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, child]) => [key, sortJson(child)] as const);
		return Object.fromEntries(entries);
	}
	return value;
}
