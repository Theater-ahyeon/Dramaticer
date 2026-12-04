import {
	CAPABILITY_GROUP_LABELS,
	type CapabilityGroup,
	type CordisPluginDescriptor,
	DEFAULT_STORY_PLUGIN_PROFILE_ID,
	STORY_PLUGIN_PROFILES,
	STORY_PLUGIN_PROFILE_IDS,
	type StoryPluginOverrides,
	type StoryPluginProfile,
	type StoryPluginProfileId,
} from "./cordis-plugins.js";

export type StoryPluginConflictKind =
	| "unknown-plugin"
	| "unknown-profile"
	| "exclusive-group"
	| "explicit-conflict"
	| "missing-requirement";

export interface StoryPluginConflict {
	readonly kind: StoryPluginConflictKind;
	readonly pluginIds: readonly string[];
	readonly capabilityGroup?: CapabilityGroup;
	readonly message: string;
}

export interface StoryPluginSwitchSuggestion {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly patch: StoryPluginOverrides;
}

export type ResolvedStoryPluginSet =
	| {
			readonly ok: true;
			readonly profileId: StoryPluginProfileId | null;
			readonly enabledIds: readonly string[];
			readonly disabledIds: readonly string[];
			readonly activePlugins: readonly CordisPluginDescriptor[];
			readonly switches: Readonly<Record<string, boolean>>;
			readonly conflicts: readonly [];
			readonly suggestions: readonly [];
	  }
	| {
			readonly ok: false;
			readonly profileId: StoryPluginProfileId | null;
			readonly enabledIds: readonly string[];
			readonly disabledIds: readonly string[];
			readonly activePlugins: readonly CordisPluginDescriptor[];
			readonly switches: Readonly<Record<string, boolean>>;
			readonly conflicts: readonly StoryPluginConflict[];
			readonly suggestions: readonly StoryPluginSwitchSuggestion[];
	  };

export function isStoryPluginProfileId(
	value: unknown,
): value is StoryPluginProfileId {
	return (
		typeof value === "string" &&
		(STORY_PLUGIN_PROFILE_IDS as readonly string[]).includes(value)
	);
}

export function getStoryPluginProfile(
	id: StoryPluginProfileId,
): StoryPluginProfile {
	const found = STORY_PLUGIN_PROFILES.find((profile) => profile.id === id);
	if (found === undefined) {
		throw new Error(`未知的故事插件组合：${String(id)}`);
	}
	return found;
}

/**
 * 校验并解析故事级有效插件集合（G10 / §1.4.2）。
 * 合并顺序：`descriptor.defaultEnabled -> globalDefaults -> profile -> storyOverrides.switches`。
 * 硬拒绝同 `exclusive` 能力组冲突、`conflictsWith` 互斥与未满足 `requires`，并附带中文原因和一键切换建议。
 */
