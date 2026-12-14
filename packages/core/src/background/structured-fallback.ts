import { z } from "zod";
import {
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	NO_CONTINUATION,
} from "../domain/llm.js";
import {
	NO_SITUATION_PARTS,
	type SituationParts,
} from "../domain/scene-log.js";
import { type JsonObject, isJsonObject } from "../json.js";
import { AFFECTION_LEVELS } from "../ledger/schema.js";
import { LlmAllChannelsFailedError, LlmProviderError } from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";

/** 动态活跃实体 Enum 上限，防止巨型词表拖慢结构化解码或触发渠道 schema 限制。 */
export const MAX_ACTIVE_ENTITY_ENUM = 64;

export type StructuredCompletionTier =
	| "json_schema"
	| "forced_tool"
	| "json_object";

export interface StructuredCompletionResult {
	readonly result: LlmResult;
	readonly text: string;
	readonly tier: StructuredCompletionTier;
	readonly fallbackReasons: readonly string[];
}

export function collectActiveEntityEnum(
	store: Pick<StoryStore, "listEntities">,
	storyId: string,
	maxCount: number = MAX_ACTIVE_ENTITY_ENUM,
): readonly string[] {
	const limit = Math.max(0, Math.min(MAX_ACTIVE_ENTITY_ENUM, maxCount));
	if (limit === 0) return [];
	const seen = new Set<string>();
	const names: string[] = [];
	for (const entity of store.listEntities(storyId)) {
		const trimmed = entity.name.trim();
		if (trimmed.length === 0 || seen.has(trimmed)) continue;
		seen.add(trimmed);
		names.push(trimmed);
		if (names.length >= limit) break;
	}
	return names;
}
export function zodToStrictJsonSchema(schema: z.ZodType): JsonObject {
	const raw = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<
		string,
		unknown
	>;
	const { $schema: _ignored, ...rest } = raw;
	return rest as JsonObject;
}
function buildActorEnum(activeEntities?: readonly string[]): z.ZodType {
	const active = (activeEntities ?? [])
		.map((n) => n.trim())
		.filter((n) => n.length > 0)
		.slice(0, MAX_ACTIVE_ENTITY_ENUM);
	return active.length > 0
		? z.enum(active as [string, ...string[]])
		: z.string().min(1);
}
function mergeNewEntityIntoPresent(copy: Record<string, unknown>): void {
	const extraNames: string[] = [];
	for (const key of ["newEntity", "newEntities"] as const) {
		const rawVal = copy[key];
		if (typeof rawVal === "string" && rawVal.trim().length > 0) {
			extraNames.push(rawVal.trim());
		} else if (Array.isArray(rawVal)) {
			for (const item of rawVal) {
				if (typeof item === "string" && item.trim().length > 0) {
					extraNames.push(item.trim());
				}
			}
		}
		copy[key] = undefined;
	}
	if (extraNames.length > 0 && Array.isArray(copy.present)) {
		copy.present = [...new Set([...copy.present, ...extraNames])];
	} else if (extraNames.length > 0 && copy.present === undefined) {
		copy.present = [...new Set(extraNames)];
	}
}
export function buildSceneLogZodSchema(
	options: {
		readonly activeEntities?: readonly string[];
		readonly sceneStarts?: boolean;
		readonly parts?: SituationParts;
	} = {},
) {
	const parts = options.parts ?? NO_SITUATION_PARTS;
	const stateItem = z.object({
		path: z.array(z.string().min(1)).min(2),
		op: z.enum(["set", "delete"]),
		value: z.unknown().optional(),
		confidence: z.number().min(0).max(1),
		sourceQuote: z.string(),
		reason: z.string().nullable().optional(),
	});
	const shape: Record<string, z.ZodType> = {
		beat: z.string().min(1),
		states: z.array(stateItem),
		present: z.array(buildActorEnum(options.activeEntities)),
		newEntity: z.array(z.string().min(1)).optional(),
		sceneEnds: z.boolean(),
	};
	if (options.sceneStarts === true) {
		shape.sceneCard = z
			.object({
				present: z.array(
					z.object({ who: z.string().min(1), want: z.string().min(1) }),
				),
				change: z.string().min(1),
			})
			.nullable()
			.optional();
	}
	if (parts.options) shape.options = z.array(z.string().min(1)).optional();
	if (parts.events) {
		shape.events = z
			.array(
				z.object({
					text: z.string().min(1),
					participants: z.array(z.string().min(1)),
					knowers: z.array(z.string().min(1)),
					importance: z.number().min(0).max(1),
					quote: z.string(),
				}),
			)
			.optional();
	}
	if (parts.will) {
		shape.will = z
			.array(
				z.object({
					kind: z.enum(["preference", "boundary", "correction"]),
					text: z.string().min(1),
					sourceQuote: z.string(),
				}),
			)
			.optional();
	}
	return z.object(shape);
}

