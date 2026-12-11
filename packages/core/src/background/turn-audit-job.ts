import { type JsonValue, isJsonObject } from "../json.js";
import type { LlmClient } from "../llm/types.js";
import { readMemorySecrets } from "../memory/epistemic.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineNode } from "../timeline.js";
import {
	RUNTIME_COMPUTE_PROFILE_SPECS,
	readRuntimeComputeProfile,
} from "./compute-profile.js";
import type { BackgroundJobType } from "./types.js";
import { requireJobNodeId } from "./types.js";

/** D18 单次固定后置审稿任务标识（默认关闭，仅玩家显式启用或高配档开启）。 */
export const TURN_AUDIT_JOB_KIND = "turn_audit";
export const TURN_AUDIT_ENABLED_KV_KEY = "background.turn_audit.enabled";
export const TURN_AUDIT_RECORDS_KV_KEY = "background.turn_audit.records";

const MAX_STORED_AUDIT_RECORDS = 100;

export interface TurnAuditViolation {
	readonly kind: "locked_fact" | "epistemic_leak" | "continuity";
	readonly detail: string;
}

export interface TurnAuditRecord {
	readonly auditedNodeId: string;
	readonly revisionNodeId: string | null;
	readonly consistent: boolean;
	readonly violations: readonly TurnAuditViolation[];
	readonly createdAt: string;
}

export interface TurnAuditResult {
	readonly ran: boolean;
	readonly skippedReason: "disabled" | "not_assistant_node" | null;
	readonly auditedNodeId: string;
	readonly consistent: boolean;
	readonly violations: readonly TurnAuditViolation[];
	readonly revisionNodeId: string | null;
	readonly revisionNode: TimelineNode | null;
	readonly llmCalls: number;
}

export interface RunTurnAuditOptions {
	readonly store: StoryStore;
	readonly client: LlmClient;
	readonly storyId: string;
	readonly nodeId: string;
	readonly signal?: AbortSignal;
	readonly now?: () => number;
}

/** 判断该故事是否开启了后置审稿任务：默认严格关闭（false）。 */
export function isTurnAuditEnabled(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): boolean {
	const explicit = store.getStoryValue(storyId, TURN_AUDIT_ENABLED_KV_KEY);
	if (explicit === true) return true;
	if (explicit === false) return false;
	const profile = readRuntimeComputeProfile(store, storyId);
	return RUNTIME_COMPUTE_PROFILE_SPECS[profile].allowTurnAuditDefault;
}

/** 手动开启或关闭单个故事的后置审稿任务。 */
export function setTurnAuditEnabled(
	store: Pick<StoryStore, "setStoryValue">,
	storyId: string,
	enabled: boolean,
): boolean {
	store.setStoryValue(storyId, TURN_AUDIT_ENABLED_KV_KEY, enabled);
	return enabled;
}

export function listTurnAuditRecords(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): TurnAuditRecord[] {
	const raw = store.getStoryValue(storyId, TURN_AUDIT_RECORDS_KV_KEY);
	if (!Array.isArray(raw)) return [];
	const out: TurnAuditRecord[] = [];
	for (const item of raw) {
		if (!isJsonObject(item)) continue;
		if (
			typeof item.auditedNodeId !== "string" ||
			typeof item.consistent !== "boolean" ||
			typeof item.createdAt !== "string"
		) {
			continue;
		}
		const violations: TurnAuditViolation[] = [];
		if (Array.isArray(item.violations)) {
			for (const entry of item.violations) {
				if (!isJsonObject(entry)) continue;
				violations.push({
					kind:
						entry.kind === "locked_fact" || entry.kind === "epistemic_leak"
							? entry.kind
							: "continuity",
					detail: typeof entry.detail === "string" ? entry.detail : "",
				});
			}
		}
		out.push({
			auditedNodeId: item.auditedNodeId,
			revisionNodeId:
				typeof item.revisionNodeId === "string" ? item.revisionNodeId : null,
			consistent: item.consistent,
			violations,
			createdAt: item.createdAt,
		});
	}
	return out;
}

