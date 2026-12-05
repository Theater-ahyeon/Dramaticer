import {
	type BackgroundJob,
	type DomainBackgroundJobHandler,
	type JsonObject,
	type LlmClient,
	NO_CONTINUATION,
	type StoryStore,
	type TimelineNode,
} from "@dramaticer/core";
import {
	type CharacterOutfit,
	type CharacterVisualProfile,
	DEFAULT_IMAGE_NEGATIVE_TAGS,
	type ExpandedOrganizerCharacter,
	type ExpandedOrganizerImage,
	IMAGE_ORGANIZER_JOB_KIND,
	type ImageConfig,
	type ImageOrganizerImage,
	type ImageOrganizerResult,
	type ImagePromptStyle,
	type ImageReplacementRule,
	type TagLibraryEntry,
} from "@dramaticer/protocol";
import { finalizeImagePrompt, finalizeImageTags } from "./compile.js";
import { selectCharacterOutfit } from "./domain-library.js";
import { expandVisualProfile } from "./expand.js";
import {
	type LiveVisualContext,
	collectLiveVisualContext,
	resolveUnlockedLiveTraitsForCharacter,
} from "./live-state.js";
import {
	buildImageOrganizerSystemPrompt,
	buildImageOrganizerUserContent,
	collectImageOrganizerInput,
	parseImageOrganizerResponse,
	readStoryImageConfig,
} from "./organizer-prompt.js";
import { ENQUEUE_ILLUSTRATE_JOB_KIND } from "./queue.js";
import { visualStageStore } from "./visual-stage-store.js";

export {
	buildImageOrganizerUserContent,
	collectImageOrganizerInput,
	parseImageOrganizerResponse,
	splitOrganizerParagraphs,
} from "./organizer-prompt.js";

export interface ExpandOrganizerResultInput {
	readonly images: readonly ImageOrganizerImage[];
	readonly profiles: readonly CharacterVisualProfile[];
	readonly outfits: readonly CharacterOutfit[];
	readonly state: JsonObject;
	readonly rules?: readonly ImageReplacementRule[];
	readonly replacementRules?: readonly ImageReplacementRule[];
	readonly style?: ImagePromptStyle;
	readonly matchedTagEntries?: readonly TagLibraryEntry[];
	readonly liveContext?: LiveVisualContext;
}

function findProfile(
	profiles: readonly CharacterVisualProfile[],
	name: string,
): CharacterVisualProfile | null {
	return profiles.find((p) => p.character === name) ?? null;
}

