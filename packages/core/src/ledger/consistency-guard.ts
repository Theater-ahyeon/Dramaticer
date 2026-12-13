import { isPathPrefix } from "../domain/edits.js";
import type { LedgerSource, LedgerWritePriority } from "../domain/ledger.js";
import type { EntityProfile } from "../domain/world-codex.js";
import { normalizeEntityName } from "../entity.js";
import { type JsonObject, isJsonObject } from "../json.js";
import { readStateValue } from "../state.js";
import type { StateDiff, StateDiffOp, StoryTime } from "../timeline.js";

export const CONSISTENCY_REJECTION_CODES = [
	"consistency_dead_actor",
	"consistency_location_conflict",
	"consistency_item_ownership",
	"consistency_state_overwrite",
	"consistency_secret_leak",
] as const;

export type ConsistencyRejectionCode =
	(typeof CONSISTENCY_REJECTION_CODES)[number];

export interface ConsistencySecretRule {
	readonly id: string;
	readonly fact: string;
	readonly knownBy: readonly string[];
	readonly unlockWhen?: string | null;
}

export interface ConsistencyCandidate {
	readonly index: number;
	readonly nodeId: string;
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	readonly value?: unknown;
	readonly reason: string | null;
	readonly storyTime: StoryTime | null;
	readonly confidence: number | null;
	readonly priority: LedgerWritePriority;
	readonly source: LedgerSource;
	readonly writer: string;
}

export interface ConsistencyConflict<
	T extends ConsistencyCandidate = ConsistencyCandidate,
> {
	readonly candidate: T;
	readonly code: ConsistencyRejectionCode;
	readonly reason: string;
}

export interface ConsistencyGuardOptions {
	readonly previousSnapshot: JsonObject;
	readonly existingNodeDiffs?: readonly StateDiff[];
	readonly secrets?: readonly ConsistencySecretRule[];
	readonly entityNamesById?: ReadonlyMap<string, string>;
}

export interface ConsistencyGuardResult<T extends ConsistencyCandidate> {
	readonly accepted: readonly T[];
	readonly rejected: readonly ConsistencyConflict<T>[];
}

export interface ConsistencyBatchContext {
	readonly storyId: string;
	readonly getPreviousSnapshot: (nodeId: string) => JsonObject;
	readonly explicitSecrets?: readonly ConsistencySecretRule[];
	readonly listEntities?: (
		storyId: string,
	) => readonly { readonly id: string; readonly name: string }[];
	readonly listEntityProfiles?: (
		storyId: string,
	) => readonly Pick<EntityProfile, "secrets">[];
}

const DEAD_POS_RE =
	/(?:已死|已故|已亡|死亡|身亡|身故|遇害|阵亡|殉职|去世|殒命|气绝|断气|丧命|死去|死掉|\bdead\b|\bdeceased\b|\bkilled\b)/i;
const DEAD_NEG_RE =
	/(?:未死|没死|并未死|假死|濒死|险死|半死|将死|装死|差点死|几乎死|not\s+dead|barely\s+alive)/i;
const RESURRECT_RE =
	/(?:复活|起死回生|重生|复苏|招魂|死而复生|还魂|假死实为|并未死亡|resurrect|revive|reborn)/i;
const INCAP_RE = /(?:昏迷|晕倒|失去意识|不省人事|unconscious)/i;
const REMOTE_TX_RE =
	/(?:邮寄|寄送|托人|转交|快递|信使|传送|移交|交接|遗留|留在|寄来|送达|mailed|delivered|sent|transferred)/i;
const CLUE_REOPEN_RE = /(?:重开|推翻|反转|误判|复查|reopen|reverted)/i;
const LEARN_RE =
	/(?:告知|告诉|亲口|坦白|揭露|揭开|目击|亲眼|看见|看到|听见|听到|偷听|发现|翻到|读到|转述|得知|知晓|出示|交出|展示|informed|told|witnessed|discovered|revealed|relayed)/i;
const PUBLIC_REVEAL_RE =
	/(?:公开|当众|揭晓|解锁|公之于众|所有人得知|全场知晓|public|unlocked|revealed)/i;
