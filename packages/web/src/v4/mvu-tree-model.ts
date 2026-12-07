import type { StateItem } from "./memory-types";

type ScalarKind = "boolean" | "number" | "string" | "null";
export type MvuValueKind = ScalarKind | "array" | "object";
export interface MvuFloorDiffInfo {
	readonly floorNo: number;
	readonly isNew: boolean;
	readonly previousValue: unknown;
}
export interface MvuNestedEntry {
	readonly key: string;
	readonly value: unknown;
	readonly children: readonly MvuNestedEntry[];
}
export interface MvuTreeLeaf {
	readonly kind: "leaf";
	readonly id: string;
	readonly key: string;
	readonly fullPath: string;
	readonly item: StateItem;
	readonly valueKind: MvuValueKind;
	readonly diff: MvuFloorDiffInfo | null;
}
export interface MvuTreeCounts {
	readonly leafCount: number;
	readonly lockedCount: number;
	readonly updatedCount: number;
}
export interface MvuTreeBranch extends MvuTreeCounts {
	readonly kind: "branch";
	readonly id: string;
	readonly key: string;
	readonly fullPath: string;
	readonly children: readonly MvuTreeNode[];
}
export type MvuTreeNode = MvuTreeBranch | MvuTreeLeaf;
export interface MvuTreeResult extends MvuTreeCounts {
	readonly nodes: readonly MvuTreeNode[];
	readonly currentFloorNo: number | null;
	readonly branchIds: readonly string[];
}
export type MvuEditValidationResult =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly error: string };

const NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const isRec = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const cmpSeg = (a: string, b: string) =>
	a.localeCompare(b, "zh-CN", { numeric: true }) || (a < b ? -1 : +(a > b));
const toJson = (v: unknown) => {
	try {
		return JSON.stringify(v) ?? String(v);
	} catch {
		return String(v);
	}
};
const normSegs = (path: readonly string[]) => {
	const raw = path[0] === "mvu" ? path.slice(1) : path;
	const segs = raw.flatMap((s) => s.split(".").filter(Boolean));
	return segs.length ? segs : ["(未命名)"];
};

export const isMvuStateItem = (item: StateItem) =>
	item.path[0] === "mvu" && item.path.length >= 2;
export const hasMvuStateItems = (items: readonly StateItem[]) =>
	items.some(isMvuStateItem);

export function detectMvuValueKind(v: unknown): MvuValueKind {
	const t = typeof v;
	if (t === "boolean" || t === "number" || t === "string") return t;
	return v == null ? "null" : Array.isArray(v) ? "array" : "object";
}

export function expandNestedValue(
	v: unknown,
	max = 10,
	d = 0,
): MvuNestedEntry[] {
	if (d >= max || !v || typeof v !== "object") return [];
	const rec = v as Record<string, unknown>;
	const entries: [string, unknown][] = Array.isArray(v)
		? v.map((x, i) => [`[${i}]`, x])
		: Object.keys(v)
				.sort(cmpSeg)
				.map((k) => [k, rec[k]]);
	return entries.map(([key, value]) => ({
		key,
		value,
		children: expandNestedValue(value, max, d + 1),
	}));
}

export function formatMvuCompactValue(v: unknown, maxLen = 72): string {
	if (v == null) return "null";
	if (typeof v === "boolean" || typeof v === "number") return String(v);
	if (Array.isArray(v)) return `[${v.length} 项]`;
	if (isRec(v)) return `{${Object.keys(v).length} 键}`;
	const t = typeof v === "string" ? v : toJson(v);
	return t.length > maxLen ? `${t.slice(0, maxLen)}…` : t;
}

const ok = (value: unknown): MvuEditValidationResult => ({ ok: true, value });
const no = (error: string): MvuEditValidationResult => ({ ok: false, error });

