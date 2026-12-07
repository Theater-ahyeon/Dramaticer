import type {
	EntityProfileView,
	EntityRelationView,
} from "@dramaticer/protocol";
import { useEffect, useMemo, useState } from "react";
import {
	localizeMemoryParagraph,
	localizeSegmentName,
} from "./memory-localize";
import { type MemoryView, type Page, playFloorPath } from "./memory-types";
import { TLink, isImeComposing } from "./ui";

export type GraphEntityKind =
	| "character"
	| "location"
	| "faction"
	| "item"
	| "other";

export type GraphKindFilter = "all" | Exclude<GraphEntityKind, "other">;

export interface GraphNode {
	readonly id: string;
	readonly pageId: string | null;
	readonly name: string;
	readonly kind: GraphEntityKind;
	readonly kindLabel: string;
	readonly aliases: readonly string[];
	readonly summary: string;
	readonly uptoFloor: number;
	readonly degree: number;
}

export interface GraphEdge {
	readonly id: string;
	readonly sourceId: string;
	readonly targetId: string;
	readonly label: string;
	readonly tension: 1 | 2 | 3;
	readonly note: string;
	readonly floorNo: number | null;
	readonly source: "codex" | "wiki" | "secret" | "state";
}

export interface PositionedGraphNode extends GraphNode {
	readonly x: number;
	readonly y: number;
	readonly radius: number;
}

export interface RelationGraphData {
	readonly nodes: readonly GraphNode[];
	readonly edges: readonly GraphEdge[];
}

export interface RelationGraphLayout {
	readonly width: number;
	readonly height: number;
	readonly nodes: readonly PositionedGraphNode[];
	readonly edges: readonly GraphEdge[];
}

const KIND_FILTERS: readonly {
	readonly id: GraphKindFilter;
	readonly label: string;
}[] = [
	{ id: "all", label: "全部" },
	{ id: "character", label: "人物" },
	{ id: "location", label: "地点" },
	{ id: "faction", label: "势力" },
	{ id: "item", label: "物品" },
];

const KIND_LABEL: Readonly<Record<GraphEntityKind, string>> = {
	character: "人物",
	location: "地点",
	faction: "势力",
	item: "物品",
	other: "其他",
};

const KIND_BADGE: Readonly<Record<GraphEntityKind, string>> = {
	character: "人",
	location: "地",
	faction: "势",
	item: "物",
	other: "记",
};

const KIND_RANK: Readonly<Record<GraphEntityKind, number>> = {
	character: 0,
	location: 1,
	faction: 2,
	item: 3,
	other: 4,
};

const TENSION_LABEL: Readonly<Record<1 | 2 | 3, string>> = {
	1: "常规",
	2: "较强",
	3: "高张力",
};

const HIGH_TENSION_RE =
	/宿敌|仇敌|仇恨|敌对|死敌|反目|背叛|暗杀|追杀|监视|怀疑|戒备|冲突|对立|隐瞒|误解|威胁|秘密|压迫|复仇|敌视|敌意|警惕|对抗/;
const MED_TENSION_RE =
	/师徒|盟友|搭档|伙伴|同伴|恋人|暧昧|暗恋|守护|信任|依赖|合作|竞争|对手|亲属|兄妹|姐弟|父子|母女|主仆|上下级|效忠|契约|承诺|交易|调查|追查|寻找/;

const RELATION_KEYWORDS: readonly [RegExp, string][] = [
	[/宿敌|死敌|仇敌|敌对|反目|仇恨|敌意/, "敌对"],
	[/背叛|陷害|暗算/, "背叛"],
	[/追杀|追捕|通缉/, "追杀"],
	[/怀疑|戒备|警惕|监视/, "戒备"],
	[/冲突|争执|对抗|对立/, "冲突"],
	[/隐瞒|瞒着|误解|欺骗/, "隐瞒"],
	[/师徒|徒弟|师父|导师/, "师徒"],
	[/盟友|同盟|结盟|联手/, "盟友"],
	[/合作|搭档|同伴|伙伴|同行/, "同行"],
	[/恋人|爱人|倾心|暗恋|暧昧/, "情感"],
	[/守护|保护|照料|托付/, "守护"],
	[/信任|信赖|依赖/, "信任"],
	[/竞争|对手|较量/, "竞争"],
	[/效忠|隶属|所属|成员|加入|统领|首领/, "所属"],
	[/持有|带着|藏着|佩戴|拥有|保管|归属/, "持有"],
	[/位于|来到|前往|驻守|躲在|停留在|身处/, "位于"],
];

const GRAPH_VIEW_W = 760;
const GRAPH_VIEW_H = 440;
export const GRAPH_MIN_READABLE_W = 600;

export function normalizeGraphKind(raw: string): GraphEntityKind {
	const value = raw.trim().toLowerCase();
	if (value === "character" || value === "人物" || value === "角色") {
		return "character";
	}
	if (value === "location" || value === "地点" || value === "place") {
		return "location";
	}
	if (
		value === "faction" ||
		value === "organization" ||
		value === "势力" ||
		value === "组织" ||
		value === "阵营"
	) {
		return "faction";
	}
	if (
		value === "item" ||
		value === "物品" ||
		value === "物件" ||
		value === "道具" ||
		value === "装备"
	) {
		return "item";
	}
	return "other";
}

function normKey(name: string): string {
	return name.trim().toLowerCase().replace(/\s+/g, "");
}

function cleanSnippet(raw: string, maxLen = 72): string {
	const clean = localizeMemoryParagraph(
		raw
			.replace(/\{\{\/\/[\s\S]*?(?:\}\}|$)/g, "")
			.replace(/<\/?[^<>]{1,24}>/g, "")
			.replace(/\*\*(.+?)\*\*/g, "$1"),
	)
		.replace(/\s+/g, " ")
		.trim();
	if (clean.length <= maxLen) return clean;
	return `${clean.slice(0, maxLen - 1)}…`;
}

