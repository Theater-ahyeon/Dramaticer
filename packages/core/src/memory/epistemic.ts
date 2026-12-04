import type { CodexSecret } from "../domain/world-codex.js";
import { readEffectiveEdits } from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import { isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import { indexPath, requireAnchor } from "./view-shared.js";

/** 正向认知建模下的秘密投影：仅包含秘密本体、知情者与各角色局部/错误认知。 */
export interface MemorySecret {
	readonly id: string;
	readonly text: string;
	readonly knowers: readonly string[];
	readonly mistakenBeliefs: Readonly<Record<string, string>>;
	readonly unlockWhen: string | null;
	readonly nodeId: string | null;
	readonly floorNo: number | null;
	readonly locked: boolean;
	readonly edited: boolean;
}

function readNames(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (trimmed.length === 0 || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
	}
	return out;
}

function readMistakenBeliefs(
	value: unknown,
	entityNameById: ReadonlyMap<string, string>,
): Record<string, string> {
	if (!isJsonObject(value)) return {};
	const out: Record<string, string> = {};
	for (const [actorKey, belief] of Object.entries(value)) {
		if (typeof belief !== "string" || belief.trim().length === 0) continue;
		const resolvedActor = entityNameById.get(actorKey) ?? actorKey.trim();
		if (resolvedActor.length === 0) continue;
		out[resolvedActor] = belief.trim();
	}
	return out;
}

function resolveKnowerNames(
	rawNames: readonly string[],
	entityNameById: ReadonlyMap<string, string>,
): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of rawNames) {
		const resolved = entityNameById.get(item) ?? item.trim();
		if (resolved.length === 0 || seen.has(resolved)) continue;
		seen.add(resolved);
		out.push(resolved);
	}
	return out;
}

