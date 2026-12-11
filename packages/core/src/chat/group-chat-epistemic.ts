import type {
	CharacterProfileRecord,
	StoryCastMemberRecord,
} from "../domain/assets.js";
import type { CompiledPromptMessage } from "../domain/compiled-turn.js";
import type { MemoryEvent } from "../domain/memory.js";
import { readEffectiveEdits } from "../edits/index.js";
import { type Entity, normalizeEntityName } from "../entity.js";
import { isJsonObject } from "../json.js";
import {
	SECRET_ACQUISITION_LABELS,
	type SecretAcquisition,
	parseSecretAcquisition,
} from "../memory/epistemic.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineNode } from "../timeline.js";

export interface ResolvedCastMember {
	readonly member: StoryCastMemberRecord;
	readonly profile: CharacterProfileRecord | null;
	readonly entity: Entity | null;
	readonly displayName: string;
	readonly entityId: string | null;
}

export interface GroupChatVisibleSecret {
	readonly id: string;
	readonly text: string;
	readonly knowerEntityIds: readonly string[];
	readonly knowerNames: readonly string[];
	readonly acquisition?: SecretAcquisition;
}

export interface GroupChatDerivedHistoryEntry {
	readonly nodeId: string;
	readonly role: TimelineNode["role"];
	readonly speakerProfileId: string | null;
	readonly speakerDisplayName: string | null;
	readonly content: string;
	readonly withheldPrivate: boolean;
}

export interface GroupChatSpeakerContext {
	readonly storyId: string;
	readonly speakerProfileId: string;
	readonly speakerEntityId: string | null;
	readonly speakerDisplayName: string;
	/** 每位发言角色独立的前缀缓存键（`${storyId}:${speakerProfileId}`），防止多角色互相击穿缓存。 */
	readonly promptCacheKey: string;
	/** 仅写入热尾区的角色视角、可见私密事实与正向局部认知，严守 G4 冷/温前缀不变性。 */
	readonly hotSuffix: readonly CompiledPromptMessage[];
	/** 经 entity_id 认知隔离后允许该发言角色知晓的秘密。 */
	readonly visibleSecrets: readonly GroupChatVisibleSecret[];
	/** 因该角色不在知情实体集合内而被严格屏蔽的秘密 ID。 */
	readonly withheldSecretIds: readonly string[];
	/** 仅在派生视图中标注说话人标签并过滤未在场私语的对话历史（I4/I8：绝不改写 nodes.raw）。 */
	readonly derivedHistory: readonly GroupChatDerivedHistoryEntry[];
}

export interface EntityIdentityIndex {
	readonly byId: ReadonlyMap<string, Entity>;
	readonly byNormalizedName: ReadonlyMap<string, string>;
}

/** 为群聊单角色生成独立前缀缓存键，保障各角色独立命中前缀缓存。 */
export function buildGroupChatPromptCacheKey(
	storyId: string,
	speakerProfileId: string,
): string {
	return `${storyId}:${speakerProfileId}`;
}

/** 将发言角色档案 ID 记录到既有 `node_metadata` 表（不新建平行表，不改写 nodes.raw，守 I4）。 */
export function recordGroupChatSpeakerMetadata(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	speakerProfileId: string | null,
	createdAt?: string,
): void {
	store.saveNodeMetadata({
		storyId,
		nodeId,
		speakerProfileId,
		...(createdAt === undefined ? {} : { createdAt }),
	});
}

export function buildEntityIdentityIndex(
	store: StoryStore,
	storyId: string,
): EntityIdentityIndex {
	const entities = store.listEntities(storyId);
	const byId = new Map<string, Entity>();
	const byNormalizedName = new Map<string, string>();
	for (const entity of entities) {
		byId.set(entity.id, entity);
		const normName = normalizeEntityName(entity.name);
		if (normName.length > 0 && !byNormalizedName.has(normName)) {
			byNormalizedName.set(normName, entity.id);
		}
		for (const alias of entity.aliases) {
			const normAlias = normalizeEntityName(alias);
			if (normAlias.length > 0 && !byNormalizedName.has(normAlias)) {
				byNormalizedName.set(normAlias, entity.id);
			}
		}
	}
	return { byId, byNormalizedName };
}