export function normalizeStructuredSceneLogJson(
	rawText: string,
	options: { readonly sceneStarts: boolean; readonly parts: SituationParts },
): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch {
		return rawText;
	}
	if (!isJsonObject(parsed)) return rawText;
	const copy: Record<string, unknown> = { ...parsed };
	mergeNewEntityIntoPresent(copy);
	if (!options.sceneStarts && copy.sceneCard === null)
		copy.sceneCard = undefined;
	if (!options.parts.options && copy.options === null) copy.options = undefined;
	if (!options.parts.events && copy.events === null) copy.events = undefined;
	if (!options.parts.will && copy.will === null) copy.will = undefined;
	return JSON.stringify(copy);
}
export function buildSceneArchiveZodSchema(
	options: {
		readonly activeEntities?: readonly string[];
		readonly includeInformed?: boolean;
		readonly includeClues?: boolean;
	} = {},
) {
	const shape: Record<string, z.ZodType> = {
		summary: z.string().min(1),
		present: z.array(buildActorEnum(options.activeEntities)),
		newEntity: z.array(z.string().min(1)).optional(),
		stateChanges: z.array(
			z.object({
				path: z.array(z.string().min(1)).min(2),
				change: z.string().min(1),
			}),
		),
		notebook: z
			.array(
				z.object({
					who: z.string().min(1),
					now: z.string().nullable(),
					past: z.string().nullable(),
					base: z.string().nullable(),
				}),
			)
			.optional(),
		profiles: z
			.array(
				z.object({
					who: z.string().min(1),
					want: z.string().nullable().optional(),
					hide: z.string().nullable().optional(),
					speech: z.string().nullable().optional(),
					unresolved: z.string().nullable().optional(),
				}),
			)
			.optional(),
		emotionArcs: z
			.array(
				z.object({
					from: z.string().min(1),
					to: z.string().min(1),
					affectionInner: z.enum(AFFECTION_LEVELS).optional(),
					affectionOuter: z.enum(AFFECTION_LEVELS).optional(),
					inertia: z.number().min(0).max(1).optional(),
					turningPoint: z.string().optional(),
					reason: z.string().optional(),
				}),
			)
			.optional(),
		motivations: z
			.array(
				z.object({
					who: z.string().min(1),
					surfaceAttitude: z.string(),
					trueDesire: z.string(),
					hiding: z.string(),
				}),
			)
			.optional(),
		openThreads: z
			.array(
				z.object({
					id: z.string().optional(),
					title: z.string().min(1),
					status: z
						.enum(["open", "advancing", "resolved", "abandoned"])
						.optional(),
					entityNames: z.array(z.string()).optional(),
					locationName: z.string().nullable().optional(),
				}),
			)
			.optional(),
		entityStates: z
			.array(
				z.object({
					who: z.string().min(1),
					selfReality: z.string().nullable().optional(),
					publicReputation: z.string().nullable().optional(),
					baseProfileDirty: z.boolean().optional(),
				}),
			)
			.optional(),
	};
	if (options.includeInformed !== false) {
		shape.informed = z
			.array(
				z.object({
					who: z.string().min(1),
					factId: z.string().min(1),
					via: z.enum(["told", "relayed"]),
				}),
			)
			.optional();
	}
	if (options.includeClues !== false) {
		shape.cluesOpened = z.array(z.string().min(1)).optional();
		shape.cluesClosed = z.array(z.string().min(1)).optional();
	}
	return z.object(shape);
}
export function normalizeStructuredSceneArchiveJson(rawText: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch {
		return rawText;
	}
	if (!isJsonObject(parsed)) return rawText;
	const copy: Record<string, unknown> = { ...parsed };
	mergeNewEntityIntoPresent(copy);
	if (copy.stateChanges == null) copy.stateChanges = [];
	if (copy.cluesOpened == null) copy.cluesOpened = [];
	if (copy.cluesClosed == null) copy.cluesClosed = [];
	return JSON.stringify(copy);
}
const NON_DEGRADABLE_ERR_RE =
	/\b(?:401|403|408|429|5\d{2})\b|rate\s*limit|transient|timeout/i;
