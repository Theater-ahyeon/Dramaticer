/**
 * 零依赖中英文句/字级与段落级 Diff 工具（纯派生显示，不修改原文 I8）。
 * 供同楼候选对照（FloorSwipeControl）与助手待审阅面板（AssistantReviewPanel）共用。
 */

export type DiffOp = "equal" | "del" | "ins";

export interface DiffToken {
	readonly op: DiffOp;
	readonly text: string;
}

export type DiffBlock =
	| {
			readonly kind: "equal";
			readonly text: string;
	  }
	| {
			readonly kind: "del";
			readonly text: string;
	  }
	| {
			readonly kind: "ins";
			readonly text: string;
	  }
	| {
			readonly kind: "change";
			readonly before: string;
			readonly after: string;
			readonly tokens: readonly DiffToken[];
	  }
	| {
			readonly kind: "collapsed";
			readonly lines: readonly string[];
			readonly count: number;
	  };

export interface TextDiffStats {
	readonly addedChars: number;
	readonly removedChars: number;
	readonly changedLines: number;
	readonly unchangedLines: number;
}

export interface TextDiffResult {
	readonly blocks: readonly DiffBlock[];
	readonly stats: TextDiffStats;
	readonly hasChanges: boolean;
	readonly collapsedLineCount: number;
}

export interface TextDiffOptions {
	/** 是否折叠远离变更处的连续未改动段落/行。默认 true。 */
	readonly collapseUnchanged?: boolean;
	/** 变更前后各保留多少段未改动上下文。默认 1。 */
	readonly contextLines?: number;
	/** 至少连续多少段未改动行才折叠（避免 1 行被 1 行折叠条替换）。默认 2。 */
	readonly minCollapseLines?: number;
}

const MAX_LCS_CELLS = 1_200_000;
const UNIT_RE = /[A-Za-z0-9_]+|[ \t]+|\r?\n|[\s\S]/gu;
const CLAUSE_RE = /[^，。！？；：,.!?;:\n]+[，。！？；：,.!?;:\n]*/gu;

/** 切分为英文词 / 空白 / 单个中文或标点（完整保留 Unicode 代理对）。 */
export function tokenizeDiffUnits(text: string): string[] {
	if (text.length === 0) return [];
	return text.match(UNIT_RE) ?? [];
}

function mergeTokens(tokens: readonly DiffToken[]): DiffToken[] {
	const merged: DiffToken[] = [];
	for (const token of tokens) {
		if (token.text.length === 0) continue;
		const last = merged[merged.length - 1];
		if (last !== undefined && last.op === token.op) {
			merged[merged.length - 1] = { op: last.op, text: last.text + token.text };
		} else {
			merged.push(token);
		}
	}
	return merged;
}

/** 通用序列 LCS 差异，先 O(N) 裁剪公共前后缀，超大图自动降级避免主线程阻塞。 */
function diffSequence(
	before: readonly string[],
	after: readonly string[],
): { readonly op: DiffOp; readonly item: string }[] {
	let start = 0;
	const minLen = Math.min(before.length, after.length);
	while (start < minLen && before[start] === after[start]) {
		start += 1;
	}
	let endA = before.length;
	let endB = after.length;
	while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) {
		endA -= 1;
		endB -= 1;
	}

	const prefix: { readonly op: DiffOp; readonly item: string }[] = [];
	for (let i = 0; i < start; i += 1) {
		prefix.push({ op: "equal", item: before[i] as string });
	}
	const suffix: { readonly op: DiffOp; readonly item: string }[] = [];
	for (let i = endA; i < before.length; i += 1) {
		suffix.push({ op: "equal", item: before[i] as string });
	}

	const midA = before.slice(start, endA);
	const midB = after.slice(start, endB);
	if (midA.length === 0 && midB.length === 0) {
		return prefix.concat(suffix);
	}
	if (midA.length === 0) {
		return prefix
			.concat(midB.map((item) => ({ op: "ins" as const, item })))
			.concat(suffix);
	}
	if (midB.length === 0) {
		return prefix
			.concat(midA.map((item) => ({ op: "del" as const, item })))
			.concat(suffix);
	}

	const m = midA.length;
	const n = midB.length;
	if (m * n > MAX_LCS_CELLS) {
		return prefix
			.concat(midA.map((item) => ({ op: "del" as const, item })))
			.concat(midB.map((item) => ({ op: "ins" as const, item })))
			.concat(suffix);
	}

	const stride = n + 1;
	const dp = new Uint32Array((m + 1) * stride);
	for (let i = m - 1; i >= 0; i -= 1) {
		const row = i * stride;
		const nextRow = (i + 1) * stride;
		const aItem = midA[i];
		for (let j = n - 1; j >= 0; j -= 1) {
			if (aItem === midB[j]) {
				dp[row + j] = (dp[nextRow + j + 1] ?? 0) + 1;
			} else {
				const down = dp[nextRow + j] ?? 0;
				const right = dp[row + j + 1] ?? 0;
				dp[row + j] = down >= right ? down : right;
			}
		}
	}

	const middle: { readonly op: DiffOp; readonly item: string }[] = [];
	let i = 0;
	let j = 0;
	while (i < m && j < n) {
		if (midA[i] === midB[j]) {
			middle.push({ op: "equal", item: midA[i] as string });
			i += 1;
			j += 1;
		} else if (
			(dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + j + 1] ?? 0)
		) {
			middle.push({ op: "del", item: midA[i] as string });
			i += 1;
		} else {
			middle.push({ op: "ins", item: midB[j] as string });
			j += 1;
		}
	}
	while (i < m) {
		middle.push({ op: "del", item: midA[i] as string });
		i += 1;
	}
	while (j < n) {
		middle.push({ op: "ins", item: midB[j] as string });
		j += 1;
	}

	return prefix.concat(middle, suffix);
}

