import { MAX_MEMORY_EVENT_LIMIT, type MemoryEvent } from "../domain/memory.js";
import type { CodexSecret } from "../domain/world-codex.js";
import { readEffectiveEdits } from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import { isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import { indexPath, requireAnchor } from "./view-shared.js";

/** 秘密获知途径（正向认知建模，零额外 LLM 调用）。 */
export const SECRET_ACQUISITIONS = [
	"direct",
	"witnessed",
	"hearsay",
	"inferred",
] as const;

export type SecretAcquisition = (typeof SECRET_ACQUISITIONS)[number];

export const SECRET_ACQUISITION_LABELS: Readonly<
	Record<SecretAcquisition, string>
> = Object.freeze({
	direct: "亲历",
	witnessed: "目击",
	hearsay: "转述",
	inferred: "推测",
});

export const isSecretAcquisition = (v: unknown): v is SecretAcquisition =>
	typeof v === "string" && Object.hasOwn(SECRET_ACQUISITION_LABELS, v);

export function parseSecretAcquisition(
	v: unknown,
): SecretAcquisition | undefined {
	const s = typeof v === "string" ? v.trim() : "";
	return isSecretAcquisition(s) ? s : undefined;
}

/** 正向认知建模下的秘密投影：仅包含秘密本体、知情者与各角色局部/错误认知。 */
export interface MemorySecret {
	readonly id: string;
	readonly text: string;
	readonly knowers: readonly string[];
	readonly mistakenBeliefs: Readonly<Record<string, string>>;
	readonly unlockWhen: string | null;
	readonly acquisition?: SecretAcquisition;
	readonly nodeId: string | null;
	readonly floorNo: number | null;
	readonly locked: boolean;
	readonly edited: boolean;
}

const optText = (v: unknown): string | null =>
	typeof v === "string" ? v.trim() || null : null;

const readTextOrFact = (v: Record<string, unknown> | null): string | null =>
	typeof v?.text === "string"
		? v.text
		: typeof v?.fact === "string"
			? v.fact
			: null;

function readNames(
	value: unknown,
	names?: ReadonlyMap<string, string>,
): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	for (const item of value) {
		if (typeof item !== "string") continue;
		const resolved = (names?.get(item) ?? item).trim();
		if (resolved.length > 0) seen.add(resolved);
	}
	return [...seen];
}

function readMistakenBeliefs(
	value: unknown,
	names: ReadonlyMap<string, string>,
): Record<string, string> {
	if (!isJsonObject(value)) return {};
	const out: Record<string, string> = {};
	for (const [actorKey, belief] of Object.entries(value)) {
		const cleanBelief = optText(belief);
		const actor = (names.get(actorKey) ?? actorKey).trim();
		if (cleanBelief !== null && actor.length > 0) out[actor] = cleanBelief;
	}
	return out;
}

function readKnowledgeFactsByFactId(
	store: StoryStore,
	anchor: string,
): Map<string, Set<string>> {
	const told = new Map<string, Set<string>>();
	const knowledge = store.getStateSnapshot(anchor).state;
	const table = knowledge.knowledge;
	if (!isJsonObject(table)) return told;
	for (const [knower, entries] of Object.entries(table)) {
		if (!isJsonObject(entries)) continue;
		for (const entry of Object.values(entries)) {
			if (!isJsonObject(entry) || typeof entry.factId !== "string") continue;
			const set = told.get(entry.factId) ?? new Set<string>();
			set.add(knower);
			told.set(entry.factId, set);
		}
	}
	return told;
}

const acqField = (raw: unknown): Pick<MemorySecret, "acquisition"> => {
	const acquisition = parseSecretAcquisition(raw);
	return acquisition ? { acquisition } : {};
};

function projectCodexSecret(
	secret: CodexSecret,
	toldNames: ReadonlySet<string>,
	names: ReadonlyMap<string, string>,
	override: ReturnType<typeof readEffectiveEdits> extends Map<string, infer V>
		? V | undefined
		: never,
	anchor: string | null,
	floorOf: ReadonlyMap<string, number>,
): MemorySecret {
	const ov = isJsonObject(override?.value) ? override.value : null;
	const rawKnowers = ov?.knowers ?? ov?.knownBy;
	const knowers =
		rawKnowers !== undefined
			? readNames(rawKnowers, names)
			: [...new Set([...readNames(secret.knownBy, names), ...toldNames])];
	const knowerNorms = new Set(knowers.map((n) => normalizeEntityName(n)));
	const mistakenBeliefs: Record<string, string> = {};
	for (const [actor, belief] of Object.entries(
		readMistakenBeliefs(ov?.mistakenBeliefs ?? secret.mistakenBeliefs, names),
	)) {
		// 角色一旦成为知情者，就不再保留此秘密对应的错误局部认知。
		if (!knowerNorms.has(normalizeEntityName(actor)))
			mistakenBeliefs[actor] = belief;
	}
	return {
		id: secret.id,
		text: readTextOrFact(ov) ?? secret.fact,
		knowers,
		mistakenBeliefs,
		unlockWhen:
			ov?.unlockWhen !== undefined
				? optText(ov.unlockWhen)
				: (secret.unlockWhen ?? null),
		...acqField(
			ov?.acquisition ??
				("acquisition" in secret ? secret.acquisition : undefined),
		),
		nodeId: override?.nodeId ?? anchor,
		floorNo:
			override?.nodeId != null ? (floorOf.get(override.nodeId) ?? null) : null,
		locked: override?.locked === true,
		edited: ov !== null,
	};
}

