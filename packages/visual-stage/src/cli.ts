import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type LlmChannelsConfig,
	type LlmClient,
	StoryStore,
	createLlmClient,
	loadChannelsConfig,
	loadDotEnv,
	resolveModelForRole,
} from "@dramaticer/core";
import {
	COMFYUI_SLOT_NAMES,
	type ComfyUiSlotDetection,
	type ComfyUiSlots,
	DEFAULT_IMAGE_CONFIG,
} from "@dramaticer/protocol";
import { type ImagesCliArgs, parseImagesCliArgs } from "./cli-args.js";
import { type ImagesConfig, loadImagesConfig } from "./config.js";
import {
	assertImageConfig,
	validateImagePromptRequest,
} from "./domain-config.js";
import {
	VISUAL_PROFILE_JOB_KIND,
	createVisualProfileHandler,
} from "./profiles.js";
import {
	assertComfyUiSlots,
	detectComfyUiSlots,
	parseComfyUiWorkflow,
} from "./slots.js";
import type {
	CharacterVisualProfileRecord,
	ImageWorkflowRecord,
	NodeImageRecord,
} from "./types.js";
import { visualStageStore } from "./visual-stage-store.js";
import { resolveImageProvider } from "./workflows.js";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

type ImagesAction =
	| "import"
	| "list"
	| "show"
	| "delete"
	| "profiles"
	| "generate"
	| "node-list";

export interface ImagesCliDependencies {
	readonly log?: (message: string) => void;
	readonly envPath?: string;
	readonly channelsPath?: string;
	readonly loadEnv?: (path: string) => void;
	readonly loadConfig?: (path: string) => Promise<ImagesConfig>;
	readonly loadChannelsConfig?: (path: string) => Promise<LlmChannelsConfig>;
	readonly createClient?: (config: LlmChannelsConfig) => LlmClient;
}

export interface ImagesCliResult {
	readonly action: ImagesAction;
	readonly workflows: readonly ImageWorkflowRecord[];
	readonly profiles: readonly CharacterVisualProfileRecord[];
	readonly nodeImages: readonly NodeImageRecord[];
}

/**
 * `dramaticer images`：workflow 的导入、列出、查看与删除，以及故事的角色
 * 视觉档案列表、同步重新生成与楼层生图队列登记。
 */
export async function runImagesCli(
	args: readonly string[],
	dependencies: ImagesCliDependencies = {},
): Promise<ImagesCliResult> {
	const parsed = parseImagesCliArgs(args, repoRoot);
	const log = dependencies.log ?? console.log;
	if (!existsSync(parsed.dbPath)) {
		throw new Error(`数据库不存在：${parsed.dbPath}`);
	}
	const store = StoryStore.open(parsed.dbPath);
	try {
		const vsStore = visualStageStore(store.extensionDb);
		if (parsed.action === "profiles") {
			return await runProfiles(parsed, store, vsStore, dependencies, log);
		}
		if (parsed.action === "generate" || parsed.action === "node-list") {
			return runNodeImages(parsed, store, vsStore, log);
		}
		if (parsed.action === "list") {
			const workflows = vsStore.listImageWorkflows();
			logWorkflows(workflows, log);
			return {
				action: "list",
				workflows,
				profiles: [],
				nodeImages: [],
			};
		}
		if (parsed.action === "show") {
			const workflow = requireWorkflow(vsStore, parsed.id);
			log(JSON.stringify(workflow, null, 2));
			return {
				action: "show",
				workflows: [workflow],
				profiles: [],
				nodeImages: [],
			};
		}
		if (parsed.action === "delete") {
			const workflow = requireWorkflow(vsStore, parsed.id);
			vsStore.deleteImageWorkflow(parsed.id);
			log(`已删除 workflow ${workflow.id}（${workflow.name}）`);
			return {
				action: "delete",
				workflows: [workflow],
				profiles: [],
				nodeImages: [],
			};
		}
		return await importWorkflow(parsed, vsStore, dependencies, log);
	} finally {
		store.close();
	}
}

