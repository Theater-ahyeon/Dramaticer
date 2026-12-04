// StoryStore 的领域仓储：应用内助手的会话、消息、事件与动作（refactor/05）。
// 公开方法由 StoryStore 原样委托过来，签名不变；跨领域调用经窄依赖注入。
import { randomUUID } from "node:crypto";
import {
	type AssistantAction,
	type AssistantActionStatus,
	AssistantConversationHasPendingActionsError,
	type ListAssistantActionsOptions,
	type NewAssistantActionInput,
} from "../../domain/assistant-actions.js";
import {
	type AssistantCompaction,
	type AssistantConversation,
	type AssistantConversationSearchOptions,
	type AssistantConversationStatus,
	type AssistantConversationUpdate,
	type AssistantEvent,
	type AssistantEventKind,
	type AssistantMessage,
	AssistantRunConflictError,
	type AssistantSearchHit,
	DEFAULT_ASSISTANT_COMPACTION_THRESHOLD,
	DEFAULT_ASSISTANT_CONTEXT_BUDGET,
	DEFAULT_ASSISTANT_LIST_LIMIT,
	DEFAULT_ASSISTANT_PERMISSION,
	DEFAULT_ASSISTANT_THINKING,
	DEFAULT_ASSISTANT_TITLE,
	type ListAssistantConversationsOptions,
	type ListAssistantEventsOptions,
	type NewAssistantCompactionInput,
	type NewAssistantConversationInput,
	type NewAssistantMessageInput,
	assertAssistantCompactionThreshold,
	assertAssistantContextBudget,
	assertAssistantConversationStatus,
	assertAssistantEventKind,
	assertAssistantListLimit,
	assertAssistantPermission,
	assertAssistantThinking,
} from "../../domain/assistant.js";
import { type JsonObject, isJsonObject } from "../../json.js";
import {
	appendAssistantEvent,
	countAssistantEvents,
	countPendingAssistantActions,
	createAssistantAction,
	getAssistantAction,
	listAssistantActions,
	listAssistantEvents,
	setAssistantActionDecision,
} from "./assistant-actions.js";
import {
	appendAssistantMessage,
	createAssistantCompaction,
	getAssistantCompaction,
	getAssistantMessages,
	listAssistantCompactions,
	searchAssistantConversations,
} from "./assistant-messages.js";
import {
	type AssistantConversationRow,
	type AssistantEventRow,
	readAssistantConversation,
	rowToAssistantConversation,
	rowToAssistantEvent,
} from "./assistant-rows.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

