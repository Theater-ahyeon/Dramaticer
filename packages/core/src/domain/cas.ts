import type { LlmAssistantNative } from "./llm.js";

/** 写楼、切分支、swipe 与编辑共用的头指针 CAS 护栏（§2.1）。 */
export interface HeadCasGuard {
	/** 期望的当前 head 节点 id；空故事为 null。 */
	readonly expectedHeadId?: string | null;
	/** 期望的 stories.head_revision 单调递增版本号。 */
	readonly expectedRevision?: number;
}

/** 故事当前的分支指针与乐观锁版本。 */
export interface StoryHeadState {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly headRevision: number;
}

/** HTTP 409 与核心端口共用的 CAS 冲突结构。 */
export interface CasConflictDetails {
	readonly code: "CAS_CONFLICT";
	readonly storyId: string;
	readonly expectedHeadId?: string | null;
	readonly actualHeadId: string | null;
	readonly expectedRevision?: number;
	readonly actualRevision: number;
}

/** 携带过期 head 或版本号执行写操作时抛出的标准冲突错误。 */
export class CasConflictError extends Error {
	readonly code = "CAS_CONFLICT" as const;
	readonly statusCode = 409 as const;
	readonly details: CasConflictDetails;

	constructor(details: CasConflictDetails, message?: string) {
		const expectedParts: string[] = [];
		if (details.expectedHeadId !== undefined) {
			expectedParts.push(`head=${String(details.expectedHeadId)}`);
		}
		if (details.expectedRevision !== undefined) {
			expectedParts.push(`revision=${details.expectedRevision}`);
		}
		const expectedText =
			expectedParts.length > 0 ? expectedParts.join(", ") : "unspecified";
		super(
			message ??
				`故事 ${details.storyId} 发生并发冲突：期望 ${expectedText}，实际 head=${String(details.actualHeadId)}, revision=${details.actualRevision}`,
		);
		this.name = "CasConflictError";
		this.details = Object.freeze({ ...details });
	}
}

export function isCasConflictError(error: unknown): error is CasConflictError {
	return (
		error instanceof CasConflictError ||
		(typeof error === "object" &&
			error !== null &&
			(error as { readonly code?: unknown }).code === "CAS_CONFLICT")
	);
}

/** 楼层交互类型：普通角色扮演发言或纯 OOC 导演推进锚点。 */
export const NODE_TURN_KINDS = ["normal", "director_cue"] as const;
export type NodeTurnKind = (typeof NODE_TURN_KINDS)[number];

/** 段落级局部重写的两种模式。 */
export const NODE_REWRITE_MODES = ["replace", "truncate_continue"] as const;
export type NodeRewriteMode = (typeof NODE_REWRITE_MODES)[number];

export interface NodeRewriteRange {
	readonly start: number;
	readonly end: number;
	readonly mode: NodeRewriteMode;
}

/** 楼层独立推理签名及创作元数据（不改写 nodes.raw，不触发 nodes_immutable）。 */
export interface NodeReasoningMetadata {
	readonly nodeId: string;
	readonly storyId: string;
	readonly reasoningSignature: string | null;
	readonly native?: LlmAssistantNative | null;
	readonly oocDirective?: string | null;
	readonly turnKind?: NodeTurnKind;
	readonly rewriteSourceNodeId?: string | null;
	readonly rewriteRange?: NodeRewriteRange | null;
	readonly speakerProfileId?: string | null;
	readonly createdAt: string;
}

export interface SaveNodeMetadataInput {
	readonly nodeId: string;
	readonly storyId: string;
	readonly reasoningSignature?: string | null;
	readonly native?: LlmAssistantNative | null;
	readonly oocDirective?: string | null;
	readonly turnKind?: NodeTurnKind;
	readonly rewriteSourceNodeId?: string | null;
	readonly rewriteRange?: NodeRewriteRange | null;
	readonly speakerProfileId?: string | null;
	readonly createdAt?: string;
}
