import {
	type DeepToolDefinition,
	type LlmToolCall,
	type SqliteExtensionPort,
	type StoryStore,
	type UnitOfWorkPorts,
	normalizeEntityName,
} from "@dramaticer/core";
import type { ImageConfig, ImagePromptRequest } from "@dramaticer/protocol";
import { validateImagePromptRequest } from "./domain-config.js";
import { visualStageStore } from "./visual-stage-store.js";

export const ILLUSTRATE_TOOL_NAME = "illustrate";

const ILLUSTRATE_TOOL_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["scene"],
	properties: {
		characters: {
			type: "array",
			items: { type: "string" },
			maxItems: 4,
			description: "画面里出现的人物名称，最多 4 个；纯风景留空。",
		},
		scene: {
			type: "string",
			maxLength: 500,
			description: "画面构图、环境与正在发生的动作，不超过 500 字。",
		},
		shot: {
			type: "string",
			enum: ["close-up", "medium", "wide", "scenery"],
			description: "镜头景别。",
		},
		mood: {
			type: "string",
			description: "光线、气氛或情绪补充。",
		},
	},
} as const;

export const ILLUSTRATE_TOOL: DeepToolDefinition = {
	name: ILLUSTRATE_TOOL_NAME,
	description:
		"为本回合正文配图：只在确实需要插图且当前为 auto 模式时调用，不会修改正文与台账。",
	parameters: ILLUSTRATE_TOOL_SCHEMA,
	permission: "side_effect",
	progressLabel: "构思插图……",
};

export interface IllustrateTurnOptions extends Partial<ImageConfig> {
	readonly providerConfigured?: boolean;
	readonly seed?: () => number;
}

function hydrateOptions(
	db: SqliteExtensionPort,
	store: StoryStore,
	storyId: string,
	override?: IllustrateTurnOptions | null,
): {
	readonly mode: "off" | "manual" | "auto";
	readonly workflowId: string;
	readonly maxPerFloor: number;
	readonly minFloorsBetween: number;
	readonly providerConfigured: boolean;
} {
	const raw = store.getStorySettings(storyId)
		.imageConfig as Partial<ImageConfig> | null;
	const mode = override?.mode ?? raw?.mode ?? "off";
	const workflowId = (override?.workflowId ?? raw?.workflowId ?? "").trim();
	const maxPerFloor = override?.maxPerFloor ?? raw?.maxPerFloor ?? 1;
	const minFloorsBetween =
		override?.minFloorsBetween ?? raw?.minFloorsBetween ?? 3;
	const workflow =
		workflowId.length === 0
			? null
			: visualStageStore(db).getImageWorkflow(workflowId);
	const providerConfigured = override?.providerConfigured ?? workflow !== null;
	return {
		mode,
		workflowId: workflow !== null ? workflow.id : "",
		maxPerFloor,
		minFloorsBetween,
		providerConfigured,
	};
}

function describeMode(mode: string): string {
	switch (mode) {
		case "off":
			return "关闭（off）";
		case "manual":
			return "手动（manual）";
		case "auto":
			return "自动（auto）";
		default:
			return mode;
	}
}

export function resolveIllustrateTool(
	store: StoryStore,
	storyId: string,
	options?: IllustrateTurnOptions | null,
): DeepToolDefinition {
	const resolved = hydrateOptions(store.extensionDb, store, storyId, options);
	if (resolved.mode !== "auto") {
		return {
			...ILLUSTRATE_TOOL,
			disabledReason: `生图模式为 ${describeMode(resolved.mode)}`,
		};
	}
	if (!resolved.providerConfigured) {
		return {
			...ILLUSTRATE_TOOL,
			disabledReason: "生图后端未配置",
		};
	}
	if (resolved.workflowId.length === 0) {
		return {
			...ILLUSTRATE_TOOL,
			disabledReason: "未选择有效的出图模板",
		};
	}
	return ILLUSTRATE_TOOL;
}

export interface IllustrateCallTrace {
	readonly name: string;
	readonly ok: boolean;
	readonly error: string | null;
}

export interface IllustrateCallResult {
	readonly accepted: number;
	readonly rejected: readonly string[];
	readonly calls: readonly IllustrateCallTrace[];
}

