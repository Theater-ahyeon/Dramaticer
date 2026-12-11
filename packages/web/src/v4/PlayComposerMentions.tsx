import type {
	ContextReinjectItem,
	StoryCluesView,
	StoryDockView,
	StoryEntitiesView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { FloorMeta, PathNode } from "./FloorRow";
import { localizeDisplayValue, localizeFieldName } from "./memory-localize";
import { errorText, showValue, useToast } from "./ui";

type Entity = StoryEntitiesView["entities"][number];
type LedgerClue = StoryCluesView["clues"][number];

const REINJECT_COUNT_BY_STORY = new Map<string, number>();
const REINJECT_EVENT = "dramaticer:reinject-queue-change";

export function getStoryReinjectCount(storyId: string): number {
	return REINJECT_COUNT_BY_STORY.get(storyId) ?? 0;
}

function publishReinjectCount(storyId: string, count: number): void {
	REINJECT_COUNT_BY_STORY.set(storyId, count);
	if (typeof window !== "undefined") {
		window.dispatchEvent(
			new CustomEvent<{ readonly storyId: string; readonly count: number }>(
				REINJECT_EVENT,
				{ detail: { storyId, count } },
			),
		);
	}
}

export function onStoryReinjectCountChange(
	storyId: string,
	listener: (count: number) => void,
): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (event: Event) => {
		const detail = (
			event as CustomEvent<{
				readonly storyId: string;
				readonly count: number;
			}>
		).detail;
		if (detail?.storyId === storyId) {
			listener(detail.count);
		}
	};
	window.addEventListener(REINJECT_EVENT, handler);
	return () => window.removeEventListener(REINJECT_EVENT, handler);
}

export interface ParsedInlineOoc {
	readonly hasInlineOoc: boolean;
	readonly prose: string;
	readonly ooc: string;
	readonly isPureOoc: boolean;
}

const INLINE_OOC_RE = /(?:\(\(([^()]+?)\)\)|（（([^（）]+?)））)/g;

/**
 * 识别自然括号场外指令 `((...))` 或 `（（...））`：
 * - 若同时含正文与括号指令，拆分为正文 + 本轮 `oocDirective`；
 * - 若整条输入只有括号指令，自动识别为纯 OOC（`director_cue`）。
 */
export function extractInlineOoc(raw: string): ParsedInlineOoc {
	const directives: string[] = [];
	const stripped = raw.replace(
		INLINE_OOC_RE,
		(_full, ascii: string | undefined, fullwidth: string | undefined) => {
			const inner = (ascii ?? fullwidth ?? "").trim();
			if (inner.length > 0) directives.push(inner);
			return "";
		},
	);
	if (directives.length === 0) {
		return {
			hasInlineOoc: false,
			prose: raw,
			ooc: "",
			isPureOoc: false,
		};
	}
	const prose = stripped.replace(/[ \t]{2,}/g, " ").trim();
	const ooc = directives.join("；");
	return {
		hasInlineOoc: true,
		prose,
		ooc,
		isPureOoc: prose.length === 0,
	};
}

export interface AtMentionMatch {
	readonly start: number;
	readonly end: number;
	readonly query: string;
}

