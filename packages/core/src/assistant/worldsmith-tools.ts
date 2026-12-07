import { parseDeclarativePlugin } from "../domain/declarative-parsers.js";
import {
	SKILL_AUDIENCES,
	type SkillAudience,
	isSkillAudience,
} from "../domain/declarative-plugins.js";
import { ENTITY_KINDS, isEntityKind } from "../domain/entity.js";
import {
	CODEX_ROLES_IN_STORY,
	OPEN_THREAD_STATUSES,
	assertCodexSecrets,
	isCodexRoleInStory,
	isOpenThreadStatus,
} from "../domain/world-codex.js";
import { assertPlainObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import type { DeepToolDefinition } from "../tools/registry.js";
import {
	type WorldsmithAxiomDraft,
	type WorldsmithDraft,
	type WorldsmithEntityDraft,
	type WorldsmithOpenThreadDraft,
	type WorldsmithRelationDraft,
	type WorldsmithSkillDraft,
	getWorldsmithSession,
	makeWorldsmithKey,
	toWorldsmithSkillPlugin,
	updateWorldsmithSession,
} from "./worldsmith-store.js";

function reqStr(
	obj: Record<string, unknown>,
	key: string,
	label: string,
): string {
	const val = obj[key];
	if (typeof val !== "string" || val.trim().length === 0) {
		throw new Error(`${label}.${key} 必须是非空字符串`);
	}
	return val.trim();
}

function optStr(obj: Record<string, unknown>, key: string): string | undefined {
	const val = obj[key];
	if (val === undefined || val === null) return undefined;
	if (typeof val !== "string") return undefined;
	return val.trim();
}

function optStrList(
	obj: Record<string, unknown>,
	key: string,
): string[] | undefined {
	const val = obj[key];
	if (val === undefined) return undefined;
	if (!Array.isArray(val)) {
		throw new Error(`${key} 必须是字符串数组`);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of val) {
		if (typeof item !== "string" || item.trim().length === 0) continue;
		const clean = item.trim();
		if (!seen.has(clean)) {
			seen.add(clean);
			out.push(clean);
		}
	}
	return out;
}

function applyDraftMutation(
	store: Pick<StoryStore, "extensionDb">,
	sessionId: string,
	onDraftUpdated: (draft: WorldsmithDraft) => void,
	mutate: (draft: WorldsmithDraft) => WorldsmithDraft,
): WorldsmithDraft {
	const session = getWorldsmithSession(store, sessionId);
	if (session === null) {
		throw new Error(`创世工坊会话不存在：${sessionId}`);
	}
	const next = mutate(session.draft);
	const saved = updateWorldsmithSession(store, sessionId, {
		title: next.title,
		draft: next,
	});
	onDraftUpdated(saved.draft);
	return saved.draft;
}

/**
 * 创世工坊工具集：
 * 全部声明为 `permission: "read"`，确保 `runDeepTurn` 内 `executor-tools.ts` 可直接执行，
 * 同时写入严格隔离在当前 `worldsmith_sessions.draft_json`，在玩家点击最终确认前不碰生产故事表。
 */
export function createWorldsmithTools(
	sessionId: string,
	store: Pick<StoryStore, "extensionDb">,
	onDraftUpdated: (draft: WorldsmithDraft) => void,
): DeepToolDefinition[] {
	return [
		{
			name: "draft_read",
			description: "读取当前创世工坊草案的完整结构化内容。",
			parameters: {
				type: "object",
				properties: {},
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "读取故事草案……",
			execute: () => {
				const session = getWorldsmithSession(store, sessionId);
				if (session === null) throw new Error(`会话不存在：${sessionId}`);
				return JSON.stringify(session.draft);
			},
		},
		{
			name: "draft_set_story_meta",
			description: "设置故事标题、简介、主角 key、开场白或玩家人设文本。",
			parameters: {
				type: "object",
				properties: {
					title: { type: "string" },
					summary: { type: "string" },
					protagonistKey: { type: "string" },
					openingGreeting: { type: "string" },
					personaText: { type: "string" },
				},
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "更新故事基础信息……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_set_story_meta");
				const next = applyDraftMutation(
					store,
					sessionId,
					onDraftUpdated,
					(d) => ({
						...d,
						...(optStr(obj, "title")
							? { title: optStr(obj, "title") as string }
							: {}),
						...(obj.summary !== undefined
							? { summary: optStr(obj, "summary") ?? "" }
							: {}),
						...(obj.protagonistKey !== undefined
							? { protagonistKey: optStr(obj, "protagonistKey") || null }
							: {}),
						...(obj.openingGreeting !== undefined
							? { openingGreeting: optStr(obj, "openingGreeting") ?? "" }
							: {}),
						...(obj.personaText !== undefined
							? { personaText: optStr(obj, "personaText") ?? "" }
							: {}),
					}),
				);
				return JSON.stringify({ ok: true, title: next.title });
			},
		},
		{
			name: "draft_upsert_world_axiom",
			description: "新增或更新一条世界法则 / 常识公理。",
			parameters: {
				type: "object",
				properties: {
					key: { type: "string" },
					title: { type: "string" },
					content: { type: "string" },
					enabled: { type: "boolean" },
				},
				required: ["title", "content"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "写入世界法则……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_upsert_world_axiom");
				const title = reqStr(obj, "title", "draft_upsert_world_axiom");
				const content = reqStr(obj, "content", "draft_upsert_world_axiom");
				const key = optStr(obj, "key") || makeWorldsmithKey(title, "axiom");
				const enabled = typeof obj.enabled === "boolean" ? obj.enabled : true;
				const entry: WorldsmithAxiomDraft = { key, title, content, enabled };
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					worldAxioms: [...d.worldAxioms.filter((a) => a.key !== key), entry],
				}));
				return JSON.stringify({ ok: true, key, title });
			},
		},
		{
			name: "draft_remove_world_axiom",
			description: "按 key 删除一条世界法则。",
			parameters: {
				type: "object",
				properties: { key: { type: "string" } },
				required: ["key"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "移除世界法则……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_remove_world_axiom");
				const key = reqStr(obj, "key", "draft_remove_world_axiom");
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					worldAxioms: d.worldAxioms.filter((a) => a.key !== key),
				}));
				return JSON.stringify({ ok: true, key });
			},
		},
		{
			name: "draft_upsert_entity",
			description:
				"新增或更新角色、地点、物品等实体及花名册档案（含简介、公开/深度档案、秘密与习惯）。",
			parameters: {
				type: "object",
				properties: {
					key: { type: "string" },
					kind: { type: "string", enum: [...ENTITY_KINDS] },
					name: { type: "string" },
					aliases: { type: "array", items: { type: "string" } },
					roleInStory: { type: "string", enum: [...CODEX_ROLES_IN_STORY] },
					summary: { type: "string" },
					publicProfile: { type: "string" },
					deepProfile: { type: "string" },
					habits: { type: "array", items: { type: "string" } },
					secrets: {
						type: "array",
						description:
							"角色隐藏的秘密列表；每项仅允许 id、fact、knownBy、mistakenBeliefs、unlockWhen 五个字段，严禁出现其他未知键。",
						items: {
							type: "object",
							properties: {
								id: {
									type: "string",
									minLength: 1,
									description:
										"秘密唯一标识（非空字符串，同角色内不可重复，例如 sec-past）。",
								},
								fact: {
									type: "string",
									minLength: 1,
									description: "秘密的真实事实内容（非空字符串）。",
								},
								knownBy: {
									type: "array",
									items: { type: "string", minLength: 1 },
									description: "知情角色名列表（可选，默认空数组）。",
								},
								mistakenBeliefs: {
									type: "object",
									additionalProperties: { type: "string", minLength: 1 },
									description:
										"不知情者的误判字典，键为角色名、值为其误信内容（可选，默认空对象）。",
								},
								unlockWhen: {
									type: "string",
									description: "秘密揭晓条件或触发时机（可选字符串）。",
								},
							},
							required: ["id", "fact"],
							additionalProperties: false,
						},
					},
				},
				required: ["name"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "录入实体档案……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_upsert_entity");
				const name = reqStr(obj, "name", "draft_upsert_entity");
				const key = optStr(obj, "key") || makeWorldsmithKey(name, "entity");
				const kind = isEntityKind(obj.kind) ? obj.kind : "character";
				const roleInStory = isCodexRoleInStory(obj.roleInStory)
					? obj.roleInStory
					: "supporting";
				const secrets =
					obj.secrets === undefined
						? undefined
						: assertCodexSecrets(obj.secrets, "draft_upsert_entity.secrets");
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => {
					const prev = d.entities.find((e) => e.key === key || e.name === name);
					const actualKey = prev?.key ?? key;
					const nextEntity: WorldsmithEntityDraft = {
						key: actualKey,
						kind: obj.kind !== undefined ? kind : (prev?.kind ?? kind),
						name,
						aliases: optStrList(obj, "aliases") ?? prev?.aliases ?? [],
						roleInStory:
							obj.roleInStory !== undefined
								? roleInStory
								: (prev?.roleInStory ?? roleInStory),
						summary: optStr(obj, "summary") ?? prev?.summary ?? "",
						publicProfile:
							optStr(obj, "publicProfile") ?? prev?.publicProfile ?? "",
						deepProfile: optStr(obj, "deepProfile") ?? prev?.deepProfile ?? "",
						secrets: secrets ?? prev?.secrets ?? [],
						habits: optStrList(obj, "habits") ?? prev?.habits ?? [],
					};
					return {
						...d,
						entities: [
							...d.entities.filter((e) => e.key !== actualKey),
							nextEntity,
						],
					};
				});
				return JSON.stringify({ ok: true, key, name });
			},
		},
		{
			name: "draft_remove_entity",
			description: "按 key 删除一个实体草案。",
			parameters: {
				type: "object",
				properties: { key: { type: "string" } },
				required: ["key"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "移除实体……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_remove_entity");
				const key = reqStr(obj, "key", "draft_remove_entity");
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					entities: d.entities.filter((e) => e.key !== key),
					relations: d.relations.filter(
						(r) => r.sourceKey !== key && r.targetKey !== key,
					),
				}));
				return JSON.stringify({ ok: true, key });
			},
		},
		{
			name: "draft_upsert_relation",
			description: "新增或更新两个实体之间的关系边。",
			parameters: {
				type: "object",
				properties: {
					key: { type: "string" },
					sourceKey: { type: "string" },
					relationType: { type: "string" },
					targetKey: { type: "string" },
					note: { type: "string" },
				},
				required: ["sourceKey", "relationType", "targetKey"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "记录人物关系……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_upsert_relation");
				const sourceKey = reqStr(obj, "sourceKey", "draft_upsert_relation");
				const targetKey = reqStr(obj, "targetKey", "draft_upsert_relation");
				const relationType = reqStr(
					obj,
					"relationType",
					"draft_upsert_relation",
				);
				const key =
					optStr(obj, "key") ||
					makeWorldsmithKey(`${sourceKey}-${targetKey}`, "rel");
				const rel: WorldsmithRelationDraft = {
					key,
					sourceKey,
					relationType,
					targetKey,
					note: optStr(obj, "note") ?? "",
				};
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					relations: [...d.relations.filter((r) => r.key !== key), rel],
				}));
				return JSON.stringify({ ok: true, key });
			},
		},
		{
			name: "draft_remove_relation",
			description: "按 key 删除一条关系边。",
			parameters: {
				type: "object",
				properties: { key: { type: "string" } },
				required: ["key"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "移除关系……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_remove_relation");
				const key = reqStr(obj, "key", "draft_remove_relation");
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					relations: d.relations.filter((r) => r.key !== key),
				}));
				return JSON.stringify({ ok: true, key });
			},
		},
		{
			name: "draft_upsert_thread",
			description: "新增或更新一条开放伏笔 / 因果线。",
			parameters: {
				type: "object",
				properties: {
					key: { type: "string" },
					title: { type: "string" },
					status: { type: "string", enum: [...OPEN_THREAD_STATUSES] },
					entityKeys: { type: "array", items: { type: "string" } },
					locationKey: { type: "string" },
				},
				required: ["title"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "记录开放伏笔……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_upsert_thread");
				const title = reqStr(obj, "title", "draft_upsert_thread");
				const key = optStr(obj, "key") || makeWorldsmithKey(title, "thread");
				const status = isOpenThreadStatus(obj.status) ? obj.status : "open";
				const thread: WorldsmithOpenThreadDraft = {
					key,
					title,
					status,
					entityKeys: optStrList(obj, "entityKeys") ?? [],
					locationKey: optStr(obj, "locationKey") || null,
				};
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					openThreads: [...d.openThreads.filter((t) => t.key !== key), thread],
				}));
				return JSON.stringify({ ok: true, key, title });
			},
		},
		{
			name: "draft_remove_thread",
			description: "按 key 删除一条开放伏笔。",
			parameters: {
				type: "object",
				properties: { key: { type: "string" } },
				required: ["key"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "移除伏笔……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_remove_thread");
				const key = reqStr(obj, "key", "draft_remove_thread");
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					openThreads: d.openThreads.filter((t) => t.key !== key),
				}));
				return JSON.stringify({ ok: true, key });
			},
		},
		{
			name: "draft_set_style",
			description: "设置 1 至 3 段文风示范片段（Style Exemplars）。",
			parameters: {
				type: "object",
				properties: {
					exemplars: { type: "array", items: { type: "string" } },
				},
				required: ["exemplars"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "更新文风示范……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_set_style");
				const exemplars = optStrList(obj, "exemplars") ?? [];
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					styleExemplars: exemplars.slice(0, 3),
				}));
				return JSON.stringify({ ok: true, count: exemplars.length });
			},
		},
		{
			name: "draft_upsert_skill",
			description:
				"新增或更新一条受众隔离技能（SKILL.md）。audience 可取 writer（写手用）、auditor（后台审计用，含禁用词红线）或 both。",
			parameters: {
				type: "object",
				properties: {
					id: { type: "string" },
					name: { type: "string" },
					description: { type: "string" },
					audience: { type: "string", enum: [...SKILL_AUDIENCES] },
					bannedWords: { type: "array", items: { type: "string" } },
					content: { type: "string" },
					enabled: { type: "boolean" },
				},
				required: ["name", "description", "content"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "写入创作技能……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_upsert_skill");
				const name = reqStr(obj, "name", "draft_upsert_skill");
				const description = reqStr(obj, "description", "draft_upsert_skill");
				const content = reqStr(obj, "content", "draft_upsert_skill");
				const audience: SkillAudience =
					obj.audience === undefined
						? "writer"
						: isSkillAudience(obj.audience)
							? obj.audience
							: (() => {
									throw new Error(
										`audience 必须是 ${SKILL_AUDIENCES.join("、")} 之一`,
									);
								})();
				const id = makeWorldsmithKey(optStr(obj, "id") || name, "skill");
				const bannedWords = optStrList(obj, "bannedWords") ?? [];
				const enabled = typeof obj.enabled === "boolean" ? obj.enabled : true;
				const skill: WorldsmithSkillDraft = {
					id,
					name,
					description,
					audience,
					bannedWords,
					content,
					enabled,
				};
				// 复用核心声明式插件解析器校验结构合法性。
				parseDeclarativePlugin(toWorldsmithSkillPlugin(skill), `skill.${id}`);
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					skills: [...d.skills.filter((s) => s.id !== id), skill],
				}));
				return JSON.stringify({ ok: true, id, audience });
			},
		},
		{
			name: "draft_remove_skill",
			description: "按 id 删除一条技能草案。",
			parameters: {
				type: "object",
				properties: { id: { type: "string" } },
				required: ["id"],
				additionalProperties: false,
			},
			permission: "read",
			progressLabel: "移除技能……",
			execute: (args) => {
				const obj = assertPlainObject(args, "draft_remove_skill");
				const id = reqStr(obj, "id", "draft_remove_skill");
				applyDraftMutation(store, sessionId, onDraftUpdated, (d) => ({
					...d,
					skills: d.skills.filter((s) => s.id !== id),
				}));
				return JSON.stringify({ ok: true, id });
			},
		},
	];
}