export function expandImageOrganizerResult(
	input: ExpandOrganizerResultInput,
): ImageOrganizerResult {
	const rules = input.rules ?? input.replacementRules ?? [];
	const tagParts = (input.matchedTagEntries ?? []).map((e) => e.content);
	const expanded: ExpandedOrganizerImage[] = input.images.map((image) => {
		const sceneExtras: string[] = [];
		if (input.liveContext?.scene.place) {
			sceneExtras.push(input.liveContext.scene.place);
		}
		if (input.liveContext?.scene.weather) {
			sceneExtras.push(input.liveContext.scene.weather);
		}
		if (input.liveContext?.scene.atmosphere) {
			sceneExtras.push(input.liveContext.scene.atmosphere);
		}

		const expandedChars: ExpandedOrganizerCharacter[] = image.characters.map(
			(charSpec) => {
				const profile = findProfile(input.profiles, charSpec.name);
				if (profile === null) {
					const promptText = finalizeImageTags(
						[charSpec.name, ...(charSpec.action ? [charSpec.action] : [])],
						rules,
					).join(", ");
					return {
						name: charSpec.name,
						prompt: promptText,
						negative: charSpec.negative ?? "",
						center: charSpec.center,
						outfitId: null,
					};
				}
				const outfit = selectCharacterOutfit(input.outfits, charSpec.name, {
					selected: charSpec.outfitName,
					profile,
					state: input.state,
				});
				const expandedSlot = expandVisualProfile({
					profile,
					view: charSpec.angle,
					visiblePart: charSpec.body,
					state: charSpec.exposure,
					outfit,
				});
				const live = resolveUnlockedLiveTraitsForCharacter(
					profile,
					input.liveContext,
				);
				const charPromptParts = [
					...expandedSlot.tags,
					...(outfit === null &&
					charSpec.exposure === "clothed" &&
					live.outfitOverride
						? [live.outfitOverride]
						: []),
					...live.extraTraits,
					...(charSpec.action ? [charSpec.action] : []),
				];
				const charPrompt = finalizeImageTags(charPromptParts, rules).join(", ");
				const charNegative = finalizeImageTags(
					[
						...profile.negative,
						...(charSpec.negative ? [charSpec.negative] : []),
					],
					rules,
				).join(", ");
				return {
					name: charSpec.name,
					prompt: charPrompt,
					negative: charNegative,
					center: charSpec.center,
					outfitId: outfit?.id ?? null,
				};
			},
		);

		const promptParts = [
			image.scene,
			image.composition,
			...sceneExtras,
			...tagParts,
			...expandedChars.map((c) => c.prompt),
		];
		const prompt = finalizeImagePrompt(promptParts, rules);
		const negativePrompt = finalizeImagePrompt(
			[
				...DEFAULT_IMAGE_NEGATIVE_TAGS,
				...expandedChars.map((c) => c.negative),
				image.negativePrompt ?? "",
			],
			rules,
		);
		return {
			insertAfterParagraph: image.insertAfterParagraph,
			title: image.title,
			prompt,
			negativePrompt,
			characters: expandedChars,
		};
	});
	return { images: [...input.images], expanded };
}

const ORGANIZE_REQUEST_KEY = "images.organizeRequests";

function readOrganizeRequests(store: StoryStore, storyId: string): string[] {
	const value = store.getStoryValue(storyId, ORGANIZE_REQUEST_KEY);
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === "string");
}

function writeOrganizeRequests(
	store: StoryStore,
	storyId: string,
	requests: readonly string[],
): void {
	store.setStoryValue(
		storyId,
		ORGANIZE_REQUEST_KEY,
		requests.length === 0 ? null : [...requests],
	);
}

function onPathNode(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): TimelineNode | null {
	const node = store.getNode(nodeId);
	if (node === null || node.storyId !== storyId) return null;
	if (node.role !== "assistant") return null;
	if (!store.getPathToHead(storyId).some((item) => item.id === nodeId)) {
		return null;
	}
	return node;
}

function takeManualTarget(
	store: StoryStore,
	storyId: string,
): { readonly node: TimelineNode; readonly remaining: string[] } | null {
	const requests = readOrganizeRequests(store, storyId);
	const valid: string[] = [];
	let target: TimelineNode | null = null;
	for (const nodeId of requests) {
		const node = onPathNode(store, storyId, nodeId);
		if (node === null) continue;
		if (target === null) {
			target = node;
			continue;
		}
		valid.push(nodeId);
	}
	if (target === null) {
		if (requests.length !== valid.length) {
			writeOrganizeRequests(store, storyId, valid);
		}
		return null;
	}
	return { node: target, remaining: valid };
}

function isSettledAssistant(store: StoryStore, node: TimelineNode): boolean {
	if (node.role !== "assistant") return false;
	const trace = store.getTurnTrace(node.id);
	if (trace === null) return true;
	return trace.profile !== "naive" && trace.llm.stopReason !== "aborted";
}