export interface MemorySecretsOptions {
	/** 玩家查看的完整视图读全路径事件；上下文组装保留默认窗口防失控。 */
	readonly allEvents?: boolean;
	/** 群聊按故事演职员判断知情时，保留仅在事件参与者之间受限的事件。 */
	readonly includeKnownEventSecrets?: boolean;
}

/** 事件按根到锚点排序分页；完整视图必须读全路径，不能停在第一页。 */
export function readAllPathEvents(
	store: StoryStore,
	anchor: string,
): MemoryEvent[] {
	const events: MemoryEvent[] = [];
	for (;;) {
		const page = store.getEventsForPath(anchor, {
			limit: MAX_MEMORY_EVENT_LIMIT,
			offset: events.length,
		});
		events.push(...page);
		if (page.length < MAX_MEMORY_EVENT_LIMIT) return events;
	}
}

/** 读取当前路径上的秘密投影：自动记录受限事件、图谱秘密与玩家修改表条目。 */
export function readMemorySecrets(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
	options: MemorySecretsOptions = {},
): MemorySecret[] {
	const anchor = requireAnchor(store, storyId, nodeId);
	const edits = readEffectiveEdits(store, storyId, anchor, "secret");
	const names = new Map(store.listEntities(storyId).map((e) => [e.id, e.name]));
	const secrets: MemorySecret[] = [];
	const seen = new Set<string>();
	const floorOf =
		anchor === null ? new Map() : indexPath(store, anchor).floorOf;
	const told =
		anchor === null ? new Map() : readKnowledgeFactsByFactId(store, anchor);

	if (anchor !== null) {
		const events =
			options.allEvents === true
				? readAllPathEvents(store, anchor)
				: store.getEventsForPath(anchor, { limit: 1000 });
		const cast = new Set(
			events.flatMap((e) => [
				...e.participants,
				...e.knowers.filter((n) => n !== "*"),
			]),
		);
		for (const e of events) {
			const edit = edits.get(e.id);
			if (
				e.knowers.length === 0 ||
				e.knowers.includes("*") ||
				edit?.disabled === true
			)
				continue;
			const knowers = new Set([
				...e.knowers,
				...e.participants,
				...(told.get(e.id) ?? []),
			]);
			const ov = isJsonObject(edit?.value) ? edit.value : null;
			if (
				options.includeKnownEventSecrets !== true &&
				![...cast].some((n) => !knowers.has(n)) &&
				ov === null
			)
				continue;
			seen.add(e.id);
			secrets.push({
				id: e.id,
				text: typeof ov?.text === "string" ? ov.text : e.text,
				knowers:
					ov?.knowers !== undefined ? readNames(ov.knowers) : [...knowers],
				mistakenBeliefs: readMistakenBeliefs(ov?.mistakenBeliefs, names),
				unlockWhen: optText(ov?.unlockWhen),
				...acqField(ov?.acquisition),
				nodeId: e.sourceNodeId,
				floorNo: floorOf.get(e.sourceNodeId) ?? null,
				locked: edit?.locked === true,
				edited: ov !== null,
			});
		}
	}

	for (const profile of store.listEntityProfiles(storyId)) {
		for (const s of profile.secrets) {
			const edit = edits.get(s.id);
			if (seen.has(s.id) || edit?.disabled === true) continue;
			seen.add(s.id);
			secrets.push(
				projectCodexSecret(
					s,
					told.get(s.id) ?? new Set(),
					names,
					edit,
					anchor,
					floorOf,
				),
			);
		}
	}

	for (const [target, edit] of edits) {
		if (seen.has(target) || edit.disabled || !isJsonObject(edit.value))
			continue;
		const text = readTextOrFact(edit.value);
		if (text === null) continue;
		secrets.push({
			id: target,
			text,
			knowers: readNames(edit.value.knowers ?? edit.value.knownBy, names),
			mistakenBeliefs: readMistakenBeliefs(edit.value.mistakenBeliefs, names),
			unlockWhen: optText(edit.value.unlockWhen),
			...acqField(edit.value.acquisition),
			nodeId: edit.nodeId,
			floorNo: null,
			locked: edit.locked,
			edited: true,
		});
	}
	return secrets;
}

