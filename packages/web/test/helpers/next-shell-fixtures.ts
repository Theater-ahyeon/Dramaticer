import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type StoryBootstrapView,
	type StoryLoreView,
	type StoryMemoryView,
	type StoryTree,
} from "@dramaticer/protocol";

export function makeStoryBootstrap(
	storyId: string,
	title = "开局键盘验收故事",
): StoryBootstrapView {
	return {
		story: {
			id: storyId,
			title,
			createdAt: "2026-12-13T00:00:00.000Z",
			headNodeId: "n-1",
		},
		settings: {
			...DEFAULT_STORY_SETTINGS_VALUES,
			storyId,
			cardName: title,
			characterPrompt: null,
			persona: null,
			templateId: null,
			model: null,
			temperature: 0.8,
			maxTokens: 2048,
			turnMode: "fast",
			viewpoint: null,
			imageConfig: DEFAULT_IMAGE_CONFIG,
			pluginOverrides: { config: {}, switches: {} },
			updatedAt: "2026-12-13T00:00:00.000Z",
		},
		features: { storyId, tier: "lite", groups: [] },
		path: {
			storyId,
			headNodeId: "n-1",
			headRevision: 1,
			hasMore: false,
			nodes: [
				{
					id: "n-1",
					storyId,
					parentId: null,
					role: "assistant",
					raw: "开场",
					createdAt: "2026-12-13T00:00:00.000Z",
					images: [],
				},
			],
		},
		floors: { storyId, headNodeId: "n-1", floors: [] },
		activeTurn: {
			storyId,
			active: false,
			runId: null,
			deepRunId: null,
			userNodeId: null,
			status: "idle",
			mode: null,
			lastSeq: 0,
			firstSeq: 0,
			startedAt: null,
			firstTokenMs: null,
			finishedAt: null,
		},
		plugins: {
			storyId,
			profileId: "next-gen-native",
			scopeRevision: 1,
			profiles: [],
			plugins: [],
			options: {},
			loreMigration: {
				totalCount: 0,
				migratedCount: 0,
				pendingCount: 0,
				stagedAxiomCount: 0,
			},
		},
		dock: {
			storyId,
			present: [],
			secrets: [],
			soon: [],
			sceneGoal: null,
			recap: null,
		},
		greetings: {
			storyId,
			greetings: [],
			current: null,
			atOpening: false,
		},
		direction: {
			storyId,
			nodeId: "n-1",
			spoilers: "hide",
			wants: [],
			opens: [],
			pushDirections: [],
			hidden: null,
			maxOpenPromises: 5,
			canAdd: true,
			canon: null,
		},
		backgroundHealth: {
			light: "green",
			paused: false,
			failures: 0,
			failedNodeId: null,
			failedFloorNo: null,
			kind: null,
			model: null,
			channel: null,
			error: null,
			at: null,
			pendingCount: 0,
			runningCount: 0,
			staleBranches: [],
			activeReplay: null,
			roles: [],
		},
	} as StoryBootstrapView;
}

export function emptyMemory(storyId: string): StoryMemoryView {
	return {
		storyId,
		headNodeId: "n-1",
		notebook: [],
		pages: [],
		situation: null,
		state: [],
		secrets: [],
		timeline: [],
		prefs: [],
		rejections: [],
		editRevision: 0,
		memoryRevision: 0,
	};
}

export function emptyLore(storyId: string): StoryLoreView {
	return { storyId, entries: [] };
}

export function emptyTree(storyId: string): StoryTree {
	return {
		storyId,
		headNodeId: "n-1",
		headRevision: 1,
		roots: ["n-1"],
		nodes: [],
	};
}
