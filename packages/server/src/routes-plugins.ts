import type { IncomingMessage, ServerResponse } from "node:http";
import {
	CAPABILITY_GROUP_LABELS,
	CORDIS_PLUGIN_CATALOG,
	STORY_PLUGIN_PROFILES,
	type StoryPluginProfileId,
	enqueueVisualProfileBackgroundJob,
	getLoreMigrationStatus,
	migrateLoreEntriesToNative,
	readGlobalPluginSettings,
	readStoryPluginScopeState,
	updateGlobalPluginSettings,
	updateStoryPluginScope,
} from "@dramaticer/core";
import type {
	GlobalPluginsView,
	MigrateLoreResult,
	StoryPluginConflictErrorDetails,
	StoryPluginsView,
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

function buildStoryPluginsView(
	options: ApiRouteOptions,
	storyId: string,
): StoryPluginsView {
	const state = readStoryPluginScopeState(options.store, storyId);
	const switches = state.resolved.switches;
	const loreMigration = getLoreMigrationStatus(options.store, storyId);
	const rawOptions = state.overrides.options ?? {};
	const memorySceneOpts = rawOptions["native.memory-scene"];
	const hydratedOptions =
		memorySceneOpts?.gapPassEnabled !== undefined
			? rawOptions
			: {
					...rawOptions,
					"native.memory-scene": {
						...(memorySceneOpts ?? {}),
						gapPassEnabled:
							options.store.getStorySettings(storyId).gapPassEnabled,
					},
				};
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
		options: hydratedOptions,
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
		const result = updateStoryPluginScope(options.store, storyId, {
			...(profileId === undefined ? {} : { profileId }),
			...(switches === undefined ? {} : { switches }),
			...(pluginOptions === undefined ? {} : { options: pluginOptions }),
		});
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
			enqueueVisualProfileBackgroundJob(options.store, storyId);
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
	return false;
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
	return { plugins, switches };
}

/** `GET/PUT /api/plugins/global`：读取或切换全局作用域插件开关（如 `compat.st-importer`）。 */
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
	const globalIds = new Set(
		CORDIS_PLUGIN_CATALOG.filter((d) => d.scope === "global").map((d) => d.id),
	);
	const sanitized: Record<string, boolean> = {};
	for (const [id, enabled] of Object.entries(switches)) {
		if (!globalIds.has(id)) {
			throw fieldError(`switches.${id}`, `插件 ${id} 不是全局作用域插件`);
		}
		sanitized[id] = enabled;
	}
	updateGlobalPluginSettings(options.store, sanitized);
	sendJson(res, 200, buildGlobalPluginsView(options));
}
