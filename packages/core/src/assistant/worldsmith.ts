import { randomUUID } from "node:crypto";
import { runDeepTurn } from "../chat/deep-turn.js";
import { parseDeclarativePlugin } from "../domain/declarative-parsers.js";
import type {
	StoryPackExportOutput,
	StoryPackSectionCodec,
} from "../domain/host-extensions.js";
import {
	estimateLlmMessagesTokens,
	estimateLlmOutputTokens,
	resolveLlmUsageTokens,
} from "../domain/usage-stats.js";
import type { LlmToolTransport } from "../llm/channels.js";
import {
	type LlmMessage,
	type LlmReasoningLevel,
	type LlmStreamingClient,
	buildPromptCacheKey,
} from "../llm/types.js";
import { exportStoryPack } from "../plugins/story-pack-codec.js";
import { buildStoredStorySkill, writeStorySkills } from "../settings/skills.js";
import { writeStyleExemplars } from "../settings/writing.js";
import { StoryStore } from "../store/story-store.js";
import type { Story } from "../timeline.js";
import {
	ASSISTANT_MAX_DURATION_MS,
	ASSISTANT_MAX_TOOL_CALLS,
	ASSISTANT_RECENT_TOOL_STEPS,
	ASSISTANT_TOOL_CONTEXT_TOKEN_LIMIT,
} from "./runtime.js";
import type { AssistantThinking } from "./types.js";
import {
	type WorldsmithDraft,
	type WorldsmithMessage,
	type WorldsmithSession,
	type WorldsmithSessionStatus,
	appendWorldsmithMessage,
	getWorldsmithSession,
	patchWorldsmithDraft,
	setWorldsmithFinalizedStoryId,
	setWorldsmithSessionStatus,
	toWorldsmithSkillPlugin,
	updateWorldsmithSession,
} from "./worldsmith-store.js";
import { createWorldsmithTools } from "./worldsmith-tools.js";

export const WORLDSMITH_SYSTEM_PROMPT = [
	"你是 Dramaticer 的创世工坊向导（worldsmith），协助创作者通过多轮对话共创可演出的活体故事世界。",
	"你可以使用工坊工具实时读写右侧草案：世界法则（world_axioms）、角色与花名册档案（entities）、人物关系（relations）、开放伏笔（open_threads）、文风示范（styleExemplars）与受众隔离技能（skills）。",
	"设计技能（SKILL.md）时务必区分受众：",
	"- `writer`：正面文风、叙事节奏与世界观礼仪，仅提供给主写手；",
	"- `auditor`：禁用词红线（bannedWords）、防出戏或防油腻审校规则，严格隔离给后台审计与深度自检工具，绝不进入主写手提示词；",
	"- `both`：正文给写手，同时把禁用词表与审校规则隔离给审计路径。",
	"每次收到创作者的构思或调整要求，优先调用对应工具落盘到草案，再用简洁中文说明改动与下一步可打磨的方向。",
].join("\n");

export type WorldsmithTurnEvent =
	| { readonly event: "status"; readonly status: WorldsmithSessionStatus }
	| { readonly event: "token"; readonly delta: string }
	| { readonly event: "thinking"; readonly delta: string }
	| {
			readonly event: "tool_start";
			readonly name: string;
			readonly detail: string;
	  }
	| {
			readonly event: "tool_done";
			readonly name: string;
			readonly ok: boolean;
			readonly error: string | null;
	  }
	| { readonly event: "draft_updated"; readonly draft: WorldsmithDraft }
	| {
			readonly event: "done";
			readonly session: WorldsmithSession;
			readonly message: WorldsmithMessage | null;
	  }
	| { readonly event: "error"; readonly message: string };

export interface RunWorldsmithTurnOptions {
	readonly store: StoryStore;
	readonly sessionId: string;
	readonly userText: string;
	readonly client: LlmStreamingClient;
	readonly model?: string;
	readonly maxTokens?: number;
	readonly reasoning?: LlmReasoningLevel;
	readonly toolTransport?: LlmToolTransport;
	readonly thinking?: AssistantThinking;
	readonly signal?: AbortSignal;
	readonly maxToolCalls?: number;
	readonly maxDurationMs?: number;
	readonly onEvent?: (event: WorldsmithTurnEvent) => void;
}

export interface WorldsmithFinalizeResult {
	readonly session: WorldsmithSession;
	readonly story: Story;
}

function buildWorldsmithMessages(
	session: WorldsmithSession,
	userText: string,
): LlmMessage[] {
	const messages: LlmMessage[] = [
		{
			role: "system",
			content: WORLDSMITH_SYSTEM_PROMPT,
		},
	];
	for (const msg of session.messages) {
		messages.push({ role: msg.role, content: msg.text });
	}
	// 动态草案放在尾条用户消息而非 messages[0] 系统提示词，保证 BP1 前缀缓存跨轮命中。
	messages.push({
		role: "user",
		content: `当前草案快照：\n${JSON.stringify(session.draft)}\n\n${userText}`,
	});
	return messages;
}

