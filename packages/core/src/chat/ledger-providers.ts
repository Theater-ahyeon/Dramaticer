import type {
	ContextItemSource,
	ContextSlotContent,
	ContextSlotProvider,
	ContextTraceItem,
} from "../context/assembler.js";
import type { ContextMessage } from "../context/template.js";
import {
	type WorldModelKind,
	isRetiredWorldModelKind,
} from "../domain/world-model.js";
import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import {
	CHARACTER_PROFILE_FIELD_LABELS,
	type CharacterProfile,
	type CharacterProfileField,
	type CharacterProfileNote,
	readCharacterProfiles,
	readSceneKnowledge,
} from "../ledger/character-profile.js";
import { readLedger } from "../ledger/read.js";
import {
	DEFAULT_REUNION_UNRESOLVED_LIMIT,
	REUNION_KIND_LABELS,
	formatReunionMention,
	selectReunionMentions,
} from "../ledger/reunion.js";
import { USER_WILL_KINDS, type UserWillKind } from "../ledger/schema.js";
import { createWorldModel } from "../memory/world-model.js";
import { readStoryFeatureState } from "../settings/features.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";

function contextItem(
	label: string,
	tokens: number,
	source: ContextItemSource,
): ContextTraceItem {
	return { label, tokens, source };
}

/** 状态槽位注入的是台账快照；逐条来源按叶子路径拆开。 */
function stateItems(
	state: JsonObject,
	estimator: TokenEstimator,
): ContextTraceItem[] {
	const items: ContextTraceItem[] = [];
	const walk = (value: JsonValue, path: readonly string[]): void => {
		const namespace = path[0] ?? "";
		if (namespace === "userWill") return;
		if (isJsonObject(value)) {
			for (const [key, child] of Object.entries(value)) {
				walk(child as JsonValue, [...path, key]);
			}
			return;
		}
		if (path.length === 0) return;
		const label = path.slice(1).join(" · ") || path[0] || "";
		const text = `${label}：${JSON.stringify(value)}`;
		items.push(
			contextItem(label, estimator(text), {
				kind: "state",
				target: JSON.stringify(path),
				label,
			}),
		);
	};
	walk(state as JsonValue, []);
	return items;
}

/** 把固定的消息集合包装成槽位提供者，例如角色卡生成的系统提示词。 */
export function createStaticSlotProvider(
	messages: readonly ContextMessage[],
	source: string,
): ContextSlotProvider {
	if (typeof source !== "string" || source.length === 0) {
		throw new Error("槽位内容的来源描述必须是非空字符串");
	}
	if (messages.length === 0) {
		throw new Error(`槽位 ${source} 至少要有一条消息`);
	}
	for (const message of messages) {
		if (typeof message.content !== "string" || message.content.length === 0) {
			throw new Error(`槽位 ${source} 的消息内容必须是非空字符串`);
		}
	}
	const frozen = messages.map((message) => ({ ...message }));
	return {
		packKey: JSON.stringify({ source, messages: frozen }),
		provide(): ContextSlotContent {
			return { messages: frozen, source };
		},
	};
}

export interface StateSlotProviderOptions {
	/** 世界模型的表示方式；默认台账。 */
	readonly worldModel?: WorldModelKind;
}

