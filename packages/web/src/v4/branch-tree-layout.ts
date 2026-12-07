import type {
	BranchCompareView,
	BranchStateDiffKind,
	StoryCheckpointView,
} from "@dramaticer/protocol";
import type { BranchTreeRow } from "./branch-tree";

/** 大树窗口化阈值：展开行超过该数量时围绕当前焦点仅渲染固定窗口。 */
export const BRANCH_TREE_WINDOW_LIMIT = 160;
/** 窗口围绕焦点向上偏移的半窗行数（保证默认窗口总行数恒 ≤ 160）。 */
export const BRANCH_TREE_WINDOW_HALF = 80;
/** 每次点击「展开上方 / 下方」增量展开的行数。 */
export const BRANCH_TREE_EXPAND_STEP = 80;

export const MAX_RAIL_LANE = 6;
export const RAIL_LANE_GAP = 14;
export const RAIL_PAD_X = 9;
export const RAIL_NODE_CY = 22;
export const RAIL_TOP_Y = -6;

export const BRANCH_ROLE_LABEL: Readonly<Record<string, string>> = {
	user: "你",
	assistant: "故事",
	system: "开场",
};

const NAMESPACE_LABEL: Readonly<Record<string, string>> = {
	character: "人物",
	relation: "关系",
	item: "物品",
	scene: "场景",
	time: "时间",
	clue: "伏笔",
	knowledge: "知情",
	userWill: "偏好",
	rule: "规则",
	mvu: "MVU",
};

export interface RailContinuationLane {
	readonly lane: number;
	readonly active: boolean;
}

export interface BranchRailLine {
	readonly key: string;
	readonly x: number;
	readonly y1: number | string;
	readonly y2: number | string;
	readonly active: boolean;
}

export interface BranchRailInfo {
	readonly lane: number;
	readonly parentLane: number | null;
	readonly width: number;
	readonly hasTopLine: boolean;
	readonly hasBottomLine: boolean;
	readonly isElbow: boolean;
	readonly isActiveTop: boolean;
	readonly isActiveBottom: boolean;
	readonly continuationLanes: readonly RailContinuationLane[];
}

export interface BranchTreeWindowOptions {
	readonly showAll?: boolean;
	readonly extraAbove?: number;
	readonly extraBelow?: number;
}

export interface BranchTreeWindow {
	readonly total: number;
	readonly start: number;
	readonly end: number;
	readonly hiddenAbove: number;
	readonly hiddenBelow: number;
	readonly windowed: boolean;
	readonly focusIndex: number;
}

export interface BranchFilterOptions {
	readonly onlyKeyNodes: boolean;
	readonly onlyCheckpoints: boolean;
	readonly query: string;
	readonly checkpoints: Readonly<Record<string, StoryCheckpointView>>;
}

export type BranchDiffFilterKind = "all" | BranchStateDiffKind;

export interface BranchCompareStateRow {
	readonly key: string;
	readonly path: readonly string[];
	readonly kind: BranchStateDiffKind | "unchanged";
	readonly leftValue?: unknown;
	readonly rightValue?: unknown;
}

export function railLaneX(lane: number): number {
	return (
		RAIL_PAD_X + Math.min(Math.max(lane, 0), MAX_RAIL_LANE) * RAIL_LANE_GAP
	);
}

/** 按筛选开关与关键字过滤分支树拓扑行。 */
export function filterBranchTreeRows(
	rows: readonly BranchTreeRow[],
	options: BranchFilterOptions,
): readonly BranchTreeRow[] {
	const { onlyKeyNodes, onlyCheckpoints, query, checkpoints } = options;
	const needle = query.trim().toLowerCase();
	const byToggle = onlyCheckpoints
		? rows.filter((row) => checkpoints[row.node.id] !== undefined)
		: onlyKeyNodes
			? rows.filter(
					(row) =>
						row.isHead ||
						row.isFork ||
						row.isLeaf ||
						row.isBranchStart ||
						row.siblingCount > 1 ||
						checkpoints[row.node.id] !== undefined,
				)
			: rows;
	if (needle === "") return byToggle;
	return byToggle.filter((row) => {
		const cp = checkpoints[row.node.id];
		return (
			`#${row.floorNo}`.includes(needle) ||
			`第${row.floorNo}楼`.includes(needle) ||
			String(row.floorNo) === needle ||
			row.node.preview.toLowerCase().includes(needle) ||
			Boolean(cp?.label.toLowerCase().includes(needle))
		);
	});
}