function classifyTension(text: string, base: 1 | 2 | 3 = 1): 1 | 2 | 3 {
	if (HIGH_TENSION_RE.test(text)) return 3;
	if (base === 3) return 3;
	if (MED_TENSION_RE.test(text)) return 2;
	return base;
}

function extractRelationLabel(text: string, fallback = "剧情关联"): string {
	for (const [pattern, label] of RELATION_KEYWORDS) {
		if (pattern.test(text)) return label;
	}
	return fallback;
}

function pairKey(a: string, b: string): string {
	return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

function round1(value: number): number {
	return Math.round(value * 10) / 10;
}

/** 从记忆百科、状态、秘密与世界图谱关系确定性构建关系图谱（零 LLM 开销）。 */
export function buildMemoryRelationGraph(input: {
	readonly data: Pick<MemoryView, "pages" | "notebook" | "state" | "secrets">;
	readonly codexProfiles?: readonly EntityProfileView[];
	readonly codexRelations?: readonly EntityRelationView[];
}): RelationGraphData {
	interface MutableNode {
		id: string;
		pageId: string | null;
		name: string;
		kind: GraphEntityKind;
		aliases: string[];
		summary: string;
		uptoFloor: number;
	}

	const nodeMap = new Map<string, MutableNode>();
	const idByNormName = new Map<string, string>();

	const registerAliases = (nodeId: string, names: readonly string[]) => {
		for (const rawName of names) {
			const k = normKey(rawName);
			if (k.length > 0 && !idByNormName.has(k)) {
				idByNormName.set(k, nodeId);
			}
		}
	};

	const upsertPageNode = (page: Page) => {
		const existingId = idByNormName.get(normKey(page.name));
		const kind = normalizeGraphKind(page.kind);
		if (existingId !== undefined) {
			const cur = nodeMap.get(existingId);
			if (cur !== undefined) {
				cur.pageId = page.id;
				if (cur.summary === "" && page.lead.trim() !== "") {
					cur.summary = cleanSnippet(page.lead, 120);
				}
				cur.uptoFloor = Math.max(cur.uptoFloor, page.uptoFloor);
				registerAliases(cur.id, [page.name, ...page.aliases]);
				return;
			}
		}
		const node: MutableNode = {
			id: page.id,
			pageId: page.id,
			name: page.name.trim(),
			kind,
			aliases: [...page.aliases],
			summary: cleanSnippet(page.lead, 120),
			uptoFloor: page.uptoFloor,
		};
		nodeMap.set(node.id, node);
		registerAliases(node.id, [node.name, ...node.aliases]);
	};

	for (const page of input.data.pages) {
		if (page.name.trim() !== "") upsertPageNode(page);
	}

	for (const profile of input.codexProfiles ?? []) {
		const cleanName = profile.name.trim();
		if (cleanName === "") continue;
		const existingId =
			(nodeMap.has(profile.entityId) ? profile.entityId : undefined) ??
			idByNormName.get(normKey(cleanName));
		if (existingId !== undefined) {
			const cur = nodeMap.get(existingId);
			if (cur !== undefined) {
				if (cur.summary === "") {
					cur.summary = cleanSnippet(
						profile.summary || profile.publicProfile,
						120,
					);
				}
				if (cur.kind === "other") cur.kind = normalizeGraphKind(profile.kind);
				registerAliases(cur.id, [cleanName, ...profile.aliases]);
				if (profile.entityId !== cur.id) {
					idByNormName.set(normKey(profile.entityId), cur.id);
				}
			}
			continue;
		}
		const node: MutableNode = {
			id: profile.entityId,
			pageId: null,
			name: cleanName,
			kind: normalizeGraphKind(profile.kind),
			aliases: [...profile.aliases],
			summary: cleanSnippet(profile.summary || profile.publicProfile, 120),
			uptoFloor: 0,
		};
		nodeMap.set(node.id, node);
		registerAliases(node.id, [node.name, ...node.aliases]);
	}

	const resolveNodeId = (
		idOrName: string,
		fallbackName?: string,
	): string | null => {
		if (nodeMap.has(idOrName)) return idOrName;
		const byIdAlias = idByNormName.get(normKey(idOrName));
		if (byIdAlias !== undefined) return byIdAlias;
		if (fallbackName !== undefined) {
			const byName = idByNormName.get(normKey(fallbackName));
			if (byName !== undefined) return byName;
		}
		return null;
	};

	const ensureNamedNode = (id: string, name: string): string | null => {
		const hit = resolveNodeId(id, name);
		if (hit !== null) return hit;
		const cleanName = name.trim();
		if (cleanName === "") return null;
		const node: MutableNode = {
			id,
			pageId: null,
			name: cleanName,
			kind: "other",
			aliases: [],
			summary: "",
			uptoFloor: 0,
		};
		nodeMap.set(node.id, node);
		registerAliases(node.id, [cleanName]);
		return node.id;
	};

	const edgesByPair = new Map<string, GraphEdge>();
	const codexEdges: GraphEdge[] = [];
	const codexPairMap = new Map<string, GraphEdge>();

	// 1. 显式世界图谱关系（最高优先级）
	for (const rel of input.codexRelations ?? []) {
		const srcId = ensureNamedNode(rel.sourceEntityId, rel.sourceName);
		const tgtId = ensureNamedNode(rel.targetEntityId, rel.targetName);
		if (srcId === null || tgtId === null || srcId === tgtId) continue;
		const label = rel.relationType.trim() || "关联";
		const note = cleanSnippet(rel.note, 80);
		const edge: GraphEdge = {
			id: `codex:${rel.id}`,
			sourceId: srcId,
			targetId: tgtId,
			label,
			tension: classifyTension(`${label} ${note}`, 2),
			note,
			floorNo: null,
			source: "codex",
		};
		codexEdges.push(edge);
		const key = pairKey(srcId, tgtId);
		if (!codexPairMap.has(key)) codexPairMap.set(key, edge);
	}

	const mergeDerivedEdge = (candidate: GraphEdge) => {
		if (candidate.sourceId === candidate.targetId) return;
		const key = pairKey(candidate.sourceId, candidate.targetId);
		const explicit = codexPairMap.get(key);
		if (explicit !== undefined) {
			// 若已有显式关系，补充更高张力与楼层出处，但不重复画杂乱平行边
			const idx = codexEdges.findIndex((item) => item.id === explicit.id);
			if (idx >= 0) {
				const cur = codexEdges[idx];
				if (cur !== undefined) {
					const upgraded: GraphEdge = {
						...cur,
						tension: Math.max(cur.tension, candidate.tension) as 1 | 2 | 3,
						floorNo: cur.floorNo ?? candidate.floorNo,
					};
					codexEdges[idx] = upgraded;
					codexPairMap.set(key, upgraded);
				}
			}
			return;
		}
		const prev = edgesByPair.get(key);
		if (prev === undefined) {
			edgesByPair.set(key, candidate);
			return;
		}
		const prevPriority =
			prev.source === "secret" ? 3 : prev.source === "state" ? 2 : 1;
		const nextPriority =
			candidate.source === "secret" ? 3 : candidate.source === "state" ? 2 : 1;
		const nextTension = Math.max(prev.tension, candidate.tension) as 1 | 2 | 3;
		const floorNo =
			candidate.floorNo !== null &&
			(prev.floorNo === null || candidate.floorNo > prev.floorNo)
				? candidate.floorNo
				: prev.floorNo;
		if (
			nextPriority > prevPriority ||
			(nextPriority === prevPriority &&
				prev.label === "剧情关联" &&
				candidate.label !== "剧情关联")
		) {
			edgesByPair.set(key, {
				...candidate,
				tension: nextTension,
				floorNo,
			});
		} else {
			edgesByPair.set(key, {
				...prev,
				tension: nextTension,
				floorNo,
			});
		}
	};

	// 2. 秘密中的知情者与误解方（强张力）
	for (const secret of input.data.secrets) {
		const knowerIds = [
			...new Set(
				secret.knowers
					.map((name) => resolveNodeId(name, name))
					.filter((id): id is string => id !== null),
			),
		];
		for (const [actor, belief] of Object.entries(secret.mistakenBeliefs)) {
			const actorId = resolveNodeId(actor, actor);
			if (actorId === null) continue;
			for (const knowerId of knowerIds) {
				if (knowerId === actorId) continue;
				mergeDerivedEdge({
					id: `secret:${secret.id}:${knowerId}:${actorId}`,
					sourceId: knowerId,
					targetId: actorId,
					label: "隐瞒/误解",
					tension: 3,
					note: cleanSnippet(`${secret.text}（${actor}：${belief}）`, 80),
					floorNo: secret.floorNo,
					source: "secret",
				});
			}
		}
		if (knowerIds.length >= 2 && knowerIds.length <= 5) {
			for (let i = 0; i < knowerIds.length; i += 1) {
				for (let j = i + 1; j < knowerIds.length; j += 1) {
					const a = knowerIds[i];
					const b = knowerIds[j];
					if (a === undefined || b === undefined) continue;
					mergeDerivedEdge({
						id: `secret-co:${secret.id}:${a}:${b}`,
						sourceId: a,
						targetId: b,
						label: "共知秘密",
						tension: 2,
						note: cleanSnippet(secret.text, 80),
						floorNo: secret.floorNo,
						source: "secret",
					});
				}
			}
		}
	}

	// 3. 状态表中的实体指向（位于 / 持有 / 所属 / 态度）
	for (const item of input.data.state) {
		let ownerId: string | null = null;
		for (const seg of item.path.slice(0, -1)) {
			ownerId = resolveNodeId(seg, seg);
			if (ownerId !== null) break;
		}
		if (ownerId === null) ownerId = resolveNodeId(item.owner, item.owner);
		if (ownerId === null) continue;
		const valText =
			typeof item.value === "string"
				? item.value
				: typeof item.valueLabel === "string"
					? item.valueLabel
					: "";
		if (valText.trim() === "") continue;
		const targetId = resolveNodeId(valText, valText);
		if (targetId === null || targetId === ownerId) continue;
		const fieldLower = item.item.trim().toLowerCase();
		let label = "状态关联";
		let tension: 1 | 2 | 3 = 1;
		if (
			fieldLower === "location" ||
			fieldLower === "place" ||
			fieldLower === "位置" ||
			fieldLower === "地点"
		) {
			label = "位于";
		} else if (
			fieldLower === "owner" ||
			fieldLower === "holder" ||
			fieldLower === "inventory" ||
			fieldLower === "equipment" ||
			fieldLower === "weapon" ||
			fieldLower === "持有者" ||
			fieldLower === "归属"
		) {
			label = "持有";
		} else if (
			fieldLower === "faction" ||
			fieldLower === "阵营" ||
			fieldLower === "势力"
		) {
			label = "所属";
			tension = 2;
		} else {
			tension = classifyTension(`${fieldLower} ${valText}`, 1);
		}
		mergeDerivedEdge({
			id: `state:${item.target}`,
			sourceId: ownerId,
			targetId,
			label,
			tension,
			note: `${localizeSegmentName(item.itemLabel ?? item.item)}：${valText}`,
			floorNo: item.floorNo > 0 ? item.floorNo : null,
			source: "state",
		});
	}

	// 4. 百科条目与记事文本中共现/提及的实体关系
	const mentionTokens = [...nodeMap.values()]
		.flatMap((node) =>
			[node.name, ...node.aliases]
				.map((alias) => alias.trim())
				.filter((alias) => alias.length >= 2)
				.map((alias) => ({ nodeId: node.id, token: alias })),
		)
		.sort((left, right) => right.token.length - left.token.length);

	const mentionHits = new Map<
		string,
		{
			sourceId: string;
			targetId: string;
			count: number;
			bestLabel: string;
			bestTension: 1 | 2 | 3;
			note: string;
			floorNo: number | null;
		}
	>();

	const scanTextForMentions = (
		ownerId: string,
		rawText: string,
		floorNo: number | null,
	) => {
		const text = rawText.trim();
		if (text === "") return;
		const matchedTargets = new Set<string>();
		for (const entry of mentionTokens) {
			if (entry.nodeId === ownerId || matchedTargets.has(entry.nodeId)) {
				continue;
			}
			if (text.includes(entry.token)) {
				matchedTargets.add(entry.nodeId);
				const key = pairKey(ownerId, entry.nodeId);
				const label = extractRelationLabel(text);
				const tension = classifyTension(text, 1);
				const existing = mentionHits.get(key);
				if (existing === undefined) {
					mentionHits.set(key, {
						sourceId: ownerId,
						targetId: entry.nodeId,
						count: 1,
						bestLabel: label,
						bestTension: tension,
						note: cleanSnippet(text, 76),
						floorNo,
					});
				} else {
					existing.count += 1;
					if (tension > existing.bestTension) existing.bestTension = tension;
					if (existing.bestLabel === "剧情关联" && label !== "剧情关联") {
						existing.bestLabel = label;
						existing.note = cleanSnippet(text, 76);
					}
					if (
						floorNo !== null &&
						(existing.floorNo === null || floorNo > existing.floorNo)
					) {
						existing.floorNo = floorNo;
					}
				}
			}
		}
	};

	for (const page of input.data.pages) {
		const ownerId = resolveNodeId(page.id, page.name);
		if (ownerId === null) continue;
		scanTextForMentions(
			ownerId,
			page.lead,
			page.uptoFloor > 0 ? page.uptoFloor : null,
		);
		for (const section of page.sections) {
			for (const statement of section.statements) {
				if (statement.old) continue;
				scanTextForMentions(ownerId, statement.text, statement.floorNo);
			}
		}
	}

	for (const notePage of input.data.notebook) {
		const ownerId = resolveNodeId(notePage.entityId, notePage.name);
		if (ownerId === null) continue;
		scanTextForMentions(ownerId, notePage.now, null);
		for (const past of notePage.past) {
			scanTextForMentions(ownerId, past.text, past.fromFloor ?? past.toFloor);
		}
	}

	for (const [key, hit] of mentionHits) {
		const bumpedTension: 1 | 2 | 3 =
			hit.bestTension === 3 ? 3 : hit.count >= 3 ? 2 : hit.bestTension;
		mergeDerivedEdge({
			id: `wiki:${key}`,
			sourceId: hit.sourceId,
			targetId: hit.targetId,
			label:
				hit.bestLabel === "剧情关联" && hit.count >= 2
					? `关联 ×${hit.count}`
					: hit.bestLabel,
			tension: bumpedTension,
			note: hit.note,
			floorNo: hit.floorNo,
			source: "wiki",
		});
	}

	const allEdges = [...codexEdges, ...edgesByPair.values()].sort(
		(left, right) =>
			left.tension !== right.tension
				? right.tension - left.tension
				: left.id.localeCompare(right.id),
	);

	const degreeById = new Map<string, number>();
	for (const edge of allEdges) {
		degreeById.set(edge.sourceId, (degreeById.get(edge.sourceId) ?? 0) + 1);
		degreeById.set(edge.targetId, (degreeById.get(edge.targetId) ?? 0) + 1);
	}

	const allNodes: GraphNode[] = [...nodeMap.values()]
		.map((node) => ({
			id: node.id,
			pageId: node.pageId,
			name: node.name,
			kind: node.kind,
			kindLabel: KIND_LABEL[node.kind],
			aliases: node.aliases,
			summary: node.summary,
			uptoFloor: node.uptoFloor,
			degree: degreeById.get(node.id) ?? 0,
		}))
		.sort((left, right) => {
			if (left.degree !== right.degree) return right.degree - left.degree;
			const rankDiff = KIND_RANK[left.kind] - KIND_RANK[right.kind];
			if (rankDiff !== 0) return rankDiff;
			return left.name.localeCompare(right.name, "zh-CN");
		});

	return { nodes: allNodes, edges: allEdges };
}

/** 确定性同心圆 + 弹簧斥力布局：相同输入产出完全一致坐标，零随机抖动与闪烁。 */
export function computeRelationGraphLayout(
	nodes: readonly GraphNode[],
	edges: readonly GraphEdge[],
	width = GRAPH_VIEW_W,
	height = GRAPH_VIEW_H,
): RelationGraphLayout {
	const count = nodes.length;
	if (count === 0) {
		return { width, height, nodes: [], edges: [] };
	}

	const cx = width / 2;
	const cy = height / 2;
	const padX = 68;
	const padY = 48;

	const sorted = [...nodes].sort((left, right) => {
		if (left.degree !== right.degree) return right.degree - left.degree;
		const rankDiff = KIND_RANK[left.kind] - KIND_RANK[right.kind];
		if (rankDiff !== 0) return rankDiff;
		return left.name.localeCompare(right.name, "zh-CN");
	});

	const xs = new Float64Array(count);
	const ys = new Float64Array(count);
	const radii = new Float64Array(count);
	const indexById = new Map<string, number>();

	for (let i = 0; i < count; i += 1) {
		const node = sorted[i];
		if (node === undefined) continue;
		indexById.set(node.id, i);
		radii[i] = Math.min(
			27,
			Math.max(18, 17.5 + Math.min(node.degree, 6) * 1.6),
		);
	}

	if (count === 1) {
		xs[0] = cx;
		ys[0] = cy;
	} else if (count <= 6) {
		const hasCenterHub = (sorted[0]?.degree ?? 0) >= 2 && count >= 4;
		const ringStart = hasCenterHub ? 1 : 0;
		const ringCount = count - ringStart;
		if (hasCenterHub) {
			xs[0] = cx;
			ys[0] = cy;
		}
		const rx = width * 0.33;
		const ry = height * 0.33;
		for (let i = ringStart; i < count; i += 1) {
			const angle = ((i - ringStart) / ringCount) * Math.PI * 2 - Math.PI / 2;
			xs[i] = cx + Math.cos(angle) * rx;
			ys[i] = cy + Math.sin(angle) * ry;
		}
	} else {
		const innerCount = Math.min(5, Math.max(3, Math.ceil(count * 0.28)));
		const outerCount = count - innerCount;
		const innerRx = width * 0.2;
		const innerRy = height * 0.21;
		const outerRx = width * 0.39;
		const outerRy = height * 0.38;
		for (let i = 0; i < innerCount; i += 1) {
			const angle = (i / innerCount) * Math.PI * 2 - Math.PI / 2;
			xs[i] = cx + Math.cos(angle) * innerRx;
			ys[i] = cy + Math.sin(angle) * innerRy;
		}
		for (let i = 0; i < outerCount; i += 1) {
			const angle = (i / outerCount) * Math.PI * 2 - Math.PI / 2 + 0.28;
			xs[innerCount + i] = cx + Math.cos(angle) * outerRx;
			ys[innerCount + i] = cy + Math.sin(angle) * outerRy;
		}
	}

	const validEdges = edges.filter(
		(edge) => indexById.has(edge.sourceId) && indexById.has(edge.targetId),
	);

	// 固定步数确定性力导向松弛，避免重叠并把相连节点自然聚拢
	if (count >= 2) {
		const minDist = Math.max(78, Math.min(132, 470 / Math.sqrt(count)));
		const iterations = 42;
		const dx = new Float64Array(count);
		const dy = new Float64Array(count);

		for (let iter = 0; iter < iterations; iter += 1) {
			dx.fill(0);
			dy.fill(0);
			const temp = 22 * (1 - iter / iterations);

			for (let i = 0; i < count; i += 1) {
				for (let j = i + 1; j < count; j += 1) {
					const vx = (xs[i] ?? 0) - (xs[j] ?? 0);
					const vy = (ys[i] ?? 0) - (ys[j] ?? 0);
					const distSq = vx * vx + vy * vy;
					const dist = Math.sqrt(distSq) || 0.01;
					const ux = vx / dist;
					const uy = vy / dist;
					const repulse =
						dist < minDist
							? ((minDist - dist) / minDist) * 34 +
								(minDist * minDist) / (dist * 4.5)
							: (minDist * minDist) / (dist * 8.5);
					dx[i] = (dx[i] ?? 0) + ux * repulse;
					dy[i] = (dy[i] ?? 0) + uy * repulse;
					dx[j] = (dx[j] ?? 0) - ux * repulse;
					dy[j] = (dy[j] ?? 0) - uy * repulse;
				}
			}

			for (const edge of validEdges) {
				const si = indexById.get(edge.sourceId);
				const ti = indexById.get(edge.targetId);
				if (si === undefined || ti === undefined) continue;
				const vx = (xs[ti] ?? 0) - (xs[si] ?? 0);
				const vy = (ys[ti] ?? 0) - (ys[si] ?? 0);
				const dist = Math.sqrt(vx * vx + vy * vy) || 0.01;
				const ideal = minDist * (1.42 - edge.tension * 0.14);
				const pull = ((dist - ideal) / ideal) * (7 + edge.tension * 2.5);
				const ux = vx / dist;
				const uy = vy / dist;
				dx[si] = (dx[si] ?? 0) + ux * pull;
				dy[si] = (dy[si] ?? 0) + uy * pull;
				dx[ti] = (dx[ti] ?? 0) - ux * pull;
				dy[ti] = (dy[ti] ?? 0) - uy * pull;
			}

			for (let i = 0; i < count; i += 1) {
				// 柔和向心力，防止孤立节点飘离视口
				const fx = (dx[i] ?? 0) + (cx - (xs[i] ?? 0)) * 0.045;
				const fy = (dy[i] ?? 0) + (cy - (ys[i] ?? 0)) * 0.045;
				const mag = Math.sqrt(fx * fx + fy * fy) || 1;
				const scale = Math.min(mag, temp) / mag;
				xs[i] = Math.min(
					width - padX,
					Math.max(padX, (xs[i] ?? 0) + fx * scale),
				);
				ys[i] = Math.min(
					height - padY,
					Math.max(padY, (ys[i] ?? 0) + fy * scale),
				);
			}
		}
	}

	const positioned: PositionedGraphNode[] = sorted.map((node, index) => ({
		...node,
		x: round1(xs[index] ?? cx),
		y: round1(ys[index] ?? cy),
		radius: round1(radii[index] ?? 20),
	}));

	return { width, height, nodes: positioned, edges: validEdges };
}

function truncateLabel(text: string, maxChars: number): string {
	return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

export function MemoryRelationGraph({
	storyId,
	data,
	codexProfiles,
	codexRelations,
	onOpenPage,
}: {
	readonly storyId: string;
	readonly data: MemoryView;
	readonly codexProfiles?: readonly EntityProfileView[];
	readonly codexRelations?: readonly EntityRelationView[];
	readonly onOpenPage: (pageId: string) => void;
}) {
	const [kindFilter, setKindFilter] = useState<GraphKindFilter>("all");
	const [query, setQuery] = useState("");
	const [connectedOnly, setConnectedOnly] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [zoom, setZoom] = useState(1);

	const fullGraph = useMemo(
		() =>
			buildMemoryRelationGraph({
				data,
				codexProfiles,
				codexRelations,
			}),
		[data, codexProfiles, codexRelations],
	);

	const kindCounts = useMemo(() => {
		const counts: Record<GraphKindFilter, number> = {
			all: fullGraph.nodes.length,
			character: 0,
			location: 0,
			faction: 0,
			item: 0,
		};
		for (const node of fullGraph.nodes) {
			if (node.kind !== "other") {
				counts[node.kind] += 1;
			}
		}
		return counts;
	}, [fullGraph.nodes]);

	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase();
		const kindMatched = fullGraph.nodes.filter((node) => {
			if (kindFilter !== "all" && node.kind !== kindFilter) return false;
			if (connectedOnly && node.degree === 0) return false;
			return true;
		});
		const kindIdSet = new Set(kindMatched.map((node) => node.id));
		if (needle === "") {
			const edges = fullGraph.edges.filter(
				(edge) => kindIdSet.has(edge.sourceId) && kindIdSet.has(edge.targetId),
			);
			return { nodes: kindMatched, edges };
		}
		const matchedNodeIds = new Set<string>();
		for (const node of kindMatched) {
			const hay =
				`${node.name} ${node.aliases.join(" ")} ${node.kindLabel} ${node.summary}`.toLowerCase();
			if (hay.includes(needle)) matchedNodeIds.add(node.id);
		}
		const matchedEdges: GraphEdge[] = [];
		for (const edge of fullGraph.edges) {
			if (!kindIdSet.has(edge.sourceId) || !kindIdSet.has(edge.targetId)) {
				continue;
			}
			const edgeHit =
				edge.label.toLowerCase().includes(needle) ||
				edge.note.toLowerCase().includes(needle);
			if (
				edgeHit ||
				matchedNodeIds.has(edge.sourceId) ||
				matchedNodeIds.has(edge.targetId)
			) {
				matchedEdges.push(edge);
				matchedNodeIds.add(edge.sourceId);
				matchedNodeIds.add(edge.targetId);
			}
		}
		const nodes = kindMatched.filter((node) => matchedNodeIds.has(node.id));
		return { nodes, edges: matchedEdges };
	}, [fullGraph, kindFilter, query, connectedOnly]);

	const layout = useMemo(
		() => computeRelationGraphLayout(filtered.nodes, filtered.edges),
		[filtered.nodes, filtered.edges],
	);

	const nodeById = useMemo(
		() => new Map(layout.nodes.map((node) => [node.id, node] as const)),
		[layout.nodes],
	);

	const effectiveSelectedId =
		selectedId !== null && nodeById.has(selectedId) ? selectedId : null;
	const selectedNode =
		effectiveSelectedId === null
			? null
			: (nodeById.get(effectiveSelectedId) ?? null);

	useEffect(() => {
		if (effectiveSelectedId === null) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (isImeComposing(event) || event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setSelectedId(null);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [effectiveSelectedId]);

	const selectedEdges = useMemo(() => {
		if (effectiveSelectedId === null) return [];
		return layout.edges.filter(
			(edge) =>
				edge.sourceId === effectiveSelectedId ||
				edge.targetId === effectiveSelectedId,
		);
	}, [layout.edges, effectiveSelectedId]);

	const neighborIds = useMemo(() => {
		const set = new Set<string>();
		if (effectiveSelectedId !== null) {
			set.add(effectiveSelectedId);
			for (const edge of selectedEdges) {
				set.add(edge.sourceId);
				set.add(edge.targetId);
			}
		}
		return set;
	}, [effectiveSelectedId, selectedEdges]);

	const parallelIndexByEdgeId = useMemo(() => {
		const groups = new Map<string, string[]>();
		for (const edge of layout.edges) {
			const key = pairKey(edge.sourceId, edge.targetId);
			const list = groups.get(key) ?? [];
			list.push(edge.id);
			groups.set(key, list);
		}
		const offsets = new Map<string, number>();
		for (const list of groups.values()) {
			if (list.length === 1) {
				const only = list[0];
				if (only !== undefined) offsets.set(only, 0);
				continue;
			}
			list.forEach((id, idx) => {
				const centered = idx - (list.length - 1) / 2;
				offsets.set(id, centered * 26);
			});
		}
		return offsets;
	}, [layout.edges]);

	const edgeVisuals = useMemo(() => {
		return layout.edges.flatMap((edge) => {
			const src = nodeById.get(edge.sourceId);
			const tgt = nodeById.get(edge.targetId);
			if (src === undefined || tgt === undefined) return [];
			const vx = tgt.x - src.x;
			const vy = tgt.y - src.y;
			const dist = Math.hypot(vx, vy) || 1;
			const bend = parallelIndexByEdgeId.get(edge.id) ?? 0;
			const nx = -vy / dist;
			const ny = vx / dist;
			const qx = round1((src.x + tgt.x) / 2 + nx * bend);
			const qy = round1((src.y + tgt.y) / 2 + ny * bend);
			const mx = round1(0.25 * src.x + 0.5 * qx + 0.25 * tgt.x);
			const my = round1(0.25 * src.y + 0.5 * qy + 0.25 * tgt.y);
			const dimmed =
				effectiveSelectedId !== null &&
				edge.sourceId !== effectiveSelectedId &&
				edge.targetId !== effectiveSelectedId;
			const shortLabel = truncateLabel(edge.label, 8);
			const pillW = Math.max(40, shortLabel.length * 12 + 14);
			return [
				{
					edge,
					src,
					tgt,
					qx,
					qy,
					mx,
					my,
					dimmed,
					shortLabel,
					pillW,
				},
			];
		});
	}, [layout.edges, nodeById, parallelIndexByEdgeId, effectiveSelectedId]);

	if (fullGraph.nodes.length === 0) {
		return (
			<div className="mem-col">
				<p className="v4empty">
					还没有可绘制的人物、地点或物品实体。继续推进剧情后，记忆百科与关系脉络会自动呈现在这里。
				</p>
				<div>
					<TLink
						className="btn sm"
						to={`/stories/${encodeURIComponent(storyId)}/play`}
					>
						回到故事
					</TLink>
				</div>
			</div>
		);
	}

	const hasIsolatedNodes = fullGraph.nodes.some((node) => node.degree === 0);
	const zoomPct = Math.round(zoom * 100);

	return (
		<div className="mem-col">
			<search className="mem-col" aria-label="筛选关系图谱">
				{/* biome-ignore lint/a11y/useSemanticElements: 筛选按钮组，避免无 legend 的 fieldset */}
				<div className="mem-row" role="group" aria-label="实体类型">
					{KIND_FILTERS.map((item) => (
						<button
							key={item.id}
							type="button"
							className="chip"
							aria-pressed={kindFilter === item.id}
							onClick={() => setKindFilter(item.id)}
						>
							{item.label} {kindCounts[item.id]}
						</button>
					))}
					{hasIsolatedNodes && fullGraph.edges.length > 0 ? (
						<button
							type="button"
							className="chip"
							aria-pressed={connectedOnly}
							onClick={() => setConnectedOnly((value) => !value)}
						>
							仅看有关联
						</button>
					) : null}
				</div>
				<div className="mem-row">
					<input
						type="search"
						className="v4in mem-grow"
						aria-label="筛选实体或关系"
						placeholder="搜索人物、地点、关系或说明…"
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
					{/* biome-ignore lint/a11y/useSemanticElements: 缩放按钮组，避免无 legend 的 fieldset */}
					<div className="mem-row" role="group" aria-label="图谱缩放">
						<button
							type="button"
							className="btn ghost sm"
							aria-label="缩小图谱"
							disabled={zoom <= 0.75}
							onClick={() => setZoom((z) => Math.max(0.75, round1(z - 0.25)))}
						>
							−
						</button>
						<span className="num mem-xs mem-zoom">{zoomPct}%</span>
						<button
							type="button"
							className="btn ghost sm"
							aria-label="放大图谱"
							disabled={zoom >= 2}
							onClick={() => setZoom((z) => Math.min(2, round1(z + 0.25)))}
						>
							+
						</button>
						{zoom !== 1 ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setZoom(1)}
							>
								重置
							</button>
						) : null}
					</div>
				</div>
			</search>

			<div className="mem-between mem-xs">
				<span className="muted">
					显示 {layout.nodes.length} 个实体 · {layout.edges.length} 条关系
				</span>
				<span className="mem-row" aria-label="连线张力图例">
					<span className="mem-leg" data-tension="3">
						高张力
					</span>
					<span className="mem-leg" data-tension="2">
						较强
					</span>
					<span className="mem-leg" data-tension="1">
						常规
					</span>
				</span>
			</div>

			{layout.nodes.length === 0 ? (
				<div className="mem-col">
					<p className="muted">没有匹配的实体或关系。</p>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => {
							setKindFilter("all");
							setQuery("");
							setConnectedOnly(false);
						}}
					>
						清空筛选
					</button>
				</div>
			) : (
				<div className="mem-graph-body">
					<section
						className="mem-graph-stage"
						// biome-ignore lint/a11y/noNoninteractiveTabindex: 可横滑图表容器需支持键盘聚焦滚动（WCAG 1.4.10）
						tabIndex={0}
						aria-label="关系图谱画布"
					>
						{/* biome-ignore lint/a11y/useKeyWithClickEvents: 已由 window 级 Escape 监听与详情头收起按钮提供键盘关闭 */}
						<svg
							className="mem-graph-svg"
							role="img"
							aria-label={`关系图谱：共 ${layout.nodes.length} 个实体与 ${layout.edges.length} 条关系`}
							viewBox={`0 0 ${layout.width} ${layout.height}`}
							style={{
								width: `${zoomPct}%`,
								minWidth: `${Math.round(Math.min(layout.width, GRAPH_MIN_READABLE_W) * zoom)}px`,
							}}
							onClick={(event) => {
								if (event.target === event.currentTarget) {
									setSelectedId(null);
								}
							}}
						>
							<title>故事实体关系图谱</title>
							<g className="mem-graph-edges">
								{edgeVisuals.map(({ edge, src, tgt, qx, qy, dimmed }) => (
									<g
										key={edge.id}
										className="mem-graph-edge"
										data-tension={edge.tension}
										data-dimmed={dimmed ? "true" : undefined}
									>
										<path
											d={`M ${src.x} ${src.y} Q ${qx} ${qy} ${tgt.x} ${tgt.y}`}
											fill="none"
										/>
										<title>
											{`${src.name} — ${edge.label} — ${tgt.name}（${TENSION_LABEL[edge.tension]}）${edge.note ? `：${edge.note}` : ""}`}
										</title>
									</g>
								))}
							</g>
							<g className="mem-graph-edge-labels">
								{edgeVisuals.map(
									({ edge, mx, my, dimmed, shortLabel, pillW }) => (
										<g
											key={`lbl:${edge.id}`}
											className="mem-graph-edge-label"
											data-tension={edge.tension}
											data-dimmed={dimmed ? "true" : undefined}
										>
											<rect
												className="mem-graph-edge-pill"
												x={round1(mx - pillW / 2)}
												y={round1(my - 10)}
												width={pillW}
												height={20}
												rx={10}
											/>
											<text
												className="mem-graph-edge-text"
												x={mx}
												y={round1(my + 3.5)}
												textAnchor="middle"
											>
												{shortLabel}
											</text>
										</g>
									),
								)}
							</g>
							<g className="mem-graph-nodes">
								{layout.nodes.map((node) => {
									const isSelected = effectiveSelectedId === node.id;
									const dimmed =
										effectiveSelectedId !== null && !neighborIds.has(node.id);
									const shortName = truncateLabel(node.name, 8);
									return (
										<g
											key={node.id}
											className="mem-graph-node"
											data-kind={node.kind}
											data-selected={isSelected ? "true" : undefined}
											data-dimmed={dimmed ? "true" : undefined}
											transform={`translate(${node.x}, ${node.y})`}
											// biome-ignore lint/a11y/useSemanticElements: SVG 内部不能放 HTML button，用可聚焦 g + 键盘事件
											role="button"
											tabIndex={0}
											aria-pressed={isSelected}
											aria-label={`${node.name}（${node.kindLabel}，${node.degree} 条关系）`}
											onClick={(event) => {
												event.stopPropagation();
												setSelectedId((cur) =>
													cur === node.id ? null : node.id,
												);
											}}
											onKeyDown={(event) => {
												if (event.key === "Enter") {
													event.preventDefault();
													setSelectedId((cur) =>
														cur === node.id ? null : node.id,
													);
												} else if (event.key === " ") {
													event.preventDefault();
												}
											}}
											onKeyUp={(event) => {
												if (event.key === " ") {
													setSelectedId((cur) =>
														cur === node.id ? null : node.id,
													);
												}
											}}
										>
											<title>
												{`${node.name} · ${node.kindLabel}${node.uptoFloor > 0 ? ` · 第 ${node.uptoFloor} 楼` : ""}`}
											</title>
											<circle
												className="mem-graph-node-focus"
												r={round1(node.radius + 5)}
											/>
											{isSelected ? (
												<circle
													className="mem-graph-node-ring"
													r={round1(node.radius + 5)}
												/>
											) : null}
											<circle className="mem-graph-node-dot" r={node.radius} />
											<text
												className="mem-graph-node-badge"
												y={4}
												textAnchor="middle"
											>
												{KIND_BADGE[node.kind]}
											</text>
											<text
												className="mem-graph-node-name"
												y={round1(node.radius + 14)}
												textAnchor="middle"
											>
												{shortName}
											</text>
										</g>
									);
								})}
							</g>
						</svg>
						{layout.edges.length === 0 ? (
							<p className="muted mem-xs mem-graph-hint">
								暂未提取到实体间的连线关系；继续推进剧情或补充设定后，连线会自动出现。
							</p>
						) : null}
					</section>

					<aside className="mem-box" aria-label="节点详情">
						{selectedNode === null ? (
							<div className="mem-col">
								<p className="muted">
									点击图谱中的任意节点，查看实体简介、关联张力与正文出处。
								</p>
								<div className="mem-row">
									{layout.nodes.slice(0, 8).map((node) => (
										<button
											key={node.id}
											type="button"
											className="chip"
											onClick={() => setSelectedId(node.id)}
										>
											{node.name}
										</button>
									))}
								</div>
							</div>
						) : (
							<div className="mem-col">
								<div className="mem-between mem-h3">
									<div>
										<h3>{selectedNode.name}</h3>
										<span className="pill teal">{selectedNode.kindLabel}</span>
									</div>
									<div className="mem-row">
										{selectedNode.pageId !== null ? (
											<button
												type="button"
												className="btn sm"
												onClick={() => {
													if (selectedNode.pageId !== null) {
														onOpenPage(selectedNode.pageId);
													}
												}}
											>
												查看百科
											</button>
										) : null}
										{selectedNode.uptoFloor > 0 ? (
											<TLink
												className="btn ghost sm"
												to={playFloorPath(storyId, selectedNode.uptoFloor)}
											>
												第 {selectedNode.uptoFloor} 楼
											</TLink>
										) : null}
										<button
											type="button"
											className="btn ghost sm"
											aria-label="收起节点详情"
											onClick={() => setSelectedId(null)}
										>
											收起
										</button>
									</div>
								</div>
								{selectedNode.summary !== "" ? (
									<p className="mem-graph-note">{selectedNode.summary}</p>
								) : null}
								<div className="label">关联关系（{selectedEdges.length}）</div>
								{selectedEdges.length === 0 ? (
									<p className="muted">该实体暂未与其他条目建立连线。</p>
								) : (
									<ul className="mem-graph-rel-list">
										{selectedEdges.map((edge) => {
											const otherId =
												edge.sourceId === selectedNode.id
													? edge.targetId
													: edge.sourceId;
											const other = nodeById.get(otherId);
											return (
												<li key={edge.id}>
													<div className="mem-row">
														<button
															type="button"
															className="mem-floor-link mem-graph-rel-peer"
															onClick={() => setSelectedId(otherId)}
														>
															{other?.name ?? otherId}
														</button>
														<span
															className={`pill ${edge.tension === 3 ? "gold" : "mute"}`}
														>
															{edge.label}
														</span>
														<span className="num muted">
															{TENSION_LABEL[edge.tension]}
														</span>
														{edge.floorNo !== null && edge.floorNo > 0 ? (
															<TLink
																className="num mem-floor-link"
																to={playFloorPath(storyId, edge.floorNo)}
															>
																第 {edge.floorNo} 楼
															</TLink>
														) : null}
													</div>
													{edge.note !== "" ? (
														<p className="muted mem-graph-note">{edge.note}</p>
													) : null}
												</li>
											);
										})}
									</ul>
								)}
							</div>
						)}
					</aside>
				</div>
			)}
		</div>
	);
}