const NEGATIVE_EPISTEMIC_RE =
	/(?:不知道|不知情|并不知道|毫不知情|毫不知觉|并不知情|不知晓|并不知晓|未察觉|尚未察觉|没有察觉|一无所知|被蒙在鼓里|\bunaware\b|\buninformed\b|\bdoes\s+not\s+know\b|\bdoesn't\s+know\b|\bdon't\s+know\b|\bno\s+idea\b)/i;

const CLAUSE_SPLIT_RE = /([，,；;。！？!?])/;

export function containsNegativeEpistemicPhrase(text: string): boolean {
	return NEGATIVE_EPISTEMIC_RE.test(text);
}

/** 剥离“A 不知道 X / unaware”等粉红大象负向子句，仅保留正向陈述。 */
export function sanitizePositiveEpistemicText(text: string): string {
	const trimmed = text.trim();
	if (trimmed.length === 0) return "";
	if (!NEGATIVE_EPISTEMIC_RE.test(trimmed)) return trimmed;
	const parts = trimmed.split(CLAUSE_SPLIT_RE);
	const kept: string[] = [];
	for (let i = 0; i < parts.length; i += 2) {
		const clause = (parts[i] ?? "").trim();
		const punct = parts[i + 1] ?? "";
		if (clause.length === 0) continue;
		if (NEGATIVE_EPISTEMIC_RE.test(clause)) continue;
		kept.push(`${clause}${punct}`);
	}
	const joined = kept
		.join("")
		.replace(/^[，,；;]+/, "")
		.replace(/[，,；;]+$/, "")
		.trim();
	return NEGATIVE_EPISTEMIC_RE.test(joined) ? "" : joined;
}