export interface ApplyIllustrateCallsInput {
	readonly ports: UnitOfWorkPorts;
	readonly store: StoryStore;
	readonly storyId: string;
	readonly nodeId: string;
	readonly calls: readonly LlmToolCall[];
	readonly options?: IllustrateTurnOptions | null;
}

function countAssistantFloorsSinceLastImage(
	ports: UnitOfWorkPorts,
	storyId: string,
	currentNodeId: string,
): number {
	const imageNodes = new Set(
		visualStageStore(ports.sqlite).listNodeImageNodeIds(storyId),
	);
	if (imageNodes.size === 0) return Number.POSITIVE_INFINITY;
	const path = ports.nodes.getPathToNode(currentNodeId);
	let assistantGap = 0;
	for (let i = path.length - 2; i >= 0; i--) {
		const node = path[i];
		if (node === undefined || node.role !== "assistant") continue;
		if (imageNodes.has(node.id)) return assistantGap;
		assistantGap += 1;
	}
	return Number.POSITIVE_INFINITY;
}

/**
 * 在写楼层的同一个 UoW 事务里处理 `illustrate` 调用：
 * 校验模式/workflow/频率与参数形状，接受的写入 `node_images (status='pending')`。
 */
export function applyIllustrateCalls(
	input: ApplyIllustrateCallsInput,
): IllustrateCallResult {
	const illustrateCalls = input.calls.filter(
		(call) => call.name === ILLUSTRATE_TOOL_NAME,
	);
	if (illustrateCalls.length === 0) {
		return { accepted: 0, rejected: [], calls: [] };
	}
	const resolved = hydrateOptions(
		input.ports.sqlite,
		input.store,
		input.storyId,
		input.options,
	);
	const vsStore = visualStageStore(input.ports.sqlite);
	const rejected: string[] = [];
	const calls: IllustrateCallTrace[] = [];
	let accepted = 0;

	const floorGap = countAssistantFloorsSinceLastImage(
		input.ports,
		input.storyId,
		input.nodeId,
	);
	const existingCount = vsStore.countNodeImages(input.nodeId);

	for (const call of illustrateCalls) {
		if (resolved.mode !== "auto") {
			const reason = `生图模式为 ${describeMode(resolved.mode)}，只有 auto 接受 illustrate 调用`;
			rejected.push(reason);
			calls.push({ name: ILLUSTRATE_TOOL_NAME, ok: false, error: reason });
			continue;
		}
		if (!resolved.providerConfigured || resolved.workflowId.length === 0) {
			const reason = "生图后端或模板未配置，不能接受 illustrate 调用";
			rejected.push(reason);
			calls.push({ name: ILLUSTRATE_TOOL_NAME, ok: false, error: reason });
			continue;
		}
		let request: ImagePromptRequest;
		try {
			request = validateImagePromptRequest(call.arguments, "illustrate 参数");
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			rejected.push(reason);
			calls.push({ name: ILLUSTRATE_TOOL_NAME, ok: false, error: reason });
			continue;
		}
		if (existingCount + accepted >= resolved.maxPerFloor) {
			const reason = `每楼最多 ${resolved.maxPerFloor} 张图片`;
			rejected.push(reason);
			calls.push({ name: ILLUSTRATE_TOOL_NAME, ok: false, error: reason });
			continue;
		}
		if (accepted === 0 && floorGap < resolved.minFloorsBetween) {
			const reason = `两次出图至少需要 ${resolved.minFloorsBetween} 个助手楼层`;
			rejected.push(reason);
			calls.push({ name: ILLUSTRATE_TOOL_NAME, ok: false, error: reason });
			continue;
		}
		const profiles = vsStore.listCharacterVisualProfiles(input.storyId);
		const firstMatchedProfile =
			request.characters === undefined
				? undefined
				: request.characters
						.map((name) =>
							profiles.find(
								(p) =>
									normalizeEntityName(p.character) ===
									normalizeEntityName(name),
							),
						)
						.find((p) => p !== undefined && p.profile.seed !== null);
		vsStore.insertNodeImage({
			storyId: input.storyId,
			nodeId: input.nodeId,
			request,
			workflowId: resolved.workflowId,
			seed:
				firstMatchedProfile?.profile.seed ??
				(input.options?.seed !== undefined ? input.options.seed() : null),
		});
		accepted += 1;
		calls.push({ name: ILLUSTRATE_TOOL_NAME, ok: true, error: null });
	}
	return { accepted, rejected, calls };
}
