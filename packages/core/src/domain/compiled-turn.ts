import {
	type CompiledAttachmentRef,
	ESTIMATED_TOKENS_PER_IMAGE_ATTACHMENT,
	type LlmCacheBreakpoints,
	type LlmMessage,
	type LlmRole,
	estimateAttachmentTokens,
} from "./llm.js";
import type { CompiledZoneTokens, PrefixRebuildReason } from "./trace.js";

export type { CompiledAttachmentRef, CompiledZoneTokens };
export { ESTIMATED_TOKENS_PER_IMAGE_ATTACHMENT, estimateAttachmentTokens };

/** `story_kv` 中滚动归档状态变更的单调版本号键（零 DDL 迁移冲突，供 context_pack O(1) 失效校验）。 */
export const ROLLING_REVISION_KV_KEY = "context.rolling_revision";

/** 品牌符号：防止组装器之外伪造或原地篡改 CompiledTurnIR（G4）。 */
export const COMPILED_TURN_IR_BRAND: unique symbol = Symbol(
	"Dramaticer.CompiledTurnIR",
);

/** 单条有序多角色提示词消息（不含工具消息）。 */
export interface CompiledPromptMessage {
	readonly role: LlmRole;
	readonly content: string;
	readonly attachments?: readonly CompiledAttachmentRef[];
}

/** 历史区内置只追加场锚点块：仅在切场后的首条非空楼层之前插入，零破坏前序缓存。 */
export interface SceneAnchorBlock {
	readonly kind: "scene-anchor";
	readonly nodeId: string;
	readonly sceneStartNodeId: string;
	readonly anchorHash: string;
	readonly role: "system";
	readonly content: string;
	readonly viewCacheKey?: string;
}

/** 历史区的一条楼层派生视图块或内联只追加场锚点块（I8）。 */
export type CompiledHistoryBlock =
	| {
			readonly kind?: "floor";
			readonly nodeId: string;
			readonly role: LlmRole;
			readonly content: string;
			readonly attachments?: readonly CompiledAttachmentRef[];
			readonly viewCacheKey?: string;
	  }
	| SceneAnchorBlock;

/** 只追加的已定稿章摘要块，与冷前缀一起锁定缓存。 */
export interface CompiledChapterArchive {
	readonly id: string;
	readonly startNodeId: string;
	readonly endNodeId: string;
	readonly ancestorPathHash?: string;
	readonly content: string;
}

export interface CompiledArchiveBlockFingerprint {
	readonly id: string;
	readonly hash: string;
	readonly bytes: number;
}

export interface CompiledHistoryBlockFingerprint {
	readonly nodeId: string;
	readonly hash: string;
	readonly bytes: number;
}

/** 前缀分区摘要，供相邻回合精确计算字节稳定率与重建原因。 */
export interface CompiledPrefixZones {
	readonly coldHash: string;
	readonly coldBytes: number;
	readonly archiveHash: string;
	readonly archiveBytes: number;
	readonly archiveBlocks: readonly CompiledArchiveBlockFingerprint[];
	readonly historyBlocks: readonly CompiledHistoryBlockFingerprint[];
}

export interface PrefixStabilityComparison {
	readonly previousPrefixBytes: number | null;
	readonly stablePrefixBytes: number;
	readonly prefixStabilityRate: number | null;
	readonly prefixStable: boolean;
	readonly prefixRebuildReason: PrefixRebuildReason | null;
}

/** 本轮编译产物的缓存状态元信息。 */
export interface CompiledCacheMeta {
	/** 启用原样模式中插等破缓存布局时强制标为 true（G4）。 */
	readonly degraded: boolean;
	readonly degradationReason: string | null;
	/** 发生前缀击穿的楼层序号（若可定位）。 */
	readonly breakFloor: number | null;
	/** 冷前缀（coldPrefix + chapterArchives + historyBlocks）的稳定字节指纹。 */
	readonly coldPrefixHash: string;
	/** 三级显式缓存断点（coldPrefix 末 / chapterArchives 末 / historyBlocks 末）。 */
	readonly breakpoints?: LlmCacheBreakpoints;
	/** 前缀区（coldPrefix + chapterArchives + historyBlocks）的 UTF-8 总字节数。 */
	readonly prefixBytes?: number;
	/** 分区指纹与字节长度，供写入 TurnTrace 时与上轮比对。 */
	readonly prefixZones?: CompiledPrefixZones;
	/** 各分区估算 token 数（coldPrefix / chapterArchives / historyBlocks / hotSuffix / contract）。 */
	readonly zoneTokens?: CompiledZoneTokens;
}