/** 计算全量 DFS 拓扑中每行的 SVG 分叉轨线几何（O(N)，适用于千节点树）。 */
export function buildBranchRailMap(
	rows: readonly BranchTreeRow[],
): ReadonlyMap<string, BranchRailInfo> {
	const result = new Map<string, BranchRailInfo>();
	if (rows.length === 0) return result;

	const maxLane = rows.reduce(
		(acc, row) => Math.max(acc, Math.min(row.branchDepth, MAX_RAIL_LANE)),
		0,
	);
	const railWidth = RAIL_PAD_X * 2 + maxLane * RAIL_LANE_GAP;
	const activeIds = new Set<string>();
	const laneByNodeId = new Map<string, number>();
	const remainingByParent = new Map<string, number>();
	let rootCount = 0;
	let activeRootId: string | null = null;

	for (const row of rows) {
		const lane = Math.min(row.branchDepth, MAX_RAIL_LANE);
		laneByNodeId.set(row.node.id, lane);
		if (row.isActivePath) activeIds.add(row.node.id);
		if (row.node.parentId === null) {
			rootCount += 1;
			if (row.isActivePath) activeRootId = row.node.id;
		}
		if (row.node.childIds.length > 0) {
			remainingByParent.set(row.node.id, row.node.childIds.length);
		}
	}

	const ROOT_KEY = "__ROOT__";
	const openForks: {
		readonly id: string;
		readonly lane: number;
		activeChildId: string | null;
	}[] = [];
	if (rootCount > 1) {
		remainingByParent.set(ROOT_KEY, rootCount);
		openForks.push({ id: ROOT_KEY, lane: 0, activeChildId: activeRootId });
	}

	for (const row of rows) {
		const lane = laneByNodeId.get(row.node.id) ?? 0;
		const parentKey = row.node.parentId ?? (rootCount > 1 ? ROOT_KEY : null);
		const parentLane =
			row.node.parentId !== null
				? (laneByNodeId.get(row.node.parentId) ?? Math.max(0, lane - 1))
				: rootCount > 1
					? 0
					: null;

		if (parentKey !== null) {
			const next = Math.max(0, (remainingByParent.get(parentKey) ?? 0) - 1);
			remainingByParent.set(parentKey, next);
			for (let idx = openForks.length - 1; idx >= 0; idx -= 1) {
				const scope = openForks[idx];
				if (scope?.id === parentKey) {
					if (scope.activeChildId === row.node.id) scope.activeChildId = null;
					if (next === 0) openForks.splice(idx, 1);
					break;
				}
			}
		}

		const isElbow =
			row.isBranchStart && parentLane !== null && parentLane < lane;
		const hasTopLine = !isElbow && row.node.parentId !== null;
		const hasBottomLine = !row.isLeaf;
		const isActiveTop =
			row.isActivePath && (row.node.parentId !== null || isElbow);
		const isActiveBottom =
			row.isActivePath && !row.isHead && row.node.childIds.length > 0;

		const contByLane = new Map<number, boolean>();
		for (const scope of openForks) {
			if (scope.lane === lane && !isElbow) continue;
			contByLane.set(
				scope.lane,
				(contByLane.get(scope.lane) ?? false) || scope.activeChildId !== null,
			);
		}
		const continuationLanes: RailContinuationLane[] = [...contByLane.entries()]
			.sort((a, b) => a[0] - b[0])
			.map(([contLane, active]) => ({ lane: contLane, active }));

		result.set(row.node.id, {
			lane,
			parentLane,
			width: railWidth,
			hasTopLine,
			hasBottomLine,
			isElbow,
			isActiveTop,
			isActiveBottom,
			continuationLanes,
		});

		if (row.isFork) {
			openForks.push({
				id: row.node.id,
				lane,
				activeChildId:
					row.node.childIds.find((childId) => activeIds.has(childId)) ?? null,
			});
		}
	}

	return result;
}