const DEAD_FIELDS = new Set(["location", "posture", "mood", "outfit"]);
const STOP_TERMS = new Set(
	"秘密,真相,事情,其实,暗中,一直,已经,那个,这个,没有,可以,不会,不是,就是,时候,地方,东西,自己,他们,我们".split(
		",",
	),
);

export function isDeadStatusText(value: unknown): boolean {
	if (typeof value !== "string") return false;
	const t = value.trim();
	return t.length > 0 && DEAD_POS_RE.test(t) && !DEAD_NEG_RE.test(t);
}

export function hasExplicitResurrectionDeclaration(
	value: unknown,
	reason: string | null | undefined,
): boolean {
	return (
		(typeof value === "string" && RESURRECT_RE.test(value)) ||
		(typeof reason === "string" && RESURRECT_RE.test(reason))
	);
}

export function collectConsistencySecretsFromProfiles(
	profiles: readonly Pick<EntityProfile, "secrets">[],
	entityNamesById?: ReadonlyMap<string, string>,
): readonly ConsistencySecretRule[] {
	const rules: ConsistencySecretRule[] = [];
	const seen = new Set<string>();
	for (const p of profiles) {
		for (const s of p.secrets) {
			if (seen.has(s.id)) continue;
			seen.add(s.id);
			rules.push({
				id: s.id,
				fact: s.fact,
				knownBy: s.knownBy.map((k) => entityNamesById?.get(k) ?? k),
				unlockWhen: s.unlockWhen ?? null,
			});
		}
	}
	return rules;
}

export function jsonValuesEqual(left: unknown, right: unknown): boolean {
	if (Object.is(left, right)) return true;
	if (typeof left !== typeof right || left === null || right === null)
		return false;
	if (Array.isArray(left) && Array.isArray(right))
		return (
			left.length === right.length &&
			left.every((v, i) => jsonValuesEqual(v, right[i]))
		);
	if (isJsonObject(left) && isJsonObject(right)) {
		const ks = Object.keys(left);
		return (
			ks.length === Object.keys(right).length &&
			ks.every(
				(k) => Object.hasOwn(right, k) && jsonValuesEqual(left[k], right[k]),
			)
		);
	}
	return false;
}

interface RawNorm {
	readonly raw: string;
	readonly norm: string;
}
interface NormSecret {
	readonly id: string;
	readonly factNorm: string;
	readonly knowers: ReadonlySet<string>;
	readonly terms: readonly string[];
}
interface GuardState {
	readonly dead: Set<string>;
	readonly batchDead: Set<string>;
	readonly batchIncap: Set<string>;
	readonly resurrected: Set<string>;
	readonly charLoc: Map<string, RawNorm>;
	readonly batchCharLoc: Map<string, RawNorm>;
	readonly batchItemLoc: Map<string, RawNorm>;
	readonly itemHolder: Map<string, RawNorm>;
	readonly batchItemHolder: Map<string, RawNorm>;
	readonly batchDeletedHolders: Set<string>;
	batchScenePlace: RawNorm | null;
	readonly knownFacts: Map<string, Set<string>>;
	readonly secrets: readonly NormSecret[];
}

const isPlayer = (p: LedgerWritePriority): boolean =>
	p === "player_lock" || p === "player_edit";
const normName = (v: string | undefined): string =>
	normalizeEntityName(v ?? "");
const isDeadNow = (s: GuardState, n: string): boolean =>
	n.length > 0 &&
	(s.batchDead.has(n) || (s.dead.has(n) && !s.resurrected.has(n)));

function toRawNorm(value: unknown): RawNorm | null {
	if (typeof value !== "string") return null;
	const raw = value.trim();
	const norm = normalizeEntityName(raw);
	return norm.length > 0 ? { raw, norm } : null;
}