export class AssistantRepo extends StoreRepo {
	createAssistantConversation(
		input: NewAssistantConversationInput,
	): AssistantConversation {
		if (typeof input.skill !== "string" || input.skill.trim().length === 0) {
			throw new Error("助手技能必须是非空字符串");
		}
		const skill = input.skill.trim();
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "助手会话 id");
		if (this.getAssistantConversation(id) !== null) {
			throw new Error(`助手会话已存在：${id}`);
		}
		const storyId = input.storyId ?? null;
		if (storyId !== null) {
			assertNonEmptyString(storyId, "助手会话的故事 id");
			if (!this.storyExists(storyId)) {
				throw new Error(`故事不存在：${storyId}`);
			}
		}
		const title = (input.title ?? DEFAULT_ASSISTANT_TITLE).trim();
		if (title.length === 0) {
			throw new Error("助手会话标题不能为空");
		}
		const permission = input.permission ?? DEFAULT_ASSISTANT_PERMISSION;
		assertAssistantPermission(permission, "助手会话权限");
		const thinking = input.thinking ?? DEFAULT_ASSISTANT_THINKING;
		assertAssistantThinking(thinking, "助手会话思考强度");
		const contextBudget =
			input.contextBudget ?? DEFAULT_ASSISTANT_CONTEXT_BUDGET;
		assertAssistantContextBudget(contextBudget, "助手会话上下文预算");
		const compactionThreshold =
			input.compactionThreshold ?? DEFAULT_ASSISTANT_COMPACTION_THRESHOLD;
		assertAssistantCompactionThreshold(compactionThreshold, "助手会话压缩阈值");
		const modelAlias = input.modelAlias ?? null;
		if (modelAlias !== null) {
			assertNonEmptyString(modelAlias, "助手会话模型别名");
		}
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "助手会话创建时间");
		this.db
			.prepare(
				`INSERT INTO assistant_conversations
				(id, story_id, skill, title, permission, status, model_alias,
					thinking, context_budget, compaction_threshold, created_at,
					updated_at, last_message_at)
				VALUES (?, ?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, ?, NULL)`,
			)
			.run(
				id,
				storyId,
				skill,
				title,
				permission,
				modelAlias,
				thinking,
				contextBudget,
				compactionThreshold,
				createdAt,
				createdAt,
			);
		const conversation = this.getAssistantConversation(id);
		if (conversation === null) {
			throw new Error(`助手会话写入后读取失败：${id}`);
		}
		return conversation;
	}

	getAssistantConversation(id: string): AssistantConversation | null {
		return readAssistantConversation(this.db, id);
	}

	/** 按最近活动列出会话；可以按故事与技能过滤。 */
	listAssistantConversations(
		options: ListAssistantConversationsOptions = {},
	): AssistantConversation[] {
		const limit = options.limit ?? DEFAULT_ASSISTANT_LIST_LIMIT;
		assertAssistantListLimit(limit, "助手会话条数");
		const storyId = options.storyId ?? null;
		if (storyId !== null) {
			assertNonEmptyString(storyId, "助手会话的故事 id");
			if (!this.storyExists(storyId)) {
				throw new Error(`故事不存在：${storyId}`);
			}
		}
		const skill = options.skill ?? null;
		if (skill !== null) assertNonEmptyString(skill, "助手技能");
		const conditions: string[] = [];
		const params: (string | number)[] = [];
		if (storyId !== null) {
			conditions.push("story_id = ?");
			params.push(storyId);
		}
		if (skill !== null) {
			conditions.push("skill = ?");
			params.push(skill);
		}
		const where =
			conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
		params.push(limit);
		const rows = this.db
			.prepare(
				`SELECT * FROM assistant_conversations
				${where}
				ORDER BY COALESCE(last_message_at, updated_at) DESC,
					created_at DESC, id ASC
				LIMIT ?`,
			)
			.all(...params) as AssistantConversationRow[];
		return rows.map(rowToAssistantConversation);
	}

	/**
	 * 按标题与消息正文搜索。标题走 LIKE，两字中文也能命中；正文优先用
	 * trigram 索引，查询短于三个字符时退回到 LIKE。
	 */
	searchAssistantConversations(
		query: string,
		options: AssistantConversationSearchOptions = {},
	): AssistantSearchHit[] {
		return searchAssistantConversations(
			this.db,
			(storyId) => this.storyExists(storyId),
			query,
			options,
		);
	}

	getAssistantMessages(conversationId: string): AssistantMessage[] {
		return getAssistantMessages(this.db, conversationId);
	}

	/** 写入一次压缩记录；序号在同一事务里取最大值加一，并更新会话时间。 */
	createAssistantCompaction(
		input: NewAssistantCompactionInput,
	): AssistantCompaction {
		return createAssistantCompaction(this.db, input);
	}

	/** 最新一次压缩；没有压缩过时返回 null。后续请求按它过滤消息。 */
	getAssistantCompaction(conversationId: string): AssistantCompaction | null {
		return getAssistantCompaction(this.db, conversationId);
	}

	listAssistantCompactions(conversationId: string): AssistantCompaction[] {
		return listAssistantCompactions(this.db, conversationId);
	}

	/** 追加一条消息；序号在同一事务里取最大值加一，并更新会话的最后消息时间。 */
	appendAssistantMessage(input: NewAssistantMessageInput): AssistantMessage {
		return appendAssistantMessage(this.db, input);
	}

	updateAssistantConversation(
		id: string,
		update: AssistantConversationUpdate,
	): AssistantConversation {
		assertNonEmptyString(id, "助手会话 id");
		if (this.getAssistantConversation(id) === null) {
			throw new Error(`助手会话不存在：${id}`);
		}
		const sets: string[] = [];
		const params: (string | number | null)[] = [];
		if (update.title !== undefined) {
			const title = update.title.trim();
			if (title.length === 0) {
				throw new Error("助手会话标题不能为空");
			}
			sets.push("title = ?");
			params.push(title);
		}
		if (update.skill !== undefined) {
			if (
				typeof update.skill !== "string" ||
				update.skill.trim().length === 0
			) {
				throw new Error("助手技能必须是非空字符串");
			}
			sets.push("skill = ?");
			params.push(update.skill.trim());
		}
		if (update.permission !== undefined) {
			assertAssistantPermission(update.permission, "助手会话权限");
			sets.push("permission = ?");
			params.push(update.permission);
		}
		if (update.modelAlias !== undefined) {
			if (update.modelAlias !== null) {
				assertNonEmptyString(update.modelAlias, "助手会话模型别名");
			}
			sets.push("model_alias = ?");
			params.push(update.modelAlias);
		}
		if (update.thinking !== undefined) {
			assertAssistantThinking(update.thinking, "助手会话思考强度");
			sets.push("thinking = ?");
			params.push(update.thinking);
		}
		if (update.contextBudget !== undefined) {
			assertAssistantContextBudget(update.contextBudget, "助手会话上下文预算");
			sets.push("context_budget = ?");
			params.push(update.contextBudget);
		}
		if (update.compactionThreshold !== undefined) {
			assertAssistantCompactionThreshold(
				update.compactionThreshold,
				"助手会话压缩阈值",
			);
			sets.push("compaction_threshold = ?");
			params.push(update.compactionThreshold);
		}
		if (sets.length === 0) {
			throw new Error("助手会话更新至少需要一个字段");
		}
		sets.push("updated_at = ?");
		params.push(new Date().toISOString());
		params.push(id);
		this.db
			.prepare(
				`UPDATE assistant_conversations SET ${sets.join(", ")} WHERE id = ?`,
			)
			.run(...params);
		const conversation = this.getAssistantConversation(id);
		if (conversation === null) {
			throw new Error(`助手会话更新后读取失败：${id}`);
		}
		return conversation;
	}

	setAssistantConversationStatus(
		id: string,
		status: AssistantConversationStatus,
	): AssistantConversation {
		assertNonEmptyString(id, "助手会话 id");
		assertAssistantConversationStatus(status, "助手会话状态");
		if (this.getAssistantConversation(id) === null) {
			throw new Error(`助手会话不存在：${id}`);
		}
		this.db
			.prepare(
				"UPDATE assistant_conversations SET status = ?, updated_at = ? WHERE id = ?",
			)
			.run(status, new Date().toISOString(), id);
		const conversation = this.getAssistantConversation(id);
		if (conversation === null) {
			throw new Error(`助手会话状态更新后读取失败：${id}`);
		}
		return conversation;
	}

	/**
	 * 开始一次运行：在同一事务里检查会话没有在跑、把状态改成 running，
	 * 并写入 started 事件。并发启动的第二个请求抛 `AssistantRunConflictError`。
	 */
	startAssistantConversationRun(
		id: string,
		payload: JsonObject,
	): AssistantEvent {
		assertNonEmptyString(id, "助手会话 id");
		if (!isJsonObject(payload)) {
			throw new Error("助手 started 事件的载荷必须是 JSON 对象");
		}
		const createdAt = new Date().toISOString();
		return this.db.transaction((): AssistantEvent => {
			const conversation = this.getAssistantConversation(id);
			if (conversation === null) {
				throw new Error(`助手会话不存在：${id}`);
			}
			if (conversation.status === "running") {
				throw new AssistantRunConflictError(id);
			}
			this.db
				.prepare(
					"UPDATE assistant_conversations SET status = 'running', updated_at = ? WHERE id = ?",
				)
				.run(createdAt, id);
			this.db
				.prepare(
					`INSERT INTO assistant_events
					(conversation_id, seq, kind, payload, created_at)
					SELECT ?, COALESCE(MAX(seq), 0) + 1, 'started', ?, ?
					FROM assistant_events WHERE conversation_id = ?`,
				)
				.run(id, JSON.stringify(payload), createdAt, id);
			const row = this.db
				.prepare(
					`SELECT conversation_id, seq, kind, payload, created_at
					FROM assistant_events WHERE conversation_id = ?
					ORDER BY seq DESC LIMIT 1`,
				)
				.get(id) as AssistantEventRow | undefined;
			if (row === undefined) {
				throw new Error(`助手事件写入后读取失败：${id}`);
			}
			return rowToAssistantEvent(row);
		})();
	}

	/**
	 * 结束一次运行：在同一事务里切换会话状态并写入最终事件。
	 * 只有 completed、failed、cancelled、interrupted 四种结束状态。
	 */
	finishAssistantConversationRun(
		id: string,
		status: "completed" | "failed" | "cancelled" | "interrupted",
		kind: "completed" | "error",
		payload: JsonObject,
	): AssistantEvent {
		assertNonEmptyString(id, "助手会话 id");
		assertAssistantConversationStatus(status, "助手会话结束状态");
		assertAssistantEventKind(kind, "助手结束事件种类");
		if (status === "completed" && kind !== "completed") {
			throw new Error("完成的助手运行必须写 completed 事件");
		}
		if (status !== "completed" && kind !== "error") {
			throw new Error("失败、取消或中断的助手运行必须写 error 事件");
		}
		if (!isJsonObject(payload)) {
			throw new Error("助手结束事件的载荷必须是 JSON 对象");
		}
		const createdAt = new Date().toISOString();
		return this.db.transaction((): AssistantEvent => {
			if (this.getAssistantConversation(id) === null) {
				throw new Error(`助手会话不存在：${id}`);
			}
			this.db
				.prepare(
					"UPDATE assistant_conversations SET status = ?, updated_at = ? WHERE id = ?",
				)
				.run(status, createdAt, id);
			this.db
				.prepare(
					`INSERT INTO assistant_events
					(conversation_id, seq, kind, payload, created_at)
					SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?
					FROM assistant_events WHERE conversation_id = ?`,
				)
				.run(id, kind, JSON.stringify(payload), createdAt, id);
			const row = this.db
				.prepare(
					`SELECT conversation_id, seq, kind, payload, created_at
					FROM assistant_events WHERE conversation_id = ?
					ORDER BY seq DESC LIMIT 1`,
				)
				.get(id) as AssistantEventRow | undefined;
			if (row === undefined) {
				throw new Error(`助手事件写入后读取失败：${id}`);
			}
			return rowToAssistantEvent(row);
		})();
	}

	/** 启动时把上一个进程留下的运行中会话标为 interrupted。 */
	markInterruptedAssistantConversations(updatedAt?: string): number {
		const value = updatedAt ?? new Date().toISOString();
		assertNonEmptyString(value, "助手会话结束时间");
		const info = this.db
			.prepare(
				`UPDATE assistant_conversations SET status = 'interrupted', updated_at = ?
				WHERE status = 'running'`,
			)
			.run(value);
		return info.changes;
	}

	/**
	 * 删除会话及其消息、事件与已决定动作；先删消息让 trigram 索引同步清理。
	 * 仍有待确认动作时拒绝删除，避免玩家丢掉待审提案。
	 */
	deleteAssistantConversation(id: string): void {
		assertNonEmptyString(id, "助手会话 id");
		if (this.getAssistantConversation(id) === null) {
			throw new Error(`助手会话不存在：${id}`);
		}
		const pending = this.countPendingAssistantActions({ conversationId: id });
		if (pending > 0) {
			throw new AssistantConversationHasPendingActionsError(id, pending);
		}
		this.db.transaction(() => {
			this.db
				.prepare("DELETE FROM assistant_messages WHERE conversation_id = ?")
				.run(id);
			this.db
				.prepare("DELETE FROM assistant_conversations WHERE id = ?")
				.run(id);
			this.db
				.prepare("DELETE FROM assistant_events WHERE conversation_id = ?")
				.run(id);
		})();
	}

	appendAssistantEvent(input: {
		readonly conversationId: string;
		readonly kind: AssistantEventKind;
		readonly payload: JsonObject;
		readonly createdAt?: string;
	}): AssistantEvent {
		return appendAssistantEvent(this.db, input);
	}

	listAssistantEvents(
		conversationId: string,
		options: ListAssistantEventsOptions = {},
	): AssistantEvent[] {
		return listAssistantEvents(this.db, conversationId, options);
	}

	countAssistantEvents(conversationId: string): number {
		return countAssistantEvents(this.db, conversationId);
	}

	/**
	 * 写入一个待确认动作。同一会话里种类与规范化载荷都相同的待定动作只保留
	 * 第一条，重复提案直接返回已有记录。
	 */
	createAssistantAction(input: NewAssistantActionInput): AssistantAction {
		return createAssistantAction(
			this.db,
			(storyId) => this.storyExists(storyId),
			input,
		);
	}

	getAssistantAction(id: string): AssistantAction | null {
		return getAssistantAction(this.db, id);
	}

	/** 按创建顺序列出待确认动作；可以按会话、故事与状态过滤。 */
	listAssistantActions(
		options: ListAssistantActionsOptions = {},
	): AssistantAction[] {
		return listAssistantActions(
			this.db,
			(storyId) => this.storyExists(storyId),
			options,
		);
	}

	countPendingAssistantActions(
		options: {
			readonly conversationId?: string;
			readonly storyId?: string;
		} = {},
	): number {
		return countPendingAssistantActions(this.db, options);
	}

	/** 结束一个待确认动作；只有待定状态可以改成批准或拒绝。 */
	setAssistantActionDecision(
		id: string,
		status: Exclude<AssistantActionStatus, "pending">,
		options: {
			readonly decidedAt?: string;
			readonly rejectionReason?: string | null;
		} = {},
	): AssistantAction {
		return setAssistantActionDecision(dbOrSelf(this.db), id, status, options);
	}
}

function dbOrSelf(db: AssistantRepo["db"]): AssistantRepo["db"] {
	return db;
}