export async function runWorldsmithTurn(
	options: RunWorldsmithTurnOptions,
): Promise<WorldsmithSession> {
	const existing = getWorldsmithSession(options.store, options.sessionId);
	if (existing === null) {
		throw new Error(`创世工坊会话不存在：${options.sessionId}`);
	}
	if (existing.status === "running") {
		throw new Error("当前创世工坊对话仍在运行中");
	}
	const trimmedUser = options.userText.trim();
	if (trimmedUser.length === 0) {
		throw new Error("输入内容不能为空");
	}

	const runningSession = setWorldsmithSessionStatus(
		options.store,
		options.sessionId,
		"running",
	);
	options.onEvent?.({ event: "status", status: "running" });

	const userMsg: WorldsmithMessage = {
		id: randomUUID(),
		role: "user",
		text: trimmedUser,
		createdAt: new Date().toISOString(),
	};
	const withUser = appendWorldsmithMessage(
		options.store,
		options.sessionId,
		userMsg,
	);
	const messages = buildWorldsmithMessages(
		{ ...withUser, messages: runningSession.messages },
		trimmedUser,
	);

	const toolCallsTrace: { readonly name: string; readonly summary: string }[] =
		[];
	const tools = createWorldsmithTools(
		options.sessionId,
		options.store,
		(draft) => {
			options.onEvent?.({ event: "draft_updated", draft });
		},
	);

	const startedAt = Date.now();
	const historyEndIndex = messages.length - 2;
	try {
		const deep = await runDeepTurn({
			client: options.client,
			messages,
			cacheBreakpoints: {
				bp1MessageIndex: 0,
				bp2MessageIndex: null,
				bp3MessageIndex: historyEndIndex >= 1 ? historyEndIndex : null,
			},
			promptCacheKey: buildPromptCacheKey(options.sessionId, "worldsmith"),
			tools,
			toolContext: {
				store: options.store,
				storyId: "",
				beforeNodeId: "",
			},
			maxToolCalls: options.maxToolCalls ?? ASSISTANT_MAX_TOOL_CALLS,
			maxDurationMs: options.maxDurationMs ?? ASSISTANT_MAX_DURATION_MS,
			contextTokenLimit: ASSISTANT_TOOL_CONTEXT_TOKEN_LIMIT,
			recentToolSteps: ASSISTANT_RECENT_TOOL_STEPS,
			toolTransport: options.toolTransport ?? "native",
			model: options.model,
			maxTokens: options.maxTokens,
			reasoning: options.reasoning,
			signal: options.signal,
			onTextDelta: (delta) => {
				options.onEvent?.({ event: "token", delta });
			},
			onThinkingDelta: (delta) => {
				options.onEvent?.({ event: "thinking", delta });
			},
			onToolProgress: (progress) => {
				options.onEvent?.({
					event: "tool_start",
					name: progress.phase,
					detail: progress.detail,
				});
			},
			onToolCall: (call) => {
				toolCallsTrace.push({
					name: call.name,
					summary: call.ok ? "完成" : (call.error ?? "失败"),
				});
				options.onEvent?.({
					event: "tool_done",
					name: call.name,
					ok: call.ok,
					error: call.error,
				});
			},
		});
		const replyText = deep.turn.result.text.trim();
		const resolvedUsage = resolveLlmUsageTokens(deep.turn.usage, {
			promptTokens: estimateLlmMessagesTokens(messages),
			completionTokens: estimateLlmOutputTokens(
				deep.turn.result.text,
				deep.turn.result.reasoning,
			),
		});
		const wsCalls = deep.turn.cached
			? 0
			: Math.max(1, deep.turn.modelRounds, deep.turn.attempts);
		options.store.recordLlmUsage({
			role: "assistant",
			source: "worldsmith",
			mode: null,
			model: deep.turn.result.model || options.model || "unknown",
			channel: deep.turn.result.channel,
			calls: wsCalls,
			promptTokens: resolvedUsage.promptTokens,
			completionTokens: resolvedUsage.completionTokens,
			totalTokens: resolvedUsage.totalTokens,
			cachedTokens: resolvedUsage.cachedTokens,
			firstTokenMs: deep.turn.firstTokenMs,
			durationMs: Math.max(0, Date.now() - startedAt),
			estimated: resolvedUsage.estimated,
			storyId: `worldsmith:${options.sessionId}`,
		});
		let assistantMsg: WorldsmithMessage | null = null;
		if (replyText.length > 0 || toolCallsTrace.length > 0) {
			assistantMsg = {
				id: randomUUID(),
				role: "assistant",
				text: replyText || "已按要求更新故事草案。",
				createdAt: new Date().toISOString(),
				...(toolCallsTrace.length > 0 ? { toolCalls: toolCallsTrace } : {}),
			};
			appendWorldsmithMessage(options.store, options.sessionId, assistantMsg);
		}
		const finished = setWorldsmithSessionStatus(
			options.store,
			options.sessionId,
			"idle",
		);
		options.onEvent?.({ event: "status", status: "idle" });
		options.onEvent?.({
			event: "done",
			session: finished,
			message: assistantMsg,
		});
		return finished;
	} catch (error) {
		const aborted = options.signal?.aborted === true;
		const status: WorldsmithSessionStatus = aborted ? "interrupted" : "error";
		setWorldsmithSessionStatus(options.store, options.sessionId, status);
		const message = aborted
			? "已中断生成"
			: error instanceof Error
				? error.message
				: String(error);
		options.onEvent?.({ event: "status", status });
		options.onEvent?.({ event: "error", message });
		throw error;
	}
}

