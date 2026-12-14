import type { IncomingMessage, ServerResponse } from "node:http";
import {
	CAPABILITY_GROUP_LABELS,
	CORDIS_PLUGIN_CATALOG,
	DECLARATIVE_PLUGIN_FORMAT,
	DECLARATIVE_PLUGIN_FORMAT_VERSION,
	GLOBAL_DEFAULT_STORY_PLUGIN_IDS,
	STORY_PLUGIN_PROFILES,
	type StoredStorySkill,
	type StoryPluginProfileId,
	deleteStorySkill,
	getLoreMigrationStatus,
	installStorySkill,
	installStorySkillMarkdown,
	isSkillAudience,
	migrateLoreEntriesToNative,
	parseDeclarativePlugin,
	readGlobalPluginSettings,
	readStoryPluginScopeState,
	readStorySkills,
	setStorySkillEnabled,
	updateGlobalPluginSettings,
} from "@dramaticer/core";
import type {
	DeleteStorySkillResponse,
	GlobalPluginsView,
	MigrateLoreResult,
	StoryPluginConflictErrorDetails,
	StoryPluginsView,
	StorySkillMutationResponse,
	StorySkillView,
	StorySkillsListResponse,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { updateStoryPluginScopeWithSafeMode } from "./story-plugin-scope.js";

export function buildStoryPluginsView(
	options: ApiRouteOptions,
	storyId: string,
): StoryPluginsView {
	const state = readStoryPluginScopeState(options.store, storyId);
	const switches = state.resolved.switches;
	const loreMigration = getLoreMigrationStatus(options.store, storyId);
	return {
		storyId,
		profileId: state.resolved.profileId,
		scopeRevision: state.scopeRevision,
		profiles: STORY_PLUGIN_PROFILES,
		plugins: state.catalog.map((descriptor) => ({
			...descriptor,
			enabled: switches[descriptor.id] === true,
			capabilityGroupLabel: CAPABILITY_GROUP_LABELS[descriptor.capabilityGroup],
		})),
		options: state.overrides.options ?? {},
		loreMigration,
	};
}

function parseSwitchesInput(
	value: unknown,
): Record<string, boolean> | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw fieldError("switches", "switches 必须是对象");
	}
	const result: Record<string, boolean> = {};
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry !== "boolean") {
			throw fieldError(`switches.${key}`, "插件开关值必须是布尔值");
		}
		result[key] = entry;
	}
	return result;
}

function parseOptionsInput(
	value: unknown,
):
	| Record<string, Record<string, boolean | number | string | null>>
	| undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw fieldError("options", "options 必须是对象");
	}
	const result: Record<
		string,
		Record<string, boolean | number | string | null>
	> = {};
	for (const [pluginId, rawOpts] of Object.entries(value)) {
		if (
			typeof rawOpts !== "object" ||
			rawOpts === null ||
			Array.isArray(rawOpts)
		) {
			throw fieldError(`options.${pluginId}`, "插件子选项必须是对象");
		}
		const clean: Record<string, boolean | number | string | null> = {};
		for (const [optKey, optVal] of Object.entries(rawOpts)) {
			if (
				optVal !== null &&
				typeof optVal !== "boolean" &&
				typeof optVal !== "number" &&
				typeof optVal !== "string"
			) {
				throw fieldError(
					`options.${pluginId}.${optKey}`,
					"插件子选项值只能是布尔、数字、字符串或 null",
				);
			}
			clean[optKey] = optVal;
		}
		result[pluginId] = clean;
	}
	return result;
}