export function validateMvuEditValue(
	kind: MvuValueKind,
	raw: unknown,
): MvuEditValidationResult {
	const s = typeof raw === "string" ? raw.trim() : "";
	if (kind === "boolean") {
		if (typeof raw === "boolean") return ok(raw);
		const low = s.toLowerCase();
		if (low === "true" || low === "是") return ok(true);
		if (low === "false" || low === "否") return ok(false);
		return no("布尔值只能为 true 或 false");
	}
	if (kind === "number") {
		const n =
			typeof raw === "number" ? raw : NUM_RE.test(s) ? Number(s) : Number.NaN;
		return Number.isFinite(n)
			? ok(n)
			: no("请输入有限数值（不支持 NaN 或 Infinity）");
	}
	if (kind === "string")
		return typeof raw === "string" ? ok(raw) : no("请输入文本内容");
	if (!s) return no("请输入合法的 JSON 值");
	let parsed: unknown;
	try {
		parsed = JSON.parse(s, (k, val) => {
			if (k === "__proto__") throw new RangeError("proto");
			return val;
		});
	} catch (err) {
		return no(
			err instanceof RangeError
				? "JSON 不能包含 __proto__"
				: "JSON 格式无效，请检查引号、括号与逗号",
		);
	}
	if (kind === "array" && !Array.isArray(parsed)) return no("请输入 JSON 数组");
	if (kind === "object" && !isRec(parsed)) return no("请输入 JSON 对象");
	return ok(parsed);
}

function summarize(nodes: readonly MvuTreeNode[]): MvuTreeCounts {
	let [leafCount, lockedCount, updatedCount] = [0, 0, 0];
	for (const n of nodes) {
		leafCount += n.kind === "leaf" ? 1 : n.leafCount;
		lockedCount += n.kind === "leaf" ? +n.item.locked : n.lockedCount;
		updatedCount += n.kind === "leaf" ? +(n.diff !== null) : n.updatedCount;
	}
	return { leafCount, lockedCount, updatedCount };
}

const sortNodes = (nodes: readonly MvuTreeNode[]) =>
	[...nodes].sort(
		(a, b) =>
			+(a.kind === "leaf") - +(b.kind === "leaf") ||
			cmpSeg(a.key, b.key) ||
			a.id.localeCompare(b.id),
	);

const collectBranchIds = (ns: readonly MvuTreeNode[]): string[] =>
	ns.flatMap((n) =>
		n.kind === "branch" ? [n.id, ...collectBranchIds(n.children)] : [],
	);

type Bucket = { ch: Map<string, Bucket>; lv: StateItem[] };
type DiffHint = {
	readonly path: readonly string[];
	readonly previousValue?: unknown;
};
const nidOf = (it: StateItem) => {
	const id = (it as { readonly nodeId?: unknown }).nodeId;
	return typeof id === "string" && id ? id : null;
};