/** 检测光标前的 `@` 触发词（支持位于行首或空白/标点之后，不误伤邮箱地址）。 */
export function detectAtMentionQuery(
	text: string,
	cursorPos: number,
): AtMentionMatch | null {
	const safePos = Math.max(0, Math.min(cursorPos, text.length));
	const before = text.slice(0, safePos);
	const match = /(^|[\s，。！？、；：（(\[])@([^\s@]{0,24})$/.exec(before);
	if (match === null) return null;
	const prefixLen = (match[1] ?? "").length;
	const start = match.index + prefixLen;
	return {
		start,
		end: safePos,
		query: (match[2] ?? "").trim(),
	};
}

export interface MentionCandidate {
	readonly key: string;
	readonly kind: "character" | "location" | "clue" | "secret" | "floor";
	readonly kindLabel: string;
	readonly label: string;
	readonly hint: string;
	readonly content: string;
	readonly source: string;
}

function compactText(raw: string, maxLen: number): string {
	const flat = raw
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return flat.length <= maxLen ? flat : `${flat.slice(0, maxLen).trimEnd()}…`;
}

export function buildMentionCandidates({
	entities,
	dock,
	clues,
	nodes,
	metaById,
	query,
}: {
	readonly entities: readonly Entity[];
	readonly dock: StoryDockView | null;
	readonly clues: readonly LedgerClue[];
	readonly nodes: readonly PathNode[];
	readonly metaById: ReadonlyMap<string, FloorMeta>;
	readonly query: string;
}): MentionCandidate[] {
	const needle = query.trim().toLowerCase();
	const out: MentionCandidate[] = [];
	const seenEntity = new Set<string>();

	const presentByName = new Map(
		(dock?.present ?? []).map((actor) => [actor.name, actor] as const),
	);

	// 1. 实体（人物 / 地点 / 物品等）
	for (const ent of entities) {
		if (seenEntity.has(ent.name)) continue;
		seenEntity.add(ent.name);
		const actor = presentByName.get(ent.name);
		const nowSummary =
			actor !== undefined && actor.now.length > 0
				? actor.now
						.slice(0, 3)
						.map(
							(n) =>
								`${localizeFieldName(n.item)}：${showValue(localizeDisplayValue(n.value))}`,
						)
						.join("；")
				: "";
		const stateLine = [
			actor?.want ? `当前意图：${actor.want}` : "",
			nowSummary,
			ent.description ? compactText(ent.description, 80) : "",
		]
			.filter(Boolean)
			.join("；");
		const isLoc = ent.kind === "location";
		out.push({
			key: `ent:${ent.id}`,
			kind: isLoc ? "location" : "character",
			kindLabel: isLoc ? "地点" : "人物",
			label: ent.name,
			hint: compactText(stateLine || "提醒本轮关注该设定", 38),
			content: stateLine
				? `【本轮强注 · ${ent.name}】${stateLine}`
				: `【本轮强注 · ${ent.name}】请在本轮自然承接与「${ent.name}」相关的状态与细节。`,
			source: `mention:${ent.kind}:${ent.id}`,
		});
	}

	// 补充 dock.present 中尚未进入实体表的人物
	for (const actor of dock?.present ?? []) {
		if (seenEntity.has(actor.name)) continue;
		seenEntity.add(actor.name);
		const nowText = actor.now
			.slice(0, 3)
			.map(
				(n) =>
					`${localizeFieldName(n.item)}：${showValue(localizeDisplayValue(n.value))}`,
			)
			.join("；");
		const summary = [actor.want ? `意图：${actor.want}` : "", nowText]
			.filter(Boolean)
			.join("；");
		out.push({
			key: `present:${actor.name}`,
			kind: "character",
			kindLabel: "在场",
			label: actor.name,
			hint: compactText(summary || "当前在场人物", 38),
			content: summary
				? `【本轮强注 · 在场人物 ${actor.name}】${summary}`
				: `【本轮强注 · 在场人物 ${actor.name}】`,
			source: `mention:present:${actor.name}`,
		});
	}

	// 2. 秘密
	for (const secret of dock?.secrets ?? []) {
		const knowers =
			secret.knowers.length > 0 ? `知情：${secret.knowers.join("、")}` : "";
		out.push({
			key: `sec:${secret.id}`,
			kind: "secret",
			kindLabel: "秘密",
			label: compactText(secret.text, 20),
			hint: compactText(knowers || "严守信息差", 38),
			content: `【本轮强注 · 秘密与信息差】${secret.text}${knowers ? `（${knowers}）` : ""}`,
			source: `mention:secret:${secret.id}`,
		});
	}

	// 3. 未收伏笔 / 线索
	for (const clue of clues) {
		const title = (clue.text ?? clue.id).trim();
		if (title === "") continue;
		out.push({
			key: `clue:${clue.id}`,
			kind: "clue",
			kindLabel: "伏笔",
			label: compactText(title, 22),
			hint: clue.status ? `状态：${clue.status}` : "未收伏笔",
			content: `【本轮强注 · 伏笔线索】${title}`,
			source: `mention:clue:${clue.id}`,
		});
	}

	// 4. 历史楼层（支持 @#3、@第3楼 或内容关键词）
	const floorQueryMode =
		needle.startsWith("#") || needle.startsWith("第") || /^\d+$/.test(needle);
	const recentNodes = [...nodes].reverse().slice(0, floorQueryMode ? 60 : 12);
	for (const node of recentNodes) {
		const no = metaById.get(node.id)?.no;
		if (no === undefined) continue;
		const excerpt = compactText(node.raw, 48);
		if (excerpt === "") continue;
		out.push({
			key: `floor:${node.id}`,
			kind: "floor",
			kindLabel: `#第${no}楼`,
			label: `第 ${no} 楼`,
			hint: excerpt,
			content: `【本轮强注 · 回顾第 ${no} 楼】${compactText(node.raw, 220)}`,
			source: `mention:floor:${node.id}`,
		});
	}

	if (needle === "") {
		return out.slice(0, 8);
	}
	const cleanNum = needle.replace(/^[#第]/, "").replace(/楼$/, "");
	return out
		.filter((item) => {
			if (item.label.toLowerCase().includes(needle)) return true;
			if (item.kindLabel.toLowerCase().includes(needle)) return true;
			if (item.hint.toLowerCase().includes(needle)) return true;
			if (
				item.kind === "floor" &&
				cleanNum !== "" &&
				item.label.includes(cleanNum)
			) {
				return true;
			}
			return false;
		})
		.slice(0, 8);
}

/** 管理输入台 `@` 记忆联想与 `reinject` 队列同步（零额外模型开销，发完自动清空）。 */
export function useComposerMentions({
	storyId,
	dock,
	dockTick,
	nodes,
	metaById,
	busy,
	text,
	cursorPos,
	onReplaceRange,
}: {
	readonly storyId: string;
	readonly dock: StoryDockView | null;
	readonly dockTick: number;
	readonly nodes: readonly PathNode[];
	readonly metaById: ReadonlyMap<string, FloorMeta>;
	readonly busy: boolean;
	readonly text: string;
	readonly cursorPos: number;
	readonly onReplaceRange: (start: number, end: number) => void;
}) {
	const toast = useToast();
	const [reinjects, setReinjects] = useState<readonly ContextReinjectItem[]>(
		[],
	);
	const [entities, setEntities] = useState<readonly Entity[]>([]);
	const [clues, setClues] = useState<readonly LedgerClue[]>([]);
	const [dismissedAt, setDismissedAt] = useState<number | null>(null);
	const [activeIdx, setActiveIdx] = useState(0);
	const loadedForRef = useRef<string | null>(null);

	const match = useMemo(
		() => (busy ? null : detectAtMentionQuery(text, cursorPos)),
		[busy, text, cursorPos],
	);
	const open = match !== null && dismissedAt !== match.start;

	// 同步当前故事待注入队列（回合落定后自动清空）。
	// biome-ignore lint/correctness/useExhaustiveDependencies: dockTick 作为回合刷新信号触发重拉待注入队列
	useEffect(() => {
		let alive = true;
		void api
			.listContextReinjects(storyId)
			.then((view) => {
				if (!alive) return;
				setReinjects(view.items);
				publishReinjectCount(storyId, view.items.length);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [storyId, dockTick]);

	// 首次输入 `@` 时懒加载实体与未收线索，避免首屏额外请求。
	useEffect(() => {
		if (!open || loadedForRef.current === storyId) return;
		loadedForRef.current = storyId;
		let alive = true;
		void Promise.all([
			api.getEntities(storyId).catch(() => null),
			api.getClues(storyId).catch(() => null),
		]).then(([entView, clueView]) => {
			if (!alive) return;
			if (entView !== null) setEntities(entView.entities);
			if (clueView !== null) setClues(clueView.clues);
		});
		return () => {
			alive = false;
		};
	}, [open, storyId]);

	// 换故事时清空局部缓存。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换 storyId 时重置局部实体与线索缓存
	useEffect(() => {
		loadedForRef.current = null;
		setEntities([]);
		setClues([]);
		setDismissedAt(null);
	}, [storyId]);

	const items = useMemo(
		() =>
			open && match !== null
				? buildMentionCandidates({
						entities,
						dock,
						clues,
						nodes,
						metaById,
						query: match.query,
					})
				: [],
		[open, match, entities, dock, clues, nodes, metaById],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 联想列表变化时重置高亮项
	useEffect(() => {
		setActiveIdx(0);
	}, [match?.query, open]);

	const pickCandidate = useCallback(
		async (item: MentionCandidate) => {
			if (match !== null) {
				onReplaceRange(match.start, match.end);
			}
			setDismissedAt(null);
			try {
				const view = await api.reinjectContext(storyId, {
					label: `${item.kindLabel}·${item.label}`,
					content: item.content,
					source: item.source,
				});
				setReinjects(view.items);
				publishReinjectCount(storyId, view.items.length);
				toast(`已加入本轮强注：${item.label}`);
			} catch (error) {
				toast(errorText(error));
			}
		},
		[match, onReplaceRange, storyId, toast],
	);

	const removeReinject = useCallback(
		async (id: string) => {
			try {
				const view = await api.cancelContextReinject(storyId, id);
				setReinjects(view.items);
				publishReinjectCount(storyId, view.items.length);
			} catch (error) {
				toast(errorText(error));
			}
		},
		[storyId, toast],
	);

	const dismiss = useCallback(() => {
		if (match !== null) setDismissedAt(match.start);
	}, [match]);

	return {
		items,
		activeIdx,
		setActiveIdx,
		reinjects,
		pickCandidate,
		removeReinject,
		dismiss,
	};
}

export function PlayComposerMentionMenu({
	items,
	activeIndex,
	onHoverIndex,
	onPick,
}: {
	readonly items: readonly MentionCandidate[];
	readonly activeIndex: number;
	readonly onHoverIndex: (index: number) => void;
	readonly onPick: (item: MentionCandidate) => void;
}) {
	if (items.length === 0) return null;
	return (
		<section
			className="slash-menu mention-menu"
			aria-label="提及并强注本轮记忆"
			data-testid="composer-mention-menu"
		>
			{items.map((item, idx) => (
				<button
					key={item.key}
					type="button"
					aria-pressed={idx === activeIndex}
					className={idx === activeIndex ? "slash-item active" : "slash-item"}
					onMouseEnter={() => onHoverIndex(idx)}
					onClick={() => onPick(item)}
				>
					<span className="mention-kind">{item.kindLabel}</span>
					<strong>{item.label}</strong>
					<span className="slash-hint">{item.hint}</span>
				</button>
			))}
		</section>
	);
}

export function PlayComposerReinjectBar({
	items,
	onRemove,
}: {
	readonly items: readonly ContextReinjectItem[];
	readonly onRemove: (id: string) => void;
}) {
	if (items.length === 0) return null;
	return (
		<div
			className="cmp-reinject-bar"
			data-testid="composer-reinject-bar"
			aria-label="本轮强注记忆"
		>
			<span className="cmp-reinject-lbl">本轮强注</span>
			{items.map((item) => (
				<span
					key={item.id}
					className="cmp-reinject-chip"
					title={item.content ?? item.label}
				>
					<span>📌 {item.label}</span>
					<button
						type="button"
						className="cmp-reinject-x"
						aria-label={`移除本轮强注：${item.label}`}
						onClick={() => onRemove(item.id)}
					>
						×
					</button>
				</span>
			))}
		</div>
	);
}

export function InlineOocPreviewBar({
	parsed,
}: {
	readonly parsed: ParsedInlineOoc;
}) {
	if (!parsed.hasInlineOoc) return null;
	return (
		<output className="cmp-inline-ooc" data-testid="inline-ooc-pill">
			<span>
				✦ 已识别{parsed.isPureOoc ? "纯场外指令" : "附带场外指令"}：{parsed.ooc}
			</span>
		</output>
	);
}