/** 构造折线 SVG 路径：跨行间隙自父轨线平滑拐入当前分叉轨线。 */
export function buildElbowPath(parentLane: number, lane: number): string {
	const px = railLaneX(parentLane);
	const nx = railLaneX(lane);
	const corner = Math.min(7, Math.max(3, (nx - px) / 2));
	const bendY = Math.max(2, RAIL_NODE_CY - corner);
	return `M ${px} ${RAIL_TOP_Y} L ${px} ${bendY} Q ${px} ${RAIL_NODE_CY} ${px + corner} ${RAIL_NODE_CY} L ${nx} ${RAIL_NODE_CY}`;
}

/** 生成单行 SVG 直连线段清单，供组件直接渲染。 */
export function buildRailLines(
	rail: BranchRailInfo,
	filtered: boolean,
): readonly BranchRailLine[] {
	if (filtered) return [];
	const lines: BranchRailLine[] = rail.continuationLanes.map((cont) => ({
		key: `c-${cont.lane}`,
		x: railLaneX(cont.lane),
		y1: RAIL_TOP_Y,
		y2: "100%",
		active: cont.active,
	}));
	const nx = railLaneX(rail.lane);
	if (rail.hasTopLine) {
		lines.push({
			key: "top",
			x: nx,
			y1: RAIL_TOP_Y,
			y2: RAIL_NODE_CY,
			active: rail.isActiveTop,
		});
	}
	if (rail.hasBottomLine) {
		lines.push({
			key: "bot",
			x: nx,
			y1: RAIL_NODE_CY,
			y2: "100%",
			active: rail.isActiveBottom,
		});
	}
	return lines;
}

/** 解析当前列表的默认焦点索引（优先指定节点，其次当前 head，否则活动路径首个节点）。 */
export function resolveBranchFocusIndex(
	rows: readonly BranchTreeRow[],
	preferredNodeId?: string | null,
): number {
	if (rows.length === 0) return 0;
	if (preferredNodeId) {
		const idx = rows.findIndex((row) => row.node.id === preferredNodeId);
		if (idx >= 0) return idx;
	}
	const headIdx = rows.findIndex((row) => row.isHead);
	if (headIdx >= 0) return headIdx;
	const activeIdx = rows.findIndex((row) => row.isActivePath);
	return activeIdx >= 0 ? activeIdx : 0;
}

/** 大树窗口化切片计算：超过 160 行时围绕焦点取固定 160 行基窗（恒满足 ≤ 160 行）。 */
export function computeBranchTreeWindow(
	total: number,
	focusIndex: number,
	options: BranchTreeWindowOptions = {},
): BranchTreeWindow {
	if (total <= 0) {
		return {
			total: 0,
			start: 0,
			end: 0,
			hiddenAbove: 0,
			hiddenBelow: 0,
			windowed: false,
			focusIndex: 0,
		};
	}
	const clampedFocus = Math.max(0, Math.min(total - 1, focusIndex));
	if (total <= BRANCH_TREE_WINDOW_LIMIT || options.showAll === true) {
		return {
			total,
			start: 0,
			end: total,
			hiddenAbove: 0,
			hiddenBelow: 0,
			windowed: false,
			focusIndex: clampedFocus,
		};
	}
	let baseStart = Math.max(0, clampedFocus - BRANCH_TREE_WINDOW_HALF);
	const baseEnd = Math.min(total, baseStart + BRANCH_TREE_WINDOW_LIMIT);
	if (baseEnd - baseStart < BRANCH_TREE_WINDOW_LIMIT) {
		baseStart = Math.max(0, baseEnd - BRANCH_TREE_WINDOW_LIMIT);
	}
	const start = Math.max(0, baseStart - Math.max(0, options.extraAbove ?? 0));
	const end = Math.min(total, baseEnd + Math.max(0, options.extraBelow ?? 0));
	return {
		total,
		start,
		end,
		hiddenAbove: start,
		hiddenBelow: total - end,
		windowed: start > 0 || end < total,
		focusIndex: clampedFocus,
	};
}