export function resolveStoryPluginSet(
	catalog: readonly CordisPluginDescriptor[],
	globalDefaults: Readonly<Record<string, boolean>> = {},
	storyOverrides: StoryPluginOverrides | null = null,
): ResolvedStoryPluginSet {
	const byId = new Map<string, CordisPluginDescriptor>();
	for (const descriptor of catalog) {
		byId.set(descriptor.id, descriptor);
	}

	const conflicts: StoryPluginConflict[] = [];
	const suggestions: StoryPluginSwitchSuggestion[] = [];
	const seenSuggestionIds = new Set<string>();
	const pushSuggestion = (suggestion: StoryPluginSwitchSuggestion): void => {
		if (seenSuggestionIds.has(suggestion.id)) return;
		seenSuggestionIds.add(suggestion.id);
		suggestions.push(suggestion);
	};

	const requestedProfileId = storyOverrides?.profileId ?? null;
	let activeProfile: StoryPluginProfile | null = null;
	if (requestedProfileId !== null) {
		if (!isStoryPluginProfileId(requestedProfileId)) {
			conflicts.push({
				kind: "unknown-profile",
				pluginIds: [],
				message: `未知的故事插件组合：${String(requestedProfileId)}`,
			});
			pushSuggestion({
				id: `profile:${DEFAULT_STORY_PLUGIN_PROFILE_ID}`,
				label: "切换为「次世代原生」组合",
				description: "恢复到默认推荐的次世代原生插件组合。",
				patch: { profileId: DEFAULT_STORY_PLUGIN_PROFILE_ID, switches: {} },
			});
		} else {
			activeProfile = getStoryPluginProfile(requestedProfileId);
		}
	}

	const rawSwitches: Record<string, boolean> = {};
	for (const descriptor of catalog) {
		rawSwitches[descriptor.id] = descriptor.defaultEnabled;
	}

	for (const [id, enabled] of Object.entries(globalDefaults)) {
		if (!byId.has(id)) {
			conflicts.push({
				kind: "unknown-plugin",
				pluginIds: [id],
				message: `全局默认开关引用了未知插件：${id}`,
			});
			continue;
		}
		if (typeof enabled === "boolean") {
			rawSwitches[id] = enabled;
		}
	}

	if (activeProfile !== null) {
		for (const [id, enabled] of Object.entries(activeProfile.switches)) {
			if (byId.has(id)) {
				rawSwitches[id] = enabled;
			}
		}
	}

	const overrideSwitches = storyOverrides?.switches ?? {};
	for (const [id, enabled] of Object.entries(overrideSwitches)) {
		if (!byId.has(id)) {
			conflicts.push({
				kind: "unknown-plugin",
				pluginIds: [id],
				message: `故事覆写引用了未知插件：${id}`,
			});
			continue;
		}
		if (typeof enabled === "boolean") {
			rawSwitches[id] = enabled;
		}
	}

	const enabledDescriptors = catalog.filter(
		(descriptor) => rawSwitches[descriptor.id] === true,
	);
	const enabledStoryDescriptors = enabledDescriptors.filter(
		(descriptor) => descriptor.scope === "story",
	);

	// 1. exclusive 能力组冲突检查
	const byGroup = new Map<CapabilityGroup, CordisPluginDescriptor[]>();
	for (const descriptor of enabledStoryDescriptors) {
		const list = byGroup.get(descriptor.capabilityGroup) ?? [];
		list.push(descriptor);
		byGroup.set(descriptor.capabilityGroup, list);
	}
	const reportedPairKeys = new Set<string>();
	for (const [group, items] of byGroup) {
		if (items.length < 2) continue;
		const hasExclusive = items.some((item) => item.exclusivity === "exclusive");
		if (!hasExclusive) continue;
		const groupLabel = CAPABILITY_GROUP_LABELS[group];
		const titles = items.map((item) => `「${item.title}」`).join("与");
		conflicts.push({
			kind: "exclusive-group",
			pluginIds: items.map((item) => item.id),
			capabilityGroup: group,
			message: `「${groupLabel}」能力组下${titles}互斥，不能同时开启，否则会导致重复注入或规则冲突。`,
		});
		for (const kept of items) {
			const nextSwitches: Record<string, boolean> = { ...overrideSwitches };
			for (const other of items) {
				nextSwitches[other.id] = other.id === kept.id;
			}
			pushSuggestion({
				id: `keep:${kept.id}`,
				label: `只保留「${kept.title}」`,
				description: `开启「${kept.title}」并关闭同互斥组其余插件。`,
				patch: {
					...(requestedProfileId === null
						? {}
						: { profileId: requestedProfileId }),
					switches: nextSwitches,
				},
			});
		}
		if (items.length === 2) {
			const pair = [items[0]?.id ?? "", items[1]?.id ?? ""]
				.sort()
				.join("\u0000");
			reportedPairKeys.add(pair);
		}
	}

	// 2. 显式 conflictsWith 检查
	for (const left of enabledDescriptors) {
		for (const conflictId of left.conflictsWith ?? []) {
			if (rawSwitches[conflictId] !== true) continue;
			const pair = [left.id, conflictId].sort().join("\u0000");
			if (reportedPairKeys.has(pair)) continue;
			reportedPairKeys.add(pair);
			const right = byId.get(conflictId);
			const rightTitle = right?.title ?? conflictId;
			conflicts.push({
				kind: "explicit-conflict",
				pluginIds: [left.id, conflictId],
				message: `「${left.title}」与「${rightTitle}」声明了显式互斥，不能同时开启。`,
			});
			pushSuggestion({
				id: `keep:${left.id}`,
				label: `只保留「${left.title}」`,
				description: `保留「${left.title}」并关闭「${rightTitle}」。`,
				patch: {
					...(requestedProfileId === null
						? {}
						: { profileId: requestedProfileId }),
					switches: {
						...overrideSwitches,
						[left.id]: true,
						[conflictId]: false,
					},
				},
			});
			if (right !== undefined) {
				pushSuggestion({
					id: `keep:${right.id}`,
					label: `只保留「${right.title}」`,
					description: `切换为「${right.title}」并关闭「${left.title}」。`,
					patch: {
						...(requestedProfileId === null
							? {}
							: { profileId: requestedProfileId }),
						switches: {
							...overrideSwitches,
							[left.id]: false,
							[conflictId]: true,
						},
					},
				});
			}
		}
	}

	// 3. requires 依赖检查
	for (const plugin of enabledDescriptors) {
		for (const reqId of plugin.requires ?? []) {
			if (rawSwitches[reqId] === true) continue;
			const required = byId.get(reqId);
			if (required === undefined) {
				conflicts.push({
					kind: "missing-requirement",
					pluginIds: [plugin.id, reqId],
					message: `「${plugin.title}」依赖未知插件「${reqId}」，无法开启。`,
				});
				pushSuggestion({
					id: `disable:${plugin.id}`,
					label: `关闭「${plugin.title}」`,
					description: `关闭缺少前置依赖的「${plugin.title}」。`,
					patch: {
						...(requestedProfileId === null
							? {}
							: { profileId: requestedProfileId }),
						switches: { ...overrideSwitches, [plugin.id]: false },
					},
				});
				continue;
			}
			conflicts.push({
				kind: "missing-requirement",
				pluginIds: [plugin.id, reqId],
				message: `「${plugin.title}」依赖「${required.title}」，请先开启后者后再启用。`,
			});
			pushSuggestion({
				id: `enable-req:${plugin.id}:${reqId}`,
				label: `同时开启「${required.title}」`,
				description: `开启「${plugin.title}」所需的前置插件「${required.title}」。`,
				patch: {
					...(requestedProfileId === null
						? {}
						: { profileId: requestedProfileId }),
					switches: { ...overrideSwitches, [reqId]: true },
				},
			});
			pushSuggestion({
				id: `disable:${plugin.id}`,
				label: `关闭「${plugin.title}」`,
				description: `仅关闭「${plugin.title}」，保持当前其余配置不变。`,
				patch: {
					...(requestedProfileId === null
						? {}
						: { profileId: requestedProfileId }),
					switches: { ...overrideSwitches, [plugin.id]: false },
				},
			});
		}
	}

	const enabledIds = enabledDescriptors.map((descriptor) => descriptor.id);
	const disabledIds = catalog
		.filter((descriptor) => rawSwitches[descriptor.id] !== true)
		.map((descriptor) => descriptor.id);

	if (conflicts.length > 0) {
		return {
			ok: false,
			profileId: activeProfile?.id ?? null,
			enabledIds,
			disabledIds,
			activePlugins: enabledDescriptors,
			switches: rawSwitches,
			conflicts,
			suggestions,
		};
	}

	return {
		ok: true,
		profileId: activeProfile?.id ?? null,
		enabledIds,
		disabledIds,
		activePlugins: enabledDescriptors,
		switches: rawSwitches,
		conflicts: [],
		suggestions: [],
	};
}