/** 从世界模型读取当前状态，把硬事实与补充段落渲染成系统消息。 */
export function createStateSlotProvider(
	store: StoryStore,
	options: StateSlotProviderOptions = {},
): ContextSlotProvider {
	const worldModel = createWorldModel(store, options.worldModel);
	const retired =
		options.worldModel !== undefined &&
		isRetiredWorldModelKind(options.worldModel)
			? `（旧设置 ${options.worldModel} 已按台账处理）`
			: "";
	const estimator = createTokenEstimator();
	return {
		packKey: `state:${worldModel.kind}`,
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const view = worldModel.read(request.nodeId);
			if (Object.keys(view.state).length === 0 && view.sections.length === 0) {
				return null;
			}
			const messages: ContextMessage[] = [
				{
					role: "system",
					content: `当前状态：\n${JSON.stringify(view.state, null, 2)}`,
				},
			];
			const items = stateItems(view.state, estimator);
			for (const section of view.sections) {
				messages.push({
					role: "system",
					content: `${section.title}：\n${section.text}`,
				});
				items.push(
					contextItem(section.title, estimator(section.text), {
						kind: "state",
						target: JSON.stringify(["section", section.title]),
						label: section.title,
					}),
				);
			}
			return { messages, source: `${view.source}${retired}`, items };
		},
	};
}

/** 默认注入最近几场归档的知情标注。 */
export const DEFAULT_PROFILE_KNOWLEDGE_SCENES = 3;

/** 注入时最多列出的未了结事项条数。 */
const PROFILE_UNRESOLVED_LIMIT = 3;

/** 知情标注里摘要的截断长度。 */
const PROFILE_SUMMARY_CLIP = 60;

export interface ProfileSlotProviderOptions {
	/** 知情标注覆盖最近几场归档，默认 3。 */
	readonly knowledgeSceneLimit?: number;
}

function formatProfileNote(note: CharacterProfileNote): string {
	return `- ${CHARACTER_PROFILE_FIELD_LABELS[note.field]}：${note.text}（场次 ${note.sceneEndNodeId}）`;
}

/** 想要、瞒着、说话样本取最新一条；上次出场与未了结单独排。 */
function formatCharacterProfile(profile: CharacterProfile): string {
	const latest = new Map<CharacterProfileField, CharacterProfileNote>();
	for (const note of profile.notes) latest.set(note.field, note);
	const lines: string[] = [];
	for (const field of ["want", "hide", "speech"] as const) {
		const note = latest.get(field);
		if (note !== undefined) lines.push(formatProfileNote(note));
	}
	if (profile.lastScene !== null) {
		lines.push(
			`- 上次出场：场次 ${profile.lastScene.endNodeId}（起于 ${profile.lastScene.startNodeId}）`,
		);
	}
	const unresolved = profile.notes
		.filter((note) => note.field === "unresolved")
		.slice(-PROFILE_UNRESOLVED_LIMIT);
	if (unresolved.length > 0) {
		lines.push(
			`- 未了结：${unresolved
				.map((note) => `${note.text}（场次 ${note.sceneEndNodeId}）`)
				.join("；")}`,
		);
	}
	return lines.join("\n");
}

function clipProfileSummary(summary: string): string {
	const text = summary.replace(/\s+/g, " ").trim();
	if (text.length <= PROFILE_SUMMARY_CLIP) return text;
	return `${text.slice(0, PROFILE_SUMMARY_CLIP)}…`;
}

/**
 * 当前在场人物的档案与最近几场的知情标注。档案全部来自场次归档；
 * 还没有归档时不注入，避免空段。没有变化时返回 null。
 */