/** 将结构化台账路径格式化为中文可读路径（例如 `人物 / 林雪 / 位置`）。 */
export function formatBranchFieldPath(
	path: readonly string[],
	fallback: string,
): string {
	if (path.length === 0) return fallback;
	const [ns, ...rest] = path;
	const head = ns === undefined ? "" : (NAMESPACE_LABEL[ns] ?? ns);
	return rest.length === 0 ? head : `${head} / ${rest.join(" / ")}`;
}

/** 格式化台账对比表格中的左右值展示文案。 */
export function formatBranchStateValue(
	value: unknown,
	present: boolean,
): string {
	if (!present) return "—";
	if (value === null) return "（空）";
	if (typeof value === "string") return value.length > 0 ? value : "（空文本）";
	if (typeof value === "number") return String(value);
	if (typeof value === "boolean") return value ? "是" : "否";
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

/** 按「只看变化」开关与变化类型过滤并组装台账分歧表行。 */
export function buildBranchCompareStateRows(
	data: BranchCompareView | null,
	onlyChanges: boolean,
	kindFilter: BranchDiffFilterKind,
): readonly BranchCompareStateRow[] {
	if (data === null) return [];
	const diffs: BranchCompareStateRow[] = data.stateDiffs.map((item) => ({
		key: item.key,
		path: item.path,
		kind: item.kind,
		leftValue: item.leftValue,
		rightValue: item.rightValue,
	}));
	if (onlyChanges) {
		return kindFilter === "all"
			? diffs
			: diffs.filter((row) => row.kind === kindFilter);
	}
	const same: BranchCompareStateRow[] = (data.unchangedStates ?? []).map(
		(item) => ({
			key: item.key,
			path: item.path,
			kind: "unchanged",
			leftValue: item.value,
			rightValue: item.value,
		}),
	);
	return [...diffs, ...same].sort((a, b) =>
		a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
	);
}

/** 判断当前是否为紧凑移动端视口（≤ 760px）。 */
export function isCompactBranchViewport(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(max-width: 760px)").matches
	);
}

/** 推导节点圆点的样式类名。 */
export function branchRailDotClass(
	row: BranchTreeRow,
	hasCheckpoint: boolean,
): string {
	if (row.isHead) return "rail-dot head";
	if (row.isActivePath) return "rail-dot active";
	return hasCheckpoint || row.isFork ? "rail-dot mark" : "rail-dot";
}

/** 更新对比模式选中槽位：凑齐两点时同时返回待打开的对比节点对。 */
export function advanceComparePicks(
	prev: readonly string[],
	nodeId: string,
): {
	readonly picks: readonly string[];
	readonly pair: readonly [string, string] | null;
} {
	if (prev.includes(nodeId)) {
		return { picks: prev.filter((id) => id !== nodeId), pair: null };
	}
	if (prev.length === 1 && prev[0] !== undefined) {
		const pair: readonly [string, string] = [prev[0], nodeId];
		return { picks: pair, pair };
	}
	return { picks: [nodeId], pair: null };
}

