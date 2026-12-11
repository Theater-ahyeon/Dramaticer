import type {
	SceneBoundary,
	SceneInformedVia,
	SecretAcquisition,
} from "@dramaticer/protocol";
import type { ReactNode } from "react";

export type { SecretAcquisition };

export const SECRET_ACQUISITION_LABELS: Readonly<
	Record<SecretAcquisition, string>
> = {
	direct: "亲历",
	witnessed: "目击",
	hearsay: "转述",
	inferred: "推测",
};

/** 构造跳转到故事正文指定楼层的路由地址。 */
export function playFloorPath(storyId: string, floorNo: number): string {
	return `/stories/${encodeURIComponent(storyId)}/play?floor=${floorNo}`;
}

export interface Statement {
	readonly id: string;
	readonly text: string;
	readonly floorNo: number | null;
	readonly source: "auto" | "player";
	/** 可选底层来源标识（如 settler / model / events / npc_agenda / reflection），只读展示。 */
	readonly origin?: string | null;
	/** 可选结算置信度（0..1），只读展示。 */
	readonly confidence?: number | null;
	/** 可选认知范围/途径标签（如 public / restricted / 亲历 / 目击 / 转述 / 推测），只读展示。 */
	readonly epistemic?: string | null;
	readonly locked: boolean;
	readonly old: boolean;
	readonly validUntilFloor: number | null;
	readonly quote: string | null;
}

export interface Page {
	readonly id: string;
	readonly kind: string;
	readonly name: string;
	readonly aliases: readonly string[];
	readonly uptoFloor: number;
	readonly lead: string;
	readonly leadLocked: boolean;
	readonly sections: readonly {
		readonly title: string;
		readonly statements: readonly Statement[];
	}[];
}

export interface StateItem {
	readonly target: string;
	readonly path: readonly string[];
	readonly owner: string;
	readonly item: string;
	readonly ownerLabel?: string;
	readonly itemLabel?: string;
	readonly valueLabel?: unknown;
	readonly value: unknown;
	readonly floorNo: number;
	readonly source: string;
	readonly locked: boolean;
	readonly history: readonly {
		readonly value: unknown;
		readonly floorNo: number;
		readonly source: string;
	}[];
}

export interface Secret {
	readonly id: string;
	readonly text: string;
	readonly knowers: readonly string[];
	readonly mistakenBeliefs: Readonly<Record<string, string>>;
	readonly unlockWhen: string | null;
	readonly acquisition?: SecretAcquisition;
	readonly floorNo: number | null;
	readonly locked: boolean;
	readonly edited: boolean;
}

export interface NotebookPage {
	readonly entityId: string;
	readonly name: string;
	readonly base: string;
	readonly now: string;
	readonly past: readonly {
		readonly text: string;
		readonly fromFloor: number | null;
		readonly toFloor: number | null;
		readonly nodeId: string | null;
	}[];
	readonly locked: readonly string[];
	readonly versionId: number;
}

export interface NotebookVersionView {
	readonly id: number;
	readonly now: string;
	readonly source: string;
	readonly note: string | null;
	readonly createdAt: string;
}

export interface MemoryView {
	readonly notebook: readonly NotebookPage[];
	readonly pages: readonly Page[];
	readonly situation: { readonly text: string } | null;
	readonly state: readonly StateItem[];
	readonly secrets: readonly Secret[];
	readonly timeline: readonly {
		readonly id: string;
		readonly startNodeId?: string | null;
		readonly title: string;
		readonly floors: number;
		readonly startFloorNo?: number | null;
		readonly endFloorNo?: number | null;
		readonly chapterNo?: number;
		readonly summary: string;
		readonly present: readonly string[];
		readonly changes: readonly string[];
		readonly boundary?: SceneBoundary | null;
		readonly cluesOpened?: readonly string[];
		readonly cluesClosed?: readonly string[];
		readonly informed?: readonly {
			readonly who: string;
			readonly fact: string;
			readonly via: SceneInformedVia;
		}[];
		readonly locked: boolean;
	}[];
	readonly prefs: readonly {
		readonly id: string;
		readonly text: string;
		readonly origin: string;
		readonly disabled: boolean;
		readonly locked: boolean;
	}[];
	readonly rejections: readonly {
		readonly id: number;
		readonly kind: string;
		readonly text: string;
		readonly reason: string;
	}[];
	readonly portraitNames?: readonly string[];
}