function appendTurnAuditRecord(
	store: Pick<StoryStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
	record: TurnAuditRecord,
): void {
	const existing = listTurnAuditRecords(store, storyId);
	const merged = [...existing, record].slice(-MAX_STORED_AUDIT_RECORDS);
	const serialized: JsonValue = merged.map((item) => ({
		auditedNodeId: item.auditedNodeId,
		revisionNodeId: item.revisionNodeId,
		consistent: item.consistent,
		violations: item.violations.map((v) => ({
			kind: v.kind,
			detail: v.detail,
		})),
		createdAt: item.createdAt,
	}));
	store.setStoryValue(storyId, TURN_AUDIT_RECORDS_KV_KEY, serialized);
}

function resolveStateAtPath(
	state: Record<string, JsonValue>,
	path: readonly string[],
): JsonValue | undefined {
	let cursor: JsonValue = state;
	for (const segment of path) {
		if (!isJsonObject(cursor)) return undefined;
		cursor = cursor[segment] as JsonValue;
		if (cursor === undefined) return undefined;
	}
	return cursor;
}

interface ParsedAuditResponse {
	readonly consistent: boolean;
	readonly violations: readonly TurnAuditViolation[];
	readonly revisedProse: string | null;
}

function parseTurnAuditResponse(rawText: string): ParsedAuditResponse {
	const trimmed = rawText.trim();
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
	const jsonText = fenced?.[1]?.trim() ?? trimmed;
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch {
		return { consistent: true, violations: [], revisedProse: null };
	}
	if (!isJsonObject(parsed)) {
		return { consistent: true, violations: [], revisedProse: null };
	}
	const violations: TurnAuditViolation[] = [];
	if (Array.isArray(parsed.violations)) {
		for (const item of parsed.violations) {
			if (!isJsonObject(item)) continue;
			const detail = typeof item.detail === "string" ? item.detail.trim() : "";
			if (detail.length === 0) continue;
			const kind: TurnAuditViolation["kind"] =
				item.kind === "locked_fact" || item.kind === "epistemic_leak"
					? item.kind
					: "continuity";
			violations.push({ kind, detail });
		}
	}
	const consistent =
		typeof parsed.consistent === "boolean"
			? parsed.consistent
			: violations.length === 0;
	const revisedProse =
		!consistent &&
		typeof parsed.revisedProse === "string" &&
		parsed.revisedProse.trim().length > 0
			? parsed.revisedProse.trim()
			: null;
	return { consistent, violations, revisedProse };
}

/**
 * 执行单次固定阶段后置审稿（TurnAuditJob）：
 * - 默认严格关闭（0 LLM 调用）；
 * - 启用时最多发起 1 次 LLM 审稿，绝不做多 agent 来回讨论（I7）；
 * - 核对玩家锁定台账事实（I12）与秘密认知边界；
 * - 若产出修订稿，仅写入新的不可变兄弟楼层（I4）并登记 Trace/记录，绝不修改原文，绝不切换 `turnMode`（I6/G8）。
 */