export function createProfileSlotProvider(
	store: StoryStore,
	options: ProfileSlotProviderOptions = {},
): ContextSlotProvider {
	const sceneLimit =
		options.knowledgeSceneLimit ?? DEFAULT_PROFILE_KNOWLEDGE_SCENES;
	if (!Number.isInteger(sceneLimit) || sceneLimit < 1) {
		throw new Error("知情标注的场次数上限必须是正整数");
	}
	const estimator = createTokenEstimator();
	return {
		packKey: `profile:${sceneLimit}`,
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const nodeId = request.nodeId;
			const archives = store.listSceneArchivesAlongPath(nodeId);
			if (archives.length === 0) return null;
			const latestScene = archives[archives.length - 1];
			const log = store.getLatestSceneLogOnPath(nodeId);
			const present = new Set(log?.present ?? latestScene?.present ?? []);
			const blocks: string[] = [];
			const items: ContextTraceItem[] = [];
			for (const profile of readCharacterProfiles(store, nodeId)) {
				if (!present.has(profile.who)) continue;
				const text = formatCharacterProfile(profile);
				if (text.length === 0) continue;
				const block = `${profile.who}：\n${text}`;
				blocks.push(block);
				const entity = store.findEntityByName(request.storyId, profile.who);
				items.push(
					contextItem(
						profile.who,
						estimator(block),
						entity === null
							? {
									kind: "scene",
									nodeId:
										profile.lastScene?.endNodeId ??
										archives[0]?.endNodeId ??
										nodeId,
								}
							: { kind: "wiki", id: entity.id, name: profile.who },
					),
				);
			}
			const knows =
				readStoryFeatureState(store, request.storyId, request.featureOverrides)
					.values.knows === true;
			const annotatedScenes = knows
				? readSceneKnowledge(store, nodeId)
						.facts.slice(-sceneLimit)
						.filter((fact) => fact.uninformed.length > 0)
				: [];
			const sections: string[] = [];
			if (blocks.length > 0) {
				sections.push(`人物档案：\n${blocks.join("\n\n")}`);
			}
			if (annotatedScenes.length > 0) {
				const lines = annotatedScenes.map((fact) => {
					const knowersText =
						fact.informed.length > 0
							? `仅 ${fact.informed.join("、")} 知情`
							: "仅当场知情者知晓";
					return `- 场次 ${fact.endNodeId}（${clipProfileSummary(fact.summary)}）：${knowersText}`;
				});
				sections.push(`知情标注（仅列知情者）：\n${lines.join("\n")}`);
				for (const fact of annotatedScenes) {
					items.push(
						contextItem(
							`场次 ${fact.endNodeId} 的知情标注`,
							estimator(
								`${clipProfileSummary(fact.summary)}：${fact.informed.join("、")}`,
							),
							{ kind: "scene", nodeId: fact.endNodeId },
						),
					);
				}
			}
			if (sections.length === 0) return null;
			return {
				messages: [{ role: "system", content: sections.join("\n\n") }],
				source: `profile:${blocks.length} 人，知情标注 ${annotatedScenes.length} 场`,
				items,
			};
		},
	};
}

/** 重逢注入的配置。 */
export interface ReunionSlotProviderOptions {
	/** 「最近窗口」的楼数；不设置时与默认历史窗口一致。 */
	readonly recentFloors?: number;
	/** 每个人物最多列出的未了结事项条数，默认 3。 */
	readonly unresolvedLimit?: number;
}

export interface ReunionSlotProvider extends ContextSlotProvider {
	readonly options: ReunionSlotProviderOptions;
}

export function isReunionSlotProvider(
	value: ContextSlotProvider | undefined,
): value is ReunionSlotProvider {
	return value !== undefined && "options" in value;
}

/**
 * 久未出场的人物、地点与物品被提到时，注入它们的档案：
 * 上次出场的场次、当时的关系与未了结的事。触发是纯程序判断，不调用模型。
 */