function resolveRefToEntityId(
	ref: string,
	index: EntityIdentityIndex,
): string | null {
	const trimmed = ref.trim();
	if (trimmed.length === 0) return null;
	if (index.byId.has(trimmed)) return trimmed;
	const norm = normalizeEntityName(trimmed);
	if (norm.length === 0) return null;
	return index.byNormalizedName.get(norm) ?? null;
}

export function resolveCastMembers(
	store: StoryStore,
	storyId: string,
	index: EntityIdentityIndex,
): ResolvedCastMember[] {
	return store.listStoryCastMembers(storyId).map((member) => {
		const profile = store.getCharacterProfile(member.profileId);
		const entity =
			member.entityId !== null
				? (index.byId.get(member.entityId) ?? null)
				: null;
		const displayName = entity?.name ?? profile?.name ?? member.profileId;
		return {
			member,
			profile,
			entity,
			displayName,
			entityId: entity?.id ?? member.entityId,
		};
	});
}

interface InternalEpistemicSecret {
	readonly id: string;
	readonly text: string;
	readonly knowerEntityIds: ReadonlySet<string>;
	readonly knowerFallbackNames: readonly string[];
	readonly mistakenBeliefByEntityId: ReadonlyMap<string, string>;
	readonly acquisition?: SecretAcquisition;
}