/**
 * 中英文词/字级 Diff：
 * - 中等长度直接跑精确词/字 LCS；
 * - 超长段落先按中英文标点分句对齐，再在变更分句内跑字级 LCS，兼顾精度与瞬时响应。
 */
export function diffTokens(before: string, after: string): DiffToken[] {
	if (before === after) {
		return before.length === 0 ? [] : [{ op: "equal", text: before }];
	}
	if (before.length === 0) return [{ op: "ins", text: after }];
	if (after.length === 0) return [{ op: "del", text: before }];

	const unitsA = tokenizeDiffUnits(before);
	const unitsB = tokenizeDiffUnits(after);
	if (unitsA.length * unitsB.length <= MAX_LCS_CELLS) {
		return mergeTokens(
			diffSequence(unitsA, unitsB).map((step) => ({
				op: step.op,
				text: step.item,
			})),
		);
	}

	const clausesA = before.match(CLAUSE_RE) ?? [before];
	const clausesB = after.match(CLAUSE_RE) ?? [after];
	const clauseSteps = diffSequence(clausesA, clausesB);
	const out: DiffToken[] = [];
	let idx = 0;
	while (idx < clauseSteps.length) {
		const step = clauseSteps[idx];
		if (step === undefined) break;
		if (step.op === "equal") {
			out.push({ op: "equal", text: step.item });
			idx += 1;
			continue;
		}
		const delBuf: string[] = [];
		const insBuf: string[] = [];
		while (idx < clauseSteps.length && clauseSteps[idx]?.op !== "equal") {
			const cur = clauseSteps[idx];
			if (cur?.op === "del") delBuf.push(cur.item);
			else if (cur?.op === "ins") insBuf.push(cur.item);
			idx += 1;
		}
		const delText = delBuf.join("");
		const insText = insBuf.join("");
		const subA = tokenizeDiffUnits(delText);
		const subB = tokenizeDiffUnits(insText);
		if (
			subA.length > 0 &&
			subB.length > 0 &&
			subA.length * subB.length <= MAX_LCS_CELLS
		) {
			for (const sub of diffSequence(subA, subB)) {
				out.push({ op: sub.op, text: sub.item });
			}
		} else {
			if (delText.length > 0) out.push({ op: "del", text: delText });
			if (insText.length > 0) out.push({ op: "ins", text: insText });
		}
	}
	return mergeTokens(out);
}

function normalizeNewlines(text: string): string {
	return text.replace(/\r\n?/g, "\n");
}

function countDiffChars(tokens: readonly DiffToken[]): {
	readonly added: number;
	readonly removed: number;
} {
	let added = 0;
	let removed = 0;
	for (const token of tokens) {
		if (token.op === "ins") added += token.text.length;
		else if (token.op === "del") removed += token.text.length;
	}
	return { added, removed };
}

/**
 * 段落/行级 + 行内词/字级 Diff，并按需折叠远离改动处的未改动段落。
 */