/**
 * 上下文组装器的唯一结构化只读出口（§2.3）。
 * 品牌标记 + 深冻结保证冷前缀不被旁路篡改。
 */
export interface CompiledTurnIR {
	readonly [COMPILED_TURN_IR_BRAND]: true;
	readonly coldPrefix: readonly CompiledPromptMessage[];
	readonly chapterArchives: readonly CompiledChapterArchive[];
	readonly historyBlocks: readonly CompiledHistoryBlock[];
	readonly hotSuffix: readonly CompiledPromptMessage[];
	readonly contract: CompiledPromptMessage | null;
	readonly assistantPrefill: string | null;
	readonly cache: CompiledCacheMeta;
}

export interface CompiledTurnIRInput {
	readonly coldPrefix: readonly CompiledPromptMessage[];
	readonly chapterArchives?: readonly CompiledChapterArchive[];
	readonly historyBlocks: readonly CompiledHistoryBlock[];
	readonly hotSuffix: readonly CompiledPromptMessage[];
	readonly contract?: CompiledPromptMessage | null;
	readonly assistantPrefill?: string | null;
	readonly cache?: {
		readonly degraded?: boolean;
		readonly degradationReason?: string | null;
		readonly breakFloor?: number | null;
		readonly coldPrefixHash?: string;
		readonly zoneTokens?: CompiledZoneTokens;
	};
}

export interface SerializeCompiledTurnOptions {
	/** 渠道是否支持尾预填充；false 时按 prefillFallback 处理。 */
	readonly supportsPrefill?: boolean;
	/** 渠道不支持预填充时的回落策略：omit（默认）或 nudge（转为 system 提示）。 */
	readonly prefillFallback?: "omit" | "nudge";
}

/** 原样模式显式终态序列化器：替代默认序列化，并按实际是否发生降级返回 `degraded` 状态。 */
export interface TransportRewriterResult {
	readonly messages: readonly LlmMessage[];
	readonly degraded: boolean;
	readonly degradationReason: string;
	readonly breakFloor: number | null;
}

export type TransportRewriter = (ir: CompiledTurnIR) => TransportRewriterResult;

const VALID_ROLES: ReadonlySet<string> = new Set([
	"system",
	"user",
	"assistant",
]);

function freezeAttachments(
	attachments: readonly CompiledAttachmentRef[] | undefined,
	label: string,
): readonly CompiledAttachmentRef[] | undefined {
	if (attachments === undefined || attachments.length === 0) return undefined;
	return Object.freeze(
		attachments.map((att, idx) => {
			if (
				typeof att.mediaId !== "string" ||
				att.mediaId.length === 0 ||
				typeof att.sha256 !== "string" ||
				att.sha256.length === 0 ||
				typeof att.mimeType !== "string" ||
				att.mimeType.length === 0 ||
				typeof att.filename !== "string"
			) {
				throw new Error(`${label}.attachments[${idx}] 字段不合法`);
			}
			return Object.freeze({
				mediaId: att.mediaId,
				sha256: att.sha256,
				mimeType: att.mimeType,
				filename: att.filename,
			});
		}),
	);
}

function attachmentHashSuffix(
	attachments: readonly CompiledAttachmentRef[] | undefined,
): string {
	if (attachments === undefined || attachments.length === 0) return "";
	let out = "\u0001att";
	for (const att of attachments) {
		out += `\u0000${att.mediaId}\u0000${att.sha256}`;
	}
	return out;
}

function attachmentByteWeight(
	attachments: readonly CompiledAttachmentRef[] | undefined,
): number {
	return estimateAttachmentTokens(attachments) * 4;
}

function freezePromptMessage(
	message: CompiledPromptMessage,
	label: string,
): CompiledPromptMessage {
	if (!VALID_ROLES.has(message.role)) {
		throw new Error(`${label} 的消息角色不合法：${String(message.role)}`);
	}
	if (typeof message.content !== "string") {
		throw new Error(`${label} 的消息内容必须是字符串`);
	}
	const attachments = freezeAttachments(message.attachments, label);
	return Object.freeze({
		role: message.role,
		content: message.content,
		...(attachments === undefined ? {} : { attachments }),
	});
}

