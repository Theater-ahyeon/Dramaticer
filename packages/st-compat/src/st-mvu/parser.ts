import { type JsonValue, isJsonObject } from "@dramaticer/core";
import { parseLegacyMvuV1Calls } from "./legacy-v1.js";

export const MVU_PATCH_OPS = [
	"replace",
	"delta",
	"insert",
	"add",
	"remove",
	"move",
	"copy",
	"test",
] as const;

export type MvuPatchOp = (typeof MVU_PATCH_OPS)[number];

export interface MvuPatchOperation {
	readonly op: MvuPatchOp;
	readonly path: string;
	readonly from?: string;
	readonly value?: JsonValue;
}

export interface MvuParsedUpdate {
	readonly analysis: string | null;
	readonly operations: readonly MvuPatchOperation[];
	readonly issues: readonly string[];
}

/** 从消息里取出所有 `<UpdateVariable>` 块里的 JSONPatch 及旧版 MVU v1 表达式（`_.set`/`_.add`/`_.assign`/`_.remove`）。 */
export function parseMvuUpdate(text: string): MvuParsedUpdate {
	const blocks = [
		...text.matchAll(/<UpdateVariable>([\s\S]*?)<\/UpdateVariable>/gi),
	];
	if (blocks.length === 0) {
		return {
			analysis: null,
			operations: [],
			issues: ["没有找到 <UpdateVariable> 块"],
		};
	}
	const first = blocks[0]?.[1] ?? "";
	const analysis = readAnalysis(first);
	const operations: MvuPatchOperation[] = [];
	const issues: string[] = [];
	for (const [blockIndex, block] of blocks.entries()) {
		const label = `第 ${blockIndex + 1} 个 <UpdateVariable>`;
		const rawBlock = block[1] ?? "";
		const patches = [
			...rawBlock.matchAll(/<JSONPatch>([\s\S]*?)<\/JSONPatch>/gi),
		];
		for (const [patchIndex, patch] of patches.entries()) {
			issues.push(
				...readPatchOperations(
					patch[1] ?? "",
					`${label} 第 ${patchIndex + 1} 个 <JSONPatch>`,
					operations,
				),
			);
		}
		const withoutNonLegacy = rawBlock
			.replace(/<Analysis>[\s\S]*?<\/Analysis>/gi, "")
			.replace(/<JSONPatch>[\s\S]*?<\/JSONPatch>/gi, "");
		const legacy = parseLegacyMvuV1Calls(withoutNonLegacy, label);
		operations.push(...legacy.operations);
		issues.push(...legacy.issues);
		if (patches.length === 0 && legacy.foundCalls === 0) {
			issues.push(`${label} 缺少 <JSONPatch> 段`);
		}
	}
	return { analysis, operations, issues };
}

function readAnalysis(block: string): string | null {
	const match = /<Analysis>([\s\S]*?)<\/Analysis>/i.exec(block);
	const content = match?.[1]?.trim() ?? "";
	return content.length > 0 ? content : null;
}

function readPatchOperations(
	content: string,
	label: string,
	operations: MvuPatchOperation[],
): string[] {
	const issues: string[] = [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripCodeFence(content));
	} catch (error) {
		return [
			`${label} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
		];
	}
	if (!Array.isArray(parsed)) {
		return [`${label} 必须是操作数组`];
	}
	for (const [index, item] of parsed.entries()) {
		const itemLabel = `${label} 第 ${index + 1} 条操作`;
		if (!isJsonObject(item)) {
			issues.push(`${itemLabel} 必须是对象`);
			continue;
		}
		const op = item.op;
		if (typeof op !== "string" || !isMvuPatchOp(op)) {
			issues.push(`${itemLabel} 的操作 ${String(op)} 不受支持`);
			continue;
		}
		const path = item.path;
		if (typeof path !== "string" || !path.startsWith("/")) {
			issues.push(`${itemLabel} 的 path 必须是以 / 开头的字符串`);
			continue;
		}
		if (op === "move" || op === "copy") {
			const from = item.from;
			if (typeof from !== "string" || !from.startsWith("/")) {
				issues.push(`${itemLabel} 的 from 必须是以 / 开头的字符串`);
				continue;
			}
			operations.push({ op, path, from });
			continue;
		}
		if (op !== "remove" && !Object.hasOwn(item, "value")) {
			issues.push(`${itemLabel} 缺少 value`);
			continue;
		}
		operations.push(
			Object.hasOwn(item, "value")
				? { op, path, value: item.value as JsonValue }
				: { op, path },
		);
	}
	return issues;
}

function isMvuPatchOp(value: string): value is MvuPatchOp {
	return (MVU_PATCH_OPS as readonly string[]).includes(value);
}

function stripCodeFence(content: string): string {
	const trimmed = content.trim();
	const fenced = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$/.exec(trimmed);
	return fenced?.[1]?.trim() ?? trimmed;
}