export function buildMvuTree(
	items: readonly StateItem[],
	opts: {
		readonly headNodeId?: string | null;
		readonly currentFloorNo?: number | null;
		readonly floorDiffs?: readonly DiffHint[];
	} = {},
): MvuTreeResult {
	const mvu = items.filter(isMvuStateItem);
	const maxF = items.reduce((m, it) => Math.max(m, it.floorNo), 0);
	const floorNo = opts.currentFloorNo ?? (maxF || null);
	const useNid =
		Boolean(opts.headNodeId) && mvu.some((it) => nidOf(it) !== null);
	const diffMap = opts.floorDiffs ? new Map<string, DiffHint>() : null;
	for (const d of opts.floorDiffs ?? []) {
		diffMap?.set(JSON.stringify(d.path), d);
		diffMap?.set(`mvu.${normSegs(d.path).join(".")}`, d);
	}
	const root: Bucket = { ch: new Map(), lv: [] };
	for (const item of mvu) {
		let cur = root;
		for (const seg of normSegs(item.path)) {
			if (!cur.ch.has(seg)) cur.ch.set(seg, { ch: new Map(), lv: [] });
			cur = cur.ch.get(seg) as Bucket;
		}
		cur.lv.push(item);
	}
	const mkDiff = (it: StateItem, fp: string): MvuFloorDiffInfo | null => {
		const hit = diffMap?.get(JSON.stringify(it.path)) ?? diffMap?.get(fp);
		const onFloor = useNid
			? nidOf(it) === opts.headNodeId
			: floorNo !== null && floorNo > 0 && it.floorNo === floorNo;
		if (diffMap ? !hit : !onFloor) return null;
		const hasHint = hit?.previousValue !== undefined;
		const isNew = !hasHint && it.history.length < 2;
		const cur = toJson(it.value);
		const prev =
			hasHint || isNew
				? hit?.previousValue
				: (
						[...it.history.slice(0, -1)]
							.reverse()
							.find((e) => e.floorNo < it.floorNo || toJson(e.value) !== cur) ??
						it.history.at(-2)
					)?.value;
		return { floorNo: it.floorNo, isNew, previousValue: prev };
	};
	const mkLeaf = (it: StateItem, key: string, fp: string): MvuTreeLeaf => ({
		kind: "leaf",
		id: `leaf:${it.target}`,
		key,
		fullPath: fp,
		item: it,
		valueKind: detectMvuValueKind(it.value),
		diff: mkDiff(it, fp),
	});
	const fin = (key: string, b: Bucket, prefix: string): MvuTreeNode => {
		const fullPath = `${prefix}.${key}`;
		if (!b.ch.size && b.lv.length === 1 && b.lv[0])
			return mkLeaf(b.lv[0], key, fullPath);
		const children = sortNodes([
			...b.lv.map((it) => mkLeaf(it, "(当前值)", fullPath)),
			...[...b.ch.entries()].map(([k, c]) => fin(k, c, fullPath)),
		]);
		return {
			kind: "branch",
			id: `branch:${fullPath}`,
			key,
			fullPath,
			children,
			...summarize(children),
		};
	};
	const nodes = sortNodes(
		[...root.ch.entries()].map(([k, c]) => fin(k, c, "mvu")),
	);
	const branchIds = collectBranchIds(nodes);
	return { nodes, ...summarize(nodes), currentFloorNo: floorNo, branchIds };
}

export function filterMvuTree(tree: MvuTreeResult, query: string) {
	const needle = query.trim().toLowerCase();
	const autoExpandedIds = new Set<string>();
	const { nodes: rootNodes, leafCount: matchedLeaves } = tree;
	if (!needle) return { nodes: rootNodes, matchedLeaves, autoExpandedIds };
	const hit = (l: MvuTreeLeaf) => {
		const prev = l.diff && !l.diff.isNew ? toJson(l.diff.previousValue) : "";
		return `${l.fullPath} ${l.item.path.join(".")} ${toJson(l.item.value)} ${prev}`
			.toLowerCase()
			.includes(needle);
	};
	const prune = (nodes: readonly MvuTreeNode[]): MvuTreeNode[] =>
		nodes.flatMap<MvuTreeNode>((n) => {
			if (n.kind === "leaf") return hit(n) ? [n] : [];
			const children = prune(n.children);
			if (!children.length) return [];
			autoExpandedIds.add(n.id);
			return [{ ...n, children, ...summarize(children) }];
		});
	const nodes = prune(tree.nodes);
	return { nodes, matchedLeaves: summarize(nodes).leafCount, autoExpandedIds };
}

export const collectSubtreeLeaves = (node: MvuTreeNode): MvuTreeLeaf[] =>
	node.kind === "leaf" ? [node] : node.children.flatMap(collectSubtreeLeaves);

export function summarizeSubtreeLock(node: MvuTreeBranch) {
	const all = collectSubtreeLeaves(node);
	const lockedLeaves = all.filter((l) => l.item.locked);
	const unlockedLeaves = all.filter((l) => !l.item.locked);
	const lock = unlockedLeaves.length > 0;
	const nextAction: "lock" | "unlock" = lock ? "lock" : "unlock";
	const targetLeaves = lock ? unlockedLeaves : lockedLeaves;
	return { lockedLeaves, unlockedLeaves, nextAction, targetLeaves };
}