function readKnowledgeFactsByFactId(
	store: StoryStore,
	anchor: string,
): Map<string, Set<string>> {
	const told = new Map<string, Set<string>>();
	const knowledge = store.getStateSnapshot(anchor).state as unknown;
	const table = isJsonObject(knowledge) ? knowledge.knowledge : undefined;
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

function projectCodexSecret(
	secret: CodexSecret,
	toldNames: ReadonlySet<string>,
	entityNameById: ReadonlyMap<string, string>,
	override: ReturnType<typeof readEffectiveEdits> extends Map<string, infer V>
		? V | undefined
		: never,
	anchor: string | null,
	floorOf: ReadonlyMap<string, number>,
): MemorySecret {
	const overrideObj = isJsonObject(override?.value) ? override.value : null;
	const baseKnowers = resolveKnowerNames(secret.knownBy, entityNameById);
	const knowerSet = new Set<string>(baseKnowers);
	for (const name of toldNames) knowerSet.add(name);
	const knowers =
		overrideObj?.knowers !== undefined
			? resolveKnowerNames(readNames(overrideObj.knowers), entityNameById)
			: overrideObj?.knownBy !== undefined
				? resolveKnowerNames(readNames(overrideObj.knownBy), entityNameById)
				: [...knowerSet];
	const knowerNorms = new Set(knowers.map((name) => normalizeEntityName(name)));
	const rawBeliefs =
		overrideObj?.mistakenBeliefs !== undefined
			? readMistakenBeliefs(overrideObj.mistakenBeliefs, entityNameById)
			: readMistakenBeliefs(secret.mistakenBeliefs, entityNameById);
	const mistakenBeliefs: Record<string, string> = {};
	for (const [actor, belief] of Object.entries(rawBeliefs)) {
		// 角色一旦成为知情者，就不再保留此秘密对应的错误局部认知。
		if (!knowerNorms.has(normalizeEntityName(actor))) {
			mistakenBeliefs[actor] = belief;
		}
	}
	const unlockWhen =
		typeof overrideObj?.unlockWhen === "string"
			? overrideObj.unlockWhen.trim() || null
			: (secret.unlockWhen ?? null);
	return {
		id: secret.id,
		text:
			typeof overrideObj?.text === "string"
				? overrideObj.text
				: typeof overrideObj?.fact === "string"
					? overrideObj.fact
					: secret.fact,
		knowers,
		mistakenBeliefs,
		unlockWhen,
		nodeId: override?.nodeId ?? anchor,
		floorNo:
			override?.nodeId !== undefined && override.nodeId !== null
				? (floorOf.get(override.nodeId) ?? null)
				: null,
		locked: override?.locked === true,
		edited: overrideObj !== null,
	};
}

/**
 * 读取当前路径上的秘密投影：
 * 1. 自动记录中仅限部分角色知晓的事件；
 * 2. 世界图谱 `entity_profiles.secrets_json` 中的结构化秘密与错误局部认知；
 * 3. 玩家在修改表里新增或覆写的秘密条目。
 */
export function readMemorySecrets(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): MemorySecret[] {
	const anchor = requireAnchor(store, storyId, nodeId);
	const edits = readEffectiveEdits(store, storyId, anchor, "secret");
	const entityNameById = new Map<string, string>(
		store.listEntities(storyId).map((entity) => [entity.id, entity.name]),
	);
	const secrets: MemorySecret[] = [];
	const seen = new Set<string>();
	const floorOf =
		anchor === null
			? new Map<string, number>()
			: indexPath(store, anchor).floorOf;
	const told =
		anchor === null
			? new Map<string, Set<string>>()
			: readKnowledgeFactsByFactId(store, anchor);

	if (anchor !== null) {
		const events = store.getEventsForPath(anchor, { limit: 1000 });
		const cast = new Set<string>();
		for (const event of events) {
			for (const name of event.participants) cast.add(name);
			for (const name of event.knowers) if (name !== "*") cast.add(name);
		}
		for (const event of events) {
			if (event.knowers.length === 0 || event.knowers.includes("*")) continue;
			const knowers = new Set([...event.knowers, ...event.participants]);
			for (const name of told.get(event.id) ?? []) knowers.add(name);
			const edit = edits.get(event.id);
			if (edit?.disabled === true) continue;
			const override = isJsonObject(edit?.value) ? edit.value : null;
			const hasRestrictedAudience = [...cast].some(
				(name) => !knowers.has(name),
			);
			if (!hasRestrictedAudience && override === null) continue;
			seen.add(event.id);
			secrets.push({
				id: event.id,
				text: typeof override?.text === "string" ? override.text : event.text,
				knowers:
					override?.knowers !== undefined
						? readNames(override.knowers)
						: [...knowers],
				mistakenBeliefs:
					override?.mistakenBeliefs !== undefined
						? readMistakenBeliefs(override.mistakenBeliefs, entityNameById)
						: {},
				unlockWhen:
					typeof override?.unlockWhen === "string"
						? override.unlockWhen.trim() || null
						: null,
				nodeId: event.sourceNodeId,
				floorNo: floorOf.get(event.sourceNodeId) ?? null,
				locked: edit?.locked === true,
				edited: override !== null,
			});
		}
	}

	for (const profile of store.listEntityProfiles(storyId)) {
		for (const secret of profile.secrets) {
			if (seen.has(secret.id)) continue;
			const edit = edits.get(secret.id);
			if (edit?.disabled === true) continue;
			seen.add(secret.id);
			secrets.push(
				projectCodexSecret(
					secret,
					told.get(secret.id) ?? new Set<string>(),
					entityNameById,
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
		const text =
			typeof edit.value.text === "string"
				? edit.value.text
				: typeof edit.value.fact === "string"
					? edit.value.fact
					: null;
		if (text === null) continue;
		const rawKnowers =
			edit.value.knowers !== undefined
				? edit.value.knowers
				: edit.value.knownBy;
		secrets.push({
			id: target,
			text,
			knowers: resolveKnowerNames(readNames(rawKnowers), entityNameById),
			mistakenBeliefs: readMistakenBeliefs(
				edit.value.mistakenBeliefs,
				entityNameById,
			),
			unlockWhen:
				typeof edit.value.unlockWhen === "string"
					? edit.value.unlockWhen.trim() || null
					: null,
			nodeId: edit.nodeId,
			floorNo: null,
			locked: edit.locked,
			edited: true,
		});
	}
	return secrets;
}

/** 仅输出知情者名单与私密事实，严禁包含未列出的角色名字或负向提示词。 */
export function formatKnowerOnlySecretLine(secret: {
	readonly text: string;
	readonly knowers: readonly string[];
}): string {
	const knowersText =
		secret.knowers.length > 0 ? secret.knowers.join("、") : "暂无公开知情者";
	return `私密事实（仅知情者：${knowersText}）：「${secret.text}」`;
}

/** 从秘密集合提取各角色的正向局部/错误认知行（可选按角色列表过滤）。 */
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
			const cleanBelief = belief.trim();
			if (cleanActor.length === 0 || cleanBelief.length === 0) continue;
			if (
				actorFilter !== undefined &&
				!actorFilter.has(cleanActor) &&
				!actorFilter.has(normalizeEntityName(cleanActor))
			) {
				continue;
			}
			const dedupeKey = `${cleanActor}\u0000${cleanBelief}`;
			if (seen.has(dedupeKey)) continue;
			seen.add(dedupeKey);
			results.push({
				actor: cleanActor,
				belief: cleanBelief,
				line: `${cleanActor} 当前认为：「${cleanBelief}」`,
			});
		}
	}
	return results;
}