function extractTerms(fact: string): readonly string[] {
	const out = new Set<string>();
	const segs = fact.split(
		/[\s，。！？、；：:,.;:!?()（）「」『』""''【】\[\]—\-]+/,
	);
	for (const raw of segs) {
		const seg = raw.trim();
		if (seg.length < 2 || STOP_TERMS.has(seg)) continue;
		if (seg.length <= 12) out.add(seg);
		for (let i = 0; i <= Math.min(seg.length - 3, 12); i += 2) {
			const sub = seg.slice(i, i + 3);
			if (sub.length === 3 && !STOP_TERMS.has(sub)) out.add(sub);
		}
	}
	return [...out];
}

function buildState(
	candidates: readonly ConsistencyCandidate[],
	opts: ConsistencyGuardOptions,
): GuardState {
	const s: GuardState = {
		dead: new Set(),
		batchDead: new Set(),
		batchIncap: new Set(),
		resurrected: new Set(),
		charLoc: new Map(),
		batchCharLoc: new Map(),
		batchItemLoc: new Map(),
		itemHolder: new Map(),
		batchItemHolder: new Map(),
		batchDeletedHolders: new Set(),
		batchScenePlace: null,
		knownFacts: new Map(),
		secrets: (opts.secrets ?? [])
			.filter((r) => r.knownBy.length > 0 && !r.knownBy.includes("*"))
			.map((r) => ({
				id: r.id,
				factNorm: normName(r.fact),
				knowers: new Set(
					r.knownBy
						.flatMap((raw) => [
							normName(raw),
							normName(opts.entityNamesById?.get(raw) ?? raw),
						])
						.filter(Boolean),
				),
				terms: extractTerms(r.fact),
			})),
	};
	const entriesOf = (v: unknown) => Object.entries(isJsonObject(v) ? v : {});
	for (const [actor, rec] of entriesOf(opts.previousSnapshot.character)) {
		const n = normName(actor);
		if (!n || !isJsonObject(rec)) continue;
		if (isDeadStatusText(rec.status) || rec.alive === false) s.dead.add(n);
		const loc = toRawNorm(rec.location);
		if (loc) s.charLoc.set(n, loc);
	}
	for (const [id, rec] of entriesOf(opts.previousSnapshot.item)) {
		const n = normName(id);
		const h = isJsonObject(rec) ? toRawNorm(rec.holder) : null;
		if (n && h) s.itemHolder.set(n, h);
	}
	for (const [actor, entries] of entriesOf(opts.previousSnapshot.knowledge)) {
		const n = normName(actor);
		if (!n || !isJsonObject(entries)) continue;
		const set = s.knownFacts.get(n) ?? new Set<string>();
		for (const e of Object.values(entries)) {
			if (isJsonObject(e) && typeof e.factId === "string") set.add(e.factId);
		}
		s.knownFacts.set(n, set);
	}
	for (const c of candidates) {
		const [ns, key, field] = c.path;
		const n = normName(key);
		if (c.path.length !== 3 || !n) continue;
		if (ns === "character" && field === "status" && c.op === "set") {
			const rev =
				isPlayer(c.priority) ||
				hasExplicitResurrectionDeclaration(c.value, c.reason);
			if (s.dead.has(n) && !isDeadStatusText(c.value) && rev)
				s.resurrected.add(n);
		} else if (ns === "item" && field === "holder" && c.op === "delete") {
			s.batchDeletedHolders.add(n);
		}
	}
	return s;
}

function checkDead(c: ConsistencyCandidate, s: GuardState): string | null {
	if (c.op !== "set") return null;
	const [ns, key, field] = c.path;
	if (ns === "character" && c.path.length >= 3 && isDeadNow(s, normName(key))) {
		if (
			field === "status" &&
			!isDeadStatusText(c.value) &&
			!hasExplicitResurrectionDeclaration(c.value, c.reason)
		) {
			return `生死不变式冲突：已死角色 ${key} 未经显式复活声明，禁止将状态覆写为 ${JSON.stringify(c.value)}`;
		}
		if (field && DEAD_FIELDS.has(field)) {
			return `生死不变式冲突：已死角色 ${key} 未经显式复活声明，禁止执行行动/移动或改写 ${field}`;
		}
	}
	if (ns === "item" && c.path.length === 3 && field === "holder") {
		const h = toRawNorm(c.value);
		if (h && isDeadNow(s, h.norm)) {
			return `生死不变式冲突：已死角色 ${h.raw} 未经显式复活声明，禁止持有物品 ${key}`;
		}
	}
	if (ns === "knowledge" && c.path.length >= 2 && isDeadNow(s, normName(key))) {
		return `生死不变式冲突：已死角色 ${key} 未经显式复活声明，禁止新增认知条目`;
	}
	return null;
}

