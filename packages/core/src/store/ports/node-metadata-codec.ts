import type Database from "better-sqlite3";
import type {
	NodeReasoningMetadata,
	NodeRewriteRange,
	NodeTurnKind,
	SaveNodeMetadataInput,
} from "../../domain/cas.js";
import type { LlmAssistantNative } from "../../domain/llm.js";
import { isJsonObject } from "../../json.js";
import type { TimelineNode } from "../../timeline.js";
import { assertNonEmptyString } from "../repos/shared.js";

interface NodeMetadataRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly reasoning_signature: string | null;
	readonly native_content: string | null;
	readonly ooc_directive: string | null;
	readonly turn_kind: string;
	readonly rewrite_source_node_id: string | null;
	readonly rewrite_range_json: string | null;
	readonly speaker_profile_id: string | null;
	readonly created_at: string;
}

function parseNativeContent(
	raw: string | null,
	nodeId: string,
): LlmAssistantNative | null {
	if (raw === null) return null;
	const parsed: unknown = JSON.parse(raw);
	if (
		!isJsonObject(parsed) ||
		!Array.isArray(parsed.content) ||
		!parsed.content.every((part) => isJsonObject(part))
	) {
		throw new Error(`楼层 ${nodeId} 的原生推理元数据格式非法`);
	}
	return { content: parsed.content };
}

function parseTurnKind(value: unknown): NodeTurnKind {
	return value === "director_cue" ? "director_cue" : "normal";
}

function parseRewriteRange(
	raw: string | null,
	nodeId: string,
): NodeRewriteRange | null {
	if (raw === null) return null;
	const parsed: unknown = JSON.parse(raw);
	if (
		!isJsonObject(parsed) ||
		typeof parsed.start !== "number" ||
		typeof parsed.end !== "number" ||
		(parsed.mode !== "replace" && parsed.mode !== "truncate_continue")
	) {
		throw new Error(`楼层 ${nodeId} 的局部重写范围元数据格式非法`);
	}
	return {
		start: parsed.start,
		end: parsed.end,
		mode: parsed.mode,
	};
}

function rowToNodeMetadata(row: NodeMetadataRow): NodeReasoningMetadata {
	const native = parseNativeContent(row.native_content, row.node_id);
	const rewriteRange = parseRewriteRange(row.rewrite_range_json, row.node_id);
	const turnKind = parseTurnKind(row.turn_kind);
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		reasoningSignature: row.reasoning_signature,
		...(native === null ? {} : { native }),
		...(row.ooc_directive === null ? {} : { oocDirective: row.ooc_directive }),
		...(turnKind === "normal" ? {} : { turnKind }),
		...(row.rewrite_source_node_id === null
			? {}
			: { rewriteSourceNodeId: row.rewrite_source_node_id }),
		...(rewriteRange === null ? {} : { rewriteRange }),
		...(row.speaker_profile_id === null
			? {}
			: { speakerProfileId: row.speaker_profile_id }),
		createdAt: row.created_at,
	};
}

