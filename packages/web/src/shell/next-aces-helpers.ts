import type {
	ContextDetailBlock,
	ContextDetailDroppedItem,
	FloorMetaView,
	JsonValue,
	KnowledgeView,
	StagePanelView,
	StoryLoreView,
	StoryMemoryView,
	StoryPathNode,
	WorldCodexView,
} from "@dramaticer/protocol";
import { api } from "../api";
import type { EntityTextMatch } from "../lib/entity-matcher";
import type { EntityQuickCardState } from "./NextPlayOverlays";

export const ADD_NAMESPACE_OPTIONS = [
	{ id: "character", label: "人物" },
	{ id: "scene", label: "场景" },
	{ id: "item", label: "物品" },
	{ id: "time", label: "时间" },
	{ id: "relation", label: "关系" },
] as const;

export function parseInputJsonValue(raw: string): JsonValue {
	const trimmed = raw.trim();
	if (trimmed === "true") return true;
	if (trimmed === "false") return false;
	if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
		const num = Number(trimmed);
		if (Number.isFinite(num)) return num;
	}
	if (
		(trimmed.startsWith("{") && trimmed.endsWith("}")) ||
		(trimmed.startsWith("[") && trimmed.endsWith("]"))
	) {
		try {
			return JSON.parse(trimmed) as JsonValue;
		} catch {
			return trimmed;
		}
	}
	return trimmed;
}

export function formatEditableValue(value: JsonValue): string {
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean")
		return String(value);
	return value === null ? "" : JSON.stringify(value);
}

export function normName(value: string): string {
	return value.trim().toLowerCase();
}

export interface CodexRelationItem {
	readonly id: string;
	readonly direction: "outgoing" | "incoming";
	readonly otherName: string;
	readonly relationType: string;
	readonly note?: string;
}

export interface CodexFalseBeliefItem {
	readonly secretText: string;
	readonly belief: string;
}

export interface CodexQuickCardDetail {
	readonly match: EntityTextMatch;
	readonly x: number;
	readonly y: number;
	readonly loading: boolean;
	readonly roleLabel: string | null;
	readonly summary: string | null;
	readonly publicProfile: string | null;
	readonly habits: readonly string[];
	readonly relations: readonly CodexRelationItem[];
	readonly secrets: readonly string[];
	readonly falseBeliefs: readonly CodexFalseBeliefItem[];
}

export interface TopbarCacheStats {
	readonly nodeId: string;
	readonly cachedTokensRate: number | null;
	readonly prefixStabilityRate: number | null;
	readonly hitTokens: number | null;
	readonly promptTokens: number | null;
}

const ROLE_LABELS: Record<string, string> = {
	protagonist: "主角",
	main: "主要人物",
	major: "主要人物",
	supporting: "配角",
	antagonist: "对手",
	mentioned: "提及",
};

export function extractCodexDetails(params: {
	readonly card: EntityQuickCardState;
	readonly codex: WorldCodexView | null;
	readonly memory: StoryMemoryView | null;
	readonly knowledge: KnowledgeView | null;
	readonly loading: boolean;
}): CodexQuickCardDetail {
	const { card, codex, memory, knowledge, loading } = params;
	const targetNorm = normName(card.match.entityName);
	const profiles = codex?.profiles ?? [];
	const profile =
		profiles.find(
			(p) =>
				p.entityId === card.match.entityId ||
				normName(p.name) === targetNorm ||
				p.aliases.some((a) => normName(a) === targetNorm),
		) ?? null;
	const wikiPage =
		(memory?.pages ?? []).find(
			(p) =>
				p.id === card.match.entityId ||
				normName(p.name) === targetNorm ||
				(profile !== null && normName(p.name) === normName(profile.name)),
		) ?? null;
	const norms = new Set<string>([targetNorm]);
	if (profile) {
		norms.add(normName(profile.name));
		for (const alias of profile.aliases) norms.add(normName(alias));
	}
	const resolvedId = profile?.entityId ?? card.match.entityId;
	const relations: CodexRelationItem[] = [];
	for (const rel of codex?.relations ?? []) {
		if (
			rel.sourceEntityId === resolvedId ||
			norms.has(normName(rel.sourceName))
		) {
			relations.push({
				id: rel.id,
				direction: "outgoing",
				otherName: rel.targetName,
				relationType: rel.relationType,
				note: rel.note,
			});
		} else if (
			rel.targetEntityId === resolvedId ||
			norms.has(normName(rel.targetName))
		) {
			relations.push({
				id: rel.id,
				direction: "incoming",
				otherName: rel.sourceName,
				relationType: rel.relationType,
				note: rel.note,
			});
		}
	}
	const secrets: string[] = [];
	const seenSecrets = new Set<string>();
	const pushSecret = (text: string) => {
		const clean = text.trim();
		if (clean && !seenSecrets.has(clean)) {
			seenSecrets.add(clean);
			secrets.push(clean);
		}
	};
	const falseBeliefs: CodexFalseBeliefItem[] = [];
	const seenBeliefs = new Set<string>();
	const pushBelief = (secretText: string, belief: string) => {
		const cleanBelief = belief.trim();
		const cleanSecret = secretText.trim();
		const key = `${cleanSecret}\u0000${cleanBelief}`;
		if (cleanBelief && !seenBeliefs.has(key)) {
			seenBeliefs.add(key);
			falseBeliefs.push({ secretText: cleanSecret, belief: cleanBelief });
		}
	};
	for (const s of memory?.secrets ?? []) {
		if (s.knowers.some((k) => norms.has(normName(k)))) pushSecret(s.text);
		for (const [actor, belief] of Object.entries(s.mistakenBeliefs)) {
			if (norms.has(normName(actor))) pushBelief(s.text, belief);
		}
	}
	for (const p of profiles) {
		for (const s of p.secrets) {
			if (s.knownBy.some((k) => k === resolvedId || norms.has(normName(k))))
				pushSecret(s.fact);
			for (const [actor, belief] of Object.entries(s.mistakenBeliefs ?? {})) {
				if (actor === resolvedId || norms.has(normName(actor)))
					pushBelief(s.fact, belief);
			}
		}
	}
	for (const known of knowledge?.selected?.known ?? []) pushSecret(known.text);
	for (const mistaken of knowledge?.selected?.mistaken ?? [])
		pushBelief(mistaken.text, mistaken.belief);
	return {
		match: card.match,
		x: card.x,
		y: card.y,
		loading,
		roleLabel: profile ? (ROLE_LABELS[profile.roleInStory] ?? null) : null,
		summary: profile?.summary.trim() || wikiPage?.lead.trim() || null,
		publicProfile:
			profile?.publicProfile.trim() || profile?.deepProfile.trim() || null,
		habits: profile?.habits ?? [],
		relations,
		secrets,
		falseBeliefs,
	};
}