export const TABS = [
	["wiki", "故事记事"],
	["graph", "关系图谱"],
	["canon", "原著"],
	["state", "此刻局面"],
	["secret", "秘密"],
	["line", "时间线"],
	["rule", "偏好"],
] as const;

export type Tab = (typeof TABS)[number][0];

export type WorkbenchTabId = "wiki" | "state" | "graph" | "line" | "rule";

export const WORKBENCH_TABS: readonly {
	readonly id: WorkbenchTabId;
	readonly label: string;
	readonly accessibleLabel: string;
}[] = [
	{
		id: "wiki",
		label: "人物与实体",
		accessibleLabel: "人物与实体 · 故事记事",
	},
	{
		id: "state",
		label: "局面与台账",
		accessibleLabel: "局面与台账 · 此刻局面",
	},
	{
		id: "graph",
		label: "关系与秘密",
		accessibleLabel: "关系与秘密 · 关系图谱",
	},
	{
		id: "line",
		label: "时间线与原著",
		accessibleLabel: "时间线与原著",
	},
	{
		id: "rule",
		label: "偏好守则",
		accessibleLabel: "偏好守则",
	},
];

export type WikiSubView = "entities" | "axioms";
export type StateSubView = "table" | "evidence";
export type GraphSubView = "overview" | "history" | "knowledge";
export type LineSubView = "timeline" | "canon";

export interface ResolvedMemoryRoute {
	readonly tab: WorkbenchTabId;
	readonly wikiSub: WikiSubView;
	readonly stateSub: StateSubView;
	readonly graphSub: GraphSubView;
	readonly lineSub: LineSubView;
	readonly explicitCanon: boolean;
}

/** 将新版 5 视图与历史 ?tab=/ ?sub= 别名统一收敛到正交工作台状态，保证旧链接零失效。 */
export function resolveMemoryRoute(
	rawTab: string | null,
	rawSub: string | null,
): ResolvedMemoryRoute {
	const base: ResolvedMemoryRoute = {
		tab: "wiki",
		wikiSub: rawSub === "axioms" ? "axioms" : "entities",
		stateSub: rawSub === "evidence" ? "evidence" : "table",
		graphSub:
			rawSub === "history"
				? "history"
				: rawSub === "knowledge"
					? "knowledge"
					: "overview",
		lineSub: rawSub === "canon" ? "canon" : "timeline",
		explicitCanon: rawTab === "canon",
	};
	switch (rawTab) {
		case "state":
			return { ...base, tab: "state" };
		case "evidence":
			return { ...base, tab: "state", stateSub: "evidence" };
		case "graph":
		case "secret":
		case "secrets":
			return { ...base, tab: "graph" };
		case "relations":
			return { ...base, tab: "graph", graphSub: "history" };
		case "knowledge":
			return { ...base, tab: "graph", graphSub: "knowledge" };
		case "line":
		case "timeline":
			return { ...base, tab: "line" };
		case "canon":
			return { ...base, tab: "line", lineSub: "canon", explicitCanon: true };
		case "rule":
		case "rules":
			return { ...base, tab: "rule" };
		default:
			return base;
	}
}

export type WriteMemoryFn = (
	key: string,
	path: string,
	body: Record<string, unknown>,
	undo?: { path: string; body: Record<string, unknown> },
) => Promise<boolean | undefined>;

export type ProblemRenderer = (key: string) => ReactNode;