function checkLocation(c: ConsistencyCandidate, s: GuardState): string | null {
	if (c.op !== "set" || c.path.length !== 3) return null;
	const [ns, key, field] = c.path;
	const loc = toRawNorm(c.value);
	if (!loc) return null;
	if (ns === "character" && field === "location") {
		const prev = s.batchCharLoc.get(normName(key));
		if (prev && prev.norm !== loc.norm) {
			return `单点位置冲突：角色 ${key} 同楼层已位于「${prev.raw}」，禁止同时定位于「${loc.raw}」`;
		}
	} else if (ns === "scene" && key === "current" && field === "place") {
		if (s.batchScenePlace && s.batchScenePlace.norm !== loc.norm) {
			return `单点位置冲突：当前场景同楼层已定位于「${s.batchScenePlace.raw}」，禁止同时定位于「${loc.raw}」`;
		}
	} else if (ns === "item" && field === "location") {
		const n = normName(key);
		const prev = s.batchItemLoc.get(n);
		if (prev && prev.norm !== loc.norm) {
			return `单点位置冲突：物品 ${key} 同楼层已位于「${prev.raw}」，禁止同时定位于「${loc.raw}」`;
		}
		if (n && !s.batchDeletedHolders.has(n)) {
			const h = s.batchItemHolder.get(n) ?? s.itemHolder.get(n);
			const hLoc = h ? s.charLoc.get(h.norm) : undefined;
			if (h && hLoc && hLoc.norm !== loc.norm) {
				return `单点位置冲突：物品 ${key} 仍由位于「${hLoc.raw}」的 ${h.raw} 持有，不得同时定位于「${loc.raw}」`;
			}
		}
	}
	return null;
}

function checkOwnership(c: ConsistencyCandidate, s: GuardState): string | null {
	const [ns, key, field] = c.path;
	if (
		c.op !== "set" ||
		ns !== "item" ||
		c.path.length !== 3 ||
		field !== "holder"
	)
		return null;
	const n = normName(key);
	const h = toRawNorm(c.value);
	if (!n || !h) return null;
	const batchPrev = s.batchItemHolder.get(n);
	if (batchPrev && batchPrev.norm !== h.norm) {
		return `物品归属冲突：物品 ${key} 同楼层已归属「${batchPrev.raw}」，禁止同时归属「${h.raw}」`;
	}
	const prev = s.itemHolder.get(n);
	if (prev && prev.norm !== h.norm) {
		const pLoc = s.charLoc.get(prev.norm);
		const nLoc = s.charLoc.get(h.norm);
		if (
			pLoc &&
			nLoc &&
			pLoc.norm !== nLoc.norm &&
			!REMOTE_TX_RE.test(c.reason ?? "")
		) {
			return `物品归属冲突：物品 ${key} 原由位于「${pLoc.raw}」的 ${prev.raw} 持有，不得跨地点直接归属位于「${nLoc.raw}」的 ${h.raw}`;
		}
	}
	return null;
}