export async function runTurnAuditJob(
	options: RunTurnAuditOptions,
): Promise<TurnAuditResult> {
	const { store, client, storyId, nodeId } = options;
	if (!isTurnAuditEnabled(store, storyId)) {
		return {
			ran: false,
			skippedReason: "disabled",
			auditedNodeId: nodeId,
			consistent: true,
			violations: [],
			revisionNodeId: null,
			revisionNode: null,
			llmCalls: 0,
		};
	}

	const auditedNode = store.getNode(nodeId);
	if (
		auditedNode === null ||
		auditedNode.storyId !== storyId ||
		auditedNode.role !== "assistant"
	) {
		return {
			ran: false,
			skippedReason: "not_assistant_node",
			auditedNodeId: nodeId,
			consistent: true,
			violations: [],
			revisionNodeId: null,
			revisionNode: null,
			llmCalls: 0,
		};
	}

	const lockedPaths = store.ports.playerEdits.listLockedStatePaths(
		storyId,
		auditedNode.id,
	);
	const snapshot = store.getStateSnapshot(auditedNode.id);
	const lockedFacts = lockedPaths.map((path: readonly string[]) => ({
		path: path.join("."),
		value: resolveStateAtPath(snapshot.state, path) ?? null,
	}));
	const secrets = readMemorySecrets(store, storyId, auditedNode.id).map(
		(secret) => ({
			id: secret.id,
			knowers: secret.knowers,
			text: secret.text,
		}),
	);

	// 严格单次固定阶段 LLM 审稿（I7：严禁循环或多 agent 辩论）。
	const response = await client.complete({
		responseFormat: "json_object",
		...(options.signal === undefined ? {} : { signal: options.signal }),
		messages: [
			{
				role: "system",
				content:
					'你是单次一致性审稿器。核对给定正文是否违背【锁定事实】或泄露【认知边界】。只输出 JSON：{"consistent": boolean, "violations": [{"kind": "locked_fact"|"epistemic_leak"|"continuity", "detail": string}], "revisedProse"?: string}。若一致则 consistent=true 且不输出 revisedProse。',
			},
			{
				role: "user",
				content: JSON.stringify({
					lockedFacts,
					secrets,
					prose: auditedNode.raw,
				}),
			},
		],
	});

	const parsed = parseTurnAuditResponse(response.text);
	const nowIso = new Date((options.now ?? Date.now)()).toISOString();
	let revisionNode: TimelineNode | null = null;

	if (!parsed.consistent && parsed.revisedProse !== null) {
		// I4：修订稿只能落为新的不可变兄弟节点（与原楼层同 parentId），绝不改写原节点 raw。
		revisionNode = store.appendNode({
			storyId,
			parentId: auditedNode.parentId,
			role: "assistant",
			raw: parsed.revisedProse,
			createdAt: nowIso,
		});
		store.saveNodeMetadata({
			storyId,
			nodeId: revisionNode.id,
			rewriteSourceNodeId: auditedNode.id,
			createdAt: nowIso,
		});
		const baseTrace = store.getTurnTrace(auditedNode.id);
		if (baseTrace !== null) {
			store.saveTurnTrace({
				...baseTrace,
				nodeId: revisionNode.id,
				createdAt: nowIso,
				structured: {
					...baseTrace.structured,
					issues: [
						...baseTrace.structured.issues,
						...parsed.violations.map((v) => ({
							payload: "state_update" as const,
							raw: `turn_audit:${v.kind}`,
							reason: v.detail,
						})),
					],
				},
			});
		}
	}

	appendTurnAuditRecord(store, storyId, {
		auditedNodeId: auditedNode.id,
		revisionNodeId: revisionNode?.id ?? null,
		consistent: parsed.consistent,
		violations: parsed.violations,
		createdAt: nowIso,
	});

	return {
		ran: true,
		skippedReason: null,
		auditedNodeId: auditedNode.id,
		consistent: parsed.consistent,
		violations: parsed.violations,
		revisionNodeId: revisionNode?.id ?? null,
		revisionNode,
		llmCalls: 1,
	};
}

/** 构造可供后台调度器注册的 `turn_audit` 任务类型（默认关闭，0 调用跳过）。 */
export function createTurnAuditJobType(): BackgroundJobType {
	return {
		tier: "gap",
		enqueue: "settled",
		priority: 45,
		usesLlm: true,
		budgetCategory: "regular",
		handler: async (ctx) => {
			const nodeId = requireJobNodeId(ctx.job);
			await runTurnAuditJob({
				store: ctx.store,
				client: ctx.client,
				storyId: ctx.job.storyId,
				nodeId,
				signal: ctx.signal,
			});
		},
	};
}
