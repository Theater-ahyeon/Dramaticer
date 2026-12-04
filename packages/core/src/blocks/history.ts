import {
	DEFAULT_HISTORY_BLOCK_POLICY,
	DEFAULT_HISTORY_OMITTED_BLOCK_NAMES,
	DEFAULT_RECENT_RAW_FLOORS,
	HISTORY_BLOCK_POLICY_MODES,
	type HistoryBlockPolicy,
	type HistoryBlockPolicyMode,
	type HistoryViewOmission,
	type HistoryViewTrace,
	assertHistoryBlockPolicy,
	isHistoryBlockPolicyMode,
} from "../domain/blocks.js";
import { defaultBlockTypeRegistry } from "../plugins/block-types.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import { parseBlocks } from "./parser.js";
import {
	type BlockContextStrategy,
	type BlockTypeDefinition,
	type BlockTypeRegistry,
	type ParsedBlock,
	createBlockTypeRegistry,
} from "./types.js";
import { renderContextView } from "./view.js";

export {
	DEFAULT_HISTORY_BLOCK_POLICY,
	DEFAULT_HISTORY_OMITTED_BLOCK_NAMES,
	DEFAULT_RECENT_RAW_FLOORS,
	HISTORY_BLOCK_POLICY_MODES,
	type HistoryBlockPolicy,
	type HistoryBlockPolicyMode,
	type HistoryViewOmission,
	type HistoryViewTrace,
	assertHistoryBlockPolicy,
	isHistoryBlockPolicyMode,
};

export interface HistoryViewFloor {
	readonly raw: string;
	/** 当前楼层距离尾部的深度，0 表示最新一层。 */
	readonly depth: number;
}

export interface HistoryViewOptions {
	readonly policy?: HistoryBlockPolicy;
	readonly recentRawFloors?: number;
	readonly estimator?: TokenEstimator;
	readonly types?: readonly BlockTypeDefinition[];
	readonly registry?: BlockTypeRegistry;
}

export interface HistoryViewResult {
	/** 与输入楼层一一对应的 prompt 视图。 */
	readonly texts: readonly string[];
	readonly trace: HistoryViewTrace;
}

/** 围栏代码块在 `default` 下按原文保留；未闭合的围栏一直延伸到楼层结尾。 */
const FENCED_CODE = /```[\s\S]*?(?:```|$)/g;

/**
 * 把楼层历史渲染成 prompt 视图：`default` 在更早楼层省略显示类块，
 * 最近 `recentRawFloors` 楼仍按块类型自带策略渲染（思考、写入块照旧不进入 prompt），
 * 但不套用显示类省略。原文不受影响。
 */
export function renderHistoryView(
	floors: readonly HistoryViewFloor[],
	options: HistoryViewOptions = {},
): HistoryViewResult {
	const policy = options.policy ?? DEFAULT_HISTORY_BLOCK_POLICY;
	assertHistoryBlockPolicy(policy);
	const recentRawFloors = options.recentRawFloors ?? DEFAULT_RECENT_RAW_FLOORS;
	if (!Number.isInteger(recentRawFloors) || recentRawFloors < 0) {
		throw new Error("最近保留原文的楼数必须是非负整数");
	}
	const estimator = options.estimator ?? createTokenEstimator();
	const registry =
		options.registry ??
		(options.types
			? createBlockTypeRegistry(options.types)
			: defaultBlockTypeRegistry());
	const defaultMode = policy.mode === "default";
	const omitted = new Map<string, { characters: number; tokens: number }>();

	const renderChunk = (text: string, depth: number): string =>
		renderContextView(parseBlocks(text, { registry }), {
			depth,
			resolveStrategy: (block) =>
				effectiveStrategy(
					block,
					policy,
					defaultMode && depth >= recentRawFloors,
				),
			onOmit: (block) => {
				// 省略的是整段标签文本，统计要把标签本身也算进去。
				const text = `<${block.name}>${block.raw}</${block.name}>`;
				const current = omitted.get(block.name) ?? {
					characters: 0,
					tokens: 0,
				};
				current.characters += text.length;
				current.tokens += estimator(text);
				omitted.set(block.name, current);
			},
		});

	const texts = floors.map((floor) => {
		if (!defaultMode) return renderChunk(floor.raw, floor.depth);
		let text = "";
		let last = 0;
		for (const match of floor.raw.matchAll(FENCED_CODE)) {
			const start = match.index;
			text += renderChunk(floor.raw.slice(last, start), floor.depth);
			text += match[0];
			last = start + match[0].length;
		}
		return text + renderChunk(floor.raw.slice(last), floor.depth);
	});

	return {
		texts,
		trace: {
			policy: policy.mode,
			recentRawFloors,
			omitted: [...omitted.entries()]
				.map(([blockType, stat]) => ({ blockType, ...stat }))
				.sort(
					(left, right) =>
						right.characters - left.characters ||
						left.blockType.localeCompare(right.blockType),
				),
		},
	};
}

function effectiveStrategy(
	block: ParsedBlock,
	policy: HistoryBlockPolicy,
	defaultMode: boolean,
): BlockContextStrategy {
	// 未闭合块按原文保留，避免把只写了一半的正文吞掉。
	if (!block.complete) return { kind: "keep" };
	const override = policy.overrides[block.name];
	if (override !== undefined) return override;
	if (defaultMode && DEFAULT_HISTORY_OMITTED_BLOCK_NAMES.includes(block.name)) {
		return { kind: "drop" };
	}
	return block.type.context;
}