function assistantFloorsSinceLastImage(
	store: StoryStore,
	storyId: string,
	path: readonly TimelineNode[],
	candidateIndex: number,
): number {
	const imageNodeIds = new Set(
		visualStageStore(store.extensionDb).listNodeImageNodeIds(storyId),
	);
	let lastImageIndex = -1;
	for (let index = candidateIndex; index >= 0; index -= 1) {
		if (imageNodeIds.has(path[index]?.id as string)) {
			lastImageIndex = index;
			break;
		}
	}
	if (lastImageIndex === -1) return Number.POSITIVE_INFINITY;
	let count = 0;
	for (let index = lastImageIndex + 1; index < candidateIndex; index += 1) {
		if (path[index]?.role === "assistant") count += 1;
	}
	return count;
}

function automaticTarget(
	store: StoryStore,
	storyId: string,
	config: ImageConfig,
): TimelineNode | null {
	const trigger = config.mode === "manual" ? "manual" : config.trigger;
	if (config.mode !== "auto" || trigger === "manual") return null;
	const vsStore = visualStageStore(store.extensionDb);
	const path = store.getPathToHead(storyId);
	const organized = new Set(
		vsStore
			.listStoryNodeImages(storyId)
			.filter((image) => image.organizerResult !== null)
			.map((image) => image.nodeId),
	);
	for (const [index, node] of [...path.entries()].reverse()) {
		if (node.role !== "assistant") continue;
		if (!isSettledAssistant(store, node)) continue;
		if (
			trigger === "scene_end" &&
			store.getSceneLog(node.id)?.sceneEnds !== true
		) {
			continue;
		}
		if (organized.has(node.id)) continue;
		if (vsStore.countNodeImages(node.id) >= config.maxPerFloor) continue;
		if (
			assistantFloorsSinceLastImage(store, storyId, path, index) <
			config.minFloorsBetween
		) {
			continue;
		}
		return node;
	}
	return null;
}

function workflowReady(store: StoryStore, config: ImageConfig): boolean {
	const workflowId = config.workflowId.trim();
	if (workflowId.length === 0) return false;
	return (
		visualStageStore(store.extensionDb).getImageWorkflow(workflowId) !== null
	);
}

export function imageOrganizerNeedsRun(
	store: StoryStore,
	storyId: string,
): boolean {
	const config = readStoryImageConfig(store, storyId);
	if (config.mode === "off" || !workflowReady(store, config)) return false;
	if (
		readOrganizeRequests(store, storyId).some(
			(nodeId) => onPathNode(store, storyId, nodeId) !== null,
		)
	) {
		return true;
	}
	return automaticTarget(store, storyId, config) !== null;
}

export interface ImageOrganizerHandlerOptions {
	readonly model?: string;
	readonly seed?: () => number;
}