function escapeRegExp(literal: string): string {
	return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectUninformedNamesForSecret(
	knowers: readonly string[],
	candidateNames: readonly string[],
): string[] {
	const knowerNorms = new Set(knowers.map((k) => normalizeEntityName(k)));
	const seen = new Set<string>();
	const uninformed: string[] = [];
	for (const raw of candidateNames) {
		const trimmed = raw.trim();
		if (trimmed.length === 0) continue;
		const norm = normalizeEntityName(trimmed);
		if (norm.length === 0 || knowerNorms.has(norm) || seen.has(norm)) continue;
		seen.add(norm);
		uninformed.push(trimmed);
	}
	return uninformed.sort((a, b) => b.length - a.length);
}

/** 净化私密事实正文：剥离负向粉红大象子句并硬屏蔽全部不知情者姓名。 */
export function sanitizeKnowerOnlySecretText(
	text: string,
	uninformedNames: readonly string[],
): string {
	let cleaned = sanitizePositiveEpistemicText(text);
	if (cleaned.length === 0)
		cleaned = text.replace(NEGATIVE_EPISTEMIC_RE, "").trim();
	for (const name of [...uninformedNames].sort((a, b) => b.length - a.length)) {
		if (name.length === 0) continue;
		if (cleaned.includes(name)) {
			cleaned = cleaned.replaceAll(name, "旁人");
		} else if (/^[A-Za-z0-9_\-\s]+$/.test(name)) {
			cleaned = cleaned.replace(new RegExp(escapeRegExp(name), "gi"), "旁人");
		}
	}
	return cleaned.trim();
}

export interface FormatKnowerSecretOptions {
	readonly uninformedActors?: readonly string[];
	readonly allActors?: readonly string[];
}

/** 仅输出知情者名单与私密事实，严禁包含未列出的不知情角色名字或负向提示词。 */
export function formatKnowerOnlySecretLine(
	secret: {
		readonly text: string;
		readonly knowers: readonly string[];
		readonly acquisition?: SecretAcquisition;
		readonly mistakenBeliefs?: Readonly<Record<string, string>>;
	},
	options: FormatKnowerSecretOptions = {},
): string {
	const who =
		secret.knowers.length > 0 ? secret.knowers.join("、") : "暂无公开知情者";
	const acq =
		secret.acquisition !== undefined
			? ` · 途径：${SECRET_ACQUISITION_LABELS[secret.acquisition]}`
			: "";
	const uninformed = collectUninformedNamesForSecret(secret.knowers, [
		...Object.keys(secret.mistakenBeliefs ?? {}),
		...(options.uninformedActors ?? []),
		...(options.allActors ?? []),
	]);
	const safeText = sanitizeKnowerOnlySecretText(secret.text, uninformed);
	return `私密事实（仅知情者：${who}${acq}）：「${safeText}」`;
}

/** 从秘密集合提取各角色的正向局部/错误认知行（可选按角色列表过滤，严格过滤粉红大象负向表述）。 */
export function collectPositiveBeliefLines(
	secrets: readonly Pick<MemorySecret, "mistakenBeliefs">[],
	actorFilter?: ReadonlySet<string>,
): {
	readonly actor: string;
	readonly belief: string;
	readonly line: string;
}[] {
	const results: { actor: string; belief: string; line: string }[] = [];
	const seen = new Set<string>();
	for (const secret of secrets) {
		for (const [actor, belief] of Object.entries(secret.mistakenBeliefs)) {
			const cleanActor = actor.trim();
			const cleanBelief = sanitizePositiveEpistemicText(belief);
			if (!cleanActor || !cleanBelief) continue;
			if (
				actorFilter !== undefined &&
				!actorFilter.has(cleanActor) &&
				!actorFilter.has(normalizeEntityName(cleanActor))
			)
				continue;
			const key = `${cleanActor}\u0000${cleanBelief}`;
			if (seen.has(key)) continue;
			seen.add(key);
			results.push({
				actor: cleanActor,
				belief: cleanBelief,
				line: `${cleanActor} 当前认为：「${cleanBelief}」`,
			});
		}
	}
	return results;
}

export interface PositiveEpistemicProjectionOptions {
	/** 当前在场角色名列表（驱动块 1 筛选，并参与块 2 不知情者硬屏蔽）。 */
	readonly presentActors?: readonly string[];
	/** 故事全体候选角色名（参与块 2 不知情者姓名硬屏蔽）。 */
	readonly allActors?: readonly string[];
}

export interface PositiveEpistemicBlocks {
	readonly localBeliefLines: readonly {
		readonly actor: string;
		readonly belief: string;
		readonly line: string;
	}[];
	/** 块 1：在场者局部认知块（纯正向陈述 mistakenBeliefs，零粉红大象）。 */
	readonly localBeliefBlock: string | null;
	readonly knowerSecretLines: readonly {
		readonly id: string;
		readonly knowers: readonly string[];
		readonly line: string;
	}[];
	/** 块 2：仅知情者秘密块（块内硬禁出现任何不知情者姓名，零粉红大象）。 */
	readonly knowerSecretBlock: string | null;
	/** 全部未掌握任意秘密的不知情角色名。 */
	readonly uninformedActors: readonly string[];
	readonly combinedText: string | null;
}

/**
 * 正向认知隔离投影：将上下文注入严格拆为两个独立隔离块——
 * 1) 「在场者局部认知块」：仅陈述在场者的正向 `mistakenBeliefs`，绝不出现“不知道/不知情”；
 * 2) 「仅知情者秘密块」：仅列出知情者与净化后的秘密事实，块内硬禁出现任何不知情者姓名。
 */
export function projectPositiveEpistemicBlocks(
	secrets: readonly Pick<
		MemorySecret,
		"id" | "text" | "knowers" | "mistakenBeliefs" | "acquisition"
	>[],
	options: PositiveEpistemicProjectionOptions = {},
): PositiveEpistemicBlocks {
	const presentFilter =
		options.presentActors !== undefined && options.presentActors.length > 0
			? new Set<string>(
					options.presentActors.flatMap((name) => {
						const t = name.trim();
						return t.length > 0 ? [t, normalizeEntityName(t)] : [];
					}),
				)
			: undefined;

	const localBeliefLines = collectPositiveBeliefLines(secrets, presentFilter);
	const localBeliefBlock =
		localBeliefLines.length > 0
			? `【在场者局部认知】\n${localBeliefLines.map((item) => `- ${item.line}`).join("\n")}`
			: null;

	const candidatePool = [
		...(options.presentActors ?? []),
		...(options.allActors ?? []),
		...secrets.flatMap((s) => Object.keys(s.mistakenBeliefs)),
	];
	const allKnowers = secrets.flatMap((s) => s.knowers);
	const uninformedActors = collectUninformedNamesForSecret(
		allKnowers,
		candidatePool,
	);

	const knowerSecretLines = secrets.map((secret) => ({
		id: secret.id,
		knowers: [...secret.knowers],
		line: formatKnowerOnlySecretLine(secret, {
			allActors: candidatePool,
		}),
	}));
	const knowerSecretBlock =
		knowerSecretLines.length > 0
			? `【仅知情者秘密】\n${knowerSecretLines.map((item) => `- ${item.line}`).join("\n")}`
			: null;

	const sections = [localBeliefBlock, knowerSecretBlock].filter(
		(s): s is string => s !== null,
	);
	return {
		localBeliefLines,
		localBeliefBlock,
		knowerSecretLines,
		knowerSecretBlock,
		uninformedActors,
		combinedText: sections.length > 0 ? sections.join("\n\n") : null,
	};
}