function checkOverwrite(
	c: ConsistencyCandidate,
	accepted: readonly ConsistencyCandidate[],
	opts: ConsistencyGuardOptions,
	s: GuardState,
): string | null {
	for (const prev of accepted) {
		if (prev.nodeId !== c.nodeId) continue;
		const exact =
			prev.path.length === c.path.length &&
			prev.path.every((seg, i) => seg === c.path[i]);
		if (exact && (prev.op !== c.op || !jsonValuesEqual(prev.value, c.value))) {
			return `状态覆写冲突：同楼层路径 ${c.path.join(".")} 已存在不兼容写入（${prev.op} vs ${c.op}），禁止矛盾覆写`;
		}
		if (
			!exact &&
			(isPathPrefix(prev.path, c.path) || isPathPrefix(c.path, prev.path)) &&
			(prev.op === "delete" || c.op === "delete")
		) {
			return `状态覆写冲突：路径 ${c.path.join(".")} 与同楼层已接受路径 ${prev.path.join(".")} 存在父子删写冲突`;
		}
	}
	const [ns, key, field] = c.path;
	if (
		ns === "clue" &&
		c.path.length === 3 &&
		field === "status" &&
		c.op === "set" &&
		(c.value === "open" || c.value === "progress") &&
		readStateValue(opts.previousSnapshot, c.path) === "fulfilled" &&
		!CLUE_REOPEN_RE.test(c.reason ?? "")
	) {
		return `状态覆写冲突：线索 ${key} 已处于 fulfilled 状态，未经显式反转说明禁止回退为 ${String(c.value)}`;
	}
	if (
		ns === "character" &&
		c.path.length === 3 &&
		(field === "location" || field === "posture") &&
		c.op === "set" &&
		s.batchIncap.has(normName(key))
	) {
		return `状态覆写冲突：角色 ${key} 本楼已判定昏迷/失去意识，禁止同时写入主动 ${field}`;
	}
	return null;
}

function matchesSecret(rule: NormSecret, text: string): boolean {
	const nt = normName(text);
	if (!nt) return false;
	if (rule.factNorm.length >= 4 && nt.includes(rule.factNorm)) return true;
	let hits = 0;
	for (const term of rule.terms) {
		if (!text.includes(term)) continue;
		hits += 1;
		if (term.length >= 4 || hits >= 2) return true;
	}
	return false;
}

function readValText(v: unknown): string {
	if (typeof v === "string") return v;
	return isJsonObject(v) && typeof v.text === "string" ? v.text : "";
}

function checkSecretLeak(
	c: ConsistencyCandidate,
	s: GuardState,
): string | null {
	if (c.op !== "set" || s.secrets.length === 0) return null;
	const [ns, key, sub] = c.path;
	if (ns === "knowledge" && c.path.length >= 3) {
		const actorNorm = normName(key);
		const factId =
			isJsonObject(c.value) && typeof c.value.factId === "string"
				? c.value.factId.trim()
				: null;
		const text = readValText(c.value);
		const evidence = `${c.reason ?? ""} ${text}`;
		for (const sec of s.secrets) {
			if (factId !== sec.id && !matchesSecret(sec, `${sub ?? ""} ${text}`))
				continue;
			if (
				sec.knowers.has(actorNorm) ||
				s.knownFacts.get(actorNorm)?.has(sec.id)
			)
				continue;
			if (LEARN_RE.test(evidence)) continue;
			return `非知情者秘密防泄密阻断：角色 ${key} 并非秘密「${sec.id}」的知情者且缺少显式获知经过，禁止写入 knowledge`;
		}
	} else if (ns === "clue" && c.path.length >= 2) {
		const text = readValText(c.value);
		if (PUBLIC_REVEAL_RE.test(`${c.reason ?? ""} ${text}`)) return null;
		for (const sec of s.secrets) {
			if (key === sec.id || matchesSecret(sec, text)) {
				return `非知情者秘密防泄密阻断：受限秘密「${sec.id}」未经公开解锁，禁止写入公共线索 clue.${key}`;
			}
		}
	}
	return null;
}