export function createImageOrganizerHandler(
	options: ImageOrganizerHandlerOptions = {},
): DomainBackgroundJobHandler<StoryStore, LlmClient> {
	return async ({ store, client, job, signal }) => {
		const config = readStoryImageConfig(store, job.storyId);
		if (config.mode === "off" || !workflowReady(store, config)) return;
		const manual = takeManualTarget(store, job.storyId);
		const target =
			manual?.node ??
			(job.nodeId !== undefined && job.nodeId !== null
				? store.getNode(job.nodeId)
				: automaticTarget(store, job.storyId, config));
		if (target === null || target.role !== "assistant") {
			return;
		}
		const vsStore = visualStageStore(store.extensionDb);
		const input = collectImageOrganizerInput(
			store,
			job.storyId,
			target.id,
			config,
		);
		const workflow =
			config.workflowId.length === 0
				? null
				: vsStore.getImageWorkflow(config.workflowId);
		if (workflow === null) {
			return;
		}
		const result = await client.complete(
			{
				...(options.model === undefined ? {} : { model: options.model }),
				messages: [
					{
						role: "system",
						content: buildImageOrganizerSystemPrompt(
							config.maxPerFloor,
							input.paragraphCount,
						),
					},
					{ role: "user", content: buildImageOrganizerUserContent(input) },
				],
				temperature: 0,
				...(signal === undefined ? {} : { signal }),
			},
			NO_CONTINUATION,
		);
		const organized = parseImageOrganizerResponse(
			result.text,
			input.paragraphCount,
			config.maxPerFloor,
		);
		const liveContext = collectLiveVisualContext(store, job.storyId, target.id);
		const style: ImagePromptStyle =
			workflow.kind === "novelai" ? "tags" : "natural";
		const expanded = expandImageOrganizerResult({
			images: organized,
			profiles: input.profiles,
			outfits: input.outfits,
			state: input.state,
			rules: config.replacementRules,
			style,
			matchedTagEntries: input.tagGroups.flatMap((group) => group.entries),
			liveContext,
		});

		const remaining = Math.max(
			0,
			config.maxPerFloor - vsStore.countNodeImages(target.id),
		);
		const limit = Math.min(remaining, expanded.expanded.length);
		const createdIds: string[] = [];
		for (let i = 0; i < limit; i++) {
			const imgSpec = organized[i];
			const exp = expanded.expanded[i];
			if (imgSpec === undefined || exp === undefined) continue;
			const firstProfileSeed = imgSpec.characters
				.map((c) => findProfile(input.profiles, c.name)?.seed ?? null)
				.find((s): s is number => s !== null);
			const seed =
				options.seed ?? (() => Math.floor(Math.random() * 2_147_483_648));
			const inserted = vsStore.insertNodeImage({
				storyId: job.storyId,
				nodeId: target.id,
				request: {
					...(imgSpec.characters.length === 0
						? {}
						: { characters: imgSpec.characters.map((c) => c.name) }),
					scene: imgSpec.scene,
				},
				prompt: exp.prompt,
				negativePrompt: exp.negativePrompt,
				insertAfterParagraph: exp.insertAfterParagraph,
				title: exp.title,
				organizerResult: {
					images: [imgSpec],
					expanded: [exp],
				},
				workflowId: workflow.id,
				seed: firstProfileSeed ?? seed(),
			});
			createdIds.push(inserted.id);
		}
		if (manual !== null) {
			writeOrganizeRequests(store, job.storyId, manual.remaining);
		}
		if (createdIds.length > 0) {
			store.enqueueStoryBackgroundJobs({
				storyId: job.storyId,
				kinds: [ENQUEUE_ILLUSTRATE_JOB_KIND],
			});
		}
	};
}

export function requestImageOrganization(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): BackgroundJob {
	const node = store.getNode(nodeId);
	if (node === null || node.storyId !== storyId) {
		throw new Error(`楼层不存在：${nodeId}`);
	}
	if (node.role !== "assistant") {
		throw new Error("只有助手楼层才能执行画面整理");
	}
	if (onPathNode(store, storyId, nodeId) === null) {
		throw new Error(`楼层 ${nodeId} 不在当前路径上，不能整理插图`);
	}
	const config = readStoryImageConfig(store, storyId);
	if (config.mode === "off") {
		throw new Error("生图模式已关闭");
	}
	if (!workflowReady(store, config)) {
		throw new Error("故事还没有选择生图模板（workflowId）");
	}
	const requests = readOrganizeRequests(store, storyId);
	const next = requests.includes(nodeId) ? requests : [...requests, nodeId];
	writeOrganizeRequests(store, storyId, next);
	const [job] = store.enqueueStoryBackgroundJobs({
		storyId,
		kinds: [IMAGE_ORGANIZER_JOB_KIND],
	});
	if (job === undefined) {
		throw new Error(`画面整理任务入队失败：${node.id}`);
	}
	return job;
}

export function enqueueImageOrganizerBackgroundJob(
	store: StoryStore,
	storyId: string,
): BackgroundJob[] {
	if (!imageOrganizerNeedsRun(store, storyId)) return [];
	return store.enqueueStoryBackgroundJobs({
		storyId,
		kinds: [IMAGE_ORGANIZER_JOB_KIND],
	});
}