export async function handlePluginsRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<boolean> {
	const [, , third, fourth] = parts;
	if (third !== "plugins") return false;
	if (parts.length === 3) {
		requireMethod(method, ["GET", "PUT"]);
		requireStory(options.store, storyId);
		if (method === "GET") {
			sendJson(res, 200, buildStoryPluginsView(options, storyId));
			return true;
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["profileId", "switches", "options"]);
		let profileId: StoryPluginProfileId | null | undefined;
		if (body.profileId !== undefined) {
			if (body.profileId !== null && typeof body.profileId !== "string") {
				throw fieldError("profileId", "profileId 必须是字符串或 null");
			}
			profileId = body.profileId as StoryPluginProfileId | null;
		}
		const switches = parseSwitchesInput(body.switches);
		const pluginOptions = parseOptionsInput(body.options);
		const result = updateStoryPluginScopeWithSafeMode(
			options.store,
			storyId,
			{
				...(profileId === undefined ? {} : { profileId }),
				...(switches === undefined ? {} : { switches }),
				...(pluginOptions === undefined ? {} : { options: pluginOptions }),
			},
			options.log,
		);
		if (!result.ok) {
			const message =
				result.resolved.conflicts[0]?.message ?? "插件组合存在互斥或依赖冲突";
			const details: StoryPluginConflictErrorDetails = {
				conflicts: result.resolved.conflicts,
				suggestions: result.resolved.suggestions,
			};
			throw new HttpError(409, "conflict", message, details);
		}
		// 事务提交完成后再在事务外异步释放旧故事内核（避免在 uow.run 内调 async dispose）。
		await options.scopeManager?.disposeStory(storyId);
		await options.runtime?.disposeStory(storyId);
		if (result.state.resolved.switches["native.visual-stage"] === true) {
			options.onVisualStageStoryReady?.(storyId);
			options.scheduler?.schedule(storyId);
		}
		sendJson(res, 200, buildStoryPluginsView(options, storyId));
		return true;
	}
	if (parts.length === 4 && fourth === "migrate-lore") {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const result: MigrateLoreResult = migrateLoreEntriesToNative(
			options.store,
			storyId,
		);
		await options.scopeManager?.disposeStory(storyId);
		await options.runtime?.disposeStory(storyId);
		sendJson(res, 200, result);
		return true;
	}
	if (fourth === "skills" && parts.length === 4) {
		requireMethod(method, ["GET", "POST"]);
		requireStory(options.store, storyId);
		if (method === "GET") {
			const listView: StorySkillsListResponse = {
				storyId,
				skills: readStorySkills(options.store, storyId).map(toSkillView),
			};
			sendJson(res, 200, listView);
			return true;
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"markdown",
			"id",
			"version",
			"name",
			"description",
			"audience",
			"bannedWords",
			"content",
			"enabled",
		]);
		const saved = installSkillFromBody(options, storyId, body);
		const createdView: StorySkillMutationResponse = {
			storyId,
			skill: toSkillView(saved),
			skills: readStorySkills(options.store, storyId).map(toSkillView),
		};
		sendJson(res, 201, createdView);
		return true;
	}
	if (fourth === "skills" && parts.length === 5 && parts[4] !== undefined) {
		const skillId = decodeURIComponent(parts[4]);
		requireMethod(method, ["PATCH", "DELETE"]);
		requireStory(options.store, storyId);
		if (method === "DELETE") {
			const deleted = deleteStorySkill(options.store, storyId, skillId);
			if (!deleted) {
				throw new HttpError(404, "not_found", `技能不存在：${skillId}`);
			}
			const deletedView: DeleteStorySkillResponse = {
				storyId,
				deleted,
				skills: readStorySkills(options.store, storyId).map(toSkillView),
			};
			sendJson(res, 200, deletedView);
			return true;
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"enabled",
			"markdown",
			"name",
			"description",
			"audience",
			"bannedWords",
			"content",
		]);
		const existing = readStorySkills(options.store, storyId).find(
			(item) => item.id === skillId,
		);
		if (existing === undefined) {
			throw new HttpError(404, "not_found", `技能不存在：${skillId}`);
		}
		let saved = existing;
		if (typeof body.markdown === "string") {
			saved = installSkillFromBody(options, storyId, {
				...body,
				id: skillId,
			});
		} else if (
			body.name !== undefined ||
			body.description !== undefined ||
			body.audience !== undefined ||
			body.bannedWords !== undefined ||
			body.content !== undefined
		) {
			saved = installSkillFromBody(options, storyId, {
				id: skillId,
				version: existing.version,
				name: body.name ?? existing.name,
				description: body.description ?? existing.description,
				audience: body.audience ?? existing.audience,
				bannedWords: body.bannedWords ?? existing.bannedWords,
				content: body.content ?? existing.content,
				...(body.enabled !== undefined
					? { enabled: body.enabled }
					: { enabled: existing.enabled }),
			});
		} else if (typeof body.enabled === "boolean") {
			saved = setStorySkillEnabled(
				options.store,
				storyId,
				skillId,
				body.enabled,
			);
		} else if (body.enabled !== undefined) {
			throw fieldError("enabled", "enabled 必须是布尔值");
		}
		const updatedView: StorySkillMutationResponse = {
			storyId,
			skill: toSkillView(saved),
			skills: readStorySkills(options.store, storyId).map(toSkillView),
		};
		sendJson(res, 200, updatedView);
		return true;
	}
	return false;
}

function toSkillView(skill: StoredStorySkill): StorySkillView {
	return {
		id: skill.id,
		version: skill.version,
		name: skill.name,
		description: skill.description,
		audience: skill.audience,
		bannedWords: skill.bannedWords,
		content: skill.content,
		source: skill.source,
		enabled: skill.enabled,
		installedAt: skill.installedAt,
		updatedAt: skill.updatedAt,
	};
}

