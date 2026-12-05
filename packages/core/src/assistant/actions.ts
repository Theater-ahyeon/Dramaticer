import {
	type ContextTemplate,
	assertContextTemplate,
} from "../context/template.js";
import { parseDirectorPlan, replaceDirectorPlan } from "../direction/plan.js";
import {
	ASSISTANT_ACTION_KINDS,
	ASSISTANT_ACTION_STATUSES,
	AUTO_EXECUTABLE_ACTION_KINDS,
	type AssistantAction,
	AssistantActionError,
	type AssistantActionErrorCode,
	type AssistantActionKind,
	AssistantActionPayloadError,
	type AssistantActionStatus,
	AssistantConversationHasPendingActionsError,
	DEFAULT_ASSISTANT_ACTION_LIST_LIMIT,
	type ListAssistantActionsOptions,
	MAX_ASSISTANT_ACTION_LIST_LIMIT,
	type NewAssistantActionInput,
	assertAssistantActionKind,
	assertAssistantActionListLimit,
	assertAssistantActionPayload,
	assertAssistantActionStatus,
	canAutoExecuteAssistantAction,
	canonicalAssistantActionPayload,
	isAssistantActionKind,
	isAssistantActionStatus,
} from "../domain/assistant-actions.js";
import { type JsonObject, isJsonObject } from "../json.js";
import type { NewLoreEntryInput } from "../memory/lore.js";
import type { StorySettingsUpdate } from "../store/settings.js";
import type { StoryStore } from "../store/story-store.js";

export {
	ASSISTANT_ACTION_KINDS,
	ASSISTANT_ACTION_STATUSES,
	AUTO_EXECUTABLE_ACTION_KINDS,
	type AssistantAction,
	AssistantActionError,
	type AssistantActionErrorCode,
	type AssistantActionKind,
	AssistantActionPayloadError,
	type AssistantActionStatus,
	AssistantConversationHasPendingActionsError,
	DEFAULT_ASSISTANT_ACTION_LIST_LIMIT,
	type ListAssistantActionsOptions,
	MAX_ASSISTANT_ACTION_LIST_LIMIT,
	type NewAssistantActionInput,
	assertAssistantActionKind,
	assertAssistantActionListLimit,
	assertAssistantActionPayload,
	assertAssistantActionStatus,
	canAutoExecuteAssistantAction,
	canonicalAssistantActionPayload,
	isAssistantActionKind,
	isAssistantActionStatus,
};

export interface AssistantActionApproveOptions {
	readonly decidedAt?: string;
	/** 渠道配置在仓库文件里，由 server 注入写入函数。 */
	readonly applyChannels?: (payload: JsonObject) => void | Promise<void>;
	/** 可选生图配置校验器（由 @dramaticer/visual-stage 注入）。 */
	readonly validateImageConfig?: (value: unknown, label?: string) => JsonObject;
}

/**
 * 批准待确认动作：先重新校验载荷，再调用对应领域的现有写入函数，最后
 * 把状态改成 approved。任何一步失败都保留 pending，调用方拿到原因。
 * 台账修改不在这里，它只能走台账变更卡的批准接口。
 */
export async function approveAssistantAction(
	store: StoryStore,
	actionId: string,
	options: AssistantActionApproveOptions = {},
): Promise<AssistantAction> {
	const action = requirePendingAction(store, actionId, "批准");
	assertAssistantActionPayload(action.kind, action.payload);
	const decidedAt = options.decidedAt ?? new Date().toISOString();
	switch (action.kind) {
		case "channels": {
			if (options.applyChannels === undefined) {
				throw new AssistantActionPayloadError(
					"当前服务没有配置渠道文件，无法批准渠道动作",
				);
			}
			await options.applyChannels(action.payload);
			break;
		}
		case "settings": {
			requireStoryAction(action);
			if (action.storyId === null) {
				throw new AssistantActionPayloadError("故事设置动作必须关联故事");
			}
			store.updateStorySettings(
				action.storyId,
				action.payload as StorySettingsUpdate,
			);
			break;
		}
		case "card": {
			requireStoryAction(action);
			if (action.storyId === null) {
				throw new AssistantActionPayloadError("卡片字段动作必须关联故事");
			}
			store.updateStorySettings(
				action.storyId,
				action.payload as StorySettingsUpdate,
			);
			break;
		}
		case "template": {
			requireStoryAction(action);
			applyTemplateAction(store, action);
			break;
		}
		case "lore": {
			requireStoryAction(action);
			applyLoreAction(store, action);
			break;
		}
		case "director_plan": {
			requireStoryAction(action);
			if (action.storyId === null) {
				throw new AssistantActionPayloadError("导演计划动作必须关联故事");
			}
			replaceDirectorPlan(
				store,
				action.storyId,
				parseDirectorPlan(action.payload.plan, "payload.plan"),
			);
			break;
		}
		case "image_config": {
			requireStoryAction(action);
			if (action.storyId === null) {
				throw new AssistantActionPayloadError("生图配置动作必须关联故事");
			}
			const nextImageConfig =
				options.validateImageConfig === undefined
					? (action.payload.imageConfig as JsonObject)
					: options.validateImageConfig(
							action.payload.imageConfig,
							"payload.imageConfig",
						);
			store.updateStorySettings(action.storyId, {
				imageConfig: nextImageConfig,
			});
			break;
		}
	}
	return store.setAssistantActionDecision(actionId, "approved", {
		decidedAt,
	});
}