const UTF8_ENCODER = new TextEncoder();

/** 纯 JS UTF-8 字节计数（零 Node 内置依赖，浏览器与服务端通用）。 */
export function utf8ByteLength(text: string): number {
	return UTF8_ENCODER.encode(text).byteLength;
}

/**
 * 纯 JS 确定性十六进制哈希（FNV-1a 三路 32 位混合），零 I/O、零 `node:crypto`，
 * 供浏览器视图缓存键与节点路径哈希共同使用。
 */
export function hashDeterministicHex(
	text: string,
	hexLength: 16 | 24 = 16,
): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b1;
	let h3 = 0x85ebca6b;
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		h1 ^= code;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= (code + i * 31) & 0xffff;
		h2 = Math.imul(h2, 0x85ebca6b);
		h3 ^= (code * 131 + (i >>> 3)) & 0xffff;
		h3 = Math.imul(h3, 0xc2b2ae35);
	}
	h1 ^= text.length;
	h1 = Math.imul(h1, 0x01000193);
	h2 ^= text.length ^ 0x27d4eb2f;
	h2 = Math.imul(h2, 0x85ebca6b);
	h3 ^= text.length ^ 0x165667b1;
	h3 = Math.imul(h3, 0xc2b2ae35);
	const hex16 = `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
	if (hexLength === 16) return hex16;
	return `${hex16}${(h3 >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * 计算从根节点到目标节点路径上的祖先路径哈希（O(path) 纯计算）。
 * 任意祖先节点编辑、swipe 或分支切换都会产生新节点 id / 原文，从而令哈希立即失配。
 */
export function computeAncestorPathHash(
	nodes: readonly {
		readonly id: string;
		readonly role: string;
		readonly raw: string;
	}[],
): string {
	let acc = "";
	for (const node of nodes) {
		acc += `${node.id}\u0000${node.role}\u0000${node.raw.length}\u0000${node.raw}\u0000`;
	}
	return hashDeterministicHex(acc, 24);
}

/** 计算内联场锚点的确定性不可变哈希。 */
export function computeSceneAnchorHash(input: {
	readonly sceneNumber: number;
	readonly previousEndNodeId: string;
	readonly sceneStartNodeId: string;
	readonly boundary: string;
}): string {
	return hashDeterministicHex(
		`scene-anchor\u0000${input.sceneNumber}\u0000${input.previousEndNodeId}\u0000${input.sceneStartNodeId}\u0000${input.boundary}`,
		16,
	);
}

/** 按前缀三区（coldPrefix / chapterArchives / historyBlocks）构造可比较的冻结分区摘要。 */
export function computePrefixZones(
	coldPrefix: readonly CompiledPromptMessage[],
	chapterArchives: readonly CompiledChapterArchive[],
	historyBlocks: readonly CompiledHistoryBlock[],
): CompiledPrefixZones {
	let coldRaw = "";
	let coldBytes = 0;
	for (const m of coldPrefix) {
		const attSuffix = attachmentHashSuffix(m.attachments);
		coldRaw += `${m.role}\u0000${m.content.length}\u0000${m.content}${attSuffix}\u0000`;
		coldBytes +=
			utf8ByteLength(m.content) + attachmentByteWeight(m.attachments);
	}
	let archiveRaw = "";
	let archiveBytes = 0;
	const archiveBlocks: CompiledArchiveBlockFingerprint[] = [];
	for (const a of chapterArchives) {
		const bytes = utf8ByteLength(a.content);
		const hash = hashDeterministicHex(
			`${a.id}\u0000${a.startNodeId}\u0000${a.endNodeId}\u0000${a.content}`,
			16,
		);
		archiveRaw += `${hash}\u0000`;
		archiveBytes += bytes;
		archiveBlocks.push(Object.freeze({ id: a.id, hash, bytes }));
	}
	const historyFingerprints: CompiledHistoryBlockFingerprint[] =
		historyBlocks.map((h) => {
			const attSuffix =
				h.kind === "scene-anchor" ? "" : attachmentHashSuffix(h.attachments);
			const attBytes =
				h.kind === "scene-anchor" ? 0 : attachmentByteWeight(h.attachments);
			return Object.freeze({
				nodeId: h.nodeId,
				hash:
					h.kind === "scene-anchor"
						? hashDeterministicHex(
								`${h.kind}\u0000${h.sceneStartNodeId}\u0000${h.anchorHash}\u0000${h.role}\u0000${h.content}`,
								16,
							)
						: hashDeterministicHex(
								`${h.role}\u0000${h.content}${attSuffix}`,
								16,
							),
				bytes: utf8ByteLength(h.content) + attBytes,
			});
		});
	return Object.freeze({
		coldHash: hashDeterministicHex(coldRaw, 16),
		coldBytes,
		archiveHash: hashDeterministicHex(archiveRaw, 16),
		archiveBytes,
		archiveBlocks: Object.freeze(archiveBlocks),
		historyBlocks: Object.freeze(historyFingerprints),
	});
}

function sumZoneBytes(zones: CompiledPrefixZones): number {
	let total = zones.coldBytes + zones.archiveBytes;
	for (const h of zones.historyBlocks) total += h.bytes;
	return total;
}

/**
 * 与同分支上一助手轮次的 `CompiledPrefixZones` 逐区比对，计算：
 * - `stablePrefixBytes`：本轮从第 0 字节起未发生变更的最长前缀字节数；
 * - `prefixStabilityRate`：`stablePrefixBytes / previousPrefixBytes`（首轮为 null）；
 * - `prefixRebuildReason`：若存在重建，精确分类重建原因；无重建时为 null。
 */
export function comparePrefixStability(
	previous: CompiledPrefixZones | null | undefined,
	current: CompiledPrefixZones,
	degraded: boolean,
	breakFloor: number | null,
): PrefixStabilityComparison {
	if (previous === undefined || previous === null) {
		return {
			previousPrefixBytes: null,
			stablePrefixBytes: 0,
			prefixStabilityRate: null,
			prefixStable: !degraded,
			prefixRebuildReason: degraded ? "degraded_layout" : "initial",
		};
	}
	const previousPrefixBytes = sumZoneBytes(previous);
	const currentPrefixBytes = sumZoneBytes(current);
	if (previousPrefixBytes === 0) {
		return {
			previousPrefixBytes: 0,
			stablePrefixBytes: 0,
			prefixStabilityRate: currentPrefixBytes === 0 && !degraded ? 1 : null,
			prefixStable: currentPrefixBytes === 0 && !degraded,
			prefixRebuildReason: degraded
				? "degraded_layout"
				: currentPrefixBytes === 0
					? null
					: "initial",
		};
	}

	if (degraded && (breakFloor === null || breakFloor <= 1)) {
		return {
			previousPrefixBytes,
			stablePrefixBytes: 0,
			prefixStabilityRate: 0,
			prefixStable: false,
			prefixRebuildReason: "degraded_layout",
		};
	}
	if (current.coldHash !== previous.coldHash) {
		return {
			previousPrefixBytes,
			stablePrefixBytes: 0,
			prefixStabilityRate: 0,
			prefixStable: false,
			prefixRebuildReason: "cold_prefix_changed",
		};
	}

	let stableBytes = current.coldBytes;
	if (current.archiveHash !== previous.archiveHash) {
		const minArchives = Math.min(
			previous.archiveBlocks.length,
			current.archiveBlocks.length,
		);
		let matchedArchives = 0;
		for (let i = 0; i < minArchives; i += 1) {
			const prevA = previous.archiveBlocks[i];
			const currA = current.archiveBlocks[i];
			if (
				prevA !== undefined &&
				currA !== undefined &&
				prevA.id === currA.id &&
				prevA.hash === currA.hash
			) {
				stableBytes += currA.bytes;
				matchedArchives += 1;
			} else {
				break;
			}
		}
		const isRollAppend =
			current.archiveBlocks.length > previous.archiveBlocks.length &&
			matchedArchives === previous.archiveBlocks.length;
		return {
			previousPrefixBytes,
			stablePrefixBytes: Math.min(stableBytes, previousPrefixBytes),
			prefixStabilityRate: Math.min(
				1,
				Math.max(0, stableBytes / previousPrefixBytes),
			),
			prefixStable: false,
			prefixRebuildReason: isRollAppend
				? "chapter_archive_roll"
				: "chapter_archive_changed",
		};
	}

	stableBytes += current.archiveBytes;
	const minHistory = Math.min(
		previous.historyBlocks.length,
		current.historyBlocks.length,
	);
	let matchedHistory = 0;
	let brokeByDegraded = false;
	for (let i = 0; i < minHistory; i += 1) {
		if (degraded && breakFloor !== null && i + 1 >= breakFloor) {
			brokeByDegraded = true;
			break;
		}
		const prevH = previous.historyBlocks[i];
		const currH = current.historyBlocks[i];
		if (
			prevH !== undefined &&
			currH !== undefined &&
			prevH.nodeId === currH.nodeId &&
			prevH.hash === currH.hash
		) {
			stableBytes += currH.bytes;
			matchedHistory += 1;
		} else {
			break;
		}
	}

	let reason: PrefixRebuildReason | null = null;
	if (
		brokeByDegraded ||
		(degraded && matchedHistory < previous.historyBlocks.length)
	) {
		reason = "degraded_layout";
	} else if (matchedHistory < previous.historyBlocks.length) {
		const evictedFromFront =
			current.historyBlocks.length === 0 ||
			(previous.historyBlocks[0]?.nodeId !== undefined &&
				current.historyBlocks[0]?.nodeId !== previous.historyBlocks[0].nodeId);
		reason = evictedFromFront ? "history_evicted" : "history_mutated";
	} else if (degraded) {
		reason = "degraded_layout";
	}

	const clampedStable = Math.min(stableBytes, previousPrefixBytes);
	return {
		previousPrefixBytes,
		stablePrefixBytes: clampedStable,
		prefixStabilityRate: Math.min(
			1,
			Math.max(0, clampedStable / previousPrefixBytes),
		),
		prefixStable: !degraded && reason === null,
		prefixRebuildReason: reason,
	};
}

/** 计算 CompiledTurnIR 序列化前端的三级显式缓存断点（0-based 消息索引）。 */
export function resolveCacheBreakpoints(input: {
	readonly coldPrefixCount: number;
	readonly chapterArchiveCount: number;
	readonly historyBlockCount: number;
	readonly degraded: boolean;
	readonly breakFloor: number | null;
}): LlmCacheBreakpoints {
	const {
		coldPrefixCount,
		chapterArchiveCount,
		historyBlockCount,
		degraded,
		breakFloor,
	} = input;
	const coldBroken = degraded && (breakFloor === null || breakFloor <= 1);
	const bp1MessageIndex =
		coldPrefixCount > 0 && !coldBroken ? coldPrefixCount - 1 : null;
	const bp2MessageIndex =
		chapterArchiveCount > 0 && !coldBroken
			? coldPrefixCount + chapterArchiveCount - 1
			: null;
	let bp3MessageIndex: number | null = null;
	if (historyBlockCount > 0) {
		if (!degraded) {
			bp3MessageIndex =
				coldPrefixCount + chapterArchiveCount + historyBlockCount - 1;
		} else if (breakFloor !== null && breakFloor > 1) {
			const safeHistoryCount = Math.min(historyBlockCount, breakFloor - 1);
			if (safeHistoryCount > 0) {
				bp3MessageIndex =
					coldPrefixCount + chapterArchiveCount + safeHistoryCount - 1;
			}
		}
	}
	return Object.freeze({
		bp1MessageIndex,
		bp2MessageIndex,
		bp3MessageIndex,
	});
}

/** 确定性纯计算指纹（FNV-1a 双 32 位拼接为 16 位十六进制），零 I/O、零平台依赖。 */
export function fingerprintColdPrefix(
	coldPrefix: readonly CompiledPromptMessage[],
	chapterArchives: readonly CompiledChapterArchive[],
	historyBlocks: readonly CompiledHistoryBlock[],
): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b1;
	const feed = (text: string): void => {
		for (let i = 0; i < text.length; i += 1) {
			const code = text.charCodeAt(i);
			h1 ^= code;
			h1 = Math.imul(h1, 0x01000193);
			h2 ^= (code + i) & 0xffff;
			h2 = Math.imul(h2, 0x85ebca6b);
		}
		h1 ^= 0x1f;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= 0x1f;
		h2 = Math.imul(h2, 0x85ebca6b);
	};
	for (const m of coldPrefix) {
		feed("cold");
		feed(m.role);
		feed(m.content);
		if (m.attachments !== undefined && m.attachments.length > 0) {
			feed("attachments");
			for (const att of m.attachments) {
				feed(att.mediaId);
				feed(att.sha256);
			}
		}
	}
	for (const a of chapterArchives) {
		feed("archive");
		feed(a.id);
		feed(a.content);
	}
	for (const h of historyBlocks) {
		feed("history");
		if (h.kind === "scene-anchor") {
			feed(h.kind);
			feed(h.sceneStartNodeId);
			feed(h.anchorHash);
		}
		feed(h.nodeId);
		feed(h.role);
		feed(h.content);
		if (
			h.kind !== "scene-anchor" &&
			h.attachments !== undefined &&
			h.attachments.length > 0
		) {
			feed("attachments");
			for (const att of h.attachments) {
				feed(att.mediaId);
				feed(att.sha256);
			}
		}
	}
	return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/** 构造并深度冻结品牌化 CompiledTurnIR。 */
export function createCompiledTurnIR(
	input: CompiledTurnIRInput,
): CompiledTurnIR {
	const coldPrefix = Object.freeze(
		input.coldPrefix.map((m, i) => freezePromptMessage(m, `coldPrefix[${i}]`)),
	);
	const chapterArchives = Object.freeze(
		(input.chapterArchives ?? []).map((a) =>
			Object.freeze({
				id: a.id,
				startNodeId: a.startNodeId,
				endNodeId: a.endNodeId,
				...(a.ancestorPathHash === undefined
					? {}
					: { ancestorPathHash: a.ancestorPathHash }),
				content: a.content,
			}),
		),
	);
	const historyBlocks = Object.freeze(
		input.historyBlocks.map((h, i) => {
			if (!VALID_ROLES.has(h.role)) {
				throw new Error(
					`historyBlocks[${i}] 的消息角色不合法：${String(h.role)}`,
				);
			}
			if (h.kind === "scene-anchor") {
				if (h.role !== "system") {
					throw new Error(`historyBlocks[${i}] 的场锚点消息角色必须是 system`);
				}
				if (
					typeof h.sceneStartNodeId !== "string" ||
					h.sceneStartNodeId.length === 0
				) {
					throw new Error(
						`historyBlocks[${i}] 的 sceneStartNodeId 必须是非空字符串`,
					);
				}
				if (typeof h.anchorHash !== "string" || h.anchorHash.length === 0) {
					throw new Error(`historyBlocks[${i}] 的 anchorHash 必须是非空字符串`);
				}
				return Object.freeze({
					kind: "scene-anchor" as const,
					nodeId: h.nodeId,
					sceneStartNodeId: h.sceneStartNodeId,
					anchorHash: h.anchorHash,
					role: "system" as const,
					content: h.content,
					...(h.viewCacheKey === undefined
						? {}
						: { viewCacheKey: h.viewCacheKey }),
				});
			}
			const attachments = freezeAttachments(
				h.attachments,
				`historyBlocks[${i}]`,
			);
			return Object.freeze({
				...(h.kind === "floor" ? { kind: "floor" as const } : {}),
				nodeId: h.nodeId,
				role: h.role,
				content: h.content,
				...(attachments === undefined ? {} : { attachments }),
				...(h.viewCacheKey === undefined
					? {}
					: { viewCacheKey: h.viewCacheKey }),
			});
		}),
	);
	const hotSuffix = Object.freeze(
		input.hotSuffix.map((m, i) => freezePromptMessage(m, `hotSuffix[${i}]`)),
	);
	const contract =
		input.contract === undefined || input.contract === null
			? null
			: freezePromptMessage(input.contract, "contract");
	const assistantPrefill =
		input.assistantPrefill === undefined ||
		input.assistantPrefill === null ||
		input.assistantPrefill.length === 0
			? null
			: input.assistantPrefill;
	const degraded = input.cache?.degraded === true;
	const degradationReason = input.cache?.degradationReason ?? null;
	const breakFloor = input.cache?.breakFloor ?? null;
	const coldPrefixHash =
		input.cache?.coldPrefixHash ??
		fingerprintColdPrefix(coldPrefix, chapterArchives, historyBlocks);
	const prefixZones = computePrefixZones(
		coldPrefix,
		chapterArchives,
		historyBlocks,
	);
	const prefixBytes = sumZoneBytes(prefixZones);
	const breakpoints = resolveCacheBreakpoints({
		coldPrefixCount: coldPrefix.length,
		chapterArchiveCount: chapterArchives.length,
		historyBlockCount: historyBlocks.length,
		degraded,
		breakFloor,
	});
	const zoneTokens =
		input.cache?.zoneTokens === undefined
			? undefined
			: Object.freeze({ ...input.cache.zoneTokens });
	const cache: CompiledCacheMeta = Object.freeze({
		degraded,
		degradationReason,
		breakFloor,
		coldPrefixHash,
		breakpoints,
		prefixBytes,
		prefixZones,
		...(zoneTokens === undefined ? {} : { zoneTokens }),
	});
	const ir = {
		coldPrefix,
		chapterArchives,
		historyBlocks,
		hotSuffix,
		contract,
		assistantPrefill,
		cache,
	};
	Object.defineProperty(ir, COMPILED_TURN_IR_BRAND, {
		value: true,
		enumerable: false,
		writable: false,
		configurable: false,
	});
	return Object.freeze(ir) as CompiledTurnIR;
}

/** 校验对象是否为本内核铸造的 CompiledTurnIR。 */
export function isCompiledTurnIR(value: unknown): value is CompiledTurnIR {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { readonly [COMPILED_TURN_IR_BRAND]?: unknown })[
			COMPILED_TURN_IR_BRAND
		] === true
	);
}