export function computeTextDiff(
	before: string,
	after: string,
	options: TextDiffOptions = {},
): TextDiffResult {
	const collapseUnchanged = options.collapseUnchanged ?? true;
	const contextLines = Math.max(0, options.contextLines ?? 1);
	const minCollapseLines = Math.max(2, options.minCollapseLines ?? 2);

	const normBefore = normalizeNewlines(before);
	const normAfter = normalizeNewlines(after);

	if (normBefore === normAfter) {
		const lines = normBefore.length === 0 ? [] : normBefore.split("\n");
		return {
			blocks: lines.map((text) => ({ kind: "equal" as const, text })),
			stats: {
				addedChars: 0,
				removedChars: 0,
				changedLines: 0,
				unchangedLines: lines.length,
			},
			hasChanges: false,
			collapsedLineCount: 0,
		};
	}

	const linesA = normBefore.length === 0 ? [] : normBefore.split("\n");
	const linesB = normAfter.length === 0 ? [] : normAfter.split("\n");
	const lineSteps = diffSequence(linesA, linesB);

	const rawBlocks: Exclude<DiffBlock, { readonly kind: "collapsed" }>[] = [];
	let addedChars = 0;
	let removedChars = 0;
	let changedLines = 0;
	let unchangedLines = 0;

	let idx = 0;
	while (idx < lineSteps.length) {
		const step = lineSteps[idx];
		if (step === undefined) break;
		if (step.op === "equal") {
			rawBlocks.push({ kind: "equal", text: step.item });
			unchangedLines += 1;
			idx += 1;
			continue;
		}

		const dels: string[] = [];
		const inss: string[] = [];
		while (idx < lineSteps.length && lineSteps[idx]?.op !== "equal") {
			const cur = lineSteps[idx];
			if (cur?.op === "del") dels.push(cur.item);
			else if (cur?.op === "ins") inss.push(cur.item);
			idx += 1;
		}

		const paired = Math.min(dels.length, inss.length);
		for (let p = 0; p < paired; p += 1) {
			const oldLine = dels[p] as string;
			const newLine = inss[p] as string;
			const tokens = diffTokens(oldLine, newLine);
			const counts = countDiffChars(tokens);
			addedChars += counts.added;
			removedChars += counts.removed;
			changedLines += 1;
			rawBlocks.push({
				kind: "change",
				before: oldLine,
				after: newLine,
				tokens,
			});
		}
		for (let p = paired; p < dels.length; p += 1) {
			const oldLine = dels[p] as string;
			removedChars += oldLine.length;
			changedLines += 1;
			rawBlocks.push({ kind: "del", text: oldLine });
		}
		for (let p = paired; p < inss.length; p += 1) {
			const newLine = inss[p] as string;
			addedChars += newLine.length;
			changedLines += 1;
			rawBlocks.push({ kind: "ins", text: newLine });
		}
	}

	const stats: TextDiffStats = {
		addedChars,
		removedChars,
		changedLines,
		unchangedLines,
	};

	if (!collapseUnchanged) {
		return {
			blocks: rawBlocks,
			stats,
			hasChanges: changedLines > 0,
			collapsedLineCount: 0,
		};
	}

	// 计算每个未改动行到最近变更行的距离，远离变更处的连续未改动段折叠起来。
	const keep = new Uint8Array(rawBlocks.length);
	for (let i = 0; i < rawBlocks.length; i += 1) {
		if (rawBlocks[i]?.kind !== "equal") {
			const from = Math.max(0, i - contextLines);
			const to = Math.min(rawBlocks.length - 1, i + contextLines);
			for (let k = from; k <= to; k += 1) {
				keep[k] = 1;
			}
		}
	}

	const finalBlocks: DiffBlock[] = [];
	let collapsedLineCount = 0;
	let cursor = 0;
	while (cursor < rawBlocks.length) {
		const block = rawBlocks[cursor];
		if (block === undefined) break;
		if (block.kind !== "equal" || keep[cursor] === 1) {
			finalBlocks.push(block);
			cursor += 1;
			continue;
		}
		const run: string[] = [];
		while (
			cursor < rawBlocks.length &&
			rawBlocks[cursor]?.kind === "equal" &&
			keep[cursor] === 0
		) {
			const equalBlock = rawBlocks[cursor];
			if (equalBlock?.kind === "equal") run.push(equalBlock.text);
			cursor += 1;
		}
		if (run.length >= minCollapseLines) {
			finalBlocks.push({
				kind: "collapsed",
				lines: run,
				count: run.length,
			});
			collapsedLineCount += run.length;
		} else {
			for (const line of run) {
				finalBlocks.push({ kind: "equal", text: line });
			}
		}
	}

	return {
		blocks: finalBlocks,
		stats,
		hasChanges: changedLines > 0,
		collapsedLineCount,
	};
}