/**
 * 在单次 `uow.run` 事务内原子物化创世工坊草案为原生 `world-codex` 故事（G5、I4、G8）：
 * - 创建 `stories` 记录并写入 `persona` / `writing.exemplars`（绝不向 `updateStorySettings` 传 `turnMode`）
 * - 写入 `world_axioms`、`entities` + `entity_profiles`、`entity_relations`、`open_threads`
 * - 写入受众隔离技能至 `story_kv["plugins.skills"]`
 * - 若存在 `openingGreeting`，通过 `ports.nodes.appendNode` 追加只读不可变开场楼层（I4）
 */
export function materializeWorldsmithDraft(
	store: StoryStore,
	sessionId: string,
	overrides: {
		readonly title?: string;
		readonly personaId?: string | null;
		readonly personaText?: string;
		/** 为 true 时即使当前会话已定稿，也按当前草案另建一个新故事。 */
		readonly forceNew?: boolean;
	} = {},
): WorldsmithFinalizeResult {
	const existing = getWorldsmithSession(store, sessionId);
	if (existing === null) {
		throw new Error(`创世工坊会话不存在：${sessionId}`);
	}
	if (
		overrides.forceNew !== true &&
		existing.finalizedStoryId !== null &&
		!existing.finalizedStoryArchived
	) {
		const alreadyStory = store.getStory(existing.finalizedStoryId);
		if (alreadyStory !== null) {
			return { session: existing, story: alreadyStory };
		}
	}
	const draft = patchWorldsmithDraft(existing.draft, {
		...(overrides.title !== undefined && overrides.title.trim().length > 0
			? { title: overrides.title.trim() }
			: {}),
		...(overrides.personaId !== undefined
			? { personaId: overrides.personaId }
			: {}),
		...(overrides.personaText !== undefined
			? { personaText: overrides.personaText }
			: {}),
	});
	const title = draft.title.trim() || existing.title.trim() || "未命名故事";

	const story = store.uow.run((ports) => {
		const created = ports.stories.createStory({ title });
		let resolvedPersona: string | null = null;
		if (draft.personaId !== null) {
			const personaRecord = ports.personas.getPersona(draft.personaId);
			if (personaRecord === null) {
				throw new Error(`玩家人设不存在：${draft.personaId}`);
			}
			resolvedPersona = personaRecord.description;
		} else if (draft.personaText.trim().length > 0) {
			resolvedPersona = draft.personaText.trim();
		}
		if (resolvedPersona !== null) {
			ports.stories.updateStorySettings(created.id, {
				persona: resolvedPersona,
			});
		}

		if (draft.styleExemplars.length > 0) {
			writeStyleExemplars(ports.stories, created.id, draft.styleExemplars);
		}

		for (let i = 0; i < draft.worldAxioms.length; i += 1) {
			const axiom = draft.worldAxioms[i];
			if (axiom === undefined) continue;
			ports.worldCodex.upsertWorldAxiom({
				storyId: created.id,
				title: axiom.title,
				content: axiom.content,
				sortOrder: i,
				enabled: axiom.enabled,
			});
		}

		const keyToEntityId = new Map<string, string>();
		for (const entityDraft of draft.entities) {
			const entity = ports.entities.upsertEntity({
				storyId: created.id,
				kind: entityDraft.kind,
				name: entityDraft.name,
				description: entityDraft.publicProfile || entityDraft.summary,
				source: "worldsmith",
				aliases: entityDraft.aliases,
			});
			keyToEntityId.set(entityDraft.key, entity.id);
			keyToEntityId.set(entityDraft.name, entity.id);
			const roleInStory =
				draft.protagonistKey === entityDraft.key
					? "protagonist"
					: entityDraft.roleInStory;
			ports.worldCodex.upsertEntityProfile({
				entityId: entity.id,
				storyId: created.id,
				roleInStory,
				summary: entityDraft.summary,
				publicProfile: entityDraft.publicProfile,
				deepProfile: entityDraft.deepProfile,
				secrets: entityDraft.secrets,
				habits: entityDraft.habits,
			});
		}

		for (const rel of draft.relations) {
			const sourceEntityId = keyToEntityId.get(rel.sourceKey);
			const targetEntityId = keyToEntityId.get(rel.targetKey);
			if (sourceEntityId === undefined || targetEntityId === undefined)
				continue;
			ports.worldCodex.upsertEntityRelation({
				storyId: created.id,
				sourceEntityId,
				relationType: rel.relationType,
				targetEntityId,
				note: rel.note,
			});
		}

		for (const thread of draft.openThreads) {
			const entityIds = thread.entityKeys
				.map((k) => keyToEntityId.get(k))
				.filter((id): id is string => id !== undefined);
			const locationEntityId =
				thread.locationKey !== null
					? (keyToEntityId.get(thread.locationKey) ?? null)
					: null;
			ports.worldCodex.upsertOpenThread({
				storyId: created.id,
				title: thread.title,
				status: thread.status,
				entityIds,
				locationEntityId,
			});
		}

		if (draft.skills.length > 0) {
			const nowIso = new Date().toISOString();
			const storedSkills = draft.skills.map((skill) => {
				const rawPlugin = toWorldsmithSkillPlugin(skill);
				const parsed = parseDeclarativePlugin(rawPlugin, `skill.${skill.id}`);
				if (parsed.kind !== "skill") {
					throw new Error(`技能 ${skill.id} 解析失败`);
				}
				return buildStoredStorySkill({
					plugin: parsed,
					source: "manual",
					enabled: skill.enabled,
					installedAt: nowIso,
					updatedAt: nowIso,
				});
			});
			writeStorySkills(ports.stories, created.id, storedSkills);
		}

		if (draft.openingGreeting.trim().length > 0) {
			ports.nodes.appendNode({
				storyId: created.id,
				parentId: null,
				role: "assistant",
				raw: draft.openingGreeting.trim(),
			});
		}

		setWorldsmithFinalizedStoryId(ports.sqlite, sessionId, created.id);
		return created;
	});

	updateWorldsmithSession(store, sessionId, { title, draft });
	const updatedSession = getWorldsmithSession(store, sessionId);
	if (updatedSession === null) {
		throw new Error(`创世工坊会话物化后读取失败：${sessionId}`);
	}
	return { session: updatedSession, story };
}

