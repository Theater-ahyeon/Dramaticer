export const VIRTUAL_FLOOR_THRESHOLD = 80;
export const DEFAULT_FLOOR_ESTIMATE_PX = 180;
export const DEFAULT_OVERSCAN_FLOORS = 6;

export interface VirtualWindowRange {
	readonly startIndex: number;
	readonly endIndex: number;
	readonly topSpacerPx: number;
	readonly bottomSpacerPx: number;
	readonly totalHeightPx: number;
	readonly offsets: readonly number[];
}

export function computeVirtualWindow(opts: {
	readonly nodes: readonly { readonly id: string }[];
	readonly heights: ReadonlyMap<string, number>;
	readonly scrollTop: number;
	readonly viewportHeight: number;
	readonly estimatePx?: number;
	readonly overscan?: number;
}): VirtualWindowRange {
	const count = opts.nodes.length;
	if (count === 0) {
		return {
			startIndex: 0,
			endIndex: 0,
			topSpacerPx: 0,
			bottomSpacerPx: 0,
			totalHeightPx: 0,
			offsets: [],
		};
	}
	const est = opts.estimatePx ?? DEFAULT_FLOOR_ESTIMATE_PX;
	const overscan = opts.overscan ?? DEFAULT_OVERSCAN_FLOORS;
	const offsets = new Array<number>(count + 1);
	offsets[0] = 0;
	for (let i = 0; i < count; i += 1) {
		const id = opts.nodes[i]?.id ?? "";
		offsets[i + 1] =
			(offsets[i] ?? 0) + Math.max(48, opts.heights.get(id) ?? est);
	}
	const totalHeightPx = offsets[count] ?? 0;
	const clampedTop = Math.max(0, Math.min(opts.scrollTop, totalHeightPx));
	const viewBottom = clampedTop + Math.max(320, opts.viewportHeight);
	let lo = 0;
	let hi = count - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if ((offsets[mid + 1] ?? 0) <= clampedTop) lo = mid + 1;
		else hi = mid;
	}
	let endVisible = lo + 1;
	while (endVisible < count && (offsets[endVisible] ?? 0) < viewBottom) {
		endVisible += 1;
	}
	const startIndex = Math.max(0, lo - overscan);
	const endIndex = Math.min(count, endVisible + overscan);
	return {
		startIndex,
		endIndex,
		topSpacerPx: offsets[startIndex] ?? 0,
		bottomSpacerPx: Math.max(0, totalHeightPx - (offsets[endIndex] ?? 0)),
		totalHeightPx,
		offsets,
	};
}
