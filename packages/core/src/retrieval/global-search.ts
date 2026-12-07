import {
	extractCjkBigrams,
	normalizeRetrievalText,
} from "../domain/retrieval.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineRole } from "../timeline.js";

/** 全局跨故事检索的单条命中类型。 */
export type GlobalSearchHitKind = "prose" | "entity" | "world_axiom" | "lore";

/** 全局跨故事检索的分组键：故事正文 / 记忆百科 / 世界设定。 */
export type GlobalSearchGroupKey = "prose" | "memory" | "world";

export interface GlobalSearchHit {
	readonly id: string;
	readonly kind: GlobalSearchHitKind;
	readonly storyId: string;
	readonly storyTitle: string;
	readonly nodeId: string | null;
	readonly floorNo: number | null;
	readonly entityId: string | null;
	readonly entryId: string | null;
	readonly title: string;
	readonly snippet: string;
	readonly role?: TimelineRole;
}

export interface GlobalSearchGroup {
	readonly key: GlobalSearchGroupKey;
	readonly label: string;
	readonly hits: readonly GlobalSearchHit[];
}

export interface GlobalSearchOptions {
	readonly limit?: number;
	readonly storyId?: string;
}

export interface GlobalSearchResult {
	readonly query: string;
	readonly total: number;
	readonly groups: readonly GlobalSearchGroup[];
}

export const DEFAULT_GLOBAL_SEARCH_LIMIT = 30;
export const MAX_GLOBAL_SEARCH_LIMIT = 100;

const MAX_SNIPPET = 120;
const NON_PROSE_TAG_RE =
	/^(?:style|script|thinking|think|reasoning|thought|analysis|scratchpad|reflection|progress|tucao|advice|status|options|state_update|plot_note|background|updatevariable|jsonpatch|状态栏|选项|选择|变量更新|思考|分析|[\w-]*planning[\w~-]*)$/i;
const KIND_LABEL: Readonly<Record<string, string>> = {
	character: "人物",
	location: "地点",
	item: "物品",
	faction: "势力",
	lore: "设定",
};
const ROLE_LABEL: Readonly<Record<TimelineRole, string>> = {
	assistant: "正文",
	user: "我",
	system: "系统",
};
const NO_REFS = {
	nodeId: null,
	floorNo: null,
	entityId: null,
	entryId: null,
} as const;

interface SearchCtx {
	readonly store: StoryStore;
	readonly query: string;
	readonly terms: readonly string[];
	readonly limit: number;
	readonly storyId: string | null;
}

type SqlRec = Record<string, unknown>;
const isRec = (v: unknown): v is SqlRec =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const str = (r: SqlRec, k: string): string =>
	typeof r[k] === "string" ? r[k] : "";
const num = (r: SqlRec, k: string): number =>
	typeof r[k] === "number" && Number.isFinite(r[k]) ? r[k] : 0;
const roleOf = (r: SqlRec, k: string): TimelineRole =>
	r[k] === "user" || r[k] === "assistant" || r[k] === "system"
		? r[k]
		: "assistant";
const quoteFts = (tok: string): string => `"${tok.replaceAll('"', '""')}"`;
const escLike = (t: string): string => `%${t.replace(/[\\%_]/g, "\\$&")}%`;
const splitTerms = (raw: string): readonly string[] =>
	raw.trim().split(/\s+/).filter(Boolean).slice(0, 6);
const queryRecs = (
	store: StoryStore,
	sql: string,
	...params: unknown[]
): SqlRec[] =>
	store.extensionDb
		.prepare(sql)
		.all(...params)
		.filter(isRec);

/** 构造安全的 FTS5 查询计划：规范化去标点并用双引号包裹词元，杜绝 FTS 特殊符号引发 SQL 报错。 */
export function buildSafeGlobalFtsPlan(rawQuery: string): {
	readonly trigramQuery: string | null;
	readonly bigramQuery: string | null;
} | null {
	const trimmed = rawQuery.trim();
	if (!trimmed) return null;
	const segs = splitTerms(trimmed).map(normalizeRetrievalText).filter(Boolean);
	const whole = normalizeRetrievalText(trimmed);
	if (whole && !segs.includes(whole)) segs.push(whole);
	const tri = new Set<string>();
	const bi = new Set<string>();
	for (const seg of segs) {
		const chars = [...seg];
		for (let i = 0; i + 3 <= chars.length; i += 1)
			tri.add(chars.slice(i, i + 3).join(""));
		for (const g of extractCjkBigrams(seg)) bi.add(g);
	}
	const [triList, biList] = [[...tri].slice(0, 24), [...bi].slice(0, 24)];
	if (!triList.length && !biList.length) return null;
	return {
		trigramQuery: triList.length ? triList.map(quoteFts).join(" OR ") : null,
		bigramQuery: biList.length ? biList.map(quoteFts).join(" OR ") : null,
	};
}