async function runProfiles(
	parsed: Extract<ImagesCliArgs, { readonly action: "profiles" }>,
	store: StoryStore,
	vsStore: ReturnType<typeof visualStageStore>,
	dependencies: ImagesCliDependencies,
	log: (message: string) => void,
): Promise<ImagesCliResult> {
	if (parsed.generate) {
		const envPath = dependencies.envPath ?? path.join(repoRoot, ".env");
		const channelsPath =
			dependencies.channelsPath ?? path.join(repoRoot, "data", "channels.yaml");
		(dependencies.loadEnv ?? loadDotEnv)(envPath);
		const config = await (
			dependencies.loadChannelsConfig ?? loadChannelsConfig
		)(channelsPath);
		const model = resolveModelForRole(config, "settler");
		const client = (
			dependencies.createClient ??
			((value: LlmChannelsConfig) =>
				createLlmClient(value, { defaultModel: model, cacheDir: null }))
		)(config);
		const timestamp = new Date().toISOString();
		await createVisualProfileHandler()({
			store,
			client,
			job: {
				id: 0,
				storyId: parsed.storyId,
				nodeId: null,
				kind: VISUAL_PROFILE_JOB_KIND,
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: timestamp,
				startedAt: timestamp,
				finishedAt: null,
			},
		});
	}
	const profiles = vsStore.listCharacterVisualProfiles(parsed.storyId);
	if (parsed.json) {
		log(JSON.stringify(profiles, null, 2));
	} else {
		logProfiles(profiles, log);
	}
	return {
		action: "profiles",
		workflows: [],
		profiles,
		nodeImages: [],
	};
}

function runNodeImages(
	parsed: Extract<ImagesCliArgs, { readonly action: "generate" | "node-list" }>,
	store: StoryStore,
	vsStore: ReturnType<typeof visualStageStore>,
	log: (message: string) => void,
): ImagesCliResult {
	const node = store.getNode(parsed.nodeId);
	if (node === null) {
		throw new Error(`楼层节点不存在：${parsed.nodeId}`);
	}
	if (parsed.action === "node-list") {
		const images = vsStore.listNodeImages(parsed.nodeId);
		logNodeImages(images, log);
		return {
			action: "node-list",
			workflows: [],
			profiles: [],
			nodeImages: images,
		};
	}
	if (node.role !== "assistant") {
		throw new Error(`楼层 ${parsed.nodeId} 不是助手楼层，不能登记插图`);
	}
	const pathIds = new Set(
		store.getPathToHead(node.storyId).map((item) => item.id),
	);
	if (!pathIds.has(parsed.nodeId)) {
		throw new Error(`楼层 ${parsed.nodeId} 不在当前路径上，不能登记插图`);
	}
	const rawImageConfig = store.getStorySettings(node.storyId).imageConfig;
	const config =
		rawImageConfig === null
			? DEFAULT_IMAGE_CONFIG
			: assertImageConfig(rawImageConfig);
	if (config.mode === "off") {
		throw new Error("生图模式已关闭");
	}
	const workflowId = config.workflowId.trim();
	if (workflowId.length === 0) {
		throw new Error("故事没有选择生图 workflow");
	}
	if (vsStore.getImageWorkflow(workflowId) === null) {
		throw new Error(`图片 workflow 不存在：${workflowId}`);
	}
	const request = validateImagePromptRequest({
		scene: parsed.scene,
		...(parsed.characters.length === 0
			? {}
			: { characters: parsed.characters }),
		...(parsed.shot === undefined ? {} : { shot: parsed.shot }),
		...(parsed.mood === undefined ? {} : { mood: parsed.mood }),
	});
	const image = vsStore.insertNodeImage({
		storyId: node.storyId,
		nodeId: parsed.nodeId,
		request,
		workflowId,
		seed: Math.floor(Math.random() * 2_147_483_648),
	});
	log(`已登记插图 ${image.id}（楼层 ${parsed.nodeId}，状态 ${image.status}）`);
	return {
		action: "generate",
		workflows: [],
		profiles: [],
		nodeImages: [image],
	};
}

function logNodeImages(
	images: readonly NodeImageRecord[],
	log: (message: string) => void,
): void {
	if (images.length === 0) {
		log("这个楼层还没有插图。");
		return;
	}
	for (const image of images) {
		log(
			`${image.id} 第 ${image.ordinal + 1} 张（${image.status}，尝试 ${image.attempts} 次）：${image.request.scene}${image.error === null ? "" : `；失败：${image.error}`}`,
		);
	}
}

