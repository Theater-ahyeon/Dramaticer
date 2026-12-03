import type { LlmMessage, LlmRole } from "./llm.js";

/** 品牌符号：防止组装器之外伪造或原地篡改 CompiledTurnIR（G4）。 */
export const COMPILED_TURN_IR_BRAND: unique symbol = Symbol(
	"Dramaticer.CompiledTurnIR",
);

/** 单条有序多角色提示词消息（不含工具消息）。 */
export interface CompiledPromptMessage {
	readonly role: LlmRole;
	readonly content: string;
}

/** 历史区的一条楼层派生视图块，按节点缓存并绑定视图缓存键（I8）。 */
export interface CompiledHistoryBlock {
	readonly nodeId: string;
	readonly role: LlmRole;
	readonly content: string;
	readonly viewCacheKey?: string;
}

/** 只追加的已定稿章摘要块，与冷前缀一起锁定缓存。 */
export interface CompiledChapterArchive {
	readonly id: string;
	readonly startNodeId: string;
	readonly endNodeId: string;
	readonly ancestorPathHash?: string;
	readonly content: string;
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
	};
}

export interface SerializeCompiledTurnOptions {
	/** 渠道是否支持尾预填充；false 时按 prefillFallback 处理。 */
	readonly supportsPrefill?: boolean;
	/** 渠道不支持预填充时的回落策略：omit（默认）或 nudge（转为 system 提示）。 */
	readonly prefillFallback?: "omit" | "nudge";
}

/** 原样模式显式终态序列化器：仅在故事开启原样模式时替代默认序列化，并强制标记降级。 */
export interface TransportRewriterResult {
	readonly messages: readonly LlmMessage[];
	readonly degraded: true;
	readonly degradationReason: string;
	readonly breakFloor: number | null;
}

export type TransportRewriter = (ir: CompiledTurnIR) => TransportRewriterResult;

const VALID_ROLES: ReadonlySet<string> = new Set([
	"system",
	"user",
	"assistant",
]);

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
	return Object.freeze({ role: message.role, content: message.content });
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
	}
	for (const a of chapterArchives) {
		feed("archive");
		feed(a.id);
		feed(a.content);
	}
	for (const h of historyBlocks) {
		feed("history");
		feed(h.nodeId);
		feed(h.role);
		feed(h.content);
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
			return Object.freeze({
				nodeId: h.nodeId,
				role: h.role,
				content: h.content,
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
	const coldPrefixHash =
		input.cache?.coldPrefixHash ??
		fingerprintColdPrefix(coldPrefix, chapterArchives, historyBlocks);
	const cache: CompiledCacheMeta = Object.freeze({
		degraded: input.cache?.degraded === true,
		degradationReason: input.cache?.degradationReason ?? null,
		breakFloor: input.cache?.breakFloor ?? null,
		coldPrefixHash,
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
	for (const m of ir.coldPrefix) {
		out.push({ role: m.role, content: m.content });
	}
	for (const archive of ir.chapterArchives) {
		out.push({ role: "system", content: archive.content });
	}
	for (const block of ir.historyBlocks) {
		out.push({ role: block.role, content: block.content });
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
			out.push({ role: m.role, content: m.content });
		}
	} else if (lastUserIdx === -1) {
		for (const m of ir.hotSuffix) {
			out.push({ role: m.role, content: m.content });
		}
		out.push({ role: ir.contract.role, content: ir.contract.content });
	} else {
		for (let i = 0; i < ir.hotSuffix.length; i += 1) {
			if (i === lastUserIdx) {
				out.push({ role: ir.contract.role, content: ir.contract.content });
			}
			const m = ir.hotSuffix[i];
			if (m !== undefined) {
				out.push({ role: m.role, content: m.content });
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