function stripNonProse(raw: string): string {
	let text = raw.replace(/```[\s\S]*?```/g, " ");
	for (let i = 0; i < 6; i += 1) {
		const next = text.replace(
			/<([^\s/>]+)[^>]*>[\s\S]*?<\/\1>/g,
			(w, tag: string) => (NON_PROSE_TAG_RE.test(tag) ? " " : w),
		);
		if (next === text) break;
		text = next;
	}
	return text
		.replace(/<[^>]+>/g, " ")
		.replace(/[*_`#>~]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

const countHits = (text: string, terms: readonly string[]): number => {
	const low = text.toLowerCase();
	return terms.reduce((n, t) => n + (low.includes(t.toLowerCase()) ? 1 : 0), 0);
};

function buildSnippet(text: string, terms: readonly string[]): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (clean.length <= MAX_SNIPPET) return clean;
	const low = clean.toLowerCase();
	let hitIdx = -1;
	let hitLen = 0;
	for (const t of terms) {
		const idx = low.indexOf(t.toLowerCase());
		if (idx >= 0 && (hitIdx < 0 || idx < hitIdx)) {
			hitIdx = idx;
			hitLen = t.length;
		}
	}
	if (hitIdx < 0) return `${clean.slice(0, MAX_SNIPPET).trimEnd()}…`;
	const start = Math.max(
		0,
		hitIdx - Math.max(12, Math.floor((MAX_SNIPPET - hitLen) * 0.35)),
	);
	const end = Math.min(clean.length, start + MAX_SNIPPET);
	return `${start > 0 ? "…" : ""}${clean.slice(start, end).trim()}${end < clean.length ? "…" : ""}`;
}

function likePred(
	terms: readonly string[],
	cols: readonly string[],
	extra?: string,
): { readonly sql: string; readonly params: string[] } {
	const clauses: string[] = [];
	const params: string[] = [];
	for (const term of terms) {
		const pat = escLike(term);
		const parts = cols.map((c) => `LOWER(${c}) LIKE LOWER(?) ESCAPE '\\'`);
		params.push(...cols.map(() => pat));
		if (extra) {
			parts.push(extra);
			params.push(pat);
		}
		clauses.push(`(${parts.join(" OR ")})`);
	}
	return { sql: clauses.join(" AND "), params };
}

function resolveFloors(
	store: StoryStore,
	ids: readonly string[],
): ReadonlyMap<string, number> {
	const map = new Map<string, number>();
	if (!ids.length) return map;
	const rows = queryRecs(
		store,
		`WITH RECURSIVE c(tid,cid,pid,d) AS (SELECT id,id,parent_id,1 FROM nodes WHERE id IN (${ids.map(() => "?").join(",")}) UNION ALL SELECT c.tid,n.id,n.parent_id,c.d+1 FROM c JOIN nodes AS n ON n.id=c.pid WHERE c.pid IS NOT NULL) SELECT tid,MAX(d) AS floor_no FROM c GROUP BY tid`,
		...ids,
	);
	for (const r of rows) {
		if (str(r, "tid") && num(r, "floor_no") >= 1) {
			map.set(str(r, "tid"), num(r, "floor_no"));
		}
	}
	return map;
}

function searchProseHits(ctx: SearchCtx): GlobalSearchHit[] {
	const cap = Math.min(ctx.limit * 3, 120);
	const plan = buildSafeGlobalFtsPlan(ctx.query);
	let rows: SqlRec[] = [];
	if (plan !== null) {
		const branches: string[] = [];
		const params: Record<string, string | number | null> = {
			storyId: ctx.storyId,
			limit: cap,
		};
		const add = (tbl: string, key: string, q: string) => {
			params[key] = q;
			branches.push(
				`SELECT c.id AS cid,c.node_id,c.story_id,c.text AS chunk_text,s.title AS st,${tbl}.rank AS score FROM ${tbl} JOIN chunks AS c ON c.id=${tbl}.rowid JOIN stories AS s ON s.id=c.story_id WHERE ${tbl} MATCH @${key} AND s.archived_at IS NULL AND (@storyId IS NULL OR s.id=@storyId)`,
			);
		};
		if (plan.trigramQuery) add("chunks_fts", "tri", plan.trigramQuery);
		if (plan.bigramQuery) add("chunks_fts_bigram", "bi", plan.bigramQuery);
		try {
			rows = queryRecs(
				ctx.store,
				`WITH m AS (${branches.join(" UNION ALL ")}), r AS (SELECT cid,node_id,story_id,chunk_text,st,score,ROW_NUMBER() OVER (PARTITION BY node_id ORDER BY score ASC,cid ASC) AS pos FROM m) SELECT r.node_id,r.story_id,r.st,r.chunk_text,n.role,n.raw,r.score FROM r JOIN nodes AS n ON n.id=r.node_id WHERE r.pos=1 ORDER BY r.score ASC,r.cid ASC LIMIT @limit`,
				params,
			);
		} catch {
			// FTS 查询异常时安全降级为空结果，杜绝 SQL 500。
		}
	} else if (ctx.terms.length) {
		const p = likePred(ctx.terms, ["n.raw"]);
		rows = queryRecs(
			ctx.store,
			`SELECT n.id AS node_id,n.story_id,s.title AS st,n.raw AS chunk_text,n.role,n.raw,0 AS score FROM nodes AS n JOIN stories AS s ON s.id=n.story_id WHERE s.archived_at IS NULL AND ${p.sql} ${ctx.storyId ? "AND s.id=?" : ""} ORDER BY n.row_id DESC LIMIT ?`,
			...p.params,
			...(ctx.storyId ? [ctx.storyId] : []),
			cap,
		);
	}
	rows = rows.filter((r) => str(r, "node_id") && str(r, "story_id"));
	if (!rows.length) return [];
	const lowQ = ctx.query.toLowerCase();
	rows.sort((a, b) => {
		const ra = str(a, "raw");
		const rb = str(b, "raw");
		return (
			(rb.toLowerCase().includes(lowQ) ? 1 : 0) -
				(ra.toLowerCase().includes(lowQ) ? 1 : 0) ||
			countHits(rb, ctx.terms) - countHits(ra, ctx.terms) ||
			num(a, "score") - num(b, "score")
		);
	});
	const top = rows.slice(0, ctx.limit);
	const floors = resolveFloors(
		ctx.store,
		top.map((r) => str(r, "node_id")),
	);
	return top.map((r) => {
		const nodeId = str(r, "node_id");
		const floorNo = floors.get(nodeId) ?? 1;
		const role = roleOf(r, "role");
		const raw = str(r, "raw");
		const clean = stripNonProse(raw);
		const src =
			clean && countHits(clean, ctx.terms) > 0
				? clean
				: stripNonProse(str(r, "chunk_text")) || clean || raw;
		return {
			...NO_REFS,
			id: `prose:${nodeId}`,
			kind: "prose",
			storyId: str(r, "story_id"),
			storyTitle: str(r, "st"),
			nodeId,
			floorNo,
			role,
			title: `第 ${floorNo} 楼 · ${ROLE_LABEL[role]}`,
			snippet: buildSnippet(src, ctx.terms),
		};
	});
}

function searchEntityHits(ctx: SearchCtx): GlobalSearchHit[] {
	if (!ctx.terms.length) return [];
	const p = likePred(
		ctx.terms,
		[
			"e.name",
			"e.description",
			"COALESCE(ep.summary,'')",
			"COALESCE(ep.public_profile,'')",
			"COALESCE(ep.deep_profile,'')",
		],
		"EXISTS (SELECT 1 FROM entity_aliases AS ea WHERE ea.entity_id=e.id AND LOWER(ea.alias) LIKE LOWER(?) ESCAPE '\\')",
	);
	const rows = queryRecs(
		ctx.store,
		`SELECT e.id AS eid,e.story_id,s.title AS st,e.name,e.kind,e.description,COALESCE(ep.summary,'') AS ps,COALESCE(ep.public_profile,'') AS pp,COALESCE(ep.deep_profile,'') AS dp,COALESCE((SELECT group_concat(ea.alias,' / ') FROM entity_aliases AS ea WHERE ea.entity_id=e.id),'') AS al FROM entities AS e JOIN stories AS s ON s.id=e.story_id LEFT JOIN entity_profiles AS ep ON ep.entity_id=e.id WHERE s.archived_at IS NULL AND ${p.sql} ${ctx.storyId ? "AND s.id=?" : ""} ORDER BY CASE WHEN LOWER(e.name) LIKE LOWER(?) ESCAPE '\\' THEN 0 ELSE 1 END ASC,e.created_at DESC,e.id ASC LIMIT ?`,
		...p.params,
		...(ctx.storyId ? [ctx.storyId] : []),
		escLike(ctx.terms[0] ?? ""),
		ctx.limit,
	);
	return rows
		.filter((r) => str(r, "eid") && str(r, "story_id"))
		.map((r) => {
			const entityId = str(r, "eid");
			const kind = KIND_LABEL[str(r, "kind")] ?? "条目";
			const al = str(r, "al");
			const fields = [
				str(r, "ps"),
				str(r, "description"),
				str(r, "pp"),
				str(r, "dp"),
				al ? `别名：${al}` : "",
			].filter((t) => t.trim());
			const best =
				fields.find((t) => countHits(t, ctx.terms) > 0) ??
				fields[0] ??
				`${kind}档案`;
			return {
				...NO_REFS,
				id: `entity:${entityId}`,
				kind: "entity",
				storyId: str(r, "story_id"),
				storyTitle: str(r, "st"),
				entityId,
				title: `${str(r, "name")}（${kind}）`,
				snippet: buildSnippet(best, ctx.terms),
			};
		});
}

function searchWorldHits(ctx: SearchCtx): GlobalSearchHit[] {
	if (!ctx.terms.length) return [];
	const sf = ctx.storyId ? "AND s.id=?" : "";
	const ex = ctx.storyId ? [ctx.storyId] : [];
	const run = (
		cols: readonly string[],
		sqlFor: (where: string) => string,
		kind: "world_axiom" | "lore",
		fallback: string,
	): GlobalSearchHit[] => {
		const p = likePred(ctx.terms, cols);
		return queryRecs(ctx.store, sqlFor(p.sql), ...p.params, ...ex, ctx.limit)
			.filter((r) => str(r, "eid") && str(r, "story_id"))
			.map((r) => {
				const entryId = str(r, "eid");
				const name = str(r, "name");
				return {
					...NO_REFS,
					id: `${kind === "world_axiom" ? "axiom" : "lore"}:${entryId}`,
					kind,
					storyId: str(r, "story_id"),
					storyTitle: str(r, "st"),
					entryId,
					title: name || fallback,
					snippet: buildSnippet(str(r, "content") || name, ctx.terms),
				};
			});
	};
	return [
		...run(
			["wa.title", "wa.content"],
			(w) =>
				`SELECT wa.id AS eid,wa.story_id,s.title AS st,wa.title AS name,wa.content FROM world_axioms AS wa JOIN stories AS s ON s.id=wa.story_id WHERE s.archived_at IS NULL AND ${w} ${sf} ORDER BY wa.enabled DESC,wa.sort_order ASC,wa.id ASC LIMIT ?`,
			"world_axiom",
			"世界公理",
		),
		...run(
			["le.name", "le.keywords", "le.content"],
			(w) =>
				`SELECT le.id AS eid,le.story_id,s.title AS st,le.name,le.content FROM lore_entries AS le JOIN stories AS s ON s.id=le.story_id WHERE s.archived_at IS NULL AND ${w} ${sf} ORDER BY le.constant DESC,le.row_id ASC LIMIT ?`,
			"lore",
			"世界设定",
		),
	].slice(0, ctx.limit);
}

/** 跨故事全局全文检索：复用双 FTS5 与实体/公理/世界设定命中，排除归档故事并按三类分组返回。 */
export function globalSearch(
	store: StoryStore,
	query: string,
	options: GlobalSearchOptions = {},
): GlobalSearchResult {
	if (typeof query !== "string") throw new Error("检索关键词必须是字符串");
	const limit = options.limit ?? DEFAULT_GLOBAL_SEARCH_LIMIT;
	if (
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > MAX_GLOBAL_SEARCH_LIMIT
	) {
		throw new Error(
			`检索条数必须是 1 到 ${MAX_GLOBAL_SEARCH_LIMIT} 之间的整数`,
		);
	}
	const trimmed = query.trim();
	if (!trimmed) return { query: "", total: 0, groups: [] };
	const ctx: SearchCtx = {
		store,
		query: trimmed,
		terms: splitTerms(trimmed),
		limit,
		storyId: options.storyId?.trim() || null,
	};
	const all: readonly [GlobalSearchGroupKey, string, GlobalSearchHit[]][] = [
		["prose", "故事正文", searchProseHits(ctx)],
		["memory", "记忆百科", searchEntityHits(ctx)],
		["world", "世界设定", searchWorldHits(ctx)],
	];
	const quotas = [0, 0, 0];
	let rem = limit;
	for (let i = 0; i < 3; i += 1) {
		const avail = all[i]?.[2].length ?? 0;
		if (!avail) continue;
		const w = i === 0 ? 0.5 : 0.25;
		quotas[i] = Math.min(avail, Math.max(1, Math.floor(limit * w)), rem);
		rem -= quotas[i] ?? 0;
	}
	for (let moved = true; rem > 0 && moved; ) {
		moved = false;
		for (let i = 0; i < 3 && rem > 0; i += 1) {
			if ((quotas[i] ?? 0) < (all[i]?.[2].length ?? 0)) {
				quotas[i] = (quotas[i] ?? 0) + 1;
				rem -= 1;
				moved = true;
			}
		}
	}
	const groups: GlobalSearchGroup[] = [];
	let total = 0;
	all.forEach(([key, label, hits], i) => {
		const take = quotas[i] ?? 0;
		if (!take) return;
		groups.push({ key, label, hits: hits.slice(0, take) });
		total += take;
	});
	return { query: trimmed, total, groups };
}