/** 写入楼层独立推理签名及创作元数据（落 node_metadata 表，绝不改写 nodes 表）。 */
export function saveNodeMetadataRecord(
	db: Database.Database,
	getNode: (id: string) => TimelineNode | null,
	input: SaveNodeMetadataInput,
): NodeReasoningMetadata {
	assertNonEmptyString(input.nodeId, "楼层节点 id");
	assertNonEmptyString(input.storyId, "故事 id");
	const node = getNode(input.nodeId);
	if (!node) {
		throw new Error(`楼层节点不存在：${input.nodeId}`);
	}
	if (node.storyId !== input.storyId) {
		throw new Error(
			`楼层元数据 storyId ${input.storyId} 与楼层所属故事 ${node.storyId} 不一致`,
		);
	}
	const existing = getNodeMetadataRecord(db, input.nodeId);
	const reasoningSignature =
		input.reasoningSignature === undefined
			? (existing?.reasoningSignature ?? null)
			: input.reasoningSignature === null ||
					input.reasoningSignature.length === 0
				? null
				: input.reasoningSignature;
	const native =
		input.native === undefined ? (existing?.native ?? null) : input.native;
	const oocDirective =
		input.oocDirective === undefined
			? (existing?.oocDirective ?? null)
			: input.oocDirective === null || input.oocDirective.trim().length === 0
				? null
				: input.oocDirective.trim();
	const turnKind: NodeTurnKind =
		input.turnKind === undefined
			? (existing?.turnKind ?? "normal")
			: parseTurnKind(input.turnKind);
	const rewriteSourceNodeId =
		input.rewriteSourceNodeId === undefined
			? (existing?.rewriteSourceNodeId ?? null)
			: input.rewriteSourceNodeId;
	const rewriteRange =
		input.rewriteRange === undefined
			? (existing?.rewriteRange ?? null)
			: input.rewriteRange;
	const speakerProfileId =
		input.speakerProfileId === undefined
			? (existing?.speakerProfileId ?? null)
			: input.speakerProfileId === null ||
					input.speakerProfileId.trim().length === 0
				? null
				: input.speakerProfileId.trim();
	const createdAt =
		existing?.createdAt ?? input.createdAt ?? new Date().toISOString();
	db.prepare(
		`INSERT INTO node_metadata (
			node_id,
			story_id,
			reasoning_signature,
			native_content,
			ooc_directive,
			turn_kind,
			rewrite_source_node_id,
			rewrite_range_json,
			speaker_profile_id,
			created_at
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(node_id) DO UPDATE SET
			reasoning_signature = excluded.reasoning_signature,
			native_content = excluded.native_content,
			ooc_directive = excluded.ooc_directive,
			turn_kind = excluded.turn_kind,
			rewrite_source_node_id = excluded.rewrite_source_node_id,
			rewrite_range_json = excluded.rewrite_range_json,
			speaker_profile_id = excluded.speaker_profile_id`,
	).run(
		input.nodeId,
		input.storyId,
		reasoningSignature,
		native === null ? null : JSON.stringify(native),
		oocDirective,
		turnKind,
		rewriteSourceNodeId,
		rewriteRange === null ? null : JSON.stringify(rewriteRange),
		speakerProfileId,
		createdAt,
	);
	return {
		nodeId: input.nodeId,
		storyId: input.storyId,
		reasoningSignature,
		...(native === null ? {} : { native }),
		...(oocDirective === null ? {} : { oocDirective }),
		...(turnKind === "normal" ? {} : { turnKind }),
		...(rewriteSourceNodeId === null ? {} : { rewriteSourceNodeId }),
		...(rewriteRange === null ? {} : { rewriteRange }),
		...(speakerProfileId === null ? {} : { speakerProfileId }),
		createdAt,
	};
}

export function getNodeMetadataRecord(
	db: Database.Database,
	nodeId: string,
): NodeReasoningMetadata | null {
	assertNonEmptyString(nodeId, "楼层节点 id");
	const row = db
		.prepare(
			`SELECT node_id, story_id, reasoning_signature, native_content,
				ooc_directive, turn_kind, rewrite_source_node_id,
				rewrite_range_json, speaker_profile_id, created_at
			FROM node_metadata WHERE node_id = ?`,
		)
		.get(nodeId) as NodeMetadataRow | undefined;
	return row === undefined ? null : rowToNodeMetadata(row);
}

export function listNodeMetadataRecordsForNodes(
	db: Database.Database,
	nodeIds: readonly string[],
): ReadonlyMap<string, NodeReasoningMetadata> {
	const uniqueIds = [...new Set(nodeIds)];
	const result = new Map<string, NodeReasoningMetadata>();
	if (uniqueIds.length === 0) return result;
	for (let i = 0; i < uniqueIds.length; i += 400) {
		const chunk = uniqueIds.slice(i, i + 400);
		const placeholders = chunk.map(() => "?").join(", ");
		const rows = db
			.prepare(
				`SELECT node_id, story_id, reasoning_signature, native_content,
					ooc_directive, turn_kind, rewrite_source_node_id,
					rewrite_range_json, speaker_profile_id, created_at
				FROM node_metadata WHERE node_id IN (${placeholders})`,
			)
			.all(...chunk) as NodeMetadataRow[];
		for (const row of rows) {
			result.set(row.node_id, rowToNodeMetadata(row));
		}
	}
	return result;
}