function collectEntityScopedSecrets(
	store: StoryStore,
	storyId: string,
	anchorNodeId: string | null,
	index: EntityIdentityIndex,
): {
	readonly secrets: readonly InternalEpistemicSecret[];
	readonly restrictedEventsByNode: ReadonlyMap<
		string,
		{
			readonly knowerEntityIds: ReadonlySet<string>;
			readonly hasPublic: boolean;
		}
	>;
} {
	const edits = readEffectiveEdits(store, storyId, anchorNodeId, "secret");
	const secrets: InternalEpistemicSecret[] = [];
	const seen = new Set<string>();
	const restrictedEventsByNode = new Map<
		string,
		{ knowerEntityIds: Set<string>; hasPublic: boolean }
	>();

	const resolveListToIds = (
		raw: readonly string[],
	): { ids: Set<string>; fallbackNames: string[] } => {
		const ids = new Set<string>();
		const fallbackNames: string[] = [];
		for (const item of raw) {
			if (item === "*") continue;
			const resolvedId = resolveRefToEntityId(item, index);
			if (resolvedId !== null) ids.add(resolvedId);
			else if (item.trim().length > 0) fallbackNames.push(item.trim());
		}
		return { ids, fallbackNames };
	};

	const resolveBeliefs = (raw: unknown): Map<string, string> => {
		const out = new Map<string, string>();
		if (!isJsonObject(raw)) return out;
		for (const [actorKey, belief] of Object.entries(raw)) {
			if (typeof belief !== "string" || belief.trim().length === 0) continue;
			const resolvedId = resolveRefToEntityId(actorKey, index);
			if (resolvedId !== null) out.set(resolvedId, belief.trim());
		}
		return out;
	};

	if (anchorNodeId !== null) {
		const events: readonly MemoryEvent[] = store.getEventsForPath(
			anchorNodeId,
			{
				limit: 1000,
			},
		);
		for (const ev of events) {
			const entry = restrictedEventsByNode.get(ev.sourceNodeId) ?? {
				knowerEntityIds: new Set<string>(),
				hasPublic: false,
			};
			restrictedEventsByNode.set(ev.sourceNodeId, entry);
			const edit = edits.get(ev.id);
			if (edit?.disabled === true) continue;
			if (ev.knowers.length === 0 || ev.knowers.includes("*")) {
				entry.hasPublic = true;
				continue;
			}
			const ov = isJsonObject(edit?.value) ? edit.value : null;
			const rawKnowers = Array.isArray(ov?.knowers)
				? (ov.knowers.filter(
						(v): v is string => typeof v === "string",
					) as string[])
				: [...ev.knowers, ...ev.participants];
			const { ids, fallbackNames } = resolveListToIds(rawKnowers);
			for (const id of ids) entry.knowerEntityIds.add(id);
			seen.add(ev.id);
			const acq = parseSecretAcquisition(ov?.acquisition);
			secrets.push({
				id: ev.id,
				text: typeof ov?.text === "string" ? ov.text : ev.text,
				knowerEntityIds: ids,
				knowerFallbackNames: fallbackNames,
				mistakenBeliefByEntityId: resolveBeliefs(ov?.mistakenBeliefs),
				...(acq ? { acquisition: acq } : {}),
			});
		}
	}

	for (const profile of store.listEntityProfiles(storyId)) {
		for (const secret of profile.secrets) {
			const edit = edits.get(secret.id);
			if (seen.has(secret.id) || edit?.disabled === true) continue;
			seen.add(secret.id);
			const ov = isJsonObject(edit?.value) ? edit.value : null;
			const rawKnowers = Array.isArray(ov?.knowers ?? ov?.knownBy)
				? ((ov?.knowers ?? ov?.knownBy) as unknown[]).filter(
						(v): v is string => typeof v === "string",
					)
				: [...secret.knownBy];
			const { ids, fallbackNames } = resolveListToIds(rawKnowers);
			const acq = parseSecretAcquisition(ov?.acquisition);
			const text =
				typeof ov?.text === "string"
					? ov.text
					: typeof ov?.fact === "string"
						? ov.fact
						: secret.fact;
			secrets.push({
				id: secret.id,
				text,
				knowerEntityIds: ids,
				knowerFallbackNames: fallbackNames,
				mistakenBeliefByEntityId: resolveBeliefs(
					ov?.mistakenBeliefs ?? secret.mistakenBeliefs,
				),
				...(acq ? { acquisition: acq } : {}),
			});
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
		seen.add(target);
		const rawKnowers = Array.isArray(edit.value.knowers ?? edit.value.knownBy)
			? ((edit.value.knowers ?? edit.value.knownBy) as unknown[]).filter(
					(v): v is string => typeof v === "string",
				)
			: [];
		const { ids, fallbackNames } = resolveListToIds(rawKnowers);
		const acq = parseSecretAcquisition(edit.value.acquisition);
		secrets.push({
			id: target,
			text,
			knowerEntityIds: ids,
			knowerFallbackNames: fallbackNames,
			mistakenBeliefByEntityId: resolveBeliefs(edit.value.mistakenBeliefs),
			...(acq ? { acquisition: acq } : {}),
		});
	}

	return { secrets, restrictedEventsByNode };
}

/**
 * 构建单个群聊发言角色的防串戏上下文（按 `entity_id` 隔离秘密，写入 `hotSuffix`，守 G4/I4/I8）。
 */
export function buildGroupChatSpeakerContext(
	store: StoryStore,
	storyId: string,
	speakerProfileId: string,
	options: { readonly anchorNodeId?: string | null } = {},
): GroupChatSpeakerContext {
	const index = buildEntityIdentityIndex(store, storyId);
	const castList = resolveCastMembers(store, storyId, index);
	const castByProfileId = new Map(
		castList.map((item) => [item.member.profileId, item] as const),
	);
	const speaker = castByProfileId.get(speakerProfileId);
	if (!speaker) {
		throw new Error(
			`发言角色 ${speakerProfileId} 不在故事 ${storyId} 的演职员表中`,
		);
	}

	const anchorNodeId =
		options.anchorNodeId !== undefined
			? options.anchorNodeId
			: (store.getHead(storyId)?.id ?? null);
	const { secrets, restrictedEventsByNode } = collectEntityScopedSecrets(
		store,
		storyId,
		anchorNodeId,
		index,
	);

	const visibleSecrets: GroupChatVisibleSecret[] = [];
	const withheldSecretIds: string[] = [];
	const beliefLines: string[] = [];

	for (const secret of secrets) {
		const speakerKnows =
			speaker.entityId !== null && secret.knowerEntityIds.has(speaker.entityId);
		if (speakerKnows) {
			const knowerNames = [
				...[...secret.knowerEntityIds].map(
					(id) => index.byId.get(id)?.name ?? id,
				),
				...secret.knowerFallbackNames,
			];
			visibleSecrets.push({
				id: secret.id,
				text: secret.text,
				knowerEntityIds: [...secret.knowerEntityIds],
				knowerNames,
				...(secret.acquisition ? { acquisition: secret.acquisition } : {}),
			});
		} else {
			withheldSecretIds.push(secret.id);
			if (speaker.entityId !== null) {
				const belief = secret.mistakenBeliefByEntityId.get(speaker.entityId);
				if (belief !== undefined) {
					beliefLines.push(`${speaker.displayName} 当前认为：「${belief}」`);
				}
			}
		}
	}

	const pathNodes =
		anchorNodeId === null ? [] : store.getPathToNode(anchorNodeId);
	const metaByNode = store.listNodeMetadataForNodes(
		pathNodes.map((node) => node.id),
	);
	const derivedHistory: GroupChatDerivedHistoryEntry[] = pathNodes.map(
		(node) => {
			const meta = metaByNode.get(node.id);
			const nodeSpeakerProfileId = meta?.speakerProfileId ?? null;
			const nodeSpeaker =
				nodeSpeakerProfileId !== null
					? castByProfileId.get(nodeSpeakerProfileId)
					: undefined;
			const speakerDisplayName =
				nodeSpeaker?.displayName ??
				(nodeSpeakerProfileId !== null
					? (store.getCharacterProfile(nodeSpeakerProfileId)?.name ??
						nodeSpeakerProfileId)
					: null);

			const restriction = restrictedEventsByNode.get(node.id);
			const isRestrictedPrivateFloor =
				restriction !== undefined &&
				!restriction.hasPublic &&
				restriction.knowerEntityIds.size > 0 &&
				(speaker.entityId === null ||
					!restriction.knowerEntityIds.has(speaker.entityId));

			if (isRestrictedPrivateFloor) {
				return {
					nodeId: node.id,
					role: node.role,
					speakerProfileId: nodeSpeakerProfileId,
					speakerDisplayName,
					content: "[一段未在场的私密交谈]",
					withheldPrivate: true,
				};
			}

			const labeled =
				node.role === "assistant" && speakerDisplayName !== null
					? `[${speakerDisplayName}] ${node.raw}`
					: node.raw;
			return {
				nodeId: node.id,
				role: node.role,
				speakerProfileId: nodeSpeakerProfileId,
				speakerDisplayName,
				content: labeled,
				withheldPrivate: false,
			};
		},
	);

	const hotLines: string[] = [
		`【当前发言角色】${speaker.displayName}（profileId=${speakerProfileId}${speaker.entityId ? `, entityId=${speaker.entityId}` : ""}）`,
	];
	if (speaker.entity?.description) {
		hotLines.push(`角色简介：${speaker.entity.description}`);
	}
	if (visibleSecrets.length > 0) {
		hotLines.push("【该角色知晓的私密事实】");
		for (const item of visibleSecrets) {
			const acq = item.acquisition
				? ` · 途径：${SECRET_ACQUISITION_LABELS[item.acquisition]}`
				: "";
			hotLines.push(
				`- 知情者：${item.knowerNames.join("、")}${acq} — 「${item.text}」`,
			);
		}
	}
	if (beliefLines.length > 0) {
		hotLines.push("【该角色当前的局部认知】");
		for (const line of beliefLines) {
			hotLines.push(`- ${line}`);
		}
	}

	return {
		storyId,
		speakerProfileId,
		speakerEntityId: speaker.entityId,
		speakerDisplayName: speaker.displayName,
		promptCacheKey: buildGroupChatPromptCacheKey(storyId, speakerProfileId),
		hotSuffix: [{ role: "system", content: hotLines.join("\n") }],
		visibleSecrets,
		withheldSecretIds,
		derivedHistory,
	};
}