export function deriveLatestCacheStats(
	nodes: readonly StoryPathNode[],
	floorMetaById: ReadonlyMap<string, FloorMetaView>,
): TopbarCacheStats | null {
	for (let i = nodes.length - 1; i >= 0; i -= 1) {
		const node = nodes[i];
		if (!node || node.role !== "assistant") continue;
		const meta = floorMetaById.get(node.id);
		const cost = meta?.cost;
		if (!cost) continue;
		const hitTokens =
			cost.cache?.hitTokens ??
			(typeof cost.cached === "number" ? cost.cached : null);
		const promptTokens =
			cost.cache?.promptTokens ??
			(typeof cost.input === "number" ? cost.input : null);
		const cachedTokensRate =
			cost.cache?.cachedTokensRate ??
			cost.cachedTokensRate ??
			(hitTokens !== null && promptTokens !== null && promptTokens > 0
				? hitTokens / promptTokens
				: null);
		const prefixStabilityRate =
			cost.cache?.prefixStabilityRate ?? cost.prefixStabilityRate ?? null;
		if (
			cachedTokensRate === null &&
			prefixStabilityRate === null &&
			promptTokens === null
		)
			continue;
		return {
			nodeId: node.id,
			cachedTokensRate,
			prefixStabilityRate,
			hitTokens,
			promptTokens,
		};
	}
	return null;
}

export function collectStageHudHighlights(
	panels: readonly StagePanelView[],
): string[] {
	const pills: string[] = [];
	for (const panel of panels) {
		for (const sec of panel.sections) {
			for (const w of sec.widgets) {
				if (w.kind === "kv_grid") {
					for (const item of w.items.slice(0, 2))
						pills.push(`${item.label}:${item.value}`);
				} else if (w.kind === "stat_bars") {
					for (const bar of w.items.slice(0, 2))
						pills.push(`${bar.label} ${bar.displayValue}`);
				}
				if (pills.length >= 3) return pills;
			}
		}
	}
	return pills;
}

export function zoneTierBadge(block: ContextDetailBlock): {
	readonly tier: string;
	readonly isCold: boolean;
} {
	if (block.zone === "coldPrefix")
		return { tier: "L0 冷前缀（可缓存）", isCold: true };
	if (block.zone === "chapterArchive")
		return { tier: "L1 章节归档（稳定）", isCold: true };
	if (block.zone === "history") return { tier: "L1 对话历史", isCold: false };
	if (block.zone === "hotSuffix")
		return { tier: "L2 热尾缀（每轮可变）", isCold: false };
	return { tier: "L2 写作契约", isCold: false };
}

export async function resolveDroppedFullContent(
	storyId: string,
	item: ContextDetailDroppedItem,
): Promise<string | undefined> {
	const truncated =
		!item.preview || item.preview.endsWith("…") || item.preview.endsWith("...");
	if (!truncated && item.preview) return item.preview;
	const itemLabels = new Set(item.items.map((sub) => sub.label));
	const sourceLoreIds = new Set<string>();
	for (const sub of item.items) {
		if (sub.source.kind === "lore") sourceLoreIds.add(sub.source.id);
	}
	const [loreRes, memRes] = await Promise.allSettled([
		item.page === "lore" || sourceLoreIds.size > 0
			? api.getLore(storyId)
			: Promise.resolve<StoryLoreView | null>(null),
		item.page === "memory"
			? api.getStoryMemory(storyId)
			: Promise.resolve<StoryMemoryView | null>(null),
	]);
	if (loreRes.status === "fulfilled" && loreRes.value) {
		const matched = loreRes.value.entries.filter(
			(e) =>
				sourceLoreIds.has(e.id) ||
				itemLabels.has(e.name) ||
				e.name === item.label,
		);
		if (matched.length > 0) {
			return matched
				.map((e) => (e.name ? `【${e.name}】\n${e.content}` : e.content))
				.join("\n\n");
		}
	}
	if (memRes.status === "fulfilled" && memRes.value) {
		const matchedPages = memRes.value.pages.filter(
			(p) => itemLabels.has(p.name) || p.name === item.label,
		);
		if (matchedPages.length > 0) {
			return matchedPages
				.map((p) => {
					const body =
						p.lead ||
						p.sections
							.flatMap((sec) => sec.statements.map((st) => st.text))
							.join("；");
					return `${p.name}：${body}`;
				})
				.join("\n");
		}
	}
	return item.preview ?? undefined;
}