/** 仅滚动节点列表容器本身定位当前楼层，不带动固定顶栏移出视口。 */
export function scrollCurrentBranchHead(
	list: HTMLUListElement | null,
	behavior: ScrollBehavior = "auto",
): void {
	const el = list?.querySelector<HTMLElement>('[aria-current="location"]');
	if (!list || !el) return;
	if (
		typeof list.scrollTo === "function" &&
		list.scrollHeight > list.clientHeight
	) {
		const lr = list.getBoundingClientRect();
		const er = el.getBoundingClientRect();
		const top =
			list.scrollTop + (er.top - lr.top) - (list.clientHeight - er.height) / 2;
		list.scrollTo({ top: Math.max(0, top), behavior });
		return;
	}
	el.scrollIntoView({ behavior, block: "nearest" });
}

/** 推导分支树单个节点的状态徽章（当前/分叉/末端）。 */
export function branchRowStatusPill(
	row: BranchTreeRow,
): { readonly cls: string; readonly text: string } | null {
	if (row.isHead) {
		return { cls: "pill gold", text: row.isLeaf ? "当前位置" : "当前 · 中段" };
	}
	if (row.isFork) {
		return { cls: "pill teal", text: `分叉 · ${row.node.childIds.length} 支` };
	}
	return row.isLeaf ? { cls: "pill mute", text: "末端" } : null;
}

/** 生成分支树对比模式状态条的提示文案。 */
export function buildComparePromptText(
	picks: readonly string[],
	rowById: ReadonlyMap<string, BranchTreeRow>,
	checkpoints: Readonly<Record<string, StoryCheckpointView>>,
): string {
	const describe = (nodeId: string): string => {
		const row = rowById.get(nodeId);
		const cp = checkpoints[nodeId];
		if (!row) return nodeId.slice(0, 8);
		return cp ? `第 ${row.floorNo} 楼（${cp.label}）` : `第 ${row.floorNo} 楼`;
	};
	if (picks.length === 0) {
		return "对比模式：点选任意 2 个楼层或存档点即可对比差异";
	}
	if (picks.length === 1 && picks[0]) {
		return `已选左分支 ${describe(picks[0])}，请再选第 2 个节点`;
	}
	return `已选 ${describe(picks[0] ?? "")} ↔ ${describe(picks[1] ?? "")}`;
}

/** 绑定原生 <dialog> 的 close、Safari 点击外部降级与非模态环境 Escape 兜底监听。 */
export function bindModalDialogDismiss(
	dialog: HTMLDialogElement,
	onClose: () => void,
): () => void {
	const handleClose = () => {
		dialog.returnValue = "";
		onClose();
	};
	dialog.addEventListener("close", handleClose);

	const supportsClosedBy =
		typeof HTMLDialogElement !== "undefined" &&
		"closedBy" in HTMLDialogElement.prototype;
	const outside = (ev: PointerEvent) => {
		const r = dialog.getBoundingClientRect();
		return (
			ev.clientX < r.left ||
			ev.clientX > r.right ||
			ev.clientY < r.top ||
			ev.clientY > r.bottom
		);
	};
	let downOutside = false;
	const onDown = (ev: PointerEvent) => {
		if (!supportsClosedBy) downOutside = outside(ev);
	};
	const onUp = (ev: PointerEvent) => {
		if (!supportsClosedBy && downOutside && outside(ev)) {
			if (typeof dialog.close === "function") dialog.close();
			else onClose();
		}
		downOutside = false;
	};
	const onKey = (ev: KeyboardEvent) => {
		if (ev.key !== "Escape") return;
		try {
			if (dialog.matches?.(":modal")) return;
		} catch {}
		ev.preventDefault();
		if (typeof dialog.close === "function" && dialog.open) dialog.close();
		else onClose();
	};
	dialog.addEventListener("pointerdown", onDown);
	dialog.addEventListener("pointerup", onUp);
	window.addEventListener("keydown", onKey);
	return () => {
		dialog.removeEventListener("close", handleClose);
		dialog.removeEventListener("pointerdown", onDown);
		dialog.removeEventListener("pointerup", onUp);
		window.removeEventListener("keydown", onKey);
	};
}