/**
 * 将冻结的 CompiledTurnIR 确定性序列化为 LlmMessage[]：
 * 1. 冷前缀（coldPrefix → chapterArchives → historyBlocks）严格保序；
 * 2. 热尾缀保持有序多角色消息数组，contract 恒定插入在最后一条 user 消息之前；
 * 3. assistantPrefill 位于最后一条 user 消息之后，按渠道能力透传或回落。
 */
export function serializeCompiledTurnIR(
	ir: CompiledTurnIR,
	options: SerializeCompiledTurnOptions = {},
): readonly LlmMessage[] {
	if (!isCompiledTurnIR(ir)) {
		throw new Error("只能序列化由 createCompiledTurnIR 构造的 CompiledTurnIR");
	}
	const out: LlmMessage[] = [];
	const pushCompiled = (msg: {
		readonly role: LlmRole;
		readonly content: string;
		readonly attachments?: readonly CompiledAttachmentRef[];
	}): void => {
		out.push(
			msg.attachments !== undefined && msg.attachments.length > 0
				? { role: msg.role, content: msg.content, attachments: msg.attachments }
				: { role: msg.role, content: msg.content },
		);
	};
	for (const m of ir.coldPrefix) {
		pushCompiled(m);
	}
	for (const archive of ir.chapterArchives) {
		out.push({ role: "system", content: archive.content });
	}
	for (const block of ir.historyBlocks) {
		pushCompiled(
			block.kind === "scene-anchor"
				? { role: block.role, content: block.content }
				: block,
		);
	}
	let lastUserIdx = -1;
	for (let i = ir.hotSuffix.length - 1; i >= 0; i -= 1) {
		if (ir.hotSuffix[i]?.role === "user") {
			lastUserIdx = i;
			break;
		}
	}
	if (ir.contract === null) {
		for (const m of ir.hotSuffix) {
			pushCompiled(m);
		}
	} else if (lastUserIdx === -1) {
		for (const m of ir.hotSuffix) {
			pushCompiled(m);
		}
		pushCompiled(ir.contract);
	} else {
		for (let i = 0; i < ir.hotSuffix.length; i += 1) {
			if (i === lastUserIdx) {
				pushCompiled(ir.contract);
			}
			const m = ir.hotSuffix[i];
			if (m !== undefined) {
				pushCompiled(m);
			}
		}
	}
	if (ir.assistantPrefill !== null) {
		if (options.supportsPrefill !== false) {
			out.push({ role: "assistant", content: ir.assistantPrefill });
		} else if (options.prefillFallback === "nudge") {
			out.push({
				role: "system",
				content: `请直接以以下开头继续写作：\n${ir.assistantPrefill}`,
			});
		}
	}
	return Object.freeze(out);
}