/**
 * 导出开放 `.dramaticer.zip` 故事包：
 * 已物化故事直接导出；尚未物化的草案通过临时内存库 `:memory:` 原子物化后调用 `exportStoryPack`，
 * 保证与正式导出 100% 同构且零污染主库与书架。
 */
export function exportWorldsmithStoryPack(
	store: StoryStore,
	sessionId: string,
	options: {
		readonly imagesMediaDir?: string;
		readonly sections?: readonly StoryPackSectionCodec[];
	} = {},
): StoryPackExportOutput {
	const resolvedOptions = {
		imagesMediaDir: options.imagesMediaDir ?? "",
		sections: options.sections,
	};
	const session = getWorldsmithSession(store, sessionId);
	if (session === null) {
		throw new Error(`创世工坊会话不存在：${sessionId}`);
	}
	if (
		session.finalizedStoryId !== null &&
		!session.finalizedStoryArchived &&
		store.getStory(session.finalizedStoryId) !== null
	) {
		return exportStoryPack(store, session.finalizedStoryId, resolvedOptions);
	}
	const memStore = StoryStore.open(":memory:");
	try {
		const persona =
			session.draft.personaId !== null
				? store.getPersona(session.draft.personaId)
				: null;
		const draftForExport =
			persona !== null
				? {
						...session.draft,
						personaId: null,
						personaText: persona.description,
					}
				: session.draft;
		memStore.extensionDb
			.prepare(
				`INSERT INTO worldsmith_sessions
					(id, title, status, model_alias, thinking, draft_json, messages_json, finalized_story_id, created_at, updated_at)
				VALUES (?, ?, 'idle', ?, ?, ?, '[]', NULL, ?, ?)`,
			)
			.run(
				session.id,
				session.title,
				session.modelAlias,
				session.thinking,
				JSON.stringify(draftForExport),
				session.createdAt,
				session.updatedAt,
			);
		const materialized = materializeWorldsmithDraft(memStore, session.id);
		return exportStoryPack(memStore, materialized.story.id, {
			imagesMediaDir: "",
			sections: options.sections,
		});
	} finally {
		memStore.close();
	}
}