function applyAccepted(c: ConsistencyCandidate, s: GuardState): void {
	const [ns, key, field] = c.path;
	const n = normName(key);
	if (ns === "character" && c.path.length === 3 && c.op === "set" && n) {
		if (field === "location") {
			const loc = toRawNorm(c.value);
			if (loc) {
				s.batchCharLoc.set(n, loc);
				s.charLoc.set(n, loc);
			}
		} else if (field === "status") {
			if (isDeadStatusText(c.value)) s.batchDead.add(n);
			else if (typeof c.value === "string" && INCAP_RE.test(c.value))
				s.batchIncap.add(n);
		}
	} else if (
		ns === "scene" &&
		key === "current" &&
		field === "place" &&
		c.op === "set"
	) {
		const place = toRawNorm(c.value);
		if (place) s.batchScenePlace = place;
	} else if (ns === "item" && c.path.length === 3 && n) {
		if (field === "holder" && c.op === "delete") s.itemHolder.delete(n);
		else if (field === "holder") {
			const h = toRawNorm(c.value);
			if (h) {
				s.batchItemHolder.set(n, h);
				s.itemHolder.set(n, h);
			}
		} else if (field === "location" && c.op === "set") {
			const loc = toRawNorm(c.value);
			if (loc) s.batchItemLoc.set(n, loc);
		}
	} else if (ns === "knowledge" && c.path.length >= 2 && c.op === "set" && n) {
		const fid =
			isJsonObject(c.value) && typeof c.value.factId === "string"
				? c.value.factId.trim()
				: "";
		if (fid) {
			const set = s.knownFacts.get(n) ?? new Set<string>();
			set.add(fid);
			s.knownFacts.set(n, set);
		}
	}
}

/** 0-LLM 写前物理与因果一致性裁决器（生死 / 单点位置 / 物品归属 / 状态覆写 / 秘密防泄密）。 */
export function runConsistencyGuard<T extends ConsistencyCandidate>(
	candidates: readonly T[],
	options: ConsistencyGuardOptions,
): ConsistencyGuardResult<T> {
	if (candidates.length === 0) return { accepted: [], rejected: [] };
	const s = buildState(candidates, options);
	const accepted: T[] = [];
	const rejected: ConsistencyConflict<T>[] = [];
	for (const candidate of candidates) {
		if (isPlayer(candidate.priority)) {
			accepted.push(candidate);
			applyAccepted(candidate, s);
			continue;
		}
		const hit: readonly [ConsistencyRejectionCode, string | null] | undefined =
			(
				[
					["consistency_dead_actor", checkDead(candidate, s)],
					["consistency_location_conflict", checkLocation(candidate, s)],
					["consistency_item_ownership", checkOwnership(candidate, s)],
					[
						"consistency_state_overwrite",
						checkOverwrite(candidate, accepted, options, s),
					],
					["consistency_secret_leak", checkSecretLeak(candidate, s)],
				] as const
			).find(([, err]) => err !== null);
		if (hit?.[1]) {
			rejected.push({ candidate, code: hit[0], reason: hit[1] });
			continue;
		}
		accepted.push(candidate);
		applyAccepted(candidate, s);
	}
	return { accepted, rejected };
}

/** 写入受守网关前的批处理入口：按节点分组并按需从 worldCodex 载入受限秘密。 */
export function applyConsistencyGuardBatch<T extends ConsistencyCandidate>(
	candidates: readonly T[],
	ctx: ConsistencyBatchContext,
): ConsistencyGuardResult<T> {
	if (candidates.length === 0) return { accepted: [], rejected: [] };
	let entityNamesById: ReadonlyMap<string, string> | undefined;
	let secrets = ctx.explicitSecrets;
	if (
		secrets === undefined &&
		candidates.some((w) => w.path[0] === "knowledge" || w.path[0] === "clue")
	) {
		const entities = ctx.listEntities?.(ctx.storyId);
		if (entities)
			entityNamesById = new Map(entities.map((e) => [e.id, e.name]));
		const profiles = ctx.listEntityProfiles?.(ctx.storyId);
		if (profiles?.length)
			secrets = collectConsistencySecretsFromProfiles(
				profiles,
				entityNamesById,
			);
	}
	const byNode = new Map<string, T[]>();
	for (const c of candidates) {
		const list = byNode.get(c.nodeId);
		if (list) list.push(c);
		else byNode.set(c.nodeId, [c]);
	}
	const accepted: T[] = [];
	const rejected: ConsistencyConflict<T>[] = [];
	for (const [nodeId, list] of byNode) {
		const res = runConsistencyGuard(list, {
			previousSnapshot: ctx.getPreviousSnapshot(nodeId),
			secrets,
			entityNamesById,
		});
		accepted.push(...res.accepted);
		rejected.push(...res.rejected);
	}
	return { accepted: accepted.sort((l, r) => l.index - r.index), rejected };
}