const FORMAT_INCOMPATIBILITY_RE =
	/response_format|json_schema|structured\s+output|tool_choice|unsupported|not\s+supported|unknown\s+param|invalid\s+(?:schema|parameter)|extra\s+inputs?\s+(?:are|were)\s+not\s+permitted/i;
/** 三阶结构化输出降级：`json_schema strict` → forced tool → `json_object`。 */
export async function completeWithStructuredFallback(
	client: LlmClient,
	input: {
		readonly baseRequest: Omit<
			LlmRequest,
			"responseFormat" | "tools" | "toolChoice"
		>;
		readonly schemaName: string;
		readonly toolName: string;
		readonly toolDescription: string;
		readonly schema: JsonObject;
		readonly signal?: AbortSignal;
	},
): Promise<StructuredCompletionResult> {
	const fallbackReasons: string[] = [];
	// 仅格式不兼容才降级；调用方错误与瞬时故障原样上抛。
	const isDegradable = (error: unknown): boolean => {
		if (input.signal?.aborted) return false;
		const failures =
			error instanceof LlmAllChannelsFailedError
				? error.failures.map((failure) => failure.error)
				: [error];
		if (
			failures.some(
				(failure) =>
					failure instanceof LlmProviderError &&
					(failure.retryable ||
						(failure.status !== null &&
							failure.status !== 400 &&
							failure.status !== 422)),
			)
		) {
			return false;
		}
		const msg = error instanceof Error ? error.message : String(error);
		return (
			!msg.includes("假客户端没有更多回复") &&
			!NON_DEGRADABLE_ERR_RE.test(msg) &&
			FORMAT_INCOMPATIBILITY_RE.test(msg)
		);
	};
	try {
		const res = await client.complete(
			{
				...input.baseRequest,
				responseFormat: {
					type: "json_schema",
					name: input.schemaName,
					strict: true,
					schema: input.schema,
				},
			},
			NO_CONTINUATION,
		);
		const text =
			res.text.trim().length > 0
				? res.text
				: res.toolCalls[0] !== undefined
					? JSON.stringify(res.toolCalls[0].arguments)
					: "";
		return { result: res, text, tier: "json_schema", fallbackReasons };
	} catch (error) {
		if (!isDegradable(error)) throw error;
		fallbackReasons.push(
			`json_schema_failed:${error instanceof Error ? error.message : String(error)}`,
		);
	}
	try {
		const res = await client.complete(
			{
				...input.baseRequest,
				tools: [
					{
						name: input.toolName,
						description: input.toolDescription,
						parameters: input.schema,
					},
				],
				toolChoice: { type: "tool", name: input.toolName },
			},
			NO_CONTINUATION,
		);
		const call =
			res.toolCalls.find((c) => c.name === input.toolName) ?? res.toolCalls[0];
		const text = call
			? JSON.stringify(call.arguments)
			: res.text.trim().length > 0
				? res.text
				: "";
		return { result: res, text, tier: "forced_tool", fallbackReasons };
	} catch (error) {
		if (!isDegradable(error)) throw error;
		fallbackReasons.push(
			`forced_tool_failed:${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const res = await client.complete(
		{ ...input.baseRequest, responseFormat: "json_object" },
		NO_CONTINUATION,
	);
	return { result: res, text: res.text, tier: "json_object", fallbackReasons };
}