async function importWorkflow(
	parsed: Extract<ImagesCliArgs, { readonly action: "import" }>,
	vsStore: ReturnType<typeof visualStageStore>,
	dependencies: ImagesCliDependencies,
	log: (message: string) => void,
): Promise<ImagesCliResult> {
	const envPath = dependencies.envPath ?? path.join(repoRoot, ".env");
	if (existsSync(envPath)) (dependencies.loadEnv ?? loadDotEnv)(envPath);
	const config = await (dependencies.loadConfig ?? loadImagesConfig)(
		parsed.imagesPath,
	);
	const raw = await readWorkflowFile(parsed.file);
	const workflow = parseComfyUiWorkflow(raw, "workflow");
	const provider = resolveImageProvider(config, undefined, "comfyui");
	const detection = detectComfyUiSlots(workflow);
	logDetection(detection, log);
	let slots: ComfyUiSlots;
	if (parsed.slots !== undefined) {
		slots = assertComfyUiSlots(workflow, parsed.slots);
		log(`使用显式插槽：${formatSlots(slots)}`);
	} else if (detection.slots !== null) {
		slots = detection.slots;
		log(`自动采用插槽：${formatSlots(slots)}`);
	} else {
		const reasons =
			detection.unresolved.length === 0
				? "没有唯一的插槽候选"
				: `无法确定 ${detection.unresolved.join("、")}`;
		throw new Error(`slots 无法自动解析：${reasons}；请用 --slots 显式指定`);
	}
	const saved = vsStore.saveImageWorkflow({
		name: parsed.name,
		provider: provider.id,
		payload: workflow,
		slots,
	});
	log(
		`已保存 workflow ${saved.id}（${saved.name}，provider ${saved.provider}）`,
	);
	return {
		action: "import",
		workflows: [saved],
		profiles: [],
		nodeImages: [],
	};
}

function logProfiles(
	profiles: readonly CharacterVisualProfileRecord[],
	log: (message: string) => void,
): void {
	if (profiles.length === 0) {
		log("还没有视觉档案。");
		return;
	}
	for (const record of profiles) {
		const profile = record.profile;
		log(
			`${profile.character}（来源 ${record.source}，更新于 ${record.updatedAt}）：${profile.base.join("、")}；默认服装：${profile.defaultOutfit}${profile.outfitPath === null ? "" : `；服装路径：${profile.outfitPath.join(".")}`}`,
		);
	}
}

async function readWorkflowFile(file: string): Promise<unknown> {
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		throw new Error(
			`读取 workflow 文件失败：${file}：${error instanceof Error ? error.message : String(error)}`,
		);
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new Error(`workflow 文件不是合法 JSON：${file}`);
	}
}

function logDetection(
	detection: ComfyUiSlotDetection,
	log: (message: string) => void,
): void {
	log("插槽识别结果：");
	for (const name of COMFYUI_SLOT_NAMES) {
		const refs = detection.candidates[name];
		log(
			`  ${name}：${refs.length === 0 ? "没有候选" : refs.map((ref) => `${ref.nodeId}.${ref.input}`).join("、")}`,
		);
	}
	if (detection.unresolved.length > 0) {
		log(`  需要显式确认：${detection.unresolved.join("、")}`);
	}
}

function logWorkflows(
	workflows: readonly ImageWorkflowRecord[],
	log: (message: string) => void,
): void {
	if (workflows.length === 0) {
		log("还没有导入 workflow。");
		return;
	}
	for (const workflow of workflows) {
		log(
			`${workflow.id} ${workflow.name}（provider ${workflow.provider}，更新时间 ${workflow.updatedAt}）`,
		);
	}
}

function requireWorkflow(
	vsStore: ReturnType<typeof visualStageStore>,
	id: string,
): ImageWorkflowRecord {
	const workflow = vsStore.getImageWorkflow(id);
	if (workflow === null) throw new Error(`workflow 不存在：${id}`);
	return workflow;
}

function formatSlots(slots: ComfyUiSlots): string {
	return COMFYUI_SLOT_NAMES.map((name) => {
		const ref = slots[name];
		return `${name}=${ref === null ? "无" : `${ref.nodeId}.${ref.input}`}`;
	}).join("，");
}