export function createReunionSlotProvider(
	store: StoryStore,
	options: ReunionSlotProviderOptions = {},
): ReunionSlotProvider {
	const unresolvedLimit =
		options.unresolvedLimit ?? DEFAULT_REUNION_UNRESOLVED_LIMIT;
	if (!Number.isInteger(unresolvedLimit) || unresolvedLimit < 1) {
		throw new Error("重逢注入的未了结条数上限必须是正整数");
	}
	const providerOptions: ReunionSlotProviderOptions = {
		...options,
		recentFloors: options.recentFloors,
		unresolvedLimit,
	};
	const estimator = createTokenEstimator();
	return {
		options: providerOptions,
		packKey: JSON.stringify({
			recentFloors: providerOptions.recentFloors ?? null,
			unresolvedLimit,
		}),
		provide(request): ContextSlotContent | null {
			const nodeId =
				request.nodeId ?? store.getHead(request.storyId)?.id ?? null;
			if (nodeId === null) return null;
			if (
				readStoryFeatureState(store, request.storyId, request.featureOverrides)
					.values.reunion !== true
			)
				return null;
			const path = store.getPathToNode(nodeId);
			const lastUser = [...path].reverse().find((node) => node.role === "user");
			if (lastUser === undefined) return null;
			const trigger = [lastUser.raw];
			const mentions = selectReunionMentions({
				store,
				storyId: request.storyId,
				nodeId,
				triggerText: trigger.join("\n"),
				...(providerOptions.recentFloors === undefined
					? {}
					: { recentFloors: providerOptions.recentFloors }),
			});
			if (mentions.length === 0) return null;
			const counts = new Map<string, number>();
			for (const mention of mentions) {
				const label = REUNION_KIND_LABELS[mention.candidate.kind];
				counts.set(label, (counts.get(label) ?? 0) + 1);
			}
			const summary = [...counts.entries()]
				.map(([label, count]) => `${label} ${count}`)
				.join("、");
			const items = mentions.map((mention) => {
				const candidate = mention.candidate;
				const entity = store.findEntityByName(request.storyId, candidate.name);
				return contextItem(
					candidate.name,
					estimator(formatReunionMention(mention)),
					entity === null
						? { kind: "scene", nodeId: candidate.lastScene.endNodeId }
						: { kind: "wiki", id: entity.id, name: candidate.name },
				);
			});
			return {
				messages: [
					{
						role: "system",
						content: `重逢档案：\n${mentions.map(formatReunionMention).join("\n\n")}`,
					},
				],
				source: `reunion:${summary}`,
				items,
			};
		},
	};
}

/** 用户意志在提示词里的类别标签。 */
const USER_WILL_LABELS: Readonly<Record<UserWillKind, string>> = {
	preference: "偏好",
	boundary: "底线",
	correction: "纠正",
};

interface UserWillLine {
	readonly id: string;
	readonly kind: UserWillKind;
	readonly text: string;
	readonly createdAt: string;
}

/**
 * 取当前路径上的用户意志条目；分支切换后只出现当前分支写入的条目。
 * 没有条目时返回 null，由 Trace 记为缺失槽位。
 */
export function createUserWillSlotProvider(
	store: StoryStore,
): ContextSlotProvider {
	const estimator = createTokenEstimator();
	return {
		packKey: "userWill",
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const value = readLedger(store, request.nodeId, ["userWill"]);
			if (!isJsonObject(value)) return null;
			const entries: UserWillLine[] = [];
			for (const [id, entry] of Object.entries(value)) {
				if (!isJsonObject(entry)) continue;
				const kind = entry.kind;
				const text = entry.text;
				if (
					typeof kind !== "string" ||
					!(USER_WILL_KINDS as readonly string[]).includes(kind)
				) {
					continue;
				}
				if (typeof text !== "string" || text.trim().length === 0) continue;
				const createdAt =
					typeof entry.createdAt === "string" ? entry.createdAt : "";
				entries.push({ id, kind: kind as UserWillKind, text, createdAt });
			}
			if (entries.length === 0) return null;
			entries.sort(
				(left, right) =>
					left.createdAt.localeCompare(right.createdAt) ||
					left.id.localeCompare(right.id),
			);
			const lines = entries.map(
				(entry) => `- 【${USER_WILL_LABELS[entry.kind]}】${entry.text}`,
			);
			return {
				messages: [
					{ role: "system", content: `用户意志：\n${lines.join("\n")}` },
				],
				source: `userWill:${entries.length} 条`,
				items: entries.map((entry, index) =>
					contextItem(
						`${USER_WILL_LABELS[entry.kind]}：${entry.text}`,
						estimator(lines[index] ?? entry.text),
						{ kind: "pref", id: entry.id },
					),
				),
			};
		},
	};
}