function installSkillFromBody(
	options: ApiRouteOptions,
	storyId: string,
	body: Record<string, unknown>,
): StoredStorySkill {
	try {
		if (typeof body.markdown === "string") {
			const defaults = {
				...(typeof body.id === "string" ? { id: body.id } : {}),
				...(typeof body.version === "string" ? { version: body.version } : {}),
				...(typeof body.name === "string" ? { name: body.name } : {}),
				...(typeof body.description === "string"
					? { description: body.description }
					: {}),
				...(isSkillAudience(body.audience) ? { audience: body.audience } : {}),
			};
			const installed = installStorySkillMarkdown(
				options.store,
				storyId,
				body.markdown,
				"manual",
				defaults,
			);
			if (typeof body.enabled === "boolean") {
				return setStorySkillEnabled(
					options.store,
					storyId,
					installed.id,
					body.enabled,
				);
			}
			return installed;
		}
		const name = typeof body.name === "string" ? body.name.trim() : "";
		const id =
			typeof body.id === "string" && body.id.trim().length > 0
				? body.id.trim()
				: name
						.toLowerCase()
						.replace(/[^a-z0-9._-]+/g, "-")
						.replace(/^[._-]+|[._-]+$/g, "") || `skill-${Date.now()}`;
		const plugin = parseDeclarativePlugin(
			{
				format: DECLARATIVE_PLUGIN_FORMAT,
				formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
				name: id,
				version: typeof body.version === "string" ? body.version : "1.0.0",
				kind: "skill",
				payload: {
					name: body.name,
					description: body.description,
					...(body.audience === undefined ? {} : { audience: body.audience }),
					...(body.bannedWords === undefined
						? {}
						: { bannedWords: body.bannedWords }),
					content: body.content,
				},
			},
			"skill",
		);
		if (plugin.kind !== "skill") {
			throw new Error("不是有效的 skill 插件");
		}
		return installStorySkill(options.store, storyId, plugin, "manual", {
			...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
		});
	} catch (error) {
		throw fieldError(
			"skill",
			error instanceof Error ? error.message : String(error),
		);
	}
}

function buildGlobalPluginsView(options: ApiRouteOptions): GlobalPluginsView {
	const overrides = readGlobalPluginSettings(options.store);
	const switches: Record<string, boolean> = {};
	const plugins = CORDIS_PLUGIN_CATALOG.filter(
		(descriptor) => descriptor.scope === "global",
	).map((descriptor) => {
		const enabled = Object.hasOwn(overrides, descriptor.id)
			? overrides[descriptor.id] === true
			: descriptor.defaultEnabled;
		switches[descriptor.id] = enabled;
		return {
			...descriptor,
			enabled,
			capabilityGroupLabel: CAPABILITY_GROUP_LABELS[descriptor.capabilityGroup],
		};
	});
	// 仅回显用户显式配置过的按需故事模块全局开关，保持未配置时的零负担默认关闭契约。
	for (const id of GLOBAL_DEFAULT_STORY_PLUGIN_IDS) {
		if (Object.hasOwn(overrides, id)) {
			switches[id] = overrides[id] === true;
		}
	}
	return { plugins, switches };
}

/** `GET/PUT /api/plugins/global`：读取或切换全局作用域插件与按需模块全局默认开关。 */
export async function handleGlobalPluginsRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
): Promise<void> {
	requireMethod(method, ["GET", "PUT"]);
	if (method === "GET") {
		sendJson(res, 200, buildGlobalPluginsView(options));
		return;
	}
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["switches"]);
	const switches = parseSwitchesInput(body.switches);
	if (switches === undefined) {
		throw fieldError("switches", "switches 必须是插件开关对象");
	}
	const allowedIds = new Set([
		...CORDIS_PLUGIN_CATALOG.filter((d) => d.scope === "global").map(
			(d) => d.id,
		),
		...GLOBAL_DEFAULT_STORY_PLUGIN_IDS,
	]);
	const sanitized: Record<string, boolean> = {};
	for (const [id, enabled] of Object.entries(switches)) {
		if (!allowedIds.has(id)) {
			throw fieldError(`switches.${id}`, `插件 ${id} 不是全局可配置插件`);
		}
		sanitized[id] = enabled;
	}
	updateGlobalPluginSettings(options.store, sanitized);
	const storyDefaultChanged = GLOBAL_DEFAULT_STORY_PLUGIN_IDS.some((id) =>
		Object.hasOwn(sanitized, id),
	);
	if (storyDefaultChanged) {
		await options.scopeManager?.close();
		await options.runtime?.close();
	}
	sendJson(res, 200, buildGlobalPluginsView(options));
}