/** 拒绝待确认动作：只改状态并保留原因，不调用任何写入函数。 */
export function rejectAssistantAction(
	store: StoryStore,
	actionId: string,
	reason: string,
	options: { readonly decidedAt?: string } = {},
): AssistantAction {
	requirePendingAction(store, actionId, "拒绝");
	if (typeof reason !== "string" || reason.trim().length === 0) {
		throw new AssistantActionPayloadError("拒绝动作必须写明原因");
	}
	const decidedAt = options.decidedAt ?? new Date().toISOString();
	return store.setAssistantActionDecision(actionId, "rejected", {
		decidedAt,
		rejectionReason: reason.trim(),
	});
}

function requirePendingAction(
	store: StoryStore,
	actionId: string,
	verb: string,
): AssistantAction {
	const action = store.getAssistantAction(actionId);
	if (action === null) {
		throw new AssistantActionError(
			"not_found",
			`待确认动作不存在：${actionId}`,
		);
	}
	if (action.status !== "pending") {
		throw new AssistantActionError(
			"invalid_status",
			`待确认动作 ${actionId} 的状态是 ${action.status}，不能${verb}`,
		);
	}
	return action;
}

function requireStoryAction(action: AssistantAction): void {
	if (action.storyId === null) {
		throw new AssistantActionPayloadError(`${action.kind} 动作必须关联故事`);
	}
}

function applyTemplateAction(store: StoryStore, action: AssistantAction): void {
	if (action.storyId === null) return;
	const payload = action.payload;
	const template = payload.template as unknown as ContextTemplate;
	assertContextTemplate(template);
	const name =
		typeof payload.name === "string" ? payload.name.trim() : undefined;
	const templateId =
		typeof payload.templateId === "string" ? payload.templateId : null;
	if (templateId === null) {
		if (name === undefined) {
			throw new AssistantActionPayloadError("新建模板必须提供 payload.name");
		}
		store.createContextTemplate({ name, template });
		return;
	}
	if (store.getContextTemplate(templateId) === null) {
		throw new AssistantActionPayloadError(`上下文模板不存在：${templateId}`);
	}
	store.updateContextTemplate(templateId, {
		...(name === undefined ? {} : { name }),
		template,
	});
}

function applyLoreAction(store: StoryStore, action: AssistantAction): void {
	if (action.storyId === null) return;
	const entries = action.payload.entries;
	if (!Array.isArray(entries)) {
		throw new AssistantActionPayloadError("payload.entries 必须是非空数组");
	}
	const inputs: NewLoreEntryInput[] = entries.map((entry, index) => {
		if (!isJsonObject(entry)) {
			throw new AssistantActionPayloadError(
				`payload.entries[${index}] 必须是对象`,
			);
		}
		return {
			storyId: action.storyId as string,
			name: entry.name as string,
			content: entry.content as string,
			...(entry.entityId === undefined
				? {}
				: { entityId: entry.entityId as string | null }),
			...(entry.constant === undefined
				? {}
				: { constant: entry.constant as boolean }),
			...(entry.keywords === undefined
				? {}
				: { keywords: entry.keywords as string[] }),
			source: `assistant:${action.id}:${index}`,
		};
	});
	store.insertLoreEntries(inputs);
}
